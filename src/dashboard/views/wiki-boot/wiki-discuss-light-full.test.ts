/**
 * Discuss v3 P5, fix round 1: the light read (`?who=1`, at page open) holds
 * the live thread's id and turns as a snapshot; the full read (the tab shown)
 * outranks it. One test per ordering of the two reads and what can happen
 * between them (the table in `mergeThreadTurns`' doc comment):
 *
 *   light only · light then full · full then light · light, a live turn here,
 *   full · light, thread closed elsewhere, full · light with a running turn,
 *   full with it done · light, a pick, full · auth on with the default user
 *   moved between the reads · a card shown previews, a page render does not.
 *
 * Own process: it installs happy-dom's globals and wires the tab's document
 * listeners once, so it is alone in its `bun test` link.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { DISCUSS_ASK_BTN_ID, DISCUSS_INPUT_ID, discussionHere, initDiscussTab, pickDiscussUser, previewDiscussCard, setDiscussAgentEnabled } from "../components/wiki-discuss-tab.ts";
import { discussTabBodyHtml } from "../components/wiki-discuss-tab-view.ts";

const g = globalThis as unknown as Record<string, unknown>;
const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const saved = new Map<string, PropertyDescriptor | undefined>();
const realFetch = globalThis.fetch;
let rel = "plans/start.mdx";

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
  initDiscussTab({ wiki: () => "w", relPath: () => rel, switchTab: () => {} });
});

afterAll(() => {
  globalThis.fetch = realFetch;
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
  saved.clear();
});

let page = 0;
beforeEach(() => {
  rel = `plans/p${++page}.mdx`; // a fresh discussion view per test
  document.body.innerHTML = `<button data-conntab="discuss" hidden>Discuss</button>${discussTabBodyHtml()}`;
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const flush = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 10; i++) await flush();
  await new Promise((r) => setTimeout(r, 20));
};
const showTab = () => document.querySelector('[data-conntab="discuss"]')!.classList.add("active");
const renderPage = () => setDiscussAgentEnabled(true);
const liveTurnKeys = () => Array.from(document.querySelectorAll<HTMLElement>(".wiki-discuss-turns [data-turn-key]")).map((e) => e.dataset.turnKey);
const turnsText = () => document.querySelector(".wiki-discuss-turns")?.textContent ?? "";
const ask = (q: string) => {
  (document.getElementById(DISCUSS_INPUT_ID) as HTMLTextAreaElement).value = q;
  (document.getElementById(DISCUSS_ASK_BTN_ID) as HTMLButtonElement).click();
};

/** A stored thread: a question message carrying its ledger row, and its answer. */
function storedPair(thread: string, turnId: string, seq: number, question: string, o: { answer?: string; endState?: string; edit?: boolean } = {}) {
  const endState = o.endState ?? "done";
  const answer = o.answer ?? (endState === "done" ? `Answer ${seq}.` : "");
  const row = { id: turnId, discussionId: thread, seq, selection: null, question, answer, endState, error: null, toolCalls: [], proposedEdit: o.edit ? { before: "old", after: "new" } : null, editAppliedAt: null, createdAt: seq };
  const q = { id: crypto.randomUUID(), role: "user", content: question, createdAt: seq * 2, turn: row };
  const a = { id: crypto.randomUUID(), role: "assistant", content: answer, createdAt: seq * 2 + 1, turn: null };
  return endState === "done" ? [q, a] : [q];
}

const who = (bot: string, user = "kari", extra: Record<string, unknown> = {}) => ({ userId: user, userName: user, userPostable: true, userChoosable: false, users: [], bot, ...extra });
const full = (bot: string, thread: string | null, messages: unknown[], closed: unknown[] = [], extra: Record<string, unknown> = {}) =>
  json({ ...who(bot), thread: thread ? { id: thread, name: "wiki: x", createdAt: 1 } : null, messages, closed, closedTotal: closed.length, oneShot: [], ...extra });

interface Seen {
  light: number;
  full: number;
  applies: string[];
  posts: Record<string, unknown>[];
}

