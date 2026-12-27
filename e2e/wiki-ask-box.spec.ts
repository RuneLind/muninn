/**
 * From `/` to an answer through the box on a wiki's first page, as a teammate
 * sees it: `MUNINN_PROFILE=nais`, a local login with role `user`, read-only wikis.
 *
 * What a unit test cannot see: the landing on the named wiki in a browser that
 * read another one last, the box on the real page over tab switches, and the
 * question that is sent from there and answered in the chat that opens. The last
 * test starts a second server, where nobody logs in.
 *
 * The wikis are invented. The model is an in-process stub.
 */
import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { THEME_KEY } from "../src/dashboard/views/components/theme.ts";
import { LIBRARY_FOLDERS, LIBRARY_PAGES } from "../src/test/start-wiki.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
import { paintedContrast } from "./contrast.ts";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";

const PORT = e2ePort("wiki-ask-box");
const MODEL_PORT = e2ePort("wiki-ask-box/fake");
const OFF_PORT = e2ePort("wiki-ask-box/off");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const USER = "e2e-ask-box-reader";
/** On the server where nobody logs in: the bot's stored default, and the one the browser is set to. */
const PICKABLE = { standard: "e2e-ask-box-anna", mine: "e2e-ask-box-bo" };
const BOT = "e2e-biblioteket";
/** It comes in two parts, so the chat opens in the middle of it. */
const ANSWER = ["Svar fra ", "testmodellen."] as const;
/** While set, the answer stops after its first part until the test calls `goOn`. */
let holdAnswer = false;
let firstPartOut = false;
let goOn = () => {};
const EXAMPLES = ["Hvor lenge kan jeg låne en bok?", "Hva koster det å levere for sent?", "Hvor lenge ligger en reservert bok på hyllen?"];

let base = "";
const servers: ChildProcess[] = [];
let model: Server | undefined;
let sql: postgres.Sql | undefined;

const clearRows = async () => {
  for (const table of ["messages", "threads"]) await sql!`DELETE FROM ${sql!(table)} WHERE user_id IN ${sql!([USER, ...Object.values(PICKABLE)])}`;
};

async function serve(port: number, auth: Record<string, string>): Promise<void> {
  const roots = ["havna", "biblioteket"].map((w) => path.join(base, w));
  const server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      // The extractions after a turn run `claude`: a stand-in, so no model is asked.
      PATH: `${path.join(base, "bin")}:${process.env.PATH}`,
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(port),
      DASHBOARD_HOST: "127.0.0.1",
      KNOWLEDGE_API_URL: "http://127.0.0.1:1",
      SCHEDULER_ENABLED: "false",
      MUNINN_PROFILE: "nais",
      WIKI_EXTRA: `havna=${roots[0]},biblioteket=${roots[1]}`,
      WIKI_READONLY_ROOTS: roots.join(","),
      MUNINN_BOTS_DIR: path.join(base, "bots"),
      ...auth,
    },
    stdio: "ignore",
  });
  servers.push(server);
  await waitForOwnServer(server, `http://127.0.0.1:${port}/api/live`, 40_000);
}

