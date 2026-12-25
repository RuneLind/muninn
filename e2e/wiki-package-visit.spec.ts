/**
 * The visit under a question card's package (`src/format/question-visit.ts`): a
 * real muninn, the real test database, and invented wikis about a bakery.
 *
 * What a unit test cannot show: which steps a real press fills, lighting by mouse
 * and by keyboard, that the strip scrolls in its own box and the page never does,
 * the phone, both themes, and the same picture on the Your work board, where the
 * strip must stay where it is scrolled to through a tick.
 *
 * With `VISIT_SHOTS=<folder>` the layout test also saves its screenshots there.
 * Rows are deleted by wiki name before and after. ENV PREREQUISITE: `bun run db:setup:test`.
 */

import { test, expect, type Locator, type Page } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { paintedContrast } from "./contrast.ts";
import { stubBootLine } from "./wiki-work-card-fixture.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("wiki-package-visit");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-package-visit";
const WIKI_RO = "e2e-package-visit-ro";
const WIKI_NO = "e2e-package-visit-no";
const REL = "plans/bakery.mdx";

const STEPS: [string, string, string, string, string][] = [
  ["Finds out what is baked today", "The customer", "Walks past and looks in the window", "Reads it on a board at the bus stop", "2"],
  ["Orders a loaf", "The customer", "Rings, and hopes that somebody hears it over the mixer", "Writes the order on a form on the phone, also at night", "1"],
  ["Writes the order down", "The baker", "On a paper bag by the till", "It is in the list already", "1"],
  ["Bakes the loaves", "The baker", "Bakes what usually sells, and a few more", "Bakes what is ordered, and five more", "1, 4"],
  ["Lets the loaves cool", "The baker", "An hour on the rack", "—", ""],
  ["Hears that the loaf is ready", "The customer", "Nothing", "Gets a message", "3 Message"],
  ["Drives the loaves out", "The driver", "Nobody drives", "Drives three rounds before eight", "5"],
  ["Collects the loaf", "The customer", "Queues at the till", "Takes it from the shelf with a name on it", "1"],
  ["Counts what is left", "The baker", "By eye, at closing time", "", ""],
];
const table = (rows: string[][]) => rows.map((r) => `| ${r.join(" | ")} |`);
const visit = (head = "Step | Who | Today | With it | Row") => [`| ${head} |`, "|---|---|---|---|---|", ...table(STEPS)].join("\n");

const card = (id: string) => `<Question id="${id}" choices="A|B">

**What does the bakery buy first?** Example: a customer who wants one loaf before work.

| Part | Price | Moments changed | Needs | A | B |
|---|---|---|---|---|---|
| 1 Order form | $80–120 | 4 | | ✓ | ✓ |
| 2 Board at the bus stop | $30 | 1 | | | |
| 3 Message | $45–60 | 1 | 1 | | ✓ |
| 4 Bigger oven | $900 | 1 | | | |
| 5 Van | $4000 | 1 | 1, 4 | | |
| **Everything** | $5055–5110 | 8 | | | |

One visit, from the first look to closing time:

${visit()}

- **A — Only the form:** the phone is quiet.
- **B — Form and message:** nobody waits for a loaf that is not baked.

**Recommendation: A.** The rest can wait.

</Question>
`;
const page = (...cards: string[]) => `---\ntitle: Bakery plan\ntype: plan\n---\n\n# Bakery plan\n\n${cards.join("\n")}`;
const PAGE_NO = page(
  card("O1")
    .replace("Part | Price | Moments changed | Needs", "Del | Pris | Øyeblikk endret | Trenger")
    .replaceAll(/\$([\d–]+)/g, "$1 kr")
    .replace(visit(), visit("Steg | Hvem | I dag | Med det | Rad")),
);
/** The same card with a step that names no row. */
const BROKEN = card("O2").replace("| The driver | Nobody drives | Drives three rounds before eight | 5 |", "| The driver | Nobody drives | Drives three rounds before eight | 9 |");
/** With a sentence after the answers the board cannot show them as rows, so the whole card is one text. */
const PROSE = "\n\nThe bakery is closed in July.\n\n**Recommendation: A.**";
const UNSPLIT = card("O3").replace("\n\n**Recommendation: A.**", PROSE);
const NEEDS_ONLY = card("O4").replace(visit(), "It opens at seven.");
/** A link in a step. */
const LINKED = card("O6").replace("| Rings, and hopes", "| [Rings](https://example.com/bell), and hopes");
/** No visit, and a wrong name beside a right one under Needs; and a second visit. */
const WRONG_NEED = card("O7").replace(visit(), "It opens at seven.").replace("| 1, 4 |", "| 1, 4, 9 |");
const SECOND = card("O8").replace(visit(), `${visit()}\n\nThe day before:\n\n${visit()}`);
/** Its rows need nothing and it has no visit: the board shows the plain table. */
const PLAIN = card("O9").replace(visit(), "It opens at seven.").replace("| Needs |", "| Extra |");
/** Long, unsplit and with no picture: it keeps its box. */
const LONG = `<Question id="O5" choices="A|B">\n\n**Which bread goes on the shelf by the door?**\n\n${"The shelf holds twelve loaves and it is empty before nine.\n\n".repeat(12)}- **A — Rye:** it keeps.\n- **B — White:** it sells.${PROSE}\n\n</Question>\n`;

let server: ChildProcess | undefined;
let base = "";
let sql: postgres.Sql | undefined;
const deleteRows = () => sql!`DELETE FROM wiki_answers WHERE wiki IN (${WIKI}, ${WIKI_RO}, ${WIKI_NO})`;

