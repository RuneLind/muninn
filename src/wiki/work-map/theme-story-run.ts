/**
 * The story run: after a themes map is saved, each theme with a source its
 * story has not read gets one writer call and, when a text is left after the
 * rules, one checker call; what stands goes into `.theme-stories.json`. The
 * map never waits for it and never fails because of it (`startThemeStories`).
 *
 * Money is the thing to be careful with. A theme's originals are fetched before
 * its first call, a try is counted in the state file before it is paid for, and
 * a night that found nothing is saved too, or its sources would be paid for
 * again. Both files are read again for every theme, since a run can last an
 * hour. The run ends where one of them cannot be read, a story cannot be saved
 * or a try cannot be counted; what is written to the tries file after a try can
 * fail without ending it.
 */
import path from "node:path";
import { getLog } from "../../logging.ts";
import { loggedFacts } from "../../observability/logged-error.ts";
import { readerDay } from "../../summaries/reader-article.ts";
import { splitTranscript } from "../../summaries/transcript-split.ts";
import { extractJson } from "../../utils/json-extract.ts";
import { mapPool } from "../../utils/map-pool.ts";
import { sleptThroughText, watchBudget, type Clocks } from "../../utils/slept.ts";
import { normalizeUploadDate } from "../../youtube/metadata.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import type { WikiPageMeta } from "../store.ts";
import { stripFrontmatter } from "../store.ts";
import type { FileRead } from "./earlier.ts";
import { osloDay } from "./ids.ts";
import { workMapKindFromReaderText } from "./kind.ts";
import type { ModelReply, ModelRequest } from "./run.ts";
import { timedOut, WORK_MAP_TIMEOUT_MS } from "./run-shared.ts";
import type { StoryTries, StoryTriesStore } from "./state.ts";
import { addDays, createdDayOf } from "./theme-digest.ts";
import type { SavedDoc, SourceFactsDeps } from "./theme-facts.ts";
import { themeWindowStart } from "./theme-normalize.ts";
import type { ThemeMap, ThemeMapTheme } from "./theme-schema.ts";
import { asMaterial, checkerRequest, writerRequest, type StorySource } from "./theme-story-prompt.ts";
import { applyVerdicts, readWriterAnswer, sourceWords, type StoryItem, type TakenOut } from "./theme-story-rules.ts";
import { emptyThemeStories, parseThemeStories, THEME_STORIES_FILE, withMapThemes, withStoryNews, type StoryNews, type StoryTurn, type ThemeStories, type ThemeStory } from "./theme-story-schema.ts";
import { writeThemeStoriesFile, type WorkMapWriteOutcome } from "./write.ts";

const log = getLog("wiki", "theme-stories");

/** Themes tried in one Oslo day, over all its runs. */
export const STORY_TRIES_PER_DAY = 6;
/** After this many failed tries in a row a theme is tried once a week. */
const FAILED_TRIES_BEFORE_REST = 3;
const REST_DAYS = 7;
/** Themes in a row that failed at a model: it is down, and the run ends. */
const MODEL_FAILURES_MAX = 2;
const DOCUMENT_MS = 15_000;
const DOCUMENTS_AT_ONCE = 6;

export interface ThemeStoryDeps {
  /** `WIKI_THEME_STORIES`. */
  wikis: readonly string[];
  model: string;
  callModel: (req: ModelRequest) => Promise<ModelReply>;
  now: () => number;
  /** Tells a slept model call from a hung one; default the real clocks. */
  clocks?: Clocks;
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

interface StoryCall {
  job: "writer" | "checker";
  costUsd: number;
  seconds: number;
  answer: unknown;
}

interface StoryTry {
  theme: string;
  calls: StoryCall[];
  /** Why nothing was saved, without a word of a page. */
  failed?: string;
  ruledOut: TakenOut[];
  checkerOut: TakenOut[];
  changed: string[];
  saved: StoryItem[];
}

/**
 * How a try ended. `model`: a call failed or gave no JSON. `write`: paid for
 * and not saved. `slept`: the call timed out because the machine slept.
 */
type TryEnd = { end: "saved" } | { end: "stopped" } | { end: "model" | "write" | "slept"; why: string };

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
  if (signal.aborted || !deps.wikis.some((w) => w.toLowerCase() === key)) return null;
  if (inFlight.has(key)) {
    log.info("The theme stories of {wiki} are being written already, so this map starts no second run", { wiki: entry.name });
    return null;
  }
  inFlight.add(key);
  return new StoryRun(entry, map, deps, signal, track)
    .run()
    .catch((err) => log.warn("The theme stories of {wiki} failed: {error}", { wiki: entry.name, error: loggedFacts(err) }))
    .finally(() => inFlight.delete(key));
}

