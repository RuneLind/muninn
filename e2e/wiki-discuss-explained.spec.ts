/**
 * Discuss v3 P5 (mimir plan muninn-wiki-discuss-v3, PR 5): «Explained».
 *
 * What the unit tests cannot reach: real selections in a browser on a page
 * where a word stands on many lines (inside a `<Question>` card, a Fold, a
 * bold-label list the reader draws as a `label-grid`, a nested list and a
 * table inside a list item), real turns on the engine, and then a BROWSER
 * RELOAD: the ✨ marks rebuilt from the thread read at the copies that were
 * explained (never at another copy), the card that was open opened again,
 * the Explained tab's rows in last-turn order with «current», a follow-up
 * from a reopened card carrying its copy's stored context to the engine
 * (`location` on the ledger row), Explain on an explained passage opening its
 * card with no POST (D6), an applied edit's card back at the new text where
 * that text stands twice, and the D10 row where a passage is gone or its
 * surroundings changed. Since Discuss v3 P6 (the pane's Discuss tab gone): an
 * Apply outcome whose card cannot be shown lands on its group's row in the
 * Explained tab (ruling 1), a link to a whole-page turn opens the page card
 * at it (ruling 2), and a row reveals its passage (the tab's chip's job).
 * Since D15: an edit applied next to a fence or a Fold is placed after a
 * reload by the side its Apply stored as cut, never at a twin.
 *
 * Its own muninn with `e2eEnv()`, a git wiki with no remote in a temp dir
 * (`WIKI_EXTRA`), a throwaway `claude-sdk` bot under `MUNINN_BOTS_DIR`, a chat
 * user seeded here as the bot's default, and the fake Messages API run by
 * `bun` as its own process (`e2e/fake-messages-api-server.ts`). An edit is
 * put on a finished turn's row by hand (the fake answers every turn with the
 * same plain text); its preview and Apply are the real routes.
 * `E2E_SHOTS=<dir>` saves one screenshot per state.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("wiki-discuss-explained");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const WIKI = "e2e-discuss-explained";
const REL = "plans/felttap.mdx";
const OTHER = "plans/other.mdx";
const BOT = "explainbot";
const USER = "e2e-explained-user";
const ANSWER = "EXPLAINED-ANSWER: the gate is named here.";
const OLD = "with the date on the Brief's Status line.";
const NEW = "with the Status line, not the frontmatter.";
/** First after a Fold's closing tag: the write's context stops at that tag (fix round 1 batch 4). */
const FOLD_OLD = "The fold note says the ramp shuts early.";
const FOLD_NEW = "The fold note says the ramp shuts at noon.";
/** «TWFA» stands on many lines, in the shapes the felttap page has. */
const PAGE = [
  "---",
  "title: Felttap og TWFA",
  "---",
  "",
  "# Felttap og TWFA",
  "",
  "## Brief",
  "",
  "TWFA alpha starts the gate.",
  "",
  "TWFA beta holds the gate.",
  "",
  "The TWFA gamma copy is the one.",
  "",
  "TWFA delta closes the gate.",
  "",
  "- **Felttap.** The TWFA rule reads the field.",
  "- **Gate.** The second TWFA line holds.",
  "- **Night.** Plain words and TWFA in them.",
  "",
  "1. Outer step names TWFA.",
  "   - Inner bullet keeps TWFA close.",
  "   - Inner bullet two.",
  "",
  "- A list item with a table:",
  "",
  "  | Key | Value |",
  "  |---|---|",
  "  | TWFA | the first cell |",
  "  | Other | TWFA again |",
  "",
  '<Question id="Q1">',
  "",
  "Does TWFA cover the night route?",
  "",
  "</Question>",
  "",
  '<Fold title="More">',
  "",
  "Folded TWFA text here.",
  "",
  "</Fold>",
  "",
  FOLD_OLD,
  "",
  "## Rules",
  "",
  "- **R2, behind.** The check compares the frontmatter `status_date` " + OLD,
  "- **R4.** The rule compares " + NEW,
  "",
  "The north pier opens at six.",
  "",
  "The south pier opens at six.",
  "",
  "## After",
  "",
  "A closing paragraph keeps the lines above off the page's bottom edge.",
  "",
  "Another closing paragraph, for the same reason.",
  "",
].join("\n");
const lineOf = (text: string) => PAGE.split("\n").findIndex((l) => l.includes(text)) + 1;
const GAMMA_LINE = lineOf("The TWFA gamma copy");
const INNER_LINE = lineOf("Inner bullet keeps TWFA");
const OTHER_PAGE = ["---", "title: Other plan", "---", "", "# Other plan", "", "The ramp TWFA closes at nine.", ""].join("\n");
const RULES = "# Rules\n\nAnswer the question first.\n";

