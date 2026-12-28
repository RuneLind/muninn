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
log.warn("to\\nlinjer\\u2028her\\u2029og\\u0085der: æøå {path}", { path: "a\\nb" });
log.error("failed 100%d");
log.fatal("stopped");`);
    const out = lines(r.stdout).map((l) => JSON.parse(l));
    expect(out).toEqual([{
      "@timestamp": expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/), level: "INFO", category: "ai/executor",
      message: "Ran søk in 12ms", botName: "jarvis", tool: "søk", ms: 12, extra: { a: [1, null] },
    }]);
    const err = lines(r.stderr);
    expect(err).toHaveLength(3);
    expect(r.stderr).not.toMatch(/[\u0085\u2028\u2029]/);
    expect(err.map((l) => JSON.parse(l)).map((o) => [o.level, o.message])).toEqual([
      ["WARN", "to\nlinjer\u2028her\u2029og\u0085der: æøå a\nb"], ["ERROR", "failed 100%d"], ["FATAL", "stopped"],
    ]);
  });

  test("jsonConsole: an Error, a circular field, a bigint and a throwing getter still give one line each", async () => {
    const r = await runLogging("values", JSON_CONSOLE, `
const loop = { name: "ø" }; loop.self = loop;
const shared = { n: 1 };
log.info("loop", { loop, pair: { first: shared, second: [shared, shared] }, big: 10n, when: new Date(0) });
log.info("error", { err: new Error("outer\\nline", { cause: new TypeError("inner") }) });
log.info("getter", { bad: { before: 1, get x() { throw new Error("no"); }, after: [2] }, good: 1 });`);
    const [loop, error, getter, ...rest] = lines(r.stdout).map((l) => JSON.parse(l));
    expect(rest).toEqual([]);
    expect(loop).toMatchObject({ loop: { name: "ø", self: "[Circular]" }, pair: { first: { n: 1 }, second: [{ n: 1 }, { n: 1 }] }, big: "10", when: "1970-01-01T00:00:00.000Z" });
    expect(error.err).toMatchObject({ name: "Error", message: "outer\nline", cause: { name: "TypeError", message: "inner" } });
    expect(error.err.stack).toContain("outer\nline");
    expect(getter).toMatchObject({ message: "getter", good: 1, bad: { before: 1, x: "[Unserializable]", after: [2] } });
  });

  test("jsonConsole: no colour around a line, also where the environment forces colour", async () => {
    const r = await runLogging("colour", JSON_CONSOLE, `log.info("a"); log.warn("b"); log.error("c"); log.fatal("d");`, { FORCE_COLOR: "1" });
    expect([r.stdout, r.stderr].flatMap(lines).map((l) => JSON.parse(l).message)).toEqual(["a", "b", "c", "d"]);
  });

  test("jsonConsole: a field named like a line key is kept beside it, never over it", async () => {
    const r = await runLogging("reserved", JSON_CONSOLE, `log.info("Refused: {message}", { message: "why", level: 3, category: "x", "@timestamp": "never" });`);
    expect(JSON.parse(r.stdout)).toMatchObject({
      "@timestamp": expect.stringMatching(/^\d{4}-/), "field_@timestamp": "never",
      level: "INFO", message: "Refused: why", category: "ai/executor", field_message: "why", field_level: 3, field_category: "x",
    });
  });

  test("jsonConsole: the category is the path below muninn, `root` without one, and whole for another library", async () => {
    const r = await runLogging("category", JSON_CONSOLE, `
const { getLogger } = await import(${JSON.stringify(import.meta.resolve("@logtape/logtape"))});
getLog().info("a"); getLogger(["logtape", "meta"]).warn("b");`);
    expect([r.stdout, r.stderr].flatMap(lines).map((l) => JSON.parse(l).category)).toEqual(["root", "logtape/meta"]);
  });

  test("jsonConsole: a Map, a Set, a RegExp and an AggregateError keep their content", async () => {
    const r = await runLogging("collections", JSON_CONSOLE, `
log.info("x", {
  map: new Map([["a", { n: 1 }], [2, new Set(["b"])]]), set: new Set([1, "c"]), re: /^a+$/gi,
  err: new AggregateError([new Error("first"), new TypeError("second")], "both"),
});`);
    const o = JSON.parse(r.stdout);
    expect(o).toMatchObject({ map: [["a", { n: 1 }], [2, ["b"]]], set: [1, "c"], re: "/^a+$/gi" });
    expect(o.err).toMatchObject({ name: "AggregateError", message: "both", errors: [{ message: "first" }, { name: "TypeError", message: "second" }] });
  });

  test("jsonConsole: one field is bounded in values and in text, and says what it left out", async () => {
    const r = await runLogging("bounds", JSON_CONSOLE, `
