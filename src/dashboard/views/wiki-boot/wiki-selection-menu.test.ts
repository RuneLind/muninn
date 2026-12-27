/**
 * Discuss v2 PR 5: the selection menu's controller against the page
 * discussion's own state (`wiki-discuss-tab.ts`), in a booted document. Since
 * Discuss v3 P6 there is no pane tab: an outcome no card can show goes to the
 * Explained tab's row, which this file records through a stub of the
 * Explained hooks (`rowed`).
 *
 * - «Explain with context» sends ONE turn through the pane's entry, with the
 *   passage's fields and `mode: "explore"`, without opening the pane; the
 *   inline card and the pane draw that same turn (one turn record, one turn
 *   element in the pane), and the card repaints as frames arrive.
 * - «Add to Oppfølging» sends `mode: "edit"` for its turn only: the pane's
 *   Explore/Edit toggle is left as the reader set it.
 * - On a read-only wiki, Enter (the default action, with no event the
 *   read-only guard sees) sends nothing, whether the default is the inline
 *   turn or the classic Explain stream (no agent).
 * - An action's press does not bring the bar back on the release that follows.
 * - An inline card's edit controls stay on the card (Discuss v3 P3):
 *   «Change the wording» fills the card's own box, marked to send an Edit
 *   turn; an Apply that renders the page again (written, commit failed, or a
 *   lost answer the check finds written) brings the card back at the edit's
 *   new text, its outcome focused; an outcome with no render stays on the card
 *   while the card is there, else (closed or replaced while Apply ran, or
 *   hidden with its text) goes to the Explained tab's row for its group (the
 *   Discuss tab until P6; fix round 2 batch 2, R2-4). «✎ Put this in the page» and an overtaken edit's «Ask again» are
 *   Edit turns of the card.
 * - «Where else»/«History» answers (fix round 1 batch 3, F7): one with a PR row
 *   the route is refreshing (`stale: true`) is asked again, any answer is
 *   reused only within `MENTIONS_FRESH_MS`, and a page render (an Apply's)
 *   drops them; an ask while one is in flight shares it, and a late answer
 *   from before a render never drops the newer ask's.
 * - Explain where the thread cannot take the turn (F9): a second Explain
 *   while the first streams, and a selection in the article head, stream the
 *   classic `/api/wiki/explain` answer into their inline card instead of an
 *   error card (never in place of the page); «Add to Oppfølging» is still refused.
 * - A render of the same page (fix round 1 batch 4, F10) puts the open
 *   Explain card back under its passage, the same element, its turn still
 *   painting and its classic stream not aborted; at the article's top with a
 *   note when the passage is gone. Not once closed, and not on another page
 *   (its classic stream aborts). A passage the page shows twice comes back under the copy it was on; a
 *   rewritten paragraph whose words survive elsewhere sends it to the top
 *   with the note, never under that other copy (fix round 2 batch 2, R2-5).
 * - Keyboard (F11): ⇧F10 or the ContextMenu key opens the menu with focus on
 *   its first item, ↑/↓ move, Escape closes with focus off the hidden menu,
 *   and the browser's `contextmenu` that may follow the gesture is prevented;
 *   on a link it is the link's.
 * - Fix round 2 batch 1: Enter and ⇧F10 in a plain `[tabindex]` container
 *   (a Question card, a scrolling diagram box, a focused heading) are the
 *   bar's, and Escape puts focus back on it (R2-1); only a scroll that moves
 *   the selection closes the menu (R2-2); with no wiki agent, and on an
 *   explainer, Explain streams the classic answer into the card, its
 *   `answer_html` painted, a failure's status or refusal shown (R2-3).
 *   Element assertions there compare text or identity: a failing
 *   `expect(element)` prints the whole DOM, gigabytes of it.
 * - Discuss v2 PR 6 fix round 2 batch 4 (12c): a Trace card (`openTrace`,
 *   placed by `placeInlineCard`) leaves for good when another inline card
 *   replaces it, on the page or while out for a render, and its drop hook
 *   aborts its stream at once; while out for a render of its own page it is
 *   live (`inlineCardLive`), so a frame then neither aborts nor is lost.
 * - Discuss v3 P1 fix round 2 batch 3 (mutants earlier rounds left alive): the
 *   menu hides the who box, asks again for a light read that got no answer and
 *   names the user once a read lands; a touch selection that settles under the
 *   long-press's menu leaves the menu, and one that collapsed unseen is forgotten.
 *
 * Own process: it installs happy-dom's globals and wires the discussion's and
 * the menu's document listeners once, so it is alone in its `bun test` link.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { askInDiscuss, discussionHere, discussRunsAsHere, discussTurnForCard, discussWhoUsersHere, initDiscussTab, loadDiscussThread, openDiscussPageCard, pickDiscussUser, setDiscussAgentEnabled, startInlineTurn } from "../components/wiki-discuss-tab.ts";
import { holdPassage } from "../components/wiki-discuss-state.ts";
import { DISCUSS_WAITING_MS, DISCUSS_WAITING_TEXT, LOST_APPLY_APPLIED, mergeThreadTurns, turnsFromThread } from "../components/wiki-discuss-state.ts";
import { MENTIONS_FRESH_MS, MOVED_UNFINDABLE, TOUCH_SETTLE_MS, initSelectionMenu, inlineCardLive, openPageCard, openTurnCard, placeInlineCard, revealCard, setExplainedHooks, setSelectionMenuPage, showSelectionBarForExplainer } from "../components/wiki-selection-menu.ts";
import { FOLLOW_QUESTION, PAGE_CARD_CLOSED_ELSEWHERE, PAGE_CARD_EMPTY, PAGE_PUT_QUESTION, PUT_QUESTION, inlineCardHtml } from "../components/wiki-selection-menu-model.ts";
import { initKeyTrace, openTrace } from "../components/wiki-key-trace.ts";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import type { Config } from "../../../config.ts";
import type { DiscussTurn } from "../../../db/wiki-discuss-turns.ts";
import { WIKI_AGENT_RULES_FILE } from "../../../wiki/discuss-agent.ts";
import { registerWikiDiscussApplyRoute, WIKI_DISCUSS_APPLY_PATH } from "../../routes/wiki-discuss-apply.ts";
import { testTempDirSync } from "../../../test/temp-dir.ts";

const g = globalThis as unknown as Record<string, unknown>;
const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const saved = new Map<string, PropertyDescriptor | undefined>();
const realFetch = globalThis.fetch;

const REL = "plans/ferry.mdx";
/** The page the menu's shell says is open (another one is a navigation). */
let menuRel = REL;
/** The wiki the page discussion is on (a test may move to a fresh one), and a thread read it answers. */
let discussWiki = "w";
let threadRead: ((url: string) => Response) | null = null;
const posts: Record<string, unknown>[] = [];
/** The stream a POST answers with: its frames are pushed by the test. */
let push: ((event: string, data: unknown) => void) | null = null;
/** The newest POST's abort signal. */
let postSignal: AbortSignal | null = null;
/** While set, a Trace card's thread read (`?traceKey=`) waits for it; its signal is kept. */
let traceReadGate: Promise<void> | null = null;
let traceReadSignal: AbortSignal | null = null;
let close: (() => void) | null = null;
/** While set, a Discuss POST has no response (no headers) until it settles. */
let postGate: Promise<void> | null = null;
/** While set, a Discuss POST is answered with it instead of a stream (a refusal). */
let postAnswer: (() => Response) | null = null;
/** Every turn whose Apply outcome went to the Explained tab's row (no card showed it, P6). */
const rowed: string[] = [];
/** The turns «Change the wording» asked the Explained module to open a card for (P6), and its list shown. */
const openedFor: string[] = [];
let listShown = 0;
/** The pages rendered again after an Apply. */
let reloads = 0;
/** What the next Apply request is answered with. */
let applyAnswer: () => Response = () => json({ ok: true, committed: true });
/** While set, an Apply request (not a preview) waits for it: an Apply in flight. */
let applyGate: Promise<void> | null = null;
/** Answers for the preview requests that follow, before the default preview. */
const checkAnswers: (() => Response | Promise<Response>)[] = [];
const gateway = () => new Response("Bad Gateway", { status: 502 });
/** Every `GET /api/wiki/mentions` key asked, and whether its PR row is still being refreshed. */
const mentionsAsked: string[] = [];
let mentionsStale = false;
/** While set, a mentions request waits for it (an answer in flight). */
let mentionsGate: Promise<void> | null = null;
/** The next mentions request fails (500). */
let mentionsFailNext = false;
/** Every classic `/api/wiki/explain` stream the menu opened. */
const explainAsked: URL[] = [];
/** While set, an explain stream's frames are pushed by the test (`explainCtl`). */
let explainManual = false;
let explainCtl: { push: (event: string, data: unknown) => void; close: () => void; signal: AbortSignal | null } | null = null;
/** While set, an explain request is answered with this (a refusal, a failure). */
let explainAnswer = null as (() => Response) | null;
const EDIT_OLD = "The morning route adds a stop.";
const EDIT_NEW = "The morning route adds two stops.";

