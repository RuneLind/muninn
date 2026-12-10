/**
 * The reader's STALE tab (plan muninn-wiki-drift-check, PR 2a), end to end.
 *
 * What no unit test can prove, and this spec exists for:
 *
 *   1. **The tab and its count render in the real reader** from the real
 *      `GET /api/wiki/stale` answer, and only a CONFIRMED status line shows
 *      (D11): the fixture page carries two hits, one with a confirmation row
 *      in the test database and one without.
 *   2. **Check streams through the real route, router and client bundle**:
 *      the click POSTs `/api/wiki/stale/check`, the server makes ONE Haiku
 *      call through the wiki's own bot (`haikuBackend: anthropic`), the fake
 *      Messages API answers it, the verdict lands in the tab as it streams and
 *      a verdict row lands in the database.
 *   3. **Still true writes a reader row that survives a reload**, and the count
 *      drops with it.
 *   4. **The tab is hidden on a read-only instance (D25)**: a second muninn
 *      with `MUNINN_WIKI_READONLY=1` on the same wiki.
 *   5. **A Check belongs to its page (A9)**: leaving the page aborts the
 *      stream, and coming back does not let the old stream paint. So do the
 *      other ways off a page: an Ask answer, an issue graph (a tracker added
 *      to the listing by a route), a page that fails to load.
 *   6. **Check paints while it streams (A15)**: on `hub3.md` one verdict is on
 *      screen while another call is still held open, so a Check that wrote
 *      everything at its end fails here. A failed call shows on its row and
 *      is not counted (A12); an open Draft fix stays open across the repaints.
 *   7. **The call limit is said (A12)**: `hub4.md` has 11 pages to check.
 *   8. **A read-only ROOT keeps the tab (A15)**: `e2estalero`, a clone of the
 *      wiki registered in `WIKI_READONLY_ROOTS` on the main server, shows the
 *      tab and its count, and neither Check nor a verdict button sends a request.
 *
 * **What is stubbed and why.** The model only: the throwaway bot's Haiku router
 * goes to the Anthropic backend, and `ANTHROPIC_BASE_URL` points it at a
 * `node:http` fake on its own port. The confirm loop is not run (its first run
 * waits a minute after boot); its one output, a `status-line` verdict row, is
 * inserted under the key D22 defines — sha256 over `status-line/v3`, the
 * page, the line's text, its status words, the target, its `plan_status` and
 * its own title, joined by NUL — so this spec also pins that key formula from
 * outside the server.
 *
 * Ports from `e2e/ports.ts`; `e2eEnv()` blanks the platform tokens and the
 * instance-profile flags; the bot lives under a temp `MUNINN_BOTS_DIR`. A CLI
 * the server spawns gets a temp `CLAUDE_CONFIG_DIR` and `MUNINN_AGENT_CWD`:
 * without them its transcripts land in the developer's real
 * `~/.claude/projects`, where claude-usage bills the fake's `claude-haiku-e2e`.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("wiki-stale-tab");
const RO_PORT = e2ePort("wiki-stale-tab/readonly");
const FAKE_PORT = e2ePort("wiki-stale-tab/fake");
const BASE = `http://127.0.0.1:${PORT}`;
const RO_BASE = `http://127.0.0.1:${RO_PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2estale";
const RO_WIKI = "e2estalero";
const BOT = "e2estalebot";
const DAY = 86_400_000;

const CONFIRMED_LINE = "- [[p]] is in-flight, two PRs open";
const UNCONFIRMED_LINE = "- [[p]] is a draft of the lock design";
const UNSURE_ANSWER = '{"verdict":"unsure","reason":"E2E: cannot tell"}';
const MODEL_ANSWER = '{"verdict":"stale","reason":"E2E: the pin moved on","edit":{"old":"landed on 23.05","new":"landed on 18.06","home":""}}';

/** The ways off a page other than opening another page (test 6b). */
const LEAVE_ROUTES = ["ask", "graph", "fail"] as const;
/** How a page left behind answers late (R2B4 1a): an error payload, a rejected
 *  fetch, a page after all, and an explainer's error payload, rejected fetch
 *  and page after all (each one of `loadExplainer`'s two `viewIsLive(view)` guards). */
