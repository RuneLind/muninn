/**
 * See a wiki the way one answer group sees it on the pod, on this machine.
 *
 *   bun run preview:role <role> --wiki <name>=<root> [--port 3013] [--lens overview|all]
 *                        [--role-keys fag,utvikler] [--quiz-bank <dir>]
 *
 * Boots a second muninn shaped like the nais pod for a colleague in `<role>`:
 * `MUNINN_PROFILE=nais`, `MUNINN_AUTH=local` at role `user`, and a pinned
 * identity whose `MUNINN_LOCAL_IDENT` is in that group. The reader then orders
 * and marks the lanes for that role and shows only the surface role `user`
 * gets. `--lens` sets `WIKI_DEFAULT_LENS` for the wiki, as the pod's env does;
 * without it the wiki's own `defaultLens` applies. «Se som rolle» on the pod replays
 * the lanes for an admin; this shows the rest of the page as the role sees it.
 *
 * `--role-keys` names the groups for a wiki whose `.wiki-reader.json` has no
 * `roleKeys` (the fag wiki), and replaces them where it has. The role `none`
 * is a colleague in no group: an ident no group holds. `--quiz-bank` points
 * the wiki's fag quiz at a bank directory (`WIKI_QUIZ_BANKS`), set after
 * `e2eEnv()` blanks the instance variables; give it a scratch copy, never the
 * real bank.
 *
 * What makes it safe to run beside `bun run dev`:
 *  - the groups are synthetic (`X9000NN`, one per `roleKeys` entry in
 *    `<root>/.wiki-reader.json`), so no real ident enters an env or a page;
 *  - `MUNINN_BOTS_DIR` is a fresh temp dir with one token-less bot, and
 *    `e2eEnv()` blanks every platform token, so no bot polls Telegram or Slack;
 *  - `LOG_DIR=none`, so nothing lands in the dev instance's `logs/` file, and
 *    `RESEARCH_MCP_PORT=0`, so the research MCP server takes a free port
 *    rather than 9190, which dev's bots call;
 *  - the wiki root is read-only (`WIKI_READONLY_ROOTS`);
 *  - `DATABASE_URL` is the `_test` database (`TEST_DATABASE_URL`), never the
 *    one `bun run dev` uses. A choice clicked on a card is stored there, under
 *    the synthetic ident, until the next test run wipes it; an answer with a
 *    body is refused with 503 `scanner_unavailable`, because the nais profile
 *    needs `WIKI_ANSWER_SCANNER` and this leaves it blank. Run
 *    `bun run db:setup:test` once if that database does not exist.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { constants as osConstants, tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "../e2e/e2e-env.ts";
import { parseRoleKeys } from "../src/format/lane-roles.ts";
import { quizBankPlacementProblem } from "../src/wiki/quiz/placement.ts";
import { TEST_DATABASE_URL } from "../src/test/test-db-url.ts";

export const PREVIEW_DEFAULT_PORT = 3013;

/** The synthetic ident for the n-th role key (0-based): `X900001`, `X900002` … */
const syntheticIdent = (n: number) => `X9${String(n + 1).padStart(5, "0")}`;
/** On the admin allowlist an authenticating mode requires, and in no group. */
const PREVIEW_ADMIN_IDENT = "X999999";
/** The role that previews a colleague in no answer group. */
export const PREVIEW_NO_GROUP_ROLE = "none";
/** The ident `none` carries: in no group, not an admin. */
const PREVIEW_NO_GROUP_IDENT = "X999998";

export interface PreviewRoleOptions {
  role: string;
  wiki: string;
  /** Absolute wiki root. */
  root: string;
  roleKeys: readonly string[];
  port: number;
  botsDir: string;
  lens?: "overview" | "all";
  /** The fag quiz's bank directory for this wiki (`WIKI_QUIZ_BANKS`). */
  quizBank?: string;
}

/** The env overrides for one preview muninn. Spread after `...process.env`
 *  and `...e2eEnv()`. Throws when `role` is not one of `roleKeys`, or when
 *  `previewRootProblem` refuses the wiki name or root. */
