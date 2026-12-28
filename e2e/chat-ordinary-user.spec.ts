/**
 * The chat for a teammate who logs in on the shared, Norwegian instance (role `user`): its words, what is
 * left out, the model that cannot run there, and a phone. And the same page with no login, in English.
 *
 * Only a browser shows what the page's script writes while it runs, and what is on a phone's screen.
 *
 * Boots its own muninn twice, with an invented library's bot and a model service of the test's own.
 *
 * ENV PREREQUISITE: `bun run db:setup:test`. Ports come from `e2e/ports.ts`.
 */
import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import { LOGIN_URL_HINT } from "../src/auth/zones.ts";
import { startSourceModel, type SourceModel } from "../src/test/fake-source-model.ts";
import { LIBRARY, LIBRARY_TOOL, LOANS, ROOMS, writeLibrary } from "../src/test/library-wiki.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const BASE = `http://127.0.0.1:${e2ePort("chat-ordinary-user")}`;
const NAIS_BASE = `http://127.0.0.1:${e2ePort("chat-ordinary-user/nais")}`;
const BOT = "e2eordinary";
/** One whose own model is the CLI, which the shared instance has not. */
const DEAD_BOT = "e2eordinarydead";
const USER = "e2e-ordinary";
const SECRET = "e2e-ordinary-secret-not-real";
/** A request a proxy passed on is no loopback one, so the server's role for the login holds (auth-zones.spec.ts). */
const AS_ADMIN = { "x-forwarded-for": "203.0.113.9", "x-muninn-token": SECRET };
const RUNS = "e2e-ordinary runs";
const CANNOT = "e2e-ordinary copilot";

const servers: ChildProcess[] = [];
let model: SourceModel | undefined;
let root = "";
let sql: ReturnType<typeof postgres> | undefined;

async function clean(): Promise<void> {
  await sql!`DELETE FROM messages WHERE user_id = ${USER}`;
  await sql!`DELETE FROM threads WHERE user_id = ${USER}`;
  await sql!`DELETE FROM users WHERE id = ${USER}`;
  await sql!`DELETE FROM chat_preferences WHERE user_id = ${USER}`;
  await sql!`DELETE FROM connectors WHERE name IN (${RUNS}, ${CANNOT})`;
}

test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "muninn-e2e-ordinary-"));
  const lib = writeLibrary(root, BOT);
  await assertPortFree(e2ePort("chat-ordinary-user/fake"));
  model = await startSourceModel(e2ePort("chat-ordinary-user/fake"));
  model.rules = [LOANS, ROOMS];
  writeFileSync(path.join(lib.botDir, "config.json"), JSON.stringify({ connector: "openai-compat", model: "m", baseUrl: model.baseUrl, answerSources: { tools: [LIBRARY_TOOL] } }));
  cpSync(lib.botDir, path.join(lib.bots, DEAD_BOT), { recursive: true });
  writeFileSync(path.join(lib.bots, DEAD_BOT, "config.json"), JSON.stringify({ connector: "claude-cli" }));
  sql = postgres(TEST_DB, { max: 2 });
  await clean();
  await sql`INSERT INTO users (id, username, display_name, platform) VALUES (${USER}, 'Kari Nordmann', 'Kari Nordmann', 'web')`;
  await sql`INSERT INTO connectors (name, connector_type, model, base_url) VALUES (${RUNS}, 'openai-compat', 'm', ${model.baseUrl}), (${CANNOT}, 'copilot-sdk', 'm', NULL)`;

  const boot = async (base: string, extra: Record<string, string>) => {
    const { port } = new URL(base);
    await assertPortFree(Number(port));
    const server = spawn("bun", ["run", "src/index.ts"], {
      cwd: path.resolve(import.meta.dirname, ".."),
      env: {
        ...process.env, ...e2eEnv(),
        DATABASE_URL: TEST_DB, DASHBOARD_PORT: port, DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false",
        MUNINN_BOTS_DIR: lib.bots, WIKI_EXTRA: `${LIBRARY}=${lib.wiki}`, WIKI_READONLY_ROOTS: lib.wiki, WIKI_MODEL_ROOTS: lib.wiki,
        // A developer's own GitHub token would make the copilot model one that runs.
        COPILOT_GITHUB_TOKEN: "", GH_TOKEN: "", GITHUB_TOKEN: "",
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
      JIRA_BOT: BOT, MUNINN_PROFILE: "nais", MUNINN_AUTH: "local", MUNINN_LOCAL_TOKEN: SECRET, MUNINN_LOCAL_USER: USER, MUNINN_LOCAL_NAME: "Kari Nordmann",
      MUNINN_LOCAL_ROLE: "admin", MUNINN_ADMIN_IDENTS: "X100099", MUNINN_ALLOWED_ORIGINS: NAIS_BASE,
    }),
  ]);
});

