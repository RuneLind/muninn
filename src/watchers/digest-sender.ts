/**
 * The digest step of a scheduler tick: sends each owner's held alerts once a slot has passed, and
 * one notice about alerts that could not be sent. Runs for every bot, so alerts held before the
 * switch was removed still go out. It never throws.
 *
 * Until Telegram has the message every error gives the claim back; from then on none does, so a
 * digest is never sent twice.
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
  markHeldAlertsFailed,
  markHeldAlertsSent,
  releaseHeldAlerts,
  reserveFailureNotice,
  settleFailureNotice,
  type ClaimedAlert,
  type FailedAlert,
} from "../db/held-alerts.ts";
import { saveMessage } from "../db/messages.ts";
import { getScheduledTasksForUser } from "../db/scheduled-tasks.ts";
import { getActiveThreadId } from "../db/threads.ts";
import { getUserSettings } from "../db/user-settings.ts";
import { getLog } from "../logging.ts";
import { activityLog } from "../observability/activity-log.ts";
import { buildAlertDigest, digestHeading, type AlertDigest } from "./alert-digest.ts";
import { digestSlots } from "./alert-route.ts";
import { briefingFollows, latestSlot, startOfLocalDay } from "./digest-slots.ts";
import { inQuietHours } from "./quiet-hours.ts";

const log = getLog("watchers", "digest");

/** Longer than grammY's 500 s request timeout, for a claim and for a notice's reservation. */
const SEND_GIVE_UP_MS = 10 * 60_000;
/** Refusals by Telegram, or errors of our own, before a digest or a notice is given up. */
const MAX_ATTEMPTS = 5;

interface DueOwner {
  userId: string;
  timeZone: string;
  /** Null: nothing to send but a notice. `slotAt` is null with the switch off. */
  digest: { before: number; slotAt: number | null } | null;
  notice: boolean;
}

/** Whether {@link sendDueDigests} has work now. Two or three small queries on an idle minute. */
export async function hasDigestWork(botConfig: BotConfig, now = Date.now()): Promise<boolean> {
  return (await dueOwners(botConfig, now)).length > 0;
}

export async function sendDueDigests(api: Pick<Api, "sendMessage">, botConfig: BotConfig, now = Date.now()): Promise<void> {
  for (const owner of await dueOwners(botConfig, now)) {
    if (owner.digest) await guarded(`${botConfig.name} digest ${owner.userId}`, () => sendDigest(api, botConfig.name, owner, owner.digest!, now));
    if (owner.notice) await guarded(`${botConfig.name} notice ${owner.userId}`, () => sendFailureNotice(api, botConfig.name, owner, now));
  }
}

async function dueOwners(botConfig: BotConfig, now: number): Promise<DueOwner[]> {
  const botName = botConfig.name;
  const due: DueOwner[] = [];
  await guarded(`${botName} queue`, async () => {
    const stale = await failStaleHeldAlerts(botName, SEND_GIVE_UP_MS);
    if (stale > 0) log.error("{count} held alert(s) failed: their digest never reported back", { botName, count: stale });
    const queued = await listOwnersWithDueAlerts(botName, now);
    const failed = await listOwnersWithFailedAlerts(botName);
    const slots = digestSlots(botConfig);
    for (const userId of new Set([...queued, ...failed])) {
      await guarded(`${botName} due ${userId}`, async () => {
        const settings = await getUserSettings(userId);
        const timeZone = knownTimeZone(settings.timezone);
        if (inQuietHours({ ...settings, timezone: timeZone }, new Date(now))) return;
        const slotAt = slots && latestSlot(slots, timeZone, now);
        const before = slotAt ?? now;
        const hasDigest = queued.includes(userId) && (slotAt === null || (await listOwnersWithDueAlerts(botName, before)).includes(userId));
        const notice = failed.includes(userId);
        if (hasDigest || notice) due.push({ userId, timeZone, digest: hasDigest ? { before, slotAt } : null, notice });
      });
    }
  });
  return due;
}

async function sendDigest(
  api: Pick<Api, "sendMessage">,
  botName: string,
  { userId, timeZone }: DueOwner,
  { before, slotAt }: { before: number; slotAt: number | null },
  now: number,
): Promise<void> {
  // The briefing's own buzz covers both.
  const silent = slotAt !== null && (await getScheduledTasksForUser(userId, botName)).some((t) => briefingFollows(slotAt, t));
  const claimed = await claimHeldAlerts(botName, userId, before);
  if (claimed.length === 0) return;

  let digest: AlertDigest;
  let telegramMessageId: number | undefined;
  const key = `${botName} send ${userId}`;
  try {
    const listedUrls = await listAlertUrlsListedSince(botName, userId, startOfLocalDay(timeZone, now));
    digest = buildAlertDigest({ rows: claimed, listedUrls, slotAt: slotAt ?? now, timeZone });
    if (digest.markdown !== null) {
      telegramMessageId = await sendTelegramMarkdown(api, userId, digest.markdown, { botName, name: "alert digest" }, { silent });
    }
  } catch (err) {
    logFailure(key, err);
    await giveBack(claimed, err, now);
    return;
  }
  failures.delete(key);

  // First, and alone: until the rows are closed, the stale sweep would report this digest as lost.
  const closed = await writeWithRetry("close the sent alerts", () => markHeldAlertsSent(digest.placed));
  if (closed !== null && closed < claimed.length) {
    log.warn("Digest to {userId}: {closed} of {count} alert(s) closed", { botName, userId, closed, count: claimed.length });
  }
  if (digest.markdown === null) {
    log.info("Digest to {userId} not sent: its {count} alert(s) were all listed earlier today", { botName, userId, count: claimed.length });
    return;
  }
  await saveProactive(botName, userId, digest.markdown, "watcher:digest", telegramMessageId!, (id) => linkHeldAlertsToMessage(claimed, id));
  pushActivity("system", `Alert digest sent: ${claimed.length} alert(s)`, botName, userId);
  log.info("Digest of {count} alert(s) sent to user {userId}", { botName, userId, count: claimed.length, silent });
}

