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

const DIR = path.join(tmpdir(), "muninn-test-no-claude");

/** PATH with that `claude` first. A test that wants a stand-in of its own puts its folder in front. */
export function pathWithoutClaude(): string {
  const file = path.join(DIR, "claude");
  if (!existsSync(file)) {
    mkdirSync(DIR, { recursive: true });
    const whole = `${file}.${process.pid}`;
    writeFileSync(whole, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    renameSync(whole, file); // several specs start at once
  }
  return [DIR, process.env.PATH ?? ""].join(path.delimiter);
}

/** PATH without it, so that the installed `claude` is found. Only for a process that is
 *  pointed at the fake Messages API: see `createFenceFixture`. */
export function pathWithClaude(): string {
  return (process.env.PATH ?? "").split(path.delimiter).filter((dir) => dir !== DIR).join(path.delimiter);
}