let server: ChildProcess | undefined;
let fake: ChildProcess | undefined;
let root = "";
let scratch = "";
let sql: ReturnType<typeof postgres> | null = null;
const shots = process.env.E2E_SHOTS ?? "";

const GIT_IDENT = { GIT_AUTHOR_NAME: "e2e", GIT_AUTHOR_EMAIL: "e2e@example.invalid", GIT_COMMITTER_NAME: "e2e", GIT_COMMITTER_EMAIL: "e2e@example.invalid" };
function git(...args: string[]): string {
  const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", env: { ...process.env, ...GIT_IDENT } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** The page as given, committed; the wiki has no remote. */
async function writePage(text: string): Promise<void> {
  await writeFile(path.join(root, REL), text, "utf8");
  git("add", "-A");
  if (git("status", "--porcelain").trim()) git("commit", "-q", "-m", "fixture");
  expect(git("remote").trim()).toBe("");
}

async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`), fullPage: false });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

function startFake(): Promise<{ url: string }> {
  fake = spawn("bun", ["--no-env-file", path.join(REPO_ROOT, "e2e/fake-messages-api-server.ts")], {
    cwd: REPO_ROOT,
    env: { ...process.env, FAKE_API_CHUNKS: JSON.stringify([ANSWER]), FAKE_API_DELAY_MS: "50" },
    stdio: ["ignore", "pipe", "inherit"],
    detached: true,
  });
  return new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error("the fake Messages API did not start")), 15_000);
    fake!.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const url = /FAKE_API_URL=(\S+)/.exec(out)?.[1];
      if (url) {
        clearTimeout(timer);
        resolve({ url });
      }
    });
  });
}

test.beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "muninn-e2e-discuss-explained-"));
  root = path.join(scratch, "wiki");
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, REL), PAGE, "utf8");
  await writeFile(path.join(root, OTHER), OTHER_PAGE, "utf8");
  await writeFile(path.join(root, ".wiki-agent.md"), RULES, "utf8");
  // A tracker, so graph mode answers (the hidden-card rows of fix round 1 batch 2).
  await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ trackers: [{ id: "jira", projects: ["DEMO"], hosts: ["example.invalid"] }] }), "utf8");
  const init = spawnSync("git", ["init", "-q", "-b", "main", root], { encoding: "utf8" });
  if (init.status !== 0) throw new Error(`git init: ${init.stderr}`);
  git("config", "user.name", "e2e");
  git("config", "user.email", "e2e@example.invalid");
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
  const bot = path.join(scratch, "bots", BOT);
  await mkdir(bot, { recursive: true });
  await writeFile(path.join(bot, "CLAUDE.md"), "# e2e explained bot\n\nCreated by e2e/wiki-discuss-explained.spec.ts.\n");
  await writeFile(path.join(bot, "config.json"), JSON.stringify({ connector: "claude-sdk", model: "claude-sonnet-4-5", timeoutMs: 120000 }));
  await mkdir(path.join(scratch, "claude-config"), { recursive: true });
  await mkdir(path.join(scratch, "agent-home"), { recursive: true });
  const f = await startFake();

  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  await sql`DELETE FROM threads WHERE user_id = ${USER}`;
  await sql`DELETE FROM wiki_discuss_turns WHERE wiki = ${WIKI}`;
  await sql`INSERT INTO users (id, username, platform) VALUES (${USER}, 'E2E Explained', 'web') ON CONFLICT (id) DO NOTHING`;
  await sql`INSERT INTO bot_default_user (bot_name, user_id) VALUES (${BOT}, ${USER}) ON CONFLICT (bot_name) DO UPDATE SET user_id = EXCLUDED.user_id`;
  await sql`INSERT INTO threads (user_id, bot_name, name, is_active) VALUES (${USER}, ${BOT}, 'main', true)`;

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${root}`,
      MUNINN_BOTS_DIR: path.join(scratch, "bots"),
      RESEARCH_BOT: BOT,
      PLAN_CARD_BIN: "",
      DECISION_TRIAGE_REPO_ROOTS: "",
      MUNINN_AGENT_CWD: path.join(scratch, "agent-home"),
      ANTHROPIC_BASE_URL: f.url,
      ANTHROPIC_API_KEY: "sk-e2e-dummy",
      ANTHROPIC_AUTH_TOKEN: "",
      CLAUDE_CODE_OAUTH_TOKEN: "",
      CLAUDE_CODE_USE_VERTEX: "",
      CLAUDE_CONFIG_DIR: path.join(scratch, "claude-config"),
      ...GIT_IDENT,
    },
    stdio: process.env.E2E_DEBUG_SERVER ? "inherit" : "ignore",
    detached: true,
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`);
      if (res.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(async () => {
  for (const p of [server, fake]) {
    if (!p?.pid) continue;
    try {
      process.kill(-p.pid, "SIGTERM");
    } catch {
      /* gone */
    }
  }
  if (sql) {
    await sql`DELETE FROM threads WHERE user_id = ${USER}`.catch(() => {});
    await sql`DELETE FROM wiki_discuss_turns WHERE wiki = ${WIKI}`.catch(() => {});
    await sql.end({ timeout: 2 });
  }
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

test.use({ viewport: { width: 1360, height: 1100 } });

// Each test starts on the fixture page with no thread.
test.beforeEach(async () => {
  await writePage(PAGE);
  await sql!`DELETE FROM threads WHERE user_id = ${USER} AND kind = 'wiki'`;
  await sql!`DELETE FROM wiki_discuss_turns WHERE wiki = ${WIKI}`;
});

const card = (page: Page) => page.locator("#articleWrap .wiki-sel-card[data-sel-turn]");
const marks = (page: Page) => page.locator("#articleWrap .wiki-explained-mark");
const rowsEl = (page: Page) => page.locator("#explainedBody .wiki-explained-row");

async function openPage(page: Page, rel = REL): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(rel)}`);
  await expect(page.locator("#articleWrap .wiki-article")).toContainText("TWFA alpha starts the gate.");
}

