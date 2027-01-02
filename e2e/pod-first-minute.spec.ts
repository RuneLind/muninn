/**
 * A colleague's first minute on the pod: `MUNINN_PROFILE=nais`,
 * `MUNINN_AUTH=entra`, role `user`, and no `users` row, identity or thread
 * before the first request.
 *
 * What a unit test cannot see: the path from `/` to an answer by clicking
 * alone — the landing page's own link into the chat, a message box that takes
 * text with no thread made by hand, and a turn that runs and comes back.
 *
 * Everything outside muninn is an in-process `node:http` stub (Playwright runs
 * this file under Node): Texas, an OpenAI-compatible model API for the
 * throwaway `openai-compat` bot, and a proxy that plays the login sidecar. The
 * browser talks to the proxy, which puts the bearer token on every request and
 * on the `/chat/ws` upgrade, where Playwright's own header routes cannot reach.
 *
 * Two read-only wikis; a new user lands on the first. Its quiz bank is missing
 * on disk, so the Quiz link must be the second's. Synthetic values only: placeholder UUIDs, `X2000NN` idents.
 */

import { test, expect, type Page, type Route } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, request, type Server } from "node:http";
import { connect } from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import { HEADER_HIDDEN_KEY } from "../src/dashboard/views/shared-styles.ts";
import { THEME_KEY } from "../src/dashboard/views/components/theme.ts";
import { SCANNED_NUMBER, SCANNED_REASON, SCANNER_FIXTURE, SCANNER_THROWS_ON } from "../src/test/input-scanner-fixture.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
import { QUIZ_FIXTURE_PAGE, QUIZ_FIXTURE_PAGE_REL, quizBankFile, quizBlock } from "../src/test/quiz-fixture.ts";

const PORT = e2ePort("pod-first-minute");
const TEXAS_PORT = e2ePort("pod-first-minute/texas");
const MODEL_PORT = e2ePort("pod-first-minute/model");
const PROXY_PORT = e2ePort("pod-first-minute/proxy");
const BASE = `http://127.0.0.1:${PORT}`;
const SITE = `http://127.0.0.1:${PROXY_PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const BOT = "e2e-velkomst-bot";
/** A second bot, with no welcome text. Which of the two a first visit opens is not fixed. */
const OTHER_BOT = "e2e-velkomst-bot-to";
const FIRST_WIKI = "e2e-velkomst-en";
const QUIZ_WIKI = "e2e-velkomst-to";
const ANSWER = "Svar fra testmodellen.";
/** A bot owner's 15 lines: what it searches, examples, a data rule, whom to ask. */
const WELCOME = `## Hei!

Jeg svarer på spørsmål om **testhavna**.

Jeg søker i håndboka og i referatene fra havnemøtene, og hvert svar viser hvilken side det bygger på.

### Prøv for eksempel

- Hva koster det å legge til kai?
- Hvem har ansvaret for brygge 3?
- Når ble regelen om nattstøy endret?

### Før du spør

Skriv om saken, ikke om personen.

Sjekk kilden før du bruker svaret videre.

Referatene: https://example.test/havna/${"referat".repeat(17)}

Er noe feil? Si fra i kanalen for testhavna.

<script>window.__welcomeRan = true</script>
`;
/** A question with this text is answered with WELCOME. */
const ASK_WELCOME = "Gjenta velkomsten";
const PRIVACY = "Ikke lim inn fødselsnummer eller andre personopplysninger. Administratorer kan lese samtalene.";

const person = (n: number, name: string) => ({
  token: `tok-first-${n}`,
  oid: `00000000-bbbb-4000-8000-00000000000${n}`,
  NAVident: `X20000${n}`,
  name,
  userId: `nav-x20000${n}`,
});
const PEOPLE = {
  newcomer: person(1, "Test Ny"),
  straightToChat: person(2, "Test Rett"),
  renamer: person(3, "Test Navn"),
  noSession: person(4, "Test Uten"),
  reader: person(5, "Test Leser"),
  scroller: person(6, "Test Rulle"),
  linker: person(7, "Test Lenke"),
  mover: person(8, "Test Flytt"),
  typist: person(0, "Test Nummer"),
  admin: person(9, "Test Admin"),
};
type Person = (typeof PEOPLE)[keyof typeof PEOPLE];

/** Who the login proxy says is signed in. One worker runs this file in order. */
let signedIn: Person = PEOPLE.newcomer;

const stubs: Server[] = [];
/** Every request body the model was sent. */
const modelSaw: string[] = [];
let muninn: ChildProcess | undefined;
let sql: postgres.Sql | undefined;
let base = "";

function listen(srv: Server, port: number): Promise<void> {
  stubs.push(srv);
  return new Promise((resolve) => srv.listen(port, "127.0.0.1", () => resolve()));
}

const startTexas = () =>
  listen(
    createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const token = (JSON.parse(raw || "{}") as { token?: string }).token;
        const who = Object.values(PEOPLE).find((p) => p.token === token);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify(
            who
              ? { active: true, oid: who.oid, NAVident: who.NAVident, name: who.name, exp: Math.floor(Date.now() / 1000) + 3600 }
              : { active: false },
          ),
        );
      });
    }),
    TEXAS_PORT,
  );

const startModel = () =>
  listen(
    createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        modelSaw.push(raw);
        const content = raw.includes(ASK_WELCOME) ? WELCOME : ANSWER;
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ model: "stub", choices: [{ delta: { content } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`);
        res.end("data: [DONE]\n\n");
      });
    }),
    MODEL_PORT,
  );

/** The login sidecar: the signed-in person's token on every request and upgrade. */
function startProxy(): Promise<void> {
  const srv = createServer((req, res) => {
    const out = request(
      {
        host: "127.0.0.1",
        port: PORT,
        method: req.method,
        path: req.url,
        headers: { ...req.headers, authorization: `Bearer ${signedIn.token}`, "x-forwarded-for": "192.0.2.1" },
      },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    out.on("error", () => res.destroy());
    res.on("close", () => out.destroy());
    req.pipe(out);
  });
  srv.on("upgrade", (req, client, head) => {
    const up = connect(PORT, "127.0.0.1", () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (const [k, v] of Object.entries(req.headers)) lines.push(`${k}: ${String(v)}`);
      lines.push(`authorization: Bearer ${signedIn.token}`, "x-forwarded-for: 192.0.2.1", "", "");
      up.write(lines.join("\r\n"));
      up.write(head);
      up.pipe(client).pipe(up);
    });
    up.on("error", () => client.destroy());
    client.on("error", () => up.destroy());
    client.on("close", () => up.destroy());
  });
  return listen(srv, PROXY_PORT);
}

async function clearRows(): Promise<void> {
  const ids = Object.values(PEOPLE).map((p) => p.userId);
  await sql!`DELETE FROM messages WHERE user_id = ANY(${ids})`;
  await sql!`DELETE FROM threads WHERE user_id = ANY(${ids})`;
  await sql!`DELETE FROM user_identities WHERE user_id = ANY(${ids})`;
  await sql!`DELETE FROM users WHERE id = ANY(${ids})`;
}

const threadsOf = (userId: string) =>
  sql!<{ bot_name: string; name: string; is_active: boolean }[]>`
    SELECT bot_name, name, is_active FROM threads WHERE user_id = ${userId} ORDER BY name`;

test.beforeAll(async ({}, info) => {
  info.setTimeout(90_000);
  for (const p of [PORT, TEXAS_PORT, MODEL_PORT, PROXY_PORT]) await assertPortFree(p);
  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  await clearRows();
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-first-minute-"));
  const firstRoot = path.join(base, "en");
  const quizRoot = path.join(base, "to");
  const bank = path.join(base, "quiz");
  await mkdir(firstRoot, { recursive: true });
  await mkdir(path.dirname(path.join(quizRoot, QUIZ_FIXTURE_PAGE_REL)), { recursive: true });
  await mkdir(bank);
  for (const bot of [BOT, OTHER_BOT]) await mkdir(path.join(base, "bots", bot), { recursive: true });
  await writeFile(path.join(firstRoot, "index.md"), "---\ntitle: Forside\n---\n\n# Forside\n\nEn testside.\n", "utf8");
  await writeFile(path.join(quizRoot, "index.md"), "# Andre wiki\n", "utf8");
  await writeFile(path.join(quizRoot, QUIZ_FIXTURE_PAGE_REL), QUIZ_FIXTURE_PAGE, "utf8");
  await writeFile(path.join(bank, "harbour.md"), quizBankFile([quizBlock({ id: "one" })]), "utf8");
  await writeFile(path.join(base, "bots", BOT, "welcome.md"), WELCOME, "utf8");
  for (const bot of [BOT, OTHER_BOT]) {
    await writeFile(path.join(base, "bots", bot, "CLAUDE.md"), "# throwaway e2e bot\n", "utf8");
    await writeFile(
      path.join(base, "bots", bot, "config.json"),
      JSON.stringify({ connector: "openai-compat", model: "stub", baseUrl: `http://127.0.0.1:${MODEL_PORT}/v1` }),
      "utf8",
    );
  }
  await Promise.all([startTexas(), startModel(), startProxy()]);
  muninn = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      MUNINN_PROFILE: "nais",
      MUNINN_AUTH: "entra",
      NAIS_TOKEN_INTROSPECTION_ENDPOINT: `http://127.0.0.1:${TEXAS_PORT}/introspect`,
      MUNINN_TENANT: "example-tenant",
      MUNINN_ADMIN_IDENTS: "X200009",
      MUNINN_ALLOWED_ORIGINS: SITE,
      WIKI_EXTRA: `${FIRST_WIKI}=${firstRoot},${QUIZ_WIKI}=${quizRoot}`,
      WIKI_READONLY_ROOTS: `${firstRoot},${quizRoot}`,
      WIKI_ANSWER_SCANNER: SCANNER_FIXTURE,
      WIKI_QUIZ_BANKS: `${FIRST_WIKI}=${path.join(base, "no-bank")},${QUIZ_WIKI}=${bank}`,
      MUNINN_BOTS_DIR: path.join(base, "bots"),
      JIRA_BOT: OTHER_BOT,
    },
    stdio: "ignore",
  });
  await waitForOwnServer(muninn, `${BASE}/api/live`, 40_000);
});

