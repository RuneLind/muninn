/**
 * The Your work card's tab row and Sync tab (status-loop plan, PR 2), as pure
 * markup: the stored tab, the arrow keys, Overview's panel holding the card's
 * markup unchanged, the pill, and Run now's answers.
 */

import { describe, expect, test } from "bun:test";
import type { SourcesBody } from "../../../wiki/sources/entries.ts";
import { buildSources, sourcesPill, type SourceFacts } from "../../../wiki/sources/entries.ts";
import { parseWorkTab, pillHtml, sourceRunText, syncListHtml, syncTabHtml, tabForKey, workMapRunView, workTabsHtml, WORK_TAB_KEY_PREFIX } from "./wiki-sync-tab.ts";

const NOW = Date.parse("2026-12-12T12:00:00Z");

function body(over: Partial<SourceFacts> = {}): SourcesBody {
  const facts: SourceFacts = {
    wiki: "w",
    workMap: { organizable: false, reason: "off", mapRunAt: NOW - 3_600_000 },
    github: { off: null, lastAnswerAt: null },
    facts: { mtimeMs: null, writer: true },
    sweep: { off: null, runnable: true, live: null, lastSuccessAt: NOW - 30 * 3_600_000 },
    jira: { snapshot: null },
    triage: { off: "x", lastRun: null, nextDueAt: null },
    stale: { off: null, newestAt: null },
    muninn: { start: { known: false, reason: "r", at: NOW }, line: null },
    repoSync: { repo: null, ledger: null },
    index: { collections: [] },
    ...over,
  };
  const entries = buildSources(facts, NOW);
  return { wiki: "w", now: NOW, pill: sourcesPill(entries), entries };
}

describe("the stored tab", () => {
  test("is per wiki under one prefix; anything unknown reads Overview", () => {
    expect(WORK_TAB_KEY_PREFIX).toBe("muninn.wiki.workTab.v1:");
    expect(parseWorkTab("sync")).toBe("sync");
    expect(parseWorkTab("overview")).toBe("overview");
    expect(parseWorkTab("status")).toBe("status");
    expect(parseWorkTab("respond")).toBe("respond");
    for (const raw of [null, undefined, "", "Status", "Sync", "__proto__"]) expect(parseWorkTab(raw)).toBe("overview");
  });

  test("arrows wrap, Home and End go to the ends, other keys do nothing", () => {
    expect(tabForKey("overview", "ArrowRight")).toBe("respond");
    expect(tabForKey("respond", "ArrowRight")).toBe("status");
    expect(tabForKey("status", "ArrowRight")).toBe("sync");
    expect(tabForKey("status", "ArrowLeft")).toBe("respond");
    expect(tabForKey("sync", "ArrowRight")).toBe("overview");
    expect(tabForKey("overview", "ArrowLeft")).toBe("sync");
    expect(tabForKey("sync", "ArrowLeft")).toBe("status");
    expect(tabForKey("sync", "Home")).toBe("overview");
    expect(tabForKey("overview", "End")).toBe("sync");
    expect(tabForKey("overview", "Enter")).toBeNull();
    expect(tabForKey("overview", "ArrowDown")).toBeNull();
  });
});

/** The attribute values and tabpanel ids in a markup string. */
class Markup {
  constructor(private html: string) {}
  attrs(name: string): string[] {
    return [...this.html.matchAll(new RegExp(`${name}="([^"]*)"`, "g"))].map((m) => m[1]!);
  }
  panelIds(): string[] {
    return [...this.html.matchAll(/<div role="tabpanel"[^>]* id="([^"]*)"/g)].map((m) => m[1]!);
  }
}

