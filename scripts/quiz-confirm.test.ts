/**
 * `scripts/quiz-confirm.ts` end to end on scratch directories: D8's refusal of
 * a non-pod export for `huginn-nav/quiz/` (by its spelling and through a
 * symlink), a laptop export into a scratch copy, `--dry-run`, and the closing
 * line that says the bank must be published before the export's confirm. The
 * rules themselves are pinned in `src/wiki/quiz/confirm.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDir } from "../src/test/temp-dir.ts";
import { quizBankFile, quizBlock } from "../src/test/quiz-fixture.ts";
import { parseBankFile } from "../src/wiki/quiz/bank.ts";
import { buildQuizExport, formatQuizExport, parseQuizExport, type QuizExportInstance } from "../src/wiki/quiz/export.ts";
import { runProc } from "../src/utils/run-proc.ts";
import { exportRefusal, isRealQuizBank, main } from "./quiz-confirm.ts";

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

async function testGit(cwd: string, ...args: string[]) {
  const r = await runProc(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], 15_000, "test git", { processGroup: true });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** A PATH whose `git` is this script (none when null), plus /bin for sh and sleep. */
async function fakeGitPath(name: string, body: string | null): Promise<string> {
  const dir = path.join(base, name);
  await mkdir(dir, { recursive: true });
  if (body !== null) {
    await writeFile(path.join(dir, "git"), `#!/bin/sh\n${body}\n`);
    await chmod(path.join(dir, "git"), 0o755);
  }
  return `${dir}:/bin`;
}

/** The script in its own process, with `extra` over this process's env. */
async function script(args: string[], extra: Record<string, string>) {
  const r = await runProc([process.execPath, path.join(import.meta.dir, "quiz-confirm.ts"), ...args], 25_000, "quiz-confirm script", {
    processGroup: true,
    env: { ...process.env, ...extra },
  });
  return { code: r.exitCode, out: r.stdout, err: r.stderr };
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

  test("git is asked about the bank's own repository: GIT_DIR, GIT_WORK_TREE and GIT_CEILING_DIRECTORIES in the script's env are not passed on", async () => {
    const repo = path.join(base, "huginn-nav");
    await mkdir(repo, { recursive: true });
    await testGit(repo, "init", "-q");
    await testGit(repo, "commit", "-q", "--allow-empty", "-m", "init");
    const worktree = path.join(base, "bank-worktree");
    await testGit(repo, "worktree", "add", "-q", "-b", "quiz-bank", worktree);
    const bank = await bankAt(path.join(worktree, "quiz"));
    const other = path.join(base, "other-repo");
    await mkdir(other, { recursive: true });
    await testGit(other, "init", "-q");
    const laptop = await exportFile(LAPTOP);
    const redirected = await script([laptop, bank], { GIT_DIR: path.join(other, ".git"), GIT_WORK_TREE: other });
    expect(redirected.code).toBe(1);
    expect(redirected.err).toContain("is the real bank (huginn-nav/quiz), and this export is not from the pod");
    expect(await readFile(path.join(bank, "harbour.md"), "utf8")).toBe(TEXT);
    // A ceiling at the worktree would make git answer "not a git repository".
    const ceiling = await script([laptop, bank, "--dry-run"], { GIT_CEILING_DIRECTORIES: worktree });
    expect(ceiling.code).toBe(1);
    expect(ceiling.err).toContain("is the real bank (huginn-nav/quiz), and this export is not from the pod");
  }, 20_000);

  test("when git cannot answer (missing, failing, too old), a non-pod export is refused; a pod export and 'not a repository' are not", async () => {
    const laptop = await exportFile(LAPTOP);
    const pod = await exportFile(POD);
    const bank = await bankAt(path.join(base, "plain", "quiz"));
    const cases: [string, string | null][] = [
      ["missing", null],
      ["fails", "echo 'fatal: something else' >&2; exit 128"],
      ["old", "echo '--path-format=absolute'; echo .git"],
    ];
    for (const [name, body] of cases) {
      const env = { PATH: await fakeGitPath(`git-${name}`, body) };
      const res = await script([laptop, bank, "--dry-run"], env);
      expect(res.code, name).toBe(1);
      expect(res.err, name).toContain("cannot tell whether");
      expect((await script([pod, bank, "--dry-run"], env)).code, name).toBe(0);
    }
    // Git's own words are read, so git runs in the C locale whatever the caller's is.
    const noRepoBody = `[ "$LC_ALL" = C ] && echo 'fatal: not a git repository (or any of the parent directories): .git' >&2 || echo 'fatal: ikke et git-depot' >&2; exit 128`;
    const noRepo = { PATH: await fakeGitPath("git-norepo", noRepoBody), LC_ALL: "nb_NO.UTF-8" };
    expect((await script([laptop, bank, "--dry-run"], noRepo)).code).toBe(0);
  }, 30_000);

  test("a git that hangs is cut off at the timeout, and the non-pod export is refused", async () => {
    const exp = parseQuizExport(await readFile(await exportFile(LAPTOP), "utf8"));
    const bank = await bankAt(path.join(base, "plain", "quiz"));
    const env = { ...process.env, PATH: await fakeGitPath("git-hangs", "exec sleep 30") };
    const started = Date.now();
    const refusal = await exportRefusal(exp, bank, { gitTimeoutMs: 300, env });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(refusal).toContain("cannot tell whether");
  }, 20_000);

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
