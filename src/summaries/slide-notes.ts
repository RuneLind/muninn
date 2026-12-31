/**
 * What the model that chose a video's slides said each one shows, in
 * `about.json` beside the slides (`~/.muninn/frames/<source>/<id>/`).
 *
 *   {"v":1,"slides":{"410":{"kind":"chart","about":"tokens used by each model"}}}
 *
 * A capture writes it for the slides it keeps, and
 * `scripts/backfill-slide-notes.ts` for the older ones. What it says never goes
 * to the log.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { frameDirFor, framesRootDir, type CaptureFrame, type FrameSource } from "./frames.ts";
import { orIfMissing, replaceJson, slideSecond, slideSeconds } from "./slide-text.ts";

const NOTES_FILE = "about.json";
const VERSION = 1;

export interface SlideNote {
  /** `chart`, `text-excerpt` and so on: `SELECTION_CATEGORIES` in `src/youtube/scan.ts`. */
  kind: string;
  about: string;
}

/** Takes the note on a frame apart, `<kind>: <about>`. Null when it says only the kind. */
export function parseSlideNote(note: string): SlideNote | null {
  const [, kind, about] = /^([a-z]+(?:-[a-z]+)*): *(\S.*?)\s*$/.exec(note) ?? [];
  return kind && about ? { kind, about } : null;
}

/** What is said of each of these frames. A frame without a description is left out. */
export function slideNotes(frames: readonly CaptureFrame[]): Map<number, SlideNote> {
  const notes = new Map<number, SlideNote>();
  for (const { tSeconds, note } of frames) {
    const said = parseSlideNote(note ?? "");
    if (said) notes.set(tSeconds, said);
  }
  return notes;
}

function isSlideNote(value: unknown): value is SlideNote {
  const { kind, about } = (value ?? {}) as Partial<Record<keyof SlideNote, unknown>>;
  return typeof kind === "string" && typeof about === "string" && about !== "";
}

/** The notes in the text of an `about.json`. Throws when it is broken or of another shape or version. */
function parseNotes(json: string): Map<number, SlideNote> {
  const file = JSON.parse(json) as { v?: unknown; slides?: unknown } | null;
  const slides = file?.v === VERSION ? file.slides : null;
  if (typeof slides !== "object" || slides === null || Array.isArray(slides)) throw new SyntaxError("another shape");
  return new Map(
    Object.entries(slides).map(([key, note]) => {
      const sec = slideSecond(`${key}.jpg`);
      if (sec === null || !isSlideNote(note)) throw new SyntaxError("another shape");
      return [sec, { kind: note.kind, about: note.about }];
    }),
  );
}

/** What each of a video's slides shows, by second. None when the file is missing or wrong. Throws when it cannot be read. */
export async function readSlideNotes(source: FrameSource, id: string, root: string): Promise<Map<number, SlideNote>> {
  const json = await readFile(join(frameDirFor(source, id, root), NOTES_FILE), "utf8").catch(orIfMissing(null));
  if (json === null) return new Map();
  try {
    return parseNotes(json);
  } catch {
    return new Map();
  }
}

/** The same, and none when it cannot be read either. Never throws. */
export async function loadSlideNotes(
  source: FrameSource,
  id: string,
  root: string = framesRootDir(),
): Promise<Map<number, SlideNote>> {
  try {
    return await readSlideNotes(source, id, root);
  } catch {
    return new Map();
  }
}

/**
 * Put these notes with the ones a video has, for the slides on disk. A new note
 * replaces an old one, unless `onlyMissing`. Returns how many were stored.
 * Throws, and writes nothing, when it cannot see what stands there. Two at once
 * for one video can still lose a note.
 */
export async function storeSlideNotes(
  source: FrameSource,
  id: string,
  notes: ReadonlyMap<number, SlideNote>,
  root: string = framesRootDir(),
  { onlyMissing = false }: { onlyMissing?: boolean } = {},
): Promise<number> {
  if (notes.size === 0) return 0;
  const dir = frameDirFor(source, id, root);
  const known = await readSlideNotes(source, id, root);
  const slides: Record<number, SlideNote> = {};
  let stored = 0;
  for (const sec of await slideSeconds(dir)) {
    const old = known.get(sec);
    const added = old && onlyMissing ? undefined : notes.get(sec);
    if (added) stored++;
    const note = added ?? old;
    if (note) slides[sec] = note;
  }
  if (stored === 0) return 0;
  return (await replaceJson(join(dir, NOTES_FILE), { v: VERSION, slides })) ? stored : 0;
}