/** The fake server: `light`/`fullRead` answer the two reads; POSTs are recorded and refused. */
function serve(light: () => Response | Promise<Response>, fullRead: () => Response | Promise<Response>, post?: (body: Record<string, unknown>) => Response): Seen {
  const seen: Seen = { light: 0, full: 0, applies: [], posts: [] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/wiki/discuss/thread?") && url.includes("who=1")) {
      seen.light++;
      return light();
    }
    if (url.startsWith("/api/wiki/discuss/thread?")) {
      seen.full++;
      return fullRead();
    }
    if (url.startsWith("/api/wiki/discuss/apply")) {
      seen.applies.push(String(init?.body));
      return json({ error: "no preview here" }, 409);
    }
    if (url === "/api/wiki/discuss") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      seen.posts.push(body);
      return post ? post(body) : json({ error: "stop here" }, 429);
    }
    return json({}, 404);
  }) as typeof fetch;
  return seen;
}

test("light only: the page's turns and thread are held at page open; a page render posts no edit preview (1c)", async () => {
  const T1 = crypto.randomUUID();
  const turn = crypto.randomUUID();
  const seen = serve(
    () => json({ ...who("b-light"), thread: { id: T1 }, messages: storedPair(T1, turn, 1, "Edit?", { edit: true }) }),
    () => json({}, 500),
  );
  renderPage();
  await settle();
  renderPage(); // a second render of the same page, tab still hidden
  await settle();
  const d = discussionHere()!;
  expect(seen.light).toBe(1);
  expect(seen.full).toBe(0);
  expect(d.discussionId).toBe(T1);
  expect(d.turns.map((t) => t.turnId)).toEqual([turn]);
  expect(seen.applies).toEqual([]);
  expect(d.turns[0]!.edit).toBeNull();
});

test("light then full, same thread: one copy of each turn, the thread kept, the edit previewed once the tab shows it", async () => {
  const T1 = crypto.randomUUID();
  const turn = crypto.randomUUID();
  const seen = serve(
    () => json({ ...who("b-same"), thread: { id: T1 }, messages: storedPair(T1, turn, 1, "Edit?", { edit: true }) }),
    () => full("b-same", T1, storedPair(T1, turn, 1, "Edit?", { edit: true })),
  );
  renderPage();
  await settle();
  const held = discussionHere()!.turns[0]!;
  showTab();
  renderPage();
  await settle();
  const d = discussionHere()!;
  expect(seen.full).toBe(1);
  expect(d.discussionId).toBe(T1);
  expect(liveTurnKeys()).toEqual([`s:${turn}`]);
  // Refreshed in place: the object the cards and a preview in flight hold.
  expect(d.turns[0]).toBe(held);
  expect(d.turns[0]!.fromLight).toBeUndefined();
  expect(seen.applies).toHaveLength(1);
  expect(JSON.parse(seen.applies[0]!)).toEqual({ turnId: turn, preview: true });
});

test("full then light: the tab shown at the first render reads in full; the light read never runs", async () => {
  const T1 = crypto.randomUUID();
  const turn = crypto.randomUUID();
  const seen = serve(
    () => json({ ...who("b-first"), thread: { id: T1 }, messages: storedPair(T1, turn, 1, "First?") }),
    () => full("b-first", T1, storedPair(T1, turn, 1, "First?")),
  );
  showTab();
  renderPage();
  await settle();
  renderPage();
  await settle();
  expect(seen.full).toBe(1);
  expect(seen.light).toBe(0);
  expect(liveTurnKeys()).toEqual([`s:${turn}`]);
  expect(discussionHere()!.turns[0]!.fromLight).toBeUndefined();
});

