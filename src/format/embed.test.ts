import { describe, expect, test } from "bun:test";
import {
  EMBED_HEIGHT_DEFAULT,
  EMBED_HEIGHT_MAX,
  EMBED_HEIGHT_MIN,
  parseEmbedAttrs,
  planEmbeds,
  resolveEmbedRelPath,
  type EmbedFigure,
} from "./embed.ts";

describe("parseEmbedAttrs", () => {

  test.each([
    ["", "empty"],
    ["https://example.com/x.html", "scheme"],
    ["javascript:alert(1)", "javascript scheme"],
    ["/blogs/x.html", "leading slash"],
    ["x.html?wiki=other", "query"],
    ["x.html#frag", "fragment"],
    ["x.htm", "not .html"],
    ["x.md", "markdown"],
    ["dir\\x.html", "backslash"],
  ])("refuses %j (%s)", (src) => {
    expect(parseEmbedAttrs({ src })).toBeNull();
  });

  test("`..` segments and spaces are allowed at the parse gate — containment is the resolver's job", () => {
    expect(parseEmbedAttrs({ src: "../assets/Explainer One.html" })).not.toBeNull();
  });
});

describe("resolveEmbedRelPath", () => {

  test("escaping the root is refused, not clamped", () => {
    expect(resolveEmbedRelPath("blogs/post.mdx", "../../arch.html")).toBeNull();
    expect(resolveEmbedRelPath("index.md", "../arch.html")).toBeNull();
  });
});

describe("planEmbeds", () => {
  const item = (o: Partial<EmbedFigure>): EmbedFigure => ({
    hasFrame: false,
    src: "arch.html",
    height: "500",
    title: "T",
    ...o,
  });

  test("an unknown page relPath plans nothing rather than resolving against the root", () => {
    expect(planEmbeds([item({})], "")).toEqual([]);
  });

  test("an escaping src is skipped; a bad height falls back to the default", () => {
    expect(planEmbeds([item({ src: "../../x.html" })], "blogs/post.mdx")).toEqual([]);
    expect(planEmbeds([item({ height: "NaN" })], "blogs/post.mdx")[0]!.height).toBe(EMBED_HEIGHT_DEFAULT);
  });
});
