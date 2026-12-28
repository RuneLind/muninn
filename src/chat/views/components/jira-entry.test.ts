import { describe, expect, test } from "bun:test";
import { jiraEntryScript } from "./jira-entry.ts";
import {
  initialJiraEntryState,
  jiraEntryButtonHtml,
  jiraEntryCanSubmit,
  jiraEntryDraftBody,
  jiraEntryDraftingHtml,
  jiraEntryOutcome,
  jiraEntryPanelHtml,
  jiraEntryVisible,
} from "./jira-entry-pure.ts";

/**
 * Harness for the INJECTED half — the `connector-selector.test.ts` precedent.
 *
 * The pure module's tests cover the decisions; what only reproduces in the
 * script are the seams between them: the button appears on the feedback row the
 * page hands it, a refusal writes the SERVER's sentence into the panel, and a
 * success hands the draft id to the card poller, closes the picker and leaves the
 * «skrives i samtalen …» note in the row the control was clicked in. None of that
 * is reachable from a pure test, and all of it is where a browser-only bug would
 * live.
 *
 * The DOM is stubbed rather than emulated: this file drives the real
 * `jiraEntryScript()` source, so a change to it that breaks the sequence fails
 * here even though no browser is involved.
 */

interface FetchCall {
  url: string;
  method: string;
  contentType: string | undefined;
  body: unknown;
}

interface Harness {
  /** Each connector stamp: its arguments, and the POSTs before it. */
  stamped: unknown[][];
  fetchCalls: FetchCall[];
  /** The markup currently standing where the picker panel is. */
  panelHtml: () => string | null;
  /** The markup appended to the feedback row (the control itself). */
  rowHtml: () => string;
  rowClasses: () => string[];
  /** Draft ids handed to `seedJiraCard` — the card poller's seed. */
  seeded: () => string[];
  /** The thread id handed over WITH each seed — the submit-time one, not the live one. */
  seededThreads: () => (string | null | undefined)[];
  /** How many times an already-open panel was re-focused rather than rebuilt. */
  scrolledIntoView: () => number;
  attach: () => void;
  clickOpen: () => Promise<void>;
  clickSubmit: () => Promise<void>;
  clickCancel: () => Promise<void>;
  /** What a thread switch does to the panel — `loadThreadMessages`'s reset. */
  closePanel: () => Promise<void>;
  /** Answer a POST held open by `deferPost`. */
  settlePost: (status: number, body: unknown) => Promise<void>;
}

