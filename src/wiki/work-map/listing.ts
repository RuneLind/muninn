/**
 * The listing's `workMap: {runAt, kind?}` field (`kind` only on a themes or an
 * areas map, so a work map's field is unchanged; the client's work surfaces read
 * it through `workSurfaceRunAt`, which takes an areas map for none): read per `/api/wiki/pages` request
 * from `.work-map.json`, cached on the file's stat, so a run that just
 * finished shows on the next listing and an unchanged file costs one `stat`.
 * The client uses it to pick the Your work card over What's new without a
 * second serial fetch.
 */

import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { readMapFile } from "./map-file.ts";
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

/** The listing field: present only when the wiki has a map. */
export async function workMapListingField(root: string | undefined): Promise<{ workMap?: { runAt: number; kind?: string } }> {
  if (!root) return {};
  const { runAt, kind } = await readEntry(root);
  return runAt === null ? {} : { workMap: { runAt, ...(kind ? { kind } : {}) } };
}

/** The read slice's listing field (P6a): the marker for an `areas` map only,
 *  its kind from the map; a work or themes map is not marked. */
export async function areasListingField(root: string | undefined): Promise<{ workMap?: { runAt: number; kind: "areas" } }> {
  const field = await workMapListingField(root);
  return field.workMap?.kind === "areas" ? { workMap: { runAt: field.workMap.runAt, kind: "areas" } } : {};
}

export function __resetWorkMapListingCacheForTest(): void {
  cache.clear();
}
