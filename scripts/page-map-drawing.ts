/** The page map's first drawing (a prototype's `data.json`) as `.page-map.json`. For `page-map-import.ts` and `page-map-dry-run.ts`. */
import { PAGE_MAP_VERSION, parsePageMap, serializePageMap, type PageMap } from "../src/wiki/work-map/page-map.ts";
import { addDays } from "../src/wiki/work-map/theme-digest.ts";

type Spot = [number, number];
type NameSource = [by: string, ref: string];
/** The part of the drawing the map needs. A page's row: 0 path, 1 title, 3 days after `day0`, 5 and 6 its spot, 7 its place. */
interface Drawing {
  day0: string;
  regions: { id: string; name: string; short?: string; hue: number; at: Spot; src: NameSource }[];
  hoods: { name: string; reg: number; at: Spot; src: NameSource }[];
  pages: [string, string, number, number, number, number, number, number, ...unknown[]][];
}

export function pageMapFromDrawing(text: string): PageMap {
  const { day0, regions, hoods, pages } = JSON.parse(text) as Drawing;
  const given = ([by, ref]: NameSource) => ({ by, ...(ref ? { ref } : {}) });
  const nth = new Map<number, number>();
  const places = hoods.map((h) => {
    const n = (nth.get(h.reg) ?? 0) + 1;
    nth.set(h.reg, n);
    const area = regions[h.reg]!.id;
    return { id: `${area}-${n}`, area, name: h.name, at: h.at, ...given(h.src) };
  });
  const map: PageMap = {
    version: PAGE_MAP_VERSION,
    areas: regions.map((r) => ({ id: r.id, name: r.name, ...(r.short ? { short: r.short } : {}), hue: r.hue, at: r.at, ...given(r.src) })),
    places,
    pages: pages.map((p) => ({ path: p[0].normalize("NFC"), title: p[1], at: [p[5], p[6]], area: places[p[7]]!.area, place: places[p[7]]!.id, day: addDays(day0, p[3]) })),
  };
  const read = parsePageMap(serializePageMap(map));
  if (!read) throw new Error("the drawing does not make a page map");
  return read;
}
