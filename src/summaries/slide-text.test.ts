/**
 * The text on kept slides, with a made-up reader. The real one runs only on a
 * Mac and is checked by hand with `scripts/read-slides.ts`.
 */
import { describe, expect, test } from "bun:test";
import { configure, reset as resetLogging, type LogRecord } from "@logtape/logtape";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { testTempDirSync } from "../test/temp-dir.ts";
import { VIMEO_FRAME_SOURCE, YOUTUBE_FRAME_SOURCE, keepReferencedFrames, removeKeptFrames } from "./frames.ts";
import { notifyFramesKept, onFramesKept, type FramesKept } from "./frames-kept.ts";
import {
  loadSlideText,
  readSlideText,
  slideLines,
  slidesWithoutText,
  startSlideTextReader,
  type ReadLine,
  type ReadPictures,
} from "./slide-text.ts";

const S = VIMEO_FRAME_SOURCE;
const tempRoot = () => testTempDirSync(join(tmpdir(), "slide-text-"));

function video(root: string, id: string, secs: number[], textFile?: string): string {
  const dir = join(root, "vimeo", id);
  mkdirSync(dir, { recursive: true });
  for (const sec of secs) writeFileSync(join(dir, `${sec}.jpg`), "x");
  if (textFile !== undefined) writeFileSync(join(dir, "text.json"), textFile);
  return dir;
}

const line = (t: string, c = 1): ReadLine => ({ t, c, b: [0.1, 0.2, 0.3, 0.04] });
const stored = (t: string) => [t, 100, 200, 300, 40];
/** A reader that finds the file's own name on every slide. */
const namesOnSlides: ReadPictures = async (paths) => paths.map((p) => [line(basename(p, ".jpg"))]);
const fileOf = (dir: string) => JSON.parse(readFileSync(join(dir, "text.json"), "utf8"));

async function until(ready: () => boolean): Promise<void> {
  const deadline = Date.now() + 4_000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error("waited too long");
    await Bun.sleep(1);
  }
}

async function withWarnings(run: (warnings: LogRecord[]) => Promise<void>): Promise<void> {
  const records: LogRecord[] = [];
  await configure({
    sinks: { capture: (r: LogRecord) => records.push(r) },
    loggers: [
      { category: ["muninn"], sinks: ["capture"], lowestLevel: "warning" },
      { category: ["logtape", "meta"], sinks: [], lowestLevel: "error" },
    ],
    reset: true,
  });
  try {
    await run(records);
  } finally {
    await resetLogging();
  }
}

describe("loadSlideText", () => {
  test("gives the lines by second", async () => {
    const root = tempRoot();
    video(root, "1", [], '{"v":1,"slides":{"190":[["The harbour crane",31,142,619,42]],"535":[]}}');
    expect([...(await loadSlideText(S, "1", root))]).toEqual([[190, [["The harbour crane", 31, 142, 619, 42]]], [535, []]]);
  });

  test.each([
    ["broken", '{"v":1,"slides":{"190":[['],
    ["no object", "null"],
    ["a later version", '{"v":2,"slides":{"190":[]}}'],
    ["no slides", '{"v":1}'],
    ["slides in a list", '{"v":1,"slides":[[]]}'],
    ["a key that is no slide", '{"v":1,"slides":{"190":[],"0190":[]}}'],
    ["lines of another shape", '{"v":1,"slides":{"190":[["crane",1,2,3]]}}'],
    ["a box that is no number", '{"v":1,"slides":{"190":[["crane",1,2,3,"4"]]}}'],
    ["lines that are no list", '{"v":1,"slides":{"190":"crane"}}'],
  ])("is empty for a file that is wrong: %s", async (_what, text) => {
    const root = tempRoot();
    video(root, "1", [], text);
    expect((await loadSlideText(S, "1", root)).size).toBe(0);
  });

  test("is empty without a file, without a folder and for an id that is none", async () => {
    const root = tempRoot();
    video(root, "1", [5]);
    writeFileSync(join(root, "text.json"), '{"v":1,"slides":{"5":[]}}');
    for (const id of ["1", "2", ".."]) expect((await loadSlideText(S, id, root)).size).toBe(0);
  });
});

