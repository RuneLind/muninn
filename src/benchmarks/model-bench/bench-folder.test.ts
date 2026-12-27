import { beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { runProc } from "../../utils/run-proc.ts";
import { MAIN_BOT, REFUSED_BOT, checkBenchFolder, prepareBenchFolder, refuseInsideRepo, wikiSokRoot, type BenchSource } from "./bench-folder.ts";

const MUNINN_ROOT = resolve(import.meta.dir, "../../..");

const mcpJson = JSON.stringify(
  { mcpServers: { "wiki-sok": { command: "bun", args: ["/app/nais-skanner/build/wiki-sok.ts", "/tmp/wikis/melosys-fagwiki"], env: { DATABASE_URL: "", WIKI_EXTRA: "" } }, yggdrasil: { type: "http", url: "http://pod-only/mcp" } } },
  null,
  2,
);

async function git(dir: string, ...args: string[]) {
  const r = await runProc(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], 15_000, "test git", { processGroup: true });
  if (r.exitCode !== 0) throw new Error(r.stderr);
}

/** A stand-in melosys-muninn checkout with invented files. */
async function fakeMelosysMuninn(): Promise<string> {
  const dir = testTempDirSync(join(tmpdir(), "model-bench-mm-"));
  mkdirSync(join(dir, "bots", "melosys"), { recursive: true });
  mkdirSync(join(dir, "build"), { recursive: true });
  writeFileSync(join(dir, "bots", "melosys", "CLAUDE.md"), "# Oppdiktet persona\n");
  writeFileSync(join(dir, "bots", "melosys", "config.json"), '{ "connector": "openai-compat", "model": "google/gemini-2.5-flash" }\n');
  writeFileSync(join(dir, "bots", "melosys", ".mcp.json"), mcpJson);
  for (const f of ["wiki-sok.ts", "wiki-sok-kjerne.ts", "wiki-sok-env.ts"]) writeFileSync(join(dir, "build", f), `// ${f}\n`);
  await git(dir, "init", "-q");
  await git(dir, "add", ".");
  await git(dir, "commit", "-q", "-m", "init");
  return dir;
}

let mm: string;
let wikiRoot: string;
let bench: string;
let source: BenchSource;
let goodEnv: Record<string, string>;

beforeAll(async () => {
  mm = await fakeMelosysMuninn();
  wikiRoot = testTempDirSync(join(tmpdir(), "model-bench-wiki-"));
  writeFileSync(join(wikiRoot, "index.md"), "# Indeks\n");
  bench = join(testTempDirSync(join(tmpdir(), "model-bench-out-")), "bench");
  source = await prepareBenchFolder({ melosysMuninnDir: mm, benchDir: bench, wikiRoot, muninnRoot: MUNINN_ROOT });
  goodEnv = {
    WIKI_MODEL_ROOTS: wikiRoot,
    WIKI_READONLY_ROOTS: `/elsewhere,${wikiRoot}`,
    WIKI_EXTRA: `other=/x,melosys-fagwiki=${wikiRoot}`,
    WIKI_READER_BASE_URL: "http://127.0.0.1:3010",
  };
});