test.beforeAll(async ({}, info) => {
  info.setTimeout(90_000);
  for (const p of [PORT, MODEL_PORT, OFF_PORT]) await assertPortFree(p);
  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  await clearRows();
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-ask-box-"));
  const put = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(base, rel)), { recursive: true });
    await writeFile(path.join(base, rel), text, "utf8");
  };
  await put("bin/claude", "#!/bin/sh\nexit 1\n");
  await chmod(path.join(base, "bin/claude"), 0o755);
  await put("havna/index.md", "# Havna\n\nEn annen wiki.\n");
  await put("biblioteket/.wiki-reader.json", JSON.stringify({ language: "no" }));
  for (const [rel, text] of Object.entries(LIBRARY_PAGES)) await put(`biblioteket/${rel}`, text);
  // Discovery order is the file system's: the bot with the block must be found whichever comes first.
  await put("bots/e2e-annen-bot/CLAUDE.md", "# throwaway e2e bot\n");
  await put(`bots/${BOT}/CLAUDE.md`, "# throwaway e2e bot\n");
  await put(`bots/${BOT}/welcome.md`, "## Hei!\n\nJeg svarer på spørsmål om **biblioteket**.\n");
  for (const bot of ["e2e-annen-bot", BOT]) {
    await put(`bots/${bot}/config.json`, JSON.stringify({
      connector: "openai-compat", model: "stub", baseUrl: `http://127.0.0.1:${MODEL_PORT}/v1`,
      ...(bot === BOT ? { startPage: { wiki: "biblioteket", folders: LIBRARY_FOLDERS, heading: "Hva lurer du på om biblioteket?", note: "Ikke skriv navn eller fødselsnummer.", examples: EXAMPLES } } : {}),
    }));
  }
  model = createServer((req, res) => {
    req.resume().on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const say = (content: string) => res.write(`data: ${JSON.stringify({ model: "stub", choices: [{ delta: { content } }] })}\n\n`);
      say(ANSWER[0]);
      const rest = () => void (say(ANSWER[1]), res.end("data: [DONE]\n\n"));
      if (holdAnswer) goOn = rest;
      else setTimeout(rest, 1200);
      firstPartOut = true;
    });
  });
  await new Promise<void>((r) => model!.listen(MODEL_PORT, "127.0.0.1", () => r()));
  await serve(PORT, {
    MUNINN_AUTH: "local",
    MUNINN_LOCAL_TOKEN: "e2e-ask-box-secret-not-real",
    MUNINN_LOCAL_USER: USER,
    MUNINN_LOCAL_NAME: "Test Leser",
    MUNINN_LOCAL_ROLE: "user",
    MUNINN_ADMIN_IDENTS: "A123456",
    MUNINN_ALLOWED_ORIGINS: BASE,
  });
});

test.afterAll(async () => {
  for (const server of servers) server.kill("SIGTERM");
  model?.closeAllConnections();
  model?.close();
  if (sql) {
    await clearRows();
    await sql`DELETE FROM bot_default_user WHERE bot_name = ${BOT}`;
    await sql`DELETE FROM users WHERE id IN ${sql(Object.values(PICKABLE))}`;
  }
  await sql?.end();
  if (base) await rm(base, { recursive: true, force: true });
});

const box = (page: Page) => page.locator("#wikiStartBox");
const field = (page: Page) => page.getByLabel("Hva lurer du på om biblioteket?");
const asked = async (q: string) => (await sql!`SELECT thread_id FROM messages WHERE user_id = ${USER} AND role = 'user' AND content = ${q}`).map((r) => r.thread_id as string);

/** The chat has opened on the question's own conversation, and its answer has come. */
const answered = async (page: Page, question: string) => {
  await expect(page).toHaveURL(new RegExp(`/chat\\?bot=${BOT}&thread=[0-9a-f-]{36}$`));
  await expect(page.locator(".msg-user .msg-body")).toHaveText(question);
  await expect(page.locator(".msg-bot .msg-body")).toHaveText(ANSWER.join(""), { timeout: 20_000 });
};

test("a teammate whose browser read another wiki: from / to pages, to the bot, and a reload sends nothing", async ({ page }) => {
  const question = "Hvem kjører zeppelineren til øya?";
  await page.goto(`${BASE}/wiki?wiki=havna`);
  await expect(page.locator("#wikiList")).toContainText("index");
  await expect(box(page)).toHaveCount(0);

  await page.goto(`${BASE}/`);
  await expect(page).toHaveURL(`${BASE}/wiki?wiki=biblioteket`);
  await field(page).fill("late fee");
  const first = box(page).locator(".wiki-ask-hit").first();
  await expect(first).toContainText("Late fee");
  await expect(first.locator("mark").first()).toBeVisible();

  await field(page).fill(question);
  await box(page).getByRole("button", { name: "Spør boten" }).click();
  await answered(page, question);
  await expect(page.locator("#threadList .thread-item.active .thread-item-name")).toHaveText(/^\d\d\.\d\d, \d{1,2}\. [a-z]{3} · fra wikien [a-z]{5}$/);
  expect(await page.evaluate(() => location.href + JSON.stringify([{ ...sessionStorage }, { ...localStorage }]))).not.toContain("eppelin");

  await page.reload();
  await answered(page, question);
  await page.waitForTimeout(500);
  expect(await asked(question)).toHaveLength(1);
  const rows = JSON.stringify(await sql!`SELECT name, description FROM threads WHERE user_id = ${USER}`).toLowerCase();
  for (const word of ["kjører", "zeppelineren", "øya"]) expect(rows).not.toContain(word);
});