test.afterAll(async () => {
  muninn?.kill("SIGTERM");
  for (const s of stubs) {
    s.closeAllConnections();
    s.close();
  }
  if (sql) await clearRows();
  await sql?.end();
  if (base) await rm(base, { recursive: true, force: true });
});

const siteNav = (page: Page) => page.locator("body > header nav");

test.beforeEach(() => {
  signedIn = PEOPLE.newcomer;
});

const activeName = (page: Page) => page.locator("#threadList .thread-item.active .thread-item-name");

test("from / to an answer by clicking, for a colleague nobody has seen before", async ({ page }) => {
  expect(await sql!`SELECT 1 FROM users WHERE id = ${PEOPLE.newcomer.userId}`).toHaveLength(0);

  await page.goto(`${SITE}/`);
  await expect(page).toHaveURL(/\/wiki/);
  await expect(page.locator("#articleWrap")).toContainText("Knowledge Wiki");
  await expect(page.locator("#wikiList")).toContainText("Forside");
  await siteNav(page).getByRole("link", { name: "Chat" }).click({ timeout: 5_000 });

  await expect(page).toHaveURL(/\/chat/);
  const input = page.locator("#chatInput");
  await expect(input).toBeEnabled();
  await input.fill("Hva kan du svare på?");
  await page.locator("#chatSend").click();
  await expect(page.locator(".msg-bot .msg-body")).toContainText(ANSWER, { timeout: 20_000 });

  expect(await threadsOf(PEOPLE.newcomer.userId)).toEqual([{ bot_name: expect.stringMatching(`^(${BOT}|${OTHER_BOT})$`), name: "main", is_active: true }]);
});

/** The chat page opens BOT until another is picked. */
const startOnBot = (page: Page) =>
  page.addInitScript((bot) => {
    if (!localStorage.getItem("muninn-selected-bot")) localStorage.setItem("muninn-selected-bot", bot);
  }, BOT);

test("an empty thread shows the bot's welcome text, sanitized, until the first message; the personal-data line stays", async ({ page }) => {
  signedIn = PEOPLE.straightToChat;
  await startOnBot(page);
  await page.goto(`${SITE}/chat`);
  const input = page.locator("#chatInput");
  await expect(input).toBeEnabled();
  const welcome = page.locator("#chatMessages .chat-welcome");
  await expect(welcome.locator("h2, h3").first()).toHaveText("Hei!");
  await expect(welcome.locator("strong")).toHaveText("testhavna");
  await expect(welcome.locator("li")).toHaveCount(3);
  await expect(welcome.locator("script")).toHaveCount(0);
  expect(await page.evaluate(() => "__welcomeRan" in window)).toBe(false);
  await expect(page.getByText(PRIVACY)).toBeVisible();

  await input.fill("Hei");
  await input.press("Enter");
  await expect(page.locator(".msg-bot .msg-body")).toContainText(ANSWER, { timeout: 20_000 });
  await expect(welcome).toHaveCount(0);
  await expect(page.getByText(PRIVACY)).toBeVisible();
  await page.reload();
  await expect(page.locator(".msg-bot .msg-body")).toContainText(ANSWER);
  await expect(welcome).toHaveCount(0);
});

/** The user exists (first request made), with these threads only, newest first. */
async function onlyThreads(page: Page, who: Person, names: string[], otherBots: string[] = []): Promise<void> {
  signedIn = who;
  await startOnBot(page);
  await page.request.get(`${SITE}/chat/me`);
  await sql!`DELETE FROM messages WHERE user_id = ${who.userId}`;
  await sql!`DELETE FROM threads WHERE user_id = ${who.userId}`;
  for (const [bot, list] of [[BOT, names], [OTHER_BOT, otherBots]] as const) {
    for (const [i, name] of list.entries()) {
      await sql!`INSERT INTO threads (user_id, bot_name, name, is_active, created_at)
        VALUES (${who.userId}, ${bot}, ${name}, false, now() - ${i} * interval '1 minute')`;
    }
  }
}

/** Auth off: no session user, the picker offers these. */
async function authOff(page: Page, ...users: Person[]): Promise<void> {
  await page.route("**/chat/me", (r) => r.fulfill({ json: { mode: "local" } }));
  await page.route("**/api/users?*", (r) => r.fulfill({ json: { users: users.map((u) => ({ userId: u.userId, username: u.name })) } }));
  await page.route("**/chat/bot-preferences/**", (r) => r.fulfill({ json: {} }));
}

async function deleteThread(page: Page, name: string): Promise<void> {
  const item = page.locator("#threadList .thread-item", { hasText: name });
  await item.hover();
  await item.locator(".thread-item-delete").click();
}

test("deleting the only thread, not named «main», opens a new «main» that takes a message, without a reload", async ({ page }) => {
  await onlyThreads(page, PEOPLE.renamer, ["Notater"]);
  page.on("dialog", (d) => void d.accept());
  await page.goto(`${SITE}/chat`);
  const active = page.locator("#threadList .thread-item.active .thread-item-name");
  const input = page.locator("#chatInput");
  await expect(active).toHaveText("Notater");

  await deleteThread(page, "Notater");
  await expect(active).toHaveText("Hovedsamtale");
  await expect(page.locator("#threadList .thread-item")).toHaveCount(1);
  await expect(input).toBeEnabled();
  await input.fill("Hei igjen");
  await input.press("Enter");
  await expect(page.locator(".msg-bot .msg-body")).toContainText(ANSWER, { timeout: 20_000 });
});

test("the question before a delete names the unsaved Jira drafts only for the bot that writes them, and «no» keeps the thread", async ({ page }) => {
  await onlyThreads(page, PEOPLE.renamer, ["Notater"], ["Notater"]);
  const asked: string[] = [];
  page.on("dialog", (d) => {
    asked.push(d.message());
    void d.dismiss();
  });
  for (const bot of [OTHER_BOT, BOT]) {
    await page.goto(`${SITE}/chat?bot=${bot}`);
    await expect(activeName(page)).toHaveText("Notater");
    await deleteThread(page, "Notater");
    await expect(activeName(page)).toHaveText("Notater");
  }
  expect(asked).toEqual([
    "Vil du slette samtalen «Notater», alle meldingene i den og Jira-utkastene som ikke er lagret?",
    "Vil du slette samtalen «Notater» og alle meldingene i den?",
  ]);
  expect(await threadsOf(PEOPLE.renamer.userId)).toHaveLength(2);
});

test("deleting the open thread with others left, none named «main», opens the newest of them", async ({ page }) => {
  await onlyThreads(page, PEOPLE.renamer, ["Notater", "Andre", "Eldst"]);
  page.on("dialog", (d) => void d.accept());
  await page.goto(`${SITE}/chat`);
  const active = page.locator("#threadList .thread-item.active .thread-item-name");
  await expect(active).toHaveText("Notater");
  await deleteThread(page, "Notater");
  await expect(active).toHaveText("Andre");
  await expect(page.locator("#chatInput")).toBeEnabled();
});

test("with no session user, deleting the last thread lists nothing again and leaves the box disabled", async ({ page }) => {
  await onlyThreads(page, PEOPLE.noSession, ["Notater"]);
  await authOff(page, PEOPLE.noSession);
  page.on("dialog", (d) => void d.accept());
  let lists = 0;
  page.on("request", (r) => (lists += r.method() === "GET" && r.url().includes("/chat/threads/") ? 1 : 0));
  await page.goto(`${SITE}/chat`);
  await expect(page.locator("#chatInput")).toBeEnabled();
  const before = lists;
  expect(before).toBeGreaterThan(0);

  await deleteThread(page, "Notater");
  await expect(page.locator("#threadList")).toHaveText("Ingen samtaler");
  await expect(page.locator("#chatInput")).toBeDisabled();
  await page.waitForTimeout(300);
  expect(lists).toBe(before);
});

/** The thread id of each message read the page makes, newest last. */
function threadReads(page: Page): string[] {
  const ids: string[] = [];
  page.on("request", (r) => {
    const id = r.method() === "GET" && r.url().includes("/messages?") ? new URL(r.url()).searchParams.get("thread") : null;
    if (id) ids.push(id);
  });
  return ids;
}

async function threadId(userId: string, name: string): Promise<string> {
  const [row] = await sql!<{ id: string }[]>`SELECT id FROM threads WHERE user_id = ${userId} AND name = ${name}`;
  return row!.id;
}

