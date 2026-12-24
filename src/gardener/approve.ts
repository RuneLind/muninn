/**
 * The one approve path for a single proposal row: every check, the
 * draft→approved claim and the apply. The `/approve` route calls it, and code
 * with no request can call it too.
 *
 * It never sets a final status. `claimed: false` means nothing was touched and
 * the row is as it was; `claimed: true` means the row is `approved` now and the
 * caller must settle it as {@link ApprovalAttempt} says. It rejects only when a
 * step up to and including the claim threw: read the row again before acting on
 * it, since a claim that failed in transit may have landed.
 */
import { fetchKnowledgeApi } from "../ai/knowledge-api-client.ts";
import type { BotConfig } from "../bots/config.ts";
import { isMissingTableError } from "../db/summary-factchecks.ts";
import type { WikiProposal } from "../db/wiki-proposals.ts";
import { getLog } from "../logging.ts";
import { commitWikiChange, pageHasUncommittedChanges, pageTextInGit, wikiGitBlock, type CommitWikiResult } from "../wiki/commit.ts";
import { runWikiWriteExclusive } from "../wiki/queue.ts";
import { isReadonlyWikiRoot, wikiReadonlyRootReason } from "../wiki/readonly.ts";
import { getWikiRegistry } from "../wiki/registry-memo.ts";
import { findWiki } from "../wiki/registry.ts";
import { getWikiIndex, wikiPageStem, type WikiIndex } from "../wiki/store.ts";
import { applyWikiProposal, type ApplyDeps, type ApplyOutcome } from "./apply.ts";
import { proposalFactcheckFlag, redraftRefusal, type FactcheckMark, type RedraftableProposal } from "./factcheck-carry.ts";
import { findStemTwin, stemCollisionMessage } from "./source-drafter.ts";

const log = getLog("gardener", "approve");

const KNOWLEDGE_API_URL = process.env.KNOWLEDGE_API_URL ?? "http://localhost:8321";

/** A card the fact-check lock can apply to: a draft `redraftRefusal` accepts. */
export function factcheckLockApplies(p: RedraftableProposal): boolean {
  return p.kind === "source" && p.mode === "create" && redraftRefusal(p) === null;
}

export async function readFileOrNull(absPath: string): Promise<string | null> {
  try {
    return await Bun.file(absPath).text();
  } catch {
    return null;
  }
}

