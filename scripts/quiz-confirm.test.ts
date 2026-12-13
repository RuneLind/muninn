/**
 * `scripts/quiz-confirm.ts` end to end on scratch directories: D8's refusal of
 * a non-pod export for `huginn-nav/quiz/` (by its spelling and through a
 * symlink), a laptop export into a scratch copy, `--dry-run`, and the closing
 * line that says the bank must be published before the export's confirm. The
 * rules themselves are pinned in `src/wiki/quiz/confirm.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDir } from "../src/test/temp-dir.ts";
import { quizBankFile, quizBlock } from "../src/test/quiz-fixture.ts";
import { parseBankFile } from "../src/wiki/quiz/bank.ts";
import { buildQuizExport, formatQuizExport, type QuizExportInstance } from "../src/wiki/quiz/export.ts";
import { runProc } from "../src/utils/run-proc.ts";
import { isRealQuizBank, main } from "./quiz-confirm.ts";

const POD: QuizExportInstance = { profile: "nais", naisAppName: "quiz-app", naisClusterName: "test-gcp" };
const LAPTOP: QuizExportInstance = { profile: "default", naisAppName: null, naisClusterName: null };
const TEXT = quizBankFile([quizBlock({ id: "q" })]);

let base = "";
beforeEach(async () => {
  base = await testTempDir(path.join(tmpdir(), "muninn-quiz-confirm-"));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function bankAt(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "harbour.md"), TEXT);
  return dir;
}

async function exportFile(instance: QuizExportInstance): Promise<string> {
  const bank = parseBankFile("harbour.md", TEXT).questions;
  const exp = buildQuizExport({
    wiki: "w",
    exportedAt: Date.parse("2026-12-13T11:00:00Z"),
    instance,
    rows: [
      {
        id: "00000000-0000-4000-8000-000000000001",
        revision: 1,
        bankFile: "harbour.md",
        questionId: "q",
        questionHash: bank[0]!.hash,
        verdict: "stemmer",
        pickedOption: null,
        comment: "",
        authorName: "Person",
        authorGroups: ["fag"],
        updatedAt: 0,
      },
    ],
    bank,
    storedObjections: new Map(),
  });
  const file = path.join(base, `export-${instance.profile}.md`);
  await writeFile(file, formatQuizExport(exp));
  return file;
}

async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, (l) => out.push(l), (l) => err.push(l));
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("quiz-confirm", () => {
  test("a non-pod export is refused for huginn-nav/quiz/, and the bank is not touched", async () => {
    const real = await bankAt(path.join(base, "huginn-nav", "quiz"));
    const res = await run([await exportFile(LAPTOP), real]);
    expect(res.code).toBe(1);
    expect(res.err).toContain("is the real bank (huginn-nav/quiz), and this export is not from the pod");
    expect(await readFile(path.join(real, "harbour.md"), "utf8")).toBe(TEXT);
  });

  test("…also through a symlink to it, and a nais profile without the nais names is not the pod", async () => {
    const real = await bankAt(path.join(base, "huginn-nav", "quiz"));
    const link = path.join(base, "bank-link");
    await symlink(real, link);
    expect(await isRealQuizBank(link)).toBe(true);
    expect((await run([await exportFile(LAPTOP), link])).code).toBe(1);
    expect((await run([await exportFile({ profile: "nais", naisAppName: "quiz-app", naisClusterName: null }), real])).code).toBe(1);
    expect(await readFile(path.join(real, "harbour.md"), "utf8")).toBe(TEXT);
  });

  test("a worktree of the huginn-nav repo is the real bank under any directory name; so is a clone whose origin is huginn-nav", async () => {
    const git = async (cwd: string, ...args: string[]) => {
      const r = await runProc(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], 15_000, "test git", { processGroup: true });
      if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    };
    const repo = path.join(base, "huginn-nav");
    await mkdir(repo, { recursive: true });
    await git(repo, "init", "-q");
    await writeFile(path.join(repo, "README.md"), "synthetic\n");
    await git(repo, "add", "README.md");
    await git(repo, "commit", "-q", "-m", "init");
    const worktree = path.join(base, "bank-worktree");
    await git(repo, "worktree", "add", "-q", "-b", "quiz-bank", worktree);
    const bank = await bankAt(path.join(worktree, "quiz"));
    const laptop = await run([await exportFile(LAPTOP), bank, "--dry-run"]);
    expect(laptop.code).toBe(1);
    expect(laptop.err).toContain("is the real bank (huginn-nav/quiz), and this export is not from the pod");
    expect(laptop.err).toContain("the huginn-nav repository");
    const pod = await run([await exportFile(POD), bank]);
    expect(pod.code).toBe(0);
    expect(await readFile(path.join(bank, "harbour.md"), "utf8")).toContain("confirmed: {hash: ");

    const clone = path.join(base, "elsewhere");
    await mkdir(clone, { recursive: true });
    await git(clone, "init", "-q");
    await git(clone, "remote", "add", "origin", "https://example.invalid/someone/huginn-nav.git");
    expect(await isRealQuizBank(await bankAt(path.join(clone, "quiz")))).toBe(true);
    // Not a repo at all, and a repo by another name: the path rule alone.
    expect(await isRealQuizBank(await bankAt(path.join(base, "plain", "quiz")))).toBe(false);
    const other = path.join(base, "other-repo");
    await mkdir(other, { recursive: true });
    await git(other, "init", "-q");
    expect(await isRealQuizBank(await bankAt(path.join(other, "quiz")))).toBe(false);
  });

  test("a pod export confirms the real bank, and the script ends by saying to publish before the confirm", async () => {
    const real = await bankAt(path.join(base, "huginn-nav", "quiz"));
    const res = await run([await exportFile(POD), real]);
    expect(res.code).toBe(0);
    expect(await readFile(path.join(real, "harbour.md"), "utf8")).toContain("confirmed: {hash: ");
    expect(res.out).toContain("1 confirmed, 0 objection(s), 0 picks update(s) in 1 file(s)");
    expect(res.out.split("\n").at(-1)).toMatch(/^next: the bank must be published .* Only after that, take the export's confirm/);
  });

  test("a laptop export goes into a scratch copy; --dry-run writes nothing", async () => {
    const scratch = await bankAt(path.join(base, "scratch", "quiz"));
    const exp = await exportFile(LAPTOP);
    const dry = await run([exp, scratch, "--dry-run"]);
    expect(dry.code).toBe(0);
    expect(dry.out).toContain("(dry run: nothing written)");
    expect(await readFile(path.join(scratch, "harbour.md"), "utf8")).toBe(TEXT);
    expect((await run([exp, scratch])).code).toBe(0);
    expect(await readFile(path.join(scratch, "harbour.md"), "utf8")).toContain("confirmed: {hash: ");
  });

  test("a block the writer cannot edit is refused alone: the other file is written, the exit code is 1, and the last line holds the confirm back", async () => {
    const dir = await bankAt(path.join(base, "scratch", "quiz"));
    const bad = quizBankFile([quizBlock({ id: "b", extra: '"confirmed": {hash: 0000000000000000, group: fag, date: 2026-12-01, verdicts: 1}' })]);
    await writeFile(path.join(dir, "bad.md"), bad);
    const bank = [...parseBankFile("harbour.md", TEXT).questions, ...parseBankFile("bad.md", bad).questions];
    const rows = bank.map((q, i) => ({
      id: `00000000-0000-4000-8000-00000000001${i}`,
      revision: 1,
      bankFile: q.file,
      questionId: q.id,
      questionHash: q.hash,
      verdict: "stemmer",
      pickedOption: null,
      comment: "",
      authorName: `Person ${i}`,
      authorGroups: ["fag"],
      updatedAt: 0,
    }));
    const file = path.join(base, "export-two.md");
    await writeFile(file, formatQuizExport(buildQuizExport({ wiki: "w", exportedAt: Date.parse("2026-12-13T11:00:00Z"), instance: LAPTOP, rows, bank, storedObjections: new Map() })));
    const res = await run([file, dir]);
    expect(res.code).toBe(1);
    expect(res.err).toContain("quiz-confirm: refused bad.md [b]: the edit changed the question; nothing written for it");
    expect(await readFile(path.join(dir, "bad.md"), "utf8")).toBe(bad);
    expect(await readFile(path.join(dir, "harbour.md"), "utf8")).toContain("confirmed: {hash: ");
    expect(res.out).toContain("1 confirmed, 0 objection(s), 0 picks update(s) in 1 file(s); 1 question(s) refused");
    expect(res.out).not.toContain("next: the bank must be published");
    expect(res.out.split("\n").at(-1)).toMatch(/^next: do NOT take the export's confirm yet/);
  });

  test("usage, and a file that is not an export", async () => {
    expect((await run([])).code).toBe(2);
    const junk = path.join(base, "junk.md");
    await writeFile(junk, "# not an export\n");
    const res = await run([junk, await bankAt(path.join(base, "b"))]);
    expect(res.code).toBe(1);
    expect(res.err).toContain("not a quiz export");
  });
});
