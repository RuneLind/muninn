import { test, expect, describe } from "bun:test";
import { splitMessage } from "../utils/split-message.ts";

describe("splitMessage", () => {
  test("returns single chunk for short text", () => {
    const chunks = splitMessage("hello world", 100);
    expect(chunks).toEqual(["hello world"]);
  });

  test("force-splits when no good split point", () => {
    const text = "a".repeat(200);
    const chunks = splitMessage(text, 100);
    expect(chunks.length).toBe(2);
    expect(chunks[0]!.length).toBe(100);
    expect(chunks[1]!.length).toBe(100);
  });

  test("preserves all content across chunks", () => {
    const text = "first line\nsecond line\nthird line\nfourth line\nfifth line";
    const chunks = splitMessage(text, 25);
    const rejoined = chunks.join("\n");
    // All original words should be present
    expect(rejoined).toContain("first");
    expect(rejoined).toContain("fifth");
  });
});
