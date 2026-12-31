#!/usr/bin/env bun
/**
 * Give the slides kept before muninn did it by itself their descriptions, the
 * `about.json` beside them (`src/summaries/slide-notes.ts`). They are read from
 * the prompts in the database, which are deleted after
 * `PROMPT_SNAPSHOTS_CAPTURE_RETENTION_DAYS` (90 days).
 *
 *   bun scripts/backfill-slide-notes.ts --dry-run
 *   bun scripts/backfill-slide-notes.ts [--root <folder>] [--copy <file>]
 *
 * `--copy` is a file with descriptions saved from prompts that are deleted now:
 * `[{"id": "<video>", "offered": [{"sec": 410, "cat": "chart", "reason": "…"}]}]`.
 * The database wins. `--root` is a frames folder other than `~/.muninn/frames`.
 *
 * Only slides on disk without a description get one, so it can be run again.
 * Exit 0 when no video failed, 2 on a wrong argument, 1 otherwise.
 */
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "../src/config.ts";
import { closeDb, getDb, initDb } from "../src/db/client.ts";
import { SUMMARY_PASS } from "../src/db/prompt-snapshots.ts";
import { YOUTUBE_FRAME_SOURCE, framesRootDir, isFrameId } from "../src/summaries/frames.ts";
import { parseSlideNote, readSlideNotes, storeSlideNotes, type SlideNote } from "../src/summaries/slide-notes.ts";
import { slideSeconds } from "../src/summaries/slide-text.ts";
import { extractYouTubeVideoId } from "../src/youtube/url.ts";

const SOURCE = YOUTUBE_FRAME_SOURCE;

/** What is known of each video's slides, by id and second. */
export type Descriptions = Map<string, Map<number, SlideNote>>;

/** The first note given for a slide stands: the newest prompt comes first, and the copy last. */
function add(known: Descriptions, id: string, sec: number, note: SlideNote): void {
  let slides = known.get(id);
  if (!slides) known.set(id, (slides = new Map()));
  if (!slides.has(sec)) slides.set(sec, note);
}

/** Puts in `known` what a capture's prompt says of its slides, on the lines `framesPromptSection` writes. */
export function addFromPrompt(known: Descriptions, id: string, prompt: string): void {
  for (const [, h, m, s, file, note] of prompt.matchAll(/^t=(\d+):(\d\d):(\d\d) \/.*\/(\d+)\.jpg — (.+)$/gm)) {
    const sec = Number(file);
    const said = parseSlideNote(note!);
    if (said && sec === Number(h) * 3600 + Number(m) * 60 + Number(s)) add(known, id, sec, said);
  }
}

/** Puts in `known` what the copy says of slides it does not have yet. Throws when it is of another shape. */
export function addFromCopy(known: Descriptions, copy: unknown): void {
  if (!Array.isArray(copy)) throw new Error("the copy is not a list");
  const wrong = new Error("the copy has an entry of another shape");
  for (const { id, offered } of copy as { id: unknown; offered: unknown }[]) {
    if (typeof id !== "string" || !Array.isArray(offered)) throw wrong;
    for (const slide of offered as ({ sec: unknown; cat: unknown; reason: unknown } | null)[]) {
      const { sec, cat, reason } = slide ?? {};
      if (!Number.isInteger(sec) || typeof cat !== "string" || typeof reason !== "string") throw wrong;
      const said = parseSlideNote(`${cat}: ${reason}`);
      if (said) add(known, id, sec as number, said);
    }
  }
}

/** Gives the slides under `root` that have no description the one that is known. Returns the exit code. */
export async function fillSlideNotes(
  { root, dryRun }: { root: string; dryRun: boolean },
  known: Descriptions,
  { log, error }: { log: (line: string) => void; error: (line: string) => void },
): Promise<number> {
  const sum = { videos: 0, slides: 0, had: 0, videosWithout: 0, without: 0 };
  let code = 0;
  for (const id of await readdir(join(root, SOURCE.name))) {
    if (!isFrameId(SOURCE, id)) continue;
    try {
      const seconds = await slideSeconds(join(root, SOURCE.name, id));
      const has = await readSlideNotes(SOURCE, id, root);
      const notes = new Map([...(known.get(id) ?? [])].filter(([sec]) => seconds.includes(sec) && !has.has(sec)));
      const filled = dryRun ? notes.size : await storeSlideNotes(SOURCE, id, notes, root, { onlyMissing: true });
      const had = seconds.filter((sec) => has.has(sec)).length;
      const without = seconds.length - had - filled;
      sum.had += had;
      sum.slides += filled;
      sum.without += without;
      if (filled > 0) sum.videos++;
      if (without > 0) sum.videosWithout++;
    } catch (err) {
      code = 1;
      error(`${id}: ${message(err)}`);
    }
  }
  log(`${dryRun ? "Would describe" : "Described"} ${sum.slides} slides of ${sum.videos} videos`);
  log(`${sum.had} had a description, ${sum.without} slides of ${sum.videosWithout} videos have none`);
  return code;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function die(msg: string, code: number): never {
  console.error(`backfill-slide-notes: ${msg}`);
  process.exit(code);
}

function args() {
  try {
    return parseArgs({
      options: { root: { type: "string" }, copy: { type: "string" }, "dry-run": { type: "boolean", default: false } },
    }).values;
  } catch (err) {
    return die(message(err), 2);
  }
}

if (import.meta.main) {
  const flags = args();
  const root = resolve(flags.root ?? framesRootDir());
  if (!existsSync(join(root, SOURCE.name))) die(`no ${SOURCE.name} folder in ${root}`, 1);
  const known: Descriptions = new Map();
  initDb(loadConfig());
  // A prompt holds a whole transcript, so only a few are held at a time.
  const prompts = getDb()<{ source_url: string; user_prompt: string }[]>`
    SELECT source_url, user_prompt FROM prompt_snapshots
    WHERE kind = 'capture' AND pass = ${SUMMARY_PASS} AND source_url LIKE '%youtu%'
    ORDER BY created_at DESC`;
  for await (const rows of prompts.cursor(20)) {
    for (const { source_url, user_prompt } of rows) addFromPrompt(known, extractYouTubeVideoId(source_url) ?? "", user_prompt);
  }
  await closeDb();
  if (flags.copy) addFromCopy(known, await Bun.file(flags.copy).json());
  process.exitCode = await fillSlideNotes({ root, dryRun: flags["dry-run"] }, known, {
    log: (line) => console.log(line),
    error: (line) => console.error(`backfill-slide-notes: ${line}`),
  });
}
