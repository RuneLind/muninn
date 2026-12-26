/** `scripts/read-slides.ts` over a made-up frames folder, with a made-up reader. */
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { VIMEO_FRAME_SOURCE, YOUTUBE_FRAME_SOURCE } from "../src/summaries/frames.ts";
import { loadSlideText, type ReadLine, type ReadPictures } from "../src/summaries/slide-text.ts";
import { testTempDirSync } from "../src/test/temp-dir.ts";
import { readSlides } from "./read-slides.ts";

const YT_ID = "aaaaaaaaaaa";

/** A frames folder with this many slides per video, `<source>/<id>`. */
function frames(videos: Record<string, number>): string {
  const root = testTempDirSync(join(tmpdir(), "read-slides-"));
  for (const [video, slides] of Object.entries(videos)) {
    mkdirSync(join(root, video), { recursive: true });
    for (let sec = 1; sec <= slides; sec++) writeFileSync(join(root, video, `${sec}.jpg`), "x");
  }
  return root;
}

/** What the reader finds on a slide: its video and its second. */
const lineOn = (path: string): ReadLine[] => [{ t: `${videoOf(path)} at ${basename(path, ".jpg")}`, c: 1, b: [0, 0, 1, 1] }];
const videoOf = (path: string) => basename(dirname(path));

/** Run it; `starts` holds the videos each start of the reader got, and how many slides. */
async function run(
  root: string,
  { fails = () => false, answers = (paths) => paths.map(lineOn), processes = 1, dryRun = false }: {
    fails?: (paths: string[]) => boolean;
    answers?: (paths: string[]) => (ReadLine[] | null)[];
    processes?: number;
    dryRun?: boolean;
  } = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const starts: string[] = [];
  const reader: ReadPictures = async (paths) => {
    starts.push(`${[...new Set(paths.map(videoOf))].sort().join("+")}: ${paths.length}`);
    if (fails(paths)) throw new Error("the reader ended");
    return answers(paths);
  };
  const code = await readSlides({ root, processes, dryRun }, reader, { log: (l) => out.push(l), error: (l) => err.push(l) });
  return { code, out, err, starts };
}

const slidesWithText = async (root: string, id: string) =>
  (await loadSlideText(id === YT_ID ? YOUTUBE_FRAME_SOURCE : VIMEO_FRAME_SOURCE, id, root)).size;

describe("a whole run", () => {
  test("reads whole videos, about 40 slides a start, and finds nothing the next time", async () => {
    const root = frames({ "vimeo/1": 20, "vimeo/2": 20, "vimeo/3": 20, [`youtube/${YT_ID}`]: 50 });
    const { code, err, out, starts } = await run(root);
    // The folders come in no fixed order.
    expect(starts.map((s) => s.split(": ")[1])).toEqual(["40", "20", "50"]);
    expect({ code, err, last: out.at(-1) }).toEqual({ code: 0, err: [], last: "Read 110 slides, could not read 0" });
    expect(await run(root)).toEqual({ code: 0, err: [], starts: [], out: ["Found 0 slides without text, from 0 videos"] });
  });

  test("gives every slide the text that was read on it", async () => {
    const root = frames({ "vimeo/1": 2, "vimeo/2": 3 });
    expect((await run(root)).starts).toEqual(["1+2: 5"]);
    for (const [id, secs] of [["1", [1, 2]], ["2", [1, 2, 3]]] as const) {
      const text = await loadSlideText(VIMEO_FRAME_SOURCE, id, root);
      expect([...text].map(([sec, lines]) => [sec, lines[0]![0]])).toEqual(secs.map((sec) => [sec, `${id} at ${sec}`]));
    }
  });

  test("counts a slide that was not read, and those of a video whose text could not be stored", async () => {
    const root = frames({ "vimeo/1": 2, "vimeo/2": 3 });
    const { code, err, out } = await run(root, {
      answers: (paths) => {
        mkdirSync(join(root, "vimeo", "2", "text.json"));
        return paths.map((path) => (path.endsWith("/1/2.jpg") ? null : lineOn(path)));
      },
    });
    expect({ code, err, last: out.at(-1) }).toEqual({ code: 1, err: [expect.stringMatching(/^vimeo\/2: EISDIR/)], last: "Read 1 slides, could not read 4" });
  });

  test("--dry-run only counts", async () => {
    const root = frames({ "vimeo/1": 3 });
    expect(await run(root, { dryRun: true })).toEqual({ code: 0, err: [], starts: [], out: ["Found 3 slides without text, from 1 videos"] });
  });
});

