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
 * laptop export goes only into a scratch copy. When git cannot answer
 * (missing, failing, timed out, older than 2.31), a non-pod export is refused.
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
/** A name or URL tail that is the repo, case ignored (GitHub's names are). */
const REPO_NAME = /^huginn-nav(\.git)?$/i;
const REPO_URL = /[/:]huginn-nav(\.git)?\/?$/i;
/** The one text that says "in no repository". "not a git repository: <path>"
 *  (a `.git` file whose gitdir is gone) and "(or any parent up to mount point
 *  …)" do not say it. */
const NOT_A_REPO = "fatal: not a git repository (or any of the parent directories): .git";
const NO_ORIGIN = "error: No such remote 'origin'";

export interface RealBankOptions {
  /** Per git call. Default 10 s. */
  gitTimeoutMs?: number;
  /** The env git's is built from. Default `process.env`. */
  env?: Record<string, string | undefined>;
}

/** The answer when git could not say; a non-pod export is then refused. */
export type GitUnknown = { unknown: string };

/** git's env: every `GIT_*` name dropped, so no GIT_DIR, GIT_WORK_TREE,
 *  GIT_COMMON_DIR, GIT_CEILING_DIRECTORIES or GIT_CONFIG_* from a hook or a
 *  wrapper picks the repository or its origin; C locale, so git's texts can be
 *  read. */
function gitEnv(from: Record<string, string | undefined>): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(from)) if (!k.startsWith("GIT_") && k !== "LANGUAGE") env[k] = v;
  return { ...env, LC_ALL: "C" };
}

/** Is `dir` inside the huginn-nav repository? Its git common dir is a
 *  checkout named `huginn-nav` (a worktree shares its main checkout's) or a
 *  bare `huginn-nav(.git)`, or its origin is the huginn-nav repo. False only
 *  for git's exact "in no repository" text, or a repository by another name
 *  whose origin is another URL or absent; any other answer is unknown. The
 *  cells are pinned in quiz-confirm.test.ts. */
async function inHuginnNavRepo(dir: string, opts: RealBankOptions): Promise<boolean | GitUnknown> {
  const env = gitEnv(opts.env ?? process.env);
  const git = async (...args: string[]) => {
    try {
      return await runProc(["git", "-C", dir, ...args], opts.gitTimeoutMs ?? 10_000, "quiz-confirm git", { processGroup: true, env, quietTimeout: true });
    } catch (e) {
      return { unknown: `git ${args[0]}: ${(e as Error).message}` };
    }
  };
  const failed = (r: { stderr: string; exitCode: number }, args: string) => ({ unknown: `git ${args} exited ${r.exitCode}: ${r.stderr.trim().split("\n")[0] ?? ""}` });
  const common = await git("rev-parse", "--path-format=absolute", "--git-common-dir");
  if ("unknown" in common) return common;
  if (common.exitCode !== 0) return common.exitCode === 128 && common.stderr.trim() === NOT_A_REPO ? false : failed(common, "rev-parse");
  const out = common.stdout.trim();
  // Git before 2.31 echoes the unknown `--path-format=absolute` back.
  if (out.includes("\n") || !path.isAbsolute(out)) return { unknown: `git rev-parse gave ${JSON.stringify(out)}, not one absolute path (git 2.31 or later is needed)` };
  const name = path.basename(out) === ".git" ? path.basename(path.dirname(out)) : path.basename(out);
  if (REPO_NAME.test(name)) return true;
  const origin = await git("remote", "get-url", "origin");
  if ("unknown" in origin) return origin;
  if (origin.exitCode === 2 && origin.stderr.trim() === NO_ORIGIN) return false;
  if (origin.exitCode !== 0) return failed(origin, "remote get-url");
  const url = origin.stdout.trim();
  // A remote with no url gets its own name back; neither it nor an empty or
  // two-line answer says where origin points.
  if (url.includes("\n") || !/[/:]/.test(url)) return { unknown: `git remote get-url origin gave ${JSON.stringify(url)}, not a URL or path` };
  return REPO_URL.test(url);
}

/** Is this bank directory the real bank: inside the huginn-nav repository,
 *  or resolving to `…/huginn-nav/quiz`? `{unknown}` when git could not say. */
export async function isRealQuizBank(dir: string, opts: RealBankOptions = {}): Promise<boolean | GitUnknown> {
  let real = path.resolve(dir);
  try {
    real = realpathSync(real);
  } catch {
    /* a missing directory is judged by its spelling */
  }
  const parts = real.split(path.sep).filter(Boolean);
  if (parts.length >= 2 && parts[parts.length - 2]!.toLowerCase() === REPO && parts[parts.length - 1] === "quiz") return true;
  return inHuginnNavRepo(existsSync(real) ? real : path.dirname(real), opts);
}

/** Why this export may not go into this bank, or null. */
export async function exportRefusal(exp: QuizExport, bankDir: string, opts: RealBankOptions = {}): Promise<string | null> {
  if (isPodExport(exp.instance)) return null;
  const real = await isRealQuizBank(bankDir, opts);
  const i = exp.instance;
  if (typeof real === "object") {
    return (
      `refused: cannot tell whether ${bankDir} is inside the huginn-nav repository (${real.unknown}), and this export is not from the pod. ` +
      `Only a pod export may be applied when git cannot answer (D8). Make git work here, or apply the export to a scratch copy.`
    );
  }
  if (real) {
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
