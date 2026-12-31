/** The order of the themes on the start page's card, and of their sources. Pure; the card and the pictures' route both read it. */
import { osloDay } from "./ids.ts";
import type { JoinedTheme } from "./join.ts";
import { addDays, createdDayOf } from "./theme-digest.ts";

type Dated = Parameters<typeof createdDayOf>[0];

/** A theme's sources, newest `created` day first (the run's `createdDayOf`); undated sources last, map order within a day. */
export function sourcesNewestFirst<P extends Dated>(pages: readonly { id: string; page: P }[]): { id: string; page: P; day: string | undefined }[] {
  return pages
    .map((p) => ({ ...p, day: createdDayOf(p.page) }))
    .sort((a, b) => (a.day === b.day ? 0 : a.day === undefined ? 1 : b.day === undefined ? -1 : b.day.localeCompare(a.day)));
}

export interface OrderedThemes<P> {
  /** New, rising or steady. */
  moving: JoinedTheme<P>[];
  fading: JoinedTheme<P>[];
  life: JoinedTheme<P>[];
}

/**
 * The themes the card lists, in its three parts. Within a part: a new theme
 * first, then the most sources in the run's two weeks, then in the week up to
 * the run, then the newest source, then the map's order. A theme whose pages
 * all moved to other themes is not listed.
 */
export function themesInOrder<P extends Dated>(themes: readonly JoinedTheme<P>[], runAtMs: number): OrderedThemes<P> {
  const weekAgo = addDays(osloDay(runAtMs), -7);
  const ranked = themes
    .filter((e) => e.pages.length > 0 || e.movedOut.length === 0)
    .map((e) => {
      const days = sourcesNewestFirst(e.pages).flatMap(({ day }) => day ?? []);
      return { e, isNew: Number(e.state === "new"), week: days.filter((day) => day > weekAgo).length, newest: days[0] ?? "" };
    })
    .sort((a, b) => b.isNew - a.isNew || b.e.trend.recent - a.e.trend.recent || b.week - a.week || b.newest.localeCompare(a.newest))
    .map(({ e }) => e);
  const ai = ranked.filter((e) => e.domain !== "life");
  return { moving: ai.filter((e) => e.state !== "fading"), fading: ai.filter((e) => e.state === "fading"), life: ranked.filter((e) => e.domain === "life") };
}
