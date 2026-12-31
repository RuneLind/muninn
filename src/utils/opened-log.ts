/**
 * A count of how often one of muninn's own pages is opened: a file
 * `opened.jsonl` with one line per opening, in a folder of the page's own.
 * Local files only, for a count by hand; nothing in muninn reads them.
 *
 * A new page takes a setting for its folder (`openedLogDir`), and the setting
 * goes everywhere `PLAN_BOARD_LOG_DIR` is named: `AMBIENT_INSTANCE_ENV`,
 * `e2eEnv()`, `src/test/preload.ts` and the `muninn-env` skill. Otherwise a test
 * writes among the real lines.
 */

import { appendFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

/** The folder a setting names, or `~/.muninn/<name>` when it is unset or blank. */
export function openedLogDir(setting: string | undefined, name: string): string {
  return setting?.trim() || path.join(homedir(), ".muninn", name);
}

export const openedLogPath = (dir: string) => path.join(dir, "opened.jsonl");

/** Append one opening: the time, then the page's own fields if it has any. */
export async function appendOpened(dir: string, fields: Record<string, unknown> = {}, nowMs = Date.now()): Promise<void> {
  await mkdir(dir, { recursive: true });
  await appendFile(openedLogPath(dir), `${JSON.stringify({ at: new Date(nowMs).toISOString(), ...fields })}\n`);
}
