/** The made-up garden wiki with its map (`page-map-fixture.ts`) on disk, for a spec that needs a wiki with `/wiki/map`. */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gardenMap } from "../src/wiki/work-map/page-map-fixture.ts";
import { SETTLED_CREATED_LINE } from "./settled-wiki.ts";

export async function writeGardenWiki(root: string): Promise<void> {
  const map = gardenMap();
  await mkdir(path.join(root, "sources"), { recursive: true });
  await Promise.all(map.pages.map((p) => writeFile(path.join(root, p.path), ["---", `title: ${p.title}`, SETTLED_CREATED_LINE, "---", "", "A page.", ""].join("\n"))));
  await writeFile(path.join(root, ".page-map.json"), JSON.stringify(map));
}
