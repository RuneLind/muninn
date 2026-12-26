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
 * Exit 0 when every folder, `text.json` and slide could be looked at and no slide
 * it found is left without text (`--dry-run`: only the first), 2 on a wrong
 * argument, 1 otherwise.
 */
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { FRAME_SOURCES, framesRootDir, isFrameId, type FrameSource } from "../src/summaries/frames.ts";
import { readWithMac, slidesWithoutText, storeSlideText, type ReadPictures, type SlidePicture } from "../src/summaries/slide-text.ts";

/** Each start of the reader costs time, so one start takes this many slides, whole videos at a time. */
const SLIDES_PER_START = 40;

interface Video {
  source: FrameSource;
  id: string;
  slides: SlidePicture[];
}

interface Output {
  log: (line: string) => void;
  error: (line: string) => void;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The videos under `root` that have slides without text. What cannot be listed goes to `error`. */
async function listVideos(root: string, error: Output["error"]): Promise<Video[]> {
  const videos: Video[] = [];
  for (const source of FRAME_SOURCES) {
    const dir = join(root, source.name);
    if (!existsSync(dir)) continue;
    const names = await readdir(dir).catch((err) => {
      error(`${source.name}: ${message(err)}`);
      return [];
    });
    for (const id of names) {
      if (!isFrameId(source, id)) continue;
      try {
        const slides = await slidesWithoutText(source, id, root);
        if (slides.length > 0) videos.push({ source, id, slides });
      } catch (err) {
        error(`${source.name}/${id}: ${message(err)}`);
      }
    }
  }
  return videos;
}

function packVideos(videos: readonly Video[]): Video[][] {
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
  return batches;
}

/**
 * Read the videos of one batch with one start of the reader. When that fails for
 * several videos, each gets a start of its own, so that one picture the reader
 * cannot take does not cost the others. When all of those fail too, `retry.on`
 * goes off, and the batches after get no second tries. Never throws.
 */
async function readBatch(
  batch: readonly Video[],
  root: string,
  reader: ReadPictures,
  retry: { on: boolean },
  error: Output["error"],
): Promise<{ read: number; failed: number; answered: boolean }> {
  const sum = { read: 0, failed: 0, answered: true };
  let answers: Awaited<ReturnType<ReadPictures>>;
  try {
    answers = await reader(batch.flatMap((v) => v.slides.map((s) => s.path)));
  } catch (err) {
    sum.answered = false;
    const what = batch.length === 1 ? `${batch[0]!.source.name}/${batch[0]!.id}` : `${batch.length} videos`;
    if (batch.length === 1 || !retry.on) {
      error(`${what}: ${message(err)}`);
      sum.failed = batch.reduce((n, v) => n + v.slides.length, 0);
      return sum;
    }
    error(`${what}: ${message(err)}. Trying each on its own`);
    for (const video of batch) {
      const one = await readBatch([video], root, reader, retry, error);
      sum.read += one.read;
      sum.failed += one.failed;
      sum.answered ||= one.answered;
    }
    if (!sum.answered && retry.on) {
      retry.on = false;
      error("the reader failed for each of them too, so there are no more second tries");
    }
    return sum;
  }
  for (const { source, id, slides } of batch) {
    const mine = answers.splice(0, slides.length);
    try {
      const { stored, unread } = await storeSlideText(source, id, slides, mine, root);
      sum.read += stored;
      sum.failed += unread;
    } catch (err) {
      sum.failed += slides.length;
      error(`${source.name}/${id}: ${message(err)}`);
    }
  }
  return sum;
}

/** The whole run, with any reader. Returns the exit code. */
export async function readSlides(
  { root, processes, dryRun }: { root: string; processes: number; dryRun: boolean },
  reader: ReadPictures,
  { log, error }: Output,
): Promise<number> {
  const sources = FRAME_SOURCES.map((s) => s.name);
  if (!sources.some((name) => existsSync(join(root, name)))) {
    error(`no ${sources.join(" or ")} folder in ${root}`);
    return 1;
  }
  let code = 0;
  const videos = await listVideos(root, (line) => {
    code = 1;
    error(line);
  });
  const found = videos.reduce((n, v) => n + v.slides.length, 0);
  log(`Found ${found} slides without text, from ${videos.length} videos`);
  if (dryRun || found === 0) return code;

  const batches = packVideos(videos);
  const retry = { on: true };
  let read = 0;
  let failed = 0;
  await Promise.all(
    Array.from({ length: processes }, async () => {
      for (let batch = batches.shift(); batch; batch = batches.shift()) {
        const sum = await readBatch(batch, root, reader, retry, error);
        read += sum.read;
        failed += sum.failed;
        log(`${read + failed} of ${found}`);
      }
    }),
  );
  log(`Read ${read} slides, could not read ${failed}`);
  return failed > 0 ? 1 : code;
}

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
    return die(message(err), 2);
  }
}

if (import.meta.main) {
  const flags = args();
  const processes = Number(flags.processes);
  if (!Number.isInteger(processes) || processes < 1) die("--processes takes a whole number from 1", 2);
  if (process.platform !== "darwin") die("only a Mac has the text reader this uses", 1);
  const root = resolve(flags.root ?? framesRootDir());
  if (!existsSync(root)) die(`no such folder: ${root}`, 1);
  process.exitCode = await readSlides({ root, processes, dryRun: flags["dry-run"] }, readWithMac, {
    log: (line) => console.log(line),
    error: (line) => console.error(`read-slides: ${line}`),
  });
}
