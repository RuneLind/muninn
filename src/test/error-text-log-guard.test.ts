/**
 * No log line in the code of a chat turn, or of a route the shared instance serves, writes an error's
 * text by hand: that instance's log is read by others than the person asking. The scan and what it does not see: `error-text-log-scan.ts`.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { NAIS_DROPPED_ROUTE_GROUPS } from "../dashboard/route-groups.ts";
import { isUnder, parseExceptions, ROUTE_PATHS, scanSource, scanTurn, TURN_PATHS } from "./error-text-log-scan.ts";

const ROOT = path.join(import.meta.dir, "..", "..");
const ALLOWLIST = "scripts/error-text-log-allowlist.txt";
const WHAT_TO_DO = `A log call with an error's text in it: write loggedError(err) for the error, or loggedText(text) for another text of the turn (src/observability/logged-error.ts).
Change the count in ${ALLOWLIST} only when a call was removed, or when nothing a person wrote can be in the text or the scan is wrong about it; say which in its reason. A raised count also hides the next call in that file.
`;
const caught = (body: string) => `const log = getLog("a");\ntry { f(); } catch (err) { ${body} }`;

const WRITES: [string, string][] = [
  ["the message", caught(`log.error("x: {error}", { error: err.message });`)],
  ["the message or the value as text", caught(`log.warn("x: {error}", { error: err instanceof Error ? err.message : String(err) });`)],
  ["a piece of the message", caught(`log.error("x: {error}", { error: err.message.slice(0, 80) });`)],
  ["String() of the error", caught(`log.debug("x", { error: String(err) });`)],
  ["the stack", caught(`log.error("x", { error: (err as Error).stack ?? "" });`)],
  ["the error inside the message", caught("log.info(`x: ${err}`);")],
  ["the error itself, by shorthand and by spread", caught(`log.error("x", { err });\nlog.error("x", { ...err });`)],
  ["any other field of the error", caught(`log.error("x", { body: err.bodyHead });`)],
  ["through a const", caught(`const said = err instanceof Error ? err.message : String(err);\nconst short = said.slice(0, 80);\nlog.error("x", { short });`)],
  ["through a variable set earlier", `let said = "";\ntry { f(); } catch (err) { said = err.message; }\nlog.error("x", { said });`],
  ["through a variable it is added to", `let said = "";\ntry { f(); } catch (err) { said += err.message; }\nlog.error("x", { said });`],
  ["through a function", caught(`log.error("x", { error: errText(err) });`)],
  ["a promise's error", `f().catch((x) => log.warn("x", { x }));\nf().then(g, (x) => { log.warn("x", { why: String(x) }); });`],
  ["what a callback makes of it", `const got = await f().catch((x) => x.message);\nlog.warn("x", { got });\nconst other = await f().catch((x) => { return String(x); });\nlog.warn("x", { other });`],
  ["what nothing caught", `process.on("unhandledRejection", (why) => { log.error("x", { why: String(why) }); });`],
  ["an error given to a function", `function tell(error: unknown) { log.error("x", { error }); }\nconst say = (reason: string) => log.error("x", { reason });`],
  ["a field of a result", `log.warn("x", { error: result.error });\nconst { error } = result;\nlog.warn("x", { error });\nlog.warn("x", { at: job.stack });\nconst { message: said } = result;\nlog.warn("x", { said });`],
  ["what a child process wrote", `log.warn("x", { out: done.stderr.slice(0, 300) });`],
  ["other loggers", caught(`getLog("b").error("x", { m: err.message });\nopts.log.error("x", { m: err.message });\nconsole.error(err);\nlog[level]("x", { m: err.message });\nconst own = getLog("c");\nown.warn("x", { m: err.message });`)],
  ["a text in only one branch", caught(`log.error("x", { error: known ? "known" : err.message });`)],
  ["what a callback on a list makes of it", caught(`log.warn("x", { all: errors.map((e) => e.body) });\nlog.warn("x", { all: err.errors.map((e) => e.body) });\nlist.forEach((e) => log.warn("x", { e }));\nlog.warn("x", { all: list.map((e) => String(e)) });\nlog.warn("x", { all: list.map((e) => e.toString()) });\nlog.warn("x", { all: list.map((e) => e.message) });`)],
  ["a text in a list the callback is given", `f().catch((x) => [x].forEach((e) => log.warn("x", { body: e.body })));`],
  ["a field of what another callback is given", `bus.on("failed", (e) => log.warn("x", { body: e.body }));`],
  ["a parameter whose type can hold a text", `const say = (reason: string | null) => log.error("x", { reason });\nconst tell = (reason: "idle" | string) => log.error("x", { reason });\nconst ask = (detail?: Detail) => log.error("x", { detail });`],
  ["an error behind a test on it", caught(`log.warn("x", { why: !err || err.body });\nlog.warn("x", { why: Boolean(err) && err.body });`)],
  ["one raw property beside a clean one", caught(`log.error("x", { error: loggedError(err), stack: err.stack });`)],
];

const CLEAN: [string, string][] = [
  ["the helpers", caught(`log.error("x", { error: loggedError(err) });\nlog.error("x", { error: loggedError(err, String(err)), raw: loggedText(err.message, 80), stack: loggedThrow(err), path: loggedPath(err.path) });`)],
  ["a const from a helper", caught(`const said = loggedError(err);\nlog.error("x: {said}", { said });`)],
  ["the error's class, code and status", caught(`log.error("x", { name: err.name, code: err.code, status: err.status, size: err.message.length });`)],
  ["a test on the error", caught(`log.error("x", { busy: err instanceof BusyError, kind: err instanceof BusyError ? "busy" : "other", said: err.message !== "" });`)],
  ["a function that returns a number", `const rows = (err: unknown): number => 0;\nfunction late(err: unknown): boolean { return false; }\n${caught(`log.error("x", { n: rows(err), late: late(err) });`)}`],
  ["a test on the error with ! or Boolean()", caught(`log.error("x", { failed: !!err, ok: !err, had: Boolean(err) });`)],
  ["a parameter whose type is a number, a boolean or fixed words", `const stop = (reason: "idle" | "done", detail: number, cause?: boolean | null | 3) => log.info("x", { reason, detail, cause });`],
  ["a field of an entry in a list", `log.info("x", { ids: entries.filter((e) => e.on).map((e) => e.id), names: entries.map((e) => e.name) });\nentries.forEach((e) => log.info("x", { id: e.id }));`],
  ["the user's message object", `bot.on("text", ({ message }) => log.info("x", { user: message.user }));\nconst { voice } = ctx.message;\nlog.info("x", { s: voice.duration, chat: ctx.message.chat });`],
  ["a value from a call whose error is caught apart", `const got = await f().catch((err) => { log.warn("x", { error: loggedError(err) }); return null; });\nlog.info("x", { got });`],
  ["another object's method of the same name", caught(`activity.push("error", err.message);\ntracer.error(err);\nMath.log(err.count);`)],
  ["a name that shadows the error", caught(`{ const err = 1; log.info("x", { err }); }`)],
];

const ROUTES = "src/dashboard/routes.ts";
/** What `routes.ts` imports that has no routes. A test proves that none of them logs an error's text. */
const NOT_ROUTES: readonly string[] = [
  "src/config.ts", "src/logging.ts", "src/auth/guard.ts", "src/auth/zones.ts", "src/dashboard/dashboard-build-hash.ts", "src/dashboard/home-attention.ts",
  "src/dashboard/route-groups.ts", "src/dashboard/views/components/marked-script.ts", "src/dashboard/views/components/theme-lab.ts",
  "src/dashboard/views/components/find-box.ts", "src/dashboard/views/components/find-box-file.ts",
  "src/dashboard/views/favicon.ts", "src/dashboard/views/page.ts", "src/dashboard/views/day-page.ts", "src/dashboard/day-bot.ts", "src/dashboard/home-day.ts", "src/dashboard/page-map-shown.ts",
];
const WHERE_TO_ADD = `${ROUTES} uses these files in a group the nais profile serves, or outside the groups. Add each to ROUTE_PATHS in src/test/error-text-log-scan.ts.
Only a file with no routes that logs no error's text goes into NOT_ROUTES in src/test/error-text-log-guard.test.ts instead.
`;