/** Real huginn reindex seam — best-effort POST, never throws (swallowed for apply). */
async function triggerReindex(collection: string): Promise<void> {
  try {
    await fetchKnowledgeApi(
      KNOWLEDGE_API_URL,
      `/api/collections/${encodeURIComponent(collection)}/update`,
      { method: "POST", timeoutMs: 10_000 },
    );
    log.info("Wiki-gardener: triggered reindex of collection {collection}", { collection });
  } catch (err) {
    log.warn("Wiki-gardener: reindex trigger failed for {collection}: {error}", {
      collection,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** Build the filesystem/index/reindex/commit seams the apply step needs for a
 *  wiki root. `push` defaults to true (per-bot `wikiAutoCommit.push` opt-out); the
 *  commit helper still skips the push when the repo has no remote/upstream.
 *  `catalogKinds` is the wiki's per-kind index-cataloging policy (default
 *  `["concept"]` when the bot doesn't set `wikiAutoCommit.catalogKinds`).
 *  `reindexCollections` overrides the default life/wiki mapping — passed for
 *  wiki-keyed (standalone-wiki) applies so the reindex hits the wiki registry
 *  entry's own collections instead of jarvis's hardcoded `wiki`/`wiki-life`. */
export function applyDepsFor(
  wikiDir: string,
  push: boolean,
  catalogKinds?: string[],
  reindexCollections?: string[],
): ApplyDeps {
  return {
    wikiDir,
    catalogKinds,
    ...(reindexCollections ? { reindexCollections } : {}),
    now: () => Date.now(),
    readFile: readFileOrNull,
    // Bun.write creates parent directories itself.
    writeFile: async (absPath, content) => {
      await Bun.write(absPath, content);
    },
    // Deliberately NOT `refresh: true`, and the freshness the in-queue checks need
    // comes from somewhere else: every write path in `applyInner` awaits
    // `refreshIndex()` below (step 5, and step 2a's re-run branch) BEFORE releasing
    // the write queue, so the second of two concurrent approves already reads a
    // cache the first one refreshed after writing — which is the exact window the
    // in-queue collision re-check exists for. A refresh here would rebuild the
    // whole index a second time (measured warm 2026-08-30: 245 ms on the 1,148-page
    // jarvis wiki) INSIDE the shared per-wiki write queue, on every approve, which
    // is the one thing that queue's docblock says not to grow — and mutation-proven
    // inert: the suite is green in both directions. `runApproval`'s pre-CAS guard
    // keeps its explicit `refresh: true`; that one IS the guard, and it runs outside
    // the queue.
    getWikiIndex: () => getWikiIndex({ root: wikiDir }),
    refreshIndex: async () => {
      await getWikiIndex({ root: wikiDir, refresh: true });
    },
    reindex: triggerReindex,
    commit: (paths, message, deletions) => commitWikiChange(wikiDir, paths, message, { push, deletions }),
    hasUncommittedChanges: (relPath) => pageHasUncommittedChanges(wikiDir, relPath),
    gitBlock: () => wikiGitBlock(wikiDir),
    inGit: (relPath, text) => pageTextInGit(wikiDir, relPath, text),
  };
}

/**
 * The seams for the wiki a row belongs to, or why it has none. A wiki-keyed
 * (consolidation) row takes its root and reindex collections from the WIKI
 * REGISTRY entry, since the drafting bot's `wikiDir` is a different wiki; a
 * bot-keyed row takes its bot's config.
 */
export function applyDepsForRow(
  row: Pick<WikiProposal, "id" | "botName" | "wikiName">,
  getBots: () => BotConfig[],
): { deps: ApplyDeps } | { reason: string } {
  if (row.wikiName) {
    const wikiEntry = findWiki(getWikiRegistry(), row.wikiName);
    if (!wikiEntry) {
      log.error("Wiki-gardener: wiki {wiki} is not registered, no target for proposal {id}", { wiki: row.wikiName, id: row.id });
      return { reason: `wiki "${row.wikiName}" is not registered` };
    }
    // Standalone wikis carry no per-wiki commit config → commit defaults (push on
    // upstream); reindex over the entry's own collections (empty ⇒ no reindex,
    // NOT the jarvis wiki/wiki-life default).
    return { deps: applyDepsFor(wikiEntry.root, true, undefined, wikiEntry.collections ?? []) };
  }
  const bot = getBots().find((b) => b.name === row.botName);
  if (!bot || !bot.wikiDir) {
    log.error("Wiki-gardener: bot {bot} has no wikiDir, no target for proposal {id}", { bot: row.botName, id: row.id });
    return { reason: "bot has no wikiDir configured" };
  }
  return { deps: applyDepsFor(bot.wikiDir, bot.wikiAutoCommit?.push ?? true, bot.wikiAutoCommit?.catalogKinds) };
}

export interface ApprovalDeps {
  /** The draft→approved CAS; null when the row is no longer a draft. */
  claim: (id: string) => Promise<WikiProposal | null>;
  getBots: () => BotConfig[];
  readFactcheckMark: (collection: string, docId: string) => Promise<FactcheckMark | null>;
  /** `saveAutoPageHash` and `addAutoPageHash`: what undo reads later. */
  saveOwnPageHash: (id: string, hash: string) => Promise<boolean>;
  addLinkedPageHash: (scope: string, relPath: string, before: string, after: string) => Promise<boolean>;
  onlyIfPageExists?: ApplyDeps["onlyIfPageExists"];
}

/** Refused before the claim: no row and no page was changed. */
export type ApprovalRefusal = {
  claimed: false;
  outcome:
    | "readonly"
    | "collision"
    | "factcheck-unavailable"
    | "factcheck-needs-redraft"
    | "lost-claim"
    | "not-reviewable";
  reason: string;
  /** With `collision`: no page stands in the way, the wiki's git waits for a person. */
  git?: true;
};

/**
 * The row is `approved` and the caller settles it. How the approve route does:
 *
 *  - `applied` → `applied`; `stale` → `stale`.
 *  - `collision` → back to `draft`: nothing was written and a human renames one
 *    of the two pages. Never a terminal status.
 *  - `forbidden` → left `approved`: this instance or wiki is read-only, and the
 *    instance that owns the wiki re-runs the row. Never a terminal status.
 *  - `error`, `no-target` (the row names a wiki or bot this process cannot
 *    resolve) and `threw` (possibly after the page was written) → `error`.
 */
export type ApprovalAttempt = { claimed: true; commit?: CommitWikiResult } & (
  | ApplyOutcome
  | { outcome: "no-target" | "threw"; reason: string }
);

/**
 * Run one UNGROUPED row through the approve checks, the claim and the apply. A
 * row already in `approved` skips the draft-only checks and is applied again
 * (recovery after a crash; the apply is safe to re-run). The caller refuses a
 * grouped row and a read-only instance first.
 */
export async function runApproval(
  existing: WikiProposal,
  deps: ApprovalDeps,
): Promise<ApprovalRefusal | ApprovalAttempt> {
  const { id } = existing;
  // The PER-WIKI read-only guard, before the claim. `applyWikiProposal` re-checks
  // the root, but it is reached only AFTER the draft→approved CAS below: measured,
  // an approve on a read-only wiki returned 403 with the row left in `approved`,
  // where the gate offers no verb at all (reject 409s "not reviewable"). The row
  // was stuck forever on a refusal that changed nothing.
  //
  // So the root lookup is hoisted out of the apply-target resolution further
  // down — the CHEAP half of it: a missing wiki/bot still falls through to
  // that block, which answers `no-target` after the claim, so the caller can
  // settle the row.
  const targetRoot = existing.wikiName
    ? findWiki(getWikiRegistry(), existing.wikiName)?.root
    : deps.getBots().find((b) => b.name === existing.botName)?.wikiDir;
  if (targetRoot && isReadonlyWikiRoot(targetRoot)) {
    log.info("Read-only wiki refused approve of proposal {id} (wiki={wiki})", {
      id,
      wiki: existing.wikiName ?? existing.botName,
    });
    return { claimed: false, outcome: "readonly", reason: wikiReadonlyRootReason(targetRoot) };
  }

  // …and the stem-collision guard, in the same place and for the same reason.
  //
  // `applyWikiProposal`'s only create-mode guard is path-EXACT (`current !== null`
  // ⇒ "target path already exists"), so an approved entity/concept proposal landed
  // on a stem an existing source page already owned — measured 2026-08-29:
  // `sources/<Stem>.mdx` was drafted first, `entities/<Stem>.md` applied second,
  // and the store's same-stem precedence (`.md` > `.mdx`) then DROPPED the source
  // page from the index entirely. There is no model at apply time to rename with,
  // so the answer is a refusal the reviewer acts on, not a new terminal state.
  // (The in-queue re-check DOES use a dedicated `collision` outcome — see
  // `apply.ts` — the route reverts the row to `draft` on it, so the original
  // "no new variant" rationale, a stranded `approved` row, no longer applies.)
  //
  // Three scoping clauses, each load-bearing:
  //
  //  · **`draft` ONLY.** The gate renders Approve/Reject on `status === "draft"`
  //    and nothing else, so a 409 here on any other status is a refusal with no
  //    verb behind it: an `approved` crash-recovery row (whose whole purpose is
  //    to be re-runnable) would 409 forever, and a terminal `error`/`rejected`/
  //    `stale` row would be told about a collision instead of the truth, which is
  //    that it is not reviewable. Those two statuses fall through to the branch
  //    below that says exactly that. The `approved`-re-run residual — a twin that
  //    appeared inside the crash window — is covered by the re-check INSIDE
  //    `applyWikiProposal`'s write queue, which is also the TOCTOU close for two
  //    concurrent approves this pre-CAS guard cannot see.
  //  · **CREATE mode only.** In update mode the proposal's own page IS at the
  //    target and is the point of the write; a twin standing elsewhere is a
  //    pre-existing collision the write did not create.
  //  · **`refresh: true`.** This index is the whole guard, and the store's cache
  //    is a 5-minute TTL — measured, the exact historical incident reproduces
  //    with the guard installed if a page lands through a non-refreshing path
  //    while the cache is warm. An approve is human-paced and a build is cheap
  //    (measured warm 2026-08-30: jarvis 245 ms / 1,148 pages, mimir 129 ms / 477);
  //    every comparable write seam already refreshes (`page-write.ts`,
  //    `sync/run.ts`).
  if (existing.status === "draft" && existing.mode === "create") {
    if (!targetRoot) {
      // The row names a wiki/bot this process can't resolve. The target lookup below
      // answers `no-target` for it after the claim; logged here because
      // otherwise the guard is silently skipped and nothing says so.
      log.warn(
        "Wiki-gardener approve: no wiki root for proposal {id} (wiki={wiki}) — stem-collision check skipped",
        { id, wiki: existing.wikiName ?? existing.botName },
      );
    } else {
      let index: WikiIndex | null = null;
      try {
        index = await getWikiIndex({ root: targetRoot, refresh: true });
        if (!index) {
          // Consistent with every other index-dependent step here (the apply's own
          // body-link containment skips on a null index): degrade, don't refuse.
          // Logged because a silently disabled guard is how a page once vanished.
          log.warn(
            "Wiki-gardener approve: wiki index unavailable for {root} — stem-collision check skipped for proposal {id}",
            { root: targetRoot, id },
          );
        }
      } catch (err) {
        // `getWikiIndex` degrades a missing directory to null but does NOT catch a
        // `buildWikiIndex` throw, and this guard sits above the
        // try below — so an unreadable wiki turned an approve into a Hono 500 with
        // the row still a draft and no explanation. Skip-with-warn, like the null.
        log.warn(
          "Wiki-gardener approve: wiki index build failed for {root} ({error}) — stem-collision check skipped for proposal {id}",
          { root: targetRoot, id, error: err instanceof Error ? err.message : String(err) },
        );
      }
      const stem = wikiPageStem(existing.targetPath);
      const blocking = index ? findStemTwin(index, stem, existing.targetPath) : null;
      if (blocking) {
        log.info(
          "Wiki-gardener approve refused for {id}: stem \"{stem}\" is already owned by {blocking}",
          { id, stem, blocking: blocking.relPath },
        );
        return { claimed: false, outcome: "collision", reason: stemCollisionMessage(blocking, stem) };
      }
    }
  }

  // The fact-check lock, on the server. The gate disables Approve on a draft
  // built without its doc's current check, but a stale tab (check saved after
  // the listing loaded) or a direct POST never sees that button, so this
  // re-derives the same flag here, before the CAS, from `proposalFactcheckFlag`.
  // A missing table means no checks exist; any other read failure refuses,
  // since an unknown lock is not an open one.
  if (existing.status === "draft" && factcheckLockApplies(existing)) {
    const doc = existing.sourceDocs[0]!;
    let mark: FactcheckMark | null;
    try {
      mark = await deps.readFactcheckMark(doc.collection, doc.docId);
    } catch (err) {
      if (!isMissingTableError(err)) {
        log.warn("Wiki-gardener approve: fact-check read failed for proposal {id}: {error}", {
          id,
          error: err instanceof Error ? err.message : String(err),
        });
        return {
          claimed: false,
          outcome: "factcheck-unavailable",
          reason: "Could not read the source's fact-check — try again",
        };
      }
      mark = null;
    }
    if (proposalFactcheckFlag(existing, mark ?? undefined)?.needsRedraft) {
      return {
        claimed: false,
        outcome: "factcheck-needs-redraft",
        reason: "Drafted without the current fact-check — redraft it first",
      };
    }
  }

  let claimed: WikiProposal | null = null;
  if (existing.status === "draft") {
    // Before the claim, which clears why the draft was held. A «yes» can be the
    // sync loop's own rebase, which holds the write queue: ask again there. The
    // apply asks once more in its own section.
    const gitBlock = targetRoot && (await wikiGitBlock(targetRoot)) ? await runWikiWriteExclusive(targetRoot, () => wikiGitBlock(targetRoot)) : null;
    if (gitBlock) return { claimed: false, outcome: "collision", reason: gitBlock, git: true };
    claimed = await deps.claim(id);
    if (!claimed) {
      return { claimed: false, outcome: "lost-claim", reason: "proposal is no longer a draft" };
    }
  } else if (existing.status === "approved") {
    claimed = existing;
    log.info("Wiki-gardener: re-running apply for stuck approved proposal {id}", { id });
  } else {
    return { claimed: false, outcome: "not-reviewable", reason: "proposal is not reviewable" };
  }

  // Everything after the claim is inside the try: the row is `approved` now, so a
  // rejection here would hide from the caller that it has a row to settle.
  let commit: CommitWikiResult | undefined;
  try {
    const target = applyDepsForRow(claimed, deps.getBots);
    if (!("deps" in target)) return { claimed: true, outcome: "no-target", reason: target.reason };
    const applyDeps = { ...target.deps, onlyIfPageExists: deps.onlyIfPageExists };

    const scope = claimed.wikiName ?? claimed.botName;
    applyDeps.pageHashes = {
      own: (hash) => deps.saveOwnPageHash(id, hash),
      linked: (relPath, before, after) => deps.addLinkedPageHash(scope, relPath, before, after),
    };
    const applied = await applyWikiProposal(claimed, applyDeps, { onCommit: (r) => (commit = r) });
    return { claimed: true, commit, ...applied };
  } catch (err) {
    return { claimed: true, commit, outcome: "threw", reason: err instanceof Error ? err.message : String(err) };
  }
}
