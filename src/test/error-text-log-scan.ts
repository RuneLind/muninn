/**
 * Finds log calls that write an error's text by hand. On the shared instance others than the person
 * asking read the log, and an error can quote the question, so in the code a chat turn goes through
 * (`TURN_PATHS`) and in the routes that instance serves (`ROUTE_PATHS`) a log line takes that text from a helper in `src/observability/logged-error.ts`.
 * `error-text-log-guard.test.ts` holds it; `scripts/error-text-log-allowlist.txt` has the exceptions.
 *
 * It reads every argument of a log call (`log`, `logger`, a name bound to `getLog(…)`, `console`),
 * properties included since the file sink writes them all, and follows this file's own variables to:
 *  - `.message` and `.stack` of anything;
 *  - a caught value (`catch (x)`, `.catch((x) => …)`, the second argument of `.then`, a handler of `.on("uncaught…")`);
 *  - a parameter, field or destructured name in `ERROR_NAMES`.
 * No text of an error: what a helper is given, a condition, `!x`, `Boolean(x)`, an error's fields in
 * `FACT_FIELDS`, the result of a function of the same file declared to return a number or a boolean, a
 * parameter whose type is a number, a boolean or fixed words, and a field of an entry in a list
 * (`list.map((e) => e.id)`) that is not named as a list of errors.
 *
 * Not seen: an error's text under another name out of a function or a parameter; one put on an object
 * or in a list after it was made; a log method under another name (`const { warn } = log`);
 * `log.with(…)`; a named handler in `.catch(handler)`; a text from the turn that is no error; and a route
 * file registered from inside a file on these lists, as `data-routes.ts` does with `answer-checks-routes.ts`,
 * unless it is put on one by hand. What `src/dashboard/routes.ts` itself imports, the guard's test checks.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { sourceFiles } from "./layers.ts";

const COMPARES = new Set(["instanceof", "in", "===", "!==", "==", "!=", "<", ">", "<=", ">="]);
/** What a log call's method is named. */
const LEVELS = new Set(["trace", "debug", "info", "warn", "warning", "error", "fatal", "log"]);
/** What an array method hands each entry to. */
const LIST_METHODS = /^(?:map|filter|flatMap|forEach|some|every|find\w*|reduce\w*|sort|toSorted)$/;
const HELPERS = new Set(["loggedError", "loggedFacts", "loggedText", "loggedTitle", "loggedThrow", "loggedPath"]);

/** Where a turn from the web, Slack or Telegram runs, and what runs for it when it is over. */
export const TURN_PATHS: readonly string[] = [
  "src/ai/", "src/answer-sources/", "src/bot/", "src/chat/", "src/core/", "src/db/", "src/gcp/", "src/goals/", "src/memory/",
  "src/observability/", "src/research/", "src/scheduler/", "src/slack/", "src/startup/", "src/tracing/", "src/utils/", "src/voice/",
  "src/index.ts", "src/wiki/discuss-engine.ts", "src/wiki/store.ts",
];
const routeFile = (name: string) => `src/dashboard/routes/${name}.ts`;
/** The files whose routes the `nais` profile registers (`src/dashboard/route-groups.ts`), the readiness
 *  probe, the login in front of them, and what of the wiki code is given a reader's words there. */
export const ROUTE_PATHS: readonly string[] = [
  ...["agents-routes", "answer-checks-routes", "data-routes", "graph-routes", "indexing-routes", "jira-routes", "jira-thread-run", "json-request",
    "memsearch-routes", "models-routes", "research-routes", "research-sse", "route-utils", "search-routes", "sse-routes", "tools-routes",
    "traces-routes", "wiki-answers", "wiki-graph", "wiki-page-map", "wiki-provenance", "wiki-quiz", "wiki-read-scope", "wiki-routes", "wiki-start-search",
    "usage-routes", "wiki-start-side", "wiki-work-map"].map(routeFile),
  "src/auth/", "src/dashboard/health.ts", "src/dashboard/routes.ts", "src/dashboard/self-check.ts", "src/dashboard/uncaught-route-error.ts", "src/dashboard/usage-report.ts", "src/wiki/start-search-service.ts",
  "src/today/", "src/wiki/readonly.ts", "src/wiki/registry-memo.ts",
];
const TEXT_FIELDS = new Set(["message", "stack"]);
export const ERROR_NAMES: ReadonlySet<string> = new Set(["e", "err", "error", "ex", "exception", "reason", "cause", "stderr", "detail", "errorMessage", "errMsg", "errorText"]);
const FACT_FIELDS = new Set(["name", "code", "status", "length", "retryAfterMs"]);
/** After `x.message`: still its text. Any other field means `message` is an object, as Telegram's is. */
const TEXT_METHODS = /^(?:slice|substring|substr|trim\w*|replace\w*|split|toString|to\w+Case|concat|at|charAt|match\w*|pad\w+)$/;

export interface Site {
  line: number;
  /** The expression that holds the text. */
  text: string;
}

type Fn = ts.ArrowFunction | ts.FunctionExpression;
const isFn = (n: ts.Node): n is Fn => ts.isArrowFunction(n) || ts.isFunctionExpression(n);

