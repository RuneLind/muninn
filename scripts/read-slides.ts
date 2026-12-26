#!/usr/bin/env bun
/**
 * Read the text on the slides kept before muninn did it by itself, into the
 * `text.json` beside them (`src/summaries/slide-text.ts`). Only on a Mac.
 *
 *   bun scripts/read-slides.ts --dry-run
 *   bun scripts/read-slides.ts [--root <folder>] [--processes 4]
 *
 * Safe to stop and to run again: a video is written as soon as the batch it is
 * in has been read, and slides that have text are skipped.
 *
 * `--root` is a frames folder other than `~/.muninn/frames`, such as a copy.
 * Exit 0 when every slide has text afterwards, 1 when some could not be read
 * or the script cannot run, 2 on a wrong argument.
 */
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { FRAME_SOURCES, framesRootDir, isFrameId, type FrameSource } from "../src/summaries/frames.ts";
import { readWithMac, slidesWithoutText, storeSlideText, type SlidePicture } from "../src/summaries/slide-text.ts";

/** Each start of the reader costs time, so one start takes this many slides, whole videos at a time. */
const SLIDES_PER_START = 40;

function die(msg: string, code: number): never {
  console.error(`read-slides: ${msg}`);
  process.exit(code);
}

function args() {
  try {
    return parseArgs({
      options: {
        root: { type: "string" },
        processes: { type: "string", default: "4" },
        "dry-run": { type: "boolean", default: false },
      },
    }).values;
  } catch (err) {
    return die(err instanceof Error ? err.message : String(err), 2);
  }
}

const flags = args();
const processes = Number(flags.processes);
if (!Number.isInteger(processes) || processes < 1) die("--processes takes a whole number from 1", 2);
if (process.platform !== "darwin") die("only a Mac has the text reader this uses", 1);
const root = resolve(flags.root ?? framesRootDir());
if (!existsSync(root)) die(`no such folder: ${root}`, 1);

interface Video {
  source: FrameSource;
  id: string;
  slides: SlidePicture[];
}

const videos: Video[] = [];
for (const source of FRAME_SOURCES) {
  const dir = join(root, source.name);
  for (const id of existsSync(dir) ? await readdir(dir) : []) {
    if (!isFrameId(source, id)) continue;
    const slides = await slidesWithoutText(source, id, root);
    if (slides.length > 0) videos.push({ source, id, slides });
  }
}
const found = videos.reduce((n, v) => n + v.slides.length, 0);
console.log(`Found ${found} slides without text, from ${videos.length} videos`);
if (flags["dry-run"] || found === 0) process.exit(0);

const batches: Video[][] = [];
let size = Infinity;
for (const video of videos) {
  if (size + video.slides.length > SLIDES_PER_START) {
    batches.push([]);
    size = 0;
  }
  batches.at(-1)!.push(video);
  size += video.slides.length;
}

let read = 0;
let failed = 0;
async function readBatch(batch: Video[]): Promise<void> {
  const slides = batch.flatMap((v) => v.slides);
  try {
    const answers = await readWithMac(slides.map((s) => s.path));
    for (const video of batch) {
      const mine = answers.splice(0, video.slides.length);
      const lines = new Map(video.slides.map((s, i) => [s.sec, mine[i] ?? null]));
      try {
        const { stored, unread } = await storeSlideText(video.source, video.id, lines, root);
        read += stored;
        failed += unread;
      } catch (err) {
        failed += video.slides.length;
        console.error(`read-slides: ${video.source.name}/${video.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } catch (err) {
    failed += slides.length;
    console.error(`read-slides: ${slides.length} slides: ${err instanceof Error ? err.message : String(err)}`);
  }
  console.log(`${read + failed} of ${found}`);
}

await Promise.all(
  Array.from({ length: processes }, async () => {
    for (let batch = batches.shift(); batch; batch = batches.shift()) await readBatch(batch);
  }),
);
console.log(`Read ${read} slides, could not read ${failed}`);
if (failed > 0) process.exitCode = 1;
