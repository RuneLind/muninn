/**
 * Taking the finished slide, with a made-up reader. The rule is tried on made-up
 * pictures, and the whole step on a clip that ffmpeg makes here. That a capture
 * uses it is in `summarizer.test.ts`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { configure, reset as resetLogging, type LogRecord } from "@logtape/logtape";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { ReadLine, ReadPictures } from "../summaries/slide-text.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { ffmpegGreyPicture, hasMoreText, laterSeconds, looksTheSame, slideWords, takeFinishedSlides, type TakeFinishedSlidesInput } from "./finished-slide.ts";
import { SCAN_SIGNATURE_BYTES } from "./scan.ts";

let warnings: LogRecord[] = [];
beforeAll(() =>
  configure({
    sinks: { capture: (r: LogRecord) => warnings.push(r) },
    loggers: [
      { category: ["muninn", "youtube"], sinks: ["capture"], lowestLevel: "warning" },
      { category: ["logtape", "meta"], sinks: [], lowestLevel: "error" },
    ],
    reset: true,
  }),
);
afterAll(() => resetLogging());
beforeEach(() => {
  warnings = [];
});

const line = (t: string, c = 1): ReadLine => ({ t, c, b: [0, 0, 1, 0.1] });
const words = (...texts: string[]) => slideWords(texts.map((t) => line(t)));

describe("laterSeconds", () => {
  test.each<[string, number[], number, number[][]]>([
    ["four looks, two seconds apart", [10], 100, [[12, 14, 16, 18]]],
    ["none once the next slide has begun", [10, 14, 30], 100, [[12], [16, 18, 20, 22], [32, 34, 36, 38]]],
    ["none in the last two seconds", [10], 16, [[12, 14]]],
    ["nor one second before the end", [10], 15, [[12]]],
    ["none at all", [10, 12], 13, [[], []]],
  ])("%s", (_, picked, duration, expected) => expect(laterSeconds(picked, duration)).toEqual(expected));
});

describe("slideWords", () => {
  test("counts letters and digits, on lines the reader is half sure of", () => {
    expect(slideWords([line("Größe: 4,5 m", 0.5), line("noise", 0.49)])).toEqual({ chars: 8, words: new Set(["größe"]) });
  });
  test("a word is three letters or digits in a row, in small letters", () => {
    expect([...words("GPT-4 on 660K tokens", "Tokens").words]).toEqual(["gpt", "660k", "tokens"]);
  });
});

describe("hasMoreText", () => {
  const abc = (n: number) => "x".repeat(n);
  test.each<[string, string[], string[], boolean]>([
    ["20 percent and 15 characters more", [abc(75)], [abc(75), abc(15)], true],
    ["15 more, but under 20 percent", [abc(76)], [abc(76), abc(15)], false],
    ["20 percent more, but only 14", [abc(70)], [abc(70), abc(14)], false],
    ["seven of ten words still there", ["aaa bbb ccc ddd eee fff ggg hhh iii jjj"], ["aaa bbb ccc ddd eee fff ggg", abc(40)], true],
    ["six of ten words still there", ["aaa bbb ccc ddd eee fff ggg hhh iii jjj"], ["aaa bbb ccc ddd eee fff", abc(40)], false],
    ["a first picture without a word", ["a 1"], ["a 1", abc(40)], false],
    ["an empty first picture", [], [abc(40)], false],
  ])("%s", (_, first, later, expected) => expect(hasMoreText(words(...first), words(...later))).toBe(expected));
});

describe("looksTheSame", () => {
  /** A grey picture, `ground` all over, with the first `rows` of its 18 rows in `top`. */
  const picture = (ground: number, rows = 0, top = 0) => new Uint8Array(SCAN_SIGNATURE_BYTES).fill(ground).fill(top, 0, rows * 32);
  const bright = (n: number, light: number) => picture(0).fill(light, 0, n);
  /** `picture(100)` with the first `n` of its 48 blocks changed, each 4 points wide and 3 high. */
  const changed = (n: number) => picture(100).map((point, i) => (Math.floor(i / 96) * 8 + Math.floor((i % 32) / 4) < n ? 200 : point));
  test.each<[string, Uint8Array, Uint8Array, boolean]>([
    ["nothing changed", picture(100), picture(100), true],
    ["just under six tenths of it changed", picture(100), changed(28), true],
    ["just over six tenths of it changed", picture(100), changed(29), false],
    ["all of it a little darker", picture(100), picture(90), true],
    ["a fade", picture(100), picture(89), false],
    ["text that fades while its dark ground gets lighter", picture(10, 1, 250), picture(14, 1, 200), false],
    ["the 28 brightest points hold, the next is gone", bright(29, 250), bright(28, 226), true],
    ["one of the 28 brightest is gone", bright(28, 250), bright(27, 226), false],
    ["a dark ground with its text", picture(0, 1, 250), picture(0, 2, 250), true],
  ])("%s", (_, first, later, expected) => expect(looksTheSame(first, later)).toBe(expected));
});

