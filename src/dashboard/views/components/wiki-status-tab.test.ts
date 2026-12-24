/**
 * The Status tab's markup and its write answers (status-loop PR 3), from rows
 * the real row builder makes out of the copied sweep fixture (made-up keys).
 */
import { describe, expect, test } from "bun:test";
import path from "node:path";
import { statusRow, type StatusListBody, type StatusRow } from "../../../wiki/status-sweep/status-row.ts";
import { statusAskHref, statusTabHtml, statusWriteText, type StatusView } from "./wiki-status-tab.ts";

const fixture = (await Bun.file(path.join(import.meta.dir, "../../../wiki/__fixtures__/status-sweep-output.json")).json()) as { report: Record<string, unknown>[] };
const KODE = { jiraOn: true, prodClaimOn: false, lineBehindOn: true, today: "2026-12-12" };
function rowOf(page: string, over: Partial<StatusRow> = {}): StatusRow {
  const r = structuredClone(fixture.report.find((x) => x.page === `plans/${page}.mdx`)!);
  // two-own-keys' one PR carries both keys here, so it counts for TEST-102 too (two own keys: by title).
  if (page === "two-own-keys") for (const p of r.prs as Record<string, unknown>[]) p.title = "TEST-101/TEST-102: both parts";
  const cur = { planStatus: r.plan_status as string, statusDate: r.status_date as string, statusNote: (r.status_note as string) ?? null, contentHash: r.contentHash as string, fileHash: "h-" + page };
  return { ...statusRow({ relPath: `plans/${page}.mdx`, title: r.title as string }, cur, r, KODE), ...over };
}
const body = (rows: StatusRow[]): StatusListBody => ({ wiki: "kode", jiraOn: true, prodClaimOn: false, lineBehindOn: true, sweptAt: "2026-12-12 05:00", rows });
const view = (o: Partial<StatusView> = {}): StatusView => ({ runs: {}, open: new Set(), readonly: false, askOff: false, ...o });
const href = (rel: string) => `/wiki?wiki=kode&relPath=${encodeURIComponent(rel)}`;

describe("statusAskHref", () => {
  test("adds ask=status to the query, before a hash; starts a query when there is none", () => {
    expect(statusAskHref("/wiki?relPath=a.mdx")).toBe("/wiki?relPath=a.mdx&ask=status");
    expect(statusAskHref("/wiki?relPath=a.mdx#d7")).toBe("/wiki?relPath=a.mdx&ask=status#d7");
    expect(statusAskHref("/wiki")).toBe("/wiki?ask=status");
  });
});

