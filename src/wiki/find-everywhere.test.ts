/**
 * Find everywhere — the three legs, the session join, fusion with heads
 * first, the bounds and every way a leg degrades. Driven against REAL
 * `buildWikiIndex` output over temp wikis (the session join reads what the
 * index parses out of `sessions:` frontmatter, the pool rule what the store
 * pairs), with huginn and claude-usage as injected fakes — and, for the fetch
 * seam's error labels, against real local HTTP servers.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { buildWikiIndex, getWikiIndex, type WikiIndex } from "./store.ts";
import {
  FIND_EVERYWHERE_LIMIT_DEFAULT,
  FIND_EVERYWHERE_LIMIT_MAX,
  LegFetchError,
  QUERY_MAX_CHARS,
  QUERY_MAX_WORDS,
  SESSIONS_HEAD_TOP,
  SESSIONS_TIMEOUT_MS,
  SNIPPET_MAX,
  __resetFindEverywhereIndexesForTest,
  capFindEverywhereQuery,
  findEverywhere,
  fuseLegs,
  markedSnippet,
  parseFindEverywhereLimit,
  plainSnippet,
  sessionPages,
  type FindEverywhereDeps,
  type FindEverywhereResponse,
  type FindEverywhereWiki,
} from "./find-everywhere.ts";
import {
  USAGE_MAX_BYTES,
  __resetFindEverywhereWarnsForTest,
  __setFindEverywhereDepsForTest,
  fetchLegJson,
  logLegFailures,
  uniqueWikiRoots,
  usageLegJson,
  findRowsWikiName,
  findSelfWikiName,
  registerWikiFindEverywhereRoute,
} from "../dashboard/routes/wiki-find-everywhere.ts";
import { createOriginMiddleware } from "../auth/origin.ts";
import type { Config } from "../config.ts";
import {
  everywhereRequestQuery,
  findFreeTokens,
  freeText,
  parseFindQuery,
} from "../dashboard/views/components/wiki-find.ts";
import { testTempDir } from "../test/temp-dir.ts";

const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const S3 = "33333333-3333-4333-8333-333333333333";
const sid = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;

function page(title: string, fm: string[] = [], body = "x"): string {
  return ["---", `title: ${title}`, ...fm, "---", "", body, ""].join("\n");
}

const dirs: string[] = [];
afterEach(async () => {
  __setFindEverywhereDepsForTest();
  __resetFindEverywhereIndexesForTest();
  __resetFindEverywhereWarnsForTest();
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function wiki(pages: Record<string, string>): Promise<{ root: string; index: WikiIndex }> {
  const root = await testTempDir(path.join(tmpdir(), "find-everywhere-"));
  dirs.push(root);
  for (const [rel, body] of Object.entries(pages)) {
    await mkdir(path.join(root, path.dirname(rel)), { recursive: true });
    await writeFile(path.join(root, rel), body, "utf8");
  }
  return { root, index: await buildWikiIndex(root) };
}

interface Fakes {
  huginn?: unknown | Error;
  /** `null` ⇒ no CLAUDE_USAGE_URL. */
  sessions?: unknown | Error | null;
  titles?: unknown | Error;
}

/** Deps over built wikis; each fake answers a fixed body or throws. */
function deps(
  wikis: Array<FindEverywhereWiki & { index: WikiIndex }>,
  fakes: Fakes,
  calls: string[] = [],
): FindEverywhereDeps {
  const answer = (v: unknown) => (v instanceof Error ? Promise.reject(v) : Promise.resolve(v));
  return {
    wikis: () => wikis,
    index: async (root) => wikis.find((w) => w.root === root)?.index ?? null,
    huginn: async (p) => {
      calls.push(`huginn ${p}`);
      return answer(fakes.huginn ?? { results: [] });
    },
    claudeUsage:
      fakes.sessions === null
        ? null
        : async (p) => {
            calls.push(`usage ${p}`);
            if (p.startsWith("/api/sessions-by-id")) return answer(fakes.titles ?? { sessions: [] });
            return answer(fakes.sessions ?? { sessions: [] });
          },
    now: () => Date.parse("2026-10-04T12:00:00Z"),
  };
}

/** A promise that settles only when `signal` aborts — a hung upstream. */
const hang = (signal: AbortSignal): Promise<never> =>
  new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));

const keyOf = (r: { wiki: string; relPath: string }) => `${r.wiki}:${r.relPath}`;