/** The files that `source`, a `routes.ts`, uses outside its `dropped` groups and that no list has. Judged by imports: no file is used without one. */
function unguarded(source: string, dropped: readonly string[]): string[] {
  const imported = new Map<string, string>();
  const mentioned = new Set<string>();
  const used: [from: string, name: string][] = [];
  const groups: string[] = [];
  const from = (e: ts.Expression | undefined) => (e && ts.isStringLiteralLike(e) ? e.text : `./(not a fixed path: ${e?.getText()})`);
  const visit = (n: ts.Node): void => {
    if (ts.isArrayLiteralExpression(n) && n.elements.length === 2 && ts.isStringLiteralLike(n.elements[0]!) && dropped.includes(n.elements[0].text)) {
      groups.push(n.elements[0].text);
      return;
    }
    if (ts.isImportDeclaration(n)) {
      const { importClause: clause, moduleSpecifier } = n;
      const bindings = clause?.namedBindings;
      const named = bindings && ts.isNamedImports(bindings) ? bindings.elements.filter((e) => !e.isTypeOnly) : bindings ? [bindings] : [];
      if (!clause) used.push([from(moduleSpecifier), "import"]);
      else if (!clause.isTypeOnly) for (const name of [clause.name, ...named.map((e) => e.name)]) if (name) imported.set(name.text, from(moduleSpecifier));
      return;
    }
    if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) {
      if (!n.isTypeOnly) imported.set(n.name.text, from(n.moduleReference.expression));
      return;
    }
    if (ts.isExportDeclaration(n) && n.moduleSpecifier) {
      const typesOnly = n.isTypeOnly || (n.exportClause && ts.isNamedExports(n.exportClause) && n.exportClause.elements.every((e) => e.isTypeOnly));
      if (!typesOnly) used.push([from(n.moduleSpecifier), "export"]);
      return;
    }
    if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || n.expression.getText() === "require")) used.push([from(n.arguments[0]), n.expression.getText()]);
    if (ts.isIdentifier(n)) mentioned.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(ROUTES, source, ts.ScriptTarget.Latest, true));
  for (const [name, file] of imported) if (mentioned.has(name)) used.push([file, name]);
  return [
    ...dropped.filter((g) => groups.filter((x) => x === g).length !== 1).map((g) => `the dropped group "${g}" is not on one line of its own in the source`),
    ...used.filter(([file]) => file.startsWith(".")).map(([file, name]) => [path.posix.join(path.posix.dirname(ROUTES), file), name] as const)
      .filter(([file]) => !isUnder(file, [...ROUTE_PATHS, ...TURN_PATHS, ...NOT_ROUTES])).map(([file, name]) => `${file} (${name})`),
  ];
}