/**
 * Runs the step on slides whose pictures are files with a number in them: the
 * second they were taken. `on` says what stands on each.
 */
function talk(picked: number[], on: Record<number, string | null>, change: Partial<TakeFinishedSlidesInput> = {}) {
  const root = testTempDirSync(join(tmpdir(), "finished-slide-"));
  const frameDir = join(root, "frames");
  const scratchDir = join(root, "later");
  mkdirSync(frameDir);
  const frames = picked.map((sec) => {
    writeFileSync(join(frameDir, `${sec}.jpg`), String(sec));
    return { path: join(frameDir, `${sec}.jpg`), tSeconds: sec, note: `chart: slide ${sec}` };
  });
  const read: ReadPictures = async (paths) =>
    paths.map((path) => {
      const text = on[Number(readFileSync(path, "utf8"))];
      return text === null ? null : [line(text ?? "nothing new here")];
    });
  const run = () =>
    takeFinishedSlides({
      file: "talk.mp4",
      durationSec: 1000,
      frames: frames.toReversed(),
      height: 720,
      read,
      scratchDir,
      grabFrame: async (_file, sec, out) => writeFileSync(out, String(sec)),
      greyPicture: async () => new Uint8Array(SCAN_SIGNATURE_BYTES).fill(100),
      ...change,
    });
  /** The folder the model reads, each file with the second of the picture in it. */
  const folder = () => Object.fromEntries(readdirSync(frameDir).map((name) => [name, readFileSync(join(frameDir, name), "utf8")]));
  return { run, folder, frameDir, scratchDir, frames };
}

const START = "Tokens for each model";
const HALF = `${START} 660K and 2.3M`;
const WHOLE = `${START} 660K and 2.3M, 71% of them read`;