/** The `q` a recorded call to `leg` ("huginn" or "usage") sent to `/api/search`. */
const sentQ = (calls: string[], leg: "huginn" | "usage"): string =>
  new URL(`http://x${calls.find((c) => c.startsWith(`${leg} /api/search`))!.slice(leg.length + 1)}`).searchParams.get("q")!;

describe("fuseLegs — reciprocal rank fusion, heads first", () => {
  test("a leg's head leads even when another page is #2 in two legs", () => {
    // Plain RRF: M scores 2/61 ≈ 0.0328, H scores 1/60 ≈ 0.0167 — M wins.
    const fused = fuseLegs([
      { keys: ["T", "M"], heads: ["T"] },
      { keys: ["H", "M"], heads: ["H"] },
      { keys: ["S", "M"], heads: ["S"] },
    ]);
    const order = fused.map((f) => f.key);
    expect(order.slice(0, 3).sort()).toEqual(["H", "S", "T"]);
    expect(order[3]).toBe("M");
    expect(fused.find((f) => f.key === "M")!.head).toBe(false);
  });
});

describe("the query", () => {

  test("a 20,000-character query is cut before any leg runs, and the text leg stays fast", async () => {
    const a = await wiki({ "p.md": page("Palette") });
    const calls: string[] = [];
    const r = await findEverywhere("palette ".repeat(2500), 20, deps([{ name: "w", root: a.root, index: a.index, collections: ["c"] }], {}, calls));
    expect(r.sources.query.truncated).toBe(true);
    expect(Array.from(r.q).length).toBeLessThanOrEqual(QUERY_MAX_CHARS);
    expect(r.sources.text.ms).toBeLessThan(50);
    const sent = new URL(`http://x${calls.find((c) => c.startsWith("huginn"))!.slice(7)}`).searchParams.get("q")!;
    expect(sent.split(" ").length).toBeLessThanOrEqual(QUERY_MAX_WORDS);
  });

  test("`#12` reaches the remote legs as `12` and stays a hard number in the text leg", async () => {
    const a = await wiki({
      "a.md": page("Round 12 review"),
      "b.md": page("Review notes"),
    });
    const calls: string[] = [];
    const r = await findEverywhere("#12 review", 20, deps([{ name: "w", root: a.root, index: a.index, collections: ["c"] }], {}, calls));
    expect(calls.find((c) => c.startsWith("huginn"))).toContain("q=12+review&");
    expect(sentQ(calls, "usage")).toBe("12 review");
    expect(r.results.map((x) => [x.relPath, x.legs.text?.rank])).toEqual([["a.md", 1]]);
  });

  test("filter tokens never reach the remote legs", async () => {
    const a = await wiki({ "p.md": page("Palette") });
    const calls: string[] = [];
    await findEverywhere('find type:plan in:"two words" #tag palette', 20, deps([{ name: "w", root: a.root, index: a.index, collections: ["c"] }], {}, calls));
    expect(sentQ(calls, "usage")).toBe("find palette");
    expect(calls.find((c) => c.startsWith("huginn"))).toContain("q=find+palette&");
  });
});

