/**
 * A `claude` that only fails, first on the PATH of every test (`preload.ts`) and of
 * every muninn a browser spec starts (`e2e/e2e-env.ts`). A finished chat turn starts
 * that program for its memory readings, and on a machine that has it each start is a
 * real model call. A CI runner has none.
 *
 * Imports only `node:` modules: `playwright.config.ts` loads it under node.
 */
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** PATH with that `claude` first. A test that wants a stand-in of its own puts its folder in front. */
export function pathWithoutClaude(): string {
  const dir = path.join(tmpdir(), "muninn-test-no-claude");
  const file = path.join(dir, "claude");
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    const whole = `${file}.${process.pid}`;
    writeFileSync(whole, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    renameSync(whole, file); // several specs start at once
  }
  return [dir, process.env.PATH ?? ""].join(path.delimiter);
}
