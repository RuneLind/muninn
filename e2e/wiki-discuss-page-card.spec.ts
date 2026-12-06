/**
 * The page card, «Ask here» in a card and the Explained rows in the /wiki
 * reader (Discuss v3 P6, mimir plan muninn-wiki-discuss-v3): what took the
 * pane's Discuss tab's place. This file was the tab's spec (Discuss P3); its
 * cases moved to the tab's homes.
 *
 * What the unit tests cannot reach:
 *
 *  1. **The pane has no Discuss tab; 💬 Discuss opens the page card.** The
 *     card sits under the article head; a question typed in its box runs a
 *     REAL claude-sdk one-shot (the Agent SDK's own CLI binary, on the
 *     read-and-search surface over a real wiki snapshot) against the fake
 *     Messages API, and the turn is stored with no passage. The Explained
 *     tab lists it as «The whole page», never «current», and the row opens
 *     the page card. A follow-up in the card is turn 2 of the same thread;
 *     «⌘ Continue in Claude Code» on the card copies a prompt and marks the
 *     newest answered turn's row.
 *  2. **«Ask here» answers in a card at the passage.** P1's panel reads the
 *     selection and its context in the browser and the card under the bullet
 *     draws the turn; the context the client sent places the passage exactly.
 *  3. **An Explained row reveals its passage itself** (the tab's passage
 *     chip's job until P6): deep in a long run, the copy selected, in a long
 *     closed Fold, across DecisionLog items, also after the article is
 *     rendered anew; and in place: the section bar names the section, a cell
 *     deep in a Query result is inside its `.query-table-wrap`, a wide
 *     table's far-right cell inside its `.tablewrap`. "In view" is a layout
 *     box against `#articleWrap`, which only a browser has.
 *  4. **The read-only wiki.** The page payload still says the wiki has an
 *     agent, but there is no Explained tab and no page card, and 💬 Discuss
 *     sends nothing.
 *
 * Its own muninn with `e2eEnv()`, the wikis in temp dirs (git work trees,
 * which the read-and-search surface needs) through `WIKI_EXTRA`, a throwaway
 * `claude-sdk` bot under `MUNINN_BOTS_DIR`, and the fake Messages API
 * (`src/test/fake-messages-api.ts`) run by `bun` as a process of its own
 * (`e2e/fake-messages-api-server.ts`): the fake is a `Bun.serve`, and
 * Playwright runs this file under Node. The Agent SDK reads the fake's URL
 * and a dummy key from the server's env; `CLAUDE_CONFIG_DIR` points at an
 * empty temp dir so no user settings reach it.
 */

