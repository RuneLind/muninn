/**
 * A Status row's «Ask» (mimir plan `muninn-wiki-status-loop`, PR 5): from the
 * Your work card's Status tab to Discuss on the plan page, with the row's facts
 * in the agent's prompt. The facts builder, the body flag and the pack are
 * unit-tested (`status-facts.test.ts`, `discuss-agent.test.ts`,
 * `discuss-pack.test.ts`, `wiki-discuss-db.test.ts`); what only a real server
 * and browser hold: the row's link to the plan page, the page card opened there
 * with the row's question, the POST carrying the flag and no facts text, the
 * model receiving the facts the server built from the stored sweep, the
 * proposed body edit applied through `POST /api/wiki/discuss/apply`, and a
 * frontmatter edit still refused there.
 *
 * Its own muninn with `e2eEnv()` and a temp `HOME` whose
 * `~/.muninn/status-sweep/<wiki>.json` holds a sweep result built here
 * (made-up keys and repos, as the Status spec seeds it). The turn is a REAL
 * claude-sdk one-shot against the fake Messages API
 * (`e2e/fake-messages-api-server.ts`), which records what it received. The
 * wiki is a git work tree with no remote. No status run starts, and no test
 * reaches GitHub, Jira or a model.
 * ENV PREREQUISITE: `bun run db:setup:test`.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
import { contentHashText, pageText } from "../src/wiki/status-sweep/page-hash.ts";
import { STATUS_ASK_QUESTION } from "../src/wiki/discuss-bounds.ts";
import { commitAll, mapJson, stubBootLine } from "./wiki-work-card-fixture.ts";

const PORT = e2ePort("wiki-status-ask");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-status-ask";
const REL = "plans/ferry.mdx";
const BOT = "askbot";
const DAY = 86_400_000;
const HOUR = 3_600_000;
const SWEPT_AT_CLOCK = "05:00";

const daysAgo = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo" }).format(new Date(Date.now() - n * DAY));
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const contentHash = (text: string) => sha256(contentHashText(pageText(text)));

const OLD = "The ferry change app #21 is open.";
const NEW = "The ferry change app #21 is merged.";
const PAGE = [
  "---",
  "title: Ferry plan",
  "plan_status: in-flight",
  `status_date: ${daysAgo(10)}`,
  "owns: [TEST-11]",
  "---",
  "",
  "# Ferry plan",
  "",
  "## Brief",
  "",
  `- ${OLD}`,
  "- The night route is unchanged.",
  "",
].join("\n");
const OTHER_REL = "notes/harbour.md";
const OTHER = "---\ntitle: Harbour note\n---\n\n# Harbour note\n\nThe harbour opens at six.\n";
/** The agent's answer: the close is the row's to make; the Brief's line is an edit it proposes. */
const ANSWER = [
  "TEST-11 is Ferdig and app#21 merged, so the plan can close: use the row's Set status. ",
  "The Brief's line is behind:\n\n",
  "```json\n" + JSON.stringify({ edits: [{ claimIndex: 0, verdict: "", old: OLD, new: NEW, reason: "app#21 merged." }] }) + "\n```\n",
];

let server: ChildProcess | undefined;
let fake: ChildProcess | undefined;
let requestsUrl = "";
let scratch = "";
let root = "";
let sql: ReturnType<typeof postgres> | null = null;
const GIT_IDENT = { GIT_AUTHOR_NAME: "e2e", GIT_AUTHOR_EMAIL: "e2e@example.invalid", GIT_COMMITTER_NAME: "e2e", GIT_COMMITTER_EMAIL: "e2e@example.invalid" };

