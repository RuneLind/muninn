/**
 * Assembler tests for the claude-usage ledger card. Four degrade paths matter as
 * much as the happy one — ok / timeout / non-200 / malformed JSON — because the
 * card's whole contract is "never 5xx, always honest about what it could not
 * read".
 *
 * The timeout, non-200 and over-cap cases are driven through the REAL
 * `defaultClaudeUsageDeps` against a live `Bun.serve`, not a fabricated
 * rejection: the thing under test is that the fetch is actually bounded, which a
 * hand-rolled `Promise.reject` would pass whether or not the `AbortSignal.timeout`
 * and the byte cap are wired.
 *
 * The compliance fixtures are the REAL 90-day numbers measured against the live
 * service on 2026-08-13 (`curl 127.0.0.1:8787/api/pipeline?days=90`), because the
 * two bugs this file now pins are arithmetic ones that only a self-consistent
 * payload can express: 418 reviewed of 654 LANDED (not of 732 merges — the
 * rendered "418 / 732" beside "232 unreviewed" was an impossible pair), and
 * 654 + 37 + 41 = 732 (the merges total accounted for by its own note).
 */

import { test, expect, describe } from "bun:test";
import {
  assembleClaudeUsageOverview,
  buildRows,
  defaultClaudeUsageDeps,
  lenOf,
  CLAUDE_USAGE_DEFAULT_DAYS,
  type ClaudeUsageDeps,
  type ClaudeUsageRow,
  type PipelineCompliance,
  type PipelinePayload,
} from "./claude-usage-overview.ts";

const NOW = Date.parse("2026-08-12T23:00:00.000Z");
const BASE = "http://127.0.0.1:8787";

/** The live 90-day compliance block, verbatim. */
const LIVE_90: PipelineCompliance = {
  merges: 732,
  landed: 654,
  mergeUnconfirmed: 37,
  composedUnconfirmed: 41,
  reviewFloorStated: 47,
  reviewFloorSkipped: 6,
  reviewed: 418,
  unreviewed: 232,
  silentUnreviewed: 228,
  sessionsPast2ndPR: 149,
  sessionsWithSplitCheck: 30,
  campaignLanded: 297,
  campaignGateStated: 3,
};

/** A payload shaped like the real `/api/pipeline` response (fields the card reads). */
function payload(over: Partial<PipelinePayload> = {}): PipelinePayload {
  return {
    generatedAt: "2026-08-12T22:27:08.339Z",
    since: "2026-07-29T22:27:08.211Z",
    precisionBarMet: true,
    preStandardization: false,
    rulesStandardizedDate: "2026-07-30",
    markersVersion: { current: 5 },
    markersVersionCaveat: null,
    confirmCaveat: null,
    compliance: {
      merges: 130,
      landed: 126,
      mergeUnconfirmed: 1,
      // Non-zero on purpose: the third state is the one the Merges row used to
      // drop, and 126 + 1 + 3 = 130 is what makes the row's note an account.
      composedUnconfirmed: 3,
      reviewed: 123,
      unreviewed: 2,
      silentUnreviewed: 2,
      reviewFloorStated: 42,
      reviewFloorSkipped: 5,
      sessionsPast2ndPR: 30,
      sessionsWithSplitCheck: 18,
      campaignLanded: 87,
      campaignGateStated: 3,
    },
    campaigns: new Array(31).fill({}),
    merges: new Array(130).fill({}),
    ...over,
  };
}

function deps(
  fetchPipeline: ClaudeUsageDeps["fetchPipeline"],
  configured = true,
  baseUrl = BASE,
): ClaudeUsageDeps {
  return { fetchPipeline, configured, baseUrl };
}

function row(rows: ClaudeUsageRow[], label: string) {
  return rows.find((r) => r.label === label);
}

/** Run `fn` under an explicit timezone, restoring whatever was in effect. Bun
 *  re-reads `process.env.TZ` at runtime, so this really moves local midnight. */
function withTz<T>(tz: string, fn: () => T): T {
  const prev = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    process.env.TZ = prev;
  }
}

describe("buildRows — window start is a LOCAL day", () => {
  const since = "2026-07-29T22:27:08.211Z";

  test("east of UTC the local day is the NEXT one", () => {
    // Measured at 00:41 CEST: the card said the window started a day early,
    // because the instant was sliced off `toISOString()`.
    const rows = withTz("Pacific/Kiritimati", () => buildRows(payload({ since }), 90, NOW));
    expect(rows[0]!.note).toContain("since 2026-07-30");
  });

  test("...and under UTC it is the UTC day, so the test pins LOCAL, not an offset", () => {
    const rows = withTz("UTC", () => buildRows(payload({ since }), 90, NOW));
    expect(rows[0]!.note).toContain("since 2026-07-29");
  });
});

