/**
 * `POST /api/wiki/work-map/draft-hub` and its status poll, and the GET's
 * `hubDrafts` (plan `muninn-theme-map-hub-drafts`, P2): each guard refuses with
 * its status before any model call, a click answers 202 and the poll completes.
 * Every seam is injected: no model, no DB.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { Config } from "../../config.ts";
import type { BotConfig } from "../../bots/config.ts";
import type { WikiProposal } from "../../db/wiki-proposals.ts";
import type { HubDraftDeps } from "../../gardener/hub-draft.ts";
import { sha256 } from "../../utils/date-hash.ts";
import { __setWikiReadonlyForTest } from "../../wiki/readonly.ts";
import type { WikiIndex, WikiPageMeta } from "../../wiki/store.ts";
import { __resetWorkMapRunsForTest, type WorkMapRunDeps } from "../../wiki/work-map/run.ts";
import type { ThemeMap } from "../../wiki/work-map/theme-schema.ts";
import { __resetHubDraftJobsForTest, registerWikiWorkMapRoutes, type HubDraftRouteDeps } from "./wiki-work-map.ts";

const NOW = Date.parse("2026-10-31T10:00:00Z");
const HUB = "concepts/Kites.md";
const HUB_TEXT = "---\ntype: concept\ntitle: Kites\nupdated: 2026-10-01\nsources: []\n---\n# Kites\n\nKites fly.\n\n## See also\n";
const GAP = { title: "Nothing on kite safety", kind: "gap" as const, why: "", action: "", pages: ["sources/s0.mdx"], hubs: [], count: 1 };

afterEach(() => {
  __setWikiReadonlyForTest();
  __resetWorkMapRunsForTest();
  __resetHubDraftJobsForTest();
});

function map(withList = true): ThemeMap {
  return {
    version: 1, kind: "themes", wiki: "jarvis", runAtMs: NOW, model: "m",
    coverage: { activeSources: 1, hubs: 1, driftHubs: 1, placed: 1, digestChars: 0, windowDays: 28, warnings: [], ...(withList ? { driftHubList: [{ relPath: HUB, updated: "2026-10-01", sinceUpdate: 1, links: 1 }] } : {}) },
    summary: "", needsYou: [GAP, { ...GAP, kind: "drift", title: "Kites is behind", hubs: [HUB] }], themes: [], efforts: [], retired: [], loose: [],
  };
}

function index(sources: number): WikiIndex {
  const pages: WikiPageMeta[] = [{ relPath: HUB, name: "Kites", title: "Kites", type: "concept", domain: "ai", tags: [], aliases: [], updated: "2026-10-01" }];
  const outgoing = new Map<string, string[]>();
  for (let i = 0; i < sources; i++) {
    pages.push({ relPath: `sources/s${i}.mdx`, name: `s${i}`, title: `Source ${i}`, type: "source", domain: "ai", tags: ["k"], aliases: [], created: "2026-10-20" });
    outgoing.set(`sources/s${i}.mdx`, [HUB.toLowerCase()]);
  }
  return { pages, outgoing, backlinks: new Map(), resolve: (t: string) => pages.find((p) => p.title === t), resolveRelPath: () => undefined, scannedAt: NOW, root: "/w/jarvis" } as WikiIndex;
}

const draft = HUB_TEXT.replace("updated: 2026-10-01", "updated: 2026-10-31").replace("Kites fly.", "Kites fly high.");

function setup(o: { over?: Partial<WorkMapRunDeps>; bot?: Partial<BotConfig> | null; stored?: ThemeMap | null; sources?: number; busy?: boolean; rows?: WikiProposal[] } = {}) {
  let modelCalls = 0;
  let indexReads = 0;
  const deps: WorkMapRunDeps = {
    config: { workMapWikis: ["jarvis"], workMapModel: "m", schedulerEnabled: true, profile: "default" },
    now: () => NOW,
    registry: () => [{ name: "jarvis", root: "/w/jarvis", source: "bot" } as never],
    isReadonly: () => false,
    isReadonlyRoot: () => false,
    inputs: { urlConfigured: false, ledger: async () => ({ ok: false, reason: "x" }), sessions: async () => ({ memo: null, timedOut: false }), rebuildIndex: async () => null },
    readText: async (p) => (p.endsWith(".work-map.json") && o.stored !== null ? JSON.stringify(o.stored ?? map()) : null),
    model: async () => ({ text: "{}" }),
    state: { read: async () => null, record: async () => ({ wiki: "jarvis", attempts: [] }) },
    ...o.over,
  };
  const files: Record<string, string> = { [HUB]: HUB_TEXT };
  for (let i = 0; i < (o.sources ?? 3); i++) files[`sources/s${i}.mdx`] = `---\ntitle: Source ${i}\n---\nSource ${i} says kites fly high.`;
  const draftDeps: HubDraftDeps = {
    botName: "jarvis", wiki: "jarvis", wikiDir: "/w/jarvis", now: () => NOW,
    getIndex: async () => {
      indexReads++;
      return index(o.sources ?? 3);
    },
    readText: async (r) => files[r] ?? null,
    callDraft: async () => {
      modelCalls++;
      return draft;
    },
    callCheck: async () => {
      modelCalls++;
      return `${draft}\n\`\`\`json\n[{"claim":"Kites rise","verdict":"supported","change":""}]\n\`\`\``;
    },
    liveHolders: async () => [],
    liveHubRows: async () => o.rows ?? [],
    liveCreatesAt: async () => [],
    insert: async (p) => ({ id: "row-1", ...p }) as unknown as WikiProposal,
    replace: async () => ({ outcome: "drafted", row: { id: "row-2" } as WikiProposal }),
  };
  const bots: BotConfig[] = o.bot === null ? [] : [{ name: "jarvis", wikiDir: "/w/jarvis", ...(o.bot ?? {}) } as BotConfig];
  const hub: HubDraftRouteDeps = {
    bots: () => bots,
    runExclusive: (_b, work) => (o.busy ? null : work()),
    inFlight: () => !!o.busy,
    draftDeps: () => draftDeps,
    liveHubRows: async () => o.rows ?? [],
    getIndex: async () => index(o.sources ?? 3),
    readText: async (_root, rel) => files[rel] ?? null,
  };
  const app = new Hono();
  registerWikiWorkMapRoutes(app, {} as Config, () => deps, () => hub);
  const post = (key: unknown, q = "wiki=jarvis", json = true) =>
    app.request(`/api/wiki/work-map/draft-hub?${q}`, { method: "POST", headers: json ? { "content-type": "application/json" } : {}, body: JSON.stringify({ key }) });
  return { app, post, modelCalls: () => modelCalls, indexReads: () => indexReads };
}

describe("POST /api/wiki/work-map/draft-hub", () => {
  test("each guard refuses with its status and no model call", async () => {
    const cases: [ReturnType<typeof setup>, () => Response | Promise<Response>, number][] = [];
    const s415 = setup();
    cases.push([s415, () => s415.post(`hub:${HUB}`, "wiki=jarvis", false), 415]);
    const sNoBot = setup({ bot: null });
    cases.push([sNoBot, () => sNoBot.post(`hub:${HUB}`), 400]);
    const sOff = setup({ bot: { gardener: { enabled: false } } });
    cases.push([sOff, () => sOff.post(`hub:${HUB}`), 400]);
    const sRoot = setup({ over: { isReadonlyRoot: () => true } });
    cases.push([sRoot, () => sRoot.post(`hub:${HUB}`), 403]);
    const sOrg = setup({ over: { config: { workMapWikis: [], workMapModel: "m", schedulerEnabled: true, profile: "default" } } });
    cases.push([sOrg, () => sOrg.post(`hub:${HUB}`), 403]);
    const sUnknown = setup();
    cases.push([sUnknown, () => sUnknown.post(`hub:${HUB}`, "wiki=nope"), 404]);
    const sKey = setup();
    cases.push([sKey, () => sKey.post("hub:concepts/Other.md"), 404]);
    cases.push([sKey, () => sKey.post("drift|Kites is behind"), 404]);
    const sNoList = setup({ stored: map(false) });
    cases.push([sNoList, () => sNoList.post(`hub:${HUB}`), 404]);
    const sNoMap = setup({ stored: null });
    cases.push([sNoMap, () => sNoMap.post(`hub:${HUB}`), 404]);
    const sBusy = setup({ busy: true });
    cases.push([sBusy, () => sBusy.post(`hub:${HUB}`), 409]);
    const sNone = setup({ sources: 0 });
    cases.push([sNone, () => sNone.post(`hub:${HUB}`), 409]);
    const sWaiting = setup({ rows: [{ id: "w1", topicKey: `hub:${HUB}`, status: "draft", mode: "update", targetPath: HUB, baseHash: sha256(HUB_TEXT), draft: HUB_TEXT, kind: "concept" } as WikiProposal] });
    cases.push([sWaiting, () => sWaiting.post(`hub:${HUB}`), 409]);
    for (const [s, call, status] of cases) {
      const res = await call();
      expect({ status: res.status, calls: s.modelCalls() }).toEqual({ status, calls: 0 });
    }
    __setWikiReadonlyForTest(true);
    const ro = setup();
    expect((await ro.post(`hub:${HUB}`)).status).toBe(403);
  });

  test("a gardener run in flight refuses 409 before the map, the key and planHubDraft (fix round 1, finding 2)", async () => {
    for (const [key, sources] of [["hub:concepts/Other.md", 3], [`hub:${HUB}`, 0]] as const) {
      const s = setup({ busy: true, sources });
      const res = await s.post(key);
      expect({ key, status: res.status, error: ((await res.json()) as { error: string }).error }).toEqual({
        key,
        status: 409,
        error: "a gardener run is already in flight for this bot",
      });
      expect(s.indexReads()).toBe(0);
    }
    // An unknown key with the lock free still answers 404.
    expect((await setup().post("hub:concepts/Other.md")).status).toBe(404);
  });

  test("a drift click answers 202 and the poll reports the drafted row", async () => {
    const s = setup();
    const res = await s.post(`hub:${HUB}`);
    expect(res.status).toBe(202);
    const { job } = (await res.json()) as { job: string };
    let body: Record<string, unknown> = {};
    for (let i = 0; i < 20; i++) {
      body = (await (await s.app.request(`/api/wiki/work-map/draft-hub/status?wiki=jarvis&job=${job}`)).json()) as Record<string, unknown>;
      if (body.state === "done") break;
      await Bun.sleep(5);
    }
    expect(body).toMatchObject({ state: "done", status: 200, outcome: "drafted", proposalId: "row-1", key: `hub:${HUB}` });
    expect(s.modelCalls()).toBe(2);
    expect((await s.app.request(`/api/wiki/work-map/draft-hub/status?wiki=other&job=${job}`)).status).toBe(404);
  });

  test("a gap key resolves through needKey", async () => {
    const s = setup();
    expect((await s.post("gap|Nothing on kite safety")).status).toBe(202);
  });
});

describe("GET /api/wiki/work-map hubDrafts", () => {
  test("keys each live hub row, a gap row by its item's needKey, and marks a drifted one", async () => {
    const rows = [
      { id: "d1", topicKey: `hub:${HUB}`, status: "draft", mode: "update", targetPath: HUB, baseHash: sha256("older"), draft: "x", kind: "concept" },
      { id: "g1", topicKey: "hub:gap:nothing-on-kite-safety", status: "draft", mode: "create", targetPath: "concepts/Kite Safety.md", baseHash: null, draft: "---\ntitle: Kite Safety\n---\nx", kind: "concept" },
      { id: "o1", topicKey: "hub:gap:an-old-item", status: "draft", mode: "create", targetPath: "concepts/Old.md", baseHash: null, draft: "x", kind: "concept" },
    ] as WikiProposal[];
    const s = setup({ rows });
    const body = (await (await s.app.request("/api/wiki/work-map?wiki=jarvis")).json()) as { hubDrafts: unknown };
    expect(body.hubDrafts).toEqual({
      [`hub:${HUB}`]: { proposalId: "d1", drifted: true },
      "gap|Nothing on kite safety": { proposalId: "g1", drifted: false },
    });
  });
});
