/**
 * The boot line against real git on throwaway repos (`src/test/boot-git-fixture.ts`):
 * one test per row, per addendum state and per unknown. Origin's URL is faked
 * to a network one (`networkOrigin`); every other call, the live
 * `ls-remote --symref` included, reaches the real bare repo.
 */
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { bootFixture, commit, manyCommits, pull, push, sh, signCommits } from "../../test/boot-git-fixture.ts";
import { hermeticGit, networkOrigin } from "../../test/hermetic-git.ts";
import type { GitRun } from "../decision-triage/git.ts";
import { ProbeSlots } from "./answer.ts";
import { BOOT_LINE_BOUND_MS, bootLineGit, formatStartTime, readBootLine, readRow, trackedText } from "./boot-line.ts";
import { readTracked, takeBootRecord, type BootRecord } from "./boot-record.ts";
import { checkoutCompare } from "./probes.ts";

const NETWORK = networkOrigin("https://example.invalid/muninn.git");
const AT = new Date(2026, 10, 14, 20, 58).getTime();
const NOW = new Date(2026, 10, 15, 9, 0).getTime();
const START = formatStartTime(AT, NOW);

const record = (dir: string, git: GitRun = NETWORK) => takeBootRecord(dir, git, () => AT);
const lineOf = (rec: BootRecord, git: GitRun = NETWORK) => readBootLine(rec, { git, slots: new ProbeSlots(4), now: () => NOW });
const known = (rec: BootRecord) => {
  if (!rec.known) throw new Error(`unknown record: ${rec.reason}`);
  return rec;
};
const short = (sha: string) => sha.slice(0, 8);
/** `git` whose `ls-remote` to origin fails as an unreachable host does. */
const offline: GitRun = async (cwd, args, opts) => (args[0] === "ls-remote" && args[1] === "--symref" ? { ok: false, stdout: "", stderr: "Could not resolve host", exitCode: 128 } : NETWORK(cwd, args, opts));

describe("the rows", () => {

  test("the 500 cap: «more than 500 newer commits»", async () => {
    const { clone } = bootFixture();
    const rec = known(await record(clone));
    manyCommits(clone, 503, (i) => `Change ${i} (#${1000 + i})`);
    // The newest 500 are read: #1003 to #1502.
    expect((await lineOf(rec)).text).toEndWith(" · the checkout holds more than 500 newer commits, among them 500 newer PRs: #1003, #1004, #1005, #1006, #1007, #1008, #1009, #1010 and 492 more: restart");
  });

  test("replace refs and grafts cannot fake ancestry: CHECKOUT_GIT_ENV reaches the row's reads", async () => {
    const { clone } = bootFixture();
    const rec = known(await record(clone));
    sh(clone, "checkout", "-q", "--orphan", "tmp");
    const other = commit(clone, "other root (#999)");
    sh(clone, "branch", "-f", "main", "HEAD");
    sh(clone, "checkout", "-q", "main");
    // Both rewrite `other`'s parent to the start commit, for any git that honours them.
    writeFileSync(path.join(clone, ".git/info/grafts"), `${other} ${rec.commit}\n`);
    sh(clone, "replace", "--graft", other, rec.commit);
    expect(sh(clone, "merge-base", "--is-ancestor", rec.commit, other)).toBe("");
    expect((await lineOf(rec)).row).toBe("moved-off");
  });
});

describe("the bound", () => {
  /** Each call's own bound, summed over one part's chain of calls (they run one after another). */
  const chain = async (read: (git: GitRun) => Promise<unknown>) => {
    let ms = 0;
    let calls = 0;
    await read((cwd, args, opts) => ((ms += opts?.timeoutMs ?? 0), calls++, NETWORK(cwd, args, opts)));
    return { ms, calls };
  };

  test("covers each part's longest chain of calls, every call slow but inside its own bound", async () => {
    const newer = bootFixture();
    const newerRec = known(await record(newer.clone));
    push(newer.work, "Keep focus (#865)");
    pull(newer.clone);
    const movedOff = bootFixture();
    const movedOffRec = known(await record(movedOff.clone));
    sh(movedOff.clone, "checkout", "-q", "--orphan", "tmp");
    commit(movedOff.clone, "other root");
    sh(movedOff.clone, "branch", "-f", "main", "HEAD");
    sh(movedOff.clone, "checkout", "-q", "main");
    writeFileSync(path.join(newer.clone, "g"), "edited\n");
    const chains = {
      newer: await chain((git) => readRow(newerRec, git)),
      movedOff: await chain((git) => readRow(movedOffRec, git)),
      dirty: await chain((git) => readTracked(newer.clone, git)),
      origin: await chain((git) => checkoutCompare(movedOff.work, "the checkout", git)),
    };
    // The longest chains: the row's 5 local calls, status + diff, and origin's 5 local calls + ls-remote.
    expect(Object.values(chains).map((c) => c.calls)).toEqual([5, 5, 2, 6]);
    for (const c of Object.values(chains)) expect(c.ms).toBeLessThanOrEqual(BOOT_LINE_BOUND_MS);
  });

  test("a call made after the bound expired takes no slot and never runs", async () => {
    let slotted = 0;
    const slots = new (class extends ProbeSlots {
      override run<T>(fn: () => Promise<T>): Promise<T> {
        slotted++;
        return super.run(fn);
      }
    })(1);
    let ran = 0;
    const git = bootLineGit(async () => (ran++, { ok: true, stdout: "", exitCode: 0 }), slots, () => true);
    expect(await git("/x", ["status"], {})).toMatchObject({ ok: false, timedOut: true });
    expect({ slotted, ran }).toEqual({ slotted: 0, ran: 0 });
  });
});
