/**
 * The two Knowledge API fetchers, over a REAL socket.
 *
 * They share their whole request half now (`fetchKnowledgeApiRes`: the
 * AbortController timeout, the optional method/body/headers, the 502/503
 * mapping) and differ in one line — `.json()` against `.text()`. That line is
 * the contract the capture re-run rests on: huginn's `?raw=1` answers with the
 * bytes on disk, and parsing them would hand the re-run a cleaned copy that
 * shrinks the document on every pass.
 *
 * A `Bun.serve` fake rather than a stubbed `globalThis.fetch`, the
 * `openai-compat-request.test.ts` idiom: what is under test is a fetch wrapper,
 * so replacing fetch tests the mock.
 */

import { test, expect, describe, beforeAll, afterAll, spyOn } from "bun:test";
import { fetchKnowledgeApi, fetchKnowledgeApiText, KnowledgeApiError } from "./knowledge-api-client.ts";

let server: ReturnType<typeof Bun.serve> | undefined;
let base = "";
/** Every request the fake saw, so the method/body/header pass-through is visible. */
const seen: Array<{ path: string; method: string; body: string; auth: string | null }> = [];

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      seen.push({
        path: url.pathname,
        method: req.method,
        body: await req.text(),
        auth: req.headers.get("x-probe"),
      });
      if (url.pathname === "/json") {
        return Response.json({ documents: [{ id: "a" }] });
      }
      if (url.pathname === "/raw") {
        return new Response("---\ndate: \"2026-09-01\"\n---\n\nBody.\n", {
          headers: { "content-type": "text/markdown; charset=utf-8" },
        });
      }
      if (url.pathname === "/notjson") {
        return new Response("this is not JSON", { headers: { "content-type": "text/plain" } });
      }
      if (url.pathname === "/slower") {
        await Bun.sleep(3_000);
        return Response.json({ late: true });
      }
      if (url.pathname === "/slow") {
        await Bun.sleep(200);
        return new Response("late");
      }
      if (url.pathname.startsWith("/stalls")) {
        // Headers and half a body; the rest never comes.
        const body = new ReadableStream({ start: (out) => out.enqueue('{"detail": "half') });
        return new Response(body, { status: Number(url.searchParams.get("status") ?? 200) });
      }
      if (url.pathname === "/pieces") {
        const body = new ReadableStream({
          async start(out) {
            for (const piece of ['{"documents":', "[1,", "2]", "}"]) {
              out.enqueue(piece);
              await Bun.sleep(5);
            }
            out.close();
          },
        });
        return new Response(body);
      }
      if (url.pathname === "/refused") return Response.json({ detail: "another edit came first" }, { status: 409 });
      if (url.pathname === "/unprocessable") return Response.json({ detail: [{ msg: "no id" }] }, { status: 422 });
      if (url.pathname === "/gone") return new Response("nope", { status: 404 });
      if (url.pathname === "/broken") return new Response("nope", { status: 500 });
      return new Response("unexpected", { status: 418 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server?.stop(true);
});

describe("fetchKnowledgeApiText", () => {
  test("answers the BYTES, unparsed — the whole reason it is not the JSON twin", async () => {
    const raw = await fetchKnowledgeApiText(base, "/raw");
    expect(raw.startsWith("---\n")).toBe(true);
    expect(raw).toContain('date: "2026-09-01"');
  });

  test("a body that is not JSON is returned as it is, where the twin would throw", async () => {
    expect(await fetchKnowledgeApiText(base, "/notjson")).toBe("this is not JSON");
    await expect(fetchKnowledgeApi(base, "/notjson")).rejects.toThrow(KnowledgeApiError);
  });
});

