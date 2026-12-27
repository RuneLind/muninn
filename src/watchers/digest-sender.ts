/**
 * The digest step of a scheduler tick: sends each owner's held alerts once a slot has passed, and
 * one notice about alerts that could not be sent. Runs for every bot, so alerts held before the
 * switch was removed still go out. It never throws.
 *
 * Until Telegram has the message every error gives the claim back; from then on none does, so a
 * digest is never sent twice. A write that fails after a send waits in memory for the next tick,
 * see {@link writeAfterSend}.
 *
 * A step can take minutes, so the time is read again before each send and after each refusal.
 */
import { GrammyError, HttpError, type Api } from "grammy";
import { sendTelegramMarkdown } from "../bot/telegram-send.ts";
import type { BotConfig } from "../bots/config.ts";
import {
  claimHeldAlerts,
  failStaleHeldAlerts,
  linkHeldAlertsToMessage,
  listAlertUrlsListedSince,
  listOwnersWithDueAlerts,
  listOwnersWithFailedAlerts,
  listPostsListedSince,
  markHeldAlertsFailed,
  markHeldAlertsSent,
  releaseHeldAlerts,
  reserveFailureNotice,
  settleFailureNotice,
  type ClaimedAlert,
  type FailedAlert,
} from "../db/held-alerts.ts";
import { getScheduledTasksForUser } from "../db/scheduled-tasks.ts";
import { getUserSettings } from "../db/user-settings.ts";
import { getLog } from "../logging.ts";
import { activityLog } from "../observability/activity-log.ts";
import { loggedError } from "../observability/logged-error.ts";
import type { UserSettings } from "../types.ts";
import { buildAlertDigest, digestHeading, type AlertDigest, type DigestStory } from "./alert-digest.ts";
import { digestSlots } from "./alert-route.ts";
import { sendBestSave } from "./best-save.ts";
import { briefingFollows, knownTimeZone, latestSlot, startOfLocalDay } from "./digest-slots.ts";
import { findStories, hasStory, type EarlierLine, type Embed } from "./digest-stories.ts";
import { saveProactive } from "./proactive-row.ts";
import { inQuietHours } from "./quiet-hours.ts";

const log = getLog("watchers", "digest");

/** Longer than grammY's 500 s request timeout, for a claim and for a notice's reservation. */
const SEND_GIVE_UP_MS = 10 * 60_000;
/** Refusals by Telegram, or errors of our own, before a digest or a notice is given up. */
const MAX_ATTEMPTS = 5;
/** Digest steps that may try a failing write again: about an hour, or half of that when another owner
 *  of the bot has work every minute. Then it is given up. */
const MAX_WRITE_ROUNDS = 60;
/** How long one query of a write may go without an answer. It normally takes milliseconds. */
const WRITE_ANSWER_MS = 60_000;
/** How long a story counts as told. */
const STORY_TOLD_MS = 7 * 24 * 3_600_000;

type DigestApi = Pick<Api, "sendMessage" | "sendPhoto">;

/** Epoch ms. Tests pass their own. */
type Clock = () => number;

interface DueOwner {
  userId: string;
  digest: boolean;
  notice: boolean;
}

/** What one step did, for its span. A digest of repeats only is not counted: it was not sent. */
export interface DigestStepResult {
  digests: number;
  notices: number;
  /** Best saves that Telegram took; absent when none, so without the switch nothing shows. */
  photos?: number;
  /** Digests and notices that were due and did not get out. */
  failed: number;
  /** The failures' texts, one a line and each once: a later one must not hide an earlier. */
  error?: string;
}

/** Whether {@link sendDueDigests} has work now. Three small queries on an idle minute. */
export async function hasDigestWork(botConfig: BotConfig, clock: Clock = Date.now): Promise<boolean> {
  return (await dueOwners(botConfig, clock())).length > 0;
}

/** `embed` makes a headline's vector; absent, the local model does. `framesRoot` is only given by tests. */
export async function sendDueDigests(api: DigestApi, botConfig: BotConfig, clock: Clock = Date.now, embed?: Embed, framesRoot?: string): Promise<DigestStepResult> {
  const botName = botConfig.name;
  const result: DigestStepResult = { digests: 0, notices: 0, failed: 0 };
  const failed = (err: unknown) => countFailure(result, err);
  for (const { userId, digest, notice } of await dueOwners(botConfig, clock())) {
    if (digest) await guarded(`${botName} digest ${userId}`, () => sendDigest(api, botConfig, userId, clock, result, embed, framesRoot), failed);
    // The digest may have left a write waiting.
    if (notice && !writesWaiting(botName, userId)) await guarded(`${botName} notice ${userId}`, () => sendFailureNotice(api, botName, userId, clock, result), failed);
  }
  return result;
}