export function previewRoleEnv(o: PreviewRoleOptions): Record<string, string> {
  const problem = previewRootProblem(o.wiki, o.root);
  if (problem) throw new Error(problem);
  if (o.quizBank !== undefined && (o.quizBank.includes(",") || !path.isAbsolute(o.quizBank))) {
    throw new Error("--quiz-bank takes an absolute directory with no comma");
  }
  const misplaced = o.quizBank === undefined ? null : quizBankPlacementProblem(o.quizBank, [o.root]);
  if (misplaced) throw new Error(`--quiz-bank: ${misplaced}`);
  if (o.roleKeys.includes(PREVIEW_NO_GROUP_ROLE)) throw new Error(`"${PREVIEW_NO_GROUP_ROLE}" is the no-group role, not a role key`);
  const at = o.role === PREVIEW_NO_GROUP_ROLE ? -2 : o.roleKeys.indexOf(o.role);
  if (at === -1) {
    throw new Error(
      o.roleKeys.length
        ? `"${o.role}" is not a role key of ${o.wiki}; its roleKeys are ${o.roleKeys.join(", ")}`
        : `${o.wiki} has no roleKeys in .wiki-reader.json, so there is no role to preview: name them with --role-keys`,
    );
  }
  const base = `http://127.0.0.1:${o.port}`;
  return {
    DATABASE_URL: TEST_DATABASE_URL,
    DASHBOARD_PORT: String(o.port),
    DASHBOARD_HOST: "127.0.0.1",
    SCHEDULER_ENABLED: "false",
    MUNINN_BOTS_DIR: o.botsDir,
    LOG_DIR: "none",
    RESEARCH_MCP_PORT: "0",
    MUNINN_PROFILE: "nais",
    SELF_CHECK_AT_BOOT: "0", // a preview calls no model on its own
    MUNINN_AUTH: "local",
    MUNINN_LOCAL_TOKEN: crypto.randomUUID().replaceAll("-", ""),
    MUNINN_LOCAL_USER: `preview-${o.role}`,
    MUNINN_LOCAL_NAME: `Preview (${o.role})`,
    MUNINN_LOCAL_ROLE: "user",
    MUNINN_LOCAL_IDENT: at === -2 ? PREVIEW_NO_GROUP_IDENT : syntheticIdent(at),
    MUNINN_ADMIN_IDENTS: PREVIEW_ADMIN_IDENT,
    MUNINN_ALLOWED_ORIGINS: `${base},http://localhost:${o.port}`,
    WIKI_EXTRA: `${o.wiki}=${o.root}`,
    WIKI_READONLY_ROOTS: o.root,
    WIKI_ANSWER_WIKIS: o.wiki,
    WIKI_ANSWER_GROUPS: o.roleKeys.map((k, i) => `${k}=${syntheticIdent(i)}`).join(";"),
    ...(o.lens ? { WIKI_DEFAULT_LENS: `${o.wiki}=${o.lens}` } : {}),
    ...(o.quizBank ? { WIKI_QUIZ_BANKS: `${o.wiki}=${o.quizBank}` } : {}),
  };
}

/** Why a wiki name or root cannot go into `WIKI_EXTRA` and
 *  `WIKI_READONLY_ROOTS` unchanged, or null. `WIKI_EXTRA` splits on `=`, so
 *  `w=/p/a=b` registers `/p/a` while `/p/a=b` is the read-only root: a
 *  writable wiki. Both lists split on `,`, so a comma registers the wrong
 *  root. */
export function previewRootProblem(wiki: string, root: string): string | null {
  for (const ch of [",", "="]) {
    if (wiki.includes(ch) || root.includes(ch)) return `a wiki name or root containing "${ch}" cannot be previewed`;
  }
  return null;
}

