/**
 * Discuss v2 PR 5 (mimir plan muninn-wiki-discuss-v2, D2 and D3): the
 * selection menu. A bar at the selection and a right-click menu with the same
 * actions; ⇧-right-click is the browser's own. «Explain with context» answers
 * in an inline card under the paragraph that is a turn of the page's thread
 * (the same turn in the pane, once, with the pane closed when it starts);
 * «Where else» and «History» list what the mentions route finds, with no
 * model; a key in the selection gets a chip (its Trace since PR 6); «Add to Oppfølging» shows only on
 * a page with that heading; «Fact check» calls the existing route (its stream is
 * stubbed in the page here: a runner has no `claude`, and a fast-failing stream
 * that the client closes crashed Bun 1.3.10's server).
 *
 * What the unit tests cannot reach: real mouse selection and a real
 * right-click in a browser, the bar's place at the selection, the card's
 * place under the paragraph, the turn streamed from a REAL claude-sdk
 * one-shot on the fake Messages API (its request carries the selection), and
 * `git grep`/`git log` over a real git wiki behind «Where else» and
 * «History».
 *
 * Its own muninn with `e2eEnv()`, a git wiki with no remote in a temp dir
 * (`WIKI_EXTRA`) with two commits and a `keys` kind, a throwaway `claude-sdk`
 * bot under `MUNINN_BOTS_DIR`, a chat user seeded as the bot's default, and
 * the fake Messages API as its own process (`e2e/fake-messages-api-server.ts`)
 * with its request log served. `E2E_SHOTS=<dir>` saves one screenshot per
 * state, in light and dark.
 *
 * Fix round 1 batch 2: a card in a collapsed DecisionLog item is visible (the
 * compact lens rule hid it); an inline card's «Change the wording» and
 * Apply keep to the card since Discuss v3 P3 (the reword fills the card's box;
 * Apply's render puts the card back at the new text). Those two stub the turn as `wiki-discuss-apply.spec.ts`
 * does (a row with a hand-written edit, the discuss POST answered in the
 * page); the preview and Apply are the real routes. Apply writes the page, so
 * its test runs last.
 *
 * Fix round 1 batch 3: «Where else» on a phrase that wraps or carries markup
 * in the source never says «named nowhere» (F8); a page render drops the
 * mentions answers (F7); Explain where the thread cannot take the turn (a
 * turn still running, the article head) is the classic Explain (F9).
 *
 * Fix round 1 batch 4: a render of the page (its rail row clicked again)
 * puts the open Explain card back under its passage, a running turn's and a
 * classic stream's alike (F10); ⇧F10 opens the menu from the keyboard, its
 * arrows move and Escape closes it (F11); on a long page the bar hides while
 * its selection is scrolled away and a scroll closes the menu (F12).
 *
 * Fix round 2 batch 1: Enter and ⇧F10 inside an answerable `<Question>` card
 * and an overflowing mermaid box (plain `[tabindex]` containers) are the
 * bar's, and Escape puts focus back on the container (R2-1); a scroll of the
 * Discuss pane leaves the menu open (R2-2); on a second wiki with no
 * `.wiki-agent.md`, Explain answers in the inline card too (R2-3). The answer
 * routes need `WIKI_ANSWER_WIKIS`, so the server names this wiki there.
 *
 * Class check (round 3): a triple-clicked head title the body repeats, and a
 * selection across two DecisionLog items shown newest first, come back under
 * their passage when the unchanged page renders again; Explain while an
 * inline Apply runs is the classic card, so the Apply's 409 still shows, on
 * its Explained row (the Discuss tab until Discuss v3 P6); an explainer's
 * card hides with its frame in graph mode.
 * The fixture gains `plans/frame.html` and `plans/titled.mdx` (no key), in
 * the first commit, and the DecisionLog page text before and after its log.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("wiki-selection-menu");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const WIKI = "e2e-selection-menu";
const REL = "plans/ferry.mdx";
const OTHER = "plans/harbour.mdx";
const BOT = "selbot";
const USER = "e2e-selection-user";
// Discuss v3 P1: a second /chat user of the bot, a default user no thread lists, and a second bot for /models.
const USER2 = "e2e-selection-user-2";
const USER3 = "e2e-selection-unlisted";
const BOT2 = "selbot-two";
const MODEL = "claude-sonnet-4-5";
const KEY = "MEL-1029036";
const NIGHT = `The night route for ${KEY} is unchanged.`;
const PAGE = ["---", "title: Ferry plan", "---", "", "# Ferry plan", "", "## Brief", "", NIGHT, "", "The morning route adds a stop.", "", "## Oppfølging", "", "- Check the berth list.", ""].join("\n");
const PAGE_NO_FOLLOW = ["---", "title: Harbour plan", "---", "", "# Harbour plan", "", `The harbour waits for ${KEY}.`, "", "The pier opens at six.", ""].join("\n");
const RULES = ["# Rules", "", "Answer the question first.", "", "<!-- discuss:edit -->", "## Changing the page", "Propose at most one edit.", "<!-- /discuss:edit -->", ""].join("\n");
const ANSWER = "EXPLAIN-ANSWER: the night route keeps its timetable for this case.";
const DECISIONS = "plans/decisions.mdx";
const FLAT = "Use the flat file";
const FOLLOW_OLD_TEXT = "The morning route adds a stop.";
const QUAY = "plans/quay.mdx";
const WRAPPED = "The ferry leaves from the north quay.";
const MARKED = "The berth list is long.";
// One phrase wraps across two source lines, one carries bold in the source.
const PAGE_QUAY = ["---", "title: Quay plan", "---", "", "# Quay plan", "", "The ferry leaves", "from the north quay.", "", "The **berth** list is long.", ""].join("\n");
const LONG = "plans/long.mdx";
const LONG_TARGET = "The long page keeps its target sentence near the top.";
// Enough paragraphs that the article pane scrolls well past the first one.
const PAGE_LONG = ["---", "title: Long plan", "---", "", "# Long plan", "", LONG_TARGET, "", ...Array.from({ length: 80 }, (_, i) => `Filler paragraph ${i + 1} about the harbour timetable and its berths.\n`)].join("\n");
const CARDS = "plans/cards.mdx";
const Q_TEXT = "Should the ferry wait for the late train?";
// Sixteen nodes in a row: wider than the column, so the box is a scrolling tab stop.
const WIDE_MERMAID = ["```mermaid", "graph LR", ...Array.from({ length: 15 }, (_, i) => `  N${i}[step ${i}] --> N${i + 1}[step ${i + 1}]`), "```"].join("\n");
const PAGE_CARDS = ["---", "title: Cards plan", "---", "", "# Cards plan", "", '<Question id="Q1">', "", Q_TEXT, "", "</Question>", "", WIDE_MERMAID, "", "The line after the diagram.", ""].join("\n");
const NOAGENT = "e2e-selection-noagent";
const PLAIN = "plans/plain.mdx";
const PLAIN_FIRST = "The plain wiki keeps its first sentence here.";
const PLAIN_SECOND = "The second sentence follows it.";
const PAGE_PLAIN = ["---", "title: Plain plan", "---", "", "# Plain plan", "", PLAIN_FIRST, "", PLAIN_SECOND, ""].join("\n");
// Fix round 2 batch 2, R2-6: a page the reader serves but git does not track
// yet, holding on one line a phrase a committed page holds too.
const FRESH = "plans/fresh.mdx";
const PIER = "The pier opens at six.";
const PAGE_FRESH = ["---", "title: Fresh plan", "---", "", "# Fresh plan", "", "Not committed yet.", "", PIER, ""].join("\n");
// Class check (round 3): an HTML explainer, to select in its frame.
const FRAME = "plans/frame.html";
const FRAME_TEXT = "The frame passage the reader selects.";
// Class check (round 3): a page whose body names its own title again.
const TITLED = "plans/titled.mdx";
const TITLE = "Pier timetable plan";
const PAGE_TITLED = ["---", `title: ${TITLE}`, "---", "", `The ${TITLE} is named here again, in the body.`, "", "The pier opens at seven.", ""].join("\n");
const PAGE_FRAME = `<!doctype html><html><head><title>Frame plan</title></head><body><h2>Frame heading</h2><p>${FRAME_TEXT}</p></body></html>`;
// Text before and after the log (class check): with none, the held context is empty on both sides.
const PAGE_DECISIONS = ["---", "title: Decisions plan", "---", "", "# Decisions plan", "", "The decisions below are for the ferry.", "", "<DecisionLog>", "", `- **D1** — ${FLAT}. The berth list stays in one place.`, "- **D2** — Keep the night route.", "", "</DecisionLog>", "", "The log closes here for now.", ""].join("\n");

let server: ChildProcess | undefined;
let fake: ChildProcess | undefined;
let root = "";
let plainRoot = "";
let scratch = "";
let requestsUrl = "";
let sql: ReturnType<typeof postgres> | null = null;
const shots = process.env.E2E_SHOTS ?? "";

const GIT_IDENT = { GIT_AUTHOR_NAME: "e2e", GIT_AUTHOR_EMAIL: "e2e@example.invalid", GIT_COMMITTER_NAME: "e2e", GIT_COMMITTER_EMAIL: "e2e@example.invalid" };
function git(...args: string[]): string {
  const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", env: { ...process.env, ...GIT_IDENT } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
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

function startFake(): Promise<{ url: string; requests: string }> {
  fake = spawn("bun", ["--no-env-file", path.join(REPO_ROOT, "e2e/fake-messages-api-server.ts")], {
    cwd: REPO_ROOT,
    env: { ...process.env, FAKE_API_CHUNKS: JSON.stringify([ANSWER]), FAKE_API_DELAY_MS: "300", FAKE_API_REQUESTS: "1" },
    stdio: ["ignore", "pipe", "inherit"],
    detached: true,
  });
  return new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error("the fake Messages API did not start")), 15_000);
    fake!.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const url = /FAKE_API_URL=(\S+)/.exec(out)?.[1];
      const requests = /FAKE_API_REQUESTS_URL=(\S+)/.exec(out)?.[1];
      if (url && requests) {
        clearTimeout(timer);
        resolve({ url, requests });
      }
    });
  });
}

async function recorded(): Promise<string[]> {
  const bodies = (await (await fetch(requestsUrl)).json()) as { body: unknown }[];
  return bodies.map((r) => JSON.stringify(r.body));
}

test.beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "muninn-e2e-selection-menu-"));
  root = path.join(scratch, "wiki");
  await mkdir(path.join(root, "plans"), { recursive: true });
  await mkdir(path.join(root, "sql"), { recursive: true });
  await writeFile(path.join(root, ".wiki-agent.md"), RULES, "utf8");
  await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ keys: [{ name: "case", pattern: "MEL-\\d+" }] }), "utf8");
  await writeFile(path.join(root, OTHER), PAGE_NO_FOLLOW, "utf8");
  await writeFile(path.join(root, DECISIONS), PAGE_DECISIONS, "utf8");
  await writeFile(path.join(root, QUAY), PAGE_QUAY, "utf8");
  await writeFile(path.join(root, LONG), PAGE_LONG, "utf8");
  await writeFile(path.join(root, CARDS), PAGE_CARDS, "utf8");
  await writeFile(path.join(root, FRAME), PAGE_FRAME, "utf8");
  await writeFile(path.join(root, TITLED), PAGE_TITLED, "utf8");
  // A second wiki with no `.wiki-agent.md`: no thread to put a turn in.
  plainRoot = path.join(scratch, "plain-wiki");
  await mkdir(path.join(plainRoot, "plans"), { recursive: true });
  await writeFile(path.join(plainRoot, PLAIN), PAGE_PLAIN, "utf8");
  await writeFile(path.join(root, "log.md"), `# Log\n\n## [2026-11-04] note | Q-3\n\n- ${KEY} is outside the data fix.\n`, "utf8");
  const init = spawnSync("git", ["init", "-q", "-b", "main", root], { encoding: "utf8" });
  if (init.status !== 0) throw new Error(`git init: ${init.stderr}`);
  git("add", "-A");
  git("commit", "-q", "-m", "Harbour plan names the case");
  // A second commit adds the key to two more files: «History» lists both commits.
  await writeFile(path.join(root, REL), PAGE, "utf8");
  await writeFile(path.join(root, "sql/q3.csv"), `case,state\n${KEY},open\n`, "utf8");
  git("add", "-A");
  git("commit", "-q", "-m", "Ferry plan and Q-3 name the case");
  // Left untracked: the grep behind «Where else» never reads it.
  await writeFile(path.join(root, FRESH), PAGE_FRESH, "utf8");
  const bot = path.join(scratch, "bots", BOT);
  await mkdir(bot, { recursive: true });
  await writeFile(path.join(bot, "CLAUDE.md"), "# e2e selection bot\n\nCreated by e2e/wiki-selection-menu.spec.ts.\n");
  await writeFile(path.join(bot, "config.json"), JSON.stringify({ connector: "claude-sdk", model: MODEL, timeoutMs: 120000 }));
  const bot2 = path.join(scratch, "bots", BOT2);
  await mkdir(bot2, { recursive: true });
  await writeFile(path.join(bot2, "CLAUDE.md"), "# e2e second bot\n\nCreated by e2e/wiki-selection-menu.spec.ts for /models?bot=.\n");
  await writeFile(path.join(bot2, "config.json"), JSON.stringify({ connector: "claude-sdk", model: MODEL }));
  await mkdir(path.join(scratch, "claude-config"), { recursive: true });
  await mkdir(path.join(scratch, "agent-home"), { recursive: true });
  const f = await startFake();
  requestsUrl = f.requests;

  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  await sql`DELETE FROM threads WHERE user_id IN (${USER}, ${USER2}, ${USER3})`;
  await sql`DELETE FROM wiki_discuss_turns WHERE wiki = ${WIKI}`;
  await sql`INSERT INTO users (id, username, platform) VALUES (${USER}, 'E2E Selection', 'web') ON CONFLICT (id) DO NOTHING`;
  await sql`INSERT INTO users (id, username, platform) VALUES (${USER2}, 'E2E Other', 'web') ON CONFLICT (id) DO NOTHING`;
  await sql`INSERT INTO users (id, username, platform) VALUES (${USER3}, 'E2E Unlisted', 'web') ON CONFLICT (id) DO NOTHING`;
  await sql`INSERT INTO bot_default_user (bot_name, user_id) VALUES (${BOT}, ${USER}) ON CONFLICT (bot_name) DO UPDATE SET user_id = EXCLUDED.user_id`;

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${root},${NOAGENT}=${plainRoot}`,
      WIKI_ANSWER_WIKIS: WIKI,
      WIKI_ANSWER_OWNER: "E2E Owner (X000001)",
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
    await sql`DELETE FROM threads WHERE user_id IN (${USER}, ${USER2}, ${USER3})`.catch(() => {});
    await sql`DELETE FROM wiki_discuss_turns WHERE wiki = ${WIKI}`.catch(() => {});
    await sql.end({ timeout: 2 });
  }
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

test.use({ viewport: { width: 1360, height: 1000 } });

const bar = (page: Page) => page.locator("#wikiSelBar");
const menu = (page: Page) => page.locator("#wikiSelMenu");

async function openPage(page: Page, rel = REL, wiki = WIKI): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(rel)}`);
  const shown: Record<string, string> = { [REL]: "The morning route adds a stop.", [OTHER]: "The pier opens at six.", [DECISIONS]: "Keep the night route.", [QUAY]: "list is long.", [LONG]: "Filler paragraph 80", [CARDS]: "The line after the diagram.", [PLAIN]: PLAIN_SECOND, [FRESH]: PIER, [TITLED]: "The pier opens at seven." };
  await expect(page.locator("#articleWrap .wiki-article")).toContainText(shown[rel]!);
}

/** The client rects of `text`'s first copy in the article (across inline
 *  markup's text nodes): its first and last line. */