function countFailure(result: DigestStepResult, err: unknown): void {
  result.failed++;
  const text = errText(err);
  if (!result.error?.includes(text)) result.error = result.error ? `${result.error}\n${text}` : text;
}

async function dueOwners(botConfig: BotConfig, now: number): Promise<DueOwner[]> {
  const botName = botConfig.name;
  const due: DueOwner[] = [];
  for (const write of [...(waitingWrites.get(botName) ?? [])]) await tryWrite(botName, write);
  await guarded(`${botName} queue`, async () => {
    // The sweep would report a digest as lost whose outcome is known here.
    const stale = writesWaiting(botName) ? 0 : await failStaleHeldAlerts(botName, SEND_GIVE_UP_MS);
    if (stale > 0) {
      log.error("{count} held alert(s) failed: their digest never reported back", { botName, count: stale });
      // The sweep does not say whose they were.
      for (const key of failures.keys()) if (key.startsWith(`${botName} send `)) failures.delete(key);
    }
    const queued = await listOwnersWithDueAlerts(botName, now);
    const failed = await listOwnersWithFailedAlerts(botName);
    const slots = digestSlots(botConfig);
    for (const userId of new Set([...queued, ...failed])) {
      if (writesWaiting(botName, userId)) continue;
      await guarded(`${botName} due ${userId}`, async () => {
        const settings = await ownerSettings(userId);
        if (inQuietHours(settings, new Date(now))) return;
        const digest = queued.includes(userId) && (!slots || (await listOwnersWithDueAlerts(botName, latestSlot(slots, settings.timezone, now))).includes(userId));
        const notice = failed.includes(userId);
        if (digest || notice) due.push({ userId, digest, notice });
      });
    }
  });
  return due;
}

async function sendDigest(api: DigestApi, botConfig: BotConfig, userId: string, clock: Clock, result: DigestStepResult, embed?: Embed, framesRoot?: string): Promise<void> {
  const botName = botConfig.name;
  const slots = digestSlots(botConfig);
  const settings = await ownerSettings(userId);
  const timeZone = settings.timezone;
  const tasks = slots ? await orLogged(`${botName} briefings ${userId}`, [], () => getScheduledTasksForUser(userId, botName)) : [];
  if (slots && botConfig.alertDigest?.bestSave) {
    const before = clock();
    if (!inQuietHours(settings, new Date(before)) && (await sendBestSave(api, botConfig, userId, (at) => latestSlot(slots, timeZone, at), before, framesRoot))) {
      result.photos = (result.photos ?? 0) + 1;
      pushActivity("system", "Best save sent", botName, userId);
    }
  }
  // After the reads and right before the claim: an earlier send may have passed a slot or run into quiet hours.
  const now = clock();
  if (inQuietHours(settings, new Date(now))) return;
  const slotAt = slots && latestSlot(slots, timeZone, now);
  // The briefing's own buzz covers both.
  const follows = await Promise.all(tasks.map((t) => orLogged(`${botName} briefing ${t.id}`, false, () => slotAt !== null && briefingFollows(slotAt, t))));
  const silent = follows.includes(true);
  const claimed = await claimHeldAlerts(botName, userId, slotAt ?? now);
  if (claimed.length === 0) return;

  let digest: AlertDigest;
  let telegramMessageId: number | undefined;
  const key = `${botName} send ${userId}`;
  try {
    const listedUrls = await listAlertUrlsListedSince(botName, userId, startOfLocalDay(timeZone, now));
    const stories = botConfig.alertDigest?.oncePerStory ? await storiesIn(claimed, botName, userId, now, listedUrls, embed) : undefined;
    digest = buildAlertDigest({ rows: claimed, stories, listedUrls, slotAt: slotAt ?? now, timeZone });
    if (digest.markdown !== null) {
      telegramMessageId = await sendTelegramMarkdown(api, userId, digest.markdown, { botName, name: "alert digest" }, { silent });
    }
  } catch (err) {
    const answer = readSendError(err, clock());
    logFailure(key, err, answer.retryAt);
    countFailure(result, err);
    await giveBack(botName, userId, key, claimed, err, answer);
    return;
  }
  failures.delete(key);

  const sentAt = clock();
  // First, and alone: until the rows are closed, the stale sweep would report this digest as lost.
  const close = async () => {
    const closed = await markHeldAlertsSent(digest.placed, clock() - sentAt);
    if (closed < claimed.length) {
      log.warn("Digest to {userId}: {closed} of {count} alert(s) closed", { botName, userId, closed, count: claimed.length });
    }
  };
  if (digest.markdown === null) {
    await writeAfterSend(botName, userId, "close the repeated alerts", [close]);
    log.info("Digest to {userId} not sent: its {count} alert(s) were all told before, stories left out: {stories}", {
      botName, userId, count: claimed.length, stories: digest.toldBefore,
    });
    return;
  }
  result.digests++;
  const markdown = digest.markdown;
  let messageId: string;
  await writeAfterSend(botName, userId, "close and store the sent digest", [
    close,
    async () => (messageId = await saveProactive(botName, userId, markdown, "watcher:digest", telegramMessageId!)),
    () => linkHeldAlertsToMessage(claimed, messageId),
  ]);
  pushActivity("system", `Alert digest sent: ${claimed.length} alert(s)`, botName, userId);
  log.info("Digest of {count} alert(s) sent to user {userId}", { botName, userId, count: claimed.length, silent });
}