beforeAll(() => {
  const win = new GlobalWindow({ url: "http://localhost:3011/wiki" });
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(win))) {
    if (IGNORE.has(key)) continue;
    const cur = Object.getOwnPropertyDescriptor(globalThis, key);
    if (cur && "value" in desc && cur.value === desc.value) continue;
    saved.set(key, cur);
    const next = "value" in desc && desc.value === win ? { ...desc, value: globalThis } : desc;
    Object.defineProperty(globalThis, key, { ...next, configurable: true });
  }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/wiki/discuss/apply") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (body.preview === true && checkAnswers.length) return checkAnswers.shift()!();
      if (body.preview === true) return json({ ok: true, before: EDIT_OLD, after: EDIT_NEW, beforeCtx: "", afterCtx: "", fromLine: 9, toLine: 9, baseHash: "b1", previewHash: "p1" });
      if (applyGate) await applyGate;
      return applyAnswer();
    }
    if (url.startsWith("/api/wiki/mentions?")) {
      const key = new URL(url, "http://x").searchParams.get("key")!;
      mentionsAsked.push(key);
      const gate = mentionsGate;
      const fail = mentionsFailNext;
      mentionsFailNext = false;
      if (gate) await gate;
      if (fail) return json({ error: "boom" }, 500);
      return json({
        key, kind: "case", files: [{ relPath: REL, title: "Ferry", lines: [{ n: 9, text: NIGHT }] }], commits: [], log: [],
        prs: [{ repo: "o/r", number: 7, state: mentionsStale ? "unknown" : "merged", mergedAt: null, url: "https://github.com/o/r/pull/7", stale: mentionsStale }],
        totalLines: 1, totalFiles: 1, totalsAtLeast: false, truncated: false,
      });
    }
    if (url.startsWith("/api/wiki/explain?")) {
      const u = new URL(url, "http://x");
      explainAsked.push(u);
      if (explainAnswer) return explainAnswer();
      if (explainManual) {
        const enc = new TextEncoder();
        let ctl!: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) });
        explainCtl = { push: (event, data) => ctl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)), close: () => ctl.close(), signal: init?.signal ?? null };
        return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      const frames = `event: delta\ndata: {"text":"CLASSIC "}\n\nevent: done\ndata: ${JSON.stringify({ answer: `CLASSIC for ${u.searchParams.get("sel")}` })}\n\nevent: end\ndata: {}\n\n`;
      return new Response(frames, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }
    if (url.startsWith("/api/wiki/discuss/thread?") && url.includes("traceKey=") && traceReadGate) {
      traceReadSignal = init?.signal ?? null;
      await traceReadGate;
    }
    if (url.startsWith("/api/wiki/discuss/thread?") && threadRead) return threadRead(url);
    if (url.startsWith("/api/wiki/discuss/thread?")) return json({ userId: "u1", bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
    if (url === "/api/wiki/discuss" && init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      postSignal = init.signal ?? null;
      if (postGate) await postGate;
      if (postAnswer) return postAnswer();
      const enc = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          push = (event, data) => c.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          close = () => c.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }
    return json({}, 404);
  }) as typeof fetch;
  document.body.innerHTML = `<div id="articleWrap"></div>`;
  initDiscussTab({
    wiki: () => discussWiki,
    relPath: () => REL,
    // The shell's render: the agent off, the article again (the card gone), the agent on.
    reload: () => {
      reloads++;
      setDiscussAgentEnabled(false);
      renderPage(EDIT_NEW);
    },
  });
  initSelectionMenu({
    wiki: () => "w",
    relPath: () => menuRel,
    currentName: () => "ferry",
    pageType: () => "plan",
    graphId: "wikiGraph",
    explainUrl: (sel, heading) => `/api/wiki/explain?${new URLSearchParams({ sel, ctx: heading }).toString()}`,
    factcheck: () => {},
    hrefFor: (r) => `/wiki?relPath=${r}`,
  });
  // The Explained module's hooks (it is not booted here): no card is opened
  // again for an Apply's outcome, so a card closed or replaced while Apply ran
  // sends it to the row, recorded in `rowed`.
  setExplainedHooks({ reExplain: () => false, cardChanged: () => {}, reopen: () => null, outcomeToRow: (key) => void rowed.push(key), openFor: (key) => (openedFor.push(key), null), showList: () => void listShown++ });
});

afterAll(() => {
  globalThis.fetch = realFetch;
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
  saved.clear();
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 10; i++) await flush();
  await new Promise((r) => setTimeout(r, 30));
};

const NIGHT = "The night route for MEL-12 is unchanged.";

/** The page renders: its article, the reader flags, the agent on. */
function renderPage(morning = EDIT_OLD): void {
  document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-article"><h2>Brief</h2>${NIGHT}<br><br>${morning}<h2>Oppfølging</h2><ul><li>Check the berth list.</li></ul></div>`;
  setDiscussAgentEnabled(true);
  setSelectionMenuPage({ mentions: true, keyKinds: [{ name: "case", pattern: "MEL-\\d+" }] });
}

/** Select `text` in the article (or under `within`) and release the mouse there. */
async function selectText(text: string, within = ".wiki-article"): Promise<void> {
  const article = document.querySelector(within)!;
  const walker = document.createTreeWalker(article, 4);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    const i = (t.textContent ?? "").indexOf(text);
    if (i === -1) continue;
    const r = document.createRange();
    r.setStart(t, i);
    r.setEnd(t, i + text.length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    document.getElementById("articleWrap")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    await settle();
    return;
  }
  throw new Error(text);
}

const barEl = () => document.getElementById("wikiSelBar")!;
const press = (el: Element) => el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));

test("«Explain with context»: one turn through the pane's entry, drawn by the card and the pane alike, the pane left closed", async () => {
  renderPage();
  await selectText(NIGHT);
  expect(barEl().style.display).toBe("flex");
  expect(Array.from(barEl().querySelectorAll("[data-selact]")).map((b) => b.getAttribute("data-selact"))).toEqual(["explain", "where", "history", "factcheck", "copy", "follow", "key"]);

  const btn = document.getElementById("wikiExplainBtn")!;
  press(btn);
  // The release lands on the article under the now hidden bar: no bar again.
  document.getElementById("articleWrap")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
  await settle();
  expect(barEl().style.display).toBe("none");
  expect(posts.length).toBe(1);
  expect(posts[0]).toMatchObject({ wiki: "w", relPath: REL, mode: "explore", selection: NIGHT, heading: "Brief" });
  expect(String(posts[0]!.question)).toContain("Explain this passage with context");
  expect(explainAsked.length).toBe(0);
  // No outcome went anywhere but the card.
  expect(rowed).toEqual([]);

  const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"]')!;
  expect(card).toBeTruthy();
  // Under the paragraph: after the break, before the next one.
  expect(card.previousSibling?.nodeName).toBe("BR");
  expect(card.nextSibling?.textContent).toBe("The morning route adds a stop.");

  push!("turn", { turnId: "turn-1", seq: 1, discussionId: "thread-1" });
  push!("delta", { text: "CARD-ANSWER so far" });
  await settle();
  expect(card.querySelector(".wiki-discuss-answer")?.textContent).toContain("CARD-ANSWER so far");
  push!("done", { answer: "CARD-ANSWER whole.", proposedEdit: null });
  close!();
  await settle();
  expect(card.querySelector(".wiki-discuss-answer")?.textContent).toContain("CARD-ANSWER whole.");
  // The discussion holds the same turn, once (one record, the card draws it).
  const turns = discussionHere()!.turns.filter((t) => t.turnId === "turn-1");
  expect(turns.length).toBe(1);
  expect(turns[0]!.text).toContain("CARD-ANSWER whole.");
  // Discuss v3 P2: the first turn is the card's, and holds its passage.
  expect(posts[0]).toMatchObject({ sentFrom: "card", held: { at: expect.any(Number) } });
  expect(posts[0]!.originTurnId).toBeUndefined();
  // «Open in chat ↗» (not «Open in Discuss →») opens the page's thread in /chat.
  expect(card.querySelector("[data-sel-card-pane]")).toBeNull();
  const chat = card.querySelector<HTMLAnchorElement>("[data-sel-card-chat]")!;
  expect(chat.hidden).toBe(false);
  expect(chat.getAttribute("href")).toContain("thread=thread-1");
  // One turn: no «Continue in Claude Code» yet (D4); the follow-up box is offered.
  expect(card.querySelector("[data-discuss-continue]")).toBeNull();
  const form = card.querySelector<HTMLFormElement>("form.wiki-sel-follow")!;
  expect(form.hidden).toBe(false);
  // A follow-up from the box, after the selection is gone: the stored passage,
  // the card's first turn as its origin, Explore, no held passage.
  window.getSelection()!.removeAllRanges();
  const input = card.querySelector<HTMLInputElement>("[data-sel-followup-input]")!;
  input.value = "And on Sundays?";
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await settle();
  expect(posts.length).toBe(2);
  expect(posts[1]).toMatchObject({ originTurnId: "turn-1", sentFrom: "card", mode: "explore", question: "And on Sundays?", selection: NIGHT, before: posts[0]!.before, after: posts[0]!.after, discussionId: "thread-1" });
  expect(posts[1]!.held).toBeUndefined();
  // The question stays in the box until the server takes the turn (PR 920 fix round 1 G2).
  expect(input.value).toBe("And on Sundays?");
  // Send waits while the follow-up runs (the input keeps its focus); the card holds both turns in order.
  expect(card.querySelector<HTMLButtonElement>("[data-sel-followup-send]")!.disabled).toBe(true);
  expect(input.disabled).toBe(false);
  push!("turn", { turnId: "turn-1f", seq: 2, discussionId: "thread-1", originTurnId: "turn-1" });
  await settle();
  expect(input.value).toBe("");
  push!("done", { answer: "FOLLOW-ANSWER.", proposedEdit: null });
  close!();
  await settle();
  expect(card.getAttribute("data-sel-turns")?.split(" ").length).toBe(2);
  const parts = Array.from(card.querySelectorAll(".wiki-sel-turn"));
  expect(parts.map((p) => p.querySelector(".wiki-discuss-answer")?.textContent?.trim())).toEqual(["CARD-ANSWER whole.", "FOLLOW-ANSWER."]);
  expect(parts[1]!.querySelector(".wiki-sel-turn-q")?.textContent).toBe("And on Sundays?");
  expect(card.querySelector<HTMLButtonElement>("[data-sel-followup-send]")!.disabled).toBe(false);
  // Two turns: «Continue in Claude Code» for the last one.
  expect(card.querySelector("[data-discuss-continue]")?.getAttribute("data-discuss-continue")).toBe(parts[1]!.getAttribute("data-sel-turn-key"));
  // Collapse is the card's own state.
  const fold = card.querySelector<HTMLButtonElement>("[data-sel-card-collapse]")!;
  fold.click();
  expect(card.hasAttribute("data-sel-collapsed")).toBe(true);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  fold.click();
  expect(card.hasAttribute("data-sel-collapsed")).toBe(false);
  expect(rowed).toEqual([]);
});

