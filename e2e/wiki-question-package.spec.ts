/**
 * «Choose a package» on a question card (`src/format/question-package.ts`) in the
 * /wiki reader: a real muninn and the real test database.
 *
 * What a unit test cannot show: ticking rows by mouse and keyboard on the laid
 * out page, a mix that is no answer stored as text by the real route and read
 * back after a reload, a real caret in the text field, the layout at 375 and
 * 1440 px in both themes, and print. The sum is checked against the prices the
 * page itself shows on the ticked rows.
 *
 * With `PACKAGE_SHOTS=<folder>` the layout test also saves its screenshots there.
 *
 * Synthetic fixtures only: an invented boat club. Rows are deleted by wiki name
 * before and after. ENV PREREQUISITE: `bun run db:setup:test`.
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

const PORT = e2ePort("wiki-question-package");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-question-package";
const WIKI_NO = "e2e-question-package-no";
const WIKI_RO = "e2e-question-package-ro";
const REL = "plans/boat.mdx";

const card = (id: string) => `<Question id="${id}" choices="A|B|C">

**What do we mend on the old rowing boat before summer?** Example: the bottom, which lets in a bucket of water on each trip.

| Part | Price | Leaks | How it is done | A | B | C |
|---|---|---|---|---|---|---|
| The bottom boards | $80–120 | 6 | two new boards and tar | ✓ | ✓ | |
| The oars · both | $30 | 0 | sanded and oiled | | ✓ | |
| A new seat | $45–60 | 1 | | | ✓ | |
| An engine | $900–1100 | 3 | hung on the stern | | | |
| **Everything** | $1055–1310 | 10 | | | | |

- **A — Only the bottom:** it floats.
- **B — Ready to row:** it floats, and two can sit in it.
- **C — Nothing:** it stays on land.

**Recommendation: B.** Two of us want to row.

</Question>
`;

const PAGE = `---
title: Boat plan
type: plan
---

# Boat plan

${card("O1")}
${card("O2")}
${card("O3")}

<DecisionLog>

- **D1** — We mend the bottom.
- **O3** — What do we mend? Closed 2026-10-08 (D1).

</DecisionLog>
`;

const PAGE_NO = `---
title: Båtplan
type: plan
---

<Question id="O1" choices="A|B">

**Hva reparerer vi på robåten?**

| Del | Pris | Feil | A | B |
|---|---|---|---|---|
| Bunnen | 800–1 200 kr | 6 | ✓ | ✓ |
| Årene | 300 kr | 1 | | ✓ |
| Setet | 450 kr | 2 | | |
| **Alt sammen** | 1 550–1 950 kr | 9 | | |

- **A — Bare bunnen:** den flyter.
- **B — Klar til å ro:** den flyter, og vi kommer fram.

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
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-question-package-"));
  for (const [dir, page] of [["a", PAGE], ["ro", PAGE], ["no", PAGE_NO]] as const) {
    await mkdir(path.join(base, dir, "plans"), { recursive: true });
    await writeFile(path.join(base, dir, REL), page, "utf8");
  }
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
const row = (c: Locator, i: number) => c.locator(`[data-qp-row="${i}"]`);
const tick = (c: Locator, i: number) => row(c, i).locator(".qp-tick");
const text = (c: Locator) => c.locator("textarea.q-text");

async function open(page: Page, wiki = WIKI, ready = ".qt-live", lens = "all"): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(REL)}&lens=${lens}`);
  await expect(page.locator(`.wiki-article ${ready}`).first()).toBeVisible();
}

/** Low and high of a shown price: `$80–120`, `800–1 200 kr`. */
function ends(shown: string): [number, number] {
  const n = shown.replace(/[^\d–]/g, "").split("–").map(Number);
  return [n[0]!, n.at(-1)!];
}

/** The ticked rows, the marked answer and the box's words; the sum and the count
 *  are first checked against the ticked rows as the page shows them, and the
 *  names left out against the rest. */
