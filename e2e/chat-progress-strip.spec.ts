/**
 * The strip with a running answer's steps on /chat: where it stands, what moves
 * when it comes, grows and goes, and when it stays away.
 *
 * All of it is geometry in a real layout, so no unit test reaches it. The steps
 * (SSE) and the messages (WebSocket) come on two channels, and either can be
 * first; here the test sends both, so each order happens on purpose. Nothing is
 * read from the database. Runs against the config's shared server.
 */
import { test, expect, type Page, type WebSocketRoute } from "@playwright/test";

const BOT = "e2e-bot";
const USER = { userId: "viewer-1", username: "E2E Viewer", platform: "web" };
const CONV = "conv-1";
const THREAD = "thread-1";
const T0 = 1_700_000_000_000;
const WORDS = "Some words to fill a line. ".repeat(12);

type Row = { id: string; sender: string; text: string; timestamp: number; threadId: string; turnId?: string };
const row = (id: string, sender: string, text: string, timestamp: number, turnId?: string): Row => ({ id, sender, text, timestamp, threadId: THREAD, turnId });
const history = (n: number) => Array.from({ length: n }, (_, i) => row(`row-${i}`, i % 2 ? "bot" : "user", `Row ${i}. ${WORDS}`, T0 - 1000 * (n - i)));

interface Chat {
  rows: Row[];
  /** A step frame (`null`: no run). */
  steps: (run: object | null) => Promise<void>;
  /** An event on the chat's socket. */
  event: (e: object) => void;
  ask: (id: string, at: number) => Promise<void>;
  answer: (turnId: string, at: number, text?: string) => void;
  cut: () => Promise<void>;
  /** The thread's running turns, as the server tells them after a gap. */
  running: Record<string, string>;
}

function run(n: number, tools: number, more: object = {}): object {
  const startedAt = T0 + n * 60_000;
  return {
    requestId: `req_${n}`, botName: BOT, username: "a.colleague.with.a.name.that.is.longer.than.a.phone.is.wide.at.this.size", userId: USER.userId, kind: "chat",
    phase: "calling_claude", connectorLabel: "Claude Code", model: "canary-model-9", startedAt,
    tools: Array.from({ length: tools }, (_, i) => ({ name: `tool_${i}`, displayName: `Tool ${i}`, startedAt: startedAt + i * 100, endedAt: startedAt + i * 100 + 90, durationMs: 90, input: "words" })),
    ...more,
  };
}
const done = (n: number, tools: number) => run(n, tools, { completed: true, completedAt: T0 + n * 60_000 + 20_000, inputTokens: 1200, outputTokens: 80, traceId: "trace-1" });

async function fakeSteps(page: Page): Promise<(run: object | null) => Promise<void>> {
  await page.addInitScript(() => {
    const open: EventTarget[] = [];
    class FakeEventSource extends EventTarget {
      readyState = 1;
      constructor() { super(); open.push(this); setTimeout(() => this.dispatchEvent(new Event("open"))); }
      close() { this.readyState = 2; open.splice(open.indexOf(this), 1); }
    }
    Object.assign(window, { EventSource: FakeEventSource, __steps: (data: string) => { for (const s of open) s.dispatchEvent(new MessageEvent("request_progress", { data })); return open.length; } });
  });
  return async (r) => {
    await expect.poll(() => page.evaluate((d) => (window as unknown as { __steps: (d: string) => number }).__steps(d), JSON.stringify(r))).toBeGreaterThan(0);
  };
}

