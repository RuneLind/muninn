/**
 * The boot record against real git on throwaway repos (`src/test/boot-git-fixture.ts`).
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bootFixture, commit, sh, signCommits } from "../../test/boot-git-fixture.ts";
import { hermeticGit } from "../../test/hermetic-git.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import type { GitRun } from "../decision-triage/git.ts";
import { parseStatusV2, prOfSubject, takeBootRecord, type BootRecord } from "./boot-record.ts";
import { CHECKOUT_GIT_ENV } from "./probes.ts";

const AT = new Date(2026, 10, 14, 20, 58).getTime();
const record = (dir: string, git: GitRun = hermeticGit) => takeBootRecord(dir, git, () => AT);
const known = (rec: BootRecord) => {
  if (!rec.known) throw new Error(`unknown record: ${rec.reason}`);
  return rec;
};

describe("the boot record", () => {

  test("a slow read: unknown, «timed out»", async () => {
    const slow: GitRun = async () => ({ ok: false, stdout: "", timedOut: true });
    expect(await record("/x", slow)).toEqual({ known: false, reason: "git rev-parse timed out at start", at: AT });
  });

  test("a pull racing the start (HEAD moves between rev-parse and status): unknown", async () => {
    const { clone } = bootFixture();
    let moved = false;
    const racing: GitRun = async (cwd, args, opts) => {
      if (args.includes("status") && !moved) {
        moved = true;
        commit(clone, "landed mid-start (#900)");
      }
      return hermeticGit(cwd, args, opts);
    };
    expect(await record(clone, racing)).toEqual({ known: false, reason: "the checkout moved while muninn started", at: AT });
  });

  test("every call carries CHECKOUT_GIT_ENV", async () => {
    const { clone } = bootFixture();
    writeFileSync(path.join(clone, "f"), "edited\n");
    const envs: (Readonly<Record<string, string>> | undefined)[] = [];
    const spy: GitRun = (cwd, args, opts) => {
      envs.push(opts?.env);
      return hermeticGit(cwd, args, opts);
    };
    known(await record(clone, spy));
    expect(envs.length).toBe(5);
    for (const env of envs) expect(env).toMatchObject(CHECKOUT_GIT_ENV);
  });
});
