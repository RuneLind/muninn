/**
 * Lint a fag quiz bank against the wiki its questions rest on (plan
 * muninn-fag-quiz, P1).
 *
 *   bun scripts/quiz-lint.ts <bank dir> <wiki root>
 *
 * A script, so the publisher can run it on the built copy (P3b). Two kinds of
 * finding; the exit code reflects errors only (1 with any error, else 0;
 * 2 for a usage problem, a bank that cannot be read, or a bank inside the
 * wiki root, which D4 refuses — `quizBankPlacementProblem`):
 *
 *  - **error:** a malformed block (not YAML, a field missing, two ids alike);
 *    no option marked right outside «fag must decide» (`fag_decides: true`);
 *    a `rests_on` page outside the published set (`concepts/`, `entities/`,
 *    `analyses/`, no `Lint …` page).
 *  - **warning:** a quote not found in its page under D5's normal form; a
 *    missing `rests_on` page; a stale `confirmed:` (its hash is not the
 *    question's current hash); a quote holding a code or asset reference,
 *    which the pod copy rewrites, so it would not be found there.
 *
 * Each finding names the bank file, a line (the block's; a YAML error names its
 * own line) and the question id when known, never the question's text.
 */
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { quoteOccurs } from "../src/wiki/quiz/normalise.ts";
import { quizBankPlacementProblem } from "../src/wiki/quiz/placement.ts";
import { readQuizBank, readRestsOnPage, unpublishedPageReason } from "../src/wiki/quiz/read.ts";

export interface QuizLintFinding {
  level: "error" | "warning";
  file: string;
  line: number;
  id: string | null;
  message: string;
}

/** A quote with a code reference (a code span, a source-file path) or an
 *  asset reference: D5 keeps those out of a quote. */
export function quoteReferenceProblem(quote: string): string | null {
  if (/`/.test(quote)) return "the quote holds a code span";
  if (/(^|[^\w])assets[/\\]/i.test(quote) || /\.(png|jpe?g|gif|svg|webp|pdf)\b/i.test(quote)) return "the quote holds an asset reference";
  if (/[\w-]+\.(kt|java|ts|tsx|js|py|sql|xml|ya?ml|json|hbs|kts|gradle)(:\d+)?\b/.test(quote)) return "the quote holds a code reference";
  return null;
}

export async function lintQuizBank(bankDir: string, wikiRoot: string): Promise<{ findings: QuizLintFinding[]; questions: number; files: number } | { unreadable: string }> {
  const misplaced = quizBankPlacementProblem(bankDir, [wikiRoot]);
  if (misplaced) return { unreadable: `${misplaced}: ${bankDir}` };
  const bank = await readQuizBank(bankDir);
  if (bank.state === "loading") return { unreadable: `no bank directory at ${bankDir}` };
  if (bank.state === "error") return { unreadable: `${bank.error}: ${bankDir}` };
  const findings: QuizLintFinding[] = bank.problems.map((p) => ({ level: "error", ...p }));
  for (const q of bank.questions) {
    const at = { file: q.file, line: q.line, id: q.id };
    const unpublished = unpublishedPageReason(q.restsOn.page);
    if (unpublished) {
      findings.push({ level: "error", ...at, message: `rests_on page ${unpublished}` });
    } else {
      const body = await readRestsOnPage(wikiRoot, q.restsOn.page);
      if (body === null) findings.push({ level: "warning", ...at, message: `rests_on page "${q.restsOn.page}" is missing` });
      else if (!quoteOccurs(q.restsOn.quote, body)) findings.push({ level: "warning", ...at, message: `the rests_on quote is not found in "${q.restsOn.page}"` });
    }
    const ref = quoteReferenceProblem(q.restsOn.quote);
    if (ref) findings.push({ level: "warning", ...at, message: ref });
    if (q.confirmed && q.confirmed.hash !== q.hash) {
      findings.push({ level: "warning", ...at, message: `confirmed: is stale (hash ${q.confirmed.hash}, current ${q.hash})` });
    }
  }
  findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return { findings, questions: bank.questions.length, files: bank.files.length };
}

async function main(argv: string[]): Promise<number> {
  if (argv.length !== 2) {
    console.error("usage: bun scripts/quiz-lint.ts <bank dir> <wiki root>");
    return 2;
  }
  const [bankDir, wikiRoot] = argv.map((a) => path.resolve(a!)) as [string, string];
  if (!existsSync(wikiRoot) || !statSync(wikiRoot).isDirectory()) {
    console.error(`quiz-lint: no wiki root at ${wikiRoot}`);
    return 2;
  }
  const res = await lintQuizBank(bankDir, wikiRoot);
  if ("unreadable" in res) {
    console.error(`quiz-lint: ${res.unreadable}`);
    return 2;
  }
  for (const f of res.findings) console.log(`${f.level.padEnd(7)} ${f.file}:${f.line}${f.id ? ` [${f.id}]` : ""} ${f.message}`);
  const errors = res.findings.filter((f) => f.level === "error").length;
  const warnings = res.findings.length - errors;
  console.log(`${res.questions} question(s) in ${res.files} file(s): ${errors} error(s), ${warnings} warning(s)`);
  return errors > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
