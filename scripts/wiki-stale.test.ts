import { test, expect, describe } from "bun:test";
import { parseStaleArgs, runWikiStale, type FetchJson } from "./wiki-stale.ts";
import { WIKI_MODEL_ROOT_REASON, WIKI_READONLY_REASON, wikiNoEgressReason } from "../src/wiki/readonly.ts";

const report = {
  wiki: "w",
  readonly: false,
  asOfMs: Date.parse("2026-10-25T23:59:59.999Z"),
  page: { relPath: "repos/x.md", title: "X" },
  changed: true,
  dirty: false,
  lastChangeMs: Date.parse("2026-10-23T10:00:00Z"),
  hits: [{ line: 124, target: "plans/p.mdx", said: ["proposed"], now: "shipped", text: "- [[plans/p]] — forslag 22.10" }],
  buckets: {
    counts: { toCheck: 1, mentions: 0, pointers: 0, history: 1, changedSince: 0 },
    linking: [
      { relPath: "repos/api.md", title: "API", bucket: "toCheck", lastChangeMs: Date.parse("2026-10-06T00:00:00Z"), passages: [{ line: 59, text: "pin rule from [[repos/x]] on 12.10", claim: "date" }] },
      { relPath: "archive/a.md", title: "A", bucket: "history", passages: [] },
    ],
  },
  movedWith: [{ relPath: "plans/p.mdx", n: 2 }],
};

/** A fake muninn: records every URL, answers by query. */
function fake(answer: (q: URLSearchParams) => Record<string, unknown>, urls: string[] = []): FetchJson {
  return async (url) => {
    urls.push(url);
    return { status: 200, body: answer(new URL(url).searchParams) };
  };
}

describe("D13: it never fails and never holds a handoff", () => {
  test("a 200 with an unexpected shape is a line, never a throw — summary, page and session", async () => {
    const empty = fake(() => ({}));
    for (const argv of [["--wiki", "w"], ["--wiki", "w", "--pages", "a.md"], ["--wiki", "w", "--session", "claude-code:abc"]]) {
      const out = await runWikiStale(argv, { fetchJson: empty, env: {} });
      expect(out.join("\n")).toContain("unexpected answer");
    }
  });

  test("one overall deadline: a muninn that never answers costs the deadline once, not a timeout per call", async () => {
    let calls = 0;
    const never: FetchJson = () => {
      calls++;
      return new Promise(() => {});
    };
    const t0 = Date.now();
    const out = await runWikiStale(["--wiki", "w", "--pages", "a.md", "b.md", "c.md"], { fetchJson: never, env: {}, deadlineMs: 150 });
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(calls).toBe(1);
    expect(out).toContain("wiki-stale: muninn did not answer in 0.15 s — no stale report");
  });

  test("--json: every line parses as JSON — notices, errors and the readonly line included", async () => {
    const answers = fake((q) =>
      q.has("session")
        ? { readonly: true, session: { id: "claude-code:abc", found: true, asOfMs: 1, truncated: true, pages: ["repos/x.md", "nope.md"] } }
        : q.get("page") === "nope.md"
          ? { error: "no page nope.md" }
          : { ...report, readonly: true },
    );
    const out = await runWikiStale(["--wiki", "w", "--session", "claude-code:abc", "--check", "--json"], { fetchJson: answers, env: {} });
    expect(out.length).toBeGreaterThan(3);
    for (const line of out) expect(() => JSON.parse(line)).not.toThrow();
    const notices = out.map((l) => JSON.parse(l)).filter((o) => typeof o.notice === "string").map((o) => o.notice);
    expect(notices).toContain("check unavailable: readonly instance");
    expect(notices.some((n: string) => n.includes("no page nope.md"))).toBe(true);
  });

  test("--session prints the memo's as-of and its clipping", async () => {
    const out = await runWikiStale(["--wiki", "w", "--session", "claude-code:abc"], {
      env: {},
      fetchJson: fake((q) =>
        q.has("session")
          ? { session: { id: "claude-code:abc", found: true, asOfMs: Date.parse("2026-10-25T10:30:00Z"), truncated: true, filesCapped: true, pages: [] } }
          : report,
      ),
    });
    const text = out.join("\n");
    expect(text).toContain("work memo as of 2026-10-25 10:30Z");
    expect(text).toContain("200-session cap");
    expect(text).toContain("200-file cap");
  });
});

