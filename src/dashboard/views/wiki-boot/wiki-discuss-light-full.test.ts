/**
 * Discuss v3 P5: the light read (`?who=1`, at page open) holds the live
 * thread's turns and id as display data (the Explained tab, the marks, a card
 * reopened after a reload); the full read (the tab shown) outranks it. Since
 * fix round 2 (the class check) the light read never writes the id a send
 * posts, and the `cell:` table at the end walks every ordering of the reads,
 * the sends and the resets (`settleLightTurns`' doc comment).
 *
 * Own process: it installs happy-dom's globals and wires the tab's document
 * listeners once, so it is alone in its `bun test` link.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { currentTurn } from "../components/wiki-discuss-state.ts";
import { DISCUSS_ASK_BTN_ID, DISCUSS_INPUT_ID, discussionHere, discussPopOutHrefHere, discussTurnForCard, initDiscussTab, pickDiscussUser, previewDiscussCard, setDiscussAgentEnabled, startInlineTurn } from "../components/wiki-discuss-tab.ts";
import { DISCUSS_START_OVER_ID, discussTabBodyHtml } from "../components/wiki-discuss-tab-view.ts";
import { explainedGroups } from "../components/wiki-explained-model.ts";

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

test("light only: the page's turns and thread are held at page open as display data (no id a send posts); a page render posts no edit preview (1c)", async () => {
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
  expect(d.discussionId).toBeNull();
  expect(d.lightThreadId).toBe(T1);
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

test("light, then a turn this tab runs, then the full read: the send posts no id, the live turn is kept, nothing doubles, the thread is the one the turn ran on", async () => {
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
  expect(seen.posts.map((p) => p.discussionId)).toEqual([undefined]);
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
  expect(discussionHere()!.discussionId).toBeNull();
  expect(discussionHere()!.lightThreadId).toBe(T1);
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
  expect(discussionHere()!.discussionId).toBeNull();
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

test("a light-read turn the reader acted on here (Discard) goes with its sibling when the full read has no live thread: a closed thread's turns are «Earlier»", async () => {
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
  expect(d.turns).toEqual([]);
});

// ── Fix round 2, the class check: the light read writes display data only ──
//
// The invariant: the identity a send posts (`discussionId`) is written by a
// full read, this tab's own `turn` event, a pick/reset or this tab's Start
// over, never by a light read; and once the thread the view posts to is
// known (a full read, or a `turn` event), no turn of another thread is left
// in `turns`. One row per cell: what each POST carried, the thread the view
// posts to afterwards, `currentTurn`, and what the Explained tab lists.

interface Row {
  id: string;
  question: string;
  seq: number;
  selection?: string | null;
  origin?: string | null;
  edit?: boolean;
  tools?: boolean;
}

/** A fake engine and thread store: reads list the live thread of the world's
 *  user; a POST with no `discussionId` runs on the live thread (a new one when
 *  none is live), as `discuss-engine.ts` does; a closed id is refused 409
 *  `closed`, an origin not on the thread 409 `origin`. */