/** The stored sweep: TEST-11 done in Jira, app#21 merged and in no release yet. */
function sweepResult(): unknown {
  return {
    version: 1,
    meta: { checkedAt: `${daysAgo(0)} ${SWEPT_AT_CLOCK}`, wiki: root, jiraSnapshot: `${daysAgo(1)}T10:00:00`, missingPages: [], unreadablePages: [], releases: {}, pages: 1 },
    report: [
      {
        page: REL,
        title: "Ferry plan",
        plan_status: "in-flight",
        status_date: daysAgo(10),
        contentHash: contentHash(PAGE),
        drafts: [],
        code: null,
        answers: [],
        stale: { row: null, flags: [] },
        jira: [{ key: "TEST-11", mentions: 3, primary: true, own: true, source: "strong", status: "Ferdig", updated: `${daysAgo(2)}T10:00:00` }],
        prs: [{ repo: "example/app", number: 21, state: "MERGED", mergedAt: `${daysAgo(3)}T10:00:00Z`, url: "https://github.com/example/app/pull/21", title: "Ferry change", inProd: false, firstProd: null }],
        untracked: [],
        flags: [],
      },
    ],
  };
}

/** Start the fake Messages API, recording requests; resolves once both its URLs are printed. */
function startFake(): Promise<string> {
  fake = spawn("bun", ["--no-env-file", path.join(REPO_ROOT, "e2e/fake-messages-api-server.ts")], {
    cwd: REPO_ROOT,
    env: { ...process.env, FAKE_API_CHUNKS: JSON.stringify(ANSWER), FAKE_API_DELAY_MS: "100", FAKE_API_REQUESTS: "1" },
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
        requestsUrl = requests;
        resolve(url);
      }
    });
  });
}

/** Every request body the fake received, as text, that carries `marker`. */
async function modelPromptsWith(marker: string): Promise<string[]> {
  const all = (await (await fetch(requestsUrl)).json()) as { body: unknown }[];
  return all.map((r) => JSON.stringify(r.body)).filter((b) => b.includes(marker));
}

