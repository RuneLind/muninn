import { expect, test } from "bun:test";
import { createSlideVideos, type SlideVideosDeps } from "./slide-videos.ts";

const ID = "aaaaaaaaaaa";
const KEY = `youtube/${ID}`;
const URL = `https://www.youtube.com/watch?v=${ID}`;
const doc = (more: object = {}) => ({ id: "ships/Saved title.md", url: URL, date: "2026-03-01", ...more });

type Listing = Awaited<ReturnType<SlideVideosDeps["list"]>>;
const listing = (...docs: object[]) => ({ byCollection: { "youtube-summaries": docs }, errors: [] }) as unknown as Listing;
const down = { byCollection: { "youtube-summaries": [] }, errors: [{ source: "x", collection: "x", error: "refused" }] } as Listing;

function setup(deps: Partial<SlideVideosDeps> = {}) {
  let clock = 0;
  const calls = { list: 0, wiki: 0 };
  const videos = createSlideVideos({
    docs: async () => [],
    now: () => clock,
    waitMs: 40,
    ...deps,
    pages: async () => (calls.wiki++, deps.pages ? deps.pages() : []),
    list: async () => (calls.list++, deps.list ? deps.list() : listing(doc())),
  });
  return { calls, videos, pass: (ms: number) => (clock += ms), ask: async (key = KEY) => (await videos([key])).get(key) };
}

test("huginn's list gives the title, date and category, and the wiki is not asked", async () => {
  const { ask, calls } = setup();
  expect(await ask()).toEqual({ title: "Saved title", author: null, date: "2026-03-01", category: "ships", url: URL, docId: "ships/Saved title.md" });
  expect(calls).toEqual({ list: 1, wiki: 0 });
});

test("a title or author of its own is used, the newest of two documents, and an unlisted video keeps its address", async () => {
  const list = async () =>
    listing(doc({ date: "2026-04-02T10:00:00Z", title: "Newer", author: "A. Author" }), doc(), { id: "ships/V.md", url: "https://vimeo.com/123456/abcdef1234" }, { id: "no address.md" }, { id: "x.md", url: "javascript:alert(1)" });
  const { ask } = setup({ list });
  expect(await ask()).toMatchObject({ title: "Newer", author: "A. Author", date: "2026-04-02" });
  expect(await ask("vimeo/123456")).toMatchObject({ title: "V", date: null, url: "https://vimeo.com/123456/abcdef1234" });
});

test("the list is kept for ten minutes, and then fetched again behind an answer", async () => {
  let title = "First";
  const { ask, calls, pass } = setup({ list: async () => listing(doc({ title })) });
  await ask();
  title = "Second";
  pass(10 * 60_000 - 1);
  expect((await ask())!.title).toBe("First");
  expect(calls.list).toBe(1);
  pass(1);
  expect((await ask())!.title).toBe("First");
  await Bun.sleep(1);
  expect((await ask())!.title).toBe("Second");
  expect(calls.list).toBe(2);
});

test("one request at a time, and a slow huginn holds nobody longer than the wait", async () => {
  let answer = (_: Listing) => {};
  const { ask, calls, pass } = setup({
    list: () => new Promise<Listing>((resolve) => (answer = resolve)),
    pages: async () => [{ title: "From the wiki", url: URL }],
  });
  const started = performance.now();
  const [first, second] = await Promise.all([ask(), ask()]);
  expect(performance.now() - started).toBeGreaterThanOrEqual(35);
  expect([first!.title, second!.title]).toEqual(["From the wiki", "From the wiki"]);
  expect(calls.list).toBe(1);
  pass(40);
  const again = performance.now();
  await ask();
  expect(performance.now() - again).toBeLessThan(30);
  expect(calls.list).toBe(1);
  answer(listing(doc()));
  await Bun.sleep(1);
  expect((await ask())!.title).toBe("Saved title");
});

test("huginn down: the wiki page's title, else that of the row it was drafted in, else nothing", async () => {
  const draft = { collection: "youtube-summaries", docId: "ships/Draft.md", title: "Drafted title", url: URL };
  const page = { title: "Page title", url: `${URL}&t=5`, created: "2026-05-05" };
  const withBoth = setup({ list: async () => down, docs: async () => [draft], pages: async () => [page, { title: "No address" }] });
  expect(await withBoth.ask()).toEqual({ title: "Page title", author: null, date: "2026-05-05", category: "ships", url: URL, docId: "ships/Draft.md" });
  const onlyPage = setup({ list: async () => down, pages: async () => [page] });
  expect((await onlyPage.ask())!.docId).toBeNull();
  const withRow = setup({ list: async () => down, docs: async () => [draft] });
  expect(await withRow.ask()).toMatchObject({ title: "Drafted title", category: "ships", date: null });
  expect(await setup({ list: async () => down }).ask()).toBeUndefined();
});

test("one that fails is asked again a minute later, and what was known stays", async () => {
  let up = true;
  const { ask, calls, pass } = setup({ list: async () => (up ? listing(doc()) : down) });
  await ask();
  up = false;
  pass(10 * 60_000);
  await ask();
  await Bun.sleep(1);
  expect((await ask())!.title).toBe("Saved title");
  pass(59_999);
  await ask();
  expect(calls.list).toBe(2);
  pass(1);
  await ask();
  expect(calls.list).toBe(3);
});

test("a list or a wiki that throws costs only the titles", async () => {
  const broken = async () => {
    throw new Error("broken");
  };
  const { ask, calls, pass } = setup({ list: broken, pages: broken, docs: async () => [{ collection: "c", docId: "Draft.md", title: "Drafted title", url: URL }] });
  expect(await ask()).toMatchObject({ title: "Drafted title", category: null });
  pass(60_000);
  await ask();
  expect(calls.list).toBe(2);
});

test("without slides nobody is asked", async () => {
  const { videos, calls } = setup();
  expect((await videos([])).size).toBe(0);
  expect(calls).toEqual({ list: 0, wiki: 0 });
});