class World {
  live: string | null = null;
  rows = new Map<string, Row[]>();
  closed = new Set<string>();
  labels = new Map<string, string>();
  user = "kari";
  postable = true;
  /** The user a POST with no `userId` runs as (the engine's default). */
  defaultUser: string | null = null;
  bot: string;
  lightMode: "ok" | 403 = "ok";
  fullMode: "ok" | 500 | 0 | 403 | 409 = "ok";
  fullGate: Promise<void> | null = null;
  applyGate: Promise<void> | null = null;
  /** `lost`: the answer does not arrive (a 502 with no body); `applied`: a preview says the edit is in the page. */
  applyAnswer: "ok" | "lost" = "ok";
  previewAnswer: "ok" | "lost" | "applied" = "ok";
  posts: Record<string, unknown>[] = [];
  statuses: number[] = [];
  applies: Record<string, unknown>[] = [];
  closes = 0;
  light = 0;
  full = 0;
  private fresh = 0;
  constructor(bot: string) {
    this.bot = bot;
  }
  thread(label: string, rows: { label: string; question: string; selection?: string; edit?: boolean; tools?: boolean }[] = [], live = true): string {
    const id = crypto.randomUUID();
    this.labels.set(id, label);
    this.rows.set(
      id,
      rows.map((r, i) => {
        const tid = crypto.randomUUID();
        this.labels.set(tid, r.label);
        return { id: tid, question: r.question, seq: i + 1, selection: r.selection ?? null, edit: r.edit, tools: r.tools };
      }),
    );
    if (live) this.live = id;
    return id;
  }
  id(label: string): string {
    for (const [id, l] of this.labels) if (l === label) return id;
    throw new Error(`no ${label}`);
  }
  label(id: unknown): string | null {
    return typeof id === "string" ? (this.labels.get(id) ?? `?${id.slice(0, 4)}`) : null;
  }
  closeElsewhere(thread: string): void {
    this.closed.add(thread);
    if (this.live === thread) this.live = null;
  }
  private messages(thread: string | null) {
    if (!thread) return [];
    return (this.rows.get(thread) ?? []).flatMap((r) => {
      const row = {
        id: r.id,
        discussionId: thread,
        seq: r.seq,
        selection: r.selection ?? null,
        passage: r.selection ? { before: "", after: "" } : null,
        originTurnId: r.origin ?? null,
        question: r.question,
        answer: `Answer ${r.seq}.`,
        endState: "done",
        error: null,
        toolCalls: r.tools ? [{ name: "Read", input: "x" }] : [],
        proposedEdit: r.edit ? { before: "old", after: "new" } : null,
        editAppliedAt: null,
        createdAt: r.seq,
      };
      return [
        { id: crypto.randomUUID(), role: "user", content: r.question, createdAt: r.seq * 2, turn: row },
        { id: crypto.randomUUID(), role: "assistant", content: row.answer, createdAt: r.seq * 2 + 1, turn: null },
      ];
    });
  }
  private whoBody() {
    return { userId: this.user, userName: this.user, userPostable: this.postable, userChoosable: false, users: [], bot: this.bot };
  }
  serve(): void {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/wiki/discuss/thread?") && url.includes("who=1")) {
        this.light++;
        if (this.lightMode !== "ok") return json({ error: "not for you" }, this.lightMode);
        return json({ ...this.whoBody(), thread: this.live ? { id: this.live } : null, messages: this.messages(this.live) });
      }
      if (url.startsWith("/api/wiki/discuss/thread?")) {
        this.full++;
        if (this.fullGate) await this.fullGate;
        if (this.fullMode === 0) throw new TypeError("network");
        if (this.fullMode !== "ok") return json({ error: "refused here", reason: this.fullMode === 409 ? "other-bot" : undefined }, this.fullMode);
        const closed = [...this.closed].map((id) => ({ id, name: "wiki: x", createdAt: 1, closedAt: 2, messages: [], messageTotal: 0 }));
        return json({ ...this.whoBody(), thread: this.live ? { id: this.live, name: "wiki: x", createdAt: 1 } : null, messages: this.messages(this.live), closed, closedTotal: closed.length, oneShot: [] });
      }
      if (url === "/api/wiki/discuss/thread/close") {
        this.closes++;
        const { threadId } = JSON.parse(String(init?.body)) as { threadId: string };
        this.closeElsewhere(threadId);
        return json({ closed: true });
      }
      if (url.startsWith("/api/wiki/discuss/apply")) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        this.applies.push(body);
        if (body.preview) {
          if (this.previewAnswer === "lost") return new Response("", { status: 502 });
          if (this.previewAnswer === "applied") return json({ error: "applied already", reason: "applied" }, 409);
          return json({ ok: true, before: "old", after: "new", beforeCtx: "", afterCtx: "", fromLine: 1, toLine: 1, baseHash: "b", previewHash: "p", findings: [] });
        }
        if (this.applyGate) await this.applyGate;
        if (this.applyAnswer === "lost") return new Response("", { status: 502 });
        return json({ ok: true, committed: false });
      }
      if (url === "/api/wiki/discuss") return this.post(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return json({}, 404);
    }) as typeof fetch;
  }
  private refuse(status: number, body: Record<string, unknown>): Response {
    this.statuses.push(status);
    return json(body, status);
  }
  private post(body: Record<string, unknown>): Response {
    this.posts.push(body);
    if (typeof body.userId !== "string" && this.defaultUser) this.user = this.defaultUser;
    let thread = typeof body.discussionId === "string" ? body.discussionId : this.live;
    if (typeof body.discussionId === "string" && this.closed.has(body.discussionId)) return this.refuse(409, { error: "that discussion was closed (Start over)", reason: "closed" });
    if (typeof body.originTurnId === "string") {
      const origin = thread ? this.rows.get(thread)?.find((r) => r.id === body.originTurnId && !r.origin && r.selection) : undefined;
      if (!origin) return this.refuse(409, { error: "that turn does not start a passage's discussion on this thread; select the passage again to ask", reason: "origin" });
    }
    if (!thread) {
      thread = crypto.randomUUID();
      this.labels.set(thread, `N${++this.fresh}`);
      this.rows.set(thread, []);
      this.live = thread;
    }
    const rows = this.rows.get(thread)!;
    const row: Row = { id: crypto.randomUUID(), question: String(body.question), seq: rows.length + 1, selection: typeof body.selection === "string" ? body.selection : null, origin: typeof body.originTurnId === "string" ? body.originTurnId : null };
    this.labels.set(row.id, `${this.labels.get(thread)}#${row.seq}`);
    rows.push(row);
    this.statuses.push(200);
    const enc = new TextEncoder();
    const frames = [
      ["turn", { turnId: row.id, seq: row.seq, discussionId: thread, userId: this.user, userPostable: this.postable }],
      ["done", { answer: `Answer ${row.seq}.`, proposedEdit: null }],
      ["end", {}],
    ] as const;
    return new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          for (const [event, data] of frames) c.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          c.close();
        },
      }),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );
  }
}

