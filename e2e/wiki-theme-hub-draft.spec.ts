/**
 * Hub drafts from the theme card (plan `muninn-theme-map-hub-drafts`, P2).
 *
 * The rendering rules and the route's guards are unit-tested
 * (`wiki-work-card.test.ts`, `wiki-work-map-hub-draft.test.ts`,
 * `hub-draft.test.ts`); what only a real page holds:
 *  1. On the write owner, a themes map with `driftHubList` shows Draft hub on
 *     its gap item, Draft update on its drift item, and a Drifting hubs list
 *     where a hub with a live `hub:` row shows «Draft waiting» linking its gate
 *     card and a hub whose row drifted shows Redraft.
 *  2. A Draft update click reaches the real route (202), the poll completes
 *     against a fake OpenAI-compatible model (one draft call, one check call),
 *     a `hub:` row lands in the DB, and the control turns into «Draft waiting».
 *  3. The theme page carries the gap item's Draft hub button.
 *  4. «Draft waiting» opens the gate with that card marked.
 *
 * One muninn on its own port. A throwaway bot under `MUNINN_BOTS_DIR` owns a
 * temp wiki whose `.wiki-reader.json` declares a themes map; the map is
 * seeded, not run. The scheduler is on (`organizable` needs it), with the
 * work-map state seeded fresh in a temp HOME so the loop never runs. The bot is
 * `openai-compat` against an in-process fake. Rows are seeded into and
 * cleaned from the test database. Synthetic names only.
 *
 * ENV PREREQUISITE: `bun run db:setup:test`.
 */

import { test, expect, type Locator } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv, schedulerOnEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { stubBootLine } from "./wiki-work-card-fixture.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
});

const PORT = e2ePort("wiki-theme-hub-draft");
const FAKE_PORT = e2ePort("wiki-theme-hub-draft/model");
const BASE = `http://127.0.0.1:${PORT}`;
const FAKE = `http://127.0.0.1:${FAKE_PORT}`;
const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const BOT = "e2ehubdraft";
const DAY = 86_400_000;
const day = (n: number) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const hubText = (title: string) =>
  `---\ntype: concept\ntitle: ${title}\naliases: []\ncreated: ${day(60)}\nupdated: ${day(20)}\ntags: [kites]\nsources: []\n---\n# ${title}\n\n${title} is a hub.\n\n## See also\n- [[Hub Lark]]\n`;
const HUBS = ["Hub Kite", "Hub Lark", "Hub Wren"];
const GAP_TITLE = "Nothing on kite safety";
const KITE_DRAFT = hubText("Hub Kite")
  .replace(`updated: ${day(20)}`, `updated: ${day(0)}`)
  .replace("sources: []", 'sources: ["[[Kite source 1]]"]')
  .replace("Hub Kite is a hub.", "Hub Kite is a hub. Kites rise in steady wind.");

let tmpRoot = "";
let server: ChildProcess | undefined;
let fake: Server | undefined;
let sql: postgres.Sql | undefined;
const calls: string[] = [];
const ids: Record<string, string> = {};

function writeCompletion(res: ServerResponse, content: string): void {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  res.write(`data: ${JSON.stringify({ model: "e2e-fake", choices: [{ index: 0, delta: { content } }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

async function startFake(): Promise<Server> {
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (!req.url?.endsWith("/chat/completions")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end("{}");
      }
      const check = body.includes("You check a drafted knowledge-wiki page");
      calls.push(check ? "check" : "draft");
      writeCompletion(res, check ? `${KITE_DRAFT}\n\`\`\`json\n[{"claim":"Kites rise in steady wind","verdict":"supported","change":""}]\n\`\`\`` : KITE_DRAFT);
    });
  });
  await new Promise<void>((resolve) => srv.listen(FAKE_PORT, "127.0.0.1", resolve));
  return srv;
}

