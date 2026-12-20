/**
 * `.efforts.json` at a wiki root (plan `muninn-wiki-rail-tabs`, slice 5,
 * «Efforts on the pod», D35–D38): the work map and its earlier list with the
 * prose taken out, for the pod. muninn writes it (`writeEffortsFile` in
 * `write.ts`); the publisher (`publiser-felles-wiki.ts` in navikt/melosys-muninn)
 * filters it to the published pages, checks it and uploads it; the pod's
 * `GET /api/wiki/efforts` answers it in the work-map GET's shape
 * ({@link effortsGetBody}), and the pod's browser joins it with its own listing
 * through `joinWorkMap`, as the laptop does. Nothing in it is joined.
 *
 * The file is derived: a write that changes nothing writes nothing, and the
 * earlier file itself still holds no day (D23). The one day it holds,
 * `lastWork`, is an Oslo day (`osloDay`, the day the rail shows) of
 * `earlierLastWorkMs` over the entry's listed pages, unpublished ones too. A
 * writer with no worked times keeps the days the file already has and gives a
 * new entry its git day, so the day does not change with whichever writer ran
 * last.
 *
 * The schema is strict at every level, where the map's and the earlier list's
 * drop an unknown key: the publisher's parse and this one then agree on every
 * case of `efforts-file.cases.json`.
 */

import { z } from "zod";
import { normalizeRelPath as key } from "../rel-path.ts";
import { EARLIER_SOURCES, type EarlierList } from "./earlier.ts";
import { earlierLastWorkMs, osloDay } from "./ids.ts";
import type { JoinableEarlierList } from "./join.ts";
import { EFFORT_STATES, effortId, isCalendarDay, PAGE_ROLES, WORK_MAP_VERSION, type WorkMap } from "./schema.ts";

/** The file's name at a wiki root. A dot file, so the index never lists it. */
export const EFFORTS_FILE = ".efforts.json";

/** The file's version. The publisher keeps a copy of this schema and refuses
 *  any other version: change it only together with that copy, and only with a
 *  pod that reads the new one (an older pod answers `mapError`). */
export const EFFORTS_FILE_VERSION = 1;

const day = z.string().refine(isCalendarDay, "not a calendar day");

const effortsPage = z.strictObject({ id: z.string(), role: z.enum(PAGE_ROLES), derivedFrom: z.string().optional() });
const effortsEffort = z.strictObject({
  id: effortId,
  name: z.string(),
  state: z.enum(EFFORT_STATES),
  parent: effortId.optional(),
  pages: z.array(effortsPage),
});
const effortsEntryPage = z.strictObject({ id: z.string(), role: z.enum(PAGE_ROLES), source: z.enum(EARLIER_SOURCES) });
const effortsEntry = z.strictObject({
  id: effortId,
  name: z.string(),
  state: z.enum(EFFORT_STATES),
  parent: effortId.optional(),
  /** Absent only when no listed page of the entry has a worked or git time. */
  lastWork: day.optional(),
  pages: z.array(effortsEntryPage),
});
const effortsEdges = z.strictObject({ id: effortId, from: z.array(z.tuple([z.string(), z.string()])) });

export const effortsFileSchema = z.strictObject({
  version: z.literal(EFFORTS_FILE_VERSION),
  /** The map's `runAtMs`. */
  runAtMs: z.number().finite(),
  /** The earlier list's mark: only a list with it is written. */
  placed: day,
  efforts: z.array(effortsEffort),
  earlier: z.strictObject({ entries: z.array(effortsEntry), edges: z.array(effortsEdges) }),
});

export type EffortsFile = z.infer<typeof effortsFileSchema>;

