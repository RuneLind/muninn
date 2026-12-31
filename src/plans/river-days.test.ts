/** The days of work out of `git log --numstat -z`, on literal output and on one real repo. */

import { afterAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDir } from "../test/temp-dir.ts";
import { runWikiGit } from "../wiki/git-dates.ts";
import { parsePlanLog, readPlanDays, WORK_COMMIT_CAP } from "./river-days.ts";
import { dayNumber } from "./river-types.ts";

const at = (iso: string) => Date.parse(iso) / 1000;
const day = (iso: string) => dayNumber(iso)!;

/** One commit as git writes it. A file is `[added, deleted, path]`, a rename has the new path too. */
function commit(iso: string, ...files: Array<[number | "-", number | "-", string, string?]>): string {
  return said("Write", iso, ...files);
}
function said(subject: string, iso: string, ...files: Array<[number | "-", number | "-", string, string?]>): string {
  const rows = files.map(([a, d, p, to]) => (to === undefined ? `${a}\t${d}\t${p}\0` : `${a}\t${d}\t\0${p}\0${to}\0`));
  return `${at(iso)} ${subject}\0${rows.length ? "\n" : ""}${rows.join("")}`;
}

const read = (...newestFirst: string[]) =>
  Object.fromEntries([...parsePlanLog(newestFirst.join(""))].map(([slug, p]) => [slug, { first: p.first, lines: [...p.lines] }]));