/** The stories among the claimed X posts. An error here costs the comparison, never the digest. */
async function storiesIn(claimed: readonly ClaimedAlert[], botName: string, userId: string, now: number, listedToday: ReadonlySet<string>, embed?: Embed): Promise<DigestStory[]> {
  if (!claimed.some(hasStory)) return [];
  // Today's links count whichever watcher's line they were; the words of those lines are not compared.
  const earlier: EarlierLine[] = [...listedToday].map((url) => ({ headline: null, url }));
  try {
    earlier.push(...(await listPostsListedSince(botName, userId, now - STORY_TOLD_MS)));
  } catch (err) {
    log.warn("Alert digest: the earlier stories of {userId} could not be read: {error}", { botName, userId, error: loggedError(err) });
  }
  const { stories, notCompared } = await findStories(claimed, earlier, embed);
  if (notCompared) log.warn("Alert digest: headlines not compared, stories go by their links alone: {error}", { error: loggedError(notCompared.error) });
  return stories;
}

/** Release a claim whose digest did not get out, and fail the rows that have had their last attempt. */
async function giveBack(botName: string, userId: string, key: string, claimed: ClaimedAlert[], err: unknown, { counts, retryAt }: SendAnswer): Promise<void> {
  const spent = (r: ClaimedAlert) => counts && r.attempts + 1 >= MAX_ATTEMPTS;
  const error = errText(err);
  const lost = claimed.filter(spent).length;
  if (lost > 0) {
    log.error("Digest to {userId} given up: {count} alert(s) failed, last error: {error}", { botName, userId, count: lost, error });
    failures.delete(key); // the next digest's first failure is logged
  }
  await writeAfterSend(botName, userId, "give back the unsent alerts", [
    () => markHeldAlertsFailed(claimed.filter(spent), error),
    () => releaseHeldAlerts(claimed.filter((r) => !spent(r)), { error, countAttempt: counts, retryAt }),
  ]);
}

