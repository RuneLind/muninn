import { afterAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadPlanSource, planRecordFromContent } from "./source.ts";
import { sha256 } from "../utils/date-hash.ts";
import { testTempDir } from "../test/temp-dir.ts";

const tmpRoots: string[] = [];

/** A throwaway wiki root with a `plans/` dir. Tests never touch real mimir. */
async function makeWiki(
  files: Record<string, string>,
  queue?: string,
): Promise<string> {
  const root = await testTempDir(path.join(tmpdir(), "muninn-plans-"));
  tmpRoots.push(root);
  await mkdir(path.join(root, "plans"), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(root, "plans", name), content);
  }
  if (queue !== undefined) await writeFile(path.join(root, "plans", "queue.yaml"), queue);
  return root;
}

afterAll(async () => {
  for (const root of tmpRoots) await rm(root, { recursive: true, force: true });
});

const PLAN_A = `---
title: "Plan A"
tags: [muninn, plan]
plan_status: shipped
status_date: 2026-07-31
followups: open
status_note: "A note, with a comma"
---

# Plan A
`;

const PLAN_B = `---
title: Plan B
plan_status: proposed
priority: p1
---

# Plan B
`;

describe("planRecordFromContent", () => {

  test("a CRLF plan file parses like its LF twin, and hashes its ORIGINAL bytes", () => {
    // `parseFrontmatter`'s per-line regex uses `.`/`$`, neither of which match a
    // `\r` — so an unnormalized CRLF plan reads as "not a plan" and vanishes
    // from the board with no warning at all.
    const crlf = PLAN_A.replace(/\n/g, "\r\n");
    const warnings: string[] = [];
    const rec = planRecordFromContent("plans/a.md", crlf, 5, warnings)!;
    expect(rec).not.toBeNull();
    expect(rec.title).toBe("Plan A");
    expect(rec.planStatus).toBe("shipped");
    expect(rec.statusDate).toBe("2026-07-31");
    expect(rec.tags).toEqual(["muninn", "plan"]);
    expect(rec.followupsOpen).toBe(true);
    // The CAS hash must match what is ON DISK, not the normalized copy.
    expect(rec.hash).toBe(sha256(crlf));
    expect(rec.hash).not.toBe(sha256(PLAN_A));
    expect(warnings).toEqual([]);
  });

  test("frontmatter that carries plan_status but does not parse warns by name", () => {
    // Unterminated fence and an offset fence both read as "no frontmatter".
    // Silently returning null there loses a real plan off the board.
    const unterminated = "---\nplan_status: ready\ntitle: X\n";
    const offset = "\n---\nplan_status: ready\n---\n";
    for (const content of [unterminated, offset]) {
      const warnings: string[] = [];
      expect(planRecordFromContent("plans/broken.md", content, 0, warnings)).toBeNull();
      expect(warnings.join()).toContain("plans/broken.md");
      expect(warnings.join()).toContain("plan_status");
    }
    // A file that never mentions plan_status is still a silent non-plan.
    const quiet: string[] = [];
    expect(planRecordFromContent("plans/notes.md", "# just notes\n", 0, quiet)).toBeNull();
    expect(quiet).toEqual([]);
  });

  test("the broken-fence warning needs an ATTEMPTED fence, not a fenced example", () => {
    // A page that merely SHOWS frontmatter in a code block is not a plan with a
    // broken fence — it is prose. Warning on it puts a permanent line in the
    // aggregated warn for a file that is behaving correctly.
    const example =
      "# How plan_status works\n\nEvery plan opens with:\n\n```yaml\n---\nplan_status: ready\n---\n```\n";
    const quiet: string[] = [];
    expect(planRecordFromContent("plans/lifecycle-doc.md", example, 0, quiet)).toBeNull();
    expect(quiet).toEqual([]);

    // …while a fence attempted at the top of the file (here: opened, never
    // closed, after a title line) still warns — that IS a lost plan.
    const attempted = "\n\n---\nplan_status: ready\ntitle: X\n";
    const warnings: string[] = [];
    expect(planRecordFromContent("plans/broken.md", attempted, 0, warnings)).toBeNull();
    expect(warnings.join()).toContain("plans/broken.md");
  });

  test("the fence-scoped parse ignores a plan_status inside a fenced YAML example", async () => {
    // The real trap: mimir-plan-status-lifecycle.mdx carries `plan_status:` in
    // its frontmatter AND inside a ```yaml block ~140 lines down. A line grep
    // reads two statuses out of this file.
    const raw = await Bun.file(
      path.join(import.meta.dir, "fixtures", "mimir-plan-status-lifecycle.mdx"),
    ).text();
    expect(raw.match(/^plan_status:/gm)?.length).toBeGreaterThan(1);
    const warnings: string[] = [];
    const rec = planRecordFromContent("plans/mimir-plan-status-lifecycle.mdx", raw, 0, warnings)!;
    expect(rec.planStatus).toBe("shipped");
    expect(rec.statusDate).toBe("2026-07-31");
    expect(rec.followupsOpen).toBe(true);
    expect(warnings).toEqual([]);
  });
});

describe("loadPlanSource", () => {

  test("an absent queue.yaml gives the bootstrap sentinel hash", async () => {
    const root = await makeWiki({ "a.md": PLAN_A });
    const res = await loadPlanSource({ root });
    expect(res.queue).toEqual({ order: {}, hash: "" });
  });

  test("a present queue.yaml carries its own sha256 and is validated against disk", async () => {
    const queue = "proposed:\n  - b\n  - ghost\nready:\n  - a\n";
    const root = await makeWiki({ "a.md": PLAN_A, "b.mdx": PLAN_B }, queue);
    const res = await loadPlanSource({ root });
    expect(res.queue.hash).toBe(sha256(queue));
    expect(res.queue.order).toEqual({ proposed: ["b"], ready: ["a"] });
    expect(res.warnings.join()).toContain('"ghost" names no plan on disk');
  });

  test("foo.md beside foo.mdx yields ONE card, deterministically the .mdx", async () => {
    const root = await makeWiki({ "dup.md": PLAN_A, "dup.mdx": PLAN_B });
    const res = await loadPlanSource({ root });
    expect(res.plans.map((p) => p.slug)).toEqual(["dup"]);
    expect(res.plans[0]!.relPath).toBe("plans/dup.mdx");
    expect(res.plans[0]!.title).toBe("Plan B");
    expect(res.warnings.join()).toContain("dup");
    expect(res.warnings.join()).toContain(".mdx");
  });

  test("an UNREADABLE queue.yaml is a third state, not the bootstrap sentinel", async () => {
    if (process.getuid?.() === 0) return; // root reads a 000 file; nothing to test
    const root = await makeWiki({ "a.md": PLAN_A }, "proposed:\n  - a\n");
    await chmod(path.join(root, "plans", "queue.yaml"), 0o000);
    try {
      const res = await loadPlanSource({ root });
      // `""` means "no file, first drag may bootstrap"; null means "we could not
      // read it, so a writer must refuse rather than clobber".
      expect(res.queue.hash).toBeNull();
      expect(res.queue.order).toEqual({});
      expect(res.warnings.join()).toContain("queue.yaml");
    } finally {
      await chmod(path.join(root, "plans", "queue.yaml"), 0o600);
    }
  });
});