test("a link to a colleague's conversation, or to none, opens one's own and says so; a message sent there is answered", async ({ page }) => {
  await onlyThreads(page, PEOPLE.reader, ["Kollegaens"]);
  await onlyThreads(page, PEOPLE.linker, ["Mine notater"]);
  const own = await threadId(PEOPLE.linker.userId, "Mine notater");
  const reads = threadReads(page);
  const notice = page.locator("#chatLinkNotice");
  for (const linked of [await threadId(PEOPLE.reader.userId, "Kollegaens"), "00000000-cccc-4000-8000-000000000000"]) {
    reads.length = 0;
    await page.goto(`${SITE}/chat?bot=${BOT}&thread=${linked}`);
    await expect(page.locator("#chatInput")).toBeEnabled();
    await expect(page.locator("#threadList .thread-item.active .thread-item-name")).toHaveText("Mine notater", { timeout: 5_000 });
    await expect(page.locator("#chatHeader .chat-title")).toContainText("Mine notater");
    await expect(notice).toBeVisible();
    await expect(notice).toHaveText("Samtalen i lenken er ikke din, eller den finnes ikke lenger. Dette er en av dine egne.");
    expect(reads).toEqual([own]);
  }
  await page.locator("#chatInput").fill("Hei");
  await page.locator("#chatInput").press("Enter");
  await expect(page.locator(".msg-bot .msg-body")).toContainText(ANSWER, { timeout: 20_000 });

  // It speaks of the link, so the next thread picked takes it away.
  await sql!`INSERT INTO threads (user_id, bot_name, name, is_active) VALUES (${PEOPLE.linker.userId}, ${BOT}, 'Annen', false)`;
  await page.goto(`${SITE}/chat?bot=${BOT}&thread=00000000-cccc-4000-8000-000000000000`);
  await expect(notice).toBeVisible();
  await page.locator("#threadList .thread-item:not(.active)").first().click();
  await expect(notice).toBeHidden();
});

test("a link to one's own thread the list leaves out still opens it, as does an admin's link to another user's thread", async ({ page }) => {
  await onlyThreads(page, PEOPLE.linker, ["main", "slack:C1:1"]);
  const reads = threadReads(page);
  const slack = await threadId(PEOPLE.linker.userId, "slack:C1:1");
  await page.goto(`${SITE}/chat?bot=${BOT}&thread=${slack}`);
  await expect(page.locator("#chatInput")).toBeEnabled();
  await expect.poll(() => reads).toEqual([slack]);
  await expect(page.locator("#chatLinkNotice")).toBeHidden();
  await page.locator("#chatInput").fill("Hei");
  await page.locator("#chatInput").press("Enter");
  await expect(page.locator(".msg-bot .msg-body")).toContainText(ANSWER, { timeout: 20_000 });

  signedIn = PEOPLE.admin;
  reads.length = 0;
  const theirs = await threadId(PEOPLE.linker.userId, "main");
  await page.goto(`${SITE}/chat?bot=${BOT}&thread=${theirs}`);
  await expect(page.locator("#chatInput")).toBeEnabled();
  await expect.poll(() => reads).toEqual([theirs]);
  await expect(page.locator("#chatLinkNotice")).toBeHidden();
});

test("a message with a number the scanner stops: told why at the box, nothing shown or stored, and the text is there to edit and send", async ({ page }) => {
  await onlyThreads(page, PEOPLE.typist, ["main"]);
  const printed: string[] = [];
  page.on("console", (m) => printed.push(m.text()));
  await page.goto(`${SITE}/chat`);
  const input = page.locator("#chatInput");
  const refusal = page.locator("#chatRefusal");
  await expect(input).toBeEnabled();
  await expect(refusal).toBeHidden();
  const typed = `  Saken:\nhun har ${SCANNED_NUMBER}, hva nå?`;
  await input.fill(typed);
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 5));
  await input.press("Enter");

  await expect(refusal).toContainText(`Linje 2: ${SCANNED_REASON}`);
  await expect(refusal).toContainText("ingenting er lagret eller sendt");
  await expect(input).toHaveValue(typed);
  await expect(input).toBeFocused();
  expect(await input.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(5);
  await expect(page.locator("#chatMessages .msg-body")).toHaveCount(0);
  await expect(page.locator(".chat-welcome")).toBeVisible();
  expect(await sql!`SELECT 1 FROM messages WHERE user_id = ${PEOPLE.typist.userId}`).toHaveLength(0);

  await input.fill("Saken:\nhva nå?");
  await input.press("Enter");
  await expect(page.locator(".msg-bot .msg-body")).toContainText(ANSWER, { timeout: 20_000 });
  await expect(refusal).toBeHidden();
  await expect(input).toHaveValue("");
  expect(modelSaw.filter((b) => b.includes(SCANNED_NUMBER))).toEqual([]);
  expect(printed.filter((t) => t.includes(SCANNED_NUMBER))).toEqual([]);

  // A scanner that fails stops every text, with its own words.
  await input.fill(`Hei ${SCANNER_THROWS_ON}`);
  await input.press("Enter");
  await expect(refusal).toContainText("kunne ikke kontrolleres");
  await expect(input).toHaveValue(`Hei ${SCANNER_THROWS_ON}`);

  const long = "a".repeat(20_001);
  await input.fill(long);
  await input.press("Enter");
  await expect(refusal).toContainText("Teksten er for lang: 20 001 tegn");
  expect((await input.inputValue()) === long).toBe(true);

  // A body no route can parse: the running server's own answer, with no token from it.
  const bad = await page.evaluate(async (n) => {
    const r = await fetch("/chat/threads", { method: "POST", headers: { "Content-Type": "application/json" }, body: `{"name": x${n}}` });
    return [r.status, await r.json()];
  }, SCANNED_NUMBER);
  expect(bad).toEqual([400, { error: "The request body is not valid JSON.", code: "bad_json" }]);
});

test("a stopped text comes back beside what was typed meanwhile, in another thread too, and from a wiki page's thread or a queued research message", async ({ page }) => {
  await onlyThreads(page, PEOPLE.typist, ["Notater", "Andre"]);
  await sql!`INSERT INTO threads (user_id, bot_name, name, is_active, kind, wiki, rel_path, created_at)
    VALUES (${PEOPLE.typist.userId}, ${BOT}, 'wiki: forside', false, 'wiki', ${FIRST_WIKI}, 'index.md', now() - interval '1 hour')`;
  await page.goto(`${SITE}/chat`);
  const input = page.locator("#chatInput");
  const refusal = page.locator("#chatRefusal");
  const active = page.locator("#threadList .thread-item.active .thread-item-name");
  await expect(active).toHaveText("Notater");
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/chat/conversations/*/messages", async (r) => (await held, r.continue()));
  await input.fill(SCANNED_NUMBER);
  await input.press("Enter");
  await page.locator("#threadList .thread-item", { hasText: "Andre" }).click();
  await expect(active).toHaveText("Andre");
  await input.pressSequentially("nytt");
  release();
  await expect(input).toHaveValue(`${SCANNED_NUMBER}\nnytt`);
  await expect(refusal).toContainText(SCANNED_REASON);

  await page.locator("#threadList .thread-item", { hasText: "forside" }).click();
  await expect(input).toBeEnabled();
  await input.fill(SCANNED_NUMBER);
  await input.press("Enter");
  await expect(input).toHaveValue(SCANNED_NUMBER);
  await expect(refusal).toContainText(SCANNED_REASON);
  await expect(page.locator("#chatTransientError")).toHaveCount(0);

  const research = `<!-- research:jira -->\n${SCANNED_NUMBER}`;
  await page.route("**/chat/pending/*", (r) => r.fulfill({ json: { text: research } }));
  await page.goto(`${SITE}/chat?bot=${BOT}&thread=${await threadId(PEOPLE.typist.userId, "Andre")}`);
  await expect(refusal).toContainText(`Linje 2: ${SCANNED_REASON}`);
  await expect(input).toHaveValue(research);
  expect(await sql!`SELECT 1 FROM messages WHERE user_id = ${PEOPLE.typist.userId} AND content LIKE ${`%${SCANNED_NUMBER}%`}`).toHaveLength(0);
});

/** Holds every send; `release(i)` lets the i-th go, or answers it, and gives the page time to act on that. */
async function holdSends(page: Page) {
  const held: Route[] = [];
  await page.route("**/chat/conversations/*/messages", (r) => (r.request().method() === "POST" ? void held.push(r) : r.fallback()));
  return async (i: number, answer: (r: Route) => Promise<void> = (r) => r.continue()) => {
    await expect.poll(() => held.length).toBeGreaterThan(i);
    const done = page.waitForEvent("requestfinished", (q) => q === held[i]!.request());
    await answer(held[i]!);
    await done;
    await page.waitForTimeout(150);
  };
}

test("a refusal takes the focus back to the box only from where the send left it", async ({ page }) => {
  await onlyThreads(page, PEOPLE.typist, ["Notater", "Andre"]);
  const release = await holdSends(page);
  await page.goto(`${SITE}/chat`);
  const input = page.locator("#chatInput");
  const refusal = page.locator("#chatRefusal");
  await expect(activeName(page)).toHaveText("Notater");
  const lines = `${SCANNED_NUMBER}\n2\n3\n4`;

  await input.fill(lines);
  const typedHeight = await input.evaluate((el) => el.clientHeight);
  await input.press("Enter");
  expect(await input.evaluate((el) => el.clientHeight)).toBeLessThan(typedHeight);
  await page.locator("#newThreadBtn").click();
  const name = page.locator("#threadModalName");
  await name.pressSequentially("Om hav");
  await release(0);
  await expect(refusal).toBeVisible();
  await page.keyboard.type("na");
  await expect(name).toHaveValue("Om havna");
  await expect(input).toHaveValue(lines);
  // The box grows with what came back, as it does with what is typed.
  expect(await input.evaluate((el) => el.clientHeight)).toBe(typedHeight);
  await page.locator("#threadModalClose").click();

  await page.locator("#chatSend").click();
  await release(1);
  await expect(refusal).toBeVisible();
  await expect(input).toBeFocused();

  await input.press("Enter");
  await input.evaluate((el) => el.blur());
  await release(2);
  await expect(refusal).toBeVisible();
  await expect(input).toBeFocused();

  // Another thread opened meanwhile: the text is in the box, the focus is not.
  await input.press("Enter");
  await page.locator("#threadList .thread-item", { hasText: "Andre" }).click();
  await release(3);
  await expect(refusal).toBeVisible();
  await expect(input).toHaveValue(lines);
  await expect(input).not.toBeFocused();
});

test("the notice speaks of the text in the box: an edit, an emptied box, another thread and another bot take it away", async ({ page }) => {
  await onlyThreads(page, PEOPLE.typist, ["Notater", "Andre"], ["Hos den andre"]);
  const release = await holdSends(page);
  await page.goto(`${SITE}/chat`);
  const input = page.locator("#chatInput");
  const refusal = page.locator("#chatRefusal");
  await expect(activeName(page)).toHaveText("Notater");
  await expect(input).toHaveAttribute("aria-describedby", "chatPrivacyNote");
  let sent = 0;
  const refused = async () => {
    await input.fill(SCANNED_NUMBER);
    await input.press("Enter");
    await release(sent++);
    await expect(page.getByRole("alert").filter({ hasText: SCANNED_REASON })).toBeVisible();
    await expect(input).toHaveAttribute("aria-describedby", "chatRefusal chatPrivacyNote");
    await expect(input).toHaveAttribute("aria-invalid", "true");
  };
  const gone = async () => {
    await expect(refusal).toBeHidden();
    await expect(input).toHaveAttribute("aria-describedby", "chatPrivacyNote");
    expect(await input.getAttribute("aria-invalid")).toBeNull();
  };
  await refused();
  await input.press("Backspace");
  await gone();
  await refused();
  await input.press("Shift+Enter");
  await gone();
  await refused();
  await input.press("Enter"); // sent again as it is
  await gone();
  await release(sent++);
  await expect(refusal).toBeVisible();
  await input.fill("");
  await gone();
  await refused();
  await page.locator("#threadList .thread-item", { hasText: "Andre" }).click();
  await gone();
  await refused();
  // The thread already open is no switch.
  await page.locator("#threadList .thread-item.active").click();
  await expect(refusal).toBeVisible();
  await pill(page, OTHER_BOT).click();
  await gone();
  await expect(activeName(page)).toHaveText("Hos den andre");

  // Landing while the next message is being typed, it is not gone before it is read.
  await input.fill(SCANNED_NUMBER);
  await input.press("Enter");
  await input.pressSequentially("neste");
  await release(sent++);
  await page.keyboard.type(" sak");
  await expect(input).toHaveValue(`${SCANNED_NUMBER}\nneste sak`);
  await expect(refusal).toBeVisible();
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0));
  await input.press("Delete");
  await gone();

  // Landing during a bot switch, it stays with its text.
  await input.fill(SCANNED_NUMBER);
  await input.press("Enter");
  const list = await holdFirst(page, listUrl(PEOPLE.typist, BOT));
  await pill(page, BOT).click();
  await list.arrived;
  await release(sent++);
  await list.release();
  await expect(activeName(page)).toHaveText(/Notater|Andre/);
  await expect(input).toHaveValue(SCANNED_NUMBER);
  await expect(refusal).toBeVisible();
});

