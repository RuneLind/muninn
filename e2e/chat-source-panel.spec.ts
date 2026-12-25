/**
 * The panel behind a number in an answer: the page's own sentence, and the page
 * itself beside the answer. Every mark of every answer is pressed, and the card
 * and the marked place in the frame are compared with that claim's own place,
 * read from the database.
 *
 * Only a browser shows it: a frame and what it writes to the browser's memory,
 * scrolling, focus, a window that is dragged narrower, and copying.
 *
 * Boots its own muninn with an invented parcel service's wiki, a bot that reads
 * it through a real tool server, and a model service of the test's own.
 *
 * ENV PREREQUISITE: `bun run db:setup:test`. Ports come from `e2e/ports.ts`.
 */
import { test, expect, type FrameLocator, type Page, type Route } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import type { CheckedClaim } from "../src/answer-sources/check.ts";
import { plainText } from "../src/format/claims.ts";
import { startSourceModel, type SourceModel } from "../src/test/fake-source-model.ts";
import { LIBRARY, LIBRARY_TOOL, writeLibrary } from "../src/test/library-wiki.ts";
import { PARCEL_ANSWERS, PARCEL_PAGES, writeParcels } from "../src/test/parcel-wiki.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("chat-source-panel");
const BASE = `http://127.0.0.1:${PORT}`;
const NAIS_PORT = e2ePort("chat-source-panel/nais");
const NAIS_BASE = `http://127.0.0.1:${NAIS_PORT}`;
const BOT = "e2epanel";
const USER = "e2e-panel";

const servers: ChildProcess[] = [];
let model: SourceModel | undefined;
let root = "";
let wiki = "";
let sql: ReturnType<typeof postgres> | undefined;

async function clean(): Promise<void> {
  await sql!`DELETE FROM messages WHERE user_id = ${USER}`;
  await sql!`DELETE FROM threads WHERE user_id = ${USER}`;
  await sql!`DELETE FROM users WHERE id = ${USER}`;
}