/** A gate a test opens: the read or Apply it holds answers then. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open: () => void = () => {};
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

const cellPassage = { selection: "x", before: "", after: "", atStart: true, atEnd: true, heading: null } as never;
type Send = "inline" | "card" | "tab";
function send(w: World, kind: Send): void {
  if (kind === "inline") startInlineTurn("Explain?", cellPassage, null, "explore", {});
  else if (kind === "card") startInlineTurn("More?", cellPassage, null, "explore", { originTurnId: w.id("a1") });
  else {
    showTab();
    ask("Tab?");
  }
}
const pressOn = (attr: string, key: string) => {
  const btn = document.createElement("button");
  btn.setAttribute(attr, key);
  document.body.appendChild(btn);
  btn.click();
  btn.remove();
};

/** What a cell asserts. */
interface Outcome {
  /** Each POST: the thread label it carried (null: none), and its answer's status. */
  posts: [string | null, number][];
  /** The thread the view posts to afterwards (`discussionId`). */
  postsTo: string | null;
  /** `currentTurn`'s turn, by label (null: none). */
  current: string | null;
  /** The Explained tab's turns, by label: newest group first, oldest turn first in a group (whole-page turns share one). */
  explained: string[];
}
function outcome(w: World): Outcome {
  const d = discussionHere()!;
  return {
    posts: w.posts.map((p, i) => [w.label(p.discussionId), w.statuses[i] ?? -1]),
    postsTo: w.label(d.discussionId),
    current: w.label(currentTurn(d)?.turnId),
    explained: explainedGroups(d).flatMap((g) => g.turns.map((t) => w.label(t.turnId) ?? "(sending)")),
  };
}

