/**
 * Hub drafts from the theme card (plan `muninn-theme-map-hub-drafts`, P2): one
 * click on a gap item or a drifting hub becomes one checked proposal in the
 * gardener gate. Two phases, so the route can answer its refusals at once and
 * run the model calls as a polled job:
 *
 *  - `planHubDraft` (no model call): the target, its kind, the inputs
 *    recomputed from the current files, and the dedup — a live `hub:` row for
 *    the same key (drifted ⇒ this run replaces it; else «Draft waiting»), and,
 *    for an update, any other live row holding the page (`heldBy`);
 *  - `runHubDraft`: the draft call → `normalizeDraftOutput` → resolve the
 *    target (gap only, before the second call is spent) → the check pass →
 *    citations cut to resolving pages → frontmatter keep and retention (updates
 *    only; a create gets `updated:` today) → `finalizeDraft`, whose
 *    persist inserts, or replaces the drifted row in one transaction.
 *
 * Rows are bot-keyed like the weekly gardener's: `kind` is the hub's own type
 * (drift) or `concept` (gap), `domain` is `life` under `life/`, and every
 * source doc is `{collection: "wiki:<name>", docId: <relPath>}`. No huginn
 * collection starts with `wiki:`, so applying one never removes a doc from the
 * weekly harvest.
 */

import path from "node:path";
import type { LivePageHolder, ReplaceDraftOutcome, InsertWikiProposalParams, WikiProposal, WikiProposalKind } from "../db/wiki-proposals.ts";
import type { WikiIndex } from "../wiki/store.ts";
import { getLog } from "../logging.ts";
import { sha256, todayOslo } from "../utils/date-hash.ts";
import type { ThemeMap, ThemeNeedsYou } from "../wiki/work-map/theme-schema.ts";
import { listingDrift } from "./apply.ts";
import { buildDraftPrompt, normalizeDraftOutput } from "./draft.ts";
import { finalizeDraft } from "./finalize-draft.ts";
import {
  checkRationale,
  frontmatterTitleOf,
  hubRetentionRefusal,
  hubSourceValues,
  keepHubFrontmatter,
  runHubCheck,
  settleHubCitations,
  stampHubUpdated,
} from "./hub-check.ts";
import { driftInputRels, gapInputRels, hubInputs, hubUpdatedDay, type HubInputPage } from "./hub-inputs.ts";
import { findStemTwin } from "./source-drafter.ts";
import { heldBy, heldMessage } from "./stale-proposals.ts";
import { expectedDir, sanitizeFilename } from "./target-resolve.ts";
import type { ClusterDomain, ClusterKind } from "./types.ts";

const log = getLog("gardener", "hub-draft");

/** The page types a hub draft writes (`ClusterKind`, what `shapeGate` takes). */
const HUB_KINDS: readonly string[] = ["concept", "entity"] satisfies ClusterKind[];

/** The topic key of a drift draft and of a gap draft. */
export const hubTopicKey = (relPath: string) => `hub:${relPath}`;
export function gapTopicKey(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `hub:gap:${slug || "untitled"}`;
}

/** What the click names: a drifting hub, or a gap item of the current map. */
export type HubDraftTarget = { kind: "drift"; relPath: string } | { kind: "gap"; item: ThemeNeedsYou };

export interface HubDraftDeps {
  /** The bot that owns the wiki's gardener: the rows' `bot_name`. */
  botName: string;
  /** The registry wiki name: the page-holder scope. */
  wiki: string;
  wikiDir: string;
  now: () => number;
  /** The wiki index, refreshed: inputs come from the current files. */
  getIndex: () => Promise<WikiIndex | null>;
  readText: (relPath: string) => Promise<string | null>;
  callDraft: (prompt: string, label: string) => Promise<string>;
  callCheck: (prompt: string, label: string) => Promise<string>;
  liveHolders: () => Promise<LivePageHolder[]>;
  liveHubRows: () => Promise<WikiProposal[]>;
  liveCreatesAt: (targetPath: string) => Promise<LivePageHolder[]>;
  insert: (params: InsertWikiProposalParams) => Promise<WikiProposal | null>;
  replace: (oldId: string, params: InsertWikiProposalParams) => Promise<ReplaceDraftOutcome>;
}