/** The answers with all their claims, asked once: every test but two only reads them. */
let answered = "";
interface Answer { id: string; question: string; claims: CheckedClaim[] }
let answers: Answer[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  root = mkdtempSync(path.join(tmpdir(), "muninn-e2e-panel-"));
  const lib = writeLibrary(root, BOT);
  wiki = lib.wiki;
  writeParcels(wiki);
  await assertPortFree(e2ePort("chat-source-panel/fake"));
  model = await startSourceModel(e2ePort("chat-source-panel/fake"));
  model.rules = PARCEL_ANSWERS;
  writeFileSync(path.join(lib.botDir, "config.json"), JSON.stringify({ connector: "openai-compat", model: "m", baseUrl: model.baseUrl, answerSources: { tools: [LIBRARY_TOOL] } }));

  sql = postgres(TEST_DB, { max: 2 });
  await clean();
  await sql`INSERT INTO users (id, username, display_name, platform) VALUES (${USER}, 'e2e-panel', 'E2E Panel', 'web')`;

  const boot = async (port: number, extra: Record<string, string>) => {
    await assertPortFree(port);
    const server = spawn("bun", ["run", "src/index.ts"], {
      cwd: path.resolve(import.meta.dirname, ".."),
      env: {
        ...process.env,
        ...e2eEnv(),
        DATABASE_URL: TEST_DB,
        DASHBOARD_PORT: String(port),
        DASHBOARD_HOST: "127.0.0.1",
        SCHEDULER_ENABLED: "false",
        MUNINN_BOTS_DIR: lib.bots,
        WIKI_EXTRA: `${LIBRARY}=${wiki}`,
        WIKI_READONLY_ROOTS: wiki,
        WIKI_MODEL_ROOTS: wiki,
        ...extra,
      },
      stdio: "ignore",
    });
    servers.push(server);
    await waitForOwnServer(server, `http://127.0.0.1:${port}/api/live`);
  };
  await Promise.all([
    boot(PORT, {}),
    boot(NAIS_PORT, {
      MUNINN_PROFILE: "nais",
      MUNINN_AUTH: "local",
      MUNINN_LOCAL_TOKEN: "e2e-panel-secret-not-real",
      MUNINN_LOCAL_USER: USER,
      MUNINN_LOCAL_ROLE: "user",
      MUNINN_ADMIN_IDENTS: "X100099",
      MUNINN_ALLOWED_ORIGINS: NAIS_BASE,
    }),
  ]);

  answered = await newThread("answered");
  const page = await browser.newPage();
  await open(page, answered);
  for (const [i, { question }] of PARCEL_ANSWERS.entries()) {
    await ask(page, question);
    // The first turn starts the tool server.
    await expect(page.locator('.msg-source-note[data-state="done"]')).toHaveCount(i + 1, { timeout: 20_000 });
  }
  await page.close();
  const rows = await sql<{ id: string; question: string; claims: CheckedClaim[] }[]>`
    SELECT c.message_id AS id, q.content AS question, c.claims FROM answer_source_checks c
    JOIN messages q ON q.id = c.question_id JOIN messages a ON a.id = c.message_id
    WHERE a.thread_id = ${answered} ORDER BY a.created_at`;
  answers = rows.map((r) => ({ ...r }));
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

const newThread = async (name: string) =>
  (await sql!<{ id: string }[]>`INSERT INTO threads (user_id, bot_name, name) VALUES (${USER}, ${BOT}, ${name}) RETURNING id`)[0]!.id;
async function open(page: Page, threadId: string, base = BASE): Promise<void> {
  // «Skip extractions» is ticked: the memory readings would call the developer's own Haiku.
  await page.addInitScript(() => { if (window === top) localStorage.setItem("muninn-skip-extractions", "1"); });
  await page.goto(`${base}/chat?bot=${BOT}&user=${USER}&thread=${threadId}`);
  await expect(page.locator("#chatInput")).toBeEnabled();
}
async function openAnswered(page: Page, base?: string): Promise<void> {
  await open(page, answered, base);
  await expect(page.locator('.msg-source-note[data-state="done"]')).toHaveCount(PARCEL_ANSWERS.length);
}
async function ask(page: Page, question: string): Promise<void> {
  await page.locator("#chatInput").fill(question);
  await page.locator("#chatInput").press("Enter");
}

const letters = (t: string) => t.replace(/[\s·|…]/g, "");
const bubble = (page: Page, id: string) => page.locator(`.msg-bot[data-msg-id="${id}"]`);
const mark = (page: Page, a: Answer, index: number) => bubble(page, a.id).locator(".src-slot").nth(index).locator("button");
const lit = (page: Page) => page.locator("#inspectorSources .src-card.is-on");
const inFrame = (page: Page): FrameLocator => page.frameLocator(".src-over iframe");
const marks = (page: Page) => inFrame(page).locator("mark.src-place");
const PANEL = /\/wiki\?.*panel=1/;
/** Presses a number, and then the button on its card. */
async function showPage(page: Page, a: Answer, index: number): Promise<void> {
  await mark(page, a, index).click();
  await lit(page).getByRole("button", { name: /Show the place/ }).click();
}
const goTo = (page: Page, thread: string) => page.locator(".thread-item").getByText(thread, { exact: true }).click();
const numbered = (c: CheckedClaim) => c.mark === "full" || c.mark === "half" || c.mark === "red";

/** The place that is marked in the frame: its text, its heading, and whether it is on the screen. */
async function markedPlace(page: Page) {
  await expect(marks(page).first()).toBeInViewport();
  return marks(page).evaluateAll((found) => {
    const wrap = document.getElementById("articleWrap")!;
    const heads = [...document.querySelectorAll(".wiki-article :is(h1, h2, h3)")].filter((h) => h.compareDocumentPosition(found[0]!) & 4);
    const box = wrap.getBoundingClientRect();
    return {
      text: found.map((m) => m.textContent).join(""),
      under: heads.at(-1)?.textContent?.trim() ?? "",
      seen: found.every((m) => { const r = m.getBoundingClientRect(); return r.height > 0 && r.top >= box.top && r.bottom <= box.bottom; }),
    };
  });
}

test("every number, card by card and place by place, is that claim's own sentence", async ({ page }) => {
  test.setTimeout(180_000);
  await openAnswered(page);
  let pressed = 0;
  let places = 0;
  for (const a of answers) {
    for (const [i, c] of a.claims.entries()) {
      if (c.mark === "opens") {
        await expect(mark(page, a, i)).toHaveCount(0);
        continue;
      }
      await mark(page, a, i).click();
      pressed++;
      if (!numbered(c)) {
        await expect(page.locator(`.src-without li.is-on`)).toHaveText(c.text);
        continue;
      }
      const p = c.place!;
      const card = lit(page);
      await expect(card).toHaveCount(1);
      await expect(card).toBeFocused();
      await expect(card.locator(".src-where b")).toHaveText(p.title);
      if (p.heading && p.heading !== p.title) await expect(card.locator(".src-where small")).toHaveText(p.heading);
      const quoted = (await card.locator("mark").allTextContents()).join("");
      expect(letters(quoted)).toBe(letters(p.row ? p.row.cells.map((t) => plainText(t)).join("") : p.around.sentence));
      expect(letters(plainText(p.sentence))).toContain(letters(quoted).slice(0, 30));
      if (p.row) await expect(card.locator("dt")).toHaveText(p.row.columns);
      else expect(letters(await card.locator(".src-quote").innerText())).toContain(letters(p.around.before + p.around.sentence + p.around.after));

      await card.getByRole("button", { name: "Show the place on the page" }).click();
      const place = await markedPlace(page);
      expect([a.question, i, letters(place.text)]).toEqual([a.question, i, letters(quoted)]);
      expect(place.under).toBe(p.heading === p.title ? "" : p.heading);
      expect(place.seen).toBe(true);
      await expect(page.locator(".src-over iframe")).toHaveAttribute("src", `/wiki?wiki=${LIBRARY}&relPath=${encodeURIComponent(p.relPath)}&panel=1`);
      places++;
      await page.getByRole("button", { name: "All sources" }).click();
    }
  }
  expect(answers.length).toBeGreaterThanOrEqual(6);
  expect(answers.flatMap((a) => a.claims).length).toBeGreaterThanOrEqual(30);
  console.log(`${pressed} marks pressed in ${answers.length} answers, ${places} places compared on their pages`);
});

test("a word a card calls missing is not on it, and one that was thrown away is", async ({ page }) => {
  await openAnswered(page);
  let missing = 0;
  let thrown = 0;
  for (const [k, a] of answers.entries()) {
    await mark(page, a, a.claims.findIndex(numbered)).click();
    for (const [i, c] of a.claims.entries()) {
      const named = PARCEL_ANSWERS[k]!.claims!.find((r) => c.text.includes(r.claim))!.not ?? [];
      if (!named.length) continue;
      await mark(page, a, i).click();
      const says = await lit(page).evaluate((n) => {
        const copy = n.cloneNode(true) as HTMLElement;
        copy.querySelectorAll(".src-lacks, .src-says, .src-open").forEach((x) => x.remove());
        return copy.textContent!;
      });
      // Without the claim, which stands there too when the card has several.
      const box = await lit(page).locator(".src-lacks").evaluateAll((all) => all.map((n) => n.firstChild!.textContent).join(" "));
      for (const word of named) {
        if (c.place!.missing.includes(word)) {
          missing++;
          expect(says).not.toContain(word);
          expect(box).toContain(`“${word}”`);
        } else {
          thrown++;
          expect(says).toContain(word.replace(" %", ""));
          expect(box).not.toContain(word);
        }
      }
    }
  }
  // «children» stands 300 characters from its sentence, «pensioners» 500; the table's «10» has no % sign.
  expect([missing, thrown]).toEqual([3, 2]);
});

test("the page beside the answer changes nothing in the browser's memory, and is a page only", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnswered(page);
  const memory = () => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  const before = await memory();
  const steps = await page.evaluate(() => history.length);
  const all = answers.flatMap((a) => a.claims.flatMap((c, i) => (numbered(c) ? [[a, i] as const] : []))).slice(0, 12);
  for (const [n, [a, i]] of all.entries()) {
    await mark(page, a, i).click();
    if (n === 0) await lit(page).getByRole("button", { name: /Show the place/ }).click();
    await markedPlace(page);
  }
  const f = inFrame(page);
  for (const gone of ["body > header", "#wikiRailPane", ".wiki-conn-pane", "#wikiBreadcrumb"]) await expect(f.locator(gone)).toBeHidden();
  // The reader's own keys: a page list, a side pane, a theme.
  await f.locator("#articleWrap").click({ position: { x: 5, y: 5 } });
  for (const key of ["t", "f", "[", "]", "/"]) await page.keyboard.press(key);
  await expect(f.locator("#wikiRailPane")).toBeHidden();
  await page.waitForTimeout(500);
  expect(await memory()).toBe(before);
  expect(await page.evaluate(() => history.length)).toBe(steps);
});

