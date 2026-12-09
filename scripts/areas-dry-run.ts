#!/usr/bin/env bun
/**
 * Build an `areas` work map (plan `muninn-fag-wiki-areas`, P3) without the
 * writer: the real loader and rules (`src/wiki/work-map/areas-run.ts`,
 * `areas-build.ts`), the map written to `--out` (refused inside the wiki root)
 * and per-area counts printed. Nothing is committed, no state file is touched,
 * no model is called.
 *
 *   bun --no-env-file scripts/areas-dry-run.ts --wiki <name> --jira <dir> --out <file>
 *     [--config <file>]   a `.wiki-reader.json` to read the areas block from, in place
 *                         of the wiki's own (for a wiki that has none yet)
 *     [--now <ms>]        the map's stored `runAtMs` (the run's own time); default: the
 *                         work wiki's map's `runAtMs`. The windows always end at the
 *                         work map's `runAtMs`, as in the run
 *     <name>=<root> ...   the registry, every entry in `buildWikiRegistry` order (bot
 *                         wikis, then WIKI_EXTRA): a root's tail depends on all of them
 */

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { areasConfigFromReaderText } from "../src/wiki/work-map/areas-config.ts";
import { buildAreasMap } from "../src/wiki/work-map/areas-build.ts";
import { loadAreasInputs } from "../src/wiki/work-map/areas-run.ts";
import { isInsideDir } from "../src/wiki/work-map/dry-run.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { wiki: { type: "string" }, jira: { type: "string" }, out: { type: "string" }, config: { type: "string" }, now: { type: "string" } },
});
const registry = positionals.map((a) => {
  const eq = a.indexOf("=");
  if (eq <= 0) throw new Error(`expected <name>=<root>, got "${a}"`);
  return { name: a.slice(0, eq), root: path.resolve(a.slice(eq + 1)) };
});
const entry = registry.find((e) => e.name.toLowerCase() === values.wiki?.toLowerCase());
if (!entry || !values.jira || !values.out) {
  console.error("usage: bun --no-env-file scripts/areas-dry-run.ts --wiki <name> --jira <dir> --out <file> [--config <file>] [--now <ms>] <name>=<root> ...");
  process.exit(2);
}
if (isInsideDir(entry.root, values.out)) {
  console.error(`--out ${values.out} is inside the wiki root (or could not be resolved); the dry run writes nothing there`);
  process.exit(2);
}

const readText = async (abs: string) => {
  try {
    return await readFile(abs, "utf8");
  } catch {
    return null;
  }
};
const parsed = areasConfigFromReaderText(await readText(values.config ?? path.join(entry.root, ".wiki-reader.json")));
if (!parsed.ok) {
  console.error(parsed.reason);
  process.exit(1);
}
let nowMs = values.now ? Number(values.now) : NaN;
if (!Number.isFinite(nowMs)) {
  const work = registry.find((e) => e.name.toLowerCase() === parsed.config.workWiki.toLowerCase());
  const text = work ? await readText(path.join(work.root, ".work-map.json")) : null;
  nowMs = text ? (JSON.parse(text) as { runAtMs: number }).runAtMs : Date.now();
}

const loaded = await loadAreasInputs({ fagRoot: entry.root, config: parsed.config, registry, jiraDir: path.resolve(values.jira), nowMs, deps: { readText } });
if (!loaded.ok) {
  console.error(`refused: ${loaded.reason}`);
  process.exit(1);
}
const { map } = buildAreasMap(loaded.inputs);
await writeFile(path.resolve(values.out), `${JSON.stringify(map, null, 1)}\n`);

const DAY = 86_400_000;
const in30 = (updated: string | undefined) => updated !== undefined && map.workWiki.runAtMs - Date.parse(updated) <= 30 * DAY;
console.log(`runAt ${new Date(nowMs).toISOString()} · snapshot ${map.snapshotAt} · work map ${new Date(map.workWiki.runAtMs).toISOString()}`);
console.log("area      pages efforts epics jira30 jira60 people60 people30 log");
for (const a of map.areas) {
  const i30 = a.issues.filter((i) => in30(i.updated));
  const p30 = new Set(i30.flatMap((i) => [i.assignee, i.reporter]).filter(Boolean));
  console.log(
    [a.id.padEnd(9), a.pages.length, a.efforts.length, a.epics.length, i30.length, a.issues.length, a.people.length, p30.size, a.log.length]
      .map((v, k) => (k === 0 ? v : String(v).padStart(6)))
      .join(" "),
  );
  console.log(`  efforts: ${a.efforts.map((e) => e.id).join(",")}`);
  console.log(`  epics:   ${a.epics.map((e) => e.key).join(",")}`);
}
console.log(`whole wiki: ${map.wholeWiki.map((e) => e.id).join(",")}`);
console.log(`pageJira pages: ${Object.keys(map.pageJira).length}`);
for (const w of map.warnings) console.log(`warning: ${w}`);
