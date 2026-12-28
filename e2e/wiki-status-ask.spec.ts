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
 * frontmatter edit still refused there. Since fix round 1 batch 4: an in-app
 * move off the asked page and a passage card on it send no flag, and a second
 * muninn on the same HOME with `MUNINN_WIKI_READONLY` still offers Ask.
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
import { DISCUSS_HANDOFF_PANEL_ID } from "../src/dashboard/views/components/wiki-discuss-handoff.ts";
import { SEL_HANDOFF_BTN_ID } from "../src/dashboard/views/components/wiki-selection-menu-model.ts";

const PORT = e2ePort("wiki-status-ask");
const BASE = `http://127.0.0.1:${PORT}`;
const RO_PORT = e2ePort("wiki-status-ask/readonly");
const RO_BASE = `http://127.0.0.1:${RO_PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-status-ask";
/** A wiki with no `.wiki-agent.md`: Discuss is off there. */
const OFF_WIKI = "e2e-status-ask-off";
/** An Edit-only rule's sentinel: only an Edit turn's system prompt holds it (`rulesForMode`). */
const EDIT_SENTINEL = "EDIT-ONLY-RULE-SENTINEL-7Q";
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
let roServer: ChildProcess | undefined;
let fake: ChildProcess | undefined;
let fakeUrl = "";
let home = "";
let requestsUrl = "";
let scratch = "";
let root = "";
let offRoot = "";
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

/** The system prompt, as text, of every request the fake received whose body carries `marker`. */
async function modelSystemsWith(marker: string): Promise<string[]> {
  const all = (await (await fetch(requestsUrl)).json()) as { body: { system?: unknown } }[];
  return all.filter((r) => JSON.stringify(r.body).includes(marker)).map((r) => JSON.stringify(r.body.system ?? null));
}

/** Every request body the fake received, as text, that carries `marker`. */
async function modelPromptsWith(marker: string): Promise<string[]> {
  const all = (await (await fetch(requestsUrl)).json()) as { body: unknown }[];
  return all.map((r) => JSON.stringify(r.body)).filter((b) => b.includes(marker));
}

/** This spec's muninn on `port`, over the temp HOME, the two wikis and the fake Messages API; `extra` last. */
function spawnMuninn(port: number, extra: Record<string, string>): ChildProcess {
  return spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      HOME: home,
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(port),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_DIR: "",
      WORK_MAP_WIKIS: "",
      WIKI_EXTRA: `${WIKI}=${root},${OFF_WIKI}=${offRoot}`,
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
      ...extra,
    },
    stdio: process.env.E2E_DEBUG_SERVER ? "inherit" : "ignore",
    detached: true,
  });
}

test.beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "muninn-e2e-status-ask-"));
  home = path.join(scratch, "home");
  root = path.join(scratch, "wiki");
  await mkdir(path.join(home, ".muninn", "status-sweep"), { recursive: true });
  await mkdir(path.join(root, "plans"), { recursive: true });
  await mkdir(path.join(root, "notes"), { recursive: true });
  await writeFile(path.join(root, REL), PAGE, "utf8");
  await writeFile(path.join(root, OTHER_REL), OTHER, "utf8");
  await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ trackers: [{ id: "jira", projects: ["TEST"] }] }), "utf8");
  await writeFile(path.join(root, ".work-map.json"), mapJson(WIKI, Date.now() - 2 * HOUR, []), "utf8");
  // As on the real wikis: the edit contract sits inside the Edit-only markers, which an Explore turn drops.
  await writeFile(path.join(root, ".wiki-agent.md"), `# Rules\n\nAnswer from the page.\n\n<!-- discuss:edit -->\nPropose at most one edit. ${EDIT_SENTINEL}\n<!-- /discuss:edit -->\n`, "utf8");
  commitAll(root, Date.now() - 3 * HOUR);
  offRoot = path.join(scratch, "wiki-off");
  await mkdir(path.join(offRoot, "plans"), { recursive: true });
  await writeFile(path.join(offRoot, REL), PAGE, "utf8");
  commitAll(offRoot, Date.now() - 3 * HOUR);
  await writeFile(path.join(home, ".muninn", "status-sweep", `${WIKI}.json`), JSON.stringify(sweepResult()), "utf8");

  const bot = path.join(scratch, "bots", BOT);
  await mkdir(bot, { recursive: true });
  await writeFile(path.join(bot, "CLAUDE.md"), "# e2e ask bot\n\nCreated by e2e/wiki-status-ask.spec.ts.\n");
  await writeFile(path.join(bot, "config.json"), JSON.stringify({ connector: "claude-sdk", model: "claude-sonnet-4-5", timeoutMs: 120000 }));
  await mkdir(path.join(scratch, "claude-config"), { recursive: true });
  await mkdir(path.join(scratch, "agent-home"), { recursive: true });
  fakeUrl = await startFake();

  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  await sql`INSERT INTO users (id, username, platform) VALUES ('e2e-ask-user', 'E2E Ask', 'web') ON CONFLICT (id) DO NOTHING`;
  await sql`INSERT INTO bot_default_user (bot_name, user_id) VALUES (${BOT}, 'e2e-ask-user') ON CONFLICT (bot_name) DO UPDATE SET user_id = EXCLUDED.user_id`;
  await sql`UPDATE threads SET closed_at = now() WHERE kind = 'wiki' AND closed_at IS NULL`;

  await assertPortFree(PORT);
  server = spawnMuninn(PORT, {});
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${WIKI}`);
});

/** Whether any process of the group `pid` leads is still there. */
const groupAlive = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Stops a spawned process and waits until its whole process group is gone: SIGTERM to the group, SIGKILL after
 * `graceMs`, and no wait past twice that. The leader's exit is not enough: a muninn exits within about 0.1 s of
 * SIGTERM without waiting for a running agent turn, whose CLI (a child in the same group) writes on after it
 * (measured 0.3 s to 2.5 s more). `groupAlive` is also the check `afterAll` asserts, so a wrong answer from it
 * passes both; a Linux container whose PID 1 reaps no orphans would read a zombie group as alive for the full wait.
 */
async function stopGroup(p: ChildProcess | undefined, graceMs = 5_000): Promise<void> {
  const pid = p?.pid;
  if (!pid) return;
  const signal = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig);
    } catch {
      // the group is gone
    }
  };
  signal("SIGTERM");
  const start = Date.now();
  let killed = false;
  while (groupAlive(pid) && Date.now() - start < 2 * graceMs) {
    if (!killed && Date.now() - start >= graceMs) {
      signal("SIGKILL");
      killed = true;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test.afterAll(async () => {
  // An agent turn's CLI writes its project folder under `scratch` (the claude config) until it exits, and the last
  // test returns while its turn still streams. Removing the folder while that CLI lived failed with ENOTEMPTY on CI,
  // or left the folder behind when the write came after the removal. So every group is gone before the removal.
  await Promise.all([server, roServer, fake].map((p) => stopGroup(p)));
  try {
    expect([server, roServer, fake].filter((p) => p?.pid && groupAlive(p.pid)).length).toBe(0);
  } finally {
    await sql?.end({ timeout: 2 });
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
});

test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
});

const card = (p: Page) => p.locator("#wikiWorkCard");
/** How far the page card box's text runs past its visible width, in px (0 or less: all of it shows). */
const boxOverflow = (p: Page) => p.evaluate(() => {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>("#articleWrap .wiki-sel-card[data-sel-page] [data-sel-followup-input]");
  return el ? el.scrollWidth - el.clientWidth + (el.scrollHeight - el.clientHeight) : Number.POSITIVE_INFINITY;
});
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
  // The row's question is sent as an Edit turn, as «✎» would send it: the reader sees it on Send.
  await expect(pageCard(page).locator("form.wiki-sel-follow")).toHaveAttribute("data-sel-edit-next", "");
  await expect(pageCard(page).locator("[data-sel-followup-send]")).toHaveText("Send as edit");
  // The reader reads the whole question before sending it: none of it is scrolled out of the box.
  expect(await boxOverflow(page)).toBeLessThanOrEqual(0);

  // 3. The POST carries the flag and no facts text.
  const posted = page.waitForRequest((r) => r.url().endsWith("/api/wiki/discuss") && r.method() === "POST");
  await input.press("Enter");
  const body = (await posted).postDataJSON() as Record<string, unknown>;
  expect(body).toMatchObject({ wiki: WIKI, relPath: REL, question: STATUS_ASK_QUESTION, statusRow: true, mode: "edit" });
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
  expect(prompt).toContain(`from huginn's Jira snapshot, whose newest Jira change is from ${daysAgo(1)}T10:00:00 (zone not stored); when the snapshot was read is not stored`);
  expect(prompt).toContain("- Close the plan?: TEST-11 «Ferdig» in Jira, and the plan is in-flight");
  expect(prompt).toContain(`- example/app#21 MERGED ${daysAgo(3)}, in no published release yet — «Ferry change»`);
  expect(prompt).toContain(`- TEST-11 (own) Ferdig, last changed ${daysAgo(2)}`);
  expect(prompt).toContain("Apply refuses any edit in the frontmatter");
  // An Edit turn: the wiki's Edit-only rules (the edit contract) reach the turn's system prompt.
  expect(await modelSystemsWith("## The page's status row")).toEqual(expect.arrayContaining([expect.stringContaining(EDIT_SENTINEL)]));
  expect(prompt).toContain("propose the edit that brings it up to date");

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