test("a link on the page opens a new tab, and one inside the page scrolls", async ({ page, context }) => {
  await context.route("https://map.example.invalid/**", (r) => r.fulfill({ body: "map" }));
  await openAnswered(page);
  const a = answers[1]!;
  await mark(page, a, 4).click();
  await lit(page).getByRole("button", { name: /Show the place/ }).click();
  await markedPlace(page);
  const f = inFrame(page);
  for (const [name, url] of [["price list", /relPath=concepts%2FPrices\.md$/], ["map", /map\.example/]] as const) {
    const [tab] = await Promise.all([context.waitForEvent("page"), f.getByRole("link", { name }).first().click()]);
    expect(tab.url()).toMatch(url);
    await tab.close();
  }
  await page.setViewportSize({ width: 1440, height: 420 });
  await f.getByRole("link", { name: "the days in town" }).click();
  await expect(f.getByRole("heading", { name: "In town" })).toBeInViewport();
  await expect(marks(page)).toHaveCount(1);
  expect(await page.evaluate(() => [location.pathname, scrollY, document.querySelector(".sim-layout")!.scrollTop])).toEqual(["/chat", 0, 0]);
});

test("a page that was changed: the card stays, and one line says so", async ({ page }) => {
  await openAnswered(page);
  const file = path.join(wiki, "concepts/Changes.md");
  writeFileSync(file, PARCEL_PAGES["concepts/Changes.md"]!.replace("The blue van drives on Fridays.", "The blue van is sold."));
  try {
    const a = answers[4]!;
    await mark(page, a, 0).click();
    await lit(page).getByRole("button", { name: /Show the place/ }).click();
    await expect(page.locator(".src-over-line")).toHaveText("The sentence was not found here. The page has probably changed since the answer was checked.");
    await expect(marks(page)).toHaveCount(0);
    await expect(inFrame(page).locator(".wiki-article")).toContainText("The blue van is sold.");
    await mark(page, a, 1).click();
    expect((await markedPlace(page)).text).toBe("The green van is out of use.");
    await page.getByRole("button", { name: "All sources" }).click();
    await mark(page, a, 0).click();
    await expect(lit(page).locator("mark")).toHaveText("The blue van drives on Fridays.");
    await expect(lit(page).locator(".src-note")).toHaveText(/The page has probably changed/);
  } finally {
    writeFileSync(file, PARCEL_PAGES["concepts/Changes.md"]!);
  }
});

