/**
 * Which parts of a video to play, and what `GET /api/summaries/new/play` answers. Pure, and
 * free of imports, so the browser bundle can use it.
 */

/** Seconds into the video, whole. */
export interface Span {
  from: number;
  to: number;
}

export interface PlacedPoint extends Span {
  n: number;
  /** As in the comparison; `opens` only introduces a list. Null counts as new. */
  verdict: "had" | "part" | "new" | "opens" | null;
}

export interface Play {
  /** YouTube's. */
  videoId: string;
  /** The video's length; the end of the last place when the document does not say it. */
  seconds: number;
  /** What the parts are: all new, or only new in part because nothing all new has a place. Null: neither. */
  kind: "new" | "part" | null;
  /** In the order of the video; none touches or overlaps another. */
  parts: Span[];
  /** The parts together. */
  partSeconds: number;
  /** In the summary's order. A point that was found nowhere in the video is not here. */
  points: PlacedPoint[];
}

export interface PlayAnswer {
  /** The job has yet to compare the text that stands there now, or to find its places. */
  waiting: boolean;
  /** Null: nothing to play. */
  play: Play | null;
  error?: string;
}

/** Parts less than this apart are played as one. */
const JOIN_SECONDS = 12;

/** The parts that are all new; when there are none, those that are new in part. */
export function partsToPlay(points: readonly PlacedPoint[], videoSeconds: number): Pick<Play, "kind" | "parts" | "partSeconds"> {
  const spansOf = (kind: "new" | "part") =>
    points
      .filter((p) => (p.verdict ?? "new") === kind)
      .map((p) => ({ from: p.from, to: Math.min(p.to, videoSeconds) }))
      .filter((s) => s.to > s.from)
      .sort((a, b) => a.from - b.from);
  const news = spansOf("new");
  const spans = news.length > 0 ? news : spansOf("part");
  const parts: Span[] = [];
  for (const span of spans) {
    const last = parts.at(-1);
    if (last && span.from - last.to < JOIN_SECONDS) last.to = Math.max(last.to, span.to);
    else parts.push(span);
  }
  return {
    kind: spans.length === 0 ? null : news.length > 0 ? "new" : "part",
    parts,
    partSeconds: parts.reduce((sum, p) => sum + p.to - p.from, 0),
  };
}