/** A refusal or an outcome, as the route answers it. */
export interface HubDraftAnswer {
  status: 200 | 409 | 422 | 500;
  body: Record<string, unknown>;
}

export interface HubDraftPlan {
  target: HubDraftTarget;
  topicKey: string;
  kind: ClusterKind;
  domain: ClusterDomain;
  mode: "create" | "update";
  /** The hub page (drift); unset for a gap until the draft names it. */
  relPath?: string;
  label: string;
  current: string | null;
  inputRels: string[];
  /** The drifted live `hub:` row this run replaces. */
  replaceId?: string;
  index: WikiIndex;
  lead: string;
}

const refuse = (status: HubDraftAnswer["status"], error: string, extra: Record<string, unknown> = {}): HubDraftAnswer => ({ status, body: { error, ...extra } });

function domainOf(relPath: string): ClusterDomain {
  return relPath.startsWith("life/") ? "life" : "ai";
}

/** The live `hub:` row for `topicKey`: replace it when drifted, else it waits. */
async function liveKeyRow(deps: HubDraftDeps, topicKey: string, index: WikiIndex): Promise<{ waiting: WikiProposal } | { replaceId?: string }> {
  const row = (await deps.liveHubRows()).find((r) => r.topicKey === topicKey);
  if (!row) return {};
  if (row.status !== "draft") return { waiting: row };
  const drifted = listingDrift(row, await deps.readText(row.targetPath), index);
  return drifted ? { replaceId: row.id } : { waiting: row };
}

/** Every check that needs no model call. */
export async function planHubDraft(map: ThemeMap, target: HubDraftTarget, deps: HubDraftDeps): Promise<HubDraftPlan | HubDraftAnswer> {
  const index = await deps.getIndex();
  if (!index) return refuse(500, "the wiki index could not be built");
  const pages = index.pages as readonly HubInputPage[];
  const nowMs = deps.now();

  if (target.kind === "drift") {
    const meta = index.pages.find((p) => p.relPath === target.relPath);
    if (!meta) return refuse(409, `${target.relPath} is no longer in the wiki`);
    if (!HUB_KINDS.includes(meta.type)) return refuse(409, `${target.relPath} is a ${meta.type} page; a hub draft writes concept and entity pages only`);
    const topicKey = hubTopicKey(target.relPath);
    const keyRow = await liveKeyRow(deps, topicKey, index);
    if ("waiting" in keyRow) return refuse(409, "a draft for this hub is already waiting in the Gardener", { proposalId: keyRow.waiting.id });
    const mine = new Set(keyRow.replaceId ? [keyRow.replaceId] : []);
    const held = heldBy(await deps.liveHolders(), target.relPath, mine);
    if (held) return refuse(409, heldMessage(held), { proposalId: held.id });
    const inputRels = driftInputRels(pages, index.outgoing, target.relPath, nowMs);
    const updated = hubUpdatedDay(meta);
    if (!inputRels.length) return refuse(409, `no sources since updated: ${updated ?? "(none)"}`);
    const current = await deps.readText(target.relPath);
    if (current === null) return refuse(409, `${target.relPath} cannot be read`);
    return {
      target,
      topicKey,
      kind: meta.type as ClusterKind,
      domain: domainOf(target.relPath),
      mode: "update",
      relPath: target.relPath,
      label: frontmatterTitleOf(current) || meta.title,
      current,
      inputRels,
      ...(keyRow.replaceId ? { replaceId: keyRow.replaceId } : {}),
      index,
      lead: `Hub drift: ${inputRels.length} source${inputRels.length === 1 ? "" : "s"} created since updated: ${updated}.`,
    };
  }

  const item = target.item;
  const topicKey = gapTopicKey(item.title);
  const keyRow = await liveKeyRow(deps, topicKey, index);
  if ("waiting" in keyRow) return refuse(409, "a draft for this gap is already waiting in the Gardener", { proposalId: keyRow.waiting.id });
  const inputRels = gapInputRels(pages, item.pages, nowMs);
  if (!inputRels.length) return refuse(409, "no sources for this gap are in the wiki");
  const theme = map.efforts.find((e) => e.id === item.effort);
  return {
    target,
    topicKey,
    kind: "concept",
    domain: theme?.domain === "life" ? "life" : "ai",
    mode: "create",
    label: item.title,
    current: null,
    inputRels,
    ...(keyRow.replaceId ? { replaceId: keyRow.replaceId } : {}),
    index,
    lead: `Gap: ${markerTitles(item.title, index)}${item.why ? ` — ${markerTitles(item.why, index)}` : ""}`,
  };
}

