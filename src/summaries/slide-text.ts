/**
 * The text on kept slides, in `text.json` beside them
 * (`~/.muninn/frames/<source>/<id>/`), read by macOS's own text reader.
 *
 *   {"v":1,"slides":{"190":[["The harbour crane",31,142,619,42]],"535":[]}}
 *
 * Per second the lines on that slide, each with its box (left, top, width,
 * height) in thousandths of the picture. `[]` is a slide that was read and has
 * no text; a second without an entry has not been read.
 *
 * Reading happens only after {@link startSlideTextReader}, which `src/index.ts`
 * calls on a Mac, or from `scripts/read-slides.ts`. So a test that runs a whole
 * capture never starts the Mac's reader.
 */

import { readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createTaskQueue } from "../ai/extraction-tracker.ts";
import { getLog } from "../logging.ts";
import { runProc } from "../utils/run-proc.ts";
import { FRAME_FILE_RE, frameDirFor, framesRootDir, isFrameId, type FrameSource } from "./frames.ts";
import { onFramesKept } from "./frames-kept.ts";

const log = getLog("summaries", "slide-text");

const TEXT_FILE = "text.json";
const VERSION = 1;
const MIN_CONFIDENCE = 0.5;

/** One line of text and its box in thousandths of the picture. */
export type SlideLine = [text: string, left: number, top: number, width: number, height: number];

/** One line as the reader gives it: the box from 0 to 1, origin at the top left. */
export interface ReadLine {
  t: string;
  c: number;
  b: [left: number, top: number, width: number, height: number];
}

/** Reads pictures: one entry per path, in order, `null` for one it could not read. */
export type ReadPictures = (paths: string[]) => Promise<(ReadLine[] | null)[]>;

/** The lines kept of what the reader found on one slide. */
export function slideLines(read: readonly ReadLine[]): SlideLine[] {
  return read
    .filter(({ t, c }) => c >= MIN_CONFIDENCE && /[\p{L}\p{N}]/u.test(t))
    .map(({ t, b }) => {
      const [left, top, width, height] = b.map((x) => Math.round(x * 1000)) as [number, number, number, number];
      // The Mac's reader takes the capital I of «AI» for an l.
      return [t.replace(/(?<![\p{L}\p{N}])Al(?![\p{L}\p{N}])/gu, "AI"), left, top, width, height];
    });
}

/** The second a slide's file name stands for, or null for any other file. */
function slideSecond(name: string): number | null {
  if (!FRAME_FILE_RE.test(name)) return null;
  const sec = Number(name.slice(0, -".jpg".length));
  return `${sec}.jpg` === name ? sec : null;
}

/** The seconds of a video's slides on disk; none when it has no folder. */
async function slideSeconds(dir: string): Promise<number[]> {
  const names = await readdir(dir).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return [];
    throw err;
  });
  return names.map(slideSecond).filter((sec) => sec !== null).sort((a, b) => a - b);
}

function isSlideLine(value: unknown): value is SlideLine {
  return (
    Array.isArray(value) &&
    value.length === 5 &&
    typeof value[0] === "string" &&
    value.slice(1).every((n) => Number.isFinite(n))
  );
}

/**
 * The lines on a video's slides, by second. Empty when `text.json` is missing,
 * broken or of another shape or version. Never throws.
 */
export async function loadSlideText(
  source: FrameSource,
  id: string,
  root: string = framesRootDir(),
): Promise<Map<number, SlideLine[]>> {
  const out = new Map<number, SlideLine[]>();
  let file: { v?: unknown; slides?: unknown } | null;
  try {
    // `frameDirFor` throws for an id that is none.
    file = JSON.parse(await readFile(join(frameDirFor(source, id, root), TEXT_FILE), "utf8"));
  } catch {
    return out;
  }
  const slides = file?.v === VERSION ? file.slides : null;
  if (typeof slides !== "object" || slides === null || Array.isArray(slides)) return out;
  for (const [key, lines] of Object.entries(slides)) {
    const sec = slideSecond(`${key}.jpg`);
    if (sec === null || !Array.isArray(lines) || !lines.every(isSlideLine)) return new Map();
    out.set(sec, lines);
  }
  return out;
}

export interface SlidePicture {
  sec: number;
  path: string;
}

/** The slides of one video that have no text yet, in the order of the talk. */
export async function slidesWithoutText(source: FrameSource, id: string, root: string = framesRootDir()): Promise<SlidePicture[]> {
  if (!isFrameId(source, id)) return [];
  const dir = frameDirFor(source, id, root);
  const known = await loadSlideText(source, id, root);
  return (await slideSeconds(dir)).filter((sec) => !known.has(sec)).map((sec) => ({ sec, path: join(dir, `${sec}.jpg`) }));
}

