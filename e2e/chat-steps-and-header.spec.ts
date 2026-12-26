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

for (const width of [320, 360, 390, 430]) test.describe(`${width} px`, () => {
  test.use({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });

  for (const [kind, [name, description]] of Object.entries(NAMES)) test(`a ${kind} name: the header is as high with a tool's status as without, and no message moves`, async ({ page }) => {
    const thread = await newThread(`${name} ${width}`, description);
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
    const status = page.locator("#chatStatus");
    const say = async (text: string) => {
      socket!.send(JSON.stringify({ type: "status", conversationId, threadId: thread, turnId: "q", status: text }));
      await expect(status).toHaveText(text);
    };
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
});

test.describe("the link to the trace", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  const link = (page: Page) => page.locator("#insLastResponse a");
  const traceOf = async (thread: string) =>
    (await sql!<{ trace_id: string }[]>`SELECT trace_id FROM messages WHERE thread_id = ${thread} AND role = 'assistant' AND source IS NULL ORDER BY created_at DESC LIMIT 1`)[0]!.trace_id;

  /** The server answers at once what the thread's last response was, and the page gets it at `release`. */
  async function holdUsage(page: Page, thread: string): Promise<{ answered: Promise<void>; release: () => Promise<void> }> {
    const [answered, held] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const url = `**/chat/context-usage/**thread=${thread}`;
    await page.route(url, async (route) => {
      const response = await route.fetch();
      answered.resolve();
      await held.promise;
      await route.fulfill({ response });
    });
    return {
      answered: answered.promise,
      release: async () => {
        const late = page.waitForResponse((r) => r.url().includes(`thread=${thread}`) && r.url().includes("context-usage"));
        held.resolve();
        await (await late).finished();
        await page.unroute(url);
        // The page has read it once a later request is answered.
        await page.evaluate(() => fetch("/api/live").then((r) => r.text()));
      },
    };
  }

  test("it is the trace of the response the card tells about: live, in another thread, after a reload and after a failed turn", async ({ page }) => {
    const [one, two, empty] = [await newThread("trace one"), await newThread("trace two"), await newThread("trace none")];
    // An answer from before there was a response comes after the response itself.
    const early = await holdUsage(page, one);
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
  });

  test("a slow answer about the thread that was left changes nothing in the one that is open", async ({ page }) => {
    const [one, empty] = [await newThread("slow one"), await newThread("slow none")];
    await sql!`INSERT INTO messages (user_id, bot_name, username, role, content, platform, thread_id, input_tokens, output_tokens, trace_id)
      VALUES (${USER}, ${BOT}, 'Kari Nordmann', 'assistant', 'An answer.', 'web', ${one}, 10, 5, gen_random_uuid())`;
    const slow = await holdUsage(page, one);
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
      await expect(page.locator("#insLastResponse")).toContainText("Duration");
      expect(await page.evaluate(async () => (await fetch("/traces")).status)).toBe(allowed ? 200 : 403);
      await expect(link(page)).toHaveCount(allowed ? 1 : 0);
    });
  });
});