describe("takeFinishedSlides", () => {
  test("a slide that gets more text is taken with the most of it, with its own second and its old note", async () => {
    const { run, folder, frameDir } = talk([410, 600], { 410: START, 412: START, 414: `${HALF} more text`, 416: `${WHOLE} here`, 418: `${WHOLE} here` });
    expect(await run()).toEqual({
      frames: [
        { path: join(frameDir, "416.jpg"), tSeconds: 416, note: "chart: slide 410" },
        { path: join(frameDir, "600.jpg"), tSeconds: 600, note: "chart: slide 600" },
      ],
      report: "2 checked, 410>416",
    });
    expect(folder()).toEqual({ "416.jpg": "416", "600.jpg": "600" });
    expect(warnings).toEqual([]);
  });

  test("when the fullest does not look like the same slide, the next one is taken", async () => {
    const grey = async (path: string) => new Uint8Array(SCAN_SIGNATURE_BYTES).fill(basename(path) === "416.jpg" ? 200 : 100);
    const { run, folder } = talk([410], { 410: START, 414: `${HALF} more text`, 416: `${WHOLE} here` }, { greyPicture: grey });
    expect((await run()).report).toBe("1 checked, 410>414");
    expect(folder()).toEqual({ "414.jpg": "414" });
  });

  test("a picture that cannot be taken or read is passed over", async () => {
    const { run } = talk([410], { 410: START, 412: `${WHOLE} here`, 414: null, 416: `${WHOLE} here and more` }, {
      grabFrame: async (_file, sec, out) => {
        if (sec === 416) throw new Error("no such frame");
        writeFileSync(out, String(sec));
      },
    });
    expect((await run()).report).toBe("1 checked, 410>412");
    const unread = talk([410], { 410: null, 416: WHOLE });
    expect((await unread.run()).report).toBe("0 checked");
    expect(warnings).toEqual([]);
  });

  test("with no later picture to look at the reader is not started", async () => {
    const read: ReadPictures = () => Promise.reject(new Error("started"));
    const { run, folder } = talk([999], {}, { read });
    expect((await run()).report).toBe("0 checked");
    expect(folder()).toEqual({ "999.jpg": "999" });
  });

  test.each<[string, Partial<TakeFinishedSlidesInput>]>([
    ["reader failed", { read: () => Promise.reject(new Error("broken")) }],
    ["reader late", { timeoutMs: 300, read: (_paths, ms) => Bun.sleep(ms! + 5).then(() => Promise.reject(new Error("timed out"))) }],
    ["pictures late", { timeoutMs: 300, grabFrame: (_file, _sec, _out, _height, ms) => Bun.sleep(ms! + 5) }],
  ])("%s: every slide stays, with one warning that does not quote them", async (report, change) => {
    const { run, folder, frames } = talk([410, 600], { 410: START, 416: `${WHOLE} here`, 600: START, 604: `${WHOLE} here` }, change);
    expect(await run()).toEqual({ frames, report });
    expect(folder()).toEqual({ "410.jpg": "410", "600.jpg": "600" });
    expect(warnings).toHaveLength(1);
    expect(JSON.stringify(warnings[0]!.properties)).not.toContain("Tokens");
  });

  test("a slide that cannot be compared stays, and the others move", async () => {
    const on = Object.fromEntries([100, 200, 300].flatMap((sec) => [[sec, START], [sec + 4, `${WHOLE} here`]]));
    const greyPicture = async (path: string) => {
      if (basename(path) === "204.jpg") throw new Error("broken");
      return new Uint8Array(SCAN_SIGNATURE_BYTES).fill(100);
    };
    const { run, folder } = talk([100, 200, 300], on, { greyPicture });
    expect((await run()).report).toBe("3 checked, 100>104, 300>304, comparison failed");
    expect(folder()).toEqual({ "104.jpg": "104", "200.jpg": "200", "304.jpg": "304" });
    expect(warnings).toHaveLength(1);
  });

  test("when the time is up during the comparison, what is decided stands and the rest stays", async () => {
    const on = Object.fromEntries([100, 200, 300].flatMap((sec) => [[sec, START], [sec + 4, `${WHOLE} here`]]));
    const compared: string[] = [];
    const greyPicture = async (path: string, _out: string, ms: number) => {
      compared.push(basename(path));
      if (basename(path) === "200.jpg") await Bun.sleep(ms + 5);
      return new Uint8Array(SCAN_SIGNATURE_BYTES).fill(100);
    };
    const { run, folder } = talk([100, 200, 300], on, { greyPicture, timeoutMs: 200 });
    expect((await run()).report).toBe("3 checked, 100>104, comparison late");
    expect(compared).toEqual(["100.jpg", "104.jpg", "200.jpg"]);
    expect(folder()).toEqual({ "104.jpg": "104", "200.jpg": "200", "300.jpg": "300" });
    expect(warnings).toHaveLength(1);
  });

  test("each step is given only the time that is left", async () => {
    const given: number[] = [];
    const late = async <T>(ms: number, answer: T): Promise<T> => {
      given.push(ms);
      await Bun.sleep(20);
      return answer;
    };
    const { run } = talk([100, 200], { 100: START, 104: `${WHOLE} here` }, {
      timeoutMs: 5000,
      grabFrame: (_file, sec, out, _height, ms) => late(ms!, writeFileSync(out, String(sec))),
      read: (paths, ms) => late(ms!, paths.map((path) => [line(basename(path) === "104.jpg" ? `${WHOLE} here` : START)])),
      greyPicture: (_path, _out, ms) => late(ms, new Uint8Array(SCAN_SIGNATURE_BYTES).fill(100)),
    });
    expect((await run()).report).toBe("2 checked, 100>104");
    // Four pictures at once and then four more, the reading, and two to compare.
    expect(given).toHaveLength(11);
    const turns = [given.slice(0, 4), given.slice(4, 8), ...given.slice(8).map((ms) => [ms])];
    expect(Math.max(...turns[0]!)).toBeWithin(4000, 5001);
    // Whatever begins has waited for something in the turn before it.
    for (let i = 1; i < turns.length; i++) expect(Math.max(...turns[i]!)).toBeLessThan(Math.max(...turns[i - 1]!) - 10);
  });

  test("no more pictures are taken once the time is up", async () => {
    let taken = 0;
    const { run } = talk([100, 200, 300], {}, { timeoutMs: 300, grabFrame: (_file, _sec, _out, _height, ms) => (taken++, Bun.sleep(ms! + 5)) });
    expect((await run()).report).toBe("pictures late");
    expect(taken).toBe(4);
  });

  test("a slide that cannot change place stays, and the ones around it move", async () => {
    const on = Object.fromEntries([100, 200, 300].flatMap((sec) => [[sec, START], [sec + 4, `${WHOLE} here`]]));
    const { run, folder, scratchDir } = talk([100, 200, 300], on, {
      // The last step before the pictures are moved.
      greyPicture: async (path) => {
        if (basename(path) === "304.jpg") rmSync(join(scratchDir, "204.jpg"));
        return new Uint8Array(SCAN_SIGNATURE_BYTES).fill(100);
      },
    });
    const { frames, report } = await run();
    expect(report).toBe("3 checked, 100>104, 300>304");
    expect(frames.map((f) => f.tSeconds)).toEqual([104, 200, 304]);
    expect(folder()).toEqual({ "104.jpg": "104", "200.jpg": "200", "304.jpg": "304" });
    expect(warnings).toHaveLength(1);
  });

  test("the early picture that cannot be taken away stays alone", async () => {
    const { run, folder, frameDir } = talk([100], { 100: START, 104: `${WHOLE} here` }, {
      greyPicture: async (path) => {
        // A folder in its place: `unlink` refuses it.
        if (basename(path) === "104.jpg") {
          rmSync(join(frameDir, "100.jpg"));
          mkdirSync(join(frameDir, "100.jpg"));
        }
        return new Uint8Array(SCAN_SIGNATURE_BYTES).fill(100);
      },
    });
    expect((await run()).report).toBe("1 checked");
    expect(existsSync(join(frameDir, "104.jpg"))).toBe(false);
    expect(readdirSync(frameDir)).toEqual(["100.jpg"]);
    expect(folder).toThrow("EISDIR");
  });

  test.skipIf(!Bun.which("ffmpeg"))("on a real clip, with ffmpeg's own pictures", async () => {
    const root = testTempDirSync(join(tmpdir(), "finished-clip-"));
    const file = join(root, "clip.mp4");
    // A white page whose third line comes after 5 seconds, and which goes black after 7.
    const box = (y: number, from: number) => `drawbox=x=20:y=${y}:w=200:h=12:color=black:t=fill:enable='gte(t,${from})'`;
    const page = [box(20, 0), box(50, 0), box(80, 5), "drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='gte(t,7)'"].join(",");
    const made = Bun.spawnSync(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=white:s=320x180:r=5:d=12", "-vf", page, "-pix_fmt", "yuv420p", file]);
    expect(made.stderr.toString()).toBe("");
    const frameDir = join(root, "frames");
    mkdirSync(frameDir);
    const first = join(frameDir, "0.jpg");
    expect(Bun.spawnSync(["ffmpeg", "-v", "error", "-i", file, "-frames:v", "1", first]).exitCode).toBe(0);
    // This reader finds more text the later the picture: only the look of it says that the black ones are no slide.
    const read: ReadPictures = async (paths) =>
      paths.map((path) => [line(`${START} ${"more ".repeat(5 * Number(basename(path, ".jpg")))}`)]);
    const { frames, report } = await takeFinishedSlides({
      file, durationSec: 12, frames: [{ path: first, tSeconds: 0 }], height: 180, read, scratchDir: join(root, "later"),
    });
    expect(report).toBe("1 checked, 0>6");
    expect(frames).toEqual([{ path: join(frameDir, "6.jpg"), tSeconds: 6 }]);
    expect(readdirSync(frameDir)).toEqual(["6.jpg"]);
    const grey = await ffmpegGreyPicture(frames[0]!.path, join(root, "grey"), 10_000);
    expect(grey).toHaveLength(SCAN_SIGNATURE_BYTES);
    // The third line is on it: row 8 of 18, inside the box.
    expect(grey[8 * 32 + 10]).toBeLessThan(120);
  });
});