/** Count the discuss POSTs (turns) the page sends from now on. */
function countTurnPosts(page: Page): { n: number } {
  const c = { n: 0 };
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/wiki/discuss") c.n++;
  });
  return c;
}

/** A real mouse drag over the first copy of `text` after `after`'s first copy
 *  (`skip`: that many copies later). */
async function dragSelect(page: Page, text: string, after: string, skip = 0): Promise<void> {
  await page.evaluate(() => getSelection()!.removeAllRanges());
  const at = await page.evaluate(
    ({ text, after, skip }) => {
      const article = document.querySelector("#articleWrap .wiki-article")!;
      const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
      const nodes: { t: Text; at: number }[] = [];
      let all = "";
      for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
        if (t.parentElement?.closest(".wiki-sel-card, button, [data-reader-only]")) continue;
        nodes.push({ t, at: all.length });
        all += t.data;
      }
      const from = all.indexOf(after);
      if (from === -1) throw new Error(`no text ${after}`);
      let i = all.indexOf(text, from);
      for (let k = 0; k < skip && i !== -1; k++) i = all.indexOf(text, i + 1);
      if (i === -1) throw new Error(`no text ${text}`);
      const find = (n: number, end: boolean) => nodes.findLast((x) => (end ? x.at < n : x.at <= n))!;
      const s = find(i, false);
      const e = find(i + text.length, true);
      const r = document.createRange();
      r.setStart(s.t, i - s.at);
      r.setEnd(e.t, i + text.length - e.at);
      // The range itself into the middle of the article pane (its parent may be the whole article).
      const wrap = document.getElementById("articleWrap")!;
      const box = wrap.getBoundingClientRect();
      wrap.scrollTop += r.getBoundingClientRect().top - box.top - box.height / 2;
      const rects = r.getClientRects();
      const a = rects[0]!;
      const b = rects[rects.length - 1]!;
      return { x0: a.left + 1, y0: a.top + a.height / 2, x1: b.right - 1, y1: b.top + b.height / 2 };
    },
    { text, after, skip },
  );
  await page.mouse.move(at.x0, at.y0);
  await page.mouse.down();
  await page.mouse.move(at.x1, at.y1, { steps: 8 });
  await page.mouse.up();
  expect(await page.evaluate(() => getSelection()!.toString())).toBe(text);
}

