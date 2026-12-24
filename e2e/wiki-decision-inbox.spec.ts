/**
 * The Decisions section of the Your work card (decision inbox P3a, mimir
 * plans/muninn-wiki-decision-triage.mdx). The rule is unit-tested
 * (`inbox.test.ts`) and the route against the test database
 * (`wiki-decision-inbox-db.test.ts`); what only a real page can hold:
 *
 *  1. The lanes holding cards paint with the right counts, «close?» and
 *     «ask you» open, «pass on» folded, the empty «take the default» in the one
 *     «Nothing …» line; a wiki whose only lane is «take the default» opens it.
 *  2. An answer in place (a pick, then Answer) goes through `POST /api/wiki/answers`
 *     and the row leaves «ask you» for «close?»; «take the default» answers with
 *     the recommendation and the note, and a repaint keeps the caret in the note,
 *     waits for a composition (´ then e) to end, and never takes focus from a
 *     note the reader has gone on to. Focus that waits on the card's heading is not
 *     taken back from a reader who left it, and «Copy the link» ends on its button.
 *  3. A card the reader already answered offers the page, not a form (the 409 race is a unit test).
 *  4. The section is legible in the Light and Dark themes.
 *  6. An opened card shows its choices as rows, rendered: no literal `**`.
 *  5. (P3b) Close previews the lines, writes them, and `/api/wiki/page` reads the
 *     close back; «Still open» hides a card across a reload until its evidence changes.
 *  7. (visibility PR 2) The triage status line and its Details table paint from a
 *     log seeded in a temp `DECISION_TRIAGE_DIR`, a failing status route leaves the
 *     inbox whole, and /models shows the Decision triage card.
 *
 * One muninn on its own port, the test database, two temp git wikis:
 * `melosys-kode-wiki` (the rule's «ask» wiki) and one other. Answers are seeded
 * through the API and deleted by wiki and path before and after. Synthetic cards.
 * `SCHEDULER_ENABLED=false`: no work-map run, no model call.
 * ENV PREREQUISITE: `bun run db:setup:test`.
 */

import { test, expect, type Page } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { contrastOf } from "./contrast.ts";
import { TRIAGE_CHECKED_3_CARDS } from "./triage-patterns.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
import { stubBootLine } from "./wiki-work-card-fixture.ts";

// The Your work card asks for its boot line; answered with a fixed payload so no spec runs git here or reaches GitHub.
test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
});

const PORT = e2ePort("wiki-decision-inbox");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const KODE = "melosys-kode-wiki";
const OTHER = "e2e-inbox-other";
const REL = "plans/e2e-inbox-cards.mdx";
const OTHER_REL = "plans/e2e-inbox-other.mdx";
const OWNER = "Test Owner (T000001)";
const HOUR = 3_600_000;

const q = (id: string, attrs: string, text: string) => `<Question id="${id}"${attrs}>\n\n${text}\n\n</Question>\n`;
const PAGE = [
  "---\ntitle: Inbox cards\n---\n",
  q("O1", ' choices="A|B"', "**Ask me first?**\n\n**Recommendation:** A"),
  q("O2", ' choices="A|B"', "Answered by choice?"),
  q("O3", ' to="Someone Else (X999999)"', "For someone else?"),
  q("O4", ' choices="A|B"', "Answered not sure?"),
  q("O5", "", "Answered in text only?"),
  q("O6", ' to="Test Owner (T000001)|Someone Else (X999999)"', "For both of us?"),
  q("O7", "", "Ruled on the page?"),
  "<DecisionLog>\n\n- **O7** — Decided in the meeting.\n\n</DecisionLog>\n",
].join("\n");
/** Long cells beside short headings: what once broke «Today» in a 32 px column, and a name nothing can break. */
const BOARD_TABLE = [
  "| What | Today | A | B |",
  "|---|---|---|---|",
  "| The seeds in the shed | none | one large order in March for every bed we have, and a second one if the frost comes back | a small order each month, picked up by whoever is in the garden that week |",
  "| Notes | none | see seed_list_with_every_variety_and_the_supplier_for_each_bed_this_spring | none |",
].join("\n");
const OTHER_PAGE = `---\ntitle: Other cards\n---\n\n${q("O1", ' choices="A|B"', "**Default this?**\n\nThe context, **bold**.\n\n" + BOARD_TABLE + "\n\n- **A — first way:** cheap.\n- **B — second way:** safe.\n\n**Recommendation: B.** It holds.")}`;