describe("workTabsHtml", () => {
  const overview = '<div class="wiki-wn-head"><span class="wiki-wn-title">Your work</span></div><div class="wiki-wm-strip">x</div>';

  test("Overview's panel holds the card's markup byte for byte, and only the chosen panel has content", () => {
    const html = workTabsHtml({ tab: "overview", pill: "", overview, sync: "SYNC" });
    const panel = html.slice(html.indexOf('<div role="tabpanel"'));
    expect(panel).toBe(
      `<div role="tabpanel" class="wiki-wm-panel" id="wikiWorkPanel-overview" aria-labelledby="wikiWorkTab-overview" data-wm-panel="overview">${overview}</div>` +
        `<div role="tabpanel" class="wiki-wm-panel" id="wikiWorkPanel-respond" aria-labelledby="wikiWorkTab-respond" hidden></div>` +
        `<div role="tabpanel" class="wiki-wm-panel" id="wikiWorkPanel-status" aria-labelledby="wikiWorkTab-status" hidden></div>` +
        `<div role="tabpanel" class="wiki-wm-panel" id="wikiWorkPanel-sync" aria-labelledby="wikiWorkTab-sync" hidden></div>`,
    );
    expect(html).not.toContain("SYNC");
    const sync = workTabsHtml({ tab: "sync", pill: "", overview, sync: "SYNC" });
    expect(sync).toContain('data-wm-panel="sync">SYNC</div>');
    expect(sync).not.toContain(overview);
    const status = workTabsHtml({ tab: "status", pill: "", overview, sync: "SYNC", status: "STATUS" });
    expect(status).toContain('data-wm-panel="status">STATUS</div>');
    expect(status).not.toContain("SYNC");
    const respond = workTabsHtml({ tab: "respond", pill: "", overview, sync: "SYNC", status: "STATUS", respond: "RESPOND" });
    expect(respond).toContain('data-wm-panel="respond">RESPOND</div>');
    expect(respond).not.toContain("STATUS");
  });

  test("a tablist of four tabs, Respond then Status between Overview and Sync, the chosen one selected and alone in the tab order", () => {
    const html = workTabsHtml({ tab: "sync", pill: "<b>P</b>", overview, sync: "" });
    expect(html).toContain('role="tablist" aria-label="Your work views"');
    expect(html).toContain('<button type="button" role="tab" class="wiki-wm-tab" id="wikiWorkTab-overview" data-wm-tab="overview" aria-selected="false" aria-controls="wikiWorkPanel-overview" tabindex="-1">Overview</button>');
    expect(html).toContain('<button type="button" role="tab" class="wiki-wm-tab on" id="wikiWorkTab-sync" data-wm-tab="sync" aria-selected="true" aria-controls="wikiWorkPanel-sync" tabindex="0">Sync</button>');
    expect(html.match(/role="tab"/g)).toHaveLength(4);
    expect(new Markup(html).attrs("data-wm-tab")).toEqual(["overview", "respond", "status", "sync"]);
    expect(html).toContain("</div><b>P</b></div>");
  });

  test("every tab's aria-controls names a tabpanel in the markup; the unchosen one is an empty hidden placeholder", () => {
    for (const tab of ["overview", "respond", "status", "sync"] as const) {
      const html = workTabsHtml({ tab, pill: "", overview, sync: "SYNC", status: "STATUS" });
      const doc = new Markup(html);
      for (const id of doc.attrs("aria-controls")) expect(doc.panelIds()).toContain(id);
      expect(doc.panelIds()).toHaveLength(4);
      for (const other of ["overview", "respond", "status", "sync"].filter((t) => t !== tab))
        expect(html).toContain(`<div role="tabpanel" class="wiki-wm-panel" id="wikiWorkPanel-${other}" aria-labelledby="wikiWorkTab-${other}" hidden></div>`);
      // Only the chosen panel carries data-wm-panel (the boot-line rule keys on it).
      expect(html.match(/data-wm-panel=/g)).toHaveLength(1);
    }
  });
});