test("a server that refuses the frame: the card opens the page in a new tab, and says so", async ({ page, context }) => {
  await newThread("elsewhere");
  await context.route(PANEL, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, headers: { ...res.headers(), "x-frame-options": "DENY" } });
  });
  await openAnswered(page);
  const a = answers[0]!;
  await mark(page, a, 1).click();
  await lit(page).getByRole("button", { name: /Show the place/ }).click();
  await expect(page.locator(".src-over")).toBeHidden();
  await expect(lit(page)).toBeFocused();
  await expect(lit(page).locator(".src-note")).toHaveText("The page cannot be shown here. It opens in a new tab.");
  const [tab] = await Promise.all([context.waitForEvent("page"), lit(page).getByRole("link", { name: "Open the page in a new tab" }).click()]);
  await expect(tab.locator(".wiki-article")).toContainText("A small parcel costs 40 kr");
  // The next one does not try again.
  await mark(page, a, 4).click();
  await expect(lit(page).getByRole("button", { name: /Show the place/ })).toHaveCount(0);
  // Until a thread is opened anew: a login that ran out looks the same, and it passes.
  await context.unroute(PANEL);
  await goTo(page, "elsewhere");
  await expect(page.locator(".msg-bot")).toHaveCount(0);
  await goTo(page, "answered");
  await showPage(page, a, 1);
  expect((await markedPlace(page)).text).toContain("A small parcel costs 40 kr");
});