async function textBox(page: Page, text: string, after = ""): Promise<{ x0: number; y0: number; x1: number; y1: number }> {
  return page.evaluate(({ text, after }) => {
    const article = document.querySelector("#articleWrap .wiki-article")!;
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    const nodes: { t: Text; at: number }[] = [];
    let all = "";
    for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
      nodes.push({ t, at: all.length });
      all += t.data;
    }
    // The first copy after `after`'s first copy, when given.
    const i = all.indexOf(text, after ? all.indexOf(after) : 0);
    if (i === -1) throw new Error(`no text ${text}`);
    const find = (n: number, end: boolean) => nodes.findLast((x) => (end ? x.at < n : x.at <= n))!;
    const s = find(i, false);
    const e = find(i + text.length, true);
    const r = document.createRange();
    r.setStart(s.t, i - s.at);
    r.setEnd(e.t, i + text.length - e.at);
    const rects = r.getClientRects();
    const a = rects[0]!;
    const b = rects[rects.length - 1]!;
    return { x0: a.left + 1, y0: a.top + a.height / 2, x1: b.right - 1, y1: b.top + b.height / 2 };
  }, { text, after });
}

/** A real mouse drag over `text` (as the DOM holds it); the selection reads `selected`. */
async function dragSelect(page: Page, text: string, selected = text, after = ""): Promise<{ x0: number; y0: number; x1: number; y1: number }> {
  // A press inside a live selection drags it instead of starting a new one.
  await page.evaluate(() => getSelection()!.removeAllRanges());
  let at = await textBox(page, text, after);
  // Off screen (the quiet header's status line made the head taller): bring
  // the text into the pane first, or the drag lands on the top bar.
  const pane = await page.locator("#articleWrap").evaluate((w) => {
    const r = w.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom };
  });
  if (at.y0 < pane.top || at.y1 > pane.bottom) {
    await page.locator("#articleWrap").evaluate((w, dy) => w.scrollBy(0, dy), at.y0 - (pane.top + pane.bottom) / 2);
    at = await textBox(page, text, after);
  }
  await page.mouse.move(at.x0, at.y0);
  await page.mouse.down();
  await page.mouse.move(at.x1, at.y1, { steps: 8 });
  await page.mouse.up();
  expect(await page.evaluate(() => getSelection()!.toString())).toBe(selected);
  return at;
}

