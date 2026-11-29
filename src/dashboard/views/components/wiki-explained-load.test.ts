/**
 * wiki-explained.ts must load where `document` is a test's partial stub.
 * Several suites in this directory's one `bun test` process set
 * `globalThis.document` to an object without `createElement`
 * (search-trace-detail.test.ts among them); a module-level
 * `document.createElement` then throws when a later file imports the reader,
 * by test order alone (CI test-shard 1 on #919, 29.11.2026). The import runs
 * in a child process, so this file's verdict does not depend on what this
 * process loaded first.
 */
import { describe, expect, test } from "bun:test";
import path from "node:path";

describe("wiki-explained.ts module load", () => {
  test("imports under a stub document that has no createElement", () => {
    const mod = path.join(import.meta.dir, "wiki-explained.ts");
    const script = `globalThis.document = { getElementById: () => null }; await import(${JSON.stringify(mod)}); console.log("loaded");`;
    const r = Bun.spawnSync([process.execPath, "--no-env-file", "-e", script], { stdout: "pipe", stderr: "pipe" });
    const out = r.stdout.toString();
    const err = r.stderr.toString();
    expect({ exitCode: r.exitCode, out: out.trim(), err: err.includes("createElement") ? "createElement" : "" }).toEqual({ exitCode: 0, out: "loaded", err: "" });
  });
});