test.beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "muninn-e2e-status-ask-"));
  const home = path.join(scratch, "home");
  root = path.join(scratch, "wiki");
  await mkdir(path.join(home, ".muninn", "status-sweep"), { recursive: true });
  await mkdir(path.join(root, "plans"), { recursive: true });
  await mkdir(path.join(root, "notes"), { recursive: true });
  await writeFile(path.join(root, REL), PAGE, "utf8");
  await writeFile(path.join(root, OTHER_REL), OTHER, "utf8");
  await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ trackers: [{ id: "jira", projects: ["TEST"] }] }), "utf8");
  await writeFile(path.join(root, ".work-map.json"), mapJson(WIKI, Date.now() - 2 * HOUR, []), "utf8");
  await writeFile(path.join(root, ".wiki-agent.md"), "# Rules\n\nPropose at most one edit.\n", "utf8");
  commitAll(root, Date.now() - 3 * HOUR);
  await writeFile(path.join(home, ".muninn", "status-sweep", `${WIKI}.json`), JSON.stringify(sweepResult()), "utf8");

  const bot = path.join(scratch, "bots", BOT);
  await mkdir(bot, { recursive: true });
  await writeFile(path.join(bot, "CLAUDE.md"), "# e2e ask bot\n\nCreated by e2e/wiki-status-ask.spec.ts.\n");
  await writeFile(path.join(bot, "config.json"), JSON.stringify({ connector: "claude-sdk", model: "claude-sonnet-4-5", timeoutMs: 120000 }));
  await mkdir(path.join(scratch, "claude-config"), { recursive: true });
  await mkdir(path.join(scratch, "agent-home"), { recursive: true });
  const fakeUrl = await startFake();

  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  await sql`INSERT INTO users (id, username, platform) VALUES ('e2e-ask-user', 'E2E Ask', 'web') ON CONFLICT (id) DO NOTHING`;
  await sql`INSERT INTO bot_default_user (bot_name, user_id) VALUES (${BOT}, 'e2e-ask-user') ON CONFLICT (bot_name) DO UPDATE SET user_id = EXCLUDED.user_id`;
  await sql`UPDATE threads SET closed_at = now() WHERE kind = 'wiki' AND closed_at IS NULL`;

  await assertPortFree(PORT);
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      HOME: home,
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_DIR: "",
      WORK_MAP_WIKIS: "",
      WIKI_EXTRA: `${WIKI}=${root}`,
      MUNINN_BOTS_DIR: path.join(scratch, "bots"),
      RESEARCH_BOT: BOT,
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
      ...GIT_IDENT,
    },
    stdio: process.env.E2E_DEBUG_SERVER ? "inherit" : "ignore",
    detached: true,
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${WIKI}`);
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

test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
});

const card = (p: Page) => p.locator("#wikiWorkCard");
const pageCard = (p: Page) => p.locator("#articleWrap .wiki-sel-card[data-sel-page]");
const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", env: { ...process.env, ...GIT_IDENT } });

test("Ask on a Status row: Discuss on the plan page with the row's facts; the body edit applies, a frontmatter edit is refused", async ({ page }) => {
  test.setTimeout(180_000);
  expect(git("remote").trim()).toBe("");

  // 1. The Status tab's row offers Ask: a link to the plan page with ask=status.
  await page.goto(`${BASE}/wiki?wiki=${WIKI}`);
  await expect(page.locator(".wiki-start")).toBeVisible();
  await card(page).getByRole("tab", { name: "Status" }).click();
  const row = card(page).locator(`[data-st-row="${REL}"]`);
  await expect(row.locator(".wiki-st-chip").first()).toHaveText("Close the plan?");
  const ask = row.locator(`[data-st-ask="${REL}"]`);
  await expect(ask).toHaveAttribute("href", /relPath=plans%2Fferry\.mdx&ask=status$/);

  // 2. It opens the plan page, the page card under its head with the row's question in the box; the address drops ask.
  await ask.click();
  await expect(page.locator("#articleWrap .wiki-article")).toContainText("The night route is unchanged.");
  await expect(pageCard(page)).toBeVisible();
  const input = pageCard(page).locator("[data-sel-followup-input]");
  await expect(input).toHaveValue(STATUS_ASK_QUESTION);
  await expect(input).toBeFocused();
  await expect.poll(() => new URL(page.url()).searchParams.get("ask")).toBeNull();
  expect(new URL(page.url()).searchParams.get("relPath")).toBe(REL);

  // 3. The POST carries the flag and no facts text.
  const posted = page.waitForRequest((r) => r.url().endsWith("/api/wiki/discuss") && r.method() === "POST");
  await input.press("Enter");
  const body = (await posted).postDataJSON() as Record<string, unknown>;
  expect(body).toMatchObject({ wiki: WIKI, relPath: REL, question: STATUS_ASK_QUESTION, statusRow: true });
  expect(Object.keys(body).filter((k) => /fact/i.test(k))).toEqual([]);
  expect(JSON.stringify(body)).not.toContain("TEST-11");

  // 4. The model got the facts the server built from the stored sweep.
  const turn = pageCard(page).locator(".wiki-sel-turn").first();
  await expect(turn.locator(".wiki-discuss-answer")).toContainText("use the row's Set status", { timeout: 90_000 });
  const prompts = await modelPromptsWith("## The page's status row");
  expect(prompts.length).toBeGreaterThanOrEqual(1);
  const prompt = prompts[0]!;
  // The sweep writes checkedAt in UTC; the facts give it as Oslo time with its offset.
  const sweptOslo = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(`${daysAgo(0)}T${SWEPT_AT_CLOCK}:00Z`)).replace(", ", " ");
  expect(prompt).toContain(`Status sweep as of ${sweptOslo} Oslo time (UTC+0`);
  expect(prompt).toContain(`as of the Jira snapshot ${daysAgo(1)}T10:00:00 (zone not stored), not the sweep's time:`);
  expect(prompt).toContain("- Close the plan?: TEST-11 «Ferdig» in Jira, and the plan is in-flight");
  expect(prompt).toContain(`- example/app#21 MERGED ${daysAgo(3)}, in no published release yet — «Ferry change»`);
  expect(prompt).toContain(`- TEST-11 (own) Ferdig, last changed ${daysAgo(2)}`);
  expect(prompt).toContain("Apply refuses any edit in the frontmatter");

  // 5. The proposed body edit applies through the existing apply route, with its commit.
  const edit = page.locator('.wiki-discuss-edit[data-edit-state="ready"]');
  await expect(edit).toBeVisible({ timeout: 30_000 });
  await expect(edit.locator("del")).toHaveText(OLD);
  const applied = page.waitForResponse((r) => r.url().endsWith("/api/wiki/discuss/apply") && r.request().method() === "POST" && !(r.request().postDataJSON() as { preview?: boolean }).preview);
  await edit.locator("[data-discuss-apply]").click();
  expect((await applied).status()).toBe(200);
  await expect(page.locator("#articleWrap .wiki-article")).toContainText(NEW);
  const after = await readFile(path.join(root, REL), "utf8");
  expect(after).toBe(PAGE.replace(OLD, NEW));
  expect(after).toContain("plan_status: in-flight\n");

  // 6. A frontmatter edit is still refused by the same route: the status is the row's Set status to change.
  const [inserted] = await sql!`
    INSERT INTO wiki_discuss_turns (discussion_id, seq, wiki, rel_path, page_hash, question, answer, end_state, bot_name, connector, proposed_edit, finished_at)
    VALUES (${randomUUID()}, 1, ${WIKI}, ${REL}, ${sha256(after)}, 'Close it?', 'Closing.', 'done', ${BOT}, 'claude-sdk',
      ${sql!.json({ edits: [{ claimIndex: 0, verdict: "", old: "plan_status: in-flight", new: "plan_status: shipped", reason: "closed" }], dropped: [], overLimit: false } as never)}, now())
    RETURNING id`;
  const refused = await fetch(`${BASE}/api/wiki/discuss/apply`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ turnId: inserted!.id, preview: true }) });
  const refusal = (await refused.json()) as Record<string, unknown>;
  expect(refused.status).toBe(409);
  expect(JSON.stringify(refusal)).toContain("frontmatter");
  expect(await readFile(path.join(root, REL), "utf8")).toBe(after);
});