const LATE_KINDS = ["error", "abort", "load", "explainer", "explainer-abort", "explainer-load"] as const;
/** Every way to change what the article pane shows, but a failed load (R2B4 1b). */
const VIEW_ROUTES = ["ask", "graph", "start", "explainer", "page"] as const;
const EXPLAINER = "docs/expl.html";

/** The part of a `GET /api/wiki/stale` answer a route rewrites. */
type StaleReportJson = { buckets?: { linking: { relPath: string; verdict?: Record<string, unknown> }[] } | null };

const page = (title: string, body: string, extra = "") => `---\ntitle: ${title}\n${extra}---\n\n${body}\n`;

let root = "";
let roRoot = "";
let botsRoot = "";
let claudeHome = "";
let server: ChildProcess | undefined;
let roServer: ChildProcess | undefined;
let fake: Server | undefined;
let sql: ReturnType<typeof postgres> | null = null;
let modelCalls = 0;
/** Model calls on `notes/two.md` wait for this (test 5). */
let heldCalls = 0;
let releaseHeld: () => void = () => {};
let held = new Promise<void>((r) => (releaseHeld = r));
/** Model calls on `notes/slow.md` wait for this (test 6). */
let slowCalls = 0;
let releaseSlow: () => void = () => {};
let slow = new Promise<void>((r) => (releaseSlow = r));
/** Model calls on `notes/hold-*.md` wait for this (test 6b). */
let holdCalls = 0;
let releaseHold: () => void = () => {};
let hold = new Promise<void>((r) => (releaseHold = r));
/** The model call on `notes/gate-u.md` waits for this (fix round 2 batch 2). */
let releaseGateU: () => void = () => {};
const gateU = new Promise<void>((r) => (releaseGateU = r));
/** Who sent each model request: the SDK (`Anthropic/JS …`) or the Claude CLI. */
const modelAgents: string[] = [];

function git(args: string[], atMs?: number): void {
  const date = atMs === undefined ? undefined : new Date(atMs).toISOString();
  execFileSync("git", ["-C", root, ...args], {
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "e2e",
      GIT_AUTHOR_EMAIL: "e2e@example.invalid",
      GIT_COMMITTER_NAME: "e2e",
      GIT_COMMITTER_EMAIL: "e2e@example.invalid",
      ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
    },
  });
}

async function write(rel: string, body: string): Promise<void> {
  await mkdir(path.join(root, path.dirname(rel)), { recursive: true });
  await writeFile(path.join(root, rel), body, "utf8");
}

/** D22's status-line key, spelled out independently of the server. */
const statusLineKey = (pageRel: string, text: string, said: string[], target: string, now: string, t: { title: string }) =>
  createHash("sha256")
    .update(["status-line/v3", pageRel, text, said.join(","), target, now, t.title].join("\0"))
    .digest("hex");