test("a read-only wiki: Enter on the bar sends nothing, inline or classic", async () => {
  renderPage();
  const before = posts.length;
  await selectText(NIGHT);
  g.__WIKI_READONLY_WIKI__ = true;
  try {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    expect(posts.length).toBe(before);
    expect(barEl().style.display).toBe("none");
    // No agent: Enter's default is the classic Explain stream; refused too.
    setDiscussAgentEnabled(false);
    await selectText(NIGHT);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    expect(explainAsked.length).toBe(0);
  } finally {
    delete g.__WIKI_READONLY_WIKI__;
  }
  // Writable again, no agent: Enter runs the classic Explain.
  await selectText(NIGHT);
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await settle();
  expect(explainAsked.map((u) => u.searchParams.get("sel"))).toEqual([NIGHT]);
  explainAsked.length = 0;
  // With the agent: Enter runs the default, an inline Explain turn.
  setDiscussAgentEnabled(true);
  await selectText(NIGHT);
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await settle();
  expect(posts.length).toBe(before + 1);
  expect(posts.at(-1)!.mode).toBe("explore");
  push!("turn", { turnId: "turn-3", seq: 3, discussionId: "thread-1" });
  push!("done", { answer: "ok", proposedEdit: null });
  close!();
  await settle();
});

/** «Add to Oppfølging» on the morning sentence, its turn ending with an edit
 *  the preview answers: the inline card offers Apply. */
async function followCardWithEdit(turnId: string, seq: number): Promise<Element> {
  renderPage();
  rowed.length = 0;
  (document.activeElement as HTMLElement | null)?.blur?.();
  await selectText(EDIT_OLD);
  press(barEl().querySelector('[data-selact="follow"]')!);
  // The press's release, which the bar takes as its own.
  document.getElementById("articleWrap")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
  await settle();
  expect(posts.at(-1)).toMatchObject({ mode: "edit", selection: EDIT_OLD });
  push!("turn", { turnId, seq, discussionId: "thread-1" });
  push!("done", { answer: "Proposed.", proposedEdit: { edits: [{ old: EDIT_OLD, new: EDIT_NEW }], dropped: [], overLimit: false } });
  close!();
  await settle();
  const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="follow"]')!;
  expect(card.querySelector('[data-edit-state="ready"] [data-discuss-apply]')).toBeTruthy();
  return card;
}

/** The applied card after its Apply rendered the page: back at the new text (`EDIT_NEW`), its note focused, nothing on a row. */
function expectAppliedCardAtNewText(card: Element, note: string): void {
  expect(card.isConnected).toBe(true);
  expect(rowed).toEqual([]);
  expect(card.querySelector(".wiki-sel-card-moved")).toBeNull();
  // Inside the article, right after the new text (the bare run the card sits under).
  expect(card.previousSibling?.textContent).toBe(EDIT_NEW);
  const done = card.querySelector(".wiki-discuss-edit-done");
  expect(done?.textContent).toBe(note);
  expect(document.activeElement === done).toBe(true);
}

test("P3: Apply on an inline card: the page renders again and the card comes back at the new text, its applied note focused", async () => {
  const card = await followCardWithEdit("turn-6", 6);
  const before = reloads;
  (card.querySelector("[data-discuss-apply]") as HTMLButtonElement).click();
  await settle();
  expect(reloads).toBe(before + 1);
  expectAppliedCardAtNewText(card, "Applied to the page, with a log.md entry and a commit.");
});

test.each([
  ["failed", { commitReason: "error" }, "The change is saved, but the commit failed: commit it by hand."],
  ["was refused by git", { commitReason: "git-operation", commitDetail: "unmerged paths (log.md)" }, "The change is saved but not committed. The wiki's git repository waits for a person: unmerged paths (log.md). Commit the change once that is done."],
])("P3: Apply on an inline card whose commit %s: that outcome on the card at the new text", async (_how, fields, note) => {
  const card = await followCardWithEdit("turn-7", 7);
  applyAnswer = () => json({ ok: true, committed: false, uncommitted: true, ...fields });
  try {
    (card.querySelector("[data-discuss-apply]") as HTMLButtonElement).click();
    await settle();
  } finally {
    applyAnswer = () => json({ ok: true, committed: true });
  }
  expectAppliedCardAtNewText(card, `Applied to the page. ${note}`);
});

test("P3: Apply on an inline card whose answer was lost, the check finding it written: that outcome on the card at the new text", async () => {
  const card = await followCardWithEdit("turn-8", 8);
  applyAnswer = gateway;
  checkAnswers.push(() => json({ ok: false, reason: "applied", error: "already applied" }, 409));
  try {
    (card.querySelector("[data-discuss-apply]") as HTMLButtonElement).click();
    await settle();
  } finally {
    applyAnswer = () => json({ ok: true, committed: true });
    checkAnswers.length = 0;
  }
  expectAppliedCardAtNewText(card, LOST_APPLY_APPLIED);
});

test("P3: a lost Apply the check cannot settle stays on the inline card; its «Check again» finding it written puts the card at the new text", async () => {
  const card = await followCardWithEdit("turn-9", 9);
  applyAnswer = gateway;
  checkAnswers.push(gateway, () => json({ ok: false, reason: "applied", error: "already applied" }, 409));
  try {
    (card.querySelector("[data-discuss-apply]") as HTMLButtonElement).click();
    await settle();
    expect(card.isConnected).toBe(true);
    expect(rowed).toEqual([]);
    // Unsettled: the box waits, saying why (Send and «✎ Put this in the page» alike).
    expect(card.querySelector<HTMLButtonElement>("[data-sel-followup-send]")!.disabled).toBe(true);
    expect(card.querySelector<HTMLButtonElement>("[data-sel-put]")!.disabled).toBe(true);
    expect(card.querySelector(".wiki-sel-follow-msg")?.textContent).toContain("Apply's answer was lost");
    const again = card.querySelector<HTMLButtonElement>("[data-discuss-repreview]");
    expect(again?.textContent).toBe("Check again");
    again!.click();
    await settle();
  } finally {
    applyAnswer = () => json({ ok: true, committed: true });
    checkAnswers.length = 0;
  }
  expectAppliedCardAtNewText(card, LOST_APPLY_APPLIED);
});

