/**
 * Take the finished slide.
 *
 * The scan looks at a video every five seconds and keeps the first picture of
 * each new slide, so a slide whose text comes in bit by bit is often saved half
 * empty. This looks at each picked slide a few seconds later too, and takes the
 * later picture when it is the same slide with clearly more text on it.
 *
 * No model call: the text is read by the Mac's own reader (`slide-text.ts`), so
 * elsewhere nothing changes. It never throws, and a slide it is in doubt about
 * stays as it was.
 *
 * The limits below were tried on 34 whole videos, 479 picked slides: 47 moves,
 * by eye 36 better, 10 about the same and 1 worse.
 */

import { mkdir, rename, rm, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { getLog } from "../logging.ts";
import { ffmpegGrabFrame, runFfmpegQuiet, type CaptureFrame, type GrabFrame } from "../summaries/frames.ts";
import type { ReadLine, ReadPictures } from "../summaries/slide-text.ts";
import { SCAN_SIGNATURE_HEIGHT, SCAN_SIGNATURE_WIDTH, blockChangeFraction } from "./scan.ts";

const log = getLog("youtube", "finished-slide");

/** For the pictures, the reading and the comparing together. The reader's first call has taken 97 s. */
export const FINISHED_SLIDE_TIMEOUT_MS = 150_000;

/** How long after the picked second to look, in seconds. */
const LATER_SEC = [2, 4, 6, 8];
/** The last seconds of a video are often a fade. */
const BEFORE_END_SEC = 2;
/** Of a line the reader is less sure of, half is noise. */
const MIN_CONFIDENCE = 0.5;
const MIN_MORE_TEXT = 1.2;
const MIN_MORE_CHARS = 15;
const MIN_WORDS_KEPT = 0.7;
const MAX_CHANGE = 0.6;
const MIN_BRIGHTNESS = 0.9;
/** The brightest twentieth of the 576 points: the text on a dark slide, the ground of a light one. */
const BRIGHT_POINTS = 28;
const GRABS_AT_ONCE = 4;

/** The seconds to look at for each picked slide, both sorted. None after the next slide has begun. */
export function laterSeconds(picked: readonly number[], durationSec: number): number[][] {
  return picked.map((sec, i) =>
    LATER_SEC.map((later) => sec + later).filter((t) => t < (picked[i + 1] ?? Infinity) && t <= durationSec - BEFORE_END_SEC),
  );
}

/** What stands on a picture: how many letters and digits, and which words. */
interface SlideWords {
  chars: number;
  words: ReadonlySet<string>;
}

export function slideWords(lines: readonly ReadLine[]): SlideWords {
  const text = lines.filter((line) => line.c >= MIN_CONFIDENCE).map((line) => line.t).join(" ");
  return {
    chars: text.replace(/[^\p{L}\p{N}]/gu, "").length,
    words: new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)),
  };
}

/** The same slide with clearly more text, by its words. A first picture without a word says too little to tell. */
export function hasMoreText(first: SlideWords, later: SlideWords): boolean {
  if (first.words.size === 0) return false;
  const kept = [...first.words].filter((word) => later.words.has(word)).length;
  return (
    later.chars >= first.chars * MIN_MORE_TEXT &&
    later.chars - first.chars >= MIN_MORE_CHARS &&
    kept / first.words.size >= MIN_WORDS_KEPT
  );
}

/**
 * The same slide, by its look, on two small grey pictures: not another page that
 * repeats the words, and not on its way out.
 */
export function looksTheSame(first: Uint8Array, later: Uint8Array): boolean {
  const brightness = (points: Uint8Array) =>
    points.toSorted((a, b) => b - a).subarray(0, BRIGHT_POINTS).reduce((sum, point) => sum + point, 0);
  return blockChangeFraction(first, later) <= MAX_CHANGE && brightness(later) >= brightness(first) * MIN_BRIGHTNESS;
}

/** A picture as the few grey points the scan compares slides by. `out` is a file it may write. */
export type GreyPicture = (path: string, out: string, timeoutMs: number) => Promise<Uint8Array>;

export const ffmpegGreyPicture: GreyPicture = async (path, out, timeoutMs) => {
  const size = `scale=${SCAN_SIGNATURE_WIDTH}:${SCAN_SIGNATURE_HEIGHT},format=gray`;
  await runFfmpegQuiet(["ffmpeg", "-v", "error", "-y", "-i", path, "-vf", size, "-f", "rawvideo", out], timeoutMs, "ffmpeg grey picture");
  return Bun.file(out).bytes();
};

export interface TakeFinishedSlidesInput {
  /** The video. */
  file: string;
  durationSec: number;
  /** The picked slides, `<second>.jpg` in one folder. */
  frames: readonly CaptureFrame[];
  height: number;
  read: ReadPictures;
  /** Where the later pictures go: not the folder the model reads. */
  scratchDir: string;
  timeoutMs?: number;
  grabFrame?: GrabFrame;
  greyPicture?: GreyPicture;
}

