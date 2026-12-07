import { afterAll, describe, expect, test } from "bun:test";
import { billedOutputTokens, foldChunk, startVertexProxy, wasCutOff, type ProxyRecord } from "./vertex-proxy.ts";

const sse = (chunks: unknown[]) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";

const seen: Array<{ path: string; auth: string | null; body: string }> = [];
const upstream = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const body = await req.text();
    seen.push({ path: new URL(req.url).pathname, auth: req.headers.get("authorization"), body });
    if (JSON.parse(body).fail) return new Response('{"error":"quota"}', { status: 429 });
    return new Response(
      sse([
        { model: "google/gemini-2.5-flash", choices: [{ delta: { content: "Hei" } }] },
        { model: "google/gemini-2.5-flash", choices: [{ delta: {}, finish_reason: "length" }] },
        { model: "google/gemini-2.5-flash", choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 150 } },
      ]),
      { headers: { "Content-Type": "text/event-stream" } },
    );
  },
});
afterAll(() => upstream.stop(true));

describe("the Vertex logging proxy", () => {
  test("forwards the body unchanged with the token, streams the answer back and logs usage per tag", async () => {
    const proxy = startVertexProxy({
      upstreamBase: `http://127.0.0.1:${upstream.port}/v1/projects/p/locations/europe-north1/endpoints/openapi/`,
      getToken: async () => "tok-1",
    });
    try {
      proxy.setTag("flash/Q1/1");
      const body = JSON.stringify({ model: "google/gemini-2.5-flash", messages: [{ role: "user", content: "x" }], stream: true });
      const res = await fetch(`${proxy.url}/chat/completions`, { method: "POST", body, headers: { Authorization: "Bearer from-muninn" } });
      const text = await res.text();
      expect(res.status).toBe(200);
      expect(text).toContain('"content":"Hei"');
      expect(text).toContain("[DONE]");
      expect(seen.at(-1)).toEqual({ path: "/v1/projects/p/locations/europe-north1/endpoints/openapi/chat/completions", auth: "Bearer tok-1", body });

      proxy.setTag("flash/Q1/2");
      const failed = await fetch(`${proxy.url}/chat/completions`, { method: "POST", body: JSON.stringify({ fail: true }) });
      expect(failed.status).toBe(429);
      expect(await failed.text()).toBe('{"error":"quota"}');

      const [first] = await proxy.recordsFor("flash/Q1/1");
      expect(first).toMatchObject({ status: 200, models: ["google/gemini-2.5-flash"], promptTokens: 100, totalTokens: 150, finishReasons: ["length"] });
      expect(billedOutputTokens(first!)).toBe(50);
      expect(wasCutOff(first!)).toBe(true);
      const [second] = await proxy.recordsFor("flash/Q1/2");
      expect(second).toMatchObject({ status: 429, error: '{"error":"quota"}' });
      expect(await proxy.recordsFor("other")).toEqual([]);
      expect((await fetch(`${proxy.url}/models`)).status).toBe(404);
    } finally {
      await proxy.stop();
    }
  });
});

describe("a stalled upstream", () => {
  test("a client that gives up releases the run's records instead of hanging the round", async () => {
    const stalled = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ model: "m", choices: [{ delta: { content: "Hei" } }] })}\n\n`));
              // never closes
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        ),
    });
    const proxy = startVertexProxy({ upstreamBase: `http://127.0.0.1:${stalled.port}`, getToken: async () => "t" });
    try {
      proxy.setTag("stall");
      const abort = new AbortController();
      const res = await fetch(`${proxy.url}/chat/completions`, { method: "POST", body: "{}", signal: abort.signal });
      const reader = res.body!.getReader();
      await reader.read();
      abort.abort();
      const settled = await Promise.race([proxy.recordsFor("stall").then(() => "settled"), Bun.sleep(3_000).then(() => "hung")]);
      expect(settled).toBe("settled");
    } finally {
      await proxy.stop();
      stalled.stop(true);
    }
  });
});

describe("usage folding", () => {
  const empty = (): ProxyRecord => ({
    tag: "t", status: 200, ms: 0, models: [], promptTokens: null, completionTokens: null,
    reasoningTokens: null, totalTokens: null, finishReasons: [],
  });

  test("without a total, output is completion plus reasoning", () => {
    const rec = empty();
    foldChunk(rec, JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 5, completion_tokens_details: { reasoning_tokens: 7 } } }));
    foldChunk(rec, "not json");
    foldChunk(rec, "[DONE]");
    expect(billedOutputTokens(rec)).toBe(12);
    expect(wasCutOff(rec)).toBe(false);
  });

  test("an error payload inside the stream is recorded", () => {
    const rec = empty();
    foldChunk(rec, JSON.stringify({ error: { code: 429, message: "RESOURCE_EXHAUSTED" } }));
    expect(rec.error).toContain("RESOURCE_EXHAUSTED");
  });

  test("a chunk carrying \"error\": null is not an error", () => {
    const rec = empty();
    foldChunk(rec, JSON.stringify({ error: null, choices: [{ delta: { content: "Hei" } }] }));
    expect(rec.error).toBeUndefined();
  });

  test("MAX_TOKENS counts as cut off", () => {
    const rec = empty();
    foldChunk(rec, JSON.stringify({ choices: [{ finish_reason: "MAX_TOKENS" }] }));
    expect(wasCutOff(rec)).toBe(true);
  });
});