async function picture(c: Locator): Promise<string> {
  const seen = await c.evaluate((el) => {
    const t = (n: Element | null | undefined) => n?.textContent ?? "";
    return {
      rows: [...el.querySelectorAll("[data-qp-row]")].map((r) => ({
        on: r.querySelector(".qp-tick")!.getAttribute("aria-pressed") === "true",
        name: t(r.querySelector(".qp-name")),
        price: t(r.querySelector(".qp-price")),
        count: Number(/(\d+)/.exec(t(r.querySelector(".qp-cell")))![1]),
      })),
      marked: [...el.querySelectorAll('.qt-answer:has(.qt-pick[aria-pressed="true"])')].map((b) => b.getAttribute("data-qt-choice")).join(""),
      said: t(el.querySelector(".qp-said")),
      sum: t(el.querySelector(".qp-amount")),
      count: t(el.querySelector(".qp-count")),
      out: [...el.querySelectorAll(".qp-out li")].map((l) => t(l)),
    };
  });
  const on = seen.rows.filter((r) => r.on);
  const add = (k: 0 | 1) => on.reduce((n, r) => n + ends(r.price)[k], 0);
  expect(ends(seen.sum)).toEqual([add(0), add(1)]);
  expect(seen.count.match(/\d+/g)!.map(Number)).toEqual([on, seen.rows].map((rs) => rs.reduce((n, r) => n + r.count, 0)));
  expect(seen.out).toEqual(seen.rows.filter((r) => !r.on).map((r) => r.name.replace(" · ", " – ")));
  return `${seen.rows.map((r) => Number(r.on)).join("")} ${seen.marked || "none"} «${seen.said}» ${seen.sum}`;
}
const shows = (c: Locator, want: string) => expect(async () => expect(await picture(c)).toBe(want)).toPass({ timeout: 5_000 });

const START = "1110 none «The recommended rows are ticked» $155–210";

test("opening picks nothing; answers, rows and an own mix each show their own sum; the mix is saved as text", async ({ page }) => {
  await deleteRows();
  await open(page);
  const c = cardOf(page, "O1");
  await shows(c, START);
  await expect(c.locator("input[type=radio]:checked")).toHaveCount(0);
  await expect(text(c)).toHaveValue("");
  await expect(c.locator(".q-save")).toBeDisabled();
  await expect(c.locator(".qp-total")).toContainText("$1055–1310");
  await expect(c.locator(".qp-total button")).toHaveCount(0);

  await c.locator('.qt-answer[data-qt-choice="A"]').click();
  await shows(c, "1000 A «Your answer: A» $80–120");
  await c.locator('input[type=radio][value="B"]').check();
  await shows(c, "1110 B «Your answer: B» $155–210");
  await row(c, 1).locator(".qp-price").click();
  await shows(c, "1010 none «Your own mix: 2 of 4» $125–180");
  await expect(c.locator("input[type=radio]:checked")).toHaveCount(0);
  await expect(text(c)).toHaveValue("My own mix: The bottom boards · A new seat\n");
  await tick(c, 2).click();
  await shows(c, "1000 A «Your answer: A» $80–120");
  await tick(c, 0).click();
  await shows(c, "0000 C «Your answer: C» $0");
  await tick(c, 1).click();
  await tick(c, 3).click();
  await shows(c, "0101 none «Your own mix: 2 of 4» $930–1130");

  await text(c).focus();
  await page.keyboard.type("for the long trips");
  const mix = "My own mix: The oars – both · An engine\nfor the long trips";
  await expect(text(c)).toHaveValue(mix);
  await c.locator(".q-save").click();
  await expect(c.locator(".q-edit")).toBeVisible();
  const saved = "0101 none «Your own mix: 2 of 4» $930–1130";
  await shows(c, saved);
  expect((await sql!`SELECT choice, body FROM wiki_answers WHERE wiki = ${WIKI}`).map((r) => ({ ...r }))).toEqual([{ choice: null, body: mix }]);
  await page.reload();
  await shows(c, saved);
  await expect(c.locator(".q-answer-body")).toHaveText(mix);

  // Off until Edit; Edit is the form again, Clear choice takes the line, and Cancel goes back.
  await expect(tick(c, 0)).toHaveAttribute("tabindex", "-1");
  await row(c, 0).click();
  await shows(c, saved);
  await c.locator(".q-edit").click();
  await tick(c, 0).click();
  await shows(c, "1101 none «Your own mix: 3 of 4» $1010–1250");
  await c.locator(".q-clear-choice").click();
  await shows(c, START);
  await expect(text(c)).toHaveValue("for the long trips");
  await expect(c.locator(".q-clear-choice")).toBeHidden();
  await c.locator(".q-cancel").click();
  await shows(c, saved);
});