export interface TakeFinishedSlidesResult {
  /** The slides, a moved one with its new second and picture, and its old note. */
  frames: CaptureFrame[];
  /** For the capture's log line: `16 checked, 410>416, comparison late`, or only what went wrong, such as `reader late`. */
  report: string;
}

/**
 * Put a finished slide in the place of each one that was saved too early. The
 * folder of the slides always holds just the ones in the answer.
 */
export async function takeFinishedSlides(input: TakeFinishedSlidesInput): Promise<TakeFinishedSlidesResult> {
  const { file, durationSec, height, read, scratchDir } = input;
  const { timeoutMs = FINISHED_SLIDE_TIMEOUT_MS, grabFrame = ffmpegGrabFrame, greyPicture = ffmpegGreyPicture } = input;
  const deadline = Date.now() + timeoutMs;
  const left = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new Error(`no more time after ${timeoutMs} ms`);
    return ms;
  };
  const frames = input.frames.toSorted((a, b) => a.tSeconds - b.tSeconds);
  const later = laterSeconds(frames.map((frame) => frame.tSeconds), durationSec);
  const pathOf = (sec: number) => join(scratchDir, `${sec}.jpg`);

  let stage = "pictures";
  const problems: string[] = [];
  /** The first thing that goes wrong is the one to know, so only that is logged and reported. */
  const failed = (err: unknown): string => {
    const problem = `${stage} ${Date.now() >= deadline ? "late" : "failed"}`;
    if (problems.length === 0) {
      problems.push(problem);
      log.warn("Not every slide was checked for a finished picture, {problem}: {error}", { problem, error: message(err) });
    }
    return problem;
  };

  let slides: { frame: CaptureFrame; later: number[] }[];
  let wordsOn: Map<string, SlideWords | null>;
  try {
    await mkdir(scratchDir, { recursive: true });
    const taken = new Set<number>();
    const grabbing = later.flat().values();
    await Promise.all(
      Array.from({ length: GRABS_AT_ONCE }, async () => {
        for (const sec of grabbing) {
          const ms = deadline - Date.now();
          if (ms <= 0) return;
          // One that cannot be taken is skipped.
          await grabFrame(file, sec, pathOf(sec), height, ms).then(() => taken.add(sec), () => {});
        }
      }),
    );
    left();
    slides = frames.map((frame, i) => ({ frame, later: later[i]!.filter((sec) => taken.has(sec)) })).filter((s) => s.later.length > 0);

    stage = "reader";
    const paths = slides.flatMap((slide) => [slide.frame.path, ...slide.later.map(pathOf)]);
    const answers = paths.length > 0 ? await read(paths, left()) : [];
    wordsOn = new Map(paths.map((path, i) => [path, answers[i] ? slideWords(answers[i]) : null]));
  } catch (err) {
    return { frames, report: failed(err) };
  }

  stage = "comparison";
  /** The chosen second for each slide that moves. */
  const moves = new Map<CaptureFrame, number>();
  let checked = 0;
  for (const { frame, later } of slides) {
    const first = wordsOn.get(frame.path);
    if (!first) continue;
    checked++;
    const fuller = later
      .map((sec) => ({ sec, on: wordsOn.get(pathOf(sec)) }))
      .filter(({ on }) => on && hasMoreText(first, on))
      .toSorted((a, b) => b.on!.chars - a.on!.chars || a.sec - b.sec);
    if (fuller.length === 0) continue;
    try {
      const grey = join(scratchDir, "grey");
      const look = await greyPicture(frame.path, grey, left());
      for (const { sec } of fuller) {
        if (!looksTheSame(look, await greyPicture(pathOf(sec), grey, left()))) continue;
        moves.set(frame, sec);
        break;
      }
    } catch (err) {
      // This one stays. What is decided for the others stands.
      failed(err);
    }
  }

  const moved: string[] = [];
  const out: CaptureFrame[] = [];
  for (const frame of frames) {
    const sec = moves.get(frame);
    const taken = sec === undefined ? null : await swap(frame, sec, pathOf(sec));
    if (taken) moved.push(`${frame.tSeconds}>${sec}`);
    out.push(taken ?? frame);
  }
  return { frames: out, report: [`${checked} checked`, ...moved, ...problems].join(", ") };
}

/** Puts the later picture in the slide's folder and takes the early one away, or leaves the folder as it was: null. */
async function swap(frame: CaptureFrame, sec: number, picture: string): Promise<CaptureFrame | null> {
  const path = join(dirname(frame.path), `${sec}.jpg`);
  try {
    await rename(picture, path);
    await unlink(frame.path);
    return { ...frame, path, tSeconds: sec };
  } catch (err) {
    await rm(path, { force: true }).catch(() => {});
    log.warn("The slide at {from} stays, the one at {to} could not take its place: {error}", { from: frame.tSeconds, to: sec, error: message(err) });
    return null;
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
