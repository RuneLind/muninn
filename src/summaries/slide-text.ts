/**
 * The text on kept slides, in `text.json` beside them
 * (`~/.muninn/frames/<source>/<id>/`), read by macOS's own text reader.
 *
 *   {"v":1,"slides":{"190":{"bytes":48211,"lines":[["The harbour crane",31,142,619,42]]},
 *                    "535":{"bytes":20110,"lines":[]}}}
 *
 * Per second the size of the picture that was read, and the lines on it, each
 * with its box (left, top, width, height) in thousandths of the picture. `[]`
 * is a slide on which the reader found none. An entry counts only while the
 * slide has that size: another picture may be kept at the same second. The size
 * and not the time, which a copy of the folder changes.
 *
 * Reading happens only after {@link startSlideTextReader}, which `src/index.ts`
 * calls on a Mac, or from `scripts/read-slides.ts` and
 * `scripts/replay-youtube.ts`. So a test that runs a whole capture never starts
 * the Mac's reader.
 */

import { randomUUID } from "node:crypto";
import { readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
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

/**
 * Reads pictures: one entry per path, in order, `null` for one it could not
 * read. Rejects after `timeoutMs`, or after a time of its own without one.
 */
export type ReadPictures = (paths: string[], timeoutMs?: number) => Promise<(ReadLine[] | null)[]>;

/** A place on the picture in thousandths. The Mac's reader gives boxes that reach over the edge. */
const thousandths = (x: number) => Math.min(1000, Math.max(0, Math.round(x * 1000)));

/**
 * The Mac's reader takes a capital I at the end of a word for a small l:
 * on 5,365 saved slides «OpenAl» stood 383 times and «OpenAI» 71. Only forms
 * that are nearly always wrong are put right; «Il» and «El» are words.
 */
const withCapitalI = (text: string) =>
  text
    .replace(/(?<![\p{Lu}\p{N}])Al(?=s?(?![\p{L}\p{N}]))/gu, "AI")
    .replace(/(?<![\p{L}\p{N}])([UC])l(?![\p{L}\p{N}])/gu, "$1I");

/** The lines kept of what the reader found on one slide. */
export function slideLines(read: readonly ReadLine[]): SlideLine[] {
  return read
    .filter(({ t, c }) => c >= MIN_CONFIDENCE && /[\p{L}\p{N}]/u.test(t))
    .map(({ t, b: [x, y, w, h] }) => {
      const left = thousandths(x);
      const top = thousandths(y);
      return [withCapitalI(t), left, top, thousandths(x + w) - left, thousandths(y + h) - top];
    });
}

/** The second a slide's file name stands for, or null for any other file. */
export function slideSecond(name: string): number | null {
  if (!FRAME_FILE_RE.test(name)) return null;
  const sec = Number(name.slice(0, -".jpg".length));
  return `${sec}.jpg` === name ? sec : null;
}

/** The seconds of a video's slides on disk; none when it has no folder. */
export async function slideSeconds(dir: string): Promise<number[]> {
  const names = await readdir(dir).catch(orIfMissing<string[]>([]));
  return names.map(slideSecond).filter((sec) => sec !== null).sort((a, b) => a - b);
}

/** What a missing file gives instead of an error. Any other error says nothing about the file. */
export const orIfMissing = <T>(value: T) => (err: NodeJS.ErrnoException): T => {
  if (err.code === "ENOENT") return value;
  throw err;
};

/** A slide's size in bytes, or null when it is not there. */
const slideBytes = (path: string): Promise<number | null> => stat(path).then((s) => s.size, orIfMissing(null));

/**
 * Put `value` in `file`, a JSON file in a video's folder, whole or not at all.
 * False when the folder is gone. It is never made here: a delete removes it, and
 * this may run after.
 */
export async function replaceJson(file: string, value: unknown): Promise<boolean> {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(value));
    await rename(tmp, file);
    return true;
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    return orIfMissing(false)(err as NodeJS.ErrnoException);
  }
}

/** What `text.json` holds for one slide. */
interface SlideEntry {
  /** The size of the picture the lines were read from. */
  bytes: number;
  lines: SlideLine[];
}