describe("the Sync tab", () => {
  test("the pill takes the worst tone and opens Sync; no answer yet draws none", () => {
    const b = body();
    expect(b.pill.tone).toBe("amber");
    const html = pillHtml(b.pill);
    expect(html).toContain('class="wiki-src-pill amber"');
    expect(html).toContain('data-wm-tab-go="sync"');
    expect(html).toContain("1 source to look at");
    expect(pillHtml(null)).toBe("");
    expect(pillHtml(null, true)).toContain("sources not read");
  });

  test("a row per source with its tone, age, budget and refresh; Run now only where it may start", () => {
    const html = syncListHtml(body(), { runs: {} });
    expect(html.match(/<li class="wiki-src-row /g)).toHaveLength(10);
    expect(html).toContain('<li class="wiki-src-row amber" data-src="status-sweep">');
    expect(html).toContain("last good run 30 h ago");
    expect(html).toContain("amber after 26 h, red after 50 h");
    expect(html).toContain('<button type="button" class="wiki-src-run" id="wikiSourcesRun-status-sweep" data-src-run="status-sweep">Run now</button>');
    expect(html).toContain('<div class="wiki-src-meta wiki-src-how">To refresh: by hand: refresh huginn&#39;s Jira snapshot</div>');
    expect(html).not.toContain('data-src-run="work-map"');
    const off = syncListHtml(body({ sweep: { off: "STATUS_SWEEP_BIN is not set", runnable: false, live: null } }), { runs: {} });
    expect(off).not.toContain("data-src-run");
    expect(off).toContain("not set up on this machine: STATUS_SWEEP_BIN is not set");
  });

  test("a run in flight or being posted disables Run now; its message shows under the row", () => {
    const running = syncListHtml(body({ sweep: { off: null, runnable: true, live: "here", lastSuccessAt: NOW - 3_600_000 } }), { runs: {} });
    expect(running).toContain('data-src-run="status-sweep" disabled>Running…</button>');
    const posting = syncListHtml(body(), { runs: { "status-sweep": { phase: "posting" } } });
    expect(posting).toContain('data-src-run="status-sweep" disabled>Starting…</button>');
    const msg = syncListHtml(body(), { runs: { "status-sweep": { phase: "message", text: "Off here: no", tone: "warn" } } });
    expect(msg).toContain('<div class="wiki-src-msg warn" role="status">Off here: no</div>');
  });

  test("the panel before an answer, after a failure, and with one", () => {
    expect(syncTabHtml(null, { runs: {} }, false, NOW)).toContain("Reading the sources…");
    expect(syncTabHtml(null, { runs: {} }, true, NOW)).toContain("Couldn’t read the sources.");
    const html = syncTabHtml(body(), { runs: {} }, false, NOW + 120_000);
    expect(html).toContain('<span class="wiki-wn-title">Sources</span><span class="wiki-wm-age">read 2 min ago</span>');
    expect(html).toContain('id="wikiSourcesReload"');
    expect(html).toContain('<ul class="wiki-src-list" data-src-wiki="w">');
  });
});

describe("fix round 2 batch 2: clocks behind the server, and the Work map row's Re-organize", () => {
  test("the header reads «just now» when this browser's clock is behind the server's read", () => {
    const html = syncTabHtml(body(), { runs: {} }, false, NOW - 3 * 60_000);
    expect(html).toContain('<span class="wiki-wm-age">read just now</span>');
  });

  test("a Re-organize started ahead of this clock reads «started just now»", () => {
    expect(workMapRunView({ phase: "running", startedAt: NOW + 5 * 60_000 }, NOW)).toEqual({ phase: "running", text: "Organizing… started just now" });
    expect(workMapRunView({ phase: "running", startedAt: NOW - 5 * 60_000 }, NOW)).toEqual({ phase: "running", text: "Organizing… started 5 min ago" });
  });

  test("a refused Re-organize shows its warn message on the Work map row", () => {
    const run = workMapRunView({ phase: "message", text: "Refused here.", tone: "warn" }, NOW)!;
    const html = syncListHtml(body(), { runs: { "work-map": run } });
    expect(html).toContain('<div class="wiki-src-msg warn" role="status">Refused here.</div>');
    expect(workMapRunView({ phase: "idle" }, NOW)).toBeUndefined();
  });
});

describe("sourceRunText", () => {
  test("each answer of POST /api/wiki/status-sweep/run in words", () => {
    expect(sourceRunText(202, { joined: false })).toEqual({ text: "Started. The run takes a few minutes; this row updates when it ends.", tone: "info" });
    expect(sourceRunText(202, { joined: true }).text).toBe("A run for this wiki was already going: joined it.");
    expect(sourceRunText(429, { retryAfterMs: 125_000 })).toEqual({ text: "A run started less than 10 minutes ago: try again in 3 min.", tone: "warn" });
    expect(sourceRunText(409, { error: "x", running: { wiki: "kode" } }).text).toBe("A run for kode is in flight: try again when it ends.");
    expect(sourceRunText(403, { error: "STATUS_SWEEP_WIKIS does not list this wiki", off: true }).text).toBe("Off here: STATUS_SWEEP_WIKIS does not list this wiki");
    expect(sourceRunText(403, { error: "w is read-only", readonly: true }).text).toBe("Read-only here: w is read-only");
    expect(sourceRunText(415, {})).toEqual({ text: "Run now failed (HTTP 415).", tone: "warn" });
  });
});