/** The page opens on T1 (a card's first turn a1 on «x», then a whole-page a2
 *  with an edit): the light read holds them. */
async function openOnT1(w: World): Promise<string> {
  const T1 = w.thread("T1", [
    { label: "a1", question: "Explain?", selection: "x", tools: true },
    { label: "a2", question: "Edit?", edit: true },
  ]);
  w.serve();
  renderPage();
  await settle();
  return T1;
}

interface Cell {
  name: string;
  run(w: World): Promise<void>;
  want: Outcome;
}

const sendCells: Cell[] = (["inline", "card", "tab"] as Send[]).flatMap((kind): Cell[] => [
  {
    // T1 closed elsewhere after page open, no live thread; the full read is held until the send has answered.
    name: `${kind} send before any full read lands (light T1 closed elsewhere)`,
    async run(w) {
      const T1 = await openOnT1(w);
      w.closeElsewhere(T1);
      const g = gate();
      w.fullGate = g.wait;
      send(w, kind);
      await settle();
      // Before the full read lands: a `turn` event of another thread took every light turn out.
      if (kind !== "card") expect(discussionHere()!.turns.some((t) => t.fromLight)).toBe(false);
      g.open();
      await settle();
    },
    want:
      kind === "card"
        ? { posts: [[null, 409]], postsTo: null, current: null, explained: [] }
        : { posts: [[null, 200]], postsTo: "N1", current: "N1#1", explained: ["N1#1"] },
  },
  {
    name: `${kind} send after a failed full read (light T1 closed elsewhere)`,
    async run(w) {
      const T1 = await openOnT1(w);
      w.closeElsewhere(T1);
      w.fullMode = 500;
      showTab();
      renderPage();
      await settle();
      send(w, kind);
      await settle();
    },
    want:
      kind === "card"
        ? // The follow-up's origin is on no live thread: refused; the snapshot stays until a thread is known.
          { posts: [[null, 409]], postsTo: null, current: "a2", explained: ["a2", "a1"] }
        : { posts: [[null, 200]], postsTo: "N1", current: "N1#1", explained: ["N1#1"] },
  },
  {
    name: `${kind} send after a full read of another thread (T1 closed, T2 live)`,
    async run(w) {
      const T1 = await openOnT1(w);
      w.closeElsewhere(T1);
      w.thread("T2", [{ label: "b1", question: "B?" }]);
      showTab();
      renderPage();
      await settle();
      send(w, kind);
      await settle();
    },
    want: kind === "card" ? { posts: [["T2", 409]], postsTo: "T2", current: "b1", explained: ["b1"] } : { posts: [["T2", 200]], postsTo: "T2", current: "T2#2", explained: kind === "inline" ? ["T2#2", "b1"] : ["b1", "T2#2"] },
  },
]);