const mapJson = () =>
  JSON.stringify({
    version: 1, kind: "themes", wiki: BOT, runAtMs: Date.now() - 60_000, model: "test-model",
    coverage: {
      activeSources: 3, hubs: 3, driftHubs: 3, placed: 3, digestChars: 100, windowDays: 28, warnings: [],
      driftHubList: HUBS.map((h, i) => ({ relPath: `concepts/${h}.md`, updated: day(20), sinceUpdate: 3 - i, links: 3 })),
    },
    summary: "Kites, mostly.",
    needsYou: [
      { title: "Hub Kite is behind", kind: "drift", why: "Three sources since.", action: "", pages: [], effort: "kites", hubs: ["concepts/Hub Kite.md"], count: 3 },
      { title: GAP_TITLE, kind: "gap", why: "Two sources ask.", action: "", pages: ["sources/kite-1.mdx", "sources/kite-2.mdx"], effort: "kites", hubs: [], count: 2 },
    ],
    themes: [{ name: "AI & tech", efforts: ["kites"] }],
    efforts: [{
      id: "kites", name: "Rising kites", oneLine: "About kites.", state: "rising", domain: "ai",
      pages: [1, 2, 3].map((i) => ({ id: `sources/kite-${i}.mdx`, role: "source" })), hubs: ["concepts/Hub Kite.md"], readFirst: [],
      takeaway: "", disagreement: "", confidence: 0.8, related: [], weekly: [], trend: { recent: 3, earlier: 0 },
    }],
    retired: [], loose: [],
  });

async function seedRow(key: string, hub: string, baseHash: string): Promise<void> {
  const [row] = await sql!`
    INSERT INTO wiki_proposals (bot_name, topic_key, kind, mode, target_path, base_hash, draft, source_docs, status)
    VALUES (${BOT}, ${`hub:concepts/${hub}.md`}, 'concept', 'update', ${`concepts/${hub}.md`}, ${baseHash}, ${`${hubText(hub)}A drafted line.\n`}, ${sql!.json([])}, 'draft')
    RETURNING id`;
  ids[key] = row!.id as string;
}

