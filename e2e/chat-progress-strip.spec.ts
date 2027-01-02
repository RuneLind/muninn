/**
 * The strip with a running answer's steps on /chat: where it stands, what moves
 * when it comes, grows and goes, and when it stays away.
 *
 * All of it is geometry in a real layout, so no unit test reaches it. The steps
 * (SSE) and the messages (WebSocket) come on two channels, and either can be
 * first; here the test sends both, so each order happens on purpose. Nothing is
 * read from the database. Runs against the config's shared server.
 */
import type { Page, WebSocketRoute } from "@playwright/test";
import { test, expect } from "./page-scripts.ts";

const BOT = "e2e-bot";
const USER = { userId: "viewer-1", username: "E2E Viewer", platform: "web" };
const CONV = "conv-1";
const THREAD = "thread-1";
/** Another of the reader's threads, with no message in it. */
const OTHER = "thread-2";
const T0 = 1_700_000_000_000;
const WORDS = "Some words to fill a line. ".repeat(12);

type Row = { id: string; sender: string; text: string; timestamp: number; threadId: string; turnId?: string; sourceCheck?: object };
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
  /** What the server says on the socket when a turn's tool begins. */
  tool: (turnId: string, more?: object) => void;
  cut: () => Promise<void>;
  /** The thread's running turns and what they have written, as the server tells them after a gap. */
  running: Record<string, string>;
  texts: Record<string, string>;
  /** Until this, a read of messages waits. */
  read: Promise<void>;
  reads: number;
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