test.beforeAll(async ({}, info) => {
  info.setTimeout(90_000);
  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  await deleteRows();
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-package-visit-"));
  for (const [name, text] of [[WIKI, page(card("O1"), BROKEN, UNSPLIT, NEEDS_ONLY, LONG, LINKED, WRONG_NEED, SECOND, PLAIN)], [WIKI_RO, page(card("O1"))], [WIKI_NO, PAGE_NO]] as const) {
    const root = path.join(base, name);
    await mkdir(path.join(root, "plans"), { recursive: true });
    await writeFile(path.join(root, REL), text, "utf8");
    if (name === WIKI_NO) await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ language: "no" }), "utf8");
    const runAtMs = Date.now() - 7_200_000;
    const coverage = { sessionsSinceMs: runAtMs - 8 * 86_400_000, sessionsAsOfMs: runAtMs, touchWindowDays: 28, activePages: 1, threads: 1, logEntries: 1, logEntriesInWindow: 1, digestChars: 100, metadataFilter: { degraded: false }, warnings: [] };
    await writeFile(path.join(root, ".work-map.json"), JSON.stringify({ version: 1, wiki: name, runAtMs, model: "test-model", coverage, summary: "", needsYou: [], themes: [], efforts: [], loose: [] }), "utf8");
    const who = { GIT_AUTHOR_NAME: "e2e", GIT_AUTHOR_EMAIL: "e2e@example.invalid", GIT_COMMITTER_NAME: "e2e", GIT_COMMITTER_EMAIL: "e2e@example.invalid" };
    for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "fixture"]]) execFileSync("git", ["-C", root, ...args], { stdio: "ignore", env: { ...process.env, ...who } });
  }
  await assertPortFree(PORT);
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_DIR: "",
      WIKI_EXTRA: [WIKI, WIKI_RO, WIKI_NO].map((w) => `${w}=${path.join(base, w)}`).join(","),
      WORK_MAP_WIKIS: `${WIKI},${WIKI_NO}`,
      WIKI_ANSWER_WIKIS: `${WIKI},${WIKI_NO}`,
      WIKI_ANSWER_OWNER: "Kari Nordmann",
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${WIKI}`);
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (sql) await deleteRows();
  await sql?.end();
  if (base) await rm(base, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  await deleteRows();
  await stubBootLine(page);
});

const cardOf = (page: Page, id = "O1") => page.locator(`section.question[data-question-id="${id}"]`);
const tick = (c: Locator, i: number) => c.locator(`[data-qp-row="${i}"] .qp-tick`);
const step = (c: Locator, i: number) => c.locator(`[data-qv-step="${i}"]`);

async function open(page: Page, wiki = WIKI, lens = "all"): Promise<Locator> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(REL)}&lens=${lens}`);
  await expect(page.locator(`.wiki-article ${wiki === WIKI_RO ? ".qp" : ".qt-live"}`).first()).toBeVisible();
  return cardOf(page);
}

async function openBoard(page: Page, wiki = WIKI, id = "O1", ready = ".qv"): Promise<Locator> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}`);
  const item = page.locator(`#wikiWorkInbox .wiki-wi-item[data-wi-key$="#${id}"]`);
  // The lane it stands in may be folded.
  await expect(item).toHaveCount(1);
  await item.evaluate((el) => (el.closest("details")!.open = true));
  await item.locator(".wiki-wi-row").click();
  await expect(item.locator(ready)).toBeVisible();
  return item;
}

/** The steps that are filled, by number, after checking that both lists and both counts say the same. */
async function changed(c: Locator): Promise<string> {
  const seen = await c.evaluate((el) => {
    const shown = (l: string) => [...el.querySelectorAll<HTMLElement>(`[data-qv-list="${l}"]`)].filter((e) => e.checkVisibility()).map((e) => Number(e.getAttribute("data-qv-item")));
    const count = (l: string) => el.querySelector(`[data-qv-count="${l}"]`)!.textContent;
    const strip = [...el.querySelectorAll("[data-qv-step].qv-on")].map((e) => Number(e.getAttribute("data-qv-step"))).sort((a, b) => a - b);
    return { strip, on: shown("on"), off: shown("off"), counts: [count("on"), count("off")] };
  });
  expect(seen.on).toEqual(seen.strip);
  expect([...seen.on, ...seen.off].sort((a, b) => a - b)).toEqual(STEPS.map((_, i) => i));
  expect(seen.counts.map((s) => s!.match(/\d+/g)!.map(Number))).toEqual([[seen.on.length, STEPS.length], [seen.off.length, STEPS.length]]);
  return seen.strip.join(" ");
}
const shows = (c: Locator, want: string) => expect(async () => expect(await changed(c)).toBe(want)).toPass({ timeout: 5_000 });

/** Nothing on the page is wider than the window but the strip, in its own box. */
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("the ticks fill the steps, the button ticks what a row needs, and the answer is stored as before", async ({ page }) => {
  const c = await open(page);
  await shows(c, "1 2 3 7");
  await expect(c.locator(".qv-lane")).toHaveCount(3);
  // The word stands on the steps that change, and is seen on no other.
  for (const i of STEPS.keys()) await (i === 0 || (i > 3 && i !== 7) ? expect(step(c, i).locator(".qv-changed")).toBeHidden() : expect(step(c, i).locator(".qv-changed")).toBeVisible());
  await expect(c.locator('[data-qv-list="on"]:visible .qv-cause')).toHaveText(Array(4).fill("(changed by 1 Order form)"));
  await tick(c, 4).click();
  await shows(c, "1 2 3 6 7");
  await expect(c.locator(".qp-needs p")).toHaveText(["«5 Van» needs «4 Bigger oven», which is not ticked. Tick it too"]);
  await expect(c.getByRole("button", { name: "Tick it too: 4 Bigger oven", exact: true })).toHaveCount(1);
  await expect(c.locator(".q-save")).toBeEnabled();
  await c.locator("[data-qp-need]").click();
  await expect(tick(c, 3)).toBeFocused();
  await expect(tick(c, 3)).toHaveAttribute("aria-pressed", "true");
  await expect(c.locator(".qp-needs p")).toHaveCount(0);
  await tick(c, 0).click();
  await expect(c.locator(".qp-needs p")).toHaveText(["«5 Van» needs «1 Order form», which is not ticked. Tick it too"]);
  await shows(c, "3 6");
  // It is sent all the same.
  await c.locator(".q-save").click();
  await expect(c.locator(".q-edit")).toBeVisible();
  expect((await sql!`SELECT choice, body FROM wiki_answers WHERE wiki = ${WIKI}`).map((r) => ({ ...r }))).toEqual([{ choice: null, body: "My own mix: 4 Bigger oven · 5 Van" }]);
  await page.reload();
  await shows(c, "3 6");
  await expect(c.locator("[data-qp-need]")).toHaveCount(0);
  await expect(c.locator(".qp-needs")).toContainText("needs «1 Order form»");
});

