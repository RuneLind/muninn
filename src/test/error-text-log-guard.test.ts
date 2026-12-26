/**
 * No log line in the code of a chat turn, or of a route the shared instance serves, writes an error's
 * text by hand: that instance's log is read by others than the person asking. The scan and what it does not see: `error-text-log-scan.ts`.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { NAIS_DROPPED_ROUTE_GROUPS, ROUTE_GROUPS, type RouteGroup } from "../dashboard/route-groups.ts";
import { parseExceptions, ROUTE_PATHS, scanSource, scanTurn, TURN_PATHS } from "./error-text-log-scan.ts";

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

const GROUP_LINE = /^ {4}\["([\w-]+)", \(a\) => (.+)\],$/gm;
/** The served groups of `routes.ts` with a function whose file is not under the guard, or with none. */
function unguarded(routes: string): string[] {
  const files = new Map([...routes.matchAll(/^import \{ ([^}]+) \} from "\.\/routes\/([^"]+)";$/gm)].flatMap((m) => m[1]!.split(", ").map((name) => [name, `src/dashboard/routes/${m[2]}`])));
  return [...routes.matchAll(GROUP_LINE)].filter((g) => !NAIS_DROPPED_ROUTE_GROUPS.includes(g[1] as RouteGroup)).flatMap(([, group, body]) => {
    const called = [...body!.matchAll(/(?<![\w.])\w+(?=\(a\b)/g)].map((m) => m[0]);
    if (!called.length) return [`${group}: no function that registers it`];
    return called.filter((name) => !ROUTE_PATHS.includes(files.get(name) ?? "")).map((name) => `${group}: ${name} ${files.get(name) ?? ""}`);
  });
}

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
  test("every path of the scan is there", () => {
    expect([...TURN_PATHS, ...ROUTE_PATHS].filter((p) => !existsSync(path.join(ROOT, p)))).toEqual([]);
  });

  const ROUTES = "src/dashboard/routes.ts";
  const routes = readFileSync(path.join(ROOT, ROUTES), "utf8");

  test("has the file of every route group the nais profile registers, and the one that registers them", () => {
    expect([...routes.matchAll(GROUP_LINE)].length).toBe(ROUTE_GROUPS.length);
    expect(unguarded(routes)).toEqual([]);
    expect(ROUTE_PATHS).toContain(ROUTES);
  });

  test.each([
    ["registered by a function of another name", "mountTraces(a)", "import { mountTraces } from \"./routes/new-routes.ts\";\n"],
    ["with a second function of another name", "{ registerTracesRoutes(a); mountTraces(a, config); }", "import { mountTraces } from \"./routes/new-routes.ts\";\n"],
    ["with its routes written inline", "a.get(\"/x\", (c) => c.text(\"\"))", ""],
  ])("sees a served group %s", (_, body, imported) => {
    const changed = imported + routes.replace("registerTracesRoutes(a)]", () => `${body}]`);
    expect(unguarded(changed)).toEqual([expect.stringMatching(/^traces: /)]);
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
