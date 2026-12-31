/**
 * The nightly placing of new pages on a wiki's page map (`page-map.ts`), a check
 * of its own in the work map's loop. No model call: the words go through the
 * local embedding model. The rule is pure, in `page-map-place.ts`.
 */
import path from "node:path";
import { isCalendarDay } from "../../format/calendar-day.ts";
import { getLog } from "../../logging.ts";
import { coverageKey } from "../index-coverage.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import type { WikiIndex, WikiPageMeta } from "../store.ts";
import type { FileRead } from "./earlier.ts";
import { osloDay } from "./ids.ts";
import { PAGE_MAP_FILE, parsePageMap, type PageMap } from "./page-map.ts";
import { comeAndGone, isMapPage, mapWords, placePages, type MapPage } from "./page-map-place.ts";
import { writePageMapFile } from "./write.ts";

const log = getLog("wiki", "page-map");

/** More old pages than this without a vector: too few to place by, and a place given now would stay. */
const NO_VECTOR_MAX = 20;
/** So many new pages in a row without an answer: an old one is asked before the next. */
const SILENT_ROW_MAX = 5;

export interface PageMapDeps {
  now: () => number;
  index: (root: string) => Promise<Pick<WikiIndex, "pages" | "outgoing"> | null>;
  readText: (absPath: string) => Promise<string | null>;
  readStored: (absPath: string) => Promise<FileRead>;
  /** The local model; null when it cannot. */
  embed: (text: string) => Promise<number[] | null>;
  write?: typeof writePageMapFile;
}

export type PageMapResult =
  /** `noVector`: new pages that could not be read or got no vector; the next night tries them again. `held`: too many pages are gone. */
  | { outcome: "ok"; placed: number; noVector: number; vectors: number; goneToday: number; held: boolean; written: boolean }
  | { outcome: "failed"; reason: string }
  | { outcome: "aborted" };

/** The index's pages that belong on the map, by `coverageKey`. */
export const mapPagesOf = (pages: readonly WikiPageMeta[]): Map<string, WikiPageMeta> => new Map(pages.filter(isMapPage).map((p) => [coverageKey(p.relPath), p]));

/** The links between the pages of the map, as `placePages` reads them. */
export const mapLinksOf = (outgoing: WikiIndex["outgoing"]): Map<string, string[]> => new Map([...outgoing].map(([from, to]) => [coverageKey(from), to.map(coverageKey)]));

/** One page's vector; null when the page is gone, or when the model gave none or one with NaN in it. Every vector comes in here. */
export async function pageVector(root: string, page: WikiPageMeta, deps: Pick<PageMapDeps, "readText" | "embed">): Promise<number[] | null> {
  const text = await deps.readText(path.join(root, page.relPath));
  if (text === null) return null;
  const v = await deps.embed(mapWords({ title: page.title.normalize("NFC"), tags: page.tags }, text));
  return v?.every(Number.isFinite) ? v : null;
}

/** The day a new page came: its `created` day, else that of its first commit, else today, and never later. The map does not read with a day the calendar has not, so such a day is none. */
function writtenDay(p: Pick<WikiPageMeta, "created" | "gitCreatedMs">, today: string): string {
  const created = p.created?.slice(0, 10) ?? "";
  const commit = new Date(p.gitCreatedMs || NaN).getTime();
  const day = isCalendarDay(created) ? created : Number.isNaN(commit) ? today : osloDay(commit);
  return isCalendarDay(day) && day < today ? day : today;
}

/**
 * Vectors for the new pages and the old ones; a reason when they are too few to
 * place by. Old pages tell whether the model is down: one must answer first, and
 * again after a row of silent new ones. A new page without a vector is then its own trouble.
 */
async function vectorsFor(
  root: string,
  fresh: readonly WikiPageMeta[],
  old: readonly WikiPageMeta[],
  deps: PageMapDeps,
  signal: AbortSignal,
): Promise<{ vectors: Map<string, number[]>; unread: number } | { why: string } | null> {
  const vectors = new Map<string, number[]>();
  const take = async (page: WikiPageMeta, missing: { unread: number; silent: number }): Promise<"vector" | "unread" | "silent"> => {
    let text: string | null = null;
    const v = await pageVector(root, page, { embed: deps.embed, readText: async (abs) => (text = await deps.readText(abs)) });
    if (v) {
      vectors.set(coverageKey(page.relPath), v);
      return "vector";
    }
    const why = text === null ? "unread" : "silent";
    missing[why]++;
    return why;
  };
  const oldMissing = { unread: 0, silent: 0 };
  const why = () =>
    [oldMissing.silent && "the embedding model gave no vectors", oldMissing.unread && `${oldMissing.unread} pages with a place could not be read`].filter(Boolean).join(", and ");
  let next = 0;
  for (; next < old.length && vectors.size === 0; next++) {
    if (signal.aborted) return null;
    await take(old[next]!, oldMissing);
    if (oldMissing.silent > NO_VECTOR_MAX) return { why: why() };
  }
  if (vectors.size === 0) return { why: oldMissing.silent ? why() : "no page with a place could be read" };
  const first = old[next - 1]!;
  /** Does the model still answer? The next old pages say, and with none left the first that did. */
  const stillAnswers = async (): Promise<boolean> => {
    while (!signal.aborted && oldMissing.silent <= NO_VECTOR_MAX) {
      const page = old[next];
      if (page) next++;
      if ((await take(page ?? first, oldMissing)) === "vector") return true;
      if (!page) return false;
    }
    return false;
  };
  const freshMissing = { unread: 0, silent: 0 };
  let got = 0;
  let row = 0;
  for (const page of fresh) {
    if (signal.aborted) return null;
    const gave = await take(page, freshMissing);
    if (gave === "vector") [got, row] = [got + 1, 0];
    else if (gave === "silent" && ++row === SILENT_ROW_MAX) {
      if (!(await stillAnswers())) return signal.aborted ? null : { why: why() };
      row = 0;
    }
  }
  if (got === 0) {
    if (row > 0 && !(await stillAnswers())) return signal.aborted ? null : { why: why() };
    return { vectors, unread: freshMissing.unread };
  }
  for (; oldMissing.silent + oldMissing.unread <= NO_VECTOR_MAX; next++) {
    if (next === old.length) return { vectors, unread: freshMissing.unread };
    if (signal.aborted) return null;
    await take(old[next]!, oldMissing);
  }
  return { why: why() };
}

