/**
 * The post-draft sequence a drafted page goes through before it becomes a
 * `wiki_proposals` row: shape gate, alias-hijack strip, `sources:` repair,
 * body-link containment, the optional pending-ingestion callout, the
 * related-pages pick, then the insert.
 *
 * Extracted from the weekly gardener runner so a second caller (the hub-draft
 * route) runs the exact same containment. The caller keeps the model call and
 * `normalizeDraftOutput`; `sourceDocs` is the caller's, never derived here.
 */

import type { WikiIndex } from "../wiki/store.ts";
import { parseFrontmatter } from "../wiki/store.ts";
import type {
  InsertWikiProposalParams,
  WikiProposal,
  WikiProposalKind,
  WikiProposalMode,
  WikiProposalSourceDoc,
} from "../db/wiki-proposals.ts";
import type { ClusterDomain } from "./types.ts";
import {
  appendPendingIngestionCallout,
  containDraftBodyLinks,
  isHttpUrl,
  normalizeFrontmatterScalars,
  replaceUnresolvedSourceLinks,
  shapeGate,
  stripOwnedAliases,
} from "./draft.ts";
import { getLog } from "../logging.ts";

type Logger = ReturnType<typeof getLog>;

/** The comparison key of a `sources:` value: a wikilink by its target (label
 *  aside, case-folded), anything else by its trimmed text. */
export function sourceValueKey(value: string): string {
  const v = value.trim();
  const m = /^\[\[([^\[\]|]+)(?:\|[^\[\]]*)?\]\]$/.exec(v);
  return m ? `wl:${m[1]!.trim().toLowerCase()}` : `lit:${v}`;
}

export interface FinalizeDraftParams<R = WikiProposal | null> {
  /** The model's page, already through `normalizeDraftOutput`. */
  draftText: string;
  botName: string;
  /** Proposal topic key; also the `topic` property on every log line. */
  topicKey: string;
  kind: WikiProposalKind;
  domain: ClusterDomain;
  mode: WikiProposalMode;
  targetPath: string;
  /** The page an update rewrites: exact-path confinement and its own aliases kept. */
  existingRelPath?: string;
  baseHash: string | null;
  wikiDir: string;
  index: WikiIndex | null;
  sourceDocs: WikiProposalSourceDoc[];
  /** Append the "Source pending ingestion" callout for source docs with no public URL. */
  pendingCallout: boolean;
  rationale: string | null;
  /**
   * `sources:` values (`[[Title]]`, a URL, a plain literal) the source-link
   * repair keeps as they are even when unresolved or not http: a hub update's
   * existing items, which it may never drop or replace. Compared by
   * `sourceValueKey`. Absent (the weekly runner), every item is repaired.
   */
  keepSources?: readonly string[];
  /**
   * Whether an unresolved `[[…]]` item is replaced by the source docs' URLs.
   * Default true (the weekly runner). A hub draft passes false: its `sources:`
   * cite wiki pages only, so an unresolved item is dropped, never backfilled.
   */
  appendSourceUrls?: boolean;
  /** Possibly-related existing pages; the first three become `related_pages`. */
  related: { title: string }[];
  /**
   * The persist seam, which ends the sequence. The weekly runner passes
   * `insertWikiProposal` (its result: the row, or null on a live-topic
   * conflict); the hub-draft route passes an insert or a `replaceDraftProposal`
   * and gets that call's own result back.
   */
  persist: (params: InsertWikiProposalParams) => Promise<R>;
  /** The caller's logger, so its log category stays the same. */
  log: Logger;
}

export type FinalizeDraftResult<R = WikiProposal | null> =
  /** `row` is the persist seam's result: for an insert, null when a live
   *  proposal for the topic already exists. */
  | { outcome: "inserted"; row: R }
  | { outcome: "refused"; reason: string }
  | { outcome: "insert-failed"; error: unknown };

