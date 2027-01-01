import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loggedOn } from "../test/logged.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { VIMEO_FRAME_SOURCE, YOUTUBE_FRAME_SOURCE } from "./frames.ts";
import { indexSlide, buildSlideIndex } from "./slide-search.ts";
import { createSlideVideos, type SlideVideo, type SlideVideos } from "./slide-videos.ts";
import { loadSlideVideo, pageSlides, saidAround, sectionsOf, type SavedDocument, type SlideVideoDeps } from "./slide-video.ts";

const ID = "aaaaaaaaaaa";
const KEY = `youtube/${ID}`;
const URL = `https://www.youtube.com/watch?v=${ID}`;

function frames(...files: string[]): string {
  const root = testTempDirSync(join(tmpdir(), "slide-video-"));
  for (const file of files) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), "picture");
  }
  return root;
}

/** Words that say where they stand: `w0 w1 …`, each four characters and a space. */
const spoken = (n: number, letter = "w") => Array.from({ length: n }, (_, i) => letter + String(i).padStart(3, "0")).join(" ");
const piece = (time: string, text: string) => `### [${time}]\n\n${text}\n\n`;
const firstWord = (said: string | null) => said!.replace("… ", "").split(" ")[0]!;

describe("what was said around a slide", () => {
  // 240 words in two minutes: two words a second.
  const said = saidAround(piece("00:00:00", spoken(240)) + piece("00:02:00", spoken(240, "x")) + piece("00:04:00", spoken(240, "y")));

  test("the place in the piece follows the clock, a little before it and about 480 characters", () => {
    const text = said(60)!;
    expect(firstWord(text)).toBe("w108"); // word 120 is spoken then, and 60 characters are 12 words
    expect(text.length).toBeGreaterThan(470);
    expect(text.length).toBeLessThan(495);
    expect(text).toMatch(/^… w\d{3} .* w\d{3} …$/);
  });

  test("the first piece starts with its first word, and the last ends with its last", () => {
    expect(said(0)).toStartWith("w000 ");
    expect(said(0)).toEndWith(" …");
    expect(said(359)).toEndWith(" y239");
    expect(said(4000)).toEndWith(" y239");
  });

  test("near the end of a piece it goes on into the next", () => {
    const text = said(119)!;
    expect(firstWord(text)).toStartWith("w2");
    expect(text).toContain("w239 x000");
    expect(firstWord(said(120))).toStartWith("w2");
    expect(said(120)).toContain(" x050");
  });

  test("a piece shorter than two minutes is spoken in its own time", () => {
    const short = saidAround(piece("00:00:00", spoken(240)) + piece("00:01:00", spoken(240, "x")));
    expect(firstWord(short(30))).toBe("w108");
    expect(firstWord(short(90))).toBe("x048"); // the last piece may last two minutes
  });

  describe("the last piece is spoken until the video ends", () => {
    // From 2:00: 240 words, so half of them are said at x120.
    const from = (length: number | undefined, start = "00:02:00") => saidAround((start === "00:00:00" ? "" : piece("00:00:00", spoken(240))) + piece(start, spoken(240, "x")), length);
    test.each([
      // length, slide, first word
      ["known, at its start", 180, 120, "w228"],
      ["known, in the middle", 180, 150, "x108"],
      ["known, near the end", 180, 175, "x208"],
      ["known, at the end", 180, 180, "x228"],
      ["known, after the end", 180, 900, "x228"],
      ["not known, at its start", undefined, 120, "w228"],
      ["not known, in the middle of the two minutes", undefined, 180, "x108"],
      ["not known, at 55 s", undefined, 175, "x098"],
      ["not known, after the two minutes", undefined, 900, "x228"],
      ["no number", NaN, 180, "x108"],
      ["too short: before the piece", 90, 180, "x108"],
      ["too short: the piece's own start", 120, 180, "x108"],
      ["too short: before the slide", 130, 180, "x228"],
      ["too long", 9_000, 180, "x108"],
    ])("%s", (_, length, second, word) => {
      const text = from(length)(second)!;
      expect(firstWord(text)).toBe(word);
      if (word.startsWith("x2")) expect(text).toEndWith(" x239");
    });

    test("also when it is the only one", () => {
      expect(firstWord(from(60, "00:00:00")(30))).toBe("x108");
      expect(from(60, "00:00:00")(70)).toEndWith(" x239");
      expect(firstWord(from(0, "00:00:00")(60))).toBe("x108");
    });

    test("and the length says nothing of an earlier piece", () => expect(firstWord(from(30)(60))).toBe("w108"));
  });

  test("two pieces with one time, and hours", () => {
    expect(saidAround(piece("00:00:05", "one") + piece("00:00:05", "two"))(5)).toBe("one two");
    expect(saidAround(piece("00:59:00", spoken(240)) + piece("01:00:00", spoken(240, "x")))(3660)).toStartWith("… x108 ");
  });

  test("before the first piece, and without pieces, nothing is known", () => {
    expect(saidAround(piece("00:02:00", "later"))(60)).toBeNull();
    expect(saidAround("A text without times.")(60)).toBeNull();
    expect(saidAround("")(0)).toBeNull();
    expect(saidAround(piece("00:00:00", ""))(0)).toBeNull();
  });

  test("the sign for another speaker is not a word", () => expect(saidAround(piece("00:00:00", ">> Hello\n>> there"))(0)).toBe("Hello there"));
});

