/**
 * `/usage` on a real muninn with the pod's settings: `MUNINN_PROFILE=nais` and
 * `MUNINN_AUTH=entra` against a stub Texas, which runs in this process.
 *
 * What a route test cannot show: the page is behind the mounted middlewares, an
 * admin gets from a thumbs-down to its answer in a browser, both visits land in
 * `activity_log`, and the page fits a phone. Counts are read as "at least",
 * because other specs leave rows in the same database. Placeholder ids only.
 */
import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("usage-page");
const TEXAS_PORT = e2ePort("usage-page/texas");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const ADMIN = "00000000-5555-2222-3333-aaaaaaaaaaaa";
const COLLEAGUE = "00000000-5555-2222-3333-bbbbbbbbbbbb";
const PEOPLE: Record<string, { oid: string; NAVident: string; name: string }> = {
  "admin-token": { oid: ADMIN, NAVident: "X555551", name: "Test Admin" },
  "user-token": { oid: COLLEAGUE, NAVident: "X555552", name: "Test Colleague" },
};
const as = (token: string) => ({ authorization: `Bearer ${token}` });

/** The two whose rows are seeded; the first one's id must reach no page. */
const ASKER = "e2e-usage-asker";
const OTHER = "e2e-usage-other";
const BOT = "e2e-usage-bot";
const TOOL = "a_long_tool_name_that_has_to_wrap_on_a_phone_because_it_is_wider_than_one (knowledge)";
const CLEAN_TOOL = "e2e_usage_tool_that_always_answers";
const QUESTION = `How does <b>the usage page</b> count? ${randomUUID()}`;
const TRACE = randomUUID();

let muninn: ChildProcess | null = null;
let texas: Server | null = null;
let sql: ReturnType<typeof postgres>;
let conversation = "";

test.describe.configure({ mode: "serial" });

async function cleanUp(): Promise<void> {
  await sql`DELETE FROM messages WHERE user_id IN (${ASKER}, ${OTHER})`;
  await sql`DELETE FROM threads WHERE user_id IN (${ASKER}, ${OTHER})`;
  await sql`DELETE FROM traces WHERE bot_name = ${BOT}`;
  await sql`DELETE FROM activity_log WHERE user_id IN ('nav-x555551', 'nav-x555552')`;
  await sql`DELETE FROM user_identities WHERE oid IN (${ADMIN}, ${COLLEAGUE})`;
  await sql`DELETE FROM users WHERE id IN ('nav-x555551', 'nav-x555552')`;
}

test.beforeAll(async () => {
  sql = postgres(TEST_DB, { max: 2 });
  await cleanUp();
  const [thread] = await sql`INSERT INTO threads (user_id, bot_name, name) VALUES (${ASKER}, ${BOT}, ${`e2e-usage-${randomUUID()}`}) RETURNING id`;
  const add = async (user: string, role: string, content: string, secondsAgo: number, source: string | null = null) =>
    (await sql`INSERT INTO messages (user_id, username, bot_name, role, source, content, platform, thread_id, created_at)
      VALUES (${user}, ${`${user}-name`}, ${BOT}, ${role}, ${source}, ${content}, 'web', ${user === ASKER ? thread!.id : null}, now() - make_interval(secs => ${secondsAgo})) RETURNING id`)[0]!.id as string;
  await add(ASKER, "user", "An earlier question in the thread", 40);
  await add(ASKER, "assistant", "The answer could not be made. Try again.", 35, "failure:busy");
  await add(ASKER, "user", QUESTION, 30);
  const answer = await add(ASKER, "assistant", "It counts **badly**.\n\n## The numbers\n\n- one\n\n  more of it\n- two\n\n### Per week\n\n| Week | Users | What it is |\n|---|---|---|\n| 51 | 12 | everybody who asked something that week |\n\n```\nselect count(*) from a_table_with_a_long_name where something = 'long enough to scroll'\n```\n\nOne paragraph.\n\n> A quote.\n\n1. first\n2. second\n\n---\n\n<Callout title=\"Note\">\nIn a box.\n\n### Inside\n\n- a list in it\n\n1. and another\n\nAnd after it.\n</Callout>\n\nThe last words.", 25);
  await add(OTHER, "user", "Someone else asks", 20);
  await sql`INSERT INTO message_feedback (message_id, user_id, bot_name, source, value) VALUES (${answer}, ${ASKER}, ${BOT}, 'web', -1)`;
  for (const output of ["ok", `{"error":"down"}`, "[]"]) {
    await sql`INSERT INTO traces (trace_id, parent_id, name, bot_name, attributes) VALUES (${TRACE}, ${randomUUID()}, ${TOOL}, ${BOT}, ${sql.json({ toolName: TOOL, output })})`;
  }
  await sql`INSERT INTO traces (trace_id, parent_id, name, bot_name, attributes) VALUES (${TRACE}, ${randomUUID()}, ${CLEAN_TOOL}, ${BOT}, ${sql.json({ toolName: CLEAN_TOOL, output: "ok" })})`;
  conversation = `/usage/conversation/${thread!.id}`;

  texas = await new Promise<Server>((resolve) => {
    const srv = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => {
        const person = PEOPLE[(JSON.parse(raw || "{}") as { token?: string }).token ?? ""];
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(person ? { active: true, exp: Math.floor(Date.now() / 1000) + 3600, ...person } : { active: false }));
      });
    });
    srv.listen(TEXAS_PORT, "127.0.0.1", () => resolve(srv));
  });
  muninn = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      MUNINN_PROFILE: "nais",
      MUNINN_AUTH: "entra",
      NAIS_TOKEN_INTROSPECTION_ENDPOINT: `http://127.0.0.1:${TEXAS_PORT}/introspect`,
      MUNINN_TENANT: "example-tenant",
      MUNINN_ADMIN_IDENTS: ADMIN,
      MUNINN_ALLOWED_ORIGINS: BASE,
    },
    stdio: "ignore",
  });
  const deadline = Date.now() + 40_000;
  while (!(await fetch(`${BASE}/api/live`).then((r) => r.ok, () => false))) {
    if (Date.now() > deadline) throw new Error(`muninn did not start on ${BASE}`);
    await new Promise((r) => setTimeout(r, 300));
  }
});