function boot(port: number, extra: Record<string, string>): ChildProcess {
  return spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(port),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      MUNINN_BOTS_DIR: botsRoot,
      CLAUDE_CONFIG_DIR: path.join(claudeHome, "config"),
      MUNINN_AGENT_CWD: path.join(claudeHome, "agent-cwd"),
      WIKI_EXTRA: `${WIKI}=${root}=${WIKI}=${BOT},${RO_WIKI}=${roRoot}=${RO_WIKI}=${BOT}`,
      ANTHROPIC_API_KEY: "e2e-dummy-key",
      CLAUDE_CODE_OAUTH_TOKEN: "",
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${FAKE_PORT}`,
      HAIKU_BACKEND: "",
      ...extra,
    },
    stdio: "ignore",
  });
}

async function waitUp(base: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${base}/api/live`)).ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error(`muninn did not start at ${base}`);
    await new Promise((r) => setTimeout(r, 400));
  }
}

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-stale-"));
  botsRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-stale-bots-"));
  claudeHome = await mkdtemp(path.join(tmpdir(), "muninn-e2e-stale-claude-"));
  await mkdir(path.join(botsRoot, BOT), { recursive: true });
  await writeFile(path.join(botsRoot, BOT, "CLAUDE.md"), "# e2e stale bot\n");
  await writeFile(path.join(botsRoot, BOT, "config.json"), JSON.stringify({ connector: "claude-cli", haikuBackend: "anthropic" }));

  const now = Date.now();
  git(["init", "-q", "-b", "main"]);
  await write("plans/p.md", page("P", "The plan.", "plan_status: shipped\n"));
  await write("notes/old.md", page("Old", "The pin in [[hub]] landed on 23.05."));
  await write("hub.md", page("Hub", "First."));
  await write("notes/two.md", page("Two", "The pin in [[hub2]] landed on 23.05."));
  await write("hub2.md", page("Hub two", "First."));
  await write("hub3.md", page("Hub three", "First."));
  for (const n of ["fast", "slow", "bad"]) await write(`notes/${n}.md`, page(n, "The pin in [[hub3]] landed on 23.05."));
  await write("hub4.md", page("Hub four", "First."));
  for (let i = 1; i <= 11; i++) await write(`many/m${i}.md`, page(`M${i}`, "The pin in [[hub4]] landed on 23.05."));
  for (const n of LEAVE_ROUTES) {
    await write(`hub-${n}.md`, page(`Hub ${n}`, "First."));
    await write(`notes/hold-${n}.md`, page(`Hold ${n}`, `The pin in [[hub-${n}]] landed on 23.05.`));
  }
  // R2B4: each test gets pages of its own, so no verdict another test cached changes it.
  const hubs: [string, string, string[]][] = [
    ...LATE_KINDS.map((k): [string, string, string[]] => [`hub-late-${k}`, `The late-${k} hub moved.`, [`notes/hold-late-${k}`]]),
    ["hub-view", "The view hub moved.", ["notes/view-link"]],
    ["hub-other", "The other hub moved.", ["notes/other-link"]],
    ["hub-fold-a", "The fold-a hub moved.", ["notes/fold-a"]],
    ["hub-fold-b", "The fold-b hub moved.", ["notes/fold-b"]],
    ["hub-bad", "The bad hub moved.", ["notes/fast-bad", "notes/bad-row"]],
    ["hub-cap", "The cap hub moved.", Array.from({ length: 11 }, (_, i) => `cap/c${i + 1}`)],
    ["hub-notice", "The notice hub moved.", ["notes/notice-a", "notes/notice-b"]],
    ["hub-pin", "The pin hub moved.", ["notes/pin-link"]],
    ["hub-race", "The race hub moved.", ["notes/race-a", "notes/race-b"]],
    ["hub-recon", "The recon hub moved.", ["notes/recon-a", "notes/recon-b"]],
    ["hub-same", "The same hub moved.", ["notes/same-link"]],
    ["hub-unsure", "The unsure hub moved.", ["notes/unsure-a", "notes/gate-u"]],
  ];
  for (const [hub, , links] of hubs) {
    await write(`${hub}.md`, page(hub, "First."));
    for (const l of links) await write(`${l}.md`, page(l, `The pin in [[${hub}]] landed on 23.05.`));
  }
  for (const k of LATE_KINDS) await write(`late-${k}.md`, page(`Late ${k}`, "Never shown."));
  await write("docs/late-expl.html", "<!doctype html><title>Late expl</title><h1>Late expl</h1>");
  await write(EXPLAINER, "<!doctype html><title>Expl</title><h1>Expl</h1>");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "seed"], now - 30 * DAY);
  // One commit per hub: a commit touching 10 or more files is a sweep, and a sweep dates no page.
  for (const [hub, moved] of hubs) {
    await write(`${hub}.md`, page(hub, moved));
    git(["add", "-A"]);
    git(["commit", "-q", "-m", `${hub}: moves`], now - DAY);
  }
  await write("hub.md", page("Hub", `${CONFIRMED_LINE}\n${UNCONFIRMED_LINE}\n\nThe pin moved.`));
  await write("hub2.md", page("Hub two", "Second hub. See [[p|the plan page]]."));
  await write("hub3.md", page("Hub three", "The third hub moved."));
  await write("hub4.md", page("Hub four", "The fourth hub moved."));
  for (const n of LEAVE_ROUTES) await write(`hub-${n}.md`, page(`Hub ${n}`, `The ${n} hub moved.`));
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "hub: the pin moves"], now - DAY);
  // The read-only root: the same history, so the same changed page and hits.
  roRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-stale-ro-"));
  execFileSync("git", ["clone", "-q", root, roRoot], { stdio: "ignore" });

  fake = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      if (req.method === "POST" && (req.url ?? "").startsWith("/v1/messages")) {
        modelCalls++;
        modelAgents.push(String(req.headers["user-agent"] ?? ""));
        if (body.includes("notes/two.md")) {
          heldCalls++;
          await Promise.race([held, new Promise((r) => setTimeout(r, 15_000))]);
        }
        if (body.includes("notes/hold-")) {
          holdCalls++;
          await Promise.race([hold, new Promise((r) => setTimeout(r, 15_000))]);
        }
        if (body.includes("notes/slow.md")) {
          slowCalls++;
          await Promise.race([slow, new Promise((r) => setTimeout(r, 20_000))]);
        }
        if (body.includes("notes/gate-u")) await Promise.race([gateU, new Promise((r) => setTimeout(r, 15_000))]);
        // `notes/bad*.md` gets an answer with no verdict: a failed call (A12).
        const text = body.includes("notes/bad") ? "I cannot tell." : body.includes("notes/unsure-a") ? UNSURE_ANSWER : MODEL_ANSWER;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          id: "msg_e2e", type: "message", role: "assistant", model: "claude-haiku-e2e",
          content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 10 },
        }));
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => fake!.listen(FAKE_PORT, "127.0.0.1", r));

  sql = postgres(TEST_DB, { max: 2 });
  await sql`DELETE FROM wiki_stale_verdicts WHERE wiki IN (${WIKI}, ${RO_WIKI})`;
  // A HAIKU_BACKEND override row beats the bot's `haikuBackend` and the env.
  // `bun run test` on this database leaves one (`cli`), and the Claude CLI then
  // sends this fake 4 requests per Check call (A18).
  await sql`DELETE FROM role_overrides WHERE role = 'HAIKU_BACKEND'`;
  await sql`
    INSERT INTO wiki_stale_verdicts (wiki, kind, page, key_hash, verdict, reason, checked_by)
    VALUES (${WIKI}, 'status-line', 'hub.md', ${statusLineKey("hub.md", CONFIRMED_LINE, ["in-flight"], "plans/p.md", "shipped", { title: "P" })}, 'stale', 'E2E: the plan shipped', 'model:e2e'),
           (${RO_WIKI}, 'status-line', 'hub.md', ${statusLineKey("hub.md", CONFIRMED_LINE, ["in-flight"], "plans/p.md", "shipped", { title: "P" })}, 'stale', 'E2E: the plan shipped', 'model:e2e')
  `;

  server = boot(PORT, { WIKI_READONLY_ROOTS: roRoot });
  roServer = boot(RO_PORT, { MUNINN_WIKI_READONLY: "1" });
  await Promise.all([waitUp(BASE), waitUp(RO_BASE)]);
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  roServer?.kill("SIGTERM");
  fake?.close();
  try {
    if (sql) await sql`DELETE FROM wiki_stale_verdicts WHERE wiki IN (${WIKI}, ${RO_WIKI})`;
  } finally {
    await sql?.end();
  }
  await rm(root, { recursive: true, force: true });
  if (roRoot) await rm(roRoot, { recursive: true, force: true });
  await rm(botsRoot, { recursive: true, force: true });
  if (claudeHome) await rm(claudeHome, { recursive: true, force: true });
});

