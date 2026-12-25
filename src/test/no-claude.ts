/**
 * A `claude` that only fails, for tests that let a chat turn finish: the memory,
 * goal and schedule readings then start that program, three real model calls per
 * turn on a machine that has it. A CI runner has none.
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