test("light, then a turn this tab runs, then the full read: the live turn is kept, nothing doubles, the thread is the one the turn ran on", async () => {
  const T1 = crypto.randomUUID();
  const turn1 = crypto.randomUUID();
  const turn2 = crypto.randomUUID();
  const enc = new TextEncoder();
  let releaseFull: () => void = () => {};
  const fullHeld = new Promise<void>((r) => (releaseFull = r));
  const seen = serve(
    () => json({ ...who("b-live"), thread: { id: T1 }, messages: storedPair(T1, turn1, 1, "First?") }),
    async () => {
      await fullHeld; // lands after the turn ended
      return full("b-live", T1, [...storedPair(T1, turn1, 1, "First?"), ...storedPair(T1, turn2, 2, "Second?", { answer: "Two." })]);
    },
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(enc.encode(`event: turn\ndata: ${JSON.stringify({ turnId: turn2, seq: 2, discussionId: T1, userId: "kari", userPostable: true })}\n\n`));
            c.enqueue(enc.encode(`event: done\ndata: ${JSON.stringify({ answer: "Two.", proposedEdit: null })}\n\n`));
            c.enqueue(enc.encode(`event: end\ndata: {}\n\n`));
            c.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
  );
  renderPage();
  await settle();
  showTab();
  ask("Second?"); // starts the full read (held) and the turn
  await settle();
  const live = discussionHere()!.turns.find((t) => t.turnId === turn2)!;
  releaseFull();
  await settle();
  const d = discussionHere()!;
  expect(seen.posts.map((p) => p.discussionId)).toEqual([T1]);
  expect(d.discussionId).toBe(T1);
  expect(d.turns.map((t) => t.turnId)).toEqual([turn1, turn2]);
  expect(d.turns[1]).toBe(live);
  expect(liveTurnKeys()).toHaveLength(2);
});

test("light holds T1, T1 is closed elsewhere, then the full read: T1 leaves the live list and the discussion id; the next asks start a new thread (1a)", async () => {
  const T1 = crypto.randomUUID();
  const turn = crypto.randomUUID();
  const pair = storedPair(T1, turn, 1, "First?");
  const seen = serve(
    () => json({ ...who("b-closed"), thread: { id: T1 }, messages: pair }),
    () => full("b-closed", null, [], [{ id: T1, name: "wiki: x", createdAt: 1, closedAt: 3, messages: pair.map((m) => ({ ...m, turn: null })), messageTotal: 2 }]),
    (body) => (body.discussionId === T1 ? json({ error: "that discussion was closed (Start over)", reason: "closed" }, 409) : json({ error: "stop here" }, 429)),
  );
  renderPage();
  await settle();
  expect(discussionHere()!.discussionId).toBe(T1);
  showTab();
  renderPage();
  await settle();
  const d = discussionHere()!;
  expect(d.discussionId).toBeNull();
  expect(liveTurnKeys()).toEqual([]);
  expect(document.querySelector(`[data-earlier-thread="${T1}"]`)).not.toBeNull();
  ask("Second?");
  await settle();
  ask("Third?");
  await settle();
  expect(seen.posts.map((p) => p.discussionId ?? null)).toEqual([null, null]);
});

test("a turn running at page open, done when the tab is shown: the tab and the turn say its answer, not «reload» (1b)", async () => {
  const T1 = crypto.randomUUID();
  const turn = crypto.randomUUID();
  serve(
    () => json({ ...who("b-run"), thread: { id: T1 }, messages: storedPair(T1, turn, 1, "First?", { endState: "running" }) }),
    () => full("b-run", T1, storedPair(T1, turn, 1, "First?", { answer: "Six." })),
  );
  renderPage();
  await settle();
  expect(discussionHere()!.turns[0]!.state).toBe("dropped");
  showTab();
  renderPage();
  await settle();
  const t = discussionHere()!.turns;
  expect(t).toHaveLength(1);
  expect(t[0]!.state).toBe("done");
  expect(t[0]!.text).toBe("Six.");
  expect(t[0]!.message).toBeNull();
  expect(turnsText()).toContain("Six.");
  expect(turnsText()).not.toMatch(/reload/i);
});