/** A press on an action and the release that follows it (which the bar takes as its own). */
function act(el: Element): void {
  press(el);
  document.getElementById("articleWrap")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
}

/** «Where else» on the selected `MEL-12`, its card answered. */
async function whereElse(): Promise<Element> {
  await selectText("MEL-12");
  act(barEl().querySelector('[data-selact="where"]')!);
  await settle();
  const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="where"]')!;
  expect(card.querySelector(`[data-sel-file="${REL}"]`)).toBeTruthy();
  return card;
}

test("a mentions answer is reused only within its freshness window", async () => {
  renderPage();
  mentionsAsked.length = 0;
  await whereElse();
  await whereElse();
  expect(mentionsAsked).toEqual(["MEL-12"]);
  const realNow = Date.now;
  Date.now = () => realNow() + MENTIONS_FRESH_MS + 1;
  try {
    await whereElse();
  } finally {
    Date.now = realNow;
  }
  expect(mentionsAsked).toEqual(["MEL-12", "MEL-12"]);
});

/** A gate a mentions request waits on, and its release. */
function hold(): () => void {
  let release!: () => void;
  mentionsGate = new Promise((r) => (release = r));
  return release;
}

/** «Where else» on `MEL-12`, without waiting for its answer. */
async function whereElseStart(): Promise<void> {
  await selectText("MEL-12");
  act(barEl().querySelector('[data-selact="where"]')!);
  await flush();
}

/** Release the thread: the live turn ends (a stream already closed is left as it is). */
async function endTurn(): Promise<void> {
  try {
    push!("done", { answer: "ok", proposedEdit: null });
    close!();
  } catch {
    /* closed already */
  }
  await settle();
}

/** «Explain with context» on NIGHT, its turn started and painting. */
async function explainNight(turnId: string, seq: number): Promise<Element> {
  renderPage();
  await selectText(NIGHT);
  act(document.getElementById("wikiExplainBtn")!);
  await settle();
  push!("turn", { turnId, seq, discussionId: "thread-1" });
  push!("delta", { text: "BEFORE the render" });
  await settle();
  const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"][data-sel-turn]')!;
  expect(card.querySelector(".wiki-discuss-answer")?.textContent).toContain("BEFORE the render");
  return card;
}

const key = (target: EventTarget, k: string, shiftKey = false) => {
  const ev = new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true, cancelable: true });
  target.dispatchEvent(ev);
  return ev;
};

// Fix round 2 batch 2, R2-4: an Apply pressed on the inline card whose outcome
// renders nothing stays on the card only while the card is there to show it.
// Closed (✕) or replaced by another card while Apply ran, the outcome goes to
// the Explained tab's row for its group (P6; the Discuss tab until then).
const STALE = "The page changed since the preview: preview it again.";
const stale = () => json({ ok: false, stale: true, error: STALE }, 409);
/** The edit of turn `key`, as the discussion holds it. */
const editOf = (key: string | null) => (key ? (discussTurnForCard(key)?.turn.edit ?? null) : null);
/** A press on a control the row or a card carries (`data-discuss-*`), wherever it sits. */
const pressDiscuss = (attr: string, key: string | null) => {
  const b = document.createElement("button");
  b.setAttribute(attr, key ?? "");
  document.body.appendChild(b);
  b.click();
  b.remove();
};

/** Apply pressed and held in flight; `meanwhile` runs; then the route answers `answer`. */
async function applyHeld(card: Element, answer: () => Response, meanwhile: () => Promise<void>): Promise<void> {
  let release!: () => void;
  applyGate = new Promise<void>((r) => (release = r));
  applyAnswer = answer;
  try {
    (card.querySelector("[data-discuss-apply]") as HTMLButtonElement).click();
    await settle();
    expect(card.querySelector("[data-discuss-apply]")?.textContent).toBe("Applying…");
    await meanwhile();
    release();
    await settle();
  } finally {
    applyGate = null;
    applyAnswer = () => json({ ok: true, committed: true });
    checkAnswers.length = 0;
  }
}

const closeCard = (card: Element) => async () => {
  (card.querySelector("[data-sel-card-close]") as HTMLButtonElement).click();
  expect(card.isConnected).toBe(false);
};

test("R2-4: an inline Apply refused after its card was closed: the outcome goes to its group's Explained row, the refusal on the turn", async () => {
  const card = await followCardWithEdit("turn-45", 45);
  const key = card.getAttribute("data-sel-turn");
  await applyHeld(card, stale, closeCard(card));
  expect(document.querySelectorAll("#articleWrap .wiki-sel-card").length).toBe(0);
  expect(rowed).toEqual([key!]);
  expect(editOf(key)?.state).toBe("refused");
  expect(editOf(key)?.message).toContain(STALE);
});

test("R2-4: an inline Apply whose answer was lost, unsettled after its card was closed: the Explained row, with «Check again» left to press", async () => {
  const card = await followCardWithEdit("turn-47", 47);
  const key = card.getAttribute("data-sel-turn");
  checkAnswers.push(gateway);
  await applyHeld(card, gateway, closeCard(card));
  expect(rowed).toEqual([key!]);
  expect(editOf(key)).toMatchObject({ state: "failed", retry: "lost" });
  // Settled by the reader (Discard): later tests start inline turns again.
  pressDiscuss("data-discuss-discard", key);
  expect(editOf(key) === null || editOf(key)?.state === "discarded").toBe(true);
});

// Surface 2: an inline Apply's outcome is always seen. A new inline turn is
// held off while an Apply runs or its lost answer is not settled: it would
// become the current turn and hide that outcome («A newer turn follows»).

test("class check S2: Explain from another selection while an inline Apply runs is the classic card, naming the Apply; the 409 then goes to the Explained row", async () => {
  const card = await followCardWithEdit("turn-61", 61);
  const key = card.getAttribute("data-sel-turn");
  const before = posts.length;
  explainAsked.length = 0;
  await applyHeld(card, stale, async () => {
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    expect(card.isConnected).toBe(false);
    // No new turn: the classic stream in its own card, saying why.
    expect(posts.length).toBe(before);
    expect(explainAsked.map((u) => u.searchParams.get("sel"))).toEqual([NIGHT]);
    const classic = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"]:not([data-sel-turn])')!;
    expect(classic.querySelector(".wiki-sel-card-sub")?.textContent).toBe("· an Apply in the page's discussion is still running, so not in it");
  });
  expect(rowed).toEqual([key!]);
  expect(editOf(key)?.state).toBe("refused");
  expect(editOf(key)?.message).toContain(STALE);
});

test("class check S2: a lost Apply not settled holds off a new inline turn; its «Check again» keeps working and settles it; Discard frees it", async () => {
  const card = await followCardWithEdit("turn-63", 63);
  const key = card.getAttribute("data-sel-turn");
  const before = posts.length;
  checkAnswers.push(gateway);
  await applyHeld(card, gateway, async () => {});
  expect(card.querySelector("[data-discuss-repreview]")?.textContent).toBe("Check again");
  // Explain elsewhere: the classic card, naming why; no turn takes the Apply's place.
  await selectText(NIGHT);
  act(document.getElementById("wikiExplainBtn")!);
  await settle();
  expect(posts.length).toBe(before);
  expect(document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"] .wiki-sel-card-sub')?.textContent).toBe("· an Apply in the page's discussion has no known outcome yet, so not in it");
  // The card was replaced: the turn is still the current one, «Check again» (the Explained row's) works.
  expect(editOf(key)).toMatchObject({ state: "failed", retry: "lost" });
  checkAnswers.push(gateway);
  pressDiscuss("data-discuss-repreview", key);
  await settle();
  expect(editOf(key)).toMatchObject({ state: "failed", retry: "lost" });
  // Discard settles it by hand: a new inline turn starts again.
  pressDiscuss("data-discuss-discard", key);
  await selectText(NIGHT);
  act(document.getElementById("wikiExplainBtn")!);
  await settle();
  expect(posts.length).toBe(before + 1);
  await endTurn();
});

/** Give `el` a laid-out box, or none, for the visibility checks (happy-dom lays nothing out). */
function boxOf(el: Element, has: () => boolean): void {
  (el as unknown as { getClientRects: () => unknown[] }).getClientRects = () => (has() ? [{ width: 100, height: 20 }] : []);
}

test("class check S2: an inline Apply refused while its card is hidden with its text (graph mode) goes to the Explained row", async () => {
  const card = await followCardWithEdit("turn-65", 65);
  const key = card.getAttribute("data-sel-turn");
  const wrap = document.getElementById("articleWrap")!;
  try {
    boxOf(wrap, () => true);
    await applyHeld(card, stale, async () => {
      // Graph mode hides the article, and the card in it, while Apply runs.
      boxOf(card, () => false);
    });
  } finally {
    delete (wrap as unknown as Record<string, unknown>).getClientRects;
  }
  expect(card.isConnected).toBe(true);
  expect(rowed).toEqual([key!]);
  expect(editOf(key)?.state).toBe("refused");
});

test("class check S2: the page renders again while an inline Apply runs: the card comes back with the turn, and the 409 shows on it", async () => {
  const card = await followCardWithEdit("turn-66", 66);
  await applyHeld(card, stale, async () => {
    // An in-place render of the same page (not the Apply's own): the card goes back under its passage.
    renderPage();
    await settle();
    expect(card.isConnected).toBe(true);
    expect(card.querySelector("[data-discuss-apply]")?.textContent).toBe("Applying…");
  });
  expect(card.isConnected).toBe(true);
  expect(rowed).toEqual([]);
  expect(card.querySelector(".wiki-discuss-edit")?.getAttribute("data-edit-state")).toBe("refused");
  expect(card.querySelector(".wiki-discuss-edit")?.textContent).toContain(STALE);
});

// ── The Trace card's place (fix round 2 batch 4, 12c) ─────────────────────

let keyTraceWired = false;
function wireKeyTrace(): void {
  if (keyTraceWired) return;
  keyTraceWired = true;
  initKeyTrace({ wiki: () => "w", relPath: () => menuRel, hrefFor: (r) => `/wiki?relPath=${r}`, mentionsOn: () => true, place: placeInlineCard, live: inlineCardLive });
}

/** A range over `text` in the article. */
function rangeOf(text: string): Range {
  const walker = document.createTreeWalker(document.querySelector("#articleWrap .wiki-article")!, 4);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    const i = (t.textContent ?? "").indexOf(text);
    if (i === -1) continue;
    const r = document.createRange();
    r.setStart(t, i);
    r.setEnd(t, i + text.length);
    return r;
  }
  throw new Error(text);
}

