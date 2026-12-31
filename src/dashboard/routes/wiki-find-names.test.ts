import { afterEach, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Hono } from "hono";
import { testTempDir } from "../../test/temp-dir.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../../wiki/registry-memo.ts";
import { getWikiIndex } from "../../wiki/store.ts";
import type { FindNamesResponse } from "../views/components/wiki-find.ts";
import { INDEX_TIMEOUT_MS } from "../../wiki/find-everywhere.ts";
import { FIND_CARD_PATH, FIND_NAMES_PATH, __setFindNamesRefresherForTest, registerWikiFindNamesRoute } from "./wiki-find-names.ts";

afterEach(() => {
  __resetWikiRegistryForTest();
  __setFindNamesRefresherForTest();
});

async function wiki(name: string, pages: Record<string, string>) {
  const root = await testTempDir(`find-names-${name}-`);
  for (const [rel, front] of Object.entries(pages)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), `---\n${front}\n---\n\nx\n`);
  }
  return { name, root, source: "extra" as const };
}

/** The route over `wikis`, and what it asked of the reading. */
function serve(wikis: Awaited<ReturnType<typeof wiki>>[], busy = false) {
  __setWikiRegistryForTest(wikis);
  const calls: string[] = [];
  __setFindNamesRefresherForTest({ asked: () => void calls.push("asked"), readAll: () => void calls.push("readAll"), busy: () => busy });
  const app = new Hono();
  registerWikiFindNamesRoute(app);
  const get = async (query: string) => (await (await app.request(`${FIND_NAMES_PATH}?${query}`)).json()) as FindNamesResponse;
  return { app, calls, get };
}
const rows = (r: FindNamesResponse) => r.groups.flatMap((g) => g.rows).map((x) => `${x.page.wiki}:${x.page.relPath}`);

test("the names of all the wikis, each page with its wiki, the one opened last first", async () => {
  const a = await wiki("a", { "plans/harbour.md": "title: Harbour one" }), b = await wiki("b", { "plans/harbour.md": "title: Harbour one", "plans/orchard.md": "title: Orchard" });
  const { get } = serve([a, b]);
  expect(rows(await get("q=harbour&wiki=a"))).toEqual(["a:plans/harbour.md", "b:plans/harbour.md"]);
  expect(rows(await get("q=harbour&wiki=b"))).toEqual(["b:plans/harbour.md", "a:plans/harbour.md"]);
  // A wiki nobody has, and none at all, are no reason to fail.
  expect(rows(await get("q=orchard&wiki=nope"))).toEqual(["b:plans/orchard.md"]);
  expect(rows(await get("q=orchard"))).toEqual(["b:plans/orchard.md"]);
  // The folder has two names: its pages carry the first, and either name is the open wiki's.
  const twice = serve([a, b, { ...b, name: "b2" }]);
  expect(rows(await twice.get("q=harbour&wiki=b2"))).toEqual(["b:plans/harbour.md", "a:plans/harbour.md"]);
});

test("a row carries what the box draws and no more, and an old version the name of its next", async () => {
  const w = await wiki("a", { "plans/harbour-old.md": "title: Harbour\nsource_url: https://secret.example\nsuperseded_by: plans/harbour-new.md", "plans/harbour-new.md": "title: Harbour with cranes" });
  const { get } = serve([w]);
  const all = (await get("q=harbour")).groups.flatMap((g) => g.rows);
  expect(all).toHaveLength(2);
  for (const r of all) {
    expect(Object.keys(r).sort()).toEqual(["matched", "page", "partial", "terms"]);
    for (const k of Object.keys(r.page)) expect(["title", "displayTitle", "type", "relPath", "wiki", "about", "aliases", "tags", "status", "note", "day", "links", "series", "waits", "culled", "replacedBy"]).toContain(k);
  }
  const old = all.find((r) => r.page.relPath.includes("old"))!.page;
  expect(old.replacedBy).toBe("Harbour with cranes");
  // The first line of its text, which no listing has.
  expect(old.about).toBe("x");
});

