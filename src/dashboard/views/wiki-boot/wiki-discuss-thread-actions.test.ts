/**
 * Discuss v2 PR 4, fix round 1 batch 2, and the user rules R1–R6 (#913): what
 * the page's discussion keeps across pages and reads.
 *
 * - A user picked after a `no-user` refusal is remembered with the wiki's bot,
 *   so the next page (a fresh discussion, as a new session has) reads and
 *   sends with that user instead of meeting the picker again.
 * - Whose thread a view holds follows R1–R6 (`wiki-discuss-tab.ts`).
 *
 * Since Discuss v3 P6 the pane's Discuss tab is gone: the reader's own show
 * is the page card opened from 💬 Discuss (`loadDiscussThread(true)`, R4), a
 * send is a card's (here the page card's form, `startInlineTurn` with no
 * passage), a pick is the who box's (`pickDiscussUser`), and the refusal's
 * users are the who box's (`discussWhoUsersHere`). The tab's own controls
 * (Delete under «Earlier discussions», «Start over», the «as ▾» menu and its
 * picker) went with it, and so did their tests; their homes are /chat's
 * thread header and the who box, tested there.
 *
 * Own process: it installs happy-dom's globals and wires the module's
 * document listeners once, so it is alone in its `bun test` link.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { discussionHere, discussRunsAsHere, discussTurnForCard, discussWhoUsersHere, initDiscussTab, loadDiscussThread, pickDiscussUser, previewDiscussCard, setDiscussAgentEnabled, startInlineTurn } from "../components/wiki-discuss-tab.ts";
import { beginPageEntry, enterView } from "../components/wiki-pane-view.ts";

const g = globalThis as unknown as Record<string, unknown>;
const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const saved = new Map<string, PropertyDescriptor | undefined>();
const realFetch = globalThis.fetch;

let wiki = "jarvis";
let relPath = "plans/a.mdx";
let route: (url: string, init?: RequestInit) => Response | Promise<Response> = () => json({}, 404);
const reads: string[] = [];
/** How many times an Apply asked the shell to render the page again (`deps.reload`). */
let reloads = 0;
let whoRoute: (url: string) => Response | Promise<Response> = () => json({ error: "no light read in this case" }, 503);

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
  g.confirm = () => true;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    // The page render's light read (Discuss v3 P1) is not one of the reads these
    // cases count: answered apart, inert by default (a refusal sets no user).
    if (url.startsWith("/api/wiki/discuss/thread?") && new URL(url, "http://x").searchParams.get("who") === "1") return whoRoute(url);
    if (url.startsWith("/api/wiki/discuss/thread?")) reads.push(url);
    return route(url, init);
  }) as typeof fetch;
  initDiscussTab({ wiki: () => wiki, relPath: () => relPath, reload: () => void reloads++ });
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
  await new Promise((r) => setTimeout(r, 20));
};

/** The page renders and the reader opens its page card (💬 Discuss: the full read, R4). */
async function openTab(): Promise<void> {
  setDiscussAgentEnabled(true);
  loadDiscussThread(true);
  await settle();
}
/** The name «Runs as» shows, or null while none is known. */
const runsName = (): string | null => {
  const r = discussRunsAsHere();
  return r.state === "user" ? r.name : null;
};
/** The questions of the view's turns, oldest first. */
const turnQuestions = (): string => (discussionHere()?.turns ?? []).map((t) => t.question).join(" | ");

const emptyThread = (userId: string, bot: string, closed: unknown[] = []) => ({ userId, bot, thread: null, messages: [], closed, closedTotal: closed.length, oneShot: [] });

test("a user picked after a no-user refusal is kept with the wiki's bot: the next page's thread read carries that user", async () => {
  wiki = "jarvis";
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  route = (url) => {
    if (!url.startsWith("/api/wiki/discuss/thread?")) return json({}, 404);
    const userId = new URL(url, "http://x").searchParams.get("userId");
    if (userId === "u1") return json(emptyThread("u1", "jarvis-bot"));
    return json({ error: "Pick a user", reason: "no-user", bot: "jarvis-bot", users: [{ id: "u1", name: "Kari" }] }, 422);
  };

  await openTab();
  // The refusal's users are the who box's to pick from.
  expect(discussWhoUsersHere()).toMatchObject({ users: [{ id: "u1", name: "Kari" }], choosable: true });
  expect(pickDiscussUser("u1")).toEqual({ ok: true });
  await settle();
  expect(new URL(reads.at(-1)!, "http://x").searchParams.get("userId")).toBe("u1");
  expect(localStorage.getItem("muninn-discuss-bot-jarvis")).toBe("jarvis-bot");

  // Another page of the same wiki: a fresh discussion, as a new session starts with.
  relPath = "plans/b.mdx";
  const before = reads.length;
  await openTab();
  expect(reads.length).toBe(before + 1);
  expect(new URL(reads.at(-1)!, "http://x").searchParams.get("userId")).toBe("u1");
  expect(discussionHere()!.userPick ?? null).toBe(null);
});

