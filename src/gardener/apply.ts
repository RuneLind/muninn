/**
 * Apply stage — muninn's FIRST write path into the knowledge wiki.
 *
 * On approve, the review gate calls `applyWikiProposal` with the bot's `wikiDir`
 * and injected filesystem/index/reindex seams (real ones in the route, fakes in
 * tests). It re-checks path confinement (defense in depth), verifies the target
 * hasn't drifted since drafting, writes the draft, inserts a reverse-chron
 * `log.md` entry, refreshes the read cache, and fire-and-forgets a huginn
 * reindex.
 *
 * Two safety properties beyond the happy path:
 *  - **Re-run safe**: if the target already contains exactly the draft, the
 *    apply short-circuits to `applied` — so a crash between the file write and
 *    the terminal status CAS is recovered by re-approving the stuck `approved`
 *    row, and a double-click is harmless.
 *  - **Serialized per wiki root**: applies against the same `wikiDir` run one at
 *    a time, so two create proposals racing to the same targetPath resolve
 *    deterministically — one applies, the other sees the file and goes stale.
 *    (The DB unique index is on topic_key, not target_path.) Since 2026-07-30
 *    that serialization is the SHARED wiki-write queue (`src/wiki/queue.ts`), the
 *    same chain `writeWikiPage` holds — see `applyWikiProposal` below.
 *
 * Filesystem writes are the point — but nothing here touches the DB. The route
 * owns the status CAS (approved → applied | stale | error) based on the returned
 * outcome, keeping this stage unit-testable with temp dirs alone.
 */

import path from "node:path";
import { lstat } from "node:fs/promises";
import type { WikiProposal } from "../db/wiki-proposals.ts";
import type { WikiIndex } from "../wiki/store.ts";
import { containDraftBodyLinks, isPathConfined, stripOwnedAliases } from "./draft.ts";
import { buildIndexEntry, buildSeeAlsoEdit, insertIndexLine, selectWirablePages } from "./wire.ts";
import { parseFrontmatter, wikiPageStem } from "../wiki/store.ts";
import { findStemTwin, stemCollisionMessage } from "./source-drafter.ts";
import { stripFrontmatter } from "../wiki/render.ts";
import { runWikiWriteExclusive, runWikiWriteLocked } from "../wiki/queue.ts";
import { committedPage, type CommitWikiResult } from "../wiki/commit.ts";
import {
  isReadonlyWikiRoot,
  isWikiReadonly,
  WIKI_READONLY_REASON,
  wikiReadonlyRootReason,
} from "../wiki/readonly.ts";
import { sha256, todayOslo } from "../utils/date-hash.ts";
import { lintFindingPathOf, lintSeederOf } from "./lint-markers.ts";
import { applyStaleEdits } from "../wiki/stale-fix.ts";
import { getLog } from "../logging.ts";

const log = getLog("gardener", "apply");

export type ApplyOutcome =
  /** `noop` marks the re-run branch (step 2a): the target already WAS the draft,
   *  so nothing was written this time. The single-row route reports it as
   *  applied, which it is; a GROUP route reports it separately, because "3 pages
   *  written" and "3 pages that already said that" are different answers to a
   *  reviewer who is about to look at a diff. */
  | { outcome: "applied"; writtenPath: string; noop?: true }
  | { outcome: "stale"; reason: string }
  /**
   * This instance is wiki-readonly (`MUNINN_WIKI_READONLY=1`). A REFUSAL, not a
   * failure — the route answers 403 and leaves the proposal's status alone, so
   * the write-owning instance can still approve it later.
   */
  | { outcome: "forbidden"; reason: string }
  /**
   * A stem collision the in-queue re-check caught (see step 2c). A REFUSAL on
   * policy, like `forbidden` — nothing was written, and the remedy (rename one of
   * the two pages, then approve) belongs to the reviewer.
   *
   * **This variant is why the guard's original "no new `ApplyOutcome`" constraint
   * no longer binds.** That constraint was written for the pre-CAS guard,
   * where the row is still a `draft` and refusing costs nothing; its stated
   * rationale was that a refusal reaching the apply stage arrives with the row
   * already `approved`, and any new variant would strand it in `approved` with no
   * verb behind it — the gate renders Approve/Reject on `draft` and nothing else.
   * The route now answers this variant by CAS-ing the row back to `draft`
   * (`revertWikiProposalToDraft`), which removes the stranding that was the whole
   * objection. Mapping it to `error` instead — what this did in its first cut —
   * lands the row terminal on a policy answer: no verb, no remedy, a draft burned
   * because two people clicked Approve at the same moment.
   *
   * `git: true`: no twin. The wiki's git waits for a person ({@link
   * ApplyDeps.gitBlock}), and the row takes the same way back to `draft`.
   */
  | { outcome: "collision"; reason: string; git?: true }
  | { outcome: "error"; reason: string };

export interface ApplyDeps {
  /** Absolute wiki root (the bot's `wikiDir`) — the path-confinement anchor. */
  wikiDir: string;
  now: () => number;
  /** Read a file's text, or null when it doesn't exist / is unreadable. */
  readFile: (absPath: string) => Promise<string | null>;
  writeFile: (absPath: string, content: string) => Promise<void>;
  /** Index over `wikiDir` — the update-mode oracle for "is this a real page". */
  getWikiIndex: () => Promise<WikiIndex | null>;
  /** Refresh the wiki-store TTL cache for this root (getWikiIndex refresh). */
  refreshIndex: () => Promise<void>;
  /** Best-effort huginn reindex for a collection; must never throw. */
  reindex: (collection: string) => Promise<void>;
  /**
   * Explicit huginn collections to reindex after the write, overriding the
   * default `reindexCollectionFor` mapping (life/** → wiki-life, else wiki, which
   * is hardcoded to jarvis's collections). Set for wiki-keyed (standalone-wiki)
   * applies — the consolidation gardener passes the wiki registry entry's
   * `collections` (e.g. `["mimir"]`). Absent ⇒ the legacy per-path mapping, so
   * bot-wiki applies are byte-identical. Empty array ⇒ no reindex.
   */
  reindexCollections?: string[];
  /** Refuse a page that is not on disk. Set by auto-add when it finishes a
   *  half-done row, never for a person's Approve. */
  onlyIfPageExists?: boolean;
  /**
   * Commit the just-written wiki files into their git repo (the page + log.md +
   * wired index/backlinks). Optional — absent in tests that don't exercise the
   * commit seam. Wired to `commitWikiChange` at the route; never throws. A
   * `void` result (a test fake) means "not reported" and reaches no caller.
   */
  commit?: (paths: string[], message: string, deletions?: string[]) => Promise<CommitWikiResult | void>;
  /**
   * Per-wiki cataloging policy — which page kinds get an index.md catalog line
   * (`buildIndexEntry`). Absent ⇒ the default `["concept"]` (today's behavior).
   * jarvis opts sources in via `wikiAutoCommit.catalogKinds` (`["concept",
   * "source"]`); entities are never cataloged regardless.
   */
  catalogKinds?: string[];
  /**
   * Is this instance forbidden from writing wiki page content? Injectable for
   * tests; defaults to the shared `isWikiReadonly` (`MUNINN_WIKI_READONLY`), so
   * the guard is fail-closed for every caller including ones added later.
   */
  isReadonly?: () => boolean;
  /**
   * Is THIS WIKI ROOT registered read-only (`WIKI_READONLY_ROOTS`)? The
   * per-wiki mechanism beside the instance flag; same fail-closed injection
   * rule. Reached via `POST /api/wiki/proposals/:id/approve`, which resolves its
   * target against the FULL registry, so the picker exclusion is not a guard.
   */
  isReadonlyRoot?: (root: string) => boolean;
  /**
   * Does the page have uncommitted changes? Read in two places. For a
   * `stale-check` row, inside the write section: its fix commit is not a page
   * change, so a dirty page is refused (`collision`, back to draft) rather than
   * having a hand edit committed under it. And before a group verb's write
   * section (`uncommittedDraftPages`), to find the pages an earlier pass wrote
   * and never committed. Absent ⇒ no check (tests without git).
   */
  hasUncommittedChanges?: (relPath: string) => Promise<boolean | null>;
  /** Why the wiki's git repository takes no commit now (`wikiGitBlock`), or null.
   *  Asked inside the write section, before anything is written. */
  gitBlock?: () => Promise<string | null>;
  /** Has git ever held this text of the page (`pageTextInGit`)? Tells a group row
   *  whose page was written from one no Accept touched. Absent ⇒ no. */
  inGit?: (relPath: string, text: string) => Promise<boolean>;
  /** Where the apply records what muninn wrote, for pages added with no click. */
  pageHashes?: PageHashes;
}