test("how old the lists are is the oldest one's age, and only a new question starts the clock", async () => {
  const a = await wiki("a", { "x.md": "title: X" }), b = await wiki("b", { "y.md": "title: Y" });
  const first = await getWikiIndex({ root: a.root });
  await new Promise((r) => setTimeout(r, 5));
  await getWikiIndex({ root: b.root });
  const { get, calls } = serve([b, a], true);
  expect((await get("q=x")).lists).toEqual({ at: first!.scannedAt, reading: true, loading: [], missing: [] });
  await get("q=x&again=1");
  await get("q=x&read=1");
  expect(calls).toEqual(["asked", "readAll"]);
});

test("a wiki whose folder is gone is named, and the others answer; an answer is not kept, and a big one is packed", async () => {
  const pages = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`p/harbour-${i}.md`, `title: Harbour number ${i}`]));
  const { app, get } = serve([await wiki("a", pages), { name: "gone", root: "/nowhere/at/all", source: "extra" }]);
  const r = await get("q=harbour");
  expect([rows(r).length > 5, r.lists.missing, r.lists.loading]).toEqual([true, ["gone"], []]);
  const res = await app.request(`${FIND_NAMES_PATH}?q=harbour`, { headers: { "Accept-Encoding": "gzip" } });
  expect([res.headers.get("Cache-Control"), res.headers.get("Content-Encoding")]).toEqual(["no-store", "gzip"]);
});

test("a wiki that is not read in time is named as loading, not as missing, and its pages come in a later answer", async () => {
  const slow = await wiki("slow", Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`p/harbour-${i}.md`, `title: Harbour number ${i}`])));
  const { get } = serve([slow]);
  const real = globalThis.setTimeout;
  // The bound runs out at once.
  globalThis.setTimeout = ((f: () => void, ms?: number, ...rest: unknown[]) => real(f, ms === INDEX_TIMEOUT_MS ? 0 : ms, ...rest)) as typeof setTimeout;
  try {
    const first = await get("q=harbour");
    expect([rows(first), first.lists]).toEqual([[], { at: null, reading: false, loading: ["slow"], missing: [] }]);
  } finally {
    globalThis.setTimeout = real;
  }
  await getWikiIndex({ root: slow.root });
  const later = await get("q=harbour&again=1");
  expect([rows(later).length > 5, later.lists.loading]).toEqual([true, []]);
});

test("a tab gets its own pages: the plans, or those that are none", async () => {
  const a = await wiki("a", { "plans/crane.md": "title: Crane plan", "notes/crane.md": "title: Crane note" });
  await writeFile(path.join(a.root, ".wiki-reader.json"), JSON.stringify({ typeMap: { plans: "plan" } }));
  const { get } = serve([a]);
  const at = async (tab: string) => rows(await get(`q=crane${tab}`)).sort();
  expect([await at(""), await at("&tab=plans"), await at("&tab=pages"), await at("&tab=zq")]).toEqual([["a:notes/crane.md", "a:plans/crane.md"], ["a:plans/crane.md"], ["a:notes/crane.md"], ["a:notes/crane.md", "a:plans/crane.md"]]);
});

test("one page's card has its first line and how many link to it, and only from a list the server has already", async () => {
  const a = await wiki("a", { "harbour.md": "title: Harbour" }), b = await wiki("b", { "x.md": "title: X" });
  await writeFile(path.join(a.root, "crane.md"), "---\ntitle: Crane\n---\n\nSee [it](harbour.md).\n");
  const { app } = serve([a, b]);
  await getWikiIndex({ root: a.root });
  const card = async (wiki: string, relPath: string) => { const r = await app.request(`${FIND_CARD_PATH}?${new URLSearchParams({ wiki, relPath })}`); return [r.status, ((await r.json()) as { page?: { about?: string; links?: number } }).page]; };
  expect(await card("a", "harbour.md")).toMatchObject([200, { about: "x", links: 1, wiki: "a" }]);
  expect(await card("a", "nope.md")).toEqual([404, undefined]);
  expect(await card("nope", "harbour.md")).toEqual([404, undefined]);
  // `b` has not been read, and this must not be what reads it.
  expect(await card("b", "x.md")).toEqual([404, undefined]);
});