describe("findEverywhere — legs and the join", () => {
  test("joins a claude-usage session onto the page whose sessions: names it, provider prefix or not", async () => {
    const a = await wiki({
      "plans/shared.mdx": page("Shared bucket rollout", [`sessions: [claude-code:${S1}]`]),
      "plans/other.mdx": page("Other plan", [`sessions: [${S3}]`]),
    });
    const b = await wiki({ "notes/twin.md": page("Twin note", [`sessions: [${S1}, ${S2}]`]) });
    const wikis = [
      { name: "alpha", root: a.root, index: a.index },
      { name: "beta", root: b.root, index: b.index },
    ];
    const r = await findEverywhere(
      "felles kode",
      20,
      deps(wikis, {
        sessions: {
          sessions: [
            { sessionId: S2, snippet: "the \u0002felles\u0003 bucket" },
            { sessionId: S1, snippet: "\u0002felles\u0003 \u0002kode\u0003-wiki" },
          ],
        },
        titles: { sessions: [{ sessionId: S1, title: "Find the felles page" }] },
      }),
    );
    expect(r.sources.sessions.status).toBe("ok");
    expect(r.sources.huginn).toMatchObject({ status: "unconfigured", error: "no wiki collections" });
    const shared = r.results.find((x) => keyOf(x) === "alpha:plans/shared.mdx")!;
    expect(shared.legs.sessions).toEqual([
      { id: S1, rank: 2, title: "Find the felles page", snippet: { text: "felles kode-wiki", marks: [[0, 6], [7, 11]] } },
    ]);
    expect(shared.legs.text).toBeUndefined();
    const twin = r.results.find((x) => keyOf(x) === "beta:notes/twin.md")!;
    expect(twin.legs.sessions!.map((s) => s.id)).toEqual([S2, S1]);
    expect(twin.head).toBe(true);
    expect(r.results.findIndex((x) => x === twin)).toBeLessThan(r.results.findIndex((x) => x === shared));
    expect(r.results.some((x) => x.relPath === "plans/other.mdx")).toBe(false);
  });

  test("a provider-prefixed id in claude-usage's answer joins like a bare one", async () => {
    const a = await wiki({ "p.md": page("P", [`sessions: [${S1}]`]) });
    const r = await findEverywhere(
      "palette",
      20,
      deps([{ name: "w", root: a.root, index: a.index }], { sessions: { sessions: [{ sessionId: `claude-code:${S1}`, snippet: "" }] } }),
    );
    expect(r.results.map((x) => x.legs.sessions?.[0]?.id)).toEqual([S1]);
  });

  test("huginn hits map through the wiki that owns the collection; unresolvable hits are dropped", async () => {
    const a = await wiki({ "plans/gate.mdx": page("Konsoll gate-kjøringer"), "plans/two.mdx": page("Two") });
    const calls: string[] = [];
    const r = await findEverywhere(
      "which gate runs",
      20,
      deps(
        [{ name: "kode", root: a.root, index: a.index, collections: ["kode-coll"] }],
        {
          sessions: null,
          huginn: {
            results: [
              { collection: "kode-coll", id: "plans/missing.mdx", snippet: "gone" },
              { collection: "unowned", id: "plans/gate.mdx", snippet: "wrong collection" },
              { collection: "kode-coll", id: "plans/gate.mdx", snippet: "  gate\n runs  " },
              { collection: "kode-coll", id: "plans/gate.mdx", snippet: "second chunk" },
              { collection: "kode-coll", id: "plans/two.mdx", snippet: "two" },
              { id: "no-collection" },
            ],
          },
        },
        calls,
      ),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("brief=true");
    expect(calls[0]).toContain("collection=kode-coll");
    expect(calls[0]).toContain("limit=15");
    const gate = r.results.find((x) => x.relPath === "plans/gate.mdx")!;
    expect(gate.legs.huginn).toEqual({ rank: 1, snippet: "gate runs" });
    // No other leg returned it, so huginn's #1 only votes (`agreedHuginnHeads`).
    expect(gate.head).toBe(false);
    expect(r.results.find((x) => x.relPath === "plans/two.mdx")!.legs.huginn!.rank).toBe(2);
    expect(r.results.some((x) => x.relPath === "plans/missing.mdx")).toBe(false);
  });

  test("a wiki that resolves the hit decides it: a hidden page is dropped, never found in the next wiki", async () => {
    const a = await wiki({ "plans/x.mdx": page("Gate old", ["signal: none"]) });
    const b = await wiki({ "plans/x.mdx": page("Gate live twin") });
    const r = await findEverywhere(
      "zzqq",
      20,
      deps(
        [
          { name: "first", root: a.root, index: a.index, collections: ["c"] },
          { name: "second", root: b.root, index: b.index, collections: ["c"] },
        ],
        { sessions: null, huginn: { results: [{ collection: "c", id: "plans/x.mdx" }] } },
      ),
    );
    expect(r.results).toEqual([]);
  });

  test("the remote legs drop what the palette's pool drops: retired, bookkeeping and attachment children", async () => {
    const a = await wiki({
      "plans/live.mdx": page("Gate live", [`sessions: [${S1}]`]),
      "plans/old.mdx": page("Gate old", [`sessions: [${S1}]`, "signal: none"]),
      "log.md": page("Gate log", [`sessions: [${S1}]`]),
      "plans/live-prototype.html": "<html><head><title>Gate prototype</title></head><body>x</body></html>",
    });
    expect(a.index.pages.find((p) => p.relPath === "plans/live-prototype.html")?.pairedBy).toBe("suffix");
    const r = await findEverywhere(
      "zzqq",
      20,
      deps([{ name: "w", root: a.root, index: a.index, collections: ["c"] }], {
        huginn: {
          results: [
            { collection: "c", id: "plans/live-prototype.html" },
            { collection: "c", id: "plans/old.mdx" },
            { collection: "c", id: "log.md" },
          ],
        },
        sessions: { sessions: [{ sessionId: S1, snippet: "gate" }] },
      }),
    );
    expect(r.results.map((x) => x.relPath)).toEqual(["plans/live.mdx"]);
  });
});

describe("findEverywhere — bounds and degrade", () => {
  test("indexes load under their own bound; a late or failing wiki is skipped and named, and no leg's ms counts the wait", async () => {
    const a = await wiki({ "plans/palette.mdx": page("Find palette") });
    const base = deps([{ name: "ok", root: a.root, index: a.index, collections: ["c"] }], {
      huginn: { results: [{ collection: "c", id: "plans/palette.mdx" }] },
      sessions: { sessions: [] },
    });
    const r = await findEverywhere("find palette", 20, {
      ...base,
      wikis: () => [
        { name: "ok", root: a.root, collections: ["c"] },
        { name: "slow", root: "/slow" },
        { name: "broken", root: "/broken" },
      ],
      index: async (root) => {
        if (root === "/slow") return new Promise(() => {});
        if (root === "/broken") throw new Error("ENOENT");
        await new Promise((res) => setTimeout(res, 120));
        return a.index;
      },
      indexTimeoutMs: 250,
    });
    expect(r.sources.indexes.skipped).toEqual([
      { wiki: "slow", error: "timeout" },
      { wiki: "broken", error: "failed" },
    ]);
    expect(r.sources.indexes.ms).toBeGreaterThanOrEqual(240);
    expect(r.sources.huginn.status).toBe("ok");
    expect(r.sources.huginn.ms).toBeLessThan(100);
    expect(r.sources.sessions.ms).toBeLessThan(100);
    expect(r.results.map((x) => x.relPath)).toEqual(["plans/palette.mdx"]);
  });

  test("a hung huginn is cut at its budget even when the seam ignores its signal", async () => {
    const a = await wiki({ "p.md": page("Palette") });
    const t0 = performance.now();
    const r = await findEverywhere("palette", 20, {
      ...deps([{ name: "w", root: a.root, index: a.index, collections: ["c"] }], { sessions: null }),
      huginn: () => new Promise(() => {}),
      huginnTimeoutMs: 80,
    });
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(r.sources.huginn).toMatchObject({ status: "error", error: "timeout" });
    expect(r.results.map((x) => x.relPath)).toEqual(["p.md"]);
  });

  test("the titles call has its own small budget and never costs the search", async () => {
    const a = await wiki({ "p.md": page("P", [`sessions: [${S1}]`]) });
    const r = await findEverywhere("zzqq", 20, {
      ...deps([{ name: "w", root: a.root, index: a.index }], {}),
      claudeUsage: async (p, signal) => {
        if (p.startsWith("/api/sessions-by-id")) return hang(signal);
        return { sessions: [{ sessionId: S1, snippet: "" }] };
      },
      sessionsTimeoutMs: 2000,
      titlesTimeoutMs: 60,
    });
    expect(r.sources.sessions.status).toBe("ok");
    expect(r.sources.sessions.ms).toBeLessThan(500);
    expect(r.results[0]!.legs.sessions![0]!.title).toBeUndefined();
  });

  test("the caller's abort reaches every leg's signal and is reported as aborted", async () => {
    const a = await wiki({ "p.md": page("Palette") });
    const ctrl = new AbortController();
    const seen: AbortSignal[] = [];
    const pending = findEverywhere("palette", 20, {
      ...deps([{ name: "w", root: a.root, index: a.index, collections: ["c"] }], {}),
      huginn: (_p, signal) => {
        seen.push(signal);
        return hang(signal);
      },
      claudeUsage: (_p, signal) => {
        seen.push(signal);
        return hang(signal);
      },
      signal: ctrl.signal,
      // Budgets far past the test: only the abort can end these legs.
      huginnTimeoutMs: 20_000,
      sessionsTimeoutMs: 20_000,
    });
    await new Promise((res) => setTimeout(res, 30));
    const t0 = performance.now();
    ctrl.abort();
    const r = await pending;
    expect(performance.now() - t0).toBeLessThan(500);
    expect(seen).toHaveLength(2);
    expect(seen.every((s) => s.aborted)).toBe(true);
    expect(r.sources.huginn).toMatchObject({ status: "error", error: "aborted" });
    expect(r.sources.sessions).toMatchObject({ status: "error", error: "aborted" });
  });

  test("each failure carries its own label", async () => {
    const a = await wiki({ "p.md": page("Palette", [`sessions: [${S1}]`]) });
    const run = (huginn: unknown, sessions: unknown) =>
      findEverywhere("palette", 20, deps([{ name: "w", root: a.root, index: a.index, collections: ["c"] }], { huginn, sessions }));
    const r1 = await run(new LegFetchError("unreachable"), new LegFetchError("http", 503));
    expect(r1.sources.huginn.error).toBe("unreachable");
    expect(r1.sources.sessions.error).toBe("HTTP 503");
    const r2 = await run({ nope: true }, { sessions: "not a list" });
    expect(r2.sources.huginn.error).toBe("bad response");
    expect(r2.sources.sessions.error).toBe("bad response");
    const r3 = await run(new LegFetchError("bad response"), new Error("boom"));
    expect(r3.sources.huginn.error).toBe("bad response");
    expect(r3.sources.sessions.error).toBe("failed");
    // The text leg answers whatever the remote legs did.
    expect(r3.results[0]!.legs.text?.rank).toBe(1);
  });

  test("a failed title lookup keeps the leg ok", async () => {
    const a = await wiki({ "p.md": page("Palette", [`sessions: [${S1}]`]) });
    const r = await findEverywhere(
      "palette",
      20,
      deps([{ name: "w", root: a.root, index: a.index }], {
        sessions: { sessions: [{ sessionId: S1, snippet: "palette" }] },
        titles: new Error("HTTP 500"),
      }),
    );
    expect(r.sources.sessions.status).toBe("ok");
    expect(r.results[0]!.legs.sessions![0]!.title).toBeUndefined();
  });
});

describe("fetchLegJson — the route's fetch seam", () => {
  test("labels a closed port, an HTTP status, a non-JSON body and an over-cap body", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const p = new URL(req.url).pathname;
        if (p === "/503") return new Response("down", { status: 503 });
        if (p === "/html") return new Response("<html>not json</html>");
        if (p === "/big") return new Response(JSON.stringify({ pad: "x".repeat(5000) }));
        return Response.json({ ok: true });
      },
    });
    const dead = Bun.serve({ port: 0, fetch: () => new Response("") });
    const deadUrl = `http://127.0.0.1:${dead.port}`;
    dead.stop(true);
    const base = `http://127.0.0.1:${server.port}`;
    const kind = async (url: string, max = 100_000) => {
      try {
        await fetchLegJson(url, AbortSignal.timeout(2000), max);
        return "ok";
      } catch (err) {
        return err instanceof LegFetchError ? err.message : `other: ${String(err)}`;
      }
    };
    try {
      expect(await kind(`${base}/ok`)).toBe("ok");
      expect(await kind(`${base}/503`)).toBe("HTTP 503");
      expect(await kind(`${base}/html`)).toBe("bad response");
      expect(await kind(`${base}/big`, 1000)).toBe("bad response");
      expect(await kind(`${deadUrl}/x`)).toBe("unreachable");
    } finally {
      server.stop(true);
    }
  });
});