async function openChat(page: Page, rows: Row[], bot: object = {}): Promise<Chat> {
  const steps = await fakeSteps(page);
  let socket: WebSocketRoute | undefined;
  const chat: Chat = {
    rows, steps, running: {}, texts: {}, read: Promise.resolve(), reads: 0,
    event: (e) => socket!.send(JSON.stringify({ conversationId: CONV, threadId: THREAD, ...e })),
    ask: async (id, at) => {
      const text = `Question ${id}`;
      rows.push(row(id, "user", text, at));
      chat.event({ type: "message", message: row(id, "user", text, at) });
      chat.event({ type: "status", status: "Thinking...", turnId: id });
      await expect(page.locator(".msg-user", { hasText: text })).toBeVisible();
    },
    answer: (turnId, at, text = `Answer to ${turnId}. ${WORDS.repeat(3)}`) => {
      const said = row(`answer-${turnId}`, "bot", text, at, turnId);
      rows.push(said);
      chat.event({ type: "message", message: said });
    },
    tool: (turnId, more = {}) => {
      chat.event({ type: "stream_clear", turnId, ...more });
      chat.event({ type: "tool_status", text: "Searching", turnId, ...more });
      chat.event({ type: "status", status: "Searching", turnId, ...more });
    },
    cut: () => socket!.close({ code: 1012 }),
  };
  await page.route("**/chat/bots", (r) => r.fulfill({ json: { bots: [{ name: BOT, showWaterfall: true, ...bot }, { name: "stripless", showWaterfall: false }], connectors: [] } }));
  await page.route("**/api/users*", (r) => r.fulfill({ json: { users: [USER] } }));
  await page.route("**/chat/bot-preferences/**", (r) => r.fulfill({ json: { userId: null } }));
  await page.route(`**/chat/threads/${USER.userId}/${BOT}`, (r) => r.fulfill({ json: { threads: [{ id: THREAD, name: "main", kind: "chat", messageCount: rows.length }, { id: OTHER, name: "other", kind: "chat", messageCount: 0 }] } }));
  await page.route(`**/chat/conversations/${CONV}/messages*`, async (r) => {
    chat.reads++;
    await chat.read;
    await r.fulfill({ json: { messages: rows.filter((m) => m.threadId === new URL(r.request().url()).searchParams.get("thread")) } });
  });
  await page.routeWebSocket("**/chat/ws", (ws) => {
    socket = ws;
    ws.send(JSON.stringify({ type: "snapshot", conversations: [{ id: CONV, type: "web", botName: BOT, userId: USER.userId, username: USER.username, messages: [], threadStatus: { [THREAD]: chat.running }, turnText: { [THREAD]: chat.texts } }] }));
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
/** In the list, not on the screen: two tests below make what stands above the list higher, and the list starts lower then. */
const topOf = (page: Page, text: string) => page.locator("#chatMessages .msg", { hasText: text }).evaluate((el) => el.getBoundingClientRect().top - el.parentElement!.getBoundingClientRect().top);
const stripHeight = (page: Page) => strip(page).evaluate((el) => el.getBoundingClientRect().height);
/** What the list holds under its last message. */
const under = (page: Page) => page.locator("#chatMessages").evaluate((el) => el.scrollHeight - el.scrollTop - (el.lastElementChild!.getBoundingClientRect().bottom - el.getBoundingClientRect().top));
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

  test("a reader who has scrolled up keeps their line when the strip comes, grows and goes", async ({ page }) => {
    const chat = await openChat(page, history(20));
    await chat.steps(run(1, 1));
    await scrollUp(page, 900);
    const before = await topOf(page, "Row 17.");
    for (const step of [run(1, 5), done(1, 5), run(2, 0)]) {
      await chat.steps(step);
      expect(await strip(page).isVisible()).toBe(!("completed" in step));
      expect(Math.abs(await topOf(page, "Row 17.") - before)).toBeLessThan(1);
      expect(await covered(page)).toEqual([]);
    }
  });

  test("a reader nearer the end than the strip is high comes to the end when it goes: the text slides once, and nothing is hidden", async ({ page }) => {
    const chat = await openChat(page, history(20));
    const plain = await under(page);
    await chat.steps(run(1, 5));
    await scrollUp(page, 45);
    const [before, height] = [await topOf(page, "Row 17."), await stripHeight(page)];
    await chat.steps(done(1, 5));
    const slid = await topOf(page, "Row 17.") - before;
    expect(slid).toBeGreaterThan(20);
    // They were 45 px from the end and get the strip's room, no more: nothing above the list changes its height with it.
    expect(Math.abs(slid - (height - 45))).toBeLessThan(1);
    // Now they are at the end, and stay there.
    for (const step of [run(2, 0), run(2, 5), done(2, 5)]) {
      expect(await fromEnd(page)).toBeLessThan(1);
      expect(Math.abs(await under(page) - plain)).toBeLessThan(1);
      await chat.steps(step);
    }
    expect(await topOf(page, "Row 17.") - before).toBe(slid);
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

/** The strip has heard of what came before this: a place, another height. */
const heard = (page: Page) => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
const field = async (page: Page, lines: number) => {
  const before = await stripHeight(page);
  await page.locator("#chatInput").fill("A line about tides.\n".repeat(lines));
  await expect.poll(() => stripHeight(page), { message: "the strip gets another height" }).not.toBe(before);
};
for (const [name, ways] of Object.entries({
  "the phone is turned": [(p) => p.setViewportSize({ width: 844, height: 390 }), (p) => p.setViewportSize({ width: 390, height: 844 })],
  "a long message is written and sent": [(p) => field(p, 9), (p) => field(p, 0)],
} satisfies Record<string, ((page: Page) => Promise<void>)[]>)) {
test(`${name}: one who sees the newest step of the strip goes on seeing it`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const chat = await openChat(page, history(20));
  const left = () => strip(page).evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
  let tools = 15;
  await chat.steps(run(1, tools));
  for (const way of ways) {
    await way(page);
    await expect.poll(left, { message: "before the next step" }).toBe(0);
    await chat.steps(run(1, ++tools));
    expect(await left(), "the next step").toBe(0);
  }
});

test(`${name}: one who reads further up in the strip keeps the step under its head`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const chat = await openChat(page, history(20));
  const read = () => strip(page).evaluate((el) => {
    const head = el.querySelector(".rp-header")!.getBoundingClientRect().bottom;
    return [...el.querySelectorAll(".rp-wf-row")].findIndex((r) => r.getBoundingClientRect().bottom > head + 4);
  });
  let tools = 40;
  await chat.steps(run(1, tools));
  await strip(page).evaluate((el) => { el.scrollTop = 500; });
  await heard(page);
  const step = await read();
  expect(step).toBeGreaterThan(8);
  for (const way of ways) {
    await way(page);
    await heard(page);
    expect(await read(), "before the next step").toBe(step);
    await chat.steps(run(1, ++tools));
    expect(await read(), "the next step").toBe(step);
  }
});
}

test("a letter more in a long message: one who sees the newest step of the strip goes on seeing it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const chat = await openChat(page, history(20));
  await chat.steps(run(1, 15));
  await field(page, 9);
  await heard(page);
  // Safari moves the strip while the field is measured: that takes room from what is under the strip for a moment.
  const moved = await page.locator("#chatInput").evaluate((el) => {
    const strip = document.getElementById("requestProgress")!, own = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight")!;
    Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => { strip.scrollTop -= 29; return own.get!.call(el); } });
    const before = strip.scrollTop;
    void el.scrollHeight;
    const by = before - strip.scrollTop;
    strip.scrollTop = before;
    return by;
  });
  expect(moved).toBe(29);
  await heard(page);
  await page.locator("#chatInput").press("a");
  await heard(page);
  await chat.steps(run(1, 16));
  expect(await strip(page).evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))).toBe(0);
  // And one who scrolls up as a letter comes is there afterwards.
  await strip(page).evaluate((el) => { el.scrollTop = 100; document.getElementById("chatInput")!.dispatchEvent(new Event("input")); });
  await heard(page);
  expect(await strip(page).evaluate((el) => el.scrollTop)).toBe(100);
});