test("«Explain with context» answers in an inline card under the paragraph: a turn of the page's thread, one Explained row", async ({ page }) => {
  test.setTimeout(180_000);
  await openPage(page);
  // No Discuss tab (Discuss v3 P6), and the Explained tab is not shown: the turn needs no open pane.
  await expect(page.locator('[data-conntab="discuss"]')).toHaveCount(0);
  await expect(page.locator('[data-conntab="explained"]')).not.toHaveClass(/\bactive\b/);
  await dragSelect(page, NIGHT);
  await bar(page).locator("#wikiExplainBtn").click();
  const card = page.locator('#articleWrap .wiki-sel-card[data-sel-card="explain"]');
  await expect(card).toBeVisible();
  // Under the paragraph: after the selected text, before the next one.
  const order = await page.evaluate(() => {
    const article = document.querySelector("#articleWrap .wiki-article")!;
    const text = article.textContent ?? "";
    const c = article.querySelector(".wiki-sel-card")!.textContent ?? "";
    const at = text.indexOf(c);
    return { night: text.indexOf("The night route"), card: at, morning: text.indexOf("The morning route adds") };
  });
  expect(order.card).toBeGreaterThan(order.night);
  expect(order.card).toBeLessThan(order.morning);
  await expect(card.locator(".wiki-discuss-answer")).toContainText("EXPLAIN-ANSWER", { timeout: 90_000 });
  await expect(page.locator('[data-conntab="explained"]')).not.toHaveClass(/\bactive\b/);
  await shot(page, "3-explain-card-answered");

  // The request carried the selection and its place; an Explore turn.
  const req = (await recorded()).find((b) => b.includes("Explain this passage with context") && !b.includes("naming a coding session"));
  expect(req).toBeTruthy();
  expect(req).toContain(NIGHT);
  // A thread turn: one ledger row on the page's live wiki thread.
  const [thread] = await sql!`SELECT id FROM threads WHERE kind = 'wiki' AND wiki = ${WIKI} AND rel_path = ${REL} AND closed_at IS NULL`;
  expect(thread).toBeTruthy();
  await expect.poll(async () => (await sql!`SELECT count(*)::int AS n FROM wiki_discuss_turns WHERE thread_id = ${thread!.id} AND end_state = 'done'`)[0]!.n, { timeout: 30_000 }).toBe(1);
  const [row] = await sql!`SELECT question, selection FROM wiki_discuss_turns WHERE thread_id = ${thread!.id}`;
  expect(row!.question).toContain("Explain this passage with context");
  expect(row!.selection).toBe(NIGHT);

  // The card links to the thread in /chat (Discuss v3 P2: «Open in chat ↗»
  // replaced «Open in Discuss →»); the Explained tab lists the turn's passage, once.
  await expect(card.locator("[data-sel-card-chat]")).toHaveAttribute("href", new RegExp(`thread=${thread!.id}`));
  await page.locator('[data-conntab="explained"]').click();
  const rows = page.locator("#explainedBody .wiki-explained-row");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("The night route");
  // One turn in that row: a read-back copy of the turn would join the same
  // group and read «2 turns» while the row count stays 1 (the turn-id join in
  // `mergeThreadTurns`; `dropStoredCopy` is the `turn` frame's side of it).
  const ONE_TURN = /(^|· )1 turn( ·|$)/;
  await expect(rows.first().locator(".wiki-explained-meta")).toHaveText(ONE_TURN);
  await shot(page, "4-explain-row-in-pane");
  // After a reload the reader reads it back from the thread, still once.
  await page.reload();
  await page.locator('[data-conntab="explained"]').click();
  await expect(page.locator("#explainedBody .wiki-explained-row")).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator("#explainedBody .wiki-explained-row .wiki-explained-meta")).toHaveText(ONE_TURN);
});

