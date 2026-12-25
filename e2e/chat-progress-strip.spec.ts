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
/** Another of the reader's threads, with no message in it. */
const OTHER = "thread-2";
const T0 = 1_700_000_000_000;
const WORDS = "Some words to fill a line. ".repeat(12);

type Row = { id: string; sender: string; text: string; timestamp: number; threadId: string; turnId?: string };
const row = (id: string, sender: string, text: string, timestamp: number, turnId?: string, threadId = THREAD): Row => ({ id, sender, text, timestamp, threadId, turnId });
const history = (n: number) => Array.from({ length: n }, (_, i) => row(`row-${i}`, i % 2 ? "bot" : "user", `Row ${i}. ${WORDS}`, T0 - 1000 * (n - i)));

type Steps = (frame: object | null, type?: "request_progress" | "agent_status") => Promise<void>;
interface Chat {
  rows: Row[];
  /** A step frame (`null`: no run). */
  steps: Steps;
  /** An event on the chat's socket. */
  event: (e: object) => void;
  ask: (id: string, at: number) => Promise<void>;
  answer: (turnId: string, at: number, text?: string) => void;
  cut: () => Promise<void>;
  /** The thread's running turns, as the server tells them after a gap. */
  running: Record<string, string>;
}

/** Run `n` answers question `qn`. */
function run(n: number, tools: number, more: object = {}): object {
  const startedAt = T0 + n * 60_000;
  return {
    requestId: `req_${n}`, turnId: `q${n}`, botName: BOT, username: "a.colleague.with.a.name.that.is.longer.than.a.phone.is.wide.at.this.size", userId: USER.userId, kind: "chat",
    phase: "calling_claude", connectorLabel: "Claude Code", model: "canary-model-9", startedAt,
    tools: Array.from({ length: tools }, (_, i) => ({ name: `tool_${i}`, displayName: `Tool ${i}`, startedAt: startedAt + i * 100, endedAt: startedAt + i * 100 + 90, durationMs: 90, input: "words" })),
    ...more,
  };
}
const done = (n: number, tools: number) => run(n, tools, { completed: true, completedAt: T0 + n * 60_000 + 20_000, inputTokens: 1200, outputTokens: 80, traceId: "trace-1" });

async function fakeSteps(page: Page): Promise<Steps> {
  await page.addInitScript(() => {
    const open: EventTarget[] = [];
    class FakeEventSource extends EventTarget {
      readyState = 1;
      constructor() { super(); open.push(this); setTimeout(() => this.dispatchEvent(new Event("open"))); }
      close() { this.readyState = 2; open.splice(open.indexOf(this), 1); }
    }
    Object.assign(window, { EventSource: FakeEventSource, __steps: (type: string, data: string) => { for (const s of open) s.dispatchEvent(new MessageEvent(type, { data })); return open.length; } });
  });
  return async (frame, type = "request_progress") => {
    await expect.poll(() => page.evaluate(([t, d]) => (window as unknown as { __steps: (t: string, d: string) => number }).__steps(t!, d!), [type, JSON.stringify(frame)])).toBeGreaterThan(0);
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
  await page.route(`**/chat/threads/${USER.userId}/${BOT}`, (r) => r.fulfill({ json: { threads: [{ id: THREAD, name: "main", kind: "chat", messageCount: rows.length }, { id: OTHER, name: "other", kind: "chat", messageCount: 0 }] } }));
  await page.route(`**/chat/conversations/${CONV}/messages*`, (r) => r.fulfill({ json: { messages: rows.filter((m) => m.threadId === new URL(r.request().url()).searchParams.get("thread")) } }));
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
/** The empty room under the last message. */
const room = (page: Page) => page.locator("#chatMessages").evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom));
/** A line comes under an answer far up in the list. */
async function noteAbove(chat: Chat, page: Page): Promise<void> {
  const height = () => page.locator("#chatMessages .msg", { hasText: "Row 1." }).evaluate((el) => el.getBoundingClientRect().height);
  const before = await height();
  chat.event({ type: "source_check", messageId: "row-1", state: "failed" });
  await expect.poll(height).toBeGreaterThan(before);
}
const scrollUp = (page: Page, px: number) => page.locator("#chatMessages").evaluate((el, d) => { el.scrollTop = el.scrollHeight - el.clientHeight - d; }, px);
/** Two painted frames, and what a transition of the old kind would still have to move. */
const settle = (page: Page) => page.waitForTimeout(450);

