import { expect, test } from "bun:test";
import { createSlideVideos, slideVideosDeps, type SlideVideosDeps } from "./slide-videos.ts";

const ID = "aaaaaaaaaaa";
const KEY = `youtube/${ID}`;
const URL = `https://www.youtube.com/watch?v=${ID}`;
const doc = (more: object = {}) => ({ id: "ships/Saved title.md", url: URL, date: "2026-03-01", ...more });

type Listing = Awaited<ReturnType<SlideVideosDeps["list"]>>;
const listing = (...docs: unknown[]) => ({ byCollection: { "youtube-summaries": docs }, errors: [] }) as unknown as Listing;
const down = { byCollection: { "youtube-summaries": [] }, errors: [{ source: "x", collection: "x", error: "refused" }] } as Listing;
const never = () => new Promise<never>(() => {});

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
  /** What an answer in the background brings is there after this. */
  const settled = () => Bun.sleep(1);
  return { calls, videos, settled, pass: (ms: number) => (clock += ms), ask: async (key = KEY) => (await videos([key])).get(key) };
}

test("huginn's list gives the title, date and category, before the wiki", async () => {
  const { ask, calls } = setup({ pages: async () => [{ title: "From the wiki", type: "source", url: URL }] });
  expect(await ask()).toEqual({ title: "Saved title", author: null, date: "2026-03-01", category: "ships", url: URL });
  // Asked side by side, so both have been asked.
  expect(calls).toEqual({ list: 1, wiki: 1 });
});

test("the wiki fills in for the videos huginn does not have, and is waited for only then", async () => {
  const other = "youtube/bbbbbbbbbbb";
  const page = (title: string, url: string) => ({ title, url });
  const both = setup({ pages: async () => [page("From the wiki", URL), page("Only there", "https://youtu.be/bbbbbbbbbbb")] });
  const titles = await both.videos([KEY, other]);
  expect([titles.get(KEY)!.title, titles.get(other)!.title]).toEqual(["Saved title", "Only there"]);
  expect(await setup({ pages: never, waitMs: 60_000 }).ask()).toMatchObject({ title: "Saved title" });
});

test("the category is the first folder of the document", async () => {
  expect(await setup({ list: async () => listing(doc({ id: "ai/general/T.md" })) }).ask()).toMatchObject({ category: "ai", title: "T" });
  expect(await setup({ list: async () => listing(doc({ id: "T.md" })) }).ask()).toMatchObject({ category: null, title: "T" });
});

test("a title or author of its own is used, the newest of two documents, and an unlisted video keeps its address", async () => {
  const list = async () =>
    listing(doc({ date: "2026-04-02T10:00:00Z", title: "Newer", author: "A. Author" }), doc(), { id: "ships/V.md", url: "https://vimeo.com/123456/abcdef1234" }, { id: "no address.md" }, { id: "x.md", url: "javascript:alert(1)" });
  const { ask } = setup({ list });
  expect(await ask()).toMatchObject({ title: "Newer", author: "A. Author", date: "2026-04-02" });
  expect(await ask("vimeo/123456")).toMatchObject({ title: "V", date: null, url: "https://vimeo.com/123456/abcdef1234" });
});

test("an odd document costs only itself", async () => {
  const { ask } = setup({ list: async () => listing(null, {}, { url: URL }, { id: 5, url: URL }, { id: "a.md", url: 7 }, "text", doc()) });
  expect(await ask()).toMatchObject({ title: "Saved title" });
  const wiki = setup({ list: async () => down, docs: async () => [null, { collection: "c", docId: "ships/Draft.md", title: "Drafted", url: URL }] as never });
  expect(await wiki.ask()).toMatchObject({ title: "Drafted" });
});

test.each([
  ["2026-02-28", "2026-02-28"],
  ["2026-02-30", null],
  ["2026-99-99", null],
  ["0", null],
  [20260228, null],
])("the date %p is %p", async (date, day) => {
  expect((await setup({ list: async () => listing(doc({ date })) }).ask())!.date).toBe(day);
});

test("the list is kept for ten minutes, and then fetched again behind an answer", async () => {
  let title = "First";
  const { ask, calls, pass, settled } = setup({ list: async () => listing(doc({ title })) });
  await ask();
  title = "Second";
  pass(10 * 60_000 - 1);
  expect((await ask())!.title).toBe("First");
  expect(calls.list).toBe(1);
  pass(1);
  expect((await ask())!.title).toBe("First");
  await settled();
  expect((await ask())!.title).toBe("Second");
  expect(calls.list).toBe(2);
});

test("an answer without documents does not replace a list that had some", async () => {
  let docs: object[] = [doc()];
  const { ask, pass, settled, calls } = setup({ list: async () => listing(...docs) });
  await ask();
  docs = [];
  pass(10 * 60_000);
  await ask();
  await settled();
  expect((await ask())!.title).toBe("Saved title");
  // And it is asked again soon.
  pass(60_000);
  await ask();
  expect(calls.list).toBe(3);
});