/** Map prose with each `⟦relPath⟧` marker read as its page's title, else its
 *  file stem, and ` · ` between back-to-back markers: the card's `proseText`
 *  rule, so the gate's plain-text rationale shows no raw marker. */
function markerTitles(text: string, index: WikiIndex): string {
  let out = "";
  let last = 0;
  for (const m of text.matchAll(/⟦([^⟦⟧]+)⟧/g)) {
    const gap = text.slice(last, m.index);
    out += last > 0 && gap.trim() === "" ? " · " : gap;
    out += index.resolveRelPath(m[1]!)?.title || path.posix.basename(m[1]!).replace(/\.[^.]+$/, "");
    last = m.index! + m[0].length;
  }
  return out + text.slice(last);
}

/** Where a gap draft's title lands, or the refusal naming what holds it. */
async function resolveGapTarget(plan: HubDraftPlan, title: string, deps: HubDraftDeps): Promise<{ targetPath: string } | HubDraftAnswer> {
  const { index } = plan;
  const owner = index.resolve(title);
  if (owner) return refuse(409, `"${title}" is already the page ${owner.relPath}`, { page: owner.relPath });
  const stem = sanitizeFilename(title);
  if (!stem) return refuse(422, `the draft's title "${title}" has no usable file name`);
  const targetPath = path.posix.join(expectedDir(plan.domain, "concept"), `${stem}.md`);
  const exact = index.resolveRelPath(targetPath);
  if (exact) return refuse(409, `${targetPath} already exists`, { page: exact.relPath });
  const twin = findStemTwin(index, stem, targetPath);
  if (twin) return refuse(409, `"${twin.title}" (${twin.relPath}) already owns the page name "${stem}"`, { page: twin.relPath });
  const creating = (await deps.liveCreatesAt(targetPath)).find((h) => h.id !== plan.replaceId);
  if (creating) return refuse(409, `a live Gardener draft already creates ${targetPath}`, { proposalId: creating.id });
  return { targetPath };
}

type PersistOutcome = ReplaceDraftOutcome | { outcome: "held"; holder: LivePageHolder; message: string };

/** A live row other than this run's own that holds `targetPath` now: any page
 *  holder (`heldBy`), and for a create the live create rows at the path. */
async function holderAtPersist(plan: HubDraftPlan, targetPath: string, deps: HubDraftDeps): Promise<{ holder: LivePageHolder; message: string } | undefined> {
  const mine = new Set(plan.replaceId ? [plan.replaceId] : []);
  const held = heldBy(await deps.liveHolders(), targetPath, mine);
  if (held) return { holder: held, message: heldMessage(held) };
  if (plan.mode !== "create") return undefined;
  const creating = (await deps.liveCreatesAt(targetPath)).find((h) => !mine.has(h.id));
  return creating ? { holder: creating, message: `a live Gardener draft already creates ${targetPath}` } : undefined;
}

