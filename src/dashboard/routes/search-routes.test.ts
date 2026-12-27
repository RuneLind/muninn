import { test, expect, afterEach } from "bun:test";
import { Hono } from "hono";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../../config.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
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

/** The page under the site's header: that names the slides' page on its own account (`site-nav.test.ts`). */
const body = (html: string) => {
  const at = html.indexOf("</header>");
  expect(at).toBeGreaterThan(0);
  return html.slice(at);
};

test("the switch between documents and slides is there only where slides are kept", async () => {
  const framesRoot = testTempDirSync(join(tmpdir(), "search-pages-"));
  const app = new Hono();
  registerSearchRoutes(app, CONFIG, { framesRoot });
  const page = async (path: string) => body(await (await app.request(path)).text());
  const documents = await page("/search");
  expect(documents).not.toContain("/search/slides");
  expect(documents).not.toContain("/api/slides/search");
  const none = await page("/search/slides");
  expect(none).toContain("No slides are kept on this machine");
  expect(none).not.toContain("/api/slides/search");
  expect(none).not.toContain('aria-label="Search in"');

  mkdirSync(join(framesRoot, "youtube", "aaaaaaaaaaa"), { recursive: true });
  for (const path of ["/search", "/search/slides"]) {
    const html = await page(path);
    expect(html).toContain('aria-label="Search in"');
    expect(html).toContain("/api/slides/search");
    expect(html).not.toContain("No slides are kept");
  }
});

test("a profile without the slides' own routes has no page for them and no switch", async () => {
  const framesRoot = testTempDirSync(join(tmpdir(), "search-pages-"));
  mkdirSync(join(framesRoot, "youtube", "aaaaaaaaaaa"), { recursive: true });
  const app = new Hono();
  registerSearchRoutes(app, { ...CONFIG, profile: "nais" }, { framesRoot });
  const html = body(await (await app.request("/search")).text());
  expect(html).not.toContain("/search/slides");
  expect(html).not.toContain("/api/slides/search");
  expect((await app.request("/search/slides")).status).toBe(404);
});
