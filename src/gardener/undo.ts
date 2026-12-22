/**
 * Take a page that was added with no click out of the wiki again: the page, the
 * links to it, its catalog line, and a log entry (plan
 * `muninn-gardener-auto-apply`, PR 2b). It edits forward, it is no `git revert`.
 *
 * The page goes only while its content is one muninn recorded
 * (`auto_meta.hashes`), and it goes after the links, so a run that stops half
 * way leaves something to check and a second run finishes the job.
 */
import { lstat, unlink } from "node:fs/promises";
import path from "node:path";
import type { AutoUndo, WikiProposal } from "../db/wiki-proposals.ts";
import { getLog } from "../logging.ts";
import { sha256, todayOslo } from "../utils/date-hash.ts";
import { committedPageWithHash, type CommitWikiResult } from "../wiki/commit.ts";
import { runWikiWriteExclusive } from "../wiki/queue.ts";
import { splitFrontmatter } from "../wiki/page-text.ts";
import { isReadonlyWikiRoot, isWikiReadonly, wikiReadonlyRootReason } from "../wiki/readonly.ts";
import { postCollectionUpdate } from "../wiki/reindex.ts";
import { normalizeRelPath } from "../wiki/rel-path.ts";
import { getWikiIndex, type WikiIndex } from "../wiki/store.ts";
import { extractWikilinks } from "../wiki/wikilinks.ts";
import { appendWikiLogEntry, draftTitle, reindexCollectionFor, type ApplyDeps } from "./apply.ts";
import { isPathConfined } from "./draft.ts";
import { linksTo, removeLinksTo } from "./unlink.ts";

const log = getLog("gardener", "undo");

/** How long a page can be undone after it was added. */
export const UNDO_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const LOG_FILE = "log.md";
const INDEX_FILE = "index.md";
/** Muninn commits a page just after it writes it: wait this long for that. */
const BUSY_TRIES = 6;
const BUSY_WAIT_MS = 1_000;
const REINDEX_RETRY_MS = 60_000;