for (const [how, order] of [["the first", [0, 1, 2, 3]], ["the last", [3, 2, 1, 0]]] as const) {
  test(`messages refused in flight, ${how} answered first: back in the order they were sent, each named by its line in the box`, async ({ page }) => {
    await onlyThreads(page, PEOPLE.typist, ["Notater"]);
    const release = await holdSends(page);
    await page.goto(`${SITE}/chat`);
    const input = page.locator("#chatInput");
    const refusal = page.locator("#chatRefusal");
    await expect(input).toBeEnabled();
    const sent = [`\nen ${SCANNED_NUMBER}`, `to\nto ${SCANNED_NUMBER}\nog ${SCANNED_NUMBER}`, `tre ${SCANNER_THROWS_ON}`, `fire ${SCANNER_THROWS_ON}`];
    for (const text of sent) {
      await input.fill(text);
      await input.press("Enter");
    }
    await input.pressSequentially("ny");
    for (const i of order) await release(i);
    await expect(input).toHaveValue([...sent, "ny"].join("\n"));
    await page.keyboard.type("tt");
    await expect(input).toHaveValue([...sent, "nytt"].join("\n"));
    await expect(refusal.locator("p")).toHaveText([
      new RegExp(`^Linje 2: ${SCANNED_REASON.replaceAll("*", "\\*")}\\.`),
      new RegExp(`^Linje 4: ${SCANNED_REASON.replaceAll("*", "\\*")}; linje 5: ${SCANNED_REASON.replaceAll("*", "\\*")}\\.`),
      /kunne ikke kontrolleres/, // once for both
    ]);
  });
}

test("a message refused after an earlier refused one was edited comes after it, and only it is named; with the box emptied since, it comes first", async ({ page }) => {
  await onlyThreads(page, PEOPLE.typist, ["Notater"]);
  const release = await holdSends(page);
  await page.goto(`${SITE}/chat`);
  const input = page.locator("#chatInput");
  await expect(input).toBeEnabled();
  for (const text of [`en ${SCANNED_NUMBER}`, `to ${SCANNED_NUMBER}`]) {
    await input.fill(text);
    await input.press("Enter");
  }
  await release(0);
  await input.fill("en uten");
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 2));
  await release(1);
  await expect(input).toHaveValue(`en uten\nto ${SCANNED_NUMBER}`);
  expect(await input.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(2);
  await expect(page.locator("#chatRefusal p")).toHaveText([/^Linje 2: /]);

  for (const text of [SCANNED_NUMBER, `to ${SCANNED_NUMBER}`]) {
    await input.fill(text);
    await input.press("Enter");
  }
  await release(2);
  await input.fill("");
  await input.pressSequentially("nytt");
  await release(3);
  await expect(input).toHaveValue(`to ${SCANNED_NUMBER}\nnytt`);
  expect(await input.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(`to ${SCANNED_NUMBER}\nnytt`.length);
});

test("texts edited since they came back are one piece, where the last of them was sent; a cursor where a text lands stays in front of it", async ({ page }) => {
  await onlyThreads(page, PEOPLE.typist, ["Notater"]);
  const release = await holdSends(page);
  await page.goto(`${SITE}/chat`);
  const input = page.locator("#chatInput");
  const caret = () => input.evaluate((el: HTMLTextAreaElement) => el.selectionStart);
  await expect(input).toBeEnabled();
  const send = async (...texts: string[]) => {
    for (const text of texts) {
      await input.fill(text);
      await input.press("Enter");
    }
  };
  await send(`en ${SCANNED_NUMBER}`, `to ${SCANNED_NUMBER}`, `tre ${SCANNED_NUMBER}`);
  await release(0);
  await release(2);
  await input.fill("en og tre uten");
  await release(1);
  await expect(input).toHaveValue(`to ${SCANNED_NUMBER}\nen og tre uten`);
  await expect(page.locator("#chatRefusal p")).toHaveText([/^Linje 1: /]);

  await send(`en ${SCANNED_NUMBER}`, `to ${SCANNED_NUMBER}`);
  await release(3);
  await input.fill("en uten");
  expect(await caret()).toBe("en uten".length);
  await release(4);
  await expect(input).toHaveValue(`en uten\nto ${SCANNED_NUMBER}`);
  expect(await caret()).toBe("en uten".length);
});

const BUSY = "the discussion's last turn is still running";
const busy = (r: Route) => r.fulfill({ status: 409, json: { error: BUSY, reason: "busy" } });

/** The wiki page's thread open, beside «Notater»; returns a function that opens one of them. */
async function onWikiThread(page: Page) {
  await onlyThreads(page, PEOPLE.typist, ["Notater"]);
  await sql!`INSERT INTO threads (user_id, bot_name, name, is_active, kind, wiki, rel_path, created_at)
    VALUES (${PEOPLE.typist.userId}, ${BOT}, 'wiki: forside', false, 'wiki', ${FIRST_WIKI}, 'index.md', now() - interval '1 hour')`;
  await page.goto(`${SITE}/chat`);
  await expect(activeName(page)).toHaveText("Notater");
  const open = async (name: string) => {
    await page.locator("#threadList .thread-item", { hasText: name }).click();
    await expect(page.locator("#threadList .thread-item.active")).toContainText(name);
    await expect(page.locator("#chatInput")).toBeEnabled();
  };
  await open("forside");
  return open;
}

test("messages a wiki page's thread refuses for another reason come back in front of what was typed since, in the order they were sent", async ({ page }) => {
  const release = await holdSends(page);
  await onWikiThread(page);
  const input = page.locator("#chatInput");
  for (const text of ["første", "andre", `tredje ${SCANNED_NUMBER}`]) {
    await input.fill(text);
    await input.press("Enter");
  }
  await input.pressSequentially("ny");
  await release(2);
  await release(1, busy);
  await release(0, busy);
  await expect(input).toHaveValue(`første\nandre\ntredje ${SCANNED_NUMBER}\nny`);
  await expect(page.locator("#chatRefusal p")).toHaveText([/^Linje 3: /]);
  await expect(page.locator("#chatTransientError")).toHaveText(BUSY);
  await expect(input).toBeFocused();
});