test("light, then a pick, then the full read: only the picked user's thread and turns", async () => {
  const T1 = crypto.randomUUID();
  const T2 = crypto.randomUUID();
  const turn1 = crypto.randomUUID();
  const turn2 = crypto.randomUUID();
  const users = [
    { id: "kari", name: "Kari" },
    { id: "ola", name: "Ola" },
  ];
  serve(
    () => json({ ...who("b-pick", "kari", { userChoosable: true, users }), thread: { id: T1 }, messages: storedPair(T1, turn1, 1, "Kari's?") }),
    () => json({ ...who("b-pick", "ola", { userChoosable: true, users }), thread: { id: T2, name: "x", createdAt: 1 }, messages: storedPair(T2, turn2, 1, "Ola's?"), closed: [], closedTotal: 0, oneShot: [] }),
  );
  renderPage();
  await settle();
  expect(pickDiscussUser("ola")).toEqual({ ok: true });
  await settle();
  const d = discussionHere()!;
  expect(d.userId).toBe("ola");
  expect(d.discussionId).toBe(T2);
  expect(d.turns.map((t) => t.turnId)).toEqual([turn2]);
});

test("auth on (no users listed): the default user moved between the reads, so the full read's user has no live thread: the light read's thread and turns go", async () => {
  const T9 = crypto.randomUUID();
  const turn = crypto.randomUUID();
  // An authenticating instance: `users` empty, not choosable; the light read
  // named u9 (not postable), the full read the moved default u8.
  const seen = serve(
    () => json({ userId: "u9", userName: "u9", userPostable: false, userChoosable: false, users: [], bot: "b-auth", thread: { id: T9 }, messages: storedPair(T9, turn, 1, "u9's?") }),
    () => json({ userId: "u8", userName: "u8", userPostable: false, userChoosable: false, users: [], bot: "b-auth", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] }),
  );
  renderPage();
  await settle();
  expect(discussionHere()!.discussionId).toBe(T9);
  showTab();
  renderPage();
  await settle();
  const d = discussionHere()!;
  expect(d.userId).toBe("u8");
  expect(d.discussionId).toBeNull();
  expect(d.turns).toEqual([]);
  ask("Mine?");
  await settle();
  expect(seen.posts).toHaveLength(1);
  expect(seen.posts[0]!.discussionId).toBeUndefined();
  expect(seen.posts[0]!.userId).toBeUndefined();
});

test("a card shown with the current turn previews its edit; one with another turn does not (1c, the card side)", async () => {
  const T1 = crypto.randomUUID();
  const turn1 = crypto.randomUUID();
  const turn2 = crypto.randomUUID();
  const seen = serve(
    () => json({ ...who("b-card"), thread: { id: T1 }, messages: [...storedPair(T1, turn1, 1, "Old?", { edit: true }), ...storedPair(T1, turn2, 2, "New?", { edit: true })] }),
    () => json({}, 500),
  );
  renderPage();
  await settle();
  previewDiscussCard([`s:${turn1}`]);
  await settle();
  expect(seen.applies).toEqual([]);
  previewDiscussCard([`s:${turn2}`]);
  await settle();
  expect(seen.applies.map((b) => JSON.parse(b))).toEqual([{ turnId: turn2, preview: true }]);
});

test("a light-read turn the reader acted on here (Discard) is kept by a full read that no longer lists it; its untouched sibling goes", async () => {
  const T1 = crypto.randomUUID();
  const turn1 = crypto.randomUUID();
  const turn2 = crypto.randomUUID();
  serve(
    () => json({ ...who("b-acted"), thread: { id: T1 }, messages: [...storedPair(T1, turn1, 1, "Old?"), ...storedPair(T1, turn2, 2, "Edit?", { edit: true })] }),
    () => full("b-acted", null, []),
  );
  renderPage();
  await settle();
  previewDiscussCard([`s:${turn2}`]); // the card shown: its preview is refused here
  await settle();
  const btn = document.createElement("button");
  btn.dataset.discussDiscard = `s:${turn2}`;
  document.body.appendChild(btn);
  btn.click();
  await settle();
  expect(discussionHere()!.turns[1]!.edit?.state).toBe("discarded");
  showTab();
  renderPage();
  await settle();
  const d = discussionHere()!;
  expect(d.discussionId).toBeNull();
  expect(d.turns.map((t) => t.turnId)).toEqual([turn2]);
  expect(d.turns[0]!.edit?.state).toBe("discarded");
});
