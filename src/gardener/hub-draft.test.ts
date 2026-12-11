/**
 * Hub drafts (plan `muninn-theme-map-hub-drafts`, P2): the plan's refusals, the
 * order draft → resolve → check → keep → retention → finalize, and the persist
 * that inserts or replaces. Every seam is injected: no model, no DB, no disk.
 */
import { describe, expect, test } from "bun:test";
import type { InsertWikiProposalParams, LivePageHolder, WikiProposal } from "../db/wiki-proposals.ts";
import type { WikiIndex, WikiPageMeta } from "../wiki/store.ts";
import { sha256 } from "../utils/date-hash.ts";
import type { ThemeMap, ThemeNeedsYou } from "../wiki/work-map/theme-schema.ts";
import { gapTopicKey, hubTopicKey, planHubDraft, runHubDraft, type HubDraftDeps, type HubDraftPlan } from "./hub-draft.ts";

const NOW = Date.parse("2026-10-31T10:00:00Z");
const HUB = "concepts/Kites.md";

function page(relPath: string, over: Partial<WikiPageMeta> = {}): WikiPageMeta {
  const name = relPath.split("/").pop()!.replace(/\.mdx?$/, "");
  return { relPath, name, title: name, type: "concept", domain: relPath.startsWith("life/") ? "life" : "ai", tags: [], aliases: [], ...over };
}

const HUB_TEXT = `---
type: concept
title: Kites
aliases: [Kite]
created: 2026-01-01
updated: 2026-10-01
tags: [flight]
sources: ["[[Old Source]]"]
---
# Kites

Kites fly.

## History
Old text.

## See also
- [[Wind]]
`;

/** `n` sources created after the hub's update, linking it, plus Wind. */
function fixture(n: number, extra: WikiPageMeta[] = []) {
  const pages: WikiPageMeta[] = [page(HUB, { updated: "2026-10-01", aliases: ["Kite"] }), page("concepts/Wind.md"), page("sources/Old Source.mdx", { type: "source", created: "2025-01-01" }), page("analyses/Survey.md", { type: "analysis" }), ...extra];
  const outgoing = new Map<string, string[]>();
  const files: Record<string, string> = { [HUB]: HUB_TEXT, "concepts/Wind.md": "---\ntitle: Wind\n---\n# Wind\n" };
  for (let i = 0; i < n; i++) {
    const rel = `sources/s${String(i).padStart(3, "0")}.mdx`;
    pages.push(page(rel, { type: "source", title: `Source ${i}`, created: `2026-10-${String(4 + (i % 27)).padStart(2, "0")}`, tags: ["kites"], url: `https://e.x/${i}` }));
    outgoing.set(rel.toLowerCase(), [HUB.toLowerCase(), "analyses/survey.md"]);
    files[rel] = `---\ntitle: Source ${i}\n---\n# Source ${i}\n\nSource ${i} says kites rise. ${"more ".repeat(1200)}`;
  }
  const byName = new Map<string, WikiPageMeta>();
  for (const p of pages) {
    byName.set(p.title.toLowerCase(), p);
    for (const a of p.aliases) byName.set(a.toLowerCase(), p);
  }
  const index = {
    pages,
    outgoing,
    backlinks: new Map(),
    resolve: (t: string) => byName.get(t.toLowerCase()),
    resolveRelPath: (r: string) => pages.find((p) => p.relPath.toLowerCase() === r.toLowerCase()),
    scannedAt: NOW,
    root: "/w",
  } as WikiIndex;
  return { index, files };
}

function themeMap(needsYou: ThemeNeedsYou[] = []): ThemeMap {
  return {
    version: 1, kind: "themes", wiki: "jarvis", runAtMs: NOW, model: "m",
    coverage: { activeSources: 0, hubs: 0, driftHubs: 1, placed: 0, digestChars: 0, windowDays: 28, warnings: [], driftHubList: [{ relPath: HUB, updated: "2026-10-01", sinceUpdate: 20, links: 20 }] },
    summary: "", needsYou, themes: [], retired: [], loose: [],
    efforts: [{ id: "life-t", name: "L", oneLine: "", state: "steady", domain: "life", pages: [], hubs: [], readFirst: [], takeaway: "", disagreement: "", confidence: 1, related: [], weekly: [], trend: { recent: 0, earlier: 0 } }],
  };
}

