/** Leaves a scratch repo in one of the states git waits for a person in, with
 *  `file` in conflict. The repo is clean and on `main` when it is called. */
import { expect, spyOn } from "bun:test";
import { existsSync, renameSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import path from "node:path";
import { runGit } from "../wiki/commit.ts";

export const CONFLICT_KINDS = ["merge", "cherry-pick", "rebase", "stash pop"] as const;
export type ConflictKind = (typeof CONFLICT_KINDS)[number];

/** `before` runs right before the git command that stops, on a clean `main`. */
export async function openConflict(top: string, file: string, kind: ConflictKind, before?: () => Promise<void>): Promise<void> {
  const git = async (...args: string[]) => {
    const r = await runGit(top, args);
    if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  const edit = (line: string) => appendFile(path.join(top, file), `${line}\n`);
  if (kind === "stash pop") {
    await edit("stashed line");
    await git("stash", "-q");
  } else {
    await git("switch", "-q", "-c", "side");
    await edit("side line");
    await git("commit", "-qam", "side");
    await git("switch", "-q", "main");
  }
  await edit("main line");
  await git("commit", "-qam", "main edit");
  await before?.();
  const stopped = await runGit(top, kind === "stash pop" ? ["stash", "pop"] : [kind, "side"]);
  if (stopped.code === 0) throw new Error(`git ${kind} did not conflict`);
}

/** The entries of the index that wait to be resolved. */
export const unmerged = async (top: string) => (await runGit(top, ["ls-files", "-u"])).stdout;

/**
 * {@link openConflict} by a git process that still runs: it holds the lock, and
 * nobody can see the conflict before `finish`, which takes git's own last steps
 * (the lock file becomes the index, then `MERGE_HEAD` is written).
 */
export async function openConflictLater(top: string, file: string): Promise<{ unmerged: string; finish: () => void }> {
  await openConflict(top, file, "merge");
  const listed = await unmerged(top);
  const at = (name: string) => path.join(top, ".git", name);
  renameSync(at("MERGE_HEAD"), at("later"));
  renameSync(at("index"), at("later-index"));
  await runGit(top, ["read-tree", "HEAD"]);
  renameSync(at("later-index"), at("index.lock"));
  return {
    unmerged: listed,
    finish: () => {
      if (!existsSync(at("later"))) return;
      renameSync(at("index.lock"), at("index"));
      renameSync(at("later"), at("MERGE_HEAD"));
    },
  };
}

/** Runs `act` once, right before the first git process whose arguments match. */
export function beforeGit(when: (args: string[]) => boolean, act: () => void) {
  const spawn = Bun.spawn as (...a: unknown[]) => unknown;
  let done = false;
  return spyOn(Bun, "spawn").mockImplementation(((...a: unknown[]) => {
    if (!done && Array.isArray(a[0]) && a[0][0] === "git" && when(a[0])) {
      done = true;
      act();
    }
    return spawn(...a);
  }) as typeof Bun.spawn);
}

/**
 * When a merge conflict can appear around the two looks a commit takes, and
 * the answer each gives: before the look for `MERGE_HEAD`, or after it and
 * before the look at the index, which then lists `file` as unmerged.
 */
export const CONFLICT_MOMENTS = [
  ["before the commit looks for a paused operation", "MERGE_HEAD", () => expect.stringContaining("(MERGE_HEAD)")],
  ["after that look, before the one at the index", "index", (file: string) => `unmerged paths (${file})`],
] as const;

/**
 * Runs `run` with a merge conflict in `file` that appears while its commit waits
 * for the lock. The commit's own wait and git calls set the moment, never a
 * clock: a timer lands before, between or after the two looks as the machine likes.
 */
export async function withConflictDuringCommit<T>(top: string, file: string, moment: (typeof CONFLICT_MOMENTS)[number][1], run: () => T | Promise<T>): Promise<T> {
  const { finish } = await openConflictLater(top, file);
  let waiting = false;
  const sleep = spyOn(Bun, "sleep").mockImplementation(async () => {
    waiting = true;
    if (moment === "MERGE_HEAD") finish();
  });
  const looked = beforeGit((args) => waiting && args.includes("ls-files"), finish);
  try {
    return await run();
  } finally {
    looked.mockRestore();
    sleep.mockRestore();
  }
}