describe("slideLines", () => {
  test("keeps lines the reader is sure enough of that have a letter or a digit", () => {
    const read = [line("sure"), line("half", 0.5), line("unsure", 0.49), line("—•"), line("7"), line("é")];
    expect(slideLines(read).map(([text]) => text)).toEqual(["sure", "half", "7", "é"]);
  });

  test("rounds the box to thousandths", () => {
    expect(slideLines([{ t: "a", c: 1, b: [0.0304, 0.1416, 0.6186, 0.04249] }])).toEqual([["a", 30, 142, 619, 42]]);
  });

  test("reads the word Al as AI, and no part of a word", () => {
    const read = ["Al agents", "with Al.", "GenAl", "Also Alé", "AI"].map((t) => line(t));
    expect(slideLines(read).map(([text]) => text)).toEqual(["AI agents", "with AI.", "GenAl", "Also Alé", "AI"]);
  });
});

describe("readSlideText", () => {
  test("reads only what is missing, keeps the rest and drops an entry whose slide is gone", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10, 20, 30], '{"v":1,"slides":{"20":[["kept",1,2,3,4]],"99":[["gone",1,2,3,4]]}}');
    writeFileSync(join(dir, "040.jpg"), "x");
    const asked: string[][] = [];
    const answer = await readSlideText(S, "1", (paths) => (asked.push(paths), namesOnSlides(paths)), root);
    expect(asked).toEqual([[join(dir, "10.jpg"), join(dir, "30.jpg")]]);
    expect(answer).toEqual({ stored: 2, unread: 0 });
    expect(fileOf(dir)).toEqual({ v: 1, slides: { "10": [stored("10")], "20": [["kept", 1, 2, 3, 4]], "30": [stored("30")] } });
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(await slidesWithoutText(S, "1", root)).toEqual([]);
  });

  test("a slide without text is stored as read, and is not read again", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10]);
    let calls = 0;
    const read: ReadPictures = async () => (calls++, [[line("--")]]);
    await readSlideText(S, "1", read, root);
    expect(fileOf(dir)).toEqual({ v: 1, slides: { "10": [] } });
    await readSlideText(S, "1", read, root);
    expect(calls).toBe(1);
  });

  test("a slide that could not be read costs only itself, and is still missing", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10, 20]);
    expect(await readSlideText(S, "1", async () => [null, [line("b")]], root)).toEqual({ stored: 1, unread: 1 });
    expect(fileOf(dir).slides).toEqual({ "20": [stored("b")] });
    expect((await slidesWithoutText(S, "1", root)).map((s) => s.sec)).toEqual([10]);
  });

  test("a folder deleted while it is read does not come back", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10]);
    const read: ReadPictures = async (paths) => {
      await removeKeptFrames(S, "1", root);
      return namesOnSlides(paths);
    };
    expect(await readSlideText(S, "1", read, root)).toEqual({ stored: 0, unread: 0 });
    expect(existsSync(dir)).toBe(false);
  });
});