describe("helpers", () => {
  test("sessionPages keys bare ids, drops malformed refs, and is rebuilt per index build", async () => {
    const a = await wiki({
      "a.md": page("A", [`sessions: [claude-code:${S1}, ${S1}, "bad id with space", opencode:ses_abc]`]),
      "b.md": page("B", [`sessions: [${S1}]`]),
    });
    const map = sessionPages(a.index);
    expect(map.get(S1)).toEqual(["a.md", "b.md"]);
    expect(map.get("ses_abc")).toEqual(["a.md"]);
    expect([...map.keys()].some((k) => k.includes(" "))).toBe(false);
    expect(sessionPages(a.index)).toBe(map);
  });

  test("markedSnippet turns markers into offsets, collapses whitespace and caps the text", () => {
    expect(markedSnippet("  a \u0002hit\u0003\n\n b \u0002\u0003 ")).toEqual({ text: "a hit b", marks: [[2, 5]] });
    const long = markedSnippet(`${"x".repeat(SNIPPET_MAX - 2)}\u0002abcdef\u0003 tail`);
    expect(Array.from(long.text)).toHaveLength(SNIPPET_MAX + 1);
    expect(long.text.endsWith("ab…")).toBe(true);
    expect(long.marks).toEqual([[SNIPPET_MAX - 2, SNIPPET_MAX]]);
    expect(markedSnippet(`${"y".repeat(SNIPPET_MAX + 5)}\u0002late\u0003`).marks).toEqual([]);
  });
});

