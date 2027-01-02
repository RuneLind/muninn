/**
 * One day of a bot, for the front page: what was saved, what is new and what waits. Put together by
 * rules from what muninn has: no model is asked but the small local one that compares headlines. Each
 * part reads its own source, and one that cannot be read makes no error of the page: it is null, and the
 * alerts have `heldUnread`, `sentUnread` and `doneUnread`. Of the theme map and the shelf only the log says that they
 * failed. The page itself: `src/dashboard/views/day-page.ts`.
 */
import { basename, extname, join } from "node:path";
import { generateEmbedding } from "../ai/embeddings.ts";
import type { BotConfig } from "../bots/config.ts";
import { getBotOwner } from "../db/chat-preferences.ts";
import { listDoneAlerts, type AlertRef } from "../db/done-alerts.ts";
import { listAlertsQueued, type QueuedAlert } from "../db/held-alerts.ts";
import { listAlertsSentAtOnce, type SentAlerts } from "../db/messages.ts";
import { countFailedRuns } from "../db/traces.ts";
import { listDraftPathsInReview, listSourcePagesAdded, type AddedSourcePage } from "../db/wiki-proposals.ts";
import { isCalendarDay } from "../format/calendar-day.ts";
import { plainText } from "../format/claims.ts";
import { parseBlocks } from "../format/markdown-ast.ts";
import { sentenceBreaks } from "../format/report-top.ts";
import { getLog } from "../logging.ts";
import { loggedFacts } from "../observability/logged-error.ts";
import { frameUrlPath } from "../summaries/frames.ts";
import { loadSlideText, type SlideLine } from "../summaries/slide-text.ts";
import { bestPost, byScore, countPosts, failedTestRun, linkKey, MAIL_FROM, type DigestAlert } from "../watchers/alert-digest.ts";
import { knownTimeZone, localDay, startOfDay } from "../watchers/digest-slots.ts";
import { findStories, hasStory, type Embed } from "../watchers/digest-stories.ts";
import { readAlerts } from "../watchers/format-alerts.ts";
import { getWikiIndex, lastWikiIndex } from "../wiki/store.ts";
import { readMapFile } from "../wiki/work-map/map-file.ts";
import { addDays } from "../wiki/work-map/theme-digest.ts";
import type { ThemeMap } from "../wiki/work-map/theme-schema.ts";
import { WORK_MAP_FILE } from "../wiki/work-map/write.ts";
import { followedThemes, wikiNeeds, type Follows, type WikiNeed } from "./beside.ts";
import { bestSlide, countFigures } from "./best-slide.ts";
import { atWord, firstSentences, opening, withoutSourceLines } from "./caption.ts";
import { httpUrl, inTime } from "./facts.ts";
import { pickBestSave, readPage, savedVideo, titleAndBody, watchUrl, type Save } from "./saves.ts";
import type { Shelf, ShelfSources } from "./shelf.ts";

const log = getLog("today", "day");

const LEAD_TEXT = 420;
const CARD_TEXT = 190;
const SHELF_TEXT = 170;
const LINE_TEXT = 160;
const TITLE_TEXT = 200;
const DAY_MS = 86_400_000;
/** As long as a digest counts a story as told. */
const TOLD_DAYS = 7;
/**
 * When each step gives up, in ms from when the page was asked for. Each ends before the next, so a source that
 * never answers leaves time for what needs its answer: one second for the reads, a quarter for the files.
 * A read that hangs keeps its connection, and the pool has five. With one left, two reads at once would put one
 * behind a read that hangs. So the page asks in turns: the owner, the saves, the alerts, the counts.
 * The saves wait until the owner has answered or given up.
 */
const OWNER_END_MS = 3_500;
const READS_END_MS = 4_500;
const TODAYS_FILES_END_MS = 4_750;
const PAGE_END_MS = 5_000;
/** The alerts wait for late saves until here, which leaves them two seconds. */
const ALERTS_START_MS = 2_400;
/** The least a turn waits for the one before, and the most the counts wait for the alerts: longer, and loads close together fill the pool first. */
const TURN_MS = 250;
/** The page from the shelf always gets this long, also when the rest used all the time. */
const SHELF_MIN_MS = 500;
/** An older page is also read for the next load, behind this one, so its time is its own. */
const OLDER_PAGE_LIMIT_MS = 4_000;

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
  /** What marks it as done. */
  ref: AlertRef;
}