/** No turn of the wiki still running (a new Explain while one runs takes the classic path). */
async function turnsSettled(): Promise<void> {
  await expect.poll(async () => (await sql!`SELECT count(*)::int AS n FROM wiki_discuss_turns WHERE wiki = ${WIKI} AND end_state = 'running'`)[0]!.n, { timeout: 60_000 }).toBe(0);
}

/** Explain on `text` after `after` (`skip`: see {@link dragSelect}): a card answered. */
async function explain(page: Page, text: string, after: string, skip = 0): Promise<void> {
  await turnsSettled();
  await dragSelect(page, text, after, skip);
  await page.locator("#wikiSelBar #wikiExplainBtn").click();
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator(".wiki-discuss-answer").first()).toContainText("EXPLAINED-ANSWER", { timeout: 90_000 });
  await turnsSettled();
}

/** A follow-up from the open card's box; waits for its answer. */
async function followUp(page: Page, question: string, n: number): Promise<void> {
  await page.evaluate(() => getSelection()!.removeAllRanges());
  const input = card(page).locator("[data-sel-followup-input]");
  await expect(card(page).locator("[data-sel-followup-send]")).toBeEnabled({ timeout: 30_000 });
  await input.fill(question);
  await input.press("Enter");
  await expect(card(page).locator(".wiki-sel-turn")).toHaveCount(n);
  await expect(card(page).locator(".wiki-sel-turn").nth(n - 1).locator(".wiki-discuss-answer")).toContainText("EXPLAINED-ANSWER", { timeout: 90_000 });
  await turnsSettled();
}

/** The open card stands after the text `a` and before `b`, in the article's text order. */
function cardAfter(page: Page, a: string, b: string): Promise<boolean> {
  return page.evaluate(
    ({ a, b }) => {
      const text = document.querySelector("#articleWrap .wiki-article")!.textContent ?? "";
      const c = document.querySelector("#articleWrap .wiki-sel-card")!.textContent ?? "";
      const at = text.indexOf(c);
      return at > text.indexOf(a) && at < text.indexOf(b);
    },
    { a, b },
  );
}

/** The live thread's ledger rows, oldest first. */
async function ledger(): Promise<{ id: string; seq: number; origin_turn_id: string | null; selection: string | null; location: { found?: string; fromLine?: number } | null }[]> {
  return (await sql!`
    SELECT w.id, w.seq, w.origin_turn_id, w.selection, w.location
    FROM wiki_discuss_turns w JOIN threads t ON t.id = w.thread_id
    WHERE t.kind = 'wiki' AND t.wiki = ${WIKI} AND t.rel_path = ${REL} AND t.closed_at IS NULL
    ORDER BY w.seq`) as never;
}

/**
 * For each ✨ mark (page order): which copy of `word` (0-based, page order,
 * the page's own text only) ends right before it, and the mark's turn count.
 */
