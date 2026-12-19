/**
 * `/usage` on a real muninn with the pod's settings: `MUNINN_PROFILE=nais` and
 * `MUNINN_AUTH=entra` against a stub Texas.
 *
 * What a route test cannot show: the page is registered on that profile behind
 * the mounted zone middleware; «show all» opens the rated answer in place, and
 * nothing leads on to the rest of its thread; and the visit lands in
 * `activity_log`, which only `entra` writes. The stub Texas runs here under node.
 *
 * Counts are read as "at least", because other specs leave rows in the same
 * database. Placeholder ids only.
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

/** The two whose rows are seeded; the first one's id and name must reach no page. */
const ASKER = "e2e-usage-asker";
const OTHER = "e2e-usage-other";
const QUESTION = `How does <b>the usage page</b> count? ${randomUUID()}`;

let muninn: ChildProcess | null = null;
let texas: Server | null = null;
let sql: ReturnType<typeof postgres>;
let answerId = "";
let threadId = "";
const threadName = `e2e-usage-${randomUUID()}`;

test.describe.configure({ mode: "serial" });

async function cleanUp(): Promise<void> {
  await sql`DELETE FROM messages WHERE user_id IN (${ASKER}, ${OTHER})`;
  await sql`DELETE FROM threads WHERE user_id IN (${ASKER}, ${OTHER})`;
  await sql`DELETE FROM user_identities WHERE oid IN (${ADMIN}, ${COLLEAGUE})`;
  await sql`DELETE FROM users WHERE id IN ('nav-x555551', 'nav-x555552')`;
}

test.beforeAll(async () => {
  sql = postgres(TEST_DB, { max: 2 });
  await cleanUp();
  const [thread] = await sql`INSERT INTO threads (user_id, bot_name, name) VALUES (${ASKER}, 'testbot', ${threadName}) RETURNING id`;
  threadId = thread!.id as string;
  const add = async (user: string, role: string, content: string, secondsAgo: number) =>
    (await sql`INSERT INTO messages (user_id, username, bot_name, role, content, typed, platform, thread_id, created_at)
      VALUES (${user}, ${`${user}-name`}, 'testbot', ${role}, ${content}, ${role === "user" ? true : null}, 'web', ${user === ASKER ? thread!.id : null}, now() - make_interval(secs => ${secondsAgo})) RETURNING id`)[0]!.id as string;
  await add(ASKER, "user", "An earlier question in the thread", 40);
  await add(ASKER, "assistant", "An earlier answer", 35);
  await add(ASKER, "user", QUESTION, 30);
  answerId = await add(ASKER, "assistant", "It counts **badly**.\n\nMore of the answer.", 25);
  await add(OTHER, "user", "Someone else asks", 20);
  await sql`INSERT INTO message_feedback (message_id, user_id, bot_name, source, value) VALUES (${answerId}, ${ASKER}, 'testbot', 'web', -1)`;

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

test("a colleague is refused on the page and its data; nobody signed in gets 401", async () => {
  for (const p of ["/usage", "/api/usage"]) {
    const refused = await fetch(BASE + p, { headers: as("user-token"), redirect: "manual" });
    expect(`${p} ${refused.status}`).toBe(`${p} 403`);
    expect(await refused.json()).toEqual({ error: "forbidden", reason: "admin-only route" });
    expect((await fetch(BASE + p, { redirect: "manual" })).status).toBe(401);
  }
});

test("an admin sees the numbers and the rated question and answer, no way on to the thread, and the visit is logged", async ({ browser }) => {
  const [{ at: start }] = (await sql`SELECT now() AS at`) as unknown as [{ at: Date }];
  const context = await browser.newContext({ extraHTTPHeaders: as("admin-token"), viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${BASE}/usage`);

  const thisWeek = page.locator("#users tbody tr").first();
  await expect(thisWeek).toContainText("so far");
  expect(Number(await thisWeek.locator(".us-num").innerText())).toBeGreaterThanOrEqual(2);
  expect(Number(await page.locator("#turns tbody tr").first().locator(".us-num").first().innerText())).toBeGreaterThanOrEqual(1);

  const row = page.locator("#thumbs-down tbody tr", { hasText: QUESTION });
  await expect(row).toHaveCount(1);
  await expect(row.locator(".us-q")).toHaveText(QUESTION);
  await expect(row.locator("b")).toHaveCount(0);
  await expect(row.locator("a")).toHaveCount(0);
  await expect(row.locator(".us-cut")).toHaveText("It counts **badly**.");
  await expect(row.locator(".us-full")).toBeHidden();
  await row.locator("summary").click();
  await expect(row.locator(".us-full")).toBeVisible();
  await expect(row.locator(".us-full")).toContainText("More of the answer.");
  await expect(row.locator(".us-cut")).toBeHidden();

  const json = await (await fetch(`${BASE}/api/usage`, { headers: as("admin-token") })).text();
  for (const body of [await page.content(), json]) {
    expect(body).toContain(QUESTION.slice(-36));
    expect([ASKER, OTHER, answerId, threadId, threadName, "An earlier question"].filter((x) => body.includes(x))).toEqual([]);
  }
  expect((await fetch(`${BASE}/usage/thumbs-down/${answerId}`, { headers: as("admin-token") })).status).toBe(404);

  await expect.poll(async () =>
    (await sql`SELECT DISTINCT metadata->>'route' AS route FROM activity_log
      WHERE metadata->>'audit' = 'admin-collection-read' AND metadata->>'reader' = 'nav-x555551' AND created_at >= ${start} ORDER BY 1`).map((r) => r.route),
  ).toEqual(["/api/usage", "/usage"]);
  await context.close();
});
