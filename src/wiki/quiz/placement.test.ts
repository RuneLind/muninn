import { describe, expect, test } from "bun:test";
import { mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDir } from "../../test/temp-dir.ts";
import { quizBankPlacementProblem } from "./placement.ts";

describe("quizBankPlacementProblem (D4)", () => {
  test("at or under a root is refused, a sibling is not", () => {
    const roots = ["/w/fag", "/w/other/"];
    for (const bad of ["/w/fag", "/w/fag/bank", "/w/fag/concepts/.quiz", "/w/other/x/../bank", "/w/fag/./bank/"]) {
      expect(quizBankPlacementProblem(bad, roots)).toContain("inside a wiki root");
    }
    for (const ok of ["/w/quiz", "/w/fag-quiz", "/elsewhere"]) {
      expect(quizBankPlacementProblem(ok, roots)).toBeNull();
    }
  });

  test("a dot-folder directly below a root is admitted only on a bucket-mirror root", () => {
    // A plain (laptop) root is a git-tracked wiki: `<root>/.quiz` would be committed with it.
    for (const bad of ["/w/fag/.quiz", "/w/fag/.quiz/sub"]) {
      expect(quizBankPlacementProblem(bad, ["/w/fag"])).toContain("inside a wiki root");
      expect(quizBankPlacementProblem(bad, ["/w/fag"], ["/w/other"])).toContain("inside a wiki root");
    }
    // The pod's mirror root: its only writer is the mirror.
    for (const ok of ["/w/fag/.quiz", "/w/fag/.quiz/sub"]) {
      expect(quizBankPlacementProblem(ok, ["/w/fag"], ["/w/fag/"])).toBeNull();
    }
    // Still not deeper than directly below, nor a plain folder, on a mirror root.
    expect(quizBankPlacementProblem("/w/fag/concepts/.quiz", ["/w/fag"], ["/w/fag"])).toContain("inside a wiki root");
    expect(quizBankPlacementProblem("/w/fag/bank", ["/w/fag"], ["/w/fag"])).toContain("inside a wiki root");
  });

  test("compares through realpath: a symlinked spelling of the root is the root", async () => {
    const base = await testTempDir(path.join(tmpdir(), "muninn-quiz-place-"));
    try {
      await mkdir(path.join(base, "wiki"));
      await symlink(path.join(base, "wiki"), path.join(base, "link"));
      expect(quizBankPlacementProblem(path.join(base, "link", "bank"), [path.join(base, "wiki")])).toContain("inside a wiki root");
      expect(quizBankPlacementProblem(path.join(base, "wiki", "bank"), [path.join(base, "link")])).toContain("inside a wiki root");
      // The mirror root named through a symlinked spelling is still the mirror root.
      expect(quizBankPlacementProblem(path.join(base, "link", ".quiz"), [path.join(base, "wiki")], [path.join(base, "link")])).toBeNull();
      expect(quizBankPlacementProblem(path.join(base, "link", ".quiz"), [path.join(base, "wiki")])).toContain("inside a wiki root");
      // A bank root that is itself a symlink: placed beside the wiki, but resolving into it, is refused;
      // a dot-folder link that resolves to a folder in the wiki cannot use the dot-folder exception.
      await mkdir(path.join(base, "wiki", "bank"));
      await symlink(path.join(base, "wiki", "bank"), path.join(base, "beside"));
      expect(quizBankPlacementProblem(path.join(base, "beside"), [path.join(base, "wiki")])).toContain("inside a wiki root");
      await symlink(path.join(base, "wiki", "bank"), path.join(base, "wiki", ".quiz"));
      expect(quizBankPlacementProblem(path.join(base, "wiki", ".quiz"), [path.join(base, "wiki")], [path.join(base, "wiki")])).toContain("inside a wiki root");
      await mkdir(path.join(base, "elsewhere"));
      await symlink(path.join(base, "elsewhere"), path.join(base, "ok-link"));
      expect(quizBankPlacementProblem(path.join(base, "ok-link"), [path.join(base, "wiki")])).toBeNull();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("a symlink cannot smuggle a bank into a non-mirror root through a mirror root's dot-folder", async () => {
    const base = await testTempDir(path.join(tmpdir(), "muninn-quiz-place-"));
    try {
      const mirror = path.join(base, "mirror");
      const plain = path.join(base, "plain");
      await mkdir(mirror);
      await mkdir(path.join(plain, ".quiz"), { recursive: true });
      // `<mirror>/.quiz` is a link to `<plain>/.quiz`: its real path is in the plain root.
      await symlink(path.join(plain, ".quiz"), path.join(mirror, ".quiz"));
      expect(quizBankPlacementProblem(path.join(mirror, ".quiz"), [mirror, plain], [mirror])).toContain("inside a wiki root");
      // The plain root's own `.quiz` is refused even with a mirror configured elsewhere.
      expect(quizBankPlacementProblem(path.join(plain, ".quiz"), [mirror, plain], [mirror])).toContain("inside a wiki root");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
