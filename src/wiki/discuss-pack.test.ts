/**
 * Discuss's context pack (`discuss-pack.ts`) and the handoff prompt it feeds
 * (`discuss-prompt.ts`): the mask keeps line numbers, the section is bounded
 * with a marked cut, a passage not placed carries no section, the whole
 * selection is located however long, and the prompt carries five things,
 * question last, and stays near the prototype's size.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildContextPack, packMask, PACK_SECTION_MAX } from "./discuss-pack.ts";
import { HANDOFF_SELECTION_MAX, STATUS_FACTS_MAX } from "./discuss-bounds.ts";
import { parseHandoffBody } from "./discuss-body.ts";
import { buildHandoff, HANDOFF_PROMPT_MAX, planCardCommand, quoteFor, renderHandoffPrompt } from "./discuss-prompt.ts";
import { parseDiscussReaderConfig, readWikiReaderConfig } from "./store.ts";
import { readerPayload } from "./render.ts";
import { PLAN_CARD_SKILL_SCRIPT, planCardTargetFor } from "./plan-card.ts";
import { testTempDir } from "../test/temp-dir.ts";

const page = (...lines: string[]) => lines.join("\n") + "\n";

const PLAN = page(
  "---", //                                   1
  "title: Harbour plan",
  "plan_status: in-flight",
  "---",
  "", //                                      5
  "# Harbour plan",
  "",
  "## Design",
  "",
  '<Fold title="Routes" summary="three">', // 10
  "",
  "- **B4, late.** The ferry's `dock_time` is earlier than the first bell.",
  'A <Fact n="1" v="ok">checked</Fact> claim.',
  "",
  "```md", //                                 15
  "<Callout>kept as code</Callout>",
  "```",
  "",
  "</Fold>",
  "", //                                      20
  "## Other",
  "",
  "Other text.",
);

const ABS = "/home/example/wiki/plans/harbour.mdx";
const input = { wiki: "w", relPath: "plans/harbour.mdx", title: "Harbour plan", absPath: ABS, raw: PLAN };
/** B4's bullet as the reader shows it, with the context the client reads. */
const B4 = {
  selection: "B4, late. The ferry's dock_time is earlier than the first bell.",
  before: "Design Routes three",
  after: "A checked claim. <Callout>kept as code</Callout>",
  heading: "Design",
};

describe("the mask", () => {
  test("frontmatter and block component tag lines become empty lines, one for one; code and fact wrappers stay", () => {
    const m = packMask(PLAN);
    expect(m.length).toBe(PLAN.split("\n").length);
    expect(m.slice(0, 4)).toEqual(["", "", "", ""]);
    expect(m[9]).toBe("");
    expect(m[18]).toBe("");
    expect(m[12]).toBe('A <Fact n="1" v="ok">checked</Fact> claim.');
    expect(m[15]).toBe("<Callout>kept as code</Callout>");
    expect(m[11]).toContain("B4, late.");
  });
});

