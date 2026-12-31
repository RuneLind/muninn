/**
 * Make a wiki's first `.page-map.json` from a drawing. Run once: a second run
 * would lose every page placed since, so a wiki that has the file refuses.
 *
 * Usage:
 *   bun scripts/page-map-import.ts --data <data.json> (--wiki <name> | --root <path>) --out <file outside the wiki>
 *   bun scripts/page-map-import.ts --data <data.json> (--wiki <name> | --root <path>) --write
 *
 * `--out` writes a file to look at. `--write` writes into the wiki, commits and
 * pushes, as the night does. Undo it by taking the file away in git, before
 * `WIKI_PAGE_MAPS` names the wiki.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { setupLogging } from "../src/logging.ts";
import { getWikiRegistry } from "../src/wiki/registry-memo.ts";
import { isInsideDir } from "../src/wiki/work-map/dry-run.ts";
import { readFileState } from "../src/wiki/work-map/earlier.ts";
import { PAGE_MAP_FILE, serializePageMap } from "../src/wiki/work-map/page-map.ts";
import { writePageMapFile } from "../src/wiki/work-map/write.ts";
import { pageMapFromDrawing } from "./page-map-drawing.ts";

const { values } = parseArgs({
  options: { data: { type: "string" }, wiki: { type: "string" }, root: { type: "string" }, out: { type: "string" }, write: { type: "boolean" } },
});

function fail(why: string): never {
  console.error(why);
  process.exit(2);
}

if (!values.data || !values.wiki === !values.root || !values.out === !values.write) {
  fail("usage: bun scripts/page-map-import.ts --data <data.json> (--wiki <name> | --root <path>) (--out <file> | --write)");
}
await setupLogging("none");
const root = values.root ? path.resolve(values.root) : getWikiRegistry().find((e) => e.name.toLowerCase() === values.wiki!.toLowerCase())?.root;
if (!root) fail(`${values.wiki} is not a registered wiki here; pass --root <path>`);
if ((await readFileState(path.join(root, PAGE_MAP_FILE))).kind !== "missing") fail(`the wiki has a ${PAGE_MAP_FILE} already; nothing was written`);

const map = pageMapFromDrawing(await readFile(path.resolve(values.data), "utf8"));
const made = `${map.pages.length} pages, ${map.areas.length} areas, ${map.places.length} places`;
if (values.out) {
  const out = path.resolve(values.out);
  if (isInsideDir(root, out)) fail(`${out} is inside the wiki root (or could not be resolved); --write is what writes there`);
  await writeFile(out, serializePageMap(map));
  console.log(`${out}: ${made}`);
} else {
  const wrote = await writePageMapFile({
    wikiDir: root,
    commitMessage: "page-map: the first drawing",
    change: (stored) => {
      if (stored) throw new Error("the wiki has one already");
      return map;
    },
  });
  if (wrote.outcome !== "written") fail(`not written: ${"reason" in wrote ? wrote.reason : wrote.outcome}`);
  console.log(`${path.join(root, PAGE_MAP_FILE)}: ${made}; commit: ${JSON.stringify(wrote.commit)}`);
}
