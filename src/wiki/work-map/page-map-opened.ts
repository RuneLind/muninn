/**
 * The count of openings of the page map: `~/.muninn/page-map/opened.jsonl`, one
 * line with the time and the wiki for each. The page decides which openings
 * count; this only writes. On this machine only: the route is in the `wiki`
 * group, so a nais pod has none.
 */
import { appendFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

/** `WIKI_PAGE_MAP_LOG_DIR` moves it (`e2eEnv()` points it at a temp dir); read once at load. */
const WIKI_PAGE_MAP_LOG_DIR = process.env.WIKI_PAGE_MAP_LOG_DIR?.trim() || path.join(homedir(), ".muninn", "page-map");
export const pageMapOpenedPath = (dir = WIKI_PAGE_MAP_LOG_DIR) => path.join(dir, "opened.jsonl");

export interface PageMapOpenedLine {
  at: string;
  wiki: string;
}

export async function appendPageMapOpened(line: PageMapOpenedLine, file = pageMapOpenedPath()): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await appendFile(file, `${JSON.stringify(line)}\n`);
}