const inner = (e: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) ? inner(e.expression) : e;

function isLogger(e: ts.Expression, bound: ReadonlySet<string>): boolean {
  const x = inner(e);
  if (ts.isIdentifier(x)) return bound.has(x.text) || /^(?:console|log|logger|\w+(?:Log|Logger))$/.test(x.text);
  if (ts.isPropertyAccessExpression(x)) return /^(?:log|logger)$/.test(x.name.text);
  return ts.isCallExpression(x) && ts.isIdentifier(x.expression) && /^getLog(?:ger)?$/.test(x.expression.text);
}

function isLogCall(c: ts.CallExpression, bound: ReadonlySet<string>): boolean {
  const f = inner(c.expression);
  if (ts.isPropertyAccessExpression(f)) return LEVELS.has(f.name.text) && isLogger(f.expression, bound);
  return ts.isElementAccessExpression(f) && isLogger(f.expression, bound);
}

/** The parameter holds a value something threw or rejected with. */
function isCaughtParam(p: ts.ParameterDeclaration): boolean {
  const fn = p.parent;
  if (!isFn(fn) || !ts.isCallExpression(fn.parent) || !ts.isPropertyAccessExpression(fn.parent.expression) || fn.parameters[0] !== p) return false;
  const { expression, arguments: args } = fn.parent;
  const method = expression.name.text;
  return method === "catch" || (method === "then" && args[1] === fn)
    || (method === "on" && ts.isStringLiteralLike(args[0]!) && /^(?:uncaught|unhandled|error$)/.test(args[0].text));
}

/** The type is a number, a boolean or fixed words: nothing in it is an error's text. */
function holdsNoText(t: ts.TypeNode | undefined): boolean {
  if (!t) return false;
  if (ts.isUnionTypeNode(t)) return t.types.every(holdsNoText);
  return ts.isLiteralTypeNode(t) || t.kind === ts.SyntaxKind.NumberKeyword || t.kind === ts.SyntaxKind.BooleanKeyword;
}

/** The list whose method hands this callback its entries. */
function listOf(p: ts.ParameterDeclaration): ts.Expression | null {
  const call = p.parent.parent;
  if (!isFn(p.parent) || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return null;
  return LIST_METHODS.test(call.expression.name.text) ? call.expression.expression : null;
}

/** `e.id`: a field is read, not the value itself and not a method of it. */
const readsField = (use: ts.Identifier): boolean =>
  ts.isPropertyAccessExpression(use.parent) && !(ts.isCallExpression(use.parent.parent) && use.parent.parent.expression === use.parent);

/** The expressions a name in this file stands for at `use`, and whether it is an error by itself. */
function resolve(use: ts.Identifier): { caught: boolean; from: ts.Expression[] } | null {
  for (let scope: ts.Node | undefined = use.parent; scope; scope = scope.parent) {
    let found: { caught: boolean; from: ts.Expression[] } | null = null;
    const look = (n: ts.Node): void => {
      if (found) return;
      if (ts.isBindingElement(n) && ts.isIdentifier(n.name) && n.name.text === use.text) {
        const key = n.propertyName && ts.isIdentifier(n.propertyName) ? n.propertyName.text : n.name.text;
        // A handler's `{ message }` is what someone sent; one read out of a value can be an error's.
        found = { caught: ERROR_NAMES.has(key) || (TEXT_FIELDS.has(key) && !ts.isParameter(n.parent.parent)), from: [] };
      } else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === use.text) {
        found = { caught: false, from: n.initializer ? [n.initializer] : [] };
      } else if (ts.isParameter(n) && ts.isIdentifier(n.name) && n.name.text === use.text) {
        const list = listOf(n);
        // A field of a list's entry is an error's only when the list is one of errors.
        const entry = list && readsField(use) && !/err|fail|exception|reason|cause|reject/i.test(list.getText());
        found = { caught: isCaughtParam(n) || (ERROR_NAMES.has(use.text) && !entry && !holdsNoText(n.type)), from: list ? [list] : [] };
      } else if (ts.isVariableDeclaration(n) || ts.isParameter(n)) {
        if (!ts.isIdentifier(n.name)) n.name.elements.forEach((el) => look(el));
      } else if (ts.isBindingElement(n) && !ts.isIdentifier(n.name)) n.name.elements.forEach((el) => look(el));
    };
    if (ts.isCatchClause(scope) && scope.variableDeclaration) {
      look(scope.variableDeclaration);
      if (found) return { caught: true, from: [] };
    } else if (ts.isFunctionLike(scope)) scope.parameters.forEach(look);
    else if (ts.isForOfStatement(scope) || ts.isForStatement(scope) || ts.isForInStatement(scope)) {
      if (scope.initializer && ts.isVariableDeclarationList(scope.initializer)) scope.initializer.declarations.forEach(look);
    } else if (ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isCaseClause(scope) || ts.isDefaultClause(scope)) {
      for (const s of scope.statements) if (ts.isVariableStatement(s)) s.declarationList.declarations.forEach(look);
    }
    const hit = found as { caught: boolean; from: ts.Expression[] } | null;
    if (!hit) continue;
    const assigned = (n: ts.Node): void => {
      if (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.EqualsToken || n.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) && ts.isIdentifier(n.left) && n.left.text === use.text) hit.from.push(n.right);
      ts.forEachChild(n, assigned);
    };
    assigned(scope);
    return hit;
  }
  return null;
}