/** Where `card`'s text sits in the article's text, against two sentences around it. */
async function cardBetween(page: Page, sel: string, before: string, after: string): Promise<boolean> {
  return page.evaluate(({ sel, before, after }) => {
    const article = document.querySelector("#articleWrap .wiki-article")!;
    const text = article.textContent ?? "";
    const c = document.querySelector(sel)?.textContent ?? "";
    const at = c ? text.indexOf(c) : -1;
    return at > text.indexOf(before) && at < (after ? text.indexOf(after) : Infinity);
  }, { sel, before, after });
}

const focusedEl = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement;
    return a?.getAttribute("data-selact") ?? (a ? `${a.tagName}${a.className && typeof a.className === "string" ? `.${a.className.split(" ")[0]}` : ""}` : null);
  });

// ── Class check (round 3) ───────────────────────────────────────────────

/** Render the page on screen again: its rail row, the page fetched and drawn anew. */
async function renderAgain(page: Page, rel: string, shown: string): Promise<void> {
  const rendered = page.waitForResponse((r) => r.url().includes("/api/wiki/page?"));
  await page.locator(`.wiki-list-item[data-relpath="${rel}"]`).first().click();
  await rendered;
  await expect(page.locator("#articleWrap .wiki-article")).toContainText(shown);
}