test("a message a wiki page's thread refuses after another was opened comes back to the box on screen, with the reason at the box", async ({ page }) => {
  const release = await holdSends(page);
  const open = await onWikiThread(page);
  const input = page.locator("#chatInput");
  const notice = page.locator("#chatRefusal p");
  await input.fill("første");
  await input.press("Enter");
  await open("Notater");
  await input.pressSequentially("her");
  await release(0, busy);
  await expect(input).toHaveValue("første\nher");
  await expect(notice).toHaveText(["Meldingen ble ikke sendt."]);
  await expect(notice).toHaveAttribute("lang", "nb");
  await expect(page.locator("#chatTransientError")).toHaveCount(0);

  await open("forside");
  await input.fill("andre");
  await input.press("Enter");
  await open("Notater");
  await release(1, (r) => r.fulfill({ status: 409, json: { error: "that discussion was closed (Start over); ask without it to start a new one", reason: "closed" } }));
  await expect(input).toHaveValue("andre");
  await expect(notice).toHaveText(["Meldingen ble ikke sendt: samtalen er avsluttet."]);
});

/** A queued research message with Windows line endings held in flight, then one typed and sent, then «ny» typed. */
async function queuedThenTyped(page: Page) {
  await onlyThreads(page, PEOPLE.typist, ["Research"]);
  await page.route("**/chat/pending/*", (r) => r.fulfill({ json: { text: `Les\r\n${SCANNED_NUMBER}\r\ndette` } }));
  const release = await holdSends(page);
  const input = page.locator("#chatInput");
  const posted = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/messages"));
  await page.goto(`${SITE}/chat?bot=${BOT}&thread=${await threadId(PEOPLE.typist.userId, "Research")}`);
  await posted;
  await input.fill(`to ${SCANNED_NUMBER}`);
  await input.press("Enter");
  await input.pressSequentially("ny");
  return { release, both: `Les\n${SCANNED_NUMBER}\ndette\nto ${SCANNED_NUMBER}\nny` };
}

test("a queued research message with Windows line endings keeps its notice past the next keystroke and the next notice", async ({ page }) => {
  const { release, both } = await queuedThenTyped(page);
  const notice = page.locator("#chatRefusal p");
  await release(0);
  await page.keyboard.type("t");
  await page.waitForTimeout(100);
  await expect(notice).toHaveText([/^Linje 2: /]);
  await release(1);
  await expect(page.locator("#chatInput")).toHaveValue(`${both}t`);
  await expect(notice).toHaveText([/^Linje 2: /, /^Linje 4: /]);
});

test("a queued research message the server could not take comes back above a refused one and moves the line its notice names", async ({ page }) => {
  const { release, both } = await queuedThenTyped(page);
  const notice = page.locator("#chatRefusal p");
  await release(1);
  await expect(notice).toHaveText([/^Linje 1: /]);
  await release(0, (r) => r.fulfill({ status: 500, json: { error: "x" } }));
  await expect(notice).toHaveText([/^Linje 4: /]);
  await expect(page.locator("#chatInput")).toHaveValue(both);
});

test("a queued research message refused after its thread was left waits there with its notice", async ({ page }) => {
  await onlyThreads(page, PEOPLE.typist, ["Annen", "Research"]);
  await page.route("**/chat/pending/*", (r) => r.fulfill({ json: { text: `Les ${SCANNED_NUMBER}` } }));
  const release = await holdSends(page);
  const input = page.locator("#chatInput");
  const refusal = page.locator("#chatRefusal");
  const posted = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/messages"));
  await page.goto(`${SITE}/chat?bot=${BOT}&thread=${await threadId(PEOPLE.typist.userId, "Research")}`);
  await posted;
  await page.locator("#threadList .thread-item", { hasText: "Annen" }).click();
  await release(0);
  await expect(input).toHaveValue("");
  await expect(refusal).toBeHidden();
  await page.locator("#threadList .thread-item", { hasText: "Research" }).click();
  await expect(input).toHaveValue(`Les ${SCANNED_NUMBER}`);
  await expect(refusal).toContainText(SCANNED_REASON);
});

test("a question /research refuses comes back to its box with the sentence, and no later ask replays it", async ({ page }) => {
  signedIn = PEOPLE.admin;
  const asks: URL[] = [];
  page.on("request", (r) => void (r.url().includes("/api/research/ask") && asks.push(new URL(r.url()))));
  let hold: Promise<void> | null = null;
  // A question with no number is answered here: synthesis needs a model and a search server.
  await page.route("**/api/research/ask?**", async (r) => {
    await hold;
    const q = new URL(r.request().url()).searchParams.get("q")!;
    if (q.includes(SCANNED_NUMBER)) return r.continue();
    const ev = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    await r.fulfill({
      headers: { "content-type": "text/event-stream" },
      body: ev("sources", { citations: [] }) + (q === "feil" ? ev("app_error", { message: "Noe gikk galt." }) : ev("done", { answer: `Svar på ${q}`, cited: [] })) + ev("end", {}),
    });
  });
  await page.goto(`${SITE}/research`);
  const input = page.locator("#askInput");
  const cards = page.locator(".turn-card");
  const ask = async (q: string) => {
    await input.fill(q);
    await input.press("Enter");
  };
  await ask("Hva koster kai?");
  await expect(cards.last()).toContainText("Svar på Hva koster kai?");

  let release = () => {};
  hold = new Promise((r) => (release = r));
  // The server names lines of the trimmed question, so the box gets that one back.
  const typed = `Saken:\nhun har ${SCANNED_NUMBER}, hva nå?`;
  await input.fill(`\n ${typed} `);
  await page.locator("#askBtn").click();
  await input.pressSequentially("neste");
  release();
  await expect(cards.last().locator(".answer-status")).toContainText(`Linje 2: ${SCANNED_REASON}`);
  await expect(cards.last().locator("[lang=nb]")).toContainText(SCANNED_REASON);
  await expect(input).toHaveValue(`${typed}\nneste`);
  await expect(page.locator("#askBtn")).toBeEnabled();

  await page.locator("#askBtn").click();
  await expect(input).toHaveValue(`${typed}\nneste`);
  await expect(input).toBeFocused();
  await expect(cards).toHaveCount(2);

  // What is sent next replays the answered question only, and the refused card is gone.
  await ask("Hva nå?");
  await expect(cards.last()).toContainText("Svar på Hva nå?");
  await expect(cards).toHaveCount(2);
  await expect(page.locator("#turnsWrap")).not.toContainText(SCANNED_NUMBER);
  expect(JSON.parse(asks.at(-1)!.searchParams.get("history")!).map((t: { q: string }) => t.q)).toEqual(["Hva koster kai?"]);

  // Another failure keeps its card, and the box stays as it is.
  await ask("feil");
  await expect(cards.last()).toContainText("Noe gikk galt.");
  await expect(input).toHaveValue("");
});

test("a thread name with a stopped number creates no thread, and the dialog keeps the text", async ({ page }) => {
  await onlyThreads(page, PEOPLE.typist, ["main"]);
  await page.goto(`${SITE}/chat`);
  await expect(page.locator("#chatInput")).toBeEnabled();
  let said = "";
  page.on("dialog", (d) => ((said = d.message()), void d.accept()));
  await page.locator("#newThreadBtn").click();
  await page.locator("#threadModalName").fill(`Om ${SCANNED_NUMBER}`);
  await page.locator("#threadModalSave").click();
  await expect.poll(() => said).toMatch(/^Linje 1: /);
  expect(said).toContain(SCANNED_REASON);
  await expect(page.locator("#threadModalName")).toHaveValue(`Om ${SCANNED_NUMBER}`);
  expect((await threadsOf(PEOPLE.typist.userId)).map((t) => t.name)).toEqual(["main"]);
});

// ── What the page knows when an answer is late, missing or names another bot ──

const names = (page: Page) => page.locator("#threadList .thread-item-name");
const pill = (page: Page, bot: string) => page.locator(`.bot-pill[data-bot="${bot}"]`);
const listUrl = (who: Person, bot: string) => `**/chat/threads/${who.userId}/${bot}`;
const LIST_FAILED = "Fikk ikke hentet alle samtalene, så noen kan mangle i listen.";

/** Where a message ended up: its bot, and its thread's bot and name. */
const stored = (text: string) =>
  sql!<{ bot: string; thread: string }[]>`
    SELECT m.bot_name AS bot, t.bot_name || '/' || t.name AS thread
    FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.content = ${text}`;

/** Hold the first request `url` matches until `release`; later ones pass. */
async function holdFirst(page: Page, url: string, method = "GET") {
  let held!: (r: Route) => void;
  const arrived = new Promise<Route>((resolve) => (held = resolve));
  let used = false;
  await page.route(url, (r) => {
    if (used || r.request().method() !== method) return r.fallback();
    used = true;
    held(r);
  });
  return {
    arrived,
    /** Answer it now, and give the page time to act on the answer. */
    release: async (answer: (r: Route) => Promise<void> = (r) => r.fallback()) => {
      const r = await arrived;
      const done = page.waitForEvent("requestfinished", (q) => q === r.request());
      await answer(r);
      await done;
      await page.waitForTimeout(150);
    },
  };
}

function listReads(page: Page, bot: string): string[] {
  const urls: string[] = [];
  page.on("request", (r) => void (r.method() === "GET" && r.url().endsWith(`/${bot}`) && r.url().includes("/chat/threads/") && urls.push(r.url())));
  return urls;
}

async function say(page: Page, text: string): Promise<void> {
  await page.locator("#chatInput").fill(text);
  await page.locator("#chatInput").press("Enter");
}

