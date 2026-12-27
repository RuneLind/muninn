/**
 * The preview of the one organizer run over the rest (plan
 * `muninn-wiki-rail-tabs`, «One organizer run over the rest», D32):
 * `.work-map-preview.json` at the wiki root, written by
 * `scripts/work-map-earlier-rest.ts --run`, read by a person in the rail's
 * Earlier tab, and put into the earlier list by `--apply`.
 *
 * The file holds the additions alone, so it can be applied on a later day to a
 * list that has moved. {@link previewAdditions} works out what it adds to the
 * list and the map as they are then. The GET and `--apply` both ask it, so what
 * is approved is what is written. The nightly run never reads the file.
 *
 * This module decides and reads; the writes are in `write.ts`. It loads zod, so
 * the browser takes only types from here.
 */

import path from "node:path";
import { z } from "zod";
import { normalizeRelPath as key } from "../rel-path.ts";
import { addToEarlier, earlierEdgeSchema, earlierEntrySchema, mergeEdges, readFileState, type EarlierEdge, type EarlierEntry, type EarlierList, type FileRead } from "./earlier.ts";
import { cutEffortId } from "./placing.ts";
import type { WorkMap } from "./schema.ts";

export const EARLIER_PREVIEW_FILE = ".work-map-preview.json";

const previewSchema = z.object({
  version: z.literal(1),
  /** When the model answered, which model, and what it cost. */
  runAtMs: z.number(),
  model: z.string(),
  costUsd: z.number().optional(),
  /** One per effort that gets pages. Each carries its own mark and edges, so a
   *  session that renames or moves one edits one object. */
  entries: z
    .array(earlierEntrySchema.extend({ new: z.literal(true).optional(), from: z.array(earlierEdgeSchema) }))
    .refine((entries) => new Set(entries.map((e) => e.id)).size === entries.length, "two entries have the same id"),
});

export type EarlierPreview = z.infer<typeof previewSchema>;
export type PreviewEntry = EarlierPreview["entries"][number];

/** The stored form; throws on a preview that would not parse back. */
export function serializePreview(preview: EarlierPreview): string {
  return `${JSON.stringify(previewSchema.parse(preview), null, 1)}\n`;
}

export type PreviewRead = { kind: "none" } | { kind: "ok"; preview: EarlierPreview } | { kind: "broken"; reason: string };

