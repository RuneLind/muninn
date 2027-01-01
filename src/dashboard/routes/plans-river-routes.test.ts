/**
 * `/plans/river` and `GET /api/plans/river` over HTTP. The payload itself is
 * covered in `src/plans/river.test.ts`; here: neither route answers 5xx, a
 * failure in one read leaves the others standing, and the ledger is asked once.
 */

import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { Config } from "../../config.ts";
import type { RiverPayload } from "../../plans/river-types.ts";
import type { PlanSourceResult } from "../../plans/source.ts";
import { registerPlansRoutes, type PlanBoardDeps } from "./plans-routes.ts";

const SOURCE: PlanSourceResult = {
  root: "/w",
  plans: [{
    slug: "kite", title: "The kite", planStatus: "in-flight", statusDate: "2026-01-02", statusNote: undefined,
    followupsOpen: false, movesYou: 0, movesYouSteps: [], priority: undefined, tags: [],
    relPath: "plans/kite.mdx", mtimeMs: 1, hash: "h",
  }],
  queue: { order: {}, hash: "" },
  warnings: ["plans/other.md: something odd"],
};

const MERGED = { repo: "me/boats", prNumber: 7, state: "merged", mergedAt: "2026-01-05T10:00:00Z", url: "https://github.com/me/boats/pull/7" };

function deps(over: Partial<PlanBoardDeps> = {}): PlanBoardDeps {
  return {
    loadSource: async () => SOURCE,
    ledger: {
      urlConfigured: true, baseUrl: "http://ledger",
      fetchPlans: async () => ({ configured: true, refreshedAt: "2026-01-06T00:00:00Z", plans: [{ slug: "kite", prs: [MERGED] }] }),
    },
    loadHistory: async () => ({ known: true, reason: null, days: new Map([["kite", { first: 20455, lines: new Map([[20456, 12]]) }]]) }),
    loadStreams: async () => ({ rules: [{ key: "air", name: "Air", color: "teal", plans: ["kite"] }], warnings: [] }),
    renderRiverPage: async () => "<!DOCTYPE html><title>shell</title>",
    ...over,
  };
}

async function get(path: string, d: PlanBoardDeps) {
  const app = new Hono();
  registerPlansRoutes(app, { claudeUsageUrl: "http://ledger" } as Config, d);
  return app.request(path);
}

async function river(d: PlanBoardDeps): Promise<RiverPayload> {
  const res = await get("/api/plans/river", d);
  expect(res.status).toBe(200);
  return res.json() as Promise<RiverPayload>;
}

const fail = (why: string) => async (): Promise<never> => { throw new Error(why); };

describe("GET /api/plans/river", () => {
  test("joins the board, the history and the streams, and asks the ledger once", async () => {
    let asked = 0;
    const d = deps();
    const got = await river({ ...d, ledger: { ...d.ledger, fetchPlans: () => { asked++; return d.ledger.fetchPlans(); } } });
    expect(asked).toBe(1);
    expect(got.plans).toHaveLength(1);
    expect(got.plans[0]).toMatchObject({ slug: "kite", state: "still", stream: "air", born: 20455, merged: [[20458, "boats#7"]] });
    expect(got.plans[0]!.work.map(([d]) => d)).toEqual([20456, 20458]);
    expect(got.streams).toEqual([{ key: "air", name: "Air", color: "teal" }]);
    expect(got.history).toEqual({ known: true, reason: null });
    expect(got.warnings).toEqual([]);
  });

  test("the three reads start side by side", async () => {
    // Each waits until all have started, so one after the other never ends.
    let started = 0;
    let open!: () => void;
    const all = new Promise<void>((resolve) => { open = resolve; });
    const gate = async () => { if (++started === 3) open(); await all; };
    const d = deps();
    const got = river(deps({
      loadSource: async () => { await gate(); return SOURCE; },
      loadHistory: async () => { await gate(); return d.loadHistory!(); },
      loadStreams: async () => { await gate(); return d.loadStreams!(); },
    }));
    expect(await Promise.race([got.then(() => "answered"), Bun.sleep(1000).then(() => "stuck")])).toBe("answered");
  });

  test("a read that throws is a state, and the others stay", async () => {
    const noHistory = await river(deps({ loadHistory: fail("git is gone") }));
    expect(noHistory.history.known).toBe(false);
    expect(noHistory.history.reason).toContain("git is gone");
    expect(noHistory.plans[0]!.work.map(([d]) => d)).toEqual([20458]);

    const noStreams = await river(deps({ loadStreams: fail("no such luck") }));
    expect(noStreams.warnings).toHaveLength(1);
    expect(noStreams.warnings[0]).toContain("no such luck");
    expect(noStreams.plans[0]!.stream).toBe(noStreams.streams[0]!.key);

    const noLedger = await river(deps({ ledger: { urlConfigured: true, baseUrl: "http://ledger", fetchPlans: fail("refused") } }));
    expect(noLedger.standstill.known).toBe(false);
    expect(noLedger.plans[0]).toMatchObject({ state: "unknown", merged: [] });

    const noPlans = await river(deps({ loadSource: fail("EACCES") }));
    expect(noPlans.plans).toEqual([]);
    expect(noPlans.warnings[0]).toContain("EACCES");
  });

  test("a dep that throws before it is a promise is still a 200", async () => {
    const got = await river(deps({ loadSource: () => { throw new Error("whole thing broke"); } }));
    expect(got.plans).toEqual([]);
    expect(got.warnings[0]).toContain("whole thing broke");
    expect(got.history.known).toBe(false);
    const sync = await river(deps({ loadHistory: () => { throw new Error("no root"); } }));
    expect(sync.history.reason).toContain("no root");
  });
});

describe("GET /plans/river", () => {
  test("is the shell, and reads nothing", async () => {
    let read = 0;
    const res = await get("/plans/river", deps({ loadSource: async () => { read++; return SOURCE; } }));
    expect(read).toBe(0);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<!DOCTYPE html><title>shell</title>");
  });

  test("a render that throws is a 200 that names the failure and the address that works", async () => {
    const res = await get("/plans/river", deps({ renderRiverPage: fail("bundle <broke>") }));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("bundle &lt;broke&gt;");
    expect(html).toContain("GET /api/plans/river");
  });
});
