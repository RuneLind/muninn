/**
 * One day of a bot, for the front page: what was saved, what is new and what waits. Put together by
 * rules from what muninn has; no model writes any of it. Each part reads its own source and is null when
 * that cannot be read, so the page is never an error. The page itself: `src/dashboard/views/day-page.ts`.
 */
import { basename, extname, join } from "node:path";
import { generateEmbedding } from "../ai/embeddings.ts";
import type { BotConfig } from "../bots/config.ts";
import { getBotDefaultUser } from "../db/chat-preferences.ts";
import { listAlertsQueued, type QueuedAlert } from "../db/held-alerts.ts";
import { getUserSettings } from "../db/user-settings.ts";
import { listSourcePagesAdded, listWikiProposalsByStatus, type AddedSourcePage } from "../db/wiki-proposals.ts";
import { plainText } from "../format/claims.ts";
import { parseBlocks } from "../format/markdown-ast.ts";
import { getLog } from "../logging.ts";
import { shortCode } from "../observability/logged-error.ts";
import { frameUrlPath } from "../summaries/frames.ts";
import { loadSlideText, type SlideLine } from "../summaries/slide-text.ts";
import { failedTestRun, linkKey, type DigestAlert } from "../watchers/alert-digest.ts";
import { localDay, startOfDay } from "../watchers/digest-slots.ts";
import { findStories, hasStory, type Embed } from "../watchers/digest-stories.ts";
import { bestSlide, countFigures } from "./best-slide.ts";
import { firstSentences, opening, watchUrl } from "./caption.ts";
import { pickBestSave, readPage, savedVideo, titleAndBody, type Save } from "./saves.ts";

const log = getLog("today", "day");

const LEAD_TEXT = 420;
const CARD_TEXT = 190;
const MAIL_TEXT = 160;
const DAY_MS = 86_400_000;
/** As long as a digest counts a story as told. */
const TOLD_DAYS = 7;
const DEFAULT_ZONE = "Europe/Oslo";

export interface DaySlide {
  /** Its address on this server. */
  picture: string;
  second: number;
  /** The video at that second. */
  watch: string;
  /** The largest line in its upper part; "" when it has none. */
  headline: string;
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
  anthropic: { headline: string; url: string | null }[];
  mails: { sender: string; subject: string }[];
  /** Mails about failed test runs. */
  failedRuns: number;
}

export interface Day {
  day: string; // "2026-12-25"
  today: boolean;
  /** Today or yesterday: what waits now is shown. */
  recent: boolean;
  previous: string;
  next: { day: string; today: boolean } | null;
  timeZone: string;
  saves: { lead: DaySave | null; also: DaySave[] } | null;
  news: DayNews | null;
  /** Set when the news of this day is deleted by now: after how many days that is. */
  newsKeptDays: number | null;
  /** The names of the pages whose draft waits; empty on an older day. */
  drafts: string[] | null;
  /** How many things about muninn itself need a look now. */
  problems: number | null;
}

/** Where a day comes from. Tests pass their own. */
export interface DaySources {
  /** The bot's owner and their time zone. */
  owner(botName: string): Promise<{ userId: string | null; timeZone: string }>;
  saves(botName: string, from: number, to: number): Promise<AddedSourcePage[]>;
  page(path: string): Promise<string | null>;
  slides: typeof loadSlideText;
  alerts: typeof listAlertsQueued;
  drafts(botName: string): Promise<string[]>;
  problems(): Promise<number>;
  embed: Embed;
}

const MAX_VECTORS = 2_000;

/** Keeps each headline's vector, the oldest ones out first: the model takes milliseconds for each. */
export function rememberVectors(embed: Embed, max = MAX_VECTORS): Embed {
  const known = new Map<string, number[]>();
  return async (text) => {
    const vector = known.get(text) ?? (await embed(text));
    known.delete(text);
    if (vector) known.set(text, vector);
    if (known.size > max) known.delete(known.keys().next().value!);
    return vector;
  };
}