test("the box keeps its text, its pages and the focus over tab switches; a page opened from it is the reader's own", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=biblioteket`);
  await field(page).fill("reserved book shelf");
  const hit = box(page).locator(".wiki-ask-hit").first();
  await expect(hit).toContainText("Reservation");
  await page.locator('.wiki-tab[data-tab="timeline"]').click();
  await expect(page.locator('.wiki-tab[data-tab="timeline"]')).toHaveClass(/active/);
  await expect(field(page)).toHaveValue("reserved book shelf");
  await expect(hit).toContainText("Reservation");
  // Drawn again while somebody types: the click is made without moving the focus.
  await field(page).focus();
  await page.evaluate(() => (document.querySelector('.wiki-tab[data-tab="hubs"]') as HTMLElement).click());
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(" please");
  await expect(field(page)).toHaveValue("reserved book shelf please");

  await hit.click();
  await expect(page).toHaveURL(/relPath=concepts%2FReservation\.md/);
  await expect(page.locator("#articleWrap")).toContainText("Pick-up shelf");
  await page.goBack();
  await expect(field(page)).toHaveValue("reserved book shelf please");
});

test("a number of six digits never leaves the browser, by typing or by the button", async ({ page }) => {
  const sent: string[] = [];
  page.on("request", (r) => void (r.method() === "POST" && sent.push(r.url())));
  await page.goto(`${BASE}/wiki?wiki=biblioteket`);
  await field(page).fill("kort 000000 12345");
  await expect(box(page).getByRole("status")).toContainText("kan være et fødselsnummer");
  await field(page).press("Enter");
  await page.waitForTimeout(400);
  expect([sent, new URL(page.url()).pathname]).toEqual([[], "/wiki"]);
});

test("a long pasted text stays whole in the box, and is sent when it is short enough", async ({ page }) => {
  const question = "Hvem maler zeppelineren?";
  const long = `${"ord ".repeat(80)}${question}`;
  await page.goto(`${BASE}/wiki?wiki=biblioteket`);
  await field(page).focus();
  // Put in as a paste is: `fill` sets the value past the field's own limits.
  await page.keyboard.insertText(long);
  await expect(field(page)).toHaveValue(long);
  await expect(box(page).getByRole("status")).toContainText(`${long.length} tegn`);
  await field(page).press("Enter");
  await page.waitForTimeout(400);
  expect(new URL(page.url()).pathname).toBe("/wiki");
  await field(page).fill(question);
  await expect(box(page).locator(".wiki-ask-notice")).toBeHidden();
  await field(page).press("Enter");
  await expect(page.locator(".msg-user .msg-body")).toHaveText(question);
});

/** What the box says in each state, by a word of it in each language. */
const LINES: [name: string, says: RegExp, q: string, answer?: { status: number; json: unknown }][] = [
  ["nothing", /passer|fits/, "the", { status: 200, json: { state: "ready", pages: [] } }],
  ["logged-out", /logget ut|logged out/, "late fee", { status: 401, json: {} }],
  ["number", /fødselsnummer|identity number/, "Gjelder fristen 01.12.2026?"],
  ["long", /grensen|limit/, "ord ".repeat(100)],
];

for (const [lang, width] of [["no", 1440], ["no", 390], ["en", 1440], ["en", 390]] as const) {
  test(`what the box says, ${lang}, ${width} px: a short line, inside the box`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    // The page itself says the wiki's language, and that stands until a reload.
    await page.route("**/wiki?wiki=biblioteket", async (r) => {
      const response = await r.fetch();
      await r.fulfill({ response, body: (await response.text()).replace('__WIKI_LANGUAGE__ = "no"', `__WIKI_LANGUAGE__ = "${lang}"`) });
    });
    await page.goto(`${BASE}/wiki?wiki=biblioteket`);
    await expect(box(page).getByRole("button", { name: lang === "no" ? "Spør boten" : "Ask the bot" })).toBeVisible();
    for (const [name, says, q, answer] of LINES) {
      await page.unroute("**/api/wiki/start-search");
      await page.route("**/api/wiki/start-search", (r) => (answer ? r.fulfill(answer) : r.abort()));
      await field(page).fill(q);
      const line = box(page).locator(".wiki-ask-notice:not(:empty), .wiki-ask-none");
      await expect(line).toHaveText(says);
      // Two lines where it was written; other fonts may need a third.
      expect(await line.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].map((b) => b.top)).size; })).toBeLessThanOrEqual(3);
      if (process.env.E2E_SHOTS) await page.screenshot({ path: path.join(process.env.E2E_SHOTS, `${name}-${lang}-${width}.png`) });
      expect(await box(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    }
  });
}

const askBot = async (page: Page, question: string) => {
  await page.goto(`${BASE}/wiki?wiki=biblioteket`);
  await field(page).fill(question);
  await field(page).press("Enter");
};

test("the chat that opens in the middle of the answer shows it from its first word; a reload does too", async ({ page }) => {
  const question = "Hvem tegner zeppelineren?";
  holdAnswer = true;
  firstPartOut = false;
  try {
    await page.route("**/chat/questions", async (r) => {
      const response = await r.fetch();
      await expect.poll(() => firstPartOut).toBe(true);
      await page.waitForTimeout(500);
      await r.fulfill({ response });
    });
    await askBot(page, question);
    const written = page.locator(".msg-streaming");
    await expect(page.locator(".msg-user .msg-body")).toHaveText(question);
    await expect(written).toHaveText(ANSWER[0].trim());
    await page.reload();
    await expect(page.locator(".msg-user .msg-body")).toHaveText(question);
    await expect(written).toHaveText(ANSWER[0].trim());
    if (process.env.E2E_SHOTS) await page.screenshot({ path: path.join(process.env.E2E_SHOTS, "middle.png") });
  } finally {
    holdAnswer = false;
    goOn();
  }
  await answered(page, question);
  await expect(page.locator(".msg-streaming")).toHaveCount(0);
});

for (const width of [1440, 390]) {
  test(`the line that says how it goes is on the page before it has a text, and takes no room, ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${BASE}/wiki?wiki=biblioteket`);
    const line = box(page).locator(".wiki-ask-notice");
    await expect(line).toHaveText("");
    // By its role: a reader of the screen has it too.
    await expect(box(page).getByRole("status")).toHaveCount(1);
    expect(await line.evaluate((el) => [getComputedStyle(el).display !== "none", el.getClientRects().length])).toEqual([true, 1]);
    // Every place on the page as it is with the line taken out, with and without the note and the examples.
    const places = () => page.evaluate(() => [...document.querySelectorAll("#articleWrap *")].filter((el) => !el.matches(".wiki-ask-notice")).map((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
    const [note, examples] = [box(page).locator(".wiki-ask-note"), box(page).locator(".wiki-ask-examples")];
    for (const [withNote, withExamples] of [[true, true], [true, false], [false, true], [false, false]]) {
      await note.evaluate((el, on) => { el.style.display = on ? "" : "none"; }, withNote);
      await examples.evaluate((el, on) => { el.style.display = on ? "" : "none"; }, withExamples);
      const seen = await places();
      await line.evaluate((el) => { el.style.display = "none"; });
      expect(seen).toEqual(await places());
      await line.evaluate((el) => { el.style.display = ""; });
    }
  });
}

test("a slow server: the box waits, closed, and the chat opens on the question; Back, and a second one", async ({ page }) => {
  const questions = ["Hvor <b>sover</b> zeppelineren?", "Hvem vasker zeppelineren?"];
  await page.route("**/chat/questions", async (r) => {
    await new Promise((done) => setTimeout(done, 2500));
    await r.continue();
  });
  await askBot(page, questions[0]!);
  await expect(box(page).getByRole("status")).toHaveText("Spørsmålet sendes til boten.");
  await expect(field(page)).toBeDisabled();
  await expect(field(page)).toHaveValue(questions[0]!);
  await expect(box(page).getByRole("button", { name: "Spør boten" })).toBeDisabled();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: path.join(process.env.E2E_SHOTS, "sending.png") });
  await answered(page, questions[0]!);
  await page.goBack();
  await field(page).fill(questions[1]!);
  await field(page).press("Enter");
  await answered(page, questions[1]!);
  const threads = await Promise.all(questions.map(asked));
  expect([threads.map((t) => t.length), new Set(threads.flat()).size]).toEqual([[1, 1], 2]);
});

test("two questions a minute apart: what shows of their names in the list differs at 1280 px", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await clearRows();
  for (const minute of [0, 1]) {
    await askBot(page, `Hvem eier zeppelin nummer ${minute}?`);
    await answered(page, `Hvem eier zeppelin nummer ${minute}?`);
    // The server names it by its own clock: the first is made a minute older by hand.
    if (minute === 0) await sql!`UPDATE threads SET name = regexp_replace(name, '^(..)...', ${"\\1." + String((new Date().getMinutes() + 59) % 60).padStart(2, "0")}) WHERE user_id = ${USER}`;
  }
  const names = page.locator("#threadList .thread-item-name", { hasText: "fra wikien" });
  await expect(names).toHaveCount(2);
  // The letters that end before the row's own three dots.
  const seen = await names.evaluateAll((els) => els.map((el) => {
    const text = el.firstChild!, r = document.createRange(), dots = el.scrollWidth > el.clientWidth ? 10 : 0;
    let n = text.textContent!.length;
    for (r.setStart(text, 0); n > 0; n--) { r.setEnd(text, n); if (r.getBoundingClientRect().width <= el.clientWidth - dots) break; }
    return text.textContent!.slice(0, n);
  }));
  if (process.env.E2E_SHOTS) await page.screenshot({ path: path.join(process.env.E2E_SHOTS, "names.png") });
  expect(new Set(seen).size, seen.join(" | ")).toBe(2);
  await expect(names.first()).toHaveAttribute("title", /^\d\d\.\d\d, \d{1,2}\. [a-z]{3} · fra wikien [a-z]{5}$/);
});

test("a question that was not sent, or perhaps not, stands in the box with a line that says so", async ({ page }) => {
  const question = "Hvor lander <b>zeppelineren</b>?";
  await page.setViewportSize({ width: 390, height: 900 });
  let answer: "no" | "none" | "real" = "no";
  await page.route("**/chat/questions", (r) => (answer === "no" ? r.fulfill({ status: 503, json: { code: "not_sent" } }) : answer === "none" ? r.abort() : r.continue()));
  await askBot(page, question);
  const line = box(page).getByRole("status");
  const kept = async (name: string) => {
    await expect(field(page)).toHaveValue(question);
    await expect(field(page)).toBeFocused();
    expect(await box(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: path.join(process.env.E2E_SHOTS, `${name}.png`) });
  };
  await expect(line).toHaveText("Spørsmålet ble ikke sendt. Prøv igjen.");
  await kept("not-sent");
  answer = "none";
  await box(page).getByRole("button", { name: "Spør boten" }).click();
  await expect(line).toContainText("Det er ikke sikkert at spørsmålet ble sendt.");
  await expect(line.getByRole("link", { name: "Åpne chatten" })).toHaveAttribute("href", `/chat?bot=${BOT}`);
  await kept("unsure");
  expect(await asked(question)).toEqual([]);
  answer = "real";
  await field(page).press("Enter");
  await answered(page, question);
  expect(await asked(question)).toHaveLength(1);
});

test("the way to the chat is stopped: the box is open and empty, says the question is sent, and has the way there", async ({ page }) => {
  const question = "Hvem stopper zeppelineren?";
  let posts = 0;
  page.on("request", (r) => void (r.url().endsWith("/chat/questions") && posts++));
  let asked4chat = false;
  await page.route("**/chat?*", () => void (asked4chat = true)); // never answered, so the page stands
  await askBot(page, question);
  await expect.poll(() => asked4chat).toBe(true);
  // As the browser's own Stop.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Page.stopLoading");
  const line = box(page).getByRole("status");
  await expect(line).toHaveText("Spørsmålet er sendt. Åpne chatten");
  await expect(field(page)).toHaveValue("");
  await expect(field(page)).toBeFocused();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: path.join(process.env.E2E_SHOTS, "stopped.png") });
  await page.keyboard.press("Escape");
  await expect(line).toHaveText("Spørsmålet er sendt. Åpne chatten");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  expect(posts).toBe(1);
  await page.unroute("**/chat?*");
  await line.getByRole("link", { name: "Åpne chatten" }).click();
  await answered(page, question);
  expect(await asked(question)).toHaveLength(1);
});

/** Holds the question's answer until `come`, and notes each start of the chat. */
const held = async (page: Page) => {
  const it = { come: () => {}, chats: 0 };
  const waits = new Promise<void>((done) => (it.come = done));
  await page.route("**/chat/questions", async (r) => {
    const response = await r.fetch();
    await waits;
    await r.fulfill({ response }).catch(() => {}); // the page can be gone
  });
  page.on("request", (r) => void (r.isNavigationRequest() && r.url().includes("/chat?") && it.chats++));
  return it;
};

const AWAY: [name: string, press: (page: Page) => Promise<unknown>][] = [
  ["the list of wikis", (page) => page.locator("#wikiSelect").selectOption("havna")],
  // The header's links are such links. Not awaited: a click waits for its page.
  ["a link", (page) => page.evaluate(() => { const a = document.body.appendChild(document.createElement("a")); a.href = "/wiki?wiki=havna"; a.click(); })],
];
for (const [name, press] of AWAY) {
  test(`${name} pressed while the question is sent: that page opens, not the chat`, async ({ page }) => {
    const question = `Hvem forlater zeppelineren med ${name}?`;
    const it = await held(page);
    let open = () => {};
    const asked4other = new Promise<void>((seen) => void page.route("**/wiki?wiki=havna", async (r) => {
      seen();
      await new Promise<void>((done) => (open = done));
      await r.continue();
    }));
    await askBot(page, question);
    await expect(field(page)).toBeDisabled();
    await expect.poll(() => asked(question)).toHaveLength(1);
    // The browser answers no question about a page while the next is on its way, so the box's line is written out.
    const said: string[] = [];
    page.on("console", (m) => void (m.text().startsWith("BOX ") && said.push(m.text())));
    await box(page).locator(".wiki-ask-notice").evaluate((el) => void new MutationObserver(() => console.log(`BOX ${el.innerHTML}`)).observe(el, { childList: true }));
    await press(page);
    await asked4other;
    it.come();
    await expect.poll(() => said.at(-1)).toMatch(/^BOX Spørsmålet er sendt\. <a href="\/chat\?[^"]*thread=[^"]*">Åpne chatten<\/a>$/);
    await page.waitForTimeout(300);
    open();
    await expect(page).toHaveURL(`${BASE}/wiki?wiki=havna`);
    await expect(page.locator("#wikiList")).toContainText("index");
    expect([it.chats, await asked(question)]).toEqual([0, [expect.any(String)]]);
  });
}

test("a new tab and a download do not leave the page: the chat opens as before", async ({ page, context }) => {
  const question = "Hvem blir i zeppelineren?";
  const it = await held(page);
  await askBot(page, question);
  await expect.poll(() => asked(question)).toHaveLength(1);
  const tab = context.waitForEvent("page");
  await page.evaluate(() => {
    for (const how of [{ target: "_blank" }, { download: "side.html" }]) Object.assign(document.body.appendChild(document.createElement("a") as HTMLElement), { href: "/wiki?wiki=havna", ...how }).click();
  });
  await (await tab).close();
  it.come();
  await answered(page, question);
  expect(await asked(question)).toHaveLength(1);
});

for (const width of [1440, 390]) {
  test(`a page opened while the question is sent stays open and says how it went, ${width} px`, async ({ page }) => {
    const question = `Hvem følger zeppelineren på ${width}?`;
    await page.setViewportSize({ width, height: 900 });
    let goes = false;
    let come = () => {};
    await page.route("**/chat/questions", async (r) => {
      await new Promise<void>((done) => (come = done));
      await (goes ? r.continue() : r.fulfill({ status: 500, json: { code: "not_sent" } }));
    });
    await page.goto(`${BASE}/wiki?wiki=biblioteket`);
    await field(page).fill("late fee");
    const hit = box(page).locator(".wiki-ask-hit").first();
    const told = page.locator("#articleWrap + [role=status]");
    const leave = async () => {
      await expect(hit).toContainText("Late fee");
      await field(page).press("Enter");
      await expect(field(page)).toBeDisabled();
      await hit.click();
      await expect(page).toHaveURL(/relPath=/);
      await expect(page.locator("#articleWrap .wiki-article")).toBeVisible();
      const url = page.url();
      come();
      await page.waitForTimeout(500);
      expect(page.url()).toBe(url);
      await expect(told).toContainText("Spørsmålet");
      const place = await told.evaluate((el) => { const r = el.getBoundingClientRect(); return [r.height > 0, r.left >= 0, r.right <= innerWidth, r.bottom <= innerHeight, el.scrollWidth <= el.clientWidth, document.documentElement.scrollWidth <= innerWidth]; });
      expect(place).toEqual(Array(6).fill(true));
      if (process.env.E2E_SHOTS) await page.screenshot({ path: path.join(process.env.E2E_SHOTS, `told-${goes ? "sent" : "not-sent"}-${width}.png`) });
    };
    await leave();
    await expect(told).toContainText("Spørsmålet ble ikke sendt. Prøv igjen.");
    await told.getByRole("button", { name: "Til spørsmålet" }).click();
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue("late fee");
    await expect(box(page).getByRole("status")).toHaveText("Spørsmålet ble ikke sendt. Prøv igjen.");
    await expect(told).toHaveText("");
    // Sent this time.
    goes = true;
    await field(page).fill(`${question} late fee`);
    await leave();
    await expect(told).toContainText("Spørsmålet er sendt.");
    await page.goBack();
    await expect(box(page).getByRole("status")).toHaveText("Spørsmålet er sendt. Åpne chatten");
    await expect(field(page)).toHaveValue("");
    await page.goForward();
    await expect(page.locator("#articleWrap .wiki-article")).toBeVisible();
    await expect(told).toHaveText("");
    await page.goBack();
    await box(page).getByRole("link", { name: "Åpne chatten" }).click();
    await answered(page, `${question} late fee`);
    expect(await asked(`${question} late fee`)).toHaveLength(1);
  });
}

test("an empty chat has the examples as buttons; a press writes and does not send", async ({ page }) => {
  await page.addInitScript((bot) => localStorage.setItem("muninn-selected-bot", bot), BOT);
  await clearRows();
  await page.goto(`${BASE}/chat`);
  await expect(page.locator(".chat-welcome")).toContainText("Jeg svarer på spørsmål om biblioteket.");
  await page.getByRole("button", { name: EXAMPLES[1]! }).click();
  await expect(page.locator("#chatInput")).toHaveValue(EXAMPLES[1]!);
  await expect(page.locator("#chatInput")).toBeFocused();
  expect(await sql!`SELECT 1 FROM messages WHERE user_id = ${USER}`).toHaveLength(0);
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 1280, 390]) {
    test(`first page and empty chat, ${theme}, ${width} px: no sideways scroll, and the field's focus is seen`, async ({ page }) => {
      const over = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      const shot = async (name: string) => {
        // Set by hand to look at them; CI writes none.
        if (process.env.E2E_SHOTS) await page.screenshot({ path: path.join(process.env.E2E_SHOTS, `${name}-${theme}-${width}.png`) });
      };
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(([k, v, bot]) => { localStorage.setItem(k!, v!); localStorage.setItem("muninn-selected-bot", bot!); }, [THEME_KEY, theme, BOT]);
      await page.goto(`${BASE}/wiki?wiki=biblioteket`);
      await expect(box(page)).toBeVisible();
      await shot("first-page");
      // A copy of the text in the page's own colours: a placeholder is no element to measure.
      const hint = await field(page).evaluate((el) => {
        const { color, opacity } = getComputedStyle(el, "::placeholder");
        const copy = Object.assign(document.createElement("span"), { id: "hint", textContent: "x" });
        Object.assign(copy.style, { color, opacity, backgroundColor: getComputedStyle(el).backgroundColor });
        el.after(copy);
        return `${color}, opacity ${opacity}`;
      });
      expect(await paintedContrast(page.locator("#hint"), { withOpacity: true }), hint).toBeGreaterThanOrEqual(4.5);
      await page.locator("#hint").evaluate((el) => el.remove());
      expect(await over()).toBeLessThanOrEqual(0);
      await field(page).fill("book fee late loan");
      await expect(box(page).locator(".wiki-ask-hit").first()).toBeVisible();
      expect(await field(page).evaluate((el) => { el.focus(); const s = getComputedStyle(el); return `${s.outlineStyle} ${s.outlineWidth}`; })).toBe("solid 2px");
      expect(await box(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      await shot("first-page-hits");
      expect(await over()).toBeLessThanOrEqual(0);
      await page.goto(`${BASE}/chat`);
      await expect(page.locator(".chat-examples button").first()).toBeVisible();
      await shot("empty-chat");
      // The chat page has no phone layout: at 390 px its columns are wider than the window, buttons or not.
      const wide = await over();
      await page.evaluate(() => document.querySelector(".chat-welcome")!.remove());
      expect(wide).toBe(width === 390 ? await over() : 0);
    });
  }
}