type Prepared =
  | { sources: StorySource[] }
  /** `silent`: no document got an answer of any kind. */
  | { skip: string; silent?: true };

interface Waiting {
  theme: ThemeMapTheme;
  /** Its unread sources that have a saved document. */
  unread: string[];
}

class StoryRun {
  /** The stories file has been seen in this run, so a missing one has gone since. */
  private seenFile = false;
  private byPath: ReadonlyMap<string, WikiPageMeta> = new Map();
  private waiting: Waiting[] = [];
  private readonly saved = new Set<string>();
  private readonly failed = new Set<string>();
  private tried = 0;
  private cost = 0;
  private count = { turns: 0, overtaken: 0, ruledOut: 0, checkerOut: 0, changed: 0 };

  constructor(
    private readonly entry: WikiRegistryEntry,
    private readonly map: ThemeMap,
    private readonly deps: ThemeStoryDeps,
    private readonly signal: AbortSignal,
    private readonly track: <T>(write: Promise<T>) => Promise<T>,
  ) {}

  async run(): Promise<void> {
    const { deps, entry, map } = this;
    // Before anything else: a file this version cannot read is left alone.
    const first = await this.stories();
    if (!first) return;
    const pages = await deps.pages(entry.root);
    if (!pages) return void log.warn("No theme stories for {wiki}: its index could not be built", { wiki: entry.name });
    this.byPath = new Map(pages.map((p) => [p.relPath, p]));

    this.waiting = this.waitingIn(first, null);
    const ended = await this.themes();
    const waiting = this.waiting.filter((w) => !this.saved.has(w.theme.id) && !this.failed.has(w.theme.id)).length;
    log.info(
      "Theme stories for {wiki}: {tried} theme(s) tried, {turns} turn(s) and {overtaken} overtaken line(s) added, {ruledOut} taken out by the rules, {checkerOut} by the checker, {changed} changed by it, {failures} failed, {waiting} waiting, ${cost} — {ended}",
      { wiki: entry.name, tried: this.tried, ...this.count, failures: this.failed.size, waiting, cost: this.cost.toFixed(2), ended },
    );

    // Nothing waits for a write that begins after the stop.
    if (this.signal.aborted) return;
    // The one commit, also of a file an earlier run left.
    const inMap = new Set(map.efforts.map((t) => t.id));
    const commitMessage = `work-map: stories for ${entry.name}${this.saved.size > 0 ? ` (${this.saved.size} themes)` : ""}`;
    const wrote = await this.write((file) => withMapThemes(file, inMap, osloDay(deps.now())), { commitMessage });
    if ("reason" in wrote && !this.signal.aborted) log.warn("The theme stories of {wiki} were not committed: {reason}", { wiki: entry.name, reason: wrote.reason });
  }

