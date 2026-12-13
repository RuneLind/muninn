/**
 * Apply a fag quiz verdict export to a bank (plan muninn-fag-quiz, P2, D8/D9).
 *
 *   bun scripts/quiz-confirm.ts <export> <bank dir> [--dry-run]
 *
 * `<export>` is the document `GET /api/wiki/quiz/export` returns as `block`,
 * or that route's whole JSON reply saved to a file. The rules are D8 and D9 as
 * `src/wiki/quiz/confirm.ts` states them: it writes or clears `confirmed:`,
 * writes `objection:` and merges `picks:`, counting `fag` members' rows on the
 * bank's current hash only.
 *
 * Only a pod export confirms the real bank (D8): a bank directory inside the
 * huginn-nav repository (any worktree or clone of it, judged by git), or one
 * that resolves to `…/huginn-nav/quiz`, takes an export only when its header
 * names profile `nais` with `NAIS_APP_NAME` and `NAIS_CLUSTER_NAME` set. A
 * laptop export goes only into a scratch copy.
 *
 * Exit: 0 done (or nothing to do), 1 refused or a check failed, 2 usage. A
 * question whose edit fails a check is refused alone (a `refused` line on
 * stderr, exit 1): the other questions are still written.
 * It ends by saying what comes next: publish the bank, THEN take the export's
 * confirm, so an objection is on the pod before its row can expire.
 */
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runProc } from "../src/utils/run-proc.ts";
import { applyQuizExport } from "../src/wiki/quiz/confirm.ts";
import { isPodExport, parseQuizExport, type QuizExport } from "../src/wiki/quiz/export.ts";
import { readQuizBank } from "../src/wiki/quiz/read.ts";

const REPO = "huginn-nav";

/** Is `dir` inside the huginn-nav repository? Its git common dir sits in a
 *  checkout named `huginn-nav` (a worktree shares its main checkout's), or is
 *  a bare `huginn-nav.git`, or its origin is the huginn-nav repo. False when
 *  git cannot run here or `dir` is not in a repository. */
async function inHuginnNavRepo(dir: string): Promise<boolean> {
  const git = async (...args: string[]) => {
    try {
      const r = await runProc(["git", "-C", dir, ...args], 10_000, "quiz-confirm git", { processGroup: true });
      return r.exitCode === 0 ? r.stdout.trim() : null;
    } catch {
      return null;
    }
  };
  const common = await git("rev-parse", "--path-format=absolute", "--git-common-dir");
  if (!common) return false;
  const name = path.basename(common) === ".git" ? path.basename(path.dirname(common)) : path.basename(common);
  if (name === REPO || name === `${REPO}.git`) return true;
  const origin = await git("remote", "get-url", "origin");
  return !!origin && new RegExp(`[/:]${REPO}(\\.git)?/?$`).test(origin);
}

/** Is this bank directory the real bank: inside the huginn-nav repository,
 *  or resolving to `…/huginn-nav/quiz`? */
export async function isRealQuizBank(dir: string): Promise<boolean> {
  let real = path.resolve(dir);
  try {
    real = realpathSync(real);
  } catch {
    /* a missing directory is judged by its spelling */
  }
  const parts = real.split(path.sep).filter(Boolean);
  if (parts.length >= 2 && parts[parts.length - 2] === REPO && parts[parts.length - 1] === "quiz") return true;
  return inHuginnNavRepo(existsSync(real) ? real : path.dirname(real));
}

/** Why this export may not go into this bank, or null. */
export async function exportRefusal(exp: QuizExport, bankDir: string): Promise<string | null> {
  if (!isPodExport(exp.instance) && (await isRealQuizBank(bankDir))) {
    const i = exp.instance;
    return (
      `refused: ${bankDir} is the real bank (huginn-nav/quiz), and this export is not from the pod ` +
      `(profile ${i.profile}, NAIS_APP_NAME ${i.naisAppName ?? "unset"}, NAIS_CLUSTER_NAME ${i.naisClusterName ?? "unset"}). ` +
      `Only a pod export confirms the real bank (D8): any directory inside the huginn-nav repository, a worktree included, or at …/huginn-nav/quiz. ` +
        `Apply a laptop export to a scratch copy outside that repository.`
    );
  }
  return null;
}

