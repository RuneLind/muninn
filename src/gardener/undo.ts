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
import { runWikiWriteExclusive, runWikiWriteLocked } from "../wiki/queue.ts";
import { splitFrontmatter } from "../wiki/page-text.ts";
import { isReadonlyWikiRoot, isWikiReadonly, wikiReadonlyRootReason } from "../wiki/readonly.ts";
import { postCollectionUpdate } from "../wiki/reindex.ts";
import { normalizeRelPath } from "../wiki/rel-path.ts";
import { getWikiIndex, type WikiIndex } from "../wiki/store.ts";
import { appendWikiLogEntry, draftTitle, reindexCollectionFor, type ApplyDeps } from "./apply.ts";
import { isPathConfined } from "./draft.ts";
import { linksTo, removeLinksTo } from "./unlink.ts";

const log = getLog("gardener", "undo");

/** How long a page can be undone after it was added. */
export const UNDO_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export const LOG_FILE = "log.md";
export const INDEX_FILE = "index.md";
/** Muninn commits a page just after it writes it: wait this long for that. */
const BUSY_TRIES = 6;
const BUSY_WAIT_MS = 1_000;
const REINDEX_RETRY_MS = 60_000;
/** Ends a refusal's reason once the undo's state is saved. */
const BEGUN = ". An undo has already begun, so some links to the page may be gone";

export interface UndoDeps {
  apply: Pick<ApplyDeps, "wikiDir" | "now" | "readFile" | "writeFile" | "refreshIndex" | "commit" | "hasUncommittedChanges" | "gitBlock" | "reindexCollections">;
  getRow: (id: string) => Promise<WikiProposal | null>;
  saveUndo: (id: string, undo: AutoUndo) => Promise<boolean>;
  finishUndo: (id: string, finishedAt: number) => Promise<boolean>;
  addLinkedPageHash: (scope: string, relPath: string, before: string, after: string) => Promise<unknown>;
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
  /** Someone's uncommitted changes would go into undo's commit. `git`: none, but
   *  the wiki's git waits for a person, and no wait of ours ends that. */
  | { outcome: "busy"; reason: string; pages: string[]; git?: true };

type Section =
  | Exclude<UndoOutcome, { outcome: "undone" }>
  | { outcome: "removed" | "kept"; target: string; pages: string[]; changed: string[] };

type Refusal = Exclude<UndoOutcome, { outcome: "undone" | "busy" }>;
/** `busy` with `git: true`. */
type GitBusy = Extract<UndoOutcome, { outcome: "busy" }>;

/** Why this row cannot be undone, before the wiki is read. Null when it can. */
export function undoRefusal(row: WikiProposal, now: number): Refusal | null {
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
    result = await runWikiWriteLocked(wikiDir, "gardener-undo", () => undoInner(id, deps));
    if (result.outcome !== "busy" || result.git || i === BUSY_TRIES) break;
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
    return { outcome: "edited", reason: `The page was changed while undo ran, so it was kept${BEGUN}`, ...(commit ? { commit } : {}) };
  }
  log.info("Undid {path}: links removed from {count} page(s)", { path: target, count: result.pages.length });
  return { outcome: "undone", pages: result.pages, ...(commit ? { commit } : {}) };
}

export type UndoPreview =
  /** `pages` are the ones a link would be taken out of; `index` says it of `index.md`.
   *  `exists`: the page itself is still there. */
  { outcome: "ready"; pages: string[]; index: boolean; exists: boolean } | Refusal | GitBusy;

/** What undo would do now, for the confirm step. Writes nothing, and leaves
 *  uncommitted changes to undo itself, which waits for muninn's own commit. */
export async function previewUndo(row: WikiProposal, deps: Pick<UndoDeps, "apply" | "freshIndex">): Promise<UndoPreview> {
  const { wikiDir } = deps.apply;
  if (isWikiReadonly()) return { outcome: "readonly", reason: "This instance does not write to wikis" };
  if (isReadonlyWikiRoot(wikiDir)) return { outcome: "readonly", reason: wikiReadonlyRootReason(wikiDir) };
  // A «yes» can be the sync loop's own rebase, which holds the write queue: ask again there.
  const ask = deps.apply.gitBlock;
  const gitBlock = async () => ((await ask?.()) ? runWikiWriteExclusive(wikiDir, ask!) : null);
  const looked = await lookAt(row, { ...deps, apply: { ...deps.apply, gitBlock } });
  if (!("edits" in looked)) return looked;
  const edited = looked.edits.map((e) => e.rel);
  return { outcome: "ready", pages: edited.filter((p) => p !== INDEX_FILE), index: edited.includes(INDEX_FILE), exists: looked.page !== null };
}

