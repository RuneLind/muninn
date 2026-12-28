/**
 * Three things of /chat in a real browser: the steps of the question that still
 * runs when a later one is answered first; a phone's header, which stays as high
 * and lets no message move when a tool's status comes, changes and goes; and the
 * link from the «Last response» card to its trace, for those who may open one.
 *
 * Boots two muninns of its own (one on the pod's profile, where the same person
 * is an admin through a proxy and a teammate without one), an invented wiki
 * behind a real tool server, and a model service of the test's own.
 *
 * ENV PREREQUISITE: `bun run db:setup:test`. Ports come from `e2e/ports.ts`.
 */
import { test, expect, type Page, type WebSocketRoute } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import { startSourceModel, type AnswerRule, type SourceModel } from "../src/test/fake-source-model.ts";
import { LIBRARY, writeLibrary } from "../src/test/library-wiki.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const BASE = `http://127.0.0.1:${e2ePort("chat-steps-and-header")}`;
const NAIS_BASE = `http://127.0.0.1:${e2ePort("chat-steps-and-header/nais")}`;
const BOT = "e2esteps";
const USER = "e2e-steps";
const SECRET = "e2e-steps-secret-not-real";
/** A request a proxy passed on is no loopback one, so the server's role for the login holds (auth-zones.spec.ts). */
const AS_ADMIN = { "x-forwarded-for": "203.0.113.9", "x-muninn-token": SECRET };

const FIRST: AnswerRule = { question: "The first question?", read: ["concepts/Loans.md"], answer: "The answer to the first." };
const LATER: AnswerRule = { question: "The later question?", answer: "The answer to the later." };

interface Conversation { id: string; userId: string; botName: string }

const servers: ChildProcess[] = [];
let model: SourceModel | undefined;
let root = "";
let sql: ReturnType<typeof postgres> | undefined;

async function clean(): Promise<void> {
  await sql!`DELETE FROM messages WHERE user_id = ${USER}`;
  await sql!`DELETE FROM threads WHERE user_id = ${USER}`;
  await sql!`DELETE FROM users WHERE id = ${USER}`;
}

test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "muninn-e2e-steps-"));
  const lib = writeLibrary(root, BOT);
  await assertPortFree(e2ePort("chat-steps-and-header/fake"));
  model = await startSourceModel(e2ePort("chat-steps-and-header/fake"));
  model.rules = [FIRST, LATER];
  writeFileSync(path.join(lib.botDir, "config.json"), JSON.stringify({ connector: "openai-compat", model: "m", baseUrl: model.baseUrl }));
  sql = postgres(TEST_DB, { max: 2 });
  await clean();
  await sql`INSERT INTO users (id, username, display_name, platform) VALUES (${USER}, 'Kari Nordmann', 'Kari Nordmann', 'web')`;

  const boot = async (base: string, extra: Record<string, string>) => {
    const { port } = new URL(base);
    await assertPortFree(Number(port));
    const server = spawn("bun", ["run", "src/index.ts"], {
      cwd: path.resolve(import.meta.dirname, ".."),
      env: {
        ...process.env, ...e2eEnv(),
        DATABASE_URL: TEST_DB, DASHBOARD_PORT: port, DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false",
        MUNINN_BOTS_DIR: lib.bots, WIKI_EXTRA: `${LIBRARY}=${lib.wiki}`, WIKI_READONLY_ROOTS: lib.wiki, WIKI_MODEL_ROOTS: lib.wiki,
        ...extra,
      },
      stdio: "ignore",
    });
    servers.push(server);
    await waitForOwnServer(server, `${base}/api/live`);
  };
  await Promise.all([
    boot(BASE, {}),
    boot(NAIS_BASE, {
      MUNINN_PROFILE: "nais", MUNINN_AUTH: "local", MUNINN_LOCAL_TOKEN: SECRET, MUNINN_LOCAL_USER: USER,
      MUNINN_LOCAL_ROLE: "admin", MUNINN_ADMIN_IDENTS: "X100099", MUNINN_ALLOWED_ORIGINS: NAIS_BASE,
    }),
  ]);
});

