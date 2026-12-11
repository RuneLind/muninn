/**
 * Hub drafts against the real `wiki_proposals` table (plan
 * `muninn-theme-map-hub-drafts`, P2): a redraft of a drifted `hub:` row
 * replaces it in one transaction and leaves one live row; once that row is
 * `stale`, a redraft inserts a new one. The model calls are injected fakes.
 */
import { describe, expect, test } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { sha256 } from "../utils/date-hash.ts";
import type { WikiIndex, WikiPageMeta } from "../wiki/store.ts";
import type { ThemeMap } from "../wiki/work-map/theme-schema.ts";
import { planHubDraft, runHubDraft, type HubDraftDeps } from "../gardener/hub-draft.ts";
import {
  approveWikiProposal,
  getWikiProposalById,
  insertWikiProposal,
  listAllWikiProposals,
  listLiveCreatesAtTarget,
  listLiveHubProposals,
  listLivePageHolders,
  markWikiProposalStale,
  replaceDraftProposal,
} from "./wiki-proposals.ts";

setupTestDb();

const NOW = Date.parse("2026-10-31T10:00:00Z");
const HUB = "concepts/Kites.md";
const HUB_TEXT = "---\ntype: concept\ntitle: Kites\nupdated: 2026-10-01\nsources: []\n---\n# Kites\n\nKites fly.\n\n## See also\n";
const DRAFT = HUB_TEXT.replace("updated: 2026-10-01", "updated: 2026-10-31").replace("Kites fly.", "Kites fly high.");

const MAP = {
  version: 1, kind: "themes", wiki: "jarvis", runAtMs: NOW, model: "m",
  coverage: { activeSources: 1, hubs: 1, driftHubs: 1, placed: 1, digestChars: 0, windowDays: 28, warnings: [], driftHubList: [{ relPath: HUB, updated: "2026-10-01", sinceUpdate: 2, links: 2 }] },
  summary: "", needsYou: [], themes: [], efforts: [], retired: [], loose: [],
} as ThemeMap;

function deps(): HubDraftDeps {
  const pages: WikiPageMeta[] = [{ relPath: HUB, name: "Kites", title: "Kites", type: "concept", domain: "ai", tags: [], aliases: [], updated: "2026-10-01" }];
  const outgoing = new Map<string, string[]>();
  const files: Record<string, string> = { [HUB]: HUB_TEXT };
  for (const i of [0, 1]) {
    pages.push({ relPath: `sources/s${i}.mdx`, name: `s${i}`, title: `Source ${i}`, type: "source", domain: "ai", tags: [], aliases: [], created: "2026-10-20" });
    outgoing.set(`sources/s${i}.mdx`, [HUB.toLowerCase()]);
    files[`sources/s${i}.mdx`] = `---\ntitle: Source ${i}\n---\nSource ${i}: kites fly high.`;
  }
  const index = { pages, outgoing, backlinks: new Map(), resolve: (t: string) => pages.find((p) => p.title === t), resolveRelPath: () => undefined, scannedAt: NOW, root: "/w" } as WikiIndex;
  return {
    botName: "jarvis", wiki: "jarvis", wikiDir: "/w", now: () => NOW,
    getIndex: async () => index,
    readText: async (r) => files[r] ?? null,
    callDraft: async () => DRAFT,
    callCheck: async () => `${DRAFT}\n\`\`\`json\n[]\n\`\`\``,
    liveHolders: () => listLivePageHolders("jarvis"),
    liveHubRows: () => listLiveHubProposals("jarvis"),
    liveCreatesAt: (t) => listLiveCreatesAtTarget("jarvis", t),
    insert: insertWikiProposal,
    replace: (oldId, params) => replaceDraftProposal(oldId, params),
  };
}

async function draftOnce() {
  const d = deps();
  const plan = await planHubDraft(MAP, { kind: "drift", relPath: HUB }, d);
  if ("status" in plan) throw new Error(JSON.stringify(plan.body));
  return runHubDraft(plan, d);
}

describe("hub draft persist", () => {
  test("a redraft of a drifted hub: row replaces it and leaves one live row; one of a stale row inserts a new one", async () => {
    // A row whose page changed since it was drafted: the gate marks it drifted.
    const old = await insertWikiProposal({ botName: "jarvis", topicKey: `hub:${HUB}`, kind: "concept", mode: "update", targetPath: HUB, baseHash: sha256("an older page"), draft: DRAFT, sourceDocs: [] });
    const first = await draftOnce();
    expect(first).toMatchObject({ status: 200, body: { replaced: old!.id } });
    expect((await getWikiProposalById(old!.id))?.status).toBe("stale");
    const live = (await listAllWikiProposals("jarvis")).filter((r) => r.status === "draft");
    expect(live.map((r) => r.id)).toEqual([first.body.proposalId as string]);
    expect(live[0]!.sourceDocs.map((s) => s.collection)).toEqual(["wiki:jarvis", "wiki:jarvis"]);

    // Not drifted: the next click waits on it instead of drafting.
    const waiting = await planHubDraft(MAP, { kind: "drift", relPath: HUB }, deps());
    expect(waiting).toMatchObject({ status: 409, body: { proposalId: first.body.proposalId } });

    // A stale row holds no live slot: a plain insert follows. (Stale is what an
    // Approve refused on drift leaves: draft → approved → stale.)
    await approveWikiProposal(first.body.proposalId as string);
    expect((await markWikiProposalStale(first.body.proposalId as string))?.status).toBe("stale");
    const second = await draftOnce();
    expect(second).toMatchObject({ status: 200, body: { replaced: null } });
    const all = await listAllWikiProposals("jarvis");
    expect(all).toHaveLength(3);
    expect(all.filter((r) => r.status === "draft").map((r) => r.id)).toEqual([second.body.proposalId as string]);
  });

  test("replaceDraftProposal without an attempt callback writes no attempt row", async () => {
    const old = await insertWikiProposal({ botName: "jarvis", topicKey: "hub:gap:x", kind: "concept", mode: "create", targetPath: "concepts/X.md", draft: "d", sourceDocs: [] });
    const out = await replaceDraftProposal(old!.id, { botName: "jarvis", topicKey: "hub:gap:x", kind: "concept", mode: "create", targetPath: "concepts/X.md", draft: "d2", sourceDocs: [] });
    expect(out.outcome).toBe("drafted");
    expect((await listLiveCreatesAtTarget("jarvis", "concepts/X.md")).map((h) => h.topicKey)).toEqual(["hub:gap:x"]);
  });
});
