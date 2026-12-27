/**
 * Add a just-captured source page to the wiki with no click (plan
 * `muninn-gardener-auto-apply`, PR 3). Off unless the bot's `gardener.autoApply`
 * lists the capture's collection.
 *
 * A draft that is not added stays in the review queue, or goes back to it, with
 * the reason in `auto_meta.held`. It never ends as `stale` or `error`. A row a
 * restart left half done is finished by the next capture; nothing runs at boot.
 */
import type { BotConfig } from "../bots/config.ts";
import path from "node:path";
import { getSummaryFactcheckMark } from "../db/summary-factchecks.ts";
import {
  addAutoPageHash,
  claimAutoAdd,
  getWikiProposalById,
  holdAutoAdd,
  listOtherRowsForAutoAdd,
  markWikiProposalApplied,
  releaseAutoAdd,
  saveAutoPageHash,
  takeStrandedAutoAdd,
  type OtherProposalRow,
  type WikiProposal,
} from "../db/wiki-proposals.ts";
import { getLog } from "../logging.ts";
import { docIdFromUrl, normalizeUrl } from "../wiki/ingest-backlog.ts";
import { normalizeRelPath } from "../wiki/rel-path.ts";
import { getWikiIndex, parseFrontmatter, wikilinkPathKeys, wikiPageStem, type WikiIndex } from "../wiki/store.ts";
import { draftTitle } from "./apply.ts";
import { unusualDraft } from "./auto-add-rules.ts";
import { runApproval, type ApprovalDeps } from "./approve.ts";
import { isHttpUrl } from "./draft.ts";
import { titleLinkGoes } from "./undo.ts";
import { linksTo } from "./unlink.ts";

const log = getLog("gardener", "auto-add");

/** A claim older than this was left by a restart: an apply takes seconds. */
export const STRANDED_AFTER_MS = 10 * 60 * 1000;

export interface AutoAddDeps {
  now: () => number;
  getRow: (id: string) => Promise<WikiProposal | null>;
  otherRows: (botName: string, id: string) => Promise<OtherProposalRow[]>;
  claim: (id: string, addedAt: number) => Promise<WikiProposal | null>;
  takeStranded: (botName: string, now: number, before: number) => Promise<WikiProposal | null>;
  hold: (id: string, reason: string, at: number) => Promise<boolean>;
  release: (id: string, addedAt: number, reason: string, at: number) => Promise<boolean>;
  markApplied: (id: string) => Promise<WikiProposal | null>;
  approval: Pick<ApprovalDeps, "readFactcheckMark" | "addLinkedPageHash"> & {
    saveOwnPageHash: (id: string, hash: string, addedAt: number) => Promise<boolean>;
  };
}

export const DEFAULT_AUTO_ADD_DEPS: AutoAddDeps = {
  now: () => Date.now(),
  getRow: getWikiProposalById,
  otherRows: listOtherRowsForAutoAdd,
  claim: claimAutoAdd,
  takeStranded: takeStrandedAutoAdd,
  hold: holdAutoAdd,
  release: releaseAutoAdd,
  markApplied: (id) => markWikiProposalApplied(id),
  approval: { readFactcheckMark: getSummaryFactcheckMark, saveOwnPageHash: saveAutoPageHash, addLinkedPageHash: addAutoPageHash },
};

export type AutoAddOutcome =
  /** The switch is off, or the capture made no draft. */
  | { outcome: "off" }
  | { outcome: "added"; path: string }
  /** The draft waits in the queue, with this reason on it. */
  | { outcome: "held"; reason: string }
  /** Someone else settled or claimed the row first, so nothing was changed. */
  | { outcome: "taken" };

/** After a capture: finish what a restart left, then add the draft the capture
 *  made. `id` is null when it made none. */
export async function autoAddCaptured(bot: BotConfig, id: string | null, deps: AutoAddDeps = DEFAULT_AUTO_ADD_DEPS): Promise<AutoAddOutcome> {
  if (!bot.wikiDir || !bot.gardener?.autoApply) return { outcome: "off" };
  // First, so that the new page's «See also» line cannot change a half-done page.
  try {
    await finishStranded(bot, deps);
  } catch (err) {
    log.warn("Could not finish a page an earlier run left half done: {error}", { botName: bot.name, error: errMsg(err) });
  }
  return id === null ? { outcome: "off" } : addDraft(bot, id, deps);
}