test.afterAll(async () => {
  muninn?.kill("SIGTERM");
  texas?.close();
  await cleanUp();
  await sql.end();
});

test("a colleague is refused on all three addresses, and nobody signed in gets 401", async () => {
  for (const p of ["/usage", "/api/usage", conversation]) {
    const refused = await fetch(BASE + p, { headers: as("user-token"), redirect: "manual" });
    expect(`${p} ${refused.status}`).toBe(`${p} 403`);
    expect(await refused.json()).toEqual({ error: "forbidden", reason: "admin-only route" });
    expect((await fetch(BASE + p, { redirect: "manual" })).status).toBe(401);
  }
});

test("an admin sees the numbers, follows a thumbs-down to its answer, and both visits are logged", async ({ browser }) => {
  const context = await browser.newContext({ extraHTTPHeaders: as("admin-token"), viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${BASE}/usage`);

  const weeks = page.getByRole("table", { name: "Active users per week" }).locator("tbody tr");
  await expect(weeks.first()).toContainText("so far");
  expect(Number(await weeks.first().locator(".us-num").innerText())).toBeGreaterThanOrEqual(2);
  const today = page.getByRole("table", { name: "Turns per day" }).locator("tbody tr").first().locator(".us-num");
  expect(Number(await today.nth(0).innerText())).toBeGreaterThanOrEqual(3);
  expect(Number(await today.nth(1).innerText())).toBeGreaterThanOrEqual(1);
  const tool = page.getByRole("table", { name: /^Tool calls/ }).getByRole("row", { name: TOOL });
  await expect(tool.locator("td")).toHaveText([BOT, "3", "1", "1", "0"]);
  await expect(page.getByText(CLEAN_TOOL)).toHaveCount(0);
  const help = page.getByText("can have two user ids");
  await expect(help).toBeHidden();
  await page.getByRole("button", { name: "What is this page?" }).click();
  await expect(help).toBeVisible();
  const html = await page.content();
  for (const secret of [ASKER, "the usage page</b>", "&lt;b&gt;the usage page", "It counts"]) expect(html).not.toContain(secret);

  await page.getByRole("link", { name: `Open the conversation with ${BOT}` }).click();
  expect(page.url()).toMatch(new RegExp(`^${BASE}${conversation}\\?answer=[0-9a-f]{32}#answer$`));
  const messages = page.locator(".us-msg");
  await expect(messages).toHaveCount(4);
  await expect(messages.nth(1)).toContainText("The turn failed");
  await expect(messages.nth(2)).toContainText(QUESTION);
  await expect(messages.nth(3)).toHaveId("answer");
  await expect(messages.nth(3).locator(".us-vote")).toBeVisible();
  await expect(messages.nth(3).locator("strong").first()).toHaveText("badly");

  await expect.poll(async () =>
    (await sql`SELECT metadata->>'audit' AS audit, metadata->>'owner' AS owner FROM activity_log
      WHERE metadata->>'route' IN ('/usage', ${conversation}) AND user_id = 'nav-x555551' ORDER BY 1`).map((r) => [r.audit, r.owner]),
  ).toEqual([["admin-collection-read", null], ["admin-passthrough", ASKER]]);
  await context.close();
});

test("a link taken before a sweep still opens on its answer, though an earlier one has the page's own ids in it", async ({ browser }) => {
  const [thread] = await sql`INSERT INTO threads (user_id, bot_name, name, created_at) VALUES (${ASKER}, ${BOT}, ${`e2e-usage-${randomUUID()}`}, now() - interval '3 days') RETURNING id`;
  // 230 messages, every second one an answer; the 206th and the 210th get a thumbs-down.
  await sql`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, created_at)
    SELECT ${ASKER}, ${BOT}, CASE WHEN n % 2 = 1 THEN 'user' ELSE 'assistant' END,
      'Text ' || n || '.' || CASE WHEN n = 200 THEN E'\n\n<Fold id="m206" title="F">\nx\n</Fold>\n\n<Fold id="answer" title="G">\nx\n</Fold>' ELSE '' END,
      'web', ${thread!.id}, now() - interval '2 days' + n * interval '1 minute' FROM generate_series(1, 230) n`;
  await sql`INSERT INTO message_feedback (message_id, user_id, bot_name, source, value)
    SELECT id, ${ASKER}, ${BOT}, 'web', -1 FROM messages WHERE thread_id = ${thread!.id} AND content IN ('Text 206.', 'Text 210.')`;
  const context = await browser.newContext({ extraHTTPHeaders: as("admin-token"), viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${BASE}/usage`);
  const hrefs = await page.locator(`a[href^="/usage/conversation/${thread!.id}"]`).evaluateAll((as) => as.map((a) => a.getAttribute("href")!));
  expect(hrefs).toHaveLength(2);
  await sql`DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE thread_id = ${thread!.id} ORDER BY created_at LIMIT 20)`;

  const seen: string[] = [];
  for (const [i, href] of hrefs.entries()) {
    await page.goto("about:blank");
    await page.goto(BASE + href);
    const target = page.locator(".us-msg:target");
    await expect(target).toHaveCount(1);
    await expect(target).toBeInViewport({ ratio: 1 });
    // At the top, under the page's bar: where the browser put it, not where it happens to be.
    const atTop = (await target.boundingBox())!.y < 200;
    seen.push(`${(await target.locator(".us-md").innerText()).trim()} ${await target.locator(".us-vote").count()} ${atTop}`);
    if (i === 0 && process.env.USAGE_SHOTS) {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto("about:blank");
        await page.goto(BASE + href);
        await page.screenshot({ path: path.join(process.env.USAGE_SHOTS, `swept-target-${width}.png`) });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: path.join(process.env.USAGE_SHOTS, `swept-top-${width}.png`) });
      }
    }
  }
  expect(seen.sort()).toEqual(["Text 206. 1 true", "Text 210. 1 true"]);
  await expect(page.locator("main")).toContainText("Earlier messages, if there were any, are not shown here.");
  await context.close();
});

/** What of the tables on `/usage` cannot be read: a cell outside its box, a heading or a bot's name broken inside a word, a heading's line. */
const tableFaults = () => {
  const faults: string[] = [];
  for (const box of document.querySelectorAll(".us-scroll")) {
    const name = box.closest("section")!.id;
    const edge = box.getBoundingClientRect();
    if (box.scrollWidth > box.clientWidth) faults.push(`${name}: ${box.scrollWidth - box.clientWidth} px wider than its box`);
    for (const cell of box.querySelectorAll("th, td")) {
      const r = cell.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(cell);
      const t = text.getBoundingClientRect();
      if (r.width === 0 || t.left < edge.left || t.right > Math.min(edge.right, r.right) + 0.5) faults.push(`${name}: "${cell.textContent}" is outside its box or its cell`);
    }
    for (const head of box.querySelectorAll("thead th")) {
      const node = head.firstChild!;
      for (const word of node.textContent!.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        if (range.getClientRects().length !== 1) faults.push(`${name}: "${word[0]}" is broken`);
      }
    }
    const row = box.querySelector("thead tr")!;
    const line = [row, row.lastElementChild!].map((el) => getComputedStyle(el)).filter((s) => s.borderBottomStyle === "solid" && !/, 0\)$/.test(s.borderBottomColor)).map((s) => s.borderBottomWidth);
    if (line.join() !== "1px") faults.push(`${name}: the line under its headings is "${line.join()}"`);
  }
  return faults;
};

/** The space in px between two blocks of the answer with no text between them, and the height of a line. */
const blockGaps = () => {
  const answer = document.querySelector(".us-voted .us-md")!;
  const gaps = [];
  const headingAfterText = [];
  const height = parseFloat(getComputedStyle(answer).lineHeight);
  for (const root of [answer, answer.querySelector(".callout-body")!]) {
    for (const block of root.children) {
      const before = block.previousElementSibling;
      const text = block.previousSibling;
      if (/^H\d/.test(block.tagName) && text instanceof Text) {
        const range = document.createRange();
        range.selectNode(text);
        // From the bottom of the text's line, which is higher than its letters.
        const written = range.getBoundingClientRect();
        headingAfterText.push(Math.abs(block.getBoundingClientRect().top - written.bottom - (height - written.height) / 2 - 14) < 1.5);
      }
      if (!before) continue;
      const between = document.createRange();
      between.setStartAfter(before);
      between.setEndBefore(block);
      if (!between.toString().trim()) gaps.push([before.tagName, block.tagName, Math.round(block.getBoundingClientRect().top - before.getBoundingClientRect().bottom)]);
    }
  }
  const last = document.createRange();
  last.selectNode(answer.lastChild!);
  const box = answer.querySelector(".callout")!.getBoundingClientRect().bottom;
  return {
    gaps,
    headingAfterText,
    underHead: Math.round(answer.getBoundingClientRect().top - answer.previousElementSibling!.getBoundingClientRect().bottom),
    itemParagraph: getComputedStyle(answer.querySelector("li > p")!).marginTop,
    linesAfterBox: Math.round(([...last.getClientRects()].at(-1)!.top - box) / height),
    line: Math.round(height),
  };
};

test("both pages fit a phone, in light and dark", async ({ browser }) => {
  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [390, 768, 1280]) {
      const context = await browser.newContext({ extraHTTPHeaders: as("admin-token"), viewport: { width, height: 900 }, colorScheme });
      const page = await context.newPage();
      for (const [name, url] of [["usage", "/usage"], ["conversation", conversation]] as const) {
        await page.goto(BASE + url);
        await expect(page.locator("main.us")).toBeVisible();
        const wide = await page.evaluate(() => document.querySelector("main")!.scrollWidth - document.querySelector("main")!.clientWidth);
        expect(`${name} ${width} ${colorScheme}: ${wide}`).toBe(`${name} ${width} ${colorScheme}: 0`);
        const doc = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(`${name} ${width} ${colorScheme} page: ${doc}`).toBe(`${name} ${width} ${colorScheme} page: 0`);
        if (name === "usage") {
          expect.soft(await page.evaluate(tableFaults), `${width} ${colorScheme}`).toEqual([]);
          await expect(page.getByRole("table", { name: /^Tool calls/ }).getByRole("row", { name: TOOL }).getByRole("cell")).toHaveText([BOT, "3", "1", "1", "0"]);
          // On a phone the tool's name has the line to itself.
          if (width === 390) expect((await page.getByRole("rowheader", { name: TOOL }).boundingBox())!.width).toBeGreaterThan(300);
        } else {
          // One empty line between two blocks; a heading has its own space.
          const { line, ...space } = await page.evaluate(blockGaps);
          expect.soft(space, `${width} ${colorScheme}`).toEqual({ underHead: 6, itemParagraph: "4.9px", linesAfterBox: 1, gaps: [["H3", "UL", 2], ["UL", "H4", 14], ["H4", "TABLE", 2], ["TABLE", "PRE", line], ["BLOCKQUOTE", "OL", line], ["OL", "HR", line], ["HR", "DIV", line], ["H4", "UL", 2], ["UL", "OL", line]], headingAfterText: [true, true] });
        }
        if (process.env.USAGE_SHOTS) await page.screenshot({ path: path.join(process.env.USAGE_SHOTS, `${name}-${width}-${colorScheme}.png`), fullPage: true });
      }
      if (process.env.USAGE_SHOTS) {
        await page.goto(`${BASE}/usage`);
        await page.getByRole("button", { name: "What is this page?" }).click();
        await page.screenshot({ path: path.join(process.env.USAGE_SHOTS, `help-${width}-${colorScheme}.png`) });
      }
      await context.close();
    }
  }
});