/** One answer of the switch to BOT held, per request a switch makes. */
for (const [what, url, method, auth] of [
  ["list", listUrl(PEOPLE.mover, BOT), "GET", "session"],
  ["conversation", "**/chat/conversations", "POST", "session"],
  ["user list", `**/api/users?bot=${BOT}`, "GET", "off"],
] as const) {
  test(`a bot's late ${what} does not touch the bot switched to: its threads, and where a message is stored`, async ({ page }) => {
    await onlyThreads(page, PEOPLE.mover, ["Først"], ["Andre"]);
    if (auth === "off") {
      await authOff(page, PEOPLE.mover);
      await page.route(`**/api/users?bot=${BOT}`, (r) => r.fulfill({ json: { users: [{ userId: PEOPLE.reader.userId, username: "Test Leser" }] } }));
    }
    // No snapshot: one that carries BOT's conversation spares the page asking for it.
    if (method === "POST") await page.routeWebSocket(/\/chat\/ws$/, () => {});
    const lists = listReads(page, OTHER_BOT);
    const held = await holdFirst(page, url, method);
    await page.goto(`${SITE}/chat`);
    await held.arrived;
    await pill(page, OTHER_BOT).click();
    await expect(activeName(page)).toHaveText("Andre");
    await held.release();
    await expect(names(page)).toHaveText(["Andre"]);
    await expect(activeName(page)).toHaveText("Andre");
    const text = `sent etter ${what}`;
    await say(page, text);
    await expect.poll(() => stored(text)).toEqual([{ bot: OTHER_BOT, thread: `${OTHER_BOT}/Andre` }]);
    // A message event draws the list again, from what the page now holds.
    if (method === "GET") await expect(page.locator(".msg-bot .msg-body")).toContainText(ANSWER);
    await expect(names(page)).toHaveText(["Andre"]);
    if (auth === "off") await expect(page.locator("#userSelector")).toHaveValue(PEOPLE.mover.userId);
    // The switch abandoned asks for nothing more: a second load could undo what was opened since.
    expect(lists).toHaveLength(1);
    expect((await sql!`SELECT DISTINCT user_id FROM messages WHERE content = ${text}`)[0]!.user_id).toBe(PEOPLE.mover.userId);
  });
}

test("a bot's late connector preference is not the one of the bot switched to", async ({ page }) => {
  await onlyThreads(page, PEOPLE.mover, ["Først"], ["Andre"]);
  await withConnector(page);
  await page.route(`**/chat/preferences/*/${OTHER_BOT}`, (r) => r.fulfill({ json: { connectorId: null } }));
  let stamps = 0;
  page.on("request", (r) => (stamps += r.method() === "PATCH" ? 1 : 0));
  const lists = listReads(page, OTHER_BOT);
  const held = await holdFirst(page, `**/chat/preferences/*/${BOT}`);
  await page.goto(`${SITE}/chat`);
  await held.arrived;
  await pill(page, OTHER_BOT).click();
  await expect(activeName(page)).toHaveText("Andre");
  await held.release((r) => r.fulfill({ json: { connectorId: STUB_CONNECTOR } }));
  await expect(page.locator("#connectorDropdown")).toHaveValue("");
  await say(page, "uten valgt kobling");
  await expect.poll(() => stored("uten valgt kobling")).toEqual([{ bot: OTHER_BOT, thread: `${OTHER_BOT}/Andre` }]);
  expect(stamps).toBe(0);
  expect(lists).toHaveLength(1);
});

test("the list read after a delete does not touch the bot switched to", async ({ page }) => {
  await onlyThreads(page, PEOPLE.mover, ["Notater", "Andre", "Eldst"], ["Hos den andre"]);
  page.on("dialog", (d) => void d.accept());
  await page.goto(`${SITE}/chat`);
  await expect(activeName(page)).toHaveText("Notater");
  const held = await holdFirst(page, listUrl(PEOPLE.mover, BOT));
  await deleteThread(page, "Notater");
  await held.arrived;
  await pill(page, OTHER_BOT).click();
  await expect(activeName(page)).toHaveText("Hos den andre");
  await held.release();
  await expect(names(page)).toHaveText(["Hos den andre"]);
  await say(page, "sent etter sletting");
  await expect.poll(() => stored("sent etter sletting")).toEqual([{ bot: OTHER_BOT, thread: `${OTHER_BOT}/Hos den andre` }]);
});

test("the list read after a delete leaves a thread picked meanwhile, and one deleted meanwhile", async ({ page }) => {
  await onlyThreads(page, PEOPLE.mover, ["Notater", "Andre", "Eldst"]);
  page.on("dialog", (d) => void d.accept());
  await page.goto(`${SITE}/chat`);
  await expect(activeName(page)).toHaveText("Notater");
  const first = await holdFirst(page, listUrl(PEOPLE.mover, BOT));
  await deleteThread(page, "Notater");
  await first.arrived;
  await page.locator("#threadList .thread-item", { hasText: "Eldst" }).click();
  await first.release();
  await expect(activeName(page)).toHaveText("Eldst");

  const second = await holdFirst(page, listUrl(PEOPLE.mover, BOT));
  await deleteThread(page, "Eldst");
  const stale = await (await second.arrived).fetch();
  await deleteThread(page, "Andre");
  await expect(page.locator("#threadList .thread-item")).toHaveCount(0);
  await second.release((r) => r.fulfill({ response: stale }));
  await expect(page.locator("#threadList .thread-item", { hasText: "Andre" })).toHaveCount(0);
});

test("a late answer to a thread made or deleted for one bot does not touch the bot switched to", async ({ page }) => {
  await onlyThreads(page, PEOPLE.mover, ["Først"], ["Andre"]);
  page.on("dialog", (d) => void d.accept());
  await page.goto(`${SITE}/chat`);
  await expect(activeName(page)).toHaveText("Først");
  const made = await holdFirst(page, "**/chat/threads", "POST");
  await page.locator("#newThreadBtn").click();
  await page.locator("#threadModalName").fill("laget");
  await page.locator("#threadModalSave").click();
  await made.arrived;
  await page.locator("#threadModalClose").click();
  await pill(page, OTHER_BOT).click();
  await expect(activeName(page)).toHaveText("Andre");
  await made.release();
  await expect(names(page)).toHaveText(["Andre"]);

  await pill(page, BOT).click();
  await expect(activeName(page)).toHaveText("laget");
  const deleted = await holdFirst(page, "**/chat/threads/*", "DELETE");
  await deleteThread(page, "laget");
  await deleted.arrived;
  await pill(page, OTHER_BOT).click();
  await expect(activeName(page)).toHaveText("Andre");
  await deleted.release();
  await expect(names(page)).toHaveText(["Andre"]);
  await expect(page.locator("#chatInput")).toBeEnabled();
});

test("while a bot's threads load, the old bot's are not there to pick or send to", async ({ page }) => {
  await onlyThreads(page, PEOPLE.mover, ["Først"], ["Andre"]);
  await page.goto(`${SITE}/chat`);
  await expect(activeName(page)).toHaveText("Først");
  const held = await holdFirst(page, listUrl(PEOPLE.mover, OTHER_BOT));
  await pill(page, OTHER_BOT).click();
  await held.arrived;
  await expect(page.locator("#threadList")).toHaveText("Henter ...");
  await expect(page.locator("#chatInput")).toBeDisabled();
  await held.release();
  await expect(activeName(page)).toHaveText("Andre");
});

test("while a switch is under way, an answer to the old bot is not drawn and no thread can be made", async ({ page }) => {
  await onlyThreads(page, PEOPLE.mover, ["Først"], ["Andre"]);
  await page.goto(`${SITE}/chat`);
  await expect(activeName(page)).toHaveText("Først");
  const post = await holdFirst(page, "**/chat/conversations/*/messages", "POST");
  const held = await holdFirst(page, `**/chat/preferences/*/${OTHER_BOT}`);
  await say(page, "svar underveis");
  await post.arrived;
  await pill(page, OTHER_BOT).click();
  await held.arrived;
  await post.release();
  await expect.poll(async () => (await sql!`SELECT 1 FROM messages WHERE user_id = ${PEOPLE.mover.userId} AND role = 'assistant'`).length).toBe(1);
  await page.waitForTimeout(150);
  await expect(page.locator("#chatMessages .msg-body")).toHaveCount(0);
  await page.locator("#newThreadBtn").click();
  await expect(page.locator("#threadModalBackdrop")).toBeHidden();
  await held.release();
  await expect(activeName(page)).toHaveText("Andre");
});

test("a late refusal of a linked thread says nothing on the bot switched to, and a reload there stays there", async ({ page }) => {
  await onlyThreads(page, PEOPLE.reader, ["Kollegaens"]);
  await onlyThreads(page, PEOPLE.mover, ["Først"], ["Andre", "Eldre"]);
  const theirs = await threadId(PEOPLE.reader.userId, "Kollegaens");
  const held = await holdFirst(page, `**/chat/threads/${theirs}`);
  await page.goto(`${SITE}/chat?bot=${BOT}&thread=${theirs}`);
  await held.arrived;
  await pill(page, OTHER_BOT).click();
  await page.locator("#threadList .thread-item", { hasText: "Eldre" }).click();
  await held.release();
  await expect(names(page)).toHaveText(["Andre", "Eldre"]);
  await expect(activeName(page)).toHaveText("Eldre");
  await expect(page.locator("#chatLinkNotice")).toBeHidden();
  await page.reload();
  await expect(activeName(page)).toHaveText("Andre");
  await expect(page.locator("#chatLinkNotice")).toBeHidden();
});

const STUB_CONNECTOR = "00000000-dddd-4000-8000-000000000001";
/** The page with one connector, remembered for the sidebar: every send stamps first. */
async function withConnector(page: Page): Promise<void> {
  await page.route("**/chat/bots", async (r) => {
    const response = await r.fetch();
    await r.fulfill({ response, json: { ...(await response.json()), connectors: [{ id: STUB_CONNECTOR, name: "Stub", connectorType: "openai-compat" }] } });
  });
  await page.route("**/chat/preferences/**", (r) => r.fulfill({ json: { connectorId: STUB_CONNECTOR } }));
  await page.route("**/chat/threads/*/connector", (r) => r.fulfill({ json: { ok: true } }));
}

