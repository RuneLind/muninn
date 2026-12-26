/**
 * The index behind the slide search, kept in memory: made at the first search,
 * and brought up to date from the frames folder by later ones. Another process
 * may write there (`scripts/read-slides.ts`), so it looks at the disk rather
 * than listen for events.
 */
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { FRAME_SOURCES, frameDirFor, framesRootHasEntries, isFrameId, type FrameSource } from "./frames.ts";
import { buildSlideIndex, indexSlide, type IndexedVideo, type SlideIndex } from "./slide-search.ts";
import { loadSlideText } from "./slide-text.ts";

const LOOK_EVERY_MS = 30_000;
/** Videos looked at side by side; each opens a file of its own. */
const AT_ONCE = 16;

/** Whether any slides are kept on this machine. */
export async function hasSlides(root: string): Promise<boolean> {
  return (await Promise.all(FRAME_SOURCES.map((source) => framesRootHasEntries(source, root)))).includes(true);
}

interface Known {
  /** Changes when a slide comes or goes and when `text.json` is written. */
  stamp: string;
  /** Null when `text.json` holds nothing that counts. */
  video: IndexedVideo | null;
}

/** Returns a function that gives the index as it is now. It never throws. */
export function createSlideIndex(root: string, now: () => number = Date.now): () => Promise<SlideIndex> {
  let known = new Map<string, Known>();
  let index = buildSlideIndex([]);
  let lookedAt = -Infinity;
  let looking: Promise<SlideIndex> | null = null;

  async function look(): Promise<SlideIndex> {
    const folders = (await Promise.all(FRAME_SOURCES.map((source) => videoFolders(source, root)))).flat();
    const next = new Map<string, Known>();
    let changed = false;
    const waiting = folders[Symbol.iterator]();
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (const { source, id } of waiting) {
          const key = `${source.name}/${id}`;
          const stamp = await stampOf(frameDirFor(source, id, root));
          if (stamp === null) continue;
          const before = known.get(key);
          if (before?.stamp === stamp) next.set(key, before);
          else {
            next.set(key, { stamp, video: await readVideo(source, id, root) });
            changed = true;
          }
        }
      }),
    );
    if (changed || next.size !== known.size) {
      index = buildSlideIndex([...next.values()].flatMap(({ video }) => video ?? []));
    }
    known = next;
    lookedAt = now();
    return index;
  }

  return async () => {
    if (now() - lookedAt < LOOK_EVERY_MS) return index;
    looking ??= look().finally(() => {
      looking = null;
    });
    return looking;
  };
}

/** The frames route serves nothing behind a link, so a folder that is one is left out here too. */
async function videoFolders(source: FrameSource, root: string): Promise<{ source: FrameSource; id: string }[]> {
  const entries = await readdir(join(root, source.name), { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory() && isFrameId(source, entry.name)).map(({ name: id }) => ({ source, id }));
}

async function stampOf(dir: string): Promise<string | null> {
  try {
    const [folder, text] = await Promise.all([stat(dir, { bigint: true }), stat(join(dir, "text.json"), { bigint: true })]);
    return `${folder.mtimeNs} ${text.mtimeNs} ${text.size}`;
  } catch {
    return null;
  }
}

async function readVideo(source: FrameSource, id: string, root: string): Promise<IndexedVideo | null> {
  const text = await loadSlideText(source, id, root);
  if (text.size === 0) return null;
  const slides = [...text].sort(([a], [b]) => a - b).map(([second, lines]) => indexSlide(second, lines));
  return { source: source.name, id, slides };
}
