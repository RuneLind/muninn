import { test, expect, describe } from "bun:test";
import { normalizeUrl } from "./knowledge-links.ts";

describe("normalizeUrl", () => {

  test("youtu.be short URL → youtube.com/watch?v=xxx", () => {
    expect(normalizeUrl("https://youtu.be/dQw4w9WgXcQ")).toBe(
      "youtube.com/watch?v=dQw4w9WgXcQ",
    );
  });

  // ── Invalid URLs ────────────────────────────────────────────────────

  test("invalid URL returns input unchanged", () => {
    expect(normalizeUrl("not a url")).toBe("not a url");
  });
});