const NOT_NOW = "The page could not be opened now. Try again in a while.";
const once = (page: Page, url: RegExp, answer: (route: Route) => Promise<void>) => page.route(url, answer, { times: 1 });

for (const [what, url, status, body] of [
  ["the frame got a 502", PANEL, 502, "Bad gateway"],
  ["the frame got a sign-in page", PANEL, 200, "<p>Sign in</p>"],
  ["the reader's own read got a 500", /\/api\/wiki\/page\?/, 500, '{"error":"database is away"}'],
  ["the reader's own read got a 401", /\/api\/wiki\/page\?/, 401, '{"error":"unauthorized"}'],
  ["the reader's own read was cut", /\/api\/wiki\/page\?/, 0, ""],
  ["the reader's list of pages got a 500", /\/api\/wiki\/pages\?/, 500, '{"error":"database is away"}'],
] as const) {
  test(`a page that could not be opened, ${what}: it says so, and the next press tries again`, async ({ page }) => {
    await openAnswered(page);
    const a = answers[0]!;
    const fail = () => once(page, url, (r) => (status ? r.fulfill({ status, body, contentType: "text/html" }) : r.abort()));
    await fail();
    await showPage(page, a, 1);
    await expect(page.locator(".src-over-line")).toHaveText(NOT_NOW);
    await expect(page.locator(".src-over iframe")).toHaveCount(0);
    await expect(page.locator(".src-over").getByRole("link", { name: "Open the page in a new tab" })).toBeVisible();
    // The same number, with the page view still open.
    await mark(page, a, 1).click();
    await markedPlace(page);
    await expect(page.locator(".src-over-line")).toBeEmpty();
    await page.getByRole("button", { name: "All sources" }).click();
    // And from the card, which has learnt nothing from it.
    await fail();
    await showPage(page, a, 4);
    await expect(page.locator(".src-over-line")).toHaveText(NOT_NOW);
    await page.getByRole("button", { name: "All sources" }).click();
    await expect(lit(page).locator(".src-note")).toHaveCount(0);
    await showPage(page, a, 4);
    await markedPlace(page);
  });
}

test("a slow page has fifteen seconds, and then it could not be opened", async ({ page }) => {
  await page.clock.install();
  await openAnswered(page);
  const a = answers[0]!;
  const held: Route[] = [];
  await page.route(PANEL, async (r) => { held.push(r); });
  await showPage(page, a, 1);
  await expect.poll(() => held.length).toBe(1);
  await page.clock.fastForward(9_000);
  await page.clock.runFor(200);
  await expect(page.locator(".src-over-line")).toHaveText("Opening the page …");
  await expect(page.locator(".src-over").getByRole("link", { name: "Open the page in a new tab" })).toBeVisible();
  await held[0]!.continue();
  await markedPlace(page);
  await page.getByRole("button", { name: "All sources" }).click();
  await showPage(page, a, 4);
  await expect.poll(() => held.length).toBe(2);
  await page.clock.fastForward(15_000);
  await expect(page.locator(".src-over-line")).toHaveText(NOT_NOW);
  await expect(page.locator(".src-over iframe")).toHaveCount(0);
});

