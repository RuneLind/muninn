/**
 * Earlier work: the efforts that left the work map, and the pages that left an
 * effort still in it (plan `muninn-wiki-rail-tabs`, «Earlier work lives beside
 * the map»). They are kept in `.work-map-earlier.json` beside the map, not in
 * it: the map is written whole by a run that read its input minutes before,
 * and its schema drops a key it does not know (D19).
 *
 * The file holds one entry per effort id (name, parent, last state and line,
 * the pages it once held) and, per effort, the last tree edge each page had.
 * An entry whose id is a living effort is that effort's «Earlier in this
 * effort». Nothing the listing can say is stored: a page that is gone stays in
 * its entry and the reader skips it (D23).
 *
 * This module decides and reads; it writes nothing. The one write is
 * `putEarlierList` in `write.ts`. It loads zod, so the browser takes only
 * types from here.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { normalizeRelPath as key } from "../rel-path.ts";
import { earlierLastWorkMs } from "./ids.ts";
import { EFFORT_STATES, effortId, PAGE_ROLES, type WorkMap } from "./schema.ts";

/** The list, at the wiki root. A dot file, so the index never lists it. */
export const EARLIER_FILE = ".work-map-earlier.json";
/** The same bytes, written last: what a broken list is read back from (D24). */
export const EARLIER_COPY_FILE = ".work-map-earlier.copy.json";
/** A stored map that did not parse, kept before a run replaces it. */
export const UNREADABLE_MAP_FILE = ".work-map.unreadable.json";

const EARLIER_VERSION = 1;
/** Who placed a page in its entry. */
export const EARLIER_SOURCES = ["map", "declared", "series", "run"] as const;

/** One effort's entry. The preview of the run over the rest holds its own in
 *  this shape (`earlier-preview.ts`). */
export const earlierEntrySchema = z.object({
  id: effortId,
  name: z.string(),
  parent: effortId.optional(),
  state: z.enum(EFFORT_STATES),
  oneLine: z.string(),
  /** The series this entry was made for, as `seriesCensusKey` folds it: how
   *  the placing rule finds it again. */
  series: z.string().optional(),
  pages: z.array(z.object({ id: z.string(), role: z.enum(PAGE_ROLES), source: z.enum(EARLIER_SOURCES) })),
});
/** `[page, the page it was derived from]`. */
export const earlierEdgeSchema = z.tuple([z.string(), z.string()]);

const earlierSchema = z.object({
  version: z.literal(EARLIER_VERSION),
  /** The day the series script was applied (PR 3, D26). With it the nightly
   *  change uses the placing rule and the rail's tabs draw no shelf. */
  placed: z.string().optional(),
  entries: z.array(earlierEntrySchema),
  /** Per effort, living ones included. The only place an edge is kept. */
  edges: z.array(z.object({ id: effortId, from: z.array(earlierEdgeSchema) })),
});

export type EarlierList = z.infer<typeof earlierSchema>;
export type EarlierEntry = EarlierList["entries"][number];
export type EarlierEdge = EarlierList["edges"][number]["from"][number];

export const emptyEarlierList = (): EarlierList => ({ version: EARLIER_VERSION, entries: [], edges: [] });

/** The stored form; two equal lists serialize to equal bytes. The schema's
 *  parse gives every object its key order, whatever order a change built it in:
 *  the bytes decide whether a write changes anything. */
export function serializeEarlierList(list: EarlierList): string {
  return `${JSON.stringify(earlierSchema.parse(list), null, 1)}\n`;
}

