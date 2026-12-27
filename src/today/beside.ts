/** What the wiki's own theme map says beside a day: what the owner follows, and where the wiki needs them. Pure. */
import { plainText } from "../format/claims.ts";
import type { WikiIndex } from "../wiki/store.ts";
import { osloDay } from "../wiki/work-map/ids.ts";
import { addDays, createdDayOf } from "../wiki/work-map/theme-digest.ts";
import type { ThemeMap } from "../wiki/work-map/theme-schema.ts";

const DAY_MS = 86_400_000;
const MAX_THEMES = 6;
/** Of the 21 days before the week, so many must be in the map's window to say what a normal week is. */
const MIN_HELD_DAYS = 14;
const MAX_MAP_AGE_DAYS = 7;
const MAX_CONTRADICTIONS = 2;
const MAX_BEHIND = 3;

export interface FollowedTheme {
  id: string;
  name: string;
  /** Pages created in the seven days up to and with the last one counted. */
  week: number;
  /** Pages in a normal week, from the 21 days before those; 0 when they have none. */
  normal: number;
  /** No page before the week is known, neither among those the map holds nor in the weeks it has counted. Said of its newest week only. */
  isNew: boolean;
}

export interface Follows {
  /** The last day of the week that is counted. */
  upTo: string;
  /** Never empty. */
  themes: FollowedTheme[];
}

export interface WikiNeed {
  title: string;
  /** Its theme, whose page in the reader explains it and names its sources; without one, a page it names. */
  to: { theme: string } | { relPath: string };
  sources: number;
}

type Pages = Pick<WikiIndex, "resolveRelPath">;

/** A map is made at night, so one from the day before is as new as it gets. */
const madeWithin = (days: number, map: ThemeMap, day: string) => osloDay(map.runAtMs) >= addDays(day, -days);

/** The week ends with the day, or with the last whole day the map knows: the one before it was made. */
export function followedThemes(map: ThemeMap, pages: Pages, day: string): Follows | null {
  const mapDay = osloDay(map.runAtMs);
  const lastWhole = addDays(mapDay, -1);
  const upTo = day < lastWhole ? day : lastWhole;
  const week = addDays(upTo, -6);
  const first = [addDays(week, -21), addDays(mapDay, 1 - map.coverage.windowDays)].toSorted().at(-1)!;
  const held = (Date.parse(week) - Date.parse(first)) / DAY_MS;
  if (!madeWithin(MAX_MAP_AGE_DAYS, map, day) || held < MIN_HELD_DAYS) return null;
  const themes = map.efforts
    .map(({ id, name, pages: own, weekly }) => {
      const days = own.map((p) => pages.resolveRelPath(p.id)).map((p) => (p && createdDayOf(p)) ?? "");
      const count = (from: string, to: string) => days.filter((d) => d >= from && d <= to).length;
      const older = weekly.some((w) => w.count > 0 && addDays(w.start, 6) < week);
      return { id, name: plainText(name), week: count(week, upTo), before: count(first, addDays(week, -1)), older };
    })
    .filter((t) => t.week + t.before > 0)
    .toSorted((a, b) => b.week - a.week || b.before - a.before)
    .slice(0, MAX_THEMES)
    .map(({ before, older, ...theme }) => ({ ...theme, normal: (before / held) * 7, isNew: before === 0 && !older && upTo === lastWhole }));
  return themes.length === 0 ? null : { upTo, themes };
}

/** The map says how the wiki is now, so `day` is the owner's today or yesterday. */
export function wikiNeeds(map: ThemeMap, pages: Pages, day: string): WikiNeed[] {
  if (!madeWithin(1, map, day)) return [];
  const themes = new Set(map.efforts.map((t) => t.id));
  const of = (...kinds: ThemeMap["needsYou"][number]["kind"][]) =>
    map.needsYou.filter((n) => kinds.includes(n.kind)).flatMap((n): WikiNeed[] => {
      const found = { title: plainText(n.title), sources: n.count };
      if (n.effort !== undefined && themes.has(n.effort)) return [{ ...found, to: { theme: n.effort } }];
      const page = [...n.hubs, ...n.pages].map((p) => pages.resolveRelPath(p)).find((p) => p !== undefined);
      return page ? [{ ...found, to: { relPath: page.relPath } }] : [];
    });
  return [...of("contradiction").slice(0, MAX_CONTRADICTIONS), ...of("drift", "gap").slice(0, MAX_BEHIND)];
}