/** `f` is a function of this file that is declared to return a number or a boolean. */
function givesNoText(f: ts.Identifier): boolean {
  return f.getSourceFile().statements.some((s) => {
    const made = ts.isFunctionDeclaration(s) ? [s] : ts.isVariableStatement(s) ? s.declarationList.declarations.map((d) => d) : [];
    return made.some((d) => {
      const fn = ts.isVariableDeclaration(d) ? d.initializer : d;
      const type = d.name?.getText() === f.text && fn && ts.isFunctionLike(fn) ? fn.type?.kind : undefined;
      return type === ts.SyntaxKind.NumberKeyword || type === ts.SyntaxKind.BooleanKeyword;
    });
  });
}

/** The first part of `e` that writes an error's text. */
function errorText(e: ts.Node, seen: Set<ts.Node> = new Set()): ts.Node | null {
  if (seen.has(e)) return null; // read once already and held no text, or a variable set from itself
  seen.add(e);
  const down = (n: ts.Node | undefined) => (n ? errorText(n, seen) : null);
  if (ts.isTypeNode(e) || ts.isTypeOfExpression(e)) return null;
  if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && (HELPERS.has(e.expression.text) || e.expression.text === "Boolean" || givesNoText(e.expression))) return null;
  if (ts.isPrefixUnaryExpression(e)) return null; // !x, -x
  if (ts.isBinaryExpression(e) && COMPARES.has(e.operatorToken.getText())) return null;
  if (ts.isConditionalExpression(e)) return down(e.whenTrue) ?? down(e.whenFalse);
  if (ts.isPropertyAccessExpression(e)) {
    if (TEXT_FIELDS.has(e.name.text) || ERROR_NAMES.has(e.name.text)) return e;
    if (FACT_FIELDS.has(e.name.text)) return null;
    if (ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === "message" && !TEXT_METHODS.test(e.name.text)) return null;
    const from = ts.isIdentifier(e.expression) ? resolve(e.expression)?.from : undefined;
    if (from?.length === 1 && ts.isObjectLiteralExpression(from[0]!)) return down(from[0].properties.find((p) => p.name?.getText() === e.name.text));
    return down(e.expression);
  }
  if (ts.isPropertyAssignment(e)) return down(e.initializer);
  if (ts.isIdentifier(e)) {
    const what = resolve(e);
    if (what?.caught) return e;
    for (const from of what?.from ?? []) if (down(from)) return e;
    return null;
  }
  if (ts.isArrowFunction(e) && !ts.isBlock(e.body)) return down(e.body);
  let hit: ts.Node | null = null;
  if (ts.isFunctionLike(e) && "body" in e && e.body && ts.isBlock(e.body as ts.Node)) {
    // Only what a callback returns reaches the line; what else it does with an error has its own log call.
    const returns = (n: ts.Node): void => {
      if (ts.isReturnStatement(n)) hit ??= down(n.expression);
      else if (!ts.isFunctionLike(n)) ts.forEachChild(n, returns);
    };
    returns(e.body as ts.Node);
    return hit;
  }
  ts.forEachChild(e, (c) => void (hit ??= down(c)));
  return hit;
}

export function scanSource(file: string, source: string): Site[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const bound = new Set<string>();
  const bind = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && /\bgetLog(?:ger)?\(/.test(n.initializer.getText(sf))) bound.add(n.name.text);
    ts.forEachChild(n, bind);
  };
  bind(sf);
  const sites: Site[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && isLogCall(n, bound)) {
      const hit = n.arguments.map((a) => errorText(a)).find(Boolean);
      if (hit) sites.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, text: hit.getText(sf).replace(/\s+/g, " ").slice(0, 60) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return sites;
}

/** `src/x.ts 2 reason` per line. */
export function parseExceptions(text: string): Map<string, { count: number; reason: string }> {
  const out = new Map<string, { count: number; reason: string }>();
  for (const line of text.split("\n").filter((l) => l.trim() && !l.startsWith("#"))) {
    const m = line.match(/^(\S+) (\d+) (\S.*)$/);
    if (!m || out.has(m[1]!)) throw new Error(`not "<path> <count> <reason>", or a second line for a file: ${line}`);
    out.set(m[1]!, { count: Number(m[2]), reason: m[3]! });
  }
  return out;
}

export const isUnder = (file: string, paths: readonly string[]): boolean => paths.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p));

export function scanTurn(root: string, paths: readonly string[] = [...TURN_PATHS, ...ROUTE_PATHS]): Map<string, Site[]> {
  const out = new Map<string, Site[]>();
  for (const file of sourceFiles(root, ["src"]).filter((f) => isUnder(f, paths))) {
    const sites = scanSource(file, readFileSync(path.join(root, file), "utf8"));
    if (sites.length) out.set(file, sites);
  }
  return out;
}