/** Both are called BEFORE the write they describe (`src/db/wiki-proposals.ts`). */
export interface PageHashes {
  /** The row's own page. False or a throw means the page must not be written. */
  own: (hash: string) => Promise<boolean>;
  /** Another page the wire stage links from. */
  linked: (relPath: string, before: string, after: string) => Promise<boolean>;
}

/**
 * The commit message for a proposal apply: `[<writer>] <verb>: <page>`. Gardener
 * concept/entity applies are `[gardener] apply: …`; auto-drafted source pages are
 * `[source-drafter] draft: …`; consolidation-gardener synthesis pages are
 * `[consolidation] apply: …`.
 */
/**
 * Why an update-mode row can no longer apply, or null when the page on disk is
 * still the one it was drafted against. The apply step refuses on it, and the
 * gate's listing flags the row with it, so a reviewer sees the refusal before
 * clicking. A row with no base hash proves nothing and counts as drift.
 */
export function updateBaseDrift(baseHash: string | null | undefined, current: string | null): string | null {
  if (current === null) return "target file no longer exists";
  if (!baseHash || sha256(current) !== baseHash) return "target file changed since drafting";
  return null;
}

/**
 * The gate listing's drift flag for an update row: the reason the apply's CAS
 * (step 2b) would refuse it, else null. It runs the apply's own containment
 * (`containForWrite`) and disk check (`judgeAgainstDisk`), so the two agree: a
 * page equal to the CONTAINED draft is a no-op in both, and a page equal only
 * to the raw draft (a body link whose target was deleted since drafting) is
 * drift in both. `index` is the listing's index; null skips containment, as
 * the apply does.
 */
export function listingDrift(row: WikiProposal, current: string | null, index: WikiIndex | null): string | null {
  const judged = judgeAgainstDisk(row, containForWrite(row, index).finalContent, current);
  return judged.step === "refuse" ? judged.outcome.reason : null;
}

/** A MECHANICAL kind: the draft is the page's own bytes with an edit applied
 *  (a lint fix, a Stale check fix), never model output to contain. */
export const isMechanicalKind = (kind: WikiProposal["kind"]) => kind === "lint" || kind === "stale-check";

export function commitMessageFor(proposal: WikiProposal): string {
  if (proposal.kind === "synthesis") return `[consolidation] apply: ${proposal.targetPath}`;
  if (proposal.kind === "lint") return `[lint] fix: ${proposal.targetPath}`;
  if (proposal.kind === "stale-check") return `[stale-check] fix: ${proposal.targetPath}`;
  const writer = proposal.kind === "source" ? "source-drafter" : "gardener";
  if (proposal.autoMeta) return `[${writer}] add without review: ${proposal.targetPath}`;
  const verb = proposal.kind === "source" ? "draft" : "apply";
  return `[${writer}] ${verb}: ${proposal.targetPath}`;
}

/** The commit message for a GROUP apply: one commit over every page the group
 *  touched, since the whole point of a group is that its rows land together.
 *
 *  `pages` is the number of PAGES in the commit — the staged path set minus the
 *  wiki-global `log.md` — never the number of rows the apply REACHED: a group
 *  that stopped at its second row staged one page and said "3 pages". */
export function groupCommitMessageFor(groupKey: string, pages: number, kind: WikiProposal["kind"] = "lint"): string {
  const tag = kind === "stale-check" ? "stale-check" : "lint";
  return `[${tag}] fix: ${pages} page${pages === 1 ? "" : "s"} (${groupKey})`;
}

/** The wiki-global log file every apply appends to. Named once, because the
 *  group commit's page count is "the staged paths that are not this". */
const WIKI_LOG_FILE = "log.md";

/** The `via <writer>` attribution in the apply-time log.md entry, keyed by kind:
 *  consolidation `synthesis` applies say `via consolidation-gardener`; every other
 *  kind keeps the historical `via wiki-gardener`. */
export function logWriterFor(proposal: WikiProposal): string {
  if (proposal.kind === "synthesis") return "consolidation-gardener";
  // A lint row names the SEEDER that proposed it — the weekly `wiki-linter`
  // watcher, or the gate's own `Propose fixes` button — because the two are the
  // reader's only way to tell an unattended proposal from one they asked for.
  if (proposal.kind === "lint") return lintSeederOf(proposal.lintMeta);
  // A Stale check row is sent by a reader from the STALE tab, never seeded.
  if (proposal.kind === "stale-check") return "stale-check";
  return "wiki-gardener";
}

/**
 * Commit the page + log.md + every wire-stage-modified file as ONE commit. The
 * page and log.md are NOT in the wire-stage set, so committing only the wire
 * result would leave the tree dirty. Deduped. No-op when no commit seam is wired.
 * The helper is non-throwing; the try/catch is belt-and-suspenders.
 */
async function commitApply(
  proposal: WikiProposal,
  deps: ApplyDeps,
  modified: Set<string>,
): Promise<CommitWikiResult | undefined> {
  return runCommit(deps, commitPaths(proposal, modified), commitMessageFor(proposal), proposal.targetPath);
}

/** Run the commit seam and return what it reported: undefined when no commit
 *  was attempted or the seam reports nothing, `error` when it threw. */
async function runCommit(deps: ApplyDeps, paths: readonly string[], message: string, what: string): Promise<CommitWikiResult | undefined> {
  if (!deps.commit || paths.length === 0) return undefined;
  try {
    return (await deps.commit([...paths], message)) ?? undefined;
  } catch (err) {
    log.warn("Wiki-gardener: commit failed for {what}: {error}", { what, error: errMsg(err) });
    return { committed: false, reason: "error" };
  }
}

/** The caller's seam for the commit result: called once, only when a commit was
 *  attempted, so an answer can say the pages are written and logged but not
 *  committed. */
export type OnCommit = (result: CommitWikiResult) => void;

/** The files one apply touched: the page, the wiki-global `log.md`, and whatever
 *  the wire stage modified. Deduped, and the ONE spelling both the single-row
 *  commit and the group's single commit are built from. */
function commitPaths(proposal: WikiProposal, modified: Set<string>): string[] {
  return [...new Set([proposal.targetPath, "log.md", ...modified])];
}

/** The huginn collection a target path reindexes into: life/** → wiki-life, else wiki. */
export function reindexCollectionFor(targetPath: string): "wiki" | "wiki-life" {
  return targetPath.startsWith("life/") ? "wiki-life" : "wiki";
}

/** Title for the log.md entry and the gate card — the draft's frontmatter title,
 *  falling back to the TARGET PATH on a `lint` row and to the topic key on every
 *  other kind. */
export function draftTitle(proposal: WikiProposal): string {
  // A Stale check row's draft is a LINKING page, whose title says nothing
  // about the card: the card and the log name the changed page.
  if (proposal.kind === "stale-check") return `Stale check: ${proposal.staleMeta?.changed ?? proposal.targetPath}`;
  const fm = parseFrontmatter(proposal.draft);
  const title = Array.isArray(fm.title) ? fm.title[0] : fm.title;
  if (title && title.trim()) return title.trim();
  // A `lint` row's topic key is `<group_key>:<relPath>` by construction, so the
  // ordinary fallback prints a hash and a path where every other kind prints a
  // drafted page's name. Measured on a 547-page mimir clone, whose plan pages
  // carry no `title:`: an accepted group logged
  // `## [date] update | lint:series-unnamed:2b4a4375643a:plans/….md`, and the
  // gate's card headlined the same string.
  if (proposal.kind === "lint") return proposal.targetPath;
  return proposal.topicKey;
}

/**
 * Insert a new entry into a reverse-chron `log.md` — AFTER the `# Activity Log`
 * header, BEFORE the first `## [` entry (the wiki's newest-first convention; a
 * literal prepend above the H1 would be wrong). Creates the file with the header
 * when it doesn't exist yet.
 */