describe("GET /api/wiki/find-everywhere", () => {
  const config = { knowledgeApiUrl: "http://unused", claudeUsageUrl: null } as unknown as Config;

  test("answers the core's JSON, no-store, and an empty set for a one-letter query", async () => {
    const a = await wiki({ "p.md": page("Palette") });
    __setFindEverywhereDepsForTest(deps([{ name: "w", root: a.root, index: a.index }], { sessions: null }));
    const app = new Hono();
    registerWikiFindEverywhereRoute(app, config);
    const res = await app.request("/api/wiki/find-everywhere?q=palette&limit=5");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { q: string; results: Array<{ relPath: string; wiki: string }> };
    expect(body.q).toBe("palette");
    expect(body.results.map((r) => `${r.wiki}:${r.relPath}`)).toEqual(["w:p.md"]);
    const short = (await (await app.request("/api/wiki/find-everywhere?q=p")).json()) as { results: unknown[] };
    expect(short.results).toEqual([]);
  });

  test("`lists=last` takes a wiki's list as it was last read, and reads only one that has none", async () => {
    const a = await wiki({ "p.md": page("Palette") }), b = await wiki({ "q.md": page("Palette two") });
    await getWikiIndex({ root: a.root });
    const read: string[] = [];
    const base = deps([{ name: "a", root: a.root, index: a.index }, { name: "b", root: b.root, index: b.index }], { sessions: null });
    __setFindEverywhereDepsForTest({ ...base, index: async (root) => { read.push(root === a.root ? "a" : "b"); return base.index(root); } });
    const app = new Hono();
    registerWikiFindEverywhereRoute(app, config);
    const found = async (query: string) => ((await (await app.request(`/api/wiki/find-everywhere?q=palette${query}`)).json()) as { results: { wiki: string }[] }).results.map((r) => r.wiki).sort();
    expect([await found("&lists=last"), read.splice(0)]).toEqual([["a", "b"], ["b"]]);
    expect([await found(""), read.sort()]).toEqual([["a", "b"], ["a", "b"]]);
  });

  for (const mode of ["off", "authenticating"] as const) {
    test(`a cross-site request is refused 403 before any upstream call (origin guard, ${mode})`, async () => {
      const a = await wiki({ "p.md": page("Palette") });
      const calls: string[] = [];
      __setFindEverywhereDepsForTest(deps([{ name: "w", root: a.root, index: a.index, collections: ["c"] }], {}, calls));
      const app = new Hono();
      app.use("*", createOriginMiddleware([], 3010, mode));
      registerWikiFindEverywhereRoute(app, config);
      const res = await app.request("/api/wiki/find-everywhere?q=palette", {
        headers: { "sec-fetch-site": "cross-site", origin: "https://evil.example" },
      });
      expect(res.status).toBe(403);
      expect(calls).toEqual([]);
      const own = await app.request("/api/wiki/find-everywhere?q=palette", { headers: { "sec-fetch-site": "same-origin" } });
      expect(own.status).toBe(200);
      expect(calls.length).toBeGreaterThan(0);
    });
  }
});

