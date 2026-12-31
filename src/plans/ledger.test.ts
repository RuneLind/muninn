import { describe, expect, test } from "bun:test";
import {
  defaultPlanLedgerDeps,
  fetchPlanLedger,
  ledgerWarnKey,
  type PlanLedgerDeps,
} from "./ledger.ts";

function deps(fetchPlans: PlanLedgerDeps["fetchPlans"]): PlanLedgerDeps {
  return { fetchPlans, urlConfigured: true, baseUrl: "http://127.0.0.1:8787" };
}

describe("fetchPlanLedger", () => {

  test("an unreachable service is a board state, never a throw", async () => {
    const res = await fetchPlanLedger(
      deps(async () => {
        throw new Error("connection refused (http://127.0.0.1:8787/api/plans)");
      }),
    );
    expect(res.reachable).toBe(false);
    expect(res.plans).toEqual([]);
    expect(res.errors![0]).toContain("connection refused");
    // The board must be able to NAME what it tried.
    expect(res.baseUrl).toBe("http://127.0.0.1:8787");
    expect(res.urlConfigured).toBe(true);
  });

  test("a payload with no plans array is degraded, not an empty board", async () => {
    const res = await fetchPlanLedger(deps(async () => ({ generatedAt: "x" })));
    expect(res.reachable).toBe(false);
    expect(res.errors!.join()).toContain("no `plans` array");
    expect(res.errors!.join()).toContain("http://127.0.0.1:8787");
    // A rejected payload has no build instant either — carrying `generatedAt`
    // out of a body we refused to read would date the board off a lie.
    expect(res.generatedAt).toBeNull();
  });

  test("upstream's own refreshError is surfaced, not swallowed by a 200", async () => {
    // claude-usage answers 200 + `plans: []` + `refreshError` when its rollup
    // threw: without reading the field, a ledger failing every tick renders as
    // a healthy, empty board.
    const res = await fetchPlanLedger(
      deps(async () => ({
        generatedAt: "2026-08-17T10:00:00Z",
        refreshedAt: "2026-08-17T04:00:00Z",
        refreshError: "ENOENT reading plandir",
        configured: true,
        plans: [],
      })),
    );
    expect(res.reachable).toBe(true);
    expect(res.refreshedAt).toBe("2026-08-17T04:00:00Z");
    expect(res.errors!.join()).toContain("last rebuild failed");
    expect(res.errors!.join()).toContain("ENOENT reading plandir");
  });

  test("an error about the whole ledger stands before one about single rows: only the first is logged", async () => {
    const said = [
      ["last rebuild failed", { refreshError: "boom" }],
      ["no plans directory", { configured: false }],
      ["carried no slug", { title: "no name" }],
      ["unreadable list", { slug: "b", prs: 3 }],
    ] as const;
    for (let state = 0; state < 16; state++) {
      const on = said.filter((_, i) => state & (1 << i));
      const wide = on.filter(([, o]) => "refreshError" in o || "configured" in o);
      const rows = on.filter((o) => !wide.includes(o));
      const res = await fetchPlanLedger(deps(async () => Object.assign({ configured: true, plans: [{ slug: "a", prs: [] }, ...rows.map(([, r]) => r)] }, ...wide.map(([, o]) => o))));
      expect((res.errors ?? []).map((e) => said.find(([text]) => e.includes(text))?.[0])).toEqual([...wide, ...rows].map(([text]) => text));
    }
  });
});

describe("defaultPlanLedgerDeps", () => {

  test("a hanging claude-usage aborts on the budget instead of hanging the board", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });
    try {
      const d = defaultPlanLedgerDeps(`http://127.0.0.1:${server.port}`, true, 120);
      const started = Date.now();
      const res = await fetchPlanLedger(d);
      expect(Date.now() - started).toBeLessThan(3000);
      expect(res.reachable).toBe(false);
      // Failing fast is not the claim; failing fast BECAUSE the budget fired is.
      expect(res.errors![0]!.toLowerCase()).toContain("timed out");
      expect(res.errors![0]).toContain("/api/plans");
    } finally {
      server.stop(true);
    }
  });

  test("a chunked body with NO content-length is bounded by the read itself", async () => {
    // The declared length is the cheap check, not the guarantee: the service
    // behind this endpoint is a 145 MB sqlite and chunks declare no length.
    const server = Bun.serve({
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            start(c) {
              for (let i = 0; i < 20; i++) c.enqueue(new TextEncoder().encode("x".repeat(100)));
              c.close();
            },
          }),
          { headers: { "content-type": "application/json" } },
        ),
    });
    try {
      const d = defaultPlanLedgerDeps(`http://127.0.0.1:${server.port}`, true, 5_000, 100);
      const res = await fetchPlanLedger(d);
      expect(res.reachable).toBe(false);
      expect(res.errors!.join()).toContain("cap");
      expect(res.errors!.join()).toContain("/api/plans");
    } finally {
      server.stop(true);
    }
  });
});