/** A Trace card on MEL-12 under the night line (with no range: at the pane's
 *  end, as an explainer's is, and not held), its «Summarize» streaming: the
 *  card and its stream's signal. */
async function streamingTrace(at: "passage" | "none" = "passage"): Promise<{ card: HTMLElement; signal: AbortSignal }> {
  renderPage();
  wireKeyTrace();
  const card = openTrace("MEL-12", at === "passage" ? rangeOf(NIGHT) : null)!;
  await settle();
  const before = posts.length;
  (card.querySelector("[data-trace-summarize]") as HTMLButtonElement).click();
  await settle();
  expect(posts.length).toBe(before + 1);
  expect(posts.at(-1)).toMatchObject({ traceKey: "MEL-12" });
  const signal = postSignal!;
  expect(signal.aborted).toBe(false);
  expect(inlineCardLive(card)).toBe(true);
  return { card, signal };
}

const closeStream = async () => {
  try {
    close!();
  } catch {
    /* aborted already */
  }
  await settle();
};

/** A streaming Trace card at `at`, replaced by another inline card. */
async function replacedTrace(at: "passage" | "none"): Promise<void> {
  const { card, signal } = await streamingTrace(at);
  expect([at, card.isConnected]).toEqual([at, true]);
  let dropped = 0;
  const next = placeInlineCard(rangeOf(EDIT_OLD), inlineCardHtml("where", "next", "<p>next</p>", null), () => dropped++)!;
  expect(next.isConnected).toBe(true);
  expect(card.isConnected).toBe(false);
  expect(inlineCardLive(card)).toBe(false);
  expect(inlineCardLive(next)).toBe(true);
  // Aborted by the drop hook, before any frame could find the card gone.
  expect(signal.aborted).toBe(true);
  expect(dropped).toBe(0);
  // The card that replaced it runs its own hook once when it goes in turn.
  (next.querySelector("[data-sel-card-close]") as HTMLButtonElement).click();
  expect(dropped).toBe(1);
  expect(inlineCardLive(next)).toBe(false);
}

test("a send held back past 5 s: the inline card and the pane both say it is still waiting, and the response headers clear it", async () => {
  discussWiki = "w-wait";
  // Only the 5 s «still waiting» timer is held; every other timer runs.
  const held = new Map<object, () => void>();
  const st = Object.getOwnPropertyDescriptor(globalThis, "setTimeout")!;
  const ct = Object.getOwnPropertyDescriptor(globalThis, "clearTimeout")!;
  const realST = globalThis.setTimeout;
  const realCT = globalThis.clearTimeout;
  Object.defineProperty(globalThis, "setTimeout", {
    configurable: true,
    writable: true,
    value: ((cb: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== DISCUSS_WAITING_MS) return realST(cb, ms, ...rest);
      const id = {};
      held.set(id, cb);
      return id;
    }) as unknown as typeof setTimeout,
  });
  Object.defineProperty(globalThis, "clearTimeout", {
    configurable: true,
    writable: true,
    value: ((id: unknown) => (id && typeof id === "object" && held.has(id) ? void held.delete(id) : realCT(id as Parameters<typeof clearTimeout>[0]))) as typeof clearTimeout,
  });
  let answer!: () => void;
  postGate = new Promise((r) => (answer = r));
  const waiting = (root: Element | null) => root?.querySelector("[data-discuss-waiting]")?.textContent ?? null;
  try {
    renderPage();
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"][data-sel-turn]')!;
    expect(card.querySelector(".wiki-discuss-status")?.textContent).toBe("Starting the turn…");
    expect(waiting(card)).toBeNull();
    expect(held.size).toBe(1);
    for (const cb of held.values()) cb();
    await settle();
    expect(waiting(card)).toBe(DISCUSS_WAITING_TEXT);
    answer();
    await settle();
    expect(held.size).toBe(0);
    expect(waiting(card)).toBeNull();
    push!("turn", { turnId: "wait-1", seq: 1, discussionId: "thread-wait" });
    push!("done", { answer: "taken", proposedEdit: null });
    close!();
    await settle();
    expect(card.querySelector(".wiki-discuss-answer")?.textContent).toContain("taken");
  } finally {
    Object.defineProperty(globalThis, "setTimeout", st);
    Object.defineProperty(globalThis, "clearTimeout", ct);
    postGate = null;
    discussWiki = "w";
  }
});

// Discuss v3 P1 fix round 1 batch 1: the light read (`?who=1`) keeps no user,
// decides `userListed` by the full read's one rule, follows the full read's
// re-reads with its `holds` guard, and a reset view reads it again.
const whoBody = (userId: string, extra: Record<string, unknown> = {}) => ({ userId, userName: userId === "u2" ? "Ola" : userId === "u1" ? "Kari" : null, userPostable: userId === "u1" || userId === "u2", userChoosable: true, users: [{ id: "u1", name: "Kari" }, { id: "u2", name: "Ola" }], thread: null, ...extra });
const fullExtra = { messages: [], closed: [], closedTotal: 0, oneShot: [] };