describe("startSlideTextReader", () => {
  const keep = (root: string, id: string) => notifyFramesKept({ source: S, id, root });

  test("reads one video at a time, in order, and a video kept while it is read once more", async () => {
    const root = tempRoot();
    const dirs = ["1", "2"].map((id) => video(root, id, [10]));
    const starts: string[] = [];
    let atWork = 0;
    let most = 0;
    let release = () => {};
    const stop = startSlideTextReader(async (paths) => {
      starts.push(paths.map((p) => p.slice(root.length + "/vimeo/".length)).join());
      most = Math.max(most, ++atWork);
      if (starts.length === 1) await new Promise<void>((r) => (release = r));
      atWork--;
      return namesOnSlides(paths);
    });
    try {
      keep(root, "1");
      await until(() => starts.length === 1);
      keep(root, "2");
      keep(root, "2");
      writeFileSync(join(dirs[0]!, "20.jpg"), "x");
      keep(root, "1");
      expect(starts).toEqual(["1/10.jpg"]);
      release();
      await until(() => starts.length === 3 && Object.keys(fileOf(dirs[0]!).slides).length === 2);
      expect(starts).toEqual(["1/10.jpg", "2/10.jpg", "1/20.jpg"]);
      expect(most).toBe(1);
    } finally {
      stop();
    }
  });

  test("a failed reading gives one warning without the text, no file, and the next video is read", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10]);
    const next = video(root, "2", [10, 20]);
    await withWarnings(async (warnings) => {
      const stop = startSlideTextReader(async (paths) => {
        if (paths[0]!.startsWith(dir)) throw new Error("no reader");
        return [[line("The harbour crane")], null];
      });
      try {
        keep(root, "1");
        keep(root, "2");
        await until(() => warnings.length >= 2);
      } finally {
        stop();
      }
      expect(warnings.map((w) => w.properties)).toEqual([
        { source: "vimeo", id: "1", problem: "no reader" },
        { source: "vimeo", id: "2", problem: "1 slide(s) could not be read" },
      ]);
    });
    expect(readdirSync(dir)).toEqual(["10.jpg"]);
    expect(Object.keys(fileOf(next).slides)).toEqual(["10"]);
  });

  test("after its end nothing is read, and a reader that is killed is not reported", async () => {
    const root = tempRoot();
    video(root, "1", [10]);
    video(root, "2", [10]);
    await withWarnings(async (warnings) => {
      let calls = 0;
      let fail = () => {};
      const stop = startSlideTextReader(() => (calls++, new Promise((_, reject) => (fail = () => reject(new Error("killed"))))));
      keep(root, "1");
      await until(() => calls === 1);
      keep(root, "2");
      stop();
      keep(root, "2");
      fail();
      await Bun.sleep(20);
      expect(calls).toBe(1);
      expect(warnings).toEqual([]);
    });
  });
});

describe("what keepReferencedFrames tells", () => {
  const summaryOf = (secs: number[]) => secs.map((s) => `![Slide](/api/frames/vimeo/1/${s}.jpg)`).join(" ");

  async function keptEvents(secs: number[], listener?: () => void): Promise<{ kept: number[]; events: FramesKept[]; root: string }> {
    const root = tempRoot();
    const work = tempRoot();
    writeFileSync(join(work, "10.jpg"), "x");
    writeFileSync(join(work, "20.jpg"), "x");
    const frames = [10, 20].map((tSeconds) => ({ path: join(work, `${tSeconds}.jpg`), tSeconds }));
    const events: FramesKept[] = [];
    const offs = [...(listener ? [onFramesKept(listener)] : []), onFramesKept((e) => events.push(e))];
    try {
      return { kept: await keepReferencedFrames(summaryOf(secs), S, "1", frames, root), events, root };
    } finally {
      for (const off of offs) off();
    }
  }

  test("once for one slide or more", async () => {
    for (const secs of [[10], [10, 20]]) {
      const { events, root } = await keptEvents(secs);
      expect(events).toEqual([{ source: S, id: "1", root }]);
    }
  });

  test("nothing when no slide was kept", async () => {
    expect((await keptEvents([])).events).toEqual([]);
    expect((await keptEvents([777])).events).toEqual([]);
  });

  test("a listener that throws costs neither the slides nor the next listener", async () => {
    const { kept, events } = await keptEvents([10], () => {
      throw new Error("boom");
    });
    expect(kept).toEqual([10]);
    expect(events).toHaveLength(1);
  });

  test("the kept slides of a capture get their text", async () => {
    const stop = startSlideTextReader(namesOnSlides);
    try {
      const { root } = await keptEvents([10, 20]);
      await until(() => existsSync(join(root, "vimeo", "1", "text.json")));
      expect([...(await loadSlideText(S, "1", root)).keys()]).toEqual([10, 20]);
      expect((await loadSlideText(YOUTUBE_FRAME_SOURCE, "1", root)).size).toBe(0);
      rmSync(root, { recursive: true });
    } finally {
      stop();
    }
  });
});
