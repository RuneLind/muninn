/**
 * The text on kept slides, with a made-up reader, and `sh` in place of the
 * Mac's own. That one is checked by hand with `scripts/read-slides.ts`.
 */
import { describe, expect, test } from "bun:test";
import { configure, reset as resetLogging, type LogRecord } from "@logtape/logtape";
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { testTempDirSync } from "../test/temp-dir.ts";
import { VIMEO_FRAME_SOURCE, YOUTUBE_FRAME_SOURCE, keepReferencedFrames, removeKeptFrames } from "./frames.ts";
import { notifyFramesKept, onFramesKept, type FramesKept } from "./frames-kept.ts";
import {
  loadSlideText,
  readSlideText,
  readWithProgram,
  replaceJson,
  slideLines,
  slideTextReader,
  slidesWithoutText,
  startSlideTextReader,
  storeSlideText,
  type ReadLine,
  type ReadPictures,
  type SlideLine,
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

/** A `text.json` with a good entry for slide 5 and this one. */
const entries = (entry: string) => `{"v":1,"slides":{"5":{"bytes":1,"lines":[]},${entry}}}`;
const line = (t: string, c = 1): ReadLine => ({ t, c, b: [0.1, 0.2, 0.3, 0.04] });
const stored = (t: string): SlideLine => [t, 100, 200, 300, 40];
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

/** The warnings of this folder only: another test file's timer can fire meanwhile. */
async function withWarnings(run: (warnings: LogRecord[]) => Promise<void>): Promise<void> {
  const records: LogRecord[] = [];
  await configure({
    sinks: { capture: (r: LogRecord) => records.push(r) },
    loggers: [
      { category: ["muninn", "summaries"], sinks: ["capture"], lowestLevel: "warning" },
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

describe("replaceJson", () => {
  test("two writes at once: each says it wrote, and one of them stands whole", async () => {
    const file = join(tempRoot(), "x.json");
    const values = ["a", "b"].map((letter) => letter.repeat(200_000));
    for (let round = 0; round < 20; round++) {
      expect(await Promise.all(values.map((value) => replaceJson(file, value)))).toEqual([true, true]);
      expect(values).toContain(JSON.parse(readFileSync(file, "utf8")));
    }
    expect(readdirSync(dirname(file))).toEqual(["x.json"]);
  });
});

describe("loadSlideText", () => {
  test("gives the lines by second", async () => {
    const root = tempRoot();
    video(root, "1", [190, 535], '{"v":1,"slides":{"190":{"bytes":1,"lines":[["The harbour crane",31,142,619,42]]},"535":{"bytes":1,"lines":[]}}}');
    expect([...(await loadSlideText(S, "1", root))]).toEqual([[190, [["The harbour crane", 31, 142, 619, 42]]], [535, []]]);
  });

  test("gives nothing for a slide that is gone or is another picture", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10, 20, 30]);
    await readSlideText(S, "1", namesOnSlides, root);
    rmSync(join(dir, "10.jpg"));
    writeFileSync(join(dir, "20.jpg"), "another picture");
    expect([...(await loadSlideText(S, "1", root)).keys()]).toEqual([30]);
  });

  test("counts for the same pictures in a copy of the folder", async () => {
    const root = tempRoot();
    video(root, "1", [10]);
    await readSlideText(S, "1", namesOnSlides, root);
    const copy = join(tempRoot(), "copy");
    cpSync(root, copy, { recursive: true });
    utimesSync(join(copy, "vimeo", "1", "10.jpg"), 1, 1);
    expect([...(await loadSlideText(S, "1", copy))]).toEqual([[10, [stored("10")]]]);
  });

  test.each([
    ["broken", '{"v":1,"slides":{"5":{'],
    ["no object", "null"],
    ["a later version", '{"v":2,"slides":{"5":{"bytes":1,"lines":[]}}}'],
    ["no slides", '{"v":1}'],
    ["slides in a list", '{"v":1,"slides":[{"bytes":1,"lines":[]}]}'],
    ["a key that is no slide", entries('"0190":{"bytes":1,"lines":[]}')],
    ["an entry that is null", entries('"190":null')],
    ["a size that is no number", entries('"190":{"bytes":"1","lines":[]}')],
    ["lines of another shape", entries('"190":{"bytes":1,"lines":[["crane",1,2,3]]}')],
    ["a box that is no number", entries('"190":{"bytes":1,"lines":[["crane",1,2,3,"4"]]}')],
    ["a box without an end", entries('"190":{"bytes":1,"lines":[["crane",1,2,3,1e999]]}')],
    ["text that is no string", entries('"190":{"bytes":1,"lines":[[7,1,2,3,4]]}')],
    ["lines that are no list", entries('"190":{"bytes":1,"lines":"crane"}')],
  ])("is empty for a file that is wrong: %s", async (_what, text) => {
    const root = tempRoot();
    video(root, "1", [0, 5, 190], text);
    const failed: unknown[] = [];
    expect((await loadSlideText(S, "1", root, (err) => failed.push(err))).size).toBe(0);
    expect(failed).toEqual([expect.any(SyntaxError)]);
    // Its slides count as not read, so the reader makes the file anew.
    expect((await slidesWithoutText(S, "1", root)).map((s) => s.sec)).toEqual([0, 5, 190]);
  });

  test("a slide that cannot be looked at is told of, and the others keep their text", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [5], entries('"190":{"bytes":1,"lines":[]}'));
    symlinkSync("190.jpg", join(dir, "190.jpg")); // a link to itself
    const failed: unknown[] = [];
    expect([...(await loadSlideText(S, "1", root, (err) => failed.push(err))).keys()]).toEqual([5]);
    expect(failed).toEqual([expect.objectContaining({ code: "ELOOP" })]);
  });

  test("is empty without a file, without a folder and for an id that is none", async () => {
    const root = tempRoot();
    video(root, "1", [5]);
    writeFileSync(join(root, "text.json"), entries('"190":{"bytes":1,"lines":[]}'));
    for (const id of ["1", "2", ".."]) expect((await loadSlideText(S, id, root)).size).toBe(0);
    // What is not there has not failed.
    const failed: unknown[] = [];
    for (const id of ["1", "2"]) await loadSlideText(S, id, root, (err) => failed.push(err));
    expect(failed).toEqual([]);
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

  test("holds the box inside the picture", () => {
    const over = (b: ReadLine["b"]) => slideLines([{ t: "a", c: 1, b }])[0]!.slice(1);
    expect(over([-0.04, -0.04, 1.08, 1.08])).toEqual([0, 0, 1000, 1000]);
    expect(over([-0.04, 0.9, 0.5, 0.141])).toEqual([0, 900, 460, 100]);
  });

  test.each([
    ["Al agents, with Al.", "AI agents, with AI."],
    ["OpenAl xAl GenAl", "OpenAI xAI GenAI"],
    ["Als and GenAls", "AIs and GenAIs"],
    ["Ul, Cl/CD", "UI, CI/CD"],
  ])("reads a small l as the capital I it is: %s", (read, kept) => {
    expect(slideLines([line(read)])).toEqual([stored(kept)]);
  });

  test("leaves every other small l", () => {
    const words = "Also Alan Alé AlOps Alsace EAl 3Al Al2 AI Ull GUl Uls Clé MCl 2Cl Cl2 Il El Kl final";
    expect(slideLines([line(words)])).toEqual([stored(words)]);
  });
});

describe("readSlideText", () => {
  test("reads only what is missing, keeps the rest and drops an entry whose slide is gone", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10, 20, 30], '{"v":1,"slides":{"20":{"bytes":1,"lines":[["kept",1,2,3,4]]},"99":{"bytes":1,"lines":[["gone",1,2,3,4]]}}}');
    writeFileSync(join(dir, "040.jpg"), "x");
    const asked: string[][] = [];
    const answer = await readSlideText(S, "1", (paths) => (asked.push(paths), namesOnSlides(paths)), root);
    expect(asked).toEqual([[join(dir, "10.jpg"), join(dir, "30.jpg")]]);
    expect(answer).toEqual({ stored: 2, unread: 0 });
    expect(fileOf(dir)).toEqual({
      v: 1,
      slides: {
        "10": { bytes: 1, lines: [stored("10")] },
        "20": { bytes: 1, lines: [["kept", 1, 2, 3, 4]] },
        "30": { bytes: 1, lines: [stored("30")] },
      },
    });
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(await slidesWithoutText(S, "1", root)).toEqual([]);
  });

  test("a slide without text is stored as read, and is not read again", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10]);
    let calls = 0;
    const read: ReadPictures = async () => (calls++, [[line("--")]]);
    await readSlideText(S, "1", read, root);
    expect(fileOf(dir)).toEqual({ v: 1, slides: { "10": { bytes: 1, lines: [] } } });
    await readSlideText(S, "1", read, root);
    expect(calls).toBe(1);
  });

  test("a slide that could not be read costs only itself, and is still missing", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10, 20]);
    expect(await readSlideText(S, "1", async () => [null, [line("b")]], root)).toEqual({ stored: 1, unread: 1 });
    expect(fileOf(dir).slides).toEqual({ "20": { bytes: 1, lines: [stored("b")] } });
    expect((await slidesWithoutText(S, "1", root)).map((s) => s.sec)).toEqual([10]);
  });

  test("no file is written when no slide could be read", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10]);
    expect(await readSlideText(S, "1", async () => [null], root)).toEqual({ stored: 0, unread: 1 });
    expect(readdirSync(dir)).toEqual(["10.jpg"]);
  });

  test("the file is replaced whole, never written into", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10], "before");
    // A second name for the old file: writing into it would change this one too.
    linkSync(join(dir, "text.json"), join(root, "old"));
    await readSlideText(S, "1", namesOnSlides, root);
    expect(readFileSync(join(root, "old"), "utf8")).toBe("before");
    expect(Object.keys(fileOf(dir).slides)).toEqual(["10"]);
  });

  /** One answer; `act` runs when it is taken, after everything on disk was looked at. */
  const answerAfter = (act: () => void): ReadLine[][] =>
    Object.defineProperty([], 0, { get: () => (act(), [line("late")]) });

  test("a write that fails is an error, and leaves no temporary file", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10]);
    const answers = answerAfter(() => mkdirSync(join(dir, "text.json", "in the way"), { recursive: true }));
    await expect(storeSlideText(S, "1", await slidesWithoutText(S, "1", root), answers, root)).rejects.toThrow();
    expect(readdirSync(dir).sort()).toEqual(["10.jpg", "text.json"]);
  });

  test("a folder deleted just before the write does not come back", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10]);
    const answers = answerAfter(() => rmSync(dir, { recursive: true }));
    expect(await storeSlideText(S, "1", await slidesWithoutText(S, "1", root), answers, root)).toEqual({ stored: 0, unread: 0 });
    expect(existsSync(dir)).toBe(false);
  });

  test("a slide whose picture is gone is not read, and an id that is none has no slides", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10]);
    symlinkSync("gone", join(dir, "20.jpg"));
    expect((await slidesWithoutText(S, "1", root)).map((s) => s.sec)).toEqual([10]);
    expect(await slidesWithoutText(S, "..", root)).toEqual([]);
  });

  test("another picture kept at the same second is read anew", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10]);
    await readSlideText(S, "1", async () => [[line("old")]], root);
    writeFileSync(join(dir, "10.jpg"), "another picture");
    expect((await loadSlideText(S, "1", root)).has(10)).toBe(false);
    await readSlideText(S, "1", async () => [[line("new")]], root);
    expect((await loadSlideText(S, "1", root)).get(10)).toEqual([stored("new")]);
  });

  test("a video deleted and kept anew while it is read does not get the old text", async () => {
    const root = tempRoot();
    video(root, "1", [10]);
    const read: ReadPictures = async () => {
      await removeKeptFrames(S, "1", root);
      const work = tempRoot();
      writeFileSync(join(work, "10.jpg"), "another picture");
      await keepReferencedFrames("![Slide](/api/frames/vimeo/1/10.jpg)", S, "1", [{ path: join(work, "10.jpg"), tSeconds: 10 }], root);
      return [[line("old")]];
    };
    await readSlideText(S, "1", read, root);
    expect((await loadSlideText(S, "1", root)).has(10)).toBe(false);
    await readSlideText(S, "1", async () => [[line("new")]], root);
    expect((await loadSlideText(S, "1", root)).get(10)).toEqual([stored("new")]);
  });

  test("a late answer does not replace the text of the picture that is there now", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10]);
    const read: ReadPictures = async () => {
      writeFileSync(join(dir, "10.jpg"), "another picture");
      await readSlideText(S, "1", async () => [[line("new")]], root);
      return [[line("old")]];
    };
    // Neither: the slide has text.
    expect(await readSlideText(S, "1", read, root)).toEqual({ stored: 0, unread: 0 });
    expect((await loadSlideText(S, "1", root)).get(10)).toEqual([stored("new")]);
  });

  test("a slide deleted while it is read is in neither number, and gets no entry", async () => {
    for (const answer of [null, [line("a")]]) {
      const root = tempRoot();
      const dir = video(root, "1", [10, 20]);
      const read: ReadPictures = async () => {
        rmSync(join(dir, "10.jpg"));
        return [answer, [line("b")]];
      };
      expect(await readSlideText(S, "1", read, root)).toEqual({ stored: 1, unread: 0 });
      expect(Object.keys(fileOf(dir).slides)).toEqual(["20"]);
    }
  });

  test("a slide replaced while it is read counts as unread, and gets no entry", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10, 20]);
    const read: ReadPictures = async (paths) => {
      writeFileSync(join(dir, "10.jpg"), "another picture");
      return namesOnSlides(paths);
    };
    expect(await readSlideText(S, "1", read, root)).toEqual({ stored: 1, unread: 1 });
    expect(Object.keys(fileOf(dir).slides)).toEqual(["20"]);
  });

  test("a slide that cannot be looked at is an error, not a slide that is gone", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10]);
    symlinkSync("20.jpg", join(dir, "20.jpg")); // a link to itself
    await expect(slidesWithoutText(S, "1", root)).rejects.toThrow("ELOOP");
  });

  test("nothing is written when it cannot be seen whether a known entry still counts", async () => {
    const root = tempRoot();
    const before = '{"v":1,"slides":{"20":{"bytes":1,"lines":[]},"30":{"bytes":1,"lines":[["kept",1,2,3,4]]}}}';
    const dir = video(root, "1", [10, 20, 30], before);
    const read: ReadPictures = async (paths) => {
      rmSync(join(dir, "20.jpg"));
      symlinkSync("20.jpg", join(dir, "20.jpg"));
      return namesOnSlides(paths);
    };
    await expect(readSlideText(S, "1", read, root)).rejects.toThrow("ELOOP");
    expect(readFileSync(join(dir, "text.json"), "utf8")).toBe(before);
    expect(await loadSlideText(S, "1", root)).toEqual(new Map([[30, [["kept", 1, 2, 3, 4]]]]));
  });

  test("nothing is written when a slide that was read cannot be looked at any more", async () => {
    const root = tempRoot();
    const dir = video(root, "1", [10, 20]);
    const read: ReadPictures = async (paths) => {
      rmSync(join(dir, "10.jpg"));
      symlinkSync("10.jpg", join(dir, "10.jpg")); // a link to itself
      return namesOnSlides(paths);
    };
    await expect(readSlideText(S, "1", read, root)).rejects.toThrow("ELOOP");
    expect(existsSync(join(dir, "text.json"))).toBe(false);
  });

  // Root reads whatever the permissions say.
  test.skipIf(process.getuid?.() === 0)("nothing is written over a file that cannot be read", async () => {
    const root = tempRoot();
    const before = '{"v":1,"slides":{"20":{"bytes":1,"lines":[]}}}';
    const file = join(video(root, "1", [10, 20], before), "text.json");
    const read: ReadPictures = async (paths) => (chmodSync(file, 0), namesOnSlides(paths));
    await expect(readSlideText(S, "1", read, root)).rejects.toThrow("EACCES");
    await expect(slidesWithoutText(S, "1", root)).rejects.toThrow("EACCES");
    expect((await loadSlideText(S, "1", root)).size).toBe(0);
    chmodSync(file, 0o600);
    expect(readFileSync(file, "utf8")).toBe(before);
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

describe("readWithProgram", () => {
  /** `sh` plays the Mac's reader; the paths are its `$1`, `$2` … */
  const sh = (script: string, paths: string[], timeoutMs = 4_000) => readWithProgram(["sh", "-c", script, "sh"], paths, timeoutMs);

  test("gives one answer for each path, in order", async () => {
    const script = `printf '[{"t":"%s","c":1,"b":[0.1,0.2,0.3,0.04]}]\\nnull\\n' "$2"`;
    expect(await sh(script, ["/a b/1.jpg", "/a b/2.jpg"])).toEqual([[line("/a b/2.jpg")], null]);
  });

  test.each([
    ["ends with an error", "echo '[]'; echo '[]'; echo broken >&2; exit 3", "the reader ended with code 3: broken"],
    ["answers too few", "echo '[]'", "the reader answered 1 of 2 slides"],
    ["answers too many", "echo '[]'; echo '[]'; echo '[]'", "the reader answered 3 of 2 slides"],
    ["answers no JSON", "echo '[]'; echo 'The harbour crane'", "the reader's answer is not JSON"],
  ])("fails when it %s, and does not quote the slides", async (_what, script, problem) => {
    expect(await sh(script, ["1", "2"]).catch((err: Error) => err.message)).toBe(problem);
  });

  test("ends one that takes too long, and leaves the report to the caller", async () => {
    await withWarnings(async (warnings) => {
      await expect(sh("exec sleep 60", ["1"], 50)).rejects.toThrow("timed out after 50ms");
      expect(warnings).toEqual([]);
    });
  });

  test("runs it in a process group of its own, which the shutdown can kill", async () => {
    const [[group, pid]] = (await sh('echo "[$(ps -o pgid= -p $$),$$]"', ["1"])) as unknown as [[number, number]];
    expect(group).toBe(pid);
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

  test("a capture can use the reader that is started, with a time limit of its own", async () => {
    expect(slideTextReader()).toBeNull();
    const limits: (number | undefined)[] = [];
    const reader: ReadPictures = async (paths, timeoutMs) => (limits.push(timeoutMs), namesOnSlides(paths));
    const stopFirst = startSlideTextReader(reader);
    const first = slideTextReader()!;
    expect(await first(["/x/7.jpg"], 1234)).toEqual([[line("7")]]);
    const stopSecond = startSlideTextReader(reader);
    const second = slideTextReader()!;
    stopFirst();
    expect(slideTextReader()).toBe(second);
    await expect(first(["/x/7.jpg"], 1234)).rejects.toThrow("stopped");
    stopSecond();
    expect(slideTextReader()).toBeNull();
    expect(limits).toEqual([1234]);
  });

  test("a video whose slides are being listed when the end comes is not read", async () => {
    const root = tempRoot();
    video(root, "1", [10]);
    await withWarnings(async (warnings) => {
      let calls = 0;
      const stop = startSlideTextReader(async (paths) => (calls++, namesOnSlides(paths)));
      keep(root, "1");
      await Promise.resolve(); // the queue has started on the video
      stop();
      await Bun.sleep(50);
      expect(calls).toBe(0);
      expect(warnings).toEqual([]);
    });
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
      let heard = false;
      notifyFramesKept({ source: S, root, get id() { return (heard = true), "2"; } });
      fail();
      await Bun.sleep(20);
      expect({ calls, heard }).toEqual({ calls: 1, heard: false });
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