test("fix round 1 F2: the light read's `userListed` is the full read's rule: a default user holding the page's thread but not listed is not sent (fix round 2), nor one an authenticating instance names (no `users`)", async () => {
  let releaseFull: () => void = () => {};
  const fullHeld = new Promise<void>((r) => (releaseFull = r));
  try {
    // (a) The default user u9 is not in `users` but holds the page's live thread.
    discussWiki = "w-l1";
    threadRead = ((url: string) => {
      if (!url.includes("who=1")) return fullHeld.then(() => json({ error: "held" }, 503));
      return json({ userId: "u9", userName: null, userChoosable: true, users: [{ id: "u1", name: "Kari" }], thread: { id: "t9" }, bot: "b-l1" });
    }) as unknown as (url: string) => Response;
    renderPage();
    await settle();
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    expect(posts.at(-1)!.userId).toBeUndefined();
    push!("turn", { turnId: "l1-1", seq: 1, discussionId: "t9", userId: "u9" });
    push!("done", { answer: "ok", proposedEdit: null });
    close!();
    await settle();
    // (b) MUNINN_AUTH ≠ off: no `users`, no thread; even a body claiming
    // `userListed` (the old light read's server rule) is not taken.
    discussWiki = "w-l2";
    threadRead = ((url: string) => {
      if (!url.includes("who=1")) return fullHeld.then(() => json({ error: "held" }, 503));
      return json({ userId: "kari", userName: "Kari", userChoosable: false, users: [], thread: null, userListed: true, bot: "b-l2" });
    }) as unknown as (url: string) => Response;
    renderPage();
    await settle();
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    expect(posts.at(-1)!.wiki).toBe("w-l2");
    expect(posts.at(-1)!.userId).toBeUndefined();
    push!("turn", { turnId: "l2-1", seq: 1, discussionId: "t-kari", userId: "kari" });
    push!("done", { answer: "ok", proposedEdit: null });
    close!();
    await settle();
  } finally {
    releaseFull();
    await settle();
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("fix round 1 F3b: a view holding a thread whose light read is refused unknown-user does not read again as the default: its user and thread stay paired", async () => {
  discussWiki = "w-h";
  localStorage.setItem("muninn-discuss-bot-w-h", "b-h");
  localStorage.setItem("muninn-discuss-user-b-h", "u7");
  const reads: string[] = [];
  let light = 0;
  threadRead = (url: string) => {
    reads.push(url);
    if (!url.includes("who=1")) return json({ error: "down" }, 503);
    light++;
    if (light === 1) return json({ error: "down" }, 503);
    const userId = new URL(url, "http://x").searchParams.get("userId");
    if (userId === "u7") return json({ error: 'the user "u7" is not one of b-h\'s chat users', reason: "unknown-user", users: [{ id: "u1", name: "Kari" }] }, 422);
    return json({ ...whoBody(userId ?? "u1", { bot: "b-h" }) });
  };
  try {
    renderPage();
    await settle();
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    expect(posts.at(-1)!.userId).toBe("u7");
    push!("turn", { turnId: "h-1", seq: 1, discussionId: "t-u7", userId: "u7", userPostable: true });
    push!("done", { answer: "ok", proposedEdit: null });
    close!();
    await settle();
    const mark = reads.length;
    renderPage();
    await settle();
    const after = reads.slice(mark).filter((u) => u.includes("who=1"));
    expect(after.map((u) => new URL(u, "http://x").searchParams.get("userId"))).toEqual(["u7"]);
    await selectText("Check the berth list.");
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    expect({ userId: posts.at(-1)!.userId, discussionId: posts.at(-1)!.discussionId }).toEqual({ userId: "u7", discussionId: "t-u7" });
    push!("turn", { turnId: "h-2", seq: 2, discussionId: "t-u7", userId: "u7" });
    push!("done", { answer: "ok", proposedEdit: null });
    close!();
    await settle();
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

// Discuss v3 P1 fix round 1 batch 2: a refused light read never sticks in a
// card head or the tooltip; a `no-user` refusal's users reach the who box and
// a pending read never says «Not choosable»; the who box follows the bar and
// Escape closes it while the bar is hidden.
const WHO_P1 = { bot: "b-f", origin: "owner", connector: "copilot-sdk", model: "claude-sonnet-5.5" };

/** The page renders with the bar's who line (`discussWho`). */
function renderWhoPage(): void {
  document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-article"><h2>Brief</h2>${NIGHT}<br><br>${EDIT_OLD}<h2>Oppfølging</h2><ul><li>Check the berth list.</li></ul></div>`;
  setDiscussAgentEnabled(true);
  setSelectionMenuPage({ mentions: true, keyKinds: [{ name: "case", pattern: "MEL-\\d+" }], discussWho: WHO_P1 });
}

/** A fetch that never reached the server: `getThread` reads it as status 0. */
const unanswered = () => Promise.reject(new TypeError("Failed to fetch")) as unknown as Response;
const escape = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
const lastTurnCard = () => Array.from(document.querySelectorAll('#articleWrap .wiki-sel-card[data-sel-card="explain"][data-sel-turn]')).at(-1)!;
async function finishWhoTurn(id: string, userId: string): Promise<void> {
  push!("turn", { turnId: id, seq: 1, discussionId: `t-${id}`, userId });
  push!("done", { answer: "ok", proposedEdit: null });
  close!();
  await settle();
}
async function openWho(): Promise<HTMLElement> {
  document.getElementById("wikiExplainBtn")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  (document.querySelector("#wikiSelTip [data-selwho-open]") as HTMLButtonElement).click();
  await settle();
  return document.getElementById("wikiSelWho")!;
}
function resetWho(): void {
  escape();
  discussWiki = "w";
  threadRead = null;
  localStorage.clear();
}

/** The selection's line on screen at `top` (happy-dom lays nothing out), and the bar's box where `placeBar` put it. */
function layOut(getTop: () => number): () => void {
  const proto = (globalThis as unknown as { Range: { prototype: { getClientRects: () => unknown } } }).Range.prototype;
  const realRects = proto.getClientRects;
  proto.getClientRects = () => [{ left: 40, right: 240, top: getTop(), bottom: getTop() + 20, width: 200, height: 20 }];
  return () => void (proto.getClientRects = realRects);
}
function barBoxFromStyle(): void {
  const bar = barEl();
  (bar as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => {
    const top = parseFloat(bar.style.top) || 0;
    const left = parseFloat(bar.style.left) || 0;
    return { left, top, bottom: top + 36, right: left + 320, width: 320, height: 36 };
  };
}
const scrollArticle = async () => {
  document.getElementById("articleWrap")!.dispatchEvent(new Event("scroll"));
  await settle();
};

// ── Fix round 1 batch 3 ─────────────────────────────────────────────────

/** Select `text` as the keyboard does: no mouse event, so no bar. */
function selectByKeys(text: string): void {
  const walker = document.createTreeWalker(document.querySelector(".wiki-article")!, 4);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    const i = (t.textContent ?? "").indexOf(text);
    if (i === -1) continue;
    window.getSelection()!.setBaseAndExtent(t, i, t, i + text.length);
    return;
  }
  throw new Error(text);
}

// ── Fix round 2 batch 3: mutants that survived earlier rounds ───────────

/** A right-click on the selection's laid-out line (`layOut` puts it at 40–240 × top–top+20),
 *  after the window in which a `contextmenu` is taken as a keyboard gesture's
 *  echo (`KEY_MENU_MS`, 500 ms after an earlier test's ⇧F10) has passed. */
async function rightClick(wait = true): Promise<MouseEvent> {
  if (wait) await keyWindowPassed();
  const top = 100;
  const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: top + 10 });
  document.querySelector(".wiki-article")!.dispatchEvent(ev);
  return ev;
}
/** A touch press: the input a selection that settles counts as a long-press's. */
const keyWindowPassed = () => new Promise((r) => setTimeout(r, 520));
const touchDown = () => document.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true }));
/** A mouse press: back to mouse input, so no later selection settles as touch. */
const mouseDown = () => document.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "mouse", bubbles: true }));
const settleTouch = () => new Promise((r) => setTimeout(r, TOUCH_SETTLE_MS + 80));
const menuEl = () => document.getElementById("wikiSelMenu");
const shownNow = (el: HTMLElement | null) => !!el && el.style.display !== "none";

test("fix round 2 batch 3: a touch selection the long-press's menu opened for stays in the menu when it settles: no bar over it", async () => {
  discussWiki = "w-b3-touchmenu";
  threadRead = (url: string) => json({ ...whoBody("u1", { bot: "b-f" }), ...(url.includes("who=1") ? {} : fullExtra) });
  const restore = layOut(() => 100);
  try {
    renderWhoPage();
    await settle();
    await keyWindowPassed();
    touchDown();
    selectByKeys(NIGHT);
    // The long-press's menu, before the selection settles.
    expect((await rightClick(false)).defaultPrevented).toBe(true);
    expect(shownNow(menuEl())).toBe(true);
    await settleTouch();
    expect(shownNow(menuEl())).toBe(true);
    expect(shownNow(document.getElementById("wikiSelBar"))).toBe(false);
  } finally {
    mouseDown();
    restore();
    escape();
    window.getSelection()!.removeAllRanges();
    resetWho();
  }
});

test("fix round 2 batch 3: a touch selection that collapsed unseen before it settled is forgotten: the same selection made again shows the bar", async () => {
  discussWiki = "w-b3-collapse";
  threadRead = (url: string) => json({ ...whoBody("u1", { bot: "b-f" }), ...(url.includes("who=1") ? {} : fullExtra) });
  try {
    renderWhoPage();
    await settle();
    touchDown();
    selectByKeys(NIGHT);
    await settleTouch();
    expect(shownNow(barEl())).toBe(true);
    escape();
    expect(shownNow(barEl())).toBe(false);
    // Escape's keydown made the input a key's: touch again. Another selection,
    // then collapsed in place: no `selectionchange` reports the collapse, so
    // only the settle that follows can forget the first one.
    touchDown();
    selectByKeys(EDIT_OLD);
    window.getSelection()!.getRangeAt(0).collapse(true);
    expect(window.getSelection()!.isCollapsed).toBe(true);
    await settleTouch();
    selectByKeys(NIGHT);
    await settleTouch();
    expect(shownNow(barEl())).toBe(true);
  } finally {
    mouseDown();
    escape();
    window.getSelection()!.removeAllRanges();
    resetWho();
  }
});

// ── Discuss v3 P2 fix round 1 batch 2 (C, D, F) ──