/** A small `routes.ts`: `logs` is dropped, `traces` is served by `served`. */
const small = (served: string, imports = "", after = "") => `import { registerLogsRoutes } from "./routes/logs-routes.ts";
import { registerTracesRoutes } from "./routes/traces-routes.ts";
${imports}
export function create(app, config) {
  const groups = [
    ["logs", (a) => registerLogsRoutes(a, config)],
    ["traces", (a) => ${served}],
  ];
  ${after}
}`;
const NEW = "src/dashboard/routes/new-routes.ts";
const USED: [string, string, string[]][] = [
  ["a second registrar given the app last", small("{ registerTracesRoutes(a); mount(config, a); }", `import { mount } from "./routes/new-routes.ts";`), [`${NEW} (mount)`]],
  ["a registrar in a namespace", small("{ registerTracesRoutes(a); ns.mount(a); }", `import * as ns from "./routes/new-routes.ts";`), [`${NEW} (ns)`]],
  ["an app made elsewhere and mounted", small(`{ registerTracesRoutes(a); a.route("/", createX(config)); }`, `import { createX } from "./routes/new-routes.ts";`), [`${NEW} (createX)`]],
  ["a call outside the groups", small("registerTracesRoutes(a)", `import { mount } from "./routes/new-routes.ts";`, "mount(app);"), [`${NEW} (mount)`]],
  ["the file of a dropped group in a served one too", small("{ registerTracesRoutes(a); registerLogsRoutes(config, a); }"), ["src/dashboard/routes/logs-routes.ts (registerLogsRoutes)"]],
  ["a file outside the routes folder", small("mount(a)", `import { mount } from "../new/routes.ts";`), ["src/new/routes.ts (mount)"]],
  ["import … as", small("other(a)", `import { mount as other } from "./routes/new-routes.ts";`), [`${NEW} (other)`]],
  ["a default import", small("mount(a)", `import mount from "./routes/new-routes.ts";`), [`${NEW} (mount)`]],
  ["a default import beside a named one", small("{ mount(a); more(a); }", `import mount, { more } from "./routes/new-routes.ts";`), [`${NEW} (mount)`, `${NEW} (more)`]],
  ["an import over several lines, beside a type", small("mount(a)", `import {
  type Mount,
  mount,
} from './routes/new-routes.ts'`), [`${NEW} (mount)`]],
  ["an import for its effect", small("registerTracesRoutes(a)", `import "./routes/new-routes.ts";`), [`${NEW} (import)`]],
  ["import … = require", small("mount(a)", `import mount = require("./routes/new-routes.ts");`), [`${NEW} (mount)`]],
  ["require()", small("require(`./routes/new-routes.ts`).mount(a)"), [`${NEW} (require)`]],
  ["import()", small(`import("./routes/new-routes.ts").then((m) => m.mount(a))`), [`${NEW} (import)`]],
  ["import() of a path put together", small("import(where).then((m) => m.mount(a))"), ["src/dashboard/(not a fixed path: where) (import)"]],
  ["export … from", small("registerTracesRoutes(a)", `export { mount } from "./routes/new-routes.ts";
export * from "./routes/new-routes.ts";`), [`${NEW} (export)`, `${NEW} (export)`]],
  ["a dropped group under another name", small("registerTracesRoutes(a)").replace(`["logs"`, `["log-page"`), [`the dropped group "logs" is not on one line of its own in the source`, "src/dashboard/routes/logs-routes.ts (registerLogsRoutes)"]],
  ["a dropped group's name on two lines", small("registerTracesRoutes(a)", "", `const more = [["logs", (a) => registerLogsRoutes(a)]];`), [`the dropped group "logs" is not on one line of its own in the source`]],
];
const UNUSED: [string, string][] = [
  ["a dropped group's file, and one of a listed folder or a package", small("{ registerTracesRoutes(a); getDb(); new Hono(); }", `import { getDb } from "../db/client.ts";
import { Hono } from "hono";`)],
  ["routes written inline", small(`a.get("/x", (c) => c.text(""))`)],
  ["types", small("registerTracesRoutes(a as Mount & More & Whole & import('./routes/new-routes.ts').Other)", `import type { Mount } from "./routes/new-routes.ts";
import { type More } from "./routes/new-routes.ts";
import type Whole = require("./routes/new-routes.ts");
export type { Mount } from "./routes/new-routes.ts";\nexport { type More } from "./routes/new-routes.ts";`)],
  ["import() in a dropped group", small("registerTracesRoutes(a)").replace("registerLogsRoutes(a, config)", `import("./routes/new-routes.ts").then((m) => m.mount(a))`)],
];

