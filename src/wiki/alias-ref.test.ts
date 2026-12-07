/**
 * The one reading of an `aliases:` entry both sides share (`alias-ref.ts`):
 * the server's `aliasWorkedPaths` and the browser's boundary resolver.
 * Arch review 2026-10, batch K fix round 1 (findings A, F, G).
 */

import { describe, expect, test } from "bun:test";
import { aliasTopDirs, aliasWorkedPaths, classifyAliasRef, unwrapAliasRef } from "./alias-ref.ts";

const dirs = new Set(["archive", "plans", "sources"]);

describe("classifyAliasRef", () => {

  test("a slash title whose first segment is no top-level folder reads as nothing, not a stem (G)", () => {
    for (const a of ["/goal", "/ultrareview", "openai/math Repository", "ω ≤ 9/4", "claude.ai/design", "openai/x.md"]) {
      expect(classifyAliasRef(a, dirs)).toEqual({ kind: "none" });
    }
  });
});

// Fix round 2 (finding 1): one fold for the folder set and the alias's first
// segment, and the keys in `normalizeWorkedPath`'s spelling.
describe("aliasTopDirs and the folder an alias names, NFD or NFC", () => {
  const NFD = "cafe\u0301s";
  test("its keys are normalizeWorkedPath's: //, ./, .. and NFD fold", () => {
    const d = aliasTopDirs(["plans"]);
    for (const a of ["plans//old", "plans/./old", "plans/x/../old", "/plans/old"]) {
      expect(aliasWorkedPaths(a, d)).toEqual(a.startsWith("/") ? [] : ["plans/old.md", "plans/old.mdx"]);
    }
    expect(aliasWorkedPaths("plans/cafe\u0301.md", d)).toEqual(["plans/café.md"]);
  });
});