export function insertLogEntry(existing: string | null, entry: string): string {
  const header = "# Activity Log";
  const block = entry.replace(/\n+$/, "");

  if (!existing || !existing.trim()) {
    return `${header}\n\n${block}\n`;
  }

  let text = existing;
  if (!/^#\s+Activity Log/m.test(text)) {
    text = `${header}\n\n${text}`;
  }

  const lines = text.split("\n");
  const firstEntryIdx = lines.findIndex((l) => /^##\s+\[/.test(l));

  if (firstEntryIdx === -1) {
    const trimmed = text.replace(/\n+$/, "");
    return `${trimmed}\n\n${block}\n`;
  }

  const before = lines.slice(0, firstEntryIdx);
  if (before.length && before[before.length - 1]!.trim() !== "") before.push("");
  const after = lines.slice(firstEntryIdx);
  return [...before, block, "", ...after].join("\n");
}

/** The read seams answer `null` for ANY failure, which conflates "absent" with
 *  "unreadable". Only ENOENT (via `lstat`) counts as absent. */
async function logIsAbsent(logPath: string): Promise<boolean> {
  try {
    await lstat(logPath);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "ENOENT";
  }
}

/**
 * Splice `entry` into the wiki-global `log.md` — the ONE writer every log.md
 * call site goes through (page writes, single and group gardener applies).
 * Three read states: present (splice), absent (ENOENT only: create), unreadable
 * (EACCES, EMFILE, EIO…: skip and warn). Writing `insertLogEntry(null, …)` over
 * an unreadable log replaced the whole history with one entry (arch review
 * 2026-10, finding 21). Throws only what the write throws; callers keep their
 * best-effort catch so a log hiccup never undoes the page write.
 */
export async function appendWikiLogEntry(
  logPath: string,
  entry: string,
  io: {
    readFile: (absPath: string) => Promise<string | null>;
    writeFile: (absPath: string, content: string) => Promise<void>;
  },
): Promise<"written" | "unreadable"> {
  const existing = await io.readFile(logPath);
  if (existing === null && !(await logIsAbsent(logPath))) {
    log.warn("log.md is unreadable; skipping the log entry rather than overwriting it ({path})", {
      path: logPath,
    });
    return "unreadable";
  }
  await io.writeFile(logPath, insertLogEntry(existing, entry));
  return "written";
}

/** Ensure the written page body ends in exactly one trailing newline. */
function withTrailingNewline(text: string): string {
  return `${text.replace(/\n+$/, "")}\n`;
}

/**
 * Apply one approved proposal: confinement → staleness → write → log.md → cache
 * refresh → fire-and-forget reindex. Returns the outcome; the caller flips the
 * DB status accordingly. Never throws for a recoverable condition — a stale
 * target or a confinement failure is a normal outcome, not an exception.
 *
 * Serialized on the SHARED wiki-write queue, keyed per wiki ROOT: a second apply
 * against the same root waits for the first to finish before its exists/hash
 * checks run — AND so does every `writeWikiPage` caller (the fact-check append +
 * integrate writers). That join is the point: `log.md` is wiki-GLOBAL, so this
 * path and those two are read-modify-writing one file. Until 2026-07-30 the
 * gardener kept a private per-wikiDir chain map, which serialized applies against
 * each other but not against the append/integrate family — approving a draft
 * while a fact-check write landed on the same wiki could lose a log entry.
 *
 * The commit tail runs AFTER the section releases, exactly as `writeWikiPage`
 * does — and for the same reason, which joining the shared chain made load-bearing
 * here too. `commitWikiChange` dispatches its push onto the per-git-toplevel commit
 * queue WITHOUT awaiting it, so a later commit queues behind an in-flight push —
 * bounded since the repo-sync PR at `GIT_NETWORK_TIMEOUT_MS` (60s), which caps the
 * stall but does not remove it. Committing inside the section would therefore park
 * every fact-check append/integrate on that wiki for up to that minute
 * (measured: a 3s push stall blocked a concurrent append for 3s).
 * That was harmless while the gardener held a PRIVATE chain; on the shared one the
 * lock's blast radius is all three writer families, so the hold must stay short.
 */
export async function applyWikiProposal(
  proposal: WikiProposal,
  deps: ApplyDeps,
  opts: { onCommit?: OnCommit } = {},
): Promise<ApplyOutcome> {
  // Readonly instance, then per-WIKI read-only root: refuse before the queue is
  // even entered. A refusal, not an error — the route answers 403 and leaves the
  // row reviewable.
  const refusal = readonlyRefusalFor(deps, proposal.targetPath);
  if (refusal) return refusal;

  // A holder, not a `let` — TS narrows a closure-assigned local to `null`.
  const tail: { commit?: () => Promise<CommitWikiResult | undefined> } = {};
  const outcome = await runWikiWriteLocked(
    deps.wikiDir,
    "gardener-apply",
    async () =>
      (await gitRefusal(deps)) ??
      (await applyInner(proposal, deps, (commit) => {
        tail.commit = commit;
      })),
  );
  if (tail.commit) {
    const committed = await tail.commit();
    if (committed) opts.onCommit?.(committed);
  }
  return outcome;
}

/** One row's result inside a group apply. */
export interface GroupRowOutcome {
  id: string;
  targetPath: string;
  outcome: ApplyOutcome;
  /** The pre-write checks passed and the page write threw. Every other `error`
   *  is a refusal that the next apply would make again. */
  writeFailed?: true;
  /** A no-op row (step 2a) whose page an earlier pass of this group wrote and
   *  never committed: this pass stages the page and names it in its `log.md`
   *  entry. */
  recovered?: true;
}

export interface GroupApplyResult {
  /** Every row the apply REACHED, in the order it ran them. A row after the one
   *  that stopped the group is absent: it was never attempted. */
  results: GroupRowOutcome[];
  /** The row that stopped the group, when one did. Rows before it are already
   *  written and stay written. */
  stoppedAt?: GroupRowOutcome;
}

/** Per-call switches for {@link applyWikiProposalGroup}. */
export interface GroupApplyOptions {
  /** Called with each row's outcome the moment it is known, so a caller still
   *  learns which pages landed when a later row, or a later step, throws. */
  onRowOutcome?: (row: GroupRowOutcome) => void;
  /** Called with the ids whose pages the group's `log.md` entry names, once
   *  that entry is written. A row reported written and never named here was
   *  not logged, and must not be marked `applied` (F35 rule R3). */
  onLogged?: (ids: readonly string[]) => void;
  /** Does the caller still hold the group's lease (F35)? Asked inside the
   *  write section before each row's page write and right before the `log.md`
   *  entry; a false answer throws {@link GroupLeaseLostError} with no further
   *  page written, nothing logged and nothing committed. Absent ⇒ never asked. */
  leaseHeld?: () => Promise<boolean>;
  /** Called with the group commit's result, when one was attempted. */
  onCommit?: OnCommit;
}

/** A group verb found its lease gone (it expired, and another verb may have
 *  claimed the group): nothing more is written, logged or committed, and its
 *  fenced row CASes move nothing. */
export class GroupLeaseLostError extends Error {
  constructor(groupKey: string) {
    super(`lost the lease on group ${groupKey}`);
    this.name = "GroupLeaseLostError";
  }
}

/** The group's `log.md` entry could not be written (unreadable, or the append
 *  threw): no row is settled or marked `applied` over the pages it would have
 *  named, and none of them is committed. */
export class GroupLogWriteError extends Error {
  constructor(groupKey: string) {
    super(`log.md entry for group ${groupKey} could not be written`);
    this.name = "GroupLogWriteError";
  }
}

/** The wiki's git waits for a person, so the group's written pages are neither
 *  logged nor settled. The message is {@link ApplyDeps.gitBlock}'s reason. */
export class GroupGitWaitsError extends Error {}

async function assertLeaseHeld(leaseHeld: (() => Promise<boolean>) | undefined, groupKey: string): Promise<void> {
  if (leaseHeld && !(await leaseHeld())) throw new GroupLeaseLostError(groupKey);
}

/**
 * The ONE gate in front of a group's `log.md` entry and commit (F35 rules R1
 * and R3), run inside the write section: the lease must still hold, checked
 * right before the append, and the append must succeed. Either failing throws
 * with nothing logged, and the caller commits nothing: the pages stay on disk,
 * uncommitted, and the next verb logs and commits them once through its
 * `recovered` path. Once the entry is written the caller always commits, so a
 * page is never logged and left for a later verb to log again.
 */
async function logGroupPages(
  rows: readonly WikiProposal[],
  deps: ApplyDeps,
  leaseHeld: (() => Promise<boolean>) | undefined,
  groupKey: string,
): Promise<void> {
  await assertLeaseHeld(leaseHeld, groupKey);
  if (!(await writeGroupLogEntry(rows, deps))) throw new GroupLogWriteError(groupKey);
}

/** Commit a group's paths outside the write section. A failure never undoes
 *  the write; its result goes to `onCommit` so the answer can report it. */
async function commitGroupTail(
  paths: readonly string[],
  deps: ApplyDeps,
  groupKey: string,
  kind: WikiProposal["kind"] | undefined,
  onCommit: OnCommit | undefined,
): Promise<void> {
  const unique = [...new Set(paths)];
  const pages = unique.filter((p) => p !== WIKI_LOG_FILE).length;
  const result = await runCommit(deps, unique, groupCommitMessageFor(groupKey, pages, kind), groupKey);
  if (result) onCommit?.(result);
}

/**
 * Apply every row of a lint GROUP inside ONE write section.
 *
 * The section is taken once, for the reason `src/gardener/CLAUDE.md` states for
 * the single-row path: `log.md` is wiki-global, and a group writing N pages
 * through N sections would interleave with the fact-check and integrate writers
 * between its own rows — the reviewer approved one edit over N files, and half
 * of it landing around somebody else's write is not that edit. The commit tail
 * still runs OUTSIDE the section, as ONE commit over every path the group
 * touched.
 *
 * **It runs EVERY row's pre-write checks before writing any of them**
 * (`preflightGroupRows`, inside the same section — the same `checkBeforeWrite`
 * the per-row apply runs), so a member edited since seeding, or one the apply
 * would refuse for any other reason, stops the group with nothing written. A row that fails later (a write error) still STOPS the
 * group and says which; rows already written by then stay written, since there
 * is no rollback.
 *
 * **Safe to re-run after a pass that died** (F35, arch review 2026-11-16). A
 * page an earlier pass wrote is a no-op now (step 2a). When it still carries
 * uncommitted changes, that pass never reached its commit, so this pass stages
 * the page and names it in its `log.md` entry (`recovered`). A row that throws
 * still gets the log entry and the commit for every page written before it,
 * and for its own page when its write had landed; then the throw goes on.
 *
 * **The log entry and the commit pass {@link logGroupPages}** (F35 class
 * check): a lease found gone, or an entry that cannot be written, throws with
 * nothing logged and nothing committed, and that error replaces any row error
 * already in flight (it decides what the caller may do with the rows).
 *
 * The per-row work is the SAME `applyInner` a single approve runs — the
 * confinement, staleness, write and reindex steps are not re-spelled here.
 */
export async function applyWikiProposalGroup(
  rows: readonly WikiProposal[],
  deps: ApplyDeps,
  opts: GroupApplyOptions = {},
): Promise<GroupApplyResult> {
  const refusal = readonlyRefusalFor(deps, rows[0]?.targetPath ?? "(group)");
  if (refusal) {
    // `stoppedAt` on the FIRST row, so the route takes its failure branch and
    // answers 403 with the refusal. Without it a refused group answered the
    // success shape — `{outcome: "applied", applied: []}` — and the card said
    // the fix had landed on a read-only instance that wrote nothing.
    const results = rows.map((r) => ({ id: r.id, targetPath: r.targetPath, outcome: refusal }));
    for (const r of results) opts.onRowOutcome?.(r);
    return { results, ...(results[0] ? { stoppedAt: results[0] } : {}) };
  }

  const groupKey = rows[0]?.groupKey ?? "(no group)";
  // Read before the section, so this adds no git status inside it.
  const recoverable = await uncommittedDraftPages(rows, deps);
  // Filled only once the log entry is written: a group commits nothing it did
  // not log.
  const tail: { paths: string[] } = { paths: [] };
  try {
    return await runWikiWriteExclusive(deps.wikiDir, async () => {
      const out: GroupApplyResult = { results: [] };
      const report = (entry: GroupRowOutcome) => {
        out.results.push(entry);
        opts.onRowOutcome?.(entry);
      };
      // Every member's pre-write checks BEFORE the first write, so a stale or
      // refused member stops the group with nothing written (finding 61). The section serializes the
      // in-process writers, so the check holds until the loop below runs.
      const blocked = await preflightGroupRows(rows, deps);
      if (blocked) {
        report(blocked);
        out.stoppedAt = blocked;
        return out;
      }
      const written: WikiProposal[] = [];
      const pending: string[] = [];
      try {
        for (const row of rows) {
          // `skipLog: true` — a group writes ONE log.md entry, not one per row. A
          // twelve-member series otherwise files twelve entries whose only
          // difference is which frontmatter line moved, burying the curated ones the
          // log is for. The entry is written below, still inside this section.
          // Asked before each page write: a lease lost mid-group stops it.
          await assertLeaseHeld(opts.leaseHeld, groupKey);
          let rowPaths: string[] = [];
          const write = { failed: false, landed: false };
          let outcome: ApplyOutcome;
          try {
            outcome = await applyInner(
              row,
              deps,
              (_commit, paths) => {
                rowPaths = paths;
              },
              {
                skipLog: true,
                onWriteFailed: () => (write.failed = true),
                onWritten: () => (write.landed = true),
              },
            );
          } catch (err) {
            // The page landed before the throw: it is this group's write, so it
            // is logged and committed with the others and reported as applied.
            if (write.landed) {
              pending.push(...commitPaths(row, new Set()));
              written.push(row);
              report({ id: row.id, targetPath: row.targetPath, outcome: { outcome: "applied", writtenPath: row.targetPath } });
            }
            throw err;
          }
          // A NOOP row wrote nothing — `applyInner` short-circuited at step 2a
          // because the page already WAS the draft — so it stages nothing: the
          // commit subject counts the staged paths, and a group of one written
          // page plus one noop said "2 pages". (Its wire stage modifies nothing:
          // group rows are mechanical update rows with no related pages.) The
          // exception is a page an earlier pass wrote and never committed
          // (`recovered`): that write is this group's, and nothing else logs or
          // commits it under the group's name.
          const noopPath = outcome.outcome === "applied" && !!outcome.noop;
          const recovered = noopPath && recoverable.has(row.targetPath);
          if (outcome.outcome === "applied" && (!noopPath || recovered)) pending.push(...rowPaths);
          const entry: GroupRowOutcome = {
            id: row.id,
            targetPath: row.targetPath,
            outcome,
            ...(write.failed ? { writeFailed: true as const } : {}),
            ...(recovered ? { recovered: true as const } : {}),
          };
          report(entry);
          if (outcome.outcome !== "applied") {
            out.stoppedAt = entry;
            break;
          }
          if (!outcome.noop || recovered) written.push(row);
        }
      } finally {
        if (written.length > 0) {
          await logGroupPages(written, deps, opts.leaseHeld, groupKey);
          tail.paths = pending;
          opts.onLogged?.(written.map((r) => r.id));
        }
      }
      return out;
    });
  } finally {
    await commitGroupTail(tail.paths, deps, groupKey, rows[0]?.kind, opts.onCommit);
  }
}

/**
 * Group Dismiss's half for the rows an earlier Accept already wrote (F35, arch
 * review 2026-11-16): inside ONE write section, read each row's page, and for
 * every page that IS the row's draft write the group's `log.md` entry (for the
 * pages still uncommitted: an earlier pass that died before its commit) and
 * then `settle` the row (`draft`/`approved` → `applied`). The commit tail runs
 * outside the section, as on the apply.
 *
 * Read, compare, log and settle share the section so a queued writer cannot
 * change the page between the read and the settle, and a row is never
 * `applied` over a page that was not logged first. The entry passes
 * {@link logGroupPages}: a lease found gone throws {@link GroupLeaseLostError}
 * and an entry that cannot be written {@link GroupLogWriteError}, each with
 * nothing logged, committed or settled. A settle CAS that moves nothing (the
 * fenced CAS found the lease gone) leaves its row out of the answer; the
 * logged pages are committed all the same, and the caller, finding a row
 * neither settled nor rejected, answers the loss. Returns the rows it settled.
 *
 * Throws {@link GroupGitWaitsError}, with nothing written or settled, when git
 * waits for a person and an Accept may have written a page of the group: what is
 * on disk then may not last, and a written page may be missing from it (a paused
 * rebase, a conflict in the page). That is a page that carries its draft, an
 * `approved` row, or a `draft` row whose text git holds, since a refused or failed
 * Accept puts a written row back to `draft`. A group with none of these answers
 * `[]`, and git is not asked what it waits for.
 */
export async function settleWrittenGroupRows(
  rows: readonly WikiProposal[],
  deps: ApplyDeps,
  settle: (row: WikiProposal) => Promise<boolean>,
  opts: { leaseHeld?: () => Promise<boolean>; onCommit?: OnCommit } = {},
): Promise<WikiProposal[]> {
  if (rows.length === 0 || readonlyRefusalFor(deps, rows[0]!.targetPath)) return [];
  const groupKey = rows[0]?.groupKey ?? "(no group)";
  // Read before the section, so this adds no git status inside it.
  const recoverable = await uncommittedDraftPages(rows, deps);
  const tail: { paths: string[] } = { paths: [] };
  try {
    return await runWikiWriteExclusive(deps.wikiDir, async () => {
      const carried: WikiProposal[] = [];
      for (const row of rows) {
        const current = await deps.readFile(path.join(deps.wikiDir, row.targetPath));
        if (current !== null && current === row.draft) carried.push(row);
      }
      const maybeWritten = carried.length > 0 || rows.some((r) => r.status === "approved") || (await anyDraftInGit(rows, deps));
      const git = maybeWritten ? await gitRefusal(deps) : null;
      if (git) throw new GroupGitWaitsError(git.reason);
      const recovered = carried.filter((r) => recoverable.has(r.targetPath));
      if (recovered.length > 0) {
        await logGroupPages(recovered, deps, opts.leaseHeld, groupKey);
        tail.paths = recovered.flatMap((r) => [r.targetPath, WIKI_LOG_FILE]);
      }
      const settled: WikiProposal[] = [];
      for (const row of carried) if (await settle(row)) settled.push(row);
      return settled;
    });
  } finally {
    await commitGroupTail(tail.paths, deps, groupKey, rows[0]?.kind, opts.onCommit);
  }
}

async function anyDraftInGit(rows: readonly WikiProposal[], deps: ApplyDeps): Promise<boolean> {
  for (const row of rows) if (await deps.inGit?.(row.targetPath, row.draft)) return true;
  return false;
}

/** The rows whose page on disk already IS their draft and carries uncommitted
 *  changes: what an earlier pass of the group leaves when it dies before its
 *  commit. A status that cannot be read counts as uncommitted (the page is then
 *  staged, harmless when it is clean). No `hasUncommittedChanges` seam ⇒ none. */
async function uncommittedDraftPages(rows: readonly WikiProposal[], deps: ApplyDeps): Promise<Set<string>> {
  const out = new Set<string>();
  if (!deps.hasUncommittedChanges) return out;
  for (const row of rows) {
    try {
      const current = await deps.readFile(path.join(deps.wikiDir, row.targetPath));
      if (current === null || current !== row.draft) continue;
      if ((await deps.hasUncommittedChanges(row.targetPath)) !== false) out.add(row.targetPath);
    } catch (err) {
      log.warn("Wiki-gardener group apply: re-run check failed for {path}: {error}", {
        path: row.targetPath,
        error: errMsg(err),
      });
    }
  }
  return out;
}

/**
 * ONE `log.md` entry for a whole group apply, naming every page it wrote and
 * the SEEDER that proposed it.
 *
 * Written inside the group's write section, because `log.md` is wiki-global
 * and the section is what keeps the fact-check and integrate writers out from
 * between the rows. Answers whether the entry was written: false for an
 * unreadable `log.md` (skipped, not overwritten) and for an append that threw.
 * Every caller goes through {@link logGroupPages}, which turns false into
 * {@link GroupLogWriteError}: no verb marks or settles a row `applied` over a
 * page this entry did not name (F35 rule R3).
 *
 * The headline is the FINDING's page (the one the lint filed the finding
 * against), not `rows[0]`: the rows are sorted by `target_path`, so the first
 * one is an alphabetical accident.
 */
async function writeGroupLogEntry(rows: readonly WikiProposal[], deps: ApplyDeps): Promise<boolean> {
  // `lint_meta` is the SAME on every row of a group, so it is read off whichever
  // row carries it (a row written before migration 078 carries none) rather than
  // off the head — the head is chosen BY it, and reading the seeder off a head
  // that carries no marker reported every group as the weekly watcher's.
  const meta = rows.map((r) => r.lintMeta).find((m) => !!m) ?? null;
  const findingPath = lintFindingPathOf(meta);
  const head = rows.find((r) => r.targetPath === findingPath) ?? rows[0]!;
  const paths = rows.map((r) => r.targetPath);
  // A Stale check group's head is its changed page (`draftTitle`), which no
  // row writes; the entry names every page the group wrote.
  try {
    const entry =
      `## [${todayOslo(deps.now())}] ${head.mode} | ${draftTitle(head)}\n` +
      `- via ${logWriterFor({ ...head, lintMeta: meta })}, ${paths.length} page${paths.length === 1 ? "" : "s"}: ${paths.join(", ")}`;
    return (await appendWikiLogEntry(path.join(deps.wikiDir, WIKI_LOG_FILE), entry, deps)) === "written";
  } catch (err) {
    log.warn("Wiki-gardener group apply: log.md update failed for {group}: {error}", {
      group: rows[0]?.groupKey ?? "(no group)",
      error: errMsg(err),
    });
    return false;
  }
}

/**
 * The group's pre-write checks, run over EVERY row before any row is written:
 * the first row (in the given order) that `applyInner` would refuse, with the
 * outcome it would give, or null when every row may go. It runs the SAME
 * `checkBeforeWrite` the apply runs (unindexed or explainer target, path
 * confinement, the containment passes, the CAS and the create-mode stem
 * collision), so the two cannot disagree; a row that already IS its draft (2a,
 * a no-op) passes. Every row is judged against the wiki as it was before the
 * group, so two create rows colliding with EACH OTHER are not caught here —
 * groups are lint update rows, which cannot.
 */
async function preflightGroupRows(
  rows: readonly WikiProposal[],
  deps: ApplyDeps,
): Promise<GroupRowOutcome | null> {
  const git = await gitRefusal(deps);
  if (git) return rows[0] ? { id: rows[0].id, targetPath: rows[0].targetPath, outcome: git } : null;
  const index = await deps.getWikiIndex();
  for (const row of rows) {
    const pre = await checkBeforeWrite(row, deps, index, { log: false });
    if (pre.step === "refuse") return { id: row.id, targetPath: row.targetPath, outcome: pre.outcome };
  }
  return null;
}

/** The two read-only refusals `applyWikiProposal` makes before entering the
 *  queue, as one function so the group path cannot drift from the single one. */
function readonlyRefusalFor(deps: ApplyDeps, forPath: string): ApplyOutcome | null {
  if ((deps.isReadonly ?? isWikiReadonly)()) {
    log.warn("Wiki-gardener apply refused — instance is wiki-readonly: {path}", { path: forPath });
    return { outcome: "forbidden", reason: WIKI_READONLY_REASON };
  }
  if ((deps.isReadonlyRoot ?? isReadonlyWikiRoot)(deps.wikiDir)) {
    log.warn("Wiki-gardener apply refused — wiki root is registered read-only: {path}", {
      path: forPath,
      root: deps.wikiDir,
    });
    return { outcome: "forbidden", reason: wikiReadonlyRootReason(deps.wikiDir) };
  }
  return null;
}

async function gitRefusal(deps: ApplyDeps): Promise<Extract<ApplyOutcome, { outcome: "collision" }> | null> {
  const reason = (await deps.gitBlock?.()) ?? null;
  return reason === null ? null : { outcome: "collision", reason, git: true };
}

/** Hand the commit closure to `applyWikiProposal`, which runs it after the
 *  per-wiki write section releases.
 *
 *  `paths` is the same set the closure would commit. A single apply ignores it
 *  and runs the closure; a GROUP apply collects the paths of every row and makes
 *  ONE commit out of them instead of N — a twelve-member series otherwise lands
 *  as twelve commits whose only difference is which frontmatter line moved. */
type DeferCommit = (commit: () => Promise<CommitWikiResult | undefined>, paths: string[]) => void;

/** Per-apply switches the GROUP path sets and the single-row path does not. */
interface ApplyInnerOptions {
  /** Do not write this row's own `log.md` entry — the caller writes ONE for the
   *  whole group, inside the same write section. */
  skipLog?: boolean;
  /** Called when the pre-write checks passed and the page write threw. */
  onWriteFailed?: () => void;
  /** Called the moment the page write has landed. */
  onWritten?: () => void;
}

/** What the pre-write checks decided for one row (`checkBeforeWrite`). */
type PreWrite =
  | { step: "refuse"; outcome: ApplyOutcome }
  | { step: "noop"; absTarget: string; finalContent: string }
  | { step: "write"; absTarget: string; finalContent: string };

/** What `containForWrite` makes of a draft: the bytes the apply writes, and
 *  what it took out on the way (for the apply's log lines). */
interface ContainedForWrite {
  finalContent: string;
  stripped: string[];
  delinked: string[];
}

/**
 * Steps 1c, 1d and the trailing-newline normalization: the bytes the apply
 * would write for `proposal`, judged against `index`. Pure; the apply and the
 * gate listing (`listingDrift`) both run it, so they agree on what "the page
 * already is the draft" means.
 */
function containForWrite(proposal: WikiProposal, index: WikiIndex | null): ContainedForWrite {
  // 1c. Alias-hijack re-strip against the in-queue index (defense in depth — the
  //     runner stripped at persist time, but a canonical page created while the
  //     proposal awaited review must still win its aliases). The target path
  //     itself is always "self": on a create re-run after a crash-after-write,
  //     the target's own first write is indexed and must not strip the draft's
  //     aliases (a FOREIGN file at the target is caught by the stale check).
  //
  //     ⚠️ SKIPPED for a `lint` row, with 1d and the trailing-newline normalization
  //     below. Both passes exist to CONTAIN MODEL OUTPUT: an alias a drafter
  //     invented, a `[[link]]` to a page that does not exist. A lint draft is the
  //     page's own bytes with one mechanical edit applied — so on that kind the
  //     two passes only ever rewrite what a human wrote, and containment would
  //     silently de-link every pre-existing dangling wikilink on a page whose
  //     card promised one `See also` line and nothing else.
  //
  //     The self path is the target path: in update mode it IS the indexed
  //     page's relPath (step 1a found it by equality).
  const mechanical = isMechanicalKind(proposal.kind);
  const dealiased = mechanical
    ? { draft: proposal.draft, stripped: [] as string[] }
    : stripOwnedAliases(proposal.draft, { index, selfRelPath: proposal.targetPath });

  // 1d. Body-link containment re-run against the in-queue index (TOCTOU symmetry with
  //     the alias re-strip): a page linked in the body that was deleted between
  //     draft and approve must not ship as a dangling wikilink. Null index ⇒ skip
  //     (can't tell resolvable from phantom; don't de-link a whole page on an index
  //     outage). This mutates finalContent, which drives the re-run-safe early
  //     return below — an accepted, benign corner (a page deleted between draft and
  //     approve, a crash after the page write, then a re-approve makes finalContent
  //     no longer match disk, so the early return is skipped and create-mode falls
  //     to `stale`; the row re-drafts next weekly cycle). When the index is
  //     unchanged, containment is a no-op and idempotent recovery still holds.
  let containedDraft = dealiased.draft;
  let delinked: string[] = [];
  if (index && !mechanical) {
    const contained = containDraftBodyLinks(dealiased.draft, {
      resolve: index.resolve,
      selfTitle: draftTitle(proposal),
    });
    containedDraft = contained.draft;
    delinked = contained.delinked;
  }

  // `withTrailingNewline` COLLAPSES a run of trailing newlines, which on a lint
  // row is a second change the diff the reviewer approved did not show.
  const finalContent = mechanical ? containedDraft : withTrailingNewline(containedDraft);
  return { finalContent, stripped: dealiased.stripped, delinked };
}

/**
 * Steps 2a and 2b: what the page on disk says about writing `finalContent`.
 * Pure; the apply and the gate listing (`listingDrift`) both run it.
 */
function judgeAgainstDisk(
  proposal: Pick<WikiProposal, "mode" | "baseHash">,
  finalContent: string,
  current: string | null,
): { step: "noop" } | { step: "refuse"; outcome: Extract<ApplyOutcome, { outcome: "stale" }> } | { step: "proceed" } {
  // 2a. Re-run safety: the target already IS the draft — a crash after the file
  //     write (before the terminal CAS) or a double-approve. Report applied
  //     without rewriting; the log.md entry from the first pass stands.
  if (current !== null && current === finalContent) return { step: "noop" };

  // 2b. Staleness — the target must be exactly as it was at draft time.
  if (proposal.mode === "update") {
    const drift = updateBaseDrift(proposal.baseHash, current);
    if (drift) return { step: "refuse", outcome: { outcome: "stale", reason: drift } };
  } else if (current !== null) {
    return { step: "refuse", outcome: { outcome: "stale", reason: "target path already exists" } };
  }
  return { step: "proceed" };
}

/**
 * Every check `applyInner` runs before it writes (steps 1a–2c), as ONE function
 * the group preflight runs too, so the two cannot drift: a row this refuses is
 * refused before any group member is written, and a row it calls a no-op (2a,
 * judged on the contained draft, not the raw one) passes. `index` is the
 * caller's in-queue index; `log: false` keeps the preflight from logging a
 * refusal or a de-link twice.
 */
async function checkBeforeWrite(
  proposal: WikiProposal,
  deps: ApplyDeps,
  index: WikiIndex | null,
  opts: { log: boolean },
): Promise<PreWrite> {
  const domain: "ai" | "life" = proposal.targetPath.startsWith("life/") ? "life" : "ai";

  // 1a. Update mode: the target must be a REAL indexed wiki page — look it up in
  //     the local store rather than trusting the row (passing the row's own
  //     targetPath as existingRelPath would make the confinement check a
  //     tautology).
  let existingRelPath: string | undefined;
  if (proposal.mode === "update") {
    const page = index?.pages.find((p) => p.relPath === proposal.targetPath);
    if (!page) {
      return {
        step: "refuse",
        outcome: { outcome: "error", reason: `update target "${proposal.targetPath}" is not an indexed wiki page` },
      };
    }
    // …and it must be a MARKDOWN page. Since the rail's attachment groups a
    // same-stem `.html` is in `index.pages` rather than dropped, so "indexed" no
    // longer implies "writable": every draft here is markdown, and writing one
    // over an explainer destroys the diagram its page embeds. The markdown-only
    // rule in `isPathConfined` below refuses it too — this says WHICH page it is,
    // which is the sentence the reviewer of a failed apply reads. A rule-4
    // (`superseded`) child is markdown and stays updatable, like any page with a
    // twin elsewhere.
    if (page.type === "explainer") {
      return {
        step: "refuse",
        outcome: {
          outcome: "error",
          reason: `update target "${proposal.targetPath}" is an explainer page, not a markdown page`,
        },
      };
    }
    existingRelPath = page.relPath;
  }

  // 1b. Path confinement (defense in depth — the shape-gate ran this at persist
  //     time, but a hand-edited row must not escape wikiDir on apply).
  const confined = isPathConfined({
    targetPath: proposal.targetPath,
    wikiDir: deps.wikiDir,
    domain,
    kind: proposal.kind,
    existingRelPath,
  });
  if (!confined) {
    return {
      step: "refuse",
      outcome: { outcome: "error", reason: `path confinement failed for "${proposal.targetPath}"` },
    };
  }

  // 1c, 1d and the trailing-newline normalization — see `containForWrite`.
  const contained = containForWrite(proposal, index);
  if (opts.log && contained.stripped.length > 0) {
    log.warn("Apply: stripped alias(es) owned by other pages from proposal {id}: {aliases}", {
      id: proposal.id,
      aliases: contained.stripped.join(", "),
    });
  }
  if (opts.log && contained.delinked.length > 0) {
    log.warn("Apply: de-linked unresolvable body link(s) from proposal {id}: {links}", {
      id: proposal.id,
      links: contained.delinked.join(", "),
    });
  }

  const absTarget = path.join(deps.wikiDir, proposal.targetPath);
  const { finalContent } = contained;
  const current = await deps.readFile(absTarget);

  // 2a for a page added with no click: any content muninn recorded is its own,
  // so a «See also» line added since, or a link that no longer resolves, does not
  // make a half-done page look like someone else's.
  if (current !== null && proposal.autoMeta?.hashes.includes(sha256(current))) {
    return { step: "noop", absTarget, finalContent: current };
  }
  // Auto-add finishing a half-done row: the page was recorded as written and is
  // not there. It never was, or someone moved or deleted it. Which one cannot be
  // known, so only a person's click writes it.
  if (current === null && deps.onlyIfPageExists) {
    const reason = `Muninn stopped while it added the page, and ${proposal.targetPath} is not there now. It was never written, or someone has moved or deleted it. Approve writes it again`;
    return { step: "refuse", outcome: { outcome: "error", reason } };
  }

  // 2a and 2b — see `judgeAgainstDisk`.
  const judged = judgeAgainstDisk(proposal, finalContent, current);
  if (judged.step === "refuse") return judged;
  if (judged.step === "noop") {
    if (opts.log) {
      log.info("Wiki-gardener apply: target already matches draft for {path} — treating as applied", {
        path: proposal.targetPath,
      });
    }
    return { step: "noop", absTarget, finalContent };
  }

  // 2b'. A Stale check row: every drafted edit is placed again on the live
  //      bytes under the CAS (`applyStaleEdits` recomputes the windows), and
  //      the result must be the draft the reviewer saw. The CAS above makes
  //      them the bytes the draft came from, so this refuses only a draft that
  //      no longer follows from its own edits.
  if (proposal.kind === "stale-check") {
    const edits = proposal.staleMeta?.edits ?? [];
    const placed = index && current !== null && edits.length ? applyStaleEdits(current, edits, index) : null;
    if (!placed || placed.dropped.length > 0 || placed.content !== finalContent) {
      const why = placed?.dropped[0]?.reason ?? (edits.length ? "the index is unavailable" : "the row carries no edits");
      return { step: "refuse", outcome: { outcome: "stale", reason: `the drafted edits no longer place on ${proposal.targetPath}: ${why}` } };
    }
    // The commit is `[stale-check] fix: …`, which is not a page change: it must
    // not carry an uncommitted hand edit. Retryable once committed.
    const dirty = deps.hasUncommittedChanges ? await deps.hasUncommittedChanges(proposal.targetPath) : false;
    if (dirty !== false) {
      const reason = dirty === null ? `${proposal.targetPath}: git status failed, so its uncommitted edits are unknown` : `${proposal.targetPath} has uncommitted edits — commit them first`;
      return { step: "refuse", outcome: { outcome: "collision", reason } };
    }
  }

  // 2c. Stem collision, re-checked INSIDE the write queue. `runApproval`
  //     refuses this before its draft→approved CAS, but that guard sits OUTSIDE
  //     this queue and each gate card only disables its OWN buttons — so two
  //     colliding proposals approved together both pass it, and the second write
  //     lands the twin the first one's refusal was for. Measured. This is also
  //     what covers the one case that guard deliberately skips: an `approved`
  //     crash-recovery re-run whose twin appeared inside the crash window.
  //
  //     `index` is the same object steps 1a/1c/1d use and is fetched in-queue.
  //     Freshness for the race this covers comes from the PREVIOUS apply, not from
  //     a refresh here: every write path below awaits `deps.refreshIndex()` (step 5,
  //     and step 2a's re-run branch) before releasing the queue, so the second of
  //     two concurrent approves reads a cache the first one refreshed after writing.
  //     NB `caches.set` is last-writer-wins with no scannedAt monotonicity, so a
  //     `refresh: true` build that STARTED before that refresh (`runApproval`'s
  //     pre-CAS guard runs one per approve, outside the queue) and finishes after
  //     it can clobber the fresh entry with a pre-write snapshot — a latent,
  //     unreproduced inversion needing I/O contention; accepted as residual.
  //     A null index (outage) degrades to no check, like every other index-dependent
  //     step here. Residual, accepted: if a twin lands OFF-PATH (a pull, a hand edit)
  //     inside the TTL window and this apply is an `approved` re-run — the one case
  //     the pre-CAS `refresh: true` guard skips — this check reads a warm cache
  //     and misses it. That guard covers every `draft` approve.
  //
  //     The outcome is the `collision` variant, NOT `error`: nothing was written and
  //     the remedy is the reviewer's, so the route CASes the row back to `draft` and
  //     answers 409 with this sentence. See `ApplyOutcome.collision` for why the
  //     original "no new variant" constraint stopped binding once the row is
  //     reverted rather than left in `approved`.
  if (proposal.mode === "create") {
    const stem = wikiPageStem(proposal.targetPath);
    const blocking = findStemTwin(index, stem, proposal.targetPath);
    if (blocking) {
      if (opts.log) {
        log.warn("Wiki-gardener apply refused for {path}: stem is already owned by {blocking}", {
          path: proposal.targetPath,
          blocking: blocking.relPath,
        });
      }
      return { step: "refuse", outcome: { outcome: "collision", reason: stemCollisionMessage(blocking, stem) } };
    }
  }

  return { step: "write", absTarget, finalContent };
}

async function applyInner(
  proposal: WikiProposal,
  deps: ApplyDeps,
  deferCommit: DeferCommit,
  opts: ApplyInnerOptions = {},
): Promise<ApplyOutcome> {
  // This index backs the update-target check (1a), the alias re-strip (1c) and
  // the create-mode collision re-check (2c). It is the TTL cache, NOT a forced
  // rebuild — in-queue freshness comes from the previous queue holder's step-5
  // `refreshIndex()`, so it is current w.r.t. every apply-path write; an
  // off-path write inside the TTL window is the documented residual.
  const index = await deps.getWikiIndex();

  const pre = await checkBeforeWrite(proposal, deps, index, { log: true });
  if (pre.step === "refuse") return pre.outcome;
  const { absTarget, finalContent } = pre;

  // A page added with no click gets its hash first, on a re-run too: undo
  // deletes only content it finds there, so a page with no hash could never be
  // taken out again.
  if (proposal.autoMeta) {
    const refused = await recordOwnPage(deps, sha256(finalContent));
    if (refused) return { outcome: "error", reason: refused };
  }

  // 2a. The target already IS the draft — see `checkBeforeWrite`.
  if (pre.step === "noop") {
    // The crashed/double-approved pass may never have reached the wire stage or
    // the reindex — run the idempotent wire stage here too, refresh, and reindex
    // the union (including the target's own collection) before returning.
    const modified = await runWireStage(proposal, deps, index);
    try {
      await deps.refreshIndex();
    } catch (err) {
      log.warn("Wiki-gardener apply: cache refresh failed: {error}", { error: errMsg(err) });
    }
    reindexUnion(deps, proposal.targetPath, modified);
    // Nobody is there to see what a stopped run left out, so this one also logs
    // the page and commits what the first one edited.
    if (proposal.autoMeta) {
      await logOnce(proposal, deps);
      for (const rel of await linkedByStoppedRun(proposal, deps)) modified.add(rel);
    }
    // Commit is the last step, and runs OUTSIDE the write section (see
    // `applyWikiProposal`) — a re-run that changed nothing on disk stages an
    // empty diff and the helper skips the commit quietly.
    deferCommit(() => commitApply(proposal, deps, modified), commitPaths(proposal, modified));
    return { outcome: "applied", writtenPath: proposal.targetPath, noop: true };
  }

  // 3. Write the draft.
  try {
    await deps.writeFile(absTarget, finalContent);
  } catch (err) {
    opts.onWriteFailed?.();
    return { outcome: "error", reason: `write failed: ${errMsg(err)}` };
  }
  opts.onWritten?.();

  // 4. log.md entry (reverse-chron). A log-write hiccup must not undo the page
  //    write — the page is the source of truth — so it degrades to a warning.
  //    Skipped for a GROUP apply, which files one entry for every row it wrote
  //    and refuses to mark a row over an unlogged page (`logGroupPages`). The
  //    single-row route keeps this degrade: its re-run is a no-op (2a) that
  //    logs nothing, so a row left live here would never be logged either.
  if (!opts.skipLog) try {
    await appendWikiLogEntry(path.join(deps.wikiDir, WIKI_LOG_FILE), logEntryFor(proposal, deps.now()), deps);
  } catch (err) {
    log.warn("Wiki-gardener apply: log.md update failed for {path}: {error}", {
      path: proposal.targetPath,
      error: errMsg(err),
    });
  }

  // 4b. Wire the page into the wiki — index.md line + inbound See-also links on
  //     related pages — so it isn't shipped as an orphan. Best-effort per file;
  //     returns the paths it modified for the reindex union below.
  const modified = await runWireStage(proposal, deps, index);

  // 5. Refresh the read cache so /wiki and the next target-resolve see the write.
  try {
    await deps.refreshIndex();
  } catch (err) {
    log.warn("Wiki-gardener apply: cache refresh failed: {error}", { error: errMsg(err) });
  }

  // 6. Fire-and-forget huginn reindex over the union of the target's collection +
  //    every collection the wire stage touched — the approve response must not
  //    wait on a (potentially slow) best-effort POST.
  reindexUnion(deps, proposal.targetPath, modified);

  // 7. Commit the write into the wiki repo — last step, and the ONE step handed
  //    back to `applyWikiProposal` to await after the per-wiki write section
  //    releases (a stalled push must not park the other wiki writers; see there).
  //    Non-fatal — a commit failure never undoes the applied page.
  deferCommit(() => commitApply(proposal, deps, modified), commitPaths(proposal, modified));

  return { outcome: "applied", writtenPath: proposal.targetPath };
}

function logEntryFor(proposal: WikiProposal, now: number): string {
  // Auto-add names its source, so that `logOnce` can tell this entry from that of
  // an earlier page with the same title.
  const doc = proposal.sourceDocs[0];
  const how = proposal.autoMeta && doc ? `added without review from ${doc.collection}/${doc.docId}` : `${proposal.sourceDocs.length} sources`;
  return `## [${todayOslo(now)}] ${proposal.mode} | ${draftTitle(proposal)}\n- via ${logWriterFor(proposal)}, ${how}`;
}

/** Does the page hold uncommitted changes other than whole «See also» lines as
 *  `wire.ts` adds them? Yes too when git cannot say. */
async function hasOthersChanges(relPath: string, content: string, deps: ApplyDeps): Promise<boolean> {
  if (!deps.hasUncommittedChanges || (await deps.hasUncommittedChanges(relPath)) === false) return false;
  let ours = await committedPage(deps.wikiDir, relPath);
  if (ours === null) return true;
  for (const [, title] of content.matchAll(/^- \[\[([^[\]|\n]+)\]\]\r?$/gm)) ours = buildSeeAlsoEdit(ours, title!) ?? ours;
  return ours !== content;
}

/** The pages a stopped run may have linked and not committed: the link is on disk
 *  (`wire.ts`'s own test) and not in the last commit. A link someone else wrote
 *  since counts too. They are committed whole, so a related page with other
 *  changes is left to the person who made them. */
async function linkedByStoppedRun(proposal: WikiProposal, deps: ApplyDeps): Promise<string[]> {
  const index = await deps.getWikiIndex();
  const link = `[[${draftTitle(proposal).trim()}]]`;
  const related = selectWirablePages(proposal.relatedPages, index, proposal.targetPath).map(({ page }) => page.relPath);
  const out: string[] = [];
  for (const rel of ["index.md", ...related]) {
    const content = await deps.readFile(path.join(deps.wikiDir, rel));
    if (!content?.includes(link) || (await committedPage(deps.wikiDir, rel))?.includes(link)) continue;
    if (rel !== "index.md" && (await hasOthersChanges(rel, content, deps))) {
      log.info("Wiki-gardener wire: {relPath} has other uncommitted changes, so its link {link} is not committed", { relPath: rel, link });
    } else out.push(rel);
  }
  return out;
}

/** The log entry of a page a stopped run wrote, unless it is there. The date is
 *  left out of the comparison: that run may have been yesterday's. */
async function logOnce(proposal: WikiProposal, deps: ApplyDeps): Promise<void> {
  const logPath = path.join(deps.wikiDir, WIKI_LOG_FILE);
  const entry = logEntryFor(proposal, deps.now());
  const undated = entry.slice(entry.indexOf("]"));
  try {
    if (!`${await deps.readFile(logPath)}\n`.includes(`${undated}\n`)) await appendWikiLogEntry(logPath, entry, deps);
  } catch (err) {
    log.warn("Wiki-gardener apply: log.md update failed for {path}: {error}", { path: proposal.targetPath, error: errMsg(err) });
  }
}

/** Why the page must not be written, or null once its hash is saved. */
async function recordOwnPage(deps: ApplyDeps, hash: string): Promise<string | null> {
  try {
    if (await deps.pageHashes?.own(hash)) return null;
    return "the page's hash could not be recorded: the row is no longer claimed, or is not a new page";
  } catch (err) {
    return `the page's hash could not be recorded: ${errMsg(err)}`;
  }
}

/**
 * Wire the just-written page INTO the wiki so it isn't an orphan (the whole point
 * of this PR): (a) add its `## Concepts` index.md line (create mode only —
 * entities skip, sections that don't exist are never invented), and (b) add an
 * inbound `## See also` link on up to 3 of the proposal's `related_pages` that
 * still resolve in the fresh apply-time index.
 *
 * Best-effort PER FILE: a wiring failure warns and continues — the page write is
 * the source of truth and must never be undone by a wiring hiccup. Idempotent, so
 * safe to run on the re-run/early-return recovery path too. Returns the set of
 * wiki-relative paths it actually modified (for the reindex union). Index-line and
 * See-also edits deliberately bypass the base_hash CAS: they're additive,
 * idempotent, and re-read at apply time (accepted tiny race).
 */
async function runWireStage(
  proposal: WikiProposal,
  deps: ApplyDeps,
  index: WikiIndex | null,
): Promise<Set<string>> {
  const modified = new Set<string>();
  const title = draftTitle(proposal);
  const domain: "ai" | "life" = proposal.targetPath.startsWith("life/") ? "life" : "ai";

  // (a) index.md entry — create mode only.
  if (proposal.mode === "create") {
    try {
      const entry = buildIndexEntry(
        {
          title,
          kind: proposal.kind,
          domain,
          rationale: proposal.rationale,
          body: stripFrontmatter(proposal.draft),
        },
        deps.catalogKinds,
      );
      if (!entry) {
        log.info("Wiki-gardener wire: index entry skipped for {title} ({kind} — not cataloged for this wiki)", {
          title,
          kind: proposal.kind,
        });
      } else {
        const indexPath = path.join(deps.wikiDir, "index.md");
        const existing = (await deps.readFile(indexPath)) ?? "";
        const res = insertIndexLine(existing, entry);
        if (res.reason === "section-not-found") {
          log.warn(
            "Wiki-gardener wire: index section \"### {section}\" not found — skipping index entry for {title}",
            { section: entry.section, title },
          );
        } else if (res.changed) {
          await deps.writeFile(indexPath, res.content);
          modified.add("index.md");
          log.info("Wiki-gardener wire: added index entry for {title} under \"### {section}\"", {
            title,
            section: entry.section,
          });
        }
      }
    } catch (err) {
      log.warn("Wiki-gardener wire: index entry failed for {title}: {error}", {
        title,
        error: errMsg(err),
      });
    }
  }

  // (b) Inbound See-also links from related pages that still resolve. Selection
  //     (slice(0,3) → resolve → skip self-links) is the shared `selectWirablePages`
  //     helper so the review-gate preview can't promise a backlink apply skips.
  for (const { page } of selectWirablePages(proposal.relatedPages, index, proposal.targetPath)) {
    const relPath = page.relPath;
    // Pure-confinement semantics (existingRelPath supplied): rel === the page's own
    // path, and FORBIDDEN_BASENAMES (log.md/index.md/CLAUDE.md) is rejected first —
    // so this path can never touch wiki infrastructure files.
    if (
      !isPathConfined({
        targetPath: relPath,
        wikiDir: deps.wikiDir,
        domain: page.domain,
        kind: "concept",
        existingRelPath: relPath,
      })
    ) {
      continue;
    }
    try {
      const abs = path.join(deps.wikiDir, relPath);
      const content = await deps.readFile(abs);
      if (content === null) continue;
      const edited = buildSeeAlsoEdit(content, title);
      if (edited === null) continue; // already linked / nothing to do
      // A click is the person's own; with no click, nobody asked for their edit to be committed.
      const others = !!proposal.autoMeta && (await hasOthersChanges(relPath, content, deps));
      // Git took a moment: a save meanwhile is kept. Before `linked`, which
      // records the hash of a text that must then be written.
      if ((await deps.readFile(abs)) !== content) {
        log.info("Wiki-gardener wire: no See-also [[{title}]] on {relPath}, which was saved meanwhile", { title, relPath });
        continue;
      }
      let own = false;
      try {
        own = (await deps.pageHashes?.linked(relPath, sha256(content), sha256(edited))) ?? false;
      } catch (err) {
        // The link still goes in; undo then reads the page as edited and refuses.
        log.warn("Wiki-gardener wire: page hash not updated for {relPath}: {error}", { relPath, error: errMsg(err) });
      }
      if (others && !own) {
        log.info("Wiki-gardener wire: no See-also [[{title}]] on {relPath}, which has uncommitted changes", { title, relPath });
        continue;
      }
      await deps.writeFile(abs, edited);
      modified.add(relPath);
      log.info("Wiki-gardener wire: added See-also [[{title}]] to {relPath}", { title, relPath });
    } catch (err) {
      log.warn("Wiki-gardener wire: See-also edit failed for {relPath}: {error}", {
        relPath,
        error: errMsg(err),
      });
    }
  }

  return modified;
}

/**
 * Fire-and-forget huginn reindex. For a bot wiki (no `reindexCollections`): the
 * UNION of the target's collection and every collection the wire stage touched
 * (life/** → wiki-life, else wiki), deduped. For a wiki-keyed apply: exactly the
 * injected `reindexCollections` (the wiki registry entry's collections — every
 * wire-touched page is in the SAME standalone wiki, so the per-path split doesn't
 * apply). Each POST is best-effort — a failure warns, never blocks the approve.
 */
function reindexUnion(deps: ApplyDeps, targetPath: string, modified: Set<string>): void {
  const collections: Set<string> = deps.reindexCollections
    ? new Set(deps.reindexCollections)
    : (() => {
        const c = new Set<string>([reindexCollectionFor(targetPath)]);
        for (const rel of modified) c.add(reindexCollectionFor(rel));
        return c;
      })();
  for (const collection of collections) {
    deps.reindex(collection).catch((err) => {
      log.warn("Wiki-gardener apply: reindex failed for {collection}: {error}", {
        collection,
        error: errMsg(err),
      });
    });
  }
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
