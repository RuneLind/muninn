import { test, expect, describe } from "bun:test";
import {
  buildDistillPrompt,
  parseDistillResult,
  buildSavedNotesBlock,
  REMEMBER_ANSWER_TRUNCATE,
  REMEMBER_SUMMARY_MAX,
} from "./remember.ts";

describe("parseDistillResult", () => {
  test("parses a clean JSON object", () => {
    const out = parseDistillResult(
      '{"content":"pgvector stores 384-dim embeddings","summary":"muninn uses pgvector 384-dim","tags":["pgvector","embeddings"]}',
    );
    expect(out).toEqual({
      content: "pgvector stores 384-dim embeddings",
      summary: "muninn uses pgvector 384-dim",
      tags: ["pgvector", "embeddings"],
    });
  });

  test("strips markdown fences", () => {
    const raw = '```json\n{"content":"a fact","summary":"a line","tags":["t"]}\n```';
    expect(parseDistillResult(raw)).toEqual({
      content: "a fact",
      summary: "a line",
      tags: ["t"],
    });
  });

  test("extracts JSON embedded in prose", () => {
    const raw = 'Here is the memory:\n{"content":"c","summary":"s","tags":[]}\nHope that helps.';
    expect(parseDistillResult(raw)).toEqual({ content: "c", summary: "s", tags: [] });
  });

  test("lowercases, trims, and caps tags at 3", () => {
    const out = parseDistillResult(
      '{"content":"c","summary":"s","tags":["  Alpha ","BETA","gamma","delta","epsilon"]}',
    );
    expect(out?.tags).toEqual(["alpha", "beta", "gamma"]);
  });

  test("drops non-string tags and empties", () => {
    const out = parseDistillResult(
      '{"content":"c","summary":"s","tags":["ok", 5, "", "  ", "two"]}',
    );
    expect(out?.tags).toEqual(["ok", "two"]);
  });

  test("defaults tags to [] when absent or non-array", () => {
    expect(parseDistillResult('{"content":"c","summary":"s"}')?.tags).toEqual([]);
    expect(parseDistillResult('{"content":"c","summary":"s","tags":"nope"}')?.tags).toEqual([]);
  });

  test("returns null when content is missing or empty", () => {
    expect(parseDistillResult('{"summary":"s","tags":[]}')).toBeNull();
    expect(parseDistillResult('{"content":"   ","summary":"s"}')).toBeNull();
  });

  test("returns null when summary is missing or empty", () => {
    expect(parseDistillResult('{"content":"c","tags":[]}')).toBeNull();
    expect(parseDistillResult('{"content":"c","summary":""}')).toBeNull();
  });

  test("returns null on malformed / non-object / empty input", () => {
    expect(parseDistillResult("not json at all")).toBeNull();
    expect(parseDistillResult('{"content": "c", "summary": ')).toBeNull();
    expect(parseDistillResult("[1,2,3]")).toBeNull();
    expect(parseDistillResult("")).toBeNull();
    expect(parseDistillResult("42")).toBeNull();
  });
});

describe("buildSavedNotesBlock", () => {
  test("returns null for an empty list", () => {
    expect(buildSavedNotesBlock([])).toBeNull();
  });

  test("returns null when every content is blank (drops empties)", () => {
    expect(buildSavedNotesBlock([{ content: "" }, { content: "   " }])).toBeNull();
  });

  test("renders one bullet per note, order preserved", () => {
    const block = buildSavedNotesBlock([
      { content: "first note" },
      { content: "second note" },
      { content: "third note" },
    ])!;
    expect(block).toContain("- first note");
    expect(block).toContain("- second note");
    expect(block).toContain("- third note");
    expect(block.indexOf("first note")).toBeLessThan(block.indexOf("second note"));
    expect(block.indexOf("second note")).toBeLessThan(block.indexOf("third note"));
  });

  test("trims content and drops blank rows while keeping order", () => {
    const block = buildSavedNotesBlock([
      { content: "  kept one  " },
      { content: "   " },
      { content: "kept two" },
    ])!;
    expect(block).toContain("- kept one\n- kept two");
  });
});
