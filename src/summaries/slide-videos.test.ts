import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testTempDir } from "../test/temp-dir.ts";
import { createSlideVideos, slideVideosDeps, type SlideVideosDeps } from "./slide-videos.ts";

const ID = "aaaaaaaaaaa";
const KEY = `youtube/${ID}`;
const URL = `https://www.youtube.com/watch?v=${ID}`;
const doc = (more: object = {}) => ({ id: "ships/Saved title.md", url: URL, date: "2026-03-01", ...more });

type Listing = Awaited<ReturnType<SlideVideosDeps["list"]>>;
const listing = (...docs: unknown[]) => ({ byCollection: { "youtube-summaries": docs }, errors: [] }) as unknown as Listing;
const down = { byCollection: { "youtube-summaries": [] }, errors: [{ source: "x", collection: "x", error: "refused" }] } as Listing;
const never = () => new Promise<never>(() => {});

const MINUTE = 60_000;
/** Not 0: the clock in use has run for a long time when the first search comes. */
const START = 1_000 * MINUTE;

function setup(deps: Partial<SlideVideosDeps> = {}) {
  let clock = START;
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
  expect(await ask()).toEqual({ title: "Saved title", author: null, date: "2026-03-01", category: "ships", url: URL, docId: "ships/Saved title.md" });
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
  // Now nobody waits any more: the first search that wants it has only asked huginn, the second the wiki.
  for (let i = 0; i < 2; i++) {
    expect((await videos([KEY, other])).has(other)).toBe(false);
    await settled();
  }
  const titles = await videos([KEY, other]);
  expect([titles.get(KEY)!.title, titles.get(other)!.title]).toEqual(["Saved title", "Only there"]);
  expect(calls.wiki).toBe(1);
});

test("videos that become known only after huginn's list has come count as asked for, and nobody waits for them", async () => {
  const other = "youtube/bbbbbbbbbbb";
  const { videos, calls } = setup({ waitMs: 60_000, pages: async () => [{ title: "Only there", url: "https://youtu.be/bbbbbbbbbbb" }] });
  const index = Promise.withResolvers<string[]>();
  expect((await videos([KEY], undefined, index.promise)).get(KEY)!.title).toBe("Saved title");
  index.resolve([KEY, other]);
  await index.promise;
  expect((await videos([KEY, other])).get(other)?.title).toBe("Only there");
  expect(calls).toEqual({ list: 1, wiki: 1 });
});

test("a video that becomes known while the list is still good does not count as asked for", async () => {
  const other = "youtube/bbbbbbbbbbb";
  const { videos, calls } = setup({ waitMs: 60_000 });
  await videos([KEY]);
  await videos([KEY], undefined, Promise.resolve([other]));
  expect((await videos([KEY, other])).has(other)).toBe(false);
  expect(calls).toEqual({ list: 1, wiki: 0 });
});

test("the category is the first folder of the document", async () => {
  expect(await setup({ list: async () => listing(doc({ id: "ai/general/T.md" })) }).ask()).toMatchObject({ category: "ai", title: "T" });
  expect(await setup({ list: async () => listing(doc({ id: "T.md" })) }).ask()).toMatchObject({ category: null, title: "T" });
  // The name of the document is the title too when the list gives an empty one.
  expect(await setup({ list: async () => listing(doc({ title: " " })) }).ask()).toMatchObject({ title: "Saved title" });
});