async function addDraft(bot: BotConfig, id: string, deps: AutoAddDeps): Promise<AutoAddOutcome> {
  const row = await deps.getRow(id);
  if (!row || row.status !== "draft") return { outcome: "taken" };
  const reason = await holdReason(bot, row, deps);
  if (reason) return hold(row, reason, deps);

  const addedAt = deps.now();
  const result = await runApproval(row, approvalDeps(bot, addedAt, deps, (rowId) => deps.claim(rowId, addedAt)));
  // A lost claim too: `hold` changes only a draft, so it leaves what the other did.
  if (!result.claimed) return hold(row, result.reason, deps);
  return settle(row, addedAt, result, deps);
}

const approvalDeps = (bot: BotConfig, addedAt: number, deps: AutoAddDeps, claim: ApprovalDeps["claim"]): ApprovalDeps => ({
  ...deps.approval,
  saveOwnPageHash: (id, hash) => deps.approval.saveOwnPageHash(id, hash, addedAt),
  getBots: () => [bot],
  claim,
});

/**
 * Finish the rows an earlier run claimed and never settled. A row with no saved
 * hash wrote no page, so it goes through every check again as a new draft. With
 * a hash it is applied again, and the apply refuses a page that is gone or that
 * someone has changed.
 */
async function finishStranded(bot: BotConfig, deps: AutoAddDeps): Promise<void> {
  for (;;) {
    const now = deps.now();
    const row = await deps.takeStranded(bot.name, now, now - STRANDED_AFTER_MS);
    if (!row?.autoMeta) return;
    const { addedAt, hashes } = row.autoMeta;
    log.info("Finishing {path}, which an earlier run left half done", { botName: bot.name, path: row.targetPath });
    if (hashes.length === 0) {
      if (await deps.release(row.id, addedAt, "Muninn stopped before it added the page", deps.now())) await addDraft(bot, row.id, deps);
    } else {
      const result = await finish(bot, row, addedAt, deps);
      // Kept as claimed, with its hashes: a later capture finishes it.
      if ("git" in result && result.git) log.warn("{path} stays half done: {reason}", { botName: bot.name, path: row.targetPath, reason: result.reason });
      else await settle(row, addedAt, result, deps);
    }
  }
}

/** Apply a half-done row again. An apply that was ahead in the write queue can
 *  have put a «See also» line on the page, with a hash this row was read before. */
async function finish(bot: BotConfig, row: WikiProposal, addedAt: number, deps: AutoAddDeps): Promise<Attempt> {
  for (let current = row; ; ) {
    const result = await runApproval(current, { ...approvalDeps(bot, addedAt, deps, async () => null), onlyIfPageExists: true });
    if (result.outcome !== "stale") return result;
    const fresh = await deps.getRow(row.id);
    if (fresh?.autoMeta?.addedAt !== addedAt || fresh.autoMeta.hashes.join() === current.autoMeta?.hashes.join()) return result;
    current = fresh;
  }
}

type Attempt = Awaited<ReturnType<typeof runApproval>>;

async function settle(row: WikiProposal, addedAt: number, result: Attempt, deps: AutoAddDeps): Promise<AutoAddOutcome> {
  if (result.outcome !== "applied") {
    const reason = result.outcome === "stale" ? `Another page stands at ${row.targetPath}, or this one was changed before muninn had finished` : result.reason;
    return release(row, addedAt, reason, deps);
  }
  const commit = result.claimed ? result.commit : undefined;
  if (commit && !commit.committed && commit.reason !== "nothing-to-commit") {
    log.warn("Added {path} without a review, but it is not committed: {reason}", { botName: row.botName, path: row.targetPath, reason: commit.reason });
  }
  if (!(await deps.markApplied(row.id))) return { outcome: "taken" };
  log.info("Added {path} without a review", { botName: row.botName, id: row.id, path: row.targetPath });
  return { outcome: "added", path: row.targetPath };
}

async function hold(row: WikiProposal, reason: string, deps: AutoAddDeps): Promise<AutoAddOutcome> {
  return (await deps.hold(row.id, reason, deps.now())) ? { outcome: "held", reason } : { outcome: "taken" };
}

async function release(row: WikiProposal, addedAt: number, reason: string, deps: AutoAddDeps): Promise<AutoAddOutcome> {
  return (await deps.release(row.id, addedAt, reason, deps.now())) ? { outcome: "held", reason } : { outcome: "taken" };
}

