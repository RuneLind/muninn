/**
 * The placing rule (plan `muninn-wiki-rail-tabs`, «Series into efforts»): the
 * pages that declare an effort, and the pages of each series, go into the
 * entries of the earlier list. It runs inside the nightly change once a list
 * carries the mark (`placed`), and in the script that sets the mark
 * (`scripts/work-map-earlier-series.ts`).
 *
 * It places afresh every time (D31): it takes out what it placed before and
 * answers from the map, the pages an entry holds as `map` or `run`, and the
 * keys the pages have now. Only the names and ids of the entries it made are
 * kept. A page missing from the index stays where it is and counts for nothing,
 * so a run that read the wiki in the middle of a rebase is put right by the next.
 *
 * Pure. It reads keys people write, so `write.ts` runs it where a throw costs
 * the rule's night and never the map.
 */

import { displayTitleOf, type WikiListing } from "../core/wiki-filter.ts";
import { seriesHead, seriesMembersByFoldKey, seriesState } from "../core/wiki-groups.ts";
import { normalizeRelPath as key } from "../rel-path.ts";
import type { WikiPageMeta } from "../store.ts";
import { clip, DESCRIPTION_CHARS, NOTE_CHARS } from "./digest.ts";
import { isPlacedPage, nightlyChange, type EarlierEdge, type EarlierEntry, type EarlierList, type PlacedEntries } from "./earlier.ts";
import { declaredEffortOf, osloDay, pageNewerThanRun, roleFromFolder, slugifyEffortId } from "./ids.ts";
import type { WorkMap } from "./schema.ts";

/** What the rule reads of the wiki: the index's pages and its links. */
export interface PlacingIndex {
  pages: readonly WikiPageMeta[];
  /** `WikiIndex.outgoing`: normalized relPath → normalized targets, in order. */
  outgoing: ReadonlyMap<string, readonly string[]>;
}
type PlacingMap = Pick<WorkMap, "efforts" | "retired">;

/** One series, as the script's table shows it. */
export interface SeriesRow {
  series: string;
  /** The entry it went to; absent when every page that could go is left out. */
  to?: { id: string; name: string; oneLine: string };
  /** `joined`: an effort holds a page of it. `own`: an entry it had. */
  how: "joined" | "own" | "new" | "left-out";
  /** The winner is an effort of the map. */
  living: boolean;
  /** Its pages per effort that holds any, most first, before a sub-effort's
   *  count goes to its parent. */
  held: { id: string; pages: number }[];
  /** Every page of it that is in the index. */
  members: number;
  added: string[];
}
/** One page that declares an effort, put in that effort's entry. */
export interface DeclaredRow {
  page: string;
  to: string;
  /** The entry it was moved out of. */
  from?: string;
}
export interface PlacingReport {
  series: SeriesRow[];
  declared: DeclaredRow[];
}

const EFFORT_ID_MAX = 64;

/** The state a new entry gets from its pages, as the shelf reads a series. */
export const stateOfPages = (pages: readonly WikiPageMeta[], now: number): "shipped" | "quiet" =>
  seriesState(pages as unknown as WikiListing[], now).kind === "done" ? "shipped" : "quiet";

/** The page `p` grew out of (D29): the first page it links to that `may` accepts
 *  and that was created before it, a tie going by path. */
export function olderLinkOf(p: WikiPageMeta, index: PlacingIndex, listed: ReadonlyMap<string, WikiPageMeta>, may: (pageKey: string) => boolean): WikiPageMeta | undefined {
  const k = key(p.relPath);
  return (index.outgoing.get(k) ?? []).map((to) => listed.get(key(to))).find((to) => {
    if (!to) return false;
    const t = key(to.relPath);
    return t !== k && may(t) && (createdAt(to) < createdAt(p) || (createdAt(to) === createdAt(p) && t < k));
  });
}

/** `base` cut so that it and `suffix` are an id of at most 64 characters. */
export const cutEffortId = (base: string, suffix = ""): string => base.slice(0, EFFORT_ID_MAX - suffix.length) + suffix;

/** The first free id for a series: its slug, `series-<slug>`, then that with
 *  `-2` on. A key with no Latin letter or digit starts at `series-1`. */
