/** The order of the themes on the start page's card, and of their sources. Pure; read by the card, the pictures' route and, for the sources, the theme's page. */
import type { JoinedTheme } from "./join.ts";
import { createdDayOf } from "./theme-digest.ts";

type Dated = Parameters<typeof createdDayOf>[0];

/** A theme's sources, newest `created` day first (the run's `createdDayOf`); undated sources last, map order within a day. */
export function sourcesNewestFirst<P extends Dated>(pages: readonly { id: string; page: P }[]): { id: string; page: P; day: string | undefined }[] {
  return pages
    .map((p) => ({ ...p, day: createdDayOf(p.page) }))
    .sort((a, b) => (a.day === b.day ? 0 : a.day === undefined ? 1 : b.day === undefined ? -1 : b.day.localeCompare(a.day)));
}

interface OrderedThemes<P> {
  /** New, rising or steady. */
  moving: JoinedTheme<P>[];
  fading: JoinedTheme<P>[];
  life: JoinedTheme<P>[];
  /** The three after one another. */
  all: JoinedTheme<P>[];
}

/**
 * The themes the card lists, in its three parts. Within a part: a new theme
 * first, then the most sources in the run's two weeks, then the map's order.
 * A theme whose pages all moved to other themes is not listed.
 */
export function themesInOrder<P>(themes: readonly JoinedTheme<P>[]): OrderedThemes<P> {
  const ranked = themes
    .filter((e) => e.pages.length > 0 || e.movedOut.length === 0)
    .sort((a, b) => Number(b.state === "new") - Number(a.state === "new") || b.trend.recent - a.trend.recent);
  const ai = ranked.filter((e) => e.domain !== "life");
  const moving = ai.filter((e) => e.state !== "fading");
  const fading = ai.filter((e) => e.state === "fading");
  const life = ranked.filter((e) => e.domain === "life");
  return { moving, fading, life, all: [...moving, ...fading, ...life] };
}