describe("prepareBenchFolder", () => {
  test("records the source commit, a clean tree and a hash per file", async () => {
    expect(source.melosysMuninnCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(source.melosysMuninnDirty).toBe(false);
    expect(Object.keys(source.files).sort()).toEqual([
      `bots/${REFUSED_BOT}/.mcp.json`, `bots/${REFUSED_BOT}/CLAUDE.md`, `bots/${REFUSED_BOT}/config.json`,
      `bots/${MAIN_BOT}/.mcp.json`, `bots/${MAIN_BOT}/CLAUDE.md`, `bots/${MAIN_BOT}/config.json`,
      "build/wiki-sok-env.ts", "build/wiki-sok-kjerne.ts", "build/wiki-sok.ts",
    ]);
  });

  test("only wiki-sok's args are rewritten; persona, config and env stay byte-identical", () => {
    for (const bot of [MAIN_BOT, REFUSED_BOT]) {
      expect(readFileSync(join(bench, "bots", bot, "CLAUDE.md"), "utf8")).toBe("# Oppdiktet persona\n");
      expect(readFileSync(join(bench, "bots", bot, "config.json"))).toEqual(readFileSync(join(mm, "bots", "melosys", "config.json")));
      const entry = JSON.parse(readFileSync(join(bench, "bots", bot, ".mcp.json"), "utf8")).mcpServers["wiki-sok"];
      expect(entry.command).toBe("bun");
      expect(entry.env).toEqual({ DATABASE_URL: "", WIKI_EXTRA: "" });
      expect(entry.args[0]).toBe(join(resolve(bench), "build", "wiki-sok.ts"));
    }
  });

  test("P3's folder has its own bot name and a root of its own", () => {
    expect(wikiSokRoot(join(bench, "bots", MAIN_BOT))).toBe(resolve(wikiRoot));
    expect(wikiSokRoot(join(bench, "bots", REFUSED_BOT))).toBe(source.refusedRoot);
    expect(source.refusedRoot).not.toBe(resolve(wikiRoot));
  });

  test("a prepared folder is not prepared again, and a folder inside a repo is refused", async () => {
    await expect(prepareBenchFolder({ melosysMuninnDir: mm, benchDir: bench, wikiRoot, muninnRoot: MUNINN_ROOT })).rejects.toThrow(/already prepared/);
    await expect(refuseInsideRepo(join(mm, "bench"))).rejects.toThrow(/inside a git work tree/);
    await expect(refuseInsideRepo(join(mm, "bots", "melosys", "CLAUDE.md"))).rejects.toThrow(/inside a git work tree/);
    await expect(refuseInsideRepo(join(tmpdir(), "model-bench-nowhere", "x.json"))).resolves.toBeUndefined();
  });
});

describe("prepareBenchFolder — the yggdrasil address", () => {
  const prepare = (melosysMuninnDir: string, yggdrasilUrl?: string) => {
    const benchDir = join(testTempDirSync(join(tmpdir(), "model-bench-ygg-")), "bench");
    return prepareBenchFolder({ melosysMuninnDir, benchDir, wikiRoot, muninnRoot: MUNINN_ROOT, yggdrasilUrl }).then((src) => ({ src, benchDir }));
  };
  const yggdrasil = (dir: string, bot: string) => JSON.parse(readFileSync(join(dir, "bots", bot, ".mcp.json"), "utf8")).mcpServers.yggdrasil;

  test("without one, the checkout's address is kept and recorded", () => {
    expect(yggdrasil(bench, MAIN_BOT)).toEqual({ type: "http", url: "http://pod-only/mcp" });
    expect(source.yggdrasilUrl).toBe("http://pod-only/mcp");
  });

  test("a given one replaces only the url in both bots, is recorded, and passes the check", async () => {
    const { src, benchDir } = await prepare(mm, "http://127.0.0.1:9131/mcp");
    for (const bot of [MAIN_BOT, REFUSED_BOT]) {
      expect(yggdrasil(benchDir, bot)).toEqual({ type: "http", url: "http://127.0.0.1:9131/mcp" });
    }
    expect(src.yggdrasilUrl).toBe("http://127.0.0.1:9131/mcp");
    expect(checkBenchFolder(benchDir, goodEnv).yggdrasilUrl).toBe("http://127.0.0.1:9131/mcp");
  });

  test("an address that is no http URL, or a bot without yggdrasil, is refused", async () => {
    await expect(prepare(mm, "127.0.0.1:9131/mcp")).rejects.toThrow(/http\(s\) URL/);
    await expect(prepare(mm, "")).rejects.toThrow(/http\(s\) URL/);
    const without = await fakeMelosysMuninn();
    const parsed = JSON.parse(mcpJson);
    delete parsed.mcpServers.yggdrasil;
    writeFileSync(join(without, "bots", "melosys", ".mcp.json"), JSON.stringify(parsed));
    await expect(prepare(without, "http://127.0.0.1:9131/mcp")).rejects.toThrow(/no yggdrasil server/);
    expect((await prepare(without)).src.yggdrasilUrl).toBeNull();
  });
});

describe("checkBenchFolder", () => {
  test("passes in the env the round needs", () => {
    expect(checkBenchFolder(bench, goodEnv).contentHash).toBe(source.contentHash);
  });

  test("refuses P3's root in either root list: wiki-sok would serve it", () => {
    expect(() => checkBenchFolder(bench, { ...goodEnv, WIKI_READONLY_ROOTS: `${wikiRoot},${source.refusedRoot}` })).toThrow(/P3's root/);
    expect(() => checkBenchFolder(bench, { ...goodEnv, WIKI_MODEL_ROOTS: `${source.refusedRoot},${wikiRoot}` })).toThrow(/P3's root/);
  });

  test("refuses a staging root missing from a list, a missing WIKI_EXTRA or reader URL", () => {
    expect(() => checkBenchFolder(bench, { ...goodEnv, WIKI_MODEL_ROOTS: "/elsewhere" })).toThrow(/staging root/);
    expect(() => checkBenchFolder(bench, { ...goodEnv, WIKI_EXTRA: "" })).toThrow(/WIKI_EXTRA/);
    expect(() => checkBenchFolder(bench, { ...goodEnv, WIKI_READER_BASE_URL: "" })).toThrow(/WIKI_READER_BASE_URL/);
  });

  test("refuses a file changed since it was prepared", () => {
    const persona = join(bench, "bots", MAIN_BOT, "CLAUDE.md");
    const before = readFileSync(persona);
    writeFileSync(persona, "# Endret\n");
    try {
      expect(() => checkBenchFolder(bench, goodEnv)).toThrow(/CLAUDE.md changed since it was prepared/);
    } finally {
      writeFileSync(persona, before);
    }
  });
});