describe("the request half both share", () => {
  test("an upstream error is 502 and carries the upstream status; both fetchers agree", async () => {
    for (const call of [fetchKnowledgeApi, fetchKnowledgeApiText]) {
      const err = await call(base, "/gone").then(
        () => null,
        (e: unknown) => e as KnowledgeApiError,
      );
      expect(err).toBeInstanceOf(KnowledgeApiError);
      expect([err!.statusCode, err!.upstreamStatus]).toEqual([502, 404]);
    }
    const broken = await fetchKnowledgeApiText(base, "/broken").then(
      () => null,
      (e: unknown) => e as KnowledgeApiError,
    );
    expect([broken!.statusCode, broken!.upstreamStatus]).toEqual([502, 500]);
  });

  test("an unreachable host is 503 with no upstream status; both fetchers agree", async () => {
    for (const call of [fetchKnowledgeApi, fetchKnowledgeApiText]) {
      // Port 1 on loopback: nothing listens, so this is a transport failure and
      // not an HTTP answer.
      const err = await call("http://127.0.0.1:1", "/json").then(
        () => null,
        (e: unknown) => e as KnowledgeApiError,
      );
      expect(err!.statusCode).toBe(503);
      expect(err!.upstreamStatus).toBeUndefined();
    }
  });

  test("the timeout aborts and reports 503; both fetchers agree", async () => {
    for (const call of [fetchKnowledgeApi, fetchKnowledgeApiText]) {
      const err = await call(base, "/slow", { timeoutMs: 20 }).then(
        () => null,
        (e: unknown) => e as KnowledgeApiError,
      );
      expect(err!.statusCode).toBe(503);
    }
  });

  const failure = (call: Promise<unknown>) => call.then(() => null, (e: unknown) => e as KnowledgeApiError);

  test("an answer that stalls after its headers ends at the limit, and the error says that it was late", async () => {
    for (const call of [fetchKnowledgeApi, fetchKnowledgeApiText]) {
      expect(await failure(call(base, "/stalls", { timeoutMs: 50 }))).toMatchObject({ statusCode: 503, code: "late", message: "Knowledge API unreachable" });
    }
  });

  test("an error answer's `detail` goes with the error when it is a text; both fetchers agree", async () => {
    for (const call of [fetchKnowledgeApi, fetchKnowledgeApiText]) {
      const said = async (path: string) => { const err = await failure(call(base, path)); return [err!.upstreamStatus, err!.upstreamDetail]; };
      expect([await said("/refused"), await said("/unprocessable"), await said("/gone")]).toEqual([[409, "another edit came first"], [422, undefined], [404, undefined]]);
    }
  });

  test("an error answer whose body stalls keeps its status, without a detail", async () => {
    const err = await failure(fetchKnowledgeApi(base, "/stalls?status=409", { timeoutMs: 50 }));
    expect(err).toMatchObject({ statusCode: 502, upstreamStatus: 409, code: undefined });
    expect(err!.upstreamDetail).toBeUndefined();
  });

  test("a caller's signal ends a body that stalls, and that is not late", async () => {
    const caller = new AbortController();
    const got = failure(fetchKnowledgeApi(base, "/stalls", { timeoutMs: 60_000, signal: caller.signal }));
    setTimeout(() => caller.abort(), 20);
    expect(await got).toMatchObject({ statusCode: 503, code: undefined });
  });

  test("an answer in pieces is read to its end, and no timer is left behind by any way out", async () => {
    const started = spyOn(globalThis, "setTimeout");
    const cleared = spyOn(globalThis, "clearTimeout");
    try {
      // A limit that no other timer has.
      const timeoutMs = 54_321;
      expect(await fetchKnowledgeApi(base, "/pieces", { timeoutMs })).toEqual({ documents: [1, 2] });
      for (const [host, path] of [[base, "/broken"], [base, "/notjson"], ["http://127.0.0.1:1", "/json"]] as const) expect(await failure(fetchKnowledgeApi(host, path, { timeoutMs }))).not.toBeNull();
      const timers = started.mock.calls.flatMap(([, ms], i) => (ms === timeoutMs ? [started.mock.results[i]!.value] : []));
      expect(timers).toHaveLength(4);
      for (const timer of timers) expect(cleared.mock.calls.some(([t]) => (t as unknown) === timer)).toBe(true);
    } finally {
      started.mockRestore();
      cleared.mockRestore();
    }
  });

  test("a caller's signal aborts the fetch, and the timeout still applies beside it", async () => {
    const attempt = async (timeoutMs: number, abortAfterMs: number | null) => {
      const caller = new AbortController();
      if (abortAfterMs !== null) setTimeout(() => caller.abort(), abortAfterMs);
      const started = Date.now();
      const err = await fetchKnowledgeApi(base, "/slower", { timeoutMs, signal: caller.signal }).then(
        () => null,
        (e: unknown) => e as KnowledgeApiError,
      );
      return { status: err?.statusCode, ms: Date.now() - started };
    };
    const aborted = await attempt(5_000, 20);
    expect(aborted.status).toBe(503);
    expect(aborted.ms).toBeLessThan(1_000);
    const timedOut = await attempt(20, null);
    expect(timedOut.status).toBe(503);
    expect(timedOut.ms).toBeLessThan(1_000);
  });

  test("method, body and headers are passed through by both", async () => {
    seen.length = 0;
    await fetchKnowledgeApi(base, "/json", {
      method: "POST",
      body: '{"a":1}',
      headers: { "x-probe": "json" },
    });
    await fetchKnowledgeApiText(base, "/raw", {
      method: "POST",
      body: '{"a":2}',
      headers: { "x-probe": "text" },
    });
    expect(seen.map((r) => [r.path, r.method, r.body, r.auth])).toEqual([
      ["/json", "POST", '{"a":1}', "json"],
      ["/raw", "POST", '{"a":2}', "text"],
    ]);
  });
});
