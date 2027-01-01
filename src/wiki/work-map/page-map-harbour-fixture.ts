/**
 * A made-up wiki about a harbour town with some hundred pages on a map, and a
 * crowded one, for the tests of the map's page. Only types are imported: Playwright loads it in Node.
 */
import type { MapSpot } from "./page-map-types.ts";
import type { PageMap, PageMapLine } from "./page-map.ts";

export interface HarbourPage {
  path: string;
  title: string;
  names: string[];
  tags: string[];
  day: string;
  /** Paths of the pages it links to. */
  links: string[];
  first: string;
}

/** An area's name, its short one, its middle, how far it spreads, how many pages it has, and its places. */
type Row = [name: string, short: string | null, x: number, y: number, spread: number, count: number, places: string[]];
const ROWS: Row[] = [
  ["Boats and ferries", null, 0, 0, 0.13, 70, ["Wooden boats", "The ferry timetable", "Engines"]],
  ["Fish and the evening market", "Fish", 0.42, 0.06, 0.12, 60, ["Smoked fish", "The auction hall"]],
  ["The weather over the outer islands", "Weather", 0.2, 0.42, 0.12, 55, ["Storms", "Fog"]],
  ["Kitchen gardens", null, -0.34, 0.3, 0.11, 50, ["Onions", "Compost and soil"]],
  ["Bread", null, -0.42, -0.06, 0.09, 34, ["Rye"]],
  ["Lighthouses", null, 0.6, 0.48, 0.09, 30, ["Lamps and lenses"]],
  ["The old town hall and its archives", "Archives", -0.08, -0.4, 0.1, 40, ["Maps", "Letters"]],
  ["Rope and sails", null, 0.36, -0.34, 0.09, 32, ["Knots"]],
  ["Songs", null, -0.4, -0.42, 0.06, 18, ["Shanties"]],
  ["Winter repairs", null, -0.02, 0.24, 0.05, 16, ["Tar"]],
  ["Clocks", null, 0.2, -0.2, 0.035, 10, ["Church clocks"]],
  ["Birds of the far skerries", "Birds", -1.05, -0.5, 0.08, 24, ["Terns"]],
];
const THINGS = ["quay", "crane", "net", "lamp", "bell", "chart", "anchor", "barrel", "lantern", "gull", "mooring", "tide", "plank", "winch", "basket", "ledger"];
const DOES = ["Counting", "Mending", "Painting", "Moving", "Drying", "Selling", "Keeping", "Finding"];
const ENDS = ["before the storm", "by hand", "with two people", "in the dark", "for a whole winter", "after the auction", "without a key", "on the far side of the bay"];

/** The page far from its neighbours, two that stand in each other's way, and one with letters of its own. */
export const LONE = "concepts/the-lone-buoy.md", TWINS = ["concepts/twin-one.md", "concepts/twin-two.md"] as const, NORWEGIAN = "sources/kjokkengarden.md";
/** The most linked page of the largest area. */
export const HUB = "concepts/the-long-quay.md";