test("a page that is gone: the panel and the card say so", async ({ page }) => {
  await openAnswered(page);
  const file = path.join(wiki, "concepts/Changes.md");
  const scan = () => page.request.get(`${BASE}/api/wiki/pages?wiki=${LIBRARY}&refresh=1`);
  unlinkSync(file);
  try {
    await scan();
    const a = answers[4]!;
    await showPage(page, a, 0);
    await expect(page.locator(".src-over-line")).toHaveText("The page is not in the wiki any more.");
    await expect(page.locator(".src-over iframe")).toHaveCount(0);
    await page.getByRole("button", { name: "All sources" }).click();
    await expect(lit(page).locator("mark")).toHaveText("The blue van drives on Fridays.");
    await expect(lit(page).locator(".src-note")).toHaveText("The page is not in the wiki any more.");
  } finally {
    writeFileSync(file, PARCEL_PAGES["concepts/Changes.md"]!);
    await scan();
  }
  await lit(page).getByRole("button", { name: /Show the place/ }).click();
  expect((await markedPlace(page)).text).toBe("The blue van drives on Fridays.");
});

test("a page that is closed is taken away, and opened again it is a fresh one", async ({ page }) => {
  await newThread("elsewhere too");
  await openAnswered(page);
  let loads = 0;
  page.on("request", (r) => { if (PANEL.test(r.url())) loads++; });
  const frames = page.locator(".src-over iframe");
  const steps = await page.evaluate(() => history.length);
  const a = answers[4]!;
  await showPage(page, a, 0);
  await markedPlace(page);
  // Another card on the page that is open moves the mark only.
  await mark(page, a, 1).click();
  expect((await markedPlace(page)).text).toBe("The green van is out of use.");
  expect(loads).toBe(1);
  await page.getByRole("button", { name: "All sources" }).click();
  await expect(frames).toHaveCount(0);

  const file = path.join(wiki, "concepts/Changes.md");
  writeFileSync(file, PARCEL_PAGES["concepts/Changes.md"]!.replace("The green van is out of use.", "The green van is back."));
  try {
    await lit(page).getByRole("button", { name: /Show the place/ }).click();
    await expect(page.locator(".src-over-line")).toHaveText(/^The sentence was not found here/);
    await expect(inFrame(page).locator(".wiki-article")).toContainText("The green van is back.");
  } finally {
    writeFileSync(file, PARCEL_PAGES["concepts/Changes.md"]!);
  }
  // A new choice of theme reaches the page that is open now.
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await expect(inFrame(page).locator("html")).toHaveAttribute("data-theme", "dark");
  await page.keyboard.press("Escape");
  await expect(frames).toHaveCount(0);

  // Closed while it is still on its way.
  let held: Route | undefined;
  await once(page, PANEL, async (r) => { held = r; });
  await showPage(page, a, 0);
  await expect.poll(() => !!held).toBe(true);
  await page.getByRole("button", { name: "All sources" }).click();
  await expect(frames).toHaveCount(0);
  // Not awaited: the browser has let the request go, and then this never ends.
  void held!.continue().catch(() => {});
  await showPage(page, a, 0);
  await markedPlace(page);
  expect(await page.evaluate(() => history.length)).toBe(steps);

  // The thread is left with the page open. The list of threads is hidden then, so the press is sent by hand.
  await page.locator(".thread-item", { hasText: "elsewhere too" }).dispatchEvent("click");
  await expect(page.locator(".src-over")).toBeHidden();
  await expect(frames).toHaveCount(0);
});

