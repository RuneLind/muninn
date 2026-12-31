/**
 * The nightly placing of new pages on a wiki's page map (`page-map.ts`), a check
 * of its own in the work map's loop. No model call: the words go through the
 * local embedding model. The rule is pure, in `page-map-place.ts`.
 */
import path from "node:path";
import { getLog } from "../../logging.ts";
import { coverageKey } from "../index-coverage.ts";
import type { WikiRegistryEntry } from "../registry.ts";
import type { WikiIndex, WikiPageMeta } from "../store.ts";
import type { FileRead } from "./earlier.ts";
import { osloDay } from "./ids.ts";
import { PAGE_MAP_FILE, parsePageMap, type PageMap } from "./page-map.ts";
import { comeAndGone, isMapPage, mapWords, placePages, type MapPage } from "./page-map-place.ts";
import { createdDayOf } from "./theme-digest.ts";
import { writePageMapFile } from "./write.ts";

const log = getLog("wiki", "page-map");

/** More old pages than this without a vector: the model is down, and a place given now would stay. */
const NO_VECTOR_MAX = 20;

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
  /** `noVector`: new pages the model gave nothing for; the next night tries them again. `held`: too many pages are gone. */
  | { outcome: "ok"; placed: number; noVector: number; vectors: number; goneToday: number; held: boolean; written: boolean }
  | { outcome: "failed"; reason: string }
  | { outcome: "aborted" };

/** The index's pages that belong on the map, by `coverageKey`. */
export const mapPagesOf = (pages: readonly WikiPageMeta[]): Map<string, WikiPageMeta> => new Map(pages.filter(isMapPage).map((p) => [coverageKey(p.relPath), p]));

/** The links between the pages of the map, as `placePages` reads them. */
export const mapLinksOf = (outgoing: WikiIndex["outgoing"]): Map<string, string[]> => new Map([...outgoing].map(([from, to]) => [coverageKey(from), to.map(coverageKey)]));

/** One page's vector; null when the page is gone or the model gave none. */
export async function pageVector(root: string, page: WikiPageMeta, deps: Pick<PageMapDeps, "readText" | "embed">): Promise<number[] | null> {
  const text = await deps.readText(path.join(root, page.relPath));
  return text === null ? null : deps.embed(mapWords({ title: page.title.normalize("NFC"), tags: page.tags }, text));
}

/** Vectors for the new pages, then for the old ones; a reason when they are too few to place by. */
async function vectorsFor(
  root: string,
  fresh: readonly WikiPageMeta[],
  old: readonly WikiPageMeta[],
  deps: PageMapDeps,
  signal: AbortSignal,
): Promise<{ vectors: Map<string, number[]> } | { why: string } | null> {
  const vectors = new Map<string, number[]>();
  const take = async (page: WikiPageMeta) => {
    const v = await pageVector(root, page, deps);
    if (v) vectors.set(coverageKey(page.relPath), v);
    return v !== null;
  };
  for (const page of fresh) {
    if (signal.aborted) return null;
    await take(page);
  }
  const why = "the embedding model gave no vectors";
  if (vectors.size === 0) return { why };
  let missing = 0;
  for (const page of old) {
    if (signal.aborted) return null;
    if (!(await take(page)) && ++missing > NO_VECTOR_MAX) return { why };
  }
  return missing === old.length ? { why } : { vectors };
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
  const pages = [...metas.values()].map((p): MapPage => {
    const written = createdDayOf(p);
    return { path: p.relPath.normalize("NFC"), title: p.title.normalize("NFC"), day: written && written < today ? written : today };
  });
  const before = comeAndGone(stored, pages, today);
  let vectors = new Map<string, number[]>();
  if (!before.held && before.fresh.length > 0) {
    const fresh = new Set(before.fresh.map((p) => coverageKey(p.path)));
    const of = (isFresh: boolean) => [...metas].filter(([key]) => fresh.has(key) === isFresh).map(([, p]) => p);
    const got = await vectorsFor(entry.root, of(true), of(false), deps, signal);
    if (!got) return { outcome: "aborted" };
    if ("why" in got) return failed(got.why);
    vectors = got.vectors;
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
  if (noVector > 0) log.warn("Page map of {wiki}: {noVector} new page(s) got no vector and wait for the next night", { wiki: entry.name, noVector });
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