test("a step lights its rows and a row its steps, by mouse and by keyboard, with focus seen", async ({ page }) => {
  const c = await open(page);
  const lit = () => c.evaluate((el) => [[...el.querySelectorAll(".qp-row.qv-lit")].map((e) => Number(e.getAttribute("data-qp-row"))), [...el.querySelectorAll("[data-qv-step].qv-lit")].map((e) => Number(e.getAttribute("data-qv-step"))).sort((a, b) => a - b)]);
  /** Its look, and the two colours as this theme has them. */
  const look = (el: Locator) => el.evaluate((e) => { const s = getComputedStyle(e); return { outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`, shadow: s.boxShadow }; });
  const accent = await page.evaluate(() => { const p = document.body.appendChild(document.createElement("i")); p.style.color = "var(--accent-light)"; const v = getComputedStyle(p).color; p.remove(); return v; });
  await page.mouse.move(0, 0);
  const [plainStep, plainRow] = [await look(step(c, 3)), await look(c.locator('[data-qp-row="3"]'))];
  expect([plainStep.shadow, plainRow.shadow]).toEqual(["none", "none"]);
  await step(c, 3).hover();
  expect(await lit()).toEqual([[0, 3], [3]]);
  expect((await look(step(c, 3))).shadow).toContain(accent);
  expect((await look(c.locator('[data-qp-row="3"]'))).shadow).not.toBe("none");
  await c.locator('[data-qp-row="0"] .qp-name').hover();
  expect(await lit()).toEqual([[0], [1, 2, 3, 7]]);
  await page.mouse.move(0, 0);
  // From the last tick, Tab goes to the strip, and it is one stop.
  await tick(c, 4).focus();
  expect(await lit()).toEqual([[4], [6]]);
  await page.keyboard.press("Tab");
  await expect(step(c, 0)).toBeFocused();
  expect((await look(step(c, 0))).outline).toBe(`solid 2px ${accent}`);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(step(c, 3)).toBeFocused();
  expect(await lit()).toEqual([[0, 3], [3]]);
  await page.keyboard.press("End");
  await expect(step(c, 8)).toBeFocused();
  // Who does it is still read, beside the step.
  const [who, last] = [(await c.locator(".qv-who").nth(1).boundingBox())!, (await step(c, 8).boundingBox())!];
  const strip = (await c.locator(".qv-strip").boundingBox())!;
  expect([who.x >= strip.x, who.x + who.width <= last.x, last.x + last.width <= strip.x + strip.width]).toEqual([true, true, true]);
  // Moving there scrolled the strip in its own box.
  expect(await c.locator(".qv-strip").evaluate((s) => s.scrollLeft > 0 || s.scrollWidth <= s.clientWidth)).toBe(true);
  await page.keyboard.press("Tab");
  await expect(c.locator('input[type=radio][value="A"]')).toBeFocused();
});

test("the table view holds both tables, and the picture comes back as it was; print shows the tables", async ({ page }) => {
  const c = await open(page);
  await tick(c, 1).click();
  await c.getByRole("button", { name: "Table", exact: true }).click();
  await expect(c.locator(".qv")).toBeHidden();
  await expect(c.locator(".vc-table table")).toHaveCount(2);
  await expect(c.locator(".vc-table")).toContainText("Queues at the till");
  await c.getByRole("button", { name: "Package" }).click();
  await shows(c, "0 1 2 3 7");
  await page.emulateMedia({ media: "print" });
  await expect(c.locator(".qv")).toBeHidden();
  await expect(c.locator(".vc-table table").nth(1)).toBeVisible();
});

test("a table that is no picture stands as a table with the reason under it", async ({ page }) => {
  await open(page);
  const c = cardOf(page, "O2");
  await expect(c.locator(".qv-why")).toHaveText("Shown as a table and not as a picture: the step «Drives the loaves out» names «9», which is no row of the package.");
  await expect(c.locator(".qv")).toHaveCount(0);
  await expect(c.locator(".qp-rows")).toBeVisible();
  await expect(c.getByRole("cell", { name: "Queues at the till" })).toBeVisible();
});

test("a wiki that takes no answers shows the recommended rows' steps, in every lens, and a press changes nothing", async ({ page }) => {
  for (const lens of ["all", "overview"]) {
    const c = await open(page, WIKI_RO, lens);
    await shows(c, "1 2 3 7");
    await tick(c, 1).click({ force: true });
    await shows(c, "1 2 3 7");
    await expect(c.locator("[data-qp-need]")).toHaveCount(0);
    await step(c, 5).hover();
    await expect(c.locator(".qp-row.qv-lit")).toHaveCount(1);
  }
});

test("Norwegian", async ({ page }) => {
  const c = await open(page, WIKI_NO);
  await expect(c.locator(".qv-title")).toHaveText("Ett besøk, steg for steg");
  await tick(c, 4).click();
  await expect(c.locator(".qp-needs p").first()).toHaveText("«5 Van» trenger «4 Bigger oven», som ikke er krysset av. Kryss av den også");
  await expect(c.locator(".qv")).toContainText("Blir som i dag");
  const b = await openBoard(page, WIKI_NO);
  await expect(b.locator(".qv-title")).toHaveText("Ett besøk, steg for steg");
  await expect(b.locator(".qt-hint")).toHaveText("Klikk i ruten foran en rad for å ta den med eller la den være, eller klikk på navnet på et svar. Det teller når du trykker «Answer» lenger ned.");
  await tick(b, 4).click();
  await expect(b.locator(".qp-needs p").first()).toHaveText("«5 Van» trenger «4 Bigger oven», som ikke er krysset av. Kryss av den også");
});

test("on the Your work board: the same picture, a tick fills the form, and the strip stays where it is", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const c = await openBoard(page);
  await shows(c, "1 2 3 7");
  const strip = c.locator(".qv-strip");
  const left = await strip.evaluate((s) => ((s.scrollLeft = 60), s.scrollLeft));
  await tick(c, 2).click();
  await shows(c, "1 2 3 5 7");
  await expect(c.locator('[data-wi-act="pick"][data-wi-choice="B"]')).toHaveAttribute("aria-pressed", "true");
  await tick(c, 0).click();
  await expect(c.locator("[data-wi-note]")).toHaveValue("My own mix: 3 Message\n");
  await expect.poll(() => strip.evaluate((s) => s.scrollLeft)).toBe(left);
  await expect(c.locator(".qp-needs p")).toHaveText(["«3 Message» needs «1 Order form», which is not ticked. Tick it too"]);
  await step(c, 5).hover();
  await expect(c.locator(".qp-row.qv-lit")).toHaveCount(1);
  await c.getByRole("button", { name: "Table", exact: true }).click();
  await expect(c.locator(".vc-table table")).toHaveCount(2);
  await expect(c.locator(".vc-table table").first()).toBeVisible();
  await c.getByRole("button", { name: "Package" }).click();
  expect(await sideways(page)).toBe(0);
  await c.locator('[data-wi-act="answer"]').click();
  await expect.poll(async () => (await sql!`SELECT choice, body FROM wiki_answers WHERE wiki = ${WIKI}`).map((r) => ({ ...r }))).toEqual([{ choice: null, body: "My own mix: 3 Message" }]);
});

test("on the board the strip stands where it was after every redraw of its card", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const c = await openBoard(page);
  const strip = c.locator(".qv-strip");
  const scrollTo = (x: number) => strip.evaluate((s, x) => ((s.scrollLeft = x), s.scrollLeft), x);
  let left = await scrollTo(60);
  expect(left).toBe(60);
  /** `act` draws the card anew, and the strip in it has not moved. */
  const redraws = async (what: string, act: () => Promise<unknown>) => {
    await c.locator("section.qp").evaluate((q) => q.setAttribute("data-old", ""));
    await act();
    await expect(c.locator("section.qp"), what).toBeVisible();
    await expect(c.locator("section.qp[data-old]"), what).toHaveCount(0);
    expect(await strip.evaluate((s) => s.scrollLeft), what).toBe(left);
  };
  const pick = (l: string) => c.locator(`[data-wi-act="pick"][data-wi-choice="${l}"]`);
  await redraws("a letter", () => pick("B").click());
  // Scrolled and pressed before the browser has said that it scrolled.
  left = 75;
  await redraws("a letter right after a scroll", () => c.evaluate((el) => {
    el.querySelector(".qv-strip")!.scrollLeft = 75;
    el.querySelector<HTMLElement>('[data-wi-act="pick"][data-wi-choice="A"]')!.click();
  }));
  await redraws("another tab and back", async () => {
    await page.locator("#wikiWorkTab-status").click();
    await page.locator("#wikiWorkTab-overview").click();
  });
  // Moved since the last draw, and leaving the start view draws nothing.
  left = await scrollTo(90);
  await redraws("another page and back", async () => {
    await c.locator('a[data-relpath]').last().click();
    await expect(cardOf(page)).toBeVisible();
    await page.goBack();
  });
  await redraws("a letter while the tables are shown", async () => {
    await c.getByRole("button", { name: "Table", exact: true }).click();
    await pick("A").click();
    await c.getByRole("button", { name: "Package" }).click();
  });
});

/** Press Answer, and hold its reply back: the card draws itself anew when the returned function gives it. */
async function answerHeld(page: Page, c: Locator, reply: { status: number; json: unknown }): Promise<() => void> {
  let give = () => {};
  const late = new Promise<void>((ok) => (give = ok));
  await page.route("**/api/wiki/answers", async (route) => {
    await late;
    await route.fulfill(reply);
  });
  await c.locator('[data-wi-act="answer"]').click();
  await expect(c.locator('[data-wi-act="answer"]')).toHaveText("Saving…");
  return give;
}

test("on the board the step with focus is the one Tab stops at after a redraw, and the strip has not moved", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const c = await openBoard(page);
  const strip = c.locator(".qv-strip");
  await tick(c, 2).click();
  const refuse = await answerHeld(page, c, { status: 500, json: { error: "try again" } });
  await step(c, 5).click();
  await expect(step(c, 5)).toBeFocused();
  const at = await strip.evaluate((s) => s.scrollLeft);
  refuse();
  await expect(c.locator(".wiki-wi-msg")).toContainText("try again");
  await expect(step(c, 5)).toBeFocused();
  expect(await strip.evaluate((s) => s.scrollLeft)).toBe(at);
  expect(await strip.evaluate((s) => [...s.querySelectorAll('[data-qv-step][tabindex="0"]')].map((e) => e.getAttribute("data-qv-step")))).toEqual(["5"]);
  await page.keyboard.press("Shift+Tab");
  await expect(tick(c, 4)).toBeFocused();
});

test("on the board a link in the list of changes keeps focus when the answer saved elsewhere puts its step in the other list", async ({ page }) => {
  const c = await openBoard(page, WIKI, "O6");
  const link = (list: string) => c.locator(`[data-qv-item="1"][data-qv-list="${list}"] a`);
  await tick(c, 1).click();
  const give = await answerHeld(page, c, { status: 409, json: { error: "there is an answer" } });
  const saved = await fetch(`${BASE}/api/wiki/answers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wiki: WIKI, relPath: REL, questionId: "O6", choice: null, body: "My own mix: 2 Board at the bus stop" }) });
  expect(saved.ok).toBe(true);
  await link("on").focus();
  give();
  await expect(link("on")).toBeHidden();
  await expect(link("off")).toBeFocused();
});