test("the keyboard ticks a row and keeps focus on it; the text keeps its caret", async ({ page }) => {
  await deleteRows();
  await open(page);
  const c = cardOf(page, "O2");
  await text(c).fill("we row in June");
  await text(c).evaluate((t: HTMLTextAreaElement) => t.setSelectionRange(7, 7));
  await c.locator(".qt-pick").last().focus();
  await page.keyboard.press("Tab");
  await expect(tick(c, 0)).toBeFocused();
  await page.keyboard.press("Space");
  await shows(c, "0110 none «Your own mix: 2 of 4» $75–90");
  await expect(tick(c, 0)).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(tick(c, 3)).toBeFocused();
  await page.keyboard.press("Enter");
  await shows(c, "0111 none «Your own mix: 3 of 4» $975–1190");
  await expect(c.getByRole("button", { name: "An engine", pressed: true })).toBeVisible();
  expect(await c.locator(".qp-sum").getAttribute("role")).toBe("status");
  await page.keyboard.press("Tab");
  await expect(c.locator('input[type=radio][value="A"]')).toBeFocused();
  await text(c).focus();
  await page.keyboard.type("RRR");
  await expect(text(c)).toHaveValue("My own mix: The oars – both · A new seat · An engine\nwe row RRRin June");
  await shows(c, "0111 none «Your own mix: 3 of 4» $975–1190");
  // A long text stays where it is scrolled to.
  await text(c).fill("a line\n".repeat(60));
  await text(c).evaluate((t: HTMLTextAreaElement) => (t.setSelectionRange(0, 0), (t.scrollTop = 300)));
  await tick(c, 3).click();
  expect(await text(c).evaluate((t: HTMLTextAreaElement) => t.scrollTop)).toBe(300);
  // `fill` focuses and selects in one go. The field had lost focus to the tick, so let the
  // caret rule for a new focus run first, or it can undo that selection.
  await text(c).focus();
  await page.evaluate(() => new Promise((done) => setTimeout(done, 50)));
  await text(c).fill("My own mix: The oars – both · A new seat · An engine\nwe row RRRin June");
  // Typing into the line itself makes it ordinary text: the picture follows, the text stays.
  await text(c).click();
  await text(c).evaluate((t: HTMLTextAreaElement) => t.setSelectionRange(0, 0));
  await page.keyboard.type("x");
  await shows(c, START);
  await expect(text(c)).toHaveValue(/^xMy own mix: .*\nwe row RRRin June$/);
});

test("dragging over a row's words selects them and ticks nothing", async ({ page }) => {
  await deleteRows();
  await open(page);
  const c = cardOf(page, "O2");
  const words = row(c, 3).locator(".qp-more");
  await words.scrollIntoViewIfNeeded();
  const r = (await words.boundingBox())!;
  await page.mouse.move(r.x + 2, r.y + 8);
  await page.mouse.down();
  await page.mouse.move(r.x + 120, r.y + 8, { steps: 6 });
  await page.mouse.up();
  expect((await page.evaluate(() => getSelection()!.toString())).length).toBeGreaterThan(5);
  await shows(c, START);
});

test("a double or triple click on a row's words selects them and leaves the form as it was", async ({ page }) => {
  await deleteRows();
  await open(page);
  const c = cardOf(page, "O1");
  const form = async () => [await picture(c), await text(c).inputValue(), await c.locator(".q-save").isDisabled(), await c.locator("input[type=radio]:checked").count()];
  const selected = () => page.evaluate(() => getSelection()!.toString().trim());
  const words = [row(c, 0).locator(".qp-name"), row(c, 3).locator(".qp-more"), row(c, 1).locator(".qp-price")];
  const states: [string, () => Promise<void>][] = [
    [START, async () => {}],
    ["1000 A «Your answer: A» $80–120", async () => { await text(c).fill("why"); await c.locator('.qt-answer[data-qt-choice="A"]').click(); }],
    ["1001 none «Your own mix: 2 of 4» $980–1220", () => tick(c, 3).click()],
  ];
  for (const [want, reach] of states) {
    await reach();
    await shows(c, want);
    const was = await form();
    for (const w of words) for (const clickCount of [2, 3]) {
      await w.click({ clickCount, position: { x: 6, y: 6 } });
      expect(await form(), `${want}, ${clickCount} clicks`).toEqual(was);
      expect(await selected()).not.toBe("");
    }
  }
  // The second press drags on, to select more words.
  const was = await form();
  const r = (await words[1]!.boundingBox())!;
  await page.mouse.move(r.x + 6, r.y + 8);
  await page.mouse.down();
  await page.mouse.up();
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.move(r.x + 100, r.y + 8, { steps: 5 });
  await page.mouse.up({ clickCount: 2 });
  expect(await selected()).toContain(" ");
  expect(await form()).toEqual(was);
});