function isSlideEntry(value: unknown): value is SlideEntry {
  const { bytes, lines } = (value ?? {}) as Partial<Record<keyof SlideEntry, unknown>>;
  return typeof bytes === "number" && Array.isArray(lines) && lines.every(isSlideLine);
}

function isSlideLine(value: unknown): value is SlideLine {
  return (
    Array.isArray(value) &&
    value.length === 5 &&
    typeof value[0] === "string" &&
    value.slice(1).every((n) => Number.isFinite(n))
  );
}

/** The entries in the text of a `text.json`. Throws when it is broken or of another shape or version. */
function parseEntries(json: string): [sec: number, entry: SlideEntry][] {
  const file = JSON.parse(json) as { v?: unknown; slides?: unknown } | null;
  const slides = file?.v === VERSION ? file.slides : null;
  if (typeof slides !== "object" || slides === null || Array.isArray(slides)) throw new SyntaxError("another shape");
  return Object.entries(slides).map(([key, entry]) => {
    const sec = slideSecond(`${key}.jpg`);
    if (sec === null || !isSlideEntry(entry)) throw new SyntaxError("another shape");
    return [sec, entry];
  });
}

/**
 * The entries of `text.json` that are of the slides on disk now. Throws when
 * that cannot be seen, and for an id that is none. A file that is wrong has
 * none, and only `failed` is told. See {@link loadSlideText}.
 */
async function loadEntries(
  source: FrameSource,
  id: string,
  root: string,
  failed: (err: unknown) => void = () => {},
  bytesOf: typeof slideBytes = slideBytes,
): Promise<[sec: number, entry: SlideEntry][]> {
  const dir = frameDirFor(source, id, root);
  const json = await readFile(join(dir, TEXT_FILE), "utf8").catch(orIfMissing(null));
  if (json === null) return [];
  let entries: [number, SlideEntry][];
  try {
    entries = parseEntries(json);
  } catch (err) {
    failed(err);
    return [];
  }
  const sizes = await Promise.all(entries.map(([sec]) => bytesOf(join(dir, `${sec}.jpg`))));
  return entries.filter(([, entry], i) => entry.bytes === sizes[i]);
}

/**
 * The lines on a video's slides, by second. A slide that is gone, or is another
 * picture than the one that was read, has none; nor has one that cannot be
 * looked at. Empty when `text.json` is missing, cannot be read, is broken or is
 * of another shape or version. Never throws: `failed` is told of each error, but
 * not of a file or a slide that is missing.
 */
export async function loadSlideText(
  source: FrameSource,
  id: string,
  root: string = framesRootDir(),
  failed: (err: unknown) => void = () => {},
): Promise<Map<number, SlideLine[]>> {
  const without = <T>(value: T) => (err: unknown): T => (failed(err), value);
  const entries = await loadEntries(source, id, root, failed, (path) => slideBytes(path).catch(without(null))).catch(without([]));
  return new Map(entries.map(([sec, { lines }]) => [sec, lines]));
}

/** The same, but it throws when `text.json` or a slide cannot be looked at: what stands there is then not known. */
export async function loadSlideTextOrThrow(source: FrameSource, id: string, root: string): Promise<Map<number, SlideLine[]>> {
  return new Map((await loadEntries(source, id, root)).map(([sec, { lines }]) => [sec, lines]));
}

export interface SlidePicture {
  sec: number;
  path: string;
  /** Its size, measured before it is read. */
  bytes: number;
}

/**
 * The slides of one video that have no text yet, in the order of the talk.
 * Throws when the folder, its `text.json` or a slide cannot be looked at.
 */
export async function slidesWithoutText(source: FrameSource, id: string, root: string = framesRootDir()): Promise<SlidePicture[]> {
  if (!isFrameId(source, id)) return [];
  const dir = frameDirFor(source, id, root);
  const known = new Map(await loadEntries(source, id, root));
  const slides: SlidePicture[] = [];
  for (const sec of await slideSeconds(dir)) {
    if (known.has(sec)) continue;
    const path = join(dir, `${sec}.jpg`);
    const bytes = await slideBytes(path);
    if (bytes !== null) slides.push({ sec, path, bytes });
  }
  return slides;
}