test("a strip that was scrolled up, goes and comes back shows the newest step", async ({ page }) => {
  const chat = await openChat(page, history(20));
  await chat.steps(run(1, 15));
  await strip(page).evaluate((el) => { el.scrollTop = 20; });
  await heard(page); // the strip has heard of it
  await chat.steps(done(1, 15));
  await expect(strip(page)).not.toHaveClass(/visible/);
  await chat.steps(run(1, 16));
  expect(await strip(page).evaluate((el) => [el.scrollHeight > el.clientHeight + 50, Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)])).toEqual([true, 0]);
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

test("three runs one after another, the reader far up: their line stays put to the pixel, and the site's header keeps its height", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const chat = await openChat(page, history(20));
  const header = () => page.locator("header").first().evaluate((el) => el.getBoundingClientRect().height);
  await chat.steps(done(1, 1));
  const low = await header();
  await scrollUp(page, 900);
  const before = await topOf(page, "Row 13.");
  for (const n of [2, 3, 4]) {
    for (const step of [run(n, 0), run(n, 9), done(n, 9)]) {
      await chat.steps(step);
      expect(await header()).toBe(low);
      expect(await topOf(page, "Row 13.")).toBe(before);
    }
  }
});

for (const [name, frame, back, type] of [
  ["the end of a run", done(2, 9), run(2, 9), "request_progress"],
  ["the phase alone", { phase: "idle" }, { phase: "a phase of its own" }, "agent_status"],
] as const) test(`${name} changes the room above the list with the strip closed: the reader's line, and the end, stay`, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const chat = await openChat(page, history(20));
  const height = () => page.locator("#chatMessages").evaluate((el) => el.clientHeight);
  // The site's header has one height whatever goes on. Here it is made higher while a run is on, and
  // stands for anything above the list that could grow with one.
  await page.evaluate(() => {
    type Show = (s: { phase?: string; completed?: boolean } | null) => void;
    const shown = window as unknown as Record<string, Show>;
    for (const name of ["updateAgentStatus", "updateAgentStatusFromProgress"]) {
      const real = shown[name]!;
      shown[name] = (s) => {
        real(s);
        document.documentElement.style.setProperty("--header-h", !s || s.phase === "idle" || s.completed ? "49px" : "79px");
      };
    }
  });
  await chat.steps(done(1, 1));
  await chat.steps(run(2, 9));
  await scrollUp(page, 900);
  const before = await topOf(page, "Row 13.");
  await page.locator(".rp-dismiss").click();
  const small = await height();
  await chat.steps(frame, type);
  expect(await height()).toBeGreaterThan(small + 5);
  expect(await topOf(page, "Row 13.")).toBe(before);
  // One at the end, when it grows again.
  await scrollUp(page, 0);
  await chat.steps(back, type);
  expect(await height()).toBe(small);
  expect(await fromEnd(page)).toBeLessThan(1);
});

