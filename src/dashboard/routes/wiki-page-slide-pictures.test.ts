/** `GET /api/wiki/page` draws a quoted slide only for a viewer whose picture request would be answered. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { registerWikiRoutes } from "./wiki-routes.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../../wiki/registry-memo.ts";
import { __setReadonlyWikiRootsForTest } from "../../wiki/readonly.ts";
import { __resetWikiCacheForTest } from "../../wiki/store.ts";
import { testTempDir } from "../../test/temp-dir.ts";

const SLIDE = "/api/frames/youtube/aaaaaaaaaaa/5.jpg";
let base: string;

beforeAll(async () => {
  base = await testTempDir(path.join(tmpdir(), "wiki-slide-pictures-"));
  await mkdir(path.join(base, "wiki"), { recursive: true });
  await mkdir(path.join(base, "frames/youtube/aaaaaaaaaaa"), { recursive: true });
  await writeFile(path.join(base, "wiki/a.md"), `---\ntitle: A\n---\n\n![A crane](${SLIDE})\n`);
  await writeFile(path.join(base, "frames/youtube/aaaaaaaaaaa/5.jpg"), "x");
  // The nais read slice serves read-only roots alone.
  __setReadonlyWikiRootsForTest([path.join(base, "wiki")]);
  __resetWikiCacheForTest();
  __setWikiRegistryForTest([{ name: "w", root: path.join(base, "wiki"), source: "extra" }]);
});
afterAll(() => {
  __setReadonlyWikiRootsForTest(undefined);
  __resetWikiRegistryForTest();
  __resetWikiCacheForTest();
});

for (const [profile, role, drawn] of [
  ["default", undefined, true],
  ["default", "admin", true],
  ["default", "user", false],
  ["nais", "admin", false],
  ["nais", "user", false],
] as const) {
  test(`${profile}, ${role ?? "no login"}: ${drawn ? "the picture" : "its name"}`, async () => {
    const app = new Hono();
    if (role) app.use(async (c, next) => { c.set("role" as never, role as never); await next(); });
    registerWikiRoutes(app, { profile } as Parameters<typeof registerWikiRoutes>[1], undefined, path.join(base, "frames"));
    const res = await app.request("/api/wiki/page?wiki=w&relPath=a.md");
    expect(res.status).toBe(200);
    const { html } = (await res.json()) as { html: string };
    if (drawn) expect(html).toContain(`<img src="${SLIDE}" alt="A crane"`);
    else expect(html.trim()).toBe(`<span class="page-slide-words" aria-hidden="true">!</span>A crane`);
  });
}