test("«Tick it too» leaves focus on a box that is seen, moved no more than it takes, on the page and on the board", async ({ page }) => {
  for (const where of ["page", "board"] as const) {
    await page.setViewportSize({ width: 390, height: 500 });
    const c = where === "page" ? await open(page) : await openBoard(page);
    const pane = page.locator(".wiki-article-wrap");
    const paneAt = () => pane.evaluate((p) => p.scrollTop);
    /** How far the box stands inside the pane, top and bottom, and if it is what the reader sees there. */
    const seen = (i: number) =>
      tick(c, i).evaluate((t) => {
        const [b, p] = [t.getBoundingClientRect(), t.closest(".wiki-article-wrap")!.getBoundingClientRect()];
        const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        return { hit: hit === t, top: Math.round(b.top - p.top), foot: Math.round(Math.min(p.bottom, innerHeight) - b.bottom) };
      });
    const press = async () => {
      await c.locator("[data-qp-need]").first().focus();
      await page.keyboard.press("Enter");
    };
    await tick(c, 0).click();
    await tick(c, 2).click();
    await c.locator("[data-qp-need]").evaluate((b) => b.scrollIntoView({ block: "start" }));
    expect((await seen(0)).top, where).toBeLessThan(0);
    await press();
    await expect(tick(c, 0)).toBeFocused();
    const at = await seen(0);
    expect(at, where).toMatchObject({ hit: true });
    expect(at.top, where).toBeGreaterThanOrEqual(4);
    expect(at.top, "no more than it takes").toBeLessThan(12);
    // In a window that shows both, nothing moves.
    await page.setViewportSize({ width: 390, height: 1200 });
    await tick(c, 0).click();
    await tick(c, 0).evaluate((t) => t.scrollIntoView({ block: "center" }));
    const before = await paneAt();
    await press();
    await expect(tick(c, 0)).toBeFocused();
    expect(await paneAt(), where).toBe(before);
  }
});

