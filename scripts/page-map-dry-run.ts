/**
 * Take the pages of December out of the drawing, place them again with the
 * night's own code and count how many come back to the area they had. Writes nothing.
 *
 *   bun scripts/page-map-dry-run.ts --data <data.json> --root <wiki root>
 *
 * The days are fixed: later pages have no area in the drawing to compare with.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { generateEmbedding } from "../src/ai/embeddings.ts";
import { coverageKey } from "../src/wiki/index-coverage.ts";
import { buildWikiIndex } from "../src/wiki/store.ts";
import { placePages } from "../src/wiki/work-map/page-map-place.ts";
import { mapLinksOf, mapPagesOf, pageVector } from "../src/wiki/work-map/page-map-run.ts";
import { pageMapFromDrawing } from "./page-map-drawing.ts";

const FROM = "2026-11-30";
const TO = "2026-12-30";

const { values } = parseArgs({ options: { data: { type: "string" }, root: { type: "string" } } });
if (!values.data || !values.root) {
  console.error("usage: bun scripts/page-map-dry-run.ts --data <data.json> --root <wiki root>");
  process.exit(2);
}
const started = Date.now();
const root = path.resolve(values.root);
const drawing = pageMapFromDrawing(await readFile(path.resolve(values.data), "utf8"));
const index = await buildWikiIndex(root);
const pages = mapPagesOf(index.pages);
const taken = drawing.pages.filter((p) => p.day >= FROM && p.day <= TO);
const vectors = new Map<string, number[]>();
for (const line of drawing.pages) {
  const key = coverageKey(line.path);
  const page = pages.get(key);
  const v = page && (await pageVector(root, page, { readText: (abs) => readFile(abs, "utf8").catch(() => null), embed: generateEmbedding }));
  if (v) vectors.set(key, v);
}
const was = new Map(taken.map((p) => [p.path, p]));
const { placed } = placePages({ ...drawing, pages: drawing.pages.filter((p) => !was.has(p.path)) }, taken, vectors, mapLinksOf(index.outgoing));
const share = (n: number) => `${n} (${((100 * n) / taken.length).toFixed(1)}%)`;
console.log(`pages taken out: ${taken.length}, placed again: ${placed.length}, pages without a vector: ${drawing.pages.length - vectors.size}`);
console.log(`same area: ${share(placed.filter((p) => was.get(p.path)!.area === p.area).length)}`);
console.log(`same place: ${share(placed.filter((p) => was.get(p.path)!.place === p.place).length)}`);
console.log(`seconds: ${((Date.now() - started) / 1000).toFixed(1)}`);
