import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { unresetConfigures, scanForUnresetConfigures } from "./logtape-reset-scan.ts";
import { listGuardedFiles, readEntries } from "./temp-dir-scan.ts";

/**
 * A test file that configures LogTape resets it too. Left configured, the next
 * file in the same `bun test` process fails at its own `configure()` with
 * `ConfigError: Already configured` (PR #955: `cross-wiki-targets.test.ts`
 * broke `work-map/loop.test.ts`). The scan and what it does not see:
 * `logtape-reset-scan.ts`.
 */

const ROOT = join(import.meta.dir, "..", "..");
const IMP = `import { configure, reset, type LogRecord } from "@logtape/logtape";\n`;
const CFG = `await configure({ sinks: {}, loggers: [], reset: true });\n`;

/** [case, source, configure lines reported]. */
const CASES: [string, string, number[]][] = [
  ["configure with an afterEach reset", IMP + CFG + `afterEach(async () => { await reset(); });`, []],
  ["configure with reset passed as the hook", IMP + CFG + `afterAll(reset);`, []],
  ["configure and no reset", IMP + CFG, [2]],
  ["configure torn down by configure({ reset: true })", IMP + CFG + `try { run(); } finally {\n${CFG}}`, [2, 4]],
  ["reset only as an option key or a property", IMP + CFG + `x.reset(); const o = { reset: 1 };`, [2]],
  ["renamed reset", `import { configure, reset as resetLogging } from "@logtape/logtape";\n${CFG}afterAll(() => resetLogging());`, []],
  ["renamed configure, no reset", `import { configure as cfg } from "@logtape/logtape";\nawait cfg({});`, [2]],
  ["configureSync with resetSync", `import { configureSync, resetSync } from "@logtape/logtape";\nconfigureSync({});\nafterAll(resetSync);`, []],
  ["configureSync and no reset", `import { configureSync } from "@logtape/logtape";\nconfigureSync({});`, [2]],
  ["namespace import, no reset", `import * as lt from "@logtape/logtape";\nawait lt.configure({});`, [2]],
  ["namespace import with reset", `import * as lt from "@logtape/logtape";\nawait lt.configure({});\nafterAll(() => lt.reset());`, []],
  ["reset imported but never used", IMP + CFG, [2]],
  ["configure from another module", `import { configure } from "./other.ts";\nconfigure({});`, []],
  ["configure in a child script string", "const s = `import { configure } from \"@logtape/logtape\";\\nawait configure({});`;", []],
  ["import only, no call", IMP, []],
];

describe("logtape reset scan", () => {
  for (const [name, source, lines] of CASES) {
    test(`${lines.length ? "reports" : "passes"}: ${name}`, () => {
      expect(unresetConfigures("a.test.ts", source)).toEqual(lines.map((l) => `a.test.ts:${l}`));
    });
  }
});

describe("logtape reset guard", () => {
  test("no test file leaves LogTape configured", () => {
    const files = listGuardedFiles(ROOT);
    expect(files.length).toBeGreaterThan(100);
    expect(files).toContain("src/wiki/cross-wiki-targets.test.ts");
    expect(scanForUnresetConfigures(readEntries(ROOT, files))).toEqual([]);
  });
});
