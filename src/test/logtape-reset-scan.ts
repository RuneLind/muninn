/**
 * The scan behind `src/test/logtape-reset-guard.test.ts`: a test file that
 * configures LogTape also resets it, so the next file in the same `bun test`
 * process starts unconfigured. LogTape's `configure()` without `reset: true`
 * throws `ConfigError: Already configured` when an earlier file left a config
 * behind, and that failure lands in whichever file happens to run next.
 *
 * It parses each file with the TypeScript compiler and reads the names bound by
 * an import from `@logtape/logtape` (named, renamed or a namespace). A file with
 * a call to `configure`/`configureSync` and no reference at all to
 * `reset`/`resetSync` (a call, or the function passed as a hook) is reported.
 *
 * What it does not see:
 *  - a reset done in a helper in another file, or through a re-export;
 *  - LogTape loaded by `require`/`import()` instead of an import declaration;
 *  - code inside strings, so a child script written out and run in its own
 *    process (`src/startup/uncaught-backstop.test.ts`) is never counted;
 *  - whether the reset is on every path: a file with one reset anywhere passes,
 *    even if another test leaves its own `configure` behind (a `finally` that
 *    calls `configure({ sinks: {}, reset: true })` still leaves it configured).
 */

import * as ts from "typescript";
import type { SourceEntry } from "./temp-dir-scan.ts";

const MODULE = "@logtape/logtape";
const CONFIGURE = new Set(["configure", "configureSync"]);
const RESET = new Set(["reset", "resetSync"]);

/** `path:line` of each LogTape configure call in a file that never resets LogTape. */
export function unresetConfigures(path: string, source: string): string[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const configureNames = new Set<string>();
  const resetNames = new Set<string>();
  const namespaces = new Set<string>();
  const importNames = new Set<ts.Identifier>();

  for (const stmt of file.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    if (stmt.moduleSpecifier.text !== MODULE) continue;
    const bindings = stmt.importClause?.namedBindings;
    if (!bindings || stmt.importClause?.isTypeOnly) continue;
    if (ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
      continue;
    }
    for (const el of bindings.elements) {
      if (el.isTypeOnly) continue;
      const imported = (el.propertyName ?? el.name).text;
      if (CONFIGURE.has(imported)) configureNames.add(el.name.text);
      if (RESET.has(imported)) resetNames.add(el.name.text);
      importNames.add(el.name);
      if (el.propertyName && ts.isIdentifier(el.propertyName)) importNames.add(el.propertyName);
    }
  }
  if (configureNames.size === 0 && namespaces.size === 0) return [];

  /** `ns.member` with `ns` a namespace import and `member` in `names`. */
  const nsMember = (node: ts.Node, names: Set<string>): boolean =>
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    namespaces.has(node.expression.text) &&
    names.has(node.name.text);

  const configureLines = new Set<number>();
  let resets = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if ((ts.isIdentifier(callee) && configureNames.has(callee.text)) || nsMember(callee, CONFIGURE)) {
        configureLines.add(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
      }
    }
    if (ts.isIdentifier(node) && resetNames.has(node.text) && !importNames.has(node)) {
      // A property name (`x.reset`, `{ reset: … }`) is not the imported binding.
      const p = node.parent;
      const isPropertyName = (ts.isPropertyAccessExpression(p) && p.name === node) || (ts.isPropertyAssignment(p) && p.name === node);
      if (!isPropertyName) resets++;
    }
    if (nsMember(node, RESET)) resets++;
    ts.forEachChild(node, visit);
  };
  visit(file);

  if (resets > 0) return [];
  return [...configureLines].sort((a, b) => a - b).map((line) => `${path}:${line}`);
}

/** Every unreset configure across `entries`. */
export function scanForUnresetConfigures(entries: SourceEntry[]): string[] {
  return entries.flatMap((e) => unresetConfigures(e.path, e.source));
}