describe("the heading whose part shows a slide", () => {
  const quote = (sec: number, id = ID) => `![Slide](/api/frames/youtube/${id}/${sec}.jpg)`;
  const of = (...lines: string[]) => Object.fromEntries(sectionsOf(lines.join("\n"), YOUTUBE_FRAME_SOURCE, ID));

  test("is the nearest above it, as plain text", () => {
    expect(of(quote(1), "## Cranes", "text", quote(2), "### [00:02:05] The **big** `winch`", quote(3), "#### Smaller", quote(4), "## Quays", quote(5), quote(2))).toEqual({
      2: "Cranes",
      3: "The big winch",
      4: "The big winch",
      5: "Quays",
    });
  });

  test("not in the appendix of pictures, not in code, and not of another video", () => {
    expect(of("## Visual reference", quote(1), "### More", quote(2), "## Quays", quote(3), quote(4, "bbbbbbbbbbb"), "```", "## Code", "```", quote(5))).toEqual({ 3: "Quays", 5: "Quays" });
  });

  test("the older address of a Vimeo slide counts", () => {
    expect([...sectionsOf("## Cranes\n![Slide](/api/vimeo/frames/77/9.jpg)", VIMEO_FRAME_SOURCE, "77")]).toEqual([[9, "Cranes"]]);
  });
});

const TEXT = `# Cranes\n\n## Loading\n\n![Slide](/api/frames/youtube/${ID}/65.jpg)\n\n## Transcript\n\n${piece("00:00:00", "The zorble lifts")}`;
const KNOWN: SlideVideo = { title: "Cranes", author: null, date: "2026-03-01", category: "ships", url: URL, docId: "ships/Cranes.md" };

function setup(deps: Partial<SlideVideoDeps> = {}) {
  const asked: string[] = [];
  const load = (id = ID, source = YOUTUBE_FRAME_SOURCE) =>
    loadSlideVideo(source, id, {
      framesRoot: frames(`youtube/${ID}/700.jpg`, `youtube/${ID}/65.jpg`, `youtube/${ID}/notes.txt`),
      slideIndex: async () => buildSlideIndex([{ source: "youtube", id: ID, slides: [indexSlide(65, [["Zorble lifts", 100, 100, 400, 60]])] }]),
      slideVideos: async () => new Map([[KEY, KNOWN]]),
      document: async (_, docId) => (asked.push(docId), { text: TEXT, metadata: { author: "A. Author", duration_sec: "900" } }),
      pageOf: async () => "/wiki?wiki=w&relPath=cranes.md",
      ...deps,
    });
  return { load, asked };
}

/** What `run` gives, and each line it logs. */
async function logged<T>(run: () => Promise<T>): Promise<{ result: T; lines: string[] }> {
  let result!: T;
  let lines: string[] = [];
  await loggedOn("default", async (soFar) => {
    result = await run();
    lines = [...soFar];
  });
  return { result, lines };
}