test("after Ask, an in-app move to another page sends no flag there; a reload after Ask opens no card", async ({ page }) => {
  test.setTimeout(120_000);
  await sql!`UPDATE threads SET closed_at = now() WHERE kind = 'wiki' AND closed_at IS NULL`;
  // Ask on the plan page: the flag is on for this document.
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}&ask=status`);
  await expect(pageCard(page).locator("[data-sel-followup-input]")).toHaveValue(STATUS_ASK_QUESTION);
  await page.evaluate(() => ((window as unknown as { __askDoc?: number }).__askDoc = 1));
  // The rail moves in-app to another page of the same wiki: the same document, so the same flag state.
  await page.locator(`.wiki-list-item[data-relpath="${OTHER_REL}"]`).first().click();
  await expect(page.locator("#articleWrap .wiki-article")).toContainText("The harbour opens at six.");
  expect(await page.evaluate(() => (window as unknown as { __askDoc?: number }).__askDoc)).toBe(1);
  if (!(await pageCard(page).isVisible())) await page.locator("#wikiDiscussBtn").click();
  const input = pageCard(page).locator("[data-sel-followup-input]");
  await expect(input).toHaveValue("");
  await input.fill("When does it open?");
  const posted = page.waitForRequest((r) => r.url().endsWith("/api/wiki/discuss") && r.method() === "POST");
  await input.press("Enter");
  const body = (await posted).postDataJSON() as Record<string, unknown>;
  expect(body).toMatchObject({ wiki: WIKI, relPath: OTHER_REL });
  expect(body).not.toHaveProperty("statusRow");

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

test("on the asked plan page a passage card's turn carries no flag", async ({ page }) => {
  test.setTimeout(120_000);
  await sql!`UPDATE threads SET closed_at = now() WHERE kind = 'wiki' AND closed_at IS NULL`;
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}&ask=status`);
  await expect(pageCard(page).locator("[data-sel-followup-input]")).toHaveValue(STATUS_ASK_QUESTION);
  // Select a passage and «Ask here» on it: a passage turn, whatever the page card holds.
  await page.evaluate((text) => {
    const article = document.querySelector("#articleWrap .wiki-article")!;
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      const at = n.data.indexOf(text);
      if (at === -1) continue;
      const r = document.createRange();
      r.setStart(n, at);
      r.setEnd(n, at + text.length);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
      (n.parentElement as Element).scrollIntoView({ block: "center" });
      document.getElementById("articleWrap")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
      return;
    }
    throw new Error(`no ${text}`);
  }, "The night route is unchanged.");
  await page.locator(`#wikiSelBar #${SEL_HANDOFF_BTN_ID}`).click();
  const panel = page.locator(`#${DISCUSS_HANDOFF_PANEL_ID}`);
  await expect(panel).toBeVisible();
  await panel.locator("textarea.wiki-handoff-q").fill("Is the night route still right?");
  const posted = page.waitForRequest((r) => r.url().endsWith("/api/wiki/discuss") && r.method() === "POST");
  await panel.locator("[data-handoff=ask-here]").click();
  const body = (await posted).postDataJSON() as Record<string, unknown>;
  expect(body).toMatchObject({ wiki: WIKI, relPath: REL, selection: "The night route is unchanged." });
  expect(body).not.toHaveProperty("statusRow");
});

