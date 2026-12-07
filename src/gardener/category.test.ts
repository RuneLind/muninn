import { describe, expect, test } from "bun:test";
import { proposalCategory } from "./category.ts";

const LIFE = "life/sources/X.mdx";
const page = (tags: string) => `---\ntitle: X\ntags: ${tags}\n---\n\n# X\n\nbody\n`;

describe("proposalCategory", () => {
  test("film and TV tags read as entertainment", () => {
    expect(proposalCategory(page("[film, action-movies, entertainment, countdown]"), LIFE)).toBe("entertainment");
    expect(proposalCategory(page("[apple-tv-plus, television, streaming, thriller]"), LIFE)).toBe("entertainment");
    expect(proposalCategory(page('["Netflix", "rankings"]'), LIFE)).toBe("entertainment");
  });
});