test.beforeAll(async () => {
  tmpRoot = mkdtempSync(path.join(tmpdir(), "e2e-hubdraft-"));
  const botDir = path.join(tmpRoot, "bots", BOT);
  const wikiDir = path.join(tmpRoot, "wiki");
  mkdirSync(botDir, { recursive: true });
  for (const d of ["concepts", "sources"]) mkdirSync(path.join(wikiDir, d), { recursive: true });
  writeFileSync(path.join(wikiDir, "index.md"), "# Index\n");
  writeFileSync(path.join(wikiDir, ".wiki-reader.json"), JSON.stringify({ workMap: { kind: "themes" } }));
  for (const h of HUBS) writeFileSync(path.join(wikiDir, "concepts", `${h}.md`), hubText(h));
  for (const i of [1, 2, 3]) {
    writeFileSync(
      path.join(wikiDir, "sources", `kite-${i}.mdx`),
      `---\ntype: source\ntitle: Kite source ${i}\ncreated: ${day(i)}\ntags: [kites, safety]\nurl: https://example.com/kite-${i}\n---\n# Kite source ${i}\n\nKites rise in steady wind. Links: ${HUBS.map((h) => `[[${h}]]`).join(", ")}.\n`,
    );
  }
  writeFileSync(path.join(wikiDir, ".work-map.json"), mapJson());
  writeFileSync(path.join(botDir, "CLAUDE.md"), "# throwaway e2e bot\n");
  writeFileSync(path.join(botDir, "config.json"), JSON.stringify({ wikiDir, connector: "openai-compat", model: "e2e-fake", baseUrl: `${FAKE}/v1`, gardener: { enabled: true } }));
  // The work-map loop sees a fresh success and never runs here.
  const home = path.join(tmpRoot, "home");
  mkdirSync(path.join(home, ".muninn", "work-map"), { recursive: true });
  writeFileSync(path.join(home, ".muninn", "work-map", `${BOT}.json`), JSON.stringify({ wiki: BOT, lastSuccessAt: Date.now() - 60_000, attempts: [{ at: Date.now() - 60_000, outcome: "ok" }] }));

  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  await sql`DELETE FROM wiki_proposals WHERE bot_name = ${BOT}`;
  // Lark's row was drafted against the page as it is: waiting. Wren's page changed since: drifted.
  await seedRow("lark", "Hub Lark", sha(hubText("Hub Lark")));
  await seedRow("wren", "Hub Wren", sha("an older page"));

  fake = await startFake();
  await assertPortFree(PORT);
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      ...schedulerOnEnv(),
      HOME: home,
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      MUNINN_BOTS_DIR: path.join(tmpRoot, "bots"),
      KNOWLEDGE_API_URL: FAKE,
      WIKI_DIR: "",
      WORK_MAP_WIKIS: BOT,
      LOG_DIR: "none",
      [`TELEGRAM_BOT_TOKEN_${BOT.toUpperCase()}`]: "",
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${BOT}`);
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  await new Promise<void>((resolve) => (fake ? fake.close(() => resolve()) : resolve()));
  try {
    if (sql) await sql`DELETE FROM wiki_proposals WHERE bot_name = ${BOT}`;
  } finally {
    await sql?.end();
    if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("the card shows Draft hub, Draft update, Draft waiting and Redraft, and a click drafts through the real route", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${BOT}`);
  const card = page.locator("#wikiWorkCard");
  await expect(card.locator(".wiki-wn-title")).toHaveText("What you’re following");

  const gap = card.locator('.wiki-wm-need[data-wm-need="1"]');
  await expect(gap.locator(`[data-wm-hub-draft="gap|${GAP_TITLE}"]`)).toHaveText("Draft hub");
  const drift = card.locator('.wiki-wm-need[data-wm-need="0"]');
  await expect(drift.locator('[data-wm-hub-draft="hub:concepts/Hub Kite.md"]')).toHaveText("Draft update");

  const hubs = card.locator(".wiki-wm-drifthub");
  await expect(hubs).toHaveCount(3);
  const lark = card.locator('[data-wm-drifthub="concepts/Hub Lark.md"]');
  await expect(lark.locator(".wiki-wm-hubdraft-waiting")).toHaveText("Draft waiting");
  await expect(lark.locator(".wiki-wm-hubdraft-waiting")).toHaveAttribute("href", `/wiki/gardener?bot=${BOT}#proposal-${ids.lark}`);
  await expect(card.locator('[data-wm-drifthub="concepts/Hub Wren.md"] [data-wm-hub-draft]')).toHaveText("Redraft");

  await drift.locator('[data-wm-hub-draft="hub:concepts/Hub Kite.md"]').click();
  await expect(card.locator(".wiki-wm-hubdraft-note").first()).toHaveText("Drafted: waiting in the Gardener.", { timeout: 20_000 });
  await expect(drift.locator(".wiki-wm-hubdraft-waiting")).toHaveText("Draft waiting");
  expect(calls).toEqual(["draft", "check"]);
  const rows = await sql!`SELECT topic_key, kind, mode, status, source_docs, rationale FROM wiki_proposals WHERE bot_name = ${BOT} AND topic_key = 'hub:concepts/Hub Kite.md'`;
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ kind: "concept", mode: "update", status: "draft" });
  expect((rows[0]!.source_docs as { collection: string }[]).every((d) => d.collection === `wiki:${BOT}`)).toBe(true);
  expect(rows[0]!.rationale).toContain("Check pass: 1 claim checked (1 supported).");
});

/** Where focus is, as the class of the focused element when `row` holds it. */
const focusIn = (row: Locator) => () =>
  row.evaluate((r) => {
    const a = document.activeElement as HTMLElement | null;
    return a && a !== document.body && r.contains(a) ? a.className : `outside the row (${a?.tagName ?? "none"})`;
  });

