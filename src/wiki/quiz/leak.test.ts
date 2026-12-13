/**
 * The bank's distractors never reach a model reader (plan muninn-fag-quiz,
 * D4). A canary phrase sits in a synthetic bank beside a wiki in one git repo,
 * the shape of huginn-nav (`wiki/` and `quiz/` side by side). Each reader that
 * is scoped to the wiki root must miss it: the index's page list and its
 * scan, research `wiki_grep`, and the Discuss snapshot's file lists. The
 * positive controls prove the canary is there to be found: `wiki_grep` over
 * the repo root and the quiz's own reader both see it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { wikiSnapshotFiles } from "../../ai/snapshots.ts";
import { wikiGrepTool } from "../../research/wiki-tools.ts";
import { realGit } from "../decision-triage/git.ts";
import { __resetWikiCacheForTest, getWikiIndex, scanWikiRelPaths } from "../store.ts";
import { trackedFiles } from "../tracked-files.ts";
import { testTempDir } from "../../test/temp-dir.ts";
import { QUIZ_FIXTURE_PAGE, QUIZ_FIXTURE_PAGE_REL, quizBankFile, quizBlock } from "../../test/quiz-fixture.ts";
import { readQuizBank } from "./read.ts";

const CANARY = "Quokka-Lantern-7731";

let repo = "";
let wiki = "";
let bank = "";

beforeAll(async () => {
  repo = await realpath(await testTempDir(path.join(tmpdir(), "muninn-quiz-leak-")));
  wiki = path.join(repo, "wiki");
  bank = path.join(repo, "quiz");
  await mkdir(path.join(wiki, "concepts"), { recursive: true });
  await mkdir(bank, { recursive: true });
  await writeFile(path.join(wiki, QUIZ_FIXTURE_PAGE_REL), QUIZ_FIXTURE_PAGE);
  await writeFile(path.join(wiki, "index.md"), "# Index\n\n- [[Harbour fees]]\n");
  const distractor = quizBlock({ id: "canary" }).replace("  - text: No fee", `  - text: No fee, ${CANARY}`);
  await writeFile(path.join(bank, "harbour.md"), quizBankFile([distractor]));
  const git = (...a: string[]) => realGit(repo, ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a]);
  await git("init", "-q", "-b", "main");
  await git("add", "-A");
  const res = await git("commit", "-q", "-m", "wiki and bank");
  if (!res.ok) throw new Error(res.stderr);
  __resetWikiCacheForTest();
});

afterAll(async () => {
  __resetWikiCacheForTest();
  await rm(repo, { recursive: true, force: true });
});

describe("a canary in the bank", () => {
  test("is in the bank: the quiz's own reader sees it (positive control)", async () => {
    const read = await readQuizBank(bank);
    if (read.state !== "ok") throw new Error(read.state);
    expect(JSON.stringify(read.questions)).toContain(CANARY);
  });

  test("wiki_grep over the repo root finds it, so a tracked file is searchable (positive control)", async () => {
    const res = await wikiGrepTool([{ name: "repo", root: repo }], { pattern: CANARY }, { isReadonlyRoot: () => false });
    expect(res.content[0]!.text).toContain("quiz/harbour.md");
  });

  test("never reaches research wiki_grep over the wiki", async () => {
    const res = await wikiGrepTool([{ name: "fag", root: wiki }], { pattern: CANARY }, { isReadonlyRoot: () => false });
    expect(res.content[0]!.text).toStartWith("No tracked file");
  });

  test("never reaches the Discuss snapshot or the tracked-file list", async () => {
    const snap = await wikiSnapshotFiles(wiki);
    expect(snap).toEqual(["concepts/Harbour fees.md", "index.md"]);
    const tracked = await trackedFiles(wiki);
    if (!tracked.ok) throw new Error(tracked.error);
    expect(tracked.files).toEqual(["concepts/Harbour fees.md", "index.md"]);
    for (const f of snap) expect(await readFile(path.join(wiki, f), "utf8")).not.toContain(CANARY);
  });

  test("never reaches the page list or the index scan", async () => {
    expect(await scanWikiRelPaths(wiki, [])).toEqual(["concepts/Harbour fees.md", "index.md"]);
    const index = await getWikiIndex({ root: wiki });
    expect(index).not.toBeNull();
    expect(JSON.stringify(index!.pages)).not.toContain(CANARY);
    expect(index!.pages.map((p) => p.relPath).sort()).toEqual(["concepts/Harbour fees.md", "index.md"]);
  });
});
