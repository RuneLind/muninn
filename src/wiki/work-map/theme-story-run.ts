/**
 * The story run: after a themes map is saved, each theme with a source its
 * story has not read gets one writer call and, when a text is left after the
 * rules, one checker call; what stands goes into `.theme-stories.json`. The
 * map never waits for it and never fails because of it (`startThemeStories`).
 *
 * Money is the thing to be careful with. A theme's originals are fetched before
 * its first call, a try is counted in the state file before it is paid for, and
 * a night that found nothing is saved too, or its sources would be paid for again.
 */
import path from "node:path";
import { getLog } from "../../logging.ts";
import { loggedFacts } from "../../observability/logged-error.ts";
import { extractJson } from "../../utils/json-extract.ts";
import { mapPool } from "../../utils/map-pool.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import type { WikiPageMeta } from "../store.ts";
import { stripFrontmatter } from "../store.ts";
import type { FileRead } from "./earlier.ts";
import { osloDay } from "./ids.ts";
import { workMapKindFromReaderText } from "./kind.ts";
import type { ModelReply, ModelRequest } from "./run.ts";
import type { StoryTriesStore } from "./state.ts";
import { addDays, createdDayOf, THEME_WINDOW_DAYS } from "./theme-digest.ts";
import { isGone, type SavedDoc, type SourceFactsDeps } from "./theme-facts.ts";
import type { ThemeMap, ThemeMapTheme } from "./theme-schema.ts";
import { asMaterial, checkerRequest, writerRequest, type StorySource } from "./theme-story-prompt.ts";
import { applyVerdicts, readWriterAnswer, sourceWords, type StoryItem, type TakenOut } from "./theme-story-rules.ts";
import { emptyThemeStories, parseThemeStories, THEME_STORIES_FILE, withStoryNews, withThemesSeen, type StoryTurn, type ThemeStories } from "./theme-story-schema.ts";
import { writeThemeStoriesFile } from "./write.ts";

const log = getLog("wiki", "theme-stories");

/** Themes tried in one Oslo day, over all its runs. */
export const STORY_TRIES_PER_DAY = 6;
const DOCUMENT_MS = 15_000;
const DOCUMENTS_AT_ONCE = 6;
/** Failed model calls in a row that end a run. */
const FAILED_CALLS_MAX = 2;

export interface ThemeStoryDeps {
  /** `WIKI_THEME_STORIES`. */
  wikis: readonly string[];
  model: string;
  callModel: (req: ModelRequest) => Promise<ModelReply>;
  now: () => number;
  /** The pages of the index the map was made from. */
  pages: (root: string) => Promise<readonly WikiPageMeta[] | null>;
  readText: (absPath: string) => Promise<string | null>;
  readStored: (absPath: string) => Promise<FileRead>;
  docs: Pick<SourceFactsDeps, "savedDocs" | "document">;
  tries: StoryTriesStore;
  triesPerDay?: number;
  write?: typeof writeThemeStoriesFile;
  /** Each try as it ended, for the dry run's `--details`. */
  onTry?: (tried: StoryTry) => Promise<void>;
}

export interface StoryCall {
  job: "writer" | "checker";
  costUsd: number;
  seconds: number;
  answer: unknown;
}

export interface StoryTry {
  theme: string;
  calls: StoryCall[];
  /** Why nothing was saved, without a word of a page. */
  failed?: string;
  ruledOut: TakenOut[];
  checkerOut: TakenOut[];
  changed: string[];
  saved: StoryItem[];
}

const inFlight = new Set<string>();

/**
 * Start a run after `map` was saved, unless the wiki is not listed or has one
 * already. Never throws and never rejects. `track` gets each write, for the
 * stop to wait on.
 */
export function startThemeStories(
  entry: WikiRegistryEntry,
  map: ThemeMap,
  deps: ThemeStoryDeps,
  signal: AbortSignal,
  track: <T>(write: Promise<T>) => Promise<T>,
): Promise<void> | null {
  const key = entry.name.toLowerCase();
  if (signal.aborted || inFlight.has(key) || !deps.wikis.some((w) => w.toLowerCase() === key)) return null;
  inFlight.add(key);
  return runThemeStories(entry, map, deps, signal, track)
    .catch((err) => log.warn("The theme stories of {wiki} failed: {error}", { wiki: entry.name, error: loggedFacts(err) }))
    .finally(() => inFlight.delete(key));
}

