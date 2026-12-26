/**
 * One day of a bot, for the front page: what was saved, what is new and what waits. Put together by
 * rules from what muninn has: no model is asked but the small local one that compares headlines. Each
 * part reads its own source. One that cannot be read is null, and the alerts have `heldUnread` and
 * `sentUnread`, so the page is never an error. The page itself: `src/dashboard/views/day-page.ts`.
 */
import { basename, extname, join } from "node:path";
import { generateEmbedding } from "../ai/embeddings.ts";
import type { BotConfig } from "../bots/config.ts";
import { getBotDefaultUser } from "../db/chat-preferences.ts";
import { listAlertsQueued, type QueuedAlert } from "../db/held-alerts.ts";
import { listAlertsSentAtOnce, type SentAlerts } from "../db/messages.ts";
import { countFailedRuns } from "../db/traces.ts";
import { getUserSettings } from "../db/user-settings.ts";
import { listSourcePagesAdded, listWikiProposalsByStatus, type AddedSourcePage } from "../db/wiki-proposals.ts";
import { isCalendarDay } from "../format/calendar-day.ts";
import { plainText } from "../format/claims.ts";
import { parseBlocks } from "../format/markdown-ast.ts";
import { sentenceBreaks } from "../format/report-top.ts";
import { getLog } from "../logging.ts";
import { shortCode } from "../observability/logged-error.ts";
import { frameUrlPath } from "../summaries/frames.ts";
import { loadSlideText, type SlideLine } from "../summaries/slide-text.ts";
import { byScore, countPosts, failedTestRun, linkKey, MAIL_FROM, type DigestAlert } from "../watchers/alert-digest.ts";
import { knownTimeZone, localDay, startOfDay } from "../watchers/digest-slots.ts";
import { findStories, hasStory, type Embed } from "../watchers/digest-stories.ts";
import { readAlerts } from "../watchers/format-alerts.ts";
import { addDays } from "../wiki/work-map/theme-digest.ts";
import { bestSlide, countFigures } from "./best-slide.ts";
import { atWord, firstSentences, opening, watchUrl } from "./caption.ts";
import { pickBestSave, readPage, savedVideo, titleAndBody, type Save } from "./saves.ts";

const log = getLog("today", "day");

const LEAD_TEXT = 420;
const CARD_TEXT = 190;
const LINE_TEXT = 160;
const TITLE_TEXT = 200;
const DAY_MS = 86_400_000;
/** As long as a digest counts a story as told. */
const TOLD_DAYS = 7;
/** How long one source may take before it counts as failed. */
const SOURCE_LIMIT_MS = 4_000;

export interface DaySlide {
  /** Its address on this server. */
  picture: string;
  second: number;
  /** The video at that second. */
  watch: string;
}

export interface DaySave {
  title: string;
  text: string;
  /** Null when the wiki has no page of it, or none that can be read on this machine. */
  relPath: string | null;
  /** Why it has none. */
  noPage: "waiting" | "gone" | null;
  url: string | null; // http(s)
  savedAt: number; // epoch ms
  slide: DaySlide | null;
}

export interface DayStory {
  headline: string;
  url: string | null; // http(s)
  posts: number;
  /** At most three. */
  accounts: string[];
}

export interface DayNews {
  /** Stories no message of the seven days before has told, the most posts first. */
  fresh: DayStory[];
  told: DayStory[];
  /** False when only the links decided what is one story, and what is told. */
  compared: boolean;
  anthropic: { headline: string; url: string | null }[];
}

export interface DayMail {
  /** "" when the alert does not name one. */
  sender: string;
  text: string;
}

export interface DayAlerts {
  urgent: DayMail[];
  mails: DayMail[];
  /** Mails about failed test runs. */
  failedRuns: number;
  /** What other watchers found, by the watcher's name. */
  others: { from: string; text: string }[];
  /** Alerts that went out and that the page cannot list. */
  unlisted: number;
  /** Which alerts could not be read: those held for a digest, or those sent at once. */
  heldUnread: boolean;
  sentUnread: boolean;
}