async function sendFailureNotice(api: Pick<Api, "sendMessage">, botName: string, userId: string, clock: Clock, result: DigestStepResult): Promise<void> {
  const settings = await ownerSettings(userId);
  if (inQuietHours(settings, new Date(clock()))) return;
  const reserved = await reserveFailureNotice(botName, userId, SEND_GIVE_UP_MS, MAX_ATTEMPTS);
  const key = `${botName} send notice ${userId}`;
  if (reserved.ended > 0) {
    log.error("Notice to {userId} given up: about {count} alert(s), its send never reported back", { botName, userId, count: reserved.ended });
    countFailure(result, "the send of a failure notice never reported back");
    failures.delete(key);
    pushActivity("error", `${reserved.ended} alert(s) were not delivered, and the notice about them was never confirmed`, botName, userId);
  }
  if (reserved.rows.length === 0) return;
  const settleSent = async () => {
    if ((await settleFailureNotice(reserved, "sent")) > 0) for (const r of reserved.rows) toldRows.delete(r.id);
  };
  const untold = reserved.rows.filter((r) => !toldRows.has(r.id));
  if (untold.length === 0) return writeAfterSend(botName, userId, "settle the sent notice", [settleSent]);
  let markdown: string;
  let telegramMessageId: number;
  try {
    markdown = failureNotice(untold, settings.timezone);
    telegramMessageId = await sendTelegramMarkdown(api, userId, markdown, { botName, name: "failed digest notice" });
  } catch (err) {
    const { counts, retryAt } = readSendError(err, clock());
    logFailure(key, err, retryAt);
    countFailure(result, err);
    await writeAfterSend(botName, userId, "settle the refused notice", [async () => {
      const ended = await settleFailureNotice(reserved, { countAttempt: counts, maxAttempts: MAX_ATTEMPTS, retryAt });
      if (!ended) return;
      log.error("Notice to {userId} given up: about {count} alert(s), last error: {error}", { botName, userId, count: ended, error: errText(err) });
      failures.delete(key);
      pushActivity("error", `${ended} alert(s) were not delivered, and the notice about them was refused: ${errText(err)}`, botName, userId);
    }]);
    return;
  }
  failures.delete(key);
  for (const r of untold) toldRows.add(r.id);
  result.notices++;
  await writeAfterSend(botName, userId, "settle and store the sent notice", [
    settleSent,
    () => saveProactive(botName, userId, markdown, "watcher:health", telegramMessageId),
  ]);
  pushActivity("error", `${untold.length} alert(s) were not delivered: notice sent`, botName, userId);
}

/** Failed rows whose notice Telegram has and that are not settled yet: when that write is given up, the
 *  next notice leaves them out. In memory, so a restart can repeat a notice. */
const toldRows = new Set<number>();

