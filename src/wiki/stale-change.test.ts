/**
 * The STALE tab's «What changed» diff (slice R, D37): `netDiff` is pure. The
 * route side (commits, the dirty note, no box on an unchanged page) is driven
 * in `src/dashboard/routes/wiki-stale-fix-routes.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { CHANGE_DIFF_SIDE_MAX, CHANGE_LINE_CAP, netDiff } from "./stale-change.ts";

const page = (fm: string[], body: string[]) => ["---", ...fm, "---", "", ...body, ""].join("\n");

describe("netDiff", () => {
  test("the changed lines only, metadata frontmatter lines and blank lines left out", () => {
    const from = page(["title: Hub", "updated: 2026-11-24", "plan_status: in-flight", "sessions: [a]"], ["# Hub", "", "Status: draft", "Same line."]);
    const to = page(["title: Hub", "updated: 2026-12-07", "plan_status: shipped", "sessions: [a, b]"], ["# Hub", "", "", "Status: shipped 07.12", "Same line."]);
    // `plan_status` and `sessions` are METADATA_ONLY_FRONTMATTER_KEYS; `updated` is not.
    expect(netDiff(from, to)).toEqual({ removed: ["updated: 2026-11-24", "Status: draft"], added: ["updated: 2026-12-07", "Status: shipped 07.12"], more: 0 });
  });

  test("each side is cut to the cap, with the rest counted; long lines are cut", () => {
    const many = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p} ${i}`);
    const d = netDiff(page(["title: x"], many("old", 15)), page(["title: x"], many("new", 20)));
    expect({ removed: d.removed.length, added: d.added.length, more: d.more }).toEqual({ removed: CHANGE_DIFF_SIDE_MAX, added: CHANGE_DIFF_SIDE_MAX, more: 15 - 12 + 20 - 12 });
    const long = netDiff("a\n", `${"x".repeat(500)}\n`).added[0]!;
    expect(long.length).toBe(CHANGE_LINE_CAP);
    expect(long.endsWith("…")).toBe(true);
  });

  test("a small edit in a large page is aligned, not shown whole (Myers past the old LCS cap)", () => {
    const body = Array.from({ length: 3000 }, (_, i) => `line ${i}`);
    const edited = [...body];
    edited[10] = "line ten, edited";
    edited.splice(2000, 1);
    edited.push("a new last line");
    expect(netDiff(page(["title: x"], body), page(["title: x"], edited))).toEqual({
      removed: ["line 10", "line 2000"],
      added: ["line ten, edited", "a new last line"],
      more: 0,
    });
  });

  test("a whole-page rewrite stays bounded in memory, shown whole on both sides with the rest counted", () => {
    // 5,000 distinct lines each side: the old trace kept a 8,003-int frame a
    // round for 4,000 rounds (measured +132 MB RSS).
    const from = page(["title: x"], Array.from({ length: 5000 }, (_, i) => `old ${i}`));
    const to = page(["title: x"], Array.from({ length: 5000 }, (_, i) => `new ${i}`));
    Bun.gc(true);
    const before = process.memoryUsage().rss;
    const d = netDiff(from, to);
    const grew = process.memoryUsage().rss - before;
    expect({ removed: d.removed.length, added: d.added.length, more: d.more }).toEqual({ removed: CHANGE_DIFF_SIDE_MAX, added: CHANGE_DIFF_SIDE_MAX, more: 2 * (5000 - CHANGE_DIFF_SIDE_MAX) });
    expect(d.removed[0]).toBe("old 0");
    expect(grew).toBeLessThan(40 * 1024 * 1024);
  });

  test("identical texts, and texts that differ only in metadata, have no changed line", () => {
    const t = page(["title: x", "code_at: abc"], ["Body."]);
    expect(netDiff(t, t)).toEqual({ removed: [], added: [], more: 0 });
    expect(netDiff(t, t.replace("code_at: abc", "code_at: def"))).toEqual({ removed: [], added: [], more: 0 });
  });
});
