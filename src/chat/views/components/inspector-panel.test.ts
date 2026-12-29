import { test, expect, describe } from "bun:test";
import {
  aggregateToolCalls,
  fmtToolTime,
  fmtNum,
  fmtDuration,
  computeContextUsage,
  computeLastResponseRows,
  mergeDevRunEventsById,
  latestNoteForHandoff,
  devRunEventKindClass,
  devRunEventIcon,
  inspectorPanelScript,
} from "./inspector-panel.ts";
import { renderChatPage } from "../page.ts";
import { NAIS_DROPPED_ROUTE_GROUPS, type RouteGroup } from "../../../dashboard/route-groups.ts";
import { threadKindScript } from "./thread-manager.ts";

// ── The Context section on a wiki page's Discuss thread (Discuss v2, D7) ──
//
// Harness for the INJECTED script (the connector-selector.test.ts precedent):
// the real inspectorPanelScript() + threadKindScript() source over stubbed
// IIFE state and DOM, driven through updateInspector() as a thread switch
// does. A wiki thread's turn never sees memories, goals or tasks and runs no
// extractor, so the inspector must neither fetch nor show them there, and the
// personal sections come back on a chat thread.

interface InspectorHarness {
  fetched: string[];
  contextHtml: () => string;
  show: (threadId: string) => Promise<void>;
}

function inspectorHarness(threads: unknown[]): InspectorHarness {
  const fetched: string[] = [];
  const contextEl = { innerHTML: "" };
  const contentEl = { innerHTML: "" };
  const stub = () => ({ innerHTML: "", style: {}, checked: false, addEventListener() {}, querySelectorAll: () => [] });
  const always = new Set(["inspectorTabs", "inspectorDetailsTab", "inspectorAgents"]);
  const ctx = {
    threads,
    contextEl,
    contentEl,
    document: {
      // An element exists when the markup the script wrote names it.
      getElementById: (id: string) =>
        always.has(id) || contextEl.innerHTML.includes(`id="${id}"`) || contentEl.innerHTML.includes(`id="${id}"`) ? stub() : null,
    },
    fetch: async (url: string) => {
      fetched.push(url);
      return { ok: true, status: 200, json: async () => ({}) };
    },
    pure: { aggregateToolCalls, fmtToolTime, fmtNum, fmtDuration, computeContextUsage, computeLastResponseRows, mergeDevRunEventsById, latestNoteForHandoff, devRunEventKindClass, devRunEventIcon },
  };
  const prelude =
    "var document = ctx.document; var authedFetch = ctx.fetch; var threads = ctx.threads;" +
    "var aggregateToolCalls = ctx.pure.aggregateToolCalls; var fmtToolTime = ctx.pure.fmtToolTime; var fmtNum = ctx.pure.fmtNum;" +
    "var fmtDuration = ctx.pure.fmtDuration; var computeContextUsage = ctx.pure.computeContextUsage;" +
    "var computeLastResponseRows = ctx.pure.computeLastResponseRows; var mergeDevRunEventsById = ctx.pure.mergeDevRunEventsById;" +
    "var latestNoteForHandoff = ctx.pure.latestNoteForHandoff; var devRunEventKindClass = ctx.pure.devRunEventKindClass; var devRunEventIcon = ctx.pure.devRunEventIcon;" +
    "var selectedUserId = 'kari'; var selectedBot = 'ivar'; var selectedUsername = 'Kari'; var activeThreadId = null;" +
    "var activeConvId = null; var conversations = {}; var lastResponseMeta = {}; var connectors = []; var bots = [];" +
    "var connectorDropdown = null; var inspectorContextKey = null; var devRun = null; var devRunEvents = {};" +
    "var inspectorTab = 'details'; var inspectorUserPickedTab = false; var inspectorUsed = false; var inspectorAgentsAutoFocused = false; var inspectorAgentsHasNew = false;" +
    "var inspectorContent = ctx.contentEl; var inspectorContext = ctx.contextEl; var inspectorToolUsage = null; var inspectorMcpStatus = null;" +
    "var mcpStatusByBot = {}; var mcpStatusFetchedAt = {}; var mcpStatusRefreshing = false; var mcpExpandState = {};" +
    "function escapeHtml(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;'); }" +
    "function escapeAttr(s){ return escapeHtml(s); } function avatarStyle(){ return ''; }" +
    "var sourcePanel = { renew: function(){}, has: function(){ return false; }, ready: function(){ return false; }, tabName: 'Sources' };" +
    "function getSkipExtractions(){ return false; } function setSkipExtractions(){}";
  const made = new Function(
    "ctx",
    prelude + threadKindScript() + inspectorPanelScript() +
      "return { show: function(id){ activeThreadId = id; updateInspector(); } };",
  )(ctx) as { show: (id: string) => void };
  return {
    fetched,
    contextHtml: () => contextEl.innerHTML,
    show: async (id: string) => {
      made.show(id);
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

const chatThread = { id: "t-chat", name: "main", kind: "chat" };
const wikiThread = { id: "t-wiki", name: "wiki: harbour", kind: "wiki", wiki: "mimir", relPath: "notes/harbour.md" };
const closedWikiThread = { id: "t-closed", name: "wiki: harbour", kind: "wiki", wiki: "mimir", relPath: "notes/harbour.md", closedAt: 5 };
const personal = (urls: string[]) => urls.filter((u) => /^\/api\/(memories|goals|scheduled-tasks)\//.test(u));

describe("inspector Context on a wiki page's Discuss thread", () => {

  test("the page link encodes wiki and relPath into the href and escapes the label", async () => {
    const odd = { id: "t-odd", name: "wiki: odd", kind: "wiki", wiki: 'a&b#"<x', relPath: 'notes/a&b#"<c>.md' };
    const h = inspectorHarness([chatThread, odd]);
    await h.show(odd.id);
    const html = h.contextHtml();
    expect(html).toContain('href="/wiki?wiki=a%26b%23%22%3Cx&relPath=notes%2Fa%26b%23%22%3Cc%3E.md"');
    expect(html).toContain(">a&amp;b#&quot;&lt;x: notes/a&amp;b#&quot;&lt;c&gt;.md</a>");
  });
});

test("no traces page is named where the profile does not serve one", async () => {
  const dropped = NAIS_DROPPED_ROUTE_GROUPS as RouteGroup[];
  const profile = process.env.MUNINN_PROFILE;
  process.env.MUNINN_PROFILE = "nais";
  try {
    expect(await renderChatPage({ role: "admin" })).toContain("data-traces");
    dropped.push("traces");
    expect(await renderChatPage({ role: "admin" })).not.toContain("data-traces");
  } finally {
    if (dropped.at(-1) === "traces") dropped.pop();
    if (profile === undefined) delete process.env.MUNINN_PROFILE;
    else process.env.MUNINN_PROFILE = profile;
  }
});

test("the page names the traces page to those who may open one, and to nobody else", async () => {
  for (const [role, may] of [[null, true], ["admin", true], ["user", false]] as const) {
    const html = await renderChatPage({ role });
    expect([role, /id="inspectorContent" data-traces="\/traces"/.test(html)]).toEqual([role, may]);
  }
});

test("the context line writes a number just under a million as one", () => {
  const label = (contextTokens: number) => computeContextUsage({ contextTokens, contextWindow: 1_000_000 })!.label;
  expect([999, 999_949, 999_950].map(label)).toEqual(["999 / 1.0M", "999.9k / 1.0M", "1.0M / 1.0M"]);
});