/** One line per failed digest: its rows share `failedAt`. */
export function failureNotice(rows: readonly FailedAlert[], timeZone: string): string {
  const date = new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short" });
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const when = (at: number) => `${date.format(at)} ${clock.format(at)}`;
  const digests = [...Map.groupBy(rows, (r) => r.failedAt)].sort(([a], [b]) => a - b);
  return [
    "⚠️ **Alerts not delivered**",
    ...digests.map(([failedAt, failed]) => {
      const groups = [...Map.groupBy(failed, (r) => digestHeading(r.watcherType))].map(([heading, g]) => `${heading} ${g.length}`);
      const from = Math.min(...failed.map((r) => r.queuedAt));
      // As code on one line, so nothing in an error text reads as formatting.
      const error = (failed[0]!.lastError ?? "unknown").replace(/[`\s]+/g, " ").trim().slice(0, 200);
      return `${groups.join(", ")}\nheld from ${when(from)} to ${when(failedAt)}${
        failed.some((r) => r.unanswered) ? "\nThe digest may not have arrived: its send never reported back." : ""
      }\nLast error: \`${error}\``;
    }),
  ].join("\n\n");
}

interface SendAnswer {
  counts: boolean;
  /** Epoch ms, when Telegram asked for a wait. */
  retryAt: number | null;
}

/** No answer, 429 and 5xx say nothing about the message, so they are retried without limit. */
function readSendError(err: unknown, answeredAt: number): SendAnswer {
  if (err instanceof HttpError) return { counts: false, retryAt: null };
  if (!(err instanceof GrammyError)) return { counts: true, retryAt: null };
  const wait = err.parameters?.retry_after;
  return { counts: err.error_code !== 429 && err.error_code < 500, retryAt: wait ? answeredAt + wait * 1000 : null };
}

function pushActivity(type: "system" | "error", text: string, botName: string, userId: string): void {
  try {
    activityLog.push(type, text, { userId, botName });
  } catch (err) {
    log.error("Could not log an activity event: {error}", { botName, error: errText(err) });
  }
}

/** What this process knows about a send and has not written yet. */
interface WaitingWrite {
  userId: string;
  what: string;
  /** Run in order; a finished step is removed, so none runs twice. */
  steps: (() => Promise<unknown>)[];
  rounds: number;
  busy: boolean;
}

/** By bot. In memory: after a restart the stale sweep reports the rows instead. */
const waitingWrites = new Map<string, Set<WaitingWrite>>();

/** Whether the bot, or one of its owners, has a write waiting, also one being tried right now. */
function writesWaiting(botName: string, userId?: string): boolean {
  return [...(waitingWrites.get(botName) ?? [])].some((w) => userId === undefined || w.userId === userId);
}

/** Write down how a send went. If the database is away, the write waits for the bot's next digest
 *  step; until it is done the owner gets nothing new and the bot's claims are not swept. */
async function writeAfterSend(botName: string, userId: string, what: string, steps: WaitingWrite["steps"]): Promise<void> {
  const write: WaitingWrite = { userId, what, steps, rounds: 0, busy: false };
  waitingWrites.set(botName, (waitingWrites.get(botName) ?? new Set()).add(write));
  await tryWrite(botName, write);
}

/** One try of a write; returns when it is over, or when one of its queries has had no answer in time. */
async function tryWrite(botName: string, write: WaitingWrite): Promise<void> {
  if (write.busy) return; // an overlapping tick has it
  write.busy = true;
  write.rounds++;
  await new Promise<void>((resolve) => void runSteps(botName, write, resolve).then(resolve));
}

/** Four quick tries, since a watcher being deleted can deadlock with a write. A query that never settles
 *  would hold its owner, the sweep and the tick for good, so they go on without it. It cannot be called
 *  back, so nothing is tried beside it: if it comes through, the steps after it run, and if it fails
 *  after all, the write waits again. A late one changes no row that has moved on: it matches on the
 *  claim, or on a notice's reservation. Storing the message is a plain insert and always takes effect.
 *  Never throws. */
async function runSteps(botName: string, write: WaitingWrite, goOn: () => void): Promise<void> {
  const waiting = waitingWrites.get(botName)!;
  for (let attempt = 1; write.steps.length > 0; ) {
    const timer = setTimeout(() => {
      waiting.delete(write);
      log.error("Could not {what} yet: the database has not answered for {seconds} s, going on without it", {
        botName, userId: write.userId, what: write.what, seconds: WRITE_ANSWER_MS / 1000,
      });
      goOn();
    }, WRITE_ANSWER_MS);
    try {
      await write.steps[0]!();
      write.steps.shift();
    } catch (err) {
      waiting.add(write);
      if (attempt < 4) {
        await Bun.sleep(50 * attempt++);
        continue;
      }
      const { userId, what, rounds } = write;
      // An error that never ends, such as a missing column, must not stop the owner's digests for good.
      const givenUp = rounds >= MAX_WRITE_ROUNDS;
      if (rounds === 1 || givenUp) {
        log.error("Could not {what}, {next}: {error}", {
          botName, userId, what, next: givenUp ? "given up" : "will try again on the next tick", error: errText(err),
        });
      }
      if (givenUp) break;
      write.busy = false;
      return;
    } finally {
      clearTimeout(timer);
    }
  }
  waiting.delete(write);
}

/** Consecutive failures by what failed. In memory: a restart logs the next one again. */
const failures = new Map<string, number>();
let missingTableLogged = false;

/** The first failure, then one in 60: a retry comes every minute. A wait Telegram asks for is always
 *  logged, with its end: no retry comes before that, so no other line would explain the silence. */
function logFailure(key: string, err: unknown, retryAt: number | null = null): void {
  const n = (failures.get(key) ?? 0) + 1;
  failures.set(key, n);
  if (retryAt !== null) {
    log.error("Alert digest: {key} must wait until {until} ({n} in a row): {error}", { key, n, until: new Date(retryAt).toISOString(), error: errText(err) });
  } else if (n % 60 === 1) log.error("Alert digest: {key} failed ({n} in a row): {error}", { key, n, error: errText(err) });
}

async function guarded(key: string, work: () => Promise<void>, onError?: (err: unknown) => void): Promise<void> {
  try {
    await work();
    failures.delete(key);
  } catch (err) {
    onError?.(err);
    if ((err as { code?: unknown } | null)?.code !== "42P01") return logFailure(key, err);
    if (!missingTableLogged) log.error("The held_alerts table is missing, so no digest is sent: run bun run db:migrate");
    missingTableLogged = true;
  }
}

/** For what only decides the sound: an error is logged and costs the silence, never the digest. */
async function orLogged<T>(key: string, fallback: T, read: () => T | Promise<T>): Promise<T> {
  try {
    const value = await read();
    failures.delete(key);
    return value;
  } catch (err) {
    logFailure(key, err);
    return fallback;
  }
}

/** A zone the runtime does not know must not keep alerts in the queue for good. */
async function ownerSettings(userId: string): Promise<UserSettings> {
  const settings = await getUserSettings(userId);
  return { ...settings, timezone: knownTimeZone(settings.timezone) };
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));