/**
 * Put what was read of one video into its `text.json`: `answers` holds the
 * reader's answer to each of `slides`, in order. An answer is stored only while
 * the slide has the size it had before it was read. Returns how many were
 * stored, and how many slides are on disk without text: not read, or replaced
 * meanwhile. A slide that is gone is in neither number.
 *
 * Throws, and writes nothing, when it cannot see which entries still count.
 * A folder that is gone gets no file.
 */
export async function storeSlideText(
  source: FrameSource,
  id: string,
  slides: readonly SlidePicture[],
  answers: readonly (ReadLine[] | null)[],
  root: string = framesRootDir(),
): Promise<{ stored: number; unread: number }> {
  const known = new Map(await loadEntries(source, id, root));
  const read: [number, SlideEntry][] = [];
  let unread = 0;
  for (const [i, { sec, path, bytes }] of slides.entries()) {
    const now = await slideBytes(path);
    if (now === null) continue;
    const lines = answers[i];
    if (lines && now === bytes) read.push([sec, { bytes, lines: slideLines(lines) }]);
    else if (!known.has(sec)) unread++;
  }
  const stored = read.length;
  if (stored === 0) return { stored, unread };
  // Two processes that write at once can still lose an entry; the next run reads it again.
  const entries = Object.fromEntries([...read, ...known]);
  const written = await replaceJson(join(frameDirFor(source, id, root), TEXT_FILE), { v: VERSION, slides: entries });
  return written ? { stored, unread } : { stored: 0, unread: 0 };
}

const READER_SCRIPT = join(import.meta.dir, "slide-text-reader.js");
/** The reader's first call took 97 s on a busy machine. */
const READER_START_MS = 5 * 60_000;
const READER_PER_PICTURE_MS = 2_000;

/** The real reader. Only a Mac has it. */
export const readWithMac: ReadPictures = (paths, timeoutMs = READER_START_MS + paths.length * READER_PER_PICTURE_MS) =>
  readWithProgram(["/usr/bin/osascript", "-l", "JavaScript", READER_SCRIPT], paths, timeoutMs);

/** Runs `program` with the paths after it. It prints one JSON line per picture. */
export async function readWithProgram(program: string[], paths: string[], timeoutMs: number): ReturnType<ReadPictures> {
  const { stdout, stderr, exitCode } = await runProc(
    [...program, ...paths],
    timeoutMs,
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
}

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
  return storeSlideText(source, id, missing, answers, root);
}

let startedReader: ReadPictures | null = null;

/** The reader {@link startSlideTextReader} was given, for a capture that reads its own pictures. Null when none is started. */
export const slideTextReader = (): ReadPictures | null => startedReader;

/**
 * From now on, read the text of slides as captures keep them: in the
 * background, one video at a time. Returns a function that ends it: no reader
 * is started after that.
 *
 * A failure costs only the text. What is missing is read the next time slides
 * of that video are kept, or by `scripts/read-slides.ts`.
 */
export function startSlideTextReader(read: ReadPictures = readWithMac): () => void {
  const queue = createTaskQueue({ what: "slide text reading", maxActive: 1, maxQueued: 500 });
  // The end may come while a video's slides are being listed. The throw is not
  // logged: the queue has stopped.
  const readUnlessStopped: ReadPictures = async (paths, timeoutMs) => {
    if (queue.stopped) throw new Error("stopped");
    return read(paths, timeoutMs);
  };
  startedReader = readUnlessStopped;
  // Every event is queued, so a video whose slides are kept while it is read is
  // read once more; a second reading with nothing missing starts no reader.
  const off = onFramesKept(({ source, id, root }) => {
    queue.run(async () => {
      let problem: string;
      try {
        const { unread } = await readSlideText(source, id, readUnlessStopped, root);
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
    if (startedReader === readUnlessStopped) startedReader = null;
    off();
    queue.stop();
  };
}