const count = (source: string) => scanSource("src/ai/x.ts", source).length;

describe("the scan", () => {
  test.each(WRITES)("sees %s", (_, source) => {
    expect(count(source)).toBe(source.split("\n").filter((l) => /\blog\b[.[]|console\.|getLog\("b"\)|own\.warn/.test(l)).length);
  });

  test.each(CLEAN)("leaves %s", (_, source) => {
    expect(scanSource("src/ai/x.ts", source)).toEqual([]);
  });

  test("names the line of the call and what it writes", () => {
    expect(scanSource("src/ai/x.ts", `\n${caught(`\nlog.error(\n  "x",\n  { error: err.message });`)}`)).toEqual([{ line: 4, text: "err.message" }]);
  });

  test("an exception without a reason, or a second line for a file, is refused", () => {
    expect(() => parseExceptions("src/a.ts 1")).toThrow("reason");
    expect(() => parseExceptions("src/a.ts 1 x\nsrc/a.ts 2 y")).toThrow("second line");
  });
});

describe("the code a chat turn or a served route goes through", () => {
  test("every path of the lists is there", () => {
    expect([...TURN_PATHS, ...ROUTE_PATHS, ...NOT_ROUTES].filter((p) => !existsSync(path.join(ROOT, p)))).toEqual([]);
  });

  test.each(USED)("the check of routes.ts sees %s", (_, source, files) => {
    expect(unguarded(source, ["logs"])).toEqual(files);
  });

  test.each(UNUSED)("the check of routes.ts leaves %s", (_, source) => {
    expect(unguarded(source, ["logs"])).toEqual([]);
  });

  test("has every file routes.ts uses on the nais profile, and routes.ts itself", () => {
    expect(unguarded(readFileSync(path.join(ROOT, ROUTES), "utf8"), NAIS_DROPPED_ROUTE_GROUPS), WHERE_TO_ADD).toEqual([]);
    expect(ROUTE_PATHS).toContain(ROUTES);
  });

  test("the files NOT_ROUTES leaves out log no error's text", () => {
    expect(Object.fromEntries(scanTurn(ROOT, NOT_ROUTES)), "Put the file on ROUTE_PATHS in src/test/error-text-log-scan.ts instead").toEqual({});
  });

  test(`writes no error's text by hand, but for the calls in ${ALLOWLIST}`, () => {
    const allowed = parseExceptions(readFileSync(path.join(ROOT, ALLOWLIST), "utf8"));
    const found = scanTurn(ROOT);
    const wrong = [...new Set([...found.keys(), ...allowed.keys()])].sort().flatMap((file) => {
      const sites = found.get(file) ?? [];
      const may = allowed.get(file)?.count ?? 0;
      return sites.length === may ? [] : [`${file}: ${sites.length} found, ${may} allowed. ${sites.map((s) => `:${s.line} ${s.text}`).join(", ")}`];
    });
    expect(wrong, WHAT_TO_DO).toEqual([]);
  });
});