function freeId(series: string, taken: (id: string) => boolean): string {
  const slug = slugifyEffortId(series);
  if (!slug) {
    for (let n = 1; ; n++) if (!taken(`series-${n}`)) return `series-${n}`;
  }
  for (const id of [cutEffortId(slug), cutEffortId(`series-${slug}`)]) if (!taken(id)) return id;
  for (let n = 2; ; n++) {
    const id = cutEffortId(`series-${slug}`, `-${n}`);
    if (!taken(id)) return id;
  }
}

/** `counts` with each sub-effort's count in the highest effort above it, as
 *  long as every step up holds pages too. A parent link that would close a
 *  cycle with those taken before it (by id) is left out. */
function rollUp(counts: ReadonlyMap<string, number>, parentOf: (id: string) => string | undefined): { total: Map<string, number>; rootOf: (id: string) => string } {
  const up = new Map<string, string>();
  const rootOf = (id: string): string => {
    let at = id;
    while (up.has(at)) at = up.get(at)!;
    return at;
  };
  for (const id of [...counts.keys()].sort()) {
    const parent = parentOf(id);
    if (parent !== undefined && counts.has(parent) && rootOf(parent) !== id) up.set(id, parent);
  }
  const total = new Map<string, number>();
  for (const [id, n] of counts) total.set(rootOf(id), (total.get(rootOf(id)) ?? 0) + n);
  return { total, rootOf };
}

/** When a page was created, for «before» and «newest»: one with no git date
 *  counts as created now. */
const createdAt = (p: WikiPageMeta): number => p.gitCreatedMs ?? Infinity;

interface PlacingStep {
  stored: EarlierList;
  previous: Pick<WorkMap, "efforts"> | null;
  tonight: PlacingMap;
  index: PlacingIndex;
  now: number;
  /** Pages to leave out although no entry holds them (the script's). */
  leaveOut?: (p: WikiPageMeta) => boolean;
}