const UPDATED_DRAFT = HUB_TEXT.replace("updated: 2026-10-01", "updated: 2026-10-31")
  .replace('sources: ["[[Old Source]]"]', 'sources: ["[[Source 0]]"]')
  .replace("aliases: [Kite]", "aliases: []")
  .replace("Kites fly.", "Kites fly.\nKites rise, say the sources.");
const checkReply = (page: string, json = '[{"claim":"Kites rise","verdict":"supported","change":""}]') => `${page}\n\n\`\`\`json\n${json}\n\`\`\``;

function deps(over: Partial<HubDraftDeps> = {}, fx = fixture(25)) {
  const calls = { draft: [] as string[], check: [] as string[], inserted: [] as InsertWikiProposalParams[], replaced: [] as { oldId: string; params: InsertWikiProposalParams }[] };
  const d: HubDraftDeps = {
    botName: "jarvis",
    wiki: "jarvis",
    wikiDir: "/w",
    now: () => NOW,
    getIndex: async () => fx.index,
    readText: async (r) => fx.files[r] ?? null,
    callDraft: async (p) => {
      calls.draft.push(p);
      return UPDATED_DRAFT;
    },
    callCheck: async (p) => {
      calls.check.push(p);
      return checkReply(UPDATED_DRAFT);
    },
    liveHolders: async () => [],
    liveHubRows: async () => [],
    liveCreatesAt: async () => [],
    insert: async (params) => {
      calls.inserted.push(params);
      return { id: "new-row", ...params } as unknown as WikiProposal;
    },
    replace: async (oldId, params) => {
      calls.replaced.push({ oldId, params });
      return { outcome: "drafted", row: { id: "new-row" } as WikiProposal };
    },
    ...over,
  };
  return { d, calls, fx };
}

function liveRow(over: Partial<WikiProposal>): WikiProposal {
  return {
    id: "old-row", botName: "jarvis", wikiName: null, topicKey: hubTopicKey(HUB), groupKey: null, lintMeta: null, kind: "concept", mode: "update",
    targetPath: HUB, baseHash: sha256(HUB_TEXT), draft: UPDATED_DRAFT, sourceDocs: [], rationale: null, containedLinks: null, relatedPages: null,
    status: "draft", createdAt: NOW, resolvedAt: null, ...over,
  };
}

async function plan(d: HubDraftDeps, target: Parameters<typeof planHubDraft>[1], map = themeMap()): Promise<HubDraftPlan> {
  const p = await planHubDraft(map, target, d);
  if ("status" in p) throw new Error(`refused: ${JSON.stringify(p)}`);
  return p;
}

describe("planHubDraft", () => {
  test("refuses with 409: no sources since updated:, a non-concept/entity hub, a page gone", async () => {
    const { d } = deps({}, fixture(0));
    expect(await planHubDraft(themeMap(), { kind: "drift", relPath: HUB }, d)).toEqual({ status: 409, body: { error: "no sources since updated: 2026-10-01" } });
    const { d: d2 } = deps();
    expect(await planHubDraft(themeMap(), { kind: "drift", relPath: "analyses/Survey.md" }, d2)).toMatchObject({ status: 409, body: { error: expect.stringContaining("analysis page") } });
    expect(await planHubDraft(themeMap(), { kind: "drift", relPath: "concepts/Gone.md" }, d2)).toMatchObject({ status: 409 });
  });

  test("a live hub row that is not drifted waits; one held by another card returns that card's link", async () => {
    const { d } = deps({ liveHubRows: async () => [liveRow({})] });
    expect(await planHubDraft(themeMap(), { kind: "drift", relPath: HUB }, d)).toMatchObject({ status: 409, body: { proposalId: "old-row" } });
    const lint: LivePageHolder = { id: "lint-1", groupKey: "lint:8:abc", topicKey: `lint:8:abc:${HUB}`, targetPath: HUB, kind: "lint", status: "draft" };
    const { d: d2 } = deps({ liveHolders: async () => [lint] });
    expect(await planHubDraft(themeMap(), { kind: "drift", relPath: HUB }, d2)).toMatchObject({ status: 409, body: { proposalId: "lint-1", error: expect.stringContaining("held by another Gardener card") } });
  });

  test("a drifted live hub row is replaced, and its own holder entry does not block it", async () => {
    // The page changed since the row was drafted: its base hash no longer matches.
    const drifted = liveRow({ baseHash: sha256("an older page") });
    const own: LivePageHolder = { id: "old-row", groupKey: null, topicKey: hubTopicKey(HUB), targetPath: HUB, kind: "concept", status: "draft" };
    const { d } = deps({ liveHubRows: async () => [drifted], liveHolders: async () => [own] });
    const p = await plan(d, { kind: "drift", relPath: HUB });
    expect(p.replaceId).toBe("old-row");
  });
});