const dayBefore = (today: string, days: number) => new Date(Date.parse(`${today}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

export function harbourMap(today: string): { map: PageMap; pages: HarbourPage[] } {
  let seed = 20;
  const rnd = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const bell = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.7;
  const at = (x: number, y: number): MapSpot => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000];

  const lines: PageMapLine[] = [], pages: HarbourPage[] = [];
  const add = (area: number, place: number, spot: MapSpot, p: Partial<HarbourPage> & Pick<HarbourPage, "path" | "title" | "day">) => {
    lines.push({ path: p.path, title: p.title, at: spot, area: `a${area}`, place: `a${area}-${place}`, day: p.day });
    pages.push({ names: [], tags: [], links: [], first: `${p.title} is a page about the harbour.`, ...p });
  };
  ROWS.forEach(([, , x, y, spread, count, places], a) => {
    for (let i = 0; i < count; i++) {
      const place = i % places.length, turn = (place / places.length) * 2 * Math.PI, away = places.length > 1 ? spread * 0.7 : 0;
      const spot = at(x + Math.cos(turn) * away + bell() * spread * 0.55, y + Math.sin(turn) * away + bell() * spread * 0.55);
      const subject = i % 7 === 0, thing = THINGS[(i * 5 + a) % THINGS.length]!, n = String(i + 1).padStart(2, "0");
      const title = subject ? `The ${thing} of ${places[place]!.toLowerCase()} ${n}` : `${DOES[(i + a) % DOES.length]} the ${thing} ${ENDS[(i * 3 + a) % ENDS.length]} ${n}`;
      // Each area has a page of the last days, and the rest are spread over a year.
      add(a, place, spot, { path: `${subject ? "concepts" : "sources"}/${a}-${n}-${thing}.md`, title, tags: [thing], day: dayBefore(today, i === 1 ? a % 6 : 20 + ((i * 37 + a) % 340)) });
    }
  });
  add(0, 0, at(-0.02, 0.01), { path: HUB, title: "The long quay", names: ["Langbrygga"], day: dayBefore(today, 200), first: "The long quay is where every ferry lies at night." });
  add(11, 0, at(-1.2, -0.62), { path: LONE, title: "The lone buoy", day: dayBefore(today, 2) });
  TWINS.forEach((path, i) => add(11, 0, at(-1.05 + i * 0.004, -0.36), { path, title: `Twin ${i ? "two" : "one"}`, day: dayBefore(today, 90) }));
  add(3, 0, at(-0.36, 0.36), { path: NORWEGIAN, title: "Kjøkkengården på øya", names: ["Løkbedet ved sjøen"], tags: ["Såing"], day: dayBefore(today, 60) });
  // Many link to the hub, and the subjects of an area get some links each.
  pages.forEach((p, i) => {
    if (p.path !== HUB && i % 4 === 0) p.links.push(HUB);
    const near = pages.slice(Math.max(0, i - 9), i).find((q) => q.path.startsWith("concepts/"));
    if (near) p.links.push(near.path);
  });
  return {
    pages,
    map: {
      version: 1,
      areas: ROWS.map(([name, short, x, y], a) => ({ id: `a${a}`, name, ...(short ? { short } : {}), hue: (a * 137) % 360, at: [x, y], by: "claude" })),
      places: ROWS.flatMap(([, , x, y, spread, , places], a) => places.map((name, i) => {
        const turn = (i / places.length) * 2 * Math.PI, away = places.length > 1 ? spread * 0.7 : 0;
        return { id: `a${a}-${i}`, area: `a${a}`, name, at: at(x + Math.cos(turn) * away, y + Math.sin(turn) * away), by: "page" };
      })),
      pages: lines,
    },
  };
}

const CROWD = [
  "Mills along the lower river", "The cattle fair and its rules", "Bridges", "Beekeeping in the high valley", "Stone walls and gates", "Cheese", "Schools before the railway", "Paths over the mountain",
  "Ploughs, harrows and seed drills", "Weaving", "The long drought", "Wells and water rights", "Foxes", "Dances and fiddle tunes", "The post road", "Orchards on the south slope", "Snow clearing",
  "Ghost stories", "The parish council", "Horses and harness", "Charcoal burning", "Hay", "Travelling tradesmen", "Weddings in three villages", "Medicine plants", "The quarry strike",
];
const PARTS = ["Old maps", "What the priest wrote", "The northern farms", "Tools"], TOOLS = ["ledger", "lantern", "gate", "saddle", "kettle", "bell", "fence", "basket"];

/** As many areas, places and pages as on a large real map, so that there is not room for every name: a made-up valley. */
export function crowdedMap(day: string): { map: PageMap; pages: HarbourPage[] } {
  let seed = 7;
  const rnd = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647, bell = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.7;
  const middles: MapSpot[] = [];
  for (let near = 0.34; middles.length < CROWD.length; near *= 0.999) {
    const spot: MapSpot = [rnd() * 2.2 - 1.2, rnd() * 1.7 - 0.85];
    if (middles.every(([x, y]) => Math.hypot(x - spot[0], y - spot[1]) > near)) middles.push(spot);
  }
  const map: PageMap = { version: 1, areas: [], places: [], pages: [] }, pages: HarbourPage[] = [];
  CROWD.forEach((name, a) => {
    const [x, y] = middles[a]!, count = 18 + Math.round(200 * rnd() ** 2), places = count > 90 ? 4 : 3, spread = 0.045 + 0.0055 * Math.sqrt(count);
    map.areas.push({ id: `a${a}`, name, hue: (a * 137) % 360, at: [x, y], by: "claude" });
    for (let i = 0; i < places; i++) map.places.push({ id: `a${a}-${i}`, area: `a${a}`, name: `${PARTS[i]} ${a + 1}`, at: [x + Math.cos(i * 1.7) * spread, y + Math.sin(i * 1.7) * spread], by: "page" });
    for (let i = 0; i < count; i++) {
      const at = map.places.at(-1 - (i % places))!.at.map((v) => Math.round((v + bell() * spread * 0.7) * 1000) / 1000) as MapSpot, subject = i % 6 === 0, thing = TOOLS[i % TOOLS.length]!;
      const path = `${subject ? "concepts" : "sources"}/${a}-${i}.md`, title = subject ? `The ${thing} ${a}-${i}` : `How the ${thing} was mended before winter ${a}-${i}`;
      map.pages.push({ path, title, at, area: `a${a}`, place: `a${a}-${places - 1 - (i % places)}`, day });
      pages.push({ path, title, names: [], tags: [], day, links: [`concepts/${a}-${Math.floor((i % 36) / 6) * 6}.md`], first: "" });
    }
  });
  return { map, pages };
}