test("the bot a no-user refusal names is kept at once: a pick whose read then fails still reaches the next page", async () => {
  wiki = "mimir";
  relPath = "plans/d.mdx";
  reads.length = 0;
  localStorage.clear();
  route = (url) => {
    const userId = new URL(url, "http://x").searchParams.get("userId");
    if (userId === "u1") return json({ error: "boom" }, 500);
    return json({ error: "Pick a user", reason: "no-user", bot: "mimir-bot", users: [{ id: "u1", name: "Kari" }] }, 422);
  };
  await openTab();
  expect(localStorage.getItem("muninn-discuss-bot-mimir")).toBe("mimir-bot");
  pickDiscussUser("u1");
  await settle();
  relPath = "plans/e.mdx";
  await openTab();
  expect(new URL(reads.at(-1)!, "http://x").searchParams.get("userId")).toBe("u1");
});

test("a stale kept user is still dropped on unknown-user, and the picker returns", async () => {
  wiki = "jarvis";
  relPath = "plans/c.mdx";
  reads.length = 0;
  localStorage.clear();
  localStorage.setItem("muninn-discuss-bot-jarvis", "jarvis-bot");
  localStorage.setItem("muninn-discuss-user-jarvis-bot", "gone");
  route = (url) => {
    const userId = new URL(url, "http://x").searchParams.get("userId");
    // As the engine answers it: an unknown-user refusal names no bot (only no-user does).
    if (userId === "gone") return json({ error: "Unknown user", reason: "unknown-user", users: [{ id: "u1", name: "Kari" }] }, 422);
    return json({ error: "Pick a user", reason: "no-user", bot: "jarvis-bot", users: [{ id: "u1", name: "Kari" }] }, 422);
  };
  await openTab();
  expect(localStorage.getItem("muninn-discuss-user-jarvis-bot")).toBe(null);
  expect(discussWhoUsersHere().users.map((u) => u.id)).toEqual(["u1"]);
});

// ── Fix round 2: test-only pins ──────────────────────────────────────────

const readUser = (url: string) => new URL(url, "http://x").searchParams.get("userId");
const liveRow = (thread: string) => ({ ...emptyThread("kari", "ivar"), thread: { id: thread, name: "wiki: x", createdAt: 1 } });

/** Thread reads answered in order by `handlers` (the last repeats). */
function readsInOrder(handlers: ((url: string) => Response | Promise<Response>)[]): void {
  let n = 0;
  route = (url) => {
    if (url.startsWith("/api/wiki/discuss/thread?")) return handlers[Math.min(n++, handlers.length - 1)]!(url);
    return json({}, 404);
  };
}

test("the read retried after an unknown-user refusal is dropped when a newer read (a pick) started meanwhile", async () => {
  wiki = "s1";
  relPath = "plans/s1.mdx";
  localStorage.clear();
  localStorage.setItem("muninn-discuss-bot-s1", "ivar");
  localStorage.setItem("muninn-discuss-user-ivar", "gone");
  const STALE = crypto.randomUUID();
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  readsInOrder([
    (url) => (readUser(url) === "gone" ? json({ error: "Unknown user", reason: "unknown-user", users: [] }, 422) : json({}, 500)),
    async () => {
      await held; // the retry as the default user
      return json(liveRow(STALE));
    },
    () => json({ ...emptyThread("kari", "ivar"), userPostable: true }),
  ]);
  setDiscussAgentEnabled(true);
  loadDiscussThread(true); // read 1 refused, read 2 (the retry) held
  await settle();
  pickDiscussUser("kari"); // read 3: the newest
  await settle();
  release();
  await settle();
  expect(discussionHere()!.discussionId).toBeNull();
  expect(discussionHere()!.lightThreadId ?? null).toBeNull();
});

test("the read again for the bot's kept user (the wiki moved to another bot) is dropped when a newer read (a pick) started meanwhile", async () => {
  wiki = "s2";
  relPath = "plans/s2.mdx";
  localStorage.clear();
  localStorage.setItem("muninn-discuss-bot-s2", "old");
  localStorage.setItem("muninn-discuss-user-new", "u-new");
  const STALE = crypto.randomUUID();
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  readsInOrder([
    () => json(emptyThread("d", "new")),
    async () => {
      await held; // the re-read for the new bot's kept user
      return json({ ...liveRow(STALE), userId: "u-new", bot: "new" });
    },
    () => json(emptyThread("d", "new")),
  ]);
  setDiscussAgentEnabled(true);
  loadDiscussThread(true); // read 1 names the new bot; read 2 (for its kept user) held
  await settle();
  pickDiscussUser("d"); // read 3: the newest
  await settle();
  release();
  await settle();
  expect(discussionHere()!.discussionId).toBeNull();
  expect(discussionHere()!.userId).toBe("d");
});