/** Tonight's places for one wiki. Nothing is written unless the stored map was read. */
export async function runPageMap(entry: Pick<WikiRegistryEntry, "name" | "root">, deps: PageMapDeps, signal: AbortSignal): Promise<PageMapResult> {
  const failed = (reason: string): PageMapResult => ({ outcome: "failed", reason });
  const read = await deps.readStored(path.join(entry.root, PAGE_MAP_FILE));
  if (read.kind === "missing") return failed(`there is no ${PAGE_MAP_FILE}`);
  const stored = read.kind === "text" ? parsePageMap(read.text) : null;
  if (!stored) return failed(`${PAGE_MAP_FILE} cannot be read`);
  const index = await deps.index(entry.root);
  if (!index) return failed("the wiki has no index");
  if (signal.aborted) return { outcome: "aborted" };

  const today = osloDay(deps.now());
  const metas = mapPagesOf(index.pages);
  const pages = [...metas.values()].map((p): MapPage => ({ path: p.relPath.normalize("NFC"), title: p.title.normalize("NFC"), day: writtenDay(p, today) }));
  const before = comeAndGone(stored, pages, today);
  let vectors = new Map<string, number[]>();
  let unread = 0;
  if (!before.held && before.fresh.length > 0) {
    const fresh = new Set(before.fresh.map((p) => coverageKey(p.path)));
    const of = (isFresh: boolean) => [...metas].filter(([key]) => fresh.has(key) === isFresh).map(([, p]) => p);
    const got = await vectorsFor(entry.root, of(true), of(false), deps, signal);
    if (!got) return { outcome: "aborted" };
    if ("why" in got) return failed(got.why);
    ({ vectors, unread } = got);
  }
  const links = mapLinksOf(index.outgoing);

  // Worked out again on the file as it is inside the lock, which another machine may have sent since.
  let night = before;
  let placed = 0;
  const wrote = await (deps.write ?? writePageMapFile)({
    wikiDir: entry.root,
    commitMessage: `page-map: places for ${today}`,
    proceed: () => !signal.aborted,
    change: (now: PageMap | null) => {
      if (!now) throw new Error("the stored map is gone");
      night = comeAndGone(now, pages, today);
      if (night.held) return night.map;
      const done = placePages(night.map, night.fresh, vectors, links);
      placed = done.placed.length;
      return done.map;
    },
  });
  if (wrote.outcome !== "written" && wrote.outcome !== "noop") return failed(wrote.reason);
  if (signal.aborted && wrote.outcome === "noop") return { outcome: "aborted" };
  const { held, goneToday } = night;
  const noVector = held ? 0 : night.fresh.length - placed;
  if (held) log.warn("Page map of {wiki}: {goneToday} pages are gone since yesterday, so no page is placed today", { wiki: entry.name, goneToday });
  if (noVector > 0) log.warn("Page map of {wiki}: {noVector} new page(s) got no vector ({unread} could not be read) and wait for the next night", { wiki: entry.name, noVector, unread });
  log.info("Page map of {wiki}: {placed} placed, {goneToday} gone today", { wiki: entry.name, placed, goneToday });
  return { outcome: "ok", placed, noVector, vectors: vectors.size, goneToday, held, written: wrote.outcome === "written" };
}

/** Warn once for each wiki of `WIKI_PAGE_MAPS` whose pages can never be placed here, with the reason. */
export async function warnPageMapWikis(
  names: readonly string[],
  loopOff: string | null,
  workMapWikis: readonly string[],
  deps: { registry: () => readonly WikiRegistryEntry[]; isReadonlyRoot: (root: string) => boolean; readStored: (absPath: string) => Promise<FileRead> },
): Promise<void> {
  const why = async (name: string): Promise<string | null> => {
    if (loopOff) return `gets none here, since the work map's loop is off (${loopOff})`;
    const entry = deps.registry().find((e) => e.name.toLowerCase() === name);
    if (!entry) return "is not a registered wiki";
    if (!workMapWikis.some((w) => w.toLowerCase() === name)) return "WORK_MAP_WIKIS does not list";
    if (deps.isReadonlyRoot(entry.root)) return "is read-only (WIKI_READONLY_ROOTS)";
    const file = await deps.readStored(path.join(entry.root, PAGE_MAP_FILE));
    if (file.kind === "missing") return `has no ${PAGE_MAP_FILE}`;
    return file.kind === "text" && parsePageMap(file.text) ? null : `has a ${PAGE_MAP_FILE} that cannot be read`;
  };
  for (const wiki of new Set(names.map((n) => n.toLowerCase()))) {
    const reason = await why(wiki);
    if (reason) log.warn("WIKI_PAGE_MAPS names {wiki}, which {reason}: its new pages get no place on the map", { wiki, reason });
  }
}