import { test, expect, type Locator, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
import { DISCUSS_HANDOFF_PANEL_ID } from "../src/dashboard/views/components/wiki-discuss-handoff.ts";
import { SEL_HANDOFF_BTN_ID } from "../src/dashboard/views/components/wiki-selection-menu-model.ts";

const PORT = e2ePort("wiki-discuss-page-card");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const WIKI = "e2e-discuss";
const RO_WIKI = "e2e-discuss-ro";
const REL = "plans/first-screen.mdx";
const OTHER_REL = "notes/other.md";
/** An HTML explainer in the agent's wiki: no page card there (fix round 1 H2). */
const EXPLAINER_REL = "notes/board.html";
const CHIP_REL = "plans/chip-targets.mdx";
const DUP = "The ferry leaves at nine on every weekday morning from the north pier.";
const DEEP = "Line 50 of the long run says something different about berth number 50.";
const FOLDED = "Paragraph 40 in the fold talks about crossing number 40 and its tides.";
const CELL = "Berth seventy is the one with the crane.";
const FAR_RIGHT = "Farright the last column holds this.";
const CHIP_PAGE = [
  "---",
  "title: Chip targets",
  "---",
  "",
  "# Chip targets",
  "",
  "## Decisions",
  "",
  "<DecisionLog>",
  "",
  "- **D4** — The older decision keeps the berth list in this page.",
  "- **D5** — The newest decision moves the berth list to a page of its own.",
  "",
  "</DecisionLog>",
  "",
  "## First",
  "",
  DUP,
  "",
  "## Long",
  "",
  ...Array.from({ length: 60 }, (_, k) => `Line ${k} of the long run says something different about berth number ${k}.`),
  "",
  "## Second",
  "",
  DUP,
  "",
  "After the second copy comes a closing note about the summer timetable.",
  "",
  '<Fold title="Forty paragraphs">',
  "",
  ...Array.from({ length: 44 }, (_, k) => `Paragraph ${k} in the fold talks about crossing number ${k} and its tides.\n`),
  "</Fold>",
  "",
  "## Data",
  "",
  '<Query id="Q-1" question="Which berths?" answer="Eighty." csv="chip-data/q1.csv" />',
  "",
  "## Wide",
  "",
  "<ComparisonTable>",
  "",
  `| ${Array.from({ length: 24 }, (_, k) => `Column${k}`).join(" | ")} |`,
  `| ${Array.from({ length: 24 }, () => "---").join(" | ")} |`,
  `| ${Array.from({ length: 23 }, (_, k) => `Widecellvalue${k}withoutanybreaks`).join(" | ")} | ${FAR_RIGHT} |`,
  "",
  "</ComparisonTable>",
  "",
].join("\n");
/** The Query card's result: 80 rows, so its `.query-table-wrap` scrolls. */
const CHIP_CSV = ["berth,note", ...Array.from({ length: 80 }, (_, k) => (k === 70 ? `70,${CELL}` : `${k},Berth ${k} is ordinary`))].join("\n") + "\n";
const BULLET = "R2, behind. The check compares the frontmatter status_date with the date on the Brief's Status line.";
const PAGE = [
  "---",
  "title: First screen claims",
  "---",
  "",
  "# First screen claims",
  "",
  "## Brief",
  "",
  "- **R2, behind.** The check compares the frontmatter `status_date` with the date on the Brief's Status line.",
  "- The night route is unchanged.",
  "",
  "## Long",
  "",
  ...Array.from({ length: 60 }, (_, k) => `Line ${k} of the long section says something different about berth number ${k}.`),
  "",
].join("\n");
const ANSWER_CHUNKS = ["R2 reads the frontmatter ", "`status_date`, not the Status line's date.", "\n\nRead: src/wiki/status-date-check.ts"];

let server: ChildProcess | undefined;
let fake: ChildProcess | undefined;
let root = "";
let roRoot = "";
let botsDir = "";
let scratch = "";
let sql: ReturnType<typeof postgres> | null = null;

function gitInit(dir: string): void {
  const r = spawnSync("git", ["init", "-q", dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git init: ${r.stderr}`);
}

/** Start the fake Messages API and resolve its URL from its first line. */
function startFake(): Promise<string> {
  fake = spawn("bun", ["--no-env-file", path.join(REPO_ROOT, "e2e/fake-messages-api-server.ts")], {
    cwd: REPO_ROOT,
    env: { ...process.env, FAKE_API_CHUNKS: JSON.stringify(ANSWER_CHUNKS), FAKE_API_DELAY_MS: "700" },
    stdio: ["ignore", "pipe", "inherit"],
    detached: true,
  });
  return new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error("the fake Messages API did not start")), 15_000);
    fake!.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const m = /FAKE_API_URL=(\S+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]!);
      }
    });
  });
}

test.beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "muninn-e2e-discuss-page-card-"));
  root = path.join(scratch, "wiki");
  roRoot = path.join(scratch, "wiki-ro");
  botsDir = path.join(scratch, "bots");
  for (const r of [root, roRoot]) {
    await mkdir(path.join(r, "plans"), { recursive: true });
    await mkdir(path.join(r, "notes"), { recursive: true });
    await writeFile(path.join(r, REL), PAGE, "utf8");
    await writeFile(path.join(r, CHIP_REL), CHIP_PAGE, "utf8");
    await mkdir(path.join(r, "plans", "chip-data"), { recursive: true });
    await writeFile(path.join(r, "plans", "chip-data", "q1.csv"), CHIP_CSV, "utf8");
    await writeFile(path.join(r, OTHER_REL), "---\ntitle: Other\n---\n\n# Other\n\nNothing here.\n", "utf8");
    await writeFile(path.join(r, EXPLAINER_REL), "<!doctype html><html><head><title>Board</title></head><body><h1>Board</h1><p>Departures.</p></body></html>", "utf8");
    await writeFile(path.join(r, ".wiki-agent.md"), "# Rules\n\nAnswer the marked passage first, and name the files you read.\n", "utf8");
    gitInit(r);
  }
  const bot = path.join(botsDir, "discussbot");
  await mkdir(bot, { recursive: true });
  await writeFile(path.join(bot, "CLAUDE.md"), "# e2e discuss bot\n\nCreated by e2e/wiki-discuss-page-card.spec.ts.\n");
  await writeFile(path.join(bot, "config.json"), JSON.stringify({ connector: "claude-sdk", model: "claude-sonnet-4-5", timeoutMs: 120000 }));
  await mkdir(path.join(scratch, "claude-config"), { recursive: true });
  await mkdir(path.join(scratch, "agent-home"), { recursive: true });
  const fakeUrl = await startFake();

  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  // Discuss v2 (PR 3): a turn runs on the page's wiki thread, which needs a
  // user. A send names one only once a thread holds it (PR 4), so a page's
  // first turn runs on the bot's default chat user.
  await sql!`INSERT INTO users (id, username, platform) VALUES ('e2e-discuss-user', 'E2E Discuss', 'web') ON CONFLICT (id) DO NOTHING`;
  await sql!`INSERT INTO bot_default_user (bot_name, user_id) VALUES ('discussbot', 'e2e-discuss-user') ON CONFLICT (bot_name) DO UPDATE SET user_id = EXCLUDED.user_id`;
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${root},${RO_WIKI}=${roRoot}`,
      WIKI_READONLY_ROOTS: roRoot,
      MUNINN_BOTS_DIR: botsDir,
      RESEARCH_BOT: "discussbot",
      PLAN_CARD_BIN: "",
      DECISION_TRIAGE_REPO_ROOTS: "",
      MUNINN_AGENT_CWD: path.join(scratch, "agent-home"),
      // The Agent SDK's CLI: the fake API, a dummy key, no user settings, no real credential.
      ANTHROPIC_BASE_URL: fakeUrl,
      ANTHROPIC_API_KEY: "sk-e2e-dummy",
      ANTHROPIC_AUTH_TOKEN: "",
      CLAUDE_CODE_OAUTH_TOKEN: "",
      CLAUDE_CODE_USE_VERTEX: "",
      CLAUDE_CONFIG_DIR: path.join(scratch, "claude-config"),
    },
    stdio: "ignore",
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
      p.kill("SIGTERM");
    }
  }
  await sql?.end({ timeout: 2 });
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

async function openPage(page: Page, wiki: string, rel = REL): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(rel)}`);
  await expect(page.locator("#articleWrap .wiki-article")).toContainText(rel === REL ? "The night route is unchanged." : rel === CHIP_REL ? "Paragraph 43 in the fold" : "Nothing here.");
}

/** Select the bullet's text in the article, as P1's spec does. */
async function selectBullet(page: Page): Promise<void> {
  await page.evaluate(() => {
    const li = Array.from(document.querySelectorAll(".wiki-article li")).find((l) => l.textContent?.startsWith("R2, behind."))!;
    const r = document.createRange();
    r.selectNodeContents(li);
    const sel = getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
  });
}

/** The bullet's box against the article's scroll box. */
function bulletInView(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const li = Array.from(document.querySelectorAll(".wiki-article li")).find((l) => l.textContent?.startsWith("R2, behind."))!;
    const wrap = document.getElementById("articleWrap")!;
    const a = li.getBoundingClientRect();
    const b = wrap.getBoundingClientRect();
    return a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
  });
}

/** Select the `nth` copy of `text` in the article (inside one text node). */
async function selectText(page: Page, text: string, nth = 0): Promise<void> {
  await page.evaluate(
    ([text, nth]) => {
      const article = document.querySelector("#articleWrap .wiki-article")!;
      const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
      let k = 0;
      for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
        for (let at = n.data.indexOf(text as string); at !== -1; at = n.data.indexOf(text as string, at + 1)) {
          if (k++ !== nth) continue;
          const r = document.createRange();
          r.setStart(n, at);
          r.setEnd(n, at + (text as string).length);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(r);
          return;
        }
      }
      throw new Error(`no copy ${nth} of ${text}`);
    },
    [text, nth] as const,
  );
}

/** The passage control for the live selection: the selection bar's item
 *  since Discuss v3 P1, shown on the article's mouseup (a script selection
 *  dispatches none of its own). */
async function passageControl(page: Page): Promise<Locator> {
  await page.evaluate(() => {
    // A reader selects what is on screen: the bar hides while its selection is scrolled away.
    const r = getSelection()!.getRangeAt(0);
    // An inner scroller (a results table, a wide table) first, then the pane.
    (r.startContainer.nodeType === 1 ? (r.startContainer as Element) : r.startContainer.parentElement)!.scrollIntoView({ block: "nearest", inline: "nearest" });
    const wrapEl = document.getElementById("articleWrap")!;
    const box = r.getBoundingClientRect();
    const pane = wrapEl.getBoundingClientRect();
    if (box.bottom > pane.bottom || box.top < pane.top) wrapEl.scrollTop += box.top - pane.top - pane.height / 3;
    document.getElementById("articleWrap")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
  });
  const btn = page.locator(`#wikiSelBar #${SEL_HANDOFF_BTN_ID}`);
  await expect(btn).toBeVisible();
  return btn;
}

