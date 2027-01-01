/**
 * The listing's `workMap: {runAt, kind?}` field (`kind` only on a themes or an
 * areas map, so a work map's field is unchanged; the client's work surfaces read
 * it through `workSurfaceRunAt`, which takes an areas map for none): read per `/api/wiki/pages` request
 * from `.work-map.json`, cached on the file's stat, so a run that just
 * finished shows on the next listing and an unchanged file costs one `stat`.
 * The client uses it to pick the Your work card over What's new without a
 * second serial fetch. A work map's field also carries `earlierAt`, the earlier
 * list's time ({@link earlierTimeOf}), so a script's write of that list alone
 * makes the client fetch the map again, and `previewAt`, the time of a preview
 * of the run over the rest, so writing, editing and deleting it does too. A
 * themes map's field carries `storiesAt`, the time of the themes' stories, which
 * the run writes one by one after the map.
 */

import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { EARLIER_PREVIEW_FILE } from "./earlier-preview.ts";
import { EARLIER_COPY_FILE, EARLIER_FILE } from "./earlier.ts";
import { EFFORTS_FILE, parseEffortsFile } from "./efforts-file.ts";
import { readMapFile } from "./map-file.ts";
import { PAGE_MAP_FILE } from "./page-map.ts";
import { THEME_STORIES_FILE } from "./theme-story-schema.ts";
import { WORK_MAP_FILE } from "./write.ts";

interface StatKey {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  ino: number;
}
type Entry = { runAt: number | null; kind?: string };
const cache = new Map<string, StatKey & Entry>();

/** The map's `runAtMs` and its kind (absent on a work map); null runAt when
 *  the root has no readable map. */
async function readEntry(root: string): Promise<Entry> {
  const file = path.join(root, WORK_MAP_FILE);
  let st;
  try {
    st = await stat(file);
  } catch {
    cache.delete(file);
    return { runAt: null };
  }
  const hit = cache.get(file);
  // ino + ctime catch a same-size rewrite that preserved the mtime (cp -p, rsync -t).
  if (hit && hit.mtimeMs === st.mtimeMs && hit.ctimeMs === st.ctimeMs && hit.size === st.size && hit.ino === st.ino) return hit;
  let entry: Entry = { runAt: null };
  try {
    const stored = readMapFile(await readFile(file, "utf8"));
    if (stored) entry = { runAt: stored.map.runAtMs, ...(stored.kind === "work" ? {} : { kind: stored.kind }) };
  } catch {
    entry = { runAt: null };
  }
  cache.set(file, { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, ino: st.ino, ...entry });
  return entry;
}

/** The map's `runAtMs`, or null when the root has no readable map. */
export async function workMapRunAt(root: string): Promise<number | null> {
  return (await readEntry(root)).runAt;
}

/** The earlier list's time: its file's mtime, else its copy's (the copy is the
 *  list when the file is gone), else null. A stat, not a stored stamp: a stamp
 *  would make every write a change. */
export const earlierTimeOf = (root: string): Promise<number | null> => firstTimeOf(root, [EARLIER_FILE, EARLIER_COPY_FILE]);

/** The preview's time, or null without one. */
export const previewTimeOf = (root: string): Promise<number | null> => firstTimeOf(root, [EARLIER_PREVIEW_FILE]);

/** The themes' stories' time, or null without a file. */
export const storiesTimeOf = (root: string): Promise<number | null> => firstTimeOf(root, [THEME_STORIES_FILE]);

async function firstTimeOf(root: string, files: readonly string[]): Promise<number | null> {
  for (const file of files) {
    try {
      return (await stat(path.join(root, file))).mtimeMs;
    } catch {
      // The next file, or none.
    }
  }
  return null;
}

/** The listing field: present only when the wiki has a map. */
export async function workMapListingField(root: string | undefined): Promise<{ workMap?: { runAt: number; kind?: string; earlierAt?: number; previewAt?: number; storiesAt?: number } }> {
  if (!root) return {};
  const { runAt, kind } = await readEntry(root);
  if (runAt === null) return {};
  if (kind) {
    const storiesAt = kind === "themes" ? await storiesTimeOf(root) : null;
    return { workMap: { runAt, kind, ...(storiesAt !== null ? { storiesAt } : {}) } };
  }
  const earlierAt = await earlierTimeOf(root);
  const previewAt = await previewTimeOf(root);
  return { workMap: { runAt, ...(earlierAt !== null ? { earlierAt } : {}), ...(previewAt !== null ? { previewAt } : {}) } };
}

/** Does the wiki have a page map? The start view's «Map» link asks (`/wiki/map`). A stat. */
export async function pageMapListingField(root: string | undefined): Promise<{ pageMap?: true }> {
  return root && (await firstTimeOf(root, [PAGE_MAP_FILE])) !== null ? { pageMap: true } : {};
}

/** The read slice's listing field (P6a): the marker for an `areas` map only,
 *  its kind from the map; a work or themes map is not marked. */
export async function areasListingField(root: string | undefined): Promise<{ workMap?: { runAt: number; kind: "areas" } }> {
  const field = await workMapListingField(root);
  return field.workMap?.kind === "areas" ? { workMap: { runAt: field.workMap.runAt, kind: "areas" } } : {};
}

/** The effort file's `runAtMs` and its mtime, cached on its stat as the map
 *  is; null when the root has none or it does not parse. */
const effortsCache = new Map<string, StatKey & { runAt: number | null }>();

async function readEffortsEntry(root: string): Promise<{ runAt: number; at: number } | null> {
  const file = path.join(root, EFFORTS_FILE);
  let st;
  try {
    st = await stat(file);
  } catch {
    effortsCache.delete(file);
    return null;
  }
  const hit = effortsCache.get(file);
  const same = hit && hit.mtimeMs === st.mtimeMs && hit.ctimeMs === st.ctimeMs && hit.size === st.size && hit.ino === st.ino;
  let runAt = same ? hit.runAt : null;
  if (!same) {
    try {
      runAt = parseEffortsFile(await readFile(file, "utf8"))?.runAtMs ?? null;
    } catch {
      runAt = null;
    }
    effortsCache.set(file, { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, ino: st.ino, runAt });
  }
  return runAt === null ? null : { runAt, at: st.mtimeMs };
}

/** The effort file's time: its mtime, or null without one. The pod's mirror
 *  gives it the upload's time, so each upload fetches again. */
export const effortsTimeOf = (root: string): Promise<number | null> => firstTimeOf(root, [EFFORTS_FILE]);

/**
 * The read slice's listing field (plan `muninn-wiki-rail-tabs`, slice 5): an
 * areas map's marker ({@link areasListingField}) wins; else, on a root with a
 * `.efforts.json` that parses, `{runAt, earlierAt, slim: true}` with the file's
 * `runAtMs` and mtime, whatever other kind of `.work-map.json` the root holds
 * (the read slice reads no work map). A file that does not parse gives no
 * marker, so the rail stays as it was.
 */
export async function effortsListingField(
  root: string | undefined,
): Promise<{ workMap?: { runAt: number; kind: "areas" } | { runAt: number; earlierAt: number; slim: true } }> {
  const areas = await areasListingField(root);
  if (areas.workMap || !root) return areas;
  const entry = await readEffortsEntry(root);
  return entry ? { workMap: { runAt: entry.runAt, earlierAt: entry.at, slim: true } } : {};
}

export function __resetWorkMapListingCacheForTest(): void {
  cache.clear();
  effortsCache.clear();
}