test("by keyboard: Enter goes to the card, Escape back to the number, also from inside the page", async ({ page }) => {
  await openAnswered(page);
  const a = answers[0]!;
  const number = mark(page, a, 1);
  await expect(number).toHaveAccessibleName("Source 1: the page Prices, says only a part of this");
  await number.focus();
  await page.keyboard.press("Enter");
  await expect(lit(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(number).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await markedPlace(page);
  await expect(page.getByRole("button", { name: "All sources" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".src-over")).toBeHidden();
  await expect(number).toBeFocused();
  await number.click();
  await lit(page).getByRole("button", { name: /Show the place/ }).click();
  await markedPlace(page);
  await inFrame(page).locator(".wiki-article").click({ position: { x: 3, y: 3 } });
  await page.keyboard.press("Escape");
  await expect(number).toBeFocused();
});

test("a chosen answer stays when a new one comes, and the answer never moves", async ({ page }) => {
  await open(page, await newThread("two"));
  await expect(page.locator(".ins-tab")).toHaveText(["Details", "Sources"]);
  await page.getByRole("button", { name: "Sources" }).click();
  await expect(page.locator("#inspectorSources")).toContainText("The places in the wiki that the answers rest on will be shown here.");
  let release!: () => void;
  const hold = () => {
    const held = new Promise<void>((r) => (release = r));
    model!.gate = (r) => (r.kind === "answer" ? undefined : held);
  };
  try {
    hold();
    await ask(page, PARCEL_ANSWERS[0]!.question);
    await expect(page.locator("#inspectorSources")).toContainText("Finding the places on the pages …");
    release();
    await expect(page.locator(".src-misfit")).toHaveText("1 claim does not match the page");
    // Not pressed yet: a new answer takes the panel over.
    hold();
    await ask(page, PARCEL_ANSWERS[4]!.question);
    await expect(page.locator("#inspectorSources")).toContainText("Finding the places on the pages …");
    release();
    await expect(page.locator("#inspectorSources .src-card")).toHaveCount(2);
    await expect(page.locator(".src-for")).toHaveText(`Answer to: ${PARCEL_ANSWERS[4]!.question}`);

    await page.locator(".src-misfit").click();
    await expect(page.locator("#inspectorSources .src-card").first()).toHaveClass(/is-red.*is-on/);
    await expect(lit(page)).toContainText("The answer saysAfter two weeks you pay 50 % more.");
    hold();
    await ask(page, PARCEL_ANSWERS[5]!.question);
    await expect(page.locator('.msg-source-note[data-state="running"]')).toHaveCount(1);
    // The turn itself still draws a little after its answer: what it used, and the model's name.
    // A line under it that grows when the check ends must not lift it either.
    await page.addStyleTag({ content: '.msg-source-note[data-state="done"] { padding-bottom: 60px; }' });
    await page.locator("#chatMessages").evaluate((n) => { n.scrollTop = n.scrollHeight; });
    const tops = () => page.locator(".msg-bot").evaluateAll((all) => all.map((n) => n.getBoundingClientRect().top).join());
    let before = "";
    await expect.poll(async () => { const was = before; before = await tops(); return was === before; }, { intervals: [300] }).toBe(true);
    release();
    await expect(page.locator('.msg-source-note[data-state="done"]')).toHaveCount(3);
    expect(await tops()).toBe(before);
    await expect(page.locator(".src-for")).toHaveText(`Answer to: ${PARCEL_ANSWERS[0]!.question}`);
  } finally {
    model!.gate = null;
    release();
  }
  await page.reload();
  await expect(page.locator('.msg-source-note[data-state="done"]')).toHaveCount(3);
  await page.getByRole("button", { name: "Sources" }).click();
  await expect(page.locator(".src-for")).toHaveText(`Answer to: ${PARCEL_ANSWERS[5]!.question}`);
});

test("a narrow window: the card under its paragraph, the page over the chat, and a clean copy", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openAnswered(page);
  const wide = (sel: string) => page.locator(sel).evaluate((n) => n.getBoundingClientRect().width);
  expect(await wide("#chatInput")).toBeGreaterThan(260);
  const body = (a: Answer) => bubble(page, a.id).locator(".msg-body");
  const html = await body(answers[1]!).evaluate((n) => n.innerHTML);
  const text = (a: Answer) => body(a).evaluate((n) => { getSelection()!.selectAllChildren(n); return getSelection()!.toString(); });
  for (const a of answers) {
    const copied = (await text(a)).replace(/\n+/g, "\n");
    expect(copied).not.toContain("?");
    for (const [i, c] of a.claims.entries()) {
      if (c.mark === "opens") continue;
      const button = mark(page, a, i);
      await button.scrollIntoViewIfNeeded();
      await button.click();
      const card = page.locator(".msg-body .is-inline");
      await expect(card).toHaveCount(1);
      await expect(card).toBeFocused();
      if (numbered(c)) expect(letters((await card.locator("mark").allTextContents()).join(""))).toBe(letters(c.place!.row ? c.place!.row.cells.map((t) => plainText(t)).join("") : c.place!.around.sentence));
      else await expect(card.locator("li")).toHaveText(c.text);
      // Under the paragraph: nothing of the claim's own line stands below the card.
      const box = (await card.boundingBox())!;
      expect(box.y).toBeGreaterThan((await button.boundingBox())!.y);
      expect((await text(a)).replace(/\n+/g, "\n")).toBe(copied);
      await expect(button).toBeInViewport();
      await expect(card.locator(numbered(c) ? "mark" : "li").first()).toBeInViewport();
      await page.keyboard.press("Escape");
    }
  }
  expect(await body(answers[1]!).evaluate((n) => n.innerHTML)).toBe(html);

  const a = answers[3]!;
  await mark(page, a, 1).click();
  await page.locator(".is-inline").getByRole("button", { name: /Show the place/ }).click();
  expect((await markedPlace(page)).text).toBe("You may not send live animals or fireworks.");
  const over = page.getByRole("dialog");
  expect(await over.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 800 });
  const back = over.getByRole("button", { name: "Back to the answer" });
  await expect(back).toBeFocused();
  // Nothing behind the page can be reached.
  expect(await page.evaluate(() => { document.getElementById("chatInput")!.focus(); return document.activeElement!.id; })).not.toBe("chatInput");
  await back.click();
  await expect(over).toHaveCount(0);
  await expect(mark(page, a, 1)).toBeFocused();
});

test("a teammate on the shared instance: the sources alone beside the chat, in Norwegian", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnswered(page, NAIS_BASE);
  await expect(page.locator("#inspectorSources h3")).toHaveText("Kilder");
  await expect(page.locator(":is(.ins-tab, #inspectorDetailsTab, #inspectorAgents, .rp-trace-link):visible")).toHaveCount(0);
  const a = answers[1]!;
  const country = a.claims.findIndex((c) => c.text.startsWith("A desk in the country"));
  await expect(mark(page, a, country)).toHaveAccessibleName(/^Kilde \d: siden Where the desks are, avsnittet In the country$/);
  await mark(page, a, country).click();
  await lit(page).getByRole("button", { name: "Vis stedet på siden" }).click();
  expect((await markedPlace(page)).under).toBe("In the country");
  await page.getByRole("button", { name: "Alle kilder" }).click();
  await expect(lit(page)).toBeVisible();

  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByRole("button", { name: "Kilder", exact: true }).click();
  await expect(page.locator("#inspectorSources .src-head")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(page.locator("#inspectorSources")).toBeHidden();
  await page.getByRole("button", { name: "Samtaler" }).click();
  await expect(page.locator(".thread-item.active")).toBeInViewport();
});

test("a window dragged from 1440 to 390 and back keeps the card that is open", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnswered(page);
  const a = answers[2]!;
  await mark(page, a, a.claims.findIndex((c) => c.mark === "red")).click();
  await expect(lit(page)).toContainText("The driver rings the bell twice.");
  const widths = [...Array.from({ length: 15 }, (_, i) => 1440 - i * 75), 390];
  for (const width of [...widths, ...widths.toReversed()]) {
    await page.setViewportSize({ width, height: 900 });
    const shown = page.locator(width < 1100 ? ".msg-body .is-inline" : "#inspectorSources .src-card.is-on");
    await expect(shown).toBeVisible();
    await expect(shown).toContainText("The driver rings the bell twice.");
    await expect(page.locator(".is-inline")).toHaveCount(width < 1100 ? 1 : 0);
    expect(await page.locator("#chatInput").evaluate((n) => n.getBoundingClientRect().width)).toBeGreaterThan(250);
    expect(await page.evaluate(() => document.querySelector(".sim-layout")!.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
  await expect(lit(page)).toBeFocused();
});