/** «Ask here» on the live selection; resolves when its card's answer is done (the card replaces any open one). */
async function askHere(page: Page, question: string): Promise<Locator> {
  await (await passageControl(page)).click();
  const panel = page.locator(`#${DISCUSS_HANDOFF_PANEL_ID}`);
  await expect(panel).toBeVisible();
  await panel.locator("textarea.wiki-handoff-q").fill(question);
  await panel.locator("[data-handoff=ask-here]").click();
  await expect(panel).toBeHidden();
  const card = page.locator('#articleWrap .wiki-sel-card[data-sel-card="ask"]');
  await expect(card).toHaveCount(1);
  await expect(card.locator("[data-sel-copy-answer]")).toBeVisible({ timeout: 90_000 });
  return card;
}

/**
 * What a reveal flashed (an Explained row's, the chip's until P6): the text it flashed (a highlighted range or an
 * element with the flash class), whether that holds the `nth` copy of `text`,
 * whether the `nth` copy's own box is inside `#articleWrap`, whether any
 * `<details>` carries the flash, and whether a wrapper was left in the article.
 */
function revealed(page: Page, text: string, nth = 0) {
  return page.evaluate(
    ([text, nth]) => {
      const article = document.querySelector("#articleWrap .wiki-article")!;
      const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
      let copy: Range | null = null;
      let k = 0;
      for (let n = walker.nextNode() as Text | null; n && !copy; n = walker.nextNode() as Text | null) {
        for (let at = n.data.indexOf(text as string); at !== -1; at = n.data.indexOf(text as string, at + 1)) {
          if (k++ !== nth) continue;
          copy = document.createRange();
          copy.setStart(n, at);
          copy.setEnd(n, at + (text as string).length);
          break;
        }
      }
      const wrap = document.getElementById("articleWrap")!.getBoundingClientRect();
      const box = copy?.getBoundingClientRect();
      const inView = !!box && box.height > 0 && box.top >= wrap.top - 1 && box.bottom <= wrap.bottom + 1;
      const hl = (globalThis as unknown as { CSS: { highlights?: Map<string, Set<Range>> } }).CSS.highlights?.get("wiki-range-flash");
      const range = hl && hl.size ? [...hl][0]! : null;
      const el = article.querySelector(".wiki-hash-flash");
      const flashed = range ? range.toString() : (el?.textContent ?? "");
      const holdsCopy = !!copy && (range ? range.intersectsNode(copy.startContainer) && range.toString().includes(text as string) : !!el?.contains(copy.startContainer));
      return { inView, flashed, holdsCopy, detailsFlashed: !!article.querySelector("details.wiki-hash-flash"), anchors: article.querySelectorAll(".wiki-discuss-anchor").length };
    },
    [text, nth] as const,
  );
}

const flat = (s: string) => s.replace(/\s+/g, "");

/** The Explained tab shown, and its row `n` (newest last turn first). */
async function explainedRow(page: Page, n: number): Promise<Locator> {
  await page.locator('[data-conntab="explained"]').click();
  const rows = page.locator("#explainedBody .wiki-explained-row");
  await expect(rows.nth(n)).toBeVisible();
  return rows.nth(n);
}