test("on a phone the whole row question shows in the box, and Send can be pressed", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}&ask=status`);
  const input = pageCard(page).locator("[data-sel-followup-input]");
  await expect(input).toHaveValue(STATUS_ASK_QUESTION);
  for (const width of [390, 414, 430, 600]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await boxOverflow(page), `${width} px`).toBeLessThanOrEqual(0);
    // The question fits by a little where letters are wide, so the text's own room is asked for: all but 113 px of the page.
    expect(await input.evaluate((e) => { const s = getComputedStyle(e); return e.clientWidth - Number.parseFloat(s.paddingLeft) - Number.parseFloat(s.paddingRight); }), `${width} px: room for the text`).toBeGreaterThanOrEqual(width - 113);
    await pageCard(page).locator("[data-sel-followup-send]").click({ trial: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  // The Edit mark belongs to the row's question: a box that no longer starts with it sends Explore.
  await expect(pageCard(page).locator("[data-sel-followup-send]")).toHaveText("Send as edit");
  await input.fill("When does the ferry run?");
  await expect(pageCard(page).locator("[data-sel-followup-send]")).toHaveText("Send");
  await expect(pageCard(page).locator("form.wiki-sel-follow")).not.toHaveAttribute("data-sel-edit-next", "");
});

test("on a wiki whose Discuss is off, Ask's parameter leaves the address and nothing is prefilled", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto(`${BASE}/wiki?wiki=${OFF_WIKI}&relPath=${encodeURIComponent(REL)}&ask=status`);
  await expect(page.locator("#articleWrap .wiki-article")).toContainText("The night route is unchanged.");
  await expect.poll(() => new URL(page.url()).searchParams.get("ask")).toBeNull();
  expect(new URL(page.url()).searchParams.get("relPath")).toBe(REL);
  await expect(pageCard(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator("#articleWrap .wiki-article")).toContainText("The night route is unchanged.");
  await page.waitForTimeout(1000);
  expect(new URL(page.url()).searchParams.get("ask")).toBeNull();
  await expect(pageCard(page)).toHaveCount(0);
});

// Fix round 1 batch 4: a read-only instance refuses writes but still runs Discuss, so Ask is offered there and works.
test.describe("on a read-only instance", () => {
  test.beforeAll(async () => {
    await assertPortFree(RO_PORT);
    roServer = spawnMuninn(RO_PORT, { MUNINN_WIKI_READONLY: "1" });
    await waitForOwnServer(roServer, `${RO_BASE}/api/wiki/pages?wiki=${WIKI}`);
  });

  test("the Status row offers Ask, and Ask opens Discuss with the flag", async ({ page }) => {
    test.setTimeout(150_000);
    await sql!`UPDATE threads SET closed_at = now() WHERE kind = 'wiki' AND closed_at IS NULL`;
    await page.goto(`${RO_BASE}/wiki?wiki=${WIKI}`);
    expect(await page.evaluate(() => (window as unknown as { __WIKI_READONLY__?: unknown }).__WIKI_READONLY__)).toBe(true);
    await card(page).getByRole("tab", { name: "Status" }).click();
    const row = card(page).locator(`[data-st-row="${REL}"]`);
    // The writes are disabled here; Ask is not.
    await expect(row.locator(`[data-st-still="${REL}"]`)).toBeDisabled();
    const ask = row.locator(`[data-st-ask="${REL}"]`);
    await expect(ask).toHaveCount(1);
    await ask.click();
    const input = pageCard(page).locator("[data-sel-followup-input]");
    await expect(input).toHaveValue(STATUS_ASK_QUESTION);
    const posted = page.waitForRequest((r) => r.url().endsWith("/api/wiki/discuss") && r.method() === "POST");
    await input.press("Enter");
    expect((await posted).postDataJSON()).toMatchObject({ wiki: WIKI, relPath: REL, statusRow: true });
    await expect(pageCard(page).locator(".wiki-sel-turn").first().locator(".wiki-discuss-answer")).toContainText("use the row's Set status", { timeout: 90_000 });
  });
});
