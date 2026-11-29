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
let explainAnswer: (() => Response) | null = null;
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

test("«Add to Oppfølging» is an Edit turn for itself only", async () => {
  renderPage();
  await selectText("The morning route adds a stop.");
  press(barEl().querySelector('[data-selact="follow"]')!);
  await settle();
  expect(posts.at(-1)).toMatchObject({ mode: "edit", selection: "The morning route adds a stop.", discussionId: "thread-1" });
  push!("turn", { turnId: "turn-2", seq: 3, discussionId: "thread-1" });
  push!("done", { answer: "Proposed.", proposedEdit: null });
  close!();
  await settle();
  // The Explain card's two turns (its follow-up included), then this one.
  expect(discussionHere()!.turns.filter((t) => t.turnId).length).toBe(3);
  // The new card replaced the first.
  expect(document.querySelectorAll("#articleWrap .wiki-sel-card").length).toBe(1);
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

test("Enter on a link, a summary or another control is that control's: no turn, nothing prevented", async () => {
  renderPage();
  document.querySelector(".wiki-article")!.insertAdjacentHTML(
    "beforeend",
    `<p>See <a id="inLink" href="#x">the link</a>.</p><details><summary id="inSummary">More</summary>Folded.</details><span id="inTab" tabindex="0" role="slider">widget</span><span id="inKeys" tabindex="0" onkeydown="">keys</span><span id="inRole" role="button">act</span>`,
  );
  // Outside the article: the breadcrumb's «⌂» link.
  document.body.insertAdjacentHTML("afterbegin", `<div id="wikiBreadcrumb"><a id="crumbHome" href="/wiki">⌂</a></div>`);
  const before = posts.length;
  await selectText(NIGHT);
  for (const id of ["crumbHome", "inLink", "inSummary", "inTab", "inKeys", "inRole"]) {
    expect(barEl().style.display).toBe("flex");
    const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    document.getElementById(id)!.dispatchEvent(ev);
    await settle();
    expect([id, ev.defaultPrevented]).toEqual([id, false]);
    expect([id, posts.length]).toEqual([id, before]);
  }
  // On the article's own text Enter is the bar's: the instrument fires.
  const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  document.querySelector(".wiki-article")!.dispatchEvent(ev);
  await settle();
  expect(ev.defaultPrevented).toBe(true);
  expect(posts.length).toBe(before + 1);
  push!("turn", { turnId: "turn-4", seq: 4, discussionId: "thread-1" });
  push!("done", { answer: "ok", proposedEdit: null });
  close!();
  await settle();
  document.getElementById("wikiBreadcrumb")!.remove();
});

test("the read slice leaves only Copy: no bar, the browser's own right-click menu, Enter not taken", async () => {
  // happy-dom lays nothing out: the selection gets one rect at the page's corner.
  const proto = (globalThis as unknown as { Range: { prototype: { getClientRects: () => unknown } } }).Range.prototype;
  const realRects = proto.getClientRects;
  proto.getClientRects = () => [{ left: 0, right: 200, top: 0, bottom: 20, width: 200, height: 20 }];
  const rightClick = () => {
    const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
    document.querySelector(".wiki-article")!.dispatchEvent(ev);
    return ev.defaultPrevented;
  };
  const menuEl = () => document.getElementById("wikiSelMenu");
  try {
    renderPage();
    // As the pod's payload has it: no mentions route.
    setSelectionMenuPage({ mentions: false });
    // The full instance: the bar, and our menu on a right-click.
    await selectText(NIGHT);
    expect(barEl().style.display).toBe("flex");
    expect(rightClick()).toBe(true);
    expect(menuEl()!.style.display).toBe("block");
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    document.body.classList.add("wiki-read-slice");
    const before = posts.length;
    await selectText(NIGHT);
    expect(barEl().style.display).toBe("none");
    expect(rightClick()).toBe(false);
    expect(menuEl()!.style.display).toBe("none");
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    document.body.dispatchEvent(enter);
    await settle();
    expect(enter.defaultPrevented).toBe(false);
    expect(posts.length).toBe(before);
  } finally {
    document.body.classList.remove("wiki-read-slice");
    proto.getClientRects = realRects;
  }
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

// Discuss v3 P3: the edit's controls stay on the card. «Change the wording»
// fills the card's own box and marks it for an Edit turn; an Apply that wrote
// renders the page and the card comes back at the edit's new text, focused on
// its outcome; no outcome leaves a card that shows the turn.
test("P3: «Change the wording» on an inline card fills and focuses the card's own box, marked to send an Edit turn", async () => {
  const card = await followCardWithEdit("turn-5", 5);
  (card.querySelector("[data-discuss-reword]") as HTMLButtonElement).click();
  expect(rowed).toEqual([]);
  const input = card.querySelector<HTMLInputElement>("[data-sel-followup-input]")!;
  expect(input.value).toBe("Propose another wording for that edit, for the same passage: ");
  expect(document.activeElement === input).toBe(true);
  const send = card.querySelector<HTMLButtonElement>("[data-sel-followup-send]")!;
  expect(send.textContent).toBe("Send as edit");
  input.value += "shorter";
  card.querySelector("form.wiki-sel-follow")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await settle();
  expect(posts.at(-1)).toMatchObject({ mode: "edit", originTurnId: "turn-5", question: "Propose another wording for that edit, for the same passage: shorter" });
  // The file's turns share one thread and the next test's is seq 6: this one sits between.
  push!("turn", { turnId: "turn-5b", seq: 5.5, discussionId: "thread-1" });
  await settle();
  // Taken by the server (its `turn` frame, PR 920 fix round 1 G2): the mark
  // goes with the text, and the next box send is Explore again.
  expect(input.value).toBe("");
  expect(send.textContent).toBe("Send");
  expect(card.querySelector("form.wiki-sel-follow")!.hasAttribute("data-sel-edit-next")).toBe(false);
  push!("done", { answer: "Reworded.", proposedEdit: null });
  close!();
  await settle();
});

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

test("P3: Apply on an inline card whose commit failed: that outcome on the card at the new text", async () => {
  const card = await followCardWithEdit("turn-7", 7);
  applyAnswer = () => json({ ok: true, committed: false, uncommitted: true });
  try {
    (card.querySelector("[data-discuss-apply]") as HTMLButtonElement).click();
    await settle();
  } finally {
    applyAnswer = () => json({ ok: true, committed: true });
  }
  expectAppliedCardAtNewText(card, "Applied to the page, but the commit failed: the page now has changes no commit holds.");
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

test("«Where else» with a PR row the route is still refreshing is not kept: the next ask asks again", async () => {
  renderPage();
  mentionsAsked.length = 0;
  mentionsStale = true;
  try {
    const card = await whereElse();
    expect(card.querySelector(".wiki-sel-pr-state")!.textContent).toBe("not known yet");
    await whereElse();
  } finally {
    mentionsStale = false;
  }
  expect(mentionsAsked).toEqual(["MEL-12", "MEL-12"]);
  // Refreshed: its answer is reused, «History» on the key included.
  const card = await whereElse();
  expect(card.querySelector(".wiki-sel-pr-state")!.textContent).toBe("merged");
  await selectText("MEL-12");
  act(barEl().querySelector('[data-selact="history"]')!);
  await settle();
  expect(document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="history"]')).toBeTruthy();
  expect(mentionsAsked).toEqual(["MEL-12", "MEL-12", "MEL-12"]);
});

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

test("«Where else» after an Apply renders the page again asks the route again", async () => {
  renderPage();
  mentionsAsked.length = 0;
  await whereElse();
  const card = await followCardWithEdit("turn-10", 10);
  const before = reloads;
  (card.querySelector("[data-discuss-apply]") as HTMLButtonElement).click();
  await settle();
  expect(reloads).toBe(before + 1);
  setDiscussAgentEnabled(true);
  await whereElse();
  expect(mentionsAsked).toEqual(["MEL-12", "MEL-12"]);
  // A plain render (navigation, an in-place reload) drops it too.
  renderPage();
  await whereElse();
  expect(mentionsAsked).toEqual(["MEL-12", "MEL-12", "MEL-12"]);
});

/** A gate a mentions request waits on, and its release. */
function hold(): () => void {
  let release!: () => void;
  mentionsGate = new Promise((r) => (release = r));
  return release;
}

test("an ask while the key's answer is in flight shares it: «Where else» then «History», one request", async () => {
  renderPage();
  mentionsAsked.length = 0;
  const release = hold();
  try {
    await selectText("MEL-12");
    act(barEl().querySelector('[data-selact="where"]')!);
    await settle();
    await selectText("MEL-12");
    act(barEl().querySelector('[data-selact="history"]')!);
    await settle();
    expect(mentionsAsked).toEqual(["MEL-12"]);
  } finally {
    mentionsGate = null;
    release();
  }
  await settle();
  expect(document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="history"] .wiki-sel-empty')?.textContent).toContain("No commit or log.md entry");
});

test("a failed answer from before a render does not drop the newer ask in flight", async () => {
  renderPage();
  mentionsAsked.length = 0;
  const releaseOld = hold();
  mentionsFailNext = true;
  await whereElseStart();
  // The page renders again while the old ask waits; a new ask goes out.
  renderPage();
  const releaseNew = hold();
  await whereElseStart();
  releaseOld();
  await settle();
  // The old one failed: the new one, still in flight, is shared by the next ask.
  await whereElseStart();
  mentionsGate = null;
  releaseNew();
  await settle();
  expect(mentionsAsked).toEqual(["MEL-12", "MEL-12"]);
  expect(document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="where"] [data-sel-file]')).toBeTruthy();
});

/** «Where else» on `MEL-12`, without waiting for its answer. */
async function whereElseStart(): Promise<void> {
  await selectText("MEL-12");
  act(barEl().querySelector('[data-selact="where"]')!);
  await flush();
}

test("Explain while the first inline Explain streams: the classic stream in its own card, no refusal; «Add to Oppfølging» is still refused", async () => {
  renderPage();
  explainAsked.length = 0;
  const before = posts.length;
  await selectText(NIGHT);
  act(document.getElementById("wikiExplainBtn")!);
  await settle();
  expect(posts.length).toBe(before + 1);
  push!("turn", { turnId: "turn-11", seq: 11, discussionId: "thread-1" });
  await settle();
  // The second selection, its Explain pressed while turn 11 streams.
  await selectText(EDIT_OLD);
  act(document.getElementById("wikiExplainBtn")!);
  await settle();
  expect(explainAsked.map((u) => u.searchParams.get("sel"))).toEqual([EDIT_OLD]);
  expect(posts.length).toBe(before + 1);
  // In a card under its paragraph, not in place of the page.
  const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"]')!;
  expect(card.hasAttribute("data-sel-turn")).toBe(false);
  expect(card.querySelector(".wiki-sel-card-sub")!.textContent).toContain("busy");
  expect(card.querySelector(".wiki-sel-card-body")!.textContent).toContain(`CLASSIC for ${EDIT_OLD}`);
  expect(card.querySelector(".wiki-discuss-error")).toBeNull();
  expect(card.previousSibling?.textContent).toBe(EDIT_OLD);
  // An Edit turn has no classic path: it says the discussion is busy.
  await selectText(EDIT_OLD);
  act(barEl().querySelector('[data-selact="follow"]')!);
  await settle();
  expect(document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="follow"] .wiki-discuss-error')?.textContent).toContain("still running");
  expect(explainAsked.length).toBe(1);
  push!("done", { answer: "ok", proposedEdit: null });
  close!();
  await settle();
});

test("Explain on a selection in the article head (no passage of the page): the classic stream in a card under the head", async () => {
  renderPage();
  explainAsked.length = 0;
  const before = posts.length;
  document.querySelector(".wiki-article")!.insertAdjacentHTML("beforebegin", `<div class="wiki-article-head"><h1>The ferry plan head</h1></div>`);
  await selectText("The ferry plan head", ".wiki-article-head");
  expect(barEl().style.display).toBe("flex");
  act(document.getElementById("wikiExplainBtn")!);
  await settle();
  expect(explainAsked.map((u) => u.searchParams.get("sel"))).toEqual(["The ferry plan head"]);
  expect(posts.length).toBe(before);
  const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"]')!;
  expect(card.querySelector(".wiki-sel-card-sub")!.textContent).toContain("outside the page's text");
  expect(card.querySelector(".wiki-sel-card-body")!.textContent).toContain("CLASSIC for The ferry plan head");
  // Right under the head, before the article.
  expect(card.previousElementSibling?.className).toBe("wiki-article-head");
  expect(card.nextElementSibling?.className).toBe("wiki-article");
});

test("the classic card's stream: a delta paints at once, an app_error shows its message, an end with no answer says so, a replaced card aborts", async () => {
  renderPage();
  document.querySelector(".wiki-article")!.insertAdjacentHTML("beforebegin", `<div class="wiki-article-head"><h1>The ferry plan head</h1></div>`);
  const explainHead = async () => {
    await selectText("The ferry plan head", ".wiki-article-head");
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
  };
  const body = () => document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"] .wiki-sel-card-body')!;
  explainManual = true;
  try {
    await explainHead();
    explainCtl!.push("delta", { text: "PARTIAL so far" });
    await settle();
    expect(body().textContent).toContain("PARTIAL so far");
    // Another card replaces it: its next frame aborts the request.
    const first = explainCtl!;
    await whereElse();
    expect(first.signal?.aborted).toBe(false);
    first.push("delta", { text: " more" });
    await settle();
    expect(first.signal?.aborted).toBe(true);

    await explainHead();
    explainCtl!.push("app_error", { message: "The research bot is down." });
    await settle();
    expect(body().querySelector(".wiki-discuss-error")?.textContent).toBe("The research bot is down.");
    explainCtl!.close();

    await explainHead();
    explainCtl!.push("delta", { text: "half" });
    explainCtl!.close();
    await settle();
    expect(body().querySelector(".wiki-discuss-error")?.textContent).toBe("The explanation ended before its answer.");
  } finally {
    explainManual = false;
  }
});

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

test("a render of the same page while an inline Explain streams: the same card is back under its paragraph, still painting its turn", async () => {
  try {
    const card = await explainNight("turn-20", 20);
    const key = card.getAttribute("data-sel-turn");
    // An Ask answer takes the pane (no page render): the card is out, and a
    // frame lands meanwhile, which no repaint of a card on the page can reach.
    document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-ask-view">An answer.</div>`;
    push!("delta", { text: " DURING" });
    await settle();
    // The page renders again (an in-place reload).
    renderPage();
    await settle();
    // The same element (a mismatch is compared by identity, not printed).
    expect(document.querySelector(`#articleWrap .wiki-sel-card[data-sel-turn="${key}"]`) === card).toBe(true);
    expect(card.previousSibling?.nodeName).toBe("BR");
    expect(card.nextSibling?.textContent).toBe(EDIT_OLD);
    expect(card.querySelector(".wiki-sel-card-moved")).toBeNull();
    // Painted when it came back, not only on the next frame.
    expect(card.querySelector(".wiki-discuss-answer")?.textContent).toContain("BEFORE the render DURING");
    push!("delta", { text: " AFTER it" });
    await settle();
    expect(card.querySelector(".wiki-discuss-answer")?.textContent).toContain("BEFORE the render DURING AFTER it");
  } finally {
    await endTurn();
  }
});

test("a render whose page no longer holds the passage: the card at the article's top, saying so", async () => {
  try {
    const card = await explainNight("turn-21", 21);
    document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-article"><h2>Brief</h2>${EDIT_OLD}<h2>Oppfølging</h2><ul><li>Check the berth list.</li></ul></div>`;
    setSelectionMenuPage({ mentions: true });
    await settle();
    const article = document.querySelector("#articleWrap .wiki-article")!;
    expect(article.firstElementChild === card).toBe(true);
    expect(card.querySelector(".wiki-sel-card-moved")?.textContent).toBe("The passage this answers is no longer on the page as it was.");
    // The passage back on a later render: under it again, the note gone.
    renderPage();
    await settle();
    expect(card.previousSibling?.nodeName).toBe("BR");
    expect(card.querySelector(".wiki-sel-card-moved")).toBeNull();
  } finally {
    await endTurn();
  }
});

test("the classic in-card stream survives a render of its page: not aborted, the card back under its paragraph and painting", async () => {
  try {
    await explainNight("turn-22", 22);
    explainManual = true;
    try {
      // The thread is busy: Explain on the morning sentence streams the classic answer.
      await selectText(EDIT_OLD);
      act(document.getElementById("wikiExplainBtn")!);
      await settle();
      const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"]:not([data-sel-turn])')!;
      const ctl = explainCtl!;
      ctl.push("delta", { text: "CLASSIC before" });
      await settle();
      renderPage();
      // A frame between the render and the card's return paints into the same card.
      ctl.push("delta", { text: " during" });
      await settle();
      expect(ctl.signal?.aborted).toBe(false);
      expect(card.isConnected).toBe(true);
      expect(card.previousSibling?.textContent).toBe(EDIT_OLD);
      ctl.push("delta", { text: " after" });
      await settle();
      expect(card.querySelector(".wiki-sel-card-body")!.textContent).toContain("CLASSIC before during after");
      ctl.close();
    } finally {
      explainManual = false;
    }
  } finally {
    await endTurn();
  }
});

test("another page drops the open card for good and aborts its classic stream", async () => {
  try {
    await explainNight("turn-23", 23);
    explainManual = true;
    try {
      await selectText(EDIT_OLD);
      act(document.getElementById("wikiExplainBtn")!);
      await settle();
      const ctl = explainCtl!;
      menuRel = "plans/harbour.mdx";
      renderPage();
      await settle();
      expect(document.querySelector("#articleWrap .wiki-sel-card")).toBeNull();
      ctl.push("delta", { text: "late" });
      await settle();
      expect(ctl.signal?.aborted).toBe(true);
      // Back on the first page: the card stays gone.
      menuRel = REL;
      renderPage();
      await settle();
      expect(document.querySelector("#articleWrap .wiki-sel-card")).toBeNull();
    } finally {
      explainManual = false;
      menuRel = REL;
    }
  } finally {
    await endTurn();
  }
});

test("a closed card does not come back on a render", async () => {
  try {
    const card = await explainNight("turn-24", 24);
    (card.querySelector("[data-sel-card-close]") as HTMLButtonElement).click();
    renderPage();
    await settle();
    expect(document.querySelector("#articleWrap .wiki-sel-card")).toBeNull();
  } finally {
    await endTurn();
  }
});

test("P3: Apply on an inline card: its render brings the card back at the new text, and so does a later render", async () => {
  const card = await followCardWithEdit("turn-25", 25);
  (card.querySelector("[data-discuss-apply]") as HTMLButtonElement).click();
  await settle();
  expect(rowed).toEqual([]);
  expect(card.isConnected).toBe(true);
  renderPage(EDIT_NEW);
  await settle();
  expect(card.isConnected).toBe(true);
  expect(card.previousSibling?.textContent).toBe(EDIT_NEW);
  expect(card.querySelector(".wiki-sel-card-moved")).toBeNull();
  card.querySelector<HTMLButtonElement>("[data-sel-card-close]")!.click();
});

test("a passage the page shows twice: the card comes back under the copy it was on", async () => {
  const twice = () => {
    document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-article"><h2>Brief</h2><p>First: ${NIGHT}</p><p>Second: ${NIGHT}</p><h2>Oppfølging</h2><ul><li>Check the berth list.</li></ul></div>`;
    setSelectionMenuPage({ mentions: true });
  };
  try {
    twice();
    await selectText(NIGHT, ".wiki-article p:nth-of-type(2)");
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    push!("turn", { turnId: "turn-26", seq: 26, discussionId: "thread-1" });
    await settle();
    const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-turn]')!;
    expect(card.previousElementSibling?.textContent).toBe(`Second: ${NIGHT}`);
    twice();
    await settle();
    expect(card.isConnected).toBe(true);
    expect(card.previousElementSibling?.textContent).toBe(`Second: ${NIGHT}`);
  } finally {
    await endTurn();
  }
});

// Fix round 2 batch 2, R2-5: the selected paragraph rewritten while its words
// survive in another one. A copy whose surroundings differ is not the passage:
// the card goes to the article's top with the note, not under that copy.
test("R2-5: the selected paragraph rewritten, the phrase still in another one: the card at the article's top with the note, not under the other copy", async () => {
  const PHRASE = "about the harbour timetable";
  const filler = (rewrite: string | null) => {
    const ps = Array.from({ length: 70 }, (_, i) => `<p>${i + 1 === 5 && rewrite !== null ? rewrite : `Filler paragraph ${i + 1} ${PHRASE} and the ferry berths.`}</p>`);
    document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-article"><h2>Brief</h2>${ps.join("")}<h2>Oppfølging</h2><ul><li>Check the berth list.</li></ul></div>`;
    setDiscussAgentEnabled(true);
    setSelectionMenuPage({ mentions: true });
  };
  try {
    filler(null);
    await selectText(PHRASE, ".wiki-article p:nth-of-type(5)");
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    push!("turn", { turnId: "turn-44", seq: 44, discussionId: "thread-1" });
    await settle();
    const card = document.querySelector("#articleWrap .wiki-sel-card[data-sel-turn]")!;
    expect(card.previousElementSibling?.textContent).toBe(`Filler paragraph 5 ${PHRASE} and the ferry berths.`);
    // The same page again: under paragraph 5 still.
    filler(null);
    await settle();
    expect(card.previousElementSibling?.textContent).toBe(`Filler paragraph 5 ${PHRASE} and the ferry berths.`);
    expect(card.querySelector(".wiki-sel-card-moved") === null).toBe(true);
    // Paragraph 5 rewritten: the phrase is only in the others now.
    filler("Paragraph 5 now covers the bus schedule instead.");
    await settle();
    expect(card.isConnected).toBe(true);
    expect(document.querySelector("#articleWrap .wiki-article")!.firstElementChild === card).toBe(true);
    expect(card.previousElementSibling === null).toBe(true);
    expect(card.querySelector(".wiki-sel-card-moved")?.textContent).toBe("The passage this answers is no longer on the page as it was.");
  } finally {
    await endTurn();
  }
});

// R2-5's rule takes no copy from several when the card holds no context, so
// a card whose selection was no passage (the article head) gets its context
// read off the article pane: its head copy, also in the body, comes back.
test("R2-5: a classic card on a head selection the body repeats comes back under the head, not at the top with the note", async () => {
  const HEAD = "The ferry plan head";
  const render = () => {
    document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-article-head"><h1>${HEAD}</h1></div><div class="wiki-article"><h2>Brief</h2>${HEAD} names this page.<br><br>${NIGHT}</div>`;
    setDiscussAgentEnabled(true);
    setSelectionMenuPage({ mentions: true });
  };
  explainManual = true;
  try {
    render();
    await selectText(HEAD, ".wiki-article-head");
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"]')!;
    expect(card.previousElementSibling?.className).toBe("wiki-article-head");
    render();
    await settle();
    expect(card.isConnected).toBe(true);
    expect(card.previousElementSibling?.className).toBe("wiki-article-head");
    expect(card.querySelector(".wiki-sel-card-moved") === null).toBe(true);
    explainCtl?.close();
  } finally {
    explainManual = false;
  }
});

const key = (target: EventTarget, k: string, shiftKey = false) => {
  const ev = new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true, cancelable: true });
  target.dispatchEvent(ev);
  return ev;
};

test("⇧F10 and the ContextMenu key: the menu with focus on its first item, ↓/↑ move, Escape closes with focus off it; the browser's menu after the gesture is prevented; on a link it is the link's", async () => {
  renderPage();
  const menuEl = () => document.getElementById("wikiSelMenu")!;
  const focusedAct = () => (document.activeElement as HTMLElement | null)?.getAttribute("data-selact") ?? null;
  for (const gesture of [["F10", true], ["ContextMenu", false]] as const) {
    await selectText(NIGHT);
    expect(key(document.body, gesture[0], gesture[1]).defaultPrevented).toBe(true);
    expect(menuEl().style.display).toBe("block");
    expect(focusedAct()).toBe("explain");
    // The browser's own context menu the gesture may still send: not over ours.
    const ctx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(ctx);
    expect(ctx.defaultPrevented).toBe(true);
    expect(focusedAct()).toBe("explain");
    expect(key(document.activeElement!, "ArrowDown").defaultPrevented).toBe(true);
    expect(focusedAct()).toBe("where");
    key(document.activeElement!, "ArrowUp");
    expect(focusedAct()).toBe("explain");
    key(document.activeElement!, "Escape");
    expect(menuEl().style.display).toBe("none");
    expect(menuEl().contains(document.activeElement)).toBe(false);
    expect(window.getSelection()!.toString()).toBe(NIGHT);
  }
  // Focus on a link in the article: ⇧F10 is the link's, nothing prevented.
  document.querySelector(".wiki-article")!.insertAdjacentHTML("beforeend", `<a href="#x" id="selLink">x</a>`);
  await selectText(NIGHT);
  const link = document.getElementById("selLink")!;
  link.focus();
  expect(key(link, "F10", true).defaultPrevented).toBe(false);
  expect(menuEl().style.display).toBe("none");
});

// ── Fix round 2 batch 1 ──────────────────────────────────────────────────

test("R2-1: Enter and ⇧F10 in a plain [tabindex] container (a Question card, a scrolling diagram box, a jumped-to heading) are the bar's; Escape puts focus back on the container", async () => {
  renderPage();
  const article = document.querySelector(".wiki-article")!;
  article.insertAdjacentHTML(
    "beforeend",
    `<section class="question" id="inQuestion" tabindex="-1"><p>QUESTION card text here.</p></section>` +
      `<div class="diagram-body" id="inBox" role="region" aria-label="Diagram" tabindex="0"><p>DIAGRAM box text here.</p></div>` +
      `<h3 id="inHeading" tabindex="-1">HEADING jumped to</h3>`,
  );
  const menuEl = () => document.getElementById("wikiSelMenu")!;
  for (const [id, text] of [["inQuestion", "QUESTION card text"], ["inBox", "DIAGRAM box text"], ["inHeading", "HEADING jumped"]] as const) {
    const box = document.getElementById(id)!;
    await selectText(text, `#${id}`);
    // A mouse selection inside it focuses it.
    box.focus();
    expect(document.activeElement === box).toBe(true);
    const before = posts.length + explainAsked.length;
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    box.dispatchEvent(enter);
    await settle();
    expect([id, enter.defaultPrevented]).toEqual([id, true]);
    expect([id, posts.length + explainAsked.length]).toEqual([id, before + 1]);
    await endTurn();
    // ⇧F10 there: our menu on its first item; Escape puts focus back on the container.
    await selectText(text, `#${id}`);
    box.focus();
    expect([id, key(box, "F10", true).defaultPrevented]).toEqual([id, true]);
    expect([id, menuEl().style.display]).toEqual([id, "block"]);
    expect((document.activeElement as HTMLElement).getAttribute("data-selact")).toBe("explain");
    key(document.activeElement!, "Escape");
    expect([id, menuEl().style.display]).toEqual([id, "none"]);
    expect([id, document.activeElement === box]).toEqual([id, true]);
  }
  // The menu opened from the page itself: Escape leaves focus on the page, as before.
  (document.activeElement as HTMLElement).blur();
  await selectText(NIGHT);
  key(document.body, "F10", true);
  key(document.activeElement!, "Escape");
  expect(document.activeElement === document.body).toBe(true);
});

test("R2-2: a scroll that does not move the selection leaves the menu open; the article's, the document's or its own scroller's closes it", async () => {
  renderPage();
  document.querySelector(".wiki-article")!.insertAdjacentHTML("beforeend", `<pre id="inCode"><code>CODE line that scrolls sideways</code></pre>`);
  const menuEl = () => document.getElementById("wikiSelMenu")!;
  const scroll = (t: EventTarget) => t.dispatchEvent(new Event("scroll", { bubbles: false }));
  const openMenu = async (text = NIGHT, within?: string) => {
    await selectText(text, within);
    key(document.body, "F10", true);
    expect(menuEl().style.display).toBe("block");
  };
  await openMenu();
  // The Explained pane, and a code block beside the selection.
  document.body.insertAdjacentHTML("beforeend", `<div id="paneScroller"></div>`);
  scroll(document.getElementById("paneScroller")!);
  scroll(document.getElementById("inCode")!);
  await settle();
  expect(menuEl().style.display).toBe("block");
  scroll(document.getElementById("articleWrap")!);
  expect(menuEl().style.display).toBe("none");
  await openMenu();
  scroll(document);
  expect(menuEl().style.display).toBe("none");
  // A selection in the code block: its own sideways scroll moves it.
  await openMenu("CODE line", "#inCode");
  scroll(document.getElementById("inCode")!);
  expect(menuEl().style.display).toBe("none");
});

test("R2-3: no wiki agent: Explain streams the classic answer into a card under the paragraph, its answer_html rendered; no turn", async () => {
  renderPage();
  setDiscussAgentEnabled(false);
  explainAsked.length = 0;
  const before = posts.length;
  explainManual = true;
  try {
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    expect(explainAsked.map((u) => u.searchParams.get("sel"))).toEqual([NIGHT]);
    expect(posts.length).toBe(before);
    const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"]')!;
    expect(card.hasAttribute("data-sel-turn")).toBe(false);
    // Under the paragraph, the page kept; no sub line (no discussion to be outside of).
    expect(card.previousSibling?.nodeName).toBe("BR");
    expect(card.nextSibling?.textContent).toBe(EDIT_OLD);
    expect(card.querySelector(".wiki-sel-card-sub")?.textContent ?? null).toBeNull();
    const body = card.querySelector(".wiki-sel-card-body")!;
    // The route's order: deltas, done, the server's answer_html, end.
    explainCtl!.push("delta", { text: "plain **so far**" });
    await settle();
    expect(body.textContent).toContain("plain");
    explainCtl!.push("done", { answer: "plain **whole**" });
    explainCtl!.push("answer_html", { html: `<p>SERVER <strong id="srvHtml">rendered</strong> answer</p>` });
    explainCtl!.push("end", {});
    explainCtl!.close();
    await settle();
    expect(body.querySelector("#srvHtml")?.textContent).toBe("rendered");
    expect(body.textContent).toContain("SERVER rendered answer");
    expect(body.querySelector(".wiki-discuss-error")?.textContent ?? null).toBeNull();
  } finally {
    explainManual = false;
    setDiscussAgentEnabled(true);
  }
});

test("R2-3: no wiki agent, a passage the page shows twice: the classic card comes back under the copy it was on", async () => {
  const twice = () => {
    document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-article"><h2>Brief</h2><p>First: ${NIGHT}</p><p>Second: ${NIGHT}</p></div>`;
    setSelectionMenuPage({ mentions: true });
  };
  // Another page first: no card an earlier test holds comes back here.
  menuRel = "plans/harbour.mdx";
  renderPage();
  await settle();
  menuRel = REL;
  setDiscussAgentEnabled(false);
  explainManual = true;
  try {
    twice();
    await settle();
    expect(document.querySelector("#articleWrap .wiki-sel-card")?.textContent ?? null).toBeNull();
    await selectText(NIGHT, ".wiki-article p:nth-of-type(2)");
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"]:not([data-sel-turn])')!;
    expect(card.previousElementSibling?.textContent).toBe(`Second: ${NIGHT}`);
    twice();
    await settle();
    expect(card.isConnected).toBe(true);
    expect(card.previousElementSibling?.textContent).toBe(`Second: ${NIGHT}`);
    explainCtl!.close();
  } finally {
    explainManual = false;
    setDiscussAgentEnabled(true);
  }
});

test("R2-3: the classic card names a failed request's status, and a refusal's own message; never «ended before its answer»", async () => {
  renderPage();
  setDiscussAgentEnabled(false);
  const body = () => document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"] .wiki-sel-card-body')!;
  try {
    for (const [answer, want] of [
      [() => new Response("Internal Server Error", { status: 500 }), "The explanation failed (500)."],
      [() => json({ error: "This wiki is read-only." }, 403), "The explanation failed: This wiki is read-only. (403)."],
    ] as const) {
      explainAnswer = answer;
      await selectText(NIGHT);
      act(document.getElementById("wikiExplainBtn")!);
      await settle();
      expect(body().querySelector(".wiki-discuss-error")?.textContent).toBe(want);
    }
  } finally {
    explainAnswer = null;
    setDiscussAgentEnabled(true);
  }
});

test("R2-3: an explainer's Explain is a card before its frame, the page kept", async () => {
  document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-article-head"><h1>Explainer</h1></div><iframe class="wiki-explainer-frame"></iframe>`;
  setSelectionMenuPage({ mentions: true });
  explainAsked.length = 0;
  const before = posts.length;
  showSelectionBarForExplainer("A passage in the frame", "Frame heading");
  expect(barEl().style.display).toBe("flex");
  act(document.getElementById("wikiExplainBtn")!);
  await settle();
  expect(explainAsked.map((u) => [u.searchParams.get("sel"), u.searchParams.get("ctx")])).toEqual([["A passage in the frame", "Frame heading"]]);
  expect(posts.length).toBe(before);
  const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"]')!;
  expect(card.nextElementSibling?.className).toBe("wiki-explainer-frame");
  // Straight to the classic stream: not a refused thread turn's fallback, which names why.
  expect(card.querySelector(".wiki-sel-card-sub")?.textContent ?? null).toBeNull();
  expect(card.querySelector(".wiki-sel-card-body")!.textContent).toContain("CLASSIC for A passage in the frame");
  expect(document.querySelector("#articleWrap .wiki-article-head h1")?.textContent).toBe("Explainer");
});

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

test("R2-4: an inline Apply refused after another card replaced it: the outcome goes to its group's Explained row", async () => {
  const card = await followCardWithEdit("turn-46", 46);
  const key = card.getAttribute("data-sel-turn");
  await applyHeld(card, stale, async () => {
    await whereElse();
    expect(card.isConnected).toBe(false);
  });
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

test("R2-4: an inline Apply refused with its card still there: the card shows the refusal, nothing on a row", async () => {
  const card = await followCardWithEdit("turn-48", 48);
  await applyHeld(card, stale, async () => {});
  expect(card.isConnected).toBe(true);
  expect(rowed).toEqual([]);
  expect(card.querySelector(".wiki-discuss-edit")?.getAttribute("data-edit-state")).toBe("refused");
  expect(card.querySelector(".wiki-discuss-edit")?.textContent).toContain(STALE);
});

test("fix round 1 batch 1 B: an inline card collapsed while its Apply runs, the write rendering the page: it comes back unfolded at the new text, its applied note focused, its fold button saying so", async () => {
  const card = await followCardWithEdit("turn-49", 49);
  const fold = card.querySelector<HTMLButtonElement>("[data-sel-card-collapse]")!;
  await applyHeld(card, () => json({ ok: true, committed: true }), async () => {
    fold.click();
    expect(card.hasAttribute("data-sel-collapsed")).toBe(true);
  });
  expect(card.hasAttribute("data-sel-collapsed")).toBe(false);
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  expectAppliedCardAtNewText(card, "Applied to the page, with a log.md entry and a commit.");
});

// ── Class check (round 3) ───────────────────────────────────────────────
// Surface 1: where a held card goes back. The context is read off the live
// range in DOM order (`holdPassage`), so a triple-click's element-boundary
// end and DecisionLog items shown newest first come back on an unchanged page.

test("class check S1: a triple-clicked head title the body repeats comes back under the head on an unchanged page", async () => {
  const HEAD = "The ferry plan head";
  const render = () => {
    document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-article-head"><h1>${HEAD}</h1><div class="wiki-meta">Plan · updated today</div></div><div class="wiki-article"><h2>Brief</h2>${HEAD} names this page.<br><br>${NIGHT}</div>`;
    setDiscussAgentEnabled(true);
    setSelectionMenuPage({ mentions: true });
  };
  explainManual = true;
  try {
    render();
    // Where a triple-click ends: on the next block's start, not in the title's text.
    const h1 = document.querySelector(".wiki-article-head h1")!;
    const r = document.createRange();
    r.setStart(h1.firstChild!, 0);
    r.setEnd(h1.nextElementSibling!, 0);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    document.getElementById("articleWrap")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    await settle();
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"]')!;
    expect(card.previousElementSibling?.className).toBe("wiki-article-head");
    render();
    await settle();
    expect(card.isConnected).toBe(true);
    expect(card.previousElementSibling?.className).toBe("wiki-article-head");
    expect(card.querySelector(".wiki-sel-card-moved")?.textContent ?? null).toBeNull();
    explainCtl?.close();
  } finally {
    explainManual = false;
  }
});

test("class check S1: a selection across two DecisionLog items shown newest first comes back in its item on an unchanged page", async () => {
  const render = () => {
    document.getElementById("articleWrap")!.innerHTML =
      `<div class="wiki-article"><h2>Brief</h2><section class="decision-log"><ul class="dl-list">` +
      `<li class="dl-item" id="d2" data-dl-order="1" data-dl-sep=" — ">D2 Keep the night route.</li>` +
      `<li class="dl-item" id="d1" data-dl-order="0" data-dl-sep=" — ">D1 Use the flat file. The berth list stays in one place.</li>` +
      `</ul></section><p>${NIGHT}</p></div>`;
    setDiscussAgentEnabled(true);
    setSelectionMenuPage({ mentions: true });
  };
  try {
    render();
    const d2 = document.getElementById("d2")!.firstChild as Text;
    const d1 = document.getElementById("d1")!.firstChild as Text;
    const r = document.createRange();
    r.setStart(d2, d2.data.indexOf("Keep the night"));
    r.setEnd(d1, d1.data.indexOf("Use the flat") + "Use the flat".length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    document.getElementById("articleWrap")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    await settle();
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    push!("turn", { turnId: "turn-60", seq: 60, discussionId: "thread-1" });
    await settle();
    const card = document.querySelector("#articleWrap .wiki-sel-card[data-sel-turn]")!;
    expect(card.parentElement?.id).toBe("d1");
    render();
    await settle();
    expect(card.isConnected).toBe(true);
    expect(card.parentElement?.id).toBe("d1");
    expect(card.querySelector(".wiki-sel-card-moved")?.textContent ?? null).toBeNull();
  } finally {
    await endTurn();
  }
});

test("class check S1: a selection with no text the page can be searched for (a diagram label) says so when the page renders again", async () => {
  const render = () => {
    document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-article"><h2>Brief</h2><p>${NIGHT}</p><svg><text id="lbl">Berth node label</text></svg><p>The morning route adds a stop.</p></div>`;
    setDiscussAgentEnabled(false);
    setSelectionMenuPage({ mentions: true });
  };
  explainManual = true;
  try {
    render();
    await selectText("Berth node label", "#lbl");
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"]')!;
    expect(card).toBeTruthy();
    render();
    await settle();
    expect(card.isConnected).toBe(true);
    expect(document.querySelector("#articleWrap .wiki-article")!.firstElementChild === card).toBe(true);
    expect(card.querySelector(".wiki-sel-card-moved")?.textContent).toBe(MOVED_UNFINDABLE);
    explainCtl?.close();
  } finally {
    explainManual = false;
    setDiscussAgentEnabled(true);
  }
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

test("class check S2: «Add to Oppfølging» while an inline Apply runs is refused in its card, saying why; no turn starts", async () => {
  const card = await followCardWithEdit("turn-62", 62);
  const before = posts.length;
  await applyHeld(card, stale, async () => {
    await selectText(NIGHT);
    act(barEl().querySelector('[data-selact="follow"]')!);
    await settle();
    expect(posts.length).toBe(before);
    const err = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="follow"] .wiki-discuss-error');
    expect(err?.textContent).toBe("This page's discussion has an Apply still running: ask when it has ended.");
  });
  expect(posts.length).toBe(before);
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

// Surface 3: the card and the bar stay where the reader sees them.

test("class check S3: a selection ending inside a scroller: that scroller's scroll moves it (the menu closes); one beside it does not", async () => {
  renderPage();
  document.querySelector(".wiki-article")!.insertAdjacentHTML("beforeend", `<p id="lead">Lead words before the box.</p><pre id="box"><code>BOX line that scrolls sideways</code></pre><pre id="beside"><code>Another box</code></pre>`);
  const menuEl = () => document.getElementById("wikiSelMenu")!;
  const scroll = (t: EventTarget) => t.dispatchEvent(new Event("scroll", { bubbles: false }));
  const lead = document.getElementById("lead")!.firstChild as Text;
  const box = document.querySelector("#box code")!.firstChild as Text;
  const open = async (r: Range) => {
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    document.getElementById("articleWrap")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    await settle();
    key(document.body, "F10", true);
    expect(menuEl().style.display).toBe("block");
  };
  // Starts before the box, ends inside it: the bar sits at that end.
  const endsIn = document.createRange();
  endsIn.setStart(lead, 0);
  endsIn.setEnd(box, 8);
  await open(endsIn);
  scroll(document.getElementById("beside")!);
  await settle();
  expect(menuEl().style.display).toBe("block");
  scroll(document.getElementById("box")!);
  expect(menuEl().style.display).toBe("none");
  // Starts inside it, ends after it.
  const startsIn = document.createRange();
  startsIn.setStart(box, 4);
  startsIn.setEnd(document.querySelector("#beside code")!.firstChild!, 3);
  await open(startsIn);
  scroll(document.getElementById("box")!);
  expect(menuEl().style.display).toBe("none");
});

test("class check S3: a card is shown exactly while its text is: an explainer's card hides with the frame in graph mode", async () => {
  const wrap = document.getElementById("articleWrap")!;
  wrap.innerHTML = `<div class="wiki-article-head"><h1>Explainer</h1></div><iframe class="wiki-explainer-frame"></iframe>`;
  setSelectionMenuPage({ mentions: true });
  const frame = wrap.querySelector(".wiki-explainer-frame")!;
  try {
    boxOf(wrap, () => true);
    // The reader's CSS: graph mode hides the frame.
    boxOf(frame, () => !wrap.classList.contains("wiki-graph-on"));
    showSelectionBarForExplainer("A passage in the frame", "Frame heading");
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    const card = wrap.querySelector<HTMLElement>(".wiki-sel-card")!;
    expect(card.nextElementSibling === frame).toBe(true);
    expect(card.style.display).toBe("");
    wrap.classList.add("wiki-graph-on");
    await settle();
    expect(card.style.display).toBe("none");
    wrap.classList.remove("wiki-graph-on");
    await settle();
    expect(card.style.display).toBe("");
  } finally {
    wrap.classList.remove("wiki-graph-on");
    delete (wrap as unknown as Record<string, unknown>).getClientRects;
  }
});

test("class check S3: a card beside a head line Overview hides goes with it, and comes back with it", async () => {
  const wrap = document.getElementById("articleWrap")!;
  wrap.innerHTML = `<div class="wiki-article-head"><h1>Ferry</h1><div class="wiki-series-head">Series: the ferry plans</div></div><div class="wiki-article lens-all"><p>${NIGHT}</p></div>`;
  setDiscussAgentEnabled(true);
  setSelectionMenuPage({ mentions: true });
  const series = wrap.querySelector(".wiki-series-head")!;
  const article = wrap.querySelector(".wiki-article")!;
  try {
    boxOf(wrap, () => true);
    boxOf(series, () => !article.classList.contains("lens-overview"));
    await selectText("the ferry plans", ".wiki-series-head");
    act(barEl().querySelector('[data-selact="where"]')!);
    await settle();
    const card = wrap.querySelector<HTMLElement>(".wiki-sel-card")!;
    expect(card.previousElementSibling?.className).toBe("wiki-article-head");
    expect(card.style.display).toBe("");
    article.classList.replace("lens-all", "lens-overview");
    await settle();
    expect(card.style.display).toBe("none");
    article.classList.replace("lens-overview", "lens-all");
    await settle();
    expect(card.style.display).toBe("");
  } finally {
    delete (wrap as unknown as Record<string, unknown>).getClientRects;
  }
});

test("class check S1×S3: a card hidden with its text comes back shown after a render: under its passage when shown, at the top with the note when gone", async () => {
  const render = (night: string) => {
    document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-article"><h2>Brief</h2><p id="np">${night}</p><p>The morning route adds a stop.</p></div>`;
    setDiscussAgentEnabled(false);
    setSelectionMenuPage({ mentions: true });
  };
  const wrap = document.getElementById("articleWrap")!;
  explainManual = true;
  let hidden = false;
  try {
    render(NIGHT);
    boxOf(wrap, () => true);
    boxOf(document.getElementById("np")!, () => !hidden);
    await selectText(NIGHT, "#np");
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    const card = wrap.querySelector<HTMLElement>(".wiki-sel-card")!;
    expect(card.style.display).toBe("");
    // Its paragraph hidden (a lens): the card goes with it.
    hidden = true;
    wrap.querySelector(".wiki-article")!.classList.add("lens-overview");
    await settle();
    expect(card.style.display).toBe("none");
    // The page renders again with the passage shown (All): the card back under it, shown.
    hidden = false;
    render(NIGHT);
    boxOf(document.getElementById("np")!, () => !hidden);
    await settle();
    expect(card.parentElement?.classList.contains("wiki-article")).toBe(true);
    expect(card.previousElementSibling?.id).toBe("np");
    expect(card.style.display).toBe("");
    hidden = true;
    wrap.querySelector(".wiki-article")!.classList.add("lens-overview");
    await settle();
    expect(card.style.display).toBe("none");
    // The page renders without the passage: the card at the top, shown, with the note.
    render("The night route was rewritten entirely.");
    await settle();
    expect(card.isConnected).toBe(true);
    expect(wrap.querySelector(".wiki-article")!.firstElementChild === card).toBe(true);
    expect(card.style.display).toBe("");
    expect(card.querySelector(".wiki-sel-card-moved")?.textContent).toBe("The passage this answers is no longer on the page as it was.");
    explainCtl?.close();
  } finally {
    explainManual = false;
    delete (wrap as unknown as Record<string, unknown>).getClientRects;
    setDiscussAgentEnabled(true);
  }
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

test("12c: another inline card replaces a live Trace card, under a passage or with none: the Trace card leaves for good and its drop hook aborts its stream at once", async () => {
  for (const at of ["passage", "none"] as const) {
    try {
      await replacedTrace(at);
    } finally {
      await closeStream();
    }
  }
});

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

test("12c: a Trace card replaced while its thread read is in flight: the drop hook aborts that read", async () => {
  let release: () => void = () => {};
  traceReadGate = new Promise<void>((r) => (release = r));
  traceReadSignal = null;
  try {
    renderPage();
    wireKeyTrace();
    const card = openTrace("MEL-12", rangeOf(NIGHT))!;
    await settle();
    const signal = traceReadSignal as AbortSignal | null;
    expect(signal?.aborted).toBe(false);
    placeInlineCard(rangeOf(EDIT_OLD), inlineCardHtml("where", "next", "<p>next</p>", null));
    expect(card.isConnected).toBe(false);
    expect(signal?.aborted).toBe(true);
  } finally {
    traceReadGate = null;
    release();
    await settle();
  }
});

test("12c: a Trace card out for a render of its page is live: a frame meanwhile neither aborts its stream nor is lost; another page drops it", async () => {
  try {
    const { card, signal } = await streamingTrace();
    // An Ask answer takes the pane: the card is out, held for the page's next render.
    document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-ask-view">An answer.</div>`;
    expect(card.isConnected).toBe(false);
    expect(inlineCardLive(card)).toBe(true);
    push!("delta", { text: "TRACE-WHILE-OUT" });
    await settle();
    expect(signal.aborted).toBe(false);
    renderPage();
    await settle();
    expect(card.isConnected).toBe(true);
    expect(card.querySelector(".wiki-trace-a")?.textContent).toContain("TRACE-WHILE-OUT");
    // Another page: dropped for good, its stream aborted.
    menuRel = "plans/harbour.mdx";
    renderPage();
    await settle();
    expect(inlineCardLive(card)).toBe(false);
    expect(signal.aborted).toBe(true);
  } finally {
    menuRel = REL;
    await closeStream();
  }
});

test("12c: a new inline card while the Trace card is out for a render: the held card is dropped too, its stream aborted at once", async () => {
  try {
    const { card, signal } = await streamingTrace();
    document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-ask-view">An answer.</div>`;
    expect(inlineCardLive(card)).toBe(true);
    placeInlineCard(null, inlineCardHtml("where", "next", "<p>next</p>", null));
    expect(inlineCardLive(card)).toBe(false);
    expect(signal.aborted).toBe(true);
  } finally {
    await closeStream();
    renderPage();
    await settle();
  }
});

test("PR 913 F4 + CI, Discuss v3 P1: a turn card's head names the «Runs as» user; placed while the read is pending it holds «…» and is filled once; no turn frame, later read or pick repaints it", async () => {
  discussWiki = "w-owner";
  const users = [{ id: "u1", name: "Kari" }, { id: "u2", name: "Ola" }];
  let releaseWho: () => void = () => {};
  const whoHeld = new Promise<void>((r) => (releaseWho = r));
  let releaseFull: () => void = () => {};
  const fullHeld = new Promise<void>((r) => (releaseFull = r));
  const body = (userId: string) => ({ userId, userName: users.find((u) => u.id === userId)!.name, userChoosable: true, users, bot: "b-owner", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  threadRead = ((url: string) => {
    const q = new URL(url, "http://x").searchParams;
    const userId = q.get("userId") ?? "u1";
    // Both reads held: the card is placed while neither has landed.
    return (q.get("who") === "1" ? whoHeld : fullHeld).then(() => json(body(userId)));
  }) as unknown as (url: string) => Response;
  try {
    renderPage();
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="explain"][data-sel-turn]')!;
    const sub = () => card.querySelector(".wiki-sel-card-sub")!.textContent;
    expect(sub()).toBe("· a turn in …'s discussion of this page");
    // The turn frame names the user: still «…» (no repaint on `turn`).
    push!("turn", { turnId: "owner-1", seq: 1, discussionId: "thread-kari", userId: "u1" });
    await settle();
    expect(sub()).toBe("· a turn in …'s discussion of this page");
    // The read lands: filled once, the same element.
    const subEl = card.querySelector(".wiki-sel-card-sub");
    releaseFull();
    releaseWho();
    await settle();
    expect(sub()).toBe("· a turn in Kari's discussion of this page");
    expect(card.querySelector(".wiki-sel-card-sub") === subEl).toBe(true);
    push!("done", { answer: "ok", proposedEdit: null });
    close!();
    await settle();
    // A pick of Ola (R3; the who box's own handler also closes the card, the
    // pane's «as» menu that left it open went with the tab in P6): the card's
    // turn is still Kari's, never repainted.
    pickDiscussUser("u2");
    await settle();
    expect(discussRunsAsHere()).toMatchObject({ state: "user", name: "Ola" });
    expect(sub()).toBe("· a turn in Kari's discussion of this page");
    // A card placed now names the picked user from the moment it is placed.
    await selectText("Check the berth list.");
    act(document.getElementById("wikiExplainBtn")!);
    const named = Array.from(document.querySelectorAll('#articleWrap .wiki-sel-card[data-sel-card="explain"]')).find((c) => c !== card)!;
    expect(named.querySelector(".wiki-sel-card-sub")!.textContent).toBe("· a turn in Ola's discussion of this page");
    expect(posts.at(-1)!.userId).toBe("u2");
    push!("turn", { turnId: "owner-2", seq: 1, discussionId: "thread-ola", userId: "u2" });
    push!("done", { answer: "ok too", proposedEdit: null });
    close!();
    await settle();
  } finally {
    releaseWho();
    releaseFull();
    discussWiki = "w";
    threadRead = null;
  }
});

test("Discuss v3 P1: Explain's tooltip names the user and the bot's model before any POST; «Change…» opens the who box (a group, not a dialog); a pick there closes the open turn card, and a pick while a turn runs is refused", async () => {
  discussWiki = "w-who";
  const users = [{ id: "u1", name: "Kari" }, { id: "u2", name: "Ola" }];
  localStorage.setItem("muninn-discuss-bot-w-who", "b-who");
  localStorage.setItem("muninn-discuss-user-b-who", "u2");
  const reads: string[] = [];
  threadRead = (url: string) => {
    reads.push(url);
    const userId = new URL(url, "http://x").searchParams.get("userId") ?? "u1";
    return json({ userId, userName: users.find((u) => u.id === userId)!.name, userChoosable: true, users, bot: "b-who", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  };
  const who = { bot: "b-who", origin: "pinned", connector: "copilot-sdk", model: "claude-sonnet-5.5" };
  try {
    const before = posts.length;
    document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-article"><h2>Brief</h2>${NIGHT}<br><br>${EDIT_OLD}<h2>Oppfølging</h2><ul><li>Check the berth list.</li></ul></div>`;
    setDiscussAgentEnabled(true);
    setSelectionMenuPage({ mentions: true, keyKinds: [{ name: "case", pattern: "MEL-\\d+" }], discussWho: who });
    await settle();
    // The page render read the user (the light read), as the kept user.
    expect(reads.some((u) => u.includes("who=1") && u.includes("userId=u2"))).toBe(true);
    await selectText(NIGHT);
    const explain = document.getElementById("wikiExplainBtn")!;
    expect(explain.hasAttribute("title")).toBe(false);
    explain.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    const tip = document.getElementById("wikiSelTip")!;
    expect(tip.style.display).toBe("block");
    expect(tip.textContent).toContain("What this means, why it is here and what led to it");
    expect(tip.textContent).toContain("Runs as Ola · claude-sonnet-5.5 · copilot-sdk · Change…");
    expect(posts.length).toBe(before);
    // «Change…»: its press keeps the selection; its click opens the box.
    const change = tip.querySelector("[data-selwho-open]")!;
    const pressed = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    change.dispatchEvent(pressed);
    expect(pressed.defaultPrevented).toBe(true);
    (change as HTMLButtonElement).click();
    const box = document.getElementById("wikiSelWho")!;
    expect(box.style.display).toBe("block");
    expect(box.getAttribute("role")).toBe("group");
    expect(box.textContent).toContain("b-who");
    expect(box.textContent).toContain("The connector is fixed on this wiki");
    expect(box.querySelector('a[href="/models?bot=b-who"]')).toBeTruthy();
    expect(box.querySelector('[data-selwho-user="u2"]')!.getAttribute("aria-pressed")).toBe("true");
    // An Explain card, then the pick closes it and the next turn is Kari's.
    act(explain);
    await settle();
    expect(posts.at(-1)!.userId).toBe("u2");
    const card = document.querySelector('#articleWrap .wiki-sel-card[data-sel-turn]')!;
    expect(card.querySelector(".wiki-sel-card-sub")!.textContent).toBe("· a turn in Ola's discussion of this page");
    // While the turn runs a pick is refused, said in the box.
    await selectText("Check the berth list.");
    document.getElementById("wikiExplainBtn")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    (document.querySelector("#wikiSelTip [data-selwho-open]") as HTMLButtonElement).click();
    (document.querySelector('#wikiSelWho [data-selwho-user="u1"]') as HTMLButtonElement).click();
    expect(document.querySelector("#wikiSelWho [role=alert]")!.textContent).toContain("A turn is still running");
    expect(localStorage.getItem("muninn-discuss-user-b-who")).toBe("u2");
    expect(card.isConnected).toBe(true);
    push!("turn", { turnId: "who-1", seq: 1, discussionId: "thread-ola", userId: "u2" });
    push!("done", { answer: "ok", proposedEdit: null });
    close!();
    await settle();
    (document.querySelector('#wikiSelWho [data-selwho-user="u1"]') as HTMLButtonElement).click();
    await settle();
    expect(localStorage.getItem("muninn-discuss-user-b-who")).toBe("u1");
    expect(card.isConnected).toBe(false);
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    expect(posts.at(-1)!.userId).toBe("u1");
    const next = document.querySelector('#articleWrap .wiki-sel-card[data-sel-turn]')!;
    expect(next.querySelector(".wiki-sel-card-sub")!.textContent).toBe("· a turn in Kari's discussion of this page");
    push!("turn", { turnId: "who-2", seq: 1, discussionId: "thread-kari", userId: "u1" });
    push!("done", { answer: "ok", proposedEdit: null });
    close!();
    await settle();
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("Discuss v3 P1: a wiki pinned to a missing bot: the tooltip says no bot answers, and Explain is the classic card", async () => {
  discussWiki = "w-ghost";
  try {
    renderPage();
    setSelectionMenuPage({ mentions: true, discussWho: null });
    await selectText(NIGHT);
    document.getElementById("wikiExplainBtn")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    const tip = document.getElementById("wikiSelTip")!;
    expect(tip.textContent).toContain("No bot answers here");
    expect(tip.querySelector("[data-selwho-open]")).toBeNull();
    const before = { posts: posts.length, explain: explainAsked.length };
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    expect(posts.length).toBe(before.posts);
    expect(explainAsked.length).toBe(before.explain + 1);
  } finally {
    discussWiki = "w";
  }
});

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

test("fix round 1 F1: a page render's light read keeps no user: the bot is learned, the kept user stays unset, «Runs as» names the read's user", async () => {
  discussWiki = "w-k1";
  const reads: string[] = [];
  threadRead = (url: string) => {
    reads.push(url);
    // `userListed: true` as the light read's server sent it before this fix (the client now ignores it): u1 is listed either way.
    return json({ ...whoBody(new URL(url, "http://x").searchParams.get("userId") ?? "u1", { bot: "b-k1", userListed: true }), ...(url.includes("who=1") ? {} : fullExtra) });
  };
  try {
    renderPage();
    await settle();
    expect(reads.filter((u) => u.includes("who=1")).length).toBe(1);
    expect(localStorage.getItem("muninn-discuss-bot-w-k1")).toBe("b-k1");
    expect(localStorage.getItem("muninn-discuss-user-b-k1")).toBeNull();
    expect(discussRunsAsHere()).toEqual({ state: "user", userId: "u1", name: "Kari" });
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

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

test("fix round 1 F3a: a view another page's pick resets reads its light read again on its next render, as the picked user", async () => {
  const reads: string[] = [];
  threadRead = (url: string) => {
    reads.push(url);
    return json({ ...whoBody(new URL(url, "http://x").searchParams.get("userId") ?? "u1", { bot: "b-r" }), ...(url.includes("who=1") ? {} : fullExtra) });
  };
  const lightFor = (wiki: string) => reads.filter((u) => u.includes("who=1") && new URL(u, "http://x").searchParams.get("wiki") === wiki);
  try {
    discussWiki = "w-r1";
    renderPage();
    await settle();
    expect(lightFor("w-r1").length).toBe(1);
    discussWiki = "w-r2";
    renderPage();
    await settle();
    expect(pickDiscussUser("u2")).toEqual({ ok: true });
    await settle();
    discussWiki = "w-r1";
    renderPage();
    await settle();
    expect(lightFor("w-r1").length).toBe(2);
    expect(new URL(lightFor("w-r1")[1]!, "http://x").searchParams.get("userId")).toBe("u2");
    expect(discussRunsAsHere()).toEqual({ state: "user", userId: "u2", name: "Ola" });
  } finally {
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

test("fix round 1 batch 2 F1a, fix round 3: a light read that got no answer: the refusal leaves the card head when the full read answers, and the head is filled once with the user the turn's own frame names (the POST carried no id)", async () => {
  let releaseFull: () => void = () => {};
  const fullHeld = new Promise<void>((r) => (releaseFull = r));
  discussWiki = "w-f1a";
  threadRead = ((url: string) => {
    if (url.includes("who=1")) return unanswered();
    return fullHeld.then(() => json({ ...whoBody("u1", { bot: "b-f" }), ...fullExtra }));
  }) as unknown as (url: string) => Response;
  try {
    renderWhoPage();
    await settle();
    expect(discussRunsAsHere()).toEqual({ state: "refused", text: "the server did not answer" });
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    const card = lastTurnCard();
    const subEl = card.querySelector(".wiki-sel-card-sub")!;
    expect(subEl.textContent).toBe("· the server did not answer");
    releaseFull();
    await settle();
    expect(card.querySelector(".wiki-sel-card-sub") === subEl).toBe(true);
    // The read answered: its refusal is gone, but «Runs as» never names the turn (fix round 3).
    expect(subEl.textContent).toBe("· a turn in …'s discussion of this page");
    await finishWhoTurn("f1a", "u1");
    expect(subEl.textContent).toBe("· a turn in Kari's discussion of this page");
  } finally {
    releaseFull();
    await settle();
    resetWho();
  }
});

test("fix round 1 batch 2 F1b: a light read that got no answer is read again when the reader hovers Explain, and the tooltip names the user", async () => {
  discussWiki = "w-f1b";
  let light = 0;
  threadRead = ((url: string) => {
    if (!url.includes("who=1")) return json({ error: "no full read here" }, 500);
    light++;
    return light === 1 ? unanswered() : json(whoBody("u2", { bot: "b-f" }));
  }) as unknown as (url: string) => Response;
  try {
    renderWhoPage();
    await settle();
    expect(light).toBe(1);
    await selectText(NIGHT);
    document.getElementById("wikiExplainBtn")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await settle();
    expect(light).toBe(2);
    expect(document.getElementById("wikiSelTip")!.textContent).toContain("Runs as Ola · claude-sonnet-5.5 · copilot-sdk");
    // Read once it named the user: another hover reads nothing.
    document.getElementById("wikiExplainBtn")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await settle();
    expect(light).toBe(2);
  } finally {
    resetWho();
  }
});

test("fix round 1 batch 2 F1c: a card placed while the light read is pending, the turn's full read then refused: the head shows the refusal, and a later read naming Kari still fills it", async () => {
  discussWiki = "w-f1c";
  let releaseLight: () => void = () => {};
  const lightHeld = new Promise<void>((r) => (releaseLight = r));
  let full = 0;
  threadRead = ((url: string) => {
    if (url.includes("who=1")) return lightHeld.then(() => json(whoBody("u1", { bot: "b-f" })));
    full++;
    return json({ error: "down" }, 503);
  }) as unknown as (url: string) => Response;
  try {
    renderWhoPage();
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    const card = lastTurnCard();
    const subEl = card.querySelector(".wiki-sel-card-sub")!;
    expect(subEl.textContent).toBe("· a turn in …'s discussion of this page");
    await settle();
    expect(full).toBe(1);
    expect(subEl.textContent).toBe("· down");
    await finishWhoTurn("f1c", "u1");
    // The first light read went stale (the full read started after it); the
    // page renders again and its new light read names Kari.
    releaseLight();
    await settle();
    expect(subEl.textContent).toBe("· down");
    renderWhoPage();
    await settle();
    expect(card.isConnected).toBe(true);
    expect(card.querySelector(".wiki-sel-card-sub") === subEl).toBe(true);
    expect(subEl.textContent).toBe("· a turn in Kari's discussion of this page");
  } finally {
    releaseLight();
    await settle();
    resetWho();
  }
});

test("fix round 2 batch 2 F1: a card whose POST was refused `no-user` says «not sent», and a pick afterwards never names the picked user in it", async () => {
  discussWiki = "w-r2b2";
  const noUser = () => json({ error: "pick the user this discussion belongs to: b-f has no default chat user", reason: "no-user", bot: "b-f", users: [{ id: "u1", name: "Kari" }, { id: "u2", name: "Ola" }] }, 422);
  threadRead = (url: string) => {
    const userId = new URL(url, "http://x").searchParams.get("userId");
    return userId ? json({ ...whoBody(userId, { bot: "b-f" }), ...(url.includes("who=1") ? {} : fullExtra) }) : noUser();
  };
  postAnswer = noUser;
  try {
    renderWhoPage();
    await settle();
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    const card = lastTurnCard();
    const subEl = card.querySelector(".wiki-sel-card-sub")!;
    await settle();
    expect(posts.at(-1)!.userId).toBeUndefined();
    // The POST was refused: the turn never ran as anyone.
    expect(subEl.textContent).toBe("· not sent");
    expect(card.hasAttribute("data-sel-who-pending")).toBe(false);
    postAnswer = null;
    // A pick of the refusal's user (R3, called as such: the who box's handler
    // also closes the card, the tab's picker that left it open is gone since P6).
    expect(discussWhoUsersHere().users.map((u) => u.id)).toEqual(["u1", "u2"]);
    pickDiscussUser("u2");
    await settle();
    expect(discussRunsAsHere()).toEqual({ state: "user", userId: "u2", name: "Ola" });
    expect(card.isConnected).toBe(true);
    expect(card.querySelector(".wiki-sel-card-body")!.textContent).toContain("This turn is no longer in the page's discussion.");
    expect(subEl.textContent).toBe("· not sent");
  } finally {
    postAnswer = null;
    resetWho();
  }
});

test("fix round 2 batch 2 F1: a pending card whose turn ends before the route names its user keeps the nameless line; a read naming Kari afterwards never fills it", async () => {
  discussWiki = "w-r2b2-end";
  let releaseReads: () => void = () => {};
  const held = new Promise<void>((r) => (releaseReads = r));
  threadRead = ((url: string) => held.then(() => json({ ...whoBody("u1", { bot: "b-f" }), ...(url.includes("who=1") ? {} : fullExtra) }))) as unknown as (url: string) => Response;
  try {
    renderWhoPage();
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    const card = lastTurnCard();
    const subEl = card.querySelector(".wiki-sel-card-sub")!;
    expect(subEl.textContent).toBe("· a turn in …'s discussion of this page");
    await settle();
    // The stream closes with no frame: the turn ended, its user never named.
    close!();
    await settle();
    expect(subEl.textContent).toBe("· a turn in this page's discussion");
    releaseReads();
    await settle();
    expect(discussRunsAsHere()).toEqual({ state: "user", userId: "u1", name: "Kari" });
    expect(subEl.textContent).toBe("· a turn in this page's discussion");
  } finally {
    releaseReads();
    await settle();
    resetWho();
  }
});

test("fix round 3: a pending card whose POST carried the kept user names that user once a read knows the name, though its turn ended before any `turn` frame", async () => {
  discussWiki = "w-r3-sent";
  localStorage.setItem("muninn-discuss-bot-w-r3-sent", "b-f");
  localStorage.setItem("muninn-discuss-user-b-f", "u2");
  let releaseReads: () => void = () => {};
  const held = new Promise<void>((r) => (releaseReads = r));
  threadRead = ((url: string) => {
    const userId = new URL(url, "http://x").searchParams.get("userId") ?? "u1";
    return held.then(() => json({ ...whoBody(userId, { bot: "b-f" }), ...(url.includes("who=1") ? {} : fullExtra) }));
  }) as unknown as (url: string) => Response;
  try {
    renderWhoPage();
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    const card = lastTurnCard();
    const subEl = card.querySelector(".wiki-sel-card-sub")!;
    expect(posts.at(-1)!.userId).toBe("u2");
    expect(subEl.textContent).toBe("· a turn in …'s discussion of this page");
    await settle();
    // The stream closes with no frame; the POST carried u2, so the head is u2's once named.
    close!();
    await settle();
    releaseReads();
    await settle();
    expect(subEl.textContent).toBe("· a turn in Ola's discussion of this page");
  } finally {
    releaseReads();
    await settle();
    resetWho();
  }
});

test("fix round 1 batch 2 F2a: «Change…» while the light read is pending never says «Not choosable»; the users appear when it lands", async () => {
  discussWiki = "w-f2a";
  let releaseLight: () => void = () => {};
  const lightHeld = new Promise<void>((r) => (releaseLight = r));
  threadRead = ((url: string) => lightHeld.then(() => json({ ...whoBody("u1", { bot: "b-f" }), ...(url.includes("who=1") ? {} : fullExtra) }))) as unknown as (url: string) => Response;
  try {
    renderWhoPage();
    await selectText(NIGHT);
    const box = await openWho();
    expect(box.style.display).toBe("block");
    expect(box.textContent).not.toContain("Not choosable");
    releaseLight();
    await settle();
    expect(box.querySelector('[data-selwho-user="u1"]')!.getAttribute("aria-pressed")).toBe("true");
  } finally {
    releaseLight();
    await settle();
    resetWho();
  }
});

test("fix round 1 batch 2 F2b: a `no-user` light read: the who box offers the refusal's users, and a pick there reads as that user", async () => {
  discussWiki = "w-f2b";
  const reads: string[] = [];
  threadRead = (url: string) => {
    reads.push(url);
    const userId = new URL(url, "http://x").searchParams.get("userId");
    if (!userId) return json({ error: "pick the user this discussion belongs to: b-f has no default chat user", reason: "no-user", bot: "b-f", users: [{ id: "u1", name: "Kari" }, { id: "u2", name: "Ola" }] }, 422);
    return json({ ...whoBody(userId, { bot: "b-f" }), ...(url.includes("who=1") ? {} : fullExtra) });
  };
  try {
    renderWhoPage();
    await settle();
    await selectText(NIGHT);
    const box = await openWho();
    expect(box.textContent).not.toContain("Not choosable");
    expect(Array.from(box.querySelectorAll("[data-selwho-user]")).map((b) => b.getAttribute("data-selwho-user"))).toEqual(["u1", "u2"]);
    (box.querySelector('[data-selwho-user="u2"]') as HTMLButtonElement).click();
    await settle();
    expect(localStorage.getItem("muninn-discuss-user-b-f")).toBe("u2");
    expect(reads.some((u) => !u.includes("who=1") && new URL(u, "http://x").searchParams.get("userId") === "u2")).toBe(true);
    expect(discussRunsAsHere()).toEqual({ state: "user", userId: "u2", name: "Ola" });
  } finally {
    resetWho();
  }
});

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

test("fix round 1 batch 2 F3a: the who box follows the bar when the selection moves, and hides with it when the selection leaves the pane", async () => {
  discussWiki = "w-f3a";
  threadRead = (url: string) => json({ ...whoBody("u1", { bot: "b-f" }), ...(url.includes("who=1") ? {} : fullExtra) });
  let selTop = 100;
  const restore = layOut(() => selTop);
  try {
    renderWhoPage();
    await settle();
    await selectText(NIGHT);
    barBoxFromStyle();
    const bar = barEl();
    expect(bar.style.top).toBe("126px");
    const box = await openWho();
    expect(box.style.top).toBe("168px");
    selTop = 300;
    await scrollArticle();
    expect(bar.style.top).toBe("326px");
    expect(box.style.top).toBe("368px");
    selTop = -200;
    await scrollArticle();
    expect(bar.style.visibility).toBe("hidden");
    expect(box.style.visibility).toBe("hidden");
    selTop = 100;
    await scrollArticle();
    expect(bar.style.visibility).toBe("");
    expect(box.style.visibility).toBe("");
    expect(box.style.top).toBe("168px");
  } finally {
    restore();
    resetWho();
  }
});

test("fix round 1 batch 2 F3b: Escape closes the who box while the bar is hidden (its selection scrolled out of the pane); the bar comes back without it", async () => {
  discussWiki = "w-f3b";
  threadRead = (url: string) => json({ ...whoBody("u1", { bot: "b-f" }), ...(url.includes("who=1") ? {} : fullExtra) });
  let selTop = 100;
  const restore = layOut(() => selTop);
  try {
    renderWhoPage();
    await settle();
    await selectText(NIGHT);
    barBoxFromStyle();
    const box = await openWho();
    expect(box.style.display).toBe("block");
    selTop = -200;
    await scrollArticle();
    expect(barEl().style.visibility).toBe("hidden");
    escape();
    expect(box.style.display).toBe("none");
    selTop = 100;
    await scrollArticle();
    expect(barEl().style.visibility).toBe("");
    expect(barEl().style.display).toBe("flex");
    expect(box.style.display).toBe("none");
  } finally {
    restore();
    resetWho();
  }
});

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

test("fix round 1 batch 3 K1: the keyboard menu names who Explain runs as and offers «Change…» to the arrow keys; it opens the who box with focus in it, and Escape puts focus back on «Change…»", async () => {
  discussWiki = "w-k1";
  threadRead = (url: string) => json({ ...whoBody("u1", { bot: "b-f" }), ...(url.includes("who=1") ? {} : fullExtra) });
  try {
    renderWhoPage();
    await settle();
    selectByKeys(NIGHT);
    expect(document.getElementById("wikiSelBar")?.style.display ?? "none").toBe("none");
    expect(key(document.body, "F10", true).defaultPrevented).toBe(true);
    const m = document.getElementById("wikiSelMenu")!;
    expect(m.style.display).toBe("block");
    expect(m.querySelector("[data-seltip-who]")?.textContent ?? null).toBe("Runs as Kari · claude-sonnet-5.5 · copilot-sdk");
    expect((document.activeElement as HTMLElement).getAttribute("data-selact")).toBe("explain");
    // ↓ from Explain: «Change…», a menu item.
    key(document.activeElement!, "ArrowDown");
    const change = m.querySelector<HTMLElement>("[data-selwho-open]");
    expect(change?.getAttribute("role") ?? null).toBe("menuitem");
    expect(document.activeElement === change).toBe(true);
    // Enter on a button is its click (detail 0).
    change!.click();
    await settle();
    const box = document.getElementById("wikiSelWho")!;
    expect(box.style.display).toBe("block");
    expect((document.activeElement as HTMLElement).getAttribute("data-selwho-user")).toBe("u1");
    // Escape closes the box only: focus back on «Change…», the menu still open.
    escape();
    expect(box.style.display).toBe("none");
    expect(m.style.display).toBe("block");
    expect(document.activeElement === change).toBe(true);
    key(document.activeElement!, "ArrowDown");
    expect((document.activeElement as HTMLElement).getAttribute("data-selact")).toBe("where");
    escape();
    expect(m.style.display).toBe("none");
  } finally {
    resetWho();
  }
});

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

test("fix round 2 batch 3: the right-click menu hides the who box the bar's «Change…» opened", async () => {
  discussWiki = "w-b3-who";
  threadRead = (url: string) => json({ ...whoBody("u1", { bot: "b-f" }), ...(url.includes("who=1") ? {} : fullExtra) });
  const restore = layOut(() => 100);
  try {
    renderWhoPage();
    await settle();
    await selectText(NIGHT);
    const box = await openWho();
    expect(box.style.display).toBe("block");
    expect((await rightClick()).defaultPrevented).toBe(true);
    expect(shownNow(menuEl())).toBe(true);
    expect(box.style.display).toBe("none");
  } finally {
    restore();
    escape();
    resetWho();
  }
});

test("fix round 2 batch 3: the menu opened while the light read is pending names the user once the read lands", async () => {
  discussWiki = "w-b3-menuwho";
  let releaseLight: () => void = () => {};
  const lightHeld = new Promise<void>((r) => (releaseLight = r));
  threadRead = ((url: string) => lightHeld.then(() => json({ ...whoBody("u1", { bot: "b-f" }), ...(url.includes("who=1") ? {} : fullExtra) }))) as unknown as (url: string) => Response;
  try {
    renderWhoPage();
    await settle();
    selectByKeys(NIGHT);
    expect(key(document.body, "F10", true).defaultPrevented).toBe(true);
    const line = () => menuEl()!.querySelector("#wikiSelMenuWho [data-seltip-who]")?.textContent ?? null;
    expect(line()).toBe("Runs as … · claude-sonnet-5.5 · copilot-sdk");
    releaseLight();
    await settle();
    expect(shownNow(menuEl())).toBe(true);
    expect(line()).toBe("Runs as Kari · claude-sonnet-5.5 · copilot-sdk");
  } finally {
    releaseLight();
    await settle();
    resetWho();
  }
});

test("fix round 2 batch 3: a light read that got no answer is read again when the menu opens (no hover), and the menu names the user", async () => {
  discussWiki = "w-b3-retry";
  let light = 0;
  threadRead = ((url: string) => {
    if (!url.includes("who=1")) return json({ error: "no full read here" }, 500);
    light++;
    return light === 1 ? unanswered() : json(whoBody("u2", { bot: "b-f" }));
  }) as unknown as (url: string) => Response;
  try {
    renderWhoPage();
    await settle();
    expect(light).toBe(1);
    selectByKeys(NIGHT);
    // No bar and no tooltip: only the menu can ask again.
    expect(document.getElementById("wikiSelBar")?.style.display ?? "none").toBe("none");
    expect(key(document.body, "F10", true).defaultPrevented).toBe(true);
    await settle();
    expect(light).toBe(2);
    expect(menuEl()!.querySelector("#wikiSelMenuWho [data-seltip-who]")?.textContent ?? null).toBe("Runs as Ola · claude-sonnet-5.5 · copilot-sdk");
  } finally {
    resetWho();
  }
});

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

test("Discuss v3 P2: a follow-up the server refuses 409 closed (Start over elsewhere): the thread is read again and the card closes, saying so", async () => {
  discussWiki = "w-closed";
  const reads: string[] = [];
  threadRead = (url: string) => {
    reads.push(url);
    return json({ userId: "u1", bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  };
  try {
    renderPage();
    await settle();
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    const card = document.querySelector<HTMLElement>('#articleWrap .wiki-sel-card[data-sel-turn]')!;
    push!("turn", { turnId: "cl-1", seq: 1, discussionId: "thread-cl" });
    push!("done", { answer: "First.", proposedEdit: null });
    close!();
    await settle();
    const readsBefore = reads.filter((u) => !u.includes("who=1")).length;
    postAnswer = () => json({ error: "that discussion was closed (Start over); ask without it to start a new one", reason: "closed" }, 409);
    const input = card.querySelector<HTMLInputElement>("[data-sel-followup-input]")!;
    input.value = "Still there?";
    card.querySelector("form.wiki-sel-follow")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(posts.at(-1)).toMatchObject({ originTurnId: "cl-1", discussionId: "thread-cl" });
    expect(card.hasAttribute("data-sel-closed")).toBe(true);
    expect(card.querySelector(".wiki-sel-card-body")!.textContent).toContain("started over elsewhere");
    expect(card.querySelector<HTMLFormElement>("form.wiki-sel-follow")!.hidden).toBe(true);
    expect(card.querySelector<HTMLAnchorElement>("[data-sel-card-chat]")!.hidden).toBe(true);
    // The page's thread is read again.
    expect(reads.filter((u) => !u.includes("who=1")).length).toBeGreaterThan(readsBefore);
  } finally {
    postAnswer = null;
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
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

test("fix round 1 batch 2 C: a follow-up refused 409 busy after one that ran keeps «Continue in Claude Code» on the card, for the answered follow-up", async () => {
  discussWiki = "w-b2-c";
  threadRead = () => json({ userId: "u1", bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  try {
    const card = await cardWithFollowUp("c");
    const keys = card.getAttribute("data-sel-turns")!.split(" ");
    expect(card.querySelector("[data-discuss-continue]")?.getAttribute("data-discuss-continue")).toBe(keys[1]!);
    postAnswer = () => json({ error: "the discussion is busy", reason: "busy" }, 409);
    sendCardFollowUp(card, "Busy now?");
    await settle();
    expect(card.getAttribute("data-sel-turns")!.split(" ").length).toBe(3);
    expect(card.hasAttribute("data-sel-closed")).toBe(false);
    expect(card.querySelector("[data-discuss-continue]")?.getAttribute("data-discuss-continue") ?? null).toBe(keys[1]!);
  } finally {
    postAnswer = null;
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("fix round 1 batch 2 D: a card's Continue whose copy fails focuses and selects the card's own prompt box", async () => {
  discussWiki = "w-b2-d";
  threadRead = () => json({ userId: "u1", bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  const PROMPT = "THE CONTINUE PROMPT";
  const prevFetch = globalThis.fetch;
  const nav = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const exec = document.execCommand;
  try {
    const card = await cardWithFollowUp("d");
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/wiki/discuss/continue") return json({ prompt: PROMPT });
      return prevFetch(input, init);
    }) as typeof fetch;
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw new Error("denied"); } }, configurable: true });
    document.execCommand = () => false;
    card.querySelector<HTMLElement>("[data-discuss-continue]")!.click();
    await settle();
    const out = card.querySelector<HTMLTextAreaElement>(".wiki-sel-card-cont .wiki-discuss-cont-out");
    expect(out?.value ?? null).toBe(PROMPT);
    expect(document.activeElement === out).toBe(true);
    expect([out!.selectionStart, out!.selectionEnd]).toEqual([0, PROMPT.length]);
  } finally {
    globalThis.fetch = prevFetch;
    if (nav) Object.defineProperty(navigator, "clipboard", nav);
    else delete (navigator as unknown as Record<string, unknown>).clipboard;
    document.execCommand = exec;
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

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

test("fix round 1 batch 3 E: a whole-page turn (the page card's form) running while a card is open disables the card's Send with the reason; when it ends, Send is back and the reason gone", async () => {
  discussWiki = "w-b3-tab";
  threadRead = () => json({ userId: "u1", bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  try {
    const card = await cardWithFollowUp("tb");
    const box = cardBox(card);
    expect(box.send.disabled).toBe(false);
    expect("key" in startInlineTurn("About the page?", null, "explore")).toBe(true);
    await settle();
    expect(posts.at(-1)).toMatchObject({ question: "About the page?", sentFrom: "card" });
    expect(posts.at(-1)!.selection).toBeUndefined();
    expect(box.send.disabled).toBe(true);
    expect(box.input.disabled).toBe(false);
    expect(box.msg.textContent).toContain("turn still running");
    push!("turn", { turnId: "tb-3", seq: 3, discussionId: "thread-tb" });
    push!("done", { answer: "Tab answer.", proposedEdit: null });
    close!();
    await settle();
    expect(box.send.disabled).toBe(false);
    expect(box.msg.textContent).toBe("");
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("fix round 1 batch 3 E: an Apply running disables the open card's Send with the reason; when it ends, Send is back and the reason gone", async () => {
  // «Add to Oppfølging»'s card, its follow-up box open, while its own Apply runs.
  const card = await followCardWithEdit("turn-b3a", 93);
  const box = cardBox(card);
  expect(card.querySelector<HTMLFormElement>("form.wiki-sel-follow")!.hidden).toBe(false);
  expect(box.send.disabled).toBe(false);
  await applyHeld(card, stale, async () => {
    expect(box.send.disabled).toBe(true);
    expect(box.input.disabled).toBe(false);
    expect(box.msg.textContent).toContain("Apply still running");
  });
  // The stale refusal leaves the card in place.
  expect(card.isConnected).toBe(true);
  expect(box.send.disabled).toBe(false);
  expect(box.msg.textContent).toBe("");
});

test("fix round 1 batch 3 E: a card follow-up submitted with Enter keeps the input focused while it runs and after it ends", async () => {
  discussWiki = "w-b3-focus";
  threadRead = () => json({ userId: "u1", bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  try {
    const card = await cardWithFollowUp("fo");
    const box = cardBox(card);
    box.input.focus();
    box.input.value = "Next one?";
    // Enter in the box: the form's implicit submission.
    box.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    card.querySelector("form.wiki-sel-follow")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(posts.at(-1)).toMatchObject({ question: "Next one?", originTurnId: "fo-1" });
    // Only Send waits: a disabled input would drop the browser's focus to <body>.
    expect(box.input.disabled).toBe(false);
    expect(box.send.disabled).toBe(true);
    expect(document.activeElement === box.input).toBe(true);
    push!("turn", { turnId: "fo-3", seq: 3, discussionId: "thread-fo", originTurnId: "fo-1" });
    push!("done", { answer: "Third.", proposedEdit: null });
    close!();
    await settle();
    expect(document.activeElement === box.input).toBe(true);
    expect(box.input.disabled).toBe(false);
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("fix round 1 batch 3 E: a card follow-up sent by clicking Send moves focus to the input before Send is disabled", async () => {
  discussWiki = "w-b3-click";
  threadRead = () => json({ userId: "u1", bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  try {
    const card = await cardWithFollowUp("ck");
    const box = cardBox(card);
    box.input.value = "Clicked?";
    box.send.focus();
    expect(document.activeElement === box.send).toBe(true);
    card.querySelector("form.wiki-sel-follow")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(box.send.disabled).toBe(true);
    expect(document.activeElement === box.input).toBe(true);
    await endTurn();
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

// ── Discuss v3 P2 fix round 2 batch 1: the card's own turn is no busy refusal ──

test("fix round 2 batch 1: while the card's own first turn streams, Send waits with no reason line", async () => {
  discussWiki = "w-r2b1-own";
  threadRead = () => json({ userId: "u1", bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  try {
    renderPage();
    await settle();
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    const card = document.querySelector<HTMLElement>("#articleWrap .wiki-sel-card[data-sel-turn]")!;
    push!("turn", { turnId: "ow-1", seq: 1, discussionId: "thread-ow" });
    push!("delta", { text: "Streaming…" });
    await settle();
    const box = cardBox(card);
    // The box is open (its first turn has an id) while that turn still streams.
    expect(card.querySelector<HTMLFormElement>("form.wiki-sel-follow")!.hidden).toBe(false);
    expect(box.send.disabled).toBe(true);
    expect(box.msg.textContent).toBe("");
    push!("done", { answer: "First.", proposedEdit: null });
    close!();
    await settle();
    expect(box.send.disabled).toBe(false);
    expect(box.msg.textContent).toBe("");
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("fix round 2 batch 1: while the card's own follow-up runs, before and after its `turn` frame, Send waits with no reason line", async () => {
  discussWiki = "w-r2b1-fu";
  threadRead = () => json({ userId: "u1", bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  try {
    const card = await cardWithFollowUp("fu");
    const box = cardBox(card);
    expect(box.send.disabled).toBe(false);
    sendCardFollowUp(card, "And after that?");
    await settle();
    expect(posts.at(-1)).toMatchObject({ originTurnId: "fu-1" });
    // Sent, before its `turn` frame.
    expect(box.send.disabled).toBe(true);
    expect(box.msg.textContent).toBe("");
    push!("turn", { turnId: "fu-3", seq: 3, discussionId: "thread-fu", originTurnId: "fu-1" });
    push!("delta", { text: "More…" });
    await settle();
    expect(box.send.disabled).toBe(true);
    expect(box.msg.textContent).toBe("");
    push!("done", { answer: "Third.", proposedEdit: null });
    close!();
    await settle();
    expect(box.send.disabled).toBe(false);
    expect(box.msg.textContent).toBe("");
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("fix round 2 batch 1: a card whose box is hidden (its first turn never got an id) shows no busy line while a whole-page turn runs", async () => {
  discussWiki = "w-r2b1-gate";
  threadRead = () => json({ userId: "u1", bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  postAnswer = () => json({ error: "the model is not reachable" }, 500);
  try {
    renderPage();
    await settle();
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    const card = document.querySelector<HTMLElement>("#articleWrap .wiki-sel-card[data-sel-turn]")!;
    postAnswer = null;
    const box = cardBox(card);
    expect(card.querySelector<HTMLFormElement>("form.wiki-sel-follow")!.hidden).toBe(true);
    startInlineTurn("About the page?", null, "explore");
    await settle();
    expect(posts.at(-1)).toMatchObject({ question: "About the page?", sentFrom: "card" });
    expect(card.isConnected).toBe(true);
    expect(card.querySelector<HTMLFormElement>("form.wiki-sel-follow")!.hidden).toBe(true);
    expect(box.msg.textContent).toBe("");
    expect(box.msg.hasAttribute("data-sel-follow-held")).toBe(false);
    await endTurn();
  } finally {
    postAnswer = null;
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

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

test("fix round 1 batch 2 C: «Change the wording», then the box emptied and a new question typed: an Explore turn, Send reads «Send» again", async () => {
  const r = await rewordThenEdit("w-b2c-clear", (input) => {
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.value = "What does this paragraph mean?";
  });
  expect(r.label).toBe("Send");
  expect(r.marked).toBe(false);
  expect(r.post).toMatchObject({ mode: "explore", question: "What does this paragraph mean?" });
});

test("fix round 1 batch 2 C: «Change the wording», then its prompt replaced by another text: an Explore turn; a prompt kept and added to stays an Edit turn", async () => {
  const replaced = await rewordThenEdit("w-b2c-replace", (input) => void (input.value = "Who wrote this?"));
  expect(replaced.label).toBe("Send");
  expect(replaced.marked).toBe(false);
  expect(replaced.post).toMatchObject({ mode: "explore", question: "Who wrote this?" });
  const kept = await rewordThenEdit("w-b2c-kept", (input) => void (input.value += "shorter"));
  expect(kept.label).toBe("Send as edit");
  expect(kept.post).toMatchObject({ mode: "edit", question: "Propose another wording for that edit, for the same passage: shorter" });
});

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

test("P5 fix round 1: a page render previews no edit; a reopened card of the current turn does, once shown unfolded", async () => {
  discussWiki = "w-reopen";
  const T1 = "th-reopen";
  const row = (id: string, seq: number) => ({ id, discussionId: T1, seq, selection: NIGHT, question: "Edit?", answer: "Here.", endState: "done", error: null, toolCalls: [], proposedEdit: { before: EDIT_OLD, after: EDIT_NEW }, editAppliedAt: null, createdAt: seq });
  threadRead = (url: string) =>
    url.includes("who=1")
      ? json({ userId: "u1", userName: "Kari", userPostable: true, userChoosable: false, users: [], bot: "b-reopen", thread: { id: T1 }, messages: [{ id: "m1", role: "user", content: "Edit?", createdAt: 1, turn: row("r-re-1", 1) }, { id: "m2", role: "assistant", content: "Here.", createdAt: 2, turn: null }] })
      : json({}, 500);
  const inner = globalThis.fetch;
  const previews: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/wiki/discuss/apply" && JSON.parse(String(init?.body)).preview === true) previews.push(String(init?.body));
    return inner(input, init);
  }) as typeof fetch;
  try {
    renderPage();
    await settle();
    expect(previews).toEqual([]);
    const range = () => {
      const article = document.querySelector(".wiki-article")!;
      const walker = document.createTreeWalker(article, 4);
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        const i = (t.textContent ?? "").indexOf(NIGHT);
        if (i === -1) continue;
        const r = document.createRange();
        r.setStart(t, i);
        r.setEnd(t, i + NIGHT.length);
        return r;
      }
      throw new Error("no passage");
    };
    // Opened unfolded: the current turn's edit is previewed at once.
    const open = openTurnCard({ keys: ["s:r-re-1"], kind: "explain", range: range(), sub: "" })!;
    expect(open).toBeTruthy();
    await settle();
    expect(previews.map((b) => JSON.parse(b))).toEqual([{ turnId: "r-re-1", preview: true }]);
    open.remove();
    // Another page view (a fresh discussion): opened folded (a reload's remembered card), nothing until unfolded.
    discussWiki = "w-reopen-2";
    renderPage();
    await settle();
    expect(previews).toHaveLength(1);
    const card = openTurnCard({ keys: ["s:r-re-1"], kind: "explain", range: range(), collapsed: true, sub: "" })!;
    await settle();
    expect(previews).toHaveLength(1);
    revealCard(card);
    await settle();
    expect(previews).toHaveLength(2);
    card.remove();
  } finally {
    globalThis.fetch = inner;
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

test("P6 page card: 💬 Discuss opens it under the article head; its box sends a turn with no passage and no origin; it holds every whole-page turn, the read's ones (from /chat, the old tab) included", async () => {
  discussWiki = "w-p6-page";
  const old = { id: "p6-old", discussionId: "thread-p6", seq: 1, selection: null, question: "Typed in the old tab?", answer: "Old answer.", endState: "done", error: null, toolCalls: [], proposedEdit: null, editAppliedAt: null, createdAt: 1 };
  const passageTurn = { ...old, id: "p6-pass", seq: 2, selection: NIGHT, question: "Explain this passage with context: what it means, why it is here, and what led to it.", answer: "Passage answer." };
  const messages = [old, passageTurn].flatMap((t) => [{ id: `m-${t.id}`, role: "user", content: t.question, createdAt: t.seq, turn: t }, { id: `a-${t.id}`, role: "assistant", content: t.answer, createdAt: t.seq, turn: null }]);
  threadRead = () => json({ userId: "u1", userName: "Kari", userPostable: true, userChoosable: false, users: [], bot: "b", thread: { id: "thread-p6", name: "wiki: f", createdAt: 1 }, messages, closed: [], closedTotal: 0, oneShot: [] });
  try {
    renderPageWithHead();
    await settle();
    // An Explain card is open: the page card replaces it (D11).
    await selectText(NIGHT);
    act(document.getElementById("wikiExplainBtn")!);
    await settle();
    await endTurn();
    expect(document.querySelectorAll("#articleWrap .wiki-sel-card").length).toBe(1);
    expect(openDiscussPageCard(true)).toBe(true);
    await settle();
    const card = pageCard()!;
    expect(card).toBeTruthy();
    expect(document.querySelectorAll("#articleWrap .wiki-sel-card").length).toBe(1);
    expect(card.previousElementSibling?.classList.contains("wiki-article-head")).toBe(true);
    expect(card.querySelector(".wiki-sel-card-title")?.textContent).toContain("The whole page");
    expect(card.querySelector(".wiki-sel-card-sub")?.textContent).toBe("· a turn in Kari's discussion of this page");
    // The whole-page turn the read holds is in it, its question shown; the passage turn is not.
    const turns = () => Array.from(card.querySelectorAll(".wiki-sel-turn"));
    expect(turns().map((t) => t.querySelector(".wiki-sel-turn-q")?.textContent)).toEqual(["Typed in the old tab?"]);
    expect(card.textContent).not.toContain("Passage answer.");
    // The box is open and focused; «✎ Put this in the page» is offered (there is an answer).
    const input = card.querySelector<HTMLInputElement>("[data-sel-followup-input]")!;
    expect(card.querySelector<HTMLFormElement>("form.wiki-sel-follow")!.hidden).toBe(false);
    expect(document.activeElement === input).toBe(true);
    expect(card.querySelector<HTMLElement>("[data-sel-put]")!.hidden).toBe(false);
    const n = posts.length;
    input.value = "What is this page for?";
    card.querySelector("form.wiki-sel-follow")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(posts.length).toBe(n + 1);
    expect(posts.at(-1)).toMatchObject({ question: "What is this page for?", mode: "explore", sentFrom: "card", discussionId: "thread-p6" });
    for (const k of ["selection", "originTurnId", "held", "before", "after"]) expect(posts.at(-1)![k]).toBeUndefined();
    push!("turn", { turnId: "p6-new", seq: 3, discussionId: "thread-p6" });
    push!("done", { answer: "It is for the ferry.", proposedEdit: null });
    close!();
    await settle();
    expect(turns().map((t) => t.querySelector(".wiki-sel-turn-q")?.textContent)).toEqual(["Typed in the old tab?", "What is this page for?"]);
    expect(card.getAttribute("data-sel-turns")!.split(" ").length).toBe(2);
    // Two answered turns: «⌘ Continue in Claude Code» (D4).
    expect(card.querySelector("[data-discuss-continue]")).toBeTruthy();
    // «✎ Put this in the page» with an empty box: an Edit turn with the page's own question, still no passage.
    (card.querySelector("[data-sel-put]") as HTMLButtonElement).click();
    await settle();
    expect(posts.at(-1)).toMatchObject({ question: PAGE_PUT_QUESTION, mode: "edit" });
    expect(posts.at(-1)!.selection).toBeUndefined();
    await endTurn();
    // 💬 Discuss again: the same card, brought into view, not a second one.
    openDiscussPageCard(true);
    await settle();
    expect(pageCard() === card).toBe(true);
    expect(document.querySelectorAll("#articleWrap .wiki-sel-card").length).toBe(1);
  } finally {
    discussWiki = "w";
    threadRead = null;
  }
});

test("P6 page card: empty, it says what it is for and offers no «✎ Put this in the page»; a render of the page puts it back under the head, no «moved» note", async () => {
  discussWiki = "w-p6-empty";
  threadRead = () => json({ userId: "u1", userName: "Kari", userPostable: true, userChoosable: false, users: [], bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  try {
    renderPageWithHead();
    await settle();
    const card = openPageCard({ focus: true })!;
    await settle();
    expect(card.querySelector(".wiki-sel-card-body")!.textContent).toBe(PAGE_CARD_EMPTY);
    expect(card.querySelector<HTMLElement>("[data-sel-put]")!.hidden).toBe(true);
    renderPageWithHead();
    await settle();
    expect(card.isConnected).toBe(true);
    expect(card.previousElementSibling?.classList.contains("wiki-article-head")).toBe(true);
    expect(card.querySelector(".wiki-sel-card-moved")).toBeNull();
  } finally {
    discussWiki = "w";
    threadRead = null;
  }
});

test("P6 page card: a send refused as closed elsewhere (Start over in /chat) closes the card and says to open 💬 Discuss again; the thread is read again", async () => {
  discussWiki = "w-p6-closed";
  const reads: string[] = [];
  threadRead = (url) => {
    reads.push(url);
    return json({ userId: "u1", userName: "Kari", userPostable: true, userChoosable: false, users: [], bot: "b", thread: url.includes("who=1") || reads.length > 2 ? null : { id: "thread-old", name: "x", createdAt: 1 }, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  };
  postAnswer = () => json({ error: "that discussion was closed", reason: "closed" }, 409);
  try {
    renderPageWithHead();
    await settle();
    const card = openPageCard()!;
    await settle();
    const before = reads.length;
    card.querySelector<HTMLInputElement>("[data-sel-followup-input]")!.value = "Still there?";
    card.querySelector("form.wiki-sel-follow")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(posts.at(-1)).toMatchObject({ discussionId: "thread-old" });
    expect(card.hasAttribute("data-sel-closed")).toBe(true);
    expect(card.querySelector(".wiki-sel-card-body")!.textContent).toBe(PAGE_CARD_CLOSED_ELSEWHERE);
    expect(card.querySelector<HTMLFormElement>("form.wiki-sel-follow")!.hidden).toBe(true);
    expect(reads.length).toBeGreaterThan(before);
    expect(discussionHere()!.discussionId).toBeNull();
    // 💬 Discuss again, as the note says: a fresh page card, open, in its place.
    postAnswer = null;
    const fresh = openPageCard()!;
    await settle();
    expect(fresh === card).toBe(false);
    expect(card.isConnected).toBe(false);
    expect(fresh.hasAttribute("data-sel-closed")).toBe(false);
    expect(fresh.querySelector<HTMLFormElement>("form.wiki-sel-follow")!.hidden).toBe(false);
    expect(fresh.querySelectorAll(".wiki-sel-turn").length).toBe(0);
  } finally {
    postAnswer = null;
    discussWiki = "w";
    threadRead = null;
  }
});

test("P6 «Ask here»: a passage's question answers in a card at the passage; once the live range is gone, the held place still puts it there; with no place, the Explained tab shows its row; the whole page answers in the page card", async () => {
  discussWiki = "w-p6-ask";
  threadRead = () => json({ userId: "u1", userName: "Kari", userPostable: true, userChoosable: false, users: [], bot: "b", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  const passageOf = (text: string) => ({ selection: text, before: "", after: "", atStart: false, atEnd: false, heading: "Brief" });
  const rangeOver = (text: string): Range => {
    const walker = document.createTreeWalker(document.querySelector(".wiki-article")!, 4);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const i = (t.textContent ?? "").indexOf(text);
      if (i === -1) continue;
      const r = document.createRange();
      r.setStart(t, i);
      r.setEnd(t, i + text.length);
      return r;
    }
    throw new Error(text);
  };
  try {
    renderPageWithHead();
    await settle();
    // A live range: the card under its paragraph, an Explore turn holding its place.
    const live = rangeOver(NIGHT);
    expect(askInDiscuss("Why unchanged?", passageOf(NIGHT), { range: live, held: holdPassage(document.getElementById("articleWrap")!, live) })).toBeNull();
    await settle();
    let card = document.querySelector<HTMLElement>('#articleWrap .wiki-sel-card[data-sel-card="ask"]')!;
    expect(card).toBeTruthy();
    expect(card.previousSibling?.nodeName).toBe("BR");
    expect(posts.at(-1)).toMatchObject({ question: "Why unchanged?", mode: "explore", sentFrom: "card", selection: NIGHT, held: { at: expect.any(Number) } });
    expect(posts.at(-1)!.originTurnId).toBeUndefined();
    await endTurn();
    // The range is from an article a render replaced: the held place puts the card at the same passage.
    const stale = rangeOver(EDIT_OLD);
    const held = holdPassage(document.getElementById("articleWrap")!, stale);
    renderPageWithHead();
    await settle();
    expect(askInDiscuss("And the morning?", passageOf(EDIT_OLD), { range: stale, held })).toBeNull();
    await settle();
    card = document.querySelector<HTMLElement>('#articleWrap .wiki-sel-card[data-sel-card="ask"]')!;
    expect(card.previousSibling?.textContent).toBe(EDIT_OLD);
    await endTurn();
    // No range and no held place: the turn is sent, the Explained tab shown for its row (D10).
    const shown = listShown;
    const n = posts.length;
    document.querySelectorAll("#articleWrap .wiki-sel-card").forEach((c) => c.remove());
    expect(askInDiscuss("Where did it go?", passageOf("Words the page no longer has."), { range: null, held: null })).toBeNull();
    await settle();
    expect(posts.length).toBe(n + 1);
    expect(listShown).toBe(shown + 1);
    expect(document.querySelector('#articleWrap .wiki-sel-card[data-sel-card="ask"]')).toBeNull();
    // A turn still running: refused before any card, in the words the panel shows.
    expect(askInDiscuss("Again?", null)).toContain("still running");
    await endTurn();
    // The whole page: the page card, the turn in it with no passage.
    expect(askInDiscuss("About the whole page?", null)).toBeNull();
    await settle();
    expect(pageCard()?.querySelector(".wiki-sel-turn-q")?.textContent).toBe("About the whole page?");
    expect(posts.at(-1)!.selection).toBeUndefined();
    await endTurn();
  } finally {
    discussWiki = "w";
    threadRead = null;
  }
});

test("P6: «Change the wording» on a turn no card shows asks the Explained module to open its group's card, never a tab", async () => {
  const card = await followCardWithEdit("turn-p6-rw", 1000);
  const key = card.getAttribute("data-sel-turn")!;
  (card.querySelector("[data-sel-card-close]") as HTMLButtonElement).click();
  openedFor.length = 0;
  const b = document.createElement("button");
  b.setAttribute("data-discuss-reword", key);
  document.body.appendChild(b);
  b.click();
  b.remove();
  expect(openedFor).toEqual([key]);
  // Settled: later tests start turns again.
  const d = document.createElement("button");
  d.setAttribute("data-discuss-discard", key);
  document.body.appendChild(d);
  d.click();
  d.remove();
});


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

test("PR 920 fix round 1 F1 (pick): with the page card open, a pick reads a thread whose current turn is a whole-page edit: the card previews it, not «Previewing…» forever", async () => {
  discussWiki = "w-f1-pick";
  const users = [{ id: "u1", name: "Kari" }, { id: "u2", name: "Ola" }];
  threadRead = (url: string) =>
    url.includes("userId=u2")
      ? json(editThreadBody("f1-pick-edit", "th-u2", { userId: "u2", userName: "Ola" }, users))
      : json({ userId: "u1", userName: "Kari", userPostable: true, userChoosable: true, users, bot: "b-f1", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  try {
    await withPreviews(async (previews) => {
      renderPageWithHead();
      await settle();
      const card = openPageCard({ focus: true })!;
      await settle();
      expect(card.querySelectorAll(".wiki-sel-turn").length).toBe(0);
      expect(pickDiscussUser("u2")).toEqual({ ok: true });
      await settle();
      await settle();
      expect(previews).toEqual(["f1-pick-edit"]);
      expect(pageCard()!.textContent).not.toContain("Previewing the proposed edit");
      expect(pageCard()!.querySelector("[data-discuss-apply]")).toBeTruthy();
    });
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("PR 920 fix round 1 F1 (race): 💬 Discuss before the light read answers, the thread's current turn a whole-page edit: the card previews it", async () => {
  discussWiki = "w-f1-race";
  threadRead = () => json(editThreadBody("f1-race-edit", "th-race", { userId: "u1", userName: "Kari" }));
  try {
    await withPreviews(async (previews) => {
      renderPageWithHead();
      // Pressed in the same task as the render: the light read is still in flight.
      expect(openDiscussPageCard(true)).toBe(true);
      await settle();
      await settle();
      expect(previews).toEqual(["f1-race-edit"]);
      expect(pageCard()!.textContent).not.toContain("Previewing the proposed edit");
      expect(pageCard()!.querySelector("[data-discuss-apply]")).toBeTruthy();
    });
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("PR 920 fix round 1 F1 (guard kept): a read whose current turn is a whole-page edit previews nothing while no card shows it (the page card closed)", async () => {
  discussWiki = "w-f1-closed";
  threadRead = () => json(editThreadBody("f1-closed-edit", "th-closed", { userId: "u1", userName: "Kari" }));
  try {
    await withPreviews(async (previews) => {
      // An earlier test's card is closed first: no card shows the page's turns.
      for (const x of Array.from(document.querySelectorAll<HTMLElement>("#articleWrap .wiki-sel-card [data-sel-card-close]"))) x.click();
      await settle();
      renderPageWithHead();
      await settle();
      expect(document.querySelectorAll("#articleWrap .wiki-sel-card").length).toBe(0);
      loadDiscussThread(false);
      await settle();
      await settle();
      expect(document.querySelectorAll("#articleWrap .wiki-sel-card").length).toBe(0);
      expect(previews).toEqual([]);
    });
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("PR 920 fix round 1 F3: with the page card open, a pick (R3) and an R4 reset move its head to the user the next send runs as («…» while the read runs); a send posts that user", async () => {
  discussWiki = "w-f3-who";
  const users = [{ id: "u1", name: "Kari" }, { id: "u2", name: "Ola" }, { id: "u3", name: "Per" }];
  threadRead = (url: string) => {
    const u = users.find((x) => url.includes(`userId=${x.id}`)) ?? users[0]!;
    return json({ userId: u.id, userName: u.name, userPostable: true, userChoosable: true, users, bot: "b-f3", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  };
  const subOf = (name: string) => `· a turn in ${name}'s discussion of this page`;
  try {
    renderPageWithHead();
    await settle();
    const card = openPageCard({ focus: true })!;
    await settle();
    const sub = () => pageCard()?.querySelector(".wiki-sel-card-sub")?.textContent;
    expect(sub()).toBe(subOf("Kari"));
    // R3: the pick resets the view; the head waits for the read, then names Ola.
    expect(pickDiscussUser("u2")).toEqual({ ok: true });
    expect(sub()).toBe(`· a turn in …'s discussion of this page`);
    await settle();
    await settle();
    expect(pageCard() === card).toBe(true);
    expect(sub()).toBe(subOf("Ola"));
    const input = card.querySelector<HTMLInputElement>("[data-sel-followup-input]")!;
    input.value = "Whose is this?";
    card.querySelector("form.wiki-sel-follow")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(posts.at(-1)).toMatchObject({ question: "Whose is this?", userId: "u2" });
    push!("turn", { turnId: "f3-t1", seq: 1, discussionId: "th-f3", userId: "u2", userName: "Ola", userPostable: true });
    await endTurn();
    expect(sub()).toBe(subOf("Ola"));
    // R4: another tab kept Per for the bot; 💬 Discuss again resets the view and reads as Per.
    localStorage.setItem("muninn-discuss-user-b-f3", "u3");
    expect(openDiscussPageCard(true)).toBe(true);
    await settle();
    await settle();
    expect(sub()).toBe(subOf("Per"));
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("PR 920 fix round 2 R2: the page card's head names the kept user K (R1) a send runs as, not the read's default user, while the view holds no thread", async () => {
  discussWiki = "w-r2-kept";
  // Another tab kept Per for the bot; the engine does not take a posted id
  // (userPostable false), so the read names its default user Kari and no
  // thread; the users it lists name Per.
  localStorage.setItem("muninn-discuss-bot-w-r2-kept", "b-r2");
  localStorage.setItem("muninn-discuss-user-b-r2", "u3");
  const users = [{ id: "u1", name: "Kari" }, { id: "u3", name: "Per" }];
  threadRead = () => json({ userId: "u1", userName: "Kari", userPostable: false, userChoosable: true, users, bot: "b-r2", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
  try {
    renderPageWithHead();
    await settle();
    openPageCard({ focus: true });
    await settle();
    await settle();
    expect(discussRunsAsHere()).toEqual({ state: "user", userId: "u3", name: "Per" });
    expect(pageCard()?.querySelector(".wiki-sel-card-sub")?.textContent).toBe("· a turn in Per's discussion of this page");
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("PR 920 fix round 2 R3: a read's refusal stands in the page card's head in the user's place, never «…»", async () => {
  discussWiki = "w-r3-refused";
  threadRead = () => json({ error: "down" }, 503);
  try {
    renderPageWithHead();
    await settle();
    openPageCard({ focus: true });
    await settle();
    await settle();
    expect(discussRunsAsHere()).toEqual({ state: "refused", text: "down" });
    expect(pageCard()?.querySelector(".wiki-sel-card-sub")?.textContent).toBe("· down");
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("PR 920 fix round 1 F2: the page card reopened folded (a reload's memo) previews its current edit only once unfolded", async () => {
  discussWiki = "w-f2-fold";
  threadRead = () => json(editThreadBody("f2-fold-edit", "th-fold", { userId: "u1", userName: "Kari" }));
  try {
    await withPreviews(async (previews) => {
      for (const x of Array.from(document.querySelectorAll<HTMLElement>("#articleWrap .wiki-sel-card [data-sel-card-close]"))) x.click();
      await settle();
      renderPageWithHead();
      await settle();
      loadDiscussThread(false);
      await settle();
      const card = openPageCard({ collapsed: true })!;
      await settle();
      expect(card.hasAttribute("data-sel-collapsed")).toBe(true);
      expect(card.getAttribute("data-sel-turns")).toBe("s:f2-fold-edit");
      expect(previews).toEqual([]);
      card.querySelector<HTMLElement>("[data-sel-card-collapse]")!.click();
      await settle();
      expect(previews).toEqual(["f2-fold-edit"]);
    });
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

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

test("PR 920 fix round 1 G3: a question typed into the page card while its own first turn still streams gets the reason under the box, not a silent disabled Send; the reason goes when the turn ends", async () => {
  discussWiki = "w-g3-page";
  threadRead = whoNoThread;
  try {
    renderPageWithHead();
    await settle();
    const card = openPageCard({ focus: true })!;
    await settle();
    const box = cardBox(card);
    box.input.value = "First question?";
    submitBox(card);
    await settle();
    push!("turn", { turnId: "g3-t1", seq: 1, discussionId: "th-g3" });
    push!("delta", { text: "The answer so far, Read: a file" });
    await settle();
    // Its own turn streams: Send waits; an empty box says nothing (the card shows the stream).
    expect(box.send.disabled).toBe(true);
    expect(box.msg.textContent).toBe("");
    typeInBox(box.input, "And where is that date read?");
    await settle();
    expect(box.send.disabled).toBe(true);
    expect(box.msg.textContent).toContain("turn still running");
    push!("done", { answer: "The answer.", proposedEdit: null });
    close!();
    await settle();
    expect(box.send.disabled).toBe(false);
    expect(box.msg.textContent).toBe("");
    expect(box.input.value).toBe("And where is that date read?");
  } finally {
    discussWiki = "w";
    threadRead = null;
    localStorage.clear();
  }
});

test("PR 920 fix round 1 H1: while turn 2 of the page card streams, turn 1 keeps its nodes: a selection in its answer and its «⧉ Copy answer» survive the repaints; the streaming turn's question stays the same node", async () => {
  discussWiki = "w-h1-page";
  const old = { id: "h1-old", discussionId: "thread-h1", seq: 1, selection: null, question: "First question?", answer: "The first answer.", endState: "done", error: null, toolCalls: [], proposedEdit: null, editAppliedAt: null, createdAt: 1 };
  const messages = [{ id: "m-h1", role: "user", content: old.question, createdAt: 1, turn: old }, { id: "a-h1", role: "assistant", content: old.answer, createdAt: 1, turn: null }];
  threadRead = () => json({ userId: "u1", userName: "Kari", userPostable: true, userChoosable: false, users: [], bot: "b", thread: { id: "thread-h1", name: "wiki: f", createdAt: 1 }, messages, closed: [], closedTotal: 0, oneShot: [] });
  try {
    renderPageWithHead();
    await settle();
    const card = openPageCard({ focus: true })!;
    await settle();
    const turns = () => Array.from(card.querySelectorAll(".wiki-sel-turn"));
    expect(turns().length).toBe(1);
    const box = cardBox(card);
    box.input.value = "Second question?";
    submitBox(card);
    await settle();
    push!("turn", { turnId: "h1-new", seq: 2, discussionId: "thread-h1" });
    push!("delta", { text: "Part one" });
    await settle();
    expect(turns().length).toBe(2);
    const first = turns()[0]!;
    const copy = first.querySelector("[data-sel-copy-answer]")!;
    const text = first.querySelector(".wiki-discuss-answer")!.firstChild!;
    const q2 = turns()[1]!.querySelector(".wiki-sel-turn-q")!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 9);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    push!("delta", { text: " and part two" });
    await settle();
    expect(turns()[1]!.querySelector(".wiki-discuss-answer")?.textContent).toContain("part two");
    expect(turns()[0] === first).toBe(true);
    expect(copy.isConnected).toBe(true);
    expect(text.isConnected).toBe(true);
    expect(sel.toString()).toBe("The first");
    expect(turns()[1]!.querySelector(".wiki-sel-turn-q") === q2).toBe(true);
    await endTurn();
  } finally {
    discussWiki = "w";
    threadRead = null;
    window.getSelection()?.removeAllRanges();
  }
});

test("PR 920 fix round 1 H2: an explainer page has no page card (the plan's edge case): 💬 Discuss there opens none, and «Ask here» on the whole page is not offered", async () => {
  discussWiki = "w-h2-explainer";
  threadRead = whoNoThread;
  try {
    document.getElementById("articleWrap")!.innerHTML = `<div class="wiki-article-head"><h1>Explainer</h1></div><iframe class="wiki-explainer-frame"></iframe>`;
    setDiscussAgentEnabled(true);
    await settle();
    expect(openDiscussPageCard(true)).toBe(false);
    // Compare by identity flag: a failing toBeNull on a happy-dom node hangs its diff printer.
    expect(openPageCard({ focus: true }) === null).toBe(true);
    expect(pageCard() === null).toBe(true);
    // The whole-page question is refused before any turn starts.
    const n = posts.length;
    expect(askInDiscuss("What is this explainer for?", null)).toContain("no whole-page discussion");
    expect(posts.length).toBe(n);
    expect(pageCard() === null).toBe(true);
  } finally {
    discussWiki = "w";
    threadRead = null;
    renderPage();
  }
});