export interface UndoDeps {
  apply: Pick<ApplyDeps, "wikiDir" | "now" | "readFile" | "writeFile" | "refreshIndex" | "commit" | "hasUncommittedChanges" | "reindexCollections">;
  getRow: (id: string) => Promise<WikiProposal | null>;
  saveUndo: (id: string, undo: AutoUndo) => Promise<boolean>;
  finishUndo: (id: string, finishedAt: number) => Promise<boolean>;
  addLinkedPageHash: (scope: string, relPath: string, before: string, after: string) => Promise<void>;
  removeFile?: (absPath: string) => Promise<void>;
  freshIndex?: () => Promise<WikiIndex | null>;
  reindex?: (collection: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

export type UndoOutcome =
  /** `pages` are the ones a link was taken out of. */
  | { outcome: "undone"; pages: string[]; commit?: CommitWikiResult }
  | { outcome: "already-undone" }
  | { outcome: "readonly" | "not-auto" | "too-old" | "gone" | "edited"; reason: string; commit?: CommitWikiResult }
  /** What undo would leave behind is not certain, so a person does it. */
  | { outcome: "by-hand"; reason: string; pages: string[] }
  /** Someone's uncommitted changes would go into undo's commit. */
  | { outcome: "busy"; reason: string; pages: string[] };

type Section =
  | Exclude<UndoOutcome, { outcome: "undone" }>
  | { outcome: "removed" | "kept"; target: string; pages: string[]; changed: string[] };

/** Why this row cannot be undone, before the wiki is read. Null when it can. */
export function undoRefusal(row: WikiProposal, now: number): Exclude<UndoOutcome, { outcome: "undone" }> | null {
  const auto = row.autoMeta;
  if (auto?.undo?.finishedAt) return { outcome: "already-undone" };
  if (!auto || row.status !== "applied") {
    return { outcome: "not-auto", reason: "Only a page that was added without a review can be undone" };
  }
  if (!auto.undo && now - auto.addedAt > UNDO_WINDOW_MS) {
    return { outcome: "too-old", reason: "The page was added more than 7 days ago" };
  }
  return null;
}

/**
 * Undo one row. Rejects when a read, a write or the database fails: what was
 * done stays recorded, and another call goes on from there.
 */
export async function undoAutoAdd(id: string, deps: UndoDeps): Promise<UndoOutcome> {
  const { wikiDir } = deps.apply;
  if (isWikiReadonly()) return { outcome: "readonly", reason: "This instance does not write to wikis" };
  if (isReadonlyWikiRoot(wikiDir)) return { outcome: "readonly", reason: wikiReadonlyRootReason(wikiDir) };

  const sleep = deps.sleep ?? ((ms) => Bun.sleep(ms));
  let result: Section;
  for (let i = 1; ; i++) {
    result = await runWikiWriteExclusive(wikiDir, () => undoInner(id, deps));
    if (result.outcome !== "busy" || i === BUSY_TRIES) break;
    // Outside the section: the commit it waits for can need the write queue.
    await sleep(BUSY_WAIT_MS);
  }
  if (!("changed" in result)) return result;

  const { target } = result;
  const removed = result.outcome === "removed";
  const commit = await deps.apply.commit?.(
    [...(removed ? [target] : []), LOG_FILE, ...result.changed],
    `[gardener] undo: ${target}`,
    removed ? [target] : [],
  );
  const collections = deps.apply.reindexCollections ?? [target, ...result.changed].map(reindexCollectionFor);
  for (const c of new Set(collections)) (deps.reindex ?? reindexWithRetry)(c);
  if (!removed) {
    return { outcome: "edited", reason: "The page was changed while undo ran, so it was kept. Links to it were already removed", ...(commit ? { commit } : {}) };
  }
  log.info("Undid {path}: links removed from {count} page(s)", { path: target, count: result.pages.length });
  return { outcome: "undone", pages: result.pages, ...(commit ? { commit } : {}) };
}

async function undoInner(id: string, deps: UndoDeps): Promise<Section> {
  const { wikiDir, now, readFile, writeFile } = deps.apply;
  const abs = (rel: string) => path.join(wikiDir, rel);

  // Read here, not by the caller: a click that waited sees what the first did.
  const row = await deps.getRow(id);
  if (!row) return { outcome: "gone", reason: "The proposal no longer exists" };
  const refusal = undoRefusal(row, now());
  if (refusal) return refusal;
  const auto = row.autoMeta!;
  const target = row.targetPath;
  // The path comes from the database and ends in a delete.
  if (!isPathConfined({ targetPath: target, wikiDir, domain: "ai", kind: row.kind, existingRelPath: target })) {
    return byHand("The saved path is not a page in this wiki");
  }

  /** The saved pages that still are what undo wrote. */
  const cleaned = async (undo?: AutoUndo): Promise<string[]> => {
    const same: string[] = [];
    for (const [rel, hash] of Object.entries(undo?.pages ?? {})) {
      const text = await readFile(abs(rel));
      if (text !== null && sha256(text) === hash) same.push(rel);
    }
    return same;
  };

  const page = await readFile(abs(target));
  const absent = page === null && (await isAbsent(abs(target)));
  if (page === null && !absent) throw new Error(`${target} could not be read`);
  if (absent && !auto.undo) return { outcome: "gone", reason: "The page has already been removed by hand" };
  if (page !== null && !auto.hashes.includes(sha256(page))) {
    return { outcome: "edited", reason: "The page has been changed since it was added. Remove it by hand" };
  }

  const plan = await planEdits(row, deps, page === null ? auto.undo : undefined);
  if (!Array.isArray(plan)) return plan;
  const edits = plan;
  const busy = await uncommitted(edits, deps);
  if (busy.length > 0) return busyOutcome(busy, await cleaned(auto.undo));

  const undo: AutoUndo = {
    logEntry: auto.undo?.logEntry ?? `## [${todayOslo(now())}] undo | ${draftTitle(row)}\n- via wiki-gardener, removed ${target}`,
    pages: { ...auto.undo?.pages, ...Object.fromEntries(edits.map((e) => [e.rel, sha256(e.after)])) },
  };
  if (!(await deps.saveUndo(id, undo))) return { outcome: "not-auto", reason: "The proposal changed while undo ran" };

  // All of them before the first write, and each again right before its own.
  const moved = async (e: Edit) => (await readFile(abs(e.rel))) !== e.before;
  for (const e of edits) if (await moved(e)) return busyOutcome([e.rel], await cleaned(undo));
  for (const e of edits) {
    if (await moved(e)) return busyOutcome([e.rel], await cleaned(undo));
    try {
      await deps.addLinkedPageHash(row.wikiName ?? row.botName, e.rel, sha256(e.before), sha256(e.after));
    } catch (err) {
      // That page then reads as edited, and its own undo refuses.
      log.warn("Page hash not updated for {relPath}: {error}", { relPath: e.rel, error: errMsg(err) });
    }
    await writeFile(abs(e.rel), e.after);
  }

  // What the commit takes: a page someone has edited since is left to them.
  const changed = await cleaned(undo);
  const pages = Object.keys(undo.pages).filter((p) => p !== INDEX_FILE);

  if (page !== null) {
    if ((await readFile(abs(target))) !== page) return { outcome: "kept", target, pages, changed };
    await (deps.removeFile ?? unlink)(abs(target));
  }

  try {
    // Whole lines: `X.md` starts `X.mdx`.
    if (!`${await readFile(abs(LOG_FILE))}\n`.includes(`${undo.logEntry}\n`)) {
      await appendWikiLogEntry(abs(LOG_FILE), undo.logEntry, deps.apply);
    }
  } catch (err) {
    log.warn("log.md update failed after removing {path}: {error}", { path: target, error: errMsg(err) });
  }
  try {
    await deps.apply.refreshIndex();
  } catch (err) {
    log.warn("Cache refresh failed: {error}", { error: errMsg(err) });
  }
  // Before the commit: the daily sweep picks up a forgotten change, nothing
  // picks up a forgotten row.
  if (!(await deps.finishUndo(id, now()))) return { outcome: "already-undone" };
  return { outcome: "removed", target, pages, changed };
}

interface Edit {
  rel: string;
  before: string;
  after: string;
}

/** For a sentence; the answer's `pages` has them all. */
const names = (pages: string[]) => (pages.length > 3 ? `${pages.slice(0, 3).join(", ")} and ${pages.length - 3} more` : pages.join(", "));

const byHand = (reason: string, pages: string[] = []) => ({ outcome: "by-hand" as const, reason: `${reason}. Remove it by hand`, pages });

/** Every page that links to the row's page, with its text before and after, or
 *  why undo cannot know that it found and cleaned every link. `gone` is the
 *  saved state when the page itself is no longer there: the index has no links
 *  to it then, so the saved pages are read by the page's own names. */
async function planEdits(row: WikiProposal, deps: UndoDeps, gone?: AutoUndo): Promise<Edit[] | ReturnType<typeof byHand>> {
  const target = row.targetPath;
  const index = await (deps.freshIndex ?? (() => getWikiIndex({ root: deps.apply.wikiDir, refresh: true })))();
  if (!index) throw new Error("the wiki could not be read");
  // Another page took the name, or the file is spelled differently on disk.
  if (!gone && index.resolveRelPath(target)?.relPath !== target) return byHand("The wiki does not list the page under its own path");
  // A page this one hides is not in the index, so its names are not known.
  if (index.shadowed?.some((p) => p.shadowedBy === target)) return byHand("The page hides another page with the same file name");
  // The apply links to the page by its title. That link must read as this page.
  const titleLinks = extractWikilinks(`[[${draftTitle(row)}]]`);
  if (!gone && (titleLinks.length !== 1 || index.resolve(titleLinks[0]!)?.relPath !== target)) {
    return byHand("A link with the page's title does not lead to it");
  }

  /** Names another page answers to once this one is gone. */
  const others = new Set(index.pages.flatMap((p) => (p.relPath === target ? [] : [p.name, p.title, ...p.aliases].map((n) => n.toLowerCase()))));
  const pathName = target.replace(/\.mdx?$/, "");
  const own = new Set(gone ? [pathName, path.basename(pathName), draftTitle(row)].map((n) => n.toLowerCase()) : []);
  let shared = false;
  const resolve = (name: string) => {
    const hit = index.resolve(name)?.relPath ?? (own.has(name.toLowerCase()) ? target : undefined);
    if (hit === target && others.has(name.toLowerCase())) shared = true;
    return hit;
  };
  const hidden = (index.shadowed ?? []).map((p) => p.relPath).filter((p) => /\.mdx?$/.test(p));
  const linking = (index.backlinks.get(normalizeRelPath(target)) ?? []).map((key) => index.resolveRelPath(key)?.relPath ?? key);
  const edits: Edit[] = [];
  const sharedOn: string[] = [];
  const leftOn: string[] = [];
  const damagedOn: string[] = [];
  for (const rel of new Set([INDEX_FILE, ...linking, ...hidden, ...Object.keys(gone?.pages ?? {})])) {
    if (rel === target || rel === LOG_FILE) continue;
    const before = await deps.apply.readFile(path.join(deps.apply.wikiDir, rel));
    if (before === null) {
      if (await isAbsent(path.join(deps.apply.wikiDir, rel))) continue; // no index.md, or a saved page since removed
      throw new Error(`${rel} could not be read`);
    }
    shared = false;
    const after = removeLinksTo(before, { relPath: rel, target, resolve });
    if (shared) sharedOn.push(rel);
    if (linksTo(after, { relPath: rel, target, resolve })) leftOn.push(rel);
    if (after === before) continue;
    if (wouldDamage(before, after)) damagedOn.push(rel);
    edits.push({ rel, before, after });
  }
  if (sharedOn.length > 0) return byHand(`Links in ${names(sharedOn)} would lead to another page with the same name`, sharedOn);
  if (leftOn.length > 0) return byHand(`A link in ${names(leftOn)} could not be removed`, leftOn);
  if (damagedOn.length > 0) return byHand(`Taking the link out would damage ${names(damagedOn)}`, damagedOn);
  return edits;
}

/** Bytes that are not UTF-8 are read as U+FFFD and would be written back so.
 *  Frontmatter that `Bun.YAML` could read must stay readable to it; what that
 *  parser gets wrong passes. */
function wouldDamage(before: string, after: string): boolean {
  const readable = (text: string) => {
    try {
      Bun.YAML.parse(splitFrontmatter(text).frontmatter ?? "");
      return true;
    } catch {
      return false;
    }
  };
  return before.includes("\uFFFD") || (readable(before) && !readable(after));
}

/**
 * The pages whose uncommitted changes are someone else's. `index.md` is exempt:
 * every apply commits it whole. So is a page whose text without the link is what
 * is committed: its only change is the line muninn added.
 */
async function uncommitted(edits: Edit[], deps: UndoDeps): Promise<string[]> {
  const checked = await Promise.all(
    edits.map(async ({ rel, after }) => {
      if (rel === INDEX_FILE) return null;
      const dirty = (await deps.apply.hasUncommittedChanges?.(rel)) ?? null;
      if (dirty === false) return null;
      return (await committedPageWithHash(deps.apply.wikiDir, rel, sha256(after), 0)) === null ? rel : null;
    }),
  );
  return checked.filter((r): r is string => r !== null);
}

/** `done` are the pages undo has already taken a link out of. */
function busyOutcome(pages: string[], done: string[]): Section {
  const half = done.length === 0 ? "" : `. The links are already removed from ${names(done)}`;
  return { outcome: "busy", pages, reason: `Uncommitted changes in ${names(pages)}${half}. Commit them and try again` };
}

async function isAbsent(absPath: string): Promise<boolean> {
  try {
    await lstat(absPath);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "ENOENT";
  }
}

/** Best effort. One retry when an update already runs: it may have read the
 *  page before it was removed. */
function reindexWithRetry(collection: string, retry = true): void {
  const url = process.env.KNOWLEDGE_API_URL ?? "http://localhost:8321";
  void postCollectionUpdate(url, collection).then((r) => {
    if (r.kind === "error") log.warn("Reindex failed for {collection}: {error}", { collection, error: r.error });
    if (r.kind === "conflict" && retry) setTimeout(() => reindexWithRetry(collection, false), REINDEX_RETRY_MS).unref();
  });
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
