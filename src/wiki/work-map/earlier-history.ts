/**
 * The one-time fill of the earlier list from the map's git history (plan
 * `muninn-wiki-rail-tabs`, «Earlier work lives beside the map»), behind
 * `scripts/work-map-earlier-history.ts`: the maps the wiki's git holds, the
 * nightly change replayed over them, and the table a person reads before
 * anything is written. Reads only; the write is `writeEarlierFile`.
 */

import { normalizeRelPath as key } from "../rel-path.ts";
import { runGit } from "../commit.ts";
import { replayEarlier, type EarlierList } from "./earlier.ts";
import { earlierLastWorkMs, osloDay } from "./ids.ts";
import { readMapFile } from "./map-file.ts";
import type { WorkMap } from "./schema.ts";
import { WORK_MAP_FILE } from "./write.ts";

export interface MapHistory {
  /** Every readable work map git holds, oldest run first. */
  maps: WorkMap[];
  /** Commits whose file was no readable work map. */
  skipped: number;
}

/** The maps in `root`'s git history. A commit that removed the file holds no
 *  map and is left out. Ordered by the run's own time: a rebase moves commits. */
export async function mapsFromGit(root: string): Promise<MapHistory> {
  const log = await runGit(root, ["log", "--format=%H", "--diff-filter=d", "--", WORK_MAP_FILE]);
  if (log.code !== 0) throw new Error(`git log failed in ${root}: ${log.stderr}`);
  const maps: WorkMap[] = [];
  let skipped = 0;
  for (const sha of log.stdout.split("\n").filter(Boolean)) {
    const show = await runGit(root, ["show", `${sha}:./${WORK_MAP_FILE}`], { raw: true });
    const stored = show.code === 0 ? readMapFile(show.stdout) : null;
    if (stored?.kind === "work") maps.push(stored.map);
    else skipped++;
  }
  return { maps: maps.reverse().sort((a, b) => a.runAtMs - b.runAtMs), skipped };
}

/** The replay's result: every map in order, and one more step to the stored map. */
export function earlierFromHistory(history: readonly WorkMap[], stored: WorkMap): EarlierList {
  return replayEarlier([...history, stored]);
}

/** The listing fields the table reads. */
export interface TablePage {
  relPath: string;
  culled?: boolean;
  workedMs?: number;
  gitTouchedMs?: number;
}

export interface EarlierRow {
  id: string;
  name: string;
  /** Pages the wiki has and does not hide as culled. */
  pages: number;
  /** Edges between two of those pages: what the tree draws. */
  edges: number;
  /** `YYYY-MM-DD`, or null when nothing dates them. */
  lastWork: string | null;
}

/** The list as the reader would draw it: earlier efforts and the entries of
 *  living efforts apart, newest work first, an entry with no page left out. */
export function earlierTable(list: EarlierList, stored: WorkMap | null, pages: readonly TablePage[]): { earlier: EarlierRow[]; living: EarlierRow[] } {
  const listed = new Map(pages.filter((p) => !p.culled).map((p) => [key(p.relPath), p]));
  const alive = new Set((stored?.efforts ?? []).map((e) => e.id));
  const rows = list.entries.flatMap((entry) => {
    const here = new Map(entry.pages.flatMap((p) => (listed.has(key(p.id)) ? [[key(p.id), listed.get(key(p.id))!] as const] : [])));
    if (!here.size) return [];
    const from = list.edges.find((e) => e.id === entry.id)?.from ?? [];
    const ms = earlierLastWorkMs([...here.values()]);
    return [{ ms, row: { id: entry.id, name: entry.name, pages: here.size, edges: from.filter(([a, b]) => here.has(key(a)) && here.has(key(b))).length, lastWork: ms > 0 ? osloDay(ms) : null } }];
  });
  const part = (living: boolean) =>
    rows
      .filter((r) => alive.has(r.row.id) === living)
      .sort((a, b) => b.ms - a.ms || (a.row.id < b.row.id ? -1 : 1))
      .map((r) => r.row);
  return { earlier: part(false), living: part(true) };
}

/** One half of the table as markdown, with its totals. */
export function earlierTableText(title: string, rows: readonly EarlierRow[]): string {
  const sum = (f: (r: EarlierRow) => number) => rows.reduce((n, r) => n + f(r), 0);
  return [
    `## ${title}: ${rows.length} efforts, ${sum((r) => r.pages)} pages, ${sum((r) => r.edges)} edges`,
    "",
    "| Id | Name | Pages | Edges drawn | Last work day |",
    "|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.id} | ${r.name.replace(/\|/g, "\\|")} | ${r.pages} | ${r.edges} | ${r.lastWork ?? "–"} |`),
  ].join("\n");
}