/** Where a step stands between its lane's name and the strip's right edge: how much of it is outside on each side. */
const cutOf = (c: Locator, i: number) =>
  step(c, i).evaluate((e) => {
    const [b, who, s] = [e.getBoundingClientRect(), e.parentElement!.querySelector(".qv-who")!.getBoundingClientRect(), e.closest(".qv-strip")!];
    return [Math.max(0, Math.round(who.right - b.left)), Math.max(0, Math.round(b.right - (s.getBoundingClientRect().left + s.clientLeft + s.clientWidth)))];
  });

test("a step that the keyboard moves to is seen whole, and only the strip moves, on the page and on the board", async ({ page }) => {
  for (const where of ["page", "board"] as const) {
    await page.setViewportSize({ width: 1280, height: 900 });
    const c = where === "page" ? await open(page) : await openBoard(page);
    const strip = c.locator(".qv-strip");
    // The strip's last lane goes under the window's foot: the page could move to show more of it.
    await strip.evaluate((s) => {
      const pane = s.closest(".wiki-article-wrap")!;
      pane.scrollTop += s.getBoundingClientRect().bottom - Math.min(innerHeight, pane.getBoundingClientRect().bottom) - 30;
    });
    const at = () => page.locator(".wiki-article-wrap").evaluate((p) => [p.scrollTop, p.scrollLeft, scrollX, scrollY]);
    const before = await at();
    await tick(c, 4).evaluate((t) => t.focus({ preventScroll: true }));
    await page.keyboard.press("Tab");
    await expect(step(c, 0)).toBeFocused();
    const there = STEPS.map((_, i) => i);
    const cut: string[] = [];
    for (const [key, to] of [["ArrowRight", there.slice(1)], ["ArrowLeft", there.slice(0, -1).reverse()]] as const) {
      for (const i of to) {
        await page.keyboard.press(key);
        await expect(step(c, i)).toBeFocused();
        const by = await cutOf(c, i);
        if (by.some((px) => px > 0)) cut.push(`${key} to ${i}: ${by.join(" and ")} px outside`);
      }
    }
    expect(cut, where).toEqual([]);
    expect(await at(), where).toEqual(before);
    // A lane under the window's foot is another matter: there the page moves, so focus is seen.
    await page.locator(".wiki-article-wrap").evaluate((p) => { p.scrollTop -= 60; });
    const low = await at();
    await step(c, 5).evaluate((e) => (e as HTMLElement).focus({ preventScroll: true }));
    await page.keyboard.press("ArrowRight");
    await expect(step(c, 6)).toBeInViewport({ ratio: 0.9 });
    expect((await at())[0], where).toBeGreaterThan(low[0]!);
    // Tab goes back to a step that was scrolled halfway out of sight since.
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+Tab");
    await strip.evaluate((s) => {
      s.scrollLeft -= s.getBoundingClientRect().right - s.querySelector('[data-qv-step="8"]')!.getBoundingClientRect().right + 50;
    });
    expect((await cutOf(c, 8))[1], where).toBeGreaterThan(20);
    await page.keyboard.press("Tab");
    await expect(step(c, 8)).toBeFocused();
    await expect.poll(() => cutOf(c, 8), where).toEqual([0, 0]);
    // A press with the mouse moves nothing: the step would slip away from under the pointer.
    await strip.evaluate((s) => { s.scrollLeft = 0; });
    const half = (await Promise.all(there.map(async (i) => ({ i, by: await cutOf(c, i) })))).find(({ by }) => by[1]! > 0 && by[1]! < 80)!.i;
    await step(c, half).click({ position: { x: 5, y: 5 } });
    await expect(step(c, half)).toBeFocused();
    expect(await strip.evaluate((s) => s.scrollLeft), where).toBe(0);
    // A step wider than the room shows its start.
    await step(c, half + 1).evaluate((e) => { (e as HTMLElement).style.minWidth = "900px"; });
    await page.keyboard.press("ArrowRight");
    const [left, right] = await cutOf(c, half + 1);
    expect([left, right! > 0], where).toEqual([0, true]);
    expect(await step(c, half + 1).evaluate((e) => e.getBoundingClientRect().left - e.parentElement!.querySelector(".qv-who")!.getBoundingClientRect().right), where).toBeLessThan(40);
  }
});

