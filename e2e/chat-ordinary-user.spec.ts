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
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import { startSourceModel, type SourceModel } from "../src/test/fake-source-model.ts";
import { LIBRARY, LIBRARY_TOOL, LOANS, ROOMS, writeLibrary } from "../src/test/library-wiki.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const BASE = `http://127.0.0.1:${e2ePort("chat-ordinary-user")}`;
const NAIS_BASE = `http://127.0.0.1:${e2ePort("chat-ordinary-user/nais")}`;
const BOT = "e2eordinary";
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
  await sql!`DELETE FROM connectors WHERE name IN (${RUNS}, ${CANNOT})`;
}

test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "muninn-e2e-ordinary-"));
  const lib = writeLibrary(root, BOT);
  await assertPortFree(e2ePort("chat-ordinary-user/fake"));
  model = await startSourceModel(e2ePort("chat-ordinary-user/fake"));
  model.rules = [LOANS, ROOMS];
  writeFileSync(path.join(lib.botDir, "config.json"), JSON.stringify({ connector: "openai-compat", model: "m", baseUrl: model.baseUrl, answerSources: { tools: [LIBRARY_TOOL] } }));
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
      MUNINN_PROFILE: "nais", MUNINN_AUTH: "local", MUNINN_LOCAL_TOKEN: SECRET, MUNINN_LOCAL_USER: USER, MUNINN_LOCAL_NAME: "Kari Nordmann",
      MUNINN_LOCAL_ROLE: "admin", MUNINN_ADMIN_IDENTS: "X100099", MUNINN_ALLOWED_ORIGINS: NAIS_BASE,
    }),
  ]);
});

test.afterEach(async () => {
  model!.gate = null;
  model!.fail = null;
  await sql!`DELETE FROM messages WHERE user_id = ${USER}`;
  await sql!`DELETE FROM threads WHERE user_id = ${USER}`;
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

const newThread = async (name: string, connector: string | null = null) =>
  (await sql!<{ id: string }[]>`INSERT INTO threads (user_id, bot_name, name, connector_id)
    VALUES (${USER}, ${BOT}, ${name}, (SELECT id FROM connectors WHERE name = ${connector})) RETURNING id`)[0]!.id;
async function open(page: Page, threadId: string, base = NAIS_BASE): Promise<void> {
  // «Skip extractions» is ticked: the memory readings would call the developer's own Haiku.
  await page.addInitScript(() => localStorage.setItem("muninn-skip-extractions", "1"));
  await page.goto(`${base}/chat?bot=${BOT}&user=${USER}&thread=${threadId}`);
  await expect(page.locator("#chatInput")).toBeEnabled();
}
async function ask(page: Page, question: string): Promise<void> {
  await page.locator("#chatInput").fill(question);
  await page.locator("#chatInput").press("Enter");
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
  await expect(page.locator("#chatPrivacyNote")).toHaveText("Ikke lim inn fødselsnummer eller andre personopplysninger.");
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
  await expect(bad).toHaveAttribute("title", "Dårlig svar. Administratorer kan lese samtalen.");
  await expect(page.locator(".msg-feedback-note")).toHaveText("Administratorer kan lese samtalen.");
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
  await expect(page.locator(".msg-feedback-note")).toHaveText("Administratorer kan lese samtalen.");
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
  await expect(page.locator("#chatRefusal")).toHaveText(`Modellen ${CANNOT} kan ikke brukes her. Velg en annen under «Modell».`);
  await expect(page.locator("#chatInput")).toHaveValue("Hvor lenge?");
  await page.locator("#connectorDropdown").selectOption({ label: RUNS });
  await ask(page, ROOMS.question);
  await expect(page.locator(".msg-bot")).toContainText("A room is free");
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
  await expect(page.locator(".msg-feedback-note")).toHaveCount(0);
});