// ── Discuss v3 P1: who answers ─────────────────────────────────────────

/** Hover Explain in the bar: its drawn tooltip. */
async function explainTip(page: Page) {
  await bar(page).locator("#wikiExplainBtn").hover();
  const tip = page.locator("#wikiSelTip");
  await expect(tip).toBeVisible();
  return tip;
}

/** The Discuss POSTs the page sends, with their bodies. */
function discussPosts(page: Page): Record<string, unknown>[] {
  const posts: Record<string, unknown>[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/wiki/discuss") posts.push(JSON.parse(r.postData() ?? "{}") as Record<string, unknown>);
  });
  return posts;
}

test("Discuss v3 P1: the tooltip names the kept user and the bot's model before any POST; a pick in the who box is refused while a turn runs, then closes the open card, changes the next turn's userId and names the new user from the card's placing", async ({ page }) => {
  test.setTimeout(240_000);
  // Both users listed for the bot (a thread each), the first one kept in this browser.
  await sql!`INSERT INTO threads (user_id, bot_name, name, is_active) VALUES (${USER}, ${BOT}, 'e2e-p1-main', false), (${USER2}, ${BOT}, 'e2e-p1-main', false)`;
  try {
    await page.addInitScript(([wiki, bot, user]) => {
      if (sessionStorage.getItem("p1-seeded")) return;
      sessionStorage.setItem("p1-seeded", "1");
      localStorage.setItem(`muninn-discuss-bot-${wiki}`, bot);
      localStorage.setItem(`muninn-discuss-user-${bot}`, user);
    }, [WIKI, BOT, USER] as const);
    const posts = discussPosts(page);
    await openPage(page, OTHER);
    await dragSelect(page, "The pier opens at six.");
    const tip = await explainTip(page);
    await expect(tip).toContainText("What this means, why it is here and what led to it");
    await expect(tip.locator(".wiki-seltip-l2")).toHaveText(`Runs as E2E Selection · ${MODEL} · claude-sdk · Change…`);
    expect(posts).toEqual([]);
    await shot(page, "15-runs-as-tooltip");

    // The turn's answer held back: it is still running while the reader picks.
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/wiki/discuss", async (route) => {
      await held;
      await route.continue();
    }, { times: 1 });
    await bar(page).locator("#wikiExplainBtn").click();
    const card = page.locator('#articleWrap .wiki-sel-card[data-sel-card="explain"][data-sel-turn]');
    await expect(card.locator(".wiki-sel-card-sub")).toHaveText("· a turn in E2E Selection's discussion of this page");
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0]!.userId).toBe(USER);

    // «Change…» opens the who box: a group, the users, the bot and «Change on /models ↗».
    await dragSelect(page, "The harbour waits for", "The harbour waits for");
    await (await explainTip(page)).locator("[data-selwho-open]").click();
    const box = page.locator("#wikiSelWho");
    await expect(box).toBeVisible();
    await expect(box).toHaveAttribute("role", "group");
    await expect(box.locator('a[href="/models?bot=selbot"]')).toHaveText("Change on /models ↗");
    await expect(box.locator(`[data-selwho-user="${USER}"]`)).toHaveAttribute("aria-pressed", "true");
    await shot(page, "16-who-box");
    // A pick while the turn runs: refused, said in the box; the card stays.
    await box.locator(`[data-selwho-user="${USER2}"]`).click();
    await expect(box.locator("[role=alert]")).toContainText("A turn is still running");
    await expect(card).toHaveCount(1);
    expect(await page.evaluate((b) => localStorage.getItem(`muninn-discuss-user-${b}`), BOT)).toBe(USER);

    release();
    await expect(card.locator(".wiki-discuss-answer")).toContainText("EXPLAIN-ANSWER", { timeout: 90_000 });
    // The answer streams before the turn ends: wait for its end (the status line goes).
    await expect(card.locator(".wiki-discuss-status")).toHaveCount(0, { timeout: 60_000 });
    // The pick now: the open card closes (its thread is the other user's), the kept user moves.
    await box.locator(`[data-selwho-user="${USER2}"]`).click();
    await expect(card).toHaveCount(0);
    expect(await page.evaluate((b) => localStorage.getItem(`muninn-discuss-user-${b}`), BOT)).toBe(USER2);
    await expect(box.locator(`[data-selwho-user="${USER2}"]`)).toHaveAttribute("aria-pressed", "true");
    // The next card names the new user from the moment it is placed, and its turn carries that user.
    await bar(page).locator("#wikiExplainBtn").click();
    const next = page.locator('#articleWrap .wiki-sel-card[data-sel-card="explain"][data-sel-turn]');
    await expect(next.locator(".wiki-sel-card-sub")).toHaveText("· a turn in E2E Other's discussion of this page");
    await expect.poll(() => posts.length).toBe(2);
    expect(posts[1]!.userId).toBe(USER2);
    await expect(next.locator(".wiki-discuss-answer")).toContainText("EXPLAIN-ANSWER", { timeout: 90_000 });
    await expect(next.locator(".wiki-sel-card-sub")).toHaveText("· a turn in E2E Other's discussion of this page");
    const [row] = await sql!`SELECT t.user_id FROM wiki_discuss_turns d JOIN threads t ON t.id = d.thread_id WHERE d.wiki = ${WIKI} AND d.rel_path = ${OTHER} ORDER BY d.created_at DESC LIMIT 1`;
    expect(row!.user_id).toBe(USER2);
  } finally {
    await sql!`DELETE FROM threads WHERE user_id IN (${USER}, ${USER2}) AND name = 'e2e-p1-main'`;
    await sql!`DELETE FROM threads WHERE user_id = ${USER2} AND kind = 'wiki'`;
  }
});