// ── Fix round 1 ─────────────────────────────────────────────────────────────

describe("fix round 1 — sessions budget and the titles call (item 6)", () => {

  test("the leg's ms is the search alone and the titles outcome is reported beside it", async () => {
    const a = await wiki({ "p.md": page("P", [`sessions: [${S1}]`]) });
    const r = await findEverywhere("zzqq", 20, {
      ...deps([{ name: "w", root: a.root, index: a.index }], {}),
      claudeUsage: async (p, signal) => {
        if (p.startsWith("/api/sessions-by-id")) return hang(signal);
        return { sessions: [{ sessionId: S1, snippet: "" }] };
      },
      titlesTimeoutMs: 300,
    });
    expect(r.sources.sessions.status).toBe("ok");
    expect(r.sources.sessions.ms).toBeLessThan(150);
    expect(r.sources.sessions.titles).toBe("timeout");
  });
});

describe("fix round 1 — a late index answers from its last-good build (item 7)", () => {
  test("after one good load, a rebuild past the bound serves the last-good index and says stale", async () => {
    const a = await wiki({ "plans/palette.mdx": page("Find palette") });
    let slow = false;
    const d: FindEverywhereDeps = {
      ...deps([{ name: "w", root: a.root, index: a.index }], { sessions: null }),
      index: async () => (slow ? new Promise<WikiIndex>(() => {}) : a.index),
      indexTimeoutMs: 80,
    };
    const first = await findEverywhere("find palette", 20, d);
    slow = true;
    const second = await findEverywhere("find palette", 20, d);
    expect(second.results.map((x) => x.relPath)).toEqual(["plans/palette.mdx"]);
    expect(second.sources.indexes.skipped).toEqual([]);
    expect(first.sources.indexes.stale).toEqual([]);
    expect(second.sources.indexes.stale).toEqual([{ wiki: "w", error: "timeout" }]);
  });

  test("a wiki with no last-good index is still skipped", async () => {
    const a = await wiki({ "p.md": page("Palette") });
    const r = await findEverywhere("palette", 20, {
      ...deps([{ name: "w", root: a.root, index: a.index }], { sessions: null }),
      index: async () => new Promise<WikiIndex>(() => {}),
      indexTimeoutMs: 60,
    });
    expect(r.sources.indexes.skipped).toEqual([{ wiki: "w", error: "timeout" }]);
    expect(r.sources.indexes.stale).toEqual([]);
  });

  test("a rebuild that lands after the bound becomes the next request's index", async () => {
    const a = await wiki({ "old.md": page("Old palette") });
    const b = await wiki({ "new.md": page("New palette") });
    let release!: (i: WikiIndex) => void;
    let mode: "a" | "late" | "b" = "a";
    const d: FindEverywhereDeps = {
      ...deps([{ name: "w", root: a.root, index: a.index }], { sessions: null }),
      index: async () => {
        if (mode === "a") return a.index;
        if (mode === "b") return new Promise<WikiIndex>(() => {});
        return new Promise<WikiIndex>((res) => (release = res));
      },
      indexTimeoutMs: 60,
    };
    await findEverywhere("palette", 20, d);
    mode = "late";
    const stale = await findEverywhere("palette", 20, d);
    expect(stale.results.map((x) => x.relPath)).toEqual(["old.md"]);
    release(b.index);
    await new Promise((res) => setTimeout(res, 10));
    mode = "b";
    const r = await findEverywhere("palette", 20, d);
    expect(r.sources.indexes.stale).toEqual([{ wiki: "w", error: "timeout" }]);
    expect(r.results.map((x) => x.relPath)).toEqual(["new.md"]);
  });
});