async function openChat(page: Page, rows: Row[], showWaterfall = true): Promise<Chat> {
  const steps = await fakeSteps(page);
  let socket: WebSocketRoute | undefined;
  const chat: Chat = {
    rows, steps, running: {},
    event: (e) => socket!.send(JSON.stringify({ conversationId: CONV, threadId: THREAD, ...e })),
    ask: async (id, at) => {
      const text = `Question ${id}`;
      rows.push(row(id, "user", text, at));
      chat.event({ type: "status", status: "Thinking...", turnId: id });
      chat.event({ type: "message", message: row(id, "user", text, at) });
      await expect(page.locator(".msg-user", { hasText: text })).toBeVisible();
    },
    answer: (turnId, at, text = `Answer to ${turnId}. ${WORDS.repeat(3)}`) => {
      const said = row(`answer-${turnId}`, "bot", text, at, turnId);
      rows.push(said);
      chat.event({ type: "message", message: said });
    },
    cut: () => socket!.close({ code: 1012 }),
  };
  await page.route("**/chat/bots", (r) => r.fulfill({ json: { bots: [{ name: BOT, showWaterfall }, { name: "stripless", showWaterfall: false }], connectors: [] } }));
  await page.route("**/api/users*", (r) => r.fulfill({ json: { users: [USER] } }));
  await page.route("**/chat/bot-preferences/**", (r) => r.fulfill({ json: { userId: null } }));
  await page.route(`**/chat/threads/${USER.userId}/${BOT}`, (r) => r.fulfill({ json: { threads: [{ id: THREAD, name: "main", kind: "chat", messageCount: rows.length }] } }));
  await page.route(`**/chat/conversations/${CONV}/messages*`, (r) => r.fulfill({ json: { messages: rows } }));
  await page.routeWebSocket("**/chat/ws", (ws) => {
    socket = ws;
    ws.send(JSON.stringify({ type: "snapshot", conversations: [{ id: CONV, type: "web", botName: BOT, userId: USER.userId, username: USER.username, messages: [], threadStatus: { [THREAD]: chat.running }, turnText: {} }] }));
  });
  await page.addInitScript((bot) => localStorage.setItem("muninn-selected-bot", bot), BOT);
  await page.goto("/chat");
  await expect(page.locator("#chatInput")).toBeEnabled();
  await expect(page.locator("#chatMessages .msg")).toHaveCount(rows.length);
  return chat;
}

const strip = (page: Page) => page.locator("#requestProgress");
/** The messages the strip lies over. */
const covered = (page: Page) => page.evaluate(() => {
  const s = document.getElementById("requestProgress")!.getBoundingClientRect();
  const l = document.getElementById("chatMessages")!.getBoundingClientRect();
  return Array.from(document.querySelectorAll("#chatMessages > *")).filter((m) => {
    const r = m.getBoundingClientRect();
    return Math.min(r.bottom, l.bottom) - Math.max(r.top, l.top) > 0.5 && Math.min(r.bottom, s.bottom, l.bottom) - Math.max(r.top, s.top, l.top) > 0.5;
  }).map((m) => m.textContent!.slice(0, 40));
});
const fromEnd = (page: Page) => page.locator("#chatMessages").evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
/** In the list: the site's header can take one row more while a run goes on, and the list starts lower then. */
const topOf = (page: Page, text: string) => page.locator("#chatMessages .msg", { hasText: text }).evaluate((el) => el.getBoundingClientRect().top - el.parentElement!.getBoundingClientRect().top);
const stripHeight = (page: Page) => strip(page).evaluate((el) => el.getBoundingClientRect().height);
/** Two painted frames, and what a transition of the old kind would still have to move. */
const settle = (page: Page) => page.waitForTimeout(450);