describe("the pack", () => {
  test("a passage: its lines, the section it sits in with the file's line numbers, the headings", () => {
    const pack = buildContextPack({ ...input, ...B4 });
    expect(pack.location).toMatchObject({ found: "exact", fromLine: 12, toLine: 12 });
    expect(pack.section).toMatchObject({ heading: "Design", fromLine: 8, toLine: 19, cut: false });
    expect(pack.section!.text.split("\n")[12 - 8]).toContain("B4, late.");
    expect(pack.headingTrail).toEqual(["Harbour plan", "Design"]);
    expect(pack.headings.map((h) => h.text)).toEqual(["Harbour plan", "Design", "Other"]);
    expect(pack.path).toBe(ABS);
  });
  test("the whole page: no passage, the text from the top under the same bound", () => {
    const pack = buildContextPack(input);
    expect(pack.passage).toBeNull();
    expect(pack.location).toBeNull();
    expect(pack.section!.fromLine).toBe(5);
  });
  test("finding 8: a passage not placed carries no section (never the head of the page)", () => {
    const pack = buildContextPack({ ...input, selection: "Not on this page at all." });
    expect(pack.location).toMatchObject({ found: "none" });
    expect(pack.section).toBeNull();
    expect(pack.headingTrail).toEqual([]);
  });
  test("a section past the bound is cut, and the cut is marked", () => {
    const long = page("# L", "", ...Array.from({ length: 400 }, (_, k) => `Line ${k} of a very long section about the harbour.`));
    const pack = buildContextPack({ ...input, raw: long, selection: "Line 3 of a very long section about the harbour.", before: "Line 2 of a very long section about the harbour.", after: "Line 4 of a very long section about the harbour." });
    expect(pack.section!.cut).toBe(true);
    expect(pack.section!.text.length).toBeLessThan(PACK_SECTION_MAX + 200);
    expect(pack.section!.text).toMatch(/\[… cut at 12,000 characters; the section runs to line 402 …\]$/);
  });
  test("status loop PR 5: the facts are in the pack only when the server passes them, bounded; a request body never reaches them", () => {
    expect(buildContextPack(input).statusFacts).toBeNull();
    expect(buildContextPack({ ...input, statusFacts: "Status row of w:plans/harbour.mdx." }).statusFacts).toBe("Status row of w:plans/harbour.mdx.");
    expect(buildContextPack({ ...input, statusFacts: "x".repeat(STATUS_FACTS_MAX + 50) }).statusFacts).toHaveLength(STATUS_FACTS_MAX);
    // The parsed body carries the flag and nothing a pack reads as facts, so spreading it into the input adds none.
    const body = parseHandoffBody({ relPath: "plans/harbour.mdx", question: "q", statusRow: true, facts: "from the browser" });
    expect(body).toMatchObject({ statusRow: true });
    expect(body).not.toHaveProperty("facts");
    expect(buildContextPack({ ...input, ...(body as object) }).statusFacts).toBeNull();
    expect(parseHandoffBody({ relPath: "plans/harbour.mdx", question: "q", statusFacts: "from the browser" })).toBe("statusFacts is built on the server: send statusRow: true");
  });
    test("a selection past the shared bound is refused, never cut", () => {
    expect(() => buildContextPack({ ...input, selection: "x".repeat(HANDOFF_SELECTION_MAX + 1) })).toThrow(RangeError);
  });
});

describe("the prompt", () => {
  test("a path with a space is quoted in the card command", () => {
    expect(planCardCommand("/opt/pc.ts", "/home/a b/p.mdx")).toBe("bun --no-env-file /opt/pc.ts '/home/a b/p.mdx'");
  });
});

describe("the reader config key and the page payload", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await testTempDir(path.join(tmpdir(), "muninn-discuss-cfg-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  test("readWikiReaderConfig reads the block from .wiki-reader.json", async () => {
    const on = path.join(dir, "on");
    const bad = path.join(dir, "bad");
    await Bun.write(path.join(on, ".wiki-reader.json"), JSON.stringify({ discuss: { handoff: true } }));
    await Bun.write(path.join(bad, ".wiki-reader.json"), JSON.stringify({ discuss: { handoff: "yes" } }));
    expect((await readWikiReaderConfig(on))?.discuss).toEqual({ handoff: true });
    expect((await readWikiReaderConfig(bad))?.discuss).toEqual({ handoff: false });
  });
  test("finding 10: the payload offers it only where the route is registered, on an opted-in wiki, to an admin", () => {
    const cfg = (handoff: boolean) => ({ discuss: { handoff } }) as never;
    const admin = { roles: [], admin: true };
    expect(readerPayload("w", cfg(true), undefined, admin, false, true).discussHandoff).toBe(true);
    // The read slice (MUNINN_PROFILE=nais) registers no tool route.
    expect(readerPayload("w", cfg(true), undefined, admin, false, false).discussHandoff).toBe(false);
    expect(readerPayload("w", cfg(true), undefined, { roles: [], admin: false }, false, true).discussHandoff).toBe(false);
    expect(readerPayload("w", cfg(false), undefined, admin, false, true).discussHandoff).toBe(false);
    expect(readerPayload("w", null, undefined, admin, false, true).discussHandoff).toBe(false);
  });
  test("P3: the tab's flag needs the rules file, the route registered and an admin; not discuss.handoff", () => {
    const admin = { roles: [], admin: true };
    expect(readerPayload("w", null, undefined, admin, false, true, true).discussAgent).toBe(true);
    expect(readerPayload("w", null, undefined, admin, false, true, false).discussAgent).toBe(false);
    expect(readerPayload("w", null, undefined, admin, false, false, true).discussAgent).toBe(false);
    expect(readerPayload("w", null, undefined, { roles: [], admin: false }, false, true, true).discussAgent).toBe(false);
  });
});