export interface Day {
  day: string; // "2026-12-25"
  /** The owner's date now. */
  now: string;
  today: boolean;
  previous: string;
  next: { day: string; today: boolean } | null;
  timeZone: string;
  saves: { lead: DaySave | null; also: DaySave[] } | null;
  news: DayNews | null;
  /** Set when the news of this day is deleted by now: after how many days that is. */
  newsKeptDays: number | null;
  alerts: DayAlerts;
  /** The names of the pages whose draft waits, and how many drafts each has; empty on an older day. */
  drafts: { name: string; drafts: number }[] | null;
  /** How many runs failed in the last 24 hours. */
  failedRuns: number | null;
  lateWatchers: number | null;
}

/** Where a day comes from. Tests pass their own. */
export interface DaySources {
  /** The bot's owner and their time zone. */
  owner(botName: string): Promise<{ userId: string | null; timeZone: string }>;
  saves(botName: string, from: number, to: number): Promise<AddedSourcePage[]>;
  page(path: string): Promise<string | null>;
  slides: typeof loadSlideText;
  alerts: typeof listAlertsQueued;
  sentAtOnce: typeof listAlertsSentAtOnce;
  drafts(botName: string): Promise<string[]>;
  failedRuns(): Promise<number>;
  lateWatchers(): Promise<number>;
  embed: Embed;
}

const MAX_VECTORS = 2_000;

/** Keeps each headline's vector, the oldest ones out first: the model takes milliseconds for each. The promise is
 *  kept, so two pages at once share the work; one that gives no vector is asked for again. */
export function rememberVectors(embed: Embed, max = MAX_VECTORS): Embed {
  const known = new Map<string, Promise<number[] | null>>();
  return async (text) => {
    const vector = known.get(text) ?? embed(text);
    known.delete(text);
    known.set(text, vector);
    if (known.size > max) known.delete(known.keys().next().value!);
    const found = await vector.catch((err) => {
      forget();
      throw err;
    });
    if (!found) forget();
    return found;

    function forget() {
      if (known.get(text) === vector) known.delete(text);
    }
  };
}

export const daySources: Omit<DaySources, "lateWatchers"> = {
  owner: async (botName) => {
    const userId = await getBotDefaultUser(botName);
    return { userId, timeZone: userId === null ? "Europe/Oslo" : (await getUserSettings(userId)).timezone };
  },
  saves: (botName, from, to) => listSourcePagesAdded(botName, from, to, "saved"),
  page: readPage,
  slides: loadSlideText,
  alerts: listAlertsQueued,
  sentAtOnce: listAlertsSentAtOnce,
  drafts: async (botName) => (await listWikiProposalsByStatus(botName, "draft")).map((p) => p.targetPath),
  failedRuns: countFailedRuns,
  embed: rememberVectors((text) => generateEmbedding(text)),
};

/** What the log says of an error: only its kind, because its text can hold a page's name or a subject. */
function kindOf(err: unknown): string {
  const { name, code } = (err ?? {}) as { name?: unknown; code?: unknown };
  return [name, code].map(shortCode).filter(Boolean).join(" ") || "error";
}

async function inTime<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("no answer in time"), { code: "late" })), SOURCE_LIMIT_MS);
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

export interface DayRequest {
  bot: Pick<BotConfig, "name"> & { wikiDir: string };
  /** As written in the address; anything but a date gives the default. */
  wanted?: string;
  now: number;
  newsDays: number;
}