function markedCopies(page: Page, word: string): Promise<{ copy: number; count: string }[]> {
  return page.evaluate((word) => {
    const article = document.querySelector("#articleWrap .wiki-article")!;
    const copies: Range[] = [];
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    const nodes: { t: Text; at: number }[] = [];
    let all = "";
    for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
      if (t.parentElement?.closest(".wiki-sel-card, button, [data-reader-only]")) continue;
      nodes.push({ t, at: all.length });
      all += t.data;
    }
    for (let i = all.indexOf(word); i !== -1; i = all.indexOf(word, i + 1)) {
      const e = nodes.findLast((x) => x.at < i + word.length)!;
      const r = document.createRange();
      r.setStart(e.t, i + word.length - e.at);
      r.collapse(true);
      copies.push(r);
    }
    return Array.from(article.querySelectorAll(".wiki-explained-mark")).map((m) => {
      let copy = -1;
      copies.forEach((r, k) => {
        if (r.comparePoint(m, 0) >= 0) copy = k;
      });
      return { copy, count: m.getAttribute("data-turns") ?? "" };
    });
  }, word);
}

/** The 0-based copy of «TWFA» in the article's text (page order) that is
 *  the first after `after`'s start. The source holds the copies in the same
 *  order (no component here reorders text); the title's H1 is the article
 *  head's, not the article's. */
function copyIndex(after: string, word = "TWFA"): number {
  const body = PAGE.slice(PAGE.indexOf("## Brief"));
  const from = body.indexOf(after);
  let k = 0;
  for (let i = body.indexOf(word); i !== -1 && i < from; i = body.indexOf(word, i + 1)) k++;
  return k;
}

test("explain two passages, reload: both marks and the open card are back; a follow-up from it carries its copy's context; rows in last-turn order with «current»; Explain again sends nothing", async ({ page }) => {
  test.setTimeout(420_000);
  await openPage(page);
  await explain(page, "TWFA", "The TWFA gamma");
  await explain(page, "TWFA", "Inner bullet keeps");
  await expect.poll(async () => (await ledger()).length).toBe(2);
  const gamma = copyIndex("The TWFA gamma");
  const inner = copyIndex("Inner bullet keeps");
  expect(gamma).toBeGreaterThan(0);

  await page.reload();
  await expect(page.locator("#articleWrap .wiki-article")).toContainText("TWFA alpha starts the gate.");
  // Both marks, each at the copy explained, one turn each.
  await expect(marks(page)).toHaveCount(2, { timeout: 30_000 });
  expect(await markedCopies(page, "TWFA")).toEqual([
    { copy: gamma, count: "1" },
    { copy: inner, count: "1" },
  ]);
  // The card that was open (the inner bullet's) is open again, under its list item.
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator(".wiki-sel-turn")).toHaveCount(1);
  await expect.poll(() => card(page).evaluate((el) => el.closest("li")?.firstChild?.textContent ?? "")).toContain("Inner bullet keeps");
  await shot(page, "1-reload-marks-card");

  // The Explained tab, reached from the collapsed pane's strip: the inner bullet's row first, «current».
  await page.locator('.wiki-conn-pane button.wiki-pane-btn[data-pane-toggle="right"]:visible').first().click();
  await expect(page.locator(".wiki-layout")).toHaveClass(/\bright-collapsed\b/);
  await page.locator('#wikiConnStrip [data-pane-open="explained"]').click();
  await expect(page.locator(".wiki-layout")).not.toHaveClass(/\bright-collapsed\b/);
  await expect(page.locator('[data-conntab="explained"]')).toHaveClass(/\bactive\b/);
  await expect(rowsEl(page)).toHaveCount(2);
  await expect(rowsEl(page).nth(0)).toHaveAttribute("data-current", "");
  await expect(rowsEl(page).nth(0)).toContainText("TWFA");
  await expect(rowsEl(page).nth(0)).toContainText("Explain");
  await expect(rowsEl(page).nth(0)).toContainText("1 turn");
  await shot(page, "2-explained-tab");

  // A follow-up from the reopened card: the engine places it on the inner bullet's line.
  await followUp(page, "And the inner bullet?", 2);
  await expect.poll(async () => (await ledger()).length).toBe(3);
  const after = await ledger();
  expect(after[2]!.origin_turn_id).toBe(after[1]!.id);
  expect(after[2]!.location?.fromLine).toBe(INNER_LINE);

  // The first passage from its row: its card with its one turn; a follow-up makes it current.
  await rowsEl(page).nth(1).click();
  await expect(card(page).locator(".wiki-sel-turn")).toHaveCount(1);
  await expect.poll(() => cardAfter(page, "gamma copy is the one.", "TWFA delta")).toBe(true);
  await followUp(page, "And gamma?", 2);
  await expect.poll(async () => (await ledger()).length).toBe(4);
  expect((await ledger())[3]!.location?.fromLine).toBe(GAMMA_LINE);
  // The gamma passage's row is first now, «current», with its two turns.
  await expect(rowsEl(page).nth(0)).toHaveAttribute("data-explained-group", after[0]!.id);
  await expect(rowsEl(page).nth(0)).toHaveAttribute("data-current", "");
  await expect(rowsEl(page).nth(0)).toContainText("2 turns");
  await expect(rowsEl(page).nth(1)).toHaveAttribute("data-explained-group", after[1]!.id);
  await expect(rowsEl(page).nth(1)).not.toHaveAttribute("data-current", "");

  // Explain on the gamma copy again: its card opens with both turns, no POST.
  await card(page).locator("[data-sel-card-close]").click();
  const posts = countTurnPosts(page);
  await dragSelect(page, "TWFA", "The TWFA gamma");
  await page.locator("#wikiSelBar #wikiExplainBtn").click();
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator(".wiki-sel-turn")).toHaveCount(2);
  await page.waitForTimeout(500);
  expect(posts.n).toBe(0);
  expect((await ledger()).length).toBe(4);
});

