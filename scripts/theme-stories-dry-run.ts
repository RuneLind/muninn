/**
 * Run the theme stories on one wiki without touching it: the wiki's saved
 * themes map, the real originals and model calls, the stories written to
 * `--out`. No state file, no commit. Each model call writes its usual trace and
 * `/agents` row.
 *
 * Usage:
 *   bun scripts/theme-stories-dry-run.ts --wiki <name> --out <file outside the wiki>
 *     [--root <path>]      the wiki's root, when this checkout's registry lacks it
 *     [--stories <file>]   a previous run's file; without it every theme is new
 *     [--only <ids>]       these themes alone, comma-separated
 *     [--limit <n>]        themes tried at most (default: a night's own limit)
 *     [--details <dir>]    a file per theme: both answers, what the rules said, price and time
 *
 * From a worktree (no `.env`, no `bots/`):
 *   bun --env-file <checkout>/.env scripts/theme-stories-dry-run.ts --wiki jarvis --root <wiki root> --out /tmp/x.json
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "../src/config.ts";
import { closeDb, initDb } from "../src/db/client.ts";
import { setupLogging } from "../src/logging.ts";
import { getWikiRegistry } from "../src/wiki/registry-memo.ts";
import { isInsideDir } from "../src/wiki/work-map/dry-run.ts";
import { workMapRunDepsFor } from "../src/wiki/work-map/loop.ts";
import { readMapFile } from "../src/wiki/work-map/map-file.ts";
import type { StoryTries } from "../src/wiki/work-map/state.ts";
import { startThemeStories, STORY_TRIES_PER_DAY } from "../src/wiki/work-map/theme-story-run.ts";
import { emptyThemeStories, parseThemeStories } from "../src/wiki/work-map/theme-story-schema.ts";
import { WORK_MAP_FILE } from "../src/wiki/work-map/write.ts";

const { values } = parseArgs({
  options: {
    wiki: { type: "string" },
    root: { type: "string" },
    out: { type: "string" },
    stories: { type: "string" },
    only: { type: "string" },
    limit: { type: "string" },
    details: { type: "string" },
  },
});

function fail(why: string): never {
  console.error(why);
  process.exit(2);
}

const wiki = values.wiki?.trim();
if (!wiki || !values.out) fail("usage: bun scripts/theme-stories-dry-run.ts --wiki <name> --out <file> [--root <path>] [--stories <file>] [--only <ids>] [--limit <n>] [--details <dir>]");
const limit = values.limit === undefined ? STORY_TRIES_PER_DAY : Number(values.limit);
if (!Number.isInteger(limit) || limit < 1) fail("--limit takes a whole number above 0");

// To the console alone: which themes wait, and what ended the run.
await setupLogging("none");
const config = loadConfig();
const entry = values.root
  ? { name: wiki, root: path.resolve(values.root), source: "extra" as const }
  : getWikiRegistry().find((e) => e.name.toLowerCase() === wiki.toLowerCase());
if (!entry) fail(`${wiki} is not a registered wiki here; pass --root <path>`);

const out = path.resolve(values.out);
const details = values.details === undefined ? null : path.resolve(values.details);
for (const target of [out, details]) {
  if (target && isInsideDir(entry.root, target)) fail(`${target} is inside the wiki root (or could not be resolved); the dry run writes nothing there`);
}

const stored = readMapFile(await readFile(path.join(entry.root, WORK_MAP_FILE), "utf8"));
if (stored?.kind !== "themes") fail(`${entry.name} has no themes map`);
const only = values.only?.split(",").map((id) => id.trim());
const unknown = only?.filter((id) => !stored.map.efforts.some((t) => t.id === id)) ?? [];
if (unknown.length > 0) fail(`not in the map: ${unknown.join(", ")}`);
// The others stay in the map with nothing to read: a theme that is not there would get the day it left.
const map = { ...stored.map, efforts: stored.map.efforts.map((t) => (!only || only.includes(t.id) ? t : { ...t, pages: [] })) };

const previous = values.stories ? parseThemeStories(await readFile(path.resolve(values.stories), "utf8")) : emptyThemeStories();
if (!previous) fail(`${values.stories} is not a stories file`);
let stories = previous;
let tries: StoryTries | null = null;

await mkdir(path.dirname(out), { recursive: true });
if (details) await mkdir(details, { recursive: true });
initDb(config);
try {
  await startThemeStories(
    entry,
    map,
    {
      ...workMapRunDepsFor(config).stories!,
      wikis: [entry.name],
      readStored: async () => ({ kind: "text", text: JSON.stringify(stories) }),
      tries: { file: () => "(in memory)", read: async () => tries, write: async (_wiki, next) => void (tries = next) },
      triesPerDay: limit,
      write: async ({ change }) => {
        stories = change(stories);
        await writeFile(out, `${JSON.stringify(stories, null, 1)}\n`);
        return { outcome: "written" };
      },
      onTry: async (tried) => {
        const calls = tried.calls.map((c) => `${c.job} $${c.costUsd.toFixed(3)} ${c.seconds}s`).join(", ");
        const texts = `kept ${tried.saved.length}, rules took ${tried.ruledOut.length}, checker took ${tried.checkerOut.length} and changed ${tried.changed.length}`;
        console.log(`${tried.theme}: ${calls} — ${tried.failed ?? texts}`);
        if (details) await writeFile(path.join(details, `${tried.theme}.json`), `${JSON.stringify(tried, null, 1)}\n`);
      },
    },
    new AbortController().signal,
    (write) => write,
  );
  console.log(`${out}: ${Object.keys(stories.stories).length} theme(s)`);
} finally {
  await closeDb();
}