  /** Tries the themes in turn; answers with what ended the run. */
  private async themes(): Promise<string> {
    const { deps, entry, signal } = this;
    let docs: ReadonlyMap<string, SavedDoc>;
    try {
      docs = await deps.docs.savedDocs(entry.name);
    } catch (err) {
      log.warn("The saved documents of {wiki} could not be looked up: {error}", { wiki: entry.name, error: loggedFacts(err) });
      return "no saved documents";
    }

    const seen = new Set<string>();
    let silentInRow = 0;
    let modelFailuresInRow = 0;
    for (;;) {
      if (signal.aborted) return "stopped";
      const file = await this.stories();
      if (!file) return "the stories cannot be read";
      this.waiting = this.waitingIn(file, docs);
      const tries = await this.triesToday();
      if (!tries) return "the day's tries cannot be read";
      // Most unread first, and after those the ones that failed, the one tried longest ago first.
      const failedAt = ({ theme }: Waiting) => tries.failed[theme.id]?.at ?? 0;
      this.waiting.sort((a, b) => failedAt(a) - failedAt(b) || b.unread.length - a.unread.length);
      const next = this.waiting.find((w) => !seen.has(w.theme.id) && !this.rests(w.theme, tries));
      if (!next) {
        // One document can be the trouble itself, so one silent theme with others after it says nothing yet.
        if (silentInRow > 0) return this.apiIsDown();
        return seen.size > 0 ? "done" : "nothing new";
      }
      if (this.usedUp(tries)) return "the day's tries are used";
      const { theme } = next;
      seen.add(theme.id);

      const stored = file.stories[theme.id]?.turns ?? [];
      const prepared = await this.prepare(next, stored, docs);
      if (signal.aborted) return "stopped";
      if ("skip" in prepared) {
        log.info("Theme {theme} of {wiki} waits: {why}", { wiki: entry.name, theme: theme.id, why: prepared.skip });
        silentInRow = prepared.silent ? silentInRow + 1 : 0;
        if (silentInRow === 2) return this.apiIsDown();
        continue;
      }
      silentInRow = 0;

      // Right before it is paid for: fetching can pass midnight, and another run can have counted since.
      const now = await this.triesToday();
      if (!now) return "the day's tries cannot be read";
      if (this.usedUp(now)) return "the day's tries are used";
      if (!(await this.saveTries({ ...now, tries: now.tries + 1 }))) return "the try could not be counted";
      if (signal.aborted) return "stopped";
      this.tried++;

      const tried: StoryTry = { theme: theme.id, calls: [], ruledOut: [], checkerOut: [], changed: [], saved: [] };
      const res = await this.tryTheme(theme, stored, prepared.sources, now.day, tried);
      // The try is used, but the theme has not failed. After a stop nothing more is written.
      if (res.end === "stopped") return "stopped";
      if ("why" in res) tried.failed = res.why;
      await deps.onTry?.(tried);
      // A second call is made only after the first was answered, and so paid for.
      if (res.end === "slept" && tried.calls.length === 1) {
        log.info("The theme stories of {wiki} stop at {theme}, and its try is given back: {why}", { wiki: entry.name, theme: theme.id, why: res.why });
        await this.changeTries((t) => ({ ...t, tries: t.day === now.day ? Math.max(0, t.tries - 1) : t.tries }));
        return "the machine slept";
      }
      if (res.end === "saved") {
        this.saved.add(theme.id);
        modelFailuresInRow = 0;
        if (!now.saved || now.failed[theme.id]) await this.changeTries(({ failed: { [theme.id]: _, ...failed }, ...t }) => ({ ...t, failed, saved: true }));
        continue;
      }
      this.failed.add(theme.id);
      log.warn("No story for theme {theme} of {wiki}: {why}", { wiki: entry.name, theme: theme.id, why: res.why });
      await this.changeTries((t) => ({ ...t, failed: { ...t.failed, [theme.id]: { at: deps.now(), times: (t.failed[theme.id]?.times ?? 0) + 1 } } }));
      if (res.end === "slept") return "the machine slept";
      if (res.end === "write") return "a story could not be saved";
      if (++modelFailuresInRow === MODEL_FAILURES_MAX) return "two themes in a row failed at the model";
    }
  }

  private apiIsDown(): string {
    log.warn("The theme stories of {wiki} stop: the knowledge API does not answer", { wiki: this.entry.name });
    return "the knowledge API does not answer";
  }