test("Discuss v3 P1: no kept user and a default user who is not listed: the tooltip and the card head name that default user, and the turn runs as it", async ({ page }) => {
  test.setTimeout(180_000);
  await sql!`UPDATE bot_default_user SET user_id = ${USER3} WHERE bot_name = ${BOT}`;
  try {
    const posts = discussPosts(page);
    await openPage(page, OTHER);
    await dragSelect(page, "The pier opens at six.");
    // No /chat name for a user no thread lists: named by id.
    await expect((await explainTip(page)).locator(".wiki-seltip-l2")).toHaveText(`Runs as ${USER3} · ${MODEL} · claude-sdk · Change…`);
    await bar(page).locator("#wikiExplainBtn").click();
    const card = page.locator('#articleWrap .wiki-sel-card[data-sel-card="explain"][data-sel-turn]');
    await expect(card.locator(".wiki-sel-card-sub")).toHaveText(`· a turn in ${USER3}'s discussion of this page`);
    await expect(card.locator(".wiki-discuss-answer")).toContainText("EXPLAIN-ANSWER", { timeout: 90_000 });
    // Rule R2: a default user the route would refuse as a posted id is not sent; the engine runs the turn as it.
    expect(posts.length).toBe(1);
    expect(posts[0]!.userId).toBeUndefined();
    const [row] = await sql!`SELECT t.user_id FROM wiki_discuss_turns d JOIN threads t ON t.id = d.thread_id WHERE d.wiki = ${WIKI} AND d.rel_path = ${OTHER} ORDER BY d.created_at DESC LIMIT 1`;
    expect(row!.user_id).toBe(USER3);
  } finally {
    await sql!`UPDATE bot_default_user SET user_id = ${USER} WHERE bot_name = ${BOT}`;
    await sql!`DELETE FROM threads WHERE user_id = ${USER3}`;
  }
});

