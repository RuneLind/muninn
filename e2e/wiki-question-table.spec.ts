/**
 * A question card's answers side by side (`src/format/question-table-view.ts`)
 * in the /wiki reader: a real muninn and the real test database.
 *
 * What a unit test cannot show: a click or a key press on a box picks that
 * answer in the form and the saved answer is the one the form would have saved;
 * the picture reads the saved answer after that and the form again under Edit;
 * boxes stand side by side in the article column and wrap in a narrow window;
 * the words read at 4.5:1 in both themes; the table button swaps the two; and a
 * wiki that takes no answers draws the boxes and never fetches.
 *
 * Synthetic fixtures only: an invented allotment garden. Rows are deleted by
 * wiki name before and after. ENV PREREQUISITE: `bun run db:setup:test`.
 */

import { test, expect, type Locator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { paintedContrast } from "./contrast.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("wiki-question-table");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-question-table";
const WIKI_NO = "e2e-question-table-no";
const WIKI_RO = "e2e-question-table-ro";
const REL = "plans/garden.mdx";
const REL_PIPES = "plans/pipes.mdx";

const card = (id: string, extra = "") => `<Question id="${id}" choices="A|B">

**Should we move the tomatoes into the greenhouse?** Example: the bed by the fence, which floods in May.

| What | Before | A | B |
|---|---|---|---|
| The bed by the fence | tomatoes | tomatoes | herbs |
| The greenhouse | empty | empty | tomatoes |
| Work in spring | | one afternoon of digging | a weekend of building shelves |

- **A — Leave them outside:** nothing to build, and a wet May can take the plants.
- **B — Move them in:** more work once, and the plants stay dry.

**Recommendation: B.** The flood came three of the last four years.
${extra}
</Question>
`;

const PAGE = `---
title: Garden plan
type: plan
---

# Garden plan

${card("O1")}
${card("O2")}
${card("O3")}
<Question id="O4" choices="A|B|C">

**Which tools do we buy?**

| What | A | B | C |
|---|---|---|---|
| A spade | ✓ | ✓ | ✓ |
| A wheelbarrow | | ✓ | ✓ |
| A small tractor | | | ✓ |

- **A — Only the spade:** cheap.
- **B — Spade and barrow:** enough for us.
- **C — Everything:** for a field.

</Question>

<Question id="O5" choices="A|B">

**Which bundle?**

| What | A | B | Price |
|---|---|---|---|
| A spade | ✓ | ✓ | $20–30 |
| A wheelbarrow | | ✓ | $60–90 |
| **Both** | | | $80–120 |

</Question>
`;

/** Longer cells to select in, and a word the page explains. */
const PAGE_PIPES = `---
title: Pipes
type: plan
---

## Joining the pipes

<Question id="O1" choices="A|B">

**How do we join the two pipes?**

| What | Before | A | B |
|---|---|---|---|
| The joint by the wall | loose and dripping | uses the flange from the shed | is glued for good |
| Work | none | an hour with a spanner | an afternoon of drying |

</Question>

The flange has four holes.

<Glossary>

- **flange:** the flat rim at the end of a pipe

</Glossary>
`;

/** Norwegian, prose after the list of answers, no recommendation. */
const PAGE_NO = `---
title: Hageplan
type: plan
---

<Question id="O1" choices="A|B">

**Skal vi flytte tomatene inn?**

| Hva | Før | A | B |
|---|---|---|---|
| Bedet ved gjerdet | tomater | tomater | urter |
| Drivhuset | tomt | tomt | tomater |

- **A — La dem stå ute:** ingenting å bygge.
- **B — Flytt dem inn:** mer arbeid én gang.

Vi kan ombestemme oss til våren.

</Question>
`;

let server: ChildProcess | undefined;
let base = "";
let sql: postgres.Sql | undefined;
const deleteRows = () => sql!`DELETE FROM wiki_answers WHERE wiki IN (${WIKI}, ${WIKI_NO}, ${WIKI_RO})`;

test.beforeAll(async ({}, info) => {
  info.setTimeout(90_000);
  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  await sql.unsafe(readFileSync(path.join(REPO_ROOT, "db/migrations/082-wiki-answers.sql"), "utf8"));
  await deleteRows();
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-question-table-"));
  for (const [dir, page] of [["a", PAGE], ["ro", PAGE], ["no", PAGE_NO]] as const) {
    await mkdir(path.join(base, dir, "plans"), { recursive: true });
    await writeFile(path.join(base, dir, REL), page, "utf8");
  }
  await writeFile(path.join(base, "a", REL_PIPES), PAGE_PIPES, "utf8");
  await writeFile(path.join(base, "no", ".wiki-reader.json"), JSON.stringify({ language: "no" }), "utf8");
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${path.join(base, "a")},${WIKI_NO}=${path.join(base, "no")},${WIKI_RO}=${path.join(base, "ro")}`,
      WIKI_ANSWER_WIKIS: `${WIKI},${WIKI_NO}`,
      WIKI_ANSWER_OWNER: "Kari Nordmann",
    },
    stdio: "ignore",
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (sql) await deleteRows();
  await sql?.end();
  if (base) await rm(base, { recursive: true, force: true });
});

const cardOf = (page: Page, id: string) => page.locator(`section.question[data-question-id="${id}"]`);
const box = (c: Locator, letter: string) => c.locator(`.qt-answer[data-qt-choice="${letter}"]`);
const pick = (c: Locator, letter: string) => box(c, letter).locator("button.qt-pick");

async function open(page: Page, wiki = WIKI, ready = ".qt-live", rel = REL): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(rel)}&lens=all`);
  await expect(page.locator(`.wiki-article ${ready}`).first()).toBeVisible();
}

async function expectMarked(c: Locator, letter: string | null, words = ""): Promise<void> {
  await expect(c.locator(".qt-chosen")).toHaveCount(letter === null ? 0 : 1);
  await expect(c.locator('.qt-pick[aria-pressed="true"]')).toHaveCount(letter === null ? 0 : 1);
  if (letter === null) return;
  await expect(pick(c, letter)).toHaveAttribute("aria-pressed", "true");
  await expect(box(c, letter).locator(".qt-you")).toHaveText(words);
}

test("a click on a box picks that answer in the form, and saves the same answer", async ({ page }) => {
  await deleteRows();
  await open(page);
  const c = cardOf(page, "O1");
  await expectMarked(c, null);
  await expect(c.locator("input[type=radio]:checked")).toHaveCount(0);

  await box(c, "A").locator(".qt-val").first().click();
  await expect(c.locator('input[type=radio][value="A"]')).toBeChecked();
  await expectMarked(c, "A", "Your choice");
  // The form leads too, and Clear choice empties both.
  await c.locator('input[type=radio][value="B"]').check();
  await expectMarked(c, "B", "Your choice");
  await c.locator(".q-clear-choice").click();
  await expectMarked(c, null);

  await pick(c, "A").click();
  await c.locator(".q-save").click();
  await expect(c.locator(".q-edit")).toBeVisible();
  await expectMarked(c, "A", "Your answer");
  await expect(pick(c, "B")).toHaveAttribute("aria-disabled", "true");
  await box(c, "B").locator(".qt-val").first().click();
  await expectMarked(c, "A", "Your answer");

  // The same answer picked in the form of another card.
  const other = cardOf(page, "O2");
  await other.locator('input[type=radio][value="A"]').check();
  await other.locator(".q-save").click();
  await expect(other.locator(".q-edit")).toBeVisible();
  const rows = await sql!`SELECT question_id, choice, body, question_hash FROM wiki_answers WHERE wiki = ${WIKI} ORDER BY question_id`;
  expect(rows.map((r) => ({ ...r }))).toEqual([
    { question_id: "O1", choice: "A", body: "", question_hash: rows[1]!.question_hash },
    { question_id: "O2", choice: "A", body: "", question_hash: rows[1]!.question_hash },
  ]);

  // Edit: the form again, and Cancel goes back to the saved answer.
  await c.locator(".q-edit").click();
  await expectMarked(c, "A", "Your choice");
  await box(c, "B").click();
  await expectMarked(c, "B", "Your choice");
  await expect(c.locator('input[type=radio][value="B"]')).toBeChecked();
  await c.locator(".q-cancel").click();
  await expectMarked(c, "A", "Your answer");

  await page.reload();
  await expectMarked(cardOf(page, "O1"), "A", "Your answer");
});

test("answered in another tab: a click counts only once that answer is on screen", async ({ page }) => {
  await sql!`DELETE FROM wiki_answers WHERE wiki = ${WIKI} AND question_id = 'O3'`;
  await open(page);
  const c = cardOf(page, "O3");
  await pick(c, "B").click();
  const other = await page.request.post(`${BASE}/api/wiki/answers`, { data: { wiki: WIKI, relPath: REL, questionId: "O3", choice: "A", body: "" } });
  expect(other.status()).toBe(201);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let posts = 0;
  page.on("request", (r) => void (r.method() === "POST" && r.url().endsWith("/api/wiki/answers") && posts++));
  await page.route("**/api/wiki/answers?**", async (route) => { await held; await route.continue(); });
  const refused = page.waitForResponse((r) => r.request().method() === "POST" && r.status() === 409);
  const reload = page.waitForRequest((r) => r.method() === "GET" && r.url().includes("/api/wiki/answers?"));
  await c.locator(".q-save").click();
  await refused;
  await reload;
  await box(c, "A").locator(".qt-val").first().click();
  await expectMarked(c, "B", "Your choice");
  await expect(c.locator(".q-save")).toBeDisabled();
  await expect(c.locator(".qt-live")).toHaveCount(0);
  release();
  await expect(c.locator("form.q-composer-edit")).toBeVisible();
  await expectMarked(c, "B", "Your choice");
  await pick(c, "A").click();
  await expectMarked(c, "A", "Your choice");
  expect(posts).toBe(1);
  await sql!`DELETE FROM wiki_answers WHERE wiki = ${WIKI} AND question_id = 'O3'`;
});

/** The viewer's answer to O3 as another tab saves it: new, or the next version. */
async function elsewhere(page: Page, body: string, edit?: { answerId: string; version: number }) {
  const res = await page.request.post(`${BASE}/api/wiki/answers`, {
    data: { wiki: WIKI, relPath: REL, questionId: "O3", choice: "A", body, ...(edit ? { answerId: edit.answerId, baseVersion: edit.version } : {}) },
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { answerId: string; version: number };
}
const versionsOfO3 = async () =>
  (await sql!`SELECT version, choice, body FROM wiki_answers WHERE wiki = ${WIKI} AND question_id = 'O3' ORDER BY version`).map((r) => ({ ...r }));

test("answered in another tab, and the answers do not load: Load again brings the answer, and the typed text is its edit", async ({ page }) => {
  await sql!`DELETE FROM wiki_answers WHERE wiki = ${WIKI} AND question_id = 'O3'`;
  await open(page);
  const c = cardOf(page, "O3");
  await pick(c, "B").click();
  await c.locator("textarea.q-text").fill("before the frost");
  await elsewhere(page, "in June");
  await page.route("**/api/wiki/answers?**", (route) => route.abort(), { times: 1 });
  await c.locator(".q-save").click();
  await expect(c.locator(".q-retry")).toBeVisible();
  await expectMarked(c, "B", "Your choice");
  await c.locator(".q-retry").click();
  await expect(c.locator("form.q-composer-edit")).toBeVisible();
  await expect(c.locator(".q-answers")).toContainText("in June");
  await expect(c.locator("textarea.q-text")).toHaveValue("before the frost");
  await expect(c.locator(".q-msg")).toContainText("You already answered this question");
  await expectMarked(c, "B", "Your choice");
  await c.locator(".q-save").click();
  await expectMarked(c, "B", "Your answer");
  await expect(c.locator(".q-msg")).toHaveCount(0);
  expect(await versionsOfO3()).toEqual([{ version: 1, choice: "A", body: "in June" }, { version: 2, choice: "B", body: "before the frost" }]);
  await sql!`DELETE FROM wiki_answers WHERE wiki = ${WIKI} AND question_id = 'O3'`;
});

test("answered and changed in another tab: the version on screen is not the one a refused save names", async ({ page }) => {
  await deleteRows();
  await open(page);
  const c = cardOf(page, "O3");
  await pick(c, "B").click();
  await c.locator("textarea.q-text").fill("before the frost");
  const first = await elsewhere(page, "in June");
  // O3's save waits on the way out while a save of O2 loads the answers.
  let send!: () => void;
  const sent = new Promise<void>((r) => (send = r));
  await page.route("**/api/wiki/answers", async (route) => {
    if (route.request().postDataJSON()?.questionId === "O3") await sent;
    await route.continue();
  });
  await c.locator(".q-save").click();
  await pick(cardOf(page, "O2"), "A").click();
  await cardOf(page, "O2").locator(".q-save").click();
  await expect(c.locator(".q-answers")).toContainText("in June");
  await elsewhere(page, "in July", first);
  let load!: () => void;
  const loaded = new Promise<void>((r) => (load = r));
  await page.route("**/api/wiki/answers?**", async (route) => { await loaded; await route.continue(); });
  const refused = page.waitForResponse((r) => r.request().method() === "POST" && r.status() === 409);
  const reload = page.waitForRequest((r) => r.method() === "GET" && r.url().includes("/api/wiki/answers?"));
  send();
  await refused;
  await reload;
  await expectMarked(c, "B", "Your choice");
  await expect(c.locator(".q-save")).toBeDisabled();
  await expect(c.locator(".q-save")).toHaveText("Saving …");
  load();
  await expect(c.locator(".q-answers")).toContainText("in July");
  await expect(c.locator("textarea.q-text")).toHaveValue("before the frost");
  await c.locator(".q-save").click();
  await expectMarked(c, "B", "Your answer");
  expect((await versionsOfO3()).map((v) => v.body)).toEqual(["in June", "in July", "before the frost"]);
  await deleteRows();
});

test("the keyboard picks a box and keeps focus on it", async ({ page }) => {
  await open(page);
  const c = cardOf(page, "O3");
  await pick(c, "A").focus();
  await page.keyboard.press("Tab");
  await expect(pick(c, "B")).toBeFocused();
  await page.keyboard.press("Space");
  await expectMarked(c, "B", "Your choice");
  await expect(pick(c, "B")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expectMarked(c, "A", "Your choice");
  await expect(c.locator('input[type=radio][value="A"]')).toBeChecked();
  await expect(c.getByRole("button", { name: "A: Leave them outside", pressed: true })).toBeVisible();
});

const selected = (page: Page) => page.evaluate(() => getSelection()!.toString());

test("dragging over words in a box selects them and picks nothing; the next click there picks", async ({ page }) => {
  await open(page, WIKI, ".qt-live", REL_PIPES);
  const c = cardOf(page, "O1");
  const words = box(c, "A").locator(".qt-val").last();
  await words.scrollIntoViewIfNeeded();
  const r = (await words.boundingBox())!;
  const y = r.y + 8;
  await page.mouse.move(r.x + 2, y);
  await page.mouse.down();
  await page.mouse.move(r.x + 80, y, { steps: 6 });
  await page.mouse.up();
  expect((await selected(page)).length).toBeGreaterThan(5);
  await expectMarked(c, null);
  await page.mouse.click(r.x + 40, y);
  await expectMarked(c, "A", "Your choice");
});

test("a drag that ends outside the card is forgotten: a scripted click there picks", async ({ page }) => {
  await open(page, WIKI, ".qt-live", REL_PIPES);
  const c = cardOf(page, "O1");
  const words = box(c, "A").locator(".qt-val").last();
  await words.scrollIntoViewIfNeeded();
  const r = (await words.boundingBox())!;
  const under = (await c.boundingBox())!;
  await page.mouse.move(r.x + 2, r.y + 8);
  await page.mouse.down();
  await page.mouse.move(r.x + 80, r.y + 8, { steps: 6 });
  await page.mouse.move(under.x - 20, r.y + 8, { steps: 6 });
  await page.mouse.up();
  expect((await selected(page)).length).toBeGreaterThan(0);
  await expectMarked(c, null);
  await words.evaluate((el) => (el as HTMLElement).click());
  await expectMarked(c, "A", "Your choice");
});

test("a click picks with the whole page selected", async ({ page }) => {
  await open(page, WIKI, ".qt-live", REL_PIPES);
  const c = cardOf(page, "O1");
  await page.keyboard.press("ControlOrMeta+a");
  expect(await selected(page)).toContain("an afternoon of drying");
  await box(c, "B").locator(".qt-val").last().click();
  await expectMarked(c, "B", "Your choice");
  await page.keyboard.press("ControlOrMeta+a");
  await pick(c, "A").click();
  await expectMarked(c, "A", "Your choice");
});

test("an explained word is marked in its box, by hover and by keyboard, and picks nothing", async ({ page }) => {
  await open(page, WIKI, ".qt-live", REL_PIPES);
  const c = cardOf(page, "O1");
  const term = page.locator(".wiki-article .gl-term");
  await expect(term).toHaveCount(1);
  const tip = box(c, "A").locator(".gl-tip");
  await expect(tip).toBeHidden();
  await term.hover();
  await expect(tip).toBeVisible();
  await expect(tip).toContainText("the flat rim at the end of a pipe");
  // The definition lies on top of the boxes beside it.
  const onTop = await tip.evaluate((t) => {
    const r = t.getBoundingClientRect();
    return [r.left + 4, r.right - 4].every((x) => t.contains(document.elementFromPoint(x, r.top + r.height / 2)));
  });
  expect(onTop).toBe(true);
  await term.click();
  await expectMarked(c, null);
  await page.mouse.move(0, 0);
  await pick(c, "A").focus();
  await expect(tip).toBeHidden();
  await page.keyboard.press("Tab");
  await expect(term).toBeFocused();
  await expect(tip).toBeVisible();
  await page.keyboard.press("Enter");
  await expectMarked(c, null);
  // The table view, and print, show the word with no mark.
  await c.getByRole("button", { name: "Table", exact: true }).click();
  await expect(c.locator(".vc-table table")).toContainText("uses the flange from the shed");
  await expect(c.locator(".vc-table .gl-mark")).toHaveCount(0);
  await expect(term).toBeHidden();
  await c.getByRole("button", { name: "Side by side" }).click();
  await page.emulateMedia({ media: "print" });
  await expect(c.locator(".vc-table table")).toBeVisible();
  await expect(tip).toBeHidden();
});

test("boxes stand side by side with level rows, and wrap in a narrow window", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const c = cardOf(page, "O3");
  const rects = () => c.locator(".qt-box").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, w: r.width })));
  const wide = await rects();
  expect(wide).toHaveLength(3);
  expect(new Set(wide.map((r) => Math.round(r.y))).size).toBe(1);
  const rowTops = await c.locator('.qt-row[style*="grid-row:2"]').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().y)));
  expect(rowTops).toHaveLength(3);
  expect(new Set(rowTops).size).toBe(1);

  await page.setViewportSize({ width: 430, height: 900 });
  const narrow = await rects();
  expect(new Set(narrow.map((r) => Math.round(r.y))).size).toBeGreaterThan(1);
  for (const r of [...wide, ...narrow]) expect(r.w).toBeGreaterThanOrEqual(150);
  expect(await c.locator(".qt-plot").evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
});