test("nobody logs in, and the browser's chat is set to another than the default user: the chat opens on that one's question", async ({ page }) => {
  test.setTimeout(90_000);
  const question = "Hvem låner zeppelineren?";
  const { standard, mine } = PICKABLE;
  const key = `muninn-chat-user-${BOT}`;
  for (const id of [mine, standard]) {
    await sql!`INSERT INTO users (id, username, platform, last_seen_at) VALUES (${id}, ${id}, 'web', now()) ON CONFLICT (id) DO NOTHING`;
    await sql!`INSERT INTO threads (user_id, bot_name, name, is_active) VALUES (${id}, ${BOT}, 'main', true) ON CONFLICT DO NOTHING`;
  }
  await sql!`INSERT INTO bot_default_user (bot_name, user_id) VALUES (${BOT}, ${standard}) ON CONFLICT (bot_name) DO UPDATE SET user_id = EXCLUDED.user_id`;
  const off = `http://127.0.0.1:${OFF_PORT}`;
  await serve(OFF_PORT, { MUNINN_AUTH: "off" });
  await page.goto(`${off}/wiki?wiki=biblioteket`);
  await page.evaluate(([k, v]) => localStorage.setItem(k!, v!), [key, mine]);
  await field(page).fill(question);
  await field(page).press("Enter");
  await expect(page).toHaveURL(new RegExp(`/chat\\?bot=${BOT}&thread=[0-9a-f-]{36}&user=${mine}$`));
  // The link of «ikke sikkert» names nobody, and opens the same person's conversations.
  for (const again of [false, true]) {
    if (again) {
      await page.goto(`${off}/chat?bot=${BOT}`);
      await page.locator("#threadList .thread-item", { hasText: "fra wikien" }).click();
    }
    await expect(page.locator(".msg-user .msg-body")).toHaveText(question);
    await expect(page.locator(".msg-bot .msg-body")).toHaveText(ANSWER.join(""), { timeout: 20_000 });
    await expect(page.locator("#userSelector")).toHaveValue(mine);
    expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe(mine);
  }
  expect((await sql!`SELECT user_id FROM messages WHERE role = 'user' AND content = ${question}`).map((r) => r.user_id)).toEqual([mine]);
});
