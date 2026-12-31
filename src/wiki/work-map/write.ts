/**
 * The work map's write seam: `.work-map.json` at a wiki root.
 *
 * `writeWikiPage` admits `.md`/`.mdx` only, correctly, so this is a fixed-path
 * writer like `writePlanQueue` (`src/plans/write.ts`) that repeats the same
 * guarantees rather than routing around them:
 *
 *   - the **readonly refusals** first, before anything is opened — the
 *     instance flag (`MUNINN_WIKI_READONLY`) and the per-wiki root
 *     (`WIKI_READONLY_ROOTS`), injectable like page-write's;
 *   - the **per-wiki write queue**, then the cross-process `.wiki-write.lock`
 *     inside it, held for the read→write span only;
 *   - the **commit tail OUTSIDE** both, pushing where the repo has an upstream
 *     (`commitWikiChange`), since the write owner may run no sync loop — and
 *     skipped when the stop signal fired during the write: the landed file
 *     stays uncommitted until the next successful run commits it — and skipped
 *     when the wiki's git ignores the map (it is untracked and any ignore
 *     source names it: a `.gitignore` in the root or, when the root sits inside
 *     a larger repo, above it; `.git/info/exclude`; the machine's global
 *     excludes file): the map changes on every run, so a
 *     wiki no other machine reads can keep it out of its history;
 *   - the write itself is a temp file in the root plus a rename, so a reader
 *     never sees a half-written map.
 *
 * A `work` run also writes the earlier list (`earlier.ts`) here, as one unit
 * with the map: the list first, the map second, the list's copy last. A map
 * write that fails puts the old list back and leaves the copy; a crash between
 * the two leaves the old map, and the next run takes the same step again.
 * `writeEarlierFile` is a script's write, of the list alone.
 * `writeThemeStoriesFile` writes the themes' stories, a file of their own, and
 * `writePageMapFile` the page map (`page-map.ts`), another.
 * `writePreviewFile` and `applyPreviewFile` write, and apply and delete, the
 * preview of the run over the rest (`earlier-preview.ts`), under the same lock.
 * `writeEffortsFile` writes the pod's slim effort file (`efforts-file.ts`)
 * from the map and the list on disk, and commits nothing: the file is derived.
 *
 * **No `log.md` entry**: a nightly line would feed the next digest and What's
 * new. No reindex either: the map is not a page (the index skips dot files).
 */

import { copyFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { getLog } from "../../logging.ts";
import { commitWikiChange, runGit, type CommitWikiResult } from "../commit.ts";
import { EFFORTS_TMP_PREFIX, PAGE_MAP_TMP_PREFIX, takeWikiWriteLock, THEME_STORIES_TMP_PREFIX, WORK_MAP_EARLIER_TMP_PREFIX, WORK_MAP_TMP_PREFIX } from "../lockfile.ts";
import { runWikiWriteExclusive } from "../queue.ts";
import { isReadonlyWikiRoot, isWikiReadonly, WIKI_READONLY_REASON, wikiReadonlyRootReason } from "../readonly.ts";
import {
  EARLIER_COPY_FILE,
  EARLIER_FILE,
  emptyEarlierList,
  nightlyChange,
  readEarlierList,
  readFileState,
  serializeEarlierList,
  UNREADABLE_MAP_FILE,
  type EarlierList,
  type EarlierRead,
  type FileRead,
} from "./earlier.ts";
import { buildEffortsFile, EFFORTS_FILE, parseEffortsFile, serializeEffortsFile, type EffortsListingPage } from "./efforts-file.ts";
import { EARLIER_PREVIEW_FILE, previewAdditions, readPreview, withPreview, type PreviewAdditions } from "./earlier-preview.ts";
import { readMapFile } from "./map-file.ts";
import { PAGE_MAP_FILE, parsePageMap, serializePageMap, type PageMap } from "./page-map.ts";
import { placeNightly, type PlacingIndex } from "./placing.ts";
import type { WorkMap } from "./schema.ts";
import { emptyThemeStories, parseThemeStories, THEME_STORIES_FILE, type ThemeStories } from "./theme-story-schema.ts";

const log = getLog("wiki", "work-map");

/** The map's file name at a wiki root. A dot file, so the index never lists it. */
export const WORK_MAP_FILE = ".work-map.json";

export type WorkMapWriteOutcome =
  | { outcome: "written"; commit?: CommitWikiResult }
  /** The file already holds exactly these bytes. `commit` only where a file left uncommitted is taken along. */
  | { outcome: "noop"; commit?: CommitWikiResult }
  | { outcome: "forbidden"; reason: string }
  | { outcome: "locked"; reason: string }
  | { outcome: "error"; reason: string };

interface WikiFileWriteOptions {
  wikiDir: string;
  commitMessage: string;
  /** Called inside the section, right before the write, and again before the
   *  commit tail; false skips what follows (the loop's stop hook fired). */
  proceed?: () => boolean;
  isReadonly?: () => boolean;
  isReadonlyRoot?: (root: string) => boolean;
  lockWaitMs?: number;
  /** Every read in the section; only a file that is not there is `missing`. */
  readFile?: (absPath: string) => Promise<FileRead>;
  writeFile?: (absPath: string, content: string | Uint8Array) => Promise<void>;
  /** Does the wiki's git ignore this file? Default: `git check-ignore`. */
  isIgnored?: (wikiDir: string, file: string) => Promise<boolean>;
  /** The commit tail; `null` commits nothing (tests). */
  commit?: ((wikiDir: string, paths: string[], message: string) => Promise<CommitWikiResult>) | null;
}

export interface WorkMapWriteOptions extends WikiFileWriteOptions {
  content: string;
  /** A `work` run's map, parsed: the earlier list takes its nightly change
   *  with this write. Absent for a themes or an areas run. */
  tonight?: Pick<WorkMap, "efforts" | "retired">;
  /** The index the run read, for the placing rule (a list with the mark). */
  placing?: { index: PlacingIndex; now: number };
}

/** The temp file beside the file it replaces: a dot file, so the index never lists
 *  it, and a write artifact (`isWikiWriteArtifact`), so a crash's leftover is never committed. */
export function workMapTmpPath(wikiDir: string, prefix = WORK_MAP_TMP_PREFIX): string {
  return path.join(wikiDir, `${prefix}${process.pid}.${crypto.randomUUID()}.tmp`);
}

/** The temp-file prefix for each file this module writes. */
export const tmpPrefixOf = (base: string) =>
  base === WORK_MAP_FILE ? WORK_MAP_TMP_PREFIX : base === EFFORTS_FILE ? EFFORTS_TMP_PREFIX : base === THEME_STORIES_FILE ? THEME_STORIES_TMP_PREFIX : base === PAGE_MAP_FILE ? PAGE_MAP_TMP_PREFIX : WORK_MAP_EARLIER_TMP_PREFIX;

/** Write the temp file, then rename it over `absPath`; not when `proceed` says no by then. */
async function atomicWrite(absPath: string, content: string | Uint8Array, proceed?: () => boolean): Promise<void> {
  const tmp = workMapTmpPath(path.dirname(absPath), tmpPrefixOf(path.basename(absPath)));
  try {
    await writeFile(tmp, content);
    if (proceed && !proceed()) throw new Error("the run was stopped");
    await rename(tmp, absPath);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

/** `git check-ignore` exits 0 only for an ignored, UNTRACKED path: a tracked file
 *  still commits whatever `.gitignore` says, and so does a wiki outside git. */
async function fileIsIgnored(wikiDir: string, file: string): Promise<boolean> {
  return (await runGit(wikiDir, ["check-ignore", "-q", "--", file])).code === 0;
}

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The readonly refusals, before anything is opened; null when the write may go on. */
function refusal(opts: WikiFileWriteOptions, name: string): { outcome: "forbidden"; reason: string } | null {
  if ((opts.isReadonly ?? isWikiReadonly)()) {
    log.warn("{name} write refused — instance is wiki-readonly: {root}", { name, root: opts.wikiDir });
    return { outcome: "forbidden", reason: WIKI_READONLY_REASON };
  }
  if ((opts.isReadonlyRoot ?? isReadonlyWikiRoot)(opts.wikiDir)) {
    log.warn("{name} write refused — wiki root is registered read-only: {root}", { name, root: opts.wikiDir });
    return { outcome: "forbidden", reason: wikiReadonlyRootReason(opts.wikiDir) };
  }
  return null;
}

type Section = {
  outcome: WorkMapWriteOutcome;
  commit: string[];
  /** Commit the files also when nothing was written: an earlier run may have left them uncommitted. */
  commitUnchanged?: true;
};

/** The queue, then the file lock, around `body`, and the commit tail outside both. */
async function underWriteLock(opts: WikiFileWriteOptions, what: string, body: () => Promise<Section>): Promise<WorkMapWriteOutcome> {
  const name = what === THEME_STORIES_FILE ? "Theme stories" : what === PAGE_MAP_FILE ? "Page map" : "Work map";
  const refused = refusal(opts, name);
  if (refused) return refused;
  const { outcome: section, commit: files, commitUnchanged } = await runWikiWriteExclusive(opts.wikiDir, async (): Promise<Section> => {
    const lock = await takeWikiWriteLock(opts.wikiDir, { waitMs: opts.lockWaitMs, op: "work-map" });
    if (!lock.ok) return { outcome: { outcome: "locked", reason: lock.reason }, commit: [] };
    try {
      if (opts.proceed && !opts.proceed()) return { outcome: { outcome: "noop" }, commit: [] };
      return await body();
    } catch (err) {
      return { outcome: { outcome: "error", reason: `writing ${what} failed: ${errMsg(err)}` }, commit: [] };
    } finally {
      lock.lock?.release();
    }
  });
  if (section.outcome !== "written" && !(section.outcome === "noop" && commitUnchanged)) return section;
  const commit = opts.commit === undefined ? commitWikiChange : opts.commit;
  if (!commit) return section;
  const done = section.outcome === "written" ? "written" : "unchanged, nothing written";
  if (opts.proceed && !opts.proceed()) {
    log.info("{name} for {root} {done}; commit skipped — the stop signal fired", { name, root: opts.wikiDir, done });
    return section;
  }
  try {
    const paths: string[] = [];
    for (const file of files) {
      if (!(await (opts.isIgnored ?? fileIsIgnored)(opts.wikiDir, file))) paths.push(file);
      else log.info("{name} for {root} {done}; commit skipped — git ignores {file}", { name, root: opts.wikiDir, done, file });
    }
    if (!paths.length) return section;
    return { ...section, commit: await commit(opts.wikiDir, paths, opts.commitMessage) };
  } catch (err) {
    log.warn("{name} commit failed for {root}: {error}", { name, root: opts.wikiDir, error: errMsg(err) });
    return section;
  }
}

type EarlierStored = Extract<EarlierRead, { ok: true }>;

/** The stored list, inside the lock. A list taken from its copy is logged. */
async function storedEarlier(opts: WikiFileWriteOptions): Promise<EarlierStored> {
  const read = await readEarlierList(opts.wikiDir, opts.readFile);
  if (!read.ok) throw new Error(read.reason);
  if (read.fromCopy) log.warn("Earlier work for {root}: {why}; its copy is used", { root: opts.wikiDir, why: read.fromCopy });
  return read;
}

/**
 * The one write of the earlier list. A write that changes nothing is skipped,
 * measured against the bytes of the file itself, so a list taken from the copy
 * is always written back. A wiki with no list and nothing to keep gets no file.
 *
 * `undo` puts the old list back (removes it when there was none); `settle`
 * writes the copy, so it is called last, once everything beside it has landed.
 */
async function putEarlierList(
  opts: WikiFileWriteOptions,
  stored: EarlierStored,
  next: EarlierList,
): Promise<{ wrote: boolean; onDisk: boolean; undo: () => Promise<void>; settle: () => Promise<void> }> {
  const write = opts.writeFile ?? atomicWrite;
  const abs = path.join(opts.wikiDir, EARLIER_FILE);
  const bytes = serializeEarlierList(next);
  const { file, copy } = stored;
  const none = file.kind === "missing" && copy.kind === "missing" && bytes === serializeEarlierList(emptyEarlierList());
  const wrote = !none && !(file.kind === "text" && file.text === bytes);
  if (wrote) await write(abs, bytes);
  return {
    wrote,
    onDisk: !none,
    undo: async () => {
      if (!wrote) return;
      if (file.kind === "missing") await unlink(abs);
      // A file that could not be read has no old bytes: the list it was read as.
      else await write(abs, file.kind === "text" ? (file.bytes ?? file.text) : serializeEarlierList(stored.list));
    },
    settle: async () => {
      if (none || (copy.kind === "text" && copy.text === bytes)) return;
      try {
        await write(path.join(opts.wikiDir, EARLIER_COPY_FILE), bytes);
      } catch (err) {
        log.warn("Earlier work for {root}: the copy was not written: {error}", { root: opts.wikiDir, error: errMsg(err) });
      }
    },
  };
}

/**
 * The list after tonight. With the mark, the placing rule runs inside the
 * change. It reads keys people write, so it may cost only itself: when it
 * throws, or answers a list the schema refuses, the night keeps the change
 * without it, with the stored links of the pages still in their entry, and the
 * rest is placed on a later one.
 */
function earlierTonight(opts: WorkMapWriteOptions & { tonight: NonNullable<WorkMapWriteOptions["tonight"]> }, list: EarlierList, previous: WorkMap | null): EarlierList {
  if (list.placed && opts.placing) {
    try {
      const placed = placeNightly(list, previous, opts.tonight, opts.placing.index, opts.placing.now);
      serializeEarlierList(placed);
      return placed;
    } catch (err) {
      log.warn("Earlier work for {root}: the series were not placed tonight: {error}", { root: opts.wikiDir, error: errMsg(err) });
    }
  }
  return nightlyChange(list, previous, opts.tonight);
}

/** Write the map. Never throws for a recoverable condition. */
export async function writeWorkMapFile(opts: WorkMapWriteOptions): Promise<WorkMapWriteOutcome> {
  const abs = path.join(opts.wikiDir, WORK_MAP_FILE);
  return underWriteLock(opts, WORK_MAP_FILE, async () => {
    const current = await (opts.readFile ?? readFileState)(abs);
    let earlier: Awaited<ReturnType<typeof putEarlierList>> | undefined;
    const { tonight } = opts;
    if (tonight) {
      if (current.kind === "error") throw new Error(`the stored map could not be read (${current.reason})`);
      const stored = await storedEarlier(opts);
      const previous = current.kind === "text" ? readMapFile(current.text) : null;
      if (current.kind === "text" && !previous) {
        await copyFile(abs, path.join(opts.wikiDir, UNREADABLE_MAP_FILE));
        log.warn("The work map of {root} did not parse; its bytes are kept in {file}", { root: opts.wikiDir, file: UNREADABLE_MAP_FILE });
      }
      earlier = await putEarlierList(opts, stored, earlierTonight({ ...opts, tonight }, stored.list, previous?.kind === "work" ? previous.map : null));
    }
    const same = current.kind === "text" && current.text === opts.content;
    if (!same) {
      try {
        await (opts.writeFile ?? atomicWrite)(abs, opts.content);
      } catch (err) {
        await earlier?.undo().catch((e) => {
          throw new Error(`${errMsg(err)}, and ${EARLIER_FILE} was not put back: ${errMsg(e)}`);
        });
        throw err;
      }
    }
    await earlier?.settle();
    const files = [WORK_MAP_FILE, ...(earlier?.onDisk ? [EARLIER_FILE] : [])];
    return { outcome: { outcome: same && !earlier?.wrote ? "noop" : "written" }, commit: files };
  });
}

/**
 * A script's write: the earlier list alone, the map untouched. `change` gets
 * the stored list and the stored work map as they are inside the lock. A map
 * that is there and is no readable work map refuses the write: the script
 * could not tell which pages an effort holds. `finish` runs last, under the
 * lock, once the list on disk holds the change: written now, or there already.
 */
export async function writeEarlierFile(
  opts: WikiFileWriteOptions & { change: (list: EarlierList, stored: WorkMap | null) => EarlierList | Promise<EarlierList>; finish?: () => Promise<void> },
): Promise<WorkMapWriteOutcome> {
  return underWriteLock(opts, EARLIER_FILE, async () => {
    const current = await (opts.readFile ?? readFileState)(path.join(opts.wikiDir, WORK_MAP_FILE));
    const map = current.kind === "text" ? readMapFile(current.text) : null;
    if (current.kind !== "missing" && map?.kind !== "work") throw new Error(`${WORK_MAP_FILE} is not a readable work map`);
    const stored = await storedEarlier(opts);
    const put = await putEarlierList(opts, stored, await opts.change(stored.list, map?.kind === "work" ? map.map : null));
    await put.settle();
    await opts.finish?.();
    return { outcome: { outcome: put.wrote ? "written" : "noop" }, commit: [EARLIER_FILE] };
  });
}

/** Write the preview, which no git holds: nothing is committed. One that exists
 *  may have been edited, so only `replace` writes over it. */
export async function writePreviewFile(opts: Omit<WikiFileWriteOptions, "commitMessage" | "commit"> & { content: string; replace?: boolean }): Promise<WorkMapWriteOutcome> {
  return underWriteLock({ ...opts, commitMessage: "" }, EARLIER_PREVIEW_FILE, async () => {
    const abs = path.join(opts.wikiDir, EARLIER_PREVIEW_FILE);
    if (!opts.replace && (await (opts.readFile ?? readFileState)(abs)).kind !== "missing") throw new Error(`${EARLIER_PREVIEW_FILE} exists already`);
    await (opts.writeFile ?? atomicWrite)(abs, opts.content);
    return { outcome: { outcome: "written" }, commit: [] };
  });
}

/**
 * Put the preview into the earlier list and delete it. The preview is read
 * inside the lock, so an edit made a moment before counts; one that does not
 * parse, and a list with no mark, refuse the write and leave every file. A
 * preview that cannot be deleted stays, with the list written: applying it
 * again adds nothing. `additions` is what was added, `left` that it stayed.
 */
export async function applyPreviewFile(opts: WikiFileWriteOptions): Promise<{ wrote: WorkMapWriteOutcome; additions?: PreviewAdditions; left?: string }> {
  let additions: PreviewAdditions | undefined;
  let left: string | undefined;
  const wrote = await writeEarlierFile({
    ...opts,
    change: async (list, map) => {
      if (!map) throw new Error(`there is no ${WORK_MAP_FILE}`);
      if (!list.placed) throw new Error(`${EARLIER_FILE} has no mark: run scripts/work-map-earlier-series.ts first`);
      const read = await readPreview(opts.wikiDir, opts.readFile);
      if (read.kind !== "ok") throw new Error(read.kind === "none" ? `there is no ${EARLIER_PREVIEW_FILE}` : read.reason);
      additions = previewAdditions(list, map, read.preview);
      return withPreview(list, map, additions);
    },
    finish: async () => {
      try {
        await unlink(path.join(opts.wikiDir, EARLIER_PREVIEW_FILE));
      } catch (err) {
        left = errMsg(err);
        log.warn("Earlier work for {root}: the preview was not deleted: {error}", { root: opts.wikiDir, error: left });
      }
    },
  });
  return { wrote, ...(additions ? { additions } : {}), ...(left !== undefined ? { left } : {}) };
}

/**
 * Change `.theme-stories.json`. `change` gets the file as it is inside the
 * lock. One that is there and does not read as stories refuses the write, and
 * so does a missing one when the caller has seen it (`mustExist`): a new file
 * would hold tonight's story and none of the others. No change writes nothing,
 * but the commit still runs: a stopped run left its file uncommitted, and the
 * next night takes it along. A wiki with no story gets no file.
 */
export async function writeThemeStoriesFile(
  opts: WikiFileWriteOptions & { change: (file: ThemeStories) => ThemeStories; mustExist?: boolean },
): Promise<WorkMapWriteOutcome> {
  return underWriteLock(opts, THEME_STORIES_FILE, async () => {
    const abs = path.join(opts.wikiDir, THEME_STORIES_FILE);
    const current = await (opts.readFile ?? readFileState)(abs);
    if (current.kind === "error") throw new Error("the stored stories could not be read");
    if (current.kind === "missing" && opts.mustExist) throw new Error("the stored stories are gone");
    const stored = current.kind === "text" ? parseThemeStories(current.text) : emptyThemeStories();
    if (!stored) throw new Error("the stored stories do not parse");
    const next = opts.change(stored);
    // Compared as stories, not as text: a file laid out in another way has not changed.
    if (JSON.stringify(next) === JSON.stringify(stored)) {
      return { outcome: { outcome: "noop" }, commit: current.kind === "text" ? [THEME_STORIES_FILE] : [], commitUnchanged: true };
    }
    await (opts.writeFile ?? atomicWrite)(abs, `${JSON.stringify(next, null, 1)}\n`);
    return { outcome: { outcome: "written" }, commit: [THEME_STORIES_FILE] };
  });
}

/**
 * Change `.page-map.json`. `change` gets the map as it is inside the lock, or
 * null when there is none, and throws to refuse. One that is there and does not
 * read refuses the write: the drawing has no other source than git. So does a
 * new map that would not read: every later night would stop at it. No change
 * writes nothing, but the commit still runs, as for the stories. `proceed` is
 * asked once more right before the rename: a run that was given up may wake here.
 */
export async function writePageMapFile(opts: WikiFileWriteOptions & { change: (map: PageMap | null) => PageMap }): Promise<WorkMapWriteOutcome> {
  return underWriteLock(opts, PAGE_MAP_FILE, async () => {
    const abs = path.join(opts.wikiDir, PAGE_MAP_FILE);
    const current = await (opts.readFile ?? readFileState)(abs);
    if (current.kind === "error") throw new Error("the stored map could not be read");
    const stored = current.kind === "text" ? parsePageMap(current.text) : null;
    if (current.kind === "text" && !stored) throw new Error("the stored map does not parse");
    const bytes = serializePageMap(opts.change(stored));
    if (!parsePageMap(bytes)) throw new Error("the new map would not be read again");
    if (stored && bytes === serializePageMap(stored)) return { outcome: { outcome: "noop" }, commit: [PAGE_MAP_FILE], commitUnchanged: true };
    await (opts.writeFile ? opts.writeFile(abs, bytes) : atomicWrite(abs, bytes, opts.proceed));
    return { outcome: { outcome: "written" }, commit: [PAGE_MAP_FILE] };
  });
}

export type EffortsWriteOutcome = WorkMapWriteOutcome | { outcome: "removed" };

/**
 * Write `.efforts.json` from the map and the earlier list as they are on disk
 * inside the lock, with `pages` (the listing) for the days; `worked` says the
 * listing carries worked times. Only a work map whose list has the mark gets
 * the file: with no map, another kind of map or a list with no mark, a file
 * that is there is removed. A map or a list that cannot be read leaves the
 * file as it is. Unchanged bytes are not written again. Nothing is committed:
 * the file is derived, and both wikis' `.gitignore` name it. Never throws; a
 * failure is logged and the next write puts it right.
 */
export async function writeEffortsFile(
  opts: Omit<WikiFileWriteOptions, "commitMessage" | "commit" | "isIgnored"> & { pages: readonly EffortsListingPage[]; worked: boolean },
): Promise<EffortsWriteOutcome> {
  let removed = false;
  const read = opts.readFile ?? readFileState;
  const abs = path.join(opts.wikiDir, EFFORTS_FILE);
  const lockOpts: WikiFileWriteOptions = { ...opts, commitMessage: "", commit: null };
  const out = await underWriteLock(lockOpts, EFFORTS_FILE, async () => {
    const current = await read(abs);
    const remove = async (): Promise<Section> => {
      if (current.kind === "missing") return { outcome: { outcome: "noop" }, commit: [] };
      await unlink(abs);
      removed = true;
      return { outcome: { outcome: "written" }, commit: [] };
    };
    const mapRead = await read(path.join(opts.wikiDir, WORK_MAP_FILE));
    if (mapRead.kind === "error") throw new Error(`${WORK_MAP_FILE} could not be read (${mapRead.reason})`);
    if (mapRead.kind === "missing") return remove();
    const stored = readMapFile(mapRead.text);
    if (!stored) throw new Error(`${WORK_MAP_FILE} does not parse`);
    if (stored.kind !== "work") return remove();
    const list = await storedEarlier(lockOpts);
    if (!list.list.placed) return remove();
    const previous = current.kind === "text" ? parseEffortsFile(current.text) : null;
    const bytes = serializeEffortsFile(buildEffortsFile(stored.map, list.list, opts.pages, { worked: opts.worked, previous }));
    if (current.kind === "text" && current.text === bytes) return { outcome: { outcome: "noop" }, commit: [] };
    await (opts.writeFile ?? atomicWrite)(abs, bytes);
    return { outcome: { outcome: "written" }, commit: [] };
  });
  if (out.outcome === "forbidden" || out.outcome === "locked" || out.outcome === "error") {
    log.warn("The effort file of {root} was not written: {reason}", { root: opts.wikiDir, reason: out.reason });
  }
  return removed && out.outcome === "written" ? { outcome: "removed" } : out;
}