/** Every check that writes nothing: the row, git, the page and the links to it.
 *  `pageRead` runs once the page is known to be there, before the refusals
 *  that come from its text or its links. */
async function lookAt(
  row: WikiProposal,
  deps: Pick<UndoDeps, "apply" | "freshIndex">,
  pageRead?: () => Promise<void>,
): Promise<{ page: string | null; edits: Edit[] } | Refusal | GitBusy> {
  const { wikiDir, now, readFile } = deps.apply;
  const abs = (rel: string) => path.join(wikiDir, rel);
  const refusal = undoRefusal(row, now());
  if (refusal) return refusal;
  const auto = row.autoMeta!;
  const target = row.targetPath;
  // The path comes from the database and ends in a delete.
  if (!isPathConfined({ targetPath: target, wikiDir, domain: "ai", kind: row.kind, existingRelPath: target })) {
    return byHand("The saved path is not a page in this wiki");
  }

  const refuse = <R extends { reason: string }>(r: R): R => (auto.undo ? { ...r, reason: r.reason + BEGUN } : r);

  // Before the page is read: a paused rebase has perhaps not put it back yet.
  const gitBlock = await deps.apply.gitBlock?.();
  if (gitBlock) return refuse({ outcome: "busy" as const, reason: gitBlock, pages: [], git: true as const });

  const page = await readFile(abs(target));
  const absent = page === null && (await isAbsent(abs(target)));
  if (page !== null) await pageRead?.();
  if (page === null && !absent) throw new Error(`${target} could not be read`);
  if (absent && !auto.undo?.removing) return refuse({ outcome: "gone" as const, reason: "The page has already been removed by hand" });
  if (page !== null && !auto.hashes.includes(sha256(page))) {
    return refuse({ outcome: "edited" as const, reason: "The page has been changed since it was added. Remove it by hand" });
  }

  // With the page gone the links went before it: the log entry and the row are left.
  const plan = page === null ? [] : await planEdits(row, deps);
  return Array.isArray(plan) ? { page, edits: plan } : refuse(plan);
}