test("a pick in the who box switches the page's discussion to another user's own thread: kept for the bot, read again, the other user's turns gone", async () => {
  wiki = "harbour";
  relPath = "plans/s.mdx";
  reads.length = 0;
  localStorage.clear();
  const users = [{ id: "popp", name: "Popp" }, { id: "rune", name: "Rune" }];
  const turnRow = (id: string, q: string) => ({ id, discussionId: `th-${id}`, seq: 1, selection: null, question: q, answer: "A.", endState: "done", error: null, toolCalls: [], proposedEdit: null, editAppliedAt: null, createdAt: 1 });
  route = (url) => {
    if (!url.startsWith("/api/wiki/discuss/thread?")) return json({}, 404);
    const userId = new URL(url, "http://x").searchParams.get("userId") ?? "popp";
    const name = users.find((u) => u.id === userId)!.name;
    const row = turnRow(userId, `${name}'s question`);
    return json({ userId, userName: name, userPostable: users.some((u) => u.id === userId), userChoosable: true, users, bot: "harbour-bot", thread: { id: `th-${userId}`, name: "t", createdAt: 1 }, messages: [{ id: `m-${userId}`, role: "user", content: row.question, createdAt: 1, turn: row }], closed: [], closedTotal: 0, oneShot: [] });
  };
  await openTab();
  expect(runsName()).toBe("Popp");
  expect(discussWhoUsersHere()).toMatchObject({ users, choosable: true, blocked: null });
  expect(turnQuestions()).toContain("Popp's question");
  expect(pickDiscussUser("rune")).toEqual({ ok: true });
  await settle();
  expect(new URL(reads.at(-1)!, "http://x").searchParams.get("userId")).toBe("rune");
  expect(localStorage.getItem("muninn-discuss-user-harbour-bot")).toBe("rune");
  expect(runsName()).toBe("Rune");
  expect(turnQuestions()).toContain("Rune's question");
  expect(turnQuestions()).not.toContain("Popp's question");
});

// ── PR 913 fix round 1 batch 1 ───────────────────────────────────────────

/** A thread read per user: Popp holds a live thread with a turn on every page, Rune none. */
function perUserReads(users = [{ id: "popp", name: "Popp" }, { id: "rune", name: "Rune" }]) {
  return (url: string) => {
    const q = new URL(url, "http://x").searchParams;
    const userId = q.get("userId") ?? "popp";
    const page = q.get("relPath")!;
    const name = users.find((u) => u.id === userId)?.name ?? userId;
    const row = { id: `${userId}-${page}`, discussionId: `th-${userId}-${page}`, seq: 1, selection: null, question: `${name}'s question on ${page}`, answer: "A.", endState: "done", error: null, toolCalls: [], proposedEdit: null, editAppliedAt: null, createdAt: 1 };
    const held = userId === "popp";
    return json({
      userId, userName: name, userPostable: users.some((u) => u.id === userId), userChoosable: true, users, bot: "f1-bot",
      thread: held ? { id: row.discussionId, name: "t", createdAt: 1 } : null,
      messages: held ? [{ id: `m-${row.id}`, role: "user", content: row.question, createdAt: 1, turn: row }] : [],
      closed: [], closedTotal: 0, oneShot: [],
    });
  };
}

test("F1: a user picked on another page of the wiki: back on a page read before, its discussion is that user's, and a turn never pairs one user's thread with another's id", async () => {
  wiki = "f1";
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  const posts: Record<string, unknown>[] = [];
  const threadRead = perUserReads();
  route = (url, init) => {
    if (url.startsWith("/api/wiki/discuss/thread?")) return threadRead(url);
    if (url === "/api/wiki/discuss" && init?.method === "POST") posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return json({ error: "stub" }, 404);
  };
  await openTab(); // page A: Popp's live thread
  expect(runsName()).toBe("Popp");
  relPath = "plans/b.mdx";
  await openTab(); // page B, then a pick of Rune there
  pickDiscussUser("rune");
  await settle();
  expect(runsName()).toBe("Rune");

  relPath = "plans/a.mdx";
  const before = reads.length;
  await openTab(); // back on page A
  expect(reads.slice(before).map((u) => new URL(u, "http://x").searchParams.get("userId"))).toEqual(["rune"]);
  expect(runsName()).toBe("Rune");
  expect(turnQuestions()).not.toContain("Popp's question");
  // Read once: opening the page card again reads nothing more.
  const after = reads.length;
  await openTab();
  expect(reads.length).toBe(after);
  // The next turn: Rune's id, and no thread of Popp's.
  startInlineTurn("Hello?", null, "explore");
  await settle();
  expect(posts.length).toBe(1);
  expect(posts[0]!.userId).toBe("rune");
  expect(posts[0]!.discussionId).toBeUndefined();
});

test("F5: a send refused unknown-user: the refusal's users are the who box's, and the refusal's user picked there is taken", async () => {
  wiki = "f5";
  relPath = "plans/r.mdx";
  reads.length = 0;
  localStorage.clear();
  const threadRead = perUserReads();
  route = (url, init) => {
    if (url.startsWith("/api/wiki/discuss/thread?")) return threadRead(url);
    if (url === "/api/wiki/discuss" && init?.method === "POST") return json({ error: "not a chat user", reason: "unknown-user", bot: "f1-bot", users: [{ id: "kari", name: "Kari" }] }, 422);
    return json({}, 404);
  };
  await openTab();
  startInlineTurn("Hello?", null, "explore");
  await settle();
  expect(discussWhoUsersHere()).toMatchObject({ users: [{ id: "kari", name: "Kari" }], choosable: true });
  const before = reads.length;
  pickDiscussUser("kari");
  await settle();
  expect(reads.slice(before).map((u) => new URL(u, "http://x").searchParams.get("userId"))).toEqual(["kari"]);
  expect(localStorage.getItem("muninn-discuss-user-f1-bot")).toBe("kari");
});

