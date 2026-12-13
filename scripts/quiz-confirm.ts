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
 * Only a pod export confirms the real bank (D8): a bank directory that resolves
 * to `…/huginn-nav/quiz` takes an export only when its header names profile
 * `nais` with `NAIS_APP_NAME` and `NAIS_CLUSTER_NAME` set. A laptop export goes
 * only into a scratch copy.
 *
 * Exit: 0 done (or nothing to do), 1 refused or a check failed, 2 usage.
 * It ends by saying what comes next: publish the bank, THEN take the export's
 * confirm, so an objection is on the pod before its row can expire.
 */
import { readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { applyQuizExport } from "../src/wiki/quiz/confirm.ts";
import { isPodExport, parseQuizExport, type QuizExport } from "../src/wiki/quiz/export.ts";
import { readQuizBank } from "../src/wiki/quiz/read.ts";

/** Does this bank directory resolve to the real bank, `huginn-nav/quiz`? */
export function isRealQuizBank(dir: string): boolean {
  let real = path.resolve(dir);
  try {
    real = realpathSync(real);
  } catch {
    /* a missing directory is judged by its spelling */
  }
  const parts = real.split(path.sep).filter(Boolean);
  return parts.length >= 2 && parts[parts.length - 2] === "huginn-nav" && parts[parts.length - 1] === "quiz";
}

/** Why this export may not go into this bank, or null. */
export function exportRefusal(exp: QuizExport, bankDir: string): string | null {
  if (isRealQuizBank(bankDir) && !isPodExport(exp.instance)) {
    const i = exp.instance;
    return (
      `refused: ${bankDir} is the real bank (huginn-nav/quiz), and this export is not from the pod ` +
      `(profile ${i.profile}, NAIS_APP_NAME ${i.naisAppName ?? "unset"}, NAIS_CLUSTER_NAME ${i.naisClusterName ?? "unset"}). ` +
      `Only a pod export confirms the real bank (D8); apply a laptop export to a scratch copy.`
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
  const refusal = exportRefusal(exp, bankDir);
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
  out(`${result.counts.confirmed} confirmed, ${result.counts.objections} objection(s), ${result.counts.picks} picks update(s) in ${changed.length} file(s)${dryRun ? " (dry run: nothing written)" : ""}`);
  if (!dryRun) {
    for (const f of changed) {
      const full = path.join(bankDir, f.file);
      const tmp = `${full}.quiz-confirm-${process.pid}`;
      writeFileSync(tmp, f.text, "utf8");
      renameSync(tmp, full);
    }
  }
  if (changed.length > 0 && !dryRun) {
    out(
      `next: the bank must be published (the fag publisher copies it to the pod's .quiz/). Only after that, take the export's confirm ` +
        `(POST /api/wiki/quiz/export/confirm {"wiki": "${exp.wiki}", "rows": <the export's confirmRows, ${exp.confirmRows.length}>}), ` +
        `so an objection is on the pod before its row can expire.`,
    );
  } else if (!dryRun) {
    out(`next: nothing changed in the bank. Once the bank as it stands is published, take the export's confirm (${exp.confirmRows.length} row(s)).`);
  }
  return 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