export async function finalizeDraft<R = WikiProposal | null>(p: FinalizeDraftParams<R>): Promise<FinalizeDraftResult<R>> {
  const { botName, topicKey, index, log } = p;
  // Quote the frontmatter values a strict YAML parser would misread, before
  // anything else reads the page. `replaceUnresolvedSourceLinks` below rewrites
  // `sources:` (and leaves the scalar wikilink form to it), so a second pass
  // runs again just before the insert.
  const draftText = normalizeFrontmatterScalars(p.draftText, {
    log,
    props: { botName, topic: topicKey },
    relinkPending: true,
  }).draft;

  const gate = shapeGate(draftText, {
    kind: p.kind,
    targetPath: p.targetPath,
    wikiDir: p.wikiDir,
    domain: p.domain,
    existingRelPath: p.existingRelPath,
  });
  if (!gate.ok) {
    log.warn("Gardener draft dropped for topic {topic}: {reason}", {
      botName,
      topic: topicKey,
      reason: gate.reason,
    });
    return { outcome: "refused", reason: gate.reason ?? "shape gate refused" };
  }

  // Alias-hijack guard: drop aliases another page already owns, so a new
  // page can't steal wikilink resolution from the canonical one.
  const dealiased = stripOwnedAliases(draftText, {
    index,
    selfRelPath: p.existingRelPath,
  });
  if (dealiased.stripped.length > 0) {
    log.warn("Gardener draft for {topic}: stripped alias(es) owned by other pages: {aliases}", {
      botName,
      topic: topicKey,
      aliases: dealiased.stripped.join(", "),
    });
  }

  // Source-link guard: replace unresolved `[[source page]]` refs in the
  // frontmatter `sources:` list with the source docs' real URLs — the drafter
  // can't see which source pages exist, so an invented ref is a broken link.
  // Only PUBLIC (http/https) URLs may be appended into `sources:`: huginn stores
  // a machine-local `file://…` path for a not-yet-ingested local doc, and
  // filtering it here (and again inside replaceUnresolvedSourceLinks) stops that
  // path leaking into a shipped page's citation trail.
  const sourceUrls = p.appendSourceUrls === false ? [] : p.sourceDocs.map((d) => d.url).filter((u): u is string => isHttpUrl(u));
  const keepKeys = new Set((p.keepSources ?? []).map(sourceValueKey));
  const relinked = replaceUnresolvedSourceLinks(dealiased.draft, {
    index,
    urls: sourceUrls,
    ...(keepKeys.size > 0 ? { keep: (v: string) => keepKeys.has(sourceValueKey(v)) } : {}),
  });
  if (relinked.replaced.length > 0) {
    log.warn("Gardener draft for {topic}: replaced unresolved source link(s) with URLs: {links}", {
      botName,
      topic: topicKey,
      links: relinked.replaced.join(", "),
    });
  }
  if (relinked.droppedLiterals.length > 0) {
    // Model-authored non-http(s) literals (e.g. a file:// path copied from a
    // summary header) dropped from `sources:` — the pending-ingestion callout
    // below names the affected docs, so the citation stays honest.
    log.warn("Gardener draft for {topic}: dropped non-http(s) source literal(s): {literals}", {
      botName,
      topic: topicKey,
      literals: relinked.droppedLiterals.join(", "),
    });
  }
  if (relinked.unwritable.length > 0) {
    // A value no quoting holds in a flow list: left out of `sources:` so it
    // cannot merge the items after it. Only an appended cluster URL is still
    // in the proposal row's sourceDocs; a model-written URL or a resolved link
    // left out here survives only in this log line.
    log.warn("Gardener draft for {topic}: left out source(s) no YAML quoting holds: {values}", {
      botName,
      topic: topicKey,
      values: relinked.unwritable.join(" | "),
    });
  }

  // Body-link containment: de-link unresolvable body `[[wikilinks]]` to bold.
  // With a NULL index we can't tell resolvable from phantom, so containment is
  // SKIPPED rather than de-linking a whole draft on an index outage. selfTitle
  // comes from the draft's own frontmatter so an update-mode page linking
  // itself is de-linked too.
  let containedDraft = relinked.draft;
  let containedLinks: string[] = [];
  if (index) {
    const fm = parseFrontmatter(containedDraft);
    const selfTitle = Array.isArray(fm.title) ? fm.title[0] : fm.title;
    const contained = containDraftBodyLinks(containedDraft, {
      resolve: index.resolve,
      selfTitle,
    });
    containedDraft = contained.draft;
    containedLinks = contained.delinked;
    if (containedLinks.length > 0) {
      log.warn("Gardener draft for {topic}: de-linked unresolvable body link(s): {links}", {
        botName,
        topic: topicKey,
        links: containedLinks.join(", "),
      });
    }
  } else {
    log.warn("Gardener draft for {topic}: null wiki index — skipping body-link containment", {
      botName,
      topic: topicKey,
    });
  }

  // Pending-ingestion callout (after containment, before insert): one callout
  // listing every source doc with no public URL. A no-op when every doc has one.
  let finalDraft = containedDraft;
  if (p.pendingCallout) {
    const pendingDocs = p.sourceDocs.filter((d) => !isHttpUrl(d.url));
    finalDraft = appendPendingIngestionCallout(containedDraft, pendingDocs);
    if (pendingDocs.length > 0) {
      log.info("Gardener draft for {topic}: {count} source(s) pending ingestion (no public URL)", {
        botName,
        topic: topicKey,
        count: pendingDocs.length,
      });
    }
  }

  // The top-3 related existing pages (titles resolved to relPaths where the
  // index can) — the apply-time wire stage adds inbound See-also links from them.
  const relatedPages = p.related.slice(0, 3).map((r) => {
    const page = index?.resolve(r.title);
    return page ? { title: r.title, relPath: page.relPath } : { title: r.title };
  });

  // Second pass over what the steps above wrote into `sources:` (an appended URL,
  // a relinked line): the stored frontmatter agrees under both parsers, or the
  // values it cannot fix are logged.
  finalDraft = normalizeFrontmatterScalars(finalDraft, { log, props: { botName, topic: topicKey } }).draft;

  try {
    const row = await p.persist({
      botName,
      topicKey,
      kind: p.kind,
      mode: p.mode,
      targetPath: p.targetPath,
      baseHash: p.baseHash,
      draft: finalDraft.trim(),
      sourceDocs: p.sourceDocs,
      rationale: p.rationale,
      containedLinks: containedLinks.length > 0 ? { delinked: containedLinks } : null,
      relatedPages,
    });
    return { outcome: "inserted", row };
  } catch (error) {
    return { outcome: "insert-failed", error };
  }
}