async function runThemeStories(entry: WikiRegistryEntry, map: ThemeMap, deps: ThemeStoryDeps, signal: AbortSignal, track: <T>(write: Promise<T>) => Promise<T>): Promise<void> {
  const file = await storedStories(entry, deps);
  if (!file) return;
  const pages = await deps.pages(entry.root);
  if (!pages) return void log.warn("No theme stories for {wiki}: its index could not be built", { wiki: entry.name });
  const byPath = new Map(pages.map((p) => [p.relPath, p]));
  const write = (commitMessage: string, change: (file: ThemeStories) => ThemeStories, commit?: null) =>
    track((deps.write ?? writeThemeStoriesFile)({ wikiDir: entry.root, commitMessage, change, proceed: () => !signal.aborted, ...(commit === null ? { commit } : {}) }));

  const run = new StoryRun(entry, deps, signal, byPath, file, (themeId, news) => write("", (now) => withStoryNews(now, themeId, news), null));
  const ended = await run.themes(map);
  run.logDone(ended);

  // No later map reaches further back than this one did.
  const windowStart = addDays(osloDay(map.runAtMs), 1 - THEME_WINDOW_DAYS);
  const mayReturn = (relPath: string) => {
    const page = byPath.get(relPath);
    return page !== undefined && (createdDayOf(page) ?? "") >= windowStart;
  };
  const inMap = new Set(map.efforts.map((t) => t.id));
  // After a stop `proceed` makes this a no-op, and the next night's commit takes the file along.
  const wrote = await write(`work-map: stories for ${entry.name} (${run.savedThemes} themes)`, (now) => withThemesSeen(now, inMap, osloDay(deps.now()), mayReturn));
  if ("reason" in wrote) log.warn("The theme stories of {wiki} were not committed: {reason}", { wiki: entry.name, reason: wrote.reason });
}

/** The stories on disk; null, with a warning, when a file is there that this version cannot read. */
async function storedStories(entry: WikiRegistryEntry, deps: ThemeStoryDeps): Promise<ThemeStories | null> {
  const stored = await deps.readStored(path.join(entry.root, THEME_STORIES_FILE));
  if (stored.kind === "missing") return emptyThemeStories();
  const file = stored.kind === "text" ? parseThemeStories(stored.text) : null;
  if (!file) log.warn("No theme stories for {wiki}: {file} is there and cannot be read, so it is left as it is", { wiki: entry.name, file: THEME_STORIES_FILE });
  return file;
}

type Prepared =
  | { sources: StorySource[] }
  /** `silent`: no document got an answer of any kind. */
  | { skip: string; silent?: true };

class StoryRun {
  savedThemes = 0;
  private tried = 0;
  private skipped = 0;
  private failures = 0;
  private failedCallsInRow = 0;
  private cost = 0;
  private count = { turns: 0, overtaken: 0, ruledOut: 0, checkerOut: 0, changed: 0 };

  constructor(
    private readonly entry: WikiRegistryEntry,
    private readonly deps: ThemeStoryDeps,
    private readonly signal: AbortSignal,
    private readonly byPath: ReadonlyMap<string, WikiPageMeta>,
    private readonly file: ThemeStories,
    private readonly save: (themeId: string, news: Parameters<typeof withStoryNews>[2]) => ReturnType<typeof writeThemeStoriesFile>,
  ) {}

  /** Tries the themes in turn; answers with what ended the run. */
  async themes(map: ThemeMap): Promise<string> {
    const { deps, entry, signal } = this;
    const state = await deps.tries.read(entry.name);
    const failed = new Set((state?.failed ?? []).filter((id) => map.efforts.some((t) => t.id === id)));
    let day = state?.day ?? "";
    let tries = state?.tries ?? 0;
    const waiting = map.efforts
      .map((theme) => ({ theme, unread: this.unreadOf(theme) }))
      .filter((w) => w.unread.length > 0)
      .sort((a, b) => Number(failed.has(a.theme.id)) - Number(failed.has(b.theme.id)) || b.unread.length - a.unread.length);
    if (waiting.length === 0) return "nothing new";

    let docs: ReadonlyMap<string, SavedDoc>;
    try {
      docs = await deps.docs.savedDocs(entry.name);
    } catch (err) {
      log.warn("The saved documents of {wiki} could not be looked up: {error}", { wiki: entry.name, error: loggedFacts(err) });
      return "no saved documents";
    }

    let silentInRow = 0;
    for (const [i, { theme, unread }] of waiting.entries()) {
      if (signal.aborted) return "stopped";
      const today = osloDay(deps.now());
      if (day !== today) [day, tries] = [today, 0];
      if (tries >= (deps.triesPerDay ?? STORY_TRIES_PER_DAY)) return "the day's tries are used";

      const prepared = await this.prepare(theme, unread, docs, today);
      if (signal.aborted) return "stopped";
      if ("skip" in prepared) {
        this.skipped++;
        silentInRow = prepared.silent ? silentInRow + 1 : 0;
        log.info("Theme {theme} of {wiki} waits: {why}", { wiki: entry.name, theme: theme.id, why: prepared.skip });
        // One document can be the trouble itself, so one silent theme does not say that the API is down.
        if (silentInRow === 2 || (silentInRow > 0 && i === waiting.length - 1)) {
          log.warn("The theme stories of {wiki} stop: the knowledge API does not answer", { wiki: entry.name });
          return "the knowledge API does not answer";
        }
        continue;
      }
      silentInRow = 0;

      // Before the call, and as failed: a crash in the middle has spent the money too.
      tries++;
      failed.add(theme.id);
      await deps.tries.write(entry.name, { day, tries, failed: [...failed] });
      this.tried++;
      const result = await this.tryTheme(theme, prepared.sources, today);
      if (!result) return "stopped";
      await deps.onTry?.(result);
      if (result.failed) {
        this.failures++;
        log.warn("No story for theme {theme} of {wiki}: {why}", { wiki: entry.name, theme: theme.id, why: result.failed });
      } else {
        failed.delete(theme.id);
        await deps.tries.write(entry.name, { day, tries, failed: [...failed] });
      }
      if (this.failedCallsInRow >= FAILED_CALLS_MAX) return "two model calls in a row failed";
    }
    return "done";
  }