/**
 * Put what was read of one video into its `text.json`, beside the entries that
 * are there, less those whose slide is gone. Answers how many slides got text
 * and how many are still on disk but could not be read.
 *
 * The folder is never made here. A delete removes it, and this may run after:
 * a folder that is gone, or has no slide left, gets no file.
 */
export async function storeSlideText(
  source: FrameSource,
  id: string,
  read: ReadonlyMap<number, ReadLine[] | null>,
  root: string = framesRootDir(),
): Promise<{ stored: number; unread: number }> {
  const dir = frameDirFor(source, id, root);
  const known = await loadSlideText(source, id, root);
  const slides: Record<string, SlideLine[]> = {};
  let stored = 0;
  let unread = 0;
  for (const sec of await slideSeconds(dir)) {
    const lines = read.get(sec);
    const kept = lines ? slideLines(lines) : known.get(sec);
    if (lines) stored++;
    else if (lines === null) unread++;
    if (kept) slides[sec] = kept;
  }
  if (stored === 0) return { stored, unread };
  const tmp = join(dir, `${TEXT_FILE}.${process.pid}.tmp`);
  try {
    await writeFile(tmp, JSON.stringify({ v: VERSION, slides }));
    await rename(tmp, join(dir, TEXT_FILE));
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { stored: 0, unread: 0 };
    throw err;
  }
  return { stored, unread };
}

const READER_SCRIPT = join(import.meta.dir, "slide-text-reader.js");
/** The reader's first call took 97 s on a busy machine. */
const READER_START_MS = 5 * 60_000;
const READER_PER_PICTURE_MS = 2_000;

/** The real reader. Only a Mac has it. */
export const readWithMac: ReadPictures = async (paths) => {
  const { stdout, stderr, exitCode } = await runProc(
    ["/usr/bin/osascript", "-l", "JavaScript", READER_SCRIPT, ...paths],
    READER_START_MS + paths.length * READER_PER_PICTURE_MS,
    "slide text reader",
    // The caller reports the timeout, once.
    { processGroup: true, quietTimeout: true },
  );
  if (exitCode !== 0) throw new Error(`the reader ended with code ${exitCode}: ${stderr.trim().slice(0, 200)}`);
  // The output is never quoted in an error: it is the text on the slides.
  const lines = stdout.trim().split("\n");
  if (lines.length !== paths.length) throw new Error(`the reader answered ${lines.length} of ${paths.length} slides`);
  try {
    return lines.map((line) => JSON.parse(line) as ReadLine[] | null);
  } catch {
    throw new Error("the reader's answer is not JSON");
  }
};

/** Read the slides of one video that have no text yet. */
export async function readSlideText(
  source: FrameSource,
  id: string,
  read: ReadPictures,
  root: string = framesRootDir(),
): Promise<{ stored: number; unread: number }> {
  const missing = await slidesWithoutText(source, id, root);
  if (missing.length === 0) return { stored: 0, unread: 0 };
  const answers = await read(missing.map((slide) => slide.path));
  return storeSlideText(source, id, new Map(missing.map((slide, i) => [slide.sec, answers[i] ?? null])), root);
}

/**
 * From now on, read the text of slides as captures keep them: in the
 * background, one video at a time. Returns a function that ends it.
 *
 * A failure costs only the text. What is missing is read the next time slides
 * of that video are kept, or by `scripts/read-slides.ts`.
 */
export function startSlideTextReader(read: ReadPictures = readWithMac): () => void {
  const queue = createTaskQueue({ what: "slide text reading", maxActive: 1, maxQueued: 500 });
  // Every event is queued, so a video whose slides are kept while it is read is
  // read once more; a second reading with nothing missing starts no reader.
  const off = onFramesKept(({ source, id, root }) => {
    queue.run(async () => {
      let problem: string;
      try {
        const { unread } = await readSlideText(source, id, read, root);
        if (unread === 0) return;
        problem = `${unread} slide(s) could not be read`;
      } catch (err) {
        problem = err instanceof Error ? err.message : String(err);
      }
      // The shutdown kills a reader at work; that is no failure to report.
      if (queue.stopped) return;
      log.warn("No text from the slides of {source} {id}: {problem}", { source: source.name, id, problem });
    });
  });
  return () => {
    off();
    queue.stop();
  };
}