export async function assembleDay({ bot, wanted, now, newsDays }: DayRequest, sources: DaySources): Promise<Day> {
  /** Null when `read` fails or takes too long. */
  const part = async <T>(name: string, read: () => Promise<T>): Promise<T | null> => {
    try {
      return await inTime(read());
    } catch (err) {
      const kind = kindOf(err);
      log.warn("The day's {part} could not be read: {kind}", { botName: bot.name, part: name, kind });
      return null;
    }
  };

  const owner = await part("owner", () => sources.owner(bot.name));
  const timeZone = knownTimeZone(owner?.timeZone ?? "");
  const today = localDay(now, timeZone);
  const yesterday = addDays(today, -1);
  const savesOf = async (day: string) => {
    const rows = await part("saves", () => sources.saves(bot.name, startOfDay(day, timeZone), startOfDay(addDays(day, 1), timeZone)));
    if (!rows) return null;
    const unread: string[] = [];
    const saves = await Promise.all(rows.map((row) => readSave(row, bot.wikiDir, sources, unread)));
    if (unread.length > 0) log.warn("{count} page(s) or slide file(s) of the day's saves could not be read: {codes}", { botName: bot.name, count: unread.length, codes: [...new Set(unread)].join(", ") });
    return saves;
  };

  // `Date.UTC` reads a year under 100 as 19xx.
  let day = wanted && isCalendarDay(wanted) && wanted >= "1000" ? (wanted > today ? today : wanted) : null;
  let saves: Awaited<ReturnType<typeof savesOf>> | undefined;
  if (day === null) {
    saves = await savesOf(today);
    day = saves?.some((s) => s.shown.relPath !== null) ? today : yesterday;
    // One that has just failed is not waited for a second time.
    if (day !== today && saves) saves = undefined;
  }
  if (saves === undefined) saves = await savesOf(day);

  const from = startOfDay(day, timeZone);
  const to = startOfDay(addDays(day, 1), timeZone);
  // Without an owner nothing says whose alerts these are, and nobody is shown another person's mails.
  const userId = owner?.userId ?? null;
  const ofOwner = async <T>(name: string, read: (userId: string) => Promise<T>) => (userId === null ? null : part(name, () => read(userId)));
  const [held, sent, drafts, failedRuns, lateWatchers] = await Promise.all([
    ofOwner("held alerts", (id) => sources.alerts(bot.name, id, startOfDay(addDays(day, -TOLD_DAYS), timeZone), to)),
    ofOwner("sent alerts", (id) => sources.sentAtOnce(bot.name, id, from, to)),
    day >= yesterday ? part("drafts", () => sources.drafts(bot.name)) : [],
    part("failed runs", sources.failedRuns),
    part("watchers", sources.lateWatchers),
  ]);
  const rows = held?.filter((r) => r.queuedAt >= from) ?? [];
  let news: DayNews | null = null;
  if (held) {
    const { stories, notCompared } = await findStories(rows, held.filter((r) => r.queuedAt < from && r.placement === "line" && hasStory(r)), sources.embed);
    const kind = notCompared && kindOf(notCompared.error);
    if (kind) log.warn("The day's headlines were not compared: {kind}", { botName: bot.name, kind });
    const shown = stories
      .map(({ posts, told }) => ({ told, posts: posts.toSorted(byScore) }))
      .toSorted((a, b) => countPosts(b.posts) - countPosts(a.posts) || byScore(a.posts[0]!, b.posts[0]!));
    news = {
      fresh: shown.filter((s) => !s.told).map((s) => storyOf(s.posts)),
      told: shown.filter((s) => s.told).map((s) => storyOf(s.posts)),
      compared: !notCompared,
      anthropic: anthropicOf(rows),
    };
  }
  const next = addDays(day, 1);
  return {
    day,
    now: today,
    today: day === today,
    previous: addDays(day, -1),
    next: day === today ? null : { day: next, today: next === today },
    timeZone,
    saves: saves && leadAndRest(saves),
    news,
    newsKeptDays: held && rows.length === 0 && from < now - newsDays * DAY_MS ? newsDays : null,
    alerts: { ...alertsOf(rows, sent ?? []), heldUnread: held === null, sentUnread: sent === null },
    drafts: drafts && [...Map.groupBy(drafts, pageName)].map(([name, same]) => ({ name, drafts: same.length })),
    failedRuns,
    lateWatchers,
  };
}

const pageName = (path: string) => basename(path, extname(path));

/** A title or a headline as plain text; as it is when nothing is left of it without its marks. */
const titleText = (raw: string) => atWord(plainText(raw) || raw.trim(), TITLE_TEXT);

/** A title or an id from stored JSON, which can hold anything. */
const stored = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const httpUrl = (url: string | null | undefined): string | null =>
  url && URL.canParse(url) && /^https?:$/.test(new URL(url).protocol) ? new URL(url).href : null;

interface ReadSave {
  shown: DaySave;
  body: string;
  /** What `pickBestSave` judges; null without a page or without text on its slides. */
  rated: Save | null;
}