describe("fix round 1 — session ranks count well-formed rows (item 12)", () => {
  test("malformed rows shift neither ranks nor the head gate", async () => {
    const a = await wiki({ "p.md": page("P", [`sessions: [${S1}]`]) });
    const junk = [{ sessionId: 42 }, { sessionId: "bad id" }, null, { sessionId: "" }, { nope: true }, { sessionId: "x y" }];
    const r = await findEverywhere(
      "zzqq",
      20,
      deps([{ name: "w", root: a.root, index: a.index }], { sessions: { sessions: [...junk, { sessionId: S1, snippet: "" }] } }),
    );
    expect(r.results.map((x) => [x.relPath, x.legs.sessions![0]!.rank, x.head])).toEqual([["p.md", 1, true]]);
  });
});

describe("fix round 1 — a lone surrogate reaches claude-usage (item 13)", () => {
  test("the session search URL is built without throwing", async () => {
    const a = await wiki({ "p.md": page("Felles", [`sessions: [${S1}]`]) });
    const calls: string[] = [];
    const r = await findEverywhere(
      "felles \uD800 wiki",
      20,
      deps([{ name: "w", root: a.root, index: a.index }], { sessions: { sessions: [{ sessionId: S1, snippet: "" }] } }, calls),
    );
    expect(r.sources.sessions.status).toBe("ok");
    expect(sentQ(calls, "usage")).toBe("felles � wiki");
  });
});

// ── Fix round 2 ─────────────────────────────────────────────────────────────