const eventCells: Cell[] = [
  {
    name: "light read only: display data, no id a send would post",
    async run(w) {
      await openOnT1(w);
      expect(discussionHere()!.lightThreadId).toBe(w.id("T1"));
      // «Open in chat» is display: it names the light read's thread.
      expect(new URL(discussPopOutHrefHere()!, "http://x").searchParams.get("thread")).toBe(w.id("T1"));
    },
    want: { posts: [], postsTo: null, current: "a2", explained: ["a2", "a1"] },
  },
  {
    name: "light, then the full read of the same thread",
    async run(w) {
      await openOnT1(w);
      showTab();
      renderPage();
      await settle();
    },
    want: { posts: [], postsTo: "T1", current: "a2", explained: ["a2", "a1"] },
  },
  {
    name: "light, then the full read of another thread: every light turn goes",
    async run(w) {
      const T1 = await openOnT1(w);
      w.closeElsewhere(T1);
      w.thread("T2", [{ label: "b1", question: "B?" }]);
      showTab();
      renderPage();
      await settle();
      expect(discussionHere()!.lightThreadId ?? null).toBeNull();
    },
    want: { posts: [], postsTo: "T2", current: "b1", explained: ["b1"] },
  },
  {
    name: "light, then a full read with no live thread",
    async run(w) {
      const T1 = await openOnT1(w);
      w.closeElsewhere(T1);
      showTab();
      renderPage();
      await settle();
      expect(discussPopOutHrefHere()).toBeNull();
    },
    want: { posts: [], postsTo: null, current: null, explained: [] },
  },
  ...([500, 0, 403, 409] as const).map(
    (mode): Cell => ({
      name: `light, then the full read ${mode === 500 || mode === 0 ? "fails" : "is refused"} (${mode}); a tab send on the still-live T1`,
      async run(w) {
        await openOnT1(w);
        w.fullMode = mode;
        showTab();
        renderPage();
        await settle();
        expect(discussionHere()!.load).toBe("failed");
        ask("Tab?");
        await settle();
      },
      // The send posts no id; the engine runs it on the live T1, so the snapshot stays beside it.
      want: { posts: [[null, 200]], postsTo: "T1", current: "T1#3", explained: ["a2", "T1#3", "a1"] },
    }),
  ),
  {
    name: "light refused, then the full read",
    async run(w) {
      w.lightMode = 403;
      await openOnT1(w);
      expect(discussionHere()!.turns).toEqual([]);
      showTab();
      renderPage();
      await settle();
    },
    want: { posts: [], postsTo: "T1", current: "a2", explained: ["a2", "a1"] },
  },
  {
    name: "light, a2's edit discarded here, then the full read of another thread (D2): the acted-on turn goes too",
    async run(w) {
      const T1 = await openOnT1(w);
      previewDiscussCard([`s:${w.id("a2")}`]);
      await settle();
      pressOn("data-discuss-discard", `s:${w.id("a2")}`);
      await settle();
      w.closeElsewhere(T1);
      w.thread("T2", [{ label: "b1", question: "B?", edit: true }]);
      w.applies.length = 0;
      showTab();
      renderPage();
      await settle();
      // T2's edit is the current one: previewed, Apply offered.
      expect(w.applies.map((a) => w.label(a.turnId))).toEqual(["b1"]);
      ask("Tab?");
      await settle();
    },
    want: { posts: [["T2", 200]], postsTo: "T2", current: "T2#2", explained: ["b1", "T2#2"] },
  },
  {
    name: "light, a2's edit discarded here, then the full read of the same thread: refreshed in place, still discarded",
    async run(w) {
      await openOnT1(w);
      previewDiscussCard([`s:${w.id("a2")}`]);
      await settle();
      pressOn("data-discuss-discard", `s:${w.id("a2")}`);
      await settle();
      const held = discussionHere()!.turns[1]!;
      showTab();
      renderPage();
      await settle();
      expect(discussionHere()!.turns[1]).toBe(held);
      expect(held.edit?.state).toBe("discarded");
    },
    want: { posts: [], postsTo: "T1", current: "a2", explained: ["a2", "a1"] },
  },
  {
    name: "light, a1's tools opened, its passage looked for (gone) and its handover tried, then the full read of the same thread: all kept",
    async run(w) {
      await openOnT1(w);
      pressOn("data-discuss-tools", `s:${w.id("a1")}`);
      pressOn("data-discuss-chip", `s:${w.id("a1")}`);
      pressOn("data-discuss-continue", `s:${w.id("a1")}`); // the fake answers 404: a failed handover
      await settle();
      const a1 = discussionHere()!.turns[0]!;
      expect([a1.toolsOpen, a1.passageGone, a1.handover?.state]).toEqual([true, true, "failed"]);
      showTab();
      renderPage();
      await settle();
      expect(discussionHere()!.turns[0]).toBe(a1);
      expect([a1.toolsOpen, a1.passageGone, a1.handover?.state]).toEqual([true, true, "failed"]);
    },
    want: { posts: [], postsTo: "T1", current: "a2", explained: ["a2", "a1"] },
  },
  {
    name: "light, a2's Apply in flight, then the full read of another thread: the card keeps the turn and its outcome",
    async run(w) {
      const T1 = await openOnT1(w);
      const key = `s:${w.id("a2")}`;
      previewDiscussCard([key]);
      await settle();
      const g = gate();
      w.applyGate = g.wait;
      pressOn("data-discuss-apply", key);
      await settle();
      w.closeElsewhere(T1);
      w.thread("T2", [{ label: "b1", question: "B?" }]);
      showTab();
      renderPage();
      await settle();
      expect(discussionHere()!.turns.some((t) => t.key === key)).toBe(false);
      expect(discussTurnForCard(key)).toMatchObject({ current: false, turn: { edit: { state: "applying" } } });
      g.open();
      await settle();
      expect(discussTurnForCard(key)?.turn.edit?.state).toBe("applied");
    },
    want: { posts: [], postsTo: "T2", current: "b1", explained: ["b1"] },
  },
  {
    name: "light, a2's Apply answer lost, then the full read of another thread: «Check again» on its card still settles it",
    async run(w) {
      const T1 = await openOnT1(w);
      const key = `s:${w.id("a2")}`;
      previewDiscussCard([key]);
      await settle();
      w.applyAnswer = "lost";
      w.previewAnswer = "lost";
      w.closeElsewhere(T1);
      w.thread("T2", [{ label: "b1", question: "B?" }]);
      // The outcome, not written to a card here, opens the tab: its full read finds T2.
      pressOn("data-discuss-apply", key);
      await settle();
      expect(w.full).toBe(1);
      expect(discussTurnForCard(key)?.turn.edit).toMatchObject({ state: "failed", retry: "lost" });
      expect(discussionHere()!.turns.some((t) => t.key === key)).toBe(false);
      w.previewAnswer = "applied";
      pressOn("data-discuss-repreview", key);
      await settle();
      expect(discussTurnForCard(key)?.turn.edit?.state).toBe("applied");
    },
    want: { posts: [], postsTo: "T2", current: "b1", explained: ["b1"] },
  },
  {
    name: "auth on (no users listed): a send before the full read, the default user moved: no id posted, the light turns go at its turn event",
    async run(w) {
      w.user = "u9";
      w.postable = false;
      await openOnT1(w);
      w.defaultUser = "u8";
      w.live = null; // u8 has no live thread on the page
      const g = gate();
      w.fullGate = g.wait;
      send(w, "inline");
      await settle();
      expect(w.posts[0]!.userId).toBeUndefined();
      expect(discussionHere()!.userId).toBe("u8");
      g.open();
      await settle();
    },
    want: { posts: [[null, 200]], postsTo: "N1", current: "N1#1", explained: ["N1#1"] },
  },
  {
    name: "full read holds T1, Start over elsewhere, then a card's first turn: 409 closed, the card closes, the thread read again",
    async run(w) {
      const T1 = await openOnT1(w);
      showTab();
      renderPage();
      await settle();
      w.closeElsewhere(T1);
      send(w, "inline");
      await settle();
      send(w, "inline");
      await settle();
    },
    want: { posts: [["T1", 409], [null, 200]], postsTo: "N1", current: "N1#1", explained: ["N1#1"] },
  },
  {
    name: "full read holds T1, Start over in this tab, then a send",
    async run(w) {
      await openOnT1(w);
      showTab();
      renderPage();
      await settle();
      (document.getElementById(DISCUSS_START_OVER_ID) as HTMLButtonElement).click();
      await settle();
      expect(w.closes).toBe(1);
      ask("Tab?");
      await settle();
    },
    want: { posts: [[null, 200]], postsTo: "N1", current: "N1#1", explained: ["N1#1"] },
  },
];

for (const cell of [...sendCells, ...eventCells]) {
  test(`cell: ${cell.name}`, async () => {
    const w = new World(`b-cell-${page}`);
    await cell.run(w);
    expect(outcome(w)).toEqual(cell.want);
  });
}