for (const during of ["stamp", "pending read"] as const) {
  test(`a waiting research message goes to its own thread when another is opened during the ${during}`, async ({ page }) => {
    await onlyThreads(page, PEOPLE.mover, ["Annen", "Research"]);
    const linked = await threadId(PEOPLE.mover.userId, "Research");
    const text = `Undersøk dette (${during})`;
    if (during === "stamp") await withConnector(page);
    await page.route("**/chat/pending/*", (r) => r.fulfill({ json: { text } }));
    const held = during === "stamp"
      ? await holdFirst(page, "**/chat/threads/*/connector", "PATCH")
      : await holdFirst(page, "**/chat/pending/*");
    await page.goto(`${SITE}/chat?bot=${BOT}&thread=${linked}`);
    await held.arrived;
    await page.locator("#threadList .thread-item", { hasText: "Annen" }).click();
    await expect(activeName(page)).toHaveText("Annen");
    await page.locator("#chatInput").fill("påbegynt");
    await held.release(during === "stamp" ? undefined : (r) => r.fulfill({ json: { text } }));
    await expect.poll(() => stored(text)).toEqual([{ bot: BOT, thread: `${BOT}/Research` }]);
    await expect(page.locator("#chatInput")).toHaveValue("påbegynt");
  });
}

test("a typed message goes to the thread it was written in when another is opened during the stamp", async ({ page }) => {
  await onlyThreads(page, PEOPLE.mover, ["Først", "Annen"]);
  await withConnector(page);
  const held = await holdFirst(page, "**/chat/threads/*/connector", "PATCH");
  await page.goto(`${SITE}/chat`);
  await expect(activeName(page)).toHaveText("Først");
  await say(page, "skrevet i Først");
  await held.arrived;
  await page.locator("#threadList .thread-item", { hasText: "Annen" }).click();
  await held.release();
  await expect.poll(() => stored("skrevet i Først")).toEqual([{ bot: BOT, thread: `${BOT}/Først` }]);
});

test("a waiting research message that could not be sent comes back to the box of its thread, there or when next opened", async ({ page }) => {
  await onlyThreads(page, PEOPLE.mover, ["Annen", "Research"]);
  const linked = await threadId(PEOPLE.mover.userId, "Research");
  await page.route("**/chat/pending/*", (r) => r.fulfill({ json: { text: "Undersøk dette" } }));
  await page.route("**/chat/conversations/*/messages", (r) => (r.request().method() === "POST" ? r.abort() : r.fallback()));
  const input = page.locator("#chatInput");
  await page.goto(`${SITE}/chat?bot=${BOT}&thread=${linked}`);
  await expect(input).toHaveValue("Undersøk dette");

  const held = await holdFirst(page, "**/chat/pending/*");
  await page.reload();
  await held.arrived;
  await page.locator("#threadList .thread-item", { hasText: "Annen" }).click();
  await held.release((r) => r.fulfill({ json: { text: "Undersøk dette" } }));
  await expect(input).toHaveValue("");
  await page.locator("#threadList .thread-item", { hasText: "Research" }).click();
  await expect(input).toHaveValue("Undersøk dette");
});

for (const [how, fail] of [
  ["a 500", (r: Route) => r.fulfill({ status: 500, json: { error: "x" } })],
  ["a lost connection", (r: Route) => r.abort()],
] as const) {
  test(`the thread list fails with ${how}: what is known stays, and nothing known says so and can be tried again`, async ({ page }) => {
    await onlyThreads(page, PEOPLE.mover, ["Notater", "Andre", "Eldst"]);
    page.on("dialog", (d) => void d.accept());
    const input = page.locator("#chatInput");
    const pane = page.locator("#threadList");
    const notice = page.locator("#chatLinkNotice");
    let failing = true;
    await page.route(listUrl(PEOPLE.mover, BOT), (r) => (failing ? fail(r) : r.fallback()));

    await page.goto(`${SITE}/chat`);
    await expect(pane).toContainText("Fikk ikke hentet samtalene.");
    await expect(input).toBeDisabled();
    await pane.getByRole("button", { name: "Prøv igjen" }).click();
    await expect(pane).toContainText("Fikk ikke hentet samtalene.");
    failing = false;
    await pane.getByRole("button", { name: "Prøv igjen" }).click();
    await expect(activeName(page)).toHaveText("Notater");
    await expect(notice).toBeHidden();

    failing = true;
    await deleteThread(page, "Notater");
    await expect(activeName(page)).toHaveText("Andre");
    await expect(names(page)).toHaveText(["Andre", "Eldst"]);
    await expect(input).toBeEnabled();
    await expect(notice).toHaveText(LIST_FAILED);

    // A thread just made is known too.
    await page.locator("#newThreadBtn").click();
    await page.locator("#threadModalName").fill("nylaget");
    await page.locator("#threadModalSave").click();
    await expect(activeName(page)).toHaveText("nylaget");
    await expect(names(page)).toHaveText(["nylaget", "Andre", "Eldst"]);

    for (const name of ["nylaget", "Andre", "Eldst"]) {
      await expect(activeName(page)).toHaveText(name);
      await deleteThread(page, name);
    }
    await expect(pane).toContainText("Fikk ikke hentet samtalene.");
    await expect(notice).toBeHidden();
    failing = false;
    await pane.getByRole("button", { name: "Prøv igjen" }).click();
    await expect(input).toBeEnabled();
  });
}

test("a link whose list fails still opens its thread when the look-up answers; when neither does, a retry opens it and sends its waiting message", async ({ page }) => {
  await onlyThreads(page, PEOPLE.mover, ["Nyest", "Lenket"]);
  const linked = await threadId(PEOPLE.mover.userId, "Lenket");
  let listFails = true;
  let lookUpFails = false;
  const no = (r: Route) => r.fulfill({ status: 500, json: { error: "x" } });
  await page.route(listUrl(PEOPLE.mover, BOT), (r) => (listFails ? no(r) : r.fallback()));
  await page.route(`**/chat/threads/${linked}`, (r) => (lookUpFails ? no(r) : r.fallback()));
  await page.goto(`${SITE}/chat?bot=${BOT}&thread=${linked}`);
  await expect(activeName(page)).toHaveText("Lenket");
  await expect(page.locator("#chatHeader .chat-title")).toContainText("Lenket");
  await expect(page.locator("#chatLinkNotice")).toHaveText(LIST_FAILED);

  lookUpFails = true;
  await page.route("**/chat/pending/*", (r) => r.fulfill({ json: { text: "ventet på nytt forsøk" } }));
  await page.reload();
  await expect(page.locator("#threadList")).toContainText("Fikk ikke hentet samtalene.");
  await expect(page.locator("#chatInput")).toBeDisabled();
  listFails = false;
  await page.getByRole("button", { name: "Prøv igjen" }).click();
  await expect(activeName(page)).toHaveText("Lenket");
  await expect.poll(() => stored("ventet på nytt forsøk")).toEqual([{ bot: BOT, thread: `${BOT}/Lenket` }]);
});

test("a conversation that cannot be opened is said, not a box that sends nothing", async ({ page }) => {
  await onlyThreads(page, PEOPLE.mover, ["Notater"]);
  let failing = true;
  // No snapshot: it may carry the conversation.
  await page.routeWebSocket(/\/chat\/ws$/, () => {});
  await page.route("**/chat/conversations", (r) => (failing && r.request().method() === "POST" ? r.abort() : r.fallback()));
  await page.goto(`${SITE}/chat`);
  await expect(page.locator("#threadList")).toContainText("Fikk ikke hentet samtalene.");
  await expect(page.locator("#chatInput")).toBeDisabled();
  failing = false;
  await page.getByRole("button", { name: "Prøv igjen" }).click();
  await expect(activeName(page)).toHaveText("Notater");
  await say(page, "etter nytt forsøk");
  await expect.poll(() => stored("etter nytt forsøk")).toEqual([{ bot: BOT, thread: `${BOT}/Notater` }]);
});

test("a look-up that fails with something else than a 404 opens the linked thread as it is, with no notice", async ({ page }) => {
  await onlyThreads(page, PEOPLE.mover, ["main", "slack:C1:2"]);
  const linked = await threadId(PEOPLE.mover.userId, "slack:C1:2");
  const reads = threadReads(page);
  const fails = [(r: Route) => r.fulfill({ status: 500, json: { error: "x" } }), (r: Route) => r.abort()];
  for (const fail of fails) {
    reads.length = 0;
    await page.route(`**/chat/threads/${linked}`, fail);
    await page.goto(`${SITE}/chat?bot=${BOT}&thread=${linked}`);
    await expect.poll(() => reads).toEqual([linked]);
    await expect(page.locator("#chatLinkNotice")).toBeHidden();
    expect(page.url()).toContain(linked);
  }
});

test("a dead link's line and address go with it: no thread left, another bot, a reload", async ({ page }) => {
  await onlyThreads(page, PEOPLE.mover, ["Eneste"]);
  await authOff(page, PEOPLE.mover);
  signedIn = PEOPLE.admin; // the server adds «main» to a signed-in user's own empty list
  page.on("dialog", (d) => void d.accept());
  const notice = page.locator("#chatLinkNotice");
  const dead = `${SITE}/chat?bot=${BOT}&thread=00000000-cccc-4000-8000-000000000000&user=${PEOPLE.mover.userId}`;
  await page.goto(dead);
  await expect(notice).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  await pill(page, OTHER_BOT).click();
  await expect(page.locator("#threadList")).toHaveText("Ingen samtaler");
  await expect(notice).toBeHidden();
  // The reload keeps the bot picked since.
  await page.reload();
  await expect(pill(page, OTHER_BOT)).toHaveClass(/active/);
  await expect(page.locator("#threadList")).toHaveText("Ingen samtaler");

  await page.goto(dead);
  await expect(notice).toBeVisible();
  await deleteThread(page, "Eneste");
  await expect(page.locator("#threadList")).toHaveText("Ingen samtaler");
  await expect(notice).toBeHidden();
});

