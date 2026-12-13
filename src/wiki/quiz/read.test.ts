import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { testTempDir } from "../../test/temp-dir.ts";
import { QUIZ_FIXTURE_PAGE, QUIZ_FIXTURE_PAGE_REL, quizBankFile, quizBlock } from "../../test/quiz-fixture.ts";
import { validateMirrorRelPath } from "../bucket-mirror.ts";
import { parseBankFile } from "./bank.ts";
import { evaluateQuiz, questionsForViewer } from "./evaluate.ts";
import { QUIZ_BANK_FILE_MAX_BYTES, readQuizBank, readRestsOnPage, unpublishedPageReason } from "./read.ts";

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

  test("only what the pod mirror admits is read; every other entry is a reported problem", async () => {
    await mkdir(path.join(bank, "sub"), { recursive: true });
    const text = (id: string) => quizBankFile([quizBlock({ id })]);
    await writeFile(path.join(bank, "a.md"), text("kept"));
    await writeFile(path.join(bank, "Upper.MD"), text("upper"));
    await writeFile(path.join(bank, ".hidden.md"), text("dot"));
    await writeFile(path.join(bank, "notes.txt"), text("txt"));
    await writeFile(path.join(bank, "big.md"), text("big") + "x".repeat(QUIZ_BANK_FILE_MAX_BYTES));
    await writeFile(path.join(bank, "sub", "nested.md"), text("nested"));
    await writeFile(path.join(base, "outside.md"), text("outside"));
    await symlink(path.join(base, "outside.md"), path.join(bank, "link.md"));
    // The mirror's own in-flight download is not a problem: it is renamed into place.
    await writeFile(path.join(bank, ".a.md.bmtmp-00000000-0000-0000-0000-000000000000"), "partial");
    const read = await readQuizBank(bank);
    if (read.state !== "ok") throw new Error(read.state);
    expect(read.files).toEqual(["a.md"]);
    expect(read.questions.map((q) => q.id)).toEqual(["kept"]);
    expect(read.problems.map((p) => [p.file, p.line, p.id])).toEqual([
      [".hidden.md", 0, null],
      ["Upper.MD", 0, null],
      ["big.md", 0, null],
      ["link.md", 0, null],
      ["notes.txt", 0, null],
      ["sub", 0, null],
    ]);
    const msg = Object.fromEntries(read.problems.map((p) => [p.file, p.message]));
    expect(msg[".hidden.md"]).toContain("dot file");
    expect(msg["Upper.MD"]).toContain('lowercase ".md"');
    expect(msg["big.md"]).toContain("bytes");
    expect(msg["link.md"]).toContain("symlink");
    expect(msg["sub"]).toContain("folder");
  });

  test("a bank root that is a symlink to a directory is read; a symlink inside it is still a problem", async () => {
    const real = path.join(base, "scratch-bank");
    await mkdir(real);
    await writeFile(path.join(real, "a.md"), quizBankFile([quizBlock({ id: "kept" })]));
    await writeFile(path.join(base, "outside.md"), quizBankFile([quizBlock({ id: "outside" })]));
    await symlink(path.join(base, "outside.md"), path.join(real, "link.md"));
    await symlink(real, bank);
    const read = await readQuizBank(bank);
    if (read.state !== "ok") throw new Error(JSON.stringify(read));
    expect(read.files).toEqual(["a.md"]);
    expect(read.questions.map((q) => q.id)).toEqual(["kept"]);
    expect(read.problems.map((p) => [p.file, p.message])).toEqual([["link.md", "a symlink is not read"]]);
  });

  test("a bank root symlinked to a file is still not a directory", async () => {
    await writeFile(path.join(base, "file.md"), "x");
    await symlink(path.join(base, "file.md"), bank);
    expect(await readQuizBank(bank)).toEqual({ state: "error", error: "the bank path is not a directory" });
  });

  test("a name is read exactly when the pod's bucket mirror carries it into .quiz/", async () => {
    // One name per class. Each is made on disk where the platform allows it and
    // read through readQuizBank; a name it refuses is checked at the predicate level.
    const classes: Record<string, string> = {
      plain: "a.md",
      unicode: "ø.md",
      case: "Upper.MD",
      extension: "notes.txt",
      dot: ".hidden.md",
      temp: `.a.md.bmtmp-${randomUUID()}`,
      backslash: "a\\b.md",
      newline: "a\nb.md",
      tab: "a\tb.md",
      del: "a\x7fb.md",
      lineSeparator: "a\u2028b.md",
      bidiOverride: "a\u202eb.md",
      segmentBytes: "Å".repeat(105) + ".md",
    };
    expect(Buffer.byteLength(classes.segmentBytes!)).toBe(213);
    await mkdir(bank, { recursive: true });
    const made: string[] = [];
    for (const name of Object.values(classes)) {
      try {
        await writeFile(path.join(bank, name), quizBankFile([quizBlock({ id: `q${made.length}` })]));
        made.push(name);
      } catch {
        // not creatable here: covered by the predicate-level check below
      }
    }
    await mkdir(path.join(bank, "sub"));
    await writeFile(path.join(bank, "sub", "x.md"), quizBankFile([quizBlock({ id: "nested" })]));
    const read = await readQuizBank(bank);
    if (read.state !== "ok") throw new Error(read.state);
    const mirrored = (name: string) => "relPath" in validateMirrorRelPath(`.quiz/${name}`);
    for (const name of made) expect(read.files.includes(name), JSON.stringify(name)).toBe(mirrored(name));
    expect(mirrored("sub/x.md")).toBe(false);
    expect(read.files).toEqual(["a.md", "ø.md"]);
    // Every created name the reader does not read is a reported problem, except the mirror's own temp file.
    const reported = new Set(read.problems.map((p) => p.file));
    for (const name of made) {
      if (!read.files.includes(name) && name !== classes.temp) expect(reported.has(name), JSON.stringify(name)).toBe(true);
    }
    expect(reported.has(classes.temp!)).toBe(false);
    // The classes the reader accepts and the mirror refuses, at the predicate level.
    for (const k of ["backslash", "newline", "tab", "del", "lineSeparator", "bidiOverride", "segmentBytes"]) {
      expect(mirrored(classes[k]!), k).toBe(false);
    }
  });

  test("only the mirror's real temp name is skipped silently; a look-alike is a dot-file problem", async () => {
    await mkdir(bank, { recursive: true });
    const temp = `.a.md.bmtmp-${randomUUID()}`;
    await writeFile(path.join(bank, temp), "partial");
    await writeFile(path.join(bank, ".x.bmtmp-real.md"), quizBankFile([quizBlock({ id: "lookalike" })]));
    const read = await readQuizBank(bank);
    if (read.state !== "ok") throw new Error(read.state);
    expect(read.problems.map((p) => [p.file, p.message])).toEqual([[".x.bmtmp-real.md", "a dot file is not part of the bank"]]);
  });

  test("a missing bank directory is loading while the wiki has no pages, an empty bank once it has", async () => {
    expect(await readQuizBank(bank, { wikiHasPages: async () => false })).toEqual({ state: "loading" });
    expect(await readQuizBank(bank, { wikiHasPages: async () => true })).toEqual({ state: "ok", files: [], questions: [], problems: [] });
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

  test("a page is found by its exact on-disk name: a case-only spelling is missing, as on the pod", async () => {
    const nfc = "concepts/Årsavregning.md".normalize("NFC");
    await writeFile(path.join(wiki, nfc), "# Årsavregning\n");
    expect(await readRestsOnPage(wiki, nfc)).toStartWith("# Årsavregning");
    expect(await readRestsOnPage(wiki, "concepts/årsavregning.md")).toBeNull();
  });

  test("an NFD-only spelling of a page's name is missing too", async () => {
    const nfc = "concepts/Årsavregning.md".normalize("NFC");
    await writeFile(path.join(wiki, nfc), "# Årsavregning\n");
    expect(nfc.normalize("NFD")).not.toBe(nfc);
    expect(await readRestsOnPage(wiki, nfc.normalize("NFD"))).toBeNull();
  });
});

describe("rests_on and the publisher's NFC names", () => {
  test("an NFD-named file is found by its NFC spelling; the NFD spelling is refused and a case variant is missing", async () => {
    const nfc = "concepts/Årsavregning.md".normalize("NFC");
    const nfd = nfc.normalize("NFD");
    expect(nfd).not.toBe(nfc);
    await writeFile(path.join(wiki, nfd), "# Årsavregning\n");
    expect(await readRestsOnPage(wiki, nfc)).toStartWith("# Årsavregning");
    expect(unpublishedPageReason(nfd)).toContain("NFC");
    expect(await readRestsOnPage(wiki, nfd)).toBeNull();
    expect(await readRestsOnPage(wiki, "concepts/årsavregning.md".normalize("NFC"))).toBeNull();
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