/** Release a claim whose digest did not get out, and fail the rows that have had their last attempt. */
async function giveBack(claimed: ClaimedAlert[], err: unknown, now: number): Promise<void> {
  const { counts, retryAt } = readSendError(err, now);
  const spent = (r: ClaimedAlert) => counts && r.attempts + 1 >= MAX_ATTEMPTS;
  const error = errText(err);
  await writeWithRetry("fail the alerts", () => markHeldAlertsFailed(claimed.filter(spent), error));
  await writeWithRetry("release the alerts", () =>
    releaseHeldAlerts(claimed.filter((r) => !spent(r)), { error, countAttempt: counts, retryAt }));
}

async function sendFailureNotice(api: Pick<Api, "sendMessage">, botName: string, { userId, timeZone }: DueOwner, now: number): Promise<void> {
  const reserved = await reserveFailureNotice(botName, userId, SEND_GIVE_UP_MS);
  if (reserved.rows.length === 0) return;
  const key = `${botName} send notice ${userId}`;
  let markdown: string;
  let telegramMessageId: number;
  try {
    markdown = failureNotice(reserved.rows, timeZone);
    telegramMessageId = await sendTelegramMarkdown(api, userId, markdown, { botName, name: "failed digest notice" });
  } catch (err) {
    logFailure(key, err);
    const { counts, retryAt } = readSendError(err, now);
    const ended = await writeWithRetry("settle the notice", () =>
      settleFailureNotice(reserved, { countAttempt: counts, maxAttempts: MAX_ATTEMPTS, retryAt }));
    if (ended) pushActivity("error", `${ended} alert(s) were not delivered, and the notice about them was refused: ${errText(err)}`, botName, userId);
    return;
  }
  failures.delete(key);
  await writeWithRetry("settle the notice", () => settleFailureNotice(reserved, "sent"));
  await saveProactive(botName, userId, markdown, "watcher:health", telegramMessageId);
  pushActivity("error", `${reserved.rows.length} alert(s) were not delivered: notice sent`, botName, userId);
}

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

/** No answer, 429 and 5xx say nothing about the message, so they are retried without limit. */
function readSendError(err: unknown, now: number): { counts: boolean; retryAt: number | null } {
  if (err instanceof HttpError) return { counts: false, retryAt: null };
  if (!(err instanceof GrammyError)) return { counts: true, retryAt: null };
  const wait = err.parameters?.retry_after;
  return { counts: err.error_code !== 429 && err.error_code < 500, retryAt: wait ? now + wait * 1000 : null };
}

/** The message is on the phone by now, so a failed save is logged and nothing more. */
async function saveProactive(
  botName: string, userId: string, content: string, source: string, telegramMessageId: number, then?: (id: string) => Promise<unknown>,
): Promise<void> {
  try {
    const threadId = await getActiveThreadId(userId, botName);
    const id = await saveMessage({
      userId, botName, role: "assistant", content, source, platform: "telegram", threadId, telegramChatId: userId, telegramMessageId,
    });
    await then?.(id);
  } catch (err) {
    log.error("Could not store the sent {source} message: {error}", { botName, userId, source, error: errText(err) });
  }
}

function pushActivity(type: "system" | "error", text: string, botName: string, userId: string): void {
  try {
    activityLog.push(type, text, { userId, botName });
  } catch (err) {
    log.error("Could not log an activity event: {error}", { botName, error: errText(err) });
  }
}

/** A queue write after a send, tried again at once: a watcher being deleted can deadlock with it.
 *  Null when every try failed; the stale sweep then reports the rows. */
async function writeWithRetry(what: string, write: () => Promise<number>): Promise<number | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write();
    } catch (err) {
      if (attempt < 4) {
        await Bun.sleep(50 * attempt);
        continue;
      }
      log.error("Could not {what}: {error}", { what, error: errText(err) });
      return null;
    }
  }
}

/** Consecutive failures by what failed. In memory: a restart logs the next one again. */
const failures = new Map<string, number>();
let missingTableLogged = false;

/** The first failure, then one in 60: a retry comes every minute. */
function logFailure(key: string, err: unknown): void {
  const n = (failures.get(key) ?? 0) + 1;
  failures.set(key, n);
  if (n % 60 === 1) log.error("Alert digest: {key} failed ({n} in a row): {error}", { key, n, error: errText(err) });
}

async function guarded(key: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
    failures.delete(key);
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code !== "42P01") return logFailure(key, err);
    if (!missingTableLogged) log.error("The held_alerts table is missing, so no digest is sent: run bun run db:migrate");
    missingTableLogged = true;
  }
}

/** A zone the runtime does not know must not keep alerts in the queue for good. */
function knownTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone });
    return timeZone;
  } catch {
    return "Europe/Oslo";
  }
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));
