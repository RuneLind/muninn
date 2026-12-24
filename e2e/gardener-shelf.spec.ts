/**
 * `/wiki/gardener`'s shelf, end to end: a captured article goes into the wiki with
 * no click, stands on the shelf, is undone there, and is gone from the reader.
 *
 * Its own muninn, a throwaway bot with `gardener.autoApply` over a temp git wiki,
 * and a fake that is both huginn and the model, so nothing real is touched.
 *
 * ENV PREREQUISITE: `bun run db:setup:test`.
 */
import { test, expect, type Page } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("gardener-shelf");
const FAKE_PORT = e2ePort("gardener-shelf/fake");
const FAKE = `http://127.0.0.1:${FAKE_PORT}`;
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const BOT = "e2eshelf";
const COLLECTION = "article-summaries";
const DOC = "ai/general/e2e-shelf-talk.md";
const URL_ = "https://example.com/e2e-shelf-talk";
const TITLE = "Shelf Talk Notes";
const REL = `sources/${TITLE}.mdx`;
const HOST = "concepts/Batch Size.md";
const BODY = "The writer measured three batch sizes on one machine and found that the middle one finished first, because the large one waited for memory. ".repeat(4);

let server: ChildProcess | undefined;
let fake: Server | undefined;
let sql: ReturnType<typeof postgres> | null = null;
let tmpRoot = "";
let wikiDir = "";

test.describe.configure({ mode: "serial" });

/** A draft dated any other day than today waits for a click. */
const TODAY = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Oslo" }).format(new Date());
const DRAFT = `---\ntype: source\ntitle: ${TITLE}\naliases: []\ncreated: ${TODAY}\nupdated: ${TODAY}\ntags: [ai]\nurl: ${URL_}\nsources: [${URL_}]\n---\n\n# ${TITLE}\n\nOn [[Batch Size]]. ${BODY}\n`;
const git = (...args: string[]) => execFileSync("git", args, { cwd: wikiDir, encoding: "utf8" });

async function cleanRows(): Promise<void> {
  await sql!`DELETE FROM wiki_proposals WHERE bot_name = ${BOT}`;
  await sql!`DELETE FROM source_draft_attempts WHERE bot_name = ${BOT}`;
  await sql!`DELETE FROM summary_factchecks WHERE collection = ${COLLECTION} AND doc_id = ${DOC}`;
}

/** The model answers the drafter with the page and the summarizer with a summary. */
async function startFake(): Promise<Server> {
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url!.startsWith("/v1/chat/completions")) {
        const content = body.includes("BEGIN SOURCE SUMMARY") ? DRAFT : `CATEGORY: ai/general\n\nSUMMARY:\n${BODY}`;
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ model: "e2e-fake", choices: [{ index: 0, delta: { content } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
        return res.end("data: [DONE]\n\n");
      }
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/api/articles/ingest") return res.end(JSON.stringify({ file_path: DOC, similar: [] }));
      res.end(JSON.stringify({ status: "ok", documents: [], results: [] }));
    });
  });
  await new Promise<void>((resolve) => srv.listen(FAKE_PORT, "127.0.0.1", resolve));
  return srv;
}

test.beforeAll(async () => {
  tmpRoot = mkdtempSync(path.join(tmpdir(), "e2e-shelf-"));
  const botDir = path.join(tmpRoot, "bots", BOT);
  wikiDir = path.join(tmpRoot, "wiki");
  for (const dir of [botDir, path.join(wikiDir, "concepts"), path.join(wikiDir, "sources")]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(wikiDir, "index.md"), "# Index\n");
  writeFileSync(path.join(wikiDir, "log.md"), "# Log\n");
  writeFileSync(path.join(wikiDir, HOST), "---\ntitle: Batch Size\ntype: concept\n---\n\n# Batch Size\n\nText.\n");
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  git("config", "commit.gpgsign", "false");
  git("add", ".");
  git("commit", "-q", "-m", "start");
  writeFileSync(path.join(botDir, "CLAUDE.md"), "# throwaway e2e bot\n");
  writeFileSync(
    path.join(botDir, "config.json"),
    JSON.stringify({ wikiDir, connector: "openai-compat", model: "e2e-fake", baseUrl: `${FAKE}/v1`, gardener: { autoApply: { collections: [COLLECTION] } } }),
  );

  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  await cleanRows();
  fake = await startFake();
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      MUNINN_BOTS_DIR: path.join(tmpRoot, "bots"),
      SUMMARIZER_BOT: BOT,
      KNOWLEDGE_API_URL: FAKE,
      SCHEDULER_ENABLED: "false",
      LOG_DIR: "none",
      [`TELEGRAM_BOT_TOKEN_${BOT.toUpperCase()}`]: "",
    },
    stdio: "ignore",
  });
  await expect(async () => expect((await fetch(`${BASE}/api/live`)).ok).toBe(true)).toPass({ timeout: 30_000 });
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  await new Promise<void>((resolve) => (fake ? fake.close(() => resolve()) : resolve()));
  try {
    if (sql) await cleanRows();
  } finally {
    await sql?.end();
    if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true });
  }
});

const GATE = `${BASE}/wiki/gardener?wiki=${BOT}`;
const row = (page: Page) => page.locator(".shelf-row");
/** For a look by eye: `SHELF_SHOTS=<dir>` saves the page in both themes. */
async function shot(page: Page, name: string): Promise<void> {
  if (!process.env.SHELF_SHOTS) return;
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: path.join(process.env.SHELF_SHOTS, `${name}-${colorScheme}.png`) });
  }
}
const inReader = async () => (await fetch(`${BASE}/api/wiki/page?wiki=${BOT}&relPath=${encodeURIComponent(REL)}`)).status;