/** A page or a slide file that cannot be read costs only itself; its error's kind goes to `unread`. */
async function readSave({ targetPath, doc, addedAt, status }: AddedSourcePage, wikiDir: string, sources: DaySources, unread: string[]): Promise<ReadSave> {
  const failed = (err: unknown) => void unread.push(kindOf(err));
  const url = httpUrl(doc?.url);
  const video = savedVideo(doc?.url ?? "");
  const [markdown, slides] = await Promise.all([
    status === "applied" ? inTime(sources.page(join(wikiDir, targetPath))).catch(failed) : null,
    video ? inTime(sources.slides(video.source, video.id, undefined, failed)).catch(failed) : null,
  ]);
  const second = slides ? bestSlide(slides) : null;
  const slide = video && second !== null ? { picture: frameUrlPath(video.source, video.id, second), second, watch: watchUrl(video, second) } : null;
  if (markdown == null) {
    const title = titleText(stored(doc?.title) || pageName(targetPath));
    return { shown: { title, text: "", relPath: null, noPage: status === "applied" ? "gone" : "waiting", url, savedAt: addedAt, slide }, body: "", rated: null };
  }
  const page = titleAndBody(markdown, targetPath);
  return {
    shown: { title: titleText(page.title), text: opening(parseBlocks(page.body)), relPath: targetPath, noPage: null, url, savedAt: addedAt, slide },
    body: page.body,
    rated: video && slides && slides.size > 0 ? { video, docId: stored(doc?.docId), addedAt, slides, ...page } : null,
  };
}

/** The lead is the best save by its slide, or by the figures on its page when no save has a slide. */
function leadAndRest(saves: readonly ReadSave[]): { lead: DaySave | null; also: DaySave[] } {
  const best = pickBestSave(saves.flatMap((s) => s.rated ?? []))?.save;
  const lead = saves.find((s) => best && s.rated === best)
    ?? saves.filter((s) => s.shown.relPath !== null).toSorted((a, b) => countFigures(b.body) - countFigures(a.body) || b.shown.savedAt - a.shown.savedAt)[0];
  const rank = ({ slide, relPath }: DaySave) => (relPath === null ? 2 : slide === null ? 1 : 0);
  const cut = (s: DaySave, max: number) => ({ ...s, text: firstSentences(s.text, max) });
  return {
    lead: lead ? cut(lead.shown, LEAD_TEXT) : null,
    also: saves.filter((s) => s !== lead).map((s) => cut(s.shown, CARD_TEXT)).toSorted((a, b) => rank(a) - rank(b) || b.savedAt - a.savedAt),
  };
}