export async function main(argv: string[], out: (line: string) => void = console.log, err: (line: string) => void = console.error): Promise<number> {
  const dryRun = argv.includes("--dry-run");
  const args = argv.filter((a) => a !== "--dry-run");
  if (args.length !== 2) {
    err("usage: bun scripts/quiz-confirm.ts <export> <bank dir> [--dry-run]");
    return 2;
  }
  const [exportPath, bankArg] = args as [string, string];
  const bankDir = path.resolve(bankArg);
  let exp: QuizExport;
  try {
    exp = parseQuizExport(readFileSync(exportPath, "utf8"));
  } catch (e) {
    err(`quiz-confirm: ${exportPath}: ${(e as Error).message}`);
    return 1;
  }
  const refusal = await exportRefusal(exp, bankDir);
  if (refusal) {
    err(`quiz-confirm: ${refusal}`);
    return 1;
  }
  const bank = await readQuizBank(bankDir);
  if (bank.state !== "ok") {
    err(`quiz-confirm: no readable bank at ${bankDir}${bank.state === "error" ? ` (${bank.error})` : ""}`);
    return 1;
  }
  const files = bank.files.map((file) => ({ file, text: readFileSync(path.join(bankDir, file), "utf8") }));
  let result;
  try {
    result = applyQuizExport(files, exp);
  } catch (e) {
    err(`quiz-confirm: ${(e as Error).message}`);
    return 1;
  }
  const i = exp.instance;
  out(`export: wiki ${exp.wiki}, ${exp.exportedAt}, profile ${i.profile}, NAIS_APP_NAME ${i.naisAppName ?? "unset"}, NAIS_CLUSTER_NAME ${i.naisClusterName ?? "unset"}`);
  out(`verdicts: ${result.counts.rows} row(s), ${result.counts.currentRows} on a current hash`);
  for (const c of result.changes) out(`${c.kind.padEnd(9)} ${c.file} [${c.id}] ${c.detail}`);
  for (const n of result.notes) out(`note      ${n}`);
  const changed = result.files.filter((f) => f.changed);
  for (const r of result.refused) err(`quiz-confirm: refused ${r}`);
  const refused = result.refused.length ? `; ${result.refused.length} question(s) refused` : "";
  out(`${result.counts.confirmed} confirmed, ${result.counts.objections} objection(s), ${result.counts.picks} picks update(s) in ${changed.length} file(s)${refused}${dryRun ? " (dry run: nothing written)" : ""}`);
  if (!dryRun) {
    for (const f of changed) {
      const full = path.join(bankDir, f.file);
      const tmp = `${full}.quiz-confirm-${process.pid}`;
      writeFileSync(tmp, f.text, "utf8");
      renameSync(tmp, full);
    }
  }
  if (result.refused.length && !dryRun) {
    out(`next: do NOT take the export's confirm yet: it marks the refused questions' rows exported too. Fix those blocks, run this export again (what is written stays as it is), then publish and confirm.`);
  } else if (changed.length > 0 && !dryRun) {
    out(
      `next: the bank must be published (the fag publisher copies it to the pod's .quiz/). Only after that, take the export's confirm ` +
        `(POST /api/wiki/quiz/export/confirm {"wiki": "${exp.wiki}", "rows": <the export's confirmRows, ${exp.confirmRows.length}>}), ` +
        `so an objection is on the pod before its row can expire.`,
    );
  } else if (!dryRun) {
    out(`next: nothing changed in the bank. Once the bank as it stands is published, take the export's confirm (${exp.confirmRows.length} row(s)).`);
  }
  return result.refused.length ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