  logDone(ended: string): void {
    log.info(
      "Theme stories for {wiki}: {tried} theme(s) tried, {turns} turn(s) and {overtaken} overtaken line(s) added, {ruledOut} taken out by the rules, {checkerOut} by the checker, {changed} changed by it, {failures} failed, {skipped} waiting, ${cost} — {ended}",
      { wiki: this.entry.name, tried: this.tried, ...this.count, failures: this.failures, skipped: this.skipped, cost: this.cost.toFixed(2), ended },
    );
  }

  private unreadOf(theme: ThemeMapTheme): string[] {
    const read = new Set(this.file.stories[theme.id]?.read ?? []);
    return theme.pages.map((p) => p.id).filter((id) => !read.has(id));
  }

  private turnsOf(theme: ThemeMapTheme): StoryTurn[] {
    return this.file.stories[theme.id]?.turns ?? [];
  }

  /** The sources the writer gets, with their originals, oldest first. A story with no turns is told again from all of them. */
  private async prepare(theme: ThemeMapTheme, unread: readonly string[], docs: ReadonlyMap<string, SavedDoc>, today: string): Promise<Prepared> {
    const { deps, entry } = this;
    const given = this.turnsOf(theme).length > 0 ? unread : theme.pages.map((p) => p.id);
    const wanted = given.flatMap((relPath) => {
      const [page, doc] = [this.byPath.get(relPath), docs.get(relPath)];
      return page && doc ? [{ relPath, page, doc }] : [];
    });
    if (!wanted.some((w) => unread.includes(w.relPath))) return { skip: "no new source has an original" };

    const found: Omit<StorySource, "id">[] = [];
    let answered = false;
    let broken: unknown;
    await mapPool(wanted, DOCUMENTS_AT_ONCE, async ({ relPath, page, doc }) => {
      try {
        const saved = await deps.docs.document(doc, DOCUMENT_MS);
        answered = true;
        const text = await deps.readText(path.join(entry.root, relPath));
        if (typeof saved.text !== "string" || saved.text.trim() === "" || text === null) return;
        const author = saved.metadata?.author;
        found.push({
          relPath,
          title: page.title,
          author: typeof author === "string" ? author : "",
          published: publishedDay(saved.metadata?.upload_date),
          saved: createdDayOf(page) ?? today,
          page: asMaterial(stripFrontmatter(text).trim()),
          original: asMaterial(saved.text),
        });
      } catch (err) {
        if ((err as { upstreamStatus?: unknown }).upstreamStatus !== undefined) answered = true;
        if (!isGone(err)) broken ??= err;
      }
    });
    if (broken !== undefined) return { skip: `an original did not come (${loggedFacts(broken)})`, ...(answered ? {} : { silent: true }) };
    if (!found.some((s) => unread.includes(s.relPath))) return { skip: "no new source has an original" };
    found.sort((a, b) => a.saved.localeCompare(b.saved) || a.relPath.localeCompare(b.relPath));
    return { sources: found.map((s, i) => ({ id: `S${i + 1}`, ...s })) };
  }