/** Without those the owner has marked as done, but for `failedRuns` and `unlisted`, which have no mark. */
export interface DayAlerts {
  urgent: DayMail[];
  mails: DayMail[];
  /** Held mails about failed test runs, by GitHub's own subject line. An urgent one is in `urgent`. */
  failedRuns: number;
  /** What other watchers found, by the watcher's name. */
  others: { from: string; text: string; ref: AlertRef }[];
  /** Alerts that went out and that the page cannot list. */
  unlisted: number;
  /** Which alerts could not be read: those held for a digest, or those sent at once. */
  heldUnread: boolean;
  sentUnread: boolean;
  /** The marks could not be read, so what is done is listed too. */
  doneUnread: boolean;
}

/** What came today and waits, in numbers, as today's own page lists it. `DayAlerts` says for both days what could not be read. */
export interface CameToday {
  urgent: number;
  mails: number;
  /** What other watchers found. */
  others: number;
}

/** An older page of the wiki that belongs to the day (`shelf.ts`). */
export interface DayShelf {
  title: string;
  text: string;
  relPath: string;
  saved: string; // "2026-09-12"
  slide: DaySlide | null;
  /** The headline it was picked by on a day without a lead; null when it was picked by the lead. */
  because: string | null;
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
  /** Only when no day was asked for and yesterday is shown, and not for a bot with no default user. */
  cameToday: CameToday | null;
  /** The names of the pages whose draft waits, and how many drafts each has; empty on an older day. */
  drafts: { name: string; drafts: number }[] | null;
  /** How many runs failed in the last 24 hours. */
  failedRuns: number | null;
  lateWatchers: number | null;
  /** From the wiki's theme map; nothing without one, or where the map cannot say it of this day. */
  follows: Follows | null;
  needs: WikiNeed[];
  /** The only part that can come later than the others. Null when nothing fits, or in time. It never rejects. */
  shelf: Promise<DayShelf | null>;
  /** No save of the day has a page, so the page from the shelf leads. Not so when one has a page that cannot be read here. */
  quiet: boolean;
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
  doneAlerts: typeof listDoneAlerts;
  drafts(botName: string): Promise<string[]>;
  failedRuns(): Promise<number>;
  /** As `failedRuns`, shared between pages (`sharedWhileRunning`). */
  lateWatchers(): Promise<number>;
  embed: Embed;
  /** Null when the wiki has no map, or one of another kind. */
  themeMap(wikiDir: string): Promise<ThemeMap | null>;
  /** The wiki as it was last read, and as it is now: reading it takes seconds, so the page never waits for that. */
  lastIndex: ShelfSources["lastIndex"];
  index: ShelfSources["index"];
  shelf: Shelf;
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

/** An older query is not shared. Counted from when it was asked for, so the load after a page that gave up may still join one asked for late. */
const SHARED_MS = 4_000;

/** One query for all who ask while it runs: on a table that does not answer, each page would leave one more behind.
 *  An old one can itself stand behind a query that hangs, so then one more is asked for, and never a third. */
export function sharedWhileRunning<T>(read: () => Promise<T>): () => Promise<T> {
  let running: { answer: Promise<T>; since: number } | null = null;
  let unanswered = 0;
  return () => {
    if (running && (unanswered > 1 || performance.now() - running.since < SHARED_MS)) return running.answer;
    unanswered++;
    const mine = { since: performance.now(), answer: read().finally(() => {
      unanswered--;
      if (running === mine) running = null;
    }) };
    running = mine;
    return mine.answer;
  };
}

export const daySources: Omit<DaySources, "lateWatchers" | "shelf"> = {
  owner: getBotOwner,
  saves: (botName, from, to) => listSourcePagesAdded(botName, from, to, "saved"),
  page: readPage,
  slides: loadSlideText,
  alerts: listAlertsQueued,
  sentAtOnce: listAlertsSentAtOnce,
  doneAlerts: listDoneAlerts,
  drafts: listDraftPathsInReview,
  failedRuns: sharedWhileRunning(countFailedRuns),
  embed: rememberVectors((text) => generateEmbedding(text)),
  themeMap: async (wikiDir) => {
    const text = await readPage(join(wikiDir, WORK_MAP_FILE));
    const stored = text === null ? null : readMapFile(text);
    if (text !== null && !stored) throw Object.assign(new Error("no map in the map file"), { code: "unreadable" });
    return stored?.kind === "themes" ? stored.map : null;
  },
  lastIndex: (wikiDir) => lastWikiIndex(wikiDir),
  index: (wikiDir) => getWikiIndex({ root: wikiDir }),
};

export interface DayRequest {
  bot: Pick<BotConfig, "name"> & { wikiDir: string };
  /** Where the bot's wiki is searched for the shelf, or null for nowhere. */
  collection: string | null;
  /** As written in the address; anything but a date gives the default. */
  wanted?: string;
  now: number;
  newsDays: number;
}

export async function assembleDay({ bot, collection, wanted, now, newsDays }: DayRequest, sources: DaySources): Promise<Day> {
  const begun = performance.now();
  const left = (end: number) => Math.max(0, begun + end - performance.now());
  /** Null when `read` fails or has not answered at `end`. */
  const part = async <T>(name: string, read: () => Promise<T>, end = READS_END_MS): Promise<T | null> => {
    try {
      return await inTime(read(), left(end));
    } catch (err) {
      log.warn("The day's {part} could not be read: {kind}", { botName: bot.name, part: name, kind: loggedFacts(err) });
      return null;
    }
  };

  // `Date.UTC` reads a year under 100 as 19xx.
  const wantedDay = wanted && isCalendarDay(wanted) && wanted >= "1000" ? wanted : null;
  const mapRead = part("theme map", () => sources.themeMap(bot.wikiDir));
  const owner = await part("owner", () => sources.owner(bot.name), OWNER_END_MS);
  const timeZone = knownTimeZone(owner?.timeZone ?? "");
  const today = localDay(now, timeZone);
  const yesterday = addDays(today, -1);
  // Finding one takes about as long as a query, and the page needs the same few again and again.
  const starts = new Map<string, number>();
  const startOf = (day: string) => {
    const at = starts.get(day) ?? startOfDay(day, timeZone);
    starts.set(day, at);
    return at;
  };
  const isOn = (day: string) => {
    const [from, to] = [startOf(day), startOf(addDays(day, 1))];
    return (at: number) => at >= from && at < to;
  };

  const asked = wantedDay !== null && wantedDay > today ? today : wantedDay;
  // With no day asked for it is today or yesterday. Both are read at once, so the choice costs no second wait.
  const first = asked ?? yesterday;
  const from = startOf(first);
  const to = startOf(addDays(asked ?? today, 1));
  const savedRead = part("saves", () => sources.saves(bot.name, from, to));
  // Without an owner nothing says whose alerts these are, and nobody is shown another person's mails.
  const userId = owner?.userId ?? null;
  const alertsTurn = inTime(savedRead, Math.max(left(ALERTS_START_MS), TURN_MS)).catch(() => {});
  const ofOwner = async <T>(name: string, read: (userId: string) => Promise<T>) => (userId === null ? null : alertsTurn.then(() => part(name, () => read(userId))));
  const heldRead = ofOwner("held alerts", (id) => sources.alerts(bot.name, id, startOf(addDays(first, -TOLD_DAYS)), to));
  const sentRead = ofOwner("sent alerts", (id) => sources.sentAtOnce(bot.name, id, from, to));
  // Unread, it hides nothing: a mail that is back is better than one that is lost.
  const doneRead = ofOwner("done alerts", (id) => sources.doneAlerts(bot.name, id, from, to));
  const countsTurn = alertsTurn.then(() => inTime(Promise.all([heldRead, sentRead, doneRead]), TURN_MS)).catch(() => {});
  const count = <T>(name: string, read: () => Promise<T>) => countsTurn.then(() => part(name, read, PAGE_END_MS));
  // With one connection left the first of the counts gets it.
  const lateWatchersRead = count("watchers", sources.lateWatchers);
  // How things are now, so nothing for an older day.
  const draftsRead = first >= yesterday ? count("drafts", () => sources.drafts(bot.name)) : [];
  const failedRunsRead = count("failed runs", sources.failedRuns);
  const saved = await savedRead;

  const savesOf = async (day: string, end: number) => {
    if (!saved) return null;
    const unread: string[] = [];
    const isDay = isOn(day);
    const saves = await Promise.all(saved.filter((row) => isDay(row.addedAt)).map((row) => readSave(row, bot.wikiDir, sources, left(end), unread)));
    if (unread.length > 0) log.warn("{count} page(s) or slide file(s) of the day's saves could not be read: {codes}", { botName: bot.name, count: unread.length, codes: [...new Set(unread)].join(", ") });
    return saves;
  };
  const isToday = isOn(today);
  // Without an added page yesterday is shown anyway, so no file of today is waited for.
  const todays = asked === null && saved?.some((row) => row.status === "applied" && isToday(row.addedAt)) ? await savesOf(today, TODAYS_FILES_END_MS) : null;
  const day = asked ?? (todays?.some((s) => s.shown.relPath !== null) ? today : yesterday);

  const isShown = isOn(day);
  const newsOf = async (held: readonly QueuedAlert[]): Promise<DayNews> => {
    const rows = held.filter((r) => isShown(r.queuedAt));
    const [toldFrom, toldTo] = [startOf(addDays(day, -TOLD_DAYS)), startOf(day)];
    const earlier = held.filter((r) => r.queuedAt >= toldFrom && r.queuedAt < toldTo && r.placement === "line" && hasStory(r));
    const { stories, notCompared } = await findStories(rows, earlier, (text) => inTime(sources.embed(text), left(PAGE_END_MS)));
    if (notCompared) log.warn("The day's headlines were not compared: {kind}", { botName: bot.name, kind: loggedFacts(notCompared.error) });
    const shown = stories.toSorted((a, b) => countPosts(b.posts) - countPosts(a.posts) || byScore(bestPost(a), bestPost(b)));
    return {
      fresh: shown.filter((s) => !s.told).map((s) => storyOf(s.posts)),
      told: shown.filter((s) => s.told).map((s) => storyOf(s.posts)),
      compared: !notCompared,
      anthropic: anthropicOf(rows),
    };
  };
  const [saves, news, held, sent, done, drafts, failedRuns, lateWatchers, map] = await Promise.all([
    day === today && todays ? todays : savesOf(day, PAGE_END_MS),
    heldRead.then((held) => held && newsOf(held)),
    heldRead, sentRead, doneRead, draftsRead, failedRunsRead, lateWatchersRead,
    mapRead.then((map) => map && part("theme map", async () => {
      const pages = sources.lastIndex(bot.wikiDir);
      // Read before the map was made, it lacks pages the map counts.
      if (!pages || pages.scannedAt < map.runAtMs) return "wiki not read";
      return { follows: followedThemes(map, pages, day), needs: day >= yesterday ? wikiNeeds(map, pages, day) : [] };
    })),
  ]);
  const rows = held?.filter((r) => isShown(r.queuedAt)) ?? [];
  const isDone = new Set(done);
  const alertsOn = (isDay: (at: number) => boolean) => alertsOf(held?.filter((r) => isDay(r.queuedAt)) ?? [], sent?.filter((m) => isDay(m.createdAt)) ?? [], isDone);
  const unread = { heldUnread: held === null, sentUnread: sent === null, doneUnread: done === null };
  const next = addDays(day, 1);
  const shown = saves && leadAndRest(saves);
  const quiet = shown !== null && !shown.lead && shown.also.every((s) => s.noPage === "waiting");
  // Begun last, because it keeps the whole program busy.
  if (map === "wiki not read") sources.index(bot.wikiDir).catch(() => {});
  return {
    day,
    now: today,
    today: day === today,
    previous: addDays(day, -1),
    next: day === today ? null : { day: next, today: next === today },
    timeZone,
    saves: shown,
    news,
    newsKeptDays: held && rows.length === 0 && startOf(day) < now - newsDays * DAY_MS ? newsDays : null,
    alerts: { ...alertsOn(isShown), ...unread },
    cameToday: asked === null && day === yesterday && (owner === null || userId !== null) ? cameOf(alertsOn(isToday)) : null,
    drafts: drafts && [...Map.groupBy(drafts, pageName)].map(([name, same]) => ({ name, drafts: same.length })),
    failedRuns,
    lateWatchers,
    follows: null,
    needs: [],
    ...(typeof map === "object" ? map : null),
    quiet,
    shelf: shown?.lead || quiet ? inTime(fromShelf(shown?.lead?.relPath ?? null, news?.fresh.map((s) => s.headline) ?? []), Math.max(SHELF_MIN_MS, left(PAGE_END_MS))).catch(noneWhenLate) : Promise.resolve(null),
  };

  async function fromShelf(lead: string | null, headlines: string[]): Promise<DayShelf | null> {
    const found = await sources.shelf({ botName: bot.name, wikiDir: bot.wikiDir, collection, day, lead, headlines }, (relPath, url) => readOlder(relPath, url, bot, sources));
    if (!found) return null;
    const { relPath, saved, because, page } = found;
    return { relPath, saved, because, ...page, text: firstSentences(page.text, lead === null ? LEAD_TEXT : SHELF_TEXT) };
  }
}

/** The search goes on behind the page, and the next load has its answer. */
function noneWhenLate(err: unknown): null {
  if ((err as { code?: unknown }).code !== "late") throw err;
  return null;
}

const pageName = (path: string) => basename(path, extname(path));

/** A title or a headline as plain text; as it is when nothing is left of it without its marks. */
const titleText = (raw: string) => atWord(plainText(raw) || raw.trim(), TITLE_TEXT);

/** A title, a link or an id from stored JSON, which can hold anything. */
const stored = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

interface ReadSave {
  shown: DaySave;
  body: string;
  /** What `pickBestSave` judges; null without a page or without text on its slides. */
  rated: Save | null;
}

/** A page and the slides of its video, each null when there is none or when it cannot be read: that goes to `failed`. */
async function pageAndSlides(path: string | null, url: string, sources: DaySources, limitMs: number, failed: (err: unknown) => void) {
  const video = savedVideo(url);
  const [markdown = null, slides = null] = await Promise.all([
    path === null ? null : inTime(sources.page(path), limitMs).catch(failed),
    video && inTime(sources.slides(video.source, video.id, undefined, failed), limitMs).catch(failed),
  ]);
  const second = slides && bestSlide(slides);
  const slide: DaySlide | null = video && second !== null ? { picture: frameUrlPath(video.source, video.id, second), second, watch: watchUrl(video, second) } : null;
  return { markdown, video, slides, slide };
}

/** A page or a slide file that cannot be read costs only itself; its error's kind goes to `unread`. */
async function readSave({ targetPath, doc, addedAt, status }: AddedSourcePage, wikiDir: string, sources: DaySources, limitMs: number, unread: string[]): Promise<ReadSave> {
  const url = httpUrl(stored(doc?.url));
  const { markdown, video, slides, slide } = await pageAndSlides(status === "applied" ? join(wikiDir, targetPath) : null, stored(doc?.url), sources, limitMs, (err) => void unread.push(loggedFacts(err)));
  if (markdown === null) {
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

/** Null when the page is gone or cannot be read. */
async function readOlder(relPath: string, url: string, bot: DayRequest["bot"], sources: DaySources): Promise<{ title: string; text: string; slide: DaySlide | null } | null> {
  const failed = (err: unknown) => log.warn("A page or a slide file from the shelf could not be read: {kind}", { botName: bot.name, kind: loggedFacts(err) });
  const { markdown, slide } = await pageAndSlides(join(bot.wikiDir, relPath), url, sources, OLDER_PAGE_LIMIT_MS, failed);
  if (markdown === null) return null;
  const { title, body } = titleAndBody(markdown, relPath);
  return { title: titleText(title), text: opening(parseBlocks(withoutSourceLines(body))), slide };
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

/** The first of `posts` speaks for the story. */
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
function alertsOf(rows: readonly QueuedAlert[], sent: readonly SentAlerts[], done: ReadonlySet<AlertRef>): Omit<DayAlerts, "heldUnread" | "sentUnread" | "doneUnread"> {
  const found: (DayMail & { at: number; urgent: boolean; failedRun: boolean })[] = [];
  const others: DayAlerts["others"] = [];
  let unlisted = 0;
  for (const r of rows) {
    const ref: AlertRef = `held:${r.id}`;
    if (r.watcherType === "email") {
      const said = mailOf(r.body);
      found.push({ at: r.queuedAt, urgent: r.urgency === "high", failedRun: failedTestRun(r) !== null, sender: senderName(r.sender ?? "") || said.sender, text: r.subject?.trim() || said.text, ref });
    } else if (r.watcherType !== "x" && r.watcherType !== "anthropic") {
      const text = plainText(r.headline?.trim() || r.body);
      others.push({ from: r.watcherName, text: atWord(text.slice(0, sentenceBreaks(text)[0]), LINE_TEXT), ref });
    } else if (!r.headline?.trim()) unlisted++;
  }
  for (const { id, watcherType, content, createdAt } of sent) {
    const alerts = readAlerts(content);
    if (watcherType !== "email") unlisted += alerts.length;
    // Without GitHub's own subject line, only words could tell whether it is about a failed test run, and a wrong guess hides a mail.
    else alerts.forEach(({ urgency, text }, place) => found.push({ at: createdAt, urgent: urgency === "high", failedRun: false, ...mailOf(text), ref: `sent:${id}:${place}` }));
  }
  found.sort((a, b) => a.at - b.at);
  const mail = ({ sender, text, ref }: DayMail): DayMail => ({ sender: atWord(sender, LINE_TEXT), text: atWord(text, LINE_TEXT), ref });
  const open = ({ ref }: { ref: AlertRef }) => !done.has(ref);
  return {
    urgent: found.filter((m) => m.urgent && open(m)).map(mail),
    mails: found.filter((m) => !m.urgent && !m.failedRun && open(m)).map(mail),
    failedRuns: found.filter((m) => !m.urgent && m.failedRun).length,
    others: others.filter(open),
    unlisted,
  };
}

function cameOf({ urgent, mails, others }: Pick<DayAlerts, "urgent" | "mails" | "others">): CameToday {
  return { urgent: urgent.length, mails: mails.length, others: others.length };
}

/** «**Fra:** Name — text», as the mail watcher writes it. Its oldest messages have `<b>` for the stars. */
function mailOf(alert: string): Omit<DayMail, "ref"> {
  const markdown = /^\s*<b>/i.test(alert) ? alert.replace(/<\/?b>/gi, "**") : alert;
  const text = plainText(markdown.replace(MAIL_FROM, ""));
  const [, sender, rest] = (MAIL_FROM.test(markdown) && /^(.+?) [—–] (.+)$/.exec(text)) || [];
  return { sender: senderName(sender ?? ""), text: rest ?? text };
}

/** The names in «Name <address>», or the first address when there is no name. */
function senderName(raw: string): string {
  const sender = raw.replaceAll('"', "");
  const name = sender.replace(/\s*<[^<>]*>/g, "").replace(/[<>]/g, "").replace(/^[\s,]+|[\s,]+$/g, "");
  return /[\p{L}\p{N}]/u.test(name.replace(/\(.*?\)/g, "")) ? name : (/<\s*([^<>\s][^<>]*)>/.exec(sender)?.[1]!.trim() ?? name);
}