/** Why this draft waits for a person, before the checks Approve runs. */
async function holdReason(bot: BotConfig, row: WikiProposal, deps: AutoAddDeps): Promise<string | null> {
  const doc = row.sourceDocs[0];
  if (row.kind !== "source" || row.mode !== "create" || !row.targetPath.startsWith("sources/")) {
    return "Only new pages under sources/ are added without a review";
  }
  if (!doc || !bot.gardener!.autoApply!.collections.includes(doc.collection)) {
    return `Captures from ${doc?.collection ?? "an unknown source"} are not added without a review`;
  }

  const others = await deps.otherRows(row.botName, row.id);
  const source = sourceKey(doc.url);
  const sameSource = (o: OtherProposalRow) =>
    o.kind === "source" &&
    o.sourceDocs.some((d) => (d.collection === doc.collection && d.docId === doc.docId) || (source !== null && sourceKey(d.url) === source));
  const earlier = others.find(sameSource);
  if (earlier) return `There is an earlier draft from the same source (${earlier.targetPath}, ${earlier.status})`;
  const isLive = (o: OtherProposalRow) => o.status === "draft" || o.status === "approved";
  if (others.some((o) => isLive(o) && o.targetPath.toLowerCase() === row.targetPath.toLowerCase())) {
    return "Another draft for the same page is waiting";
  }

  const unusual = unusualDraft(row);
  if (unusual) return unusual;

  // What follows are pages undo would refuse to take out again.
  const title = draftTitle(row);
  if (!titleLinkGoes(title, row.targetPath, () => row.targetPath)) return "A link to a page with this title could not be undone";
  let index: WikiIndex | null = null;
  try {
    index = await getWikiIndex({ root: bot.wikiDir!, refresh: true });
  } catch (err) {
    log.warn("Wiki index build failed: {error}", { botName: bot.name, error: errMsg(err) });
  }
  if (!index) return "The wiki could not be read";
  const names = new Set([title, wikiPageStem(row.targetPath)].map(nameKey));
  const holder = index.pages.find((p) => [p.name, p.title, ...p.aliases].some((n) => names.has(nameKey(n))));
  if (holder) return `${holder.relPath} already uses the name of this page`;
  const waiting = await pageWaitingFor(row, bot.wikiDir!, index);
  return waiting && `${waiting} already links to a page with this name, which did not exist until now`;
}

/** A page with a link that leads nowhere today and would lead to the new page. */
export async function pageWaitingFor(row: WikiProposal, wikiDir: string, index: WikiIndex): Promise<string | null> {
  const target = row.targetPath;
  const aliases = [parseFrontmatter(row.draft).aliases ?? []].flat();
  // As the wiki's index would register and look them up.
  const key = (name: string) => name.trim().toLowerCase();
  const names = new Set([draftTitle(row), wikiPageStem(target), ...aliases].map(key));
  const isNew = (name: string) => names.has(key(name)) || wikilinkPathKeys(name).includes(normalizeRelPath(target));
  const resolve = (name: string) => index.resolve(name)?.relPath ?? (isNew(name) ? target : undefined);
  const pages = [...index.pages, ...(index.shadowed ?? [])].map((p) => p.relPath).filter((p) => /\.mdx?$/.test(p) && p !== "log.md");
  for (const relPath of pages) {
    const text = await Bun.file(path.join(wikiDir, relPath)).text().catch(() => "");
    if (linksTo(text, { relPath, target, resolve })) return relPath;
  }
  return null;
}

/**
 * What two captures of one source share. The post or video id when the URL has
 * one, else host and path, since a query often only says where the link was
 * shared. Pages that differ only in their query (`item?id=`) then count as one
 * source and wait for a review, which is the safe mistake.
 */
function sourceKey(url: string): string | null {
  if (!isHttpUrl(url)) return null;
  const id =
    docIdFromUrl(url) ??
    url.match(/\/article\/(\d{15,20})/)?.[1] ??
    url.match(/youtube(?:-nocookie)?\.com\/(?:live|embed)\/([\w-]{11})/)?.[1];
  if (id) return id;
  try {
    const { hostname, pathname } = new URL(url);
    return hostname.replace(/^www\./, "") + pathname.replace(/\/+$/, "");
  } catch {
    return normalizeUrl(url);
  }
}

const nameKey = (name: string) => name.normalize("NFC").toLowerCase();

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