/** Apply `old` → `neu` from the card of a passage explained on `text` (after
 *  `after`), the edit put on its turn by hand; waits for the write. */
async function applyFromCard(page: Page, text: string, after: string, old: string, neu: string, expected: string): Promise<string> {
  await explain(page, text, after);
  const [t1] = await ledger();
  await sql!`UPDATE wiki_discuss_turns SET proposed_edit = ${sql!.json({ edits: [{ claimIndex: 0, verdict: "", old, new: neu, reason: "Corrected." }], dropped: [], overLimit: false } as never)} WHERE id = ${t1!.id}`;
  await page.reload();
  await expect(card(page)).toBeVisible({ timeout: 30_000 });
  const ready = card(page).locator('.wiki-discuss-edit[data-edit-state="ready"]');
  await expect(ready).toBeVisible({ timeout: 30_000 });
  await ready.locator("[data-discuss-apply]").click();
  await expect.poll(() => readFile(path.join(root, REL), "utf8")).toBe(expected);
  await expect(card(page).locator('.wiki-discuss-edit[data-edit-state="applied"]')).toBeVisible();
  return t1!.id;
}

/** After a reload: the one Explained group placed at `text` (its mark and its card there), or the D10 row. */
async function expectPlacedAfterReload(page: Page, text: string | null): Promise<void> {
  await page.reload();
  await page.locator('[data-conntab="explained"]').click();
  await expect(rowsEl(page)).toHaveCount(1, { timeout: 30_000 });
  if (text === null) {
    await expect(rowsEl(page).first()).toHaveAttribute("data-unplaced", "");
    await expect(marks(page)).toHaveCount(0);
    await expect(card(page)).toHaveCount(0);
    return;
  }
  await expect(rowsEl(page).first()).not.toHaveAttribute("data-unplaced", "");
  await expect(marks(page)).toHaveCount(1);
  expect(await marks(page).first().evaluate((m) => m.parentElement?.textContent ?? "")).toContain(text);
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator(".wiki-sel-card-moved")).toHaveCount(0);
}