describe("A10: --check streams, a slow page never starves the next, and an unavailable store is said", () => {
  const verdictEvents = (relPath: string) =>
    (async function* () {
      yield { event: "start", data: { toCheck: 1, cached: 0, toCall: 1, left: 0 } };
      yield { event: "verdict", data: { relPath, verdict: "stale", reason: "moved", cached: false, edit: null } };
      yield { event: "done", data: { calls: 1, verdicts: 1, errors: 0, left: 0 } };
    })();
  const pageReport = (relPath: string) => ({ ...report, page: { relPath, title: relPath } });

  test("a Check that hangs on page a ends at its own deadline, and page b is still checked", async () => {
    const out = await runWikiStale(["--wiki", "w", "--pages", "a.md", "b.md", "--check"], {
      deadlineMs: 2_000,
      checkDeadlineMs: 100,
      fetchJson: fake((q) => pageReport(q.get("page")!)),
      postSse: async (_url, body) => (body.page === "a.md" ? new Promise(() => {}) : { status: 200, events: verdictEvents("linker-of-b.md") }),
    });
    expect(out).toContain("wiki-stale: check a.md did not finish in 0.1 s");
    expect(out.join("\n")).toContain("linker-of-b.md [stale: moved]");
  });

  test("the free reports keep their own budget: a Check's time is not charged to it, nor bounded by it", async () => {
    const t0 = Date.now();
    const out = await runWikiStale(["--wiki", "w", "--pages", "a.md", "b.md", "--check"], {
      deadlineMs: 200,
      checkDeadlineMs: 5_000,
      fetchJson: (url) => (new URL(url).searchParams.get("page") === "b.md" ? new Promise(() => {}) : Promise.resolve({ status: 200, body: pageReport("a.md") })),
      postSse: async () => {
        await Bun.sleep(300);
        return { status: 200, events: verdictEvents("linker-of-a.md") };
      },
    });
    expect(out.join("\n")).toContain("linker-of-a.md [stale: moved]");
    expect(out).toContain("wiki-stale: muninn did not answer in 0.2 s — no stale report");
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  test("--check --json: every line parses, each streamed event one line", async () => {
    const lines: string[] = [];
    await runWikiStale(["--wiki", "w", "--pages", "a.md", "--check", "--json"], {
      fetchJson: fake(() => pageReport("a.md")),
      postSse: async () => ({ status: 200, events: verdictEvents("linker-of-a.md") }),
      write: (l) => lines.push(l),
    });
    for (const l of lines) expect(() => JSON.parse(l)).not.toThrow();
    expect(lines.map((l) => JSON.parse(l).event).filter(Boolean)).toEqual(["start", "verdict", "done"]);
  });

  test("the free budget is shared: slow GETs on several pages spend one 25 s budget between them", async () => {
    const out = await runWikiStale(["--wiki", "w", "--pages", "a.md", "b.md", "c.md"], {
      deadlineMs: 200,
      fetchJson: async (url) => {
        await Bun.sleep(120);
        return { status: 200, body: pageReport(new URL(url).searchParams.get("page")!) };
      },
    });
    expect(out).toContain("a.md — a.md");
    expect(out).toContain("wiki-stale: muninn did not answer in 0.2 s — no stale report");
    expect(out.join("\n")).not.toContain("b.md — b.md");
    expect(out.join("\n")).not.toContain("c.md — c.md");
  });

  test("verdicts: unavailable says the verdict store is unavailable, not zero stale lines", async () => {
    const out = await runWikiStale(["--wiki", "w", "--pages", "repos/x.md"], {
      fetchJson: fake(() => ({ ...report, staleLines: 0, hits: report.hits.map((h) => ({ ...h, confirmation: "unconfirmed" })), verdicts: "unavailable" })),
    });
    const text = out.join("\n");
    expect(text).not.toContain("stale status lines: 0");
    expect(text).toContain("stale status lines: unknown — the verdict store is unavailable");
    const summary = await runWikiStale(["--wiki", "w"], {
      fetchJson: fake(() => ({ wiki: "w", verdicts: "unavailable", totals: { staleLines: 0, toCheck: 1, changedPages: 1, hits: 2 }, pages: [] })),
    });
    expect(summary.join("\n")).toContain("the verdict store is unavailable");
    expect(summary.join("\n")).not.toContain("w: 0 stale status line(s)");
  });

  test("the script prints each verdict as its event arrives, not at exit", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let released = false;
    const enc = new TextEncoder();
    const frame = (event: string, data: unknown) => enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const server = Bun.serve({
      port: 0,
      idleTimeout: 30,
      fetch(req) {
        if (req.method === "GET") return Response.json(report);
        return new Response(
          new ReadableStream({
            async start(ctrl) {
              ctrl.enqueue(frame("start", { toCheck: 2, cached: 0, toCall: 2, left: 0 }));
              ctrl.enqueue(frame("verdict", { relPath: "repos/api.md", verdict: "stale", reason: "early", cached: false, edit: null }));
              await held;
              ctrl.enqueue(frame("done", { calls: 2, verdicts: 1, errors: 0, left: 0 }));
              ctrl.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    const timer = setTimeout(() => ((released = true), release()), 4_000);
    try {
      const proc = Bun.spawn(["bun", "--no-env-file", `${import.meta.dir}/wiki-stale.ts`, "--wiki", "w", "--pages", "repos/x.md", "--check", "--base-url", `http://127.0.0.1:${server.port}`], { stdout: "pipe", stderr: "pipe" });
      const dec = new TextDecoder();
      let seen = "";
      let earlyBeforeRelease = false;
      for await (const chunk of proc.stdout as unknown as AsyncIterable<Uint8Array>) {
        seen += dec.decode(chunk, { stream: true });
        if (seen.includes("repos/api.md [stale: early]") && !released) {
          earlyBeforeRelease = true;
          released = true;
          release();
        }
      }
      expect(await proc.exited).toBe(0);
      expect(earlyBeforeRelease).toBe(true);
      expect(seen).toContain("done: 2 call(s), 1 verdict(s), 0 error(s)");
    } finally {
      clearTimeout(timer);
      release();
      server.stop(true);
    }
  }, 15_000);
});

describe("--send: drafted edits for other pages go to the Gardener, the run's own pages never do (D12)", () => {
  const TRICKY = `it's "quoted", \`ticked\`, $HOME and $(rm -rf x) — ünïcødé ✓ 23.05`;
  type Verdict = { relPath: string; verdict: string; reason?: string; edit: { old: string; new: string } | null };
  /** A stub muninn on a real port: the page report, Check's SSE stream and the send route, recording each send. */
  function stub(opts: { verdicts: Record<string, Verdict[]>; send?: (body: Record<string, any>) => Response; check?: () => Response; readonly?: string | false; resolve?: (ref: string) => string }) {
    const sends: { raw: string; body: Record<string, any>; contentType: string | null }[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        if (req.method === "GET" && u.pathname === "/api/wiki/stale") {
          const rel = (opts.resolve ?? ((r: string) => r))(u.searchParams.get("page") ?? "");
          return Response.json({ ...report, readonly: opts.readonly ?? false, page: { relPath: rel, title: rel } });
        }
        if (req.method === "POST" && u.pathname === "/api/wiki/stale/check") {
          if (opts.check) return opts.check();
          const { page } = (await req.json()) as { page: string };
          const vs = opts.verdicts[page] ?? [];
          const frames = [
            ["start", { type: "start", changed: page, toCheck: vs.length, cached: 0, toCall: vs.length, left: 0 }],
            ...vs.map((v) => ["verdict", { type: "verdict", reason: "r", cached: false, ...v }]),
            ["done", { type: "done", calls: vs.length, joined: 0, verdicts: vs.length, errors: 0, left: 0 }],
          ];
          return new Response(frames.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
        }
        if (req.method === "POST" && u.pathname === "/api/wiki/stale/send") {
          const raw = await req.text();
          const body = JSON.parse(raw) as Record<string, any>;
          sends.push({ raw, body, contentType: req.headers.get("content-type") });
          return opts.send ? opts.send(body) : Response.json({ ok: true, outcome: "sent", groupKey: `stale-check:${body.page}:1`, supersedes: null, pages: [body.linking], fixes: 1, dropped: [] });
        }
        return new Response("404 Not Found", { status: 404 });
      },
    });
    return { sends, base: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
  }
  const edit = (old: string) => ({ old, new: "x" });

  test("own pages (by path without extension, and by the relPath the route resolved) are «yours»; others are sent with old exactly as drafted", async () => {
    const s = stub({
      resolve: (ref) => (ref === "Own Title" ? "notes/titled.md" : ref),
      verdicts: {
        "a.md": [
          { relPath: "notes/own.md", verdict: "stale", edit: edit("own text") },
          { relPath: "notes/titled.md", verdict: "stale", edit: edit("titled text") },
          { relPath: "notes/other.md", verdict: "stale", edit: edit(TRICKY) },
          { relPath: "notes/noedit.md", verdict: "stale", edit: null },
          { relPath: "notes/fine.md", verdict: "true", edit: null },
        ],
      },
    });
    try {
      // `Own Title` is reported after a.md's Check: the sends wait for its relPath.
      const out = await runWikiStale(["--wiki", "w", "--pages", "a.md", "notes/own", "Own Title", "--check", "--send", "--base-url", s.base], { env: {} });
      expect(s.sends).toHaveLength(1);
      expect(s.sends[0]!.contentType).toBe("application/json");
      expect(s.sends[0]!.body).toEqual({ wiki: "w", page: "a.md", kind: "passage", linking: "notes/other.md", variant: "new", old: TRICKY });
      expect(JSON.parse(s.sends[0]!.raw).old).toBe(TRICKY);
      const sendLines = out.slice(out.indexOf("send to the Gardener:") + 1);
      expect(sendLines).toEqual([
        "  notes/own.md (after a.md): yours — fix it by hand",
        "  notes/titled.md (after a.md): yours — fix it by hand",
        "  notes/other.md (after a.md): sent — group stale-check:a.md:1, card pages notes/other.md",
        "  notes/noedit.md (after a.md): stale, no drafted edit — fix by hand",
      ]);
    } finally {
      s.stop();
    }
  });

  // Fix round 2 batch 5, finding 2: `--pages foo` resolved to plans/foo.md
  // owns that page only; archive/foo.md shares the stem and is sent.
  test("a bare stem the route resolved owns its resolved page, not a same-stem page in another folder", async () => {
    const s = stub({
      resolve: (ref) => (ref === "foo" ? "plans/foo.md" : ref),
      verdicts: {
        "plans/foo.md": [
          { relPath: "plans/foo.md", verdict: "stale", edit: edit("self") },
          { relPath: "archive/foo.md", verdict: "stale", edit: edit("archived") },
        ],
      },
    });
    try {
      const out = await runWikiStale(["--wiki", "w", "--pages", "foo", "--check", "--send", "--base-url", s.base], { env: {} });
      expect(s.sends.map((x) => x.body.linking)).toEqual(["archive/foo.md"]);
      expect(out.slice(out.indexOf("send to the Gardener:") + 1)).toEqual([
        "  plans/foo.md (after plans/foo.md): yours — fix it by hand",
        "  archive/foo.md (after plans/foo.md): sent — group stale-check:plans/foo.md:1, card pages archive/foo.md",
      ]);
    } finally {
      s.stop();
    }
  });

  test("a JSON refusal is one line with its status and error, and the next page is still sent", async () => {
    const held = "notes/held.md is held by another Gardener card (Lint, lint:1): accept or dismiss it first.";
    const s = stub({
      verdicts: { "a.md": [{ relPath: "notes/held.md", verdict: "stale", edit: edit("h") }, { relPath: "notes/other.md", verdict: "stale", edit: edit("o") }] },
      send: (b) => (b.linking === "notes/held.md" ? Response.json({ error: held }, { status: 409 }) : Response.json({ ok: true, outcome: "sent", groupKey: "g:2", supersedes: "g:1", pages: ["notes/held.md", "notes/other.md"], fixes: 2, dropped: [] })),
    });
    try {
      const out = await runWikiStale(["--wiki", "w", "--pages", "a.md", "--check", "--send", "--base-url", s.base], { env: {} });
      expect(s.sends.map((x) => x.body.linking)).toEqual(["notes/held.md", "notes/other.md"]);
      expect(out).toContain(`  notes/held.md (after a.md): refused — HTTP 409: ${held}`);
      expect(out).toContain("  notes/other.md (after a.md): sent — group g:2, card pages notes/held.md, notes/other.md (replaces g:1)");
    } finally {
      s.stop();
    }
  });

  test("a muninn without the send route (a non-JSON 404) is said once, and nothing more is sent", async () => {
    const s = stub({
      verdicts: { "a.md": [{ relPath: "notes/b.md", verdict: "stale", edit: edit("b") }, { relPath: "notes/c.md", verdict: "stale", edit: edit("c") }] },
      send: () => new Response("404 Not Found", { status: 404 }),
    });
    try {
      const out = await runWikiStale(["--wiki", "w", "--pages", "a.md", "--check", "--send", "--base-url", s.base], { env: {} });
      expect(s.sends).toHaveLength(1);
      expect(out.filter((l) => l.includes("no send route"))).toEqual([`wiki-stale: ${s.base} has no send route (POST /api/wiki/stale/send) — nothing was sent to the Gardener`]);
      expect(out.join("\n")).not.toContain("notes/c.md (after");
    } finally {
      s.stop();
    }
  });

  test("readonly: no Check and no send, one notice each; a readonly refusal from the send route stops the rest", async () => {
    const ro = stub({ readonly: "instance", verdicts: { "a.md": [{ relPath: "notes/b.md", verdict: "stale", edit: edit("b") }] } });
    try {
      const out = await runWikiStale(["--wiki", "w", "--pages", "a.md", "--check", "--send", "--base-url", ro.base], { env: {} });
      expect(ro.sends).toHaveLength(0);
      expect(out.slice(-2)).toEqual(["check unavailable: readonly instance", "send unavailable: readonly instance — nothing was sent to the Gardener"]);
    } finally {
      ro.stop();
    }
    const refuses = stub({
      verdicts: { "a.md": [{ relPath: "notes/b.md", verdict: "stale", edit: edit("b") }, { relPath: "notes/c.md", verdict: "stale", edit: edit("c") }] },
      send: () => Response.json({ error: "this wiki is registered read-only (WIKI_READONLY_ROOTS) — muninn only reads it", readonly: true }, { status: 403 }),
    });
    try {
      const out = await runWikiStale(["--wiki", "w", "--pages", "a.md", "--check", "--send", "--base-url", refuses.base], { env: {} });
      expect(refuses.sends).toHaveLength(1);
      expect(out.some((l) => l.startsWith("  notes/b.md (after a.md): refused — HTTP 403: this wiki is registered read-only"))).toBe(true);
      expect(out.slice(-2)).toEqual(["check unavailable: readonly wiki", "send unavailable: readonly wiki — nothing was sent to the Gardener"]);
    } finally {
      refuses.stop();
    }
  });

  test("--send without --check sends nothing and says so; the sends have their own bound", async () => {
    const s = stub({ verdicts: { "a.md": [{ relPath: "notes/b.md", verdict: "stale", edit: edit("b") }] } });
    try {
      const out = await runWikiStale(["--wiki", "w", "--pages", "a.md", "--send", "--base-url", s.base], { env: {} });
      expect(out[0]).toBe("send: --send works only with --check; nothing is sent");
      expect(s.sends).toHaveLength(0);
      const hung = await runWikiStale(["--wiki", "w", "--pages", "a.md", "--check", "--send", "--base-url", s.base], { env: {}, sendDeadlineMs: 50, postJson: () => new Promise(() => {}) });
      expect(hung).toContain("wiki-stale: the sends did not finish in 0.05 s — the rest were not sent");
    } finally {
      s.stop();
    }
  });
});

describe("isOwnPage", () => {
  test("matches the route's resolved relPath, a path with or without its extension, and a bare stem", async () => {
    const { isOwnPage } = await import("./wiki-stale.ts");
    expect(isOwnPage("notes/A.md", new Set(["notes/a.md"]), [])).toBe(true);
    expect(isOwnPage("notes/a.mdx", new Set(), ["./notes/a"])).toBe(true);
    expect(isOwnPage("notes/a.md", new Set(), ["/notes/a.md"])).toBe(true);
    expect(isOwnPage("notes/a.md", new Set(), ["a"])).toBe(true);
    expect(isOwnPage("notes/a.md", new Set(), ["notes/a.mdx"])).toBe(false);
    expect(isOwnPage("notes/ab.md", new Set(["notes/a.md"]), ["notes/a", "a"])).toBe(false);
  });
});