test("two separate clicks on a row, and fast presses on its tick, toggle each time; a double click on an answer picks it", async ({ page }) => {
  await deleteRows();
  await open(page);
  const c = cardOf(page, "O1");
  const one = "1111 none «Your own mix: 4 of 4» $1055–1310";
  const none = "1110 B «Your answer: B» $155–210";
  await row(c, 3).locator(".qp-name").click();
  await shows(c, one);
  await row(c, 3).locator(".qp-name").click();
  await shows(c, none);
  await tick(c, 3).dblclick();
  await shows(c, none);
  await tick(c, 3).click({ clickCount: 3 });
  await shows(c, one);
  await c.locator('.qt-answer[data-qt-choice="A"]').dblclick();
  await shows(c, "1000 A «Your answer: A» $80–120");
});

test("two quick clicks on both sides of a row border tick both rows; a third belongs to the second row", async ({ page }) => {
  await deleteRows();
  // A window as high as the page: these presses go to raw coordinates, and the
  // reader can move the scroll back to the top just after opening.
  await page.setViewportSize({ width: 1440, height: 5000 });
  await open(page);
  const c = cardOf(page, "O1");
  const [above, below] = [(await row(c, 2).boundingBox())!, (await row(c, 3).boundingBox())!];
  const x = (await row(c, 3).locator(".qp-name").boundingBox())!.x + 20;
  const at = (y: number, clickCount: number) => page.mouse.move(x, y).then(() => page.mouse.down({ clickCount })).then(() => page.mouse.up({ clickCount }));
  await at(above.y + above.height - 5, 1);
  await at(below.y + 6, 2);
  await shows(c, "1101 none «Your own mix: 3 of 4» $1010–1250");
  await at(below.y + 6, 3);
  await shows(c, "1100 none «Your own mix: 2 of 4» $110–150");
});

