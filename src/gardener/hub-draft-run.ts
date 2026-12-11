/**
 * The production seams of a hub draft (`hub-draft.ts`): the refreshed wiki
 * index, page reads confined to the wiki root, the DB reads and writes, and
 * the two model calls through the fenced one-shot seam (`runFencedOneShot`),
 * since both drafts are read from the call's RETURN TEXT.
 */

import path from "node:path";
import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import { runFencedOneShot } from "../core/fenced-one-shot.ts";
import {
  insertWikiProposal,
  listLiveCreatesAtTarget,
  listLiveHubProposals,
  listLivePageHolders,
  replaceDraftProposal,
} from "../db/wiki-proposals.ts";
import { getWikiIndex } from "../wiki/store.ts";
import type { HubDraftDeps } from "./hub-draft.ts";

/** Per model call; a draft plus its check stays near the plan's ~10 min. */
export const HUB_DRAFT_CALL_TIMEOUT_MS = 5 * 60_000;

/** The trace and `/agents` identity of the two calls. */
export const HUB_DRAFT_ONESHOT_IDENTITY = {
  platform: "capture",
  kind: "capture",
  phase: "drafting",
  sourcePage: "/wiki/gardener",
  source: "hub-draft",
} as const;

/** Read a page by its wiki-relative path; null outside the root or on any error. */
export async function readWikiRel(root: string, relPath: string): Promise<string | null> {
  const abs = path.resolve(root, relPath);
  if (abs !== root && !abs.startsWith(path.resolve(root) + path.sep)) return null;
  try {
    return await Bun.file(abs).text();
  } catch {
    return null;
  }
}

export function defaultHubDraftDeps(config: Config, bot: BotConfig, wiki: string, root: string): HubDraftDeps {
  const call = (stage: "draft" | "check") => async (prompt: string, label: string) => {
    const exec = await runFencedOneShot({
      traceName: `hub-draft:${stage}`,
      platform: HUB_DRAFT_ONESHOT_IDENTITY.platform,
      kind: HUB_DRAFT_ONESHOT_IDENTITY.kind,
      phase: HUB_DRAFT_ONESHOT_IDENTITY.phase,
      runName: `${stage === "draft" ? "Hub draft" : "Hub check"}: ${label}`.slice(0, 120),
      sourcePage: HUB_DRAFT_ONESHOT_IDENTITY.sourcePage,
      source: HUB_DRAFT_ONESHOT_IDENTITY.source,
      prompt,
      config,
      botConfig: bot,
      timeoutMs: HUB_DRAFT_CALL_TIMEOUT_MS,
      startAttrs: { title: label, stage },
    });
    return exec.result;
  };
  return {
    botName: bot.name,
    wiki,
    wikiDir: root,
    now: () => Date.now(),
    getIndex: () => getWikiIndex({ root, refresh: true }),
    readText: (rel) => readWikiRel(root, rel),
    callDraft: call("draft"),
    callCheck: call("check"),
    liveHolders: () => listLivePageHolders(wiki),
    liveHubRows: () => listLiveHubProposals(wiki),
    liveCreatesAt: (targetPath) => listLiveCreatesAtTarget(wiki, targetPath),
    insert: (params) => insertWikiProposal(params),
    replace: (oldId, params) => replaceDraftProposal(oldId, params),
  };
}