test("a reader 45 px from the end closes the strip with ×, opens a source page beside the answer and closes it: at the end or on their line each time, and no blank under the last message", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const rows = history(20);
  const around = { before: "", sentence: "The words.", after: "" };
  Object.assign(rows[19]!, {
    text: `<p>Row 19. ${WORDS}<span class="src-slot"></span></p>`,
    sourceCheck: { state: "done", marks: [{ mark: "full", no: 1 }], claims: [{ text: "A claim.", place: { wiki: "w", relPath: "a.md", title: "A page", heading: "", around, missing: [] } }] },
  });
  await page.route("**/wiki?*", (r) => r.fulfill({ contentType: "text/html", body: "<p>The words.</p>" }));
  const chat = await openChat(page, rows, { answerSources: true });
  const mark = page.locator("#chatMessages .src-slot[data-sign]");
  await expect(mark).toHaveCount(1);
  const plain = await under(page);
  await chat.steps(run(1, 5));
  await scrollUp(page, 45);
  const presses: [string, () => Promise<void>][] = [
    ["×", () => page.locator(".rp-dismiss").click()],
    ["the page", async () => { await mark.click(); await page.getByRole("button", { name: "Show the place on the page" }).click(); await expect(page.locator(".src-over")).toBeVisible(); }],
    ["back", async () => { await page.getByRole("button", { name: "All sources" }).click(); await expect(page.locator(".src-over")).toBeHidden(); }],
  ];
  for (const [name, press] of presses) {
    const before = (await mark.boundingBox())!.y;
    await press();
    await settle(page);
    const held = Math.abs((await mark.boundingBox())!.y - before) < 1, atEnd = await fromEnd(page) < 1;
    expect([name, held || atEnd, Math.abs(await under(page) - plain) < 1]).toEqual([name, true, true]);
  }
  await expect(strip(page)).not.toHaveClass(/visible/);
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
  chat.event({ type: "message", message: row("reminder", "bot", "A reminder.", T0 + 60_000) });
  await expect(page.locator(".msg-bot", { hasText: "A reminder." })).toBeVisible();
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

test("another user: the strip that is up goes, and the next run has one", async ({ page }) => {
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
});

test("a bot without a strip: the one that is up goes, and is back with the bot that shows it", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.steps(run(1, 1));
  await expect(strip(page)).toBeVisible();
  await page.locator('.bot-pill[data-bot="stripless"]').click();
  await expect(strip(page)).not.toHaveClass(/visible/);
  await page.locator(`.bot-pill[data-bot="${BOT}"]`).click();
  await expect(strip(page)).toBeVisible();
  await chat.steps(run(1, 2));
  await expect(strip(page)).toBeVisible();
});

test("a turn that ends without an answer leaves the strip of a run in another thread, also for its next frames", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.ask("q1", T0 + 59_000);
  await chat.steps(run(2, 1));
  chat.event({ type: "status", status: "", turnId: "q1" });
  await expect(page.locator(".typing-indicator")).toHaveCount(0);
  await expect(strip(page)).toBeVisible();
  await chat.steps(run(2, 2));
  await expect(strip(page)).toBeVisible();
});

for (const by of ["snapshot", "status"] as const) test(`a question that a late read told of as over: the next ${by} that says it runs brings its strip back`, async ({ page }) => {
  const chat = await openChat(page, history(2));
  let release!: () => void;
  chat.read = new Promise((done) => { release = done; });
  const reads = chat.reads;
  await chat.cut();
  await expect.poll(() => chat.reads, { timeout: 15_000 }).toBeGreaterThan(reads);
  // The connection goes again, and question 1 is asked: the read holds it, and nothing has said that it runs.
  if (by === "snapshot") chat.running = { q1: "Searching" };
  await chat.cut();
  chat.rows.push(row("q1", "user", "Question q1", T0 + 59_000));
  await chat.steps(run(1, 1));
  release();
  await expect(page.locator(".msg-user", { hasText: "Question q1" })).toBeVisible();
  await expect(strip(page)).not.toHaveClass(/visible/);
  if (by === "status") {
    // The connection is back, and so is what it missed.
    chat.rows.push(row("late", "bot", "A late one.", T0 + 60_000));
    await expect(page.locator(".msg-bot", { hasText: "A late one." })).toBeVisible({ timeout: 15_000 });
    await expect(strip(page)).not.toHaveClass(/visible/);
    chat.event({ type: "status", status: "Searching", turnId: "q1" });
  }
  await expect(strip(page)).toBeVisible({ timeout: 15_000 });
  await chat.steps(run(1, 2));
  await expect(strip(page)).toBeVisible();
});

