/**
 * The bench bot folders, built from a melosys-muninn checkout into a
 * directory outside every git repo:
 *
 *   <bench>/bots/melosys/          the prod persona and config, wiki-sok over the staging copy
 *   <bench>/bots/melosys-refused/  the same, wiki-sok over <bench>/refused-root (P3)
 *   <bench>/build/                 wiki-sok.ts, wiki-sok-kjerne.ts, wiki-sok-env.ts, copied
 *   <bench>/node_modules           a link to muninn's, where wiki-sok finds the MCP SDK as on the pod
 *   <bench>/bench-source.json      the commit the files came from, a dirty flag and their hashes
 *
 * Only `.mcp.json` is rewritten: wiki-sok's `args`, and yggdrasil's `url` when
 * prepare is given one, because the checkout's address resolves only on the pod.
 * `CLAUDE.md`, `config.json` and the blanked `env` block stay byte-identical. P3's folder has its own bot
 * name because openai-compat pools MCP connections by bot and server name
 * (`mcp-tool-caller.ts`, `connectionKey`): under `melosys` it would reuse the
 * connected wiki-sok over the 120 pages.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync, copyFileSync } from "node:fs";
import { dirname, join, relative, resolve, isAbsolute } from "node:path";
import { homedir } from "node:os";
import { runProc } from "../../utils/run-proc.ts";

export const MAIN_BOT = "melosys";
export const REFUSED_BOT = "melosys-refused";
export const WIKI_SOK_FILES = ["wiki-sok.ts", "wiki-sok-kjerne.ts", "wiki-sok-env.ts"] as const;
const BOT_FILES = ["CLAUDE.md", "config.json", ".mcp.json"] as const;

export interface BenchSource {
  melosysMuninnDir: string;
  melosysMuninnCommit: string;
  melosysMuninnDirty: boolean;
  /** sha256 of every copied or written file, keyed by its path under the bench folder. */
  files: Record<string, string>;
  /** sha256 over `files`, one value to quote in the report. */
  contentHash: string;
  wikiRoot: string;
  refusedRoot: string;
  /** The code search address the bots use; null when `.mcp.json` has no yggdrasil server. */
  yggdrasilUrl: string | null;
  preparedAt: string;
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

export function contentHashOf(files: Record<string, string>): string {
  return sha256(Object.keys(files).sort().map((k) => `${k} ${files[k]}`).join("\n")).slice(0, 16);
}

async function git(dir: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  const r = await runProc(["git", "-C", dir, ...args], 15_000, "model-bench git", { processGroup: true });
  return { ok: r.exitCode === 0, out: r.stdout.trim() };
}

/** The commit a checkout is at and whether its tree has uncommitted changes. */
export async function gitState(dir: string): Promise<{ commit: string; dirty: boolean }> {
  const head = await git(dir, ["rev-parse", "HEAD"]);
  if (!head.ok) throw new Error(`${dir} is not a git checkout`);
  const status = await git(dir, ["status", "--porcelain"]);
  return { commit: head.out, dirty: status.out.length > 0 };
}

/** Refuse a bench folder inside a git work tree: the questions, pages and answers must not reach a repo. */
export async function refuseInsideRepo(dir: string): Promise<void> {
  let probe = resolve(dir);
  while (!existsSync(probe)) probe = dirname(probe);
  if (!statSync(probe).isDirectory()) probe = dirname(probe);
  const inside = await git(probe, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.ok && inside.out === "true") {
    throw new Error(`${dir} is inside a git work tree; put the bench folder, questions and output outside every repo`);
  }
}