/** Parse stored text; null on any mismatch. */
export function parseEarlierList(text: string): EarlierList | null {
  try {
    const r = earlierSchema.safeParse(JSON.parse(text));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

// ── Reading ───────────────────────────────────────────────────────────────

/** One file as read: only `ENOENT` is «missing», every other failure is an
 *  error, so a file that is there is never taken for none (D24). */
export type FileRead =
  | { kind: "text"; text: string; bytes?: Uint8Array }
  | { kind: "missing" }
  | { kind: "error"; reason: string };

export async function readFileState(absPath: string): Promise<FileRead> {
  try {
    const bytes = await readFile(absPath);
    return { kind: "text", text: bytes.toString("utf8"), bytes };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
    return { kind: "error", reason: err instanceof Error ? err.message : String(err) };
  }
}

/** The list as stored: from the file, else from its copy (`fromCopy` says what
 *  was wrong with the file), else refused. `file` and `copy` are the reads. */
export type EarlierRead =
  | { ok: true; list: EarlierList; fromCopy?: string; file: FileRead; copy: FileRead }
  | { ok: false; reason: string };

export async function readEarlierList(root: string, read: (absPath: string) => Promise<FileRead> = readFileState): Promise<EarlierRead> {
  const file = await read(path.join(root, EARLIER_FILE));
  const copy = await read(path.join(root, EARLIER_COPY_FILE));
  const parsed = file.kind === "text" ? parseEarlierList(file.text) : null;
  if (parsed) return { ok: true, list: parsed, file, copy };
  if (file.kind === "missing" && copy.kind === "missing") return { ok: true, list: emptyEarlierList(), file, copy };
  const wrong = (r: FileRead) => (r.kind === "missing" ? "is missing" : r.kind === "error" ? "could not be read" : "does not parse");
  const fromCopy = copy.kind === "text" ? parseEarlierList(copy.text) : null;
  if (fromCopy) return { ok: true, list: fromCopy, fromCopy: `${EARLIER_FILE} ${wrong(file)}`, file, copy };
  return { ok: false, reason: `${EARLIER_FILE} ${wrong(file)} and ${EARLIER_COPY_FILE} ${wrong(copy)}` };
}

// ── The two changes ───────────────────────────────────────────────────────

/**
 * `older`'s edges under `newer`'s: a page keeps its newer edge, and an older
 * edge that would close a cycle with the edges already kept is dropped. Each
 * map is free of cycles and their union is not. Sorted by page, so a night
 * that changes nothing gives the same bytes.
 */
export function mergeEdges(newer: readonly EarlierEdge[], older: readonly EarlierEdge[]): EarlierEdge[] {
  const kept = new Map<string, EarlierEdge>();
  for (const edge of [...newer, ...older]) {
    const page = key(edge[0]);
    if (kept.has(page)) continue;
    let at: string | undefined = key(edge[1]);
    while (at !== undefined && at !== page) {
      const up = kept.get(at);
      at = up && key(up[1]);
    }
    if (at === undefined) kept.set(page, [edge[0], edge[1]]);
  }
  return [...kept].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, edge]) => edge);
}

type MapEfforts = Pick<WorkMap, "efforts">;

const mapEdges = (map: MapEfforts | null, id: string): EarlierEdge[] =>
  (map?.efforts.find((e) => e.id === id)?.pages ?? []).flatMap((p): EarlierEdge[] => (p.derivedFrom === undefined ? [] : [[p.id, p.derivedFrom]]));

const heldPages = (groups: readonly { pages: readonly { id: string }[] }[]) => new Set(groups.flatMap((g) => g.pages.map((p) => key(p.id))));

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : 1);

/** Did the placing rule put this page in its entry? It takes these out and
 *  places them again on every run (D31). */
export const isPlacedPage = (p: EarlierEntry["pages"][number]) => p.source === "declared" || p.source === "series";

/** A list with the mark in its one stored order: entries by id, and in each
 *  entry the rule's pages by path after the others. Without the mark the
 *  list is as PR 2 orders it. */
function inStoredOrder(list: EarlierList): EarlierList {
  if (!list.placed) return list;
  const byPath = (a: { id: string }, b: { id: string }) => (key(a.id) < key(b.id) ? -1 : 1);
  const entries = list.entries.map((e) => ({ ...e, pages: [...e.pages.filter((p) => !isPlacedPage(p)), ...e.pages.filter(isPlacedPage).sort(byPath)] }));
  return { ...list, entries: entries.sort(byId) };
}