test("a keyboard press on the card keeps focus on its row through start and settle", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${BOT}`);
  const wren = page.locator('#wikiWorkCard [data-wm-drifthub="concepts/Hub Wren.md"]');
  await expect(wren.locator("[data-wm-hub-draft]")).toHaveText("Redraft");
  await wren.locator("[data-wm-hub-draft]").focus();
  await page.keyboard.press("Enter");
  await expect(wren.locator(".wiki-wm-hubdraft-busy")).toBeVisible();
  await expect.poll(focusIn(wren)).toBe("wiki-wm-hubdraft-busy");
  await expect(wren.locator(".wiki-wm-hubdraft-note")).toBeVisible({ timeout: 20_000 });
  await expect.poll(focusIn(wren)).toMatch(/^wiki-wm-hubdraft(-waiting)?$/);
});

test("the theme page carries the gap item's Draft hub, and Draft waiting opens its gate card", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${BOT}&effort=kites`);
  await expect(page.locator(`#wikiEffortPage [data-wm-hub-draft="gap|${GAP_TITLE}"]`)).toHaveText("Draft hub");

  // A keyboard press keeps focus on the gap item's row through start and settle.
  const gapRow = page.locator("#wikiEffortPage .wiki-ef-need", { hasText: GAP_TITLE });
  await gapRow.locator("[data-wm-hub-draft]").focus();
  await page.keyboard.press("Enter");
  await expect.poll(focusIn(gapRow)).toMatch(/^wiki-wm-hubdraft(-busy)?$/);
  await expect(gapRow.locator(".wiki-wm-hubdraft-note")).toBeVisible({ timeout: 20_000 });
  await expect.poll(focusIn(gapRow)).toMatch(/^wiki-wm-hubdraft(-waiting)?$/);

  await page.goto(`${BASE}/wiki/gardener?bot=${BOT}#proposal-${ids.lark}`);
  await expect(page.locator(`.gard-card[data-id="${ids.lark}"]`)).toHaveClass(/gard-card-target/);
});

test("the gate page ignores a malformed #proposal- hash and still loads its list", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${BASE}/wiki/gardener?bot=${BOT}#proposal-%E0`);
  await expect(page.locator(`.gard-card[data-id="${ids.lark}"]`)).toBeVisible();
  expect(errors).toEqual([]);
  await expect(page.locator(".gard-hash-note")).toHaveCount(0);
});

test("the hashed gate card takes focus, and its outline clears on the next interaction", async ({ page }) => {
  const lark = page.locator(`.gard-card[data-id="${ids.lark}"]`);
  await page.goto(`${BASE}/wiki/gardener?bot=${BOT}#proposal-${ids.lark}`);
  await expect(lark).toHaveClass(/gard-card-target/);
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.id ?? "")).toBe(ids.lark);
  await page.keyboard.press("Shift");
  // Well inside the 4 s fallback timer: the keypress cleared it.
  await expect(lark).not.toHaveClass(/gard-card-target/, { timeout: 1000 });
});

test("a #proposal- hash for a row the list does not hold says it is no longer waiting", async ({ page }) => {
  await page.goto(`${BASE}/wiki/gardener?bot=${BOT}#proposal-00000000-0000-4000-8000-000000000000`);
  await expect(page.locator(`.gard-card[data-id="${ids.lark}"]`)).toBeVisible();
  await expect(page.locator(".gard-hash-note")).toHaveText("That proposal is no longer waiting.");
});

test("a refusal because another Gardener card holds the hub links that card", async ({ page }) => {
  // Wren's own hub rows go; an update row of another kind (a Stale check fix, say) holds its page.
  await sql!`DELETE FROM wiki_proposals WHERE bot_name = ${BOT} AND topic_key = 'hub:concepts/Hub Wren.md'`;
  const [held] = await sql!`
    INSERT INTO wiki_proposals (bot_name, topic_key, kind, mode, target_path, base_hash, draft, source_docs, status)
    VALUES (${BOT}, 'e2e-holder', 'concept', 'update', 'concepts/Hub Wren.md', ${sha(hubText("Hub Wren"))}, ${hubText("Hub Wren")}, ${sql!.json([])}, 'draft')
    RETURNING id`;
  await page.goto(`${BASE}/wiki?wiki=${BOT}`);
  const wren = page.locator('#wikiWorkCard [data-wm-drifthub="concepts/Hub Wren.md"]');
  await wren.locator("[data-wm-hub-draft]").click();
  const link = wren.locator(".wiki-wm-hubdraft-note .wiki-wm-hubdraft-held");
  await expect(link).toHaveAttribute("href", `/wiki/gardener?bot=${BOT}#proposal-${held!.id}`);
  await expect(wren.locator(".wiki-wm-hubdraft-note")).toContainText("Open its Gardener card");
});