/** The `roleKeys` of the wiki at `root`, as the reader parses them. */
export function readRoleKeys(root: string): string[] {
  const file = path.join(root, ".wiki-reader.json");
  if (!existsSync(file)) return [];
  let config: { roleKeys?: unknown };
  try {
    config = JSON.parse(readFileSync(file, "utf8")) as { roleKeys?: unknown };
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${(e as Error).message}`);
  }
  return parseRoleKeys(config?.roleKeys).keys;
}

/** A bots dir with one bot and no platform token: discovery finds a bot and
 *  nothing polls. */
export function makePreviewBotsDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "muninn-preview-role-bots-"));
  mkdirSync(path.join(dir, "preview"));
  writeFileSync(path.join(dir, "preview", "CLAUDE.md"), "# throwaway preview bot, no wiki, no token\n", "utf8");
  return dir;
}

function usage(message?: string): never {
  if (message) console.error(`preview-role: ${message}`);
  console.error(
    "usage: bun run preview:role <role|none> --wiki <name>=<root> [--port 3013] [--lens overview|all] [--role-keys a,b] [--quiz-bank <dir>]",
  );
  process.exit(2);
}

function main(argv: string[]): void {
  let role = "";
  let wikiArg = "";
  let port = PREVIEW_DEFAULT_PORT;
  let lens: "overview" | "all" | undefined;
  let roleKeysArg: string | undefined;
  let quizBankArg: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a === "--wiki") wikiArg = argv[++i] ?? "";
    else if (a === "--role-keys") roleKeysArg = argv[++i] ?? "";
    else if (a === "--quiz-bank") quizBankArg = argv[++i] ?? "";
    else if (a === "--port") port = Number(argv[++i]);
    else if (a === "--lens") {
      const v = argv[++i];
      if (v !== "overview" && v !== "all") usage(`--lens takes overview or all, not ${v}`);
      lens = v;
    } else if (a.startsWith("-")) usage(`unknown flag ${a}`);
    else if (!role) role = a.toLowerCase();
    else usage(`unexpected argument ${a}`);
  }
  const eq = wikiArg.indexOf("=");
  if (!role || eq <= 0) usage();
  if (!Number.isInteger(port) || port < 1024 || port > 65535) usage("--port takes a port number from 1024");
  const wiki = wikiArg.slice(0, eq);
  const root = path.resolve(wikiArg.slice(eq + 1).replace(/^~(?=\/|$)/, process.env.HOME ?? "~"));
  if (!existsSync(root)) usage(`no wiki root at ${root}`);
  const home = (p: string) => path.resolve(p.replace(/^~(?=\/|$)/, process.env.HOME ?? "~"));
  const quizBank = quizBankArg === undefined ? undefined : home(quizBankArg);
  if (quizBankArg !== undefined && !quizBankArg.trim()) usage("--quiz-bank takes a directory");
  // `--role-keys` read as the reader reads `roleKeys`, so a key it would drop is dropped here too.
  const roleKeys = roleKeysArg === undefined ? readRoleKeys(root) : parseRoleKeys(roleKeysArg.split(",").map((k) => k.trim()).filter(Boolean)).keys;
  if (roleKeysArg !== undefined && roleKeys.length === 0) usage("--role-keys names no usable key");

  const botsDir = makePreviewBotsDir();
  let env: Record<string, string>;
  try {
    env = previewRoleEnv({ role, wiki, root, roleKeys, port, botsDir, lens, quizBank });
  } catch (e) {
    rmSync(botsDir, { recursive: true, force: true });
    usage((e as Error).message);
  }
  const repoRoot = path.resolve(import.meta.dir, "..");
  const url = `http://127.0.0.1:${port}/wiki?wiki=${encodeURIComponent(wiki)}`;
  console.log(
    [
      `Preview as ${role}: ${url}`,
      `  pod surface (MUNINN_PROFILE=nais), role user, ${role} = ${env.MUNINN_LOCAL_IDENT} (synthetic${role === PREVIEW_NO_GROUP_ROLE ? ", in no group" : ""}), default lens ${lens ?? "from the wiki"}`,
      ...(quizBank ? [`  quiz: ${url}&quiz=1, bank ${quizBank}`] : []),
      `  ${root} is read-only; answers go to the _test database, and one with text is refused (no scanner).`,
      `  Ctrl-C stops it.`,
    ].join("\n"),
  );
  const child = spawn("bun", ["run", "src/index.ts"], {
    cwd: repoRoot,
    env: { ...process.env, ...e2eEnv(), ...env },
    stdio: "inherit",
  });
  const cleanup = () => rmSync(botsDir, { recursive: true, force: true });
  const stop = () => child.kill("SIGTERM");
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, stop);
  child.on("error", (e) => {
    cleanup();
    console.error(`preview-role: could not start muninn: ${e.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    cleanup();
    process.exit(code ?? 128 + (signal ? (osConstants.signals[signal] ?? 0) : 0));
  });
}

if (import.meta.main) main(process.argv.slice(2));