describe("statusTabHtml", () => {
  test("a row: title link, verdict chips, PRs and keys, the four actions", () => {
    const html = statusTabHtml(body([rowOf("two-own-keys")]), view(), false, href);
    expect(html).toContain('<a class="wiki-st-title" href="/wiki?wiki=kode&amp;relPath=plans%2Ftwo-own-keys.mdx">Two own keys</a>');
    expect(html).toContain('<span class="wiki-st-chip v-jira-behind">Jira is behind</span>');
    expect(html).toContain('<span class="wiki-st-chip v-facts-moved">Facts moved</span>');
    expect(html).toContain("app#11 <span class=\"wiki-st-dim\">merged 03.12 · 26.338.1</span>");
    expect(html).toContain("TEST-102 <span class=\"wiki-st-dim\">Under utvikling 25.11</span>");
    expect(html).toContain(">Open the page</a>");
    // Ask (PR 5): the plan page with `ask=status`, a link the reader follows; none where Discuss is refused.
    expect(html).toContain('href="/wiki?wiki=kode&amp;relPath=plans%2Ftwo-own-keys.mdx&amp;ask=status" data-st-ask="plans/two-own-keys.mdx"');
    expect(statusTabHtml(body([rowOf("two-own-keys")]), view({ readonly: true, askOff: true }), false, href)).not.toContain("data-st-ask");
    // A read-only instance disables the writes but keeps Discuss, so Ask stays (fix round 1 batch 4).
    expect(statusTabHtml(body([rowOf("two-own-keys")]), view({ readonly: true }), false, href)).toContain('data-st-ask="plans/two-own-keys.mdx"');
    expect(html).toContain('data-st-still="plans/two-own-keys.mdx">Still right</button>');
    expect(html).toContain('<select class="wiki-st-act" data-st-set="plans/two-own-keys.mdx" aria-label="Set status">');
    // The row's own status is not offered again.
    expect(html).toContain('<option value="in-flight" disabled>in-flight</option>');
    expect(html).toContain('data-st-copy="plans/two-own-keys.mdx">Copy Jira comment</button>');
    // Reasons on demand only.
    expect(html).not.toContain("wiki-st-reasons");
    expect(statusTabHtml(body([rowOf("two-own-keys")]), view({ open: new Set(["plans/two-own-keys.mdx"]) }), false, href)).toContain("<li><b>Jira is behind</b> TEST-102 «Under utvikling» last changed 2026-11-25, before app#11 merged 2026-12-03</li>");
  });

  test("a finished sweep that failed is said beside the swept date, and so is one the machine slept through", () => {
    const b = body([rowOf("two-own-keys")]);
    expect(statusTabHtml(b, view(), false, href)).not.toContain("The sweep of");
    const failed = { startedAt: "2026-12-13 05:03", error: "the sweep timed out after 900 s: <x>", slept: false };
    const html = statusTabHtml({ ...b, lastFailure: failed }, view(), false, href);
    expect(html).toContain("swept 2026-12-12 05:00");
    expect(html).toContain('<div class="wiki-st-stale" role="status">The sweep of 2026-12-13 05:03 failed: the sweep timed out after 900 s: &lt;x&gt;. The rows below are from the last good sweep.</div>');
    expect(statusTabHtml({ ...b, lastFailure: { ...failed, slept: true } }, view(), false, href)).toContain("The sweep of 2026-12-13 05:03 did not finish: the machine slept through it. The rows below");
    // Never swept, or no open plan: the failure still shows, with no good sweep to point at.
    const never = statusTabHtml({ ...b, rows: [], sweptAt: null, lastFailure: failed }, view(), false, href);
    expect(never).toContain("The sweep of 2026-12-13 05:03 failed");
    expect(never).not.toContain("last good sweep");
  });

  test("PRs whose lookup failed show as not checked, three at most, and never beside «nothing behind»", () => {
    const html = statusTabHtml(body([rowOf("escaped-note", { notChecked: ["example/app#1", "example/app#2", "example/lib#3", "example/lib#4"] })]), view(), false, href);
    expect(html).toContain(">not checked: app#1, app#2, lib#3 +1 more</span>");
    expect(html).not.toContain("nothing behind");
  });

  test("not swept, page changed, unknown and nothing behind say so; no Jira comment means no button", () => {
    const html = statusTabHtml(
      body([
        rowOf("line-says", { pageChanged: true, verdicts: [] }),
        rowOf("lookups-fail"),
        rowOf("escaped-note"),
        { ...rowOf("bom"), swept: false, verdicts: [], unknown: [], jiraComment: null },
      ]),
      view(),
      false,
      href,
    );
    expect(html).toContain("page changed since the sweep at 05:00");
    expect(html).toContain("unknown: A line is behind, Jira is behind");
    expect(html).toContain('<span class="wiki-st-chip none">nothing behind</span>');
    expect(html).toContain('<span class="wiki-st-chip none">not swept yet</span>');
    // Only line-says has a PR merged since its own key last changed.
    expect(html.match(/data-st-copy="[^"]*"/g)).toEqual(['data-st-copy="plans/line-says.mdx"']);
  });

  test("a read-only instance, a read or a write in flight disables Still right and Set status; Copy stays", () => {
    for (const v of [view({ readonly: true }), view({ reading: true }), view({ runs: { "plans/two-own-keys.mdx": { phase: "posting" } } })]) {
      const html = statusTabHtml(body([rowOf("two-own-keys")]), v, false, href);
      expect(html).toContain('data-st-still="plans/two-own-keys.mdx" disabled>');
      expect(html).toContain('aria-label="Set status" disabled>');
      expect(html).toContain('data-st-copy="plans/two-own-keys.mdx">');
    }
  });

  test("a closed plan, a row with no hash or one whose write outcome is unknown cannot be written; Copy stays", () => {
    const off = [
      [rowOf("two-own-keys", { planStatus: "shipped" }), view()],
      [rowOf("two-own-keys", { fileHash: null }), view()],
      [rowOf("two-own-keys"), view({ unsure: new Set(["plans/two-own-keys.mdx"]) })],
    ] as const;
    for (const [r, v] of off) {
      const html = statusTabHtml(body([r]), v, false, href);
      expect(html).toContain('data-st-still="plans/two-own-keys.mdx" disabled>');
      expect(html).toContain('aria-label="Set status" disabled>');
      expect(html).toContain('data-st-copy="plans/two-own-keys.mdx">');
    }
    const on = statusTabHtml(body([rowOf("two-own-keys")]), view(), false, href);
    expect(on).toContain('data-st-still="plans/two-own-keys.mdx">');
    expect(on).toContain('aria-label="Set status">');
  });

  test("a row's write answer shows in the row; loading, failure and an empty list say so", () => {
    const html = statusTabHtml(body([rowOf("two-own-keys")]), view({ runs: { "plans/two-own-keys.mdx": { phase: "message", text: "Saved.", tone: "info" } } }), false, href);
    expect(html).toContain('<div class="wiki-st-msg" role="status">Saved.</div></li>');
    expect(statusTabHtml(null, view(), false, href)).toContain("Reading the plans’ status…");
    expect(statusTabHtml(null, view(), true, href)).toContain("Couldn’t read the plans’ status.");
    expect(statusTabHtml(body([]), view(), false, href)).toContain("No open plan on this wiki.");
  });

  test("a failed re-read over a shown list says so and turns the writes off; Copy stays; a read in flight replaces it", () => {
    const html = statusTabHtml(body([rowOf("two-own-keys")]), view(), true, href);
    expect(html).toContain('<div class="wiki-st-stale" role="status">Couldn’t read the plans’ status again: the rows below are from the last read. ↻ reads them again.</div>');
    expect(html).toContain('data-st-still="plans/two-own-keys.mdx" disabled>');
    expect(html).toContain('aria-label="Set status" disabled>');
    expect(html).toContain('data-st-copy="plans/two-own-keys.mdx">');
    expect(statusTabHtml(body([rowOf("two-own-keys")]), view({ reading: true }), true, href)).not.toContain("wiki-st-stale");
    expect(statusTabHtml(body([rowOf("two-own-keys")]), view(), false, href)).not.toContain("wiki-st-stale");
  });

  test("a retry after a failed first read shows the reading state, not the failure", () => {
    const html = statusTabHtml(null, view({ reading: true }), true, href);
    expect(html).toContain("Reading the plans’ status…");
    expect(html).not.toContain("Couldn’t read");
  });

  test("escapes titles and paths", () => {
    const html = statusTabHtml(body([rowOf("bom", { title: '<b>"x"</b>', relPath: 'plans/a"b.mdx' })]), view(), false, href);
    expect(html).not.toContain("<b>");
    expect(html).toContain('data-st-still="plans/a&quot;b.mdx"');
  });
});

describe("statusWriteText", () => {
  test("saved, committed, noop, warning, 409, 403 and others", () => {
    expect(statusWriteText(200, { written: true })).toEqual({ text: "Saved.", tone: "info" });
    expect(statusWriteText(200, { written: true, committed: true })).toEqual({ text: "Saved and committed.", tone: "info" });
    expect(statusWriteText(200, { written: false })).toEqual({ text: "Nothing to change: the page already says so.", tone: "info" });
    expect(statusWriteText(200, { written: true, warning: "Saved, not committed (x)" })).toEqual({ text: "Saved, not committed (x)", tone: "warn" });
    expect(statusWriteText(409, { stale: true }).text).toBe("The page changed since this row was drawn: reload (↻) and try again.");
    expect(statusWriteText(403, { readonly: true, error: "read-only" }).text).toBe("Read-only here: read-only");
    expect(statusWriteText(500, { error: "internal error" }).text).toBe("Not saved: internal error.");
  });
});

describe("the open-plan status set", () => {
  test("the tab and the sweep (the route's 422 gate and list filter) share one definition", async () => {
    const tab = await import("./wiki-status-tab.ts");
    const run = await import("../../../wiki/status-sweep/run.ts");
    expect(tab.OPEN_PLAN_STATUSES).toBe(run.OPEN_PLAN_STATUSES);
    expect([...tab.OPEN_PLAN_STATUSES].sort()).toEqual(["blocked", "in-flight", "proposed", "ready"]);
  });
});
