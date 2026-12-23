/** Leaves a scratch repo in one of the states git waits for a person in, with
 *  `file` in conflict. The repo is clean and on `main` when it is called. */
import { appendFile } from "node:fs/promises";
import path from "node:path";
import { runGit } from "../wiki/commit.ts";

export const CONFLICT_KINDS = ["merge", "cherry-pick", "rebase", "stash pop"] as const;
export type ConflictKind = (typeof CONFLICT_KINDS)[number];

export async function openConflict(top: string, file: string, kind: ConflictKind): Promise<void> {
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
  const stopped = await runGit(top, kind === "stash pop" ? ["stash", "pop"] : [kind, "side"]);
  if (stopped.code === 0) throw new Error(`git ${kind} did not conflict`);
}

/** The entries of the index that wait to be resolved. */
export const unmerged = async (top: string) => (await runGit(top, ["ls-files", "-u"])).stdout;