  /** The stories on disk now; null, with a warning, when a file is there and cannot be read, or was there in this run or an earlier one and is gone. */
  private async stories(): Promise<ThemeStories | null> {
    const stored = await this.deps.readStored(path.join(this.entry.root, THEME_STORIES_FILE));
    if (stored.kind === "missing" && !this.seenFile && !(await this.savedBefore())) return emptyThemeStories();
    this.seenFile = true;
    const file = stored.kind === "text" ? parseThemeStories(stored.text) : null;
    if (!file) {
      const what =
        stored.kind === "missing"
          ? `is gone, and is not made again without its stories. Take it from the last commit that had it, which \`git log -1 --diff-filter=d -- ${THEME_STORIES_FILE}\` in the wiki's folder names, or delete ${this.deps.tries.file(this.entry.name)} to start again from nothing`
          : "is there and cannot be read, so it is left as it is";
      log.warn("No theme stories for {wiki}: {file} {what}", { wiki: this.entry.name, file: THEME_STORIES_FILE, what });
    }
    return file;
  }

  /** Has this machine saved a story of the wiki? False when its tries cannot be read: `triesToday` stops the run on that before anything is paid for. */
  private async savedBefore(): Promise<boolean> {
    const tries = await this.deps.tries.read(this.entry.name).catch(() => null);
    return tries?.saved === true;
  }

  private async write(change: (file: ThemeStories) => ThemeStories, over: { commitMessage: string; commit?: null }): Promise<WorkMapWriteOutcome> {
    const wrote = await this.track(
      (this.deps.write ?? writeThemeStoriesFile)({ wikiDir: this.entry.root, change, proceed: () => !this.signal.aborted, mustExist: this.seenFile, ...over }),
    );
    if (wrote.outcome === "written") this.seenFile = true;
    return wrote;
  }

  /** What the day has used, in Oslo at this moment; null, with a warning, when it is not known. */
  private async triesToday(): Promise<StoryTries | null> {
    try {
      const stored = await this.deps.tries.read(this.entry.name);
      const day = osloDay(this.deps.now());
      return { day, tries: stored?.day === day ? stored.tries : 0, failed: stored?.failed ?? {}, ...(stored?.saved ? { saved: true } : {}) };
    } catch (err) {
      log.warn("The theme stories of {wiki} stop: the file with the day's tries is there and cannot be read: {error}", { wiki: this.entry.name, error: loggedFacts(err) });
      return null;
    }
  }

  private usedUp = (tries: StoryTries): boolean => tries.tries >= (this.deps.triesPerDay ?? STORY_TRIES_PER_DAY);

  /** False, with a warning, when it was not written. A theme that is not in the map keeps its failures for the days it would rest. */
  private async saveTries(next: StoryTries): Promise<boolean> {
    const failed = Object.fromEntries(Object.entries(next.failed).filter(([id, last]) => this.map.efforts.some((t) => t.id === id) || restDaysLeft(last.at, next.day)));
    try {
      await this.deps.tries.write(this.entry.name, { ...next, failed });
      return true;
    } catch (err) {
      log.warn("The tries of the theme stories of {wiki} were not written: {error}", { wiki: this.entry.name, error: loggedFacts(err) });
      return false;
    }
  }

  /** After a try. A failure here can lose a theme's place in the order, a step towards its rest, a try to give back, or the mark that a story was saved. */
  private async changeTries(change: (tries: StoryTries) => StoryTries): Promise<void> {
    const now = await this.triesToday();
    if (now) await this.saveTries(change(now));
  }

  /** The themes with a source to read that has a saved document; `docs` null: with a source to read. */
  private waitingIn(file: ThemeStories, docs: ReadonlyMap<string, SavedDoc> | null): Waiting[] {
    return this.map.efforts
      .map((theme) => {
        const read = new Set(file.stories[theme.id]?.read ?? []);
        return { theme, unread: theme.pages.map((p) => p.id).filter((id) => !read.has(id) && this.byPath.has(id) && (!docs || docs.has(id))) };
      })
      .filter((w) => w.unread.length > 0);
  }