/** `posts` with the best score first. */
function storyOf(posts: readonly DigestAlert[]): DayStory {
  // `x.com/i/status/…` is a post's address without its account.
  const accounts = posts.map(({ url }) => /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/(?!i\/)(\w+)\/status\//i.exec(url ?? "")?.[1]).filter((name) => name !== undefined);
  return { headline: titleText(posts[0]!.headline!), url: httpUrl(posts[0]!.url), posts: countPosts(posts), accounts: [...new Set(accounts)].slice(0, 3) };
}

function anthropicOf(rows: readonly QueuedAlert[]): DayNews["anthropic"] {
  const seen = new Set<string>();
  return rows
    .filter((r) => r.watcherType === "anthropic" && r.headline?.trim() && (!r.url || (!seen.has(linkKey(r.url)) && !!seen.add(linkKey(r.url)))))
    .map((r) => ({ headline: titleText(r.headline!), url: httpUrl(r.url) }));
}

/** The alerts that are no news: the held rows, and those that were sent at once and stand only in `messages`. */
function alertsOf(rows: readonly QueuedAlert[], sent: readonly SentAlerts[]): Omit<DayAlerts, "heldUnread" | "sentUnread"> {
  const found: (DayMail & { at: number; urgent: boolean; failedRun: boolean })[] = [];
  const others: DayAlerts["others"] = [];
  let unlisted = 0;
  for (const r of rows) {
    if (r.watcherType === "email") {
      const said = mailOf(r.body);
      found.push({ at: r.queuedAt, urgent: r.urgency === "high", failedRun: failedTestRun(r) !== null, sender: senderName(r.sender ?? "") || said.sender, text: r.subject?.trim() || said.text });
    } else if (r.watcherType !== "x" && r.watcherType !== "anthropic") {
      const text = plainText(r.headline?.trim() || r.body);
      others.push({ from: r.watcherName, text: atWord(text.slice(0, sentenceBreaks(text)[0]), LINE_TEXT) });
    } else if (!r.headline?.trim()) unlisted++;
  }
  for (const { watcherType, content, createdAt } of sent) {
    const alerts = readAlerts(content);
    if (watcherType !== "email") unlisted += alerts.length;
    else for (const { urgency, text } of alerts) {
      const mail = mailOf(text);
      found.push({ at: createdAt, urgent: urgency === "high", failedRun: tellsOfFailedRun(mail), ...mail });
    }
  }
  found.sort((a, b) => a.at - b.at);
  const mail = ({ sender, text }: DayMail): DayMail => ({ sender: atWord(sender, LINE_TEXT), text: atWord(text, LINE_TEXT) });
  return {
    urgent: found.filter((m) => m.urgent).map(mail),
    mails: found.filter((m) => !m.urgent && !m.failedRun).map(mail),
    failedRuns: found.filter((m) => !m.urgent && m.failedRun).length,
    others,
    unlisted,
  };
}

/** «**Fra:** Name — text», as the mail watcher writes it. Its oldest messages have `<b>` for the stars. */
function mailOf(alert: string): DayMail & { fromGitHub: boolean } {
  const markdown = /^\s*<b>/i.test(alert) ? alert.replace(/<\/?b>/gi, "**") : alert;
  const text = plainText(markdown.replace(MAIL_FROM, ""));
  const [, sender, rest] = (MAIL_FROM.test(markdown) && /^(.+?) [—–] (.+)$/.exec(text)) || [];
  return { sender: senderName(sender ?? ""), text: rest ?? text, fromGitHub: /github/i.test(sender ?? "") };
}

/** The name in «Name <address>», or the address when there is no name. */
const senderName = (raw: string) => raw.replace(/\s*<[^<>]*>|"/g, "").trim() || raw.replace(/[<>"]/g, "").trim();

/** One of `words` as a whole word; `\b` would end one at an «å». */
const word = (words: string) => `(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`;
const RUN = "CI|runs?|kjøring(?:en|er|ene)?|workflow|tests?|testene|typecheck|build|bygg(?:et)?|jobs?|jobb(?:en)?";
const FAILED = "fail(?:ed|ing|s|ures?)?|feil(?:et|er|a|ede)?|rødt?|red";
const [CI_FAILED, RUN_FAILED] = ["CI", RUN].map((run) => new RegExp(`^(.*?${word(run)}.*?)${word(FAILED)}`, "iu")) as [RegExp, RegExp];
const WENT_WELL = new RegExp(word("pass(?:ed|es|ing)?|fix(?:ed|es)?|bestått|grønn|grønt|green|no|ingen|0"), "iu");
/** The beginning of a word. */
const RELEASE = /(?<!\p{L})(?:deploy|release|publish|utrull)/iu;

/** Whether a mail that stands only in a message is about a failed test run: what stands before its first mark names a run
 *  and then says that it failed. Only a mail from GitHub, or about an `[owner/repo]`, can name one without the word CI. */
function tellsOfFailedRun({ text, fromGitHub }: { text: string; fromGitHub: boolean }): boolean {
  // Titles and commit marks do not say what happened.
  const said = text.replace(/«[^»]*»|"[^"]*"|“[^”]*”|\([^()]*\)/g, "").trim();
  const what = said.replace(/^\[[\w.-]+\/[\w.-]+\]/, "");
  const before = (fromGitHub || what !== said ? RUN_FAILED : CI_FAILED).exec(what.split(/[:;,.!?]/)[0]!)?.[1];
  // «Run failed: Deploy - main»: the workflow's name can stand after the failing word, up to « - ».
  return before !== undefined && !WENT_WELL.test(before) && !RELEASE.test(before + what.split(" - ")[0]);
}
