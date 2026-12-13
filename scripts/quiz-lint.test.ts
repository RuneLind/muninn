/**
 * `scripts/quiz-lint.ts` (plan muninn-fag-quiz, P1): the error/warning split
 * and the exit code, which reflects errors only. Synthetic bank and wiki.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseBankFile } from "../src/wiki/quiz/bank.ts";
import { QUIZ_BANK_FILE_MAX_BYTES } from "../src/wiki/quiz/read.ts";
import { testTempDir } from "../src/test/temp-dir.ts";
import { QUIZ_FIXTURE_PAGE, QUIZ_FIXTURE_PAGE_REL, quizBankFile, quizBlock } from "../src/test/quiz-fixture.ts";
import { lintQuizBank, quoteReferenceProblem } from "./quiz-lint.ts";

let base = "";
let wiki = "";

async function bankWith(name: string, blocks: string[]): Promise<string> {
  const dir = path.join(base, name);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "harbour.md"), quizBankFile(blocks));
  return dir;
}

async function run(dir: string): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(["bun", path.join(import.meta.dir, "quiz-lint.ts"), dir, wiki], { stdout: "pipe", stderr: "pipe", detached: true });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, out: out + err };
}

beforeAll(async () => {
  base = await testTempDir(path.join(tmpdir(), "muninn-quiz-lint-"));
  wiki = path.join(base, "wiki");
  await mkdir(path.join(wiki, "concepts"), { recursive: true });
  await writeFile(path.join(wiki, QUIZ_FIXTURE_PAGE_REL), QUIZ_FIXTURE_PAGE);
});
afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("quiz-lint", () => {
  test("warnings only: a quote not found, a missing page, a stale confirmed:, a code reference — exit 0", async () => {
    const hash = parseBankFile("h.md", quizBankFile([quizBlock({ id: "x" })])).questions[0]!.hash;
    const dir = await bankWith("warn", [
      quizBlock({ id: "clean", confirmedHash: hash }),
      quizBlock({ id: "altered", quote: "A ferry always pays the full fee." }),
      quizBlock({ id: "missing", page: "concepts/Missing.md" }),
      quizBlock({ id: "stale", confirmedHash: "0000000000000000" }),
      quizBlock({ id: "code", quote: "Set in `Fees.kt`." }),
      quizBlock({ id: "decide", fagDecides: true }),
    ]);
    const res = await lintQuizBank(dir, wiki);
    if ("unreadable" in res) throw new Error(res.unreadable);
    expect(res.findings.map((f) => [f.level, f.id, f.message])).toEqual([
      ["warning", "altered", 'the rests_on quote is not found in "concepts/Harbour fees.md"'],
      ["warning", "missing", 'rests_on page "concepts/Missing.md" is missing'],
      ["warning", "stale", `confirmed: is stale (hash 0000000000000000, current ${hash})`],
      ["warning", "code", 'the rests_on quote is not found in "concepts/Harbour fees.md"'],
      ["warning", "code", "the quote holds a code span"],
    ]);
    const { code, out } = await run(dir);
    expect(code).toBe(0);
    expect(out).toContain("6 question(s) in 1 file(s): 0 error(s), 5 warning(s)");
  });

  test("errors: a malformed block, no right option outside fag_decides, an unpublished page — exit 1", async () => {
    const dir = await bankWith("err", [
      quizBlock({ id: "fine" }),
      "```quiz\nid: only-an-id\n```",
      quizBlock({ id: "no-key" }).replace("\n    right: true", ""),
      quizBlock({ id: "lint-page", page: "analyses/Lint 2026-12-01.md" }),
      quizBlock({ id: "sources", page: "sources/Harbour fees.md" }),
    ]);
    const res = await lintQuizBank(dir, wiki);
    if ("unreadable" in res) throw new Error(res.unreadable);
    expect(res.findings.filter((f) => f.level === "error").map((f) => f.id)).toEqual(["only-an-id", "no-key", "lint-page", "sources"]);
    const { code, out } = await run(dir);
    expect(code).toBe(1);
    expect(out).toContain("3 question(s) in 1 file(s): 4 error(s), 0 warning(s)");
    expect(out).not.toContain("four-hour stay");
  });

  test("a bank entry the pod mirror would not carry is an error — exit 1; a plain a.md beside it still parses", async () => {
    const dir = path.join(base, "entries");
    await mkdir(path.join(dir, "sub"), { recursive: true });
    const text = (id: string) => quizBankFile([quizBlock({ id })]);
    await writeFile(path.join(dir, "a.md"), text("plain"));
    await writeFile(path.join(dir, "x.MD"), text("upper"));
    await writeFile(path.join(dir, "big.md"), text("big") + "x".repeat(QUIZ_BANK_FILE_MAX_BYTES));
    await writeFile(path.join(base, "linked.md"), text("linked"));
    await symlink(path.join(base, "linked.md"), path.join(dir, "link.md"));
    await writeFile(path.join(dir, "sub", "nested.md"), text("nested"));
    await writeFile(path.join(dir, ".dot.md"), text("dot"));
    const res = await lintQuizBank(dir, wiki);
    if ("unreadable" in res) throw new Error(res.unreadable);
    expect(res.questions).toBe(1);
    expect(res.findings.filter((f) => f.level === "error").map((f) => f.file).sort()).toEqual([".dot.md", "big.md", "link.md", "sub", "x.MD"]);
    const { code, out } = await run(dir);
    expect(code).toBe(1);
    expect(out).toContain("1 question(s) in 1 file(s): 5 error(s), 0 warning(s)");
  });

  test("a bank that is not there is a usage problem — exit 2", async () => {
    expect((await run(path.join(base, "nope"))).code).toBe(2);
  });

  test("D4: a bank under the wiki root is refused — exit 2; a dot-folder of the root too (no mirror on a laptop)", async () => {
    await mkdir(path.join(wiki, "bank"), { recursive: true });
    await writeFile(path.join(wiki, "bank", "harbour.md"), quizBankFile([quizBlock({ id: "a" })]));
    const inside = await run(path.join(wiki, "bank"));
    expect(inside.code).toBe(2);
    expect(inside.out).toContain("inside a wiki root");
    expect(await lintQuizBank(path.join(wiki, "bank"), wiki)).toEqual({ unreadable: expect.stringContaining("inside a wiki root") });
    await mkdir(path.join(wiki, ".quiz"), { recursive: true });
    await writeFile(path.join(wiki, ".quiz", "harbour.md"), quizBankFile([quizBlock({ id: "a" })]));
    expect(await lintQuizBank(path.join(wiki, ".quiz"), wiki)).toEqual({ unreadable: expect.stringContaining("inside a wiki root") });
    await rm(path.join(wiki, "bank"), { recursive: true });
    await rm(path.join(wiki, ".quiz"), { recursive: true });
  });

  test("quoteReferenceProblem", () => {
    expect(quoteReferenceProblem("Plain sentence.")).toBeNull();
    expect(quoteReferenceProblem("See assets/map.png here.")).toBe("the quote holds an asset reference");
    expect(quoteReferenceProblem("In SatsFastsetter.kt:56 it is done.")).toBe("the quote holds a code reference");
  });
});