/** The page's light read (`?who=1`) fails once, as a request the server never answered. */
async function dropLightReadOnce(page: Page): Promise<void> {
  await page.route((u) => u.pathname === "/api/wiki/discuss/thread" && u.searchParams.get("who") === "1", (route) => route.abort(), { times: 1 });
}

const FOLLOW_OLD = "The morning route adds a stop.";
const FOLLOW_NEW = "The morning route adds two stops.";
const pageText = () => readFile(path.join(root, REL), "utf8");

/** «Add to Oppfølging» on the morning sentence, its turn stubbed to end with an
 *  edit (a row with that edit, the discuss POST answered in the page); the real
 *  preview gives the inline card its Apply. The Explained tab is not shown. */
async function followCardWithEdit(page: Page) {
  const proposedEdit = { edits: [{ claimIndex: 0, verdict: "", old: FOLLOW_OLD, new: FOLLOW_NEW, reason: "Two stops now." }], dropped: [], overLimit: false };
  const hash = createHash("sha256").update(await pageText()).digest("hex");
  const [row] = await sql!`
    INSERT INTO wiki_discuss_turns (discussion_id, seq, wiki, rel_path, page_hash, question, answer, end_state, bot_name, connector, proposed_edit, finished_at)
    VALUES (${randomUUID()}, 1, ${WIKI}, ${REL}, ${hash}, 'Add this to Oppfølging', 'Proposed.', 'done', ${BOT}, 'claude-sdk', ${sql!.json(proposedEdit as never)}, now())
    RETURNING id`;
  const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const discussionId = randomUUID();
  const body =
    frame("turn", { turnId: row!.id, discussionId, seq: 1, location: null }) +
    frame("done", { turnId: row!.id, discussionId, endState: "done", answer: "Proposed.", proposedEdit, toolCalls: [] }) +
    frame("end", {});
  await page.route("**/api/wiki/discuss", (route) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body }), { times: 1 });
  await openPage(page);
  await expect(page.locator('[data-conntab="explained"]')).not.toHaveClass(/\bactive\b/);
  await dragSelect(page, FOLLOW_OLD);
  await bar(page).locator('[data-selact="follow"]').click();
  const card = page.locator('#articleWrap .wiki-sel-card[data-sel-card="follow"]');
  await expect(card.locator('.wiki-discuss-edit[data-edit-state="ready"] [data-discuss-apply]')).toBeVisible();
  await expect(page.locator('[data-conntab="explained"]')).not.toHaveClass(/\bactive\b/);
  return card;
}