/** What the placing rule (`placing.ts`) answers: the entries with its pages in
 *  them, and one link edge per page it placed for its series. */
export interface PlacedEntries {
  entries: EarlierEntry[];
  links: ReadonlyMap<string, readonly EarlierEdge[]>;
}
/** The rule as {@link nightlyChange} calls it, after steps 1 and 2. An entry
 *  those steps emptied is still there, for its fields. */
export type PlaceEntries = (entries: EarlierEntry[]) => PlacedEntries;

/**
 * The nightly change, from the stored map (`previous`) to tonight's:
 * 1. a page `previous` held and tonight places nowhere goes into that
 *    effort's entry, unless an entry holds it; the fields of every entry whose
 *    effort `previous` holds follow it, so an effort is kept as it last was;
 * 2. a page tonight places leaves every entry, and an empty entry goes;
 * 3. the remembered edges take `previous`' and then tonight's
 *    ({@link mergeEdges}); those of an effort neither living nor in an entry go.
 *
 * `place` (a list with the mark only) is the placing rule, between 2 and 3. On a
 * list with the mark the remembered edge of every page that is `series` in that
 * effort's entry, before or after the rule, is taken out before 3: a link is then
 * never taken for a map's edge, and a page that becomes `series` loses the map
 * edge remembered for it at once. The links go in last, as the oldest, so none
 * pushes out a map's edge. They are the rule's, or on a night it gave no answer
 * the stored ones of the `series` pages still in the entry.
 */
export function nightlyChange(list: EarlierList, previous: MapEfforts | null, tonight: MapEfforts, place?: PlaceEntries): EarlierList {
  const entries = list.entries.map((e) => ({ ...e, pages: [...e.pages] }));
  const living = heldPages(tonight.efforts);
  const held = heldPages(entries);
  const seen = new Set<string>();
  for (const e of previous?.efforts ?? []) {
    // A second effort with a used id is no effort of its own (`joinWorkMap`).
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    let entry = entries.find((x) => x.id === e.id);
    // Pages tonight places are taken out of every entry below.
    for (const p of e.pages) {
      const k = key(p.id);
      if (held.has(k)) continue;
      held.add(k);
      if (!entry) entries.push((entry = { id: e.id, name: e.name, state: e.state, oneLine: e.oneLine, pages: [] }));
      entry.pages.push({ id: p.id, role: p.role, source: "map" });
    }
    if (!entry) continue;
    entry.name = e.name;
    entry.state = e.state;
    entry.oneLine = e.oneLine;
    if (e.parent !== undefined) entry.parent = e.parent;
  }
  const left = entries.map((e) => ({ ...e, pages: e.pages.filter((p) => !living.has(key(p.id))) }));
  const placed = place?.(left);
  const kept = (placed?.entries ?? left).filter((e) => e.pages.length > 0);
  const ids = new Set([...tonight.efforts.map((e) => e.id), ...kept.map((e) => e.id)]);
  const seriesIn = (of: readonly EarlierEntry[], id: string) =>
    new Set((list.placed ? (of.find((e) => e.id === id)?.pages ?? []) : []).filter((p) => p.source === "series").map((p) => key(p.id)));
  const edges = [...ids].map((id) => {
    const [before, after] = [seriesIn(list.entries, id), seriesIn(kept, id)];
    const stored = list.edges.find((x) => x.id === id)?.from ?? [];
    const remembered = stored.filter(([page]) => !before.has(key(page)) && !after.has(key(page)));
    const links = placed ? (placed.links.get(id) ?? []) : stored.filter(([page]) => after.has(key(page)));
    return { id, from: mergeEdges(mergeEdges(mapEdges(tonight, id), mergeEdges(mapEdges(previous, id), remembered)), links) };
  });
  return inStoredOrder({ ...markOf(list), version: EARLIER_VERSION, entries: kept, edges: edges.filter((e) => e.from.length > 0).sort(byId) });
}

