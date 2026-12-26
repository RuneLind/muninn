import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  expect(calls).toEqual({ list: 1, wiki: 0 });
});

test("the wiki fills in for the videos huginn does not have, and is asked only then", async () => {
  const other = "youtube/bbbbbbbbbbb";
  const page = (title: string, url: string) => ({ title, url });
  const { videos, calls, pass, settled } = setup({ pages: async () => [page("From the wiki", URL), page("Only there", "https://youtu.be/bbbbbbbbbbb")] });
  // Neither the first time nor when the list is fetched again.
  for (let i = 0; i < 3; i++) {
    await videos([KEY]);
    await settled();
    pass(10 * 60_000);
  }
  expect(calls).toEqual({ list: 3, wiki: 0 });
  // Now nobody waits any more: the first search that wants it has only asked.
  expect((await videos([KEY, other])).has(other)).toBe(false);
  await settled();
  const titles = await videos([KEY, other]);
  expect([titles.get(KEY)!.title, titles.get(other)!.title]).toEqual(["Saved title", "Only there"]);
  expect(calls.wiki).toBe(1);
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

test("huginn and the wiki have two seconds together from the first search, and nobody waits after that", async () => {
  /** The waits that were asked for. Each ends at once, and the clock is then at its end. */
  let waits: number[] = [];
  let clock = 0;
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((end: () => void, ms: number) => (waits.push(ms), real(() => ((clock += ms), end()), 0))) as unknown as typeof setTimeout;
  try {
    // Each search began half a second ago: the index took that long.
    const first = async (list: SlideVideosDeps["list"]) => {
      [waits, clock] = [[], 500];
      const videos = createSlideVideos({ list, pages: never, docs: never, now: () => clock });
      expect((await videos([KEY], 0)).size).toBe(0);
      const waited = [...waits];
      await videos([KEY], clock);
      expect(waits).toEqual(waited);
      return waited;
    };
    expect(await first(never)).toEqual([1_500]);
    // huginn says after 1.3 seconds that it has nothing.
    expect(await first(async () => (await null, (clock = 1_300), down))).toEqual([1_500, 700]);
  } finally {
    globalThis.setTimeout = real;
  }
});

test("a slow huginn: the wiki is asked behind the answer, the next search has its title, and huginn's once it is there", async () => {
  let answer = (_: Listing) => {};
  let asked = 0;
  let clock = 0;
  const videos = createSlideVideos({
    list: () => new Promise<Listing>((resolve) => (answer = resolve)),
    pages: async () => (asked++, [{ title: "From the wiki", url: URL }]),
    docs: async () => [],
    // Stands still, as when the timer ends a little early: the wiki is not waited for all the same.
    now: () => clock,
    waitMs: 5,
  });
  const title = async () => (await videos([KEY])).get(KEY)?.title;
  expect(await title()).toBeUndefined();
  await Bun.sleep(1);
  expect(asked).toBe(1);
  clock = 5;
  expect(await title()).toBe("From the wiki");
  answer(listing(doc()));
  await Bun.sleep(1);
  expect(await title()).toBe("Saved title");
});

test("two searches at the same time ask huginn and the wiki once, and both have the titles", async () => {
  const later = <T>(value: T) => async () => (await Bun.sleep(2), value);
  const { ask, calls } = setup({ waitMs: 60_000, list: later(down), pages: later([{ title: "From the wiki", url: URL }]) });
  const [first, second] = await Promise.all([ask(), ask()]);
  expect([first?.title, second?.title]).toEqual(["From the wiki", "From the wiki"]);
  expect(calls).toEqual({ list: 1, wiki: 1 });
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

// What is known, and what the next answer makes of it. Videos a and b are known, the next answer has a and c.
const at = (letter: string) => `https://youtu.be/${letter.repeat(11)}`;
type Answer = (title: string, letters: string) => Partial<SlideVideosDeps>;
const broken = async () => {
  throw new Error("broken");
};
const lists = (title: string, letters: string) => [...letters].map((letter) => ({ id: "x.md", docId: "x.md", collection: "c", title, url: at(letter) }));
const huginnGives = (youtube: unknown[], vimeo: unknown[], errors: unknown[] = []) => ({ list: async () => ({ byCollection: { youtube, vimeo }, errors }) as unknown as Listing });
const some = [{ id: "v.md", url: "https://vimeo.com/1" }];
const page = { title: "About no video" };
const HUGINN: Record<string, Answer> = {
  complete: (title, letters) => huginnGives(lists(title, letters), some),
  "one collection failed": (title, letters) => huginnGives(lists(title, letters), [], ["refused"]),
  "one collection empty": (title, letters) => huginnGives(lists(title, letters), []),
  "one collection without a video": (title, letters) => huginnGives(lists(title, letters), [{ id: "v.md" }]),
  empty: () => huginnGives([], []),
  error: () => ({ list: broken }),
  late: () => ({ list: never }),
};
const WIKI: Record<string, Answer> = {
  complete: (title, letters) => ({ pages: async () => lists(title, letters), docs: async () => [] }),
  "pages failed": (title, letters) => ({ pages: broken, docs: async () => lists(title, letters) }),
  "proposals failed": (title, letters) => ({ pages: async () => lists(title, letters), docs: broken }),
  "no pages": (title, letters) => ({ pages: async () => [], docs: async () => lists(title, letters) }),
  "pages without a video": (title, letters) => ({ pages: async () => [page], docs: async () => lists(title, letters) }),
  empty: () => ({ pages: async () => [], docs: async () => [] }),
  error: () => ({ pages: broken, docs: broken }),
  late: () => ({ pages: never, docs: never }),
};
const COMPLETE = ["complete", "pages without a video"];
const cases = Object.entries({ huginn: HUGINN, wiki: WIKI }).flatMap(([who, answers]) =>
  ["nothing", ...Object.keys(answers).slice(0, -3)].flatMap((known) => Object.keys(answers).map((comes) => [who, known, comes] as const)),
);

test.each(cases)("%s: known is %s, then comes %s", async (who, known, comes) => {
  const answers = who === "huginn" ? HUGINN : WIKI;
  let current = answers[known === "nothing" ? "error" : known]!("old", "ab");
  const { videos, calls, pass, settled } = setup({
    list: () => (current.list ?? (async () => down))(),
    pages: () => (current.pages ?? (async () => []))(),
    docs: () => (current.docs ?? (async () => []))(),
  });
  const search = async () => {
    const found = await videos(["a", "b", "c"].map((letter) => `youtube/${letter.repeat(11)}`));
    await settled();
    return [...found].filter(([key]) => key !== "vimeo/1").map(([key, { title }]) => `${key.at(-1)} ${title}`).toSorted().join(", ");
  };
  const asked = () => (who === "huginn" ? calls.list : calls.wiki);
  /** The next search that asks is the one this long after the last that did. */
  const askedAfter = async (ms: number) => {
    const before = asked();
    pass(ms - 1);
    await search();
    expect(asked()).toBe(before);
    pass(1);
    await search();
    expect(asked()).toBe(before + 1);
  };
  const again = (answer: string) => (COMPLETE.includes(answer) ? 10 * 60_000 : 60_000);

  await search();
  current = answers[comes]!("new", "ac");
  await askedAfter(again(known));
  const before = known === "nothing" ? "" : "a old, b old";
  const brings = !["empty", "error", "late"].includes(comes);
  expect(await search()).toBe(!brings ? before : COMPLETE.includes(comes) || !before ? "a new, c new" : `${before}, c new`);
  if (comes !== "late") return askedAfter(again(comes));
  // One question at a time, however long it takes.
  pass(60 * 60_000);
  await search();
  expect(asked()).toBe(2);
});

test("a wiki folder that is not there is asked for again after a minute", async () => {
  const root = await mkdtemp(join(tmpdir(), "slide-videos-"));
  try {
    const wikiDir = join(root, "wiki");
    const { pages } = slideVideosDeps("http://127.0.0.1:9", () => ({ name: "kites", wikiDir }));
    const { videos, pass } = setup({ list: async () => down, pages, waitMs: 60_000 });
    expect((await videos([KEY])).size).toBe(0);
    await Bun.write(join(wikiDir, "sources", "kites.md"), `---\ntitle: All about kites\ntype: source\nurl: ${URL}\n---\nText\n`);
    pass(60_000);
    await videos([KEY]);
    await pages();
    await Bun.sleep(1);
    expect((await videos([KEY])).get(KEY)?.title).toBe("All about kites");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a list or a wiki that throws costs only the titles", async () => {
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