/** Close the open card (✕), so a row's press places its card anew. */
async function closeCard(page: Page): Promise<void> {
  const close = page.locator("#articleWrap .wiki-sel-card [data-sel-card-close]");
  if (await close.count()) await close.first().click();
  await expect(page.locator("#articleWrap .wiki-sel-card")).toHaveCount(0);
}

test.describe("Wiki reader: the page card, «Ask here» in a card, the Explained rows", () => {
  // Each test starts its own discussion: the reader reads the page's live wiki
  // thread back, so a thread an earlier test left would show its turns here
  // and take the next ask. Close those first, as /chat's «Start over» does.
  test.beforeEach(async () => {
    await sql!`UPDATE threads SET closed_at = now() WHERE kind = 'wiki' AND closed_at IS NULL`;
  });

  test("no Discuss tab; 💬 Discuss opens the page card under the head; its question is a turn with no passage; Explained lists «The whole page», whose row opens the card; a follow-up; Continue in Claude Code", async ({ page, context }) => {
    test.setTimeout(180_000);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const payload = (await (await fetch(`${BASE}/api/wiki/page?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`)).json()) as { reader: { discussAgent: boolean; discussHandoff: boolean } };
    expect(payload.reader).toMatchObject({ discussAgent: true, discussHandoff: false });

    await openPage(page, WIKI);
    // The pane has no Discuss tab, and no body of one.
    await expect(page.locator('[data-conntab="discuss"]')).toHaveCount(0);
    await expect(page.locator("#discussBody")).toHaveCount(0);
    await expect(page.locator('[data-conntab="explained"]')).toBeVisible();

    // 💬 Discuss: the page card under the article head, not the chat dialog; its box focused.
    await page.locator("#wikiDiscussBtn").click();
    const card = page.locator("#articleWrap .wiki-sel-card[data-sel-page]");
    await expect(card).toBeVisible();
    await expect(page.locator("#wikiChatOpt")).toBeHidden();
    expect(await card.evaluate((c) => c.previousElementSibling?.classList.contains("wiki-article-head") ?? false)).toBe(true);
    await expect(card.locator(".wiki-sel-card-title")).toContainText("The whole page");
    const input = card.locator("[data-sel-followup-input]");
    await expect(input).toBeFocused();

    // A question about the whole page: its answer streams into the card.
    const Q1 = "Does R2 use the frontmatter status_date or the date on the Brief's Status line?";
    await input.fill(Q1);
    await input.press("Enter");
    await expect(card.locator(".wiki-sel-turn").first().locator(".wiki-discuss-answer")).toContainText("R2 reads the frontmatter", { timeout: 90_000 });
    const answer = card.locator(".wiki-sel-turn").first().locator(".wiki-discuss-answer");
    await expect(answer).toContainText("Read: src/wiki/status-date-check.ts", { timeout: 60_000 });
    await expect(answer.locator("code")).toHaveText("status_date");
    await expect(card.locator(".wiki-sel-turn-q").first()).toHaveText(Q1);
    // Stored with no passage, from a card.
    const [first] = (await sql!`SELECT seq, selection, sent_from, origin_turn_id FROM wiki_discuss_turns WHERE wiki = ${WIKI} AND rel_path = ${REL} ORDER BY created_at DESC LIMIT 1`) as unknown as { seq: number; selection: string | null; sent_from: string | null; origin_turn_id: string | null }[];
    expect(first).toMatchObject({ seq: 1, selection: null, sent_from: "card", origin_turn_id: null });

    // The Explained tab: «The whole page», never «current».
    const row = await explainedRow(page, 0);
    await expect(row).toHaveAttribute("data-explained-group", "page");
    await expect(row).toContainText("The whole page");
    await expect(row).not.toHaveAttribute("data-current", /.*/);
    // Closed, the card comes back from the row with its turn.
    await card.locator("[data-sel-card-close]").click();
    await expect(card).toHaveCount(0);
    await row.locator("[data-explained-open]").click();
    await expect(card).toBeVisible();
    await expect(card.locator(".wiki-sel-turn-q").first()).toHaveText(Q1);

    // A follow-up in the page card: turn 2 of the same thread, still no passage.
    // The first turn's answer text is drawn before its stream ends: a
    // question typed meanwhile is told why Send waits (PR 920 fix round 1
    // G3; read in one evaluate, so the two cannot disagree), and is sent once
    // Send is back.
    await card.locator("[data-sel-followup-input]").fill("And where is that date read?");
    const box = await card.evaluate((c) => ({ held: c.querySelector<HTMLButtonElement>("[data-sel-followup-send]")!.disabled, why: c.querySelector(".wiki-sel-follow-msg")?.textContent ?? "" }));
    if (box.held) expect(box.why).toContain("turn still running");
    await expect(card.locator("[data-sel-followup-send]")).toBeEnabled({ timeout: 30_000 });
    await card.locator("[data-sel-followup-input]").press("Enter");
    await expect(card.locator(".wiki-sel-turn")).toHaveCount(2);
    await expect(card.locator(".wiki-sel-turn").nth(1).locator("[data-sel-copy-answer]")).toBeVisible({ timeout: 90_000 });
    const rows = (await sql!`SELECT seq, discussion_id, selection, handed_over_at FROM wiki_discuss_turns WHERE wiki = ${WIKI} AND rel_path = ${REL} ORDER BY created_at DESC LIMIT 2`) as unknown as { seq: number; discussion_id: string; selection: string | null; handed_over_at: Date | null }[];
    expect(rows.map((r) => r.seq)).toEqual([2, 1]);
    expect(rows[0]!.discussion_id).toBe(rows[1]!.discussion_id);
    expect(rows[0]!.selection).toBeNull();

    // Two answered turns: «⌘ Continue in Claude Code» copies the discussion up to the newest one.
    await card.locator("[data-discuss-continue]").click();
    await expect(card.locator(".wiki-sel-card-cont .wiki-discuss-cont-status")).toContainText("Copied");
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toContain(`Page: ${path.join(root, REL)}`);
    expect(clip).toContain("And where is that date read?");
    const [r2, r1] = (await sql!`SELECT seq, handed_over_at FROM wiki_discuss_turns WHERE wiki = ${WIKI} AND rel_path = ${REL} ORDER BY created_at DESC LIMIT 2`) as unknown as { seq: number; handed_over_at: Date | null }[];
    expect(r2!.handed_over_at).not.toBeNull();
    expect(r1!.handed_over_at).toBeNull();
  });

  test("«Ask here» on a passage answers in a card at the passage, placed exactly; the Explained row and ✨ mark follow", async ({ page }) => {
    test.setTimeout(180_000);
    await openPage(page, WIKI);
    await selectBullet(page);
    const selBtn = await passageControl(page);
    // No handoff on this wiki: the wiki agent's label, and no Copy prompt.
    await expect(selBtn).toHaveText("💬 Ask about this");
    await selBtn.click();
    const panel = page.locator(`#${DISCUSS_HANDOFF_PANEL_ID}`);
    await expect(panel.locator("[data-handoff=copy]")).toHaveCount(0);
    await panel.locator("textarea.wiki-handoff-q").fill("Which date does R2 read?");
    await panel.locator("[data-handoff=ask-here]").click();
    await expect(panel).toBeHidden();
    // The card sits right after the bullet's list item, before the next section.
    const card = page.locator('#articleWrap .wiki-sel-card[data-sel-card="ask"]');
    await expect(card).toBeVisible();
    const placed = await card.evaluate((c) => {
      const li = Array.from(document.querySelectorAll(".wiki-article li")).find((l) => l.textContent?.startsWith("R2, behind."))!;
      const night = Array.from(document.querySelectorAll(".wiki-article li")).find((l) => l.textContent?.startsWith("The night route"))!;
      return { afterBullet: !!(li.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING), beforeNight: !!(c.compareDocumentPosition(night) & Node.DOCUMENT_POSITION_FOLLOWING) || night.contains(c) === false };
    });
    expect(placed.afterBullet).toBe(true);
    await expect(card.locator(".wiki-discuss-answer")).toContainText("Read: src/wiki/status-date-check.ts", { timeout: 90_000 });
    // Stored as a card's passage turn, placed exactly by the context the client sent.
    const [r] = (await sql!`SELECT selection, location, sent_from, origin_turn_id FROM wiki_discuss_turns WHERE wiki = ${WIKI} AND rel_path = ${REL} ORDER BY created_at DESC LIMIT 1`) as unknown as { selection: string | null; location: { found: string } | null; sent_from: string | null; origin_turn_id: string | null }[];
    expect(r).toMatchObject({ selection: BULLET, sent_from: "card", origin_turn_id: null });
    expect(r!.location?.found).toBe("exact");
    // The Explained tab lists it as «current», the ✨ mark at the bullet.
    const row = await explainedRow(page, 0);
    await expect(row).toHaveAttribute("data-current", "");
    await expect(row).toContainText("Ask");
    await expect(page.locator("#articleWrap .wiki-article li .wiki-explained-mark, #articleWrap .wiki-article .wiki-explained-mark").first()).toBeVisible();
  });

  test("an Explained row reveals its passage itself: deep in a long run, the copy selected, in a long closed Fold, across DecisionLog items, also after a new render", async ({ page }) => {
    test.setTimeout(240_000);
    await openPage(page, WIKI, CHIP_REL);
    // 1. Deep in one long run of lines (one text node: the formatter writes no <p>).
    await selectText(page, DEEP);
    await askHere(page, "What does line 50 say?");
    // 2. The second copy of a sentence that is on the page twice.
    await selectText(page, DUP, 1);
    await askHere(page, "Why is this sentence here twice?");
    // 3. Paragraph 40 of a long Fold, which is closed again before the row is pressed.
    await page.evaluate(() => {
      document.querySelector<HTMLDetailsElement>(".wiki-article details.fold")!.open = true;
    });
    await selectText(page, FOLDED);
    await askHere(page, "What about crossing 40?");
    // 4. Both DecisionLog items, as the reader shows them (newest first).
    await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll(".wiki-article section.decision-log li"));
      const r = document.createRange();
      r.setStart(items[0]!, 0);
      r.setEnd(items[items.length - 1]!, items[items.length - 1]!.childNodes.length);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
    });
    await askHere(page, "Which decision holds?");

    // Rows newest first: DecisionLog, Fold, the second copy, the long run.
    const press = async (n: number) => {
      await closeCard(page);
      await page.evaluate(() => {
        document.getElementById("articleWrap")!.scrollTop = 0;
        for (const d of Array.from(document.querySelectorAll<HTMLDetailsElement>(".wiki-article details.fold"))) d.open = false;
      });
      await (await explainedRow(page, n)).locator("[data-explained-open]").click();
    };

    expect((await revealed(page, DEEP)).inView).toBe(false);
    await press(3);
    const deep = await revealed(page, DEEP);
    expect.soft(deep.inView, "line 50 in view").toBe(true);
    expect.soft(flat(deep.flashed), "only line 50 flashed").toBe(flat(DEEP));
    expect.soft(deep.anchors, "no wrapper left in the article").toBe(0);

    await press(2);
    const dup = await revealed(page, DUP, 1);
    expect.soft(dup.holdsCopy, "the second copy revealed").toBe(true);
    expect.soft(dup.inView, "the second copy in view").toBe(true);
    expect.soft(flat(dup.flashed), "only the sentence flashed").toBe(flat(DUP));

    await press(1);
    const folded = await revealed(page, FOLDED);
    expect.soft(folded.inView, "paragraph 40 in view").toBe(true);
    expect.soft(folded.detailsFlashed, "the fold is not flashed").toBe(false);
    expect.soft(flat(folded.flashed), "only paragraph 40 flashed").toBe(flat(FOLDED));
    expect.soft(await page.locator(".wiki-article details.fold").evaluate((d) => (d as HTMLDetailsElement).open)).toBe(true);

    await press(0);
    await expect.soft(page.locator("#explainedBody .wiki-explained-row").nth(0), "the DecisionLog passage is placed").not.toHaveAttribute("data-unplaced", /.*/);
    const dl = await revealed(page, "The newest decision moves");
    expect.soft(dl.flashed, "both items revealed").toContain("The older decision keeps");
    expect.soft(dl.flashed).toContain("The newest decision moves");

    // Shown again (the article rendered anew, the discussion kept): the
    // DecisionLog passage is still placed, the duplicate still the second copy.
    await page.locator(`#wikiList [data-relpath="${OTHER_REL}"]`).first().click();
    await expect(page.locator("#articleWrap .wiki-article")).toContainText("Nothing here.");
    await page.goBack();
    await expect(page.locator("#articleWrap .wiki-article")).toContainText("Paragraph 43 in the fold");
    await press(0);
    await expect.soft(page.locator("#explainedBody .wiki-explained-row").nth(0), "placed after a new render").not.toHaveAttribute("data-unplaced", /.*/);
    await press(2);
    expect.soft((await revealed(page, DUP, 1)).holdsCopy, "the second copy after a new render").toBe(true);
  });

  test("an Explained row reveals in place: the section bar names the passage's section, an inner scroller and a wide table scroll to it", async ({ page }) => {
    test.setTimeout(240_000);
    await openPage(page, WIKI, CHIP_REL);
    await selectText(page, DEEP);
    await askHere(page, "What does line 50 say?");
    await selectText(page, CELL);
    await askHere(page, "Which berth has the crane?");
    await selectText(page, FAR_RIGHT);
    await askHere(page, "What is in the last column?");
    // Rows newest first: the far-right cell, the Query cell, the long run.
    const press = async (n: number) => {
      await closeCard(page);
      await page.evaluate(() => {
        document.getElementById("articleWrap")!.scrollTop = 0;
        for (const w of Array.from(document.querySelectorAll(".wiki-article .query-table-wrap, .wiki-article .tablewrap"))) {
          w.scrollTop = 0;
          w.scrollLeft = 0;
        }
      });
      await (await explainedRow(page, n)).locator("[data-explained-open]").click();
    };
    /** The text's own box against `#articleWrap` and against its nearest `sel` ancestor. */
    const boxes = (text: string, sel: string) =>
      page.evaluate(
        ([text, sel]) => {
          const article = document.querySelector("#articleWrap .wiki-article")!;
          const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
            const at = n.data.indexOf(text as string);
            if (at === -1) continue;
            const r = document.createRange();
            r.setStart(n, at);
            r.setEnd(n, at + (text as string).length);
            const b = r.getBoundingClientRect();
            const w = document.getElementById("articleWrap")!.getBoundingClientRect();
            const s = n.parentElement!.closest(sel as string)!.getBoundingClientRect();
            const inside = (o: DOMRect) => ({ v: b.top >= o.top - 1 && b.bottom <= o.bottom + 1, h: b.left >= o.left - 1 && b.right <= o.right + 1 });
            return { wrap: inside(w), own: inside(s), box: { top: b.top, left: b.left } };
          }
          throw new Error(`no ${text}`);
        },
        [text, sel] as const,
      );

    // (a) Plain text under `## Long`: the section bar names Long, also after a 1 px scroll.
    await press(2);
    await expect.soft(page.locator("#wikiSectionBar .wiki-sec-t"), "the bar names the passage's section").toHaveText("Long");
    await page.evaluate(() => (document.getElementById("articleWrap")!.scrollTop += 1));
    await expect.soft(page.locator("#wikiSectionBar .wiki-sec-t"), "still Long after a 1 px scroll").toHaveText("Long");

    // (b) Row 70 of a Query result, inside `.query-table-wrap` far down the page.
    await closeCard(page);
    await page.evaluate(() => (document.getElementById("articleWrap")!.scrollTop = 0));
    expect((await boxes(CELL, ".query-table-wrap")).wrap.v, "the cell starts out of view").toBe(false);
    await press(1);
    const cell = await boxes(CELL, ".query-table-wrap");
    expect.soft(cell.wrap.v, `the cell inside #articleWrap (${JSON.stringify(cell.box)})`).toBe(true);
    expect.soft(cell.own.v, "the cell inside its .query-table-wrap").toBe(true);

    // (c) The far-right cell of a wide table inside `.tablewrap`.
    await press(0);
    const far = await boxes(FAR_RIGHT, ".tablewrap");
    expect.soft(far.own.h, `the cell horizontally inside its .tablewrap (${JSON.stringify(far.box)})`).toBe(true);
    expect.soft(far.wrap.v, "the cell inside #articleWrap").toBe(true);
  });

  test("PR 920 fix round 1 F2a: the page card comes back after a browser reload, folded as it was, with its turn", async ({ page }) => {
    test.setTimeout(180_000);
    const memoKeys = () => page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("muninn-explained-open\n")));
    await openPage(page, WIKI);
    await page.locator("#wikiDiscussBtn").click();
    const card = page.locator("#articleWrap .wiki-sel-card[data-sel-page]");
    await expect(card).toBeVisible();
    const Q = "Which date does R2 compare with the Status line?";
    await card.locator("[data-sel-followup-input]").fill(Q);
    await card.locator("[data-sel-followup-input]").press("Enter");
    await expect(card.locator(".wiki-sel-turn").first().locator("[data-sel-copy-answer]")).toBeVisible({ timeout: 90_000 });
    await card.locator("[data-sel-card-collapse]").click();
    await expect(card).toHaveAttribute("data-sel-collapsed", "");
    await page.reload();
    await expect(page.locator("#articleWrap .wiki-article")).toContainText("The night route is unchanged.");
    // Back under the head, folded, with its turn.
    await expect(card).toHaveCount(1);
    await expect(card).toHaveAttribute("data-sel-collapsed", "");
    expect(await card.evaluate((c) => c.previousElementSibling?.classList.contains("wiki-article-head") ?? false)).toBe(true);
    await expect(card.locator(".wiki-sel-turn-q").first()).toHaveText(Q);
    expect(await memoKeys()).toHaveLength(1);
  });

  test("PR 920 fix round 1 F2b: an empty page card that replaced a passage card leaves nothing to reopen after a browser reload", async ({ page }) => {
    test.setTimeout(180_000);
    const memoKeys = () => page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("muninn-explained-open\n")));
    const card = page.locator("#articleWrap .wiki-sel-card[data-sel-page]");
    // A passage card, then 💬 Discuss on a page with no whole-page turn: the empty page card replaces it.
    await openPage(page, WIKI);
    await selectBullet(page);
    await askHere(page, "What does R2 compare?");
    expect(await memoKeys()).toHaveLength(1);
    await page.locator("#wikiDiscussBtn").click();
    await expect(card).toBeVisible();
    await expect(page.locator("#articleWrap .wiki-sel-card")).toHaveCount(1);
    await expect(card.locator(".wiki-sel-turn")).toHaveCount(0);
    // The passage card's memo is gone with it: a reload opens no card.
    await expect.poll(memoKeys).toHaveLength(0);
    await page.reload();
    await expect(page.locator("#articleWrap .wiki-article")).toContainText("The night route is unchanged.");
    await expect(page.locator('[data-conntab="explained"]')).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page.locator("#articleWrap .wiki-sel-card")).toHaveCount(0);
  });

  // Class check (reload scroll), PR 920: where a reload leaves the page when
  // a card's memo reopens it, one test per cell. The render puts the article
  // at its top and keeps no scroll position, so with no hash, or a hash that
  // names nothing in the article, the card comes into view (the page card at
  // the turn it opens at, its newest); a hash that names an element in the
  // article keeps that element in view (fix round 2 R1, folded in here).
  // The page card holds four turns, so its newest is below the fold at the top
  // and the card is taller than the shift a hash target must survive.
  // One more page-card cell turns the browser's own scroll anchoring off:
  // Chromium's keeps the target in place by itself when the card goes in
  // above it after the hash reveal, which hides whether the reopen does.
  const MEMO_HASH = { none: null, inside: { page: "data", passage: "d5" }, stale: "no-such-anchor" } as const;
  for (const kind of ["page", "passage"] as const) {
    for (const [state, noAnchoring] of [["none", false], ["inside", false], ["stale", false], ...(kind === "page" ? [["inside", true] as const] : [])] as const) {
      const hashName = state === "none" ? "no hash" : state === "inside" ? "a hash naming an element in the article" : "a stale hash";
      test(`class check reload scroll (${kind} card, ${hashName}${noAnchoring ? ", no browser scroll anchoring" : ""}): ${state === "inside" ? "the hash target stays in view" : "the card comes into view"}`, async ({ page }) => {
        test.setTimeout(240_000);
        if (noAnchoring) {
          await page.addInitScript(() => {
            document.addEventListener("DOMContentLoaded", () => {
              const st = document.createElement("style");
              st.textContent = "#articleWrap, #articleWrap * { overflow-anchor: none !important; }";
              document.head.append(st);
            });
          });
        }
        const memoKeys = () => page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("muninn-explained-open\n")));
        await openPage(page, WIKI, CHIP_REL);
        let card: Locator;
        if (kind === "page") {
          await page.locator("#wikiDiscussBtn").click();
          card = page.locator("#articleWrap .wiki-sel-card[data-sel-page]");
          await expect(card).toBeVisible();
          // The thread outlives a test: ask until the card holds four turns.
          for (let k = 0; k === 0 || (await card.locator(".wiki-sel-turn").count()) < 4; k++) {
            await card.locator("[data-sel-followup-input]").fill(`What does this page decide, take ${k}?`);
            await card.locator("[data-sel-followup-input]").press("Enter");
            await expect(card.locator(".wiki-sel-turn").last().locator("[data-sel-copy-answer]")).toBeVisible({ timeout: 90_000 });
            await expect(card.locator(".wiki-sel-turn").last().locator(".wiki-sel-turn-q")).toHaveText(`What does this page decide, take ${k}?`);
          }
        } else {
          // Deep in the long run, far below the DecisionLog `#d5` names.
          await selectText(page, DEEP);
          card = await askHere(page, "What does line 50 say?");
        }
        await expect.poll(memoKeys).toHaveLength(1);
        const v = MEMO_HASH[state];
        const hash = v === null ? null : typeof v === "string" ? v : v[kind];
        if (hash) await page.evaluate((h) => void (location.hash = h), hash);
        await page.reload();
        await expect(page.locator("#articleWrap .wiki-article")).toContainText("Paragraph 43 in the fold");
        await expect(card).toHaveCount(1);
        await expect(card.locator(".wiki-sel-turn").first()).toBeAttached();
        // Let any late scroll (the read's paint, the reopen, marks) land first.
        await page.waitForTimeout(1500);
        const seen = await page.evaluate(
          ([h, kind]) => {
            const wrap = document.getElementById("articleWrap")!;
            const w = wrap.getBoundingClientRect();
            const target = h ? document.getElementById(h) : null;
            const card = document.querySelector<HTMLElement>(`#articleWrap .wiki-sel-card${kind === "page" ? "[data-sel-page]" : ""}`)!;
            const turns = card.querySelectorAll(".wiki-sel-turn");
            // The page card opens at its newest turn (ruling 2); a passage card is the card.
            const shown = (kind === "page" ? turns[turns.length - 1] : card)!.getBoundingClientRect();
            const t = target?.getBoundingClientRect();
            return {
              targetFound: !!target,
              targetInView: !!t && t.top >= w.top - 1 && t.top < w.bottom,
              cardInView: Math.min(shown.bottom, w.bottom) - Math.max(shown.top, w.top) >= Math.min(40, shown.height),
              turns: turns.length,
              scrollTop: Math.round(wrap.scrollTop),
              cardTop: Math.round(shown.top),
              targetTop: t ? Math.round(t.top) : null,
              wrap: [Math.round(w.top), Math.round(w.bottom)],
            };
          },
          [hash, kind] as const,
        );
        const anchoring = noAnchoring ? await page.evaluate(() => getComputedStyle(document.getElementById("articleWrap")!).overflowAnchor) : "auto";
        console.log(`cell ${kind}/${state}${noAnchoring ? "/no-anchoring" : ""}: ${JSON.stringify({ ...seen, anchoring })}`);
        expect(anchoring, "the browser's scroll anchoring as the cell needs it").toBe(noAnchoring ? "none" : "auto");
        if (state === "inside") {
          expect(seen.targetFound, `#${hash} is on the page`).toBe(true);
          expect(seen.targetInView, `#${hash} in view after the reload (${JSON.stringify(seen)})`).toBe(true);
        } else {
          if (hash) expect(seen.targetFound, `#${hash} names nothing`).toBe(false);
          expect(seen.cardInView, `the ${kind} card in view after the reload (${JSON.stringify(seen)})`).toBe(true);
        }
        if (kind === "passage" && state === "stale") {
          // An unchanged row of the table: the Explained tab's current row still scrolls to its card's passage.
          await closeCard(page);
          await page.evaluate(() => void (document.getElementById("articleWrap")!.scrollTop = 0));
          expect((await revealed(page, DEEP)).inView).toBe(false);
          await page.locator('[data-conntab="explained"]').click();
          await page.locator("#explainedBody .wiki-explained-row[data-current] [data-explained-open]").click();
          await expect(page.locator("#articleWrap .wiki-sel-card")).toHaveCount(1);
          await expect.poll(async () => (await revealed(page, DEEP)).inView, { message: "the current row's passage in view" }).toBe(true);
        }
      });
    }
  }

  test("PR 920 fix round 1 H2: an HTML explainer in the agent's wiki has no page card and no Explained tab; 💬 Discuss opens the chat dialog", async ({ page }) => {
    const sent: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/wiki/discuss") && r.method() === "POST") sent.push(r.url());
    });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(EXPLAINER_REL)}`);
    await expect(page.locator("iframe.wiki-explainer-frame")).toBeVisible();
    await expect(page.locator('[data-conntab="explained"]')).toBeHidden();
    await page.locator("#wikiDiscussBtn").click();
    await expect(page.locator("#wikiChatOpt")).toBeVisible();
    await expect(page.locator("#articleWrap .wiki-sel-card[data-sel-page]")).toHaveCount(0);
    expect(sent).toEqual([]);
  });

  test("a read-only wiki: no Explained tab, no page card, and 💬 Discuss sends nothing", async ({ page }) => {
    const payload = (await (await fetch(`${BASE}/api/wiki/page?wiki=${RO_WIKI}&relPath=${encodeURIComponent(REL)}`)).json()) as { reader: { discussAgent: boolean } };
    // The payload says the wiki has an agent (an admin, the rules file): the reader keeps it off.
    expect(payload.reader.discussAgent).toBe(true);
    const sent: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/wiki/discuss")) sent.push(r.url());
    });
    await openPage(page, RO_WIKI);
    await expect(page.locator('[data-conntab="discuss"]')).toHaveCount(0);
    await expect(page.locator('[data-conntab="explained"]')).toBeHidden();
    // No passage control either: the wiki has no handoff, and the agent is off here.
    await selectBullet(page);
    await page.waitForTimeout(200);
    await expect(page.locator(`#${SEL_HANDOFF_BTN_ID}`)).toHaveCount(0);
    // 💬 Discuss: refused by the read-only guard, no page card.
    await page.locator("#wikiDiscussBtn").click();
    await expect(page.locator("#wikiReadonlyNote")).toBeVisible();
    await expect(page.locator("#articleWrap .wiki-sel-card[data-sel-page]")).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(sent).toEqual([]);
  });
});