export async function readPreview(root: string, read: (absPath: string) => Promise<FileRead> = readFileState): Promise<PreviewRead> {
  const file = await read(path.join(root, EARLIER_PREVIEW_FILE));
  if (file.kind === "missing") return { kind: "none" };
  if (file.kind === "error") {
    // The error's own text can hold the file's absolute path, and the GET sends this.
    const code = /^[A-Z][A-Z0-9_]+(?=:)/.exec(file.reason)?.[0];
    return { kind: "broken", reason: `${EARLIER_PREVIEW_FILE} could not be read${code ? ` (${code})` : ""}` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(file.text);
  } catch {
    return { kind: "broken", reason: `${EARLIER_PREVIEW_FILE} is not JSON` };
  }
  const parsed = previewSchema.safeParse(raw);
  if (parsed.success) return { kind: "ok", preview: parsed.data };
  const issue = parsed.error.issues[0];
  return { kind: "broken", reason: `${EARLIER_PREVIEW_FILE} does not parse${issue ? ` (${issue.path.join(".") || "file"}: ${issue.message})` : ""}` };
}

/** One effort of the preview as it would be written. The GET sends these. */
export interface PreviewEffort {
  id: string;
  name: string;
  oneLine: string;
  /** A new effort; false for one of the map or the list that gets pages. */
  isNew: boolean;
  pages: { id: string; role: EarlierEntry["pages"][number]["role"] }[];
  from: EarlierEdge[];
}

export interface PreviewAdditions {
  /** The new efforts, then the efforts that get pages. */
  efforts: PreviewEffort[];
  /** What is not added, with its pages. */
  skipped: {
    /** A living effort or an entry has them now. */
    taken: string[];
    /** Their existing effort is in neither the map nor the list. */
    gone: { id: string; pages: string[] }[];
    /** New efforts with fewer than two pages left. */
    small: { id: string; name: string; pages: string[] }[];
  };
  /** The ids of the map's efforts. */
  living: ReadonlySet<string>;
  /** The same as a script's change of the list, for `addToEarlier`. */
  add: EarlierList;
}

type MapIds = Pick<WorkMap, "efforts" | "retired">;

/**
 * What `preview` adds to `list` beside `map`. It reads no `effort:` key: a page
 * that got one since is moved by the placing rule the next night (D27).
 */
export function previewAdditions(list: EarlierList, map: MapIds, preview: EarlierPreview): PreviewAdditions {
  const living = new Map(map.efforts.map((e) => [e.id, e]));
  const entries = new Map(list.entries.map((e) => [e.id, e]));
  const held = new Set([...map.efforts, ...list.entries].flatMap((e) => e.pages.map((p) => key(p.id))));
  const used = new Set([...living.keys(), ...entries.keys(), ...(map.retired ?? []).map((r) => r.id)]);
  const ids = new Set([...used, ...preview.entries.map((e) => e.id)]);
  const freeId = (id: string): string => {
    if (!used.has(id)) return id;
    for (let n = 2; ; n++) {
      const next = cutEffortId(id, `-${n}`);
      if (ids.has(next)) continue;
      ids.add(next);
      return next;
    }
  };

  const skipped: PreviewAdditions["skipped"] = { taken: [], gone: [], small: [] };
  const efforts: PreviewEffort[] = [];
  const add: EarlierList = { version: list.version, entries: [], edges: [] };
  for (const e of preview.entries) {
    const seen = new Set<string>();
    const free = e.pages.filter((p) => {
      const k = key(p.id);
      if (seen.has(k)) return false;
      seen.add(k);
      if (held.has(k)) skipped.taken.push(p.id);
      return !held.has(k);
    });
    if (!free.length) continue;
    const had = living.get(e.id) ?? entries.get(e.id);
    if (e.new && free.length < 2) {
      skipped.small.push({ id: e.id, name: e.name, pages: free.map((p) => p.id) });
      continue;
    }
    if (!e.new && !had) {
      skipped.gone.push({ id: e.id, pages: free.map((p) => p.id) });
      continue;
    }
    for (const p of free) held.add(key(p.id));
    // A new effort has no parent: the rail does not show one, so none is written.
    const { id, name, state, oneLine, parent } = e.new ? { ...e, id: freeId(e.id), parent: undefined } : had!;
    const gets = new Set(free.map((p) => key(p.id)));
    const inEntry = new Set([...gets, ...(entries.get(id)?.pages ?? []).map((p) => key(p.id))]);
    const stored = list.edges.find((x) => x.id === id)?.from ?? [];
    const wanted = e.from.filter(([page, from]) => gets.has(key(page)) && inEntry.has(key(from)));
    // The list's own edges win, and none closes a cycle with them.
    const merged = new Map(mergeEdges(stored, wanted).map(([page, from]) => [key(page), key(from)]));
    const from = wanted.filter(([page, source], i) => merged.get(key(page)) === key(source) && wanted.findIndex((w) => key(w[0]) === key(page)) === i);
    const pages = free.map((p) => ({ id: p.id, role: p.role }));
    efforts.push({ id, name, oneLine, isNew: !!e.new, pages, from });
    add.entries.push({ id, name, ...(parent !== undefined ? { parent } : {}), state, oneLine, pages: pages.map((p) => ({ ...p, source: "run" as const })) });
    if (from.length) add.edges.push({ id, from });
  }
  efforts.sort((a, b) => Number(b.isNew) - Number(a.isNew));
  return { efforts, skipped, living: new Set(living.keys()), add };
}

/** The list with the preview in it. */
export const withPreview = (list: EarlierList, map: WorkMap, additions: PreviewAdditions): EarlierList => addToEarlier(list, map, additions.add);