test("a page opened without ask sends no flag; a reload after Ask opens no card", async ({ page }) => {
  test.setTimeout(120_000);
  await sql!`UPDATE threads SET closed_at = now() WHERE kind = 'wiki' AND closed_at IS NULL`;
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(OTHER_REL)}`);
  await expect(page.locator("#articleWrap .wiki-article")).toContainText("The harbour opens at six.");
  await expect(pageCard(page)).toHaveCount(0);
  await page.locator("#wikiDiscussBtn").click();
  const input = pageCard(page).locator("[data-sel-followup-input]");
  await expect(input).toHaveValue("");
  await input.fill("When does it open?");
  const posted = page.waitForRequest((r) => r.url().endsWith("/api/wiki/discuss") && r.method() === "POST");
  await input.press("Enter");
  expect((await posted).postDataJSON()).not.toHaveProperty("statusRow");

  // Ask's address, then a reload once the card has opened: the reload's address has no ask, so no card is opened for it.
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}&ask=status`);
  await expect(pageCard(page).locator("[data-sel-followup-input]")).toHaveValue(STATUS_ASK_QUESTION);
  await expect.poll(() => new URL(page.url()).searchParams.get("ask")).toBeNull();
  await page.reload();
  await expect(page.locator("#articleWrap .wiki-article")).toContainText("The night route is unchanged.");
  // A card the session memo reopens may show; none holds the row's question.
  await page.waitForTimeout(1500);
  const box = await page.evaluate(() => document.querySelector<HTMLTextAreaElement>("#articleWrap .wiki-sel-card[data-sel-page] [data-sel-followup-input]")?.value ?? null);
  expect(box).not.toBe(STATUS_ASK_QUESTION);
});