/** The model calls and the persist. Never throws. */
export async function runHubDraft(plan: HubDraftPlan, deps: HubDraftDeps): Promise<HubDraftAnswer> {
  const props = { botName: deps.botName, topic: plan.topicKey };
  try {
    const inputs = await hubInputs({ wiki: deps.wiki, rels: plan.inputRels, pages: plan.index.pages as readonly HubInputPage[], readText: deps.readText });
    if (!inputs.read.length) return refuse(409, "none of the source pages could be read");
    const prompt = buildDraftPrompt({
      cluster: { topicKey: plan.topicKey, kind: plan.kind, domain: plan.domain, label: plan.label, docIds: [] },
      mode: plan.mode,
      docs: inputs.read,
      today: todayOslo(deps.now()),
      currentBody: plan.current,
      hub: { listed: inputs.listed },
    });
    let draft: string;
    try {
      draft = normalizeDraftOutput(await deps.callDraft(prompt, plan.label));
    } catch (err) {
      return refuse(500, `the draft call failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    let targetPath = plan.relPath ?? "";
    let expectedTitle = plan.label;
    if (plan.mode === "create") {
      const title = frontmatterTitleOf(draft);
      if (!title) return refuse(422, "the draft has no frontmatter title");
      const resolved = await resolveGapTarget(plan, title, deps);
      if ("status" in resolved) return resolved;
      targetPath = resolved.targetPath;
      expectedTitle = title;
    }

    const checked = await runHubCheck({ draft, current: plan.current, sources: inputs.read, expectedTitle, call: (p) => deps.callCheck(p, plan.label) });
    if (!checked.ok) {
      log.warn("Hub draft for {topic} refused by its check pass: {reason}", { ...props, reason: checked.reason });
      return refuse(422, checked.reason);
    }
    draft = checked.draft;

    // The current page's sources: every one survives, whatever its form.
    const existing = plan.current === null ? [] : hubSourceValues(plan.current);
    if (existing === null) return refuse(422, "the current page's sources: cannot be read whole");
    const today = todayOslo(deps.now());
    const cited = settleHubCitations(draft, {
      resolve: (t) => plan.index.resolve(t),
      existing,
    });
    if (!cited.ok) return refuse(422, cited.reason);
    if (cited.dropped.length) log.warn("Hub draft for {topic}: dropped source(s) that are no wiki page: {dropped}", { ...props, dropped: cited.dropped.join(" | ") });
    draft = cited.text;

    if (plan.mode === "update" && plan.current !== null) {
      const kept = keepHubFrontmatter(plan.current, draft, today);
      if (!kept.ok) return refuse(422, kept.reason);
      draft = kept.text;
      const lost = hubRetentionRefusal(plan.current, draft, (t) => plan.index.resolve(t));
      if (lost) return refuse(422, lost);
    } else draft = stampHubUpdated(draft, today);

    const result = await finalizeDraft<PersistOutcome>({
      draftText: draft,
      botName: deps.botName,
      topicKey: plan.topicKey,
      kind: plan.kind as WikiProposalKind & ClusterKind,
      domain: plan.domain,
      mode: plan.mode,
      targetPath,
      ...(plan.mode === "update" ? { existingRelPath: targetPath } : {}),
      baseHash: plan.current === null ? null : sha256(plan.current),
      wikiDir: deps.wikiDir,
      index: plan.index,
      sourceDocs: inputs.sourceDocs,
      // An update keeps its existing sources, resolving or not, and a hub's
      // sources: cite wiki pages only: nothing is relinked to URLs.
      keepSources: existing,
      appendSourceUrls: false,
      // Every input is a wiki page: nothing is pending ingestion.
      pendingCallout: false,
      rationale: checkRationale(
        `${plan.lead} Read ${inputs.read.length} in full, listed ${inputs.listed.length} of ${inputs.total}.${
          cited.dropped.length ? ` Dropped from sources: (no wiki page): ${cited.dropped.join("; ")}.` : ""
        }`,
        checked.findings,
      ),
      related: [],
      persist: async (params) => {
        // Re-checked here, not only in planHubDraft: a lint or Stale check card
        // can be seeded on the page during the model calls, and those writers
        // do not take the gardener lock.
        const held = await holderAtPersist(plan, targetPath, deps);
        if (held) return { outcome: "held", ...held };
        if (plan.replaceId) return deps.replace(plan.replaceId, params);
        const row = await deps.insert(params);
        return row ? { outcome: "drafted", row } : { outcome: "covered" };
      },
      log,
    });
    if (result.outcome === "refused") return refuse(422, result.reason);
    if (result.outcome === "insert-failed") {
      return refuse(500, `saving the draft failed: ${result.error instanceof Error ? result.error.message : String(result.error)}`);
    }
    const out = result.row;
    if (out.outcome === "held") return refuse(409, out.message, { proposalId: out.holder.id });
    if (out.outcome === "superseded_meanwhile") return refuse(409, "the draft this run replaces was settled meanwhile");
    if (out.outcome === "covered") return refuse(409, "another live draft took this key meanwhile");
    log.info("Hub draft {id} for {topic} → {path}", { ...props, id: out.row.id, path: targetPath });
    return {
      status: 200,
      body: { outcome: "drafted", proposalId: out.row.id, targetPath, replaced: plan.replaceId ?? null, findings: checked.findings.length },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error("Hub draft for {topic} failed: {error}", { ...props, error: message });
    return refuse(500, message);
  }
}