const n = (k) => Array.from({ length: k }, (_, i) => i);
log.info("x", {
  set: new Set(n(5000)), map: new Map(n(5000).map((i) => [i, i])), list: n(5000), obj: Object.fromEntries(n(5000).map((i) => ["k" + i, i])),
  err: new AggregateError(n(5000), "many"), text: "x".repeat(50000), re: new RegExp("y".repeat(50000)), long: { ["k".repeat(50000)]: 1 }, after: "kept",
});`);
    const o = JSON.parse(r.stdout);
    expect(o.set.slice(0, 3)).toEqual([0, 1, 2]);
    // 1,000 values in all: the collection itself, 999 in it. A map's pair counts three.
    expect([o.set.length, o.set.at(-1)]).toEqual([1000, "[4001 more]"]);
    expect([o.map.length, o.map.at(-1)]).toEqual([334, "[4667 more]"]);
    expect(o.list).toEqual(o.set);
    expect([Object.keys(o.obj).length, o.obj["[more]"]]).toEqual([1000, 4001]);
    expect(Object.keys(o.long)).toEqual(["k".repeat(10000) + "[40000 more characters]"]);
    expect(o.err.errors.at(-1)).toMatch(/^\[\d+ more\]$/);
    expect(o.text).toMatch(/^x{10000}\[40000 more characters\]$/);
    expect(o.re).toMatch(/^\/y+\[\d+ more characters\]$/);
    expect(o.after).toBe("kept");
    expect(r.stdout.length).toBeLessThan(200_000);
  });

  test("jsonConsole: a small object that fans out when copied is bounded too", async () => {
    const r = await runLogging("fan-out", JSON_CONSOLE, `
let deep = { end: 1 }; for (let i = 0; i < 18; i++) deep = { a: deep, b: deep };
log.info("x", { deep, after: "kept" });`);
    expect(JSON.parse(r.stdout).after).toBe("kept");
    expect(r.stdout.length).toBeLessThan(50_000);
  });

  test("jsonConsole: __proto__ stays a field inside another, and at the top never replaces a line key", async () => {
    const r = await runLogging("proto", JSON_CONSOLE, `
log.info("x", JSON.parse('{"in":{"a":1,"__proto__":{"deep":2}},"__proto__":{"level":"never","category":"never"}}'));`);
    const o = JSON.parse(r.stdout);
    expect(Object.keys(o.in)).toEqual(["a", "__proto__"]);
    expect(Object.getOwnPropertyDescriptor(o.in, "__proto__")?.value).toEqual({ deep: 2 });
    // LogTape itself spreads a top-level one into the fields, before any sink runs.
    expect(o).toMatchObject({ level: "INFO", category: "ai/executor", field_level: "never", field_category: "never" });
  });

  test("jsonConsole: a field or placeholder for a person's name or address is never printed", async () => {
    const r = await runLogging("names", JSON_CONSOLE, `
const N = "Kari Testperson";
log.info("{{x}} {n}: {username} ({ user_name }, {who.displayName}, {who['e-mail']}) {userId}", {
  n: 1, username: N, " user_name ": N, user_name: N, who: { displayName: N, "e-mail": N, id: "u-1" }, userId: "u-1",
  preferred_username: N, Email: N, fullName: N, first_name: N, lastName: N, given_name: N, family_name: N, upn: N, mail: N,
  middleName: N, real_name: N, surname: N, nickname: N, userPrincipalName: N, emailAddress: N,
  list: [{ username: N, ok: 1 }], map: new Map([["username", N], ["ok", 1]]), err: Object.assign(new Error("e"), { email: N }),
  botUsername: "bot", name: "search",
});`);
    expect(r.stdout).not.toContain("Testperson");
    expect(JSON.parse(r.stdout)).toEqual(expect.objectContaining({
      message: "{x} 1: [person] ([person], [person], [person]) u-1", userId: "u-1", who: { id: "u-1" }, list: [{ ok: 1 }], map: [["ok", 1]],
      botUsername: "bot", name: "search",
    }));
  });

  test("jsonConsole: a long message full of open braces is written at once", async () => {
    const r = await runLogging("braces", JSON_CONSOLE, `
const text = "{username} " + "{a".repeat(50_000);
const start = performance.now();
log.info(text, { username: "Kari Testperson" });
log.info("done", { ms: performance.now() - start });`);
    const [long, done] = lines(r.stdout).map((l) => JSON.parse(l));
    expect(long.message).toBe("[person] " + "{a".repeat(50_000));
    expect(done.ms).toBeLessThan(1_000); // measured: 55 ms, and 2,800 ms when each `{` was looked up to the end
  });
});
