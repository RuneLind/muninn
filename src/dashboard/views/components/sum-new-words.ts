/**
 * What is new in a summary, in words and numbers. Pure, and free of imports: the browser
 * bundle and the routes both use it.
 */

export interface NewCounts {
  /** Every point but those that only introduce a list. */
  counted: number;
  had: number;
  part: number;
  /** Epoch ms. */
  comparedAt: number;
}

export interface OlderPointShown {
  /** Null for a collection that `/summaries` does not show. */
  source: string | null;
  sourceName: string;
  /** Null when the page is not there any more: the copy is then shown without a link. */
  docId: string | null;
  title: string;
  text: string;
  author: string | null;
  /** yyyy-mm-dd */
  day: string;
}

export interface NewPoint {
  n: number;
  heading: string;
  text: string;
  verdict: "had" | "part" | "new" | "opens" | null;
  news: string[];
  older: OlderPointShown | null;
}

export interface NewListAnswer {
  summaries: ({ source: string; docId: string } & NewCounts)[];
  error?: string;
}

export interface NewDocAnswer {
  /** No finished comparison of the text that stands there now, and the job is to make one. */
  waiting: boolean;
  comparison: (NewCounts & { points: NewPoint[] }) | null;
  error?: string;
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** The share, in per cent, of the points that are ALL new. 100 only when every one is, 0 only when none is. */
export function newShare({ counted, had, part }: NewCounts): number | null {
  if (counted <= 0) return null;
  const all = counted - had - part;
  if (all === 0 || all === counted) return all === 0 ? 0 : 100;
  return Math.min(99, Math.max(1, Math.round((100 * all) / counted)));
}

/** «3 of 17 points are new to your library, 11 are new in part, and 3 you had.» */
export function countsText({ counted, had, part }: NewCounts): string {
  const all = counted - had - part;
  if (all === counted) return counted === 1 ? "The one point is new to your library." : `All ${counted} points are new to your library.`;
  const rest = [part && `${part} ${part === 1 ? "is" : "are"} new in part`, had && `${had} you had`].filter(Boolean);
  return `${all} of ${plural(counted, "point")} ${all === 1 ? "is" : "are"} new to your library${rest.length > 1 ? `, ${rest.join(", and ")}` : `, and ${rest[0]}`}.`;
}

/** The first words of a point: up to its first stop, comma or colon that ends a word. */
const firstWords = (text: string) => text.split(/[.:,](?=\s|$)/)[0]!;

/** «3 points you had: first words; first words; …» */
export function foldText(points: readonly string[]): string {
  const about = [...points.map(firstWords).join("; ")];
  return `${plural(points.length, "point")} you had: ${about.slice(0, 90).join("")}${about.length > 90 ? "…" : ""}`;
}

/** «21 Oct», with the year when it is not this one. */
export function shortDay(day: string, today = new Date()): string {
  const d = new Date(`${day}T12:00:00Z`);
  const year = d.getUTCFullYear() === today.getFullYear() ? {} : ({ year: "numeric" } as const);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...year, timeZone: "UTC" });
}

export const olderWhen = (o: OlderPointShown) => `${shortDay(o.day)}${o.author ? `, ${o.author}` : ""}`;

/** The older summaries that most points rest on, the most first. */
export function mostFrom(points: readonly NewPoint[], most = 5): { older: OlderPointShown; points: number }[] {
  const from = new Map<string, { older: OlderPointShown; points: number }>();
  for (const { older } of points) {
    if (!older) continue;
    const key = [older.sourceName, older.docId ?? older.title].join("\n");
    const seen = from.get(key);
    if (seen) seen.points++;
    else from.set(key, { older, points: 1 });
  }
  return [...from.values()].sort((a, b) => b.points - a.points).slice(0, most);
}