test("a link that names the wrong bot opens the thread under its own; a thread of a bot that is not here falls back", async ({ page }) => {
  await onlyThreads(page, PEOPLE.mover, ["Først"], ["Nyere", "Lenket"]);
  const linked = await threadId(PEOPLE.mover.userId, "Lenket");
  await page.goto(`${SITE}/chat?bot=${BOT}&thread=${linked}`);
  await expect(activeName(page)).toHaveText("Lenket");
  await expect(pill(page, OTHER_BOT)).toHaveClass(/active/);
  await expect(page.locator("#chatLinkNotice")).toBeHidden();
  await say(page, "under riktig bot");
  await expect.poll(() => stored("under riktig bot")).toEqual([{ bot: OTHER_BOT, thread: `${OTHER_BOT}/Lenket` }]);

  await sql!`INSERT INTO threads (user_id, bot_name, name, is_active) VALUES (${PEOPLE.mover.userId}, 'e2e-velkomst-borte', 'Borte', false)`;
  await page.goto(`${SITE}/chat?bot=${BOT}&thread=${await threadId(PEOPLE.mover.userId, "Borte")}`);
  await expect(activeName(page)).toHaveText("Først");
  await expect(page.locator("#chatLinkNotice")).toHaveText("Samtalen i lenken hører til en bot som ikke er her. Dette er en av dine egne.");
  expect(new URL(page.url()).search).toBe("");
});

test("auth off: a link that names the wrong bot opens the thread as its own user", async ({ page }) => {
  await onlyThreads(page, PEOPLE.reader, [], ["Leserens"]);
  await onlyThreads(page, PEOPLE.mover, ["Først"], ["Andre"]);
  await authOff(page, PEOPLE.mover, PEOPLE.reader);
  signedIn = PEOPLE.admin; // auth off refuses nobody's rows
  const linked = await threadId(PEOPLE.reader.userId, "Leserens");
  await page.goto(`${SITE}/chat?bot=${BOT}&thread=${linked}&user=${PEOPLE.mover.userId}`);
  await expect(activeName(page)).toHaveText("Leserens");
  await expect(page.locator("#userSelector")).toHaveValue(PEOPLE.reader.userId);
});

test("auth off: a user's late thread list does not touch the user picked since", async ({ page }) => {
  await onlyThreads(page, PEOPLE.reader, ["Leserens"]);
  await onlyThreads(page, PEOPLE.mover, ["Flytterens"]);
  await authOff(page, PEOPLE.mover, PEOPLE.reader);
  signedIn = PEOPLE.admin; // auth off refuses nobody's rows
  const held = await holdFirst(page, listUrl(PEOPLE.mover, BOT));
  await page.goto(`${SITE}/chat`);
  await held.arrived;
  await page.locator("#userSelector").selectOption(PEOPLE.reader.userId);
  await expect(activeName(page)).toHaveText("Leserens");
  await held.release();
  await expect(names(page)).toHaveText(["Leserens"]);
});

/** Every line of text in `sel`, with its top relative to the first one. */
const textLines = (page: Page, sel: string) =>
  page.locator(sel).evaluate((root) => {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const out: { text: string; top: number; color: string; size: string }[] = [];
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const src = n.textContent ?? "";
      for (const m of src.matchAll(/[^\n]+/g)) {
        if (!m[0].trim()) continue;
        const range = document.createRange();
        range.setStart(n, m.index);
        range.setEnd(n, m.index + m[0].length);
        const cs = getComputedStyle(n.parentElement!);
        out.push({ text: m[0], top: range.getBoundingClientRect().top, color: cs.color, size: cs.fontSize });
      }
    }
    const first = out[0]!.top;
    return out.map((l) => ({ ...l, top: Math.round(l.top - first) }));
  });

test("the welcome is laid out as the same text in an answer, its paragraphs apart", async ({ page }) => {
  // Plain dark: the one theme where an answer's text colour is not the page's own.
  await page.addInitScript((k) => localStorage.setItem(k, "dark"), THEME_KEY);
  await onlyThreads(page, PEOPLE.reader, ["main"]);
  await page.goto(`${SITE}/chat`);
  await expect(page.locator(".chat-welcome")).toBeVisible();
  const welcome = await textLines(page, ".chat-welcome");
  const top = (start: string) => welcome.find((l) => l.text.startsWith(start))!.top;
  expect(top("Sjekk kilden") - top("Skriv om saken")).toBeGreaterThan(30);
  const width = await page.locator(".chat-welcome").evaluate((el) => {
    const cs = getComputedStyle(el);
    return el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  });

  await page.locator("#chatInput").fill(ASK_WELCOME);
  await page.locator("#chatInput").press("Enter");
  const answer = page.locator(".msg-bot .msg-body");
  await expect(answer).toContainText("Si fra i kanalen", { timeout: 20_000 });
  await answer.evaluate((el, w) => (el.style.width = `${w}px`), width);
  expect(welcome).toEqual(await textLines(page, ".msg-bot .msg-body"));
});

test("a welcome taller than the pane opens at its top; messages still open at the bottom", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 360 });
  await onlyThreads(page, PEOPLE.scroller, ["main"]);
  const pane = page.locator("#chatMessages");
  const scroll = () => pane.evaluate((el) => ({ top: Math.round(el.scrollTop), end: el.scrollHeight - el.clientHeight }));
  await page.goto(`${SITE}/chat`);
  await expect(page.locator(".chat-welcome")).toBeVisible();
  expect((await scroll()).end).toBeGreaterThan(50);
  expect((await scroll()).top).toBe(0);

  await page.locator("#chatInput").fill(ASK_WELCOME);
  await page.locator("#chatInput").press("Enter");
  await expect(page.locator(".msg-bot .msg-body")).toContainText("Si fra i kanalen", { timeout: 20_000 });
  await sql!`INSERT INTO threads (user_id, bot_name, name, is_active, created_at)
    VALUES (${PEOPLE.scroller.userId}, ${BOT}, 'Tom', false, now() - interval '1 hour')`;
  await page.reload();
  await expect(page.locator(".msg-bot .msg-body")).toContainText("Si fra i kanalen");
  await expect.poll(async () => { const s = await scroll(); return s.end - s.top; }).toBeLessThanOrEqual(1);
  expect((await scroll()).top).toBeGreaterThan(50);

  // From a thread scrolled to its end into an empty one.
  await page.locator("#threadList .thread-item", { hasText: "Tom" }).click();
  await expect(page.locator(".chat-welcome")).toBeVisible();
  expect((await scroll()).top).toBe(0);
});

test("the header carries Wiki, Chat and Quiz and nothing of the operator's; Quiz opens the wiki that has one", async ({ page }) => {
  await page.goto(`${SITE}/wiki`);
  await expect(siteNav(page).getByRole("link")).toHaveText(["Wiki", "Chat", "Quiz"]);
  await siteNav(page).getByRole("link", { name: "Quiz" }).click();
  await expect(page).toHaveURL(new RegExp(`wiki=${QUIZ_WIKI}&quiz=1`));
  await expect(page.locator("#wikiQuizPage")).toBeVisible();
  const active = siteNav(page).locator("a.active");
  await expect(active).toHaveText(["Quiz"]);
  // The reader changes view without a page load: out of the quiz, and back in.
  await page.locator("#wikiFocusExit").click();
  await page.locator(`#wikiList [data-relpath="${QUIZ_FIXTURE_PAGE_REL}"]`).first().click();
  await expect(page.locator("#articleWrap")).toContainText("short-stay fee");
  await expect(active).toHaveText(["Wiki"]);
  await page.goBack();
  await expect(page.locator("#wikiQuizPage")).toBeVisible();
  await expect(active).toHaveText(["Quiz"]);
  await expect(siteNav(page).locator('[aria-current="page"]')).toHaveText(["Quiz"]);
  await page.goto(`${SITE}/chat`);
  await expect(siteNav(page).getByRole("link")).toHaveText(["Wiki", "Chat", "Quiz"]);
  await expect(active).toHaveText(["Chat"]);
});

test("the hidden state the old default stored does not hide the links; ⇧M still does, and is remembered", async ({ page }) => {
  await page.goto(`${SITE}/wiki`);
  await page.evaluate((k) => localStorage.setItem(k, "1"), HEADER_HIDDEN_KEY);
  await page.reload();
  await expect(siteNav(page)).toBeVisible();
  await page.keyboard.press("Shift+M");
  await expect(page.locator("body > header")).toBeHidden();
  await page.reload();
  await expect(page.locator("body > header")).toBeHidden();
  await page.keyboard.press("Shift+M");
  await expect(siteNav(page)).toBeVisible();
});

test("an admin sees the operator's links and no personal-data line", async ({ page }) => {
  signedIn = PEOPLE.admin;
  await page.goto(`${SITE}/chat`);
  await expect(page.locator("#chatInput")).toBeEnabled();
  await page.locator("header .nav-more > summary").click();
  await expect(siteNav(page).getByRole("link", { name: /^Traces/ })).toBeVisible();
  await expect(page.getByText(PRIVACY)).toHaveCount(0);
});
