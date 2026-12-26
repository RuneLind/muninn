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
const MAX_CONTRADICTIONS = 2;
const MAX_BEHIND = 3;

export interface FollowedTheme {
  id: string;
  name: string;
  /** Pages created in the seven days up to and with the day. */
  week: number;
  /** Pages in a normal week, from the 21 days before those; 0 when they have none. */
  normal: number;
}

export interface WikiNeed {
  title: string;
  relPath: string;
  sources: number;
}

type Pages = Pick<WikiIndex, "resolveRelPath">;

/** A map is made at night, so one from the day before is as new as it gets. An older one misses days of the week it counts. */
const upToDate = (map: ThemeMap, day: string) => osloDay(map.runAtMs) >= addDays(day, -1);

export function followedThemes(map: ThemeMap, pages: Pages, day: string): FollowedTheme[] {
  const [first, week] = [addDays(day, -27), addDays(day, -6)];
  const windowStart = addDays(osloDay(map.runAtMs), 1 - map.coverage.windowDays);
  const held = (Date.parse(week) - Date.parse(windowStart > first ? windowStart : first)) / DAY_MS;
  if (!upToDate(map, day) || held < MIN_HELD_DAYS) return [];
  return map.efforts
    .map(({ id, name, pages: own }) => {
      const days = own.map((p) => pages.resolveRelPath(p.id)).map((p) => (p && createdDayOf(p)) ?? "");
      const count = (from: string, to: string) => days.filter((d) => d >= from && d <= to).length;
      return { id, name: plainText(name), week: count(week, day), before: count(first, addDays(week, -1)) };
    })
    .filter((t) => t.week + t.before > 0)
    .toSorted((a, b) => b.week - a.week || b.before - a.before)
    .slice(0, MAX_THEMES)
    .map(({ before, ...theme }) => ({ ...theme, normal: (before / held) * 7 }));
}

/** The map says how the wiki is now, so `day` is the owner's today or yesterday. */
export function wikiNeeds(map: ThemeMap, pages: Pages, day: string): WikiNeed[] {
  if (!upToDate(map, day)) return [];
  const of = (...kinds: ThemeMap["needsYou"][number]["kind"][]) =>
    map.needsYou.filter((n) => kinds.includes(n.kind)).flatMap((n) => {
      const page = [...n.hubs, ...n.pages].map((p) => pages.resolveRelPath(p)).find((p) => p !== undefined);
      return page ? [{ title: plainText(n.title), relPath: page.relPath, sources: n.count }] : [];
    });
  return [...of("contradiction").slice(0, MAX_CONTRADICTIONS), ...of("drift", "gap").slice(0, MAX_BEHIND)];
}