describe("parsePlanLog", () => {
  test("a day has the lines of its commits, and five lines is the fewest that count", () => {
    expect(read(
      commit("2026-03-03T10:00:00Z", [2, 2, "plans/kite.mdx"]),
      commit("2026-03-02T12:00:00Z", [3, 2, "plans/kite.mdx"]),
      commit("2026-03-02T10:00:00Z", [10, 0, "plans/kite.mdx"]),
      commit("2026-03-01T10:00:00Z", [1, 0, "plans/kite.mdx"]),
    )).toEqual({ kite: { first: day("2026-03-01"), lines: [[day("2026-03-02"), 15]] } });
  });

  test("a commit on more than three pages is no work, but small changes beside it do not count as pages", () => {
    const four = ["a", "b", "c", "d"].map((n): [number, number, string] => [9, 0, `plans/${n}.md`]);
    const got = read(
      commit("2026-03-05T10:00:00Z", ...four),
      commit("2026-03-04T10:00:00Z", ...four.slice(0, 3), [4, 0, "plans/d.md"], [90, 0, "plans/index.md"], [90, 0, "plans/a/work.md"], [90, 0, "plans/queue.yaml"]),
    );
    expect(got.a).toEqual({ first: day("2026-03-04"), lines: [[day("2026-03-04"), 9]] });
    expect(got.d).toEqual({ first: day("2026-03-04"), lines: [] });
    expect(Object.keys(got).sort()).toEqual(["a", "b", "c", "d"]);
  });

  describe("one errand on many pages, a page a commit", () => {
    const DAY = "2026-03-05T10:00:00Z";
    const each = (subject: (n: string) => string, names = ["a", "b", "c", "d"], iso = DAY) => names.map((n) => said(subject(n), iso, [9, 0, `plans/${n}.md`]));
    const worked = (...log: string[]) => Object.entries(read(...log)).filter(([, p]) => p.lines.length).map(([slug]) => slug).sort();

    test("is no work on them, whichever half of the subject says what it is", () => {
      expect(worked(...each((n) => `Kite ${n}: done steps are gone`))).toEqual([]);
      expect(worked(...each((n) => `Spring clean: kite ${n}`))).toEqual([]);
      expect(worked(...each(() => "Tidy the pages"))).toEqual([]);
      // The pages are known all the same, and other work on the day counts.
      expect(read(...each((n) => `Kite ${n}: done steps are gone`), said("Kite b: a new tail", DAY, [30, 0, "plans/b.md"]))).toMatchObject({
        a: { first: day("2026-03-05"), lines: [] }, b: { lines: [[day("2026-03-05"), 30]] },
      });
    });
    test("three pages are work, and so are four on two days, or four commits on one page", () => {
      expect(worked(...each((n) => `Kite ${n}: done steps are gone`, ["a", "b", "c"]))).toEqual(["a", "b", "c"]);
      expect(worked(...each((n) => `Kite ${n}: more string`, ["a", "b"]), ...each((n) => `Kite ${n}: more string`, ["c", "d"], "2026-03-04T10:00:00Z"))).toEqual(["a", "b", "c", "d"]);
      expect(worked(...each(() => "Kite: more string", ["a", "a", "a", "a"]))).toEqual(["a"]);
    });
    test("one word in front, such as the name of a repo, is no errand", () => {
      expect(worked(...each((n) => `kites: the tail of ${n}`))).toEqual(["a", "b", "c", "d"]);
      expect(worked(...each((n) => `Plan: ${n}`))).toEqual(["a", "b", "c", "d"]);
    });
    test("what a program always writes, marked with a tag in front, is no errand", () => {
      expect(worked(...each(() => "[sync] 1 file(s) from my-host"))).toEqual(["a", "b", "c", "d"]);
      expect(worked(...each((n) => `[sweep] daily pass: ${n}`))).toEqual(["a", "b", "c", "d"]);
    });
    test("small changes and a commit on many pages do not make one", () => {
      expect(worked(...each((n) => `Kite ${n}: more string`, ["a", "b", "c"]), said("Kite d: more string", DAY, [2, 0, "plans/d.md"]), said("All kites: more string", DAY, ...["e", "f", "g", "h"].map((n): [number, number, string] => [9, 0, `plans/${n}.md`])))).toEqual(["a", "b", "c"]);
    });
  });

  test("one commit gives a page at most the cap", () => {
    expect(read(commit("2026-03-01T10:00:00Z", [900, 0, "plans/kite.mdx"])).kite!.lines).toEqual([[day("2026-03-01"), WORK_COMMIT_CAP]]);
  });

  test("the day is the day in Oslo", () => {
    expect(read(commit("2026-03-01T23:30:00Z", [9, 0, "plans/kite.mdx"])).kite!.first).toBe(day("2026-03-02"));
  });

  test("a page has the commits from its earlier names, and a name used again has its own", () => {
    expect(read(
      commit("2026-03-05T10:00:00Z", [7, 0, "plans/old.md"]),
      commit("2026-03-04T10:00:00Z", [1, 1, "plans/mid.md", "plans/new.mdx"]),
      commit("2026-03-03T10:00:00Z", [0, 0, "plans/old.md", "plans/mid.md"]),
      commit("2026-03-02T10:00:00Z", [8, 0, "plans/old.md"]),
      // Another page had the name before it was free for the rename.
      commit("2026-03-01T10:00:00Z", [50, 0, "plans/new.mdx"]),
    )).toEqual({
      old: { first: day("2026-03-05"), lines: [[day("2026-03-05"), 7]] },
      new: { first: day("2026-03-02"), lines: [[day("2026-03-02"), 8]] },
    });
  });

  test("a page that was a draft in a folder under plans/ keeps its days from there, and other files there are no pages", () => {
    const got = read(
      commit("2026-03-11T10:00:00Z", [0, 0, "plans/draft/kite.md", "plans/kite.md"]),
      commit("2026-03-01T10:00:00Z", [90, 0, "plans/draft/kite.md"], [90, 0, "plans/draft/notes.md"]),
    );
    expect(got).toEqual({ kite: { first: day("2026-03-01"), lines: [[day("2026-03-01"), 90]] } });
  });

  test("two pages that swap names in one commit keep their own history", () => {
    const got = read(
      commit("2026-03-02T10:00:00Z", [0, 0, "plans/a.md", "plans/b.md"], [0, 0, "plans/b.md", "plans/a.md"]),
      commit("2026-03-01T10:00:00Z", [11, 0, "plans/a.md"], [22, 0, "plans/b.md"]),
    );
    expect(got.b!.lines).toEqual([[day("2026-03-01"), 11]]);
    expect(got.a!.lines).toEqual([[day("2026-03-01"), 22]]);
  });

  test("a page made from an .md that git did not see as renamed is one page", () => {
    expect(read(
      commit("2026-03-02T10:00:00Z", [0, 30, "plans/kite.md"], [40, 0, "plans/kite.mdx"]),
      commit("2026-03-01T10:00:00Z", [30, 0, "plans/kite.md"]),
    )).toEqual({ kite: { first: day("2026-03-01"), lines: [[day("2026-03-02"), 70], [day("2026-03-01"), 30]] } });
  });

  test("merges with no files, binary files, a name with a tab and empty output are read", () => {
    expect(read("")).toEqual({});
    expect(read(
      commit("2026-03-03T10:00:00Z"),
      commit("2026-03-02T10:00:00Z", ["-", "-", "plans/kite.mdx"], [6, 0, "plans/a\tb.md"]),
    )).toEqual({
      kite: { first: day("2026-03-02"), lines: [] },
      "a\tb": { first: day("2026-03-02"), lines: [[day("2026-03-02"), 6]] },
    });
  });
});