test("a captured article is in the wiki with no click, and on the shelf", async ({ page }) => {
  await page.goto(GATE);
  await expect(page.locator("#gardShelf")).toContainText("There are none now.");

  const res = await fetch(`${BASE}/api/articles/summarize`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Shelf talk", url: URL_, text: BODY }),
  });
  expect(res.status).toBe(200);
  await expect.poll(async () => (await sql!`SELECT status FROM wiki_proposals WHERE bot_name = ${BOT}`)[0]?.status, { timeout: 20_000 }).toBe("applied");
  expect(await inReader()).toBe(200);

  await page.reload();
  await expect(row(page)).toHaveCount(1);
  await expect(row(page).locator(".shelf-title")).toHaveText(TITLE);
  await expect(row(page).locator(".shelf-meta")).toHaveText(`added in the last 24 hours · linked from Batch Size · ${COLLECTION}`);
  await expect(row(page).locator(".shelf-note")).toHaveCount(0);
  // Nothing to decide on it: the list has it as applied, with no buttons.
  await expect(page.locator(".gard-card").getByRole("button", { name: /Approve|Reject/ })).toHaveCount(0);
});

test("a check saved later and an uncommitted page are said on the row", async ({ page }) => {
  const claims = [{ index: 1, title: "claim", verdict: "❌", outcome: "verified", sources: [] }];
  await sql!`
    INSERT INTO summary_factchecks (collection, doc_id, url, body_sha256, answer, claims, bot_name)
    VALUES (${COLLECTION}, ${DOC}, null, ${"a".repeat(64)}, '### ❌ Claim 1/1 — claim', ${sql!.json(claims)}, ${BOT})`;
  git("reset", "-q", "--soft", "HEAD~1");
  await page.goto(GATE);
  await expect(row(page).locator(".shelf-note")).toHaveText([/found 1 wrong claim\./, /not committed/]);
  await shot(page, "notes");
  git("commit", "-q", "-m", "again");
});

test("Undo names what it edits, can be left, and takes the page out of the reader", async ({ page }) => {
  // A draft that updates the linking page was made from its text as it is now.
  await sql!`
    INSERT INTO wiki_proposals (bot_name, topic_key, kind, mode, target_path, draft, base_hash, source_docs, status)
    VALUES (${BOT}, 'batch', 'concept', 'update', ${HOST}, 'x', 'y', '[]', 'draft')`;
  await page.goto(GATE);
  const undo = row(page).getByRole("button", { name: `Undo: ${TITLE}` });
  const confirm = row(page).locator(".shelf-confirm");
  // Enter held down on Undo does not also answer the question it opens.
  await undo.focus();
  for (let i = 0; i < 30; i++) {
    await page.keyboard.down("Enter");
    await page.waitForTimeout(30);
  }
  await page.keyboard.up("Enter");
  await expect(confirm).toBeVisible();
  expect(existsSync(path.join(wikiDir, REL))).toBe(true);
  await expect(confirm.locator("li")).toHaveText([HOST]);
  await expect(confirm).toContainText(`have to be made again: ${HOST}`);
  await expect(confirm).toBeFocused();
  await shot(page, "confirm");
  await confirm.getByRole("button", { name: "Keep the page" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(undo).toBeFocused();
  expect(existsSync(path.join(wikiDir, REL))).toBe(true);

  // An answer that comes after the reader has scrolled on moves nothing they see.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 240 });
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/undo*", async (route) => {
    await held;
    await route.continue();
  });
  await undo.click();
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  const seen = page.locator(".gard-card").last();
  const y = (await seen.boundingBox())!.y;
  await expect(row(page)).not.toBeInViewport();
  release();
  await expect(confirm).toBeAttached();
  expect(Math.abs((await seen.boundingBox())!.y - y)).toBeLessThan(2);
  await page.unroute("**/undo*");
  await confirm.getByRole("button", { name: "Keep the page" }).click();

  // One that opens below the edge while they wait for it is brought into view.
  await undo.evaluate((b) => scrollBy(0, b.getBoundingClientRect().bottom - innerHeight + 4));
  await expect(undo).toBeInViewport({ ratio: 1 });
  await undo.click();
  await expect(confirm.getByRole("button", { name: "Remove" })).toBeInViewport({ ratio: 1 });
  await page.setViewportSize(size);

  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(row(page)).toHaveClass(/undone/);
  await expect(row(page)).toBeFocused();
  await expect(page.locator("#gardShelfStatus")).toContainText(`${TITLE}: Removed from the wiki`);
  await expect(row(page)).toContainText("Removed from the wiki, with the links in 1 page.");
  await expect(row(page).getByRole("button")).toHaveCount(0);
  await shot(page, "undone");
  expect(await inReader()).toBe(404);
  expect(existsSync(path.join(wikiDir, REL))).toBe(false);
  expect(readFileSync(path.join(wikiDir, HOST), "utf8")).not.toContain(TITLE);
  expect(git("status", "--porcelain")).toBe("");

  await page.reload();
  await expect(page.locator("#gardShelf")).toContainText("There are none now.");
});

test("a second capture of the undone article waits for a review and says why", async ({ page }) => {
  await fetch(`${BASE}/api/articles/summarize`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Shelf talk", url: URL_, text: BODY }),
  });
  await expect
    .poll(async () => (await sql!`SELECT auto_meta->'held' AS held FROM wiki_proposals WHERE bot_name = ${BOT} AND kind = 'source' AND status = 'draft'`)[0]?.held ?? null, { timeout: 20_000 })
    .not.toBeNull();
  await page.goto(GATE);
  const card = page.locator(".gard-card", { hasText: TITLE });
  await expect(card.locator("[data-held]")).toContainText("Not added without a review: There is an earlier draft from the same source");
  await shot(page, "held");
  expect(await inReader()).toBe(404);
});