function mapJson(wiki: string, runAtMs: number): string {
  return JSON.stringify({
    version: 1, wiki, runAtMs, model: "test-model",
    coverage: { sessionsSinceMs: runAtMs - 8 * 24 * HOUR, sessionsAsOfMs: runAtMs, touchWindowDays: 28, activePages: 1, threads: 1, logEntries: 1, logEntriesInWindow: 1, digestChars: 100, metadataFilter: { degraded: false }, warnings: [] },
    summary: "", needsYou: [], themes: [], efforts: [], loose: [],
  });
}

function commitAll(root: string): void {
  const env = { ...process.env, GIT_AUTHOR_NAME: "e2e", GIT_AUTHOR_EMAIL: "e2e@example.invalid", GIT_COMMITTER_NAME: "e2e", GIT_COMMITTER_EMAIL: "e2e@example.invalid" };
  for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "fixture"]]) execFileSync("git", ["-C", root, ...args], { stdio: "ignore", env });
}

let server: ChildProcess | undefined;
let sql: postgres.Sql | undefined;
const roots: string[] = [];

const TRIAGE_REASON = "the model call is off (D19), 1 card(s) with no facts";

/** The triage log the status line and the /models card read (`DECISION_TRIAGE_DIR`): two nights for KODE. */
async function seedTriageLog(dir: string): Promise<void> {
  const now = Date.now();
  const runLine = (runId: string, at: number, cards: number, repos: { repo: string; found: boolean; reason?: string }[]) =>
    ({ type: "run", runId, at, wiki: KODE, model: "none", promptVersion: "off", usage: { calls: 0 }, repoRoots: "/r", repos, cards, floor: null, outcome: "ok" });
  const cardLine = (runId: string, at: number, id: string, extra: Record<string, unknown>) =>
    ({ type: "card", runId, at, wiki: KODE, promptVersion: "off", relPath: REL, id, questionHash: "h", recommendation: null, verdict: "NO_VERDICT", ...extra });
  // 48 h apart: two Oslo dates even across the 25 h day clocks go back (26/2 met on one date there).
  const [old, last] = [now - 50 * HOUR, now - 2 * HOUR];
  const lines = [
    cardLine("r-old", old, "O1", { codeFacts: false }),
    runLine("r-old", old, 1, [{ repo: "melosys-api", found: true }]),
    cardLine("r-last", last, "O1", { codeFacts: true }),
    cardLine("r-last", last, "O2", { verdict: "ANSWERED" }),
    cardLine("r-last", last, "O3", { codeFacts: false }),
    { ...runLine("r-last", last, 3, [{ repo: "melosys-api", found: true }, { repo: "e2e-gone-repo", found: false, reason: "no such folder under the roots" }]), outcome: "partial", reason: TRIAGE_REASON },
  ];
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${KODE}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf8");
}

const deleteRows = async () => {
  await sql!`DELETE FROM wiki_answers WHERE wiki IN (${KODE}, ${OTHER}) AND rel_path LIKE 'plans/e2e-inbox-%'`;
};

async function seedWiki(name: string, rel: string, text: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), `muninn-e2e-${name}-`));
  roots.push(root);
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, rel), text, "utf8");
  await writeFile(path.join(root, ".work-map.json"), mapJson(name, Date.now() - 2 * HOUR), "utf8");
  commitAll(root);
  return root;
}