test.afterEach(async () => {
  model!.gate = null;
  model!.fail = null;
  await sql!`DELETE FROM messages WHERE user_id = ${USER}`;
  await sql!`DELETE FROM threads WHERE user_id = ${USER}`;
  await sql!`DELETE FROM chat_preferences WHERE user_id = ${USER}`;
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

const newThread = async (name: string, connector: string | null = null, bot = BOT) =>
  (await sql!<{ id: string }[]>`INSERT INTO threads (user_id, bot_name, name, connector_id)
    VALUES (${USER}, ${bot}, ${name}, (SELECT id FROM connectors WHERE name = ${connector})) RETURNING id`)[0]!.id;
async function open(page: Page, threadId: string, base = NAIS_BASE, bot = BOT): Promise<void> {
  // «Skip extractions» is ticked: the memory readings would call the developer's own Haiku.
  await page.addInitScript(() => localStorage.setItem("muninn-skip-extractions", "1"));
  await page.goto(`${base}/chat?bot=${bot}&user=${USER}&thread=${threadId}`);
  await expect(page.locator("#chatInput")).toBeEnabled();
}
async function ask(page: Page, question: string): Promise<void> {
  await page.locator("#chatInput").fill(question);
  await page.locator("#chatInput").press("Enter");
}
/** Chosen, and stored for the thread: a message sent before that still meets the old one. */
async function choose(page: Page, model: string | { label: string }): Promise<void> {
  const stored = page.waitForResponse((r) => r.request().method() === "PATCH");
  await page.locator("#connectorDropdown").selectOption(model);
  await stored;
}
const models = (page: Page) => page.locator("#connectorDropdown option");
/** The panel's tabs and boxes, the strip and the phase: what only an admin has. */
const DEVELOPER = ["#agentStatus", "#requestProgress", ".ins-tabs", "#inspectorDetailsTab", "#inspectorAgents"];

test("a teammate's page is Norwegian, without the developer's panels, their data and the model that cannot run", async ({ page }) => {
  const asked: string[] = [];
  const told: string[] = [];
  page.on("request", (r) => asked.push(new URL(r.url()).pathname));
  page.on("websocket", (ws) => ws.on("framereceived", (f) => told.push(String(f.payload))));
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  model!.gate = (r) => (r.kind === "answer" && model!.requests.filter((x) => x.kind === "answer").length > 1 ? held : undefined);
  model!.requests.length = 0;

  await open(page, await newThread("main"));
  await expect(page.locator("html")).toHaveAttribute("lang", "nb");
  await expect(page.locator(".sidebar-header h3")).toHaveText("Samtaler");
  await expect(page.locator(".thread-item.active")).toContainText("Hovedsamtale");
  await expect(page.locator("#chatHeader .chat-title")).toHaveText(`Kari Nordmann · ${BOT} · Hovedsamtale`);
  await expect(page.locator("#chatPrivacyNote")).toHaveText("Ikke lim inn fødselsnummer eller andre personopplysninger. Administratorer kan lese samtalene.");
  await expect(page.getByPlaceholder("Skriv en melding ...")).toBeEnabled();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await expect(models(page).filter({ hasText: RUNS })).toHaveCount(1);
  await expect(models(page).filter({ hasText: "copilot" })).toHaveCount(0);

  await ask(page, LOANS.question);
  // The answer waits, after its one step.
  await expect(page.locator(".msg-tool-status")).toHaveText("Slår opp ...");
  release();
  await expect(page.locator('.msg-source-note[data-state="done"]')).toHaveCount(1, { timeout: 20_000 });
  const bad = page.locator(".msg-bot .msg-feedback-btn").last();
  await expect(bad).toHaveAttribute("title", "Dårlig svar");
  await page.locator(".src-slot button").first().click();
  await expect(page.locator("#inspectorSources .src-card.is-on")).toBeVisible();

  for (const part of DEVELOPER) await expect(page.locator(part)).toHaveCount(0);
  expect(asked.filter((p) => /mcp-status|\/chat\/events|\/api\/traces|\/api\/memories|\/api\/goals|\/api\/tasks|\/skip-extractions/.test(p))).toEqual([]);
  const types = new Set(told.map((t) => (JSON.parse(t) as { type: string }).type));
  expect(types).toContain("tool_status");
  expect([...types].filter((t) => ["mcp_status", "usage_progress", "tool_end", "request_progress"].includes(t))).toEqual([]);
  expect(told.filter((t) => /"(inputTokens|costUsd|traceId|toolCalls)"/.test(t))).toEqual([]);

  await page.reload();
  await expect(page.locator(".thread-item.active")).toContainText("2 meldinger");
  await page.getByRole("button", { name: "+ Ny samtale" }).click();
  await expect(page.getByLabel("Navn *")).toBeVisible();
  const says = page.waitForEvent("dialog");
  void page.getByRole("button", { name: "Lag samtale" }).click();
  const dialog = await says;
  expect(dialog.message()).toBe("Samtalen må ha et navn");
  await dialog.accept();
});

test("a thread that has the model from before says it cannot be used, and gives the text back", async ({ page }) => {
  await open(page, await newThread("fra før", CANNOT));
  await expect(page.locator("#connectorDropdown option:checked")).toHaveText(`${CANNOT} (kan ikke brukes her)`);
  await ask(page, "Hvor lenge?");
  await expect(page.locator("#chatRefusal")).toHaveText(`Modellen ${CANNOT} kan ikke brukes her. Velg en annen modell øverst i listen over samtaler, eller start en ny samtale.`);
  await expect(page.locator("#chatInput")).toHaveValue("Hvor lenge?");
  await choose(page, { label: RUNS });
  await ask(page, ROOMS.question);
  await expect(page.locator(".msg-bot")).toContainText("A room is free");
});

for (const width of [390, 1280]) {
  test.describe(`at ${width} px, with no model listed`, () => {
    test.use({ viewport: { width, height: 844 } });
    for (const way of ["the bot's own in the menu", "a new conversation"]) {
      test(`the refusal's way out works: ${way}`, async ({ page }) => {
        await page.route("**/chat/bots", async (r) => {
          const response = await r.fetch();
          await r.fulfill({ response, json: { ...(await response.json()), connectors: [] } });
        });
        await open(page, await newThread("fra før", CANNOT));
        await ask(page, ROOMS.question);
        await expect(page.locator("#chatRefusal")).toHaveText(`Modellen ${CANNOT} kan ikke brukes her. Velg en annen modell øverst i listen over samtaler, eller start en ny samtale.`);
        if (width < 800) await page.locator("#threadsBtn").click();
        if (way === "a new conversation") {
          await page.getByRole("button", { name: "+ Ny samtale" }).click();
          await page.getByLabel("Navn *").fill("ny");
          await page.getByRole("button", { name: "Lag samtale" }).click();
          await expect(page.locator("#chatHeader .chat-title")).toContainText("ny");
          await page.locator("#chatInput").fill(ROOMS.question);
        } else {
          await expect(page.locator("#connectorDropdown")).toBeInViewport({ ratio: 1 });
          await choose(page, "");
          if (width < 800) await page.locator(".sim-sidebar .drawer-shut").click();
        }
        await page.locator("#chatInput").press("Enter");
        await expect(page.locator(".msg-bot")).toContainText("A room is free");
      });
    }
  });
}

test("a bot whose own model cannot run: it cannot be chosen, and another model answers", async ({ page }) => {
  await open(page, await newThread("main", null, DEAD_BOT), NAIS_BASE, DEAD_BOT);
  await expect(page.locator("#connectorDropdown option:checked")).toHaveText("Standardmodell (kan ikke brukes her)");
  await expect(page.locator("#connectorDropdown option:checked")).toBeDisabled();
  await ask(page, ROOMS.question);
  await expect(page.locator("#chatRefusal")).toHaveText("Standardmodellen kan ikke brukes her. Velg en annen modell i chatten, øverst i listen over samtaler, eller start en ny samtale der.");
  // A new conversation starts on one that runs.
  await page.getByRole("button", { name: "+ Ny samtale" }).click();
  await expect(page.locator("#threadModalConnector option:checked")).toBeEnabled();
  await expect(page.locator('#threadModalConnector option[value=""]')).toBeDisabled();
  await page.getByRole("button", { name: "Avbryt" }).click();
  await choose(page, { label: RUNS });
  await page.locator("#chatInput").press("Enter");
  await expect(page.locator(".msg-bot")).toContainText("A room is free");
});

test("a thread from the wiki's window has the bot's own model, which cannot run: the menu shows that one, and the kept one can be chosen", async ({ page }) => {
  await sql!`INSERT INTO chat_preferences (user_id, bot_name, preferred_connector_id) SELECT ${USER}, ${DEAD_BOT}, id FROM connectors WHERE name = ${RUNS}`;
  await page.addInitScript(() => localStorage.setItem("muninn-skip-extractions", "1"));
  await page.goto(`${NAIS_BASE}/chat?bot=${DEAD_BOT}&user=${USER}&thread=${await newThread("fra wikien", null, DEAD_BOT)}&src=wiki`);
  await expect(page.locator("#chatInput")).toBeEnabled();
  await expect(page.locator("#connectorDropdown option:checked")).toHaveText("Standardmodell (kan ikke brukes her)");
  await ask(page, ROOMS.question);
  await expect(page.locator("#chatRefusal")).toContainText("Standardmodellen kan ikke brukes her.");
  await choose(page, { label: RUNS });
  await page.locator("#chatInput").press("Enter");
  await expect(page.locator(".msg-bot")).toContainText("A room is free");
});

test("a choice kept in the browser that cannot run is forgotten, and not sent again", async ({ page }) => {
  await open(page, await newThread("main"));
  const [row] = await sql!`SELECT id FROM connectors WHERE name = ${CANNOT}`;
  await page.evaluate(([key, id]) => localStorage.setItem(key!, id!), [`muninn-connector-${BOT}`, row!.id as string]);
  const refused: string[] = [];
  page.on("response", (r) => void (r.status() === 400 && refused.push(r.url())));
  await page.reload();
  await expect(page.locator("#chatInput")).toBeEnabled();
  expect(await page.evaluate((key) => localStorage.getItem(key), `muninn-connector-${BOT}`)).toBeNull();
  expect(refused).toEqual([]);
});

test("a Jira draft in a thread whose model cannot run: its window says why, and nothing is stored", async ({ page }) => {
  const thread = await newThread("fra før", CANNOT);
  await sql!`INSERT INTO messages (user_id, bot_name, thread_id, role, content, platform) VALUES (${USER}, ${BOT}, ${thread}, 'assistant', 'A room is free.', 'web')`;
  await open(page, thread);
  await page.locator(".msg-bot").hover();
  await page.getByRole("button", { name: "Lag Jira-sak" }).click();
  await page.getByRole("button", { name: "Lag utkast" }).click();
  await expect(page.locator(".je-msg-err")).toHaveText(`Modellen ${CANNOT} kan ikke brukes her. Velg en annen modell øverst i listen over samtaler, eller start en ny samtale.`);
  expect((await sql!`SELECT (SELECT count(*)::int FROM messages WHERE thread_id = ${thread}) AS said, (SELECT count(*)::int FROM jira_drafts WHERE thread_id = ${thread}) AS drafts`)[0]).toEqual({ said: 1, drafts: 0 });
});

test("a message whose answer is lost: back in the box when the server never got it, and in the thread when it did", async ({ page }) => {
  await open(page, await newThread("mistet"));
  const send = (r: { method(): string }) => r.method() === "POST";
  await page.route("**/chat/conversations/*/messages", (r) => (send(r.request()) ? r.abort("connectionrefused") : r.fallback()));
  await ask(page, ROOMS.question);
  await expect(page.locator("#chatInput")).toHaveValue(ROOMS.question);
  await expect(page.locator("#chatTransientError")).toHaveText("Vi fikk ikke svar fra tjenesten, så meldingen er kanskje ikke sendt. Se etter den i samtalen før du sender den på nytt.");
  await expect(page.locator(".msg-user")).toHaveCount(0);

  await page.unroute("**/chat/conversations/*/messages");
  await page.route("**/chat/conversations/*/messages", async (r) => {
    if (!send(r.request())) return r.fallback();
    expect((await r.fetch()).status()).toBe(202);
    await r.abort("connectionreset");
  });
  await page.locator("#chatInput").press("Enter");
  await expect(page.locator(".msg-bot")).toContainText("A room is free");
  await expect(page.locator(".msg-user")).toHaveCount(1);
  await expect(page.locator("#chatInput")).toHaveValue("");
  await expect(page.locator("#chatTransientError")).toHaveCount(0);
});

/** In front of the server: `onSend` decides, for each POST of a message, what becomes of its connection. */
async function startProxy(onSend: (n: number, connection: { reused: boolean; reset: () => void; resetWhenAnswered: () => void; networkGone: () => void }) => void) {
  const open = new Set<net.Socket>();
  const proxy = { sends: 0, down: false, cut: () => { for (const s of open) s.resetAndDestroy(); }, close: () => { proxy.cut(); listener.close(); } };
  const listener = net.createServer((client) => {
    if (proxy.down) return void client.resetAndDestroy();
    open.add(client);
    let requests = 0;
    let swallow = false;
    const server = net.connect(Number(new URL(BASE).port), "127.0.0.1");
    for (const s of [client, server]) s.on("error", () => {});
    client.on("close", () => { open.delete(client); setTimeout(() => server.destroy(), 2000); });
    server.on("close", () => client.destroy());
    server.on("data", (d) => { if (swallow) client.resetAndDestroy(); else if (!client.destroyed) client.write(d); });
    client.on("data", (d) => {
      const head = d.toString("latin1");
      if (/^(GET|POST|PUT|PATCH) /.test(head)) requests++;
      server.write(d);
      if (/^POST \/chat\/conversations\/[^/ ]+\/messages /.test(head)) {
        // The request has gone on to the server by then.
        const reset = () => { swallow = true; setTimeout(() => client.resetAndDestroy(), 50); };
        const networkGone = () => { proxy.down = true; for (const s of open) if (s !== client) s.resetAndDestroy(); reset(); };
        onSend(++proxy.sends, { reused: requests > 1, reset, resetWhenAnswered: () => { swallow = true; }, networkGone });
      }
    });
  });
  const port = e2ePort("chat-ordinary-user/proxy");
  await assertPortFree(port);
  await new Promise<void>((r) => listener.listen(port, "127.0.0.1", r));
  return { proxy, base: `http://127.0.0.1:${port}` };
}
const saidIn = async (thread: string) => (await sql!`SELECT role FROM messages WHERE thread_id = ${thread} ORDER BY created_at, role DESC`).map((r) => r.role as string);

for (const when of ["before it has an answer", "when the answer is on its way"] as const) {
  test(`the connection is reset ${when}, and the browser sends the message again by itself: one question, one answer`, async ({ page }) => {
    const reused: boolean[] = [];
    const { proxy, base } = await startProxy((n, c) => {
      reused.push(c.reused);
      if (n === 1) c[when === "before it has an answer" ? "reset" : "resetWhenAnswered"]();
    });
    try {
      const thread = await newThread("to ganger");
      await open(page, thread, base);
      await ask(page, ROOMS.question);
      await expect(page.locator(".msg-bot")).toContainText("A room is free");
      await expect.poll(() => saidIn(thread)).toEqual(["user", "assistant"]);
      // The browser's own second try, or this shows nothing.
      expect([proxy.sends, reused[0]]).toEqual([2, true]);
      await page.waitForTimeout(500);
      expect(await saidIn(thread)).toEqual(["user", "assistant"]);
      await expect(page.locator(".msg-user")).toHaveCount(1);
      await expect(page.locator(".msg-bot")).toHaveCount(1);
      await expect(page.locator("#chatInput")).toHaveValue("");
    } finally {
      proxy.close();
    }
  });
}

test("the network is gone for a second: the page looks again, and finds the message", async ({ page }) => {
  const { proxy, base } = await startProxy((_, c) => {
    c.networkGone();
    setTimeout(() => { proxy.down = false; }, 1000);
  });
  try {
    await open(page, await newThread("ett sekund"), base);
    await ask(page, ROOMS.question);
    await expect(page.locator("#chatStatus")).toHaveText("Sending...");
    await expect(page.locator(".msg-bot")).toContainText("A room is free");
    await expect(page.locator(".msg-user")).toHaveCount(1);
    await expect(page.locator("#chatInput")).toHaveValue("");
    await expect(page.locator("#chatTransientError")).toHaveCount(0);
  } finally {
    proxy.close();
  }
});

test("the network is gone for longer: the text comes back, and goes when the thread shows the message", async ({ page }) => {
  const { proxy, base } = await startProxy((_, c) => c.networkGone());
  try {
    await open(page, await newThread("lenge"), base);
    await ask(page, ROOMS.question);
    await expect(page.locator("#chatInput")).toHaveValue(ROOMS.question);
    await expect(page.locator("#chatTransientError")).toContainText("may not have been sent");
    await expect(page.locator("#chatStatus")).toHaveText("");
    proxy.down = false;
    await expect(page.locator(".msg-bot")).toContainText("A room is free");
    await expect(page.locator(".msg-user")).toHaveCount(1);
    await expect(page.locator("#chatInput")).toHaveValue("");
    await expect(page.locator("#chatTransientError")).toHaveCount(0);
  } finally {
    proxy.close();
  }
});

test("the login has run out: the page is loaded again, with the text in the box and not sent", async ({ page }) => {
  const thread = await newThread("utlogget");
  await open(page, thread);
  await page.route("**/chat/conversations/*/messages", (r) => (r.request().method() === "POST" ? r.fulfill({ status: 401, json: { error: "unauthenticated", mode: "entra", loginUrl: LOGIN_URL_HINT } }) : r.fallback()));
  const loaded = page.waitForEvent("load");
  await ask(page, ROOMS.question);
  await loaded;
  await expect(page.locator("#chatRefusal")).toHaveText("Meldingen ble ikke sendt.");
  await expect(page.locator("#chatInput")).toHaveValue(ROOMS.question);
  await page.waitForTimeout(300);
  expect(await saidIn(thread)).toEqual([]);

  await page.unroute("**/chat/conversations/*/messages");
  await page.reload();
  await expect(page.locator("#chatInput")).toBeEnabled();
  await page.waitForTimeout(300);
  await expect(page.locator("#chatInput")).toHaveValue("");
});

test("a turn that failed says so in Norwegian", async ({ page }) => {
  model!.fail = () => 400;
  await open(page, await newThread("feiler"));
  await ask(page, ROOMS.question);
  await expect(page.locator(".msg-bot").last()).toContainText(/prøv igjen/i);
});

test.describe("a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("one column: the box on the screen, the threads and the sources behind their buttons", async ({ page }) => {
    await open(page, await newThread("telefon"));
    for (const part of ["#chatPrivacyNote", "#chatInput"]) await expect(page.locator(part)).toBeInViewport({ ratio: 1 });
    await ask(page, LOANS.question);
    await expect(page.locator('.msg-source-note[data-state="done"]')).toHaveCount(1, { timeout: 20_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    expect((await page.locator(".sim-chat").boundingBox())!.width).toBe(390);
    await expect(page.locator("#chatInput")).toBeInViewport({ ratio: 1 });
    await expect(page.locator("#chatPrivacyNote")).toBeInViewport({ ratio: 1 });
    await expect(page.locator(".sim-sidebar")).toBeHidden();
    await expect(page.locator(".sim-inspector")).toBeHidden();

    await page.locator("#threadsBtn").tap();
    await expect(page.locator(".sim-sidebar")).toBeInViewport({ ratio: 1 });
    await expect(page.locator(".thread-item.active")).toBeInViewport({ ratio: 1 });
    await page.locator(".sim-sidebar .drawer-shut").tap();
    await expect(page.locator(".sim-sidebar")).toBeHidden();
    await page.locator("#sideBtn").tap();
    await expect(page.locator("#inspectorSources .src-card").first()).toBeInViewport();
  });
});

test("an admin of the same instance keeps the panels", async ({ browser }) => {
  const context = await browser.newContext({ extraHTTPHeaders: AS_ADMIN });
  const page = await context.newPage();
  await open(page, await newThread("admin"));
  for (const part of DEVELOPER) await expect(page.locator(part)).toHaveCount(1);
  await expect(page.locator("html")).toHaveAttribute("lang", "nb");
  await expect(models(page).filter({ hasText: "copilot" })).toHaveCount(0);
  await context.close();
});

test("with no login the page is the owner's, in English", async ({ page }) => {
  await open(page, await newThread("main"), BASE);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator(".sidebar-header h3")).toHaveText("Threads");
  await expect(page.locator("#chatHeader .chat-title")).toHaveText(`Kari Nordmann · ${BOT} · main`);
  await expect(page.locator("#chatPrivacyNote")).toHaveCount(0);
  await expect(page.getByPlaceholder("Type a message...")).toBeEnabled();
  for (const part of DEVELOPER) await expect(page.locator(part)).toHaveCount(1);
  await expect(models(page).filter({ hasText: CANNOT })).toHaveCount(1);
  await expect(page.locator("#inspectorDetailsTab")).toContainText("MCP servers", { ignoreCase: true });
  await ask(page, ROOMS.question);
  await expect(page.locator(".msg-bot")).toContainText("A room is free");
  await expect(page.locator(".msg-feedback-btn").last()).toHaveAttribute("title", "Bad response");
});
