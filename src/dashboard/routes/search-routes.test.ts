import { test, expect, afterEach } from "bun:test";
import { Hono } from "hono";
import type { Config } from "../../config.ts";
import { registerSearchRoutes } from "./search-routes.ts";

const CONFIG = { knowledgeApiUrl: "http://kb.test" } as Config;
const origFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = origFetch; });

/** Asks the route with huginn faked; returns the answer and the addresses huginn was asked for. */
async function ask(address: string): Promise<{ body: unknown; calls: URL[] }> {
  const calls: URL[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(new URL(String(input)));
    return new Response(JSON.stringify({ results: [{ id: "a.md" }], reranked: false }), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const app = new Hono();
  registerSearchRoutes(app, CONFIG);
  const res = await app.request(address);
  expect(res.status).toBe(200);
  return { body: await res.json(), calls };
}

test("a search with no collection asks huginn not to rerank", async () => {
  const { body, calls } = await ask("/api/search/search?q=red%20kites&limit=7");
  expect(calls).toHaveLength(1);
  expect(calls[0]!.pathname).toBe("/api/search");
  expect([...calls[0]!.searchParams]).toEqual([["q", "red kites"], ["limit", "7"], ["rerank", "false"]]);
  // The page leaves out the score by this field.
  expect(body).toMatchObject({ reranked: false });
});

test.each([[["birds"]], [["birds", "boats"]]])("a search in %p leaves reranking to huginn", async (collections) => {
  const chosen = collections.map((c) => `&collection=${c}`).join("");
  const { calls } = await ask(`/api/search/search?q=red%20kites&limit=7${chosen}`);
  expect(calls).toHaveLength(1);
  expect([...calls[0]!.searchParams]).toEqual([
    ["q", "red kites"], ["limit", "7"], ...collections.map((c): [string, string] => ["collection", c]),
  ]);
});

test.each(["", "?q=", "?q=%20%20"])("an empty query (%p) asks huginn nothing", async (search) => {
  const { body, calls } = await ask(`/api/search/search${search}`);
  expect(body).toEqual({ results: [] });
  expect(calls).toEqual([]);
});