function placeEntries(step: PlacingStep, before: EarlierEntry[]): PlacedEntries & { report: PlacingReport } {
  const { stored, tonight, index, now } = step;
  const listed = new Map(index.pages.map((p) => [key(p.relPath), p]));
  const inPathOrder = (pages: readonly WikiPageMeta[]) => [...pages].sort((a, b) => (key(a.relPath) < key(b.relPath) ? -1 : 1));

  const living = new Map<string, WorkMap["efforts"][number]>();
  const livingOf = new Map<string, string>();
  for (const e of tonight.efforts) {
    if (!living.has(e.id)) living.set(e.id, e);
    for (const p of e.pages) if (!livingOf.has(key(p.id))) livingOf.set(key(p.id), e.id);
  }
  const retired = new Map((tonight.retired ?? []).map((r) => [r.id, r]));
  const storedIds = new Set(stored.entries.map((e) => e.id));

  const heldBefore = new Set(before.flatMap((e) => e.pages.map((p) => key(p.id))));
  const leftOut = (p: WikiPageMeta) => !heldBefore.has(key(p.relPath)) && !!step.leaveOut?.(p);

  // What the rule placed comes out, all but the pages the index does not have.
  let entries = before.map((e) => ({ ...e, pages: e.pages.filter((p) => !isPlacedPage(p) || !listed.has(key(p.id))) }));
  /** Page key → the entry that has it now. */
  const at = new Map(entries.flatMap((e) => e.pages.map((p) => [key(p.id), e] as const)));
  const put = (p: WikiPageMeta, e: EarlierEntry, source: "declared" | "series") => {
    e.pages.push({ id: p.relPath, role: roleFromFolder(p.relPath), source });
    at.set(key(p.relPath), e);
  };
  const find = (id: string) => entries.find((e) => e.id === id);
  /** The entry of effort `id`, made when there is none; undefined for an id
   *  nothing knows. */
  const entryOf = (id: string): EarlierEntry | undefined => {
    const had = find(id);
    const e = living.get(id);
    // An entry steps 1 and 2 made and emptied is no entry yet: a living
    // effort's takes its fields from tonight's map.
    if (had && (had.pages.length > 0 || storedIds.has(id) || !e)) return had;
    const r = retired.get(id);
    const made: EarlierEntry | undefined = e
      ? { id, name: e.name, ...(e.parent !== undefined ? { parent: e.parent } : {}), state: e.state, oneLine: e.oneLine, pages: [] }
      : r && { id, name: r.name, state: "quiet", oneLine: r.name, pages: [] };
    if (made) entries = [...entries.filter((x) => x !== had), made];
    return made;
  };

  // ── Declared pages: a person's key wins over an older placement (D27) ──
  const report: PlacingReport = { series: [], declared: [] };
  for (const p of inPathOrder(index.pages)) {
    const id = declaredEffortOf(p);
    const k = key(p.relPath);
    if (id === undefined || livingOf.has(k) || leftOut(p)) continue;
    const from = at.get(k);
    if (from?.id === id) continue;
    const to = entryOf(id);
    if (!to) continue;
    if (from) from.pages = from.pages.filter((x) => key(x.id) !== k);
    put(p, to, "declared");
    report.declared.push({ page: p.relPath, to: id, ...(from ? { from: from.id } : {}) });
  }

  // ── Series (D3, D16) ───────────────────────────────────────────────────
  // Every page in an entry now is held: the rule's own series pages are out,
  // and one it could not take out is not in the index, so no member.
  const holderOf = (p: WikiPageMeta) => livingOf.get(key(p.relPath)) ?? at.get(key(p.relPath))?.id;
  const declaredIds = new Set(index.pages.map(declaredEffortOf));
  // An entry a muninn without this rule wrote has lost its series key: one
  // whose pages are all `series`, and that is no effort of a map, is taken over.
  // Such a muninn drops the list's mark in the same write, so only a list with no
  // mark is searched. With it, an entry can look the same because its last `map`
  // page left on a night the rule gave no answer, and it is another effort's.
  const inMaps = new Set([...(step.previous?.efforts ?? []), ...tonight.efforts].map((e) => e.id));
  const orphans = new Map(
    (stored.placed ? [] : stored.entries)
      .filter((e) => e.series === undefined && e.pages.length > 0 && e.pages.every((p) => p.source === "series") && !inMaps.has(e.id))
      .map((e) => [e.id, new Set(e.pages.map((p) => key(p.id)))]),
  );

  const links = new Map<string, EarlierEdge[]>();
  for (const [series, found] of [...seriesMembersByFoldKey(index.pages)].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const members = inPathOrder(found);
    const held = members.flatMap((p) => (holderOf(p) === undefined ? [] : [{ p, id: holderOf(p)! }]));
    const counts = new Map<string, number>();
    for (const { id } of held) counts.set(id, (counts.get(id) ?? 0) + 1);
    const free = members.filter((p) => holderOf(p) === undefined && !leftOut(p));
    const row: SeriesRow = {
      series,
      how: "left-out",
      living: false,
      held: [...counts].map(([id, pages]) => ({ id, pages })).sort((a, b) => b.pages - a.pages || (a.id < b.id ? -1 : 1)),
      members: members.length,
      added: free.map((p) => p.relPath),
    };
    report.series.push(row);

    let entry: EarlierEntry | undefined;
    if (counts.size) {
      const { total, rootOf } = rollUp(counts, (id) => (living.has(id) ? living.get(id)!.parent : find(id)?.parent));
      // A declared sub-effort speaks for the effort its count went up to.
      const declares = new Set(members.flatMap((p) => declaredEffortOf(p) ?? []).map(rootOf));
      const newest = new Map<string, number>();
      for (const { p, id } of held) newest.set(rootOf(id), Math.max(newest.get(rootOf(id)) ?? -Infinity, createdAt(p)));
      const later = (a: string, b: string) => (newest.get(a) === newest.get(b) ? 0 : newest.get(b)! > newest.get(a)! ? 1 : -1);
      const winner = [...total.keys()].sort(
        (a, b) => total.get(b)! - total.get(a)! || Number(declares.has(b)) - Number(declares.has(a)) || later(a, b) || (a < b ? -1 : 1),
      )[0]!;
      row.how = "joined";
      row.living = living.has(winner);
      const fields = living.get(winner) ?? find(winner)!;
      row.to = { id: winner, name: fields.name, oneLine: fields.oneLine };
      if (free.length) entry = entryOf(winner);
    } else if (free.length) {
      entry = entries.find((e) => e.series === series);
      row.how = "own";
      if (!entry) {
        const mine = (pages: ReadonlySet<string>) => members.filter((p) => pages.has(key(p.relPath))).length;
        const orphan = [...orphans].sort(([a, x], [b, y]) => mine(y) - mine(x) || (a < b ? -1 : 1))[0];
        if (orphan && mine(orphan[1]) > 0) {
          orphans.delete(orphan[0]);
          entry = find(orphan[0])!;
          entry.series = series;
        }
      }
      if (!entry) {
        row.how = "new";
        const head = seriesHead(members);
        // An entry with no page now still has its id: a later series may refill it.
        const id = freeId(series, (x) => living.has(x) || retired.has(x) || declaredIds.has(x) || !!find(x));
        entry = {
          id,
          name: head?.seriesLabel || (head && (displayTitleOf(head) || head.name)) || series,
          state: stateOfPages(members, now),
          oneLine: clip(head?.status_note, NOTE_CHARS) || clip(head?.description, DESCRIPTION_CHARS),
          series,
          pages: [],
        };
        entries.push(entry);
      }
      row.living = living.has(entry.id);
      row.to = { id: entry.id, name: entry.name, oneLine: entry.oneLine };
    }
    if (!entry) continue;
    for (const p of free) put(p, entry, "series");

    // The tree (D29): the first page it links to that is in the same series
    // and entry and was created before it.
    const inSeries = new Set(members.map((p) => key(p.relPath)));
    for (const p of free) {
      const source = olderLinkOf(p, index, listed, (t) => inSeries.has(t) && at.get(t) === entry);
      if (source) links.set(entry.id, [...(links.get(entry.id) ?? []), [p.relPath, source.relPath]]);
    }
  }
  return { entries, links, report };
}