describe("fix round 2 — registry entries sharing a root merge collections (item 2)", () => {
  test("uniqueWikiRoots keeps the first name and unions the collections", async () => {
    const a = await wiki({ "p.md": page("P") });
    const kept = uniqueWikiRoots([
      { name: "a", root: a.root, collections: ["c1"] },
      { name: "b", root: `${a.root}/`, collections: ["c2", "c1"] },
      { name: "c", root: "/elsewhere" },
    ]);
    expect(kept.map((w) => [w.name, w.collections])).toEqual([
      ["a", ["c1", "c2"]],
      ["c", undefined],
    ]);
  });

  test("the route asks huginn for both collections and a c2 hit resolves once", async () => {
    const a = await wiki({ "p.md": page("Palette") });
    const calls: string[] = [];
    const base = deps(
      [{ name: "a", root: a.root, index: a.index }],
      { sessions: null, huginn: { results: [{ collection: "c2", id: "p.md", relevance: 1, snippet: "zzqq" }] } },
      calls,
    );
    __setFindEverywhereDepsForTest({
      ...base,
      wikis: () => [
        { name: "a", root: a.root, collections: ["c1"] },
        { name: "b", root: a.root, collections: ["c2"] },
      ],
    });
    const app = new Hono();
    registerWikiFindEverywhereRoute(app, { knowledgeApiUrl: "http://unused", claudeUsageUrl: null } as unknown as Config);
    const res = await app.request("/api/wiki/find-everywhere?q=zzqq");
    const body = (await res.json()) as FindEverywhereResponse;
    const sent = new URL(`http://x${calls.find((c) => c.startsWith("huginn"))!.slice(7)}`).searchParams.getAll("collection");
    expect(sent).toEqual(["c1", "c2"]);
    expect(body.results.map((r) => [keyOf(r), r.legs.huginn?.rank])).toEqual([["a:p.md", 1]]);
  });
});

describe("fix round 2 — the palette's request parses back to the box's free words (item 4)", () => {
  // `wire` is what the palette sends: the free words' text forms, joined.
  const wire = (box: string) =>
    findFreeTokens(box)
      .map((t) => t.text)
      .join(" ");
  const boxes: Array<[string, string]> = [
    ['"type:plan" felles', "type:plan felles"],
    ['"#tag" felles', "#tag felles"],
    ['foo:"x type:plan"', "foo:x type:plan"],
    ['"#12"', "#12"],
  ];
  for (const [box, remote] of boxes) {
    test(`${box} reaches the legs as the box's words`, async () => {
      const sent = wire(box);
      expect(findFreeTokens(sent)).toEqual(findFreeTokens(box));
      const cap = capFindEverywhereQuery(sent);
      expect(cap.remote).toBe(freeText(box));
      expect(cap.remote).toBe(remote);
      const parsed = parseFindQuery(cap.text);
      expect([parsed.types, parsed.tags, parsed.numbers]).toEqual([[], [], []]);
      const a = await wiki({ "p.md": page("P") });
      const calls: string[] = [];
      await findEverywhere(sent, 20, deps([{ name: "w", root: a.root, index: a.index, collections: ["c"] }], {}, calls));
      expect(sentQ(calls, "usage")).toBe(remote);
    });
  }

  test("the palette sends exactly that form", () => {
    for (const [box] of boxes) expect(everywhereRequestQuery(box)).toBe(wire(box));
  });
});

describe("fix round 2 — legs and logging pins (item 6)", () => {

  test("a session id with surrounding white space still joins", async () => {
    const a = await wiki({ "p.md": page("P", [`sessions: [${S1}]`]) });
    const r = await findEverywhere(
      "zzqq",
      20,
      deps([{ name: "w", root: a.root, index: a.index }], { sessions: { sessions: [{ sessionId: `  ${S1} `, snippet: "" }] } }),
    );
    expect(r.results.map((x) => x.relPath)).toEqual(["p.md"]);
  });

  // `ab` and `a­b` collate as equal under ICU; by code unit `ab` is first.
  const twins = (index: WikiIndex, order: "ab-first" | "shy-first") => {
    const w = [
      { name: "ab", root: "/r-ab", index },
      { name: "a­b", root: "/r-shy", index },
    ];
    return order === "ab-first" ? w : [w[1]!, w[0]!];
  };
});

// ── Fix round 3 (class check) ───────────────────────────────────────────────

/** The huginn #1 `id` for `q` (relevance 1, this snippet), and what the other legs made of it. */
async function huginnOne(
  files: Record<string, string>,
  q: string,
  id: string,
  snippet: string,
  sessions: unknown[] | null = null,
): Promise<FindEverywhereResponse["results"][number]> {
  const a = await wiki(files);
  const r = await findEverywhere(
    q,
    20,
    deps([{ name: "w", root: a.root, index: a.index, collections: ["c"] }], {
      sessions: sessions === null ? null : { sessions },
      huginn: { results: [{ collection: "c", id, relevance: 1, snippet }] },
    }),
  );
  return r.results.find((x) => x.relPath === id)!;
}