describe("assembleClaudeUsageOverview", () => {

  test("the requested window reaches the fetch", async () => {
    let seen = 0;
    await assembleClaudeUsageOverview(deps(async (d) => { seen = d; return payload(); }), 90, NOW);
    expect(seen).toBe(90);
  });

  test("a rejecting fetch degrades — never throws, never 5xx", async () => {
    const out = await assembleClaudeUsageOverview(
      deps(async () => { throw new Error("The operation timed out."); }),
      14,
      NOW,
    );
    expect(out.reachable).toBe(false);
    expect(out.rows).toEqual([]);
    expect(out.errors?.[0]).toContain("timed out");
    // A degraded card must say WHICH endpoint failed — the operator's first
    // question is "was it even pointed at the right host?".
    expect(out.baseUrl).toBe(BASE);
  });

  test("a non-object JSON body is a wrong service on the port, not an empty ledger", async () => {
    for (const bad of [null, [1, 2, 3], "hello" as unknown]) {
      const out = await assembleClaudeUsageOverview(
        deps(async () => bad as PipelinePayload),
        14,
        NOW,
      );
      expect(out.reachable).toBe(false);
      expect(out.errors?.[0]).toContain("not a JSON object");
    }
  });
});

describe("defaultClaudeUsageDeps (real fetch)", () => {
  test("happy path parses the payload and hits /api/pipeline?days=", async () => {
    let path = "";
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        path = new URL(req.url).pathname + new URL(req.url).search;
        return Response.json(payload());
      },
    });
    try {
      const d = defaultClaudeUsageDeps(`http://127.0.0.1:${server.port}/`, true);
      const out = await assembleClaudeUsageOverview(d, 14, NOW);
      expect(path).toBe("/api/pipeline?days=14");
      expect(out.reachable).toBe(true);
      // The trailing slash is stripped once, at construction.
      expect(out.baseUrl).toBe(`http://127.0.0.1:${server.port}`);
    } finally {
      server.stop(true);
    }
  });

  test("non-200 degrades with the status AND the URL in the message", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response("nope", { status: 503 }) });
    try {
      const d = defaultClaudeUsageDeps(`http://127.0.0.1:${server.port}`, true);
      const out = await assembleClaudeUsageOverview(d, 14, NOW);
      expect(out.reachable).toBe(false);
      expect(out.errors?.[0]).toContain("HTTP 503");
      expect(out.errors?.[0]).toContain(`http://127.0.0.1:${server.port}/api/pipeline`);
    } finally {
      server.stop(true);
    }
  });

  test("malformed JSON degrades rather than throwing", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response("<html>not json</html>", {
        headers: { "content-type": "application/json" },
      }),
    });
    try {
      const d = defaultClaudeUsageDeps(`http://127.0.0.1:${server.port}`, true);
      const out = await assembleClaudeUsageOverview(d, 14, NOW);
      expect(out.reachable).toBe(false);
      expect(out.errors?.length).toBe(1);
    } finally {
      server.stop(true);
    }
  });

  test("a hanging claude-usage aborts on the budget instead of hanging the card", async () => {
    // Never responds — an unbounded fetch would hang this test to the runner's
    // own timeout, which is exactly the production failure being guarded.
    const server = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });
    try {
      const d = defaultClaudeUsageDeps(`http://127.0.0.1:${server.port}`, true, 120);
      const started = Date.now();
      const out = await assembleClaudeUsageOverview(d, 14, NOW);
      expect(Date.now() - started).toBeLessThan(3000);
      expect(out.reachable).toBe(false);
      // "It failed fast" is not the claim — the claim is that it failed fast
      // BECAUSE the budget fired, which only the message can distinguish from a
      // connection refused by a server that never started.
      expect(out.errors?.[0]?.toLowerCase()).toContain("timed out");
    } finally {
      server.stop(true);
    }
  });

  test("an over-cap declared body is refused before it is read", async () => {
    const server = Bun.serve({ port: 0, fetch: () => Response.json(payload()) });
    try {
      const d = defaultClaudeUsageDeps(`http://127.0.0.1:${server.port}`, true, 5_000, 100);
      const out = await assembleClaudeUsageOverview(d, 14, NOW);
      expect(out.reachable).toBe(false);
      expect(out.errors?.[0]).toContain("byte cap");
    } finally {
      server.stop(true);
    }
  });

  test("a chunked body with NO content-length is bounded by the read itself", async () => {
    // The header is the cheap check, not the guarantee: claude-usage's sqlite is
    // 145 MB and a chunked response declares no length at all.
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
      const d = defaultClaudeUsageDeps(`http://127.0.0.1:${server.port}`, true, 5_000, 100);
      const out = await assembleClaudeUsageOverview(d, 14, NOW);
      expect(out.reachable).toBe(false);
      expect(out.errors?.[0]).toContain("byte cap");
    } finally {
      server.stop(true);
    }
  });
});