test("a lane's name is broken inside a word only when the word is wider than the names may be, and short words get the room they had", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const where of ["page", "board"] as const) {
    const c = where === "page" ? await open(page) : await openBoard(page);
    // More steps than there is room for, so nothing is left over for the names.
    expect(await c.locator(".qv-strip").evaluate((s) => s.scrollWidth > s.clientWidth), where).toBe(true);
    /** The lines its name stands on, what sticks out of its box, and if it stands in the middle of the lane. */
    const drawn = (name: string) => c.locator(".qv-who").nth(1).evaluate((e, name) => {
      e.textContent = name;
      const [text, box] = [document.createRange(), e.getBoundingClientRect()];
      text.selectNodeContents(e);
      const at = text.getBoundingClientRect();
      return { lines: new Set([...text.getClientRects()].map((r) => Math.round(r.top))).size, out: e.scrollWidth - e.clientWidth, middle: Math.abs(at.top + at.bottom - box.top - box.bottom) < 3 };
    }, name);
    expect(await drawn("Teammate"), where).toEqual({ lines: 1, out: 0, middle: true });
    expect(await drawn("Bakery's teammate"), where).toEqual({ lines: 2, out: 0, middle: true });
    const { lines, ...long } = await drawn("Loafdeliverycoordinatorinchief");
    expect(lines, where).toBeGreaterThan(1);
    expect(long, where).toEqual({ out: 0, middle: true });
    // Short words do not squeeze a name of many of them.
    const widths = await c.locator(".qv-who").evaluateAll((all) => {
      all.forEach((e, i) => (e.textContent = ["You", "The bot", "One of us on duty"][i]!));
      return all.map((e) => e.getBoundingClientRect().width);
    });
    expect(Math.min(...widths), where).toBeGreaterThanOrEqual(72);
    // With room left over, short names take that and no more, and a name of many words stands on one line.
    await c.locator(".qv-strip").evaluate((s) => { (s as HTMLElement).style.width = "3000px"; });
    const short = await c.locator(".qv-who").evaluateAll((all) => {
      all.forEach((e, i) => (e.textContent = ["You", "Bot", "Me"][i]!));
      return all.map((e) => e.getBoundingClientRect().width);
    });
    expect(Math.max(...short), where).toBeCloseTo(72, 1);
    expect((await drawn("One of us on duty")).lines, where).toBe(1);
  }
});

test("a step the browser itself scrolls to does not stop under its lane's name", async ({ page }) => {
  const c = await open(page);
  await c.locator(".qv-strip").evaluate((s) => { s.scrollLeft = 9999; });
  // As a search in the page does.
  await step(c, 1).evaluate((e) => e.scrollIntoView({ block: "nearest", inline: "nearest" }));
  expect(await cutOf(c, 1)).toEqual([0, 0]);
});

type Point = [x: number, y: number];
/** The strip's colours at points of the window, as painted. */
async function painted(strip: Locator, points: Point[]): Promise<number[][]> {
  const png = `data:image/png;base64,${(await strip.screenshot()).toString("base64")}`;
  return strip.evaluate(async (s, { png, points }) => {
    const img = new Image();
    img.src = png;
    await img.decode();
    const cv = document.createElement("canvas");
    [cv.width, cv.height] = [img.width, img.height];
    const g = cv.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const box = s.getBoundingClientRect();
    // The picture begins on a whole pixel, left of and above a strip that stands between two.
    const [left, top] = [box.left, box.top].map((v) => Math.floor(v + 1e-3));
    return points.map(([x, y]) => [...g.getImageData(Math.floor((x - left!) * devicePixelRatio), Math.floor((y - top!) * devicePixelRatio), 1, 1).data].slice(0, 3));
  }, { png, points });
}
const apart = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));

/** On each side of the steps, if the strip's edge is shaded: any of its colours across the shadow's 12 px, in the lanes' padding where no step stands, against the plain strip's. */
async function shaded(c: Locator): Promise<boolean[]> {
  const strip = c.locator(".qv-strip");
  const lanes = await strip.evaluate((s) => {
    const right = s.getBoundingClientRect().left + s.clientLeft + s.clientWidth;
    return [...s.querySelectorAll(".qv-lane")].map((lane) => ({ y: lane.getBoundingClientRect().bottom - 1.5, who: lane.querySelector(".qv-who")!.getBoundingClientRect().toJSON() as DOMRect, right }));
  });
  const across = [1.5, 3.5, 5.5, 7.5, 9.5];
  const points = lanes.flatMap(({ y, who, right }) => [[who.left + 3, y], ...across.map((x) => [who.right + x, y]), ...across.map((x) => [right - x, y])] as Point[]);
  const at = await painted(strip, points);
  const each = 1 + 2 * across.length;
  return [0, 1].map((side) => lanes.every((_, l) => across.some((_, k) => apart(at[l * each]!, at[l * each + 1 + side * across.length + k]!) >= 12)));
}

/** With a step under the shadow at one edge: how much darker or lighter the step is there than beside it, and which step a press there reaches. */
async function underShadow(c: Locator, i: number, side: "left" | "right"): Promise<{ apart: number; hit: string | null }> {
  const strip = c.locator(".qv-strip");
  const { x, beside, y } = await strip.evaluate((s, { i, side }) => {
    const step = s.querySelector(`[data-qv-step="${i}"]`)!;
    const who = step.parentElement!.querySelector(".qv-who")!;
    const right = () => s.getBoundingClientRect().left + s.clientLeft + s.clientWidth;
    // Half of the step stands inside the edge.
    const [b, edge] = [step.getBoundingClientRect(), side === "left" ? who.getBoundingClientRect().right : right()];
    s.scrollLeft += (b.left + b.right) / 2 - edge;
    // Between the step's border and its text.
    const [now, inward] = [step.getBoundingClientRect(), side === "left" ? 1 : -1];
    return { x: edge + 3 * inward, beside: edge + 22 * inward, y: now.top + 4 };
  }, { i, side });
  const [under, plain] = await painted(strip, [[x, y], [beside, y]]);
  const hit = await c.page().evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest("[data-qv-step]")?.getAttribute("data-qv-step") ?? null, [x, y]);
  return { apart: apart(under!, plain!), hit };
}