describe("one video", () => {
  test("its facts, and its slides in the order of the video", async () => {
    const { load, asked } = setup();
    expect(await load()).toEqual({
      title: "Cranes",
      author: "A. Author",
      date: "2026-03-01",
      length: 900,
      page: "/wiki?wiki=w&relPath=cranes.md",
      url: URL,
      slides: [
        { second: 65, name: "Zorble lifts", said: "The zorble lifts", section: "Loading" },
        { second: 700, name: "", said: "The zorble lifts", section: null },
      ],
    });
    expect(asked).toEqual(["ships/Cranes.md"]);
  });

  test("a slide without a headline is called what it was said to show, also when the search's index does not answer", async () => {
    const framesRoot = frames(`youtube/${ID}/700.jpg`, `youtube/${ID}/65.jpg`);
    writeFileSync(join(framesRoot, "youtube", ID, "about.json"), JSON.stringify({ v: 1, slides: { 65: { kind: "chart", about: "ropes for each crane" }, 700: { kind: "code", about: "a loop" } } }));
    const names = async (deps: Partial<SlideVideoDeps> = {}) => (await setup({ framesRoot, ...deps }).load())!.slides.map((slide) => slide.name);
    expect(await names()).toEqual(["Zorble lifts", "A loop"]);
    expect(await names({ slideIndex: () => Promise.reject(new Error("no index")) })).toEqual(["Ropes for each crane", "A loop"]);
  });

  test("a word is known from the video's own document or its title, and not without them", async () => {
    const { load } = setup({ document: async () => ({}) });
    expect((await load())!.slides[0]).toEqual({ second: 65, name: "", said: null, section: null });
    const titled = setup({ document: async () => ({}), slideVideos: async () => new Map([[KEY, { ...KNOWN, title: "What a zorble lifts" }]]) });
    expect((await titled.load())!.slides[0]!.name).toBe("Zorble lifts");
  });

  test("a large line that stands on slides of four videos is a site's own label, and no name", async () => {
    const named = async (videos: number) => {
      const index = buildSlideIndex([ID, "b", "c", "d"].slice(0, videos).map((id) => ({ source: "youtube", id, slides: [indexSlide(65, [["Zorble lifts", 100, 100, 400, 60]])] })));
      return (await setup({ slideIndex: async () => index }).load())!.slides[0]!.name;
    };
    expect([await named(3), await named(4)]).toEqual(["Zorble lifts", ""]);
  });

  test("the author is the list's, else the document's, without spaces around it", async () => {
    const document = async () => ({ text: TEXT, metadata: { author: " A. Author " } });
    expect((await setup({ document }).load())!.author).toBe("A. Author");
    expect((await setup({ document, slideVideos: async () => new Map([[KEY, { ...KNOWN, author: "B. Author" }]]) }).load())!.author).toBe("B. Author");
  });

  test("a video that is not known, or without slides, is none", async () => {
    expect(await setup().load("bbbbbbbbbbb")).toBeNull();
    expect(await setup({ framesRoot: frames(`youtube/${ID}/text.json`) }).load()).toBeNull();
  });

  test("without huginn the slides come without its parts, and nothing waits longer than it may", async () => {
    // The titles keep the limit themselves, so here they are the real ones.
    const noTitles = createSlideVideos({ list: never, pages: never, docs: never, waitMs: 60 });
    for (const deps of [{ slideIndex: never, slideVideos: noTitles, pageOf: never }, { document: never }, { slideVideos: fails, pageOf: fails }, { document: fails }]) {
      const started = performance.now();
      const video = (await setup({ ...deps, waitMs: 60 }).load())!;
      expect(performance.now() - started).toBeLessThan(400);
      expect(video.slides.map((s) => s.second)).toEqual([65, 700]);
      expect(video.slides.every((s) => s.said === null && s.section === null)).toBe(true);
      expect(video.length).toBeNull();
    }
  });

  const never = () => new Promise<never>(() => {});
  const fails = async () => Promise.reject(new Error("down"));
  const thrown = () => {
    throw new Error("down");
  };

  test.each([
    ["never answers", never, "no answer in time"],
    ["comes after the limit", () => new Promise<never>((resolve) => setTimeout(resolve, 80, buildSlideIndex([]))), "no answer in time"],
    ["fails", fails, "down"],
    ["throws", thrown, "down"],
  ])("a slide index that %s costs only the names", async (_, slideIndex, said) => {
    const whole = (await setup().load())!;
    // As from huginn: not there at once.
    const slideVideos = () => new Promise<SlideVideos>((resolve) => setTimeout(resolve, 5, new Map([[KEY, KNOWN]])));
    const started = performance.now();
    const { result, lines } = await logged(() => setup({ slideIndex, slideVideos, waitMs: 60 }).load());
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(result).toEqual({ ...whole, slides: whole.slides.map((slide) => ({ ...slide, name: "" })) });
    expect(lines).toEqual([expect.stringContaining(`come without the names: ${said}`)]);
  });

  test.each([
    ["the wiki page", { pageOf: thrown }, { title: "Cranes", page: null, length: 900 }],
    ["the saved document", { document: thrown }, { title: "Cranes", length: null, slides: [{ second: 65, said: null }, { second: 700 }] }],
    ["the title", { slideVideos: thrown }, { title: null, slides: [{ second: 65 }, { second: 700 }] }],
    ["the names", { slideIndex: thrown }, { title: "Cranes", length: 900, slides: [{ name: "" }, { name: "" }] }],
  ])("a lookup that throws at once costs only its own part, and has one line in the log: %s", async (part, deps, rest) => {
    const { result, lines } = await logged(() => setup(deps).load());
    expect(result).toMatchObject(rest);
    expect(lines).toEqual([expect.stringContaining(`come without ${part}: down`)]);
  });

  test("the last words are found by the length the document gives", async () => {
    const text = `## Transcript\n\n${piece("00:11:00", spoken(240))}`;
    const said = async (duration_sec: unknown) => firstWord((await setup({ document: async () => ({ text, metadata: { duration_sec } }) }).load())!.slides[1]!.said);
    expect(await said(720)).toBe("w148"); // 40 s of 60
    expect(await said("720")).toBe("w148");
    expect(await said(undefined)).toBe("w068"); // 40 s of 120
  });

  test.each([
    ["a number", 5],
    // As text each of these would be a whole document.
    ["a list", [TEXT]],
    ["an object", { toString: () => TEXT }],
    ["null", null],
  ])("a document whose text is %s counts as one without text", async (_, text) => {
    const { result, lines } = await logged(() => setup({ document: async () => ({ text, metadata: { author: "A. Author", duration_sec: 900 } }) }).load());
    expect(result).toMatchObject({ title: "Cranes", author: "A. Author", date: "2026-03-01", length: 900, url: URL });
    expect(result!.slides).toEqual([65, 700].map((second) => ({ second, name: "", said: null, section: null })));
    expect(lines).toEqual([]);
  });

  test("facts that are neither text nor number are not known, and the text still counts", async () => {
    for (const metadata of [null, 5, "x", ["x"], { author: 5, duration_sec: [90] }, { author: { name: "x" }, duration_sec: "long" }, { author: " ", duration_sec: -4 }]) {
      const { result, lines } = await logged(() => setup({ document: async () => ({ text: TEXT, metadata }) as SavedDocument }).load());
      expect(result).toMatchObject({ title: "Cranes", author: null, length: null, slides: [{ name: "Zorble lifts", said: "The zorble lifts", section: "Loading" }, {}] });
      expect(lines).toEqual([]);
    }
    for (const doc of [null, 5, "x", ["x"]]) expect(await setup({ document: async () => doc as SavedDocument }).load()).toMatchObject({ title: "Cranes", length: null });
  });

  test("the wait is one for all steps together", async () => {
    const slow = <T>(value: T) => new Promise<T>((resolve) => setTimeout(resolve, 60, value));
    const { load } = setup({ waitMs: 90, slideVideos: () => slow(new Map([[KEY, { title: "Cranes", author: null, date: null, category: null, url: URL, docId: "a.md" }]])), document: () => slow({ text: TEXT }) });
    const video = (await load())!;
    expect([video.title, video.slides[0]!.said]).toEqual(["Cranes", null]);
  });
});