describe("what cannot be listed", () => {
  test("costs one line and code 1, and the others are read", async () => {
    const root = frames({ "vimeo/1": 1, "vimeo/3": 2, [`youtube/${YT_ID}`]: 1 });
    writeFileSync(join(root, "vimeo", "2"), "not a folder");
    const dry = await run(root, { dryRun: true });
    expect(dry).toEqual({ code: 1, starts: [], out: ["Found 4 slides without text, from 3 videos"], err: [expect.stringMatching(/^vimeo\/2: ENOTDIR/)] });
    const { code, err, out } = await run(root);
    expect(err).toEqual(dry.err);
    expect({ code, last: out.at(-1) }).toEqual({ code: 1, last: "Read 4 slides, could not read 0" });
    expect(await Promise.all(["1", "3", YT_ID].map((id) => slidesWithText(root, id)))).toEqual([1, 2, 1]);
    expect(await run(root)).toMatchObject({ code: 1, err: dry.err, starts: [] });
  });

  // Root enters whatever the permissions say.
  test.skipIf(process.getuid?.() === 0)("a folder that may be listed but not entered costs the same", async () => {
    const root = frames({ "vimeo/1": 1, "vimeo/2": 7 });
    chmodSync(join(root, "vimeo", "2"), 0o400);
    try {
      const { code, err, out } = await run(root);
      expect({ code, err, last: out.at(-1) }).toEqual({ code: 1, err: [expect.stringMatching(/^vimeo\/2: EACCES/)], last: "Read 1 slides, could not read 0" });
    } finally {
      chmodSync(join(root, "vimeo", "2"), 0o700);
    }
  });

  test("a source's folder that cannot be listed does not cost the other source", async () => {
    const root = frames({ [`youtube/${YT_ID}`]: 1 });
    writeFileSync(join(root, "vimeo"), "not a folder");
    const { code, err } = await run(root);
    expect({ code, err }).toEqual({ code: 1, err: [expect.stringMatching(/^vimeo: ENOTDIR/)] });
    expect(await slidesWithText(root, YT_ID)).toBe(1);
  });

  test("a folder with none of the sources' folders gets one line and code 1", async () => {
    const root = join(frames({ [`youtube/${YT_ID}`]: 1 }), "youtube");
    expect(await run(root)).toEqual({ code: 1, out: [], starts: [], err: [`no vimeo or youtube folder in ${root}`] });
  });
});

describe("a start of the reader that fails", () => {
  const badPicture = (paths: string[]) => paths.some((p) => p.endsWith("/2/3.jpg"));

  test("costs only the video that makes it fail", async () => {
    const root = frames({ "vimeo/1": 2, "vimeo/2": 3, "vimeo/3": 4 });
    const { code, err, out, starts } = await run(root, { fails: badPicture });
    expect([starts[0], ...starts.slice(1).sort()]).toEqual(["1+2+3: 9", "1: 2", "2: 3", "3: 4"]);
    expect(await Promise.all(["1", "2", "3"].map((id) => slidesWithText(root, id)))).toEqual([2, 0, 4]);
    expect(out).toEqual(["Found 9 slides without text, from 3 videos", "9 of 9", "Read 6 slides, could not read 3"]);
    expect(err).toEqual(["3 videos: the reader ended. Trying each on its own", "vimeo/2: the reader ended"]);
    expect(code).toBe(1);
  });

  test("a single video is not tried again", async () => {
    const root = frames({ "vimeo/2": 3 });
    const { code, err, out, starts } = await run(root, { fails: badPicture });
    expect(starts).toEqual(["2: 3"]);
    expect({ code, err, last: out.at(-1) }).toEqual({ code: 1, err: ["vimeo/2: the reader ended"], last: "Read 0 slides, could not read 3" });
  });

  test("a start that fails once costs nothing", async () => {
    const root = frames({ "vimeo/1": 2, "vimeo/2": 3 });
    const { code, out } = await run(root, { fails: (paths) => paths.length === 5 });
    expect({ code, last: out.at(-1) }).toEqual({ code: 0, last: "Read 5 slides, could not read 0" });
  });

  test.each([
    { processes: 1, starts: 3 + 2 },
    { processes: 2, starts: 3 + 2 * 2 }, // two batches had begun with second tries
  ])("a reader that works for nothing gets no more second tries: $processes at a time", async ({ processes, starts }) => {
    const root = frames(Object.fromEntries(["1", "2", "3", "4", "5", "6"].map((id) => [`vimeo/${id}`, 20])));
    const all = await run(root, { fails: () => true, processes });
    expect(all.starts).toHaveLength(starts);
    expect(all.err.filter((line) => line.includes("no more second tries"))).toHaveLength(1);
    expect({ code: all.code, last: all.out.at(-1) }).toEqual({ code: 1, last: "Read 0 slides, could not read 120" });
  });

  test("second tries go on after one that worked, and after a single video that failed", async () => {
    const root = frames({ "vimeo/1": 40, [`youtube/${YT_ID}`]: 20, "youtube/bbbbbbbbbbb": 20, "youtube/ccccccccccc": 20, "youtube/ddddddddddd": 20 });
    const { starts, out } = await run(root, { fails: (paths) => paths.length === 40 });
    expect(starts).toHaveLength(1 + 3 + 3);
    expect(out.at(-1)).toBe("Read 80 slides, could not read 40");
  });
});