export const daySources: Omit<DaySources, "problems"> = {
  owner: async (botName) => {
    const userId = await getBotDefaultUser(botName);
    return { userId, timeZone: userId === null ? DEFAULT_ZONE : (await getUserSettings(userId)).timezone };
  },
  saves: (botName, from, to) => listSourcePagesAdded(botName, from, to, "saved"),
  page: readPage,
  slides: loadSlideText,
  alerts: listAlertsQueued,
  drafts: async (botName) => (await listWikiProposalsByStatus(botName, "draft")).map((p) => p.targetPath),
  embed: rememberVectors(generateEmbedding),
};

export interface DayRequest {
  bot: Pick<BotConfig, "name"> & { wikiDir: string };
  /** As written in the address; anything but a date gives the default. */
  wanted?: string;
  now: number;
  newsDays: number;
}

export async function assembleDay({ bot, wanted, now, newsDays }: DayRequest, sources: DaySources): Promise<Day> {
  /** Null when `read` fails. Only the error's kind is logged: its text can hold a page's name or a subject. */
  const part = async <T>(name: string, read: () => Promise<T>): Promise<T | null> => {
    try {
      return await read();
    } catch (err) {
      const { name: kind, code } = (err ?? {}) as { name?: unknown; code?: unknown };
      log.warn("The day's {part} could not be read: {error}", { botName: bot.name, part: name, error: [kind, code].map(shortCode).filter(Boolean).join(" ") || "error" });
      return null;
    }
  };

  const owner = await part("owner", () => sources.owner(bot.name));
  const timeZone = isTimeZone(owner?.timeZone) ? owner.timeZone : DEFAULT_ZONE;
  const today = localDay(now, timeZone);
  const yesterday = addDays(today, -1);
  const savesOf = (day: string) =>
    part("saves", async () => {
      const rows = await sources.saves(bot.name, startOfDay(day, timeZone), startOfDay(addDays(day, 1), timeZone));
      return Promise.all(oncePerDocument(rows).map((row) => readSave(row, bot.wikiDir, sources)));
    });

  let day = isDay(wanted) ? (wanted > today ? today : wanted) : null;
  let saves: Awaited<ReturnType<typeof savesOf>> | undefined;
  if (day === null) {
    saves = await savesOf(today);
    day = saves?.some((s) => s.shown.relPath !== null) ? today : yesterday;
  }
  if (saves === undefined || day !== today) saves = await savesOf(day);

  const from = startOfDay(day, timeZone);
  const to = startOfDay(addDays(day, 1), timeZone);
  const recent = day >= yesterday;
  const [news, drafts, problems] = await Promise.all([
    part("news", async () => {
      const rows = await sources.alerts(bot.name, owner?.userId ?? null, startOfDay(addDays(day, -TOLD_DAYS), timeZone), to);
      return newsOf(rows.filter((r) => r.queuedAt >= from), rows.filter((r) => r.queuedAt < from), sources.embed);
    }),
    recent ? part("drafts", async () => (await sources.drafts(bot.name)).map(pageName)) : [],
    part("state of muninn", sources.problems),
  ]);
  const next = addDays(day, 1);
  return {
    day,
    today: day === today,
    recent,
    previous: addDays(day, -1),
    next: day === today ? null : { day: next, today: next === today },
    timeZone,
    saves: saves && leadAndRest(saves),
    news,
    newsKeptDays: from < now - newsDays * DAY_MS && news !== null && hasNoNews(news) ? newsDays : null,
    drafts,
    problems,
  };
}

// The first digit keeps a year `Date.UTC` would read as 19xx out.
const isDay = (s: string | undefined): s is string =>
  s !== undefined && /^[1-9]\d{3}-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s)) && addDays(s, 0) === s;

const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);

function isTimeZone(timeZone: string | undefined): timeZone is string {
  try {
    return !!timeZone && !!new Intl.DateTimeFormat("en-GB", { timeZone });
  } catch {
    return false;
  }
}

export const hasNoNews = (n: DayNews) => n.fresh.length + n.told.length + n.anthropic.length + n.mails.length + n.failedRuns === 0;

const pageName = (path: string) => basename(path, extname(path));

const httpUrl = (url: string | null | undefined): string | null =>
  url && URL.canParse(url) && /^https?:$/.test(new URL(url).protocol) ? new URL(url).href : null;