describe("readPlanDays", () => {
  const made: string[] = [];
  afterAll(() => Promise.all(made.map((d) => rm(d, { recursive: true, force: true }))));

  async function repo(script: string): Promise<string> {
    const dir = await testTempDir(path.join(tmpdir(), "river-days-"));
    made.push(dir);
    // The check on the folder is what keeps this git out of the repo the test runs in.
    const run = Bun.spawnSync(["bash", "-c", `set -eu
      [ "$(pwd -P)" = "$(cd "$SCRATCH" && pwd -P)" ]
      g() { git -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false -c core.hooksPath=/dev/null "$@"; }
      save() { g add -A; g commit -qm "$2" --date "$1"; }
      git init -q; [ "$(git rev-parse --show-toplevel)" = "$(pwd -P)" ]
      ${script}`], { cwd: dir, env: { ...process.env, SCRATCH: dir }, stderr: "pipe" });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    return dir;
  }

  test("reads a wiki in a folder of a real repo, through a rename and a name git would quote", async () => {
    const dir = await repo(`
      mkdir -p docs/plans plans
      seq 1 20 > docs/plans/blå.md; seq 1 90 > plans/outside.md; save 2026-03-01T10:00:00Z one
      git mv docs/plans/blå.md docs/plans/kite.mdx; save 2026-03-02T10:00:00Z two
      seq 21 28 >> docs/plans/kite.mdx; save 2026-03-03T10:00:00Z three`);
    const got = await readPlanDays(path.join(dir, "docs"));
    expect({ known: got.known, reason: got.reason }).toEqual({ known: true, reason: null });
    expect([...got.days.keys()]).toEqual(["kite"]);
    expect(got.days.get("kite")!.first).toBe(day("2026-03-01"));
    expect([...got.days.get("kite")!.lines]).toEqual([[day("2026-03-03"), 8], [day("2026-03-01"), 20]]);
  });

  test("a folder that is no repo is «not known», with a reason", async () => {
    const dir = await testTempDir(path.join(tmpdir(), "river-days-"));
    made.push(dir);
    const got = await readPlanDays(dir);
    expect(got.known).toBe(false);
    expect(got.reason).toContain("Git could not say");
    expect(got.days.size).toBe(0);
  });

  /** A git that answers from memory and counts its logs. */
  function fakeGit(state: { head: string | null; log: string | null; logs: number }): typeof runWikiGit {
    return async (_root, args) => {
      if (args[0] === "rev-parse") return state.head;
      state.logs++;
      expect(args).toContain(state.head!.trim());
      return state.log;
    };
  }

  test("the log is read once for a HEAD, also when two ask at the same time", async () => {
    const state = { head: "aaa\n", log: commit("2026-03-01T10:00:00Z", [9, 0, "plans/kite.mdx"]), logs: 0 };
    const git = fakeGit(state);
    const [one, two] = await Promise.all([readPlanDays("/w/once", git), readPlanDays("/w/once", git)]);
    expect(one).toBe(two);
    await readPlanDays("/w/once", git);
    expect(state.logs).toBe(1);
    state.head = "bbb\n";
    state.log = commit("2026-03-01T10:00:00Z", [9, 0, "plans/swan.mdx"]);
    expect([...(await readPlanDays("/w/once", git)).days.keys()]).toEqual(["swan"]);
    expect(state.logs).toBe(2);
  });

  test("a failure is not kept, and a git that throws is a reason", async () => {
    const state = { head: "aaa\n", log: null as string | null, logs: 0 };
    const git = fakeGit(state);
    expect((await readPlanDays("/w/fail", git)).reason).toContain("did not give the wiki's history");
    state.log = commit("2026-03-01T10:00:00Z", [9, 0, "plans/kite.mdx"]);
    expect((await readPlanDays("/w/fail", git)).known).toBe(true);
    expect((await readPlanDays("/w/throw", async () => { throw new Error("no git"); })).reason).toContain("no git");
  });
});