/** Notes the answer's place on the screen in every painted frame from the first one it is in. */
async function watchAnswer(page: Page, text: string): Promise<() => Promise<number>> {
  await page.evaluate((t) => {
    const seen: number[] = [];
    Object.assign(window, { __seen: seen });
    const look = () => {
      const el = Array.from(document.querySelectorAll("#chatMessages .msg-bot, #chatMessages .msg-streaming")).find((m) => m.textContent!.includes(t));
      if (el) seen.push((el.querySelector(".msg-body") ?? el).getBoundingClientRect().top);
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

  test("an answer ends the strip of its own question's run, and not of another's", async ({ page }) => {
    const chat = await openChat(page, history(2));
    await chat.ask("q1", T0 + 59_000);
    await chat.steps(run(1, 2));
    await chat.ask("q2", T0 + 119_000);
    await chat.steps(run(2, 1));
    chat.event({ type: "text_delta", delta: "Answer to q1.", turnId: "q1" });
    await expect(page.locator(".msg-streaming")).toBeVisible();
    await expect(strip(page)).toBeVisible();
    chat.answer("q1", T0 + 130_000);
    await expect(page.locator(".msg-bot", { hasText: "Answer to q1" })).toBeVisible();
    await expect(strip(page)).toBeVisible();
    chat.event({ type: "status", status: "", turnId: "q1" });
    await chat.steps(run(2, 2));
    await expect(strip(page).locator('[data-rp-tool="1"]')).toBeVisible();
    // A late frame of the answered one.
    await chat.steps(run(1, 3));
    await expect(strip(page)).not.toHaveClass(/visible/);
    await chat.steps(run(2, 3));
    await expect(strip(page)).toBeVisible();
    chat.answer("q2", T0 + 140_000);
    await expect(strip(page)).not.toHaveClass(/visible/);
  });

  test("an answer that comes before its run's first frame leaves the strip of the run that goes on", async ({ page }) => {
    const chat = await openChat(page, history(2));
    await chat.ask("q1", T0 + 59_000);
    await chat.steps(run(1, 2));
    await chat.ask("q2", T0 + 119_000);
    chat.answer("q2", T0 + 130_000);
    await expect(page.locator(".msg-bot", { hasText: "Answer to q2" })).toBeVisible();
    await expect(strip(page)).toBeVisible();
    for (const late of [run(2, 0), run(2, 1), done(2, 1)]) {
      await chat.steps(late);
      await expect(strip(page)).not.toHaveClass(/visible/);
    }
    await chat.steps(run(1, 3));
    await expect(strip(page)).toBeVisible();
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

/** The site's header has a row more while a run goes on, from the second one after a page load. */
test("a scrolled-up reader keeps their line through run after run, also where the site's header changes height with them", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const chat = await openChat(page, history(20));
  const header = () => page.locator("header").first().evaluate((el) => el.getBoundingClientRect().height);
  await chat.steps(done(1, 1));
  const low = await header();
  await chat.steps(run(2, 9));
  await scrollUp(page, 45);
  const before = await topOf(page, "Row 17.");
  for (const n of [2, 3, 4]) {
    for (const step of [run(n, 0), run(n, 9), done(n, 9)]) {
      await chat.steps(step);
      if (!("completed" in step)) expect(await header()).toBeGreaterThan(low + 5);
      expect(Math.abs(await topOf(page, "Row 17.") - before)).toBeLessThan(1);
    }
    expect(await header()).toBe(low);
  }
});

for (const [name, frame, type] of [
  ["the end of a run", done(2, 9), "request_progress"],
  ["the phase alone", { phase: "idle" }, "agent_status"],
] as const) test(`${name} changes the header's height with the strip closed: the reader's line, and the end, stay`, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const chat = await openChat(page, history(20));
  const list = page.locator("#chatMessages");
  const height = () => list.evaluate((el) => el.clientHeight);
  await chat.steps(done(1, 1));
  await chat.steps(run(2, 9));
  await scrollUp(page, 45);
  const before = await topOf(page, "Row 17.");
  await page.locator(".rp-dismiss").click();
  const small = await height();
  await chat.steps(frame, type);
  expect(await height()).toBeGreaterThan(small + 5);
  expect(Math.abs(await topOf(page, "Row 17.") - before)).toBeLessThan(1);
  // One at the end, when the header grows again.
  await list.evaluate((el) => { el.style.paddingBottom = ""; el.scrollTop = el.scrollHeight; });
  await chat.steps(run(2, 9));
  expect(await height()).toBe(small);
  expect(await fromEnd(page)).toBeLessThan(1);
});

test("the empty room goes out of sight with the reader's own scrolling, and never comes back: the end is the last message", async ({ page }) => {
  const chat = await openChat(page, history(20));
  const list = page.locator("#chatMessages");
  await chat.steps(run(1, 5));
  await scrollUp(page, 45);
  await chat.steps(done(1, 5));
  expect(await room(page)).toBeGreaterThan(80);
  const before = await topOf(page, "Row 17.");
  // Up a little: the text moves as far as the wheel, and the room no further than the last message needs.
  await list.hover();
  await page.mouse.wheel(0, -30);
  await expect.poll(async () => Math.round(await topOf(page, "Row 17.") - before)).toBe(30);
  await page.mouse.wheel(0, -400);
  await expect.poll(() => room(page)).toBe(0);
  await page.mouse.wheel(0, 2000);
  await expect.poll(() => fromEnd(page)).toBeLessThan(1);
  expect(await room(page)).toBe(0);
  await chat.steps(run(2, 3));
  expect(await fromEnd(page)).toBeLessThan(1);
  expect(await room(page)).toBe(0);
});

test("one who sees the empty room and scrolls down is at the end: no line jumps, and the next strip stands under the last message", async ({ page }) => {
  const chat = await openChat(page, history(20));
  const list = page.locator("#chatMessages");
  await chat.steps(run(1, 5));
  await scrollUp(page, 45);
  await chat.steps(done(1, 5));
  const before = await topOf(page, "Row 17.");
  await list.hover();
  await page.mouse.wheel(0, 300);
  await settle(page);
  expect(Math.abs(await topOf(page, "Row 17.") - before)).toBeLessThan(2.5);  // what the list has left to scroll
  // Also after a change higher up, which keeps the lines that are read where they are.
  await noteAbove(chat, page);
  await chat.steps(run(2, 3));
  expect(await room(page)).toBe(0);
  expect(await fromEnd(page)).toBeLessThan(1);
});

test("a change above a reader who sees the empty room does not make them one at the end", async ({ page }) => {
  const chat = await openChat(page, history(20));
  await chat.steps(run(1, 5));
  await scrollUp(page, 45);
  await chat.steps(done(1, 5));
  const before = await topOf(page, "Row 17.");
  await noteAbove(chat, page);
  for (const step of [run(2, 6), done(2, 6)]) {
    await chat.steps(step);
    expect(Math.abs(await topOf(page, "Row 17.") - before)).toBeLessThan(1);
  }
});

test("a message missed in a gap comes into the empty room, and the reader keeps their line", async ({ page }) => {
  const chat = await openChat(page, history(20));
  await chat.steps(run(1, 5));
  await scrollUp(page, 45);
  await chat.steps(done(1, 5));
  const [before, had] = [await topOf(page, "Row 17."), await room(page)];
  chat.rows.push(row("late", "bot", "A late one.", T0 + 90_000));
  await chat.cut();
  await expect(page.locator(".msg-bot", { hasText: "A late one." })).toBeVisible({ timeout: 15_000 });
  expect(Math.abs(await topOf(page, "Row 17.") - before)).toBeLessThan(1);
  expect(await room(page)).toBeLessThan(had - 20);
});

test("the empty room does not go along to an empty thread", async ({ page }) => {
  const chat = await openChat(page, history(20));
  await chat.steps(run(1, 5));
  await scrollUp(page, 45);
  await chat.steps(done(1, 5));
  expect(await room(page)).toBeGreaterThan(80);
  await page.locator(".thread-item", { hasText: "other" }).click();
  await expect(page.locator("#chatMessages .msg")).toHaveCount(0);
  expect(await room(page)).toBe(0);
});

test("an answer in one thread ends the strip of its own run, whichever thread is open", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.ask("q1", T0 + 59_000);
  await chat.steps(run(1, 1));
  // Question 2 is asked in the other thread.
  chat.event({ type: "status", status: "Thinking...", turnId: "q2", threadId: OTHER });
  await chat.steps(run(2, 1));
  chat.answer("q1", T0 + 130_000);
  await expect(page.locator(".msg-bot", { hasText: "Answer to q1" })).toBeVisible();
  chat.event({ type: "status", status: "", turnId: "q1" });
  await chat.steps(run(2, 2));
  await expect(strip(page)).toBeVisible();
  chat.event({ type: "message", threadId: OTHER, message: row("answer-q2", "bot", "Elsewhere.", T0 + 140_000, "q2", OTHER) });
  await expect(strip(page)).not.toHaveClass(/visible/);
  await chat.steps(run(2, 3));
  await expect(strip(page)).not.toHaveClass(/visible/);
});

test("an answer that came while the connection was down leaves the strip of a run in another thread", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.ask("q1", T0 + 59_000);
  await chat.steps(run(2, 1));
  chat.rows.push(row("answer-q1", "bot", "Answer to q1.", T0 + 130_000));
  await chat.cut();
  await expect(page.locator(".msg-bot", { hasText: "Answer to q1" })).toBeVisible({ timeout: 15_000 });
  await expect(strip(page)).toBeVisible();
  await chat.steps(run(2, 2));
  await expect(strip(page)).toBeVisible();
  // And question 1's own late frame stays away.
  await chat.steps(run(1, 1));
  await expect(strip(page)).not.toHaveClass(/visible/);
});

test("a run of no question here (Telegram, Slack) ends with its own last frame, and no answer ends it", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.ask("q1", T0 + 59_000);
  await chat.steps(run(2, 1, { turnId: undefined }));
  chat.answer("q1", T0 + 130_000);
  await expect(page.locator(".msg-bot", { hasText: "Answer to q1" })).toBeVisible();
  chat.event({ type: "status", status: "", turnId: "q1" });
  await chat.steps(run(2, 2, { turnId: undefined }));
  await expect(strip(page)).toBeVisible();
  await chat.steps({ ...done(2, 2), turnId: undefined });
  await expect(strip(page)).not.toHaveClass(/visible/);
});

test("the strip's × holds for the runs it closed, and not for an earlier one", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.steps(run(1, 1));
  await chat.steps(run(2, 1));
  await page.locator(".rp-dismiss").click();
  await chat.steps(run(2, 2));
  await expect(strip(page)).not.toHaveClass(/visible/);
  // The server tells of an earlier run again when a later one is cleared.
  await chat.steps(run(1, 2));
  await expect(strip(page)).toBeVisible();
  await page.locator(".rp-dismiss").click();
  for (const closed of [run(1, 3), run(2, 3)]) {
    await chat.steps(closed);
    await expect(strip(page)).not.toHaveClass(/visible/);
  }
  // A restarted server numbers its runs from 1 again.
  await chat.steps(run(1, 0, { turnId: "q9", startedAt: T0 + 900_000 }));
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