describe("runHubDraft", () => {
  test("drift: draft, check, frontmatter keep, retention, then one insert with the hub's own kind and wiki-page source docs", async () => {
    const { d, calls } = deps();
    const out = await runHubDraft(await plan(d, { kind: "drift", relPath: HUB }), d);
    expect(out).toMatchObject({ status: 200, body: { outcome: "drafted", proposalId: "new-row", targetPath: HUB } });
    expect(calls.inserted).toHaveLength(1);
    const row = calls.inserted[0]!;
    expect(row).toMatchObject({ botName: "jarvis", topicKey: `hub:${HUB}`, kind: "concept", mode: "update", targetPath: HUB, baseHash: sha256(HUB_TEXT) });
    expect(row.sourceDocs[0]).toEqual({ collection: "wiki:jarvis", docId: "sources/s024.mdx", title: "Source 24", url: "https://e.x/24" });
    // The frontmatter keep restored the alias the draft dropped, and unioned the new source.
    expect(row.draft).toContain("aliases: [Kite]");
    expect(row.draft).toContain('sources: ["[[Old Source]]", "[[Source 0]]"]');
    // No pending-ingestion callout: every input is a wiki page.
    expect(row.draft).not.toContain("pending ingestion");
    expect(row.rationale).toContain("Hub drift: 25 sources created since updated: 2026-10-01.");
    expect(row.rationale).toContain("Check pass: 1 claim checked (1 supported).");
    expect(calls.draft).toHaveLength(1);
    expect(calls.check).toHaveLength(1);
  });

  test("an existing sources: item that no longer resolves is kept, never relinked to URLs", async () => {
    const fx = fixture(5);
    fx.index.pages = fx.index.pages.filter((p) => p.relPath !== "sources/Old Source.mdx");
    const resolve = fx.index.resolve;
    fx.index.resolve = (t) => (t.toLowerCase() === "old source" ? undefined : resolve(t));
    const { d, calls } = deps({}, fx);
    expect((await runHubDraft(await plan(d, { kind: "drift", relPath: HUB }), d)).status).toBe(200);
    expect(calls.inserted[0]!.draft).toContain('sources: ["[[Old Source]]", "[[Source 0]]"]');
    expect(calls.inserted[0]!.draft).not.toContain("https://e.x/");
  });

  test("an 83-input hub drafts and checks within the 12 + 30 caps", async () => {
    const { d, calls } = deps({}, fixture(83));
    const p = await plan(d, { kind: "drift", relPath: HUB });
    expect(p.inputRels).toHaveLength(83);
    expect((await runHubDraft(p, d)).status).toBe(200);
    expect(calls.draft[0]!.match(/^### Source page \d+:/gm)).toHaveLength(12);
    expect(calls.draft[0]!.split("--- BEGIN SOURCE PAGES LISTED BY NAME ---\n")[1]!.split("\n--- END")[0]!.split("\n")).toHaveLength(30);
    expect(calls.check[0]!.match(/^### Source page \d+:/gm)).toHaveLength(12);
    expect(calls.inserted[0]!.sourceDocs).toHaveLength(12);
    expect(calls.inserted[0]!.rationale).toContain("Read 12 in full, listed 30 of 83.");
  });

  test("retention refuses a draft missing a See also link; nothing is persisted", async () => {
    const dropped = UPDATED_DRAFT.replace("- [[Wind]]\n", "- [[Source 0]]\n");
    const { d, calls } = deps({ callCheck: async () => checkReply(dropped) });
    const out = await runHubDraft(await plan(d, { kind: "drift", relPath: HUB }), d);
    expect(out).toEqual({ status: 422, body: { error: "the draft drops See also link [[Wind]]" } });
    expect(calls.inserted).toHaveLength(0);
  });

  test("a check reply that changes the title, or has no json block, refuses the draft", async () => {
    for (const reply of [checkReply(UPDATED_DRAFT.replace("title: Kites", "title: Kite Flying")), UPDATED_DRAFT]) {
      const { d, calls } = deps({ callCheck: async () => reply });
      const out = await runHubDraft(await plan(d, { kind: "drift", relPath: HUB }), d);
      expect(out.status).toBe(422);
      expect(calls.inserted).toHaveLength(0);
    }
  });

  test("a redraft of a drifted hub row goes through replace with the old row's id", async () => {
    const { d, calls } = deps({ liveHubRows: async () => [liveRow({ baseHash: sha256("older") })] });
    const out = await runHubDraft(await plan(d, { kind: "drift", relPath: HUB }), d);
    expect(out).toMatchObject({ status: 200, body: { replaced: "old-row" } });
    expect(calls.replaced.map((r) => r.oldId)).toEqual(["old-row"]);
    expect(calls.inserted).toHaveLength(0);
  });
});

describe("gap drafts", () => {
  const GAP: ThemeNeedsYou = { title: "Nothing on kite safety", kind: "gap", why: "Three sources.", action: "", pages: ["sources/s000.mdx", "sources/s001.mdx"], effort: "life-t", hubs: [], count: 2 };
  const created = (title: string) => `---\ntype: concept\ntitle: ${title}\naliases: []\ncreated: 2026-10-31\nupdated: 2026-10-31\ntags: [kites]\nsources: ["[[Source 0]]"]\n---\n# ${title}\n\nKite safety matters.\n\n## See also\n- [[Kites]]\n`;

  test("a new title lands under the theme's domain as a concept create, keyed by the item's title", async () => {
    const { d, calls } = deps({ callDraft: async () => created("Kite Safety"), callCheck: async () => checkReply(created("Kite Safety")) });
    const p = await plan(d, { kind: "gap", item: GAP }, themeMap([GAP]));
    expect(p.inputRels.slice(0, 2)).toEqual(["sources/s000.mdx", "sources/s001.mdx"]);
    const out = await runHubDraft(p, d);
    expect(out).toMatchObject({ status: 200, body: { targetPath: "life/concepts/Kite Safety.md" } });
    expect(calls.inserted[0]).toMatchObject({ kind: "concept", mode: "create", topicKey: gapTopicKey(GAP.title), baseHash: null });
    expect(gapTopicKey(GAP.title)).toBe("hub:gap:nothing-on-kite-safety");
  });

  test("a title that is an existing page's alias, or a stem twin, answers 409 before the check pass runs", async () => {
    for (const [title, extra] of [["Kite", []], ["Wind", []], ["Kite Lore", [page("life/concepts/Kite Lore.mdx", { title: "Lore of Kites" })]]] as const) {
      const { d, calls } = deps({ callDraft: async () => created(title) }, fixture(25, [...extra]));
      const out = await runHubDraft(await plan(d, { kind: "gap", item: GAP }, themeMap([GAP])), d);
      expect(out.status).toBe(409);
      expect(out.body.page).toBeDefined();
      expect(calls.check).toHaveLength(0);
    }
  });

  test("a target a live create row holds answers 409 with that row's link", async () => {
    const holder: LivePageHolder = { id: "weekly-1", groupKey: null, topicKey: "kite-safety", targetPath: "life/concepts/Kite Safety.md", kind: "concept", status: "draft" };
    const { d, calls } = deps({ callDraft: async () => created("Kite Safety"), liveCreatesAt: async (t) => (t === holder.targetPath ? [holder] : []) });
    const out = await runHubDraft(await plan(d, { kind: "gap", item: GAP }, themeMap([GAP])), d);
    expect(out).toMatchObject({ status: 409, body: { proposalId: "weekly-1" } });
    expect(calls.check).toHaveLength(0);
  });
});

// ── Fix round 1 (PR #977 review) ─────────────────────────────────────

/** The stored row's `sources:`, read by both parsers (they must agree). */
function rowSources(draft: string): unknown {
  const fm = draft.split("\n---")[0]!.replace(/^---\n/, "");
  const y = (Bun.YAML.parse(fm) as Record<string, unknown>).sources;
  return y;
}

describe("fix round 1: existing sources survive, no URL is appended, the findings block ends the reply", () => {
  test("an existing plain-literal source and the scalar [[Gone]] form both survive a hub update", async () => {
    for (const [line, want] of [
      ['sources: ["[[Old Source]]", Claude Code + NotebookLM = CHEAT CODE]', ["[[Old Source]]", "Claude Code + NotebookLM = CHEAT CODE", "[[Source 0]]"]],
      ["sources: [[Gone]]", ["[[Gone]]", "[[Source 0]]"]],
    ] as const) {
      const fx = fixture(5);
      fx.files[HUB] = HUB_TEXT.replace('sources: ["[[Old Source]]"]', line);
      const { d, calls } = deps({}, fx);
      const out = await runHubDraft(await plan(d, { kind: "drift", relPath: HUB }), d);
      expect(out.status).toBe(200);
      const draft = calls.inserted[0]!.draft;
      expect(rowSources(draft)).toEqual([...want]);
      expect(draft).not.toContain("https://");
    }
  });

  test("a misspelled cited title is dropped and reported, never replaced by the read pages' URLs", async () => {
    const cited = UPDATED_DRAFT.replace('sources: ["[[Source 0]]"]', 'sources: ["[[Source 0]]", "[[Sorce 1]]"]');
    const { d, calls } = deps({ callDraft: async () => cited, callCheck: async () => checkReply(cited) });
    const out = await runHubDraft(await plan(d, { kind: "drift", relPath: HUB }), d);
    expect(out.status).toBe(200);
    const row = calls.inserted[0]!;
    expect(row.draft).not.toContain("https://");
    expect(rowSources(row.draft)).toEqual(["[[Old Source]]", "[[Source 0]]"]);
    expect(row.rationale).toContain("Sorce 1");
  });

  test("a gap create whose check reply is the page with its own json fence and no findings block is refused", async () => {
    const shaped = `---\ntype: concept\ntitle: Kite Safety\naliases: []\ncreated: 2026-10-31\nupdated: 2026-10-31\ntags: [kites]\nsources: ["[[Source 0]]"]\n---\n# Kite Safety\n\n## Shape\nA reply looks like:\n\n\`\`\`json\n[{"name":"search","args":{}}]\n\`\`\`\n\nThe tool runs once.\n\n## See also\n- [[Kites]]\n`;
    const GAP: ThemeNeedsYou = { title: "Nothing on kite safety", kind: "gap", why: "", action: "", pages: ["sources/s000.mdx"], effort: "life-t", hubs: [], count: 1 };
    const { d, calls } = deps({ callDraft: async () => shaped, callCheck: async () => shaped });
    const out = await runHubDraft(await plan(d, { kind: "gap", item: GAP }, themeMap([GAP])), d);
    expect(out.status).toBe(422);
    expect(calls.inserted).toHaveLength(0);
  });
});

// ── Fix round 1 batch 2 (PR #977) ────────────────────────────────────

describe("a gap row's rationale reads as titles, never as raw page markers", () => {
  test("each ⟦relPath⟧ in the item's why becomes its page's title, an unknown one its stem", async () => {
    const created = `---\ntype: concept\ntitle: Kite Safety\naliases: []\ncreated: 2026-10-31\nupdated: 2026-10-31\ntags: [kites]\nsources: ["[[Source 0]]"]\n---\n# Kite Safety\n\nKite safety matters.\n\n## See also\n- [[Kites]]\n`;
    const GAP: ThemeNeedsYou = { title: "Nothing on kite safety", kind: "gap", why: "Read in ⟦sources/s000.mdx⟧ ⟦sources/s001.mdx⟧ and ⟦sources/Gone Page.mdx⟧.", action: "", pages: ["sources/s000.mdx", "sources/s001.mdx"], effort: "life-t", hubs: [], count: 2 };
    const { d, calls } = deps({ callDraft: async () => created, callCheck: async () => checkReply(created) });
    expect((await runHubDraft(await plan(d, { kind: "gap", item: GAP }, themeMap([GAP])), d)).status).toBe(200);
    const rationale = calls.inserted[0]!.rationale!;
    expect(rationale).not.toContain("⟦");
    expect(rationale).toContain("Read in Source 0 · Source 1 and Gone Page.");
  });
});

// ── Fix round 1 batch 5 (PR #977 review) ─────────────────────────────

describe("the page-holder dedup runs again at persist", () => {
  test("a lint card seeded on the hub during the draft answers 409 with its id; nothing is inserted", async () => {
    const lint: LivePageHolder = { id: "lint-late", groupKey: "lint:8:abc", topicKey: `lint:8:abc:${HUB}`, targetPath: HUB, kind: "lint", status: "draft" };
    let call = 0;
    const { d, calls } = deps({ liveHolders: async () => (call++ === 0 ? [] : [lint]) });
    const out = await runHubDraft(await plan(d, { kind: "drift", relPath: HUB }), d);
    expect(out).toMatchObject({ status: 409, body: { proposalId: "lint-late", error: expect.stringContaining("held by another Gardener card") } });
    expect(calls.inserted).toHaveLength(0);
    expect(calls.replaced).toHaveLength(0);
  });

  test("a redraft refuses the same way at persist, and its own row does not block it", async () => {
    const stale: LivePageHolder = { id: "stale-late", groupKey: "stale:xyz", topicKey: `stale:xyz:${HUB}`, targetPath: HUB, kind: "stale-check", status: "draft" };
    const own: LivePageHolder = { id: "old-row", groupKey: null, topicKey: hubTopicKey(HUB), targetPath: HUB, kind: "concept", status: "draft" };
    let call = 0;
    const { d, calls } = deps({ liveHubRows: async () => [liveRow({ baseHash: sha256("older") })], liveHolders: async () => (call++ === 0 ? [own] : [own, stale]) });
    const out = await runHubDraft(await plan(d, { kind: "drift", relPath: HUB }), d);
    expect(out).toMatchObject({ status: 409, body: { proposalId: "stale-late" } });
    expect(calls.replaced).toHaveLength(0);
  });

  test("a gap: a live create row that appears at the target after the title resolved answers 409 at persist", async () => {
    const GAP: ThemeNeedsYou = { title: "Nothing on kite safety", kind: "gap", why: "Three sources.", action: "", pages: ["sources/s000.mdx"], effort: "life-t", hubs: [], count: 1 };
    const body = `---\ntype: concept\ntitle: Kite Safety\naliases: []\ncreated: 2026-10-31\nupdated: 2026-10-31\ntags: [kites]\nsources: ["[[Source 0]]"]\n---\n# Kite Safety\n\nKite safety matters.\n\n## See also\n- [[Kites]]\n`;
    const late: LivePageHolder = { id: "weekly-late", groupKey: null, topicKey: "kite-safety", targetPath: "life/concepts/Kite Safety.md", kind: "concept", status: "draft" };
    let call = 0;
    const { d, calls } = deps({ callDraft: async () => body, callCheck: async () => checkReply(body), liveCreatesAt: async () => (call++ === 0 ? [] : [late]) });
    const out = await runHubDraft(await plan(d, { kind: "gap", item: GAP }, themeMap([GAP])), d);
    expect(out).toMatchObject({ status: 409, body: { proposalId: "weekly-late", error: "a live Gardener draft already creates life/concepts/Kite Safety.md" } });
    expect(calls.inserted).toHaveLength(0);
  });
});
