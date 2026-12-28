/**
 * The uncaught-exception backstop, driven in a child `bun` process: an
 * installed handler changes how the process exits, which no in-process test can
 * observe. Each child script installs the backstop, throws, and prints a line
 * from a later timer; the exit code and stdout say whether it survived.
 * The second half reads `src/index.ts`'s parsed source: where it installs the
 * backstop and where it marks boot complete (after the scheduler start).
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { runProc } from "../utils/run-proc.ts";
import { testTempDirSync } from "../test/temp-dir.ts";

const dir = testTempDirSync(path.join(tmpdir(), "muninn-backstop-"));

const MODULE = path.resolve(import.meta.dir, "uncaught-backstop.ts");
// Absolute, so the script outside the repo loads the repo's copy (never Bun's auto-install).
const LOGTAPE = Bun.resolveSync("@logtape/logtape", import.meta.dir);

/** A child script: the logger writes each record to stdout as `LOG <level> <phase> <message>`. */
async function runChild(name: string, body: string) {
  const file = path.join(dir, `${name}.ts`);
  writeFileSync(
    file,
    `import { configure, getLogger } from ${JSON.stringify(LOGTAPE)};
import { installUncaughtBackstop } from ${JSON.stringify(MODULE)};
await configure({
  sinks: { out: (r) => process.stdout.write("LOG " + r.level + " " + r.properties.phase + " " + String(r.properties.error).split("\\n")[0] + "\\n") },
  loggers: [{ category: ["muninn"], sinks: ["out"], lowestLevel: "debug" }, { category: ["logtape", "meta"], sinks: [], lowestLevel: "fatal" }],
});
const backstop = installUncaughtBackstop(getLogger(["muninn", "core"]));
setTimeout(() => process.stdout.write("LATER\\n"), 80);
${body}
`,
  );
  // --no-env-file keeps any .env out of the child.
  return runProc([process.execPath, "--no-env-file", file], 10_000, "backstop-child", { processGroup: true, cwd: dir });
}

describe("uncaught-exception backstop", () => {
  test("after boot: a throw in a timer is logged at error with its stack, and the process keeps running", async () => {
    const r = await runChild("booted", `backstop.markBooted();\nsetTimeout(() => { throw new Error("timer throw"); }, 5);`);
    expect(r.stdout).toContain("LOG error running Error: timer throw");
    expect(r.stdout).toContain("LATER");
    expect(r.exitCode).toBe(0);
  });

  test("before boot: a throw in a timer is logged and the process exits non-zero", async () => {
    const r = await runChild("not-booted", `setTimeout(() => { throw new Error("boot throw"); }, 5);`);
    expect(r.stdout).toContain("LOG error boot Error: boot throw");
    expect(r.stdout).not.toContain("LATER");
    expect(r.exitCode).not.toBe(0);
  });

  test("before boot: a top-level throw in the main module still exits non-zero", async () => {
    // Bun hands a top-level throw to the installed handler and would otherwise carry on with exit 0.
    const r = await runChild("top-level", `throw new Error("config refused");`);
    expect(r.stdout).toContain("LOG error boot Error: config refused");
    expect(r.stdout).not.toContain("LATER");
    expect(r.exitCode).not.toBe(0);
  });
});

