/**
 * How a sweep's stdout and exit code read. `__fixtures__/status-sweep-output.json`
 * is a copy of claude-skills `plan-status-sweep/scripts/fixtures/sweep-output.json`
 * (a real run's output on a made-up wiki; its own `sweep-contract.test.ts` checks
 * the script still prints that shape). Copy it again when the contract moves.
 */

import { describe, expect, test } from "bun:test";
import fixture from "../__fixtures__/status-sweep-output.json";
import { RUN_PROC_TRUNCATED_MARKER } from "../../utils/run-proc.ts";
import { firstLine, readSweepEnding, SWEEP_JSON_VERSION } from "./parse.ts";

/** The contract fixture pins every field, so its own run has a failed search
 *  and failed PR lookups (partial here), and a reachable muninn; the cases below start from a plain
 *  success with muninn unreachable. */
const clean = {
  ...fixture,
  meta: { ...fixture.meta, facts: { ...fixture.meta.facts, kept: [], missing: [], searchFailures: {} }, stale: { error: "muninn not reachable" } },
};
const text = JSON.stringify(clean);

describe("readSweepEnding", () => {
  test("the copied fixture is version 1 with a report of pages", () => {
    expect(fixture.version).toBe(SWEEP_JSON_VERSION);
    expect(fixture.report.length).toBeGreaterThan(0);
    expect(fixture.meta.missingPages).toEqual(["plans/deleted-since-the-index.mdx"]);
  });

  test("the contract fixture as printed reads as partial: its run has a failed search", () => {
    const e = readSweepEnding(JSON.stringify(fixture), "", 0);
    expect(e.outcome).toBe("partial");
    expect(e.outcome === "partial" && e.searchError).toContain("TEST-702");
  });

  test("exit 0 with JSON is a success, with meta.stale.error surfaced", () => {
    const e = readSweepEnding(text, "", 0);
    expect(e.outcome).toBe("success");
    if (e.outcome === "failed") throw new Error("unreachable");
    expect(e.staleError).toBe("muninn not reachable");
    expect(e.factsError).toBeNull();
    expect(e.output.report.map((r) => r.page)).toContain("plans/two-own-keys.mdx");
  });

  test("exit 1 with JSON is partial: the result is kept, the facts error named", () => {
    const withErr = JSON.stringify({ ...clean, meta: { ...clean.meta, facts: { ...clean.meta.facts, error: "lock held by pid 42" } } });
    const e = readSweepEnding(withErr, "", 1);
    expect(e).toMatchObject({ outcome: "partial", factsError: "lock held by pid 42" });
    expect(readSweepEnding(text, "", 1)).toMatchObject({ outcome: "partial", factsError: "the facts write failed (exit 1)" });
  });

  test("failed PR searches make a run partial, by count and first message; missing refs do not", () => {
    const facts = (over: Record<string, unknown>) => JSON.stringify({ ...clean, meta: { ...clean.meta, facts: { ...clean.meta.facts, ...over } } });
    const limited = facts({ searchFailures: { "TEST-101": "GraphQL: API rate limit already exceeded for user ID 1.", "TEST-102": "GraphQL: API rate limit already exceeded" } });
    expect(readSweepEnding(limited, "", 0)).toMatchObject({
      outcome: "partial",
      searchError: "2 PR searches failed, first TEST-101: GraphQL: API rate limit already exceeded for user ID 1.",
    });
    expect(readSweepEnding(facts({ searchFailures: { "TEST-9": "boom" } }), "", 1)).toMatchObject({ outcome: "partial", searchError: "1 PR search failed, first TEST-9: boom" });
    const missing = facts({ missing: [{ id: "o/r#1", failure: "gh pr view failed: GraphQL: Could not resolve to a PullRequest with the number of 1. (repository.pullRequest)" }], searchFailures: {} });
    expect(readSweepEnding(missing, "", 0)).toMatchObject({ outcome: "success", searchError: null, lookupError: null });
  });

  test("a PR that was read but whose release lookup failed is no failed PR lookup", () => {
    const release = JSON.stringify({ ...clean, meta: { ...clean.meta, facts: { ...clean.meta.facts, missing: [{ id: "o/r#1", failure: "release list for o/r failed" }] } } });
    expect(readSweepEnding(release, "", 0)).toMatchObject({ outcome: "success", lookupError: null });
  });

  test("no JSON is a failure with the first stderr line", () => {
    expect(readSweepEnding("", "\n  boom: gh not found\nstack…", 1)).toEqual({ outcome: "failed", error: "the sweep printed no JSON (exit 1): boom: gh not found" });
    expect(readSweepEnding("not json", "", 0)).toEqual({ outcome: "failed", error: "the sweep printed no JSON (exit 0)" });
  });

  test("exit 2 (usage) is a failure", () => {
    expect(readSweepEnding("", "usage: sweep.ts …", 2)).toEqual({ outcome: "failed", error: "the sweep printed no JSON (exit 2): usage: sweep.ts …" });
    expect(readSweepEnding(text, "", 2).outcome).toBe("failed");
  });

  test("an unknown version is a failure naming it", () => {
    expect(readSweepEnding(JSON.stringify({ ...fixture, version: 2 }), "", 0)).toEqual({
      outcome: "failed",
      error: "the sweep printed JSON version 2; muninn reads version 1",
    });
    expect(readSweepEnding(JSON.stringify({ meta: {}, report: [] }), "", 0)).toMatchObject({ outcome: "failed", error: expect.stringContaining("version null") });
  });

  test("an unknown version carries the first stderr line", () => {
    expect(readSweepEnding(JSON.stringify({ ...fixture, version: 2 }), "\n warn: old script\nmore", 0)).toEqual({
      outcome: "failed",
      error: "the sweep printed JSON version 2; muninn reads version 1: warn: old script",
    });
  });

  test("output cut at runProc's cap says so, not «no JSON»", () => {
    const cut = text.slice(0, 1000) + RUN_PROC_TRUNCATED_MARKER;
    expect(readSweepEnding(cut, "", 0)).toEqual({ outcome: "failed", error: "the sweep's output passed the 8 MB cap and was cut (exit 0)" });
    expect(readSweepEnding(cut, "late: x", 1)).toEqual({ outcome: "failed", error: "the sweep's output passed the 8 MB cap and was cut (exit 1): late: x" });
  });

  test("a report row without a page, or no meta, is a failure", () => {
    expect(readSweepEnding(JSON.stringify({ version: 1, meta: {}, report: [{ title: "x" }] }), "", 0).outcome).toBe("failed");
    expect(readSweepEnding(JSON.stringify({ version: 1, report: [] }), "", 0).outcome).toBe("failed");
  });

  test("firstLine skips blank lines and caps a long one", () => {
    expect(firstLine("\n\n x \ny")).toBe("x");
    expect(firstLine("  ")).toBeNull();
    expect(firstLine("a".repeat(400))?.length).toBe(301);
  });
});