/** Notes the answer's place in the list in every painted frame from the first one it is in. */
async function watchAnswer(page: Page, text: string): Promise<() => Promise<number>> {
  await page.evaluate((t) => {
    const seen: number[] = [];
    Object.assign(window, { __seen: seen });
    const look = () => {
      const el = Array.from(document.querySelectorAll("#chatMessages .msg-bot, #chatMessages .msg-streaming")).find((m) => m.textContent!.includes(t));
      if (el) seen.push((el.querySelector(".msg-body") ?? el).getBoundingClientRect().top - document.getElementById("chatMessages")!.getBoundingClientRect().top);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, text);
  return async () => {
    await expect(page.locator("#chatMessages .msg-bot", { hasText: text })).toBeVisible();
    await settle(page);
    const seen = await page.evaluate(() => (window as unknown as { __seen: number[] }).__seen);
    expect(seen.length).toBeGreaterThan(5);
    return Math.max(...seen) - Math.min(...seen);
  };
}

/** The answer has been painted, and noted, before anything else is sent. */
const painted = (page: Page) => expect.poll(() => page.evaluate(() => (window as unknown as { __seen: number[] }).__seen.length)).toBeGreaterThan(3);

for (const [size, use] of Object.entries({
  wide: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
})) test.describe(size, () => {
  test.use(use);

  test("a short conversation: the reader's question is not covered while the answer is made", async ({ page }) => {
    const chat = await openChat(page, []);
    await chat.ask("q1", T0 + 59_000);
    for (const tools of [0, 1, 4]) {
      await chat.steps(run(1, tools));
      await settle(page);
      await expect(strip(page)).toBeVisible();
      await expect(strip(page)).toContainText("canary-model-9");
      expect(await covered(page)).toEqual([]);
      const [list, box] = [(await page.locator("#chatMessages").boundingBox())!, (await strip(page).boundingBox())!];
      expect(box.y).toBeGreaterThanOrEqual(list.y + list.height - 0.5);
    }
  });

  test("a long conversation: a reader at the end stays there when the strip comes, grows and goes, and no message is covered", async ({ page }) => {
    const chat = await openChat(page, history(20));
    await chat.ask("q1", T0 + 59_000);
    let height = 0;
    for (const tools of [0, 1, 4]) {
      await chat.steps(run(1, tools));
      // At once, and not after a transition.
      expect(await fromEnd(page)).toBeLessThan(1);
      expect(await covered(page)).toEqual([]);
      expect(await stripHeight(page)).toBeGreaterThan(height);
      height = await stripHeight(page);
      await settle(page);
      expect(await stripHeight(page)).toBe(height);
    }
    await chat.steps(done(1, 4));
    expect(await stripHeight(page)).toBe(0);
    expect(await fromEnd(page)).toBeLessThan(1);
  });

  // 45 px from the end the strip's room is more than what is left below.
  for (const up of [900, 45]) test(`a reader who has scrolled ${up} px up keeps their line when the strip comes, grows and goes`, async ({ page }) => {
    const chat = await openChat(page, history(20));
    await chat.steps(run(1, 1));
    await page.locator("#chatMessages").evaluate((el, d) => { el.scrollTop = el.scrollHeight - el.clientHeight - d; }, up);
    const before = await topOf(page, "Row 17.");
    for (const step of [run(1, 5), done(1, 5), run(2, 0)]) {
      await chat.steps(step);
      expect(await strip(page).isVisible()).toBe(!("completed" in step));
      expect(Math.abs(await topOf(page, "Row 17.") - before)).toBeLessThan(1);
      expect(await covered(page)).toEqual([]);
    }
    // The room that kept the line is not there longer than the line needs it.
    const room = () => page.locator("#chatMessages").evaluate((el) => el.scrollHeight - el.scrollTop - (el.lastElementChild!.getBoundingClientRect().bottom - el.getBoundingClientRect().top));
    expect(await room()).toBeLessThan(20);
  });

  test("the empty room that kept a reader's line goes when the next message comes", async ({ page }) => {
    const chat = await openChat(page, history(20));
    await chat.steps(run(1, 5));
    await page.locator("#chatMessages").evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 45; });
    await chat.steps(done(1, 5));
    const padding = () => page.locator("#chatMessages").evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom));
    expect(await padding()).toBeGreaterThan(20);
    await chat.ask("q2", T0 + 200_000);
    expect(await padding()).toBe(0);
  });

  test("a frame that leaves the strip as high as it was does not move the list", async ({ page }) => {
    const chat = await openChat(page, history(20));
    await chat.steps(run(1, 3));
    await page.locator("#chatMessages").evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 30; });
    for (const step of [run(1, 3, { inputTokens: 10 }), run(1, 3, { phase: "saving_response" })]) {
      await chat.steps(step);
      expect(Math.abs(await fromEnd(page) - 30)).toBeLessThan(1);
    }
  });

  test("fifteen tools: the strip takes at most a third or so of the messages' room and scrolls inside, the newest in view", async ({ page }) => {
    const chat = await openChat(page, history(20));
    await chat.steps(run(1, 14));
    await chat.steps(run(1, 15));
    await settle(page);
    const room = await page.locator(".chat-body").evaluate((el) => el.getBoundingClientRect().height);
    expect(await stripHeight(page)).toBeLessThanOrEqual(room * 0.36);
    expect(await fromEnd(page)).toBeLessThan(1);
    const inStrip = (sel: string) => page.evaluate((s) => {
      const box = document.getElementById("requestProgress")!.getBoundingClientRect(), r = document.querySelector(s)!.getBoundingClientRect();
      return r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5;
    }, sel);
    expect(await inStrip('[data-rp-tool="14"]')).toBe(true);
    expect(await inStrip(".rp-dismiss")).toBe(true);
    // One who reads the first tools stays there when a new one comes.
    await strip(page).evaluate((el) => { el.scrollTop = 0; });
    expect(await inStrip('[data-rp-tool="0"]')).toBe(true);
    await chat.steps(run(1, 16));
    expect(await inStrip('[data-rp-tool="0"]')).toBe(true);
    // It scrolls up and down only, and its head is one line, on a phone too.
    expect(await strip(page).evaluate((el) => [getComputedStyle(el).overflowX, getComputedStyle(el).overflowY])).toEqual(["hidden", "auto"]);
    expect(await page.locator(".rp-header").evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(40);
    expect(await strip(page).evaluate((el) => el.querySelector(".rp-dismiss")!.getBoundingClientRect().right <= el.getBoundingClientRect().right - 15)).toBe(true);
    // Long names give way to the count of tools and the seconds.
    expect(await page.evaluate(() => document.getElementById("rpToolCount")!.getBoundingClientRect().right <= document.getElementById("rpElapsed")!.getBoundingClientRect().left)).toBe(true);
  });

  const usual = async (c: Chat) => { c.answer("q1", T0 + 80_000); };
  const orders: Record<string, (c: Chat, page: Page) => Promise<void>> = {
    "the end of the run, then the answer": async (c) => { await c.steps(done(1, 3)); await usual(c); },
    "the answer, then the end of the run": async (c, page) => {
      await usual(c);
      await painted(page);
      await c.steps(run(1, 3, { phase: "sending_web" }));
      await settle(page);
      await c.steps(done(1, 3));
    },
    "its text as it is written, then the run's next frames": async (c, page) => {
      const text = `Answer to q1. ${WORDS.repeat(3)}`;
      c.event({ type: "text_delta", delta: text, turnId: "q1" });
      await painted(page);
      await c.steps(run(1, 3, { inputTokens: 10 }));
      await c.steps(run(1, 3, { phase: "saving_response" }));
      await settle(page);
    },
  };
  for (const [name, order] of Object.entries(orders)) test(`${name}: no line of what is on the screen moves because of the strip`, async ({ page }) => {
    const chat = await openChat(page, history(20));
    await chat.ask("q1", T0 + 59_000);
    await chat.steps(run(1, 3));
    await expect(strip(page)).toBeVisible();
    const moved = await watchAnswer(page, "Answer to q1");
    await order(chat, page);
    if (name.startsWith("its text")) {
      // The bubble the text stands in is another than the answer's: only the first is measured.
      const seen = await page.evaluate(() => (window as unknown as { __seen: number[] }).__seen);
      expect(Math.max(...seen) - Math.min(...seen)).toBeLessThan(1);
      return;
    }
    // A finished run comes again whenever anybody's run changes.
    await chat.steps(done(1, 3));
    expect(await moved()).toBeLessThan(1);
    await expect(strip(page)).not.toHaveClass(/visible/);
  });
});