async function openHub(p: Page, base = BASE, wiki = WIKI): Promise<void> {
  await p.goto(`${base}/wiki?wiki=${wiki}&relPath=${encodeURIComponent("hub.md")}`);
  await expect(p.locator(".wiki-article")).toContainText("The pin moved.");
}

async function openPage(p: Page, rel: string, text: string): Promise<void> {
  await p.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(rel)}`);
  await expect(p.locator(".wiki-article")).toContainText(text);
  await p.locator('.wiki-conn-tab[data-conntab="stale"]').click();
}

test("Check streams one model verdict into the tab and writes its row", async ({ page: p }) => {
  modelCalls = 0;
  modelAgents.length = 0;
  await openHub(p);
  await p.locator('.wiki-conn-tab[data-conntab="stale"]').click();
  await p.locator("#wikiStaleCheckBtn").click();
  const item = p.locator('[data-stale-linking="notes/old.md"]');
  await expect(item.locator(".wiki-stale-verdict")).toContainText("Out of date", { timeout: 20_000 });
  await expect(item).toContainText("E2E: the pin moved on");
  await item.locator(".wiki-stale-fix summary").click();
  await expect(item.locator(".wiki-stale-fix")).toContainText("landed on 18.06");
  // One SDK request: a Claude CLI call reaches this fake too, as several requests.
  expect(modelAgents.map((a) => a.split("/")[0])).toEqual(["Anthropic"]);
  expect(modelCalls).toBe(1);
  const rows = await sql!`SELECT kind, page, verdict, checked_by FROM wiki_stale_verdicts WHERE wiki = ${WIKI} AND kind = 'passage'`;
  expect(rows.map((r) => ({ ...r }))).toEqual([{ kind: "passage", page: "notes/old.md", verdict: "stale", checked_by: `model:${BOT}` }]);
  // Check has no page left to read, so the tab offers no Check (fix round 2
  // batch 2): a second Check would only replay the cached verdict, no call.
  await expect(p.locator("#staleBody [data-stale-rec]")).toHaveAttribute("data-stale-rec", "fix");
  await expect(p.locator("#wikiStaleCheckBtn")).toHaveCount(0);
  const again = await p.request.post(`${BASE}/api/wiki/stale/check`, {
    headers: { "content-type": "application/json", origin: BASE, accept: "text/event-stream" },
    data: { wiki: WIKI, page: "hub.md" },
  });
  expect(await again.text()).toContain('"cached":true');
  expect(modelCalls).toBe(1);
});

test("Check's live line counts a streamed `unsure` apart; after the run the reader is asked, and no Check is offered", async ({ page: p }) => {
  await openPage(p, "hub-unsure.md", "The unsure hub moved.");
  await p.locator("#wikiStaleCheckBtn").click();
  // One page answered `unsure`, the other is held: the controller's line, while Check runs.
  await expect(p.locator("#wikiStaleProgress")).toHaveText("0 of 2 checked · 1 unsure", { timeout: 20_000 });
  releaseGateU();
  const rec = p.locator("#staleBody [data-stale-rec]");
  await expect(rec).toHaveAttribute("data-stale-rec", "fix", { timeout: 20_000 });
  await expect(rec).toContainText("Check read 1 and could not tell: read it against the change above and mark it Still true or Not a status.");
  await expect(p.locator("#wikiStaleCheckBtn")).toHaveCount(0);
  await expect(p.locator("#staleBody .wiki-stale-meter")).toContainText("0 agree · 1 out of date · 1 unchecked");
});

test("Still true writes a reader row that survives a reload, and the count drops", async ({ page: p }) => {
  await openHub(p);
  await p.locator('.wiki-conn-tab[data-conntab="stale"]').click();
  await p.locator('[data-stale-hit] [data-stale-verdict="true"]').click();
  await expect(p.locator("#wikiStaleCount")).toHaveText("1");
  await p.reload();
  await expect(p.locator("#wikiStaleCount")).toHaveText("1");
  await p.locator('.wiki-conn-tab[data-conntab="stale"]').click();
  // The line is no stale status line any more (slice R: it still shows in «What changed», as a diff line).
  await expect(p.locator("#staleBody .wiki-stale-head")).toBeVisible();
  await expect(p.locator("#staleBody [data-stale-hit]")).toHaveCount(0);
  const rows = await sql!`SELECT verdict, checked_by FROM wiki_stale_verdicts WHERE wiki = ${WIKI} AND kind = 'status-line'`;
  expect(rows.map((r) => ({ ...r }))).toEqual([{ verdict: "true", checked_by: "reader" }]);
});

test("a read-only instance hides the tab (D25)", async ({ page: p }) => {
  const staleGets: string[] = [];
  p.on("request", (r) => {
    if (r.url().includes("/api/wiki/stale")) staleGets.push(r.url());
  });
  await openHub(p, RO_BASE);
  await expect(p.locator('.wiki-conn-tab[data-conntab="conn"]')).toBeVisible();
  await expect(p.locator('.wiki-conn-tab[data-conntab="stale"]')).toBeHidden();
  await expect(p.locator("#staleBody")).toBeHidden();
  // Both halves hold on their own (A15): the client never asks for the report
  // (the CSS hide alone would leave it fetched), and a click that reaches the
  // tab anyway leaves the rail on Connections, marked as the active tab (A12).
  await p.locator('.wiki-conn-tab[data-conntab="conn"]').click();
  await p.evaluate(() => (document.querySelector('.wiki-conn-tab[data-conntab="stale"]') as HTMLElement).click());
  await expect(p.locator('.wiki-conn-tab[data-conntab="conn"]')).toHaveClass(/\bactive\b/);
  await expect(p.locator('.wiki-conn-tab[data-conntab="stale"]')).not.toHaveClass(/\bactive\b/);
  await expect(p.locator("#connBody")).toBeVisible();
  expect(await p.locator("#staleBody").evaluate((el) => (el as HTMLElement).style.display)).toBe("none");
  expect(staleGets).toEqual([]);
  // The routes refuse there too.
  const res = await p.request.post(`${RO_BASE}/api/wiki/stale/verdict`, {
    headers: { "content-type": "application/json", origin: RO_BASE },
    data: { wiki: WIKI, page: "hub.md", kind: "status-line", line: 5, verdict: "true" },
  });
  expect(res.status()).toBe(403);
});

test("a read-only root keeps the tab, and Check and the verdict buttons send nothing (A15)", async ({ page: p }) => {
  const posts: string[] = [];
  p.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/api/wiki/stale/")) posts.push(r.url());
  });
  await openHub(p, BASE, RO_WIKI);
  const tab = p.locator('.wiki-conn-tab[data-conntab="stale"]');
  await expect(tab).toBeVisible();
  await expect(p.locator("#wikiStaleCount")).toHaveText("2");
  await tab.click();
  await expect(p.locator("#staleBody")).toContainText(CONFIRMED_LINE);
  await p.locator("#wikiStaleCheckBtn").click();
  await p.locator('[data-stale-hit] [data-stale-verdict="true"]').click();
  await p.locator('[data-stale-linking="notes/old.md"] [data-stale-verdict="not-status"]').click();
  await p.waitForTimeout(500);
  expect(posts).toEqual([]);
  await expect(p.locator("#wikiStaleCheckBtn")).toHaveText("Check 1 page");
  // The routes refuse there too.
  const res = await p.request.post(`${BASE}/api/wiki/stale/check`, {
    headers: { "content-type": "application/json", origin: BASE },
    data: { wiki: RO_WIKI, page: "hub.md" },
  });
  expect(res.status()).toBe(403);
  const rows = await sql!`SELECT kind FROM wiki_stale_verdicts WHERE wiki = ${RO_WIKI} AND checked_by <> 'model:e2e'`;
  expect(rows.length).toBe(0);
});

/** Open `rel` the way Back/Forward does: a popstate, no click. */
async function nav(p: Page, rel: string | null): Promise<void> {
  await p.evaluate(([r, wiki]) => {
    history.pushState(r ? { relPath: r } : {}, "", `${location.pathname}?wiki=${wiki}` + (r ? `&relPath=${encodeURIComponent(r)}` : ""));
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, [rel, WIKI] as const);
}

/** Hold `/api/wiki/page` for `rel` until `release()`, then answer it as `kind` ("load": the real page). */
async function holdPageThenFail(p: Page, rel: string, kind: "error" | "abort" | "load"): Promise<{ release: () => void; asked: Promise<void> }> {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  let markAsked: () => void = () => {};
  const asked = new Promise<void>((r) => (markAsked = r));
  await p.route(
    (u) => u.pathname === "/api/wiki/page" && u.searchParams.get("relPath") === rel,
    async (r) => {
      markAsked();
      await gate;
      if (kind === "abort") await r.abort();
      else if (kind === "load") await r.continue();
      else await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ error: "E2E late gone" }) });
    },
  );
  return { release, asked };
}