/** Which copy of `word` (0-based, page order) the Discuss chip flashed: the
 *  first flash seen within 3 s of the press (it fades), else -1. */
function flashedCopy(page: Page, word: string): Promise<number> {
  return page.evaluate(async (word) => {
    const until = Date.now() + 3_000;
    for (;;) {
      const k = once();
      if (k !== -1 || Date.now() > until) return k;
      await new Promise((r) => setTimeout(r, 25));
    }
    function once(): number {
      const article = document.querySelector("#articleWrap .wiki-article")!;
      const hl = (globalThis as unknown as { CSS: { highlights?: Map<string, Set<Range>> } }).CSS.highlights?.get("wiki-range-flash");
      const range = hl && hl.size ? [...hl][0]! : null;
      if (!range) return -1;
      const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
      let k = 0;
      for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
        if (n.parentElement?.closest(".wiki-sel-card, button")) continue;
        for (let at = n.data.indexOf(word); at !== -1; at = n.data.indexOf(word, at + 1), k++) {
          const copy = document.createRange();
          copy.setStart(n, at);
          copy.setEnd(n, at + word.length);
          if (range.compareBoundaryPoints(Range.START_TO_START, copy) <= 0 && range.compareBoundaryPoints(Range.END_TO_END, copy) >= 0) return k;
        }
      }
      return -1;
    }
  }, word);
}

/** Hold every GET read of the page's discussion (the light `?who=1` read and the full one) for `ms`. */
async function slowReads(page: Page, ms: number): Promise<void> {
  await page.route(/\/api\/wiki\/discuss\/thread\?/, async (route) => {
    if (route.request().method() === "GET") await new Promise((r) => setTimeout(r, ms));
    await route.continue();
  });
}

/** Put an edit (OLD → NEW, on the Rules line) on ledger row `id`. */
async function editOn(id: string): Promise<void> {
  await sql!`UPDATE wiki_discuss_turns SET proposed_edit = ${sql!.json({ edits: [{ claimIndex: 0, verdict: "", old: OLD, new: NEW, reason: "R2." }], dropped: [], overLimit: false } as never)} WHERE id = ${id}`;
}

/** Ruling 1 (Discuss v3 P6): the Explained tab shown, and group `id`'s row
 *  carrying the Apply's outcome on one line; `text` a part of that line. */
async function expectRowOutcome(page: Page, id: string, kind: "applied" | "refused" | "check", text?: string): Promise<void> {
  await expect(page.locator('[data-conntab="explained"]')).toHaveClass(/\bactive\b/, { timeout: 30_000 });
  const line = page.locator(`#explainedBody .wiki-explained-row[data-explained-group="${id}"] .wiki-explained-outcome`);
  await expect(line).toHaveAttribute("data-outcome", kind, { timeout: 30_000 });
  if (text) await expect(line).toContainText(text);
  await expect(page.locator("#discussBody")).toHaveCount(0);
}

/** The fixture with a `for="dev"` Fold before the plain one (which Overview
 *  hid until 2026-12-01; it now shows it as All does). */
// The line ref is what Overview hides on the page, so it has the lens switch.
const PAGE_DEV = PAGE.replace('<Fold title="More">', '<Fold title="Dev notes" for="dev">\n\nDev TWFA text here.\n\nChecked (`src/main/Gate.kt:12`).\n\n</Fold>\n\n<Fold title="More">');
const foldSummary = (page: Page, title: string) => page.locator(`#articleWrap .wiki-article details.fold:has(summary:has-text("${title}")) > summary`);

/** Hold the Apply's write until `release()`; `seen` resolves when it is sent. */
async function holdApply(page: Page): Promise<{ seen: Promise<void>; release: () => void }> {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let arrived!: () => void;
  const seen = new Promise<void>((r) => (arrived = r));
  await page.route("**/api/wiki/discuss/apply", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    if (typeof body.previewHash === "string") {
      arrived();
      await held;
    }
    await route.continue();
  });
  return { seen, release };
}