  private rests(theme: ThemeMapTheme, { day, failed }: StoryTries): boolean {
    const last = failed[theme.id];
    return last !== undefined && last.times >= FAILED_TRIES_BEFORE_REST && restDaysLeft(last.at, day);
  }

  /**
   * The sources the writer gets, with the words spoken, oldest first. A story
   * with no turns is told again from all its sources. One without an original
   * is left out and stays unread; an unread one that got no answer in time
   * makes the theme wait, since the next night may have it.
   */
  private async prepare({ theme, unread }: Waiting, stored: readonly StoryTurn[], docs: ReadonlyMap<string, SavedDoc>): Promise<Prepared> {
    const { deps, entry, signal } = this;
    const given = stored.length > 0 ? unread : theme.pages.map((p) => p.id);
    const found: Omit<StorySource, "id">[] = [];
    let answered = false;
    let late: unknown;
    await mapPool(given, DOCUMENTS_AT_ONCE, async (relPath) => {
      const [page, doc] = [this.byPath.get(relPath), docs.get(relPath)];
      if (signal.aborted || !page || !doc) return;
      try {
        const saved = await deps.docs.document(doc, DOCUMENT_MS);
        answered = true;
        const spoken = typeof saved.text === "string" ? splitTranscript(saved.text).transcript?.trim() : "";
        const text = await deps.readText(path.join(entry.root, relPath));
        if (!spoken || text === null) return;
        const { author, upload_date } = saved.metadata ?? {};
        found.push({
          relPath,
          title: page.title,
          author: typeof author === "string" ? author : "",
          published: readerDay(upload_date) ?? readerDay(normalizeUploadDate(String(upload_date))) ?? "",
          saved: createdDayOf(page) ?? osloDay(deps.now()),
          page: asMaterial(stripFrontmatter(text).trim()),
          original: asMaterial(spoken),
        });
      } catch (err) {
        if ((err as { upstreamStatus?: unknown }).upstreamStatus !== undefined) answered = true;
        else if (unread.includes(relPath)) late ??= err;
      }
    });
    if (late !== undefined) return { skip: `an original did not come (${loggedFacts(late)})`, ...(answered ? {} : { silent: true }) };
    if (!found.some((s) => unread.includes(s.relPath))) return { skip: "no new source has an original" };
    found.sort((a, b) => a.saved.localeCompare(b.saved) || a.relPath.localeCompare(b.relPath));
    return { sources: found.map((s, i) => ({ id: `S${i + 1}`, ...s })) };
  }