for (const scheme of ["light", "dark"] as const) {
  test(`an edge of the strip that hides steps is shaded, and no other, in the ${scheme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const where of ["page", "board"] as const) {
      const c = where === "page" ? await open(page) : await openBoard(page);
      const strip = c.locator(".qv-strip");
      const scrollTo = (x: number) => strip.evaluate((s, x) => { s.scrollLeft = x; }, x);
      await expect.poll(() => shaded(c), `${where}, at the start`).toEqual([false, true]);
      await scrollTo(150);
      await expect.poll(() => shaded(c), `${where}, between`).toEqual([true, true]);
      // It lies over the steps, and a press goes through it.
      for (const [i, side] of [[6, "right"], [2, "left"]] as const) {
        const under = await underShadow(c, i, side);
        expect(under.apart, `${where}, over step ${i}`).toBeGreaterThanOrEqual(12);
        expect(under.hit, `${where}, a press at the ${side} edge`).toBe(String(i));
      }
      await scrollTo(150);
      await page.emulateMedia({ colorScheme: scheme, forcedColors: "active" });
      await expect.poll(() => shaded(c), `${where}, with forced colours`).toEqual([false, false]);
      await page.emulateMedia({ colorScheme: scheme, forcedColors: "none" });
      await scrollTo(9999);
      await expect.poll(() => shaded(c), `${where}, at the end`).toEqual([true, false]);
      // Three steps fit, and hide nothing.
      await strip.evaluate((s) => {
        (s as HTMLElement).style.setProperty("--qv-n", "3");
        s.querySelectorAll<HTMLElement>("[data-qv-step]").forEach((e) => { if (Number(e.dataset.qvStep) > 2) e.style.display = "none"; });
      });
      expect(await strip.evaluate((s) => s.scrollWidth - s.clientWidth), where).toBe(0);
      await expect.poll(() => shaded(c), `${where}, when all of it is seen`).toEqual([false, false]);
    }
  });
}

test("on the board a picture stands as close to the text around it as a table on a card without one", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  /** Above the question, above and under the picture or table, and under the last text. */
  const gaps = async (id: string, ready: string) =>
    (await openBoard(page, WIKI, id, ready)).locator(".wiki-wi-rendered").first().evaluate((box) => {
      const block = box.querySelector("section.qp, table")!;
      const texts = [...box.childNodes].filter((n) => n !== block && n.textContent!.trim()).map((n) => {
        const r = document.createRange();
        r.selectNodeContents(n);
        return [...r.getClientRects()].filter((x) => x.width > 1);
      });
      const [b, t] = [box.getBoundingClientRect(), block.getBoundingClientRect()];
      const above = texts.filter((r) => r[0]!.top < t.top).flat();
      const under = texts.filter((r) => r[0]!.top >= t.bottom).flat();
      return [Math.min(...above.map((r) => r.top)) - b.top, t.top - Math.max(...above.map((r) => r.bottom)), Math.min(...under.map((r) => r.top)) - t.bottom, b.bottom - Math.max(...under.map((r) => r.bottom))];
    });
  const plain = await gaps("O9", ".wiki-wi-rendered table");
  const picture = await gaps("O1", ".qv");
  // The picture is a box with a border, and keeps the room it has on the page above it.
  const own = [0, 13, 0, 0];
  expect(picture.map((px, i) => Math.abs(px - plain[i]! - own[i]!) <= 2), `${picture} against ${plain}`).toEqual([true, true, true, true]);
});

/** A picture of a whole board card, with `VISIT_SHOTS` set. */
async function boardShot(page: Page, c: Locator, name: string): Promise<void> {
  if (!process.env.VISIT_SHOTS) return;
  const size = page.viewportSize()!;
  await page.setViewportSize({ ...size, height: 3600 });
  await c.screenshot({ path: path.join(process.env.VISIT_SHOTS, `${name}.png`) });
  await page.setViewportSize(size);
}

test("on the board a card that does not split shows its picture in full height, and long text keeps its box", async ({ page }) => {
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    const c = await openBoard(page, WIKI, "O3");
    await expect(c.locator(".wiki-wi-choice")).toHaveCount(0);
    const cut = () => c.locator("section.qp").evaluate((q) => {
      const out: string[] = [];
      for (let e = q.parentElement; e && !e.classList.contains("wiki-wi-detail"); e = e.parentElement) if (e.scrollHeight > e.clientHeight + 1 || getComputedStyle(e).maxHeight !== "none") out.push(e.className);
      return out;
    });
    await expect.poll(cut, `${width}`).toEqual([]);
    await tick(c, 1).click();
    await shows(c, "0 1 2 3 7");
    expect(await sideways(page), `${width}`).toBe(0);
    const long = await openBoard(page, WIKI, "O5", ".wiki-wi-body");
    await expect.poll(() => long.locator(".wiki-wi-body").evaluate((b) => [b.clientHeight <= 240, b.scrollHeight > b.clientHeight]), `${width}`).toEqual([true, true]);
  }
});

test("on the board a line and the pointer say what can be pressed: the box, an answer's name and «Tick it too», not the row", async ({ page }) => {
  const c = await openBoard(page);
  await expect(c.locator(".qt-hint")).toBeVisible();
  await expect(c.locator(".qt-hint")).toHaveText("Click the box in front of a row to tick it or leave it out, or click an answer's name. It counts when you press «Answer» further down.");
  await tick(c, 4).click();
  // Read again until it holds: the card can be drawn anew at any time, and an element that left it has no style.
  const look = (el: Locator) => el.evaluate((e) => { const s = getComputedStyle(e); return e.isConnected ? [s.borderTopColor, s.textDecorationLine, s.backgroundColor].join() : null; });
  /** Its look with the pointer elsewhere, and then the pointer over it. */
  const over = async (el: Locator) => {
    await page.mouse.move(0, 0);
    await expect.poll(() => look(el)).not.toBeNull();
    const before = await look(el);
    await el.hover();
    return before;
  };
  for (const sel of ['[data-qp-row="1"] .qp-tick', '[data-qp-row="0"] .qp-tick', '[data-qt-choice="B"] .qt-pick', "[data-qp-need]"]) {
    const el = c.locator(sel).first();
    const before = await over(el);
    await expect(el, sel).toHaveCSS("cursor", "pointer");
    await expect.poll(async () => { const now = await look(el); return now !== null && now !== before; }, sel).toBe(true);
  }
  const box = c.locator('[data-qt-choice="B"]');
  const before = await over(box);
  await expect.poll(() => look(box)).toBe(before);
  await c.locator('[data-qp-row="1"] .qp-price').hover();
  await expect(c.locator('[data-qp-row="1"]')).toHaveCSS("cursor", "auto");
  await c.locator('[data-wi-act="answer"]').click();
  await expect(c.locator(".qt-hint")).toBeHidden();
  await expect(tick(c, 1)).toHaveCSS("cursor", "default");
});

test("a wrong need and a second visit are said on the page and on the board, and the rest still works", async ({ page }) => {
  await open(page);
  for (const at of [(id: string) => Promise.resolve(cardOf(page, id)), (id: string) => openBoard(page, WIKI, id, ".qv-why")]) {
    const need = await at("O7");
    await expect(need.locator(".qv-why")).toHaveText("The row «5 Van» needs «9», which is no row of the package.");
    await tick(need, 4).click();
    await expect(need.locator(".qp-needs p")).toHaveText(["«5 Van» needs «4 Bigger oven», which is not ticked. Tick it too"]);
    const second = await at("O8");
    await expect(second.locator(".qv")).toBeVisible();
    await expect(second.locator(".qv-why")).toHaveText("Shown as a table and not as a picture: this card already has a visit, so this table is not drawn.");
    await expect(async () => {
      const [table, why] = [(await second.locator("table:visible").last().boundingBox())!, (await second.locator(".qv-why").boundingBox())!];
      expect(why.y - (table.y + table.height), "the sentence is right under the second table").toBeLessThan(24);
      expect(table.height, "and the table is seen").toBeGreaterThan(200);
    }).toPass({ timeout: 5_000 });
  }
});

for (const scheme of ["light", "dark"] as const) {
  test(`what a row needs, and why a visit is not drawn, read on the board in the ${scheme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      const needs = await openBoard(page, WIKI, "O4", ".qp-rows");
      await expect(needs.locator(".qv")).toHaveCount(0);
      await tick(needs, 4).click();
      await expect(needs.locator(".qp-needs p")).toHaveText(["«5 Van» needs «4 Bigger oven», which is not ticked. Tick it too"]);
      await expect.poll(() => paintedContrast(needs.locator(".qt-hint"))).toBeGreaterThanOrEqual(4.5);
      await boardShot(page, needs, `needs-${width}-${scheme}`);
      const broken = await openBoard(page, WIKI, "O2", ".qv-why");
      await expect(broken.locator(".qv-why")).toHaveText("Shown as a table and not as a picture: the step «Drives the loaves out» names «9», which is no row of the package.");
      await expect(broken.getByRole("cell", { name: "Queues at the till" })).toBeVisible();
      await expect.poll(() => paintedContrast(broken.locator(".qv-why"))).toBeGreaterThanOrEqual(4.5);
      await expect(async () => {
        const [table, why] = [(await broken.locator("table:visible").last().boundingBox())!, (await broken.locator(".qv-why").boundingBox())!];
        expect(why.y - (table.y + table.height), "the sentence is right under its table").toBeLessThan(24);
      }).toPass({ timeout: 5_000 });
      expect(await sideways(page), `${width}`).toBe(0);
      await boardShot(page, broken, `broken-${width}-${scheme}`);
      await boardShot(page, await openBoard(page, WIKI, "O3"), `unsplit-${width}-${scheme}`);
      await boardShot(page, await openBoard(page), `split-${width}-${scheme}`);
    }
  });
  test(`fits and reads at 1440, 1280 and 390 px in the ${scheme} theme, on the page and on the board`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: scheme });
    const shots = process.env.VISIT_SHOTS;
    const shot = async (c: Locator, name: string) => {
      if (!shots) return;
      await page.mouse.move(0, 0);
      // The reader scrolls in a pane of its own: only a window as high as the card shows all of it.
      const size = page.viewportSize()!;
      await page.setViewportSize({ ...size, height: 3200 });
      await c.locator("section.qp").screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
      await page.setViewportSize(size);
    };
    for (const [width, height] of [[1440, 900], [1280, 800], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      for (const where of ["page", "board"] as const) {
        const c = where === "page" ? await open(page) : await openBoard(page);
        const at = `${where}-${width}`;
        await shot(c, `${at}-start`);
        await tick(c, 0).click();
        await shows(c, "");
        await expect(c.locator("[data-qv-none]:not([hidden])")).toHaveCount(1);
        await shot(c, `${at}-none`);
        await tick(c, 4).click();
        await expect(c.locator(".qp-needs p")).toHaveCount(2);
        await step(c, 6).evaluate((e) => (e as HTMLElement).focus());
        await shot(c, `${at}-some`);
        for (const sel of [".qv-title", ".qv-h", ".qv-now", ".qv-was", ".qv-cause", ".qp-needs p", ".qp-add", ".qv-step.qv-on .qv-name", ".qv-step:not(.qv-on) .qv-name", ".qv-who"]) {
          const el = c.locator(`${sel}:visible`).first();
          if (width === 390 && (sel.startsWith(".qv-step") || sel === ".qv-who")) continue;
          await expect.poll(() => paintedContrast(el), `${sel} ${at}`).toBeGreaterThanOrEqual(4.5);
        }
        for (const i of [0, 1, 2, 3]) await tick(c, i).click();
        await shows(c, "0 1 2 3 5 6 7");
        // Seen: the rows' numbers. Read out: their names too, and nothing is wider for it.
        const bakes = c.locator('[data-qv-item="3"][data-qv-list="on"] .qv-cause');
        await expect(bakes).toHaveText("(changed by 1 Order form, 4 Bigger oven)");
        expect(await bakes.locator(".qv-unseen").evaluateAll((all) => all.map((e) => [e.getBoundingClientRect().width, getComputedStyle(e).clipPath])), at).toEqual([[1, "inset(50%)"], [1, "inset(50%)"]]);
        await shot(c, `${at}-all`);
        expect(await sideways(page), at).toBe(0);
        const wide = await c.locator("section.qp").evaluate((q) => [...q.querySelectorAll("*")].filter((x) => x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).display !== "inline" && getComputedStyle(x).position !== "absolute" && !x.closest(".vc-table")).map((x) => x.getAttribute("class")));
        expect(wide.filter((k) => k !== "qv-strip"), at).toEqual([]);
        if (width === 390) await expect(c.locator(".qv-strip")).toBeHidden();
        else await expect(c.locator(".qv-strip")).toBeVisible();
      }
    }
  });
}