/** The nightly change of a list with the mark: {@link nightlyChange} with the
 *  placing rule in it. */
export function placeNightly(list: EarlierList, previous: Pick<WorkMap, "efforts"> | null, tonight: PlacingMap, index: PlacingIndex, now: number): EarlierList {
  return nightlyChange(list, previous, tonight, (entries) => placeEntries({ stored: list, previous, tonight, index, now }, entries));
}

export interface ScriptPlacing extends PlacingReport {
  list: EarlierList;
  /** Ids in `names` that no entry of a series has, so they renamed nothing. */
  unusedNames: string[];
}

/**
 * The script's change: a night in which the map did not move, so the next
 * night changes no byte. It sets the mark, leaves out a page newer than the
 * map that no entry holds (the organizer has not seen it), and gives an entry
 * made for a series the name `names` has for its id.
 */
export function placeByScript(list: EarlierList, stored: WorkMap, index: PlacingIndex, now: number, names: Readonly<Record<string, string>> = {}): ScriptPlacing {
  let report: PlacingReport = { series: [], declared: [] };
  const marked: EarlierList = { ...list, placed: list.placed ?? osloDay(now) };
  const placed = nightlyChange(marked, stored, stored, (entries) => {
    const out = placeEntries({ stored: list, previous: stored, tonight: stored, index, now, leaveOut: (p) => pageNewerThanRun(p, stored.runAtMs, now) }, entries);
    report = out.report;
    return out;
  });
  // A living effort's name is the map's, and every night sets it again.
  const alive = new Set(stored.efforts.map((e) => e.id));
  const used = new Set<string>();
  const named = (id: string, name: string) => (Object.hasOwn(names, id) && used.has(id) ? names[id]! : name);
  const entries = placed.entries.map((e) => {
    if (e.series === undefined || alive.has(e.id) || !Object.hasOwn(names, e.id)) return e;
    used.add(e.id);
    return { ...e, name: names[e.id]! };
  });
  return {
    list: { ...placed, entries },
    series: report.series.map((r) => (r.to ? { ...r, to: { ...r.to, name: named(r.to.id, r.to.name) } } : r)),
    declared: report.declared,
    unusedNames: Object.keys(names).filter((id) => !used.has(id)),
  };
}