test.describe("the first key typed after a render goes after the own-mix line", () => {
  const LINE = "My own mix: The bottom boards · An engine";
  /** By keyboard, as a person gets there: a click would place the caret. */
  const tabTo = async (page: Page, c: Locator) => {
    for (let i = 0; i < 40 && !(await text(c).evaluate((t) => t === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(text(c)).toBeFocused();
  };
  const MIXED = "1001 none «Your own mix: 2 of 4» $980–1220";
  /** Save through the route, as another tab of the same person does. */
  const elsewhere = async (page: Page, body: string, edit = false) => {
    const rows = await sql!`SELECT answer_id, max(version) AS version FROM wiki_answers WHERE wiki = ${WIKI} GROUP BY answer_id`;
    const res = await page.evaluate(async (payload) => {
      const r = await fetch("/api/wiki/answers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      return r.status;
    }, { wiki: WIKI, relPath: REL, questionId: "O1", choice: null, body, ...(edit ? { answerId: rows[0]!.answer_id, baseVersion: Number(rows[0]!.version) } : {}) });
    expect(res).toBeLessThan(300);
  };
  const mix = async (c: Locator) => {
    await text(c).fill(`${LINE}\nto fish`);
    await shows(c, MIXED);
  };
  /** Each leaves the form drawn again with the mix in it. */
  const paths: Record<string, (page: Page, c: Locator) => Promise<void>> = {
    Edit: async (page, c) => {
      await elsewhere(page, `${LINE}\nto fish`);
      await page.reload();
      await c.locator(".q-edit").click();
    },
    "Edit on a line with nothing after it": async (page, c) => {
      await elsewhere(page, LINE);
      await page.reload();
      await c.locator(".q-edit").click();
    },
    "a failed save": async (page, c) => {
      await page.route("**/api/wiki/answers", (r) => (r.request().method() === "POST" ? r.fulfill({ status: 500, json: {} }) : r.continue()));
      await mix(c);
      await c.locator(".q-save").click();
      await expect(c.locator(".q-msg-error")).toBeVisible();
    },
    "a failed save of a line typed with nothing after it": async (page, c) => {
      await page.route("**/api/wiki/answers", (r) => (r.request().method() === "POST" ? r.fulfill({ status: 500, json: {} }) : r.continue()));
      await text(c).fill(LINE);
      await c.locator(".q-save").click();
      await expect(c.locator(".q-msg-error")).toBeVisible();
    },
    "Edit on a text with \\r\\n": async (page, c) => {
      await elsewhere(page, `${LINE}\r\nto fish`);
      await page.reload();
      await c.locator(".q-edit").click();
    },
    "no render, only a click on a row's tick": async (page, c) => {
      await text(c).fill("to fish");
      await c.locator('.qt-answer[data-qt-choice="A"]').click();
      await tick(c, 3).click();
      // Where WebKit puts it on Tab, whatever it was.
      await text(c).evaluate((t: HTMLTextAreaElement) => t.setSelectionRange(0, 0));
    },
    "the caret left in the last name by a script": async (page, c) => {
      await mix(c);
      await c.locator(".qt-pick").last().focus();
      await text(c).evaluate((t: HTMLTextAreaElement) => t.setSelectionRange(38, 38));
    },
    "a newer version (409)": async (page, c) => {
      await elsewhere(page, "first");
      await page.reload();
      await c.locator(".q-edit").click();
      await mix(c);
      await elsewhere(page, "second", true);
      await c.locator(".q-save").click();
      await expect(c.locator(".q-answer-body").first()).toHaveText("second");
      await expect(c.locator(".q-msg-warn")).toBeVisible();
    },
    "a draft that became an edit": async (page, c) => {
      await mix(c);
      await elsewhere(page, "from the phone");
      await c.locator(".q-save").click();
      await expect(c.locator(".q-answers form.q-composer")).toBeVisible();
    },
    "a draft whose answer is gone": async (page, c) => {
      await elsewhere(page, "first");
      await page.reload();
      await c.locator(".q-edit").click();
      await mix(c);
      await deleteRows();
      await c.locator(".q-save").click();
      await expect(c.locator(".q-msg-warn")).toBeVisible();
      await expect(c.locator(".q-answers")).toHaveCount(0);
    },
  };
  for (const [name, reach] of Object.entries(paths)) {
    test(name, async ({ page }) => {
      await deleteRows();
      await open(page);
      const c = cardOf(page, "O1");
      await reach(page, c);
      await expect(c.locator(".q-save")).toBeEnabled();
      await tabTo(page, c);
      const [, rest = ""] = (await text(c).inputValue()).split("\n");
      await page.keyboard.type("Z");
      await expect(text(c)).toHaveValue(`${LINE}\nZ${rest}`);
      await shows(c, MIXED);
    });
  }

  test("a caret the person puts in the line stays: by mouse, and after leaving the field", async ({ page, browserName }) => {
    await deleteRows();
    await open(page);
    const c = cardOf(page, "O1");
    await mix(c);
    await c.locator(".q-save").focus();
    await text(c).click({ position: { x: 40, y: 14 } });
    const at = await text(c).evaluate((t: HTMLTextAreaElement) => t.selectionStart);
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(LINE.length);
    if (browserName === "chromium") {
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(text(c)).toBeFocused();
    }
    await page.keyboard.type("Z");
    await expect(text(c)).toHaveValue(`${LINE.slice(0, at)}Z${LINE.slice(at)}\nto fish`);
  });

  test("a caret put in the line by a long press on a phone stays", async ({ browser, browserName }) => {
    test.skip(browserName !== "chromium", "the gesture is sent over Chromium's own protocol");
    test.skip(process.platform === "linux", "headless Chromium on Linux makes no long press of the gesture");
    await deleteRows();
    const phone = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 800 } });
    const page = await phone.newPage();
    await open(page);
    const c = cardOf(page, "O1");
    await mix(c);
    await text(c).evaluate((t: HTMLTextAreaElement) => (t.blur(), t.scrollIntoView({ block: "center" })));
    const r = (await text(c).boundingBox())!;
    const cdp = await phone.newCDPSession(page);
    await cdp.send("Input.synthesizeTapGesture", { x: r.x + 60, y: r.y + 16, duration: 900, gestureSourceType: "touch" });
    await expect(text(c)).toBeFocused();
    await page.evaluate(() => new Promise((done) => setTimeout(done, 50)));
    const at = await text(c).evaluate((t: HTMLTextAreaElement) => t.selectionStart);
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(LINE.length);
    await phone.close();
  });

  test("a double click on a row in a text with \\r\\n keeps the caret by its letter", async ({ page }) => {
    await deleteRows();
    await open(page);
    await elsewhere(page, `${LINE}\r\nto fish`);
    await page.reload();
    const c = cardOf(page, "O1");
    await c.locator(".q-edit").click();
    await text(c).evaluate((t: HTMLTextAreaElement) => t.setSelectionRange(t.value.length - 4, t.value.length - 4));
    await row(c, 1).locator(".qp-price").dblclick();
    await expect(text(c)).toHaveValue(`${LINE}\nto fish`);
    expect(await text(c).evaluate((t: HTMLTextAreaElement) => t.value.slice(t.selectionStart))).toBe("fish");
  });
});

test("a decided card, and a wiki that takes no answers: the recommended rows, and no click counts", async ({ page }) => {
  await deleteRows();
  await open(page);
  for (const [wiki, id] of [[WIKI, "O3"], [WIKI_RO, "O1"]] as const) {
    if (wiki === WIKI_RO) await open(page, wiki, ".qp");
    const c = cardOf(page, id);
    await c.evaluate((el) => { for (let d = el.closest("details"); d; d = d.parentElement!.closest("details")) d.open = true; });
    await shows(c, START);
    await row(c, 3).locator(".qp-name").click();
    await c.locator(".qt-pick").first().click({ force: true });
    await shows(c, START);
    await expect(c.locator(".qt-hint")).toBeHidden();
    await expect(tick(c, 0)).toHaveAttribute("aria-disabled", "true");
  }
});

test("Norwegian: words, sum and the saved line", async ({ page }) => {
  await deleteRows();
  await open(page, WIKI_NO);
  const c = cardOf(page, "O1");
  await expect(c.locator(".qp-amount")).toHaveText("0 kr");
  await expect(c.locator(".qp-said")).toHaveCount(0);
  await tick(c, 0).click();
  await expect(c.locator(".qp-said")).toHaveText("Svaret ditt: A");
  await tick(c, 2).click();
  await expect(c.locator(".qp-said")).toHaveText("Ditt eget utvalg: 2 av 3");
  await expect(c.locator(".qp-amount")).toHaveText("1 250–1 650 kr");
  await expect(c.locator(".qp-count")).toHaveText("8 av 9 feil");
  await expect(c.locator(".qp-out")).toHaveText("Ikke med Årene");
  await c.locator(".q-save").click();
  await expect(c.locator(".q-answer-body")).toHaveText("Mitt eget utvalg: Bunnen · Setet");
  await page.reload();
  await expect(c.locator(".qp-said")).toHaveText("Ditt eget utvalg: 2 av 3");
});

for (const scheme of ["light", "dark"] as const) {
  test(`fits and reads at 1440 and 375 px in the ${scheme} theme, in Overview too`, async ({ page }) => {
    await deleteRows();
    await page.emulateMedia({ colorScheme: scheme });
    for (const [width, height] of [[1440, 900], [375, 800]] as const) {
      await page.setViewportSize({ width, height });
      await open(page, WIKI, ".qt-live", "overview");
      const c = cardOf(page, "O2");
      await tick(c, 3).click();
      await tick(c, 1).click();
      const plot = c.locator(".qt-plot");
      expect(await plot.evaluate((e) => [e, ...e.querySelectorAll("*")].filter((x) => x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).display !== "inline").map((x) => x.className))).toEqual([]);
      for (const sel of [".qt-rec", ".qp-name", ".qp-price", ".qt-what", ".qp-said", ".qp-key", ".qp-amount", ".qp-count", ".qp-out li", ".qt-hint"]) {
        expect(await paintedContrast(c.locator(sel).first()), `${sel} ${width}`).toBeGreaterThanOrEqual(4.5);
      }
      const shots = process.env.PACKAGE_SHOTS;
      if (shots) {
        await c.locator(".qt").evaluate((e) => e.scrollIntoView({ block: "start" }));
        await page.mouse.move(0, 0);
        await page.screenshot({ path: path.join(shots, `package-${width}-${scheme}.png`) });
        await c.locator(".qp-sum").evaluate((e) => e.scrollIntoView({ block: "center" }));
        await page.screenshot({ path: path.join(shots, `sum-${width}-${scheme}.png`) });
      }
    }
  });
}

test("the table button and print show the table as written", async ({ page }) => {
  await open(page);
  const c = cardOf(page, "O2");
  await c.getByRole("button", { name: "Table", exact: true }).click();
  await expect(c.locator(".qp-rows")).toBeHidden();
  await expect(c.locator(".vc-table tr")).toHaveCount(6);
  await c.getByRole("button", { name: "Package" }).click();
  await expect(c.locator(".qp-rows")).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(c.locator(".qp-rows")).toBeHidden();
  await expect(c.locator(".vc-table table")).toBeVisible();
});