test("fix round 2 R2-4 (Discuss v3 P5): Apply on an inline card, the card closed while Apply runs, the page changed meanwhile: the card opens again with the turn's refusal, not its Explained row", async ({ page }) => {
  const card = await followCardWithEdit(page);
  const key = await card.getAttribute("data-sel-turn");
  // The real Apply request, held until the card is closed and the page has changed on disk.
  let release: () => void = () => {};
  const released = new Promise<void>((r) => (release = r));
  await page.route("**/api/wiki/discuss/apply", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { preview?: boolean };
    if (body.preview !== true) await released;
    await route.continue();
  });
  try {
    await card.locator("[data-discuss-apply]").click();
    await expect(card.locator("[data-discuss-apply]")).toHaveText("Applying…");
    await card.locator("[data-sel-card-close]").click();
    await expect(page.locator("#articleWrap .wiki-sel-card")).toHaveCount(0);
    await writeFile(path.join(root, REL), PAGE.replace("## Oppfølging", "Changed while Apply ran.\n\n## Oppfølging"), "utf8");
    const applied = page.waitForResponse((r) => r.url().includes("/api/wiki/discuss/apply") && r.request().postData()?.includes("previewHash") === true && !r.request().postData()?.includes('"preview":true'));
    release();
    const answer = await applied;
    expect(answer.status()).toBe(409);
    const refused = page.locator(`#articleWrap .wiki-sel-card[data-sel-turns~="${key}"] .wiki-discuss-edit[data-edit-state="refused"]`);
    await expect(refused).toBeVisible();
    await expect(page.locator('[data-conntab="explained"]')).not.toHaveClass(/\bactive\b/);
    await shot(page, "18-refused-after-card-closed");
  } finally {
    await page.unroute("**/api/wiki/discuss/apply");
    await writeFile(path.join(root, REL), PAGE, "utf8");
  }
  expect(await pageText()).toBe(PAGE);
});

test("Apply on an inline card: the page renders again with the card back at the new text, its applied note focused; the Explained tab is not opened (Discuss v3 P3)", async ({ page }) => {
  const card = await followCardWithEdit(page);
  await card.locator("[data-discuss-apply]").click();
  await expect.poll(() => pageText()).toBe(PAGE.replace(FOLLOW_OLD, FOLLOW_NEW));
  const applied = card.locator('.wiki-discuss-edit[data-edit-state="applied"]');
  await expect(applied).toBeVisible();
  await expect(applied).toContainText("Applied to the page, with a log.md entry and a commit.");
  await expect(applied.locator(".wiki-discuss-edit-done")).toBeFocused();
  await expect(card.locator(".wiki-sel-card-moved")).toHaveCount(0);
  await expect(page.locator('[data-conntab="explained"]')).not.toHaveClass(/\bactive\b/);
  await shot(page, "10-applied-from-card");
});