test("huginn and the wiki have two seconds together from the first search, and nobody waits after that", async () => {
  /** The waits that were asked for, each let go at once. */
  const waits: number[] = [];
  const real = globalThis.setTimeout;
  let clock = 0;
  globalThis.setTimeout = ((end: () => void, ms: number) => (waits.push(ms), (clock += ms), real(end, 0))) as unknown as typeof setTimeout;
  try {
    const videos = createSlideVideos({ list: never, pages: never, docs: never, now: () => clock });
    clock = 500;
    // The search began half a second ago: the index took that long.
    expect((await videos([KEY], 0)).size).toBe(0);
    expect(waits).toEqual([1_500]);
    await videos([KEY], 2_000);
    expect(waits).toEqual([1_500]);
  } finally {
    globalThis.setTimeout = real;
  }
});

test("a slow huginn: one request at a time, the wiki's title, and huginn's once it is there", async () => {
  let answer = (_: Listing) => {};
  const { ask, calls, settled } = setup({
    list: () => new Promise<Listing>((resolve) => (answer = resolve)),
    pages: async () => [{ title: "From the wiki", url: URL }],
  });
  const [first, second] = await Promise.all([ask(), ask()]);
  expect([first!.title, second!.title]).toEqual(["From the wiki", "From the wiki"]);
  expect(calls.list).toBe(1);
  answer(listing(doc()));
  await settled();
  expect((await ask())!.title).toBe("Saved title");
});

test("huginn down: the wiki page's title, else that of the row it was drafted in, else nothing", async () => {
  const draft = { collection: "youtube-summaries", docId: "ships/Draft.md", title: "Drafted title", url: URL };
  const page = { title: "Page title", url: `${URL}&t=5`, created: "2026-05-05" };
  const withBoth = setup({ list: async () => down, docs: async () => [draft], pages: async () => [page, { title: "No address" }] });
  expect(await withBoth.ask()).toEqual({ title: "Page title", author: null, date: "2026-05-05", category: "ships", url: URL });
  const withRow = setup({ list: async () => down, docs: async () => [draft] });
  expect(await withRow.ask()).toMatchObject({ title: "Drafted title", category: "ships", date: null });
  expect(await setup({ list: async () => down }).ask()).toBeUndefined();
});

test("of several pages about a video its source page gives the title", async () => {
  const about = (title: string, type: string) => ({ title, type, url: URL });
  const { ask } = setup({ list: async () => down, pages: async () => [about("An idea", "concept"), about("The video", "source"), about("Another idea", "concept")] });
  expect((await ask())!.title).toBe("The video");
});

test("one that fails is asked again a minute later, and what was known stays", async () => {
  let up = true;
  const { ask, calls, pass, settled } = setup({ list: async () => (up ? listing(doc()) : down) });
  await ask();
  up = false;
  pass(10 * 60_000);
  await ask();
  await settled();
  expect((await ask())!.title).toBe("Saved title");
  pass(59_999);
  await ask();
  expect(calls.list).toBe(2);
  pass(1);
  await ask();
  expect(calls.list).toBe(3);
  // The same when it was down from the start.
  const fromStart = setup({ list: async () => down });
  await fromStart.ask();
  fromStart.pass(60_000);
  await fromStart.ask();
  expect(fromStart.calls.list).toBe(2);
});

test("a list or a wiki that throws costs only the titles", async () => {
  const broken = async () => {
    throw new Error("broken");
  };
  const { ask, calls, pass } = setup({ list: broken, pages: broken, docs: async () => [{ collection: "c", docId: "Draft.md", title: "Drafted title", url: URL }] });
  expect(await ask()).toMatchObject({ title: "Drafted title", category: null });
  expect(await setup({ list: broken, docs: broken, pages: async () => [{ title: "Page title", url: URL }] }).ask()).toMatchObject({ title: "Page title" });
  pass(60_000);
  await ask();
  expect(calls.list).toBe(2);
});

test("without slides nobody is asked", async () => {
  const { videos, calls } = setup();
  expect((await videos([])).size).toBe(0);
  expect(calls).toEqual({ list: 0, wiki: 0 });
});

test("in production: huginn's lists of the sources that keep slides, with dates; without a bot no wiki", async () => {
  const asked: string[] = [];
  const huginn = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (asked.push(req.url.replace(/^.*?\d+\//, "")), Response.json({ documents: [doc()] })) });
  try {
    const deps = slideVideosDeps(`http://127.0.0.1:${huginn.port}`, () => undefined);
    expect((await deps.list()).byCollection["youtube-summaries"]).toHaveLength(1);
    expect(asked.toSorted()).toEqual(["api/collection/vimeo-summaries/documents?include_dates=1", "api/collection/youtube-summaries/documents?include_dates=1"]);
    expect([await deps.pages(), await deps.docs()]).toEqual([[], []]);
  } finally {
    await huginn.stop(true);
  }
});
