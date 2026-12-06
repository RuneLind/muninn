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