async function answer(questionId: string, choice: string | null, body: string): Promise<void> {
  const res = await fetch(`${BASE}/api/wiki/answers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ wiki: KODE, relPath: REL, questionId, choice, body }),
  });
  expect(res.status).toBe(201);
}

test.beforeAll(async () => {
  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  await deleteRows();
  const kode = await seedWiki(KODE, REL, PAGE);
  const other = await seedWiki(OTHER, OTHER_REL, OTHER_PAGE);
  const triageDir = await mkdtemp(path.join(tmpdir(), "muninn-e2e-triage-"));
  roots.push(triageDir);
  await seedTriageLog(triageDir);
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
      WIKI_EXTRA: `${KODE}=${kode},${OTHER}=${other}`,
      WORK_MAP_WIKIS: `${KODE},${OTHER}`,
      WIKI_ANSWER_WIKIS: `${KODE},${OTHER}`,
      WIKI_ANSWER_OWNER: OWNER,
      DECISION_TRIAGE_DIR: triageDir,
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${KODE}`);
  await answer("O2", "A", "");
  await answer("O4", "not-sure", "Not yet.");
  await answer("O5", null, "Go with the second.");
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (sql) await deleteRows();
  await sql?.end();
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

const lane = (page: Page, l: string) => page.locator(`#wikiWorkInbox details[data-wi-lane="${l}"]`);
const count = (page: Page, l: string) => lane(page, l).locator(":scope > summary .wiki-wm-count");
const row = (page: Page, l: string, id: string) => lane(page, l).locator(".wiki-wi-item", { has: page.locator(".wiki-wi-q", { hasText: new RegExp(`^${id} · `) }) });

async function openInbox(page: Page, wiki: string): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}`);
  await expect(page.locator("#wikiWorkInbox")).toBeVisible();
}

test.describe.serial("the Decisions section", () => {

  /** The triage line's answer, held: when it lands, the card draws itself again. */
  async function holdRedraw(page: Page): Promise<() => Promise<void>> {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/wiki/decision-triage/status*", async (route) => {
      await held;
      await route.fallback();
    });
    return async () => {
      const landed = page.waitForResponse("**/api/wiki/decision-triage/status*");
      release();
      await (await landed).finished();
      // The answer's own promise chain and one frame, so a paint it asked for has run.
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))));
    };
  }

  for (const how of ["is committed", "is given up", "ends with a click elsewhere"] as const)
    test(`a redraw waits for a composition in the note until it ${how}`, async ({ page }) => {
      const redraw = await holdRedraw(page);
      await openInbox(page, OTHER);
      const o1 = row(page, "default", "O1");
      await o1.locator(".wiki-wi-row").click();
      const note = o1.locator("[data-wi-note]");
      await note.click();
      await page.keyboard.type("Caf");
      await note.evaluate((t) => t.setAttribute("data-e2e-old", ""));
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", { text: "´", selectionStart: 1, selectionEnd: 1 });
      await expect(note).toHaveValue("Caf´");
      await redraw();
      await expect(o1.locator("[data-e2e-old]")).toHaveCount(1);
      if (how === "is committed") await cdp.send("Input.insertText", { text: "é" });
      else if (how === "is given up") await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
      else await page.locator("#wikiWorkInbox .wiki-wm-section-title").click();
      await expect(o1.locator("[data-e2e-old]")).toHaveCount(0);
      if (how === "ends with a click elsewhere") return expect(note).toHaveValue("Caf´");
      await expect(note).toBeFocused();
      await page.keyboard.type(" at 9");
      await expect(note).toHaveValue(how === "is committed" ? "Café at 9" : "Caf at 9");
    });

  test("a note that starts with a newline keeps it, and the caret, over a redraw", async ({ page }) => {
    const redraw = await holdRedraw(page);
    await openInbox(page, OTHER);
    const o1 = row(page, "default", "O1");
    await o1.locator(".wiki-wi-row").click();
    const note = o1.locator("[data-wi-note]");
    await note.click();
    await page.keyboard.press("Enter");
    await page.keyboard.type("ab");
    await note.evaluate((t) => { (t as HTMLTextAreaElement).setSelectionRange(2, 2); t.setAttribute("data-e2e-old", ""); });
    await redraw();
    await expect(o1.locator("[data-e2e-old]")).toHaveCount(0);
    await page.keyboard.type("-");
    await expect(note).toHaveValue("\na-b");
  });

  test("the reply to one card leaves focus in the note being written on another", async ({ page }) => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    // Refused in muninn's own words, so the page and the lanes stay as the next tests expect them.
    await page.route("**/api/wiki/answers", async (route) => {
      await held;
      await route.fulfill({ status: 503, json: { error: "not now" } });
    });
    await openInbox(page, KODE);
    const [o1, o6] = [row(page, "ask", "O1"), row(page, "ask", "O6")];
    await o1.locator(".wiki-wi-row").click();
    await o1.locator('[data-wi-choice="A"]').click();
    await o1.locator('[data-wi-act="answer"]').click();
    await o6.locator(".wiki-wi-row").click();
    const note = o6.locator("[data-wi-note]");
    await note.click();
    await page.keyboard.type("Half a");
    release();
    await expect(o1.locator(".wiki-wi-msg")).toContainText("not now");
    await expect(note).toBeFocused();
    await page.keyboard.type(" sentence");
    await expect(note).toHaveValue("Half a sentence");
  });

  /** The control that has focus, or what stands in for none. */
  const focused = (page: Page) => page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    return !a || a === document.body ? "nothing" : (a.getAttribute("data-wi-act") ?? a.id) || a.className;
  });

  test("an answered card goes to a shut lane: focus waits on the heading, and is not taken back once the reader has clicked elsewhere", async ({ page }) => {
    // The answer is held back, and the inbox then says what a stored one makes it say: the next tests need O1 unanswered.
    let answered = false;
    await page.route("**/api/wiki/answers", async (route) => {
      answered = true;
      await route.fulfill({ status: 201, json: {} });
    });
    await page.route("**/api/wiki/decision-inbox?*", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { cards: { id: string; lane: string }[] };
      if (answered) for (const c of body.cards) if (c.id === "O1") c.lane = "close";
      await route.fulfill({ response: res, json: body });
    });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/wiki/decision-triage/status*", async (route) => {
      if (!answered) return route.fallback();
      await held;
      const body = (await (await route.fetch()).json()) as Record<string, unknown>;
      // Changed, so that it draws the card again.
      await route.fulfill({ json: { ...body, nights: [] } });
    });
    await openInbox(page, KODE);
    await lane(page, "close").locator(":scope > summary").click();
    await expect(lane(page, "close")).not.toHaveAttribute("open");
    const o1 = row(page, "ask", "O1");
    await o1.locator(".wiki-wi-row").click();
    await o1.locator('[data-wi-choice="A"]').click();
    await o1.locator('[data-wi-act="answer"]').click();
    await expect(row(page, "close", "O1")).toHaveCount(1);
    const heading = page.locator("#wikiWorkCard .wiki-wn-title");
    await expect(heading).toBeFocused();
    await page.locator("#wikiWorkInbox .wiki-wm-section-title").click();
    await expect(heading).not.toBeFocused();
    const at = await focused(page);
    await heading.evaluate((t) => t.setAttribute("data-e2e-old", ""));
    // The triage line's answer lands and draws the card again.
    release();
    await expect(page.locator("#wikiWorkCard [data-e2e-old]")).toHaveCount(0);
    expect(await focused(page)).toBe(at);
    await expect(heading).not.toBeFocused();
  });

  for (const gone of [false, true])
    test(`«Copy the link» ${gone ? "leaves focus where the reader has gone on to" : "keeps focus on the button"}`, async ({ page }) => {
      await page.addInitScript(() => {
        const w = window as unknown as { giveCopy: () => void };
        const held = new Promise<void>((r) => (w.giveCopy = r));
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => held } });
      });
      await openInbox(page, KODE);
      await lane(page, "pass").locator(":scope > summary").click();
      const o3 = row(page, "pass", "O3");
      await o3.locator(".wiki-wi-row").click();
      await o3.locator('[data-wi-act="copy"]').click();
      if (gone) await o3.locator(".wiki-wi-row").focus();
      await page.evaluate(() => (window as unknown as { giveCopy: () => void }).giveCopy());
      await expect(o3.locator(".wiki-wi-msg")).toHaveText("Link copied.");
      await expect(o3.locator(gone ? ".wiki-wi-row" : '[data-wi-act="copy"]')).toBeFocused();
    });

  test("an answer in place moves the row from «ask you» to «close?»", async ({ page }) => {
    await openInbox(page, KODE);
    const o1 = row(page, "ask", "O1");
    await o1.locator(".wiki-wi-row").click();
    await expect(o1.locator('[data-wi-act="answer"]')).toBeDisabled();
    await o1.locator('[data-wi-choice="A"]').click();
    await o1.locator('[data-wi-act="answer"]').click();
    await expect(count(page, "ask")).toHaveText("2");
    await expect(count(page, "close")).toHaveText("4");
    await expect(row(page, "close", "O1").locator(".wiki-wi-ev")).toContainText("Answered A · Test Owner");
    await expect(row(page, "ask", "O1")).toHaveCount(0);
  });

  test("a card's table keeps a short heading on one line, and only the table scrolls", async ({ page }) => {
    await openInbox(page, OTHER);
    const o1 = row(page, "default", "O1");
    await o1.locator(".wiki-wi-row").click();
    const table = o1.locator(".wiki-wi-context table");
    await expect(table).toBeVisible();
    for (const width of [1440, 900, 430]) {
      await page.setViewportSize({ width, height: 900 });
      const heads = await table.locator("th").evaluateAll((els) => els.map((e) => {
        const r = document.createRange();
        r.selectNodeContents(e);
        return { text: e.textContent, lines: new Set([...r.getClientRects()].map((b) => Math.round(b.top))).size };
      }));
      expect(heads, `headings at ${width}`).toEqual(["What", "Today", "A", "B"].map((text) => ({ text, lines: 1 })));
      const fits = await o1.locator(".wiki-wi-detail").evaluate((e) => ({
        detail: e.scrollWidth <= e.clientWidth,
        board: e.closest("#wikiWorkInbox")!.scrollWidth <= e.closest("#wikiWorkInbox")!.clientWidth,
        page: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      }));
      expect(fits, `sideways at ${width}`).toEqual({ detail: true, board: true, page: true });
    }
    // The last width is too narrow for the long name: the table's own box scrolls it.
    expect(await table.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
  });

  test("a default-only wiki opens that lane; its card shows choice rows; Take answers with the recommendation and the note", async ({ page }) => {
    // The triage line's answer is held: when it lands, the card draws itself again.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/wiki/decision-triage/status*", async (route) => {
      await held;
      await route.fallback();
    });
    await openInbox(page, OTHER);
    await expect(count(page, "default")).toHaveText("1");
    expect(await lane(page, "default").evaluate((d) => (d as HTMLDetailsElement).open)).toBe(true);
    await expect(page.locator("#wikiWorkInbox .wiki-wi-empty")).toHaveText("Nothing to close · for you · to pass on.");
    const o1 = row(page, "default", "O1");
    await expect(o1.locator(".wiki-wi-q")).toContainText("O1 · Default this?");
    await o1.locator(".wiki-wi-row").click();
    const detail = o1.locator(".wiki-wi-detail");
    await expect(detail.locator(".wiki-wi-context strong")).toHaveText("bold");
    await expect(detail.locator(".wiki-wi-choice")).toHaveText([/^A\s*first way cheap\.$/, /^B\s*second way safe\.\s*Recommended$/]);
    await expect(detail.locator(".wiki-wi-choice.rec")).toHaveAttribute("data-wi-row", "B");
    await expect(detail.locator(".wiki-wi-why")).toHaveText(/^Why B\s+It holds\.$/);
    expect(await detail.textContent()).not.toContain("**");
    await expect(detail).not.toContainText("Default this?");
    // The letter is the pick: it presses, and Answer wakes.
    await detail.locator('.wiki-wi-choice [data-wi-choice="A"]').click();
    await expect(o1.locator('.wiki-wi-choice [data-wi-choice="A"]')).toHaveAttribute("aria-pressed", "true");
    // The pressed letter stays legible in the explicit Light and Dark themes
    // (white on --accent was 4.3:1 in Dark), set as theme.ts sets them.
    await page.mouse.move(0, 0);
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; delete document.documentElement.dataset.palette; }, theme);
      expect(await contrastOf(o1.locator('.wiki-wi-choice [data-wi-choice="A"]')), `pressed letter in ${theme}`).toBeGreaterThanOrEqual(4.5);
    }
    await page.evaluate(() => { delete document.documentElement.dataset.theme; });
    await expect(o1.locator('[data-wi-act="answer"]')).toBeEnabled();
    await o1.locator('.wiki-wi-choice [data-wi-choice="A"]').click();
    const note = o1.locator("[data-wi-note]");
    await note.click();
    await page.keyboard.type("Until the summer.");
    // Not Home: macOS does not move the caret on it.
    await note.evaluate((t) => { (t as HTMLTextAreaElement).setSelectionRange(0, 0); t.setAttribute("data-e2e-old", ""); });
    release();
    await expect(o1.locator("[data-e2e-old]")).toHaveCount(0);
    await expect(note).toBeFocused();
    await page.keyboard.type("Only ");
    await expect(note).toHaveValue("Only Until the summer.");
    await o1.locator('[data-wi-act="take"]').click();
    await expect(lane(page, "default")).toHaveCount(0);
    await expect(row(page, "close", "O1").locator(".wiki-wi-ev")).toContainText("Answered B");
    const stored = await sql!`SELECT choice, body FROM wiki_answers WHERE wiki = ${OTHER} AND question_id = 'O1'`;
    expect(stored.map((r) => [r.choice, r.body])).toEqual([["B", "Only Until the summer."]]);
  });

  test("Close previews the lines, writes them, and the page reads closed", async ({ page }) => {
    await openInbox(page, KODE);
    const o2 = row(page, "close", "O2");
    await o2.locator(".wiki-wi-row").click();
    await o2.locator('[data-wi-act="preview"]').click();
    await expect(o2.locator(".wiki-wi-pre")).toHaveText(/- \*\*O2\*\* — See the card\. Closed \d{4}-\d{2}-\d{2} \(D1\)\.\n- \*\*D1\*\* — Answer A on card O2\. Test Owner, \d{2}\.\d{2}\.\d{4}\./);
    const before = await count(page, "close").textContent();
    await o2.locator('[data-wi-act="close"]').click();
    await expect(row(page, "close", "O2")).toHaveCount(0);
    await expect(count(page, "close")).toHaveText(String(Number(before) - 1));
    // Its row held focus and is gone: the lane has it.
    await expect(lane(page, "close").locator(":scope > summary")).toBeFocused();
    const res = await page.request.get(`${BASE}/api/wiki/page?wiki=${KODE}&relPath=${encodeURIComponent(REL)}`);
    expect(res.status()).toBe(200);
    const html = ((await res.json()) as { html: string }).html;
    expect(html).toContain('data-question-id="O2" data-question-state="decided" data-question-decision="D1"');
    expect(html).toMatch(/See the card\. Closed \d{4}-\d{2}-\d{2} \(D1\)\./);
  });

  test("/models' last-run entry carries the run's reason, escaped", async ({ page }) => {
    // This server's pass is off (SCHEDULER_ENABLED=false), so it covers no wiki: the overview is stubbed.
    const reason = `${TRIAGE_REASON} <img src=x onerror="window.__xss=1">`;
    await page.route("**/api/wiki/decision-triage/overview", (route) => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({
        pass: { on: true, why: null, modelOff: true, model: "m", hour: 5, covered: [KODE], skipped: [] },
        wikis: [{ wiki: KODE, lastRun: { at: Date.now(), outcome: "partial", reason, cards: 3, model: "none", codeFacts: 1 }, reposNotFound: [], nextDueAt: null }],
      }),
    }));
    await page.goto(`${BASE}/models`);
    const lastRuns = page.locator("#triageKv dt:text-is(\"Last runs\") + dd");
    await expect(lastRuns).toContainText(`partial (${reason})`);
    expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined();
  });
});