describe("on the shared instance, what nothing caught", () => {
  const LOGGED_ERROR = path.resolve(import.meta.dir, "../observability/logged-error.ts");

  /** A child with both handlers, the rejection one as `src/index.ts` has it, writing whole records. */
  async function runShared(name: string, profile: string, body: string, start = "logged.markServing();") {
    const sf = await parseIndex();
    const rejection = sf.statements.find((s) => s.getText(sf).startsWith('process.on("unhandledRejection"'))!.getText(sf);
    const file = path.join(dir, `${name}.ts`);
    writeFileSync(
      file,
      `import { configure, getLogger } from ${JSON.stringify(LOGTAPE)};
import * as logged from ${JSON.stringify(LOGGED_ERROR)};
import { installUncaughtBackstop } from ${JSON.stringify(MODULE)};
import { throwsInside } from ${JSON.stringify(path.resolve(import.meta.dir, "../test/throws-inside.ts"))};
process.env.MUNINN_PROFILE = ${JSON.stringify(profile)};
const { loggedThrow } = logged;
await configure({
  sinks: { out: (r) => process.stdout.write("LOG " + r.message.join("") + " " + JSON.stringify(r.properties) + "\\n") },
  loggers: [{ category: ["muninn"], sinks: ["out"], lowestLevel: "debug" }, { category: ["logtape", "meta"], sinks: [], lowestLevel: "fatal" }],
});
const log = getLogger(["muninn", "core"]);
installUncaughtBackstop(log).markBooted();
${start}
${rejection}
${body}
setTimeout(() => process.stdout.write("LATER\\n"), 80);
`,
    );
    return runProc([process.execPath, "--no-env-file", file], 10_000, "backstop-child", { processGroup: true, cwd: dir });
  }

  const PLACES = /src\/test\/throws-inside\.ts:\d+, src\/test\/throws-inside\.ts:\d+/;
  test.each([
    ["a throw", `setTimeout(() => throwsInside("Nordmann"), 5);`, "Uncaught exception"],
    ["a rejection", `void (async () => throwsInside("Nordmann"))();`, "Unhandled promise rejection"],
  ])("%s says its class, code and places, and no word of its text", async (name, body, line) => {
    const nais = await runShared(name.replace(" ", "-"), "nais", body);
    expect(nais.stdout).toMatch(new RegExp(`LOG ${line}: TypeError ERR_X ${PLACES.source} `));
    expect(nais.stdout).not.toContain("Nordmann");
    expect(nais.stdout).toContain("LATER");
    const elsewhere = await runShared(`${name.replace(" ", "-")}-elsewhere`, "default", body);
    expect(elsewhere.stdout).toMatch(new RegExp(`LOG ${line}: TypeError: no code for Nordmann\\n`));
    // Before the server takes requests nothing of a turn exists, and an operator needs the words.
    const starting = await runShared(`${name.replace(" ", "-")}-starting`, "nais", body, "");
    expect(starting.stdout).toMatch(new RegExp(`LOG ${line}: TypeError: no code for Nordmann\\n +at `));
  });

  test("what caused it says one place, not each", async () => {
    const r = await runShared("cause", "nais", `setTimeout(() => {
  try { throwsInside("Nordmann"); } catch (cause) { throw new Error("Nordmann", { cause }); }
}, 5);`);
    expect(r.stdout).toMatch(/caused by TypeError ERR_X src\/test\/throws-inside\.ts:\d+ /);
  });

  test("an embedding model that cannot be loaded says why", async () => {
    const r = await runShared("embeddings", "nais", `
Bun.plugin({ name: "no-model", setup: (b) => void b.module("@huggingface/transformers", () => ({
  loader: "object", exports: { pipeline: async () => { throw new Error("no way to huggingface.co"); } },
})) });
await (await import(${JSON.stringify(path.resolve(import.meta.dir, "../ai/embeddings.ts"))})).warmupEmbeddings();`);
    expect(r.stdout).toContain("LOG Failed to load embedding model: no way to huggingface.co ");
  });

  test("a start that a wrong database URL stops says what is wrong with it", async () => {
    // The real entry: it ends at `initDb`, before it connects to anything. Its one bot is made
    // here, so none of this checkout's could start if it ever went on.
    const bots = path.join(dir, "bots");
    mkdirSync(path.join(bots, "test"), { recursive: true });
    writeFileSync(path.join(bots, "test", "CLAUDE.md"), "A bot.");
    const r = await runProc([process.execPath, "--no-env-file", INDEX], 20_000, "start-child", {
      processGroup: true,
      cwd: path.resolve(import.meta.dir, "../.."),
      env: { PATH: process.env.PATH, HOME: dir, LOG_DIR: dir, MUNINN_PROFILE: "nais", DASHBOARD_PORT: "3977", MUNINN_BOTS_DIR: bots, DATABASE_URL: "postgresql://x@127.0.0.1:5435/x_test?sslmode=verify" },
    });
    // One JSON object a line on this profile (`jsonConsole`, src/logging.ts).
    const said = r.stderr.trim().split("\n").map((line) => (JSON.parse(line) as { message: string }).message);
    expect(said.join("\n")).toContain('Uncaught exception: Error: Unsupported sslmode="verify"');
    expect(r.exitCode).toBe(1);
  }, 25_000);
});