for (const scheme of ["light", "dark"] as const) {
  test(`the words read in the ${scheme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page);
    const c = cardOf(page, "O3");
    await box(c, "A").click();
    for (const sel of [".qt-rec", ".qt-you:not([hidden])", ".qt-changed", ".qt-what", ".qt-before .qt-name", ".qt-hint"]) {
      expect(await paintedContrast(c.locator(sel).first()), sel).toBeGreaterThanOrEqual(4.5);
    }
  });
}

test("the table button shows the table as written; ticks with prices are the other picture", async ({ page }) => {
  await open(page);
  const c = cardOf(page, "O3");
  await c.getByRole("button", { name: "Table", exact: true }).click();
  await expect(c.locator(".qt-boxes")).toBeHidden();
  await expect(c.locator(".vc-table table")).toBeVisible();
  await expect(c.locator(".vc-table tr")).toHaveCount(4);
  await c.getByRole("button", { name: "Side by side" }).click();
  await expect(c.locator(".qt-boxes")).toBeVisible();

  await expect(cardOf(page, "O4").locator(".qt-answer")).toHaveCount(3);
  await expect(cardOf(page, "O4").locator(".qp")).toHaveCount(0);
  await expect(cardOf(page, "O5").locator("[data-qp-row]")).toHaveCount(2);
});

test("Norwegian, with prose after the list and no recommendation", async ({ page }) => {
  await open(page, WIKI_NO);
  const c = cardOf(page, "O1");
  await expect(pick(c, "B")).toHaveText("B: Flytt dem inn");
  await expect(c.locator(".qt-rec")).toHaveCount(0);
  await expect(box(c, "B").locator(".qt-changed")).toHaveText(["endret", "endret"]);
  await box(c, "B").click();
  await expectMarked(c, "B", "Ditt valg");
});

test("a wiki that takes no answers draws the boxes and never asks for answers", async ({ page }) => {
  const gets: string[] = [];
  page.on("request", (r) => void (r.url().includes("/api/wiki/answers") && gets.push(r.url())));
  await open(page, WIKI_RO, ".qt");
  const c = cardOf(page, "O1");
  await box(c, "A").locator(".qt-val").first().click();
  await expectMarked(c, null);
  await expect(c.locator(".qt-hint")).toBeHidden();
  await expect(pick(c, "A")).toHaveAttribute("aria-disabled", "true");
  expect(gets).toEqual([]);
});
