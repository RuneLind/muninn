#!/usr/bin/env bun
/**
 * Fill a wiki's earlier list (`.work-map-earlier.json`) once, for the efforts
 * that left the work map before muninn kept them (plan `muninn-wiki-rail-tabs`,
 * PR 2): the nightly change replayed over the map's git history. No model.
 *
 *   bun scripts/work-map-earlier-history.ts --wiki <name or root> [--apply]
 *
 * A dry run by default: it prints what the list would hold and writes nothing.
 * `--apply` writes through `writeEarlierFile`: the readonly refusals, the
 * wiki's write lock and the commit tail of the nightly write. What the list
 * already holds wins over history, so a second run adds nothing. Apply it only
 * once the running muninn keeps the list itself, or the nights between are lost.
 * After it the pod's effort file (`.efforts.json`) is written, or removed while
 * the list has no mark (`writeEffortsFile`).
 *
 * The last-work days use claude-usage's worked times when `CLAUDE_USAGE_URL`
 * is set, else git alone (said in the output).
 */

import { statSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { getWikiRegistry } from "../src/wiki/registry-memo.ts";
import { addToEarlier, readEarlierList, readFileState } from "../src/wiki/work-map/earlier.ts";
import { earlierFromHistory, earlierTable, earlierTableText, mapsFromGit } from "../src/wiki/work-map/earlier-history.ts";
import { realWarmInputDeps, WORK_MAP_INPUT_TIMEOUT_MS } from "../src/wiki/work-map/inputs.ts";
import { readMapFile } from "../src/wiki/work-map/map-file.ts";
import { writeEffortsForScript } from "../src/wiki/work-map/efforts-script.ts";
import { WORK_MAP_FILE, writeEarlierFile } from "../src/wiki/work-map/write.ts";

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

const { values } = parseArgs({ options: { wiki: { type: "string" }, apply: { type: "boolean", default: false } } });
const wiki = values.wiki?.trim();
if (!wiki) fail("usage: bun scripts/work-map-earlier-history.ts --wiki <name or root> [--apply]");

const isDir = (p: string) => statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
const root = wiki.includes(path.sep)
  ? path.resolve(wiki)
  : (getWikiRegistry().find((e) => e.name.toLowerCase() === wiki.toLowerCase())?.root ?? fail(`${wiki} is not a registered wiki here; pass its root`));
if (!isDir(root)) fail(`${root} is not a directory`);

const file = await readFileState(path.join(root, WORK_MAP_FILE));
const stored = file.kind === "text" ? readMapFile(file.text) : null;
if (stored?.kind !== "work") fail(`${path.join(root, WORK_MAP_FILE)} is not a readable work map`);
const current = await readEarlierList(root);
if (!current.ok) fail(current.reason);

const { maps, skipped } = await mapsFromGit(root);
const replayed = earlierFromHistory(maps, stored.map);

const inputs = realWarmInputDeps();
const worked = inputs.urlConfigured && (await inputs.ledger(root, WORK_MAP_INPUT_TIMEOUT_MS)).ok;
const index = (await inputs.rebuildIndex(root)) ?? fail(`the wiki index of ${root} could not be built`);

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const next = addToEarlier(current.list, stored.map, replayed);
const table = earlierTable(next, stored.map, index.pages);
const count = (list: typeof next) => list.entries.reduce((n, e) => n + e.pages.length, 0);
console.log(
  [
    `# Earlier work of ${path.basename(root)}`,
    "",
    `${maps.length} maps in git${maps.length ? `, ${day(maps[0]!.runAtMs)} to ${day(maps.at(-1)!.runAtMs)}` : ""}${skipped ? `, ${skipped} unreadable skipped` : ""}; the stored map is of ${day(stored.map.runAtMs)} and holds ${stored.map.efforts.length} efforts.`,
    `The list holds ${count(current.list)} pages now and ${count(next)} after this. The tables count only the pages the wiki still has and does not hide as culled.`,
    ...(worked ? [] : ["claude-usage gave no worked times, so the last work day is the last git change."]),
    "",
    earlierTableText("Earlier efforts", table.earlier),
    "",
    earlierTableText("«Earlier in this effort» of living efforts", table.living),
    "",
  ].join("\n"),
);

if (!values.apply) {
  console.log("Dry run: nothing was written. Pass --apply to write the list.");
} else {
  const out = await writeEarlierFile({
    wikiDir: root,
    // Recomputed on the list and map inside the lock: a night's write since the
    // table was printed wins.
    change: (list, map) => addToEarlier(list, map, replayed),
    commitMessage: "work-map: fill the earlier efforts from history",
  });
  console.log("reason" in out ? `${out.outcome}: ${out.reason}` : out.outcome === "noop" ? "Nothing to add." : "Written.");
  if ("reason" in out) process.exitCode = 1;
  // The pod's effort file follows the list (D35): written once the series are placed.
  else console.log(await writeEffortsForScript(root, { pages: index.pages, worked }));
}