/** A document drafted again after a refusal is one save: its page if it has one, else its newest draft. */
function oncePerDocument(rows: readonly AddedSourcePage[]): AddedSourcePage[] {
  const byDoc = new Map<string, AddedSourcePage>();
  for (const row of rows) {
    const key = row.doc ? `${row.doc.collection}/${row.doc.docId}` : row.targetPath;
    const known = byDoc.get(key);
    if (!known || (row.status === "applied" && known.status !== "applied")) byDoc.set(key, row);
  }
  return [...byDoc.values()];
}

interface ReadSave {
  shown: DaySave;
  body: string;
  /** What `pickBestSave` judges; null without a page or without text on its slides. */
  rated: Save | null;
}

async function readSave({ targetPath, doc, addedAt, status }: AddedSourcePage, wikiDir: string, sources: DaySources): Promise<ReadSave> {
  const url = httpUrl(doc?.url);
  const video = savedVideo(doc?.url ?? "");
  const markdown = status === "applied" ? await sources.page(join(wikiDir, targetPath)) : null;
  const slides = video ? await sources.slides(video.source, video.id) : new Map<number, SlideLine[]>();
  const second = bestSlide(slides);
  const slide = video && second !== null ? { picture: frameUrlPath(video.source, video.id, second), second, watch: watchUrl(video, second), headline: headlineOf(slides.get(second)!) } : null;
  if (markdown === null) {
    const title = doc?.title?.trim() || pageName(targetPath);
    return { shown: { title, text: "", relPath: null, noPage: status === "applied" ? "gone" : "waiting", url, savedAt: addedAt, slide }, body: "", rated: null };
  }
  const page = titleAndBody(markdown, targetPath);
  return {
    shown: { title: plainText(page.title), text: opening(parseBlocks(page.body)), relPath: targetPath, noPage: null, url, savedAt: addedAt, slide },
    body: page.body,
    rated: video && slides.size > 0 ? { video, docId: doc?.docId ?? "", addedAt, slides, ...page } : null,
  };
}

function headlineOf(lines: readonly SlideLine[]): string {
  const upper = lines.filter(([text, , top]) => top < 520 && text.replace(/[^\p{L}]/gu, "").length >= 4);
  return upper.toSorted((a, b) => b[4] - a[4])[0]?.[0] ?? "";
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

async function newsOf(rows: readonly QueuedAlert[], before: readonly QueuedAlert[], embed: Embed): Promise<DayNews> {
  const stories = await findStories(rows, before.filter((r) => r.placement === "line" && hasStory(r)), embed);
  const shown = stories
    .toSorted((a, b) => b.posts.length - a.posts.length || topScore(b.posts) - topScore(a.posts))
    .map(({ posts, told }) => ({ told, story: storyOf(posts) }));
  const seen = new Set<string>();
  const mails = rows.filter((r) => r.watcherType === "email");
  const others = mails.filter((r) => failedTestRun(r) === null);
  return {
    fresh: shown.filter((s) => !s.told).map((s) => s.story),
    told: shown.filter((s) => s.told).map((s) => s.story),
    anthropic: rows
      .filter((r) => r.watcherType === "anthropic" && r.headline?.trim() && (!r.url || (!seen.has(linkKey(r.url)) && !!seen.add(linkKey(r.url)))))
      .map((r) => ({ headline: r.headline!.trim(), url: httpUrl(r.url) })),
    mails: others.map(({ sender, subject, body }) => ({
      sender: (sender ?? "").replace(/<[^<>]*>\s*$/, "").replace(/"/g, "").trim() || (sender ?? "").replace(/[<>]/g, "").trim(),
      subject: subject?.trim() || firstSentences(plainText(body), MAIL_TEXT),
    })),
    failedRuns: mails.length - others.length,
  };
}

const topScore = (posts: readonly DigestAlert[]) => Math.max(...posts.map((p) => p.score ?? -Number.MAX_VALUE));

function storyOf(posts: readonly DigestAlert[]): DayStory {
  const ranked = posts.toSorted((a, b) => topScore([b]) - topScore([a]));
  const accounts = ranked.map(({ url }) => /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/(\w+)\/status\//i.exec(url ?? "")?.[1]).filter((name) => name !== undefined);
  return { headline: ranked[0]!.headline!.trim(), url: httpUrl(ranked[0]!.url), posts: posts.length, accounts: [...new Set(accounts)].slice(0, 3) };
}
