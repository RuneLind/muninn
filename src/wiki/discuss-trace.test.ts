import { describe, expect, test } from "bun:test";
import { PACK_SECTION_MAX } from "./discuss-pack.ts";
import { KEY_PACK_BUDGET, keyMentionsSection, renderTraceTurnPrompt, traceContextPack } from "./discuss-trace.ts";
import { renderAgentTurnPrompt } from "./discuss-agent.ts";
import type { MentionsBody } from "./mentions.ts";

const body = (over: Partial<MentionsBody> = {}): MentionsBody => ({
  key: "MEL-77",
  kind: "case",
  files: [{ relPath: "plans/ferry.mdx", title: "Ferry plan", lines: [{ n: 12, text: "The ferry case MEL-77 is open." }] }],
  commits: [{ sha: "abcdef0123456789", date: "2026-11-20T10:00:00+01:00", subject: "Ferry plan names MEL-77", files: ["plans/ferry.mdx"] }],
  log: [{ date: "2026-11-20", kind: "plan", line: "- MEL-77 was filed.", n: 40 }],
  prs: [
    { repo: "acme/acme-api", number: 3, state: "merged", mergedAt: "2026-11-21T08:00:00Z", url: "https://github.com/acme/acme-api/pull/3", stale: false },
    { repo: "acme/acme-web", number: 4, state: "not-checked", mergedAt: null, url: "https://github.com/acme/acme-web/pull/4", stale: false, reason: "sso" },
  ],
  totalLines: 3,
  totalFiles: 2,
  logTotalLines: 1,
  totalsAtLeast: false,
  truncated: true,
  ...over,
});

describe("traceContextPack", () => {
  test("the key, the totals from the route's counts, each file's lines, commits, log lines and PR states", () => {
    const pack = traceContextPack("kode", body()).join("\n");
    expect(pack).toContain("Key: MEL-77 (kind: case)");
    expect(pack).toContain("Mentioned on 3 lines in 2 files git tracks; not all of them are listed below.");
    expect(pack).toContain("- plans/ferry.mdx «Ferry plan»\n  12: The ferry case MEL-77 is open.");
    expect(pack).toContain("- 2026-11-20 abcdef0123 Ferry plan names MEL-77 (plans/ferry.mdx)");
    expect(pack).toContain("- log.md:40 [2026-11-20 plan] - MEL-77 was filed.");
    expect(pack).toContain("- acme/acme-api#3: merged 2026-11-21");
    expect(pack).toContain("- acme/acme-web#4: not checked (sso)");
  });

  test("a section is cut at the pack bound with a note of what was left out", () => {
    const lines = Array.from({ length: 400 }, (_, i) => ({ n: i + 1, text: `MEL-77 ${"x".repeat(200)}` }));
    const pack = traceContextPack("kode", body({ files: [{ relPath: "a.md", title: null, lines }], totalLines: 401, totalFiles: 2 }));
    const files = section(pack, "## Where it is mentioned");
    expect(files.join("\n").length).toBeLessThanOrEqual(PACK_SECTION_MAX + 80);
    expect(files.at(-1)).toMatch(/^- … \d+ more mention lines? not listed in this pack$/);
  });
});

/** A pack section's lines: after its heading, up to the blank line before the next. */
function section(pack: string[], heading: string): string[] {
  const from = pack.indexOf(heading) + 1;
  const next = pack.findIndex((l, i) => i >= from && l.startsWith("## "));
  return pack.slice(from, next < 0 ? undefined : next - 1);
}

/** The block's lines, whichever shape `keyMentionsSection` returns (an array before fix round 1, `{ lines, complete }` after), so these tests run red against the unfixed code for their own reason. */
const blockOf = (r: unknown): { lines: string[]; complete: boolean } => (Array.isArray(r) ? { lines: r as string[], complete: !(r as string[]).some((l) => l.includes("it was cut")) } : (r as { lines: string[]; complete: boolean }));
/** A key named on 30 files × 20 long lines: its where section is far past any budget. */
const busy = () =>
  body({
    files: Array.from({ length: 30 }, (_, f) => ({
      relPath: `plans/p${f}.mdx`,
      title: `Plan ${f}`,
      lines: Array.from({ length: 20 }, (_, n) => ({ n: n + 1, text: `MEL-77 ${"x".repeat(280)} ${f}-${n}` })),
    })),
    totalLines: 600,
    totalFiles: 30,
    truncated: false,
  });

describe("keyMentionsSection bounds (pane room PR 2, fix round 2)", () => {
  /** A key whose every section is far past its budget: long where lines, 50 long commits, 400 long log lines, 300 PRs. */
  const huge = () =>
    body({
      ...busy(),
      commits: Array.from({ length: 50 }, (_, i) => ({ sha: `${i}`.padStart(16, "a"), date: "2026-11-20T10:00:00+01:00", subject: `Commit ${i} names MEL-77 ${"y".repeat(150)}`, files: ["plans/ferry.mdx"] })),
      log: Array.from({ length: 400 }, (_, i) => ({ date: "2026-11-20", kind: "plan", line: `- MEL-77 entry ${i} ${"z".repeat(150)}`, n: 40 + i })),
      logTotalLines: 400,
      prs: Array.from({ length: 300 }, (_, i) => ({ repo: "acme/acme-api", number: 1000 + i, state: "open" as const, mergedAt: null, url: `https://github.com/acme/acme-api/pull/${1000 + i}`, stale: false })),
    });
  const sections = (lines: string[]): Record<string, number> => {
    const out: Record<string, number> = {};
    let cur = "";
    for (const l of lines) {
      if (l.startsWith("### ")) cur = l;
      else if (cur && !/^- … /.test(l) && l !== "") out[cur] = (out[cur] ?? 0) + l.length + 1;
    }
    return out;
  };

  test("each section keeps to its own budget, so the block stays bounded whatever the key (finding 1)", () => {
    const b = blockOf(keyMentionsSection("kode", huge()));
    const s = sections(b.lines);
    expect(s["### Where it is mentioned"]!).toBeLessThanOrEqual(KEY_PACK_BUDGET.where);
    expect(s["### Commits that changed how often it occurs (newest first)"]!).toBeLessThanOrEqual(KEY_PACK_BUDGET.commits);
    expect(s["### Its log.md lines"]!).toBeLessThanOrEqual(KEY_PACK_BUDGET.log);
    expect(s["### PRs those lines name"]!).toBeLessThanOrEqual(KEY_PACK_BUDGET.prs);
    const sum = KEY_PACK_BUDGET.where + KEY_PACK_BUDGET.commits + KEY_PACK_BUDGET.log + KEY_PACK_BUDGET.prs;
    expect(b.lines.join("\n").length).toBeLessThan(sum + 1_500);
    expect(b.complete).toBe(false);
  });

  test("a block with nothing cut is still not whole when the route's own search was cut (finding 2)", () => {
    const small = { truncated: false, totalLines: 2, totalsAtLeast: false };
    expect(blockOf(keyMentionsSection("kode", body(small))).complete).toBe(true);
    expect(blockOf(keyMentionsSection("kode", body({ ...small, truncated: true }))).complete).toBe(false);
    expect(blockOf(keyMentionsSection("kode", body({ ...small, totalsAtLeast: true }))).complete).toBe(false);
  });
});