test("an answer that lands before the page has heard of its run: the run's late frames do not open the strip", async ({ page }) => {
  const chat = await openChat(page, history(20));
  await chat.ask("q1", T0 + 59_000);
  const moved = await watchAnswer(page, "Answer to q1");
  chat.answer("q1", T0 + 80_000);
  await painted(page);
  await chat.steps(run(1, 0));
  await expect(strip(page)).not.toHaveClass(/visible/);
  expect(await moved()).toBeLessThan(1);
});

test("an answer that came while the connection was down: the strip is gone when it is drawn", async ({ page }) => {
  const chat = await openChat(page, history(20));
  await chat.ask("q1", T0 + 59_000);
  await chat.steps(run(1, 3));
  const moved = await watchAnswer(page, "Answer to q1");
  chat.rows.push(row("answer-q1", "bot", `Answer to q1. ${WORDS.repeat(3)}`, T0 + 80_000));
  await chat.cut();
  await expect(page.locator(".msg-bot", { hasText: "Answer to q1" })).toBeVisible({ timeout: 15_000 });
  await painted(page);
  await chat.steps(done(1, 3));
  expect(await moved()).toBeLessThan(1);
});

test("the strip goes with its run, the same finished run never brings it back, and a new run does", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.steps(run(1, 2));
  await expect(strip(page)).toBeVisible();
  for (let i = 0; i < 3; i++) {
    await chat.steps(done(1, 2));
    await expect(strip(page)).not.toHaveClass(/visible/);
    await expect(page.locator("#agentPhase")).toHaveText("Idle");
  }
  await chat.steps(null);
  await expect(strip(page)).not.toHaveClass(/visible/);
  await chat.steps(run(2, 0));
  await expect(strip(page)).toBeVisible();
});

test("a turn that ends without an answer takes the strip with it, and a message of no turn does not", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.ask("q1", T0 + 59_000);
  await chat.steps(run(1, 1));
  chat.event({ type: "message", message: row("reminder", "bot", "A reminder.", T0 + 70_000) });
  await expect(page.locator(".msg-bot", { hasText: "A reminder." })).toBeVisible();
  await chat.steps(run(1, 1));
  await expect(strip(page)).toBeVisible();
  chat.event({ type: "status", status: "", turnId: "q1" });
  await expect(strip(page)).not.toHaveClass(/visible/);
});