  /** One theme: both calls and the write. What was found on the way goes into `tried`. */
  private async tryTheme(theme: ThemeMapTheme, stored: readonly StoryTurn[], sources: StorySource[], today: string, tried: StoryTry): Promise<TryEnd> {
    const words = sourceWords(sources);
    const wrote = await this.ask("writer", theme, writerRequest(theme, today, stored, sources), tried, (raw) => readWriterAnswer(raw, stored, words));
    if ("end" in wrote) return wrote;
    const { items, none } = wrote.answer;
    tried.ruledOut = wrote.answer.out;
    this.count.ruledOut += tried.ruledOut.length;

    if (items.length > 0) {
      const checked = await this.ask("checker", theme, checkerRequest(theme, items, sources), tried, (raw) => applyVerdicts(raw, items, stored, words));
      if ("end" in checked) return checked;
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
    return this.saveNews(theme.id, { turns, overtaken, none, read: sources.map((s) => s.relPath), at, model: this.deps.model });
  }

  private async saveNews(themeId: string, news: StoryNews): Promise<TryEnd> {
    const windowStart = themeWindowStart(osloDay(this.map.runAtMs));
    // Only a day the index knows can say that no later map reaches back to a source.
    const canReturn = (relPath: string) => {
      const page = this.byPath.get(relPath);
      return ((page && createdDayOf(page)) ?? windowStart) >= windowStart;
    };
    let story: ThemeStory | undefined;
    const wrote = await this.write(
      (file) => {
        const next = withStoryNews(file, themeId, news, canReturn);
        story = next.stories[themeId];
        return next;
      },
      { commitMessage: "", commit: null },
    );
    // Also «locked»: the stop can come while the write waits for the lock.
    if (this.signal.aborted && wrote.outcome !== "written") return { end: "stopped" };
    if ("reason" in wrote) return { end: "write", why: `it was not written: ${wrote.reason}` };
    // What is in the file: the limit of twelve can leave a new turn out.
    this.count.turns += news.turns.filter((t) => story?.turns.includes(t)).length;
    this.count.overtaken += news.overtaken.filter((o) => story?.turns.some((t) => t.overtaken === o.line)).length;
    return { end: "saved" };
  }

  private async ask<T>(
    job: StoryCall["job"],
    theme: ThemeMapTheme,
    request: { systemPrompt: string; prompt: string },
    tried: StoryTry,
    read: (raw: unknown) => T | null,
  ): Promise<{ answer: T } | TryEnd> {
    const { deps, entry } = this;
    const started = performance.now();
    const budget = watchBudget(WORK_MAP_TIMEOUT_MS, deps.clocks);
    const call: StoryCall = { job, costUsd: 0, seconds: 0, answer: null };
    tried.calls.push(call);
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
      if (this.signal.aborted) return { end: "stopped" };
      call.answer = jsonOf(reply.text);
      const answer = read(call.answer);
      return answer ? { answer } : { end: "model", why: `the ${job}'s answer was not the JSON it was asked for (${reply.text.length} chars)` };
    } catch (err) {
      if (this.signal.aborted) return { end: "stopped" };
      const slept = timedOut(err) ? budget() : null;
      if (slept) return { end: "slept", why: sleptThroughText(slept.awakeMs, WORK_MAP_TIMEOUT_MS) };
      return { end: "model", why: `the ${job}'s call failed: ${loggedFacts(err)}` };
    } finally {
      call.seconds = Math.round((performance.now() - started) / 1000);
    }
  }
}

/** Is `day` less than `REST_DAYS` after the day of `at`? */
const restDaysLeft = (at: number, day: string): boolean => addDays(osloDay(at), REST_DAYS) > day;

/** `extractJson`'s own error quotes the answer, so it is not let out. */
function jsonOf(text: string): unknown {
  try {
    return extractJson<unknown>(text);
  } catch {
    return null;
  }
}

/** One warning at boot for each name in `WIKI_THEME_STORIES` that can never have a run, with the first reason that holds. */
export async function warnThemeStoryWikis(
  names: readonly string[],
  workMapWikis: readonly string[],
  registry: () => readonly WikiRegistryEntry[],
  readerConfigOf: (root: string) => Promise<FileRead>,
): Promise<void> {
  const why = async (name: string): Promise<string | null> => {
    const entry = registry().find((e) => e.name.toLowerCase() === name);
    if (!entry) return "is not a registered wiki";
    if (!workMapWikis.some((w) => w.toLowerCase() === name)) return "WORK_MAP_WIKIS does not list";
    if (entry.source !== "bot") return "is not a bot's own wiki, so its saved documents cannot be looked up";
    const config = await readerConfigOf(entry.root);
    const kind = config.kind === "error" ? null : workMapKindFromReaderText(config.kind === "text" ? config.text : null);
    if (!kind?.ok) return "has a .wiki-reader.json that cannot be read";
    return kind.kind === "themes" ? null : "makes no themes map";
  };
  for (const wiki of new Set(names.map((n) => n.toLowerCase()))) {
    const reason = await why(wiki);
    if (reason) log.warn("WIKI_THEME_STORIES names {wiki}, which {reason}: it gets no stories", { wiki, reason });
  }
}