/** A fresh page's Explain card with its first turn and one follow-up answered (ids `<p>-1`, `<p>-2`). */
async function cardWithFollowUp(p: string): Promise<HTMLElement> {
  renderPage();
  await settle();
  await selectText(NIGHT);
  act(document.getElementById("wikiExplainBtn")!);
  await settle();
  const card = document.querySelector<HTMLElement>("#articleWrap .wiki-sel-card[data-sel-turn]")!;
  push!("turn", { turnId: `${p}-1`, seq: 1, discussionId: `thread-${p}` });
  push!("done", { answer: "First.", proposedEdit: null });
  close!();
  await settle();
  sendCardFollowUp(card, "And then?");
  await settle();
  push!("turn", { turnId: `${p}-2`, seq: 2, discussionId: `thread-${p}`, originTurnId: `${p}-1` });
  push!("done", { answer: "Second.", proposedEdit: null });
  close!();
  await settle();
  return card;
}

function sendCardFollowUp(card: HTMLElement, q: string): void {
  card.querySelector<HTMLInputElement>("[data-sel-followup-input]")!.value = q;
  card.querySelector("form.wiki-sel-follow")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

test("fix round 1 batch 2 F: after a card's 409 closed the discussion holds only the re-read thread's turns, and the card still says why it closed", async () => {
  discussWiki = "w-b2-f";
  let reread = false;
  const fresh = { id: "f-new", discussionId: "thread-f-new", seq: 1, selection: null, question: "Fresh?", answer: "Fresh answer.", endState: "done", error: null, toolCalls: [], proposedEdit: null, editAppliedAt: null, createdAt: 5 };
  threadRead = (url: string) =>
    reread && !url.includes("who=1")
      ? json({ userId: "u1", bot: "b", thread: { id: "thread-f-new", name: "wiki: f", createdAt: 5 }, messages: [{ id: "m-f1", role: "user", content: "Fresh?", createdAt: 5, turn: fresh }, { id: "m-f2", role: "assistant", content: "Fresh answer.", createdAt: 6, turn: null }], closed: [], closedTotal: 0, oneShot: [] })
      : json({ userId: "u1", bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  try {
    const card = await cardWithFollowUp("f");
    reread = true;
    postAnswer = () => json({ error: "that discussion was closed (Start over); ask without it to start a new one", reason: "closed" }, 409);
    sendCardFollowUp(card, "Still there?");
    await settle();
    expect(discussionHere()!.turns.map((t) => t.question)).toEqual(["Fresh?"]);
    expect(card.hasAttribute("data-sel-closed")).toBe(true);
    expect(card.querySelector(".wiki-sel-card-body")!.textContent).toContain("started over elsewhere");
  } finally {
    postAnswer = null;
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

// ── Discuss v3 P2 fix round 1 batch 3 (E): the card's box against other running work ──

/** The card's follow-up box: its input, Send and the line under it. */
function cardBox(card: Element): { input: HTMLInputElement; send: HTMLButtonElement; msg: HTMLElement } {
  return {
    input: card.querySelector<HTMLInputElement>("[data-sel-followup-input]")!,
    send: card.querySelector<HTMLButtonElement>("[data-sel-followup-send]")!,
    msg: card.querySelector<HTMLElement>(".wiki-sel-follow-msg")!,
  };
}

test("P3: «✎ Put this in the page» with an empty box is an Edit turn asking to work the answer in; a later turn overtakes that edit: the card shows its text, the line and «Ask again», which asks the same question as an Edit turn", async () => {
  discussWiki = "w-p3-put";
  try {
    const card = await followCardWithEdit("turn-p1", 1);
    const box = card.querySelector<HTMLInputElement>("[data-sel-followup-input]")!;
    box.value = "";
    card.querySelector<HTMLButtonElement>("[data-sel-put]")!.click();
    await settle();
    expect(posts.at(-1)).toMatchObject({ mode: "edit", question: PUT_QUESTION, originTurnId: "turn-p1", sentFrom: "card" });
    push!("turn", { turnId: "turn-p2", seq: 2, discussionId: "thread-1" });
    push!("done", { answer: "Not now.", proposedEdit: null });
    close!();
    await settle();
    const first = card.querySelector(".wiki-sel-turn")!;
    const overtaken = first.querySelector('[data-edit-state="overtaken"]');
    expect(overtaken?.querySelector("ins")?.textContent).toBe(EDIT_NEW);
    expect(overtaken?.textContent).toContain("A newer turn of this discussion ran since");
    expect(card.querySelector("[data-discuss-apply]")).toBeNull();
    expect(rowed).toEqual([]);
    overtaken!.querySelector<HTMLButtonElement>("[data-sel-ask-again]")!.click();
    await settle();
    expect(posts.at(-1)).toMatchObject({ mode: "edit", question: FOLLOW_QUESTION, originTurnId: "turn-p1" });
    expect(card.getAttribute("data-sel-turns")?.split(" ").length).toBe(3);
    await endTurn();
  } finally {
    discussWiki = "w";
  }
});

/** «Change the wording» on a fresh card, then the box edited by `edit` (an
 *  `input` event as typing gives) and submitted: the POST and the Send label. */
async function rewordThenEdit(wiki: string, edit: (input: HTMLInputElement) => void): Promise<{ post: Record<string, unknown> | undefined; label: string; marked: boolean }> {
  discussWiki = wiki;
  threadRead = () => json({ userId: "u1", bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  try {
    const card = await followCardWithEdit(`${wiki}-1`, 1);
    (card.querySelector("[data-discuss-reword]") as HTMLButtonElement).click();
    const box = cardBox(card);
    expect(box.send.textContent).toBe("Send as edit");
    edit(box.input);
    box.input.dispatchEvent(new Event("input", { bubbles: true }));
    const label = box.send.textContent ?? "";
    const marked = card.querySelector("form.wiki-sel-follow")!.hasAttribute("data-sel-edit-next");
    const before = posts.length;
    card.querySelector("form.wiki-sel-follow")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    const post = posts.length > before ? posts.at(-1) : undefined;
    push!("turn", { turnId: `${wiki}-2`, seq: 2, discussionId: `thread-${wiki}` });
    await endTurn();
    return { post, label, marked };
  } finally {
    discussWiki = "w";
    threadRead = null;
  }
}

/** The two turn ids of the test below: uuids, as the apply route takes them. */
const D1 = "5d0c3a1e-6b2f-4c8a-9e71-0a1b2c3d4e01";
const D2 = "5d0c3a1e-6b2f-4c8a-9e71-0a1b2c3d4e02";
/** The real apply route (`registerWikiDiscussApplyRoute`) over a wiki with the
 *  agent and the discussion's turns held in memory: what a check is answered
 *  with, not a hand-written body. */
function realApplyRoute(wiki: string, turns: { id: string; seq: number; editAppliedAt: number | null }[]): Hono {
  const root = testTempDirSync(path.join(tmpdir(), "muninn-sel-menu-apply-"));
  writeFileSync(path.join(root, WIKI_AGENT_RULES_FILE), "# Rules\n\nPropose one edit.\n");
  const rows = turns.map((t) => ({ ...t, discussionId: "thread-d", wiki, relPath: REL, endState: "done", proposedEdit: { edits: [{ old: EDIT_OLD, new: EDIT_NEW }], dropped: [], overLimit: false } }) as unknown as DiscussTurn);
  const app = new Hono();
  const refuse = () => {
    throw new Error("the check writes nothing");
  };
  registerWikiDiscussApplyRoute(app, {} as Config, { readonlyRefusal: () => null, egressRefusal: () => null }, () => ({
    registry: () => [{ name: wiki, root, source: "extra" }],
    isReadonlyRoot: () => false,
    bots: () => [],
    turns: { get: async (id) => rows.find((r) => r.id === id) ?? null, list: async () => rows, markApplied: refuse, releaseClaim: refuse },
    commit: refuse,
    now: Date.now,
  }));
  return app;
}

test("fix round 1 batch 2 D: a newer turn merged into the discussion while the card's Apply runs, then its answer is lost: the card keeps its controls and its box stays held off until «Check again» settles it", async () => {
  discussWiki = "w-r1b2-d";
  const empty = { userId: "u1", bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] };
  threadRead = () => json(empty);
  const realConfirm = g.confirm;
  g.confirm = () => true;
  // A turn run elsewhere (/chat, another tab): the read lists it after the card's.
  const row = (id: string, seq: number, question: string, proposedEdit: unknown) => ({
    id: `m-${id}`, role: "user", content: question, createdAt: seq,
    turn: { id, discussionId: "thread-d", seq, selection: null, question, answer: "A.", endState: "done", error: null, toolCalls: [], proposedEdit, editAppliedAt: null, createdAt: seq },
  });
  const newer = () => {
    // A read that lands with the /chat turn D2 after D1 (the tab's Delete of
    // an earlier discussion read the thread again; nothing in the reader does
    // while it holds the thread since P6, so the merge a read does stands in).
    mergeThreadTurns(discussionHere()!, "thread-d", turnsFromThread([row(D1, 1, "Q", { edits: [{ old: EDIT_OLD, new: EDIT_NEW }], dropped: [], overLimit: false }), row(D2, 2, "Elsewhere?", null)] as never), "full");
    setDiscussAgentEnabled(true); // a paint
  };
  try {
    const card = await followCardWithEdit(D1, 1);
    const box = cardBox(card);
    checkAnswers.push(gateway);
    await applyHeld(card, gateway, async () => {
      newer();
      await settle();
      expect(discussionHere()!.turns.some((t) => t.key === `s:${D2}`)).toBe(true);
      // Still running: «Applying…», no «Ask again», the box held off.
      expect(card.querySelector("[data-discuss-apply]")?.textContent).toBe("Applying…");
      expect(card.querySelector("[data-sel-ask-again]")).toBeNull();
      expect(box.send.disabled).toBe(true);
      expect(box.msg.textContent).toContain("an Apply still running");
    });
    // Lost: «Check again» and «Discard» stay, no «Ask again», the box held off with the reason.
    expect(card.querySelector("[data-discuss-repreview]")?.textContent).toBe("Check again");
    expect(card.querySelector("[data-discuss-discard]")).toBeTruthy();
    expect(card.querySelector("[data-sel-ask-again]")).toBeNull();
    expect(box.send.disabled).toBe(true);
    expect(card.querySelector<HTMLButtonElement>("[data-sel-put]")!.disabled).toBe(true);
    expect(box.msg.textContent).toContain("Apply's answer was lost");
    // «Check again» works on the overtaken turn: the lost Apply wrote, and the
    // route itself (fix round 2, 2) answers the check on that overtaken turn.
    const before = reloads;
    checkAnswers.push(() => realApplyRoute(discussWiki, [{ id: D1, seq: 1, editAppliedAt: Date.now() }, { id: D2, seq: 2, editAppliedAt: null }]).request(WIKI_DISCUSS_APPLY_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ turnId: D1, preview: true }) }));
    card.querySelector<HTMLButtonElement>("[data-discuss-repreview]")!.click();
    await settle();
    expect(checkAnswers.length).toBe(0);
    // Not settled as overtaken (the route's `superseded`): no «Ask again», no «no longer offered».
    expect(card.querySelector(".wiki-discuss-edit")?.textContent ?? "").not.toContain("no longer offered");
    expect(card.querySelector("[data-sel-ask-again]")).toBeNull();
    // Written: the page rendered again, the card back at the new text with the written outcome, Send open again.
    expect(reloads).toBe(before + 1);
    expectAppliedCardAtNewText(card, LOST_APPLY_APPLIED);
    expect(cardBox(card).send.disabled).toBe(false);
  } finally {
    checkAnswers.length = 0;
    g.confirm = realConfirm;
    discussWiki = "w";
    threadRead = null;
  }
});

// ── Discuss v3 P6: the page card, «Ask here» in a card, «Change the wording» with no card ──

/** The page with its head (the title block the page card goes under). */
function renderPageWithHead(): void {
  renderPage();
  document.getElementById("articleWrap")!.insertAdjacentHTML("afterbegin", `<div class="wiki-article-head"><h1>Ferry</h1></div>`);
}
const pageCard = () => document.querySelector<HTMLElement>("#articleWrap .wiki-sel-card[data-sel-page]");

// ── PR 920 fix round 1 batch 1: the page card's preview (F1) and head (F3) ──

/** A read whose live thread's current turn is a whole-page edit not yet applied. */
function editThreadBody(id: string, threadId: string, who: { userId: string; userName: string }, users: { id: string; name: string }[] = []) {
  const turn = { id, discussionId: threadId, seq: 1, selection: null, question: "Fix the page?", answer: "Here.", endState: "done", error: null, toolCalls: [], proposedEdit: { before: EDIT_OLD, after: EDIT_NEW }, editAppliedAt: null, createdAt: 1 };
  return { ...who, userPostable: true, userChoosable: users.length > 0, users, bot: "b-f1", thread: { id: threadId, name: "x", createdAt: 1 }, messages: [{ id: `m-${id}`, role: "user", content: turn.question, createdAt: 1, turn }, { id: `a-${id}`, role: "assistant", content: turn.answer, createdAt: 2, turn: null }], closed: [], closedTotal: 0, oneShot: [] };
}
/** Every edit preview POSTed, by turn id, while `fn` runs. */
async function withPreviews(fn: (previews: string[]) => Promise<void>): Promise<void> {
  const inner = globalThis.fetch;
  const previews: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/wiki/discuss/apply") {
      const b = JSON.parse(String(init?.body)) as { preview?: boolean; turnId?: string };
      if (b.preview === true) previews.push(String(b.turnId));
    }
    return inner(input, init);
  }) as typeof fetch;
  try {
    await fn(previews);
  } finally {
    globalThis.fetch = inner;
  }
}

// ── PR 920 fix round 1 batch 2: the card's box keeps a refused question (G2), and says why a typed one waits (G3) ──

const submitBox = (card: Element) => card.querySelector("form.wiki-sel-follow")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
const typeInBox = (input: HTMLInputElement, text: string) => {
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const whoNoThread = () => json({ userId: "u1", userName: "Kari", userPostable: true, userChoosable: false, users: [], bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });

test("PR 920 fix round 1 G2: a page-card question refused (409 busy), failed (no answer) or a 5xx stays in the box; an accepted one stays until the server's `turn` frame, then the box is cleared", async () => {
  discussWiki = "w-g2-page";
  threadRead = whoNoThread;
  const answers: [string, () => Response][] = [
    ["busy", () => json({ error: "the discussion is busy", reason: "busy" }, 409)],
    ["no answer", () => {
      throw new TypeError("fetch failed");
    }],
    ["5xx", () => json({ error: "boom" }, 502)],
  ];
  try {
    renderPageWithHead();
    await settle();
    const card = openPageCard({ focus: true })!;
    await settle();
    const box = cardBox(card);
    for (const [name, answer] of answers) {
      postAnswer = answer;
      const n = posts.length;
      box.input.value = `About the whole page (${name})?`;
      submitBox(card);
      await settle();
      expect(posts.length).toBe(n + 1);
      expect(box.input.value).toBe(`About the whole page (${name})?`);
    }
    postAnswer = null;
    box.input.value = "Accepted?";
    submitBox(card);
    await settle();
    expect(posts.at(-1)).toMatchObject({ question: "Accepted?" });
    // The POST is answered with a stream, but no `turn` frame yet: still in
    // the box, and no reason under it (the sent question is no draft).
    expect(box.input.value).toBe("Accepted?");
    expect(box.send.disabled).toBe(true);
    expect(box.msg.textContent).toBe("");
    push!("turn", { turnId: "g2-t1", seq: 1, discussionId: "th-g2" });
    await settle();
    expect(box.input.value).toBe("");
    await endTurn();
  } finally {
    postAnswer = null;
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("PR 920 fix round 1 G2: a passage card's follow-up refused 409 busy stays in its box (one send path for both cards)", async () => {
  discussWiki = "w-g2-pass";
  threadRead = whoNoThread;
  try {
    const card = await cardWithFollowUp("g2p");
    postAnswer = () => json({ error: "the discussion is busy", reason: "busy" }, 409);
    sendCardFollowUp(card, "Busy now?");
    await settle();
    expect(cardBox(card).input.value).toBe("Busy now?");
  } finally {
    postAnswer = null;
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("PR 920 fix round 1 G2: a «Change the wording» draft refused 409 busy keeps its text and its Edit mark; accepted, both go on the `turn` frame", async () => {
  discussWiki = "w-g2-reword";
  threadRead = whoNoThread;
  try {
    const card = await followCardWithEdit("g2-rw", 1);
    (card.querySelector("[data-discuss-reword]") as HTMLButtonElement).click();
    const box = cardBox(card);
    box.input.value += "shorter";
    const draft = box.input.value;
    postAnswer = () => json({ error: "the discussion is busy", reason: "busy" }, 409);
    submitBox(card);
    await settle();
    expect(posts.at(-1)).toMatchObject({ mode: "edit", question: draft });
    expect(box.input.value).toBe(draft);
    expect(card.querySelector("form.wiki-sel-follow")!.hasAttribute("data-sel-edit-next")).toBe(true);
    expect(box.send.textContent).toBe("Send as edit");
    postAnswer = null;
    submitBox(card);
    await settle();
    expect(posts.at(-1)).toMatchObject({ mode: "edit", question: draft });
    expect(box.input.value).toBe(draft);
    push!("turn", { turnId: "g2-rw-2", seq: 2, discussionId: "thread-1" });
    await settle();
    expect(box.input.value).toBe("");
    expect(card.querySelector("form.wiki-sel-follow")!.hasAttribute("data-sel-edit-next")).toBe(false);
    expect(box.send.textContent).toBe("Send");
    await endTurn();
  } finally {
    postAnswer = null;
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});
