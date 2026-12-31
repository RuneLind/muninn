/**
 * `.page-map.json` at a wiki's root: a spot on a drawn map for each page, in
 * named areas and places. `scripts/page-map-import.ts` wrote the first one, and
 * the nightly run (`page-map-run.ts`) gives new pages a spot. The drawing has no
 * other source than this file, so nothing may replace it when it does not read.
 * Pure: the shape, the parser and the text, a line for each page.
 */
import { z } from "zod";
import { isCalendarDay } from "../../format/calendar-day.ts";
import { coverageKey } from "../index-coverage.ts";

/** A dot file, so the index never lists it. */
export const PAGE_MAP_FILE = ".page-map.json";
export const PAGE_MAP_VERSION = 1;

const day = z.string().refine(isCalendarDay);
const spot = z.tuple([z.number(), z.number()]);
const name = {
  id: z.string().min(1),
  name: z.string().min(1),
  /** Where the name stands. The night never moves it. */
  at: spot,
  /** Who gave the name: `claude`, or a `page` or a `theme`, which `ref` then names. */
  by: z.string().min(1),
  ref: z.string().optional(),
};

// Strict: a key this version does not know refuses the file, or the next write would drop it.
const mapArea = z.strictObject({ ...name, short: z.string().optional(), hue: z.number() });
const mapPlace = z.strictObject({ ...name, area: z.string() });
const mapLine = z.strictObject({
  path: z.string(),
  title: z.string(),
  at: spot,
  area: z.string(),
  place: z.string(),
  /** The day the page came. */
  day,
  /** The first day the page was not in the wiki; none while it is. */
  gone: day.optional(),
});

const pageMapSchema = z
  .strictObject({ version: z.literal(PAGE_MAP_VERSION), areas: z.array(mapArea), places: z.array(mapPlace), pages: z.array(mapLine) })
  .refine((m) => {
    const areas = new Set(m.areas.map((a) => a.id));
    const areaOf = new Map(m.places.map((p) => [p.id, p.area]));
    return (
      areas.size === m.areas.length &&
      areaOf.size === m.places.length &&
      m.places.every((p) => areas.has(p.area)) &&
      m.pages.every((p) => areaOf.get(p.place) === p.area) &&
      new Set(m.pages.map((p) => coverageKey(p.path))).size === m.pages.length
    );
  });

export type PageMap = z.infer<typeof pageMapSchema>;
export type PageMapLine = z.infer<typeof mapLine>;

/** Parse stored text; null on malformed JSON, another version or a mismatch. */
export function parsePageMap(text: string): PageMap | null {
  try {
    const parsed = pageMapSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The order of two paths, the same on every machine. */
export const byPath = (a: { path: string }, b: { path: string }): number => {
  const [x, y] = [coverageKey(a.path), coverageKey(b.path)];
  return x < y ? -1 : x > y ? 1 : 0;
};

/** The file's text: a line for each area, place and page, the pages by path, so git shows a night as a few lines. */
export function serializePageMap(map: PageMap): string {
  const list = (key: string, rows: readonly object[]) => ` "${key}": [${rows.map((r) => `\n  ${JSON.stringify(r)}`).join(",")}\n ]`;
  return `{\n "version": ${map.version},\n${list("areas", map.areas)},\n${list("places", map.places)},\n${list("pages", [...map.pages].sort(byPath))}\n}\n`;
}
