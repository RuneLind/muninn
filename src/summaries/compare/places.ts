/**
 * Where in the video is each point of a summary said? The transcript is cut into pieces of
 * about 45 words, each with its time, and of the seven nearest in meaning a model picks the
 * one where the point is said, or none. Pure: the vectors and the model are handed in.
 */
import { toPromptLine } from "../../utils/prompt-fence.ts";
import { TRANSCRIPT_WINDOW_RE } from "../transcript-split.ts";
import { runLook, type AskModel, type Look, type LookObserver, type LookReport } from "./looks.ts";

/** Its prompt, layout and batch size are the measured prototype's: changing one means measuring again. */
export const PLACE: Look = {
  look: "place",
  model: "claude-sonnet-5-6",
  system: `A person reads a summary of a video and wants to jump to the place where a point is said. For each POINT you get up to seven pieces of the transcript (a to g), each with its time. Choose the piece where the speaker says what the point states. The specific claim must be there: its number, name, advice or event. A piece that only touches the same subject, or that announces or repeats it in passing while another piece tells it, is wrong. If no piece says it, answer "-".
Answer with JSON only: [{"n":1,"at":"c"},…], one for each point.`,
  batch: 20,
};

const WORDS_A_PIECE = 45;
const LETTERS = "abcdefg";
/** How long the last window is taken to be when the video's length is not known. */
const LAST_WINDOW_SECONDS = 60;

/** Seconds into the video, whole. */
export interface Piece {
  from: number;
  to: number;
  text: string;
}

const secondsOf = (heading: string) => /(\d+):(\d+):(\d+)/.exec(heading)!.slice(1).reduce((sum, part) => sum * 60 + Number(part), 0);

/** The pieces of a transcript whose windows have times; none when they have not. Within a window the words are taken to be evenly spoken. */
export function piecesOf(transcript: string, videoSeconds: number | null): Piece[] {
  const windows: { at: number; words: string[] }[] = [];
  for (const line of transcript.replaceAll("\0", "").split("\n")) {
    if (TRANSCRIPT_WINDOW_RE.test(line)) windows.push({ at: secondsOf(line), words: [] });
    else windows.at(-1)?.words.push(...line.split(/\s+/).filter(Boolean));
  }
  return windows.flatMap(({ at, words }, w) => {
    const end = windows[w + 1]?.at ?? (videoSeconds !== null && videoSeconds > at ? videoSeconds : at + LAST_WINDOW_SECONDS);
    const time = (word: number) => Math.round(at + ((end - at) * word) / words.length);
    const count = Math.max(1, Math.round(words.length / WORDS_A_PIECE));
    return Array.from({ length: count }, (_, q) => [Math.floor((q * words.length) / count), Math.floor(((q + 1) * words.length) / count)] as const)
      .filter(([a, b]) => b > a)
      .map(([a, b]) => ({ from: time(a), to: time(b), text: words.slice(a, b).join(" ") }));
  });
}

/** The pieces nearest to a point, at most seven, in the order of the video. All vectors have length 1. */
export function nearestPieces(point: ArrayLike<number>, pieces: readonly Piece[], vectors: readonly ArrayLike<number>[]): Piece[] {
  const likeness = vectors.map((v) => {
    let sum = 0;
    for (let i = 0; i < v.length; i++) sum += v[i]! * point[i]!;
    return sum;
  });
  return pieces
    .map((_, i) => i)
    .sort((a, b) => likeness[b]! - likeness[a]!)
    .slice(0, LETTERS.length)
    .sort((a, b) => a - b)
    .map((i) => pieces[i]!);
}

export interface PointToPlace {
  n: number;
  heading: string;
  text: string;
  /** In the order of the video. */
  near: readonly Piece[];
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

const prompt = (batch: readonly PointToPlace[]) =>
  batch
    .map(
      (p, n) =>
        `POINT ${n + 1} (under «${toPromptLine(p.heading)}»): ${toPromptLine(p.text)}\n` +
        p.near.map((piece, m) => `  ${LETTERS[m]} [${clock(piece.from)}] ${toPromptLine(piece.text)}`).join("\n"),
    )
    .join("\n\n");

/** The piece an answer names, null for «-», undefined when it names none that was shown. */
function pieceOf(at: unknown, { near }: PointToPlace): Piece | null | undefined {
  if (at === "-") return null;
  return typeof at === "string" && at.length === 1 ? near[LETTERS.indexOf(at)] : undefined;
}

/** The places of the points that have one. Throws `ComparisonFailed`, or what `ask` threw. */
export async function placePoints(
  points: readonly PointToPlace[],
  ask: AskModel,
  opts: { signal?: AbortSignal; observer?: LookObserver } = {},
): Promise<{ places: { n: number; from: number; to: number }[]; report: LookReport | null }> {
  const places: { n: number; from: number; to: number }[] = [];
  const report = await runLook(PLACE, points, ask, opts, {
    prompt,
    key: "n",
    isRight: (a, point) => (pieceOf(a.at, point) === undefined ? "no-such-letter" : null),
    put(point, a) {
      const piece = pieceOf(a.at, point);
      if (piece) places.push({ n: point.n, from: piece.from, to: piece.to });
    },
  });
  return { places, report };
}
