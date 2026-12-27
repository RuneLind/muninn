/**
 * What `scripts/work-map-earlier-series.ts` checks and prints around the
 * placing rule (`placing.ts`): whether the history replay still has a page to
 * give the list, the names file, and the tables a person reads before anything
 * is written. Reads only; the write is `writeEarlierFile`.
 */

import { normalizeRelPath as key } from "../rel-path.ts";
import { addToEarlier, type EarlierList } from "./earlier.ts";
import type { ScriptPlacing, SeriesRow } from "./placing.ts";
import type { WorkMap } from "./schema.ts";

export const countEarlierPages = (list: EarlierList): number => list.entries.reduce((n, e) => n + e.pages.length, 0);

/**
 * How many pages the history script would still add to `list`. A page history
 * puts in an effort decides where its series goes, so the series script's first
 * `--apply` waits for that script. A list with the mark has passed it.
 */
export function pagesHistoryAdds(list: EarlierList, stored: WorkMap, replayed: EarlierList): number {
  return list.placed ? 0 : countEarlierPages(addToEarlier(list, stored, replayed)) - countEarlierPages(list);
}

/** A `--names` file: a JSON object of effort id to name. Throws on any other shape. */
export function parseNames(text: string): Record<string, string> {
  const raw: unknown = JSON.parse(text);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("not a JSON object of id to name");
  return Object.fromEntries(
    Object.entries(raw).map(([id, name]) => {
      if (typeof name !== "string" || !name.trim()) throw new Error(`the name of ${id} is not a text`);
      return [id, name.trim()];
    }),
  );
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim() || "–";
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const table = (head: string[], rows: string[][]) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)];

/** The tables: new efforts, series that join one, declared pages. */
export function placingTables(out: ScriptPlacing): string {
  /** Tree edges the list now has from pages this series added. */
  const edges = (r: SeriesRow): number => {
    const here = new Set(out.list.entries.find((e) => e.id === r.to?.id)?.pages.map((p) => key(p.id)) ?? []);
    const added = new Set(r.added.map(key));
    return (out.list.edges.find((e) => e.id === r.to?.id)?.from ?? []).filter(([page, from]) => added.has(key(page)) && here.has(key(from))).length;
  };
  const of = (how: SeriesRow["how"]) => out.series.filter((r) => r.how === how);
  const added = (rows: readonly SeriesRow[]) => rows.reduce((n, r) => n + r.added.length, 0);
  const own = (title: string, rows: readonly SeriesRow[]) =>
    rows.length
      ? [
          `## ${title}: ${rows.length} series, ${plural(added(rows), "page")}, ${rows.filter((r) => edges(r) > 0).length} with a tree`,
          "",
          ...table(["Series", "Id", "Name", "Pages", "Edges", "One line"], rows.map((r) => [r.series, r.to!.id, r.to!.name, String(r.added.length), String(edges(r)), r.to!.oneLine])),
          "",
        ]
      : [];
  const joined = of("joined");
  const heldBy = (r: SeriesRow) => r.held.map((h) => `${h.id} ${h.pages}`).join(", ");
  const single = (r: SeriesRow) => r.held.reduce((n, h) => n + h.pages, 0) === 1;
  const note = (r: SeriesRow) => {
    const newer = r.members - r.held.reduce((n, h) => n + h.pages, 0) - r.added.length;
    return [...(single(r) ? ["**one held page**"] : []), ...(newer ? [`${newer} newer than the map left out`] : []), ...(!newer && !r.added.length ? ["whole already"] : [])].join(", ");
  };
  const leftOut = of("left-out");
  return [
    ...own("Series that become an effort", of("new")),
    ...own("Series that keep the effort they have", of("own")),
    `## Series that join an effort: ${joined.length} series, ${plural(added(joined), "page")} added`,
    "",
    ...table(
      ["Series", "Effort", "Its id", "In the map", "Pages held, of all", "Held by", "Added", "Edges", "Note"],
      joined.map((r) => [
        r.series, r.to!.name, r.to!.id, r.living ? "yes" : "no, earlier", `${r.held.reduce((n, h) => n + h.pages, 0)} of ${r.members}`, heldBy(r), String(r.added.length), String(edges(r)),
        note(r),
      ]),
    ),
    "",
    ...(leftOut.length ? [`Left out, with only pages newer than the map: ${leftOut.map((r) => r.series).join(", ")}.`, ""] : []),
    `## Pages that declare an effort: ${out.declared.length}`,
    "",
    ...(out.declared.length ? [...table(["Page", "Effort", "Moved from"], out.declared.map((d) => [d.page, d.to, d.from ?? ""])), ""] : []),
    ...(out.unusedNames.length ? [`Names for ids that are no effort of a series, so not used: ${out.unusedNames.join(", ")}.`, ""] : []),
  ].join("\n");
}