async function undoInner(id: string, deps: UndoDeps): Promise<Section> {
  const { wikiDir, now, readFile, writeFile } = deps.apply;
  const abs = (rel: string) => path.join(wikiDir, rel);

  // Read here, not by the caller: a click that waited sees what the first did.
  const row = await deps.getRow(id);
  if (!row) return { outcome: "gone", reason: "The proposal no longer exists" };
  const looked = await lookAt(row, deps, async () => {
    const undo = row.autoMeta?.undo;
    if (undo?.removing) await deps.saveUndo(id, { ...undo, removing: undefined });
  });
  if (!("edits" in looked)) return looked;
  const { page, edits } = looked;
  const auto = row.autoMeta!;
  const target = row.targetPath;

  let begun = auto.undo !== undefined;
  const refuse = (r: Extract<Section, { reason: string }>): Section => (begun ? { ...r, reason: r.reason + BEGUN } : r);
  const busy = await uncommitted(edits, deps);
  if (busy.length > 0) return refuse(busyOutcome(busy));

  const logEntry = auto.undo?.logEntry ?? `## [${todayOslo(now())}] undo | ${draftTitle(row)}\n- via wiki-gardener, removed ${target}`;
  // Whole lines: `X.md` starts `X.mdx`.
  const logEntries = async () => `${await readFile(abs(LOG_FILE))}\n`.split(`${logEntry}\n`).length - 1;
  const undo: AutoUndo = {
    logEntry,
    logEntriesBefore: auto.undo?.logEntriesBefore ?? (await logEntries()),
    ...(page === null ? { removing: true } : {}),
    pages: { ...auto.undo?.pages, ...Object.fromEntries(edits.map((e) => [e.rel, sha256(e.after)])) },
  };
  if (!(await deps.saveUndo(id, undo))) return { outcome: "not-auto", reason: "The proposal changed while undo ran" };
  begun = true;

  // All of them before the first write, and each again right before its own.
  const moved = async (e: Edit) => (await readFile(abs(e.rel))) !== e.before;
  for (const e of edits) if (await moved(e)) return refuse(busyOutcome([e.rel]));
  for (const e of edits) {
    if (await moved(e)) return refuse(busyOutcome([e.rel]));
    try {
      await deps.addLinkedPageHash(row.wikiName ?? row.botName, e.rel, sha256(e.before), sha256(e.after));
    } catch (err) {
      // That page then reads as edited, and its own undo refuses.
      log.warn("Page hash not updated for {relPath}: {error}", { relPath: e.rel, error: errMsg(err) });
    }
    await writeFile(abs(e.rel), e.after);
  }

  // What the commit takes: a page someone has edited since is left to them.
  const changed: string[] = [];
  for (const [rel, hash] of Object.entries(undo.pages)) {
    const text = await readFile(abs(rel));
    if (text !== null && sha256(text) === hash) changed.push(rel);
  }
  const pages = Object.keys(undo.pages).filter((p) => p !== INDEX_FILE);

  if (page !== null) {
    // Tells a page undo removed from one a person did. Before the last look at it.
    if (!(await deps.saveUndo(id, { ...undo, removing: true }))) throw new Error("the proposal changed while undo ran");
    if ((await readFile(abs(target))) !== page) {
      await deps.saveUndo(id, undo);
      return { outcome: "kept", target, pages, changed };
    }
    await (deps.removeFile ?? unlink)(abs(target));
  }

  try {
    if ((await logEntries()) <= undo.logEntriesBefore) await appendWikiLogEntry(abs(LOG_FILE), logEntry, deps.apply);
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

/** Does undo take a link with this title out whole? Auto-add asks before it adds. */
export function titleLinkGoes(title: string, target: string, resolve: (name: string) => string | undefined): boolean {
  return removeLinksTo(`[[${title}]]`, { relPath: INDEX_FILE, target, resolve }) === `**${title}**`;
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
 *  why undo cannot know that it found and cleaned every link. */
async function planEdits(row: WikiProposal, deps: Pick<UndoDeps, "apply" | "freshIndex">): Promise<Edit[] | ReturnType<typeof byHand>> {
  const target = row.targetPath;
  const index = await (deps.freshIndex ?? (() => getWikiIndex({ root: deps.apply.wikiDir, refresh: true })))();
  if (!index) throw new Error("the wiki could not be read");
  // A page this one hides is not in the index, so its names are not known.
  if (index.shadowed?.some((p) => p.shadowedBy === target)) return byHand("The page hides another page with the same file name");
  // The disk spells the path differently, or a page whose path differs only in
  // case comes first in the index. One that comes after is not seen.
  if (index.resolveRelPath(target)?.relPath !== target) return byHand("The wiki does not list the page under its own path");
  // The apply links to the page by its title, so that link must be one undo takes
  // out whole. Not when another page has the name, or the title holds `]` or `#`.
  if (!titleLinkGoes(draftTitle(row), target, (name) => index.resolve(name)?.relPath)) {
    return byHand("A link with the page's title does not lead to it");
  }

  /** Names another page answers to once this one is gone. */
  const others = new Set(index.pages.flatMap((p) => (p.relPath === target ? [] : [p.name, p.title, ...p.aliases].map((n) => n.toLowerCase()))));
  let shared = false;
  const resolve = (name: string) => {
    const hit = index.resolve(name)?.relPath;
    if (hit === target && others.has(name.toLowerCase())) shared = true;
    return hit;
  };
  const hidden = (index.shadowed ?? []).map((p) => p.relPath).filter((p) => /\.mdx?$/.test(p));
  const linking = (index.backlinks.get(normalizeRelPath(target)) ?? []).map((key) => index.resolveRelPath(key)?.relPath ?? key);
  const edits: Edit[] = [];
  const sharedOn: string[] = [];
  const leftOn: string[] = [];
  const damagedOn: string[] = [];
  for (const rel of new Set([INDEX_FILE, ...linking, ...hidden])) {
    if (rel === target || rel === LOG_FILE) continue;
    const before = await deps.apply.readFile(path.join(deps.apply.wikiDir, rel));
    if (before === null) {
      if (await isAbsent(path.join(deps.apply.wikiDir, rel))) continue; // a wiki need not have an index.md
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

const busyOutcome = (pages: string[]) => ({ outcome: "busy" as const, pages, reason: `Uncommitted changes in ${names(pages)}. Commit them and try again` });

export async function isAbsent(absPath: string): Promise<boolean> {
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