// ── PR 913 fix round 2 batch 1 ───────────────────────────────────────────

/** A POST answered with an SSE stream the test feeds. */
function heldStream() {
  const enc = new TextEncoder();
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  const res = new Response(new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
  return {
    res,
    push: (event: string, data: unknown) => ctl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
    end: () => ctl.close(),
  };
}

/** Popp holds a live thread (with a closed one under «Earlier discussions») on every page, Rune none; `failFor` reads answer 500. */
function d1Reads(failFor: Set<string>) {
  const users = [{ id: "popp", name: "Popp" }, { id: "rune", name: "Rune" }];
  return (url: string) => {
    const q = new URL(url, "http://x").searchParams;
    const userId = q.get("userId") ?? "popp";
    const page = q.get("relPath")!;
    if (failFor.has(`${userId}:${page}`)) return json({ error: "boom" }, 500);
    const name = users.find((u) => u.id === userId)!.name;
    const row = { id: `${userId}-${page}`, discussionId: `th-${userId}-${page}`, seq: 1, selection: null, question: `${name}'s question on ${page}`, answer: "A.", endState: "done", error: null, toolCalls: [], proposedEdit: null, editAppliedAt: null, createdAt: 1 };
    const held = userId === "popp";
    return json({
      userId, userName: name, userPostable: users.some((u) => u.id === userId), userChoosable: true, users, bot: "d-bot",
      thread: held ? { id: row.discussionId, name: "t", createdAt: 1 } : null,
      messages: held ? [{ id: `m-${row.id}`, role: "user", content: row.question, createdAt: 1, turn: row }] : [],
      closed: held ? [{ id: `closed-${page}`, name: "old", createdAt: 1, closedAt: 2, messages: [{ id: "c1", role: "user", content: "Popp's closed question", createdAt: 1 }], messageTotal: 1 }] : [],
      closedTotal: held ? 1 : 0,
      oneShot: [],
    });
  };
}

async function pickAs(userId: string): Promise<void> {
  pickDiscussUser(userId);
  await settle();
}

/** The page card's box: a whole-page question. */
async function askBox(text: string): Promise<void> {
  startInlineTurn(text, null, "explore");
  await settle();
}

test("D1: a user kept by another window while a page's turn runs: the follow-up after it stays on that thread and user; the page moves when shown next with no turn running", async () => {
  wiki = "d1";
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  const fail = new Set<string>();
  const threadRead = d1Reads(fail);
  const posts: Record<string, unknown>[] = [];
  let stream: ReturnType<typeof heldStream> | null = null;
  route = (url, init) => {
    if (url.startsWith("/api/wiki/discuss/thread?")) return threadRead(url);
    if (url === "/api/wiki/discuss" && init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      if (posts.length === 1) return (stream = heldStream()).res;
      return json({ error: "stub" }, 404);
    }
    return json({}, 404);
  };
  await openTab(); // page A, Popp's thread
  await askBox("First?");
  // First visit, nothing kept: the read's default user, paired with the thread
  // it read, and kept from then on (R1's adoption).
  expect(posts[0]).toMatchObject({ discussionId: "th-popp-plans/a.mdx", userId: "popp" });
  expect(localStorage.getItem("muninn-discuss-user-d-bot")).toBe("popp");
  stream!.push("turn", { turnId: "tA2", seq: 2, discussionId: "th-popp-plans/a.mdx", userId: "popp", userPostable: true });
  await settle();
  localStorage.setItem("muninn-discuss-user-d-bot", "rune"); // another window picked Rune
  const before = reads.length;
  await openTab(); // the page card opened on A while its turn runs: no switch
  expect(reads.length).toBe(before);
  stream!.push("done", { answer: "Done.", proposedEdit: null });
  stream!.end();
  await settle();
  expect(runsName()).toBe("Popp");
  await askBox("Follow-up?");
  expect(posts[1]).toMatchObject({ discussionId: "th-popp-plans/a.mdx", userId: "popp" });
  expect(runsName()).toBe("Popp");
  expect(turnQuestions()).toContain("Popp's question");

  // Shown again with no turn running: Rune's discussion. Its read fails here,
  // so nothing of Popp's is left: no name, no turns.
  fail.add("rune:plans/a.mdx");
  await openTab();
  expect(new URL(reads.at(-1)!, "http://x").searchParams.get("userId")).toBe("rune");
  expect(discussionHere()!.userName ?? null).toBe(null);
  expect(turnQuestions()).not.toContain("Popp's question");
});

test("D2a: a turn event for one user never writes the kept user back over one another window kept meanwhile", async () => {
  wiki = "d2";
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  const threadRead = d1Reads(new Set());
  let stream: ReturnType<typeof heldStream> | null = null;
  route = (url, init) => {
    if (url.startsWith("/api/wiki/discuss/thread?")) return threadRead(url);
    if (url === "/api/wiki/discuss" && init?.method === "POST") return (stream = heldStream()).res;
    return json({}, 404);
  };
  await openTab(); // page A
  await askBox("First?"); // its stream is open, no turn event yet
  localStorage.setItem("muninn-discuss-user-d-bot", "rune"); // another window
  // A's turn event names Popp: Rune stays kept.
  stream!.push("turn", { turnId: "tA2", seq: 2, discussionId: "th-popp-plans/a.mdx", userId: "popp", userPostable: true });
  await settle();
  expect(localStorage.getItem("muninn-discuss-user-d-bot")).toBe("rune");
  stream!.push("done", { answer: "Done.", proposedEdit: null });
  stream!.end();
  await settle();
});

test("D2b: a read for one user never writes the kept user back over a pick made while it was in flight", async () => {
  wiki = "d2b";
  reads.length = 0;
  localStorage.clear();
  const threadRead = d1Reads(new Set());
  let gate: (() => void) | null = null;
  route = (url) => {
    if (!url.startsWith("/api/wiki/discuss/thread?")) return json({}, 404);
    if (url.includes("plans%2Fc.mdx")) return new Promise<Response>((r) => (gate = () => r(threadRead(url))));
    return threadRead(url);
  };
  localStorage.setItem("muninn-discuss-bot-d2b", "d-bot");
  // A read started for Popp (page C), a pick of Rune lands before it answers.
  localStorage.setItem("muninn-discuss-user-d-bot", "popp");
  relPath = "plans/c.mdx";
  await openTab();
  localStorage.setItem("muninn-discuss-user-d-bot", "rune"); // the pick, as pickDiscussUser writes it
  gate!();
  await settle();
  expect(localStorage.getItem("muninn-discuss-user-d-bot")).toBe("rune");
});

test("D1b: a page render alone never follows a user another window kept; opening the page card does (no turn running)", async () => {
  wiki = "d1b";
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  route = (url) => (url.startsWith("/api/wiki/discuss/thread?") ? d1Reads(new Set())(url) : json({}, 404));
  await openTab(); // A, Popp's
  localStorage.setItem("muninn-discuss-user-d-bot", "rune"); // another window
  // The shell renders A again (since P6 no tab is shown to read in full).
  const before = reads.length;
  setDiscussAgentEnabled(true);
  await settle();
  expect(reads.length).toBe(before);
  expect(runsName()).toBe("Popp");
  // 💬 Discuss: the page card, the reader's own show (R4).
  loadDiscussThread(true);
  await settle();
  expect(userOf(reads.at(-1)!)).toBe("rune");
  expect(runsName()).toBe("Rune");
});

// ── PR 913 class check: the user state (R1–R6) ───────────────────────────

/** Each user's own live thread on every page (Rune's only when `runeHolds`),
 *  Popp's with a closed one; the route's default
 *  user is `def.user`; a user in `refused` answers 422 unknown-user. */
function stateReads(opts: { runeHolds?: boolean; def?: { user: string }; refused?: Set<string> } = {}) {
  const users = [{ id: "popp", name: "Popp" }, { id: "rune", name: "Rune" }];
  return (url: string) => {
    const q = new URL(url, "http://x").searchParams;
    const userId = q.get("userId") ?? opts.def?.user ?? "popp";
    const page = q.get("relPath")!;
    if (opts.refused?.has(userId)) return json({ error: "not a chat user", reason: "unknown-user", bot: "s-bot", users }, 422);
    const name = users.find((u) => u.id === userId)!.name;
    const held = userId === "popp" || (userId === "rune" && !!opts.runeHolds);
    const row = { id: `${userId}-${page}`, discussionId: `th-${userId}-${page}`, seq: 1, selection: null, question: `${name}'s question on ${page}`, answer: "A.", endState: "done", error: null, toolCalls: [], proposedEdit: null, editAppliedAt: null, createdAt: 1 };
    return json({
      userId, userName: name, userPostable: users.some((u) => u.id === userId), userChoosable: true, users, bot: "s-bot",
      thread: held ? { id: row.discussionId, name: "t", createdAt: 1 } : null,
      messages: held ? [{ id: `m-${row.id}`, role: "user", content: row.question, createdAt: 1, turn: row }] : [],
      closed: userId === "popp" ? [{ id: `closed-${page}`, name: "old", createdAt: 1, closedAt: 2, messages: [{ id: "c1", role: "user", content: "closed q", createdAt: 1 }], messageTotal: 1 }] : [],
      closedTotal: userId === "popp" ? 1 : 0,
      oneShot: [],
    });
  };
}
/** A send's thread is owned by the user it names (`th-<user>-<page>`), or it names none. */
const pairs = (b: Record<string, unknown>) => b.discussionId === undefined || String(b.discussionId).startsWith(`th-${String(b.userId)}-`);
const KEPT = "muninn-discuss-user-s-bot";
const userOf = (u: string) => new URL(u, "http://x").searchParams.get("userId");

test("V2: the thread's user refused unknown-user while another user is kept: the kept user stays", async () => {
  wiki = "v2";
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  route = (url, init) => {
    if (url.startsWith("/api/wiki/discuss/thread?")) return stateReads()(url);
    if (url === "/api/wiki/discuss" && init?.method === "POST") return json({ error: "not a chat user", reason: "unknown-user", bot: "s-bot", users: [{ id: "rune", name: "Rune" }] }, 422);
    return json({}, 404);
  };
  await openTab(); // Popp's thread
  localStorage.setItem(KEPT, "rune");
  await askBox("Follow-up?"); // sent as popp, refused
  expect(localStorage.getItem(KEPT)).toBe("rune");
});

test("V3: a thread stays with its user when /chat's default user changes: the first read's user is kept and the next page reads with it", async () => {
  wiki = "v3";
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  const def = { user: "popp" };
  const threadRead = stateReads({ def });
  route = (url) => (url.startsWith("/api/wiki/discuss/thread?") ? threadRead(url) : json({}, 404));
  await openTab(); // nothing kept: the default user, Popp
  def.user = "rune"; // /chat's dropdown moved
  relPath = "plans/b.mdx";
  await openTab();
  expect(userOf(reads.at(-1)!)).toBe("popp");
  expect(runsName()).toBe("Popp");
});

test("V4: a full read the reader did not ask to follow (the Explained tab shown) on a view read for another user than the kept one keeps an inline turn", async () => {
  wiki = "v4";
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  let stream: ReturnType<typeof heldStream> | null = null;
  route = (url, init) => {
    if (url.startsWith("/api/wiki/discuss/thread?")) return stateReads()(url);
    if (url === "/api/wiki/discuss" && init?.method === "POST") return (stream = heldStream()).res;
    return json({}, 404);
  };
  await openTab();
  localStorage.setItem(KEPT, "rune");
  const r = startInlineTurn("Explain?", { selection: "x", before: "", after: "", atStart: true, atEnd: true, heading: "" }, "explore");
  expect("key" in r).toBe(true);
  const key = (r as { key: string }).key;
  await settle();
  stream!.push("turn", { turnId: "tv4", seq: 2, discussionId: "th-popp-plans/a.mdx", userId: "popp" });
  stream!.push("done", { answer: "ok", proposedEdit: null });
  stream!.end();
  await settle();
  loadDiscussThread(false);
  await settle();
  expect(discussTurnForCard(key)).not.toBe(null);
});

test("V5: a threaded send refused unknown-user, another user picked in the refusal's picker: the next send pairs its thread and user", async () => {
  wiki = "v5";
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  const posts: Record<string, unknown>[] = [];
  route = (url, init) => {
    if (url.startsWith("/api/wiki/discuss/thread?")) return stateReads()(url);
    if (url === "/api/wiki/discuss" && init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      if (posts.length === 1) return json({ error: "not a chat user", reason: "unknown-user", bot: "s-bot", users: [{ id: "rune", name: "Rune" }] }, 422);
    }
    return json({}, 404);
  };
  await openTab(); // Popp's thread
  await askBox("First?");
  expect(discussWhoUsersHere().users.map((u) => u.id)).toEqual(["rune"]);
  pickDiscussUser("rune");
  await settle();
  await askBox("Again?");
  expect(posts.length).toBe(2);
  expect(posts[1]!.userId).toBe("rune");
  expect(pairs(posts[1]!)).toBe(true);
});

test("R3: a pick is refused while a turn of the bot runs on another page: the who box says why, and a refusal's pick keeps nothing", async () => {
  wiki = "r3a";
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  let stream: ReturnType<typeof heldStream> | null = null;
  route = (url, init) => {
    if (url.startsWith("/api/wiki/discuss/thread?")) return stateReads()(url);
    if (url === "/api/wiki/discuss" && init?.method === "POST") {
      // Page B's send is refused, so its refusal picker shows while A's turn runs.
      if (String(init.body).includes("plans/b.mdx")) return json({ error: "not a chat user", reason: "unknown-user", bot: "s-bot", users: [{ id: "rune", name: "Rune" }] }, 422);
      return (stream = heldStream()).res;
    }
    return json({}, 404);
  };
  await openTab();
  await askBox("Long?"); // A's turn runs
  relPath = "plans/b.mdx";
  await openTab();
  expect(discussWhoUsersHere().blocked).toContain("still running");
  // The refusal's users (B's send as Popp refused, so R5 cleared Popp): a
  // pick there is refused too, saying why, and keeps nothing.
  await askBox("On B?");
  expect(localStorage.getItem(KEPT)).toBe(null);
  const r = pickDiscussUser("rune");
  expect("refused" in r && r.refused).toContain("still running");
  await settle();
  expect(localStorage.getItem(KEPT)).toBe(null);
  stream!.push("done", { answer: "ok", proposedEdit: null });
  stream!.end();
  await settle();
  expect(discussWhoUsersHere().blocked).toBe(null);
});

test("R3: a pick resets every view of the bot in the tab: a page read before sends as the picked user with no old thread, unshown", async () => {
  wiki = "r3b";
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  const posts: Record<string, unknown>[] = [];
  route = (url, init) => {
    if (url.startsWith("/api/wiki/discuss/thread?")) return stateReads()(url);
    if (url === "/api/wiki/discuss" && init?.method === "POST") posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return json({}, 404);
  };
  await openTab(); // A, Popp's
  relPath = "plans/b.mdx";
  await openTab();
  await pickAs("rune");
  // Back on A by a send that opens no page card (the selection menu's inline turn).
  relPath = "plans/a.mdx";
  startInlineTurn("Explain?", { selection: "x", before: "", after: "", atStart: true, atEnd: true, heading: "" }, "explore");
  await settle();
  expect(posts.length).toBe(1);
  expect(posts[0]!.userId).toBe("rune");
  expect(posts[0]!.discussionId).toBeUndefined();
});

test("R4: a user kept by another window is followed when the page card opens (💬 Discuss) with no turn running", async () => {
  wiki = "r4";
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  route = (url) => (url.startsWith("/api/wiki/discuss/thread?") ? stateReads()(url) : json({}, 404));
  await openTab(); // Popp's; Popp kept by adoption
  localStorage.setItem(KEPT, "rune");
  await openTab(); // 💬 Discuss again
  expect(userOf(reads.at(-1)!)).toBe("rune");
  expect(runsName()).toBe("Rune");
  // Another window back to Popp; the Explained tab shown is no show to follow (R4).
  localStorage.setItem(KEPT, "popp");
  const before = reads.length;
  loadDiscussThread(false);
  await settle();
  expect(reads.length).toBe(before);
  loadDiscussThread(true);
  await settle();
  expect(userOf(reads.at(-1)!)).toBe("popp");
});

test("R1/R2: a default user the route would refuse as a posted id (not listed) is neither kept nor sent, holding a thread or not", async () => {
  wiki = "r12";
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  const posts: Record<string, unknown>[] = [];
  const users = [{ id: "popp", name: "Popp" }];
  let stream: ReturnType<typeof heldStream> | null = null;
  route = (url, init) => {
    if (url.startsWith("/api/wiki/discuss/thread?")) return json({ userId: "ghost", userName: null, userPostable: false, userChoosable: true, users, bot: "g-bot", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
    if (url === "/api/wiki/discuss" && init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return (stream = heldStream()).res;
    }
    return json({}, 404);
  };
  await openTab();
  expect(localStorage.getItem("muninn-discuss-user-g-bot")).toBe(null);
  await askBox("Hello?");
  expect(posts.length).toBe(1);
  expect(posts[0]!.userId).toBeUndefined();
  // Its turn event: the user holds this thread now, but is still no chat
  // user the engine takes as a posted id (fix round 2 batch 1): not kept, and
  // the follow-up names the thread with no id (the engine's default is its owner).
  stream!.push("turn", { turnId: "tg1", seq: 1, discussionId: "th-ghost", userId: "ghost" });
  stream!.push("done", { answer: "ok", proposedEdit: null });
  stream!.end();
  await settle();
  expect(localStorage.getItem("muninn-discuss-user-g-bot")).toBe(null);
  await askBox("And then?");
  expect(posts.length).toBe(2);
  expect({ userId: posts[1]!.userId, discussionId: posts[1]!.discussionId }).toEqual({ userId: undefined, discussionId: "th-ghost" });
  stream!.end();
  await settle();
});

test("R4: Apply's own page render does not follow a user another window kept: the applied turn stays", async () => {
  wiki = "r4apply";
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  const row = { id: "pe1", discussionId: "th-popp-plans/a.mdx", seq: 1, selection: null, question: "Fix it?", answer: "Done.", endState: "done", error: null, toolCalls: [], proposedEdit: { edits: [] }, editAppliedAt: null, createdAt: 1 };
  const users = [{ id: "popp", name: "Popp" }, { id: "rune", name: "Rune" }];
  route = (url, init) => {
    if (url.startsWith("/api/wiki/discuss/thread?")) {
      const userId = userOf(url) ?? "popp";
      const held = userId === "popp";
      return json({ userId, userName: userId === "popp" ? "Popp" : "Rune", userPostable: users.some((u) => u.id === userId), userChoosable: true, users, bot: "a-bot", thread: held ? { id: row.discussionId, name: "t", createdAt: 1 } : null, messages: held ? [{ id: "m1", role: "user", content: row.question, createdAt: 1, turn: row }] : [], closed: [], closedTotal: 0, oneShot: [] });
    }
    if (url === "/api/wiki/discuss/apply") {
      const b = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (b.preview === true) return json({ ok: true, before: "old", after: "new", beforeCtx: "", afterCtx: "", fromLine: 1, toLine: 1, baseHash: "b1", previewHash: "p1" });
      return json({ ok: true, committed: true });
    }
    return json({}, 404);
  };
  await openTab();
  // The card showing the turn previews its edit (since P6 the read alone does not).
  previewDiscussCard(["s:pe1"]);
  await settle();
  expect(discussTurnForCard("s:pe1")?.turn.edit?.state).toBe("ready");
  const apply = document.createElement("button");
  apply.dataset.discussApply = "s:pe1";
  document.body.appendChild(apply);
  localStorage.setItem("muninn-discuss-user-a-bot", "rune"); // another window
  apply.click();
  await settle();
  expect(discussTurnForCard("s:pe1")?.turn.edit?.state).toBe("applied");
  const before = reads.length;
  // The shell's render after the Apply: the agent off, then on again.
  setDiscussAgentEnabled(false);
  setDiscussAgentEnabled(true);
  await settle();
  expect(reads.length).toBe(before);
  expect(turnQuestions()).toContain("Fix it?");
});

/** F9 (architecture review 2026-12-07): Apply's reload follows the pane's view
 *  token taken when Apply was pressed. A page the reader clicked while Apply
 *  ran has not answered yet, so the relPath has not moved; only the token says
 *  the reader is leaving. The Apply's POST is held while the test moves. */
async function applyHeld(name: string): Promise<{ release: () => void }> {
  wiki = name;
  relPath = "plans/a.mdx";
  reads.length = 0;
  localStorage.clear();
  const row = { id: "pf9", discussionId: "th-f9", seq: 1, selection: null, question: "Fix it?", answer: "Done.", endState: "done", error: null, toolCalls: [], proposedEdit: { edits: [] }, editAppliedAt: null, createdAt: 1 };
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  route = async (url, init) => {
    if (url.startsWith("/api/wiki/discuss/thread?")) {
      return json({ userId: "popp", userName: "Popp", userPostable: true, userChoosable: false, users: [], bot: "f9-bot", thread: { id: row.discussionId, name: "t", createdAt: 1 }, messages: [{ id: "m1", role: "user", content: row.question, createdAt: 1, turn: row }], closed: [], closedTotal: 0, oneShot: [] });
    }
    if (url === "/api/wiki/discuss/apply") {
      const b = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (b.preview === true) return json({ ok: true, before: "old", after: "new", beforeCtx: "", afterCtx: "", fromLine: 1, toLine: 1, baseHash: "b1", previewHash: "p1" });
      await held;
      return json({ ok: true, committed: true });
    }
    return json({}, 404);
  };
  // The written page is on screen as a page view, as in the shell.
  beginPageEntry(relPath).enter(relPath);
  await openTab();
  previewDiscussCard(["s:pf9"]);
  await settle();
  expect(discussTurnForCard("s:pf9")?.turn.edit?.state).toBe("ready");
  const apply = document.createElement("button");
  apply.dataset.discussApply = "s:pf9";
  document.body.appendChild(apply);
  reloads = 0;
  apply.click();
  await settle();
  expect(discussTurnForCard("s:pf9")?.turn.edit?.state).toBe("applying");
  return { release };
}

test("F9: an Apply that lands after the reader clicked another page does not reload the written page over it; the card still reads applied", async () => {
  const { release } = await applyHeld("f9-left");
  // The reader clicks another page: its fetch starts, its response is still to come.
  const entry = beginPageEntry("plans/b.mdx");
  release();
  await settle();
  expect(discussTurnForCard("s:pf9")?.turn.edit?.state).toBe("applied");
  expect(reloads).toBe(0);
  entry.enter("plans/b.mdx");
});

test("F9: an Apply that lands with the reader still on the page reloads it once", async () => {
  const { release } = await applyHeld("f9-stayed");
  release();
  await settle();
  expect(discussTurnForCard("s:pf9")?.turn.edit?.state).toBe("applied");
  expect(reloads).toBe(1);
});

/** Fix round 1, finding 1: a render of the SAME page between the press and the
 *  answer moves the token, and may have fetched the page before the write
 *  landed; the reader is back on the written page, so Apply's reload runs. */
test("fix round 1: an in-place render of the written page while Apply runs is followed by Apply's own reload", async () => {
  const { release } = await applyHeld("f9-same-page");
  // A rail re-click of the page on screen (or the walkthrough's Reload): its fetch starts and paints.
  beginPageEntry(relPath).enter(relPath);
  release();
  await settle();
  expect(discussTurnForCard("s:pf9")?.turn.edit?.state).toBe("applied");
  expect(reloads).toBe(1);
});

test("fix round 1: an Apply that lands with the reader on another page (its render done) does not reload", async () => {
  const { release } = await applyHeld("f9-other-page");
  beginPageEntry("plans/b.mdx").enter("plans/b.mdx");
  relPath = "plans/b.mdx";
  release();
  await settle();
  expect(reloads).toBe(0);
});

test("fix round 1: an Apply that lands with the reader on the written page's explainer does not reload", async () => {
  const { release } = await applyHeld("f9-explainer");
  enterView("explainer", relPath);
  release();
  await settle();
  expect(reloads).toBe(0);
  beginPageEntry(relPath).enter(relPath);
});

/** Fix round 2, findings 1 and 2, on Discuss Apply: a failed load of another
 *  page keeps its error state, and a pending re-click of the written page is
 *  followed by Apply's reload once it has painted. */
test("fix round 2: an Apply that lands after a click on another page failed does not reload", async () => {
  const { release } = await applyHeld("f9-failed-other");
  beginPageEntry("plans/b.mdx").fail();
  release();
  await settle();
  expect(discussTurnForCard("s:pf9")?.turn.edit?.state).toBe("applied");
  expect(reloads).toBe(0);
  beginPageEntry(relPath).enter(relPath);
});

test("fix round 2: an Apply that lands while a re-click of the written page is pending reloads once it has painted", async () => {
  const { release } = await applyHeld("f9-same-pending");
  const entry = beginPageEntry(relPath);
  release();
  await settle();
  expect(reloads).toBe(0);
  entry.enter(relPath);
  await settle();
  expect(reloads).toBe(1);
});