  /** One theme, both calls and the write; null when the run was stopped on the way. */
  private async tryTheme(theme: ThemeMapTheme, sources: StorySource[], today: string): Promise<StoryTry | null> {
    const tried: StoryTry = { theme: theme.id, calls: [], ruledOut: [], checkerOut: [], changed: [], saved: [] };
    const fail = (why: string) => ({ ...tried, failed: why });
    const stored = this.turnsOf(theme);
    const words = sourceWords(sources);

    const wrote = await this.ask("writer", theme, writerRequest(theme, today, stored, sources), tried, (raw) => readWriterAnswer(raw, stored, words));
    if (this.signal.aborted) return null;
    if ("failed" in wrote) return fail(wrote.failed);
    tried.ruledOut = wrote.answer.out;
    this.count.ruledOut += tried.ruledOut.length;

    if (wrote.answer.items.length > 0) {
      const { items } = wrote.answer;
      const checked = await this.ask("checker", theme, checkerRequest(theme, items, sources), tried, (raw) => applyVerdicts(raw, items, words));
      if (this.signal.aborted) return null;
      if ("failed" in checked) return fail(checked.failed);
      tried.saved = checked.answer.items;
      tried.checkerOut = checked.answer.out;
      tried.changed = checked.answer.changed;
      this.count.checkerOut += tried.checkerOut.length;
      this.count.changed += tried.changed.length;
    }

    const at = this.deps.now();
    const paths = (item: StoryItem) => [...new Set(item.src)].map((id) => sources.find((s) => s.id === id)!.relPath);
    const turns = tried.saved.flatMap((i) => (i.kind === "turn" ? [{ id: crypto.randomUUID(), day: i.day, head: i.head, text: i.text, sources: paths(i), addedAt: at }] : []));
    const overtaken = tried.saved.flatMap((i) => (i.kind === "overtaken" ? [{ turnId: i.turnId, line: { why: i.text, sources: paths(i), at } }] : []));
    const saved = await this.save(theme.id, { turns, overtaken, none: wrote.answer.none, read: sources.map((s) => s.relPath), at, model: this.deps.model, today });
    if (this.signal.aborted && saved.outcome === "noop") return null;
    if ("reason" in saved) return fail(`it was not written: ${saved.reason}`);
    this.savedThemes++;
    this.count.turns += turns.length;
    this.count.overtaken += overtaken.length;
    return tried;
  }

  private async ask<T>(
    job: StoryCall["job"],
    theme: ThemeMapTheme,
    request: { systemPrompt: string; prompt: string },
    tried: StoryTry,
    read: (raw: unknown) => T | null,
  ): Promise<{ answer: T } | { failed: string }> {
    const { deps, entry } = this;
    const started = performance.now();
    const call: StoryCall = { job, costUsd: 0, seconds: 0, answer: null };
    tried.calls.push(call);
    let failed: string;
    try {
      const reply = await deps.callModel({
        ...request,
        wiki: entry.name,
        model: deps.model,
        effort: "medium",
        job: { traceName: `theme-story-${job}`, runName: `Theme story ${job}: ${entry.name} · ${theme.id}`, phase: job === "writer" ? "drafting" : "verifying_claims" },
      });
      call.costUsd = reply.costUsd ?? 0;
      this.cost += call.costUsd;
      call.answer = jsonOf(reply.text);
      const answer = read(call.answer);
      if (answer) {
        this.failedCallsInRow = 0;
        return { answer };
      }
      failed = `the ${job}'s answer was not the JSON it was asked for (${reply.text.length} chars)`;
    } catch (err) {
      failed = `the ${job}'s call failed: ${loggedFacts(err)}`;
    } finally {
      call.seconds = Math.round((performance.now() - started) / 1000);
    }
    this.failedCallsInRow++;
    return { failed };
  }
}

/** `extractJson`'s own error quotes the answer, so it is not let out. */
function jsonOf(text: string): unknown {
  try {
    return extractJson<unknown>(text);
  } catch {
    return null;
  }
}

/** huginn's `upload_date`, `YYYYMMDD` or `YYYY-MM-DD`. */
function publishedDay(value: unknown): string {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(typeof value === "number" ? String(value) : typeof value === "string" ? value : "");
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
}

/** One warning at boot for each name in `WIKI_THEME_STORIES` that can never have a run. */
export async function warnThemeStoryWikis(
  names: readonly string[],
  workMapWikis: readonly string[],
  readerConfigOf: (wiki: string) => Promise<string | null>,
): Promise<void> {
  for (const wiki of new Set(names.map((n) => n.toLowerCase()))) {
    if (!workMapWikis.some((w) => w.toLowerCase() === wiki)) {
      log.warn("WIKI_THEME_STORIES names {wiki}, which WORK_MAP_WIKIS does not: it gets no stories", { wiki });
      continue;
    }
    const kind = workMapKindFromReaderText(await readerConfigOf(wiki));
    if (kind.ok && kind.kind !== "themes") log.warn("WIKI_THEME_STORIES names {wiki}, which makes no themes map: it gets no stories", { wiki });
  }
}