test("a title that comes just as the wait ends is still there, and the document gets what is left", async () => {
  const waitMs = 20;
  let left = 0;
  const { load } = setup({
    waitMs,
    // All of the wait, by the clock: a timer may come before its time (1.04 ms on a GitHub runner), and then a little is left.
    slideVideos: async () => {
      for (const from = performance.now(); performance.now() - from < waitMs; ) await Bun.sleep(1);
      return new Map([[KEY, { title: "Cranes", author: null, date: null, category: null, url: URL, docId: "a.md" }]]);
    },
    document: async (_, __, timeoutMs) => ((left = timeoutMs), { text: TEXT }),
  });
  expect((await load())!.title).toBe("Cranes");
  expect(left).toBe(1);
});

describe("the row on a page", () => {
  const root = frames(`youtube/${ID}/9.jpg`, `youtube/${ID}/10.jpg`, "vimeo/77/5.jpg", "elsewhere/1.jpg");
  symlinkSync(join(root, "elsewhere"), join(root, "youtube", "bbbbbbbbbbb"));

  test("a page whose own address is a video with kept slides", async () => {
    expect(await pageSlides(`${URL}&t=4s`, "Text", root)).toEqual({ src: "youtube", id: ID, seconds: [9, 10] });
    expect(await pageSlides("https://vimeo.com/77/abcdef1234", "", root)).toEqual({ src: "vimeo", id: "77", seconds: [5] });
  });

  test("not another page, one without slides, or one that quotes a kept slide of it", async () => {
    for (const url of [undefined, "https://example.com/watch?v=aaaaaaaaaaa", "https://youtu.be/ccccccccccc", "https://youtu.be/bbbbbbbbbbb", "https://youtu.be/.."]) {
      expect(await pageSlides(url, "", root)).toBeNull();
    }
    expect(await pageSlides(URL, `![Slide](/api/frames/youtube/${ID}/9.jpg)`, root)).toEqual({ src: "youtube", id: ID, seconds: [9, 10], inText: true });
    expect(await pageSlides("https://vimeo.com/77", "![Slide](/api/vimeo/frames/77/5.jpg)", root)).toMatchObject({ inText: true });
    expect(await pageSlides(URL, "![Slide](/api/frames/youtube/ccccccccccc/9.jpg)", root)).not.toHaveProperty("inText");
    expect(await pageSlides(URL, `\`![Slide](/api/frames/youtube/${ID}/9.jpg)\``, root)).not.toHaveProperty("inText");
  });
});