for (const first of ["the socket", "the steps"]) test(`text hides the strip until the run's next tool, with ${first} first`, async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.ask("q1", T0 + 59_000);
  await chat.steps(run(1, 1));
  chat.event({ type: "text_delta", delta: "Let me look.", turnId: "q1" });
  await expect(strip(page)).not.toHaveClass(/visible/);
  await chat.steps(run(1, 1, { inputTokens: 10 }));
  await expect(strip(page)).not.toHaveClass(/visible/);
  if (first === "the steps") await chat.steps(run(1, 2));
  chat.tool("q1");
  if (first === "the socket") await chat.steps(run(1, 2));
  await expect(strip(page).locator('[data-rp-tool="1"]')).toBeVisible();
  chat.event({ type: "text_delta", delta: "Here it is.", turnId: "q1" });
  await expect(strip(page)).not.toHaveClass(/visible/);
  await chat.steps(run(2, 0));
  await expect(strip(page)).toBeVisible();
});

test("two questions run and the older begins to write: its next frames do not open the strip over its text", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.ask("q1", T0 + 59_000);
  await chat.steps(run(1, 1));
  await chat.ask("q2", T0 + 119_000);
  await chat.steps(run(2, 1));
  chat.event({ type: "text_delta", delta: "Let me look.", turnId: "q1" });
  await expect(page.locator(".msg-streaming")).toBeVisible();
  await expect(strip(page)).toBeVisible();
  await chat.steps(run(1, 1));
  await expect(strip(page)).not.toHaveClass(/visible/);
  chat.tool("q1");
  await chat.steps(run(1, 2));
  await expect(strip(page)).toBeVisible();
});

test("text that comes before the page has heard of its run: the first frame does not open the strip", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.ask("q1", T0 + 59_000);
  chat.event({ type: "text_delta", delta: "Let me look.", turnId: "q1" });
  await expect(page.locator(".msg-streaming")).toBeVisible();
  await chat.steps(run(1, 0));
  await expect(strip(page)).not.toHaveClass(/visible/);
  chat.tool("q1");
  await chat.steps(run(1, 1));
  await expect(strip(page)).toBeVisible();
});

test("a run that writes in another thread has no strip either, until its next tool", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.steps(run(2, 1));
  chat.event({ type: "text_delta", delta: "Let me look.", turnId: "q2", threadId: OTHER });
  await expect(strip(page)).not.toHaveClass(/visible/);
  chat.tool("q2", { threadId: OTHER });
  await chat.steps(run(2, 2));
  await expect(strip(page)).toBeVisible();
});

test("text that began, and a tool that followed it, while the connection was down", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.ask("q1", T0 + 59_000);
  await chat.steps(run(1, 1));
  chat.running = { q1: "Writing response..." };
  chat.texts = { q1: "Let me look." };
  await chat.cut();
  await expect(page.locator(".msg-streaming")).toBeVisible({ timeout: 15_000 });
  await expect(strip(page)).not.toHaveClass(/visible/);
  chat.running = { q1: "Searching" };
  chat.texts = {};
  await chat.cut();
  await chat.steps(run(1, 2));
  await expect(strip(page)).toBeVisible({ timeout: 15_000 });
});

test("the strip's × holds for the run, and the next run shows it", async ({ page }) => {
  const chat = await openChat(page, history(2));
  await chat.steps(run(1, 1));
  await page.locator(".rp-dismiss").click();
  await expect(strip(page)).not.toHaveClass(/visible/);
  chat.tool("q1");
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
  const chat = await openChat(page, history(2), { showWaterfall: false });
  await chat.steps(run(1, 3));
  await expect(page.locator("#agentPhase")).toContainText("canary-model-9");
  await expect(strip(page)).not.toHaveClass(/visible/);
  await chat.steps(done(1, 3));
  await expect(strip(page)).not.toHaveClass(/visible/);
});

test("the main dashboard's strip is as it was: a finished run stays, with its tokens and its trace, until × or the run is cleared", async ({ page }) => {
  const steps = await fakeSteps(page);
  await page.goto("/status");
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
