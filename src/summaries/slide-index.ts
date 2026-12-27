/**
 * The index behind the slide search, kept in memory: made at the first search
 * or for the first video that is opened, and brought up to date from the frames
 * folder by later ones. Another process may write there
 * (`scripts/read-slides.ts`), so it looks at the disk rather than listen for
 * events.
 */
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { getLog } from "../logging.ts";
import { loggedError } from "../observability/logged-error.ts";
import { FRAME_SOURCES, frameDirFor, isFrameId, type FrameSource } from "./frames.ts";
import { buildSlideIndex, indexSlide, slideIndexSteps, type IndexedSlide, type IndexedVideo, type SlideIndex } from "./slide-search.ts";
import { loadSlideTextOrThrow } from "./slide-text.ts";

const log = getLog("summaries", "slide-index");

const LOOK_EVERY_MS = 30_000;
/** Videos looked at side by side; each opens a file of its own. */
const AT_ONCE = 8;
/** Work this long is followed by a pause, in which other requests are answered. */
const PIECE_MS = 5;

/** Folders that could not be read, each said once in the log. */
const unreadable = new Set<string>();

/** The videos of a source that have a folder, or null when that cannot be seen. A folder that is a link is left
 *  out, for the frames route serves nothing behind one. */
async function videoIds(source: FrameSource, root: string): Promise<string[] | null> {
  const dir = join(root, source.name);
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    unreadable.delete(dir);
    return entries.filter((entry) => entry.isDirectory() && isFrameId(source, entry.name)).map(({ name }) => name);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    if (!unreadable.has(dir)) log.warn("The slides of {source} cannot be read: {error}", { source: source.name, error: loggedError(err) });
    unreadable.add(dir);
    return null;
  }
}

/** Whether any slides are kept on this machine. A folder that cannot be read may hold some. */
export async function hasSlides(root: string): Promise<boolean> {
  const lists = await Promise.all(FRAME_SOURCES.map((source) => videoIds(source, root)));
  return lists.some((ids) => ids === null || ids.length > 0);
}

interface Known {
  /** Changes when a slide comes or goes and when `text.json` is written. Empty when it must be read again. */
  stamp: string;
  /** Null when `text.json` holds nothing that counts. */
  video: IndexedVideo | null;
}

/**
 * Returns a function that gives the index. The first call waits for it. A later
 * one gets what is there, and sees to it that a new one is made behind it when
 * the last look is 30 seconds old. It never throws. The options are for tests:
 * `looked` is called after each look.
 */
export function createSlideIndex(
  root: string,
  { now = () => performance.now(), looked }: { now?: () => number; looked?: () => void } = {},
): () => Promise<SlideIndex> {
  let known = new Map<string, Known>();
  let index: SlideIndex | null = null;
  let lookedAt = -Infinity;
  let looking: Promise<SlideIndex> | null = null;
  let unread = 0;

  async function look(): Promise<SlideIndex> {
    const pause = pauses();
    const next = new Map<string, Known>();
    const folders: { source: FrameSource; id: string }[] = [];
    for (const source of FRAME_SOURCES) {
      const ids = await videoIds(source, root);
      if (ids) folders.push(...ids.map((id) => ({ source, id })));
      else for (const [key, video] of known) if (key.startsWith(`${source.name}/`)) next.set(key, video);
    }
    let failed = 0;
    const waiting = folders.values();
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (const { source, id } of waiting) {
          const key = `${source.name}/${id}`;
          const before = known.get(key);
          try {
            const stamp = await stampOf(frameDirFor(source, id, root));
            if (stamp === null) continue;
            next.set(key, before?.stamp === stamp ? before : { stamp, video: await readVideo(source, id, root, pause) });
          } catch {
            failed++;
            if (before) next.set(key, { ...before, stamp: "" });
          }
        }
      }),
    );
    if (failed > unread) log.warn("The text on the slides of {count} video(s) cannot be read now", { count: failed });
    unread = failed;
    const changed = next.size !== known.size || [...next].some(([key, { video }]) => known.get(key)?.video !== video);
    known = next;
    if (index && !changed) return index;
    const steps = slideIndexSteps([...next.values()].flatMap(({ video }) => video ?? []));
    for (let step = steps.next(); ; step = steps.next()) {
      if (step.done) return step.value;
      await pause();
    }
  }

  return async () => {
    if (!looking && now() - lookedAt >= LOOK_EVERY_MS) {
      looking = look()
        .catch((err) => {
          log.warn("The slides could not be looked at: {error}", { error: loggedError(err) });
          return index ?? buildSlideIndex([]);
        })
        .then((made) => {
          index = made;
          lookedAt = now();
          looking = null;
          looked?.();
          return made;
        });
    }
    return index ?? looking!;
  };
}

/** Returns a function that waits a moment when work has gone on for too long since the last wait. */
function pauses(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < PIECE_MS) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
    since = performance.now();
  };
}

/** Null when the folder or its `text.json` is not there. */
async function stampOf(dir: string): Promise<string | null> {
  try {
    const [folder, text] = await Promise.all([stat(dir, { bigint: true }), stat(join(dir, "text.json"), { bigint: true })]);
    return `${folder.mtimeNs} ${text.mtimeNs} ${text.size}`;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

async function readVideo(source: FrameSource, id: string, root: string, pause: () => Promise<void>): Promise<IndexedVideo | null> {
  const text = await loadSlideTextOrThrow(source, id, root);
  if (text.size === 0) return null;
  const slides: IndexedSlide[] = [];
  // In the order of the talk: `text.json` has whole numbers as keys, and those come back in order.
  for (const [second, lines] of text) {
    slides.push(indexSlide(second, lines));
    await pause();
  }
  return { source: source.name, id, slides };
}