test("a gap in the middle of a turn, with a message of no turn in it, leaves the strip", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.ask("q1", T0 + 59_000);
  await chat.steps(run(1, 1));
  chat.running = { q1: "Thinking..." };
  chat.rows.push(row("reminder", "bot", "A reminder.", T0 + 70_000));
  await chat.cut();
  await expect(page.locator(".msg-bot", { hasText: "A reminder." })).toBeVisible({ timeout: 15_000 });
  await expect(strip(page)).toBeVisible();
  await chat.steps(run(1, 2));
  await expect(strip(page)).toBeVisible();
});

test("a gap in a thread where nothing runs leaves the strip of a run elsewhere", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.steps(run(1, 1));
  chat.rows.push(row("late", "bot", "A late one.", T0));
  await chat.cut();
  await expect(page.locator(".msg-bot", { hasText: "A late one." })).toBeVisible({ timeout: 15_000 });
  await expect(strip(page)).toBeVisible();
});

test("another user, or a bot without a strip: the one that is up goes", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.steps(run(1, 1));
  await page.evaluate(() => {
    const w = window as unknown as { __muninnViewerId: string; reconnectChatSse: () => void };
    w.__muninnViewerId = "viewer-2";
    w.reconnectChatSse();
  });
  await expect(strip(page)).not.toHaveClass(/visible/);
  await chat.steps(run(2, 1));
  await expect(strip(page)).toBeVisible();
  await page.locator('.bot-pill[data-bot="stripless"]').click();
  await expect(strip(page)).not.toHaveClass(/visible/);
});

test("text hides the strip until the run's next tool", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.ask("q1", T0 + 59_000);
  await chat.steps(run(1, 1));
  chat.event({ type: "text_delta", delta: "Let me look.", turnId: "q1" });
  await expect(strip(page)).not.toHaveClass(/visible/);
  await chat.steps(run(1, 1, { inputTokens: 10 }));
  await expect(strip(page)).not.toHaveClass(/visible/);
  await chat.steps(run(1, 2));
  await expect(strip(page)).toBeVisible();
  chat.event({ type: "text_delta", delta: " Here it is.", turnId: "q1" });
  await expect(strip(page)).not.toHaveClass(/visible/);
  await chat.steps(run(2, 0));
  await expect(strip(page)).toBeVisible();
});

test("the strip's × holds for the run, and the next run shows it", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.steps(run(1, 1));
  await page.locator(".rp-dismiss").click();
  await expect(strip(page)).not.toHaveClass(/visible/);
  await chat.steps(run(1, 2));
  await settle(page);
  await expect(strip(page)).not.toHaveClass(/visible/);
  // Nor after a gap, whose read brings an answer older than the run.
  chat.rows.push(row("late", "bot", "A late one.", T0));
  await chat.cut();
  await expect(page.locator(".msg-bot", { hasText: "A late one." })).toBeVisible({ timeout: 15_000 });
  await chat.steps(run(1, 3));
  await expect(strip(page)).not.toHaveClass(/visible/);
  await chat.steps(run(2, 0));
  await expect(strip(page)).toBeVisible();
});

test("a bot with showWaterfall false has no strip", async ({ page }) => {
  const chat = await openChat(page, history(2), false);
  await chat.steps(run(1, 3));
  await expect(page.locator("#agentPhase")).toContainText("canary-model-9");
  await expect(strip(page)).not.toHaveClass(/visible/);
  await chat.steps(done(1, 3));
  await expect(strip(page)).not.toHaveClass(/visible/);
});

test("the main dashboard's strip is as it was: a finished run stays, with its tokens and its trace, until × or the run is cleared", async ({ page }) => {
  const steps = await fakeSteps(page);
  await page.goto("/");
  await steps(run(1, 2));
  await expect(strip(page)).toHaveClass(/visible/);
  await steps(done(1, 2));
  await expect(strip(page)).toHaveClass(/completed/);
  await settle(page);
  expect(await stripHeight(page)).toBeGreaterThan(60);
  await expect(strip(page).locator(".rp-trace-link")).toBeVisible();
  await page.locator(".rp-dismiss").click();
  await expect(strip(page)).not.toHaveClass(/visible/);
  await steps(run(1, 2));
  await expect(strip(page)).toHaveClass(/visible/);
  await steps(null);
  await expect(strip(page)).not.toHaveClass(/visible/);
});