/** Parse the file's text strictly; null on any mismatch. */
export function parseEffortsFile(text: string): EffortsFile | null {
  try {
    const r = effortsFileSchema.safeParse(JSON.parse(text));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** The stored form: the schema's key order, one space of indent. */
export function serializeEffortsFile(file: EffortsFile): string {
  return `${JSON.stringify(effortsFileSchema.parse(file), null, 1)}\n`;
}

/** The listing fields the days are read from. */
export interface EffortsListingPage {
  relPath: string;
  workedMs?: number;
  gitTouchedMs?: number;
}

const byKey = <T>(of: (x: T) => string) => (a: T, b: T) => (of(a) < of(b) ? -1 : of(a) > of(b) ? 1 : 0);
const byPath = byKey<{ id: string }>((p) => key(p.id));
const byId = byKey<{ id: string }>((e) => e.id);

/**
 * The file for a work map and its earlier list with the mark. Efforts and
 * entries in id order, pages and pairs in path order, so the same map, list
 * and days give the same bytes. A second effort with a used id is left out, as
 * `joinWorkMap` leaves it out. A pair is kept only when both its pages are
 * pages of its entry, since the join draws no other, and an `edges` record
 * only when it has a pair and its id is an entry.
 *
 * `worked` says the listing carries worked times; without them an entry keeps
 * the day `previous` gives it, and a new one gets its git day.
 */
export function buildEffortsFile(
  map: Pick<WorkMap, "runAtMs" | "efforts">,
  list: EarlierList,
  pages: readonly EffortsListingPage[],
  opts: { worked: boolean; previous: EffortsFile | null },
): EffortsFile {
  if (!list.placed) throw new Error("the earlier list has no mark");
  const listed = new Map(pages.map((p) => [key(p.relPath), p]));
  const kept = new Map((opts.previous?.earlier.entries ?? []).flatMap((e) => (e.lastWork ? [[e.id, e.lastWork] as const] : [])));
  const lastWorkOf = (entry: EarlierList["entries"][number]): string | undefined => {
    const here = entry.pages.flatMap((p) => listed.get(key(p.id)) ?? []);
    if (!opts.worked && kept.has(entry.id)) return kept.get(entry.id);
    const ms = earlierLastWorkMs(opts.worked ? here : here.map(({ gitTouchedMs }) => ({ gitTouchedMs })));
    return ms > 0 ? osloDay(ms) : undefined;
  };
  const efforts = map.efforts
    .filter((e, i, all) => all.findIndex((x) => x.id === e.id) === i)
    .map((e) => ({
      id: e.id,
      name: e.name,
      state: e.state,
      ...(e.parent !== undefined ? { parent: e.parent } : {}),
      pages: e.pages.map((p) => ({ id: p.id, role: p.role, ...(p.derivedFrom !== undefined ? { derivedFrom: p.derivedFrom } : {}) })).sort(byPath),
    }))
    .sort(byId);
  const entries = list.entries
    .map((e) => {
      const lastWork = lastWorkOf(e);
      return {
        id: e.id,
        name: e.name,
        state: e.state,
        ...(e.parent !== undefined ? { parent: e.parent } : {}),
        ...(lastWork !== undefined ? { lastWork } : {}),
        pages: e.pages.map((p) => ({ id: p.id, role: p.role, source: p.source })).sort(byPath),
      };
    })
    .sort(byId);
  const pagesOf = new Map(list.entries.map((e) => [e.id, new Set(e.pages.map((p) => key(p.id)))]));
  const edges = list.edges
    .flatMap((r) => {
      const held = pagesOf.get(r.id);
      const from = (held ? r.from.filter(([page, source]) => held.has(key(page)) && held.has(key(source))) : []).map(([page, source]): [string, string] => [page, source]);
      return from.length ? [{ id: r.id, from: from.sort(byKey<[string, string]>(([page]) => key(page))) }] : [];
    })
    .sort(byId);
  return { version: EFFORTS_FILE_VERSION, runAtMs: map.runAtMs, placed: list.placed, efforts, earlier: { entries, edges } };
}

/** What the pod's `GET /api/wiki/efforts` answers: the work-map GET's body
 *  (`WorkMapGetBody`) with every prose field empty, no needs-you item, no
 *  activity, and `organizable` false. */
export function effortsGetBody(
  wiki: string,
  file: EffortsFile,
  earlierAt: number | null,
): { wiki: string; map: WorkMap; earlier: JoinableEarlierList; earlierAt?: number; organizable: false } {
  const map: WorkMap = {
    version: WORK_MAP_VERSION,
    wiki,
    runAtMs: file.runAtMs,
    model: "",
    coverage: { sessionsSinceMs: file.runAtMs, sessionsAsOfMs: file.runAtMs, touchWindowDays: 0, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
    summary: "",
    needsYou: [],
    themes: [],
    efforts: file.efforts.map((e) => ({ ...e, aliases: [], oneLine: "", why: "", confidence: 0, next: "", related: [], daily: [] })),
    loose: [],
  };
  const earlier: JoinableEarlierList = {
    version: 1,
    placed: file.placed,
    entries: file.earlier.entries.map((e) => ({ ...e, oneLine: "" })),
    edges: file.earlier.edges,
  };
  return { wiki, map, earlier, ...(earlierAt !== null ? { earlierAt } : {}), organizable: false };
}