async function harness(opts: {
  selectedBot?: string;
  jiraBot?: string | null;
  activeThreadId?: string | null;
  /** The active thread is a wiki page's Discuss thread (`isWikiThread`, `threadKindScript` in thread-manager.ts). */
  wikiThread?: boolean;
  templatesResponse?: { ok: boolean; body: unknown };
  /** One entry per `/api/jira/templates` call; the last one repeats. */
  templatesResponses?: { ok: boolean; body: unknown }[];
  postStatus?: number;
  postBody?: unknown;
  postThrows?: boolean;
  /** Hold the POST open until `settlePost` — the in-flight window. */
  deferPost?: boolean;
}): Promise<Harness> {
  const fetchCalls: FetchCall[] = [];
  const seeded: string[] = [];
  const seededThreads: (string | null | undefined)[] = [];
  let templatesCalls = 0;
  let settlePostResolve: ((status: number, body: unknown) => void) | null = null;
  let panelHtml: string | null = null;
  let rowHtml = "";
  const rowClasses: string[] = [];
  const listeners: Record<string, ((ev: unknown) => void)[]> = {};

  let scrolledIntoView = 0;
  const panelNode = {
    contains: () => false,
    scrollIntoView() {
      scrolledIntoView += 1;
    },
    remove() {
      panelHtml = null;
    },
    get outerHTML() {
      return panelHtml ?? "";
    },
    set outerHTML(v: string) {
      panelHtml = v;
    },
    querySelector: () => null,
  };

  const msgNode = {
    insertAdjacentHTML(_pos: string, html: string) {
      panelHtml = html;
    },
  };

  const wrapNode = {
    insertAdjacentHTML(_pos: string, html: string) {
      rowHtml += html;
    },
    classList: { add: (c: string) => rowClasses.push(c) },
  };

  const doc = {
    activeElement: null,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      (listeners[type] ??= []).push(fn);
    },
    getElementById(id: string) {
      if (id === "jePanel") return panelHtml === null ? null : panelNode;
      if (id === "jeSubmit") return { disabled: false };
      if (id === "jeMsg") return { querySelector: () => null };
      return null;
    },
  };

  const ctx = {
    document: doc,
    // The card poller's seed — the ONLY thing a 200 does with the id now.
    seedJiraCard: (draftId: string, threadId?: string | null) => {
      seeded.push(draftId);
      seededThreads.push(threadId);
    },
    fetch: async (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
      fetchCalls.push({
        url,
        method: init?.method || "GET",
        contentType: init?.headers?.["content-type"],
        body: init?.body ? JSON.parse(init.body) : undefined,
      });
      if (url === "/api/jira/templates") {
        const queued = opts.templatesResponses;
        const t = queued
          ? (queued[Math.min(templatesCalls++, queued.length - 1)] as { ok: boolean; body: unknown })
          : (opts.templatesResponse ?? {
              ok: true,
              body: { bot: "melosys", templates: [{ id: "bug", label: "Bug" }, { id: "task", label: "Oppgave" }] },
            });
        return { ok: t.ok, status: t.ok ? 200 : 503, json: async () => t.body };
      }
      if (opts.postThrows) throw new Error("nettverket falt");
      if (opts.deferPost) {
        return await new Promise((resolve) => {
          settlePostResolve = (status: number, body: unknown) =>
            resolve({ ok: status === 200, status, json: async () => body });
        });
      }
      return { ok: (opts.postStatus ?? 200) === 200, status: opts.postStatus ?? 200, json: async () => opts.postBody };
    },
    // The pure half, exactly as the page's bundle puts it on globalThis.
    pure: {
      initialJiraEntryState,
      jiraEntryButtonHtml,
      jiraEntryCanSubmit,
      jiraEntryDraftBody,
      jiraEntryDraftingHtml,
      jiraEntryOutcome,
      jiraEntryPanelHtml,
      jiraEntryVisible,
    },
    wrapNode,
    msgNode,
    stamped: [] as unknown[][],
    posts: () => fetchCalls.filter((f) => f.method === "POST").length,
  };

  const prelude =
    "var document = ctx.document; var authedFetch = ctx.fetch; var seedJiraCard = ctx.seedJiraCard;" +
    "var initialJiraEntryState = ctx.pure.initialJiraEntryState;" +
    "var jiraEntryButtonHtml = ctx.pure.jiraEntryButtonHtml;" +
    "var jiraEntryCanSubmit = ctx.pure.jiraEntryCanSubmit;" +
    "var jiraEntryDraftBody = ctx.pure.jiraEntryDraftBody;" +
    "var jiraEntryDraftingHtml = ctx.pure.jiraEntryDraftingHtml;" +
    "var jiraEntryOutcome = ctx.pure.jiraEntryOutcome;" +
    "var jiraEntryPanelHtml = ctx.pure.jiraEntryPanelHtml;" +
    "var jiraEntryVisible = ctx.pure.jiraEntryVisible;" +
    `var selectedBot = ${JSON.stringify(opts.selectedBot ?? "melosys")};` +
    `var activeThreadId = ${JSON.stringify(opts.activeThreadId === undefined ? "t-1" : opts.activeThreadId)};` +
    "var selectedConnectorId = 'shown'; async function stampConnectorOnThread(...a){ ctx.stamped.push([...a, ctx.posts()]); }" +
    "function scrollToBottom(){}" +
    `function isWikiThread(){ return ${opts.wikiThread === true}; }`;

  const made = new Function(
    "ctx",
    prelude +
      jiraEntryScript() +
      `jiraBotName = ${JSON.stringify(opts.jiraBot === undefined ? "melosys" : opts.jiraBot)};` +
      "return { appendJiraEntryControl: appendJiraEntryControl, closeJiraEntry: closeJiraEntry };",
  )(ctx) as { appendJiraEntryControl: (wrap: unknown) => void; closeJiraEntry: () => void };

  const flush = async (): Promise<void> => {
    // Let the handler's own async work settle — the click handler kicks
    // `submitJiraEntry` without awaiting it (it must not block the event).
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  };

  const fire = async (type: string, target: unknown): Promise<void> => {
    for (const fn of listeners[type] ?? []) fn({ target, preventDefault() {} });
    await flush();
  };

  // `.msg-feedback` resolves to the SAME row node `appendJiraEntryControl` wrote
  // the control into — that is the container the popup-blocked link falls back to.
  const btnTarget = (sel: string, threadId?: string) => ({
    closest: (q: string): unknown =>
      q === sel ? btnTarget(sel, threadId) : q === ".msg" ? msgNode : q === ".msg-feedback" ? wrapNode : null,
    getAttribute: (n: string) =>
      n === "data-je-thread" ? (threadId ?? opts.activeThreadId ?? "t-1") : null,
  });

  return {
    fetchCalls,
    stamped: ctx.stamped,
    seeded: () => seeded,
    seededThreads: () => seededThreads,
    panelHtml: () => panelHtml,
    rowHtml: () => rowHtml,
    rowClasses: () => rowClasses,
    scrolledIntoView: () => scrolledIntoView,
    attach: () => made.appendJiraEntryControl(wrapNode),
    clickOpen: () => fire("click", btnTarget("[data-je-btn]")),
    clickSubmit: () => fire("click", btnTarget("#jeSubmit")),
    clickCancel: () => fire("click", btnTarget("#jeCancel")),
    closePanel: async () => {
      made.closeJiraEntry();
      await flush();
    },
    settlePost: async (status: number, body: unknown) => {
      settlePostResolve?.(status, body);
      await flush();
    },
  };
}