test("a title or author of its own is used, the newest of three documents, and an unlisted video keeps its address", async () => {
  const list = async () =>
    listing(doc({ date: "2026-02-01" }), doc({ date: "2026-04-02T10:00:00Z", title: "Newer", author: "A. Author" }), doc(), { id: "ships/V.md", url: "https://vimeo.com/123456/abcdef1234" }, { id: "no address.md" }, { id: "x.md", url: "javascript:alert(1)" });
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
  let clock = START;
  const { setTimeout: real, clearTimeout: realClear } = globalThis;
  const running = new Set<unknown>();
  globalThis.setTimeout = ((end: () => void, ms: number) => {
    waits.push(ms);
    const timer = real(() => ((clock += ms), end()), 0);
    running.add(timer);
    return timer;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((timer: Timer) => (running.delete(timer), realClear(timer))) as typeof clearTimeout;
  try {
    // Each search began half a second ago: the index took that long.
    const first = async (list: SlideVideosDeps["list"]) => {
      [waits, clock] = [[], START + 500];
      const videos = createSlideVideos({ list, pages: never, docs: never, now: () => clock });
      expect((await videos([KEY], START)).size).toBe(0);
      const waited = [...waits];
      await videos([KEY], clock);
      expect(waits).toEqual(waited);
      return waited;
    };
    expect(await first(never)).toEqual([1_500]);
    // huginn says after 1.3 seconds that it has nothing.
    expect(await first(async () => (await null, (clock = START + 1_300), down))).toEqual([1_500, 700]);
    expect(running.size).toBe(0);
  } finally {
    Object.assign(globalThis, { setTimeout: real, clearTimeout: realClear });
  }
});

const broken = async () => {
  throw new Error("broken");
};

/** Videos as `<letter>=<title>`, with `/<folder>` when they are filed in one. The letter v is at Vimeo, the others are at YouTube. */
const at = (letter: string) => (letter === "v" ? "https://vimeo.com/1" : `https://youtu.be/${letter.repeat(11)}`);
const listed = (videos: string) =>
  [...videos.matchAll(/(\w)=(\w+)(?:\/(\w+))?/g)].map(([, letter, title, folder]) => {
    const id = folder ? `${folder}/x.md` : "x.md";
    return { id, docId: id, collection: "c", title: title!, url: at(letter!) };
  });
/** What a search for all of them shows, written the same way. */
async function shownBy(videos: ReturnType<typeof createSlideVideos>, letters = "abcv") {
  const found = await videos([...letters].map((letter) => (letter === "v" ? "vimeo/1" : `youtube/${letter.repeat(11)}`)));
  const line = [...letters].flatMap((letter) => {
    const video = [...found.values()].find(({ url }) => url === at(letter) || url.endsWith(letter.repeat(11)));
    return video ? [`${letter}=${video.title}${video.category ? `/${video.category}` : ""}`] : [];
  });
  return line.join(" ");
}

/** huginn and the wiki, each at work until it is told what to say. `search` gives what is shown, and how often each was asked. */
function byHand() {
  let huginnSays = (_: Listing) => {};
  let wikiSays = (_: string) => {};
  const { videos, calls, pass, settled } = setup({
    waitMs: 5,
    list: () => new Promise((resolve) => (huginnSays = resolve)),
    pages: () => new Promise((resolve) => (wikiSays = (pages) => resolve(listed(pages)))),
  });
  return {
    huginn: (youtube: string) => (huginnSays({ byCollection: { youtube: listed(youtube) }, errors: youtube ? [] : ["refused"] } as unknown as Listing), settled()),
    wiki: (pages: string) => (wikiSays(pages), settled()),
    search: async (letters: string, minutes = 0) => (pass(minutes * MINUTE), [await shownBy(videos, letters), `${calls.list}/${calls.wiki}`]),
  };
}

test("a late huginn that has every video: the wiki is never asked", async () => {
  const { huginn, search } = byHand();
  expect(await search("ab")).toEqual(["", "1/0"]);
  expect(await search("ab", 1)).toEqual(["", "1/0"]);
  await huginn("a=List b=List");
  expect(await search("ab")).toEqual(["a=List b=List", "1/0"]);
  // A video saved since then: the next list may have it.
  expect(await search("abc", 10)).toEqual(["a=List b=List", "2/0"]);
  await huginn("a=List b=List c=List");
  expect(await search("abc")).toEqual(["a=List b=List c=List", "2/0"]);
});

test.each([
  ["lacks one", "a=List", "a=List", "a=List b=Page"],
  ["fails", "", "", "a=Page b=Page"],
])("a late huginn that %s: the first search after that asks the wiki, the next one has its titles", async (_, says, first, next) => {
  const { huginn, wiki, search } = byHand();
  expect(await search("ab")).toEqual(["", "1/0"]);
  await huginn(says);
  expect(await search("ab")).toEqual([first, "1/1"]);
  expect(await search("ab")).toEqual([first, "1/1"]);
  await wiki("a=Page b=Page");
  expect(await search("ab")).toEqual([next, "1/1"]);
});

test("while huginn is at work again, what huginn and the wiki gave before is shown", async () => {
  const { huginn, wiki, search } = byHand();
  await search("ab");
  await huginn("a=List");
  await search("ab");
  // huginn is asked again while the wiki is still read.
  expect(await search("ab", 10)).toEqual(["a=List", "2/1"]);
  await wiki("a=Page b=Page");
  expect(await search("ab")).toEqual(["a=List b=Page", "2/1"]);
  // It hangs: nothing more is asked, also when the wiki's titles are old.
  expect(await search("ab", 60)).toEqual(["a=List b=Page", "2/1"]);
  await huginn("a=New");
  expect(await search("ab")).toEqual(["a=New b=Page", "2/2"]);
  await wiki("b=New");
  expect(await search("ab")).toEqual(["a=New b=New", "2/2"]);
});

test("searches so rare that each one asks huginn again: the wiki is asked at the second one", async () => {
  const { huginn, wiki, search } = byHand();
  expect(await search("a")).toEqual(["", "1/0"]);
  await huginn("");
  expect(await search("a", 30)).toEqual(["", "2/1"]);
  await wiki("a=Page");
  await huginn("");
  expect(await search("a", 30)).toEqual(["a=Page", "3/2"]);
  // Back: its title comes first, and the wiki is left alone.
  await huginn("a=List");
  expect(await search("a", 30)).toEqual(["a=List", "4/2"]);
  await huginn("a=List");
  expect(await search("a", 30)).toEqual(["a=List", "5/2"]);
});

test("a new video before each rare search: the wiki is not read for a title that huginn was not asked for", async () => {
  const { huginn, search } = byHand();
  expect(await search("a")).toEqual(["", "1/0"]);
  await huginn("a=List");
  expect(await search("ab", 30)).toEqual(["a=List", "2/0"]);
  await huginn("a=List b=List");
  expect(await search("abc", 30)).toEqual(["a=List b=List", "3/0"]);
});

test("a new video while huginn's list is still good waits for the next list, and then for the wiki", async () => {
  const { huginn, wiki, search } = byHand();
  await search("a");
  await huginn("a=List");
  expect(await search("ab", 1)).toEqual(["a=List", "1/0"]);
  expect(await search("ab", 8)).toEqual(["a=List", "1/0"]);
  expect(await search("ab", 1)).toEqual(["a=List", "2/0"]);
  await huginn("a=List");
  expect(await search("ab")).toEqual(["a=List", "2/1"]);
  await wiki("b=Page");
  expect(await search("ab")).toEqual(["a=List b=Page", "2/1"]);
});

test("a rare search for other videos in between: the wiki is still asked for a title that huginn did not have", async () => {
  const { huginn, search } = byHand();
  await search("b");
  await huginn("a=List");
  expect(await search("a", 30)).toEqual(["a=List", "2/0"]);
  await huginn("a=List");
  expect(await search("b", 30)).toEqual(["", "3/1"]);
});

test("a title that the wiki was asked for already is asked of huginn first when its list is old", async () => {
  const { huginn, wiki, search } = byHand();
  await search("ab");
  await huginn("a=List");
  expect(await search("ab")).toEqual(["a=List", "1/1"]);
  await wiki("c=Page");
  // It has it by now: the wiki need not be read again.
  expect(await search("ab", 11)).toEqual(["a=List", "2/1"]);
  await huginn("a=List b=List");
  expect(await search("ab", 11)).toEqual(["a=List b=List", "3/1"]);
});

test("two searches at once for different videos: both have the title that only the wiki has", async () => {
  const { huginn, wiki, search } = byHand();
  expect(await Promise.all([search("a"), search("b")])).toEqual([["", "1/0"], ["", "1/0"]]);
  await huginn("c=List");
  expect(await Promise.all([search("a"), search("b")])).toEqual([["", "1/1"], ["", "1/1"]]);
  await wiki("a=Page b=Page");
  expect(await Promise.all([search("a"), search("b")])).toEqual([["a=Page", "1/1"], ["b=Page", "1/1"]]);
});

test("the search that waited for huginn asks the wiki at once, but not for a title that came meanwhile", async () => {
  for (const [says, shown, wiki] of [["a=List b=List", "a=List b=List", 0], ["a=List", "a=List b=Page", 1]] as const) {
    const list = async () => (await Bun.sleep(1), { byCollection: { youtube: listed(says) }, errors: [] }) as unknown as Listing;
    const { videos, calls } = setup({ waitMs: 60_000, list, pages: async () => listed("b=Page") });
    expect([await shownBy(videos, "ab"), calls]).toEqual([shown, { list: 1, wiki }]);
  }
});

test("two searches at once and a late huginn: it is asked once, and the wiki by none of them", async () => {
  const { huginn, search } = byHand();
  expect(await Promise.all([search("ab"), search("ab")])).toEqual([["", "1/0"], ["", "1/0"]]);
  await huginn("a=List");
  expect(await Promise.all([search("ab"), search("ab")])).toEqual([["a=List", "1/1"], ["a=List", "1/1"]]);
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
  expect(await withBoth.ask()).toEqual({ title: "Page title", author: null, date: "2026-05-05", category: "ships", url: URL, docId: "ships/Draft.md" });
  const onlyPage = setup({ list: async () => down, pages: async () => [page] });
  expect((await onlyPage.ask())!.docId).toBeNull();
  const withRow = setup({ list: async () => down, docs: async () => [draft] });
  expect(await withRow.ask()).toMatchObject({ title: "Drafted title", category: "ships", date: null });
  expect(await setup({ list: async () => down }).ask()).toBeUndefined();
});

test("of several pages about a video its source page gives the title", async () => {
  const about = (title: string, type: string) => ({ title, type, url: URL });
  const { ask } = setup({ list: async () => down, pages: async () => [about("An idea", "concept"), about("The video", "source"), about("Another idea", "concept")] });
  expect((await ask())!.title).toBe("The video");
});

/**
 * Answers one after the other. Each has two parts, YouTube and Vimeo at huginn, pages and proposals in the wiki:
 * the videos it gives, "" when it gives none, "!" when it failed. Then what is shown after it, and after how many
 * minutes the next search asks again.
 */
type Told = [first: string, second: string, shown: string, minutes: number];

const HUGINN: [string, Told[]][] = [
  ["both collections have videos", [["a=One b=One", "v=One", "a=One b=One v=One", 10], ["a=Two c=Two", "v=Two", "a=Two c=Two v=Two", 10]]],
  ["Vimeo has none, then fails", [["a=One b=One", "v=One", "a=One b=One v=One", 10], ["a=Two c=Two", "", "a=Two c=Two v=One", 10], ["a=New", "!", "a=New v=One", 1]]],
  ["YouTube has none, then fails", [["a=One b=One", "v=One", "a=One b=One v=One", 10], ["", "v=Two", "a=One b=One v=Two", 10], ["!", "v=New", "a=One b=One v=New", 1]]],
  ["nobody has any, then both fail", [["a=One b=One", "v=One", "a=One b=One v=One", 10], ["", "", "a=One b=One v=One", 10], ["!", "!", "a=One b=One v=One", 1], ["", "!", "a=One b=One v=One", 1], ["!", "", "a=One b=One v=One", 1]]],
  ["never a video at Vimeo: one renamed, moved, deleted", [["a=One b=One", "", "a=One b=One", 10], ["a=Two b=One", "", "a=Two b=One", 10], ["a=Two/kites b=One", "", "a=Two/kites b=One", 10], ["a=Two/kites", "", "a=Two/kites", 10]]],
  ["never a video at YouTube: one renamed, moved", [["", "v=One", "v=One", 10], ["", "v=Two", "v=Two", 10], ["", "v=Two/kites", "v=Two/kites", 10]]],
  ["Vimeo always fails: one renamed, moved, deleted", [["a=One b=One", "!", "a=One b=One", 1], ["a=Two b=One", "!", "a=Two b=One", 1], ["a=Two/kites b=One", "!", "a=Two/kites b=One", 1], ["a=Two/kites", "!", "a=Two/kites", 1]]],
  ["YouTube fails once", [["a=One b=One", "v=One", "a=One b=One v=One", 10], ["!", "v=One", "a=One b=One v=One", 1], ["a=Two", "v=One", "a=Two v=One", 10]]],
  ["YouTube fails at first", [["!", "v=One", "v=One", 1], ["a=One", "v=One", "a=One v=One", 10]]],
  ["away at first, back, away again, back", [["!", "!", "", 1], ["!", "!", "", 1], ["a=One b=One", "v=One", "a=One b=One v=One", 10], ["!", "!", "a=One b=One v=One", 1], ["a=Two", "v=Two", "a=Two v=Two", 10]]],
  ["empty while it starts", [["", "", "", 1], ["", "!", "", 1], ["!", "", "", 1], ["a=One", "", "a=One", 10]]],
];
const WIKI: [string, Told[]][] = [
  ["a page's title before the proposal's", [["a=Page", "a=Draft b=Draft", "a=Page b=Draft", 10], ["a=New", "", "a=New", 10]]],
  ["pages about no video", [["a=Page b=Page", "", "a=Page b=Page", 10], ["no video", "a=Draft c=Draft", "a=Draft c=Draft", 10], ["no video", "", "", 10]]],
  ["the pages fail, then there are none", [["a=Page b=Page", "", "a=Page b=Page", 10], ["!", "a=Draft c=Draft", "a=Page b=Page c=Draft", 1], ["", "a=New", "a=Page b=Page c=Draft", 1], ["b=New", "", "b=New", 10]]],
  ["the proposals fail", [["a=Page b=Page", "", "a=Page b=Page", 10], ["a=New c=New", "!", "a=Page b=Page c=New", 1], ["a=New c=New", "", "a=New c=New", 10]]],
  ["both fail, then give nothing", [["a=Page b=Page", "", "a=Page b=Page", 10], ["!", "!", "a=Page b=Page", 1], ["", "", "a=Page b=Page", 1], ["a=New", "", "a=New", 10]]],
  ["the pages fail at first, then the proposals", [["!", "a=Draft b=Draft", "a=Draft b=Draft", 1], ["a=Page", "!", "a=Draft b=Draft", 1], ["a=Page", "b=Draft", "a=Page b=Draft", 10]]],
  ["nothing at first", [["!", "!", "", 1], ["", "", "", 1], ["", "a=Draft", "a=Draft", 1], ["a=Page", "a=Draft", "a=Page", 10]]],
];

const huginnHasAnother = listing({ id: "z.md", url: at("z") });
test.each([...HUGINN.map((row) => ["huginn", ...row] as const), ...WIKI.map((row) => ["wiki", ...row] as const)])("%s: %s", async (who, _, answers) => {
  let [first, second] = ["", ""];
  const part = async (says: string) => (says === "!" ? broken() : says === "no video" ? [{ title: "About no video" }] : listed(says));
  const { videos, calls, pass, settled } = setup(
    who === "huginn"
      ? { list: async () => ({ byCollection: { youtube: listed(first), vimeo: listed(second) }, errors: [first, second].filter((says) => says === "!") }) as unknown as Listing }
      : { list: async () => huginnHasAnother, pages: async () => (await part(first)) as never, docs: async () => (await part(second)) as never },
  );
  /** The second one shows what the first one asked huginn for, the third what the second asked the wiki. */
  const search = async () => {
    for (let i = 0; i < 2; i++) await shownBy(videos).then(settled);
    return shownBy(videos);
  };
  const asked = () => (who === "huginn" ? calls.list : calls.wiki);

  for (const [i, [one, two, shown, minutes]] of answers.entries()) {
    [first, second] = [one, two];
    expect([await search(), asked()]).toEqual([shown, i + 1]);
    pass(minutes * MINUTE - 1);
    expect([await search(), asked()]).toEqual([shown, i + 1]);
    pass(1);
  }
  await search();
  expect(asked()).toBe(answers.length + 1);
});

test("a list that throws keeps what is known, and is asked for again after a minute", async () => {
  let list: SlideVideosDeps["list"] = async () => listing(doc());
  const { ask, calls, pass, settled } = setup({ list: () => list() });
  await ask();
  list = broken;
  for (const [minutes, lists] of [[10, 2], [1, 3]] as const) {
    pass(minutes * MINUTE);
    await ask();
    await settled();
    expect([(await ask())!.title, calls.list]).toEqual(["Saved title", lists]);
  }
});

test("a collection whose answer is no list costs the other one nothing", async () => {
  const { ask } = setup({ list: async () => ({ byCollection: { vimeo: { odd: 1 }, youtube: [doc()] }, errors: [] }) as unknown as Listing });
  expect((await ask())!.title).toBe("Saved title");
});

test("a wiki folder that is not there is asked for again after a minute", async () => {
  const wikiDir = join(await testTempDir(join(tmpdir(), "slide-videos-")), "wiki");
  const { pages } = slideVideosDeps("http://127.0.0.1:9", () => ({ name: "kites", wikiDir }));
  const { videos, pass, settled } = setup({ list: async () => down, pages, waitMs: 60_000 });
  expect((await videos([KEY])).size).toBe(0);
  await Bun.write(join(wikiDir, "sources", "kites.md"), `---\ntitle: All about kites\ntype: source\nurl: ${URL}\n---\nText\n`);
  pass(60_000);
  await videos([KEY]);
  await settled();
  await videos([KEY]);
  await pages();
  await Bun.sleep(1);
  expect((await videos([KEY])).get(KEY)?.title).toBe("All about kites");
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

test("what is known at once: nobody is waited for, huginn is asked for the next time, and the wiki is never read", async () => {
  const { videos, calls, settled, pass } = setup({ pages: async () => [{ title: "From the wiki", type: "source", url: "https://youtu.be/bbbbbbbbbbb" }] });
  const other = "youtube/bbbbbbbbbbb";
  expect([...videos.known([KEY, other])]).toEqual([]);
  await settled();
  expect(videos.known([KEY, other]).get(KEY)?.title).toBe("Saved title");
  expect(calls).toEqual({ list: 1, wiki: 0 });
  pass(11 * MINUTE);
  expect(videos.known([KEY]).size).toBe(1);
  await settled();
  expect(calls).toEqual({ list: 2, wiki: 0 });
  // What the wiki gave to a search is known here too.
  await videos([other]);
  await settled();
  expect(videos.known([other]).get(other)?.title).toBe("From the wiki");
});