// --- src/index.ts, read from its parsed source (never by starting muninn) ---

const INDEX = path.resolve(import.meta.dir, "../index.ts");

async function parseIndex(): Promise<ts.SourceFile> {
  return ts.createSourceFile(INDEX, await readFile(INDEX, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

/** Every node under `node`, optionally stopping at function boundaries. */
function descendants(node: ts.Node, intoFunctions = true): ts.Node[] {
  const out: ts.Node[] = [];
  const visit = (n: ts.Node): void => {
    out.push(n);
    if (!intoFunctions && ts.isFunctionLike(n)) return;
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(node, visit);
  return out;
}

const callName = (n: ts.Node): string | null =>
  !ts.isCallExpression(n) ? null
  : ts.isIdentifier(n.expression) ? n.expression.text
  : ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text
  : null;

const markBootedCalls = (n: ts.Node) => descendants(n).filter((d) => callName(d) === "markBooted");

/** A top-level statement that awaits at module level (an `await` or `for await` outside any function). */
const awaitsAtTopLevel = (s: ts.Statement) =>
  descendants(s, false).some((d) => ts.isAwaitExpression(d) || (ts.isForOfStatement(d) && !!d.awaitModifier));

/** The top-level `setTimeout(() => { … startScheduler(…) … }, ms)` statement and its callback. */
function schedulerTimer(sf: ts.SourceFile) {
  for (const stmt of sf.statements) {
    if (!ts.isExpressionStatement(stmt) || callName(stmt.expression) !== "setTimeout") continue;
    const cb = (stmt.expression as ts.CallExpression).arguments[0];
    if (cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) && descendants(cb).some((d) => callName(d) === "startScheduler")) {
      return { stmt, cb };
    }
  }
  return null;
}

/**
 * The scheduler-start timer as `src/index.ts` arms it, run for real in a child:
 * the child holds the backstop, then every top-level statement of `src/index.ts`
 * that is the scheduler timer or calls `markBooted()`, in source order, with
 * stubs for what they reference. The timer's 10 s becomes 5 ms.
 */
async function runSchedulerChild(name: string, startThrows: boolean, extra = "") {
  const sf = await parseIndex();
  const timer = schedulerTimer(sf);
  if (!timer) throw new Error("src/index.ts arms no top-level setTimeout that calls startScheduler");
  const picked = sf.statements.filter((s) => s === timer.stmt || markBootedCalls(s).length > 0).map((s) => s.getText(sf));
  const file = path.join(dir, `${name}.ts`);
  writeFileSync(
    file,
    `import { configure, getLogger } from ${JSON.stringify(LOGTAPE)};
import { installUncaughtBackstop } from ${JSON.stringify(MODULE)};
await configure({
  sinks: { out: (r) => process.stdout.write("LOG " + r.level + " " + r.properties.phase + " " + String(r.properties.error).split("\\n")[0] + "\\n") },
  loggers: [{ category: ["muninn"], sinks: ["out"], lowestLevel: "debug" }, { category: ["logtape", "meta"], sinks: [], lowestLevel: "fatal" }],
});
const uncaughtBackstop = installUncaughtBackstop(getLogger(["muninn", "core"]));
globalThis.setTimeout(() => process.stdout.write("LATER\\n"), 80);
const setTimeout = (fn: () => void, _ms: number) => globalThis.setTimeout(fn, 5);
const config = {};
const botConfigs = [{ name: "a", telegramBotToken: "t" }, { name: "b", telegramBotToken: "t" }];
const telegramBotMap = new Map(botConfigs.map((b) => [b.name, { api: {} }]));
const startScheduler = (_api: unknown, _config: unknown, bot: { name: string }) => {
  process.stdout.write("START " + bot.name + "\\n");
  if (${startThrows}) throw new Error("scheduler start throw");
};
${extra}
${picked.join("\n")}
`,
  );
  return runProc([process.execPath, "--no-env-file", file], 10_000, "backstop-child", { processGroup: true, cwd: dir });
}

describe("src/index.ts: the scheduler start is part of boot", () => {
  // Proves the behaviour of the code as src/index.ts places it; that the timer
  // and the markBooted() call are where it says is the wiring tests' job below.
  test("a throw from the scheduler-start timer exits 1, as it did before the backstop", async () => {
    const r = await runSchedulerChild("scheduler-throw", true);
    expect(r.stdout).toContain("START a");
    expect(r.stdout).toContain("LOG error boot Error: scheduler start throw");
    expect(r.stdout).not.toContain("LATER");
    expect(r.exitCode).toBe(1);
  });
});

describe("src/index.ts: backstop wiring (parsed source)", () => {
  test("calls markBooted() exactly once", async () => {
    expect(markBootedCalls(await parseIndex()).length).toBe(1);
  });

  test("marks the server as taking requests right after `Bun.serve`, and nowhere else", async () => {
    const stmts = [...(await parseIndex()).statements];
    const serve = stmts.findIndex((s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.initializer && callName(d.initializer) === "serve"));
    expect(serve).toBeGreaterThan(-1);
    const marks = stmts.flatMap((s, i) => [s, ...descendants(s)].filter((d) => callName(d) === "markServing").map(() => i));
    expect(marks).toEqual([serve + 1]);
  });

  test("marks boot complete as the last statement of the scheduler-start timer", async () => {
    const sf = await parseIndex();
    const timer = schedulerTimer(sf);
    expect(timer, "a top-level setTimeout whose callback calls startScheduler").not.toBeNull();
    const body = timer!.cb.body;
    expect(ts.isBlock(body), "the scheduler-start callback has a block body").toBe(true);
    const last = (body as ts.Block).statements.at(-1);
    expect(last && ts.isExpressionStatement(last) && callName(last.expression) === "markBooted", "markBooted() is the callback's last statement").toBe(true);
  });

  test("the scheduler-start timer cannot return before markBooted()", async () => {
    // An early return would leave the instance in boot mode for good, where any
    // uncaught throw exits the process. Nested functions' returns are their own.
    const sf = await parseIndex();
    const timer = schedulerTimer(sf);
    expect(timer, "a top-level setTimeout whose callback calls startScheduler").not.toBeNull();
    const call = markBootedCalls(timer!.cb)[0];
    expect(call, "the callback calls markBooted()").toBeDefined();
    const early = descendants(timer!.cb.body, false)
      .filter((d) => ts.isReturnStatement(d) && d.getStart(sf) < call!.getStart(sf))
      .map((d) => `line ${sf.getLineAndCharacterOfPosition(d.getStart(sf)).line + 1}: ${d.getText(sf)}`);
    expect(early, "return statements before markBooted()").toEqual([]);
  });

  test("installs the backstop after the unhandledRejection handler and before the first top-level await after it", async () => {
    const sf = await parseIndex();
    const stmts = [...sf.statements];
    const rejection = stmts.findIndex(
      (s) =>
        ts.isExpressionStatement(s) &&
        callName(s.expression) === "on" &&
        ts.isStringLiteral((s.expression as ts.CallExpression).arguments[0]!) &&
        ((s.expression as ts.CallExpression).arguments[0] as ts.StringLiteral).text === "unhandledRejection",
    );
    const install = stmts.findIndex(
      (s) =>
        ts.isVariableStatement(s) &&
        s.declarationList.declarations.some(
          (d) => d.initializer !== undefined && callName(d.initializer) === "installUncaughtBackstop",
        ),
    );
    expect(rejection, "a top-level process.on(\"unhandledRejection\", …)").toBeGreaterThan(-1);
    expect(install, "a top-level installUncaughtBackstop(…) declaration").toBeGreaterThan(rejection);
    const firstAwait = stmts.findIndex((s, i) => i > rejection && awaitsAtTopLevel(s));
    expect(firstAwait, "a top-level await follows the rejection handler").toBeGreaterThan(-1);
    expect(install, "installed before that await").toBeLessThan(firstAwait);
  });
});