describe("the POST", () => {
  test("carries application/json and the validated body — the route 415s anything else", async () => {
    const h = await harness({ postStatus: 200, postBody: { draftId: "d-9", status: "generating" } });
    h.attach();
    await h.clickOpen();
    await h.clickSubmit();
    const post = h.fetchCalls.find((f) => f.method === "POST")!;
    expect(post.url).toBe("/api/jira/draft/from-thread");
    expect(post.contentType).toBe("application/json");
    expect(post.body).toEqual({ threadId: "t-1", template: "bug", depth: "skisse" });
    // As a send: a thread with no model of its own gets the one the menu shows, before the draft.
    expect(h.stamped).toEqual([["t-1", "shown", true, 0]]);
  });
});

/**
 * The POST is in flight and the panel goes away underneath it.
 *
 * Two ways that happens — the reader clicks Avbryt, or switches thread (which
 * wipes the whole message list). The turn RAN either way: a row exists, the
 * thread's single-flight slot is held, and the next attempt is a 409 about work
 * the reader was never shown. So a 200 must seed the card poller whatever the
 * panel is doing, and Avbryt must not be clickable while a POST is on the wire.
 */
describe("the panel disappearing mid-POST", () => {
  test("a 200 that lands after the panel is gone still seeds the card poller", async () => {
    const h = await harness({ deferPost: true });
    h.attach();
    await h.clickOpen();
    await h.clickSubmit();
    // Avbryt is refused while sending (below) — this is the thread-switch shape:
    // the panel is torn down by the page, not by the reader.
    await h.closePanel();
    expect(h.panelHtml()).toBeNull();

    await h.settlePost(200, { draftId: "d-9" });
    expect(h.seeded()).toEqual(["d-9"]);
    // The note still lands in the row the control was clicked in — captured as a
    // local at submit time, because closeJiraEntry cleared the shared one.
    expect(h.rowHtml()).toContain('data-je-drafting="d-9"');
  });
});

describe("the templates fetch", () => {
  test("a FAILURE is retried on the next open — only success is cached", async () => {
    const h = await harness({
      templatesResponses: [
        { ok: false, body: { error: "Jira-komponisten er ikke tilgjengelig." } },
        { ok: true, body: { bot: "melosys", templates: [{ id: "bug", label: "Bug" }] } },
      ],
    });
    h.attach();
    await h.clickOpen();
    expect(h.panelHtml()).toContain("Jira-komponisten er ikke tilgjengelig.");

    await h.clickCancel();
    await h.clickOpen();
    // Two fetches: the cached error used to make the picker permanently dead for
    // the life of the page, so a restarted server never came back.
    expect(h.fetchCalls.filter((f) => f.url === "/api/jira/templates")).toHaveLength(2);
    expect(h.panelHtml()).toContain('value="bug" selected');
    expect(h.panelHtml()).not.toContain("Jira-komponisten er ikke tilgjengelig.");
  });
});