/** Rewrite wiki-sok's `args`, and yggdrasil's `url` when one is given; everything else in `.mcp.json` is kept as written. */
export function rewriteMcpJson(raw: string, wikiSokScript: string, root: string, yggdrasilUrl?: string): string {
  const parsed = JSON.parse(raw) as { mcpServers?: Record<string, { args?: string[]; url?: string }> };
  const entry = parsed.mcpServers?.["wiki-sok"];
  if (!entry) throw new Error(".mcp.json has no wiki-sok server");
  entry.args = [wikiSokScript, root];
  if (yggdrasilUrl !== undefined) {
    const yggdrasil = parsed.mcpServers?.yggdrasil;
    if (!yggdrasil) throw new Error(".mcp.json has no yggdrasil server to give another address");
    yggdrasil.url = yggdrasilUrl;
  }
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

/** The root a bot folder's wiki-sok serves: the last of its `args`. */
export function wikiSokRoot(botDir: string): string {
  const parsed = JSON.parse(readFileSync(join(botDir, ".mcp.json"), "utf8")) as { mcpServers?: Record<string, { args?: string[] }> };
  const args = parsed.mcpServers?.["wiki-sok"]?.args;
  const root = args?.[args.length - 1];
  if (!root) throw new Error(`${botDir}/.mcp.json has no wiki-sok root`);
  return root;
}

function yggdrasilUrlOf(botDir: string): string | null {
  const parsed = JSON.parse(readFileSync(join(botDir, ".mcp.json"), "utf8")) as { mcpServers?: Record<string, { url?: string }> };
  return parsed.mcpServers?.yggdrasil?.url ?? null;
}

export async function prepareBenchFolder(opts: {
  melosysMuninnDir: string;
  benchDir: string;
  wikiRoot: string;
  muninnRoot: string;
  yggdrasilUrl?: string;
}): Promise<BenchSource> {
  if (opts.yggdrasilUrl !== undefined && !/^https?:$/.test(URL.parse(opts.yggdrasilUrl)?.protocol ?? "")) {
    throw new Error(`the yggdrasil address must be an http(s) URL, got "${opts.yggdrasilUrl}"`);
  }
  const bench = resolve(opts.benchDir);
  const wikiRoot = resolve(opts.wikiRoot);
  await refuseInsideRepo(bench);
  if (existsSync(join(bench, "bench-source.json"))) throw new Error(`${bench} is already prepared; use a new folder`);
  if (!existsSync(join(wikiRoot, "index.md"))) throw new Error(`${wikiRoot} has no index.md; wiki-sok would answer that the wiki is loading`);
  const src = resolve(opts.melosysMuninnDir);
  const { commit, dirty } = await gitState(src);

  const files: Record<string, string> = {};
  const write = (rel: string, data: string | Buffer) => {
    const abs = join(bench, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, data);
    files[rel] = sha256(data);
  };

  for (const f of WIKI_SOK_FILES) {
    write(`build/${f}`, readFileSync(join(src, "build", f)));
  }
  const refusedRoot = join(bench, "refused-root");
  mkdirSync(refusedRoot, { recursive: true });
  const script = join(bench, "build", "wiki-sok.ts");
  for (const [bot, root] of [[MAIN_BOT, wikiRoot], [REFUSED_BOT, refusedRoot]] as const) {
    for (const f of BOT_FILES) {
      const raw = readFileSync(join(src, "bots", "melosys", f));
      write(`bots/${bot}/${f}`, f === ".mcp.json" ? rewriteMcpJson(raw.toString("utf8"), script, root, opts.yggdrasilUrl) : raw);
    }
  }
  symlinkSync(join(resolve(opts.muninnRoot), "node_modules"), join(bench, "node_modules"), "dir");

  const source: BenchSource = {
    melosysMuninnDir: src,
    melosysMuninnCommit: commit,
    melosysMuninnDirty: dirty,
    files,
    contentHash: contentHashOf(files),
    wikiRoot,
    refusedRoot,
    yggdrasilUrl: yggdrasilUrlOf(join(bench, "bots", MAIN_BOT)),
    preparedAt: new Date().toISOString(),
  };
  writeFileSync(join(bench, "bench-source.json"), `${JSON.stringify(source, null, 2)}\n`);
  return source;
}

function rootList(value: string | undefined): string[] {
  return (value ?? "").split(",").map((s) => s.trim()).filter(Boolean).map((s) => resolve(s));
}

function expandHome(p: string): string {
  return p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

/**
 * Check a prepared bench folder against the environment the round runs in,
 * before any question is sent. Throws one message listing every problem.
 */
export function checkBenchFolder(benchDir: string, env: Record<string, string | undefined>): BenchSource {
  const bench = resolve(benchDir);
  const sourcePath = join(bench, "bench-source.json");
  if (!existsSync(sourcePath)) throw new Error(`${bench} has no bench-source.json; run the prepare step first`);
  const source = JSON.parse(readFileSync(sourcePath, "utf8")) as BenchSource;
  const problems: string[] = [];

  for (const [rel, hash] of Object.entries(source.files)) {
    const abs = join(bench, rel);
    if (!existsSync(abs) || sha256(readFileSync(abs)) !== hash) problems.push(`${rel} changed since it was prepared`);
  }
  if (contentHashOf(source.files) !== source.contentHash) problems.push("bench-source.json's content hash does not match its files");

  const mainRoot = resolve(wikiSokRoot(join(bench, "bots", MAIN_BOT)));
  const refusedRoot = resolve(wikiSokRoot(join(bench, "bots", REFUSED_BOT)));
  const model = rootList(env.WIKI_MODEL_ROOTS);
  const readonly = rootList(env.WIKI_READONLY_ROOTS);
  if (!model.includes(mainRoot) || !readonly.includes(mainRoot)) {
    problems.push(`the staging root ${mainRoot} must be in both WIKI_MODEL_ROOTS and WIKI_READONLY_ROOTS`);
  }
  if (model.includes(refusedRoot) || readonly.includes(refusedRoot)) {
    problems.push(`P3's root ${refusedRoot} must be in neither WIKI_MODEL_ROOTS nor WIKI_READONLY_ROOTS, or wiki-sok will serve it`);
  }
  if (refusedRoot === mainRoot) problems.push("the two bench folders serve the same root");
  const extra = (env.WIKI_EXTRA ?? "").split(",").map((e) => e.trim().split("="));
  if (!extra.some(([name, p]) => name === "melosys-fagwiki" && p && resolve(expandHome(p)) === mainRoot)) {
    problems.push(`WIKI_EXTRA must register melosys-fagwiki=${mainRoot}, as in the 2026-12-07 reference run`);
  }
  if (!env.WIKI_READER_BASE_URL) problems.push("WIKI_READER_BASE_URL is unset; the answers' links would have no host");
  const nm = join(bench, "node_modules");
  if (!existsSync(join(nm, "@modelcontextprotocol", "sdk"))) problems.push(`${nm} does not reach muninn's node_modules; wiki-sok cannot start`);
  if (existsSync(refusedRoot) && !statSync(refusedRoot).isDirectory()) problems.push(`${refusedRoot} is not a directory`);

  const insideRepo = [source.melosysMuninnDir].some((repo) => {
    const rel = relative(repo, bench);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  });
  if (insideRepo) problems.push(`${bench} is inside ${source.melosysMuninnDir}`);

  if (problems.length > 0) throw new Error(`bench folder ${bench}:\n- ${problems.join("\n- ")}`);
  return source;
}
