#!/usr/bin/env bun
/**
 * Put each series, and each old page that declares an effort, into the wiki's
 * earlier list (`.work-map-earlier.json`), and mark the list as placed (plan
 * `muninn-wiki-rail-tabs`, PR 3). From then on the nightly run places them
 * itself, and the rail's tabs draw no «Earlier work» shelf. No model, and no
 * page is written.
 *
 *   bun scripts/work-map-earlier-series.ts --wiki <name or root> [--names <file>] [--apply]
 *
 * A dry run by default: it prints the tables and writes nothing. `--names` is a
 * JSON object of effort id to name, for the efforts made from a series; it can
 * also rename one a nightly run made. `--apply` writes through
 * `writeEarlierFile`, as `scripts/work-map-earlier-history.ts` does, and the
 * first one refuses while that script would still add a page to the list.
 * After it the pod's effort file (`.efforts.json`) is written
 * (`writeEffortsFile`): the mark is what makes it exist.
 */

import { statSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { getWikiRegistry } from "../src/wiki/registry-memo.ts";
import { readEarlierList, readFileState, type EarlierList } from "../src/wiki/work-map/earlier.ts";
import { earlierFromHistory, mapsFromGit } from "../src/wiki/work-map/earlier-history.ts";
import { countEarlierPages, pagesHistoryAdds, parseNames, placingTables } from "../src/wiki/work-map/earlier-series.ts";
import { realWarmInputDeps, WORK_MAP_INPUT_TIMEOUT_MS } from "../src/wiki/work-map/inputs.ts";
import { readMapFile } from "../src/wiki/work-map/map-file.ts";
import { placeByScript } from "../src/wiki/work-map/placing.ts";
import type { WorkMap } from "../src/wiki/work-map/schema.ts";
import { writeEffortsForScript } from "../src/wiki/work-map/efforts-script.ts";
import { WORK_MAP_FILE, writeEarlierFile } from "../src/wiki/work-map/write.ts";

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

const { values } = parseArgs({ options: { wiki: { type: "string" }, names: { type: "string" }, apply: { type: "boolean", default: false } } });
const wiki = values.wiki?.trim();
if (!wiki) fail("usage: bun scripts/work-map-earlier-series.ts --wiki <name or root> [--names <file>] [--apply]");

const isDir = (p: string) => statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
const root = wiki.includes(path.sep)
  ? path.resolve(wiki)
  : (getWikiRegistry().find((e) => e.name.toLowerCase() === wiki.toLowerCase())?.root ?? fail(`${wiki} is not a registered wiki here; pass its root`));
if (!isDir(root)) fail(`${root} is not a directory`);

let names: Record<string, string> = {};
if (values.names) {
  try {
    names = parseNames(await Bun.file(values.names).text());
  } catch (err) {
    fail(`--names ${values.names}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const file = await readFileState(path.join(root, WORK_MAP_FILE));
const stored = file.kind === "text" ? readMapFile(file.text) : null;
if (stored?.kind !== "work") fail(`${path.join(root, WORK_MAP_FILE)} is not a readable work map`);
const current = await readEarlierList(root);
if (!current.ok) fail(current.reason);

// Only the first apply waits for the history script; a list with the mark needs no git.
const replayed = current.list.placed ? null : earlierFromHistory((await mapsFromGit(root)).maps, stored.map);
const historyFirst = (list: EarlierList, map: WorkMap): string | null => {
  const n = replayed ? pagesHistoryAdds(list, map, replayed) : 0;
  return n ? `the map's git history would still add ${n} pages to the list: run \`bun scripts/work-map-earlier-history.ts --wiki ${wiki} --apply\` first` : null;
};

// The worked times are in the index only when claude-usage answered before it was
// built; the rule does not read them, but «newer than the map» does.
const inputs = realWarmInputDeps();
const worked = inputs.urlConfigured && (await inputs.ledger(root, WORK_MAP_INPUT_TIMEOUT_MS)).ok;
const index = (await inputs.rebuildIndex(root)) ?? fail(`the wiki index of ${root} could not be built`);

const now = Date.now();
const planned = placeByScript(current.list, stored.map, index, now, names);
const early = historyFirst(current.list, stored.map);
console.log(
  [
    `# Series into efforts in ${path.basename(root)}`,
    "",
    `The stored map is of ${new Date(stored.map.runAtMs).toISOString().slice(0, 10)} and holds ${stored.map.efforts.length} efforts. The list holds ${countEarlierPages(current.list)} pages now and ${countEarlierPages(planned.list)} after this, and ${current.list.placed ? `was marked as placed on ${current.list.placed}` : "has no mark yet"}.`,
    "A page newer than the map is left out until the organizer has seen it, unless the list already holds it.",
    ...(worked ? [] : ["claude-usage gave no worked times, so «newer than the map» reads git alone."]),
    ...(early ? ["", `**--apply would refuse:** ${early}. These tables change once it has run.`] : []),
    "",
    placingTables(planned),
  ].join("\n"),
);

if (!values.apply) {
  console.log("Dry run: nothing was written. Pass --apply to write the list.");
} else {
  const out = await writeEarlierFile({
    wikiDir: root,
    // Decided again on the list and map inside the lock: a night's write since
    // the table was printed wins.
    change: (list, map) => {
      if (!map) throw new Error(`${WORK_MAP_FILE} is gone`);
      const first = historyFirst(list, map);
      if (first) throw new Error(first);
      return placeByScript(list, map, index, now, names).list;
    },
    commitMessage: "work-map: put the series into efforts",
  });
  console.log("reason" in out ? `${out.outcome}: ${out.reason}` : out.outcome === "noop" ? "Nothing to change." : "Written.");
  if ("reason" in out) process.exitCode = 1;
  // The pod's effort file follows the list (D35): written once the series are placed.
  else console.log(await writeEffortsForScript(root, { pages: index.pages, worked }));
}
