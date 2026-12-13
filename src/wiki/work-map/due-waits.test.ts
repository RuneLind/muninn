/**
 * A Needs you item's `due` and `waits` (status-loop PR 4) through all four
 * places a field has to pass: the answer schema, the normalizer, the stored
 * map's schema and the map file, read back as the GET and the card read it.
 */
import { expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDir } from "../../test/temp-dir.ts";
import { WORK_MAP_SYSTEM_PROMPT } from "./digest.ts";
import { joinWorkMap } from "./join.ts";
import { readMapFile } from "./map-file.ts";
import { normalizeWorkMapAnswer, type NormalizeContext } from "./normalize.ts";
import { WORK_MAP_VERSION, workMapAnswerSchema, type WorkMap } from "./schema.ts";
import { WORK_MAP_FILE, writeWorkMapFile } from "./write.ts";

const rel = new Map([["p1", "plans/alpha.mdx"], ["p2", "plans/beta.mdx"]]);
const ctx: NormalizeContext = { rel, nowMs: 0, sessionsSinceMs: 0, gitTouches: new Map(), workEvents: () => undefined };
const effort = { id: "alpha", name: "Alpha", state: "active", pages: [{ id: "p1", role: "plan" }, { id: "p2", role: "plan" }] };

function mapOf(needsYou: unknown[]): WorkMap {
  const parsed = workMapAnswerSchema.parse({ summary: "", needsYou, efforts: [effort] });
  return {
    version: WORK_MAP_VERSION,
    wiki: "w",
    runAtMs: 1,
    model: "m",
    coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 0, activePages: 2, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
    ...normalizeWorkMapAnswer(parsed, ctx),
  };
}

test("a model answer's due and waits survive normalize, the map write and the read", async () => {
  const map = mapOf([
    { title: "Answer O1", kind: "decision", why: "w", action: "a", pages: ["p1"], due: "2026-12-20", waits: "fag on ⟨p2⟩" },
    { title: "No facts", kind: "verify", why: "w", action: "a", pages: ["p2"] },
    { title: "Bad day", kind: "verify", why: "w", action: "a", pages: ["p2"], due: "2026-02-30", waits: "  " },
    { title: "Prose day", kind: "verify", why: "w", action: "a", pages: ["p2"], due: "next Friday", waits: 7 },
  ]);
  const dir = await testTempDir(path.join(tmpdir(), "work-map-due-"));
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(path.join(dir, "log.md"), "# Log\n");
    const out = await writeWorkMapFile({ wikiDir: dir, content: `${JSON.stringify(map, null, 1)}\n`, commitMessage: "m", isReadonly: () => false, isReadonlyRoot: () => false, commit: null });
    expect(out.outcome).toBe("written");
    const back = readMapFile(await readFile(path.join(dir, WORK_MAP_FILE), "utf8"));
    expect(back?.kind).toBe("work");
    const needs = (back!.map as WorkMap).needsYou;
    expect(needs.map((n) => [n.title, n.due, n.waits])).toEqual([
      ["Answer O1", "2026-12-20", "fag on ⟦plans/beta.mdx⟧"],
      ["No facts", undefined, undefined],
      ["Bad day", undefined, undefined],
      ["Prose day", undefined, undefined],
    ]);
    // The join keeps both, and resolves a page marker in waits like the other prose.
    const joined = joinWorkMap(back!.map as WorkMap, [{ relPath: "plans/beta.mdx" }, { relPath: "plans/alpha.mdx" }], 2);
    expect(joined.needsYou[0]).toMatchObject({ due: "2026-12-20", waits: "fag on ⟦plans/beta.mdx⟧" });
    // A marker to a page the listing no longer holds becomes its stem, in waits too.
    const gone = joinWorkMap(back!.map as WorkMap, [{ relPath: "plans/alpha.mdx" }], 2);
    expect(gone.needsYou[0]!.waits).toBe("fag on beta");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a map written before the fields still reads", () => {
  const old = mapOf([{ title: "t", kind: "decision", why: "", action: "", pages: [] }]);
  const text = JSON.stringify(old);
  expect(text).not.toContain('"due"');
  expect((readMapFile(text)?.map as WorkMap).needsYou).toEqual([{ title: "t", kind: "decision", why: "", action: "", pages: [] }]);
});

test("the prompt asks for both fields, in the shape and in a rule", () => {
  expect(WORK_MAP_SYSTEM_PROMPT).toContain('"due": "YYYY-MM-DD" or omitted');
  expect(WORK_MAP_SYSTEM_PROMPT).toContain('"waits": string or omitted');
  expect(WORK_MAP_SYSTEM_PROMPT).toContain("needsYou[].due and needsYou[].waits are facts");
});
