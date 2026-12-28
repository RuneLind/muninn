/** The text of the source files that hold styles, for the tests that read them. */
import { join } from "node:path";
import { Glob } from "bun";

const ROOT = join(import.meta.dir, "../..");

/** A file's code without its comments; the lines keep their numbers. */
export function withoutComments(source: string): string {
  return source
    // Not the `/*` of a path pattern such as "**/*" or "/api/*".
    .replace(/(?<!\*)\/\*(?!["'`])[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ""))
    .replace(/(^|\s)\/\/[^\n]*/g, "$1");
}

/** Path below the repo → code without comments, for every file that is no test. */
export async function styleSources(...folders: string[]): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const folder of folders) for await (const file of new Glob("**/*.ts").scan(join(ROOT, folder))) {
    if (!file.endsWith(".test.ts")) files.set(`${folder}/${file}`, withoutComments(await Bun.file(join(ROOT, folder, file)).text()));
  }
  return files;
}

/** The wiki reader has its own small text and its own labels. */
export const isWikiFile = (path: string): boolean => /\/wiki-[^/]*(\/|\.ts$)/.test(path);