/** The mark, for a change to carry on: only the script sets it. */
const markOf = (list: EarlierList): Pick<EarlierList, "placed"> => (list.placed === undefined ? {} : { placed: list.placed });

/**
 * A script's change: `add`'s pages go into entries, skipping a page an effort
 * of the stored map or an entry already holds. An entry that does not exist is
 * made with `add`'s fields; the fields of one that does never change. An edge
 * is filled in only where the list has none, as the older one.
 */
export function addToEarlier(list: EarlierList, stored: MapEfforts | null, add: EarlierList): EarlierList {
  const entries = list.entries.map((e) => ({ ...e, pages: [...e.pages] }));
  const held = new Set([...heldPages(stored?.efforts ?? []), ...heldPages(entries)]);
  for (const a of add.entries) {
    const pages = a.pages.filter((p) => !held.has(key(p.id)) && !!held.add(key(p.id)));
    if (!pages.length) continue;
    const entry = entries.find((e) => e.id === a.id);
    if (entry) entry.pages.push(...pages);
    else entries.push({ ...a, pages });
  }
  const alive = new Set([...(stored?.efforts ?? []).map((e) => e.id), ...entries.map((e) => e.id)]);
  const edges = new Map(list.edges.map((e) => [e.id, e.from]));
  for (const a of add.edges) if (alive.has(a.id)) edges.set(a.id, mergeEdges(edges.get(a.id) ?? [], a.from));
  return inStoredOrder({ ...markOf(list), version: EARLIER_VERSION, entries, edges: [...edges].map(([id, from]) => ({ id, from })).sort(byId) });
}

/**
 * The list a wiki would hold had the nightly change run on every map in
 * `maps`, oldest first, ending with the stored one.
 */
export function replayEarlier(maps: readonly MapEfforts[]): EarlierList {
  let list = emptyEarlierList();
  maps.forEach((map, i) => (list = nightlyChange(list, maps[i - 1] ?? null, map)));
  return list;
}

// ── What the run is told ──────────────────────────────────────────────────

/** The previous map as the digest and the normalizer read it. */
export type PreviousEfforts = Pick<WorkMap, "efforts" | "retired"> & { runAtMs?: number };

/**
 * `previous` with the earlier ids added to its `retired` list, in memory only
 * (D22): the organizer sees each id once and can bring one back (D18), and a
 * page that declares one does too. With no previous map, the ids of every
 * entry with a listed page, living efforts' included.
 */
export function withEarlierIds(
  previous: WorkMap | null,
  list: EarlierList,
  pages: readonly { relPath: string; workedMs?: number; gitTouchedMs?: number }[],
): PreviousEfforts | null {
  const known = new Set([...(previous?.efforts ?? []), ...(previous?.retired ?? [])].map((e) => e.id));
  const listed = new Map(pages.map((p) => [key(p.relPath), p]));
  const added = list.entries.flatMap((e) => {
    const here = e.pages.flatMap((p) => listed.get(key(p.id)) ?? []);
    return known.has(e.id) || !here.length ? [] : [{ id: e.id, name: e.name, lastActive: earlierLastWorkMs(here) }];
  });
  if (!added.length) return previous;
  return { ...(previous ?? { efforts: [] }), retired: [...(previous?.retired ?? []), ...added] };
}

/**
 * An effort the normalizer brought back from `retired` has only its name for a
 * one line; its entry holds the real one. `answered` is the ids the model
 * itself returned: their text is the model's and stays.
 */
export function restoreOneLines<E extends { id: string; oneLine: string }>(
  efforts: readonly E[],
  answered: ReadonlySet<string>,
  previous: PreviousEfforts | null,
  list: EarlierList,
): E[] {
  const inMap = new Set((previous?.efforts ?? []).map((e) => e.id));
  return efforts.map((e) => {
    const entry = answered.has(e.id) || inMap.has(e.id) ? undefined : list.entries.find((x) => x.id === e.id);
    return entry ? { ...e, oneLine: entry.oneLine } : e;
  });
}