test.afterEach(() => {
  model!.gate = null;
  model!.fail = null;
});

test.afterAll(async () => {
  for (const server of servers) server.kill("SIGTERM");
  model?.stop();
  try {
    if (sql) await clean();
  } finally {
    await sql?.end();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

const newThread = async (name: string, description: string | null = null) =>
  (await sql!<{ id: string }[]>`INSERT INTO threads (user_id, bot_name, name, description) VALUES (${USER}, ${BOT}, ${name}, ${description}) RETURNING id`)[0]!.id;
const goTo = (page: Page, thread: string) => page.locator(`.thread-item[data-id="${thread}"]`).click();
async function open(page: Page, threadId: string, base = BASE): Promise<void> {
  // «Skip extractions» is ticked: the memory readings would call the developer's own Haiku.
  await page.addInitScript(() => localStorage.setItem("muninn-skip-extractions", "1"));
  await page.goto(`${base}/chat?bot=${BOT}&user=${USER}&thread=${threadId}`);
  await expect(page.locator("#chatInput")).toBeEnabled();
}
async function ask(page: Page, question: string): Promise<void> {
  await page.locator("#chatInput").fill(question);
  await page.locator("#chatInput").press("Enter");
}
const answerOf = (page: Page, rule: AnswerRule) => page.locator(".msg-bot", { hasText: rule.answer });

/** Each request of the model waits for `release(question, n)`, the n-th the question makes. */
function holdModel(): (rule: AnswerRule, n?: number) => void {
  const gates = new Map<string, { go: () => void; open: Promise<void> }>();
  const gate = (key: string) => {
    if (!gates.has(key)) {
      const { promise, resolve } = Promise.withResolvers<void>();
      gates.set(key, { go: resolve, open: promise });
    }
    return gates.get(key)!;
  };
  const made = new Map<string, number>();
  model!.gate = (request) => {
    const rule = [FIRST, LATER].find((r) => request.prompt.endsWith(r.question))!;
    const n = (made.get(rule.question) ?? 0) + 1;
    made.set(rule.question, n);
    return gate(`${rule.question}${n}`).open;
  };
  return (rule, n = 1) => gate(`${rule.question}${n}`).go();
}

for (const [size, use] of Object.entries({
  wide: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
})) test.describe(size, () => {
  test.use(use);

  test("two questions at once, the later answered first: the steps of the one that still runs come back", async ({ page }) => {
    const release = holdModel();
    await open(page, await newThread(`two ${size}`));
    const strip = page.locator("#requestProgress");
    const step = strip.locator(".rp-wf-row");
    await ask(page, FIRST.question);
    release(FIRST);
    await expect(step).toHaveCount(1);
    await ask(page, LATER.question);
    // The newest that runs, with no step yet.
    await expect(step).toHaveCount(0);
    await expect(strip).toBeVisible();
    release(LATER);
    await expect(answerOf(page, LATER)).toBeVisible();
    await expect(step).toHaveCount(1);
    await expect(strip).toBeVisible();
    if (size === "wide") {
      await expect(page.locator("#agentStatus")).toHaveClass(/working/);
      await expect(page.locator("#agentPhase")).toHaveText("Calling OpenAI (m)");
    }
    release(FIRST, 2);
    await expect(answerOf(page, FIRST)).toBeVisible();
    await expect(strip).not.toHaveClass(/visible/);
    if (size === "wide") {
      await expect(page.locator("#agentStatus")).not.toHaveClass(/working/);
      await expect(page.locator("#agentPhase")).toHaveText("Idle");
    }
  });
});

const STATUSES = [
  "Søker",
  "Leser siden: concepts/Aapningstider-for-barneavdelingen.md",
  "Searching the knowledge base: how long a reader who has cards at two libraries may keep a book, and where to return it",
  "Mellomlagringsadministrasjonsoppdateringsprosessenutenmellomrom",
  "Reading",
];
const NAMES: Record<string, [string, string | null]> = {
  short: ["main", null],
  long: ["Hvor lenge kan en bok lånes her", "What this conversation is about, in a line that is longer than a phone is wide"],
  "very long": ["Mellomlagringsadministrasjonsoppdateringsprosessen for a reader who has cards at two libraries, and what when a book goes back to the other of them", null],
  // Another agent's thread has a button in the header too.
  "peer's": ["peer:library/desk", null],
};

/** Opens a new thread of twelve messages, where `say` is the server telling a turn's status, and `write` the turn's running text. */
async function openScripted(page: Page, name: string, description: string | null = null, paused: string | null = null) {
  const thread = await newThread(name, description);
  if (paused) await sql!`UPDATE threads SET auto_respond_paused = true, pause_reason = ${paused} WHERE id = ${thread}`;
  for (let i = 0; i < 12; i++) {
    await sql!`INSERT INTO messages (user_id, bot_name, username, role, content, platform, thread_id, created_at)
      VALUES (${USER}, ${BOT}, 'Kari Nordmann', ${i % 2 ? "assistant" : "user"}, ${`Row ${i}. ${"Some words to fill a line. ".repeat(8)}`}, 'web', ${thread}, now() - ${20 - i} * interval '1 minute')`;
  }
  let socket: WebSocketRoute | undefined, conversationId = "";
  await page.routeWebSocket("**/chat/ws", (ws) => {
    socket = ws;
    ws.connectToServer().onMessage((m) => {
      const e = JSON.parse(String(m)) as { conversation?: Conversation; conversations?: Conversation[] };
      conversationId ||= [e.conversation, ...(e.conversations ?? [])].find((c) => c?.userId === USER && c.botName === BOT)?.id ?? "";
      ws.send(m);
    });
  });
  await open(page, thread);
  await expect(page.locator(".msg")).toHaveCount(12);
  await expect.poll(() => conversationId).not.toBe("");
  const tell = (event: object) => socket!.send(JSON.stringify({ conversationId, threadId: thread, turnId: "q", ...event }));
  return {
    say: async (text: string) => {
      tell({ type: "status", status: text });
      await expect(page.locator("#chatStatus")).toHaveText(text);
    },
    tell,
    write: async (text: string) => {
      tell({ type: "text_delta", delta: text });
      await expect(page.locator(".msg-streaming")).toHaveText(text);
    },
  };
}

for (const width of [820, 1440]) for (const kind of ["short", "very long"]) test(`${width} px, a ${kind} name: a turn's statuses leave one at the end there, and one further up on their line`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  const { say, write } = await openScripted(page, `${NAMES[kind]![0]} at the end ${width}`);
  const list = page.locator("#chatMessages");
  const at = () => list.evaluate((el) => ({
    fromEnd: el.scrollHeight - el.scrollTop - el.clientHeight,
    line: document.querySelectorAll(".msg-body")[6]!.getBoundingClientRect().top,
    header: document.getElementById("chatHeader")!.getBoundingClientRect().height,
  }));
  for (const up of [0, 400]) {
    await list.evaluate((el, d) => { el.scrollTop = el.scrollHeight - el.clientHeight - d; }, up);
    const before = await at();
    for (const text of ["Thinking...", "Reading", STATUSES[2]!, "Reading", STATUSES[2]!, ""]) {
      await say(text);
      const now = await at();
      if (up) expect(Math.abs(now.line - before.line), `their line at «${text}»`).toBeLessThan(1);
      else expect(now.fromEnd, `from the end at «${text}»`).toBeLessThan(1);
      // The case is there only when the long status makes the header higher.
      if (kind === "very long" && text === STATUSES[2]) expect(now.header).toBeGreaterThan(before.header + 10);
    }
  }
  // A running text that fills the view: no message is left there to hold the place by.
  await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await say("Reading");
  await write("Some words of a long answer. ".repeat(400).trim());
  await expect.poll(async () => (await at()).fromEnd).toBeLessThan(1);
  for (const text of ["Reading", STATUSES[2]!, "Reading"]) {
    await say(text);
    expect((await at()).fromEnd, `under a long text, from the end at «${text}»`).toBeLessThan(1);
  }
});

const fromEnd = (page: Page) => page.locator("#chatMessages").evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
/** Puts the reader so many pixels above the end, and gives where a message on their screen then is. */
const readUp = (page: Page, up: number) => page.locator("#chatMessages").evaluate((el, d) => { el.scrollTop = el.scrollHeight - el.clientHeight - d; }, up).then(() => lineAt(page));
const lineAt = (page: Page) => page.evaluate(() => {
  const rows = document.querySelectorAll(".msg-body");
  return rows[rows.length - 2]!.getBoundingClientRect().top;
});

for (const [size, use] of Object.entries({
  "390 px": { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  "820 px": { viewport: { width: 820, height: 844 } },
  "1440 px": { viewport: { width: 1440, height: 900 } },
})) test.describe(size, () => {
  test.use(use);

  test("a tool call after a text with two code blocks: one at the end stays there", async ({ page }) => {
    const { tell } = await openScripted(page, `code ${size}`);
    await readUp(page, 0);
    tell({ type: "text_delta", delta: "Two ways:\n\n```ts\nconst loans = 1;\n```\n\nand\n\n```sh\nls shelves\n```\n" });
    await expect(page.locator(".msg-streaming pre")).toHaveCount(2);
    await expect.poll(() => fromEnd(page)).toBeLessThan(1);
    tell({ type: "stream_clear" });
    tell({ type: "tool_status", text: "First tool" });
    await expect(page.locator(".msg-tool-status")).toHaveText("First tool");
    expect(await fromEnd(page)).toBeLessThan(1);
  });

  for (const running of [false, true]) test(`the message box grows and shrinks ${running ? "while a turn runs" : "with no turn"}: one at the end stays there, and one further up on their line`, async ({ page }) => {
    const { say } = await openScripted(page, `box ${running} ${size}`);
    if (running) await say("Reading");
    const box = page.locator("#chatInput");
    const height = () => box.evaluate((el) => el.getBoundingClientRect().height);
    // The nearest reader is one that a box taken down to one row for a moment would move.
    for (const up of [0, 45, 400]) {
      const line = await readUp(page, up), low = await height();
      for (const text of ["One", "One\ntwo", "One\ntwo\nthree\nfour", "One\ntwo\nthree\nfour!", ...(up === 45 ? [] : ["One\ntwo", ""])]) {
        await box.fill(text);
        if (up) expect(Math.abs(await lineAt(page) - line), `their line at «${text}»`).toBeLessThan(1);
        else expect(await fromEnd(page), `from the end at «${text}»`).toBeLessThan(1);
        if (text.includes("four")) expect(await height()).toBeGreaterThan(low + 40);
      }
      await box.fill("");
    }
    const line = await readUp(page, 25);
    await box.fill("One");
    expect(Math.abs(await lineAt(page) - line), "nearly at the end, and the box takes no other room").toBeLessThan(1);
    await readUp(page, 0);
    await box.fill("One\ntwo\nthree\nfour");
    if (running) await say("Thinking...");
    expect(await fromEnd(page)).toBeLessThan(1);
  });
});

for (const width of [320, 360, 390, 430]) test.describe(`${width} px`, () => {
  test.use({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });

  for (const [kind, [name, description]] of Object.entries(NAMES)) test(`a ${kind} name: the header is as high with a tool's status as without, and no message moves`, async ({ page }) => {
    const { say } = await openScripted(page, `${name} ${width}`, description);
    const places = () => page.evaluate(() => {
      const box = (el: Element) => el.getBoundingClientRect();
      const header = document.getElementById("chatHeader")!, title = header.querySelector(".chat-title")!;
      const range = document.createRange(), pill = header.querySelector(".auto-respond-pill")!;
      range.selectNodeContents(title);
      return {
        header: box(header).height,
        list: box(document.getElementById("chatMessages")!).top,
        rows: [...document.querySelectorAll(".msg-body")].map((m) => box(m).top),
        name: [box(title).left, box(title).top, box(title).width, box(title).height],
        cut: title.scrollWidth - title.clientWidth,
        pill: [box(pill).left, box(pill).top, box(pill).width, box(pill).height],
        lines: new Set([...range.getClientRects()].filter((r) => r.top < box(title).bottom - 1).map((r) => Math.round(r.top))).size,
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    // One who reads further up, one at the end once the first status has made room for its dots, and one nearly there.
    for (const up of [400, 0, 25]) {
      await page.locator("#chatMessages").evaluate((el, d) => { el.scrollTop = el.scrollHeight - el.clientHeight - d; }, up);
      if (!up) await say("Thinking...");
      const before = await places();
      expect(before.lines).toBeLessThanOrEqual(3);
      expect(before.name[2]!).toBeGreaterThan(width * 0.4);
      expect(before.cut).toBe(0);
      if (before.pill[2]) expect(before.pill[1]!).toBeGreaterThanOrEqual(before.name[1]! + before.name[3]! - 0.5);
      for (const text of up === 400 ? [...STATUSES, ""] : STATUSES) {
        await say(text);
        const now = await places();
        for (const key of ["header", "list", "lines", "sideways"] as const) expect(Math.abs(now[key] - before[key]), `${key} at «${text}»`).toBeLessThan(0.5);
        for (const key of ["rows", "name", "pill"] as const) now[key].forEach((n, i) => expect(Math.abs(n - before[key][i]!), `${key} ${i} at «${text}»`).toBeLessThan(0.5));
        if (description) await expect(page.locator("#chatDescription")).toHaveCSS("opacity", text ? "0" : "1");
        if (!text) continue;
        const [bar, box, left, right] = await Promise.all(["#chatHeader", "#chatStatus", "#threadsBtn", "#sideBtn"].map((s) => page.locator(s).boundingBox()));
        // A peer thread's button keeps its words: what is left beside it on a narrow phone goes by the font.
        if (!before.pill[2]) expect(box!.width).toBeGreaterThan(text.length > 20 ? 100 : 30);
        expect(box!.y).toBeGreaterThanOrEqual(before.name[1]! + before.name[3]! - 0.5);
        expect(box!.y + box!.height).toBeLessThanOrEqual(bar!.y + bar!.height);
        expect(box!.x).toBeGreaterThanOrEqual(left!.x + left!.width);
        expect(box!.x + box!.width).toBeLessThanOrEqual(before.pill[2] ? before.pill[0]! : right!.x);
      }
    }
    // What is cut stays for a screen reader: the name, what the conversation is about, and the status.
    const said = await page.locator("#chatHeader").ariaSnapshot();
    for (const text of [`Kari Nordmann · ${BOT} · ${name.startsWith("peer:") ? "peer:" : `${name} ${width}`}`, ...(description ? [description] : []), STATUSES.at(-1)!]) expect(said).toContain(text);
  });

  test("a paused peer thread: that it is paused can be read, its reason is in the button's name and title, and the header is no higher", async ({ page }) => {
    // Another agent writes the reason.
    const reason = `"><img src=x onerror="window.ran=1"> & 'the loans' are counted`;
    const { say } = await openScripted(page, `peer:library/paused ${width}`, null, reason);
    const pill = page.locator("#autoRespondPill");
    const seen = () => pill.evaluate((el) => {
      let text: Node = el;
      while (text.lastChild) text = text.lastChild;
      const state = /PAUSED|ON/.exec(text.textContent!)!, range = document.createRange();
      range.setStart(text, state.index);
      range.setEnd(text, state.index + state[0].length);
      const [box, word, name, header] = [el, range, document.querySelector(".chat-title")!, document.getElementById("chatHeader")!].map((n) => n.getBoundingClientRect());
      const hit = (y: number) => document.elementFromPoint(box!.left + box!.width / 2, y)?.closest("button") === el;
      return { word: range.toString(), room: box!.right - word!.right, width: word!.width, under: box!.top - name!.bottom, header: header!.height, touch: [hit(box!.top - 3), hit(box!.bottom + 3)] };
    });
    await expect(pill).toHaveText(`PAUSED · ${reason}`, { useInnerText: true });
    await expect(pill.locator("img")).toHaveCount(0);
    const paused = await seen();
    for (const text of ["", STATUSES[2]!]) {
      await say(text);
      const now = await seen();
      expect(now).toEqual(paused);
      expect(now.width).toBeGreaterThan(20);
      // Right of the word there is still some of the reason.
      expect(now.room, "px in the button after «PAUSED»").toBeGreaterThan(20);
      expect(now).toMatchObject({ word: "PAUSED", touch: [true, true] });
      expect(now.under).toBeGreaterThanOrEqual(-0.5);
    }
    await expect(pill).toHaveAccessibleName(`Auto-respond: PAUSED · ${reason}`);
    await expect(pill).toHaveAttribute("title", `Paused: ${reason}. Click to resume autorespond for this peer thread`);
    await pill.click();
    await expect(pill).toHaveAccessibleName("Auto-respond: ON");
    await expect(pill).toHaveText("Auto-respond: ON", { useInnerText: true });
    await expect(pill).toHaveAttribute("title", "Click to pause autorespond for this peer thread");
    const on = await seen();
    expect(on.room).toBeGreaterThan(0);
    expect(Math.abs(on.header - paused.header)).toBeLessThan(0.5);
    expect(await page.evaluate(() => "ran" in window)).toBe(false);
  });

  test("text at twice the size: the row under the name holds a whole line, with a status and without", async ({ page }) => {
    const { say } = await openScripted(page, `large text ${width}`, NAMES.long![1]);
    await page.evaluate(() => document.documentElement.style.setProperty("-webkit-text-size-adjust", "200%"));
    await expect(page.locator("#chatStatus")).toHaveCSS("font-size", "24px");
    const row = (id: string) => page.evaluate((id) => {
      const [header, title, line] = ["chatHeader", ".chat-title", id].map((s) => (document.getElementById(s) ?? document.querySelector(s)!).getBoundingClientRect());
      return { height: header!.height, above: line!.top - title!.bottom, below: header!.bottom - line!.bottom, line: line!.height };
    }, id);
    const without = await row("chatDescription");
    await say(STATUSES[2]!);
    const status = await row("chatStatus");
    expect(Math.abs(status.height - without.height)).toBeLessThan(0.5);
    for (const at of [without, status]) {
      expect(at.line).toBeGreaterThan(24);
      expect(at.above).toBeGreaterThanOrEqual(-0.5);
      // Its padding is under the line, not the line over the messages.
      expect(at.below).toBeGreaterThan(9);
    }
  });
});

test("a paused peer thread shows «Auto-respond:» from 481 px, and one that is on at every width", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 844 });
  await openScripted(page, "peer:library/limit", null, "a pause");
  const pill = page.locator("#autoRespondPill");
  const reads = (text: string) => expect(pill).toHaveText(text, { useInnerText: true });
  await reads("PAUSED · a pause");
  await page.setViewportSize({ width: 481, height: 844 });
  await reads("Auto-respond: PAUSED · a pause");
  await pill.click();
  await reads("Auto-respond: ON");
  await page.setViewportSize({ width: 480, height: 844 });
  await reads("Auto-respond: ON");
});

test.describe("the link to the trace", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  const link = (page: Page) => page.locator("#insLastResponse a");
  const traceOf = async (thread: string) =>
    (await sql!<{ trace_id: string }[]>`SELECT trace_id FROM messages WHERE thread_id = ${thread} AND role = 'assistant' AND source IS NULL ORDER BY created_at DESC LIMIT 1`)[0]!.trace_id;

  /** The server answers the first request for the thread's last response at once, and the page gets that at `release`. Later ones pass. */
  async function holdFirstUsage(page: Page, thread: string): Promise<{ answered: Promise<void>; release: () => Promise<void> }> {
    const [answered, held, given] = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    await page.route(`**/chat/context-usage/**thread=${thread}`, async (route) => {
      const response = await route.fetch();
      answered.resolve();
      await held.promise;
      await route.fulfill({ response });
      await (await route.request().response())!.finished();
      given.resolve();
    }, { times: 1 });
    return {
      answered: answered.promise,
      release: async () => {
        held.resolve();
        await given.promise;
        // The page has read it once a later request is answered.
        await page.evaluate(() => fetch("/api/live").then((r) => r.text()));
      },
    };
  }

  test("it is the trace of the response the card tells about: live, in another thread, after a reload and after a failed turn", async ({ page }) => {
    const [one, two, empty] = [await newThread("trace one"), await newThread("trace two"), await newThread("trace none")];
    // An answer from before there was a response comes after the response itself.
    const early = await holdFirstUsage(page, one);
    await open(page, one);
    await early.answered;
    await expect(link(page)).toHaveCount(0);
    await ask(page, LATER.question);
    await expect(link(page)).toHaveAttribute("href", /./);
    await early.release();
    await expect(link(page)).toHaveAttribute("href", /./);
    await expect(link(page)).toHaveAttribute("href", `/traces#${await traceOf(one)}`);

    // Another thread's answer: its own while it is made, and then its trace.
    await goTo(page, two);
    await expect(link(page)).toHaveCount(0);
    const release = holdModel();
    await ask(page, FIRST.question);
    release(FIRST);
    await expect(page.locator("#insLastResponse")).toContainText("Tools (1 call)");
    await expect(link(page)).toHaveCount(0);
    release(FIRST, 2);
    await expect(link(page)).toHaveAttribute("href", /./);
    await expect(link(page)).toHaveAttribute("href", `/traces#${await traceOf(two)}`);
    expect(await traceOf(one)).not.toBe(await traceOf(two));

    await goTo(page, one);
    await expect(link(page)).toHaveAttribute("href", `/traces#${await traceOf(one)}`);
    await goTo(page, empty);
    await expect(link(page)).toHaveCount(0);

    // A turn that fails has no card of its own: the one before it stays, with its own trace.
    await goTo(page, one);
    model!.gate = null;
    model!.fail = () => 400;
    await ask(page, "Will this fail?");
    await expect(page.locator(".msg-bot[data-failure]")).toBeVisible();
    await expect(link(page)).toHaveAttribute("href", `/traces#${await traceOf(one)}`);
    await page.reload();
    await expect(page.locator(".msg-bot")).toHaveCount(2);
    await expect(link(page)).toHaveAttribute("href", `/traces#${await traceOf(one)}`);

    const [traces] = await Promise.all([page.waitForEvent("popup"), link(page).click()]);
    await expect(traces.locator("body")).toContainText("db_save_response");

    // The message outlives its trace, which is deleted after a week.
    await sql!`DELETE FROM traces WHERE trace_id = ${await traceOf(one)}`;
    await page.reload();
    await expect(page.locator("#insLastResponse")).toContainText("Duration");
    await expect(link(page)).toHaveCount(0);
  });

  test("a slow answer about the thread that was left changes nothing in the one that is open", async ({ page }) => {
    const [one, empty] = [await newThread("slow one"), await newThread("slow none")];
    await sql!`INSERT INTO messages (user_id, bot_name, username, role, content, platform, thread_id, input_tokens, output_tokens, trace_id)
      VALUES (${USER}, ${BOT}, 'Kari Nordmann', 'assistant', 'An answer.', 'web', ${one}, 10, 5, gen_random_uuid())`;
    const slow = await holdFirstUsage(page, one);
    await open(page, one);
    await slow.answered;
    const own = page.waitForResponse((r) => r.url().includes("context-usage") && r.url().includes(empty));
    await goTo(page, empty);
    await own;
    await slow.release();
    await expect(page.locator(".thread-item.active")).toHaveAttribute("data-id", empty);
    await expect(page.locator("#insLastResponse")).toHaveText("");
  });

  for (const [who, extraHTTPHeaders, allowed] of [["an admin", AS_ADMIN, true], ["a teammate", {}, false]] as const) test.describe(who, () => {
    test.use({ extraHTTPHeaders });
    test(`on the shared instance: ${allowed ? "a link that opens" : "no link, and no page"}`, async ({ page }) => {
      await open(page, await newThread(`nais ${who}`), NAIS_BASE);
      await ask(page, LATER.question);
      await expect(answerOf(page, LATER)).toBeVisible();
      if (allowed) await expect(page.locator("#insLastResponse")).toContainText("Duration");
      else await expect(page.locator("#insLastResponse")).toHaveCount(0);
      expect(await page.evaluate(async () => (await fetch("/traces")).status)).toBe(allowed ? 200 : 403);
      await expect(link(page)).toHaveCount(allowed ? 1 : 0);
    });
  });
});