/** An Apply that writes while the reader hides its own card's passage by `how`
 *  (`lens`: switches to Overview, which since 2026-12-01 hides only line refs,
 *  so the passage and its card stay shown). */
async function applyHidden(page: Page, how: "fold" | "lens" | "graph"): Promise<void> {
  await writePage(PAGE_DEV);
  await openPage(page);
  if (how === "fold") {
    await foldSummary(page, "More").click();
    await explain(page, "Folded TWFA text here.", "More");
  } else if (how === "lens") {
    await foldSummary(page, "Dev notes").click();
    await explain(page, "Dev TWFA text here.", "Dev notes");
  } else {
    await explain(page, "pier opens at six", "The north pier");
  }
  const [t1] = await ledger();
  await editOn(t1!.id);
  await page.reload();
  const ready = card(page).locator('.wiki-discuss-edit[data-edit-state="ready"]');
  await expect(ready).toBeVisible({ timeout: 30_000 });
  const { seen, release } = await holdApply(page);
  await ready.locator("[data-discuss-apply]").click();
  await seen;
  if (how === "fold") {
    // Closed after the reload; opened, then closed by the reader.
    await foldSummary(page, "More").click();
    await foldSummary(page, "More").click();
    await expect(page.locator('#articleWrap .wiki-article details.fold:has(summary:has-text("More"))')).not.toHaveAttribute("open", "");
  } else if (how === "lens") {
    await page.locator('button[data-lens="overview"]').first().click();
    await expect(page.locator("#articleWrap .wiki-article")).toHaveClass(/lens-overview/);
    await expect(card(page)).toBeVisible();
  } else {
    await page.locator("#wikiGraphToggle").click();
    await expect(card(page)).toBeHidden();
  }
  release();
  await expect.poll(() => readFile(path.join(root, REL), "utf8")).toBe(PAGE_DEV.replace(OLD, NEW));
}

test("Start over from elsewhere: with no card open, the next read of the page empties the marks and the list; with a card open, its next send is refused as closed, the card says so, and the marks and the list empty", async ({ page }) => {
  test.setTimeout(300_000);
  await openPage(page);
  await explain(page, "pier opens at six", "The north pier");
  await expect(marks(page)).toHaveCount(1);
  // /chat's Start over (the reader has none since Discuss v3 P6), with the card closed.
  {
    const [thread] = await sql!`SELECT id FROM threads WHERE kind = 'wiki' AND wiki = ${WIKI} AND rel_path = ${REL} AND closed_at IS NULL`;
    expect((await page.request.post(`${BASE}/api/wiki/discuss/thread/close`, { data: { threadId: thread!.id } })).ok()).toBe(true);
  }
  await card(page).locator("[data-sel-card-close]").click();
  await page.reload();
  await expect(page.locator("#articleWrap .wiki-article")).toContainText("TWFA alpha starts the gate.");
  await page.locator('[data-conntab="explained"]').click();
  await expect(page.locator("#explainedBody")).toContainText("Nothing is explained on this page yet", { timeout: 30_000 });
  await expect(rowsEl(page)).toHaveCount(0);
  await expect(marks(page)).toHaveCount(0);

  // Started over elsewhere (another tab, /chat): the thread is closed under the open page.
  await explain(page, "pier opens at six", "The south pier");
  await expect(marks(page)).toHaveCount(1);
  await expect(rowsEl(page)).toHaveCount(1);
  const [thread] = await sql!`SELECT id FROM threads WHERE kind = 'wiki' AND wiki = ${WIKI} AND rel_path = ${REL} AND closed_at IS NULL`;
  expect((await page.request.post(`${BASE}/api/wiki/discuss/thread/close`, { data: { threadId: thread!.id } })).ok()).toBe(true);
  await card(page).locator("[data-sel-followup-input]").fill("Still there?");
  await card(page).locator("[data-sel-followup-input]").press("Enter");
  await expect(card(page)).toContainText("started over elsewhere");
  await expect(marks(page)).toHaveCount(0);
  await expect(rowsEl(page)).toHaveCount(0);
});
