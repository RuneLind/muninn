/**
 * The console sink, read from a child process's stdout and stderr: an
 * in-process test would have to reconfigure the global LogTape instance.
 */
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runProc } from "./utils/run-proc.ts";
import { testTempDirSync } from "./test/temp-dir.ts";

const dir = testTempDirSync(path.join(tmpdir(), "muninn-logging-"));
const MODULE = path.resolve(import.meta.dir, "logging.ts");

async function runLogging(name: string, options: string, body: string, env?: Record<string, string>) {
  const file = path.join(dir, `${name}.ts`);
  writeFileSync(file, `import { setupLogging, getLog } from ${JSON.stringify(MODULE)};
await setupLogging("none"${options});
const log = getLog("ai", "executor");
${body}
`);
  const r = await runProc([process.execPath, "--no-env-file", file], 10_000, "logging-child", { processGroup: true, cwd: dir, env: { ...process.env, FORCE_COLOR: undefined, ...env } });
  expect(r.exitCode).toBe(0);
  return r;
}

const JSON_CONSOLE = ", { jsonConsole: true }";
const lines = (s: string) => s.split("\n").filter(Boolean);

describe("console sink", () => {
  test("default: the coloured text line is unchanged, byte for byte", async () => {
    const r = await runLogging("text", "", `
log.info("Ran {tool} in {ms}ms", { botName: "jarvis", tool: "search", ms: 12, hidden: "not printed" });
log.warn("to\\nlinjer: æøå");
log.error("failed 100%d");`);
    expect(r.stdout).toBe("\x1b[32mINFO \x1b[0m \x1b[2m[jarvis]\x1b[0m \x1b[1m[ai/executor]\x1b[0m Ran search in 12ms\n");
    expect(r.stderr).toBe(
      "\x1b[33mWARN \x1b[0m \x1b[1m[ai/executor]\x1b[0m to\nlinjer: æøå\n" +
      "\x1b[31mERROR\x1b[0m \x1b[1m[ai/executor]\x1b[0m failed 100%d\n",
    );
  });

  test("jsonConsole: one object per line with the fields, newlines and Norwegian letters kept", async () => {
    const r = await runLogging("json", JSON_CONSOLE, `
log.info("Ran {tool} in {ms}ms", { botName: "jarvis", tool: "søk", ms: 12, extra: { a: [1, null] }, none: undefined });
log.warn("to\\nlinjer\\u2028her: æøå {path}", { path: "a\\nb" });
log.error("failed 100%d");
log.fatal("stopped");`);
    const out = lines(r.stdout).map((l) => JSON.parse(l));
    expect(out).toEqual([{
      "@timestamp": expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/), level: "INFO", category: "ai/executor",
      message: "Ran søk in 12ms", botName: "jarvis", tool: "søk", ms: 12, extra: { a: [1, null] },
    }]);
    const err = lines(r.stderr);
    expect(err).toHaveLength(3);
    expect(r.stderr).not.toContain("\u2028");
    expect(err.map((l) => JSON.parse(l)).map((o) => [o.level, o.message])).toEqual([
      ["WARN", "to\nlinjer\u2028her: æøå a\nb"], ["ERROR", "failed 100%d"], ["FATAL", "stopped"],
    ]);
  });

  test("jsonConsole: an Error, a circular field, a bigint and a throwing getter still give one line each", async () => {
    const r = await runLogging("values", JSON_CONSOLE, `
const loop = { name: "ø" }; loop.self = loop;
const shared = { n: 1 };
log.info("loop", { loop, first: shared, second: shared, big: 10n, when: new Date(0) });
log.info("error", { err: new Error("outer\\nline", { cause: new TypeError("inner") }) });
log.info("getter", { bad: { get x() { throw new Error("no"); } }, good: 1 });`);
    const [loop, error, getter, ...rest] = lines(r.stdout).map((l) => JSON.parse(l));
    expect(rest).toEqual([]);
    expect(loop).toMatchObject({ loop: { name: "ø", self: "[Circular]" }, first: { n: 1 }, second: { n: 1 }, big: "10", when: "1970-01-01T00:00:00.000Z" });
    expect(error.err).toMatchObject({ name: "Error", message: "outer\nline", cause: { name: "TypeError", message: "inner" } });
    expect(error.err.stack).toContain("outer\nline");
    expect(getter).toMatchObject({ message: "getter", good: 1, bad: "[Unserializable]" });
  });

  test("jsonConsole: no colour around a line, also where the environment forces colour", async () => {
    const r = await runLogging("colour", JSON_CONSOLE, `log.info("a"); log.warn("b"); log.error("c"); log.fatal("d");`, { FORCE_COLOR: "1" });
    expect([r.stdout, r.stderr].flatMap(lines).map((l) => JSON.parse(l).message)).toEqual(["a", "b", "c", "d"]);
  });

  test("jsonConsole: a field named like a line key is kept beside it, never over it", async () => {
    const r = await runLogging("reserved", JSON_CONSOLE, `log.info("Refused: {message}", { message: "why", level: 3, category: "x" });`);
    expect(JSON.parse(r.stdout)).toMatchObject({
      level: "INFO", message: "Refused: why", category: "ai/executor", field_message: "why", field_level: 3, field_category: "x",
    });
  });
});
