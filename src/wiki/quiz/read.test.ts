import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDir } from "../../test/temp-dir.ts";
import { QUIZ_FIXTURE_PAGE, QUIZ_FIXTURE_PAGE_REL, quizBankFile, quizBlock } from "../../test/quiz-fixture.ts";
import { parseBankFile } from "./bank.ts";
import { evaluateQuiz, questionsForViewer } from "./evaluate.ts";
import { quizBankPlacementProblem, readQuizBank, readRestsOnPage, unpublishedPageReason } from "./read.ts";

let base = "";
let wiki = "";
let bank = "";

beforeEach(async () => {
  base = await testTempDir(path.join(tmpdir(), "muninn-quiz-read-"));
  wiki = path.join(base, "wiki");
  bank = path.join(base, "quiz");
  await mkdir(path.join(wiki, "concepts"), { recursive: true });
  await writeFile(path.join(wiki, QUIZ_FIXTURE_PAGE_REL), QUIZ_FIXTURE_PAGE);
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("readQuizBank", () => {
  test("a bank directory that does not exist yet reads as loading", async () => {
    expect(await readQuizBank(bank)).toEqual({ state: "loading" });
  });

  test(".md files at the top only; dot files, other extensions, folders and symlinks are skipped", async () => {
    await mkdir(path.join(bank, "sub"), { recursive: true });
    const text = (id: string) => quizBankFile([quizBlock({ id })]);
    await writeFile(path.join(bank, "harbour.md"), text("kept"));
    await writeFile(path.join(bank, ".hidden.md"), text("dot"));
    await writeFile(path.join(bank, "notes.txt"), text("txt"));
    await writeFile(path.join(bank, "sub", "nested.md"), text("nested"));
    await writeFile(path.join(base, "outside.md"), text("outside"));
    await symlink(path.join(base, "outside.md"), path.join(bank, "link.md"));
    const read = await readQuizBank(bank);
    if (read.state !== "ok") throw new Error(read.state);
    expect(read.files).toEqual(["harbour.md"]);
    expect(read.questions.map((q) => q.id)).toEqual(["kept"]);
  });
});

describe("rests_on pages (D5)", () => {
  test("the published set: concepts/, entities/, analyses/, .md, no Lint page", () => {
    expect(unpublishedPageReason("concepts/A.md")).toBeNull();
    expect(unpublishedPageReason("entities/B.md")).toBeNull();
    expect(unpublishedPageReason("analyses/C.md")).toBeNull();
    for (const p of ["sources/A.md", "index.md", "concepts/sub/A.md", "concepts/A.mdx", "analyses/Lint 2026-12-01.md", "../concepts/A.md", "concepts/.md"]) {
      expect(unpublishedPageReason(p), p).not.toBeNull();
    }
  });

  test("a page is read without its frontmatter; a missing or escaping page is null", async () => {
    expect(await readRestsOnPage(wiki, QUIZ_FIXTURE_PAGE_REL)).toStartWith("# Harbour fees");
    expect(await readRestsOnPage(wiki, "concepts/Missing.md")).toBeNull();
    await writeFile(path.join(base, "secret.md"), "outside");
    await symlink(path.join(base, "secret.md"), path.join(wiki, "concepts", "Escape.md"));
    expect(await readRestsOnPage(wiki, "concepts/Escape.md")).toBeNull();
  });
});

describe("evaluateQuiz and questionsForViewer", () => {
  async function evaluated() {
    // The confirmed question's hash is its own, read back from a first parse.
    const draft = parseBankFile("h.md", quizBankFile([quizBlock({ id: "ok" })])).questions[0]!;
    const blocks = [
      quizBlock({ id: "ok", confirmedHash: draft.hash }),
      quizBlock({ id: "draft" }),
      quizBlock({ id: "stale", confirmedHash: "0000000000000000" }),
      quizBlock({ id: "objected", confirmedHash: draft.hash, objectionHash: draft.hash }),
      quizBlock({ id: "altered", confirmedHash: draft.hash, quote: "A ferry always pays the full fee." }),
      quizBlock({ id: "gone", confirmedHash: draft.hash, page: "concepts/Missing.md" }),
      quizBlock({ id: "unpublished", confirmedHash: draft.hash, page: "sources/Harbour fees.md" }),
      quizBlock({ id: "decide", fagDecides: true }),
      quizBlock({ id: "dev", audience: "utvikler" }),
    ];
    const { questions } = parseBankFile("h.md", quizBankFile(blocks));
    // `altered`'s hash differs (its quote is part of the hash), so its confirmation is stale too;
    // the page check comes first.
    const states = await evaluateQuiz(questions, (p) => readRestsOnPage(wiki, p));
    return { questions, states };
  }

  test("each question's status, first rule wins; only a confirmed one is in Øv", async () => {
    const { questions, states } = await evaluated();
    expect(Object.fromEntries(questions.map((q) => [q.id, states.get(q)!.status]))).toEqual({
      ok: "confirmed",
      draft: "draft",
      stale: "stale",
      objected: "objection",
      altered: "page-changed",
      gone: "page-changed",
      unpublished: "page-changed",
      decide: "fag-decides",
      dev: "draft",
    });
    expect(questions.filter((q) => states.get(q)!.ov).map((q) => q.id)).toEqual(["ok"]);
  });

  test("a viewer in no group gets only the Øv set", async () => {
    const { questions, states } = await evaluated();
    const views = questionsForViewer(questions, states, []);
    expect(views.map((v) => [v.id, v.ov, v.kontroll])).toEqual([["ok", true, false]]);
  });

  test("a fag member gets the fag Kontroll set plus the Øv set; an utvikler member the utvikler set plus Øv", async () => {
    const { questions, states } = await evaluated();
    expect(questionsForViewer(questions, states, ["fag"]).map((v) => v.id)).toEqual([
      "ok", "draft", "stale", "objected", "altered", "gone", "unpublished", "decide",
    ]);
    expect(questionsForViewer(questions, states, ["utvikler"]).map((v) => [v.id, v.kontroll])).toEqual([
      ["ok", false],
      ["dev", true],
    ]);
  });
});

describe("quizBankPlacementProblem (D4)", () => {
  test("at or under a root is refused, a dot-folder directly below it and a sibling are not", () => {
    const roots = ["/w/fag", "/w/other/"];
    for (const bad of ["/w/fag", "/w/fag/bank", "/w/fag/concepts/.quiz", "/w/other/x/../bank", "/w/fag/./bank/"]) {
      expect(quizBankPlacementProblem(bad, roots)).toContain("inside a wiki root");
    }
    for (const ok of ["/w/fag/.quiz", "/w/fag/.quiz/sub", "/w/quiz", "/w/fag-quiz", "/elsewhere"]) {
      expect(quizBankPlacementProblem(ok, roots)).toBeNull();
    }
  });

  test("compares through realpath: a symlinked spelling of the root is the root", async () => {
    const base = await testTempDir(path.join(tmpdir(), "muninn-quiz-place-"));
    try {
      await mkdir(path.join(base, "wiki"));
      await symlink(path.join(base, "wiki"), path.join(base, "link"));
      expect(quizBankPlacementProblem(path.join(base, "link", "bank"), [path.join(base, "wiki")])).toContain("inside a wiki root");
      expect(quizBankPlacementProblem(path.join(base, "wiki", "bank"), [path.join(base, "link")])).toContain("inside a wiki root");
      expect(quizBankPlacementProblem(path.join(base, "link", ".quiz"), [path.join(base, "wiki")])).toBeNull();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
