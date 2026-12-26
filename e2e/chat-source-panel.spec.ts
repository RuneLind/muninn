/**
 * The panel behind a number in an answer: the page's own sentence, and the page
 * itself beside the answer. Every mark of every answer is pressed, and the card
 * and the marked place in the frame are compared with that claim's own place,
 * read from the database.
 *
 * Only a browser shows it: a frame and what it writes to the browser's memory,
 * scrolling, focus, a window that is dragged narrower, and copying.
 *
 * Boots its own muninn with an invented parcel service's wiki, a bot that reads
 * it through a real tool server, and a model service of the test's own.
 *
 * ENV PREREQUISITE: `bun run db:setup:test`. Ports come from `e2e/ports.ts`.
 */
import { test, expect, type APIResponse, type FrameLocator, type Page, type Route, type WebSocketRoute } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import type { CheckedClaim } from "../src/answer-sources/check.ts";
import type { ShownClaim, ShownMark } from "../src/answer-sources/shown.ts";
import { plainText } from "../src/format/claims.ts";
import { startSourceModel, type SourceModel } from "../src/test/fake-source-model.ts";
import { LIBRARY, LIBRARY_TOOL, writeLibrary } from "../src/test/library-wiki.ts";
import { PARCEL_ANSWERS, PARCEL_PAGES, writeParcels } from "../src/test/parcel-wiki.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("chat-source-panel");
const BASE = `http://127.0.0.1:${PORT}`;
const NAIS_PORT = e2ePort("chat-source-panel/nais");
const NAIS_BASE = `http://127.0.0.1:${NAIS_PORT}`;
const BOT = "e2epanel";
const USER = "e2e-panel";

const servers: ChildProcess[] = [];
let model: SourceModel | undefined;
let root = "";
let wiki = "";
let sql: ReturnType<typeof postgres> | undefined;

async function clean(): Promise<void> {
  await sql!`DELETE FROM messages WHERE user_id = ${USER}`;
  await sql!`DELETE FROM threads WHERE user_id = ${USER}`;
  await sql!`DELETE FROM users WHERE id = ${USER}`;
  await sql!`DELETE FROM wiki_answers WHERE wiki = ${LIBRARY}`;
}

/** The answers with all their claims, asked once: every test but two only reads them. */
let answered = "";
interface Answer { id: string; question: string; claims: CheckedClaim[] }
let answers: Answer[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  root = mkdtempSync(path.join(tmpdir(), "muninn-e2e-panel-"));
  const lib = writeLibrary(root, BOT);
  wiki = lib.wiki;
  writeParcels(wiki);
  await assertPortFree(e2ePort("chat-source-panel/fake"));
  model = await startSourceModel(e2ePort("chat-source-panel/fake"));
  model.rules = PARCEL_ANSWERS;
  writeFileSync(path.join(lib.botDir, "config.json"), JSON.stringify({ connector: "openai-compat", model: "m", baseUrl: model.baseUrl, answerSources: { tools: [LIBRARY_TOOL] } }));

  sql = postgres(TEST_DB, { max: 2 });
  await clean();
  await sql`INSERT INTO users (id, username, display_name, platform) VALUES (${USER}, 'e2e-panel', 'E2E Panel', 'web')`;

  const boot = async (port: number, extra: Record<string, string>) => {
    await assertPortFree(port);
    const server = spawn("bun", ["run", "src/index.ts"], {
      cwd: path.resolve(import.meta.dirname, ".."),
      env: {
        ...process.env,
        ...e2eEnv(),
        DATABASE_URL: TEST_DB,
        DASHBOARD_PORT: String(port),
        DASHBOARD_HOST: "127.0.0.1",
        SCHEDULER_ENABLED: "false",
        MUNINN_BOTS_DIR: lib.bots,
        WIKI_EXTRA: `${LIBRARY}=${wiki}`,
        WIKI_READONLY_ROOTS: wiki,
        WIKI_MODEL_ROOTS: wiki,
        ...extra,
      },
      stdio: "ignore",
    });
    servers.push(server);
    await waitForOwnServer(server, `http://127.0.0.1:${port}/api/live`);
  };
  await Promise.all([
    boot(PORT, { WIKI_ANSWER_WIKIS: LIBRARY, WIKI_ANSWER_OWNER: "Desk Owner" }),
    boot(NAIS_PORT, {
      MUNINN_PROFILE: "nais",
      MUNINN_AUTH: "local",
      MUNINN_LOCAL_TOKEN: "e2e-panel-secret-not-real",
      MUNINN_LOCAL_USER: USER,
      MUNINN_LOCAL_ROLE: "user",
      MUNINN_ADMIN_IDENTS: "X100099",
      MUNINN_ALLOWED_ORIGINS: NAIS_BASE,
    }),
  ]);

  answered = await newThread("answered");
  const page = await browser.newPage();
  await open(page, answered);
  for (const [i, { question }] of PARCEL_ANSWERS.entries()) {
    await ask(page, question);
    // The first turn starts the tool server.
    await expect(page.locator('.msg-source-note[data-state="done"]')).toHaveCount(i + 1, { timeout: 20_000 });
  }
  await page.close();
  const rows = await sql<{ id: string; question: string; claims: CheckedClaim[] }[]>`
    SELECT c.message_id AS id, q.content AS question, c.claims FROM answer_source_checks c
    JOIN messages q ON q.id = c.question_id JOIN messages a ON a.id = c.message_id
    WHERE a.thread_id = ${answered} ORDER BY a.created_at`;
  answers = rows.map((r) => ({ ...r }));
});

test.afterAll(async () => {
  for (const server of servers) server.kill("SIGTERM");
  model?.stop();
  try {
    if (sql) await clean();
  } finally {
    await sql?.end();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

const newThread = async (name: string) =>
  (await sql!<{ id: string }[]>`INSERT INTO threads (user_id, bot_name, name) VALUES (${USER}, ${BOT}, ${name}) RETURNING id`)[0]!.id;
async function open(page: Page, threadId: string, base = BASE): Promise<void> {
  // «Skip extractions» is ticked: the memory readings would call the developer's own Haiku.
  await page.addInitScript(() => { if (window === top) localStorage.setItem("muninn-skip-extractions", "1"); });
  await page.goto(`${base}/chat?bot=${BOT}&user=${USER}&thread=${threadId}`);
  await expect(page.locator("#chatInput")).toBeEnabled();
}
async function openAnswered(page: Page, base?: string): Promise<void> {
  await open(page, answered, base);
  await expect(page.locator('.msg-source-note[data-state="done"]')).toHaveCount(PARCEL_ANSWERS.length);
}
async function ask(page: Page, question: string): Promise<void> {
  await page.locator("#chatInput").fill(question);
  await page.locator("#chatInput").press("Enter");
}

/** The reader prints a `<br>` as its letters. */
const letters = (t: string) => t.replace(/<br>|[\s·|…]/g, "");
const bubble = (page: Page, id: string) => page.locator(`.msg-bot[data-msg-id="${id}"]`);
const mark = (page: Page, a: Answer, index: number) => bubble(page, a.id).locator(".src-slot").nth(index).locator("button");
const lit = (page: Page) => page.locator("#inspectorSources .src-card.is-on");
const inFrame = (page: Page): FrameLocator => page.frameLocator(".src-over iframe");
const marks = (page: Page) => inFrame(page).locator("mark.src-place");
const PANEL = /\/wiki\?.*panel=1/;
/** Presses a number, and then the button on its card. */
async function showPage(page: Page, a: Answer, index: number): Promise<void> {
  await mark(page, a, index).click();
  await lit(page).getByRole("button", { name: /Show the place/ }).click();
}
const goTo = (page: Page, thread: string) => page.locator(".thread-item").getByText(thread, { exact: true }).click();
const numbered = (c: CheckedClaim) => c.mark === "full" || c.mark === "half" || c.mark === "red";

/** The place that is marked in the frame: its text, its heading, and whether it is on the screen. */
async function markedPlace(page: Page) {
  await expect(marks(page).first()).toBeInViewport();
  return marks(page).evaluateAll((found) => {
    const wrap = document.getElementById("articleWrap")!;
    const heads = [...document.querySelectorAll(".wiki-article :is(h1, h2, h3, h4, h5, h6)")].filter((h) => h.compareDocumentPosition(found[0]!) & 4);
    const box = wrap.getBoundingClientRect();
    return {
      text: found.map((m) => m.textContent).join(""),
      under: heads.at(-1)?.textContent?.trim() ?? "",
      chapter: heads.findLast((h) => h.tagName < (heads.at(-1)?.tagName ?? ""))?.textContent?.trim() ?? "",
      seen: found.every((m) => { const r = m.getBoundingClientRect(); return r.height > 0 && r.top >= box.top && r.bottom <= box.bottom; }),
    };
  });
}

test("every number, card by card and place by place, is that claim's own sentence", async ({ page }) => {
  test.setTimeout(180_000);
  await openAnswered(page);
  let pressed = 0;
  let places = 0;
  const stood: string[][] = [];
  for (const a of answers) {
    for (const [i, c] of a.claims.entries()) {
      if (c.mark === "opens") {
        await expect(mark(page, a, i)).toHaveCount(0);
        continue;
      }
      await mark(page, a, i).click();
      pressed++;
      if (!numbered(c)) {
        await expect(page.locator(`.src-without li.is-on`)).toHaveText(c.text);
        continue;
      }
      const p = c.place!;
      const card = lit(page);
      await expect(card).toHaveCount(1);
      await expect(card).toBeFocused();
      await expect(card.locator(".src-where b")).toHaveText(p.title);
      if (p.heading && p.heading !== p.title) await expect(card.locator(".src-where small")).toHaveText(p.heading);
      const quoted = (await card.locator("mark").allTextContents()).join("");
      expect(letters(quoted)).toBe(letters(p.row ? p.row.cells.map((t) => plainText(t)).join("") : p.around.sentence));
      expect(letters(plainText(p.sentence))).toContain(letters(quoted).slice(0, 30));
      if (p.row) await expect(card.locator("dt")).toHaveText(p.row.columns);
      else expect(letters(await card.locator(".src-quote").innerText())).toContain(letters(p.around.before + p.around.sentence + p.around.after));

      await card.getByRole("button", { name: "Show the place on the page" }).click();
      const place = await markedPlace(page);
      expect([a.question, i, letters(place.text)]).toEqual([a.question, i, letters(quoted)]);
      // The title's own part comes first of the sections with its name.
      expect(place.under).toBe(p.heading === p.title && !p.nth ? "" : p.heading);
      if (/borrow a (?:van|bike)/.test(a.question)) stood.push([p.of ? `${p.nth! + 1} of ${p.of}` : "alone", place.chapter, place.under]);
      expect(place.seen).toBe(true);
      await expect(page.locator(".src-over iframe")).toHaveAttribute("src", `/wiki?wiki=${LIBRARY}&relPath=${encodeURIComponent(p.relPath)}&panel=1`);
      places++;
      await page.getByRole("button", { name: "All sources" }).click();
    }
  }
  // The same sentence, row or line in two chapters: each is a source of its own.
  const vans = answers.find((a) => /borrow a van/.test(a.question))!;
  expect(stood).toEqual([
    ["1 of 2", "Small vans", "Rules"], ["2 of 2", "Large vans", "Rules"], ["1 of 2", "Small vans", "Rules"], ["2 of 2", "Large vans", "Rules"], ["alone", "Small vans", "Rules"], ["1 of 2", "", ""], ["2 of 2", "", "Vans"],
    ["3 of 3", "", "Old bikes"], ["alone", "", "Lights"], ["2 of 3", "", "Blue bikes"],
  ]);
  await expect(bubble(page, vans.id).locator(".src-slot button")).toHaveCount(7);
  expect(await bubble(page, vans.id).locator(".src-slot button").evaluateAll((all) => new Set(all.map((b) => b.getAttribute("aria-label"))).size)).toBe(7);
  expect(answers.length).toBeGreaterThanOrEqual(7);
  expect(answers.flatMap((a) => a.claims).length).toBeGreaterThanOrEqual(30);
  console.log(`${pressed} marks pressed in ${answers.length} answers, ${places} places compared on their pages`);
});

test("a word a card calls missing is not on it, and one that was thrown away is", async ({ page }) => {
  await openAnswered(page);
  let missing = 0;
  let thrown = 0;
  for (const [k, a] of answers.entries()) {
    await mark(page, a, a.claims.findIndex(numbered)).click();
    for (const [i, c] of a.claims.entries()) {
      const named = PARCEL_ANSWERS[k]!.claims!.find((r) => c.text.includes(r.claim))!.not ?? [];
      if (!named.length) continue;
      await mark(page, a, i).click();
      const says = await lit(page).evaluate((n) => {
        const copy = n.cloneNode(true) as HTMLElement;
        copy.querySelectorAll(".src-lacks, .src-says, .src-open").forEach((x) => x.remove());
        return copy.textContent!;
      });
      // Without the claim, which stands there too when the card has several.
      const box = await lit(page).locator(".src-lacks").evaluateAll((all) => all.map((n) => n.firstChild!.textContent).join(" "));
      for (const word of named) {
        if (c.place!.missing.includes(word)) {
          missing++;
          expect(says).not.toContain(word);
          expect(box).toContain(`“${word}”`);
        } else {
          thrown++;
          expect(says).toContain(word);
          expect(box).not.toContain(word);
        }
      }
    }
  }
  // «children» stands 300 characters from its sentence, «pensioners» 500; the table's «10» does not say «10 %».
  expect([missing, thrown]).toEqual([4, 1]);
});

test("the page beside the answer changes nothing in the browser's memory, and is a page only", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnswered(page);
  const memory = () => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  const before = await memory();
  const steps = await page.evaluate(() => history.length);
  const all = answers.flatMap((a) => a.claims.flatMap((c, i) => (numbered(c) ? [[a, i] as const] : []))).slice(0, 12);
  for (const [n, [a, i]] of all.entries()) {
    await mark(page, a, i).click();
    if (n === 0) await lit(page).getByRole("button", { name: /Show the place/ }).click();
    await markedPlace(page);
  }
  const f = inFrame(page);
  for (const gone of ["body > header", "#wikiRailPane", ".wiki-conn-pane", ".wiki-bc-trail"]) await expect(f.locator(gone)).toBeHidden();
  // The reader's own keys: a page list, a side pane, a theme.
  await f.locator("#articleWrap").click({ position: { x: 5, y: 5 } });
  for (const key of ["t", "f", "[", "]", "/"]) await page.keyboard.press(key);
  await expect(f.locator("#wikiRailPane")).toBeHidden();
  await page.waitForTimeout(500);
  expect(await memory()).toBe(before);
  expect(await page.evaluate(() => history.length)).toBe(steps);
});

test("a link on the page opens a new tab, and one inside the page scrolls", async ({ page, context }) => {
  await context.route("https://map.example.invalid/**", (r) => r.fulfill({ body: "map" }));
  await openAnswered(page);
  const a = answers[1]!;
  await mark(page, a, 4).click();
  await lit(page).getByRole("button", { name: /Show the place/ }).click();
  await markedPlace(page);
  const f = inFrame(page);
  for (const [name, url] of [["price list", /relPath=concepts%2FPrices\.md$/], ["map", /map\.example/]] as const) {
    const [tab] = await Promise.all([context.waitForEvent("page"), f.getByRole("link", { name }).first().click()]);
    expect(tab.url()).toMatch(url);
    await tab.close();
  }
  await page.setViewportSize({ width: 1440, height: 420 });
  await f.getByRole("link", { name: "the days in town" }).click();
  await expect(f.getByRole("heading", { name: "In town" })).toBeInViewport();
  await expect(marks(page)).toHaveCount(1);
  expect(await page.evaluate(() => [location.pathname, scrollY, document.querySelector(".sim-layout")!.scrollTop])).toEqual(["/chat", 0, 0]);
});

// ── The frame never leaves its page, and in it a page is only read ──

const OUT = "https://map.example.invalid/x";
const OUT_PAGE = `<button onclick="top.location = 'https://map.example.invalid/top'">Log in</button>`;
const frameUrl = async (page: Page) => (await (await page.locator(".src-over iframe").elementHandle())!.contentFrame())!.url();
const rescan = (page: Page) => page.request.get(`${BASE}/api/wiki/pages?wiki=${LIBRARY}&refresh=1`);
/** The page of the answer «What may I send?» with more text at its end, opened at the first number. */
async function openRules(page: Page, more = "", head = ""): Promise<Answer> {
  await page.context().route("https://map.example.invalid/**", (r) => r.fulfill({ body: OUT_PAGE, contentType: "text/html" }));
  await openAnswered(page);
  writeFileSync(path.join(wiki, "concepts/Rules.mdx"), head + PARCEL_PAGES["concepts/Rules.mdx"]! + more);
  if (head) await rescan(page);
  await showPage(page, answers[3]!, 0);
  await markedPlace(page);
  return answers[3]!;
}
/** With an issue tracker the reader has its graph, and marks issue keys. */
async function withTracker(page: Page, run: () => Promise<void>): Promise<void> {
  const file = path.join(wiki, ".wiki-reader.json");
  const next = path.join(wiki, "concepts/Sending.md");
  writeFileSync(next, "---\ntype: plan\nseries: Sending\nseries_order: 2\nissue: PARCEL-1\n---\n# Sending\n\nThe next page.\n");
  writeFileSync(file, JSON.stringify({ trackers: [{ id: "jira", projects: ["PARCEL"], hosts: ["issues.example.invalid"], frontmatterKeys: ["issue"] }] }));
  try {
    await run();
  } finally {
    unlinkSync(file);
    unlinkSync(next);
    await rescan(page);
  }
}
/** A plan in a series, with a status, an issue, a source and tags. */
const EVERYTHING_HEAD = `---
type: plan
plan_status: in-flight
status_date: 2026-02-04
created: 2026-01-03
updated: 2026-02-04
url: https://map.example.invalid/source
tags: [parcels, desks]
series: Sending
series_order: 1
issue: PARCEL-1
jira: [PARCEL-1]
prs: [example/desk#4]
sessions: [11111111-2222-3333-4444-555555555555]
---
`;
const EVERYTHING = `
## Everything

See PARCEL-1, O1, [the towns](#towns) and the [[concepts/Prices|price list]].

<Historic>

An older text.

</Historic>

<CodeTabs>

<Tab label="Desk">

\`\`\`text
one
\`\`\`

</Tab>

<Tab label="Hall">

\`\`\`text
two
\`\`\`

</Tab>

</CodeTabs>

<Chart kind="bars" value="Parcels" caption="Parcels a day">

| Desk | Parcels |
|---|---|
| Red | 40 |
| Blue | 20 |

</Chart>

<Question id="O1" choices="A|B">

**Which door?**

| What | Before | A | B |
|---|---|---|---|
| The door | red | red | blue |

- **A — Keep it:** why
- **B — Change it:** why

</Question>

<DecisionLog>

- **D1** — Keep the door. (2026-02-04)

  The paint is new.

</DecisionLog>

<NextMoves>

<Lane who="you" label="You">

- Paint the door.

</Lane>

</NextMoves>
`;
/** A new one is put here, or into the list of what is hidden in wiki-panel-mode.ts. */
const CONTROLS = [
  "a",
  "a.dl-id",
  "a.wiki-link",
  "a.wiki-ref",
  "button.code-tabs-tab",
  "button.diagram-expand",
  "button.dl-more",
  "button.fence-copy",
  "button.qt-pick",
  "button.vc-btn",
  "summary",
  "summary.nm-head",
];
/** HTML that a page of the wiki does not write itself, but a component or a drawing may. */
const putIn = (page: Page, html: string) => inFrame(page).locator(".wiki-article").evaluate((n, h) => n.insertAdjacentHTML("afterbegin", `<div id="probe">${h}</div>`), html);

/** Two questions of a page that can be answered. */
const CARDS = `
## Questions

<Question id="O1" choices="A|B">

**Which door?**

| What | Before | A | B |
|---|---|---|---|
| The door | red | red | blue |

- **A — Keep it:** why
- **B — Change it:** why

</Question>

<Question id="O2">

**What do you think?**

</Question>

<DecisionLog>

- **O1** — Which door?
- **O2** — What do you think?

</DecisionLog>
`;

test.describe("in the frame", () => {
  test.afterEach(() => writeFileSync(path.join(wiki, "concepts/Rules.mdx"), PARCEL_PAGES["concepts/Rules.mdx"]!));

  const box = '<rect width="90" height="30"></rect>';
  const press = (page: Page, sel: string, how?: Parameters<ReturnType<Page["locator"]>["click"]>[0]) => inFrame(page).locator(`#probe ${sel}`).click(how);
  for (const [what, html, act, url] of [
    ["an SVG link with href", `<svg width="90" height="30"><a href="${OUT}">${box}</a></svg>`, (p) => press(p, "rect"), OUT],
    ["an SVG link with xlink:href", `<svg width="90" height="30"><a xlink:href="${OUT}">${box}</a></svg>`, (p) => press(p, "rect"), OUT],
    ["a middle click on it", `<svg width="90" height="30"><a xlink:href="${OUT}">${box}</a></svg>`, (p) => press(p, "rect", { button: "middle" }), OUT],
    ["Ctrl or Cmd with a click", `<svg width="90" height="30"><a xlink:href="${OUT}">${box}</a></svg>`, (p) => press(p, "rect", { modifiers: ["ControlOrMeta"] }), OUT],
    ["Enter on it", `<svg width="90" height="30"><a xlink:href="${OUT}" tabindex="0">${box}</a></svg>`, async (p) => { await inFrame(p).locator("#probe a").focus(); await p.keyboard.press("Enter"); }, OUT],
    ["an area of a picture", `<img usemap="#m" width="90" height="30" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><map name="m"><area shape="rect" coords="0,0,90,30" href="${OUT}"></map>`, (p) => press(p, "img", { force: true }), OUT],
    ["a link that asks for the whole tab", `<a href="${OUT}" target="_top">out</a>`, (p) => press(p, "a"), OUT],
    ["a form that sends", `<form action="${OUT}"><input name="q" value="a b"><button>Go</button></form>`, (p) => press(p, "button"), `${OUT}?q=a+b`],
    ["a button with an address of its own", `<form action="/wiki"><button formaction="${OUT}" name="b" value="1">Go</button></form>`, (p) => press(p, "button"), `${OUT}?b=1`],
  ] satisfies [string, string, (page: Page) => Promise<void>, string][]) {
    test(`${what} opens a new tab, and the page stays`, async ({ page, context }) => {
      await openRules(page);
      const was = await frameUrl(page);
      await putIn(page, html);
      const [tab] = await Promise.all([context.waitForEvent("page", { timeout: 4_000 }).catch(() => null), act(page)]);
      expect([await frameUrl(page), tab?.url()]).toEqual([was, url]);
      expect(await tab!.evaluate(() => window.opener === null)).toBe(true);
      expect(new URL(page.url()).pathname).toBe("/chat");
    });
  }

  test("a link in a drawing opens a new tab, and one to a heading scrolls", async ({ page, context }) => {
    await openRules(page, `\n## Map\n\n\`\`\`mermaid\nflowchart LR\n  P[Letters] --> Q[Upwards]\n  click P "${OUT}"\n  click Q "#towns"\n\`\`\`\n`);
    const was = await frameUrl(page);
    const steps = await page.evaluate(() => history.length);
    const node = (name: string) => inFrame(page).locator("svg .node", { hasText: name }).first();
    const [tab] = await Promise.all([context.waitForEvent("page", { timeout: 4_000 }).catch(() => null), node("Letters").click()]);
    expect([await frameUrl(page), tab?.url()]).toEqual([was, OUT]);
    await node("Upwards").click();
    await expect(inFrame(page).getByRole("heading", { name: "Towns" })).toBeInViewport();
    expect([await frameUrl(page), context.pages().length]).toEqual([`${was}#towns`, 2]);
    expect(await page.evaluate(() => history.length)).toBe(steps);
  });

  test("an address of another kind is not opened, and a form sends nothing", async ({ page, context }) => {
    await openRules(page);
    const was = await frameUrl(page);
    const sent: string[] = [];
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    context.on("request", (r) => { if (r.method() !== "GET") sent.push(r.url()); });
    await putIn(page, `<a id="js" href="javascript:void(top.ran = 1)">a</a> <a id="ftp" href="ftp://map.example.invalid/x">b</a> <a id="mail" href="mailto:desk@example.invalid">c</a> <a id="broken" href="https://[">d</a>
      <form method="post" action="${OUT}"><button>Go</button></form>`);
    await inFrame(page).locator("body").evaluate(() => { const w = window as unknown as { asked: unknown[] }; w.asked = []; window.open = (...a) => { w.asked.push(a); return null; }; });
    for (const sel of ["#js", "#ftp", "#mail", "#broken", "button"]) await press(page, sel);
    await page.waitForTimeout(500);
    expect(await inFrame(page).locator("body").evaluate(() => (window as unknown as { asked: unknown[] }).asked)).toEqual([["mailto:desk@example.invalid", "_blank", "noopener"]]);
    expect([await frameUrl(page), context.pages().length, sent.length]).toEqual([was, 1, 0]);
    expect(await page.evaluate(() => "ran" in window)).toBe(false);
    expect(errors).toEqual([]);
  });

  test("another site that got into the frame cannot take the tab, and the next number loads the page again", async ({ page }) => {
    const a = await openRules(page);
    await inFrame(page).locator("body").evaluate((_, to) => location.replace(to), OUT);
    await inFrame(page).getByRole("button", { name: "Log in" }).click();
    await page.waitForTimeout(1_000);
    expect(new URL(page.url()).pathname).toBe("/chat");
    await mark(page, a, 4).click();
    expect((await markedPlace(page)).text).toBe("Town 4849 days");
    await expect(page.locator(".src-over-line")).toBeEmpty();
  });

  test("none of the reader's own keys work, and all of the browser's do", async ({ page }) => {
    await openRules(page);
    const f = inFrame(page);
    await f.locator(".wiki-article").click({ position: { x: 3, y: 3 } });
    const look = () => f.locator("html").evaluate((n) => [n.className, document.body.className, document.querySelector(".wiki-layout")!.className, document.body.childElementCount, document.querySelectorAll('[role="dialog"], [aria-modal="true"]').length, location.href, !!document.fullscreenElement].join("|"));
    const was = await look();
    for (const key of ["ControlOrMeta+k", "Control+k", "Meta+k", "Shift+M", "?", "/", "h", "g", "m", "v", "t", "f", "]"]) {
      await page.keyboard.press(key);
      expect([key, await look()]).toEqual([key, was]);
    }
    // Each key with each modifier: nobody in the page takes it from the browser.
    const taken = await f.locator(".wiki-article p").first().evaluate((n) => {
      const names = [...Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)), "æ", "F3", "F5", "F10", "ContextMenu", "PageDown", "PageUp", "End", "Home", "ArrowDown", "ArrowUp", " "];
      const out: string[] = [];
      for (const key of names) for (const mod of ["", "ctrlKey", "metaKey", "altKey", "shiftKey"]) {
        if (!n.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...(mod ? { [mod]: true } : {}) }))) out.push(`${mod} ${key}`);
      }
      return out;
    });
    expect(taken).toEqual([]);
    expect(await look()).toBe(was);
  });

  test("the keys that move, press and close reach a control of the page, and none of them with Ctrl, Cmd or Alt", async ({ page }) => {
    await openRules(page);
    await putIn(page, "<button>one</button>");
    const got = await inFrame(page).locator("#probe button").evaluate((n) => {
      const keys = ["Escape", "Tab", "Enter", " ", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"];
      const came: string[] = [];
      n.addEventListener("keydown", (e) => { came.push((e as KeyboardEvent).key); e.stopPropagation(); });
      for (const mod of ["", "ctrlKey", "metaKey", "altKey"]) for (const key of keys) n.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...(mod ? { [mod]: true } : {}) }));
      return came.join() === keys.join() ? "each key once" : came;
    });
    expect(got).toBe("each key once");
  });

  test("a key, the wheel or a press just after the page came: it is not scrolled back to the sentence", async ({ page }) => {
    const a = await openRules(page);
    for (const by of ["PageDown", "Meta", "Control", "wheel", "pointerdown", "touchstart"]) {
      await mark(page, a, 4).click();
      expect((await markedPlace(page)).text).toBe("Town 4849 days");
      const [before, after] = await inFrame(page).locator("#articleWrap").evaluate(async (n, what) => {
        const was = n.scrollTop;
        n.dispatchEvent(/^[A-Z]/.test(what) ? new KeyboardEvent("keydown", { key: what, bubbles: true }) : new Event(what, { bubbles: true }));
        n.scrollTop = 0;
        await new Promise((r) => setTimeout(r, 400));
        return [was, n.scrollTop];
      }, by);
      expect([by, before > 300, after]).toEqual([by, true, 0]);
    }
  });

  test("a key on marked text is the browser's too", async ({ page }) => {
    await openRules(page);
    const f = inFrame(page);
    await marks(page).first().click({ clickCount: 3 });
    await page.waitForTimeout(200);
    const taken = await f.locator("body").evaluate((n) => ["Enter", "ArrowDown", "ArrowUp", "Home", "End"].filter((key) => !n.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))));
    expect(taken).toEqual([]);
    await expect(f.locator(".wiki-sel-card")).toHaveCount(0);
  });

  for (const [what, to] of [
    ["another page, by the reader's own step", { relPath: "concepts/Prices.md", panel: "1" }],
    ["the same page without panel=1", { relPath: "concepts/Rules.mdx" }],
    ["the reader's front page", {}],
  ] satisfies [string, Record<string, string>][]) {
    test(`the frame moved to ${what}: the next number loads its own page, and nothing is said of a change`, async ({ page }) => {
      const a = await openRules(page);
      const own = await frameUrl(page);
      const lines = await page.locator(".src-over-line").evaluateHandle((n) => {
        const all: string[] = [];
        new MutationObserver(() => all.push(n.textContent!)).observe(n, { childList: true, characterData: true, subtree: true });
        return all;
      });
      // As the reader does it: a step in the history, and the page drawn anew.
      await inFrame(page).locator("body").evaluate((_, q) => {
        history.pushState({}, "", `/wiki?${new URLSearchParams({ wiki: new URLSearchParams(location.search).get("wiki")!, ...q })}`);
        dispatchEvent(new PopStateEvent("popstate", { state: {} }));
      }, to as Record<string, string>);
      await page.waitForTimeout(700);
      await mark(page, a, 2).click();
      expect((await markedPlace(page)).text).toBe("Glass needs a box of wood.");
      expect(await frameUrl(page)).toBe(own);
      expect((await lines.jsonValue()).filter((l) => /changed/.test(l))).toEqual([]);
      await expect(page.locator(".src-over-line")).toBeEmpty();
    });
  }

  test("a question card is only read, and says where it is answered", async ({ page, context }) => {
    const sent: string[] = [];
    page.on("request", (r) => { if (r.method() !== "GET" && r.frame() !== page.mainFrame()) sent.push(r.url()); });
    const a = await openRules(page, CARDS);
    const f = inFrame(page);
    const cards = f.locator("section.question");
    await expect(cards).toHaveCount(2);
    const how = cards.getByText("Open the page in a new tab to answer.");
    await expect(how).toHaveCount(2);
    // Not the browser's own blue, which cannot be read on the dark theme.
    await expect(how.first()).not.toHaveCSS("color", "rgb(0, 0, 238)");
    // The answers have come, which is when a card draws its form.
    const usable = async () => {
      await expect(f.locator("section.question[data-answer-state]")).toHaveCount(2);
      // Not the button that shows the picture as a table.
      return cards.locator("input, textarea, select, form, button:not(.vc-btn):visible").evaluateAll((all) => all.filter((b) => b.getAttribute("aria-disabled") !== "true").map((b) => b.className));
    };
    expect(await usable()).toEqual([]);
    await f.locator("section.question .qt-answer").first().click();
    await expect(f.locator(".qt-chosen")).toHaveCount(0);

    const [tab] = await Promise.all([context.waitForEvent("page", { timeout: 4_000 }), how.last().click()]);
    expect(new URL(tab.url()).searchParams.get("panel")).toBeNull();
    await expect(tab.locator('section.question[data-question-id="O2"]')).toBeInViewport();
    await expect(tab.locator("section.question").getByText("Open the page in a new tab to answer.")).toHaveCount(0);
    // An answer given there stands on the card here, and nobody can change it here.
    await tab.locator('section.question[data-question-id="O2"] textarea').fill("Larger doors.");
    await tab.locator('section.question[data-question-id="O2"] .q-save').click();
    await expect(tab.locator("button.q-edit")).toBeVisible();
    await page.getByRole("button", { name: "All sources" }).click();
    await showPage(page, a, 0);
    await expect(cards.last()).toContainText("Larger doors.");
    expect(await usable()).toEqual([]);
    expect(sent).toEqual([]);
  });

  test("the line about an old copy stands above the page, and the page's date with it", async ({ page }) => {
    const slot = inFrame(page).locator("#wikiMirrorStatus");
    // Nothing is wrong with the copy: no line, and no room for one.
    await openRules(page, "", "---\ncreated: 2026-01-03\n---\n");
    await expect(slot).toBeHidden();
    const bare = await inFrame(page).locator("#articleWrap").evaluate((n) => n.getBoundingClientRect().top);
    const dates = inFrame(page).locator("#wikiBreadcrumb");
    // Its own text only: the row's tools are not there.
    expect((await dates.innerText()).trim()).toBe("created 3 Jan · updated today");
    await expect(dates).toBeInViewport();
    await page.getByRole("button", { name: "All sources" }).click();

    await page.route(/\/api\/wiki\/pages\?/, async (r) => {
      const res = await r.fetch();
      await r.fulfill({ response: res, json: { ...(await res.json()), mirror: { health: "failing", lastSuccessAt: Date.now() - 3 * 3_600_000, consecutiveFailures: 4, failedObjects: 0 } } });
    });
    await lit(page).getByRole("button", { name: /Show the place/ }).click();
    await markedPlace(page);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(slot).toBeInViewport({ ratio: 0.98 });
      await expect(slot).toHaveText(/Copy may be out of date: the bucket does not answer; last complete update 3 h ago\./);
      await expect(dates).toHaveText(/today/);
      await expect(dates).toBeInViewport({ ratio: 0.98 });
      const at = await inFrame(page).locator("#articleWrap").evaluate((n) => ({ box: n.getBoundingClientRect().toJSON() as DOMRect, line: document.getElementById("wikiMirrorStatus")!.getBoundingClientRect().bottom, high: innerHeight, wide: [document.documentElement.scrollWidth, innerWidth] }));
      // The line takes its own room: the page begins under it and still ends at the frame's foot.
      expect(at.box.top).toBeGreaterThan(at.line);
      expect(at.box.top).toBeGreaterThan(bare);
      expect(Math.abs(at.box.bottom - at.high)).toBeLessThan(2);
      expect(at.wide[0]).toBe(at.wide[1]);
      await expect(inFrame(page).locator("#wikiSearch, #wikiList, .wiki-bc-trail, #wikiMoreBtn, #wikiShareBtn").filter({ visible: true })).toHaveCount(0);
    }
  });

  test("a retired page says so above its text, with what it is about, and on a narrow window with one date", async ({ page }) => {
    const file = path.join(wiki, ".wiki-reader.json");
    // Only a page of this kind says what it is about, and the wiki has to know the kind.
    writeFileSync(file, JSON.stringify({ typeMap: { blogs: "blog" } }));
    try {
      await openRules(page, "", "---\ntype: blog\nplan_status: in-flight\ndescription: What a parcel may hold.\nsignal: none\nsignal-reason: the rules have moved\ncreated: 2026-01-03\n---\n");
      const f = inFrame(page);
      await expect(f.locator(".wiki-cull-banner")).toContainText("the rules have moved");
      // As the reader puts it there when a merge came after the page's state.
      await f.locator(".wiki-sl-flags").evaluate((n) => n.insertAdjacentHTML("beforeend", '<span data-status-date="late">older than a merge</span>'));
      const above = f.locator(".wiki-cull-banner, .wiki-subtitle, .wiki-sl-flags, .wiki-bc-date, .wiki-bc-date-one").filter({ visible: true });
      for (const [width, date] of [[1440, "created 3 Jan · updated today"], [320, "updated today"]] as const) {
        await page.setViewportSize({ width, height: 800 });
        await expect(above).toHaveText([date, /the rules have moved/, "What a parcel may hold.", "older than a merge"]);
      }
    } finally {
      unlinkSync(file);
      writeFileSync(path.join(wiki, "concepts/Rules.mdx"), PARCEL_PAGES["concepts/Rules.mdx"]!);
      await rescan(page);
    }
  });

  test("what the list of all pages says of a page stands above it when the list has come late", async ({ page }) => {
    const file = path.join(wiki, ".wiki-reader.json");
    writeFileSync(file, JSON.stringify({ typeMap: { blogs: "blog" } }));
    let hold = false;
    let held: Route | undefined;
    /** The copy is old, and the wiki counts the sessions that worked on a page: this one had one. */
    const listed = async (r: Route) => {
      const res = await r.fetch();
      const json = await res.json() as { pages: { relPath: string }[] };
      const pages = json.pages.map((p) => (p.relPath === "concepts/Rules.mdx" ? { ...p, workedMs: Date.now() - 3 * 86_400_000 } : p));
      await r.fulfill({ response: res, json: { ...json, pages, workedCoverage: { matched: 1, total: pages.length, asOfMs: Date.now() }, mirror: { health: "failing", lastSuccessAt: Date.now() - 3 * 3_600_000, consecutiveFailures: 4, failedObjects: 0 } } });
    };
    try {
      await page.route(/\/api\/wiki\/pages\?/, async (r) => {
        if (hold) return void (held = r);
        await listed(r);
      });
      await openRules(page, "", "---\ntype: blog\nplan_status: in-flight\ndescription: What a parcel may hold.\nsignal: none\nsignal-reason: the rules have moved\ncreated: 2026-01-03\n---\n");
      const above = () => inFrame(page).locator("body").evaluate(() => [...document.querySelectorAll<HTMLElement>("#wikiMirrorStatus, #wikiBreadcrumb, .wiki-article-head, .wiki-cull-banner")].filter((n) => n.checkVisibility()).map((n) => n.innerText.trim()));
      const whole = await above();
      expect(whole.join()).toMatch(/Copy may be out of date.*ledger read today.*Retired/s);
      await page.getByRole("button", { name: "All sources" }).click();
      hold = true;
      await lit(page).getByRole("button", { name: /Show the place/ }).click();
      await markedPlace(page);
      hold = false;
      expect(await above()).not.toEqual(whole);
      await listed(held!);
      await expect.poll(above).toEqual(whole);
      await markedPlace(page);
    } finally {
      unlinkSync(file);
      writeFileSync(path.join(wiki, "concepts/Rules.mdx"), PARCEL_PAGES["concepts/Rules.mdx"]!);
      await rescan(page);
    }
  });

  test("a right click and a selection are the browser's own", async ({ page }) => {
    await openRules(page);
    const f = inFrame(page);
    const text = marks(page).first();
    const look = () => f.locator("body").evaluate((b) => [b.childElementCount, [...b.querySelectorAll("[id^=wikiSel], .wiki-sel-card")].filter((n) => n.checkVisibility()).length]);
    const was = await look();
    await f.locator("body").evaluate(() => {
      const w = window as unknown as { held: string[] };
      w.held = [];
      for (const type of ["pointerdown", "mousedown", "mouseup", "click", "dblclick", "contextmenu", "selectstart", "copy", "touchstart", "touchend"]) window.addEventListener(type, (e) => { if (e.defaultPrevented) w.held.push(type); });
    });
    await text.click({ clickCount: 3 });
    await text.click({ button: "right" });
    // The gestures that open the menu by key, and a long press.
    for (const [key, shift] of [["ContextMenu", false], ["F10", true]] as const) {
      expect(await text.evaluate((n, [k, s]) => n.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey: s, bubbles: true, cancelable: true })), [key, shift] as const)).toBe(true);
    }
    await text.evaluate((n) => n.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true })));
    await text.evaluate((n) => getSelection()!.selectAllChildren(n));
    await page.waitForTimeout(600);
    expect(await f.locator("body").evaluate(() => [(window as unknown as { held: string[] }).held, getSelection()!.toString()])).toEqual([[], "A parcel weighs at most 20 kilos."]);
    expect(await look()).toEqual(was);
  });

  test("the frame shows the page and nothing else: every control that can be seen, by name", async ({ page }) => {
    await withTracker(page, async () => {
      await openRules(page, EVERYTHING, EVERYTHING_HEAD);
      const f = inFrame(page);
      await expect(f.locator("section.question[data-answer-state]")).toHaveCount(1);
      await expect(f.locator("svg .node").first()).toBeVisible();
      // The mark of a passage somebody had explained: it opens in the side pane.
      await f.locator(".wiki-article").evaluate((n) => n.insertAdjacentHTML("afterbegin", '<button type="button" class="wiki-explained-mark" data-explained-mark="1" data-turns="1"></button>'));
      // What the reader puts around such a page is there; the list below says what of it can be seen.
      for (const part of [".wiki-about-btn", ".wiki-count-pill", ".wiki-prov-jira-key", ".wiki-series-head", ".wiki-source-url", ".wiki-sec-btn", ".wiki-explained-mark"]) await expect(f.locator(part)).not.toHaveCount(0);
      // Every fold open, so nothing hides behind one.
      await f.locator(".wiki-article details").evaluateAll((all) => all.forEach((d) => { (d as HTMLDetailsElement).open = true; }));
      const seen = () => f.locator("body").evaluate((b) => {
        const names = [...b.querySelectorAll<HTMLElement>("button, a, summary, input, select, textarea, [role=button], [role=tab], [tabindex='0']")]
          .filter((n) => n.checkVisibility({ visibilityProperty: true }) && n.getClientRects().length > 0)
          .map((n) => (n.closest(".wiki-article") ? "" : "outside the text: ") + [n.localName, ...[...n.classList].filter((c) => !/^(on|active|is-active)$/.test(c))].join("."));
        return [...new Set(names)].sort();
      });
      expect(await seen()).toEqual(CONTROLS);
      // What stands above the text: the title and the state.
      expect((await f.locator(".wiki-article-head").innerText()).replace(/\s+/g, " ").trim()).toMatch(/^Rules In flight for \d+ days$/);
    });
  });

  test("nothing turns the reader's graph on: no button, key, address or stored choice", async ({ page }) => {
    await withTracker(page, async () => {
      // The address is there before the reader's first script.
      await page.route(PANEL, async (r) => {
        const res = await r.fetch();
        const address = "<script>history.replaceState(null, '', location.href + '&display=graph&issue=jira:PARCEL-1')</script>";
        await r.fulfill({ response: res, body: (await res.text()).replace("<head>", `<head>${address}`) });
      });
      await openRules(page, EVERYTHING, EVERYTHING_HEAD);
      const f = inFrame(page);
      const off = async () => {
        await expect(f.locator("#wikiGraphToggle")).toHaveCount(0);
        await expect(f.locator("#wikiGraph")).toHaveCount(0);
        await expect(f.locator(".wiki-article")).toBeVisible();
      };
      expect(await frameUrl(page)).toContain("display=graph");
      await off();
      await f.locator(".wiki-article").click({ position: { x: 3, y: 3 } });
      await page.keyboard.press("g");
      await f.locator("body").evaluate(() => { history.pushState({}, "", `${location.href}&x=1`); dispatchEvent(new PopStateEvent("popstate", { state: {} })); });
      await page.waitForTimeout(400);
      await off();
      await mark(page, answers[3]!, 2).click();
      expect((await markedPlace(page)).text).toBe("Glass needs a box of wood.");
    });
  });

  test("whatever the reader would send is stopped", async ({ page }) => {
    await openRules(page);
    const sent: string[] = [];
    page.on("request", (r) => { if (r.method() !== "GET") sent.push(r.url()); });
    const got = await inFrame(page).locator("body").evaluate(async () => {
      const say = (p: Promise<Response>) => p.then((r) => `answered ${r.status}`, () => "stopped");
      const to = "/api/wiki/find-log";
      return [
        await say(fetch(to, { method: "POST", body: "{}" })),
        await say(fetch(to, { method: "delete" })),
        await say(fetch(new Request(to, { method: "PUT", body: "{}" }))),
        navigator.sendBeacon(to, "{}"),
        await say(fetch("/api/live")),
      ];
    });
    expect(got).toEqual(["stopped", "stopped", "stopped", false, "answered 200"]);
    expect(sent).toEqual([]);
  });
});

// ── The same address in a tab of its own is the ordinary reader ──

const RULES = `/wiki?wiki=${LIBRARY}&relPath=concepts%2FRules.mdx`;
/** The whole reader: its address, its menu and page list, its keys, and the browser's memory. */
async function isReader(tab: Page, hash: string): Promise<void> {
  await expect(tab).toHaveURL(`${BASE}${RULES}${hash}`);
  await expect(tab.locator(".wiki-article")).toContainText("A parcel weighs at most 20 kilos.");
  for (const part of ["body > header", "#wikiRailPane"]) await expect(tab.locator(part)).toBeVisible();
  expect(await tab.evaluate(() => { localStorage.setItem("e2e-panel", "1"); const got = localStorage.getItem("e2e-panel"); localStorage.removeItem("e2e-panel"); return got; })).toBe("1");
  await tab.keyboard.press("Shift+?");
  await expect(tab.locator("#wikiKeySheet")).toBeVisible();
}

test.describe("out of the frame", () => {
  for (const [what, link, hash] of [
    ["a heading", "#towns", "#towns"],
    ["a heading, by its whole address", `${RULES}#towns`, "#towns"],
    ["a heading, by the frame's own address", `${RULES}&panel=1#towns`, "#towns"],
    ["the page itself", `${RULES}&panel=1`, ""],
  ] as const) {
    for (const [how, press] of [["a middle click on", { button: "middle" }], ["Ctrl or Cmd and a click on", { modifiers: ["ControlOrMeta"] }], ["Shift and a click on", { modifiers: ["Shift"] }]] as const) {
      test(`${how} ${what} gives the whole reader in a new tab, and the frame stays`, async ({ page, context }) => {
        await openRules(page);
        const [was, marked] = [await frameUrl(page), await markedPlace(page)];
        await putIn(page, `<a href="${link}">there</a>`);
        const [tab] = await Promise.all([context.waitForEvent("page", { timeout: 4_000 }).catch(() => null), inFrame(page).locator("#probe a").click(press as Parameters<ReturnType<Page["locator"]>["click"]>[0])]);
        expect(tab === null).toBe(false);
        await isReader(tab!, hash);
        expect(await tab!.evaluate(() => history.length)).toBe(1);
        expect(await frameUrl(page)).toBe(was);
        expect((await markedPlace(page)).text).toBe(marked.text);
        await expect(page.locator(".src-over-line")).toBeEmpty();
      });
    }
  }

  test("the frame's address opened by hand: nothing of the panel is drawn, and Back goes to the page before", async ({ page, context }) => {
    await page.goto(`${BASE}/api/live`);
    // What the first document holds while the second is on its way: a page that is left answers no question.
    const seen: string[] = [];
    page.on("console", (m) => { if (m.text().startsWith("held:")) seen.push(m.text()); });
    await page.addInitScript(() => {
      if (location.search.includes("panel=1")) setInterval(() => console.log(`held: ${document.body?.childElementCount ?? 0} parts, ${performance.getEntriesByType("paint").length} paints`), 50);
    });
    let go = () => {};
    const held = new Promise<void>((r) => { go = r; });
    await context.route((url) => url.pathname === "/wiki" && !url.searchParams.has("panel"), async (r) => { await held; await r.continue(); });
    await page.goto(`${BASE}${RULES}&panel=1#towns`, { waitUntil: "commit" });
    await page.waitForTimeout(700);
    expect([seen.length > 3, ...new Set(seen)]).toEqual([true, "held: 0 parts, 0 paints"]);
    go();
    await isReader(page, "#towns");
    await expect(page.getByRole("heading", { name: "Towns" })).toBeInViewport();
    await page.goBack();
    await expect(page).toHaveURL(`${BASE}/api/live`);
  });

  test("and there a question card can be answered", async ({ page }) => {
    await openRules(page, CARDS);
    await page.goto(`${BASE}${RULES}&panel=1#o2`);
    const card = page.locator('section.question[data-question-id="O2"]');
    await card.locator("textarea, button.q-edit").first().waitFor();
    await expect(card.getByText("Open the page in a new tab to answer.")).toHaveCount(0);
    expect(await card.locator("button.q-edit, button.q-save").count()).toBeGreaterThan(0);
  });

  test.afterEach(() => writeFileSync(path.join(wiki, "concepts/Rules.mdx"), PARCEL_PAGES["concepts/Rules.mdx"]!));
});

const CHANGED = "The page may have changed since the answer was checked, so the sentence is not marked.";
const UNSURE = "Could not tell for certain where on the page the sentence stands, so it is not marked.";
test.describe("a sentence that stands three times on its page", () => {
  const FILE = "concepts/Bikes.md";
  const bikes = () => answers.at(-1)!;
  test.beforeEach(({ page }) => openAnswered(page));
  test.afterEach(() => writeFileSync(path.join(wiki, FILE), PARCEL_PAGES[FILE]!));
  const under = async (page: Page) => (await markedPlace(page)).under;

  test("the third one's number marks the third, the second one's the second, also when the page is drawn again", async ({ page }) => {
    await showPage(page, bikes(), 0);
    // At once: the panel looks after its mark for a short while only.
    await marks(page).first().evaluate((n) => { const wrap = n.closest("#articleWrap")!; wrap.innerHTML = wrap.innerHTML.replace(/<\/?mark[^>]*>/g, ""); });
    expect(await under(page)).toBe("Old bikes");
    await mark(page, bikes(), 2).click();
    await expect.poll(() => under(page)).toBe("Blue bikes");
    await expect(marks(page)).toHaveCount(1);
    await expect(page.locator(".src-over-line")).toBeEmpty();
  });

  test("the page got another text: no mark and a line, but the sentence that stands alone is marked", async ({ page }) => {
    writeFileSync(path.join(wiki, FILE), PARCEL_PAGES[FILE]!.replace("for a day", "for a week"));
    await showPage(page, bikes(), 0);
    await expect(page.locator(".src-over-line")).toHaveText(CHANGED);
    await expect(inFrame(page).locator(".wiki-article")).toContainText("for a week");
    await expect(marks(page)).toHaveCount(0);
    await mark(page, bikes(), 1).click();
    expect(await under(page)).toBe("Lights");
    await expect(page.locator(".src-over-line")).toBeEmpty();
  });

  test("the page is as it was, and the reader shows one place more: no mark, and the line does not say it changed", async ({ page }) => {
    await page.route("**/api/wiki/page?*", async (r) => {
      const res = await r.fetch();
      const data = (await res.json()) as { html: string };
      await r.fulfill({ response: res, json: { ...data, html: `${data.html}<p>You fetch it at the desk.</p>` } });
    });
    await showPage(page, bikes(), 0);
    await expect(page.locator(".src-over-line")).toHaveText(UNSURE);
    await expect(marks(page)).toHaveCount(0);
    await page.getByRole("button", { name: "All sources" }).click();
    await expect(lit(page).locator(".src-note")).toHaveText(UNSURE);
  });
});

test("a page that was changed: the card stays, and one line says so", async ({ page }) => {
  await openAnswered(page);
  const file = path.join(wiki, "concepts/Changes.md");
  writeFileSync(file, PARCEL_PAGES["concepts/Changes.md"]!.replace("The blue van drives on Fridays.", "The blue van is sold."));
  try {
    const a = answers[4]!;
    await mark(page, a, 0).click();
    await lit(page).getByRole("button", { name: /Show the place/ }).click();
    await expect(page.locator(".src-over-line")).toHaveText(CHANGED);
    await expect(marks(page)).toHaveCount(0);
    await expect(inFrame(page).locator(".wiki-article")).toContainText("The blue van is sold.");
    await mark(page, a, 1).click();
    expect((await markedPlace(page)).text).toBe("The green van is out of use.");
    await page.getByRole("button", { name: "All sources" }).click();
    await mark(page, a, 0).click();
    await expect(lit(page).locator("mark")).toHaveText("The blue van drives on Fridays.");
    await expect(lit(page).locator(".src-note")).toHaveText(CHANGED);
  } finally {
    writeFileSync(file, PARCEL_PAGES["concepts/Changes.md"]!);
  }
});

test("a server that refuses the frame: the card opens the page in a new tab, and says so", async ({ page, context }) => {
  await newThread("elsewhere");
  await context.route(PANEL, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, headers: { ...res.headers(), "x-frame-options": "DENY" } });
  });
  await openAnswered(page);
  const a = answers[0]!;
  await mark(page, a, 1).click();
  await lit(page).getByRole("button", { name: /Show the place/ }).click();
  await expect(page.locator(".src-over")).toBeHidden();
  await expect(lit(page)).toBeFocused();
  await expect(lit(page).locator(".src-note")).toHaveText("The page cannot be shown here. Open it in a new tab.");
  const [tab] = await Promise.all([context.waitForEvent("page"), lit(page).getByRole("link", { name: "Open the page in a new tab" }).click()]);
  await expect(tab.locator(".wiki-article")).toContainText("A small parcel costs 40 kr");
  // The next one does not try again.
  await mark(page, a, 4).click();
  await expect(lit(page).getByRole("button", { name: /Show the place/ })).toHaveCount(0);
  // Until a thread is opened anew: the server may let it in by then.
  await context.unroute(PANEL);
  await goTo(page, "elsewhere");
  await expect(page.locator(".msg-bot")).toHaveCount(0);
  await goTo(page, "answered");
  await showPage(page, a, 1);
  expect((await markedPlace(page)).text).toContain("A small parcel costs 40 kr");
});

const NOT_NOW = "The page could not be opened now. Try again in a while.";
const once = (page: Page, url: RegExp, answer: (route: Route) => Promise<void>) => page.route(url, answer, { times: 1 });

type Reply = (r: Route) => Promise<void>;
const say = (status: number, body: string, headers: Record<string, string> = {}): Reply => (r) => r.fulfill({ status, body, contentType: "text/html", headers });
const cut: Reply = (r) => r.abort("connectionreset");
const forTheFrame = (headers: Record<string, string>): Reply => async (r) => {
  const res = await r.fetch();
  await r.fulfill({ response: res, headers: { ...res.headers(), ...headers } });
};
/** What each request for the address gets, the last one for all that follow. Takes the route away. */
async function answerWith(page: Page, url: RegExp, replies: readonly Reply[]): Promise<() => Promise<void>> {
  let n = 0;
  const each: Reply = (r) => replies[Math.min(n++, replies.length - 1)]!(r);
  await page.route(url, each);
  return () => page.unroute(url, each);
}
const NO_FRAMES = { "x-frame-options": "DENY" };
const READ = /\/api\/wiki\/page\?/;

for (const [what, url, ...replies] of [
  ["the frame got a 502", PANEL, say(502, "Bad gateway")],
  ["the frame got a 502 with nothing in it", PANEL, say(502, "")],
  ["the frame got a 404", PANEL, say(404, "nope")],
  ["the frame got a sign-in page", PANEL, say(200, "<p>Sign in</p>")],
  ["the frame's request was cut, and the server is well again", PANEL, cut, (r) => r.continue()],
  ["the frame's request was cut, and the server is still away", PANEL, cut],
  ["the frame's request was cut, and the server lets its own pages into a frame", PANEL, cut, forTheFrame({ "x-frame-options": "SAMEORIGIN", "content-security-policy": "frame-ancestors 'self'" })],
  ["the frame got a gateway's 502 that no frame may show", PANEL, say(502, "Bad gateway", NO_FRAMES)],
  ["the frame was sent to a sign-in page", PANEL, say(302, "", { location: "/sign-in-page" })],
  ["the frame was sent to another site to sign in", PANEL, say(302, "", { location: "https://login.example.invalid/x" })],
  ["the reader's own read got a 500", READ, say(500, '{"error":"database is away"}')],
  ["the reader's own read got a 401", READ, say(401, '{"error":"unauthorized"}')],
  ["the reader's own read got a gateway's 404", READ, say(404, "<p>nope</p>")],
  // The same answer for a wiki that is not there and for one this reader may not see.
  ["the wiki is not there, or is closed to the reader", READ, async (r) => {
    const own = new URL(r.request().url());
    own.searchParams.set("wiki", "no-such-wiki");
    const response = await r.fetch({ url: own.href });
    expect(response.status()).toBe(404);
    await r.fulfill({ response });
  }],
  ["the reader's own read got a gateway's 404 that is JSON", READ, say(404, '{"error":"route not found"}')],
  ["the reader's own read got a 503", READ, say(503, '{"error":"page file unreadable"}')],
  ["the reader's own read was cut", READ, cut],
] as [string, RegExp, ...Reply[]][]) {
  test(`a page that could not be opened, ${what}: it says so, and the next press tries again`, async ({ page }) => {
    await openAnswered(page);
    const a = answers[0]!;
    let well = await answerWith(page, url, replies);
    await showPage(page, a, 1);
    await expect(page.locator(".src-over-line")).toHaveText(NOT_NOW);
    await expect(page.locator(".src-over iframe")).toHaveCount(0);
    await expect(page.locator(".src-over").getByRole("link", { name: "Open the page in a new tab" })).toBeVisible();
    await well();
    // The same number, with the page view still open.
    await mark(page, a, 1).click();
    await markedPlace(page);
    await expect(page.locator(".src-over-line")).toBeEmpty();
    await page.getByRole("button", { name: "All sources" }).click();
    // And from the card, which has learnt nothing from it.
    well = await answerWith(page, url, replies);
    await showPage(page, a, 4);
    await expect(page.locator(".src-over-line")).toHaveText(NOT_NOW);
    await well();
    await page.getByRole("button", { name: "All sources" }).click();
    await expect(lit(page).locator(".src-note")).toHaveCount(0);
    await showPage(page, a, 4);
    await markedPlace(page);
  });
}

for (const width of [1440, 390]) {
  test(`only a server that forbids the frame turns the page view off, at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openAnswered(page);
    const a = answers[0]!;
    const card = page.locator(".src-card.is-on:visible");
    let asked = 0;
    page.on("request", (r) => { if (PANEL.test(r.url())) asked++; });
    // A page that opens is asked for once.
    await mark(page, a, 1).click();
    await showIn(card).click();
    await markedPlace(page);
    expect(asked).toBe(1);
    await page.locator(".src-back").click();
    // The connection is cut while the reader stands in the frame.
    let request: Route | undefined;
    await once(page, PANEL, async (r) => { request = r; });
    await showIn(card).click();
    await expect.poll(() => !!request).toBe(true);
    await page.locator(".src-over iframe").focus();
    await request!.abort("connectionreset");
    await expect(page.locator(".src-over-line")).toHaveText(NOT_NOW);
    await expect(headLink(page)).toBeFocused();
    expect([asked, await page.locator(".src-over iframe").count()]).toEqual([3, 0]);
    await page.keyboard.press("Escape");
    await expect(showIn(card)).toBeFocused();
    await showIn(card).click();
    await markedPlace(page);
    await page.locator(".src-back").click();
    // A page that is closed while the server is asked why is not spoken of.
    let why: Route | undefined;
    let well = await answerWith(page, PANEL, [cut, async (r) => { why = r; }]);
    await showIn(card).click();
    await expect.poll(() => !!why).toBe(true);
    await page.keyboard.press("Escape");
    await forTheFrame(NO_FRAMES)(why!);
    await well();
    await page.waitForTimeout(200);
    await expect(card.locator(".src-note")).toHaveCount(0);
    await expect(showIn(card)).toBeFocused();
    // And one that is forbidden.
    well = await answerWith(page, PANEL, [forTheFrame({ "content-security-policy": "frame-ancestors 'none'" })]);
    await showIn(card).click();
    await expect(card.locator(".src-note")).toHaveText("The page cannot be shown here. Open it in a new tab.");
    await expect(card).toBeFocused();
    await expect(over(page)).toBeHidden();
    await well();
  });
}

test("a page has fifteen seconds, also when nothing answers", async ({ page }) => {
  await page.clock.install();
  await openAnswered(page);
  const a = answers[0]!;
  const never: Reply = async () => {};
  for (const [what, url, replies] of [
    ["the frame got no page", PANEL, [say(204, "")]], ["the reader's own read", READ, [never]], ["the question why", PANEL, [cut, never]],
  ] as [string, RegExp, Reply[]][]) {
    let asked = 0;
    const well = await answerWith(page, url, replies.map((r) => async (route: Route) => { asked++; await r(route); }));
    await showPage(page, a, 1);
    await expect.poll(async () => { await page.clock.runFor(100); return asked; }).toBe(replies.length);
    await page.clock.fastForward(9_000);
    await page.clock.runFor(200);
    await expect(page.locator(".src-over-line"), what).toHaveText("Opening the page …");
    await page.clock.fastForward(6_000);
    await page.clock.runFor(200);
    await expect(page.locator(".src-over-line"), what).toHaveText(NOT_NOW);
    await well();
    await page.getByRole("button", { name: "All sources" }).click();
  }
});

test("a slow page has fifteen seconds, and then it could not be opened", async ({ page }) => {
  await page.clock.install();
  await openAnswered(page);
  const a = answers[0]!;
  const held: Route[] = [];
  await page.route(PANEL, async (r) => { held.push(r); });
  await showPage(page, a, 1);
  await expect.poll(() => held.length).toBe(1);
  await page.clock.fastForward(9_000);
  await page.clock.runFor(200);
  await expect(page.locator(".src-over-line")).toHaveText("Opening the page …");
  await expect(page.locator(".src-over").getByRole("link", { name: "Open the page in a new tab" })).toBeVisible();
  await held[0]!.continue();
  await markedPlace(page);
  await page.getByRole("button", { name: "All sources" }).click();
  await showPage(page, a, 4);
  await expect.poll(() => held.length).toBe(2);
  await page.clock.fastForward(15_000);
  await expect(page.locator(".src-over-line")).toHaveText(NOT_NOW);
  await expect(page.locator(".src-over iframe")).toHaveCount(0);
});

test("a page that is gone: the panel and the card say so", async ({ page }) => {
  await openAnswered(page);
  const file = path.join(wiki, "concepts/Changes.md");
  const scan = () => page.request.get(`${BASE}/api/wiki/pages?wiki=${LIBRARY}&refresh=1`);
  unlinkSync(file);
  try {
    await scan();
    const a = answers[4]!;
    await showPage(page, a, 0);
    await expect(page.locator(".src-over-line")).toHaveText("The page is not in the wiki any more.");
    await expect(page.locator(".src-over iframe")).toHaveCount(0);
    await page.getByRole("button", { name: "All sources" }).click();
    await expect(lit(page).locator("mark")).toHaveText("The blue van drives on Fridays.");
    await expect(lit(page).locator(".src-note")).toHaveText("The page is not in the wiki any more.");
  } finally {
    writeFileSync(file, PARCEL_PAGES["concepts/Changes.md"]!);
    await scan();
  }
  await lit(page).getByRole("button", { name: /Show the place/ }).click();
  expect((await markedPlace(page)).text).toBe("The blue van drives on Fridays.");
});

test("a page that is closed is taken away, and opened again it is a fresh one", async ({ page }) => {
  await newThread("elsewhere too");
  await openAnswered(page);
  let loads = 0;
  page.on("request", (r) => { if (PANEL.test(r.url())) loads++; });
  const frames = page.locator(".src-over iframe");
  const steps = await page.evaluate(() => history.length);
  const a = answers[4]!;
  await showPage(page, a, 0);
  await markedPlace(page);
  // Another card on the page that is open moves the mark only.
  await mark(page, a, 1).click();
  expect((await markedPlace(page)).text).toBe("The green van is out of use.");
  expect(loads).toBe(1);
  await page.getByRole("button", { name: "All sources" }).click();
  await expect(frames).toHaveCount(0);

  const file = path.join(wiki, "concepts/Changes.md");
  writeFileSync(file, PARCEL_PAGES["concepts/Changes.md"]!.replace("The green van is out of use.", "The green van is back."));
  try {
    await lit(page).getByRole("button", { name: /Show the place/ }).click();
    await expect(page.locator(".src-over-line")).toHaveText(CHANGED);
    await expect(inFrame(page).locator(".wiki-article")).toContainText("The green van is back.");
  } finally {
    writeFileSync(file, PARCEL_PAGES["concepts/Changes.md"]!);
  }
  // A new choice of theme reaches the page that is open now.
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await expect(inFrame(page).locator("html")).toHaveAttribute("data-theme", "dark");
  await page.evaluate(() => document.documentElement.setAttribute("data-palette", "sand"));
  await expect(inFrame(page).locator("html")).toHaveAttribute("data-palette", "sand");
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  await expect(inFrame(page).locator("html")).not.toHaveAttribute("data-theme");
  await page.keyboard.press("Escape");
  await expect(frames).toHaveCount(0);

  // Closed while it is still on its way.
  let held: Route | undefined;
  await once(page, PANEL, async (r) => { held = r; });
  await showPage(page, a, 0);
  await expect.poll(() => !!held).toBe(true);
  await page.getByRole("button", { name: "All sources" }).click();
  await expect(frames).toHaveCount(0);
  // Not awaited: the browser has let the request go, and then this never ends.
  void held!.continue().catch(() => {});
  await showPage(page, a, 0);
  await markedPlace(page);
  expect(await page.evaluate(() => history.length)).toBe(steps);
  await page.getByRole("button", { name: "All sources" }).click();
  // And when the reader is there, but not its page: nobody asks the server why.
  const reads: Route[] = [];
  await page.route(READ, async (r) => { reads.push(r); }, { times: 2 });
  await showPage(page, a, 0);
  await expect.poll(() => reads.length).toBe(1);
  await page.getByRole("button", { name: "All sources" }).click();
  const before = loads;
  await page.waitForTimeout(300);
  expect(loads).toBe(before);
  // Another number is pressed by then: its own page comes, and nothing is said of the first one.
  await showPage(page, answers[5]!, 1);
  await expect.poll(() => reads.length).toBe(2);
  await mark(page, answers[5]!, 2).click();
  for (const read of reads) void read.continue().catch(() => {});
  expect((await markedPlace(page)).text).toBe("Two weeks late25");
  await page.waitForTimeout(300);
  await expect(marks(page)).toHaveText(["Two weeks late", "25"]);
  await expect(page.locator(".src-over-line")).toBeEmpty();

  // The thread is left with the page open. The list of threads is hidden then, so the press is sent by hand.
  await page.locator(".thread-item", { hasText: "elsewhere too" }).dispatchEvent("click");
  await expect(page.locator(".src-over")).toBeHidden();
  await expect(frames).toHaveCount(0);
});

test("by keyboard: Enter goes to the card, Escape back to the card and to the number, also from inside the page", async ({ page }) => {
  await openAnswered(page);
  const a = answers[0]!;
  const number = mark(page, a, 1);
  await expect(number).toHaveAccessibleName("Source 1: the page Prices, says only a part of this");
  await number.focus();
  await page.keyboard.press("Enter");
  await expect(lit(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(number).toBeFocused();
  // Beside the chat the card is still the pressed one.
  await expect(lit(page)).toHaveCount(1);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await markedPlace(page);
  await expect(page.getByRole("button", { name: "All sources" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".src-over")).toBeHidden();
  // One step at a time: to the card's button that opened the page, and then to the number.
  await expect(lit(page).getByRole("button", { name: /Show the place/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(number).toBeFocused();
  await number.click();
  await lit(page).getByRole("button", { name: /Show the place/ }).click();
  await markedPlace(page);
  await inFrame(page).locator(".wiki-article").click({ position: { x: 3, y: 3 } });
  await page.keyboard.press("Escape");
  await expect(lit(page).getByRole("button", { name: /Show the place/ })).toBeFocused();
});

// ── Where the focus goes ──

/** The numbers and cards that are lit: the answer's id and the claim's index, and the claims on the lit card. */
const litNow = (page: Page) => page.evaluate(() => ({
  numbers: [...document.querySelectorAll(".src-slot.is-on")].map((n) => {
    const body = n.closest(".msg-body")!;
    return `${n.closest<HTMLElement>(".msg-bot")!.dataset.msgId} ${[...body.querySelectorAll(".src-slot")].indexOf(n)}`;
  }),
  cards: [...document.querySelectorAll<HTMLElement>("#inspectorSources .src-card.is-on")].map((n) => n.dataset.claims),
}));
const listed = (page: Page, index: number) => page.locator(`#inspectorSources .src-card[data-claims="[${index}]"]`);
const showIn = (card: ReturnType<typeof lit>) => card.getByRole("button", { name: /Show the place/ });
const over = (page: Page) => page.locator(".src-over");
/** The same place on the screen, to less than a pixel (10^0.3 / 2): the chat scrolls by whole pixels, and lines that break anew are not whole pixels high. */
const same = (y: number) => expect.closeTo(y, -0.3);
/** The text at the top of the chat that the reader sees, and how high it stands. */
const readingAt = (page: Page) => page.evaluate(() => {
  const chat = document.getElementById("chatMessages")!.getBoundingClientRect();
  const slot = [...document.querySelectorAll(".src-slot")].find((n) => n.getBoundingClientRect().top > chat.top && n.getBoundingClientRect().bottom < chat.bottom)!;
  return [[...document.querySelectorAll(".src-slot")].indexOf(slot), slot.getBoundingClientRect().top] as const;
});

test("a page opened from a card in the list: its number is lit, and closing goes back to that card", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnswered(page);
  const newest = answers.at(-1)!;
  // No number is pressed yet: the list shows the newest answer.
  await page.getByRole("button", { name: "Sources", exact: true }).click();
  for (const [index, close] of [[2, "Escape"], [1, "Back"]] as const) {
    await showIn(listed(page, index)).click();
    await markedPlace(page);
    expect(await litNow(page)).toEqual({ numbers: [`${newest.id} ${index}`], cards: [`[${index}]`] });
    if (close === "Escape") await page.keyboard.press("Escape");
    else await page.getByRole("button", { name: "All sources" }).click();
    await expect(over(page)).toBeHidden();
    await expect(showIn(listed(page, index))).toBeFocused();
    expect((await litNow(page)).cards).toEqual([`[${index}]`]);
  }
  // Another answer's number is pressed, and then another card of that answer.
  const a = answers[3]!;
  await mark(page, a, 0).click();
  await showIn(listed(page, 4)).click();
  expect((await markedPlace(page)).text).toContain("Town 48");
  expect(await litNow(page)).toEqual({ numbers: [`${a.id} 4`], cards: ["[4]"] });
  await page.keyboard.press("Escape");
  await expect(showIn(listed(page, 4))).toBeFocused();
  // A number pressed beside the open page: closing goes to that number.
  await page.keyboard.press("Enter");
  await markedPlace(page);
  await mark(page, a, 1).click();
  expect((await markedPlace(page)).text).toContain("live animals");
  expect(await litNow(page)).toEqual({ numbers: [`${a.id} 1`], cards: ["[1]"] });
  await page.keyboard.press("Escape");
  await expect(mark(page, a, 1)).toBeFocused();
});

test("a page from the list: what the reader has on the screen stays there, and so does its number when it is there", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 500 });
  await openAnswered(page);
  // Large letters: the lines break in other places when the page takes its room.
  await page.addStyleTag({ content: ".msg-body { font-size: 34px !important; line-height: 1.4 !important; }" });
  await mark(page, answers[1]!, 0).click();
  await mark(page, answers[3]!, 0).evaluate((n) => n.scrollIntoView({ block: "start" }));
  const before = await readingAt(page);
  const above = () => bubble(page, answers[2]!.id).evaluate((n) => n.getBoundingClientRect().height);
  const height = await above();
  await showIn(listed(page, 2)).click();
  await markedPlace(page);
  expect((await litNow(page)).numbers).toEqual([`${answers[1]!.id} 2`]);
  expect(await readingAt(page)).toEqual([before[0], same(before[1])]);
  expect(await above()).not.toBe(height);
  await page.keyboard.press("Escape");
  await expect(over(page)).toBeHidden();
  expect(await readingAt(page)).toEqual([before[0], same(before[1])]);

  // A number that is on the screen stays there, below lines that break anew.
  const number = mark(page, answers[3]!, 4);
  await number.click();
  await scrollChat(page, "near", number);
  const at = (await chatAt(page, number)).y;
  await showIn(listed(page, 4)).click();
  await markedPlace(page);
  expect(Math.abs((await chatAt(page, number)).y - at)).toBeLessThan(3);
  await page.keyboard.press("Escape");
  await expect(over(page)).toBeHidden();
  expect(Math.abs((await chatAt(page, number)).y - at)).toBeLessThan(3);
});

test("a page from the list that the server refuses, with no number pressed: the focus goes to its card", async ({ page }) => {
  await page.route(PANEL, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, headers: { ...res.headers(), "x-frame-options": "DENY" } });
  });
  await openAnswered(page);
  await page.getByRole("button", { name: "Sources", exact: true }).click();
  await showIn(listed(page, 2)).click();
  await expect(listed(page, 2).locator(".src-note")).toHaveText("The page cannot be shown here. Open it in a new tab.");
  await expect(listed(page, 2)).toBeFocused();
});

test("the drawer at 1000 px: the page goes back to its card there, and Escape takes one layer at a time", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await openAnswered(page);
  const a = answers[3]!;
  await mark(page, a, 0).click();
  await expect(page.locator(".is-inline")).toBeFocused();
  const drawer = page.locator("#sideBtn");
  await drawer.click();
  await page.getByRole("button", { name: "Sources", exact: true }).click();
  await showIn(listed(page, 4)).click();
  await markedPlace(page);
  await page.getByRole("button", { name: "Back to the answer" }).click();
  await expect(showIn(listed(page, 4))).toBeFocused();
  await expect(drawer).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Enter");
  await markedPlace(page);
  const layers = async () => [await over(page).isVisible(), await drawer.getAttribute("aria-expanded"), await page.locator(".is-inline").count()];
  expect(await layers()).toEqual([true, "true", 1]);
  await page.keyboard.press("Escape");
  await expect(showIn(listed(page, 4))).toBeFocused();
  expect(await layers()).toEqual([false, "true", 1]);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeFocused();
  expect(await layers()).toEqual([false, "false", 1]);
  // The card under the paragraph is the one whose page was open.
  await expect(page.locator(".is-inline")).toContainText("Town 48");
  expect((await litNow(page)).numbers).toEqual([`${a.id} 4`]);
  await page.keyboard.press("Escape");
  expect(await layers()).toEqual([false, "false", 0]);
  // The card had no focus to give away.
  await expect(drawer).toBeFocused();
  // A number pressed beside the open drawer: its card is the one under the paragraph.
  await drawer.click();
  await mark(page, a, 1).click();
  await expect(page.locator(".is-inline")).toBeFocused();
  await expect(drawer).toHaveAttribute("aria-expanded", "false");
});

test("a page opened in the list and closed in a narrow window goes back to the card under the paragraph, and the other way", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnswered(page);
  await showPage(page, answers[3]!, 1);
  await markedPlace(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(showIn(page.locator(".is-inline"))).toBeFocused();
  await expect(showIn(page.locator(".is-inline"))).toBeInViewport();
  await page.keyboard.press("Enter");
  await markedPlace(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator('[role="dialog"], [aria-modal]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(showIn(lit(page))).toBeFocused();
});

/** What has the focus in the frame, and how far down the page stands. */
const frameFocus = (page: Page) => inFrame(page).locator("body").evaluate(() => {
  const at = document.activeElement as HTMLElement;
  return { is: at.matches("mark.src-place") ? "sentence" : at.matches(".wiki-article") ? "article" : at === document.body ? "nothing" : at.textContent!.trim(), ring: getComputedStyle(at).outlineStyle };
});
const frameAt = (page: Page) => inFrame(page).locator("#articleWrap").evaluate((n) => n.scrollTop);

test("Tab goes from the head to the sentence and on from there, and the keys scroll the page", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 420 });
  await openAnswered(page);
  const file = path.join(wiki, "concepts/Rules.mdx");
  writeFileSync(file, PARCEL_PAGES["concepts/Rules.mdx"]!.replace("# Rules\n", "# Rules\n\nFirst [the map](https://map.example.invalid/).\n").replace("The list is made", "See [the plan](https://map.example.invalid/plan).\n\nThe list is made")
    + Array.from({ length: 12 }, (_, i) => `\n## Part ${i + 1}\n\nA line.\n`).join(""));
  try {
    await showPage(page, answers[3]!, 4);
    expect((await markedPlace(page)).text).toContain("Town 48");
    // The page stands still before it is measured: its drawing has come, and the panel has moved it to the sentence again.
    await expect(inFrame(page).locator("svg .node").first()).toBeVisible();
    let at = -1;
    await expect.poll(async () => { const was = at; at = await frameAt(page); return was === at; }, { intervals: [300] }).toBe(true);
    expect(at).toBeGreaterThan(500);
    await expect(page.getByRole("button", { name: "All sources" })).toBeFocused();
    await page.keyboard.press("Tab");
    const last = over(page).getByRole("link", { name: "Open the page in a new tab" });
    await expect(last).toBeFocused();
    await page.keyboard.press("Tab");
    expect(await frameFocus(page)).toEqual({ is: "sentence", ring: "solid" });
    expect(await frameAt(page)).toBe(at);
    await expect(marks(page).first()).toBeInViewport();
    await page.keyboard.press("Shift+Tab");
    await expect(last).toBeFocused();
    await page.keyboard.press("Tab");
    expect((await frameFocus(page)).is).toBe("sentence");
    for (const [key, down] of [["PageDown", true], ["PageUp", false], ["ArrowDown", true], ["ArrowUp", false], ["Space", true]] as const) {
      const was = await frameAt(page);
      await page.keyboard.press(key);
      if (down) await expect.poll(() => frameAt(page)).toBeGreaterThan(was);
      else await expect.poll(() => frameAt(page)).toBeLessThan(was);
      // A smooth scroll is over before the next key.
      let before = -1;
      await expect.poll(async () => { const same = before === await frameAt(page); before = await frameAt(page); return same; }).toBe(true);
    }
    await page.keyboard.press("Tab");
    expect((await frameFocus(page)).is).toBe("the plan");
    // A control outside the part that scrolls, of which the panel shows none of the reader's own.
    await inFrame(page).locator("#articleWrap").evaluate((n) => n.insertAdjacentHTML("beforebegin", '<button id="outside">x</button>'));
    const bar = inFrame(page).locator("#outside");
    await bar.focus();
    await expect(bar).toBeFocused();
    const was = await frameAt(page);
    await page.keyboard.press("PageUp");
    await expect.poll(() => frameAt(page)).toBeLessThan(was);
  } finally {
    writeFileSync(file, PARCEL_PAGES["concepts/Rules.mdx"]!);
  }
});

test("Tab while the page is on its way waits for the sentence, and a page without it gets the focus on its article", async ({ page }) => {
  await openAnswered(page);
  const file = path.join(wiki, "concepts/Changes.md");
  writeFileSync(file, PARCEL_PAGES["concepts/Changes.md"]!.replace("The blue van drives on Fridays.", "The blue van is [sold](https://map.example.invalid/)."));
  try {
    let held: Route | undefined;
    await once(page, PANEL, async (r) => { held = r; });
    await showPage(page, answers[4]!, 1);
    await expect.poll(() => !!held).toBe(true);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(over(page).getByRole("link", { name: "Open the page in a new tab" })).toBeFocused();
    await held!.continue();
    await markedPlace(page);
    await expect.poll(async () => (await frameFocus(page)).is).toBe("sentence");
    await page.keyboard.press("Escape");
    await expect(over(page)).toBeHidden();

    await showPage(page, answers[4]!, 0);
    await expect(page.locator(".src-over-line")).toHaveText(/^The page may have changed/);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    expect(await frameFocus(page)).toEqual({ is: "article", ring: "solid" });
    await page.keyboard.press("Tab");
    expect((await frameFocus(page)).is).toBe("sold");
  } finally {
    writeFileSync(file, PARCEL_PAGES["concepts/Changes.md"]!);
  }
});

test("Escape at 390 px: the page, then the card, from the frame, the head, the number, the answer or nothing", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openAnswered(page);
  const a = answers[3]!;
  const card = page.locator(".is-inline");
  const layers = async () => [await over(page).isVisible(), await card.count()];
  for (const from of ["frame", "head", "nothing"]) {
    await mark(page, a, 1).click();
    await showIn(card).click();
    await markedPlace(page);
    if (from === "frame") await inFrame(page).locator("#articleWrap").click({ position: { x: 4, y: 4 } });
    if (from === "nothing") await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("Escape");
    expect([from, ...await layers()]).toEqual([from, false, 1]);
    // What had no focus gives none away.
    if (from === "nothing") expect(await focusNow(page)).toBe("nothing");
    else await expect(showIn(card)).toBeFocused();
    if (from === "head") await mark(page, a, 1).focus();
    await page.keyboard.press("Escape");
    expect([from, ...await layers()]).toEqual([from, false, 0]);
    expect([from, await focusNow(page)]).toEqual([from, from === "nothing" ? "nothing" : "number 1"]);
    expect((await litNow(page)).numbers).toEqual([]);
  }
  // Another control of the answer.
  await mark(page, a, 1).click();
  const other = bubble(page, a.id).locator("button:visible:not(.src-slot > button):not(.is-inline button)").first();
  await other.focus();
  await expect(other).toBeFocused();
  await page.keyboard.press("Escape");
  expect(await layers()).toEqual([false, 0]);
});

test("Escape in a field, in the site's menu and with a dialog open leaves the card and the page alone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openAnswered(page);
  const a = answers[3]!;
  const card = page.locator(".is-inline");
  await mark(page, a, 1).click();
  await page.locator("#chatInput").focus();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(1);
  await page.locator("header a").first().focus();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(1);
  // An open drawer too: the menu's own Escape is not the drawer's.
  await page.locator("#threadsBtn").click();
  await page.locator("header a").first().focus();
  await page.keyboard.press("Escape");
  await expect(page.locator("#threadsBtn")).toHaveAttribute("aria-expanded", "true");
  await page.locator("#chatInput").focus();
  await page.keyboard.press("Escape");
  await expect(page.locator("#threadsBtn")).toHaveAttribute("aria-expanded", "true");
  await page.locator("#threadsBtn").focus();
  await page.keyboard.press("Escape");
  await expect(page.locator("#threadsBtn")).toHaveAttribute("aria-expanded", "false");
  await expect(card).toHaveCount(1);

  // The list of threads beside the chat is neither the answer nor the card.
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.locator("#newThreadBtn").focus();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(1);

  await page.setViewportSize({ width: 1440, height: 900 });
  await showIn(lit(page)).click();
  await markedPlace(page);
  // The site's menu, which stays open when the focus leaves it, then the panel with a document.
  const menu = page.locator("details.nav-dropdown").first();
  await menu.locator("summary").click();
  await expect(menu).toHaveAttribute("open");
  await mark(page, a, 1).focus();
  await page.keyboard.press("Escape");
  await expect(menu).not.toHaveAttribute("open");
  await expect(over(page)).toBeVisible();
  await page.evaluate(() => document.getElementById("docOverlay")!.classList.add("visible"));
  await page.keyboard.press("Escape");
  await expect(page.locator("#docOverlay")).toBeHidden();
  await expect(over(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(over(page)).toBeHidden();
});

test("a drawing enlarged over the page: Escape closes the drawing, and the next one the page", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnswered(page);
  await showPage(page, answers[3]!, 0);
  await markedPlace(page);
  const drawing = inFrame(page).locator("dialog[open]");
  await inFrame(page).locator(".diagram-expand, .diagram button").first().click();
  await expect(drawing).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(drawing).toHaveCount(0);
  await expect(over(page)).toBeVisible();
  // From the head too, with the drawing still open.
  await page.keyboard.press("Enter");
  await expect(drawing).toHaveCount(1);
  await page.getByRole("button", { name: "All sources" }).focus();
  await page.keyboard.press("Escape");
  await expect(drawing).toHaveCount(0);
  await expect(over(page)).toBeVisible();
  // A card of the reader's that does not close with this Escape does not hold the page open.
  await putIn(page, '<div class="fc-card">Evidence</div>');
  await page.keyboard.press("Escape");
  await expect(over(page)).toBeHidden();
});

// ── Every stop on the page, forwards and backwards ──

const headLink = (page: Page) => over(page).getByRole("link", { name: "Open the page in a new tab" });
/** What has the focus: in the frame, or on the chat page. */
const focusNow = async (page: Page): Promise<string> => {
  const at = await page.evaluate(() => {
    const n = document.activeElement!;
    const slot = n.closest(".src-slot");
    if (slot) return `number ${[...slot.closest(".msg-body")!.querySelectorAll(".src-slot")].indexOf(slot)}`;
    return n === document.body ? "nothing" : n.matches("iframe") ? "frame" : n.matches(".src-tab") ? "head" : n.id || n.className || n.tagName;
  });
  return at === "frame" ? (await frameFocus(page)).is : at;
};
const tabs = async (page: Page, key: string, until: string): Promise<string[]> => {
  const seen: string[] = [];
  while (seen.length < 25 && seen.at(-1) !== until) {
    await page.keyboard.press(key);
    seen.push(await focusNow(page));
  }
  return seen;
};
const href = "https://map.example.invalid/plan";
const SPRING = "The list is made new every spring.";
for (const { what, index, from = SPRING, to, own, link, answer = 3, file = "concepts/Rules.mdx" } of [
  { what: "in plain text", index: 5, to: SPRING },
  { what: "that opens with a link", index: 5, to: `[The list](${href}) is made new every spring.`, own: "The list", link: true },
  { what: "with a link in the middle", index: 5, to: `The list is [made new](${href}) every spring.`, own: "made new" },
  { what: "that is a table row of links", index: 4, from: "| Town 48 | 49 days |", to: `| [Town 48](${href}) | [49 days](${href}) |`, own: "Town 48", link: true },
  { what: "in a closed fold", index: 1, from: "", to: "" },
  { what: "in the table behind a chart", index: 4, from: "| Town 48 | 49 days |", to: '\n<Chart kind="bars" value="Days" caption="Days">\n\n| Town | Days |\n|---|---|\n| Town 48 | 49 days |\n| Town 0 | 1 days |\n\n</Chart>\n\n| Town | Days |\n|---|---|' },
  { what: "in the folded rest of a decision", index: 5, to: `\n<DecisionLog>\n\n- **D1** — The price stays. (2026-02-04)\n\n  ${SPRING}\n\n</DecisionLog>\n` },
  { what: "in a tab that is not shown", index: 1, from: "", to: "", answer: 2, file: "concepts/Journey.mdx" },
] as { what: string; index: number; from?: string; to: string; own?: string; link?: true; answer?: number; file?: string }[]) {
  test(`Tab and Shift+Tab reach everything on the page, with a sentence ${what}`, async ({ page, context }) => {
    await context.route("https://map.example.invalid/**", (r) => r.fulfill({ body: "map" }));
    await page.setViewportSize({ width: 1440, height: 500 });
    await openAnswered(page);
    const was = PARCEL_PAGES[file]!;
    const [title, ...rest] = was.replace(from, to).split("\n");
    writeFileSync(path.join(wiki, file), `${title}\n\nSee [before](https://map.example.invalid/1).\n${rest.join("\n")}\n\nSee [after](https://map.example.invalid/2).\n`);
    try {
      await showPage(page, answers[answer]!, index);
      await markedPlace(page);
      await headLink(page).focus();
      await page.keyboard.press("Tab");
      expect(await focusNow(page)).toBe("sentence");
      await expect(marks(page).first()).toBeInViewport();
      expect((await tabs(page, "Tab", "after")).at(-1)).toBe("after");
      const back = await tabs(page, "Shift+Tab", "head");
      expect(back.at(-1)).toBe("head");
      expect(back).toContain("before");
      if (own) expect(back).toContain(own);
      // From the sentence itself it goes back at once.
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(headLink(page)).toBeFocused();

      // Enter does what a press on the sentence does.
      await page.keyboard.press("Tab");
      const opened = context.waitForEvent("page", { timeout: link ? 5_000 : 700 }).catch(() => null);
      await page.keyboard.press("Enter");
      const tab = await opened;
      expect(tab?.url()).toBe(link ? href : undefined);
      expect(context.pages().length).toBe(link ? 2 : 1);
      await page.bringToFront();
      expect(await focusNow(page)).toBe("sentence");
    } finally {
      writeFileSync(path.join(wiki, file), was);
    }
  });
}

test("Tab from the head: back to the sentence after a scroll, and the browser's own when there is nothing to go to", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 420 });
  await openRules(page);
  await mark(page, answers[3]!, 4).click();
  await markedPlace(page);
  await inFrame(page).locator("#articleWrap").evaluate((n) => { n.dispatchEvent(new WheelEvent("wheel", { bubbles: true })); n.scrollTop = 0; });
  await expect(marks(page).first()).not.toBeInViewport();
  await headLink(page).focus();
  await page.keyboard.press("Tab");
  expect(await focusNow(page)).toBe("sentence");
  await expect(marks(page).first()).toBeInViewport();
  // In a fold that was closed since.
  await mark(page, answers[3]!, 1).click();
  await expect(marks(page)).toHaveText("You may not send live animals or fireworks.");
  await marks(page).evaluate((n) => { n.closest("details")!.open = false; });
  await headLink(page).focus();
  await page.keyboard.press("Tab");
  expect(await focusNow(page)).toBe("sentence");
  await expect(marks(page)).toBeInViewport();
  // A place that stays hidden cannot take the focus.
  await headLink(page).focus();
  await inFrame(page).locator(".wiki-article").evaluate((n) => { n.style.display = "none"; });
  await page.keyboard.press("Tab");
  await expect(headLink(page)).not.toBeFocused();
  // Another site in the frame.
  await inFrame(page).locator("body").evaluate((_, to) => location.replace(to), OUT);
  await expect(inFrame(page).getByRole("button", { name: "Log in" })).toBeVisible();
  await headLink(page).focus();
  await page.keyboard.press("Tab");
  await expect(inFrame(page).getByRole("button", { name: "Log in" })).toBeFocused();
});

test("a Tab that waits: not when the reader has moved on, and not for a page that fails", async ({ page }) => {
  await openAnswered(page);
  let held: Route | undefined;
  await once(page, PANEL, async (r) => { held = r; });
  await showPage(page, answers[4]!, 1);
  await expect.poll(() => !!held).toBe(true);
  await headLink(page).focus();
  await page.keyboard.press("Tab");
  await expect(headLink(page)).toBeFocused();
  await page.locator("#chatInput").focus();
  await held!.continue();
  await markedPlace(page);
  await page.waitForTimeout(200);
  expect(await focusNow(page)).toBe("chatInput");
  await page.getByRole("button", { name: "All sources" }).click();

  // The page fails while the focus is in its frame: it goes to the head, and Tab from there is the browser's.
  held = undefined;
  await once(page, PANEL, async (r) => { held = r; });
  await showPage(page, answers[4]!, 1);
  await expect.poll(() => !!held).toBe(true);
  await page.locator(".src-over iframe").click();
  expect(await page.evaluate(() => document.activeElement!.tagName)).toBe("IFRAME");
  await held!.fulfill({ status: 500, body: "no" });
  await expect(page.locator(".src-over-line")).toHaveText(/could not be opened/);
  await expect(headLink(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(headLink(page)).not.toBeFocused();
});

// ── One Escape, one layer, from the frame as from the chat page ──

/** Puts the focus there without a press, which would close a menu. */
async function standIn(page: Page, where: "frame" | "head" | "number" | "nothing", number: ReturnType<typeof mark>): Promise<void> {
  if (where === "frame") await inFrame(page).locator(".wiki-article").evaluate((n) => { n.tabIndex = -1; n.focus(); });
  else if (where === "head") await headLink(page).focus();
  else if (where === "number") await number.focus();
  else await page.evaluate(() => (document.activeElement as HTMLElement).blur());
}

test("Escape with something of the site's open takes that first, wherever the focus is", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnswered(page);
  const a = answers[3]!;
  const tools = page.locator("details.nav-dropdown").first();
  const theme = page.locator("#themeMenu");
  const doc = page.locator("#docOverlay");
  for (const where of ["frame", "head", "number", "nothing"] as const) {
    for (const [what, open, isOpen] of [
      ["Tools", () => tools.locator("summary").press("Enter"), async () => (await tools.getAttribute("open")) !== null],
      ["document", () => page.evaluate(() => document.getElementById("docOverlay")!.classList.add("visible")), () => doc.isVisible()],
    ] as const) {
      await showPage(page, a, 1);
      await markedPlace(page);
      await open();
      await standIn(page, where, mark(page, a, 1));
      expect([where, what, await isOpen()]).toEqual([where, what, true]);
      await page.keyboard.press("Escape");
      expect([where, what, await isOpen(), await over(page).isVisible()]).toEqual([where, what, false, true]);
      await page.keyboard.press("Escape");
      expect([where, what, await over(page).isVisible()]).toEqual([where, what, false]);
    }
  }
  // The earlier discussions of a wiki page's thread: a list that Escape closes and that keeps no trace of it.
  await showPage(page, a, 1);
  await markedPlace(page);
  const earlier = page.locator("[data-wiki-earlier-list]");
  await page.locator("#chatWikiBar").evaluate((n) => {
    (n as HTMLElement).hidden = false;
    n.innerHTML = "<details data-wiki-earlier-list open><summary>Earlier discussions (1)</summary><ul><li>One</li></ul></details>";
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") n.querySelector("details")!.open = false; });
  });
  await expect(earlier).toBeVisible();
  await mark(page, a, 1).focus();
  await page.keyboard.press("Escape");
  expect([await earlier.getAttribute("open"), await over(page).isVisible()]).toEqual([null, true]);
  await page.keyboard.press("Escape");
  await expect(over(page)).toBeHidden();
  // A press in the page is a press beside the menus.
  await showPage(page, a, 1);
  await markedPlace(page);
  await putIn(page, `<a href="/wiki?relPath=index.md">out</a>`);
  for (const [open, menu] of [[page.locator("#themeToggle"), theme], [tools.locator("summary"), tools.locator("summary + *")]] as const) {
    await open.click();
    await expect(menu).toBeVisible();
    // A link too, whose click the reader keeps to itself.
    await inFrame(page).locator("#probe a").click();
    await page.bringToFront();
    await expect(menu).toBeHidden();
    await expect(over(page)).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(over(page)).toBeHidden();
  // The theme menu with the focus in it.
  await showPage(page, a, 1);
  await page.locator("#themeToggle").click();
  await page.keyboard.press("Escape");
  await expect(theme).toBeHidden();
  await expect(over(page)).toBeVisible();
});

test("Escape in a field: the page's own, the chat box, and a field in a drawer", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  try {
    const a = await openRules(page, '\n## Tree\n\n<RuleTree title="Can it be sent?" outcomes="Send=good;Keep=no">\n\n- Is it small?\n  - *Yes:* → Send — CASE-1\n  - *No:* → Keep — CASE-2\n\n</RuleTree>\n');
    const field = inFrame(page).locator(".wiki-article select").first();
    await field.focus();
    await expect(field).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(field).toBeFocused();
    await expect(over(page)).toBeVisible();
    await page.locator("#chatInput").focus();
    await page.keyboard.press("Escape");
    await expect(over(page)).toBeVisible();
    // A card of the reader's own that closes with this Escape takes it.
    await putIn(page, '<div class="fc-card" tabindex="-1">Evidence</div>');
    await inFrame(page).locator(".fc-card").evaluate((n) => {
      n.ownerDocument.addEventListener("keydown", (e) => { if (e.key === "Escape") n.remove(); });
      n.focus();
    });
    await page.keyboard.press("Escape");
    await expect(inFrame(page).locator(".fc-card")).toHaveCount(0);
    await expect(over(page)).toBeVisible();
    await inFrame(page).locator(".wiki-article").evaluate((n) => { n.tabIndex = -1; n.focus(); });
    await page.keyboard.press("Escape");
    await expect(over(page)).toBeHidden();

    // On a wide window a number has no layer of its own.
    await mark(page, a, 2).focus();
    await page.keyboard.press("Escape");
    await expect(mark(page, a, 2)).toBeFocused();

    await page.setViewportSize({ width: 1000, height: 800 });
    const drawer = page.locator("#sideBtn");
    await drawer.click();
    await page.locator(".sim-inspector").evaluate((n) => { n.insertAdjacentHTML("beforeend", '<input id="probeField">'); document.getElementById("probeField")!.focus(); });
    expect(await focusNow(page)).toBe("probeField");
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveAttribute("aria-expanded", "false");
    await expect(drawer).toBeFocused();
  } finally {
    writeFileSync(path.join(wiki, "concepts/Rules.mdx"), PARCEL_PAGES["concepts/Rules.mdx"]!);
  }
});

test("a card that several claims share keeps the pressed number when its page is opened and closed", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnswered(page);
  const a = answers[0]!;
  await mark(page, a, 2).click();
  expect((await litNow(page)).cards).toEqual(["[1,2]"]);
  await showIn(lit(page)).click();
  await markedPlace(page);
  expect((await litNow(page)).numbers).toEqual([`${a.id} 2`]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(mark(page, a, 2)).toBeFocused();
});

// ── The focus moves only when what goes away had it ──

/** How far down the chat stands, and where the pressed number is. */
const chatAt = (page: Page, number: ReturnType<typeof mark>) => number.evaluate((n) => {
  const chat = document.getElementById("chatMessages")!.getBoundingClientRect();
  const at = n.getBoundingClientRect();
  return { y: at.top, seen: at.top >= chat.top - 1 && at.bottom <= chat.bottom + 1 };
});
const scrollChat = (page: Page, where: "near" | "far", number: ReturnType<typeof mark>) =>
  where === "near" ? number.evaluate((n) => n.scrollIntoView({ block: "center" })) : page.locator("#chatMessages").evaluate((n) => { n.scrollTop = n.scrollHeight; });

for (const width of [390, 1000]) {
  test(`a card put away at ${width} px: the focus follows only from the card`, async ({ page }) => {
    await page.setViewportSize({ width, height: 600 });
    await openAnswered(page);
    const a = answers[1]!;
    const number = mark(page, a, 2);
    const card = page.locator(".is-inline");
    const text = answers[5]!;
    for (const [focus, where, way] of [
      ["card", "near", "Escape"], ["card", "far", "Escape"], ["card", "near", "×"], ["card", "near", "again"],
      ["number", "near", "Escape"], ["number", "far", "Escape"], ["nothing", "near", "Escape"], ["nothing", "far", "Escape"],
      ["nothing", "near", "×"], ["chatInput", "far", "Escape"],
    ] as const) {
      const name = [focus, where, way];
      await number.click();
      await expect(card).toBeFocused();
      if (focus === "number") await number.focus();
      if (focus === "chatInput") await page.locator("#chatInput").focus();
      await scrollChat(page, where, number);
      if (focus === "nothing") {
        if (where === "far") await bubble(page, text.id).locator(".msg-body").click({ position: { x: 2, y: 2 } });
        else await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      }
      // The test's own mouse scrolls a number into its way first.
      if (way === "again") await number.hover();
      const before = await chatAt(page, number);
      expect([...name, before.seen]).toEqual([...name, where === "near"]);
      const reading = await readingAt(page);
      if (way === "Escape") await page.keyboard.press("Escape");
      else if (way === "again") await number.click();
      // Sent by hand, so that the press does not take the focus itself.
      else await card.getByRole("button", { name: "Close" }).dispatchEvent("click");
      const after = await chatAt(page, number);
      if (focus === "chatInput") {
        expect([...name, await focusNow(page), await card.count(), after.y]).toEqual([...name, "chatInput", 1, same(before.y)]);
        await number.focus();
        await page.keyboard.press("Escape");
        continue;
      }
      expect([...name, await card.count(), await focusNow(page)]).toEqual([...name, 0, focus === "nothing" ? "nothing" : "number 2"]);
      if (focus === "card") expect([...name, after.seen]).toEqual([...name, true]);
      if (where === "near") expect([...name, after.y]).toEqual([...name, same(before.y)]);
      if (where === "far" && focus !== "card") expect([...name, ...await readingAt(page)]).toEqual([...name, reading[0], same(reading[1])]);
    }
  });
}

test("a page put away at 1440 px: the focus follows only from the page", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 500 });
  await openAnswered(page);
  const a = answers[1]!;
  const number = mark(page, a, 2);
  for (const [focus, where, way] of [
    ["frame", "near", "Escape"], ["frame", "far", "Escape"], ["head", "far", "back"], ["nothing", "far", "back"],
    ["nothing", "near", "Escape"], ["nothing", "far", "Escape"], ["number", "far", "Escape"],
  ] as const) {
    const name = [focus, where, way];
    await showPage(page, a, 1);
    await markedPlace(page);
    // The page that is open is the number's own now.
    await number.click();
    await markedPlace(page);
    await scrollChat(page, where, number);
    if (focus === "frame") await inFrame(page).locator(".wiki-article").click({ position: { x: 3, y: 3 } });
    if (focus === "nothing") await bubble(page, answers[where === "far" ? 5 : 1]!.id).locator(".msg-body").click({ position: { x: 2, y: 2 } });
    if (focus === "number") await number.evaluate((n) => n.focus({ preventScroll: true }));
    const before = await chatAt(page, number);
    expect([...name, before.seen]).toEqual([...name, where === "near"]);
    const reading = await readingAt(page);
    if (way === "Escape") await page.keyboard.press("Escape");
    else await page.getByRole("button", { name: "All sources" }).dispatchEvent("click");
    await expect(over(page)).toBeHidden();
    const after = await chatAt(page, number);
    expect([...name, await focusNow(page)]).toEqual([...name, focus === "nothing" ? "nothing" : "number 2"]);
    if (focus === "frame" || focus === "head") expect([...name, after.seen]).toEqual([...name, true]);
    else expect([...name, ...await readingAt(page)]).toEqual([...name, reading[0], same(reading[1])]);
    if (where === "near") expect([...name, after.y]).toEqual([...name, same(before.y)]);
  }
});

test("a drawer put away: the focus goes to its button only from the drawer", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openAnswered(page);
  for (const id of ["threadsBtn", "sideBtn"]) {
    const toggle = page.locator(`#${id}`);
    for (const focus of ["drawer", "nothing", "number"] as const) {
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      if (focus === "drawer") await page.locator(id === "sideBtn" ? ".sim-inspector" : ".sim-sidebar").locator("button:visible, .src-card").first().evaluate((n) => (n as HTMLElement).focus());
      if (focus === "nothing") await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      if (focus === "number") await mark(page, answers[1]!, 2).evaluate((n) => n.focus({ preventScroll: true }));
      const reading = await readingAt(page);
      await page.keyboard.press("Escape");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect([id, focus, await focusNow(page)]).toEqual([id, focus, focus === "drawer" ? id : focus === "number" ? "number 2" : "nothing"]);
      expect(await readingAt(page)).toEqual([reading[0], same(reading[1])]);
    }
  }
});

// ── What the panel shows is made from the answers and checks that are there now ──

type Check = { state: string; reason?: string; marks?: ShownMark[]; claims?: ShownClaim[] };
/** The answered thread, with the live connection in the test's hands: it can say more than the server does, and cut it. */
async function openLive(page: Page) {
  let socket!: WebSocketRoute;
  await page.routeWebSocket(/\/chat\/ws$/, (ws) => { socket = ws; ws.connectToServer(); });
  const readIs = () => page.waitForResponse((r) => /\/messages\?thread=/.test(r.url()) && r.ok());
  const first = readIs();
  await openAnswered(page);
  const read = await first;
  const conversationId = /conversations\/([^/]+)/.exec(read.url())![1]!;
  const { messages } = await read.json() as { messages: { id: string; sourceCheck?: Check }[] };
  const say = (event: object) => socket.send(JSON.stringify(event));
  return {
    /** The answer's own check, a copy to change. */
    own: (a: Answer): Check => structuredClone(messages.find((m) => m.id === a.id)!.sourceCheck!),
    check: (id: string, check: Check) => say({ type: "source_check", conversationId, threadId: answered, messageId: id, ...check }),
    notice: (after: string, text: string) => say({ type: "notice", conversationId, threadId: answered, after, text }),
    /** Something of a turn that runs, whose question the page has not seen. */
    turn: (event: object) => say({ conversationId, threadId: answered, turnId: "running", ...event }),
    answer: (id: string, html: string) => say({ type: "message", conversationId, message: { id, sender: "bot", text: html, threadId: answered, timestamp: Date.now() } }),
    /** The connection breaks, and the thread is read again. */
    async readAgain() {
      const next = readIs();
      await socket.close();
      await (await next).finished();
      // The read is drawn as soon as it is parsed.
      await page.waitForTimeout(200);
    },
  };
}
/** What has the focus, by what it is to the reader. */
const focusOf = (page: Page) => page.evaluate(() => {
  const n = document.activeElement as HTMLElement;
  if (n === document.body) return "nothing";
  if (n.matches(".msg-bot")) return `answer ${n.dataset.msgId}`;
  if (n.closest(".src-slot")) return "number";
  if (n.matches(".ins-tab")) return `tab ${n.dataset.insTab}`;
  const card = n.closest(".src-card, .src-without");
  const name = n.matches("iframe") ? "frame" : n === card ? "card" : n.className || n.id;
  return card && n !== card ? `${name} in ${card.querySelector("mark, li")!.textContent}` : name;
});
/** The panel as the reader finds it: the card under the paragraph, the page view, its frame, the lit numbers. */
const panelNow = (page: Page) => page.evaluate(() => [
  document.querySelectorAll(".is-inline").length, document.querySelector<HTMLElement>(".src-over")!.hidden ? 0 : 1,
  document.querySelectorAll(".src-over iframe").length, document.querySelectorAll(".src-slot.is-on").length,
]);
/** Opens the card of a number, or its page, and puts the focus in it, on the number, or nowhere. */
async function standAt(page: Page, a: Answer, open: "card" | "page", focus: "open" | "card" | "head" | "frame" | "number" | "nothing"): Promise<void> {
  const card = page.locator(".src-card.is-on:visible");
  await mark(page, a, 0).click();
  await expect(card).toBeFocused();
  if (open === "page") {
    await showIn(card).click();
    await markedPlace(page);
  }
  if (focus === "open") await showIn(card).focus();
  if (focus === "head") await headLink(page).focus();
  if (focus === "frame") await inFrame(page).locator(".wiki-article").click({ position: { x: 3, y: 3 } });
  if (focus === "number") await mark(page, a, 0).evaluate((n) => n.focus({ preventScroll: true }));
  if (focus === "nothing") await page.evaluate(() => (document.activeElement as HTMLElement).blur());
}
const FAILED: Check = { state: "failed" };
const LEFT_OUT: Check = { state: "left-out", reason: "other_source" };
/** Marks for another number of claims than the answer has: none is shown. */
const OTHER_COUNT: Check = { state: "done", marks: [], claims: [] };

for (const [width, rows] of [
  [1440, [
    ["card", "open", FAILED, "answer"], ["card", "number", LEFT_OUT, "answer"], ["card", "nothing", OTHER_COUNT, "nothing"],
    ["page", "head", LEFT_OUT, "answer"], ["page", "frame", FAILED, "answer"], ["page", "nothing", FAILED, "nothing"], ["page", "number", OTHER_COUNT, "answer"],
  ]],
  [390, [
    ["card", "card", FAILED, "answer"], ["card", "open", LEFT_OUT, "answer"], ["card", "number", OTHER_COUNT, "answer"], ["card", "nothing", FAILED, "nothing"],
    ["page", "head", FAILED, "answer"], ["page", "frame", OTHER_COUNT, "answer"], ["page", "nothing", LEFT_OUT, "nothing"],
  ]],
] as const) {
  test(`an answer that loses its marks at ${width} px loses its card and its page, and gets their focus`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const live = await openLive(page);
    const a = answers[3]!;
    for (const [open, focus, check, to] of rows) {
      const name = [open, focus, check.state];
      await standAt(page, a, open, focus);
      const slotAt = () => bubble(page, a.id).locator(".src-slot").first().evaluate((n) => n.getBoundingClientRect().top);
      const at = await slotAt();
      live.check(a.id, check);
      await expect(bubble(page, a.id).locator(".src-slot button")).toHaveCount(0);
      expect([...name, ...await panelNow(page)]).toEqual([...name, 0, 0, 0, 0]);
      expect([...name, await focusOf(page)]).toEqual([...name, to === "answer" ? `answer ${a.id}` : "nothing"]);
      // The check that ends does not scroll the reader.
      expect([...name, await slotAt()]).toEqual([...name, same(at)]);
      // The panel says what is true of that answer, and none of its cards is left.
      expect([...name, await page.locator("#inspectorSources .src-card").count()]).toEqual([...name, 0]);
      expect(await page.locator("#inspectorSources").textContent()).toMatch(check.state === "failed" ? /Could not check/ : /Not checked against the wiki/);
      // Escape has nothing left to close.
      await page.keyboard.press("Escape");
      expect([...name, await focusOf(page)]).toEqual([...name, to === "answer" ? `answer ${a.id}` : "nothing"]);
      live.check(a.id, live.own(a));
      await expect(mark(page, a, 0)).toHaveCount(1);
    }
  });
}

for (const width of [1440, 390]) {
  test(`a mark that is another one now, at ${width} px: its card and its page say so, and the focus stays`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const live = await openLive(page);
    const a = answers[3]!;
    let loads = 0;
    page.on("request", (r) => { if (PANEL.test(r.url())) loads++; });
    const card = page.locator(".src-card.is-on:visible");
    const own = live.own(a);
    const half = live.own(a);
    half.marks![0] = { mark: "half", no: 1 };
    half.claims![0]!.place!.missing = ["twenty"];
    const elsewhere = live.own(a);
    elsewhere.claims![0]!.place = live.own(answers[4]!).claims![0]!.place;
    const none = live.own(a);
    none.marks![0] = { mark: "none" };
    delete none.claims![0]!.place;

    // The card alone.
    await standAt(page, a, "card", "open");
    live.check(a.id, half);
    await expect(card.locator(".src-lacks")).toHaveText("The place does not say “twenty”");
    expect(await focusOf(page)).toMatch(/^src-open in A parcel weighs/);
    live.check(a.id, elsewhere);
    await expect(card.locator("mark")).toHaveText("The blue van drives on Fridays.");
    expect(await focusOf(page)).toBe("src-open in The blue van drives on Fridays.");
    live.check(a.id, none);
    await expect(page.locator(".src-without:visible li").first()).toHaveText(a.claims[0]!.text);
    expect(await focusOf(page)).toBe("card");
    live.check(a.id, own);
    await expect(card.locator("mark")).toHaveText("A parcel weighs at most 20 kilos.");
    expect(loads).toBe(0);
    if (width === 390) await page.keyboard.press("Escape");

    // The page of it: the same page is not loaded again, and another one is shown in its place.
    await standAt(page, a, "page", "head");
    expect(loads).toBe(1);
    live.check(a.id, half);
    await expect(over(page).locator(".src-lacks")).toHaveText("The place does not say “twenty”");
    await expect(headLink(page)).toBeFocused();
    await expect(marks(page)).toHaveCount(1);
    expect(loads).toBe(1);
    await inFrame(page).locator(".wiki-article").click({ position: { x: 3, y: 3 } });
    live.check(a.id, elsewhere);
    await expect(over(page).locator(".src-over-where b")).toHaveText("Changes");
    expect((await markedPlace(page)).text).toBe("The blue van drives on Fridays.");
    await expect(over(page).locator(".src-lacks")).toHaveCount(0);
    await expect(headLink(page)).toHaveAttribute("href", /Changes\.md$/);
    expect([loads, await focusOf(page), await page.locator(".src-over iframe").count()]).toEqual([2, "src-back", 1]);
    // A mark without a page: only its card is left.
    live.check(a.id, none);
    await expect(over(page)).toBeHidden();
    expect(await focusOf(page)).toBe("card");
    await expect(page.locator(".src-without:visible")).toBeFocused();
    expect(await panelNow(page)).toEqual([width === 390 ? 1 : 0, 0, 0, 1]);
  });
}

test("a thread that is deleted or left takes its cards and its page with it", async ({ page }) => {
  await newThread("somewhere else");
  // Answered here: the thread itself is needed by the other tests.
  await page.route(/\/chat\/threads\/[^/]+$/, (r) => (r.request().method() === "DELETE" ? r.fulfill({ json: { ok: true } }) : r.continue()));
  page.on("dialog", (d) => void d.accept());
  const a = answers[3]!;
  const cards = page.locator(".src-card");
  const empty = async (what: string) => {
    await expect(over(page)).toBeHidden();
    expect([what, await cards.count(), ...await panelNow(page)]).toEqual([what, 0, 0, 0, 0, 0]);
    await expect(page.locator("#inspectorSources")).toContainText("The places in the wiki that the answers rest on will be shown here.");
  };
  for (const open of ["card", "page"] as const) {
    // The bot is chosen again, and the list of its threads does not come yet.
    await openAnswered(page);
    await standAt(page, a, open, "nothing");
    let held: Route | undefined;
    await page.route(/\/chat\/threads\/[^/]+\/[^/]+$/, async (r) => { held = r; });
    await page.locator(".bot-pill").first().dispatchEvent("click");
    await expect(page.locator("#chatMessages")).toHaveText("Select a thread from the sidebar");
    await empty(`the bot, with a ${open}`);
    await page.unroute(/\/chat\/threads\/[^/]+\/[^/]+$/);
    void held?.continue().catch(() => {});

    // Another thread is chosen, and its messages do not come yet.
    await openAnswered(page);
    await standAt(page, a, open, open === "page" ? "head" : "open");
    let read: Route | undefined;
    await page.route(/\/messages\?thread=/, async (r) => { read = r; });
    await page.locator(".thread-item", { hasText: "somewhere else" }).dispatchEvent("click");
    await expect.poll(() => !!read).toBe(true);
    await empty(`another thread, with a ${open}`);
    await expect(page.locator("#chatInput")).toBeFocused();
    // A number of the old thread, which is still on the screen, opens nothing.
    await page.locator(".src-slot button").first().dispatchEvent("click");
    await empty(`an old number, with a ${open}`);
    await page.unroute(/\/messages\?thread=/);
    await read!.continue();
    await expect(page.locator(".msg-bot")).toHaveCount(0);

    await openAnswered(page);
    await standAt(page, a, open, "nothing");
    await page.locator(`.thread-item-delete[data-delete-id="${answered}"]`).dispatchEvent("click");
    await expect(page.locator("#chatMessages")).toHaveText("Select a thread from the sidebar");
    await empty(`a deleted thread, with a ${open}`);
  }
});

/** The list, the tabs and the card under the paragraph: marked, to tell a kept one from one made anew. */
const parts = (page: Page) => page.locator("#inspectorSources > *, .ins-tab, .is-inline");
const keep = (page: Page) => parts(page).evaluateAll((all) => all.forEach((n) => { (n as unknown as { kept?: boolean }).kept = true; }));
const allKept = (page: Page) => parts(page).evaluateAll((all) => all.length > 3 && all.every((n) => (n as unknown as { kept?: boolean }).kept === true));

for (const [width, at] of [[1440, "button"], [1440, "tab"], [390, "button"]] as const) {
  test(`the connection breaks and the thread is read again, at ${width} px: nothing is made anew, and the focus stays on the ${at}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const live = await openLive(page);
    await mark(page, answers[0]!, 1).click();
    const has = at === "tab" ? page.locator('.ins-tab[data-ins-tab="sources"]') : showIn(page.locator(".src-card.is-on:visible"));
    await has.focus();
    await keep(page);
    await live.readAgain();
    await expect(has).toBeFocused();
    expect(await allKept(page)).toBe(true);
  });
}

test("a check that says the same, or is another answer's: no card and no tab is made anew", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  const live = await openLive(page);
  const [a, other] = [answers[0]!, answers[1]!];
  await mark(page, a, 1).click();
  const tab = page.locator('.ins-tab[data-ins-tab="sources"]');
  for (const [what, at] of [["the card", lit(page)], ["the tab", tab]] as const) {
    await at.focus();
    await keep(page);
    live.check(a.id, live.own(a));
    live.check(other.id, FAILED);
    await expect(bubble(page, other.id).locator('.msg-source-note[data-state="failed"]')).toHaveCount(1);
    await expect(at, what).toBeFocused();
    expect([what, await allKept(page)]).toEqual([what, true]);
    live.check(other.id, live.own(other));
    await expect(bubble(page, other.id).locator('.msg-source-note[data-state="done"]')).toHaveCount(1);
  }
  // Tabs that do say something else: another one is chosen.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(page.locator(".ins-tab.active")).toHaveText("Details");
  expect(await focusOf(page)).toBe("tab details");
  // It takes a press as before.
  await tab.click();
  await expect(lit(page)).toBeVisible();
});

/** A page's words with no place to break. */
const long = (what: string) => `${what}${"/of-the-parcel-that-went-on"}`.padEnd(200, "/further");
/** Puts another text where a claim, its page and its missing words stand. */
function withTexts(check: Check, text: (what: string, was: string) => string): Check {
  const around = (a: NonNullable<ShownClaim["place"]>["around"]) => ({ ...a, before: text("before", a.before), sentence: text("sentence", a.sentence), after: text("after", a.after) });
  return { ...check, claims: check.claims!.map((c) => ({
    text: text("claim", c.text),
    ...(c.place ? { place: {
      ...c.place, title: text("title", c.place.title), heading: text("heading", c.place.heading), around: around(c.place.around), missing: c.place.missing.map((m) => text("missing", m)),
      ...(c.place.row ? { row: { columns: c.place.row.columns.map((n) => text("column", n)), cells: c.place.row.cells.map((n) => text("cell", n)) } } : {}),
    } } : {}),
  })) };
}
/**
 * What is wrong with how these boxes are drawn: text or a control outside its
 * box or on top of another, text that is cut with no «…», a control that the
 * mouse does not hit.
 */
const badlyDrawn = (page: Page, boxes: string) => page.locator(boxes).evaluateAll((all) => all.filter((b) => b.checkVisibility({ visibilityProperty: true }) && b.getClientRects().length).flatMap((box) => {
  const wrong: string[] = [];
  const b = box.getBoundingClientRect();
  const drawn: { of: Element; r: DOMRect; what: string }[] = [];
  const walk = document.createTreeWalker(box, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const of = (n.nodeType === 3 ? n.parentElement : n) as HTMLElement;
    if (!of.checkVisibility({ visibilityProperty: true }) || of.closest("iframe")) continue;
    if (n.nodeType === 1) {
      const css = getComputedStyle(of);
      if (css.overflowX !== "visible" && css.textOverflow !== "ellipsis" && of.scrollWidth > of.clientWidth + 1) wrong.push(`${of.className} is cut`);
      if (!of.matches("button, a, .src-sign")) continue;
    }
    const range = document.createRange();
    range.selectNodeContents(n);
    const what = `${of.className || of.tagName} «${(n.textContent ?? "").trim().slice(0, 20)}»`;
    if (getComputedStyle(of).textOverflow === "ellipsis") continue;
    for (const r of n.nodeType === 3 ? range.getClientRects() : [of.getBoundingClientRect()]) if (r.width && r.height) drawn.push({ of, r, what });
  }
  for (const { of, r, what } of drawn) {
    if (r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5) wrong.push(`${what} sticks out: ${r.left}–${r.right} of ${b.left}–${b.right}`);
    for (const o of drawn) {
      if (o.of === of || o.of.contains(of) || of.contains(o.of)) continue;
      if (Math.min(r.right, o.r.right) - Math.max(r.left, o.r.left) > 1 && Math.min(r.bottom, o.r.bottom) - Math.max(r.top, o.r.top) > 3) wrong.push(`${what} lies on ${o.what}`);
    }
  }
  for (const control of box.querySelectorAll<HTMLElement>("button, a")) {
    // Not at the edge: the tabs and the line of the last turn stand over the first rows of their boxes.
    control.scrollIntoView({ block: "center" });
    const r = control.getClientRects()[0];
    const hit = r && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit || !control.contains(hit)) wrong.push(`${control.textContent} is under ${hit ? hit.className || hit.tagName : "nothing"}`);
  }
  return [...new Set(wrong)];
}));

for (const width of [1440, 1099, 390]) {
  test(`words of 200 signs stay in their column at ${width} px, and every button can be pressed`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const live = await openLive(page);
    const a = answers[0]!;
    const own = live.own(a);
    expect(own.marks!.map((m) => m.mark)).toEqual(["opens", "half", "full", "half", "red", "none", "full"]);
    expect([own.claims![3]!.place!.row!.cells.length, own.claims![4]!.place!.row!.cells.length]).toEqual([2, 2]);
    await page.locator(".msg-user .msg-body").first().evaluate((n, text) => { n.textContent = text; }, long("question"));
    const list = async (shown: boolean) => {
      if (width < 1100) await (shown ? page.locator("#sideBtn").click() : page.keyboard.press("Escape"));
      await expect(page.locator(".sim-layout")).toHaveClass(shown && width < 1100 ? /side-open/ : /sim-layout$/);
      const tab = page.locator('[data-ins-tab="sources"]');
      if (shown && !(await tab.evaluate((n) => n.matches(".active")))) await tab.click();
    };
    for (const [which, texts] of [
      ["every text", (what: string) => long(what)],
      ["the cells", (what: string, was: string) => (what === "cell" ? long(what) : was)],
    ] as const) {
      live.check(a.id, withTexts(own, texts));
      // Chosen, so the list is this answer's.
      await mark(page, a, 4).click();
      if (which === "every text") await expect(page.locator(".src-card.is-on:visible .src-where b")).toHaveText(long("title"));
      else await expect(page.locator(".src-card.is-on:visible dd").first()).toHaveText(long("cell"));
      await list(true);
      if (which === "every text") await expect(page.locator("#inspectorSources .src-for")).toHaveText(`Answer to: ${long("question")}`);
      await expect(page.locator("#inspectorSources .src-card")).toHaveCount(4);
      expect([which, "list", await badlyDrawn(page, "#inspectorSources > *")]).toEqual([which, "list", []]);
      // A column keeps its name whole beside a long cell.
      if (which === "the cells") expect(await page.locator("#inspectorSources dt").evaluateAll((all) => all.map((n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getClientRects().length; }))).toEqual([1, 1, 1, 1]);
      await list(false);
      expect([which, "line", await badlyDrawn(page, `.msg-bot[data-msg-id="${a.id}"] .msg-source-note`)]).toEqual([which, "line", []]);
      for (const i of [1, 3, 4, 5]) {
        await mark(page, a, i).click();
        const card = page.locator(":is(.src-card, .src-without).is-on:visible, .src-without:has(.is-on):visible");
        if (width < 1100) {
          await expect(page.locator(".msg-body .is-inline")).toHaveCount(1);
          expect([which, i, "card", await badlyDrawn(page, ".msg-body .is-inline")]).toEqual([which, i, "card", []]);
        }
        // The cells do not stand over the page, and a claim with no source has none.
        if (i === 5 || which === "the cells") continue;
        await showIn(card).click();
        await expect(over(page).locator(".src-over-line")).not.toHaveText("Opening the page …");
        expect([which, i, "page", await badlyDrawn(page, ".src-over-head, .src-over-says")]).toEqual([which, i, "page", []]);
        // The page itself has room, whatever stands over it.
        expect((await page.locator(".src-over iframe").boundingBox())!.height).toBeGreaterThan(250);
        await headLink(page).click({ trial: true });
        await page.locator(".src-back").click();
        await expect(over(page)).toBeHidden();
      }
      expect(await page.evaluate(() => [".sim-layout", "#chatMessages"].map((s) => document.querySelector(s)!).map((n) => n.scrollWidth - n.clientWidth))).toEqual([0, 0]);
    }
  });
}

test("the line of an answer with misfits: its button keeps the focus and opens a claim that is red now", async ({ page }) => {
  const live = await openLive(page);
  const a = answers[0]!;
  const DONE = "Checked against the wiki. What has no mark is not checked.";
  const line = bubble(page, a.id).locator(".msg-source-note");
  const misfit = line.locator(".src-misfit");
  await expect(line).toHaveText(`1 claim does not match the page ${DONE}`);
  /** The answer's check with these claims in red. One without a place gets that of the red one, so two of them have two cards. */
  const reds = (...at: number[]): Check => {
    const own = live.own(a);
    const red = own.claims![4]!.place!;
    return { ...own, marks: own.marks!.map((m, i) => (at.includes(i) ? { mark: "red" } : m.mark === "red" ? { mark: "none" } : m)), claims: own.claims!.map((c, i) => (at.includes(i) ? { ...c, place: c.place ?? red } : c)) };
  };
  await misfit.focus();
  live.check(a.id, reds(5));
  await expect(mark(page, a, 5)).toHaveAccessibleName(/^Does not match/);
  await expect(misfit).toBeFocused();
  await misfit.press("Enter");
  await expect(lit(page)).toContainText("The answer says You can pay with a card.");
  // Another number of them: the same button says so.
  await misfit.focus();
  live.check(a.id, reds(3, 5));
  await expect(line).toHaveText(`2 claims do not match the page ${DONE}`);
  await expect(misfit).toBeFocused();
  await misfit.press("Enter");
  await expect(lit(page)).toContainText("The answer says After one week you pay 10 % more.");
  await expect(lit(page)).not.toContainText("You can pay with a card.");
  // None left: the button goes, and its focus to the answer.
  await misfit.focus();
  live.check(a.id, reds());
  await expect(line).toHaveText(DONE);
  await expect(misfit).toHaveCount(0);
  expect(await focusOf(page)).toBe(`answer ${a.id}`);
});

test("the line of an answer with a misfit is written only when it says something else", async ({ page }) => {
  const live = await openLive(page);
  const [a, other] = [answers[0]!, answers[1]!];
  const line = bubble(page, a.id).locator(".msg-source-note > :first-child");
  const misfit = line.locator(".src-misfit");
  await expect(misfit).toHaveText("1 claim does not match the page");
  await line.evaluate((n) => {
    const w = window as unknown as { writes: number; button: Element | null };
    w.writes = 0;
    w.button = n.querySelector(".src-misfit");
    new MutationObserver((all) => { w.writes += all.length; }).observe(n, { childList: true, characterData: true, subtree: true });
  });
  /** How often the line was written, and whether its button is the one it had. */
  const written = () => line.evaluate((n) => {
    const w = window as unknown as { writes: number; button: Element | null };
    return [w.writes, n.querySelector(".src-misfit") === w.button];
  });
  live.check(a.id, live.own(a));
  // Said after it, so the one before was drawn.
  live.check(other.id, FAILED);
  await expect(bubble(page, other.id).locator('.msg-source-note[data-state="failed"]')).toHaveCount(1);
  expect(await written()).toEqual([0, true]);
  await live.readAgain();
  expect(await written()).toEqual([0, true]);
  const two = live.own(a);
  two.marks![3] = { mark: "red" };
  live.check(a.id, two);
  await expect(misfit).toHaveText("2 claims do not match the page");
  const [writes, kept] = await written();
  expect(writes).toBeGreaterThan(0);
  expect(kept).toBe(true);
});

test("the line has room for the highest text it can get, at every width", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const live = await openLive(page);
  const slots = Array.from({ length: 13 }, (_, i) => `Claim ${i}.<span class="src-slot"></span>`).join("\n");
  const place = live.own(answers[0]!).claims![4]!.place!;
  live.answer("many", slots);
  const line = bubble(page, "many").locator(".msg-source-note");
  /** The line's height per width, also with wider letters and in another font. */
  const heights = () => line.evaluate((n: HTMLElement) => ([["", "normal"], ["", "0.6px"], ["Arial", "normal"]] as const).flatMap(([fontFamily, letterSpacing]) => Array.from({ length: 401 }, (_, i) => {
    Object.assign(n.style, { fontFamily, letterSpacing, width: `${240 + i}px` });
    const { height } = n.getBoundingClientRect();
    n.removeAttribute("style");
    return height;
  })));
  live.check("many", { state: "running" });
  await expect(line).toHaveAttribute("data-state", "running");
  const before = await heights();
  expect(new Set(before).size).toBeGreaterThan(1);
  for (const count of [0, 1, 2, 9, 10, 13]) {
    live.check("many", { state: "done", marks: Array.from({ length: 13 }, (_, i) => ({ mark: i < count ? "red" : "none" })), claims: Array.from({ length: 13 }, (_, i) => ({ text: `Claim ${i}.`, place })) });
    await expect(line).toHaveText(count === 0 ? /^Checked/ : count === 1 ? /^1 claim does/ : new RegExp(`^${count} claims do`));
    expect([count, await heights()]).toEqual([count, before]);
  }
});

test("a list that says something else now: the focus is on the same card, or else on its answer", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  const live = await openLive(page);
  const a = answers[3]!;
  await mark(page, a, 0).click();
  // Another card than the pressed one, and the first one's text changes.
  await showIn(listed(page, 4)).focus();
  const other = live.own(a);
  other.claims![0]!.place!.around.sentence = "A parcel weighs little.";
  live.check(a.id, other);
  await expect(lit(page).locator("mark")).toHaveText("A parcel weighs little.");
  await expect(showIn(listed(page, 4))).toBeFocused();
  await listed(page, 4).focus();
  live.check(a.id, live.own(a));
  await expect(lit(page).locator("mark")).toHaveText("A parcel weighs at most 20 kilos.");
  await expect(listed(page, 4)).toBeFocused();
  // Its claim has no source any more: the claim stands in the other part of the list.
  const none = live.own(a);
  none.marks![4] = { mark: "none" };
  live.check(a.id, none);
  await expect(listed(page, 4)).toHaveCount(0);
  await expect(page.locator(".src-without")).toBeFocused();
  // And then it has no mark at all.
  none.marks![4] = { mark: "unchecked" };
  live.check(a.id, none);
  await expect(mark(page, a, 4)).toHaveCount(0);
  expect(await focusOf(page)).toBe(`answer ${a.id}`);

  // Two claims share a card, and one of them has no source now: the focus stays on what is left of the card.
  const two = answers[0]!;
  await mark(page, two, 2).click();
  await expect(page.locator('#inspectorSources .src-card[data-claims="[1,2]"]')).toBeFocused();
  const half = live.own(two);
  half.marks![1] = { mark: "none" };
  live.check(two.id, half);
  await expect(page.locator(".src-without li")).toHaveCount(2);
  await expect(listed(page, 2)).toBeFocused();

  // No number is pressed, and a new answer takes the panel over, with a first card of its own.
  await page.reload();
  const again = answers.at(-1)!;
  await expect(page.locator('.msg-source-note[data-state="done"]')).toHaveCount(PARCEL_ANSWERS.length);
  await page.getByRole("button", { name: "Sources", exact: true }).click();
  await showIn(listed(page, 0)).focus();
  live.answer("99999999-0000-4000-8000-000000000001", 'One more answer.<span class="src-slot"></span>');
  live.check("99999999-0000-4000-8000-000000000001", { state: "done", marks: [{ mark: "full", no: 1 }], claims: [live.own(a).claims![1]!] });
  await expect(page.locator("#inspectorSources .src-card")).toHaveCount(1);
  await expect(listed(page, 0).locator("mark")).toHaveText("You may not send live animals or fireworks.");
  expect(await focusOf(page)).toBe(`answer ${again.id}`);
});

// ── The two columns as drawers ──

const COLUMN = { threadsBtn: ".sim-sidebar", sideBtn: ".sim-inspector" } as const;
type DrawerId = keyof typeof COLUMN;
/** How far in the chat can be pressed beside it, in a window of 700 px. */
const BESIDE = { threadsBtn: 650, sideBtn: 50 };
const byKey = (page: Page, id: DrawerId) => page.locator(`#${id}`).press("Enter");
/** The state of the drawers: which is open, what is inert outside it, and what a screen reader calls it. */
const drawersNow = (page: Page) => page.evaluate(() => {
  const open = [...document.querySelectorAll('.drawer-btn[aria-expanded="true"]')].map((n) => n.id);
  const can = (n: Element | null) => !!n && !n.closest("[inert]");
  return {
    open,
    inert: document.querySelectorAll("[inert]").length,
    modal: document.querySelectorAll('[role="dialog"][aria-modal="true"]').length,
    chat: can(document.getElementById("chatInput")),
    header: can(document.querySelector("header a")),
    threads: can(document.getElementById("newThreadBtn")),
    side: can(document.querySelector(".ins-body")),
    dialogs: [...document.querySelectorAll('[role="dialog"], [aria-modal], :is(.sim-sidebar, .sim-inspector)[aria-label]')].map((n) => n.getAttribute("aria-label")),
  };
});
/** No drawer, and everything can be reached again. */
const FREE = { open: [], inert: 0, modal: 0, chat: true, header: true, threads: true, side: true, dialogs: [] };
const holdsFocus = (page: Page, column: string) => page.evaluate((c) => document.querySelector(c)!.contains(document.activeElement), column);

const ISSUE = "<!-- research:jira -->\nABC-1 A parcel is lost";
/** A thread about an issue has agents at work on it. */
const withAgents = (page: Page, threadId: string) =>
  page.route("**/chat/dev-run/by-thread/*", (r) => r.fulfill({ json: { run: { id: "r1", threadId, status: "running", issueKey: "ABC-1" }, handoffs: [{ id: "h1", role: "coder", peerName: "p", status: "working" }], events: [] } }));

test("a press inside a drawer never closes it, whatever becomes of the pressed node", async ({ page }) => {
  const thread = await newThread("runs");
  await sql!`INSERT INTO messages (user_id, bot_name, role, content, thread_id) VALUES (${USER}, ${BOT}, 'user', ${ISSUE}, ${thread})`;
  try {
    await withAgents(page, thread);
    await page.setViewportSize({ width: 1000, height: 800 });
    await open(page, thread);
    const side = page.locator("#sideBtn");
    await side.click();
    for (const [tab, shows] of [["sources", "#inspectorSources"], ["details", "#inspectorDetailsTab"], ["agents", "#inspectorAgents"], ["details", "#inspectorDetailsTab"]] as const) {
      await page.locator(`[data-ins-tab="${tab}"]`).click();
      await expect(page.locator(shows)).toBeVisible();
      expect([tab, (await drawersNow(page)).open]).toEqual([tab, ["sideBtn"]]);
    }
    await page.locator('[data-ins-tab="sources"]').press("Enter");
    await expect(page.locator("#inspectorSources")).toBeVisible();
    expect((await drawersNow(page)).open).toEqual(["sideBtn"]);
    // A press beside it closes it.
    await page.locator(".chat-title").click();
    expect(await drawersNow(page)).toEqual(FREE);

    await page.setViewportSize({ width: 700, height: 800 });
    for (const id of ["threadsBtn", "sideBtn"] as const) {
      await page.locator(`#${id}`).click();
      for (const event of ["click", "pointerdown", "pointerup"]) {
        await page.locator(COLUMN[id]).evaluate((n, on) => {
          document.getElementById("probe")?.remove();
          n.insertAdjacentHTML("afterbegin", '<button id="probe" style="position:relative;z-index:9">Again</button>');
          document.getElementById("probe")!.addEventListener(on, (e) => { (e.currentTarget as HTMLElement).outerHTML = '<button id="probe" class="new">Again</button>'; });
        }, event);
        await page.locator("#probe").click();
        await expect(page.locator("#probe")).toHaveClass("new");
        expect([id, event, (await drawersNow(page)).open]).toEqual([id, event, [id]]);
      }
      // Text that is marked from inside the drawer and out of it.
      const from = (await page.locator("#probe").boundingBox())!;
      await page.mouse.move(from.x + 5, from.y + 5);
      await page.mouse.down();
      await page.mouse.move(BESIDE[id], 500, { steps: 4 });
      await page.mouse.up();
      expect([id, "drag", (await drawersNow(page)).open]).toEqual([id, "drag", [id]]);
      await page.mouse.click(BESIDE[id], 500);
      expect([id, await drawersNow(page)]).toEqual([id, FREE]);
    }
    await page.locator("#threadsBtn").click();
    await goTo(page, "answered");
    expect(await drawersNow(page)).toEqual(FREE);
  } finally {
    await sql!`DELETE FROM messages WHERE thread_id = ${thread}`;
    await sql!`DELETE FROM threads WHERE id = ${thread}`;
  }
});

for (const [who, width, id, first, name] of [
  ["an admin", 1000, "sideBtn", "Details", "Details"],
  ["an admin", 390, "sideBtn", "Details", "Details"],
  ["an admin", 390, "threadsBtn", null, "Threads"],
  ["a teammate", 1000, "sideBtn", "Kilder", "Kilder"],
  ["a teammate", 768, "threadsBtn", null, "Samtaler"],
] as const) {
  test(`a drawer opened with the keyboard, ${who} at ${width} px, #${id}: it has the focus, Tab stays in it, and Escape goes back`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openAnswered(page, who === "a teammate" ? NAIS_BASE : BASE);
    const toggle = page.locator(`#${id}`);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    for (const key of ["Enter", "Space"]) {
      await toggle.press(key);
      await expect(page.getByRole("dialog", { name, exact: true })).toBeVisible();
      expect(await holdsFocus(page, COLUMN[id])).toBe(true);
      if (first) expect(await page.evaluate(() => document.activeElement!.textContent!.trim())).toBe(first);
      expect(await drawersNow(page)).toEqual({
        open: [id], inert: expect.any(Number), modal: 1, chat: false, header: false, threads: id === "threadsBtn", side: id === "sideBtn", dialogs: [name],
      });
      for (const step of ["Tab", "Shift+Tab"]) {
        for (let n = 0; n < 12; n++) {
          await page.keyboard.press(step);
          const at = await page.evaluate((c) => {
            const a = document.activeElement!;
            return a === document.body || document.querySelector(c)!.contains(a) ? "" : a.id || a.className;
          }, COLUMN[id]);
          expect([step, n, at]).toEqual([step, n, ""]);
        }
      }
      await page.keyboard.press("Escape");
      await expect(toggle).toBeFocused();
      expect(await drawersNow(page)).toEqual(FREE);
    }
    expect(await page.evaluate(() => document.querySelector(".sim-layout")!.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
}

test("a drawer opened with a press leaves the chat within reach and the focus on its button, which closes it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openAnswered(page);
  for (const id of ["threadsBtn", "sideBtn"] as const) {
    await page.locator(`#${id}`).click();
    expect(await drawersNow(page)).toEqual({ ...FREE, open: [id] });
    await expect(page.locator(`#${id}`)).toBeFocused();
    // By key: the drawer lies over its button.
    await page.keyboard.press("Enter");
    expect([await drawersNow(page), await focusNow(page)]).toEqual([FREE, id]);
  }
});

test("each way a drawer opened with the keyboard can close gives everything back", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 800 });
  await openAnswered(page);
  for (const id of ["threadsBtn", "sideBtn"] as const) {
    for (const [way, shut] of [
      ["Escape", () => page.keyboard.press("Escape")],
      ["Escape with nothing focused", async () => { await page.evaluate(() => (document.activeElement as HTMLElement).blur()); await page.keyboard.press("Escape"); }],
      ["a press beside it", () => page.mouse.click(BESIDE[id], 500)],
    ] as const) {
      await byKey(page, id);
      expect([id, way, (await drawersNow(page)).chat]).toEqual([id, way, false]);
      await shut();
      expect([id, way, await drawersNow(page), await focusNow(page)]).toEqual([id, way, FREE, id]);
    }
  }

  // A thread that is picked, and one that is made: the window for it lies over the drawer.
  await byKey(page, "threadsBtn");
  await goTo(page, "answered");
  expect([await drawersNow(page), await focusNow(page)]).toEqual([FREE, "threadsBtn"]);
  await expect(page.locator('.msg-source-note[data-state="done"]')).toHaveCount(PARCEL_ANSWERS.length);
  await byKey(page, "threadsBtn");
  await page.locator("#newThreadBtn").press("Enter");
  await expect(page.locator("#threadModalName")).toBeFocused();
  await page.locator("#threadModalName").fill("x");
  await page.locator("#threadModalCancel").press("Enter");
  await expect(page.locator("#threadModalBackdrop")).toBeHidden();
  expect((await drawersNow(page)).open).toEqual(["threadsBtn"]);
  await page.keyboard.press("Escape");
  expect([await drawersNow(page), await focusNow(page)]).toEqual([FREE, "threadsBtn"]);

  // Another user, chosen in the drawer: it stays open, and closes as before.
  await byKey(page, "threadsBtn");
  await page.locator("#userSelector").evaluate((n: HTMLSelectElement) => { n.append(new Option("Somebody", "e2e-panel-other")); n.value = "e2e-panel-other"; n.dispatchEvent(new Event("change")); });
  await expect(page.locator(".msg-bot")).toHaveCount(0);
  expect(await drawersNow(page)).toMatchObject({ open: ["threadsBtn"], chat: false, threads: true });
  await page.keyboard.press("Escape");
  expect(await drawersNow(page)).toEqual(FREE);
});

test("a thread made from the drawer closes it, as one that is picked does", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 800 });
  await openAnswered(page);
  const drawer = page.locator("#threadsBtn");
  const name = page.locator("#threadModalName");
  const backdrop = page.locator("#threadModalBackdrop");
  // What a pick does, opened with the key and with the mouse.
  const picked: Record<string, string> = {};
  for (const by of ["key", "mouse"]) {
    if (by === "key") await byKey(page, "threadsBtn");
    else await drawer.click();
    await goTo(page, "answered");
    picked[by] = await focusNow(page);
  }
  expect(picked.key).toBe("threadsBtn");
  const start = async (by: string, called: string) => {
    if (by === "key") {
      await byKey(page, "threadsBtn");
      await page.locator("#newThreadBtn").press("Enter");
    } else {
      await drawer.click();
      await page.locator("#newThreadBtn").click();
    }
    await expect(name).toBeFocused();
    await name.fill(called);
  };
  try {
    for (const [by, how, made] of [
      ["key", "enter in the name", () => name.press("Enter")],
      ["key", "enter on create", () => page.locator("#threadModalSave").press("Enter")],
      ["mouse", "a press on create", () => page.locator("#threadModalSave").click()],
    ] as const) {
      const called = `made ${by} ${how}`;
      await start(by, called);
      await made();
      await expect(page.locator(".chat-title")).toContainText(called);
      expect([how, await drawersNow(page)]).toEqual([how, FREE]);
      // The browser takes the focus from a hidden button with its next frame.
      await expect.poll(async () => [how, await focusNow(page)]).toEqual([how, picked[by]]);
      expect([how, (await tabs(page, "Tab", "chatInput")).at(-1)]).toEqual([how, "chatInput"]);
    }
    // One that could not be made, and one that is given up, leave the drawer as it was.
    const made = /\/chat\/threads$/;
    page.on("dialog", (d) => void d.accept());
    await page.route(made, (r) => r.fulfill({ json: { error: "no" } }));
    await start("key", "never");
    const alerted = page.waitForEvent("dialog");
    await name.press("Enter");
    await alerted;
    await expect(backdrop).toBeVisible();
    expect((await drawersNow(page)).open).toEqual(["threadsBtn"]);
    await backdrop.click({ position: { x: 5, y: 5 } });
    await expect(backdrop).toBeHidden();
    expect((await drawersNow(page)).open).toEqual(["threadsBtn"]);
    await page.keyboard.press("Escape");
    expect([await drawersNow(page), await focusNow(page)]).toEqual([FREE, "threadsBtn"]);
  } finally {
    await sql!`DELETE FROM threads WHERE user_id = ${USER} AND name LIKE 'made %'`;
  }
});

for (const [width, by] of [[700, "key"], [700, "mouse"], [1440, "key"], [1440, "mouse"]] as const) {
  test(`the window for a new thread given up, at ${width} px by ${by}: the focus goes back to the button that opened it`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openAnswered(page);
    const opener = page.locator("#newThreadBtn");
    const backdrop = page.locator("#threadModalBackdrop");
    if (width === 700) await (by === "key" ? byKey(page, "threadsBtn") : page.locator("#threadsBtn").click());
    const before = await drawersNow(page);
    for (const [way, shut] of [
      ["a press beside it", () => backdrop.click({ position: { x: 5, y: 5 } })],
      ["Cancel", () => (by === "key" ? page.locator("#threadModalCancel").press("Enter") : page.locator("#threadModalCancel").click())],
      ["the cross", () => (by === "key" ? page.locator("#threadModalClose").press("Enter") : page.locator("#threadModalClose").click())],
    ] as const) {
      await (by === "key" ? opener.press("Enter") : opener.click());
      await expect(page.locator("#threadModalName")).toBeFocused();
      await shut();
      await expect(backdrop).toBeHidden();
      // The browser takes the focus from a hidden control with its next frame.
      await page.waitForTimeout(50);
      expect([way, await focusNow(page), await drawersNow(page)]).toEqual([way, "newThreadBtn", before]);
    }
    // The keyboard goes on from there, to the first thread.
    await page.keyboard.press("Tab");
    expect(await holdsFocus(page, COLUMN.threadsBtn)).toBe(true);
  });
}

test("the window for a new thread takes the focus from nothing that has it since", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await openAnswered(page);
  const opener = page.locator("#newThreadBtn");
  const backdrop = page.locator("#threadModalBackdrop");
  const cross = page.locator("#threadModalClose");
  const box = page.locator("#chatInput");
  // The answer to «Create», when the test lets it come.
  let held: Route | undefined;
  await page.route(/\/chat\/threads$/, (r) => { held = r; });
  const create = async (name: string) => {
    held = undefined;
    await opener.click();
    await page.locator("#threadModalName").fill(name);
    await page.locator("#threadModalSave").click();
    await expect.poll(() => !!held).toBe(true);
  };
  const comes = async () => {
    const answer = page.waitForResponse(/\/chat\/threads$/);
    await held!.continue();
    await (await answer).finished();
    // It is drawn as soon as it is parsed.
    await page.waitForTimeout(100);
  };
  try {
    await opener.click();
    await box.focus();
    await cross.dispatchEvent("click");
    await expect(backdrop).toBeHidden();
    expect(await focusNow(page)).toBe("chatInput");

    // Given up, and the reader writes when the thread is there after all.
    await create("made late");
    await cross.click();
    await box.click();
    await comes();
    await expect(page.locator(".thread-item", { hasText: "made late" })).toBeVisible();
    await expect(page.locator(".chat-title")).toContainText("answered");
    expect(await focusNow(page)).toBe("chatInput");

    // Another user is chosen meanwhile, so the thread is not: the window goes, and gives back only what it had.
    const user = (id: string) => page.locator("#userSelector").evaluate((n: HTMLSelectElement, to) => { n.append(new Option(to, to)); n.value = to; n.dispatchEvent(new Event("change")); }, id);
    await create("made for one user");
    await user("e2e-panel-other");
    await comes();
    await expect(backdrop).toBeHidden();
    expect(await focusNow(page)).toBe("newThreadBtn");
    await user(USER);
    await expect(page.locator(".thread-item").first()).toBeVisible();
    await create("made for another user");
    await cross.click();
    await user("e2e-panel-other");
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await comes();
    expect(await focusNow(page)).toBe("nothing");
  } finally {
    await sql!`DELETE FROM threads WHERE user_id = ${USER} AND name LIKE 'made %'`;
  }
});

test("a window dragged wider with a drawer open gives everything back, and the focus stays in the column", async ({ page }) => {
  // The page hears of a new width with the next frame.
  const drag = async (width: number) => {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };
  await drag(700);
  await openAnswered(page);
  // The list of threads stands beside the chat from 800 px, the side column from 1100.
  for (const [id, still, wide] of [["threadsBtn", 799, 800], ["threadsBtn", 700, 1200], ["sideBtn", 1099, 1100]] as const) {
    for (const how of ["key", "press"] as const) {
      await drag(700);
      if (how === "key") await byKey(page, id);
      else await page.locator(`#${id}`).click();
      await drag(still);
      expect([id, how, await drawersNow(page)]).toMatchObject([id, how, { open: [id], chat: how === "press" }]);
      await drag(wide);
      await expect(page.locator(`#${id}`)).toHaveAttribute("aria-expanded", "false");
      expect([id, how, wide, await drawersNow(page)]).toEqual([id, how, wide, FREE]);
      if (how === "key") expect([id, wide, await holdsFocus(page, COLUMN[id])]).toEqual([id, wide, true]);
      await drag(700);
      expect([id, how, "back", await drawersNow(page)]).toEqual([id, how, "back", FREE]);
    }
  }
});

test("the page opened over a drawer: what is inert follows the one on top", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await openAnswered(page);
  const shown = () => page.evaluate(() => ["#chatInput", "#newThreadBtn", ".ins-body", ".src-back"].filter((q) => !document.querySelector(q)!.closest("[inert]")));
  const card = showIn(listed(page, 2));
  for (const last of ["Escape", "wide"] as const) {
    await byKey(page, "sideBtn");
    await page.locator('[data-ins-tab="sources"]').press("Enter");
    await card.press("Enter");
    await markedPlace(page);
    expect(await shown()).toEqual([".src-back"]);
    await expect(page.locator('[role="dialog"][aria-modal="true"]')).toHaveCount(1);
    if (last === "Escape") {
      await page.getByRole("button", { name: "Back to the answer" }).press("Enter");
      await expect(card).toBeFocused();
      expect(await shown()).toEqual([".ins-body", ".src-back"]);
      expect((await drawersNow(page)).dialogs).toEqual(["Details"]);
      await page.keyboard.press("Escape");
      await expect(page.locator("#sideBtn")).toBeFocused();
    } else {
      await page.setViewportSize({ width: 1200, height: 800 });
      await expect(page.locator("#sideBtn")).toHaveAttribute("aria-expanded", "false");
    }
    expect(await drawersNow(page)).toEqual(FREE);
  }
});

test("a chosen answer stays when a new one comes, and the answer never moves", async ({ page }) => {
  await open(page, await newThread("two"));
  await expect(page.locator(".ins-tab")).toHaveText(["Details", "Sources"]);
  await page.getByRole("button", { name: "Sources" }).click();
  await expect(page.locator("#inspectorSources")).toContainText("The places in the wiki that the answers rest on will be shown here.");
  let release!: () => void;
  const hold = () => {
    const held = new Promise<void>((r) => (release = r));
    model!.gate = (r) => (r.kind === "answer" ? undefined : held);
  };
  try {
    hold();
    await ask(page, PARCEL_ANSWERS[0]!.question);
    await expect(page.locator("#inspectorSources")).toContainText("Checking the answer against the wiki …");
    release();
    await expect(page.locator(".src-misfit")).toHaveText("1 claim does not match the page");
    // Not pressed yet: a new answer takes the panel over.
    hold();
    await ask(page, PARCEL_ANSWERS[4]!.question);
    await expect(page.locator("#inspectorSources")).toContainText("Checking the answer against the wiki …");
    release();
    await expect(page.locator("#inspectorSources .src-card")).toHaveCount(2);
    await expect(page.locator(".src-for")).toHaveText(`Answer to: ${PARCEL_ANSWERS[4]!.question}`);

    await page.locator(".src-misfit").click();
    await expect(page.locator("#inspectorSources .src-card").first()).toHaveClass(/is-red.*is-on/);
    await expect(lit(page)).toContainText(/The answer says After two weeks you pay 50 % more\.\s*The page says When/);
    hold();
    await ask(page, PARCEL_ANSWERS[5]!.question);
    await expect(page.locator('.msg-source-note[data-state="running"]')).toHaveCount(1);
    // The turn itself still draws a little after its answer: what it used, and the model's name.
    // A line under it that grows when the check ends must not lift it either.
    await page.addStyleTag({ content: '.msg-source-note[data-state="done"] { padding-bottom: 60px; }' });
    await page.locator("#chatMessages").evaluate((n) => { n.scrollTop = n.scrollHeight; });
    const tops = () => page.locator(".msg-bot").evaluateAll((all) => all.map((n) => n.getBoundingClientRect().top).join());
    let before = "";
    await expect.poll(async () => { const was = before; before = await tops(); return was === before; }, { intervals: [300] }).toBe(true);
    release();
    await expect(page.locator('.msg-source-note[data-state="done"]')).toHaveCount(3);
    expect(await tops()).toBe(before);
    await expect(page.locator(".src-for")).toHaveText(`Answer to: ${PARCEL_ANSWERS[0]!.question}`);
  } finally {
    model!.gate = null;
    release();
  }
  await page.reload();
  await expect(page.locator('.msg-source-note[data-state="done"]')).toHaveCount(3);
  await page.getByRole("button", { name: "Sources" }).click();
  await expect(page.locator(".src-for")).toHaveText(`Answer to: ${PARCEL_ANSWERS[5]!.question}`);
});

test("a narrow window: the card under its paragraph, the page over the chat, and a clean copy", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openAnswered(page);
  const wide = (sel: string) => page.locator(sel).evaluate((n) => n.getBoundingClientRect().width);
  expect(await wide("#chatInput")).toBeGreaterThan(260);
  const body = (a: Answer) => bubble(page, a.id).locator(".msg-body");
  const html = await body(answers[1]!).evaluate((n) => n.innerHTML);
  const text = (a: Answer) => body(a).evaluate((n) => { getSelection()!.selectAllChildren(n); return getSelection()!.toString(); });
  for (const a of answers) {
    const copied = (await text(a)).replace(/\n+/g, "\n");
    expect(copied).not.toContain("?");
    for (const [i, c] of a.claims.entries()) {
      if (c.mark === "opens") continue;
      const button = mark(page, a, i);
      await button.scrollIntoViewIfNeeded();
      await button.click();
      const card = page.locator(".msg-body .is-inline");
      await expect(card).toHaveCount(1);
      await expect(card).toBeFocused();
      if (numbered(c)) expect(letters((await card.locator("mark").allTextContents()).join(""))).toBe(letters(c.place!.row ? c.place!.row.cells.map((t) => plainText(t)).join("") : c.place!.around.sentence));
      else await expect(card.locator("li")).toHaveText(c.text);
      // Under the paragraph: nothing of the claim's own line stands below the card.
      const box = (await card.boundingBox())!;
      expect(box.y).toBeGreaterThan((await button.boundingBox())!.y);
      expect((await text(a)).replace(/\n+/g, "\n")).toBe(copied);
      await expect(button).toBeInViewport();
      await expect(card.locator(numbered(c) ? "mark" : "li").first()).toBeInViewport();
      await page.keyboard.press("Escape");
    }
  }
  expect(await body(answers[1]!).evaluate((n) => n.innerHTML)).toBe(html);

  // A number pressed while a card is open above it stays under the finger.
  await page.setViewportSize({ width: 390, height: 1100 });
  const lower = mark(page, answers[2]!, 2);
  await mark(page, answers[2]!, 0).click();
  await scrollChat(page, "near", lower);
  const stood = (await chatAt(page, lower)).y;
  await lower.click();
  await expect(page.locator(".is-inline")).toContainText("rings the bell twice");
  // The browser scrolls by whole pixels, and the lines are parts of one high.
  expect(Math.abs((await chatAt(page, lower)).y - stood)).toBeLessThan(3);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 800 });

  const a = answers[3]!;
  await mark(page, a, 1).click();
  await page.locator(".is-inline").getByRole("button", { name: /Show the place/ }).click();
  expect((await markedPlace(page)).text).toBe("You may not send live animals or fireworks.");
  const over = page.getByRole("dialog");
  expect(await over.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 800 });
  const back = over.getByRole("button", { name: "Back to the answer" });
  await expect(back).toBeFocused();
  // Nothing behind the page can be reached.
  expect(await page.evaluate(() => { document.getElementById("chatInput")!.focus(); return document.activeElement!.id; })).not.toBe("chatInput");
  await back.click();
  await expect(over).toHaveCount(0);
  await expect(page.locator(".is-inline").getByRole("button", { name: /Show the place/ })).toBeFocused();
});

test("a teammate on the shared instance: the sources alone beside the chat, in Norwegian", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnswered(page, NAIS_BASE);
  await expect(page.locator("#inspectorSources h3")).toHaveText("Kilder");
  await expect(page.locator(":is(.ins-tab, #inspectorDetailsTab, #inspectorAgents):visible")).toHaveCount(0);
  const a = answers[1]!;
  const country = a.claims.findIndex((c) => c.text.startsWith("A desk in the country"));
  await expect(mark(page, a, country)).toHaveAccessibleName(/^Kilde \d: siden Where the desks are, avsnittet In the country$/);
  await mark(page, a, country).click();
  await lit(page).getByRole("button", { name: "Vis stedet på siden" }).click();
  expect((await markedPlace(page)).under).toBe("In the country");
  await page.getByRole("button", { name: "Alle kilder" }).click();
  await expect(lit(page)).toBeVisible();

  // An answer that comes now: the way to the agents of a thread with an issue is there but not shown.
  const thread = await newThread("new here");
  await sql!`INSERT INTO messages (user_id, bot_name, role, content, thread_id) VALUES (${USER}, ${BOT}, 'user', ${ISSUE}, ${thread})`;
  await withAgents(page, thread);
  await open(page, thread, NAIS_BASE);
  await ask(page, PARCEL_ANSWERS[4]!.question);
  await expect(page.locator('.msg-source-note[data-state="done"]')).toHaveCount(1);
  await expect(page.locator(".dev-run-open")).toHaveCount(1);
  await expect(page.locator(".dev-run-open").filter({ visible: true })).toHaveCount(0);

  await openAnswered(page, NAIS_BASE);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByRole("button", { name: "Kilder", exact: true }).click();
  await expect(page.locator("#inspectorSources .src-head")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(page.locator("#inspectorSources")).toBeHidden();
  await page.getByRole("button", { name: "Samtaler" }).click();
  await expect(page.locator(".thread-item.active")).toBeInViewport();
});

// A phone lays out what is fixed as wide as the page, so a page that is too wide cuts the one over the chat. Only `isMobile` shows it.
test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const LONG_BOTS = ["customs-and-import-helper-for-parcels-that-come-from-abroad-by-sea-or-by-air", "delivery-route-planner"];
  /** Two more bots, one with a name longer than a row. */
  const threeBots = (page: Page) => page.route(/\/chat\/bots$/, async (route) => {
    const response = await route.fetch();
    const list = await response.json() as { bots: { name: string }[] };
    await route.fulfill({ response, json: { ...list, bots: [...list.bots, ...LONG_BOTS.map((name) => ({ ...list.bots[0]!, name }))] } });
  });
  /** How wide the page is, and what is fixed over it. */
  const widths = (page: Page) => page.evaluate(() => {
    const cover = document.body.appendChild(document.createElement("div"));
    cover.style.cssText = "position: fixed; inset: 0; visibility: hidden";
    const fixed = cover.getBoundingClientRect().width;
    cover.remove();
    return [innerWidth, document.documentElement.scrollWidth, fixed];
  });

  for (const [who, base, width] of [["a teammate", NAIS_BASE, 390], ["an instance with no roles and three bots", BASE, 360]] as const) {
    test(`the chat and the page over it are as wide as the screen at every moment, for ${who}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      if (base === BASE) await threeBots(page);
      await open(page, await newThread(`phone ${width}`), base);
      const fits = [width, width, width];
      const seen: Record<string, number[]> = { idle: await widths(page) };
      const status = page.locator("#agentStatus");
      const done = page.locator('.msg-source-note[data-state="done"]');
      await ask(page, PARCEL_ANSWERS[4]!.question);
      await expect(done).toHaveCount(1, { timeout: 20_000 });
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      try {
        model!.gate = () => held;
        await ask(page, PARCEL_ANSWERS[5]!.question);
        await expect(status).toHaveClass(/working/);
        await expect(status).toContainText("Calling");
        seen.working = await widths(page);
        await page.locator(".msg-bot .src-slot button").first().click();
        await page.locator(".is-inline .src-open").click();
        await expect(marks(page).first()).toBeInViewport();
        const place = async () => [await over(page).boundingBox(), await page.locator(".src-over iframe").evaluate((n) => n.clientWidth)];
        expect(await place()).toEqual([{ x: 0, y: 0, width, height: 844 }, width]);
        release();
        await expect(done).toHaveCount(2);
        await expect(status).not.toHaveClass(/working/);
        // The status still names the model.
        await expect(status).toContainText("(m)");
        seen.done = await widths(page);
        expect(await place()).toEqual([{ x: 0, y: 0, width, height: 844 }, width]);
      } finally {
        model!.gate = null;
        release();
      }
      expect(seen).toEqual({ idle: fits, working: fits, done: fits });
    });
  }

  for (const [who, base, links] of [["a teammate", NAIS_BASE, 2], ["an instance with no roles", BASE, 10]] as const) {
    test(`everything in the header can be reached, and its menus are whole, for ${who}`, async ({ page }) => {
      await threeBots(page);
      await open(page, answered, base);
      await expect(page.locator(".bot-pill")).toHaveCount(3);
      expect(await page.locator("header a.nav-link").count()).toBeGreaterThanOrEqual(links);
      // Letters are wider on some machines, and a tool can have any name.
      await page.addStyleTag({ content: "* { letter-spacing: 0.5px; }" });
      await page.evaluate(() => (window as unknown as { updateAgentStatus(s: object): void }).updateAgentStatus({ phase: "read_a_page_of_the_parcel_service_rules_and_tariffs" }));
      // At some of these «Tools» would start a row, and its menu be cut, if it did not keep to the end.
      for (const width of [390, 360, 485, 768, 860, 950, 1024]) {
        await page.setViewportSize({ width, height: 844 });
        /** What of these is cut at an edge or lies under something else. */
        const outOfReach = (what: string) => page.locator(what).evaluateAll((all, w) => all.filter((n) => n.checkVisibility()).filter((n) => {
          const r = n.getBoundingClientRect();
          return r.left < 0 || r.right > w || r.bottom > innerHeight || !n.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        }).map((n) => n.textContent), width);
        expect([await widths(page), await outOfReach("header :is(a, button, summary)")]).toEqual([[width, width, width], []]);
        for (const [opener, items] of [["#themeToggle", ".theme-menu-item"], ["header summary", ".nav-dropdown-item"]] as const) {
          if (!(await page.locator(opener).count())) continue;
          await page.locator(opener).click();
          await expect(page.locator(items).first()).toBeVisible();
          expect([width, opener, await outOfReach(items)]).toEqual([width, opener, []]);
          await page.locator(opener).click();
        }
      }
    });
  }

  test("the header takes no more rows than it needs, and the menu of «Tools» opens at its button", async ({ page }) => {
    await threeBots(page);
    await open(page, answered);
    await expect(page.locator(".bot-pill")).toHaveCount(3);
    await page.locator("header summary").click();
    await expect(page.locator(".nav-dropdown-item").first()).toBeVisible();
    /** What is wrong with the header at this width. A phone's own `innerWidth` grows with a page that is too wide. */
    const faults = (width: number) => page.evaluate((width) => {
      const box = (what: string) => document.querySelector(what)!.getBoundingClientRect();
      const [title, links, bots, button, menu] = ["header h1", "header nav", ".bot-selector", "header summary", ".nav-dropdown-panel"].map(box) as [DOMRect, DOMRect, DOMRect, DOMRect, DOMRect];
      const pills = [...document.querySelectorAll<HTMLElement>(".bot-pill")];
      const beside = (a: DOMRect, b: DOMRect) => a.top < b.bottom && b.top < a.bottom;
      const linkRows = new Set([...document.querySelectorAll("header nav > .nav-link, header summary")].map((n) => Math.round(n.getBoundingClientRect().top / 8))).size;
      const wide = width >= 768;
      const found: Record<string, boolean> = {
        "the menu is not at its button": menu.left >= button.right || menu.right <= button.left || Math.abs(menu.top - button.bottom) > 12,
        "the menu is cut": menu.left < 0 || menu.right > width,
        "«Tools» is not at the end of its row": Math.abs(links.right - button.right) > 1,
        "the title has a row of its own": wide && !beside(title, links),
        "the links have more than two rows": wide && linkRows > 2,
        "one bot has a row of its own": wide && pills.length === 1 && !beside(links, bots),
        "the links do not have the whole row": width <= 430 && (beside(title, links) || links.left !== title.left),
        "the bots do not start where the title does": !beside(links, bots) && bots.left !== title.left,
        "the rows stand far apart": !beside(links, bots) && bots.top - links.bottom > 10,
        "a short name is cut": pills.some((p) => p.textContent!.length < 30 && p.scrollWidth > p.clientWidth),
        "a name is cut without a sign": pills.some((p) => p.scrollWidth > p.clientWidth && getComputedStyle(p).textOverflow !== "ellipsis"),
        "«Tools» stands away from the other links": width === 1099 && (linkRows > 1 || button.left - box("header nav > a:nth-last-of-type(1)").right > 24),
      };
      return Object.keys(found).filter((k) => found[k]);
    }, width);
    const seen: string[] = [];
    for (const bots of [3, 1]) {
      if (bots === 1) await page.locator(".bot-pill").evaluateAll((all) => all.slice(1).forEach((n) => n.remove()));
      // Letters are wider on some machines.
      for (const spacing of [0, 0.6]) {
        await page.addStyleTag({ content: `* { letter-spacing: ${spacing}px; }` });
        for (const width of [320, 390, 430, 700, 768, 820, 1000, 1099]) {
          await page.setViewportSize({ width, height: 844 });
          seen.push(...(await faults(width)).map((f) => `${bots} bots, ${width} px, letters +${spacing}: ${f}`));
        }
      }
    }
    expect(seen).toEqual([]);
  });
});

test("a window dragged from 1440 to 390 and back keeps the card that is open", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnswered(page);
  const a = answers[2]!;
  await mark(page, a, a.claims.findIndex((c) => c.mark === "red")).click();
  await expect(lit(page)).toContainText("The driver rings the bell twice.");
  const widths = [...Array.from({ length: 15 }, (_, i) => 1440 - i * 75), 390];
  for (const width of [...widths, ...widths.toReversed()]) {
    await page.setViewportSize({ width, height: 900 });
    const shown = page.locator(width < 1100 ? ".msg-body .is-inline" : "#inspectorSources .src-card.is-on");
    await expect(shown).toBeVisible();
    await expect(shown).toContainText("The driver rings the bell twice.");
    await expect(page.locator(".is-inline")).toHaveCount(width < 1100 ? 1 : 0);
    expect(await page.locator("#chatInput").evaluate((n) => n.getBoundingClientRect().width)).toBeGreaterThan(250);
    expect(await page.evaluate(() => document.querySelector(".sim-layout")!.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
  await expect(lit(page)).toBeFocused();
});

// ── The text at the top edge of what the reader sees ──

type Card = "above" | "across" | "on" | "none";
/** Puts the open card there, and holds on to the first letter below the top edge that is no part of it. */
async function readFrom(page: Page, a: Answer, card: Card): Promise<() => Promise<number>> {
  await bubble(page, a.id).evaluate((node, card) => {
    const chat = document.getElementById("chatMessages")!;
    const box = document.querySelector(".is-inline")?.getBoundingClientRect();
    const top = chat.getBoundingClientRect().top;
    if (box) chat.scrollTop += card === "above" ? box.bottom - top + 15 : card === "across" ? (box.top + box.bottom) / 2 - top : box.top - top - 100;
    // With no card: a line in the middle of the answer.
    else chat.scrollTop += node.getBoundingClientRect().top - top + 120;
    const now = document.querySelector(".is-inline")?.getBoundingClientRect();
    const is = !now ? "none" : now.bottom <= top ? "above" : now.top < top ? "across" : "on";
    if (is !== card) throw new Error(`the card is ${is}, not ${card}`);
    for (let y = top + 1; y < top + chat.clientHeight; y += 2) {
      const at = document.caretPositionFromPoint(chat.getBoundingClientRect().left + 60, y);
      const text = at?.offsetNode;
      if (!(text instanceof Text) || at!.offset >= text.data.length || !text.data[at!.offset]!.trim() || text.parentElement!.closest(".is-inline, .msg-source-note, .msg-head")) continue;
      const range = document.createRange();
      range.setStart(text, at!.offset);
      range.setEnd(text, at!.offset + 1);
      if (range.getBoundingClientRect().top < top - 25) continue;
      Object.assign(window, { heldLetter: range });
      return;
    }
    throw new Error("no text on the screen");
  }, card);
  return () => page.evaluate(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return (window as unknown as { heldLetter: Range }).heldLetter.getBoundingClientRect().top;
  });
}

for (const width of [390, 1000]) {
  test(`a check that changes above, on or below what is read moves no text, at ${width} px`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 600 });
    const live = await openLive(page);
    const a = answers[3]!;
    const own = live.own(a);
    /** The card says less, more and nothing; and only the line under the answer is another. */
    const lower = live.own(a);
    lower.claims![0]!.place = live.own(answers[4]!).claims![0]!.place;
    const higher = live.own(a);
    higher.marks![0] = { mark: "half", no: 1 };
    higher.claims![0]!.place!.missing = ["twenty", "a word that takes the card another line and one more line after that"];
    const line = live.own(a);
    line.marks![5] = { mark: "red" };
    const moved: string[] = [];
    // Every new read waits for a new connection, two seconds: a few of the cases are enough.
    for (const how of width === 390 ? ["told", "read"] as const : ["told"] as const) {
      let next: Check | undefined;
      await page.unroute(/\/messages\?thread=/);
      await page.route(/\/messages\?thread=/, async (r) => {
        const response = await r.fetch();
        const json = await response.json() as { messages: { id: string; sourceCheck?: Check }[] };
        for (const m of json.messages) if (m.id === a.id && next) m.sourceCheck = next;
        await r.fulfill({ response, json });
      });
      const change = async (check: Check) => {
        if (how === "told") return live.check(a.id, check);
        next = check;
        await live.readAgain();
      };
      for (const card of ["above", "across", "on", "none"] as const) {
        for (const [what, check] of [["goes", FAILED], ["lower", lower], ["higher", higher], ["line", line], ["page goes", FAILED]] as const) {
          if (what === "page goes" && card === "none") continue;
          if (how === "read" && !["above goes", "across higher", "on page goes"].includes(`${card} ${what}`)) continue;
          live.check(a.id, own);
          await expect(mark(page, a, 0)).toHaveCount(1);
          if (card !== "none") {
            await mark(page, a, 0).click();
            await expect(page.locator(".is-inline mark")).toHaveText("A parcel weighs at most 20 kilos.");
          }
          const at = await readFrom(page, a, card);
          if (what === "page goes") {
            await showIn(page.locator(".is-inline")).dispatchEvent("click");
            await markedPlace(page);
          }
          const before = await at();
          await change(check);
          await expect(bubble(page, a.id).locator(".msg-source-note")).toHaveAttribute("data-state", check.state);
          if (what === "line") await expect(bubble(page, a.id).locator(".src-misfit")).toHaveCount(1);
          const by = (await at()) - before;
          if (Math.abs(by) > 1) moved.push(`${how}, card ${card}, ${what}: ${Math.round(by)} px`);
          live.check(a.id, own);
          await page.keyboard.press("Escape");
          if (await page.locator(".is-inline").count()) await page.locator(".is-inline .src-shut").click();
        }
      }
    }
    expect(moved).toEqual([]);

    // The reader's own key, with no mark on the screen: the question under the answer is what is read.
    await page.setViewportSize({ width, height: width === 390 ? 340 : 280 });
    await mark(page, a, 0).click();
    await page.locator("#chatMessages").evaluate((chat, id) => { chat.scrollTop += document.querySelector(`[data-msg-id="${id}"]`)!.nextElementSibling!.getBoundingClientRect().top - chat.getBoundingClientRect().top; }, a.id);
    expect(await page.locator("#chatMessages").evaluate((chat) => [...chat.querySelectorAll(".src-slot")].filter((n) => { const [b, c] = [n.getBoundingClientRect(), chat.getBoundingClientRect()]; return b.bottom > c.top && b.top < c.bottom; }).length)).toBe(0);
    const question = bubble(page, a.id).locator("xpath=following-sibling::*[1]");
    // Nothing has the focus, so nothing is given back that has to be in view.
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    const stood = await question.evaluate((n) => n.getBoundingClientRect().top);
    await page.keyboard.press("Escape");
    await expect(page.locator(".is-inline")).toHaveCount(0);
    expect(await question.evaluate((n) => n.getBoundingClientRect().top)).toEqual(same(stood));
    await page.setViewportSize({ width, height: 600 });

    // At the end of the list: the card of the last answer goes above what is read.
    const last = answers.at(-1)!;
    await page.unroute(/\/messages\?thread=/);
    await page.setViewportSize({ width, height: width === 390 ? 400 : 320 });
    const atEnd = () => page.locator("#chatMessages").evaluate((n) => n.scrollHeight - n.scrollTop - n.clientHeight);
    await mark(page, last, 0).click();
    await page.locator("#chatMessages").evaluate((n) => { n.scrollTop = n.scrollHeight; });
    expect(await page.locator(".is-inline").evaluate((n) => n.getBoundingClientRect().bottom < document.getElementById("chatMessages")!.getBoundingClientRect().top)).toBe(true);
    const slot = bubble(page, last.id).locator(".src-slot").last();
    const was = await slot.evaluate((n) => n.getBoundingClientRect().top);
    live.check(last.id, FAILED);
    await expect(page.locator(".is-inline")).toHaveCount(0);
    expect(await slot.evaluate((n) => n.getBoundingClientRect().top)).toEqual(same(was));
    expect(await atEnd()).toBeLessThan(2);
    // A notice that comes there is followed, and one above what is read is not seen to come.
    live.notice(last.id, "It is planned.");
    await expect(page.locator(".chat-notice")).toBeInViewport({ ratio: 1 });
    expect(await atEnd()).toBeLessThan(2);
    live.check(a.id, own);
    await mark(page, a, 0).click();
    const at = await readFrom(page, a, "above");
    const before = await at();
    live.notice(answers[0]!.id, "This one too.");
    await expect(page.locator(".chat-notice")).toHaveCount(2);
    expect(await at()).toEqual(same(before));
  });
}

/** Scrolls so that the open card starts `by` px below the top edge. */
const cardAt = (page: Page, by: number) => page.locator("#chatMessages").evaluate((chat, by) => { chat.scrollTop += document.querySelector(".is-inline")!.getBoundingClientRect().top - chat.getBoundingClientRect().top - by; }, by);
const topOf = async (page: Page, what: string) => {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  return page.locator(what).evaluate((n) => n.getBoundingClientRect().top);
};

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 600 }, isMobile: true, hasTouch: true });

  for (const [width, height] of [[390, 600], [844, 390]] as const) {
    test(`a card that fills the list stays where it is when its check changes, at ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const live = await openLive(page);
      const a = answers[3]!;
      const own = live.own(a);
      own.claims![0]!.place!.around.after = "\nGlass needs a box of wood and a lid that shuts.".repeat(20);
      const longer = structuredClone(own);
      longer.marks![0] = { mark: "half", no: 1 };
      longer.claims![0]!.place!.missing = ["twenty", "a word that takes the card another line and one more line after that"];
      const red = structuredClone(own);
      red.marks![0] = { mark: "red" };
      const moved: string[] = [];
      for (const [what, check, sees] of [["longer below", longer, ".is-inline .src-quote"], ["longer above", red, ".is-inline"], ["goes", FAILED, `[data-msg-id="${a.id}"]`]] as const) {
        live.check(a.id, own);
        await expect(mark(page, a, 0)).toHaveCount(1);
        await mark(page, a, 0).tap();
        await cardAt(page, -20);
        const card = page.locator(".is-inline");
        const high = await card.evaluate((n) => n.getBoundingClientRect().height);
        expect(await card.evaluate((n) => n.getBoundingClientRect().bottom - document.getElementById("chatMessages")!.getBoundingClientRect().bottom)).toBeGreaterThan(0);
        const was = await topOf(page, sees);
        live.check(a.id, check);
        if (what === "goes") await expect(card).toHaveCount(0);
        else await expect.poll(() => card.evaluate((n) => n.getBoundingClientRect().height)).toBeGreaterThan(high + 10);
        const by = (await topOf(page, sees)) - was;
        if (Math.abs(by) > 1) moved.push(`${what}: ${by} px`);
        if (what !== "goes") await page.locator(".is-inline .src-shut").tap();
      }
      expect(moved).toEqual([]);
    });
  }

  /** The fourth answer says one thing with a long card under it, and `after` makes the message that follows it another. */
  async function withLongCard(page: Page, text: string, after: (m: { sender: string; text: string }) => void = () => {}) {
    const a = answers[3]!;
    await page.route(/\/messages\?thread=/, async (r) => {
      const response = await r.fetch();
      const { messages } = await response.json() as { messages: { id: string; sender: string; text: string; sourceCheck?: Check }[] };
      const at = messages.findIndex((m) => m.id === a.id);
      messages[at]!.text = text;
      const check = messages[at]!.sourceCheck!;
      [check.marks, check.claims] = [check.marks!.slice(0, 1), check.claims!.slice(0, 1)];
      check.claims[0]!.place!.around.after = "\nGlass needs a box of wood and a lid that shuts.".repeat(20);
      after(messages[at + 1]!);
      await r.fulfill({ response, json: { messages } });
    });
    const live = await openLive(page);
    const own = live.own(a);
    const longer = live.own(a);
    longer.marks![0] = { mark: "half", no: 1 };
    longer.claims![0]!.place!.missing = ["twenty", "a word that takes the card another line and one more line after that"];
    await mark(page, a, 0).tap();
    return { live, a, own, longer };
  }

  for (const [width, height] of [[390, 600], [844, 390], [900, 600]] as const) {
    test(`a card is held when what shows under it is not read, at ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const { live, a, own, longer } = await withLongCard(page, `A parcel weighs little.<span class="src-slot"></span>\n\nThe driver knows every house.`);
      const card = page.locator(".is-inline");
      const moved: string[] = [];
      /** How far above the lower edge it ends: the text after the empty line is cut there, the rest is whole. */
      for (const [under, node, by] of [
        ["an empty line", ".msg-body", -10], ["the line about the check", ".msg-source-note", 2], ["the thumbs", ".msg-feedback", 2], ["the next name", "+ .msg .msg-head", 2],
      ] as const) {
        // Only the first case has text after the card.
        if (under === "the line about the check") await bubble(page, a.id).locator(".msg-body").evaluate((n) => { n.lastChild!.remove(); });
        for (const [what, check, sees] of [["longer", longer, ".is-inline"], ["goes", FAILED, `[data-msg-id="${a.id}"]`]] as const) {
          live.check(a.id, own);
          await expect(mark(page, a, 0)).toHaveCount(1);
          if (!await card.count()) await mark(page, a, 0).tap();
          await expect(page.locator(".is-inline .src-lacks")).toHaveCount(0);
          await page.locator(`[data-msg-id="${a.id}"] ${node}`).evaluate((n, by) => {
            const chat = document.getElementById("chatMessages")!;
            chat.scrollTop += n.getBoundingClientRect().bottom - chat.getBoundingClientRect().bottom + by;
          }, by);
          const at = await card.evaluate((n) => { const [b, c] = [n.getBoundingClientRect(), document.getElementById("chatMessages")!.getBoundingClientRect()]; return b.top < c.top && b.bottom > c.top + 20; });
          expect([under, at]).toEqual([under, true]);
          const was = await topOf(page, sees);
          live.check(a.id, check);
          await expect(page.locator(what === "goes" ? ".is-inline" : ".is-inline .src-lacks")).toHaveCount(what === "goes" ? 0 : 1);
          const moves = (await topOf(page, sees)) - was;
          if (Math.abs(moves) > 1) moved.push(`${under}, card ${what}: ${moves} px`);
        }
      }
      expect(moved).toEqual([]);
    });
  }

  const LONG = "The driver knows every house on the way. ".repeat(40);
  for (const [who, sender, text, body] of [
    ["the reader", "user", LONG, ".msg-body"],
    ["another bot", "peer", LONG, ".msg-body"],
    ["a task", "user", `<!-- research:jira -->\nRead this.\n---\n# A box\n${LONG}`, ".research-card-body"],
    ["the words before a task", "user", `<!-- research:jira -->\n${LONG}\n---\n# A box`, ".research-card-prompt"],
    ["a button", "user", `<!-- prompt:investigate -->\n${LONG}`, ".research-card-body"],
  ] as const) {
    test(`a line that ${who} wrote is held when the card above it gets longer`, async ({ page }) => {
      const { live, a, longer } = await withLongCard(page, 'A parcel weighs little.<span class="src-slot"></span>', (m) => Object.assign(m, { sender, text }));
      const read = `[data-msg-id="${a.id}"] + .msg ${body}`;
      await page.locator(read).evaluate((n) => { const chat = document.getElementById("chatMessages")!; chat.scrollTop += n.getBoundingClientRect().top - chat.getBoundingClientRect().bottom + 60; });
      // The end of the card shows above it.
      expect(await page.locator(".is-inline").evaluate((n) => n.getBoundingClientRect().bottom - document.getElementById("chatMessages")!.getBoundingClientRect().top)).toBeGreaterThan(20);
      const was = await topOf(page, read);
      live.check(a.id, longer);
      await expect(page.locator(".is-inline .src-lacks")).toHaveCount(1);
      expect(await topOf(page, read)).toEqual(same(was));
    });
  }

  test("a card that fills the list stays where it is when one read changes it and brings a message above", async ({ page }) => {
    const live = await openLive(page);
    const a = answers[3]!;
    const own = live.own(a);
    own.claims![0]!.place!.around.after = "\nGlass needs a box of wood and a lid that shuts.".repeat(20);
    live.check(a.id, own);
    await mark(page, a, 0).tap();
    await cardAt(page, -20);
    const was = await topOf(page, ".is-inline");
    const next = structuredClone(own);
    next.claims![0]!.place!.around.after += "\nAnd a string.";
    await page.route(/\/messages\?thread=/, async (r) => {
      const response = await r.fetch();
      const { messages } = await response.json() as { messages: { id: string; sourceCheck?: Check }[] };
      messages.find((m) => m.id === a.id)!.sourceCheck = next;
      messages.splice(2, 0, { ...messages[0]!, id: crypto.randomUUID() });
      await r.fulfill({ response, json: { messages } });
    });
    const count = await page.locator(".msg-user").count();
    await live.readAgain();
    await expect(page.locator(".msg-user")).toHaveCount(count + 1);
    await expect(page.locator(".is-inline .src-quote")).toContainText("And a string.");
    expect(await topOf(page, ".is-inline")).toEqual(same(was));
  });

  for (const [what, node, events] of [
    ["is being written", ".msg-streaming", [{ type: "text_delta", delta: "The driver knows every house. ".repeat(60) }]],
    ["was written between two tools", ".msg-intermediate", [{ type: "text_delta", delta: "The driver knows every house. ".repeat(60) }, { type: "stream_clear" }]],
    ["tells of its tools", ".tool-activity", Array.from({ length: 40 }, (_, i) => ({ type: "tool_status", text: `Reading: page ${i}` }))],
    ["is a long error", ".chat-transient-error", [{ type: "transient_error", message: "The desk did not answer. ".repeat(100) }]],
  ] as const) {
    test(`text that ${what} is held when the card above it goes`, async ({ page }) => {
      const live = await openLive(page);
      const last = answers.at(-1)!;
      await mark(page, last, 0).tap();
      for (const e of events) live.turn(e);
      await expect(page.locator(node)).toContainText(node === ".tool-activity" ? "page 39" : /(house|answer)\. *$/);
      await topOf(page, node);
      await page.locator(node).evaluate((n) => { const chat = n.parentElement!; chat.scrollTop += n.getBoundingClientRect().top - chat.getBoundingClientRect().top + 90; });
      expect(await page.locator("#chatMessages").evaluate((n) => n.scrollHeight - n.scrollTop - n.clientHeight)).toBeGreaterThan(200);
      const was = await topOf(page, node);
      live.check(last.id, FAILED);
      await expect(page.locator(".is-inline")).toHaveCount(0);
      expect(await topOf(page, node)).toEqual(same(was));
    });
  }

  for (const [what, node] of [["writes", ".msg-streaming"], ["wrote between two tools", ".msg-intermediate"]] as const) test(`what a turn ${what} is held, not the notice above it at the top edge`, async ({ page }) => {
    const live = await openLive(page);
    live.turn({ type: "text_delta", delta: "The driver knows every house. ".repeat(60) });
    if (node === ".msg-intermediate") live.turn({ type: "stream_clear" });
    live.notice(answers.at(-1)!.id, "It is planned for a day that comes, and this says so at some length. ".repeat(2));
    const notices = page.locator(".chat-notice");
    await expect(notices).toHaveCount(1);
    await expect(page.locator(node)).toContainText(/house\. *$/);
    await notices.evaluate((n) => { const chat = n.parentElement!; chat.scrollTop += n.getBoundingClientRect().top - chat.getBoundingClientRect().top + 20; });
    const was = await topOf(page, node);
    live.notice(answers.at(-1)!.id, "And one more.");
    await expect(notices).toHaveCount(2);
    expect(await topOf(page, node)).toEqual(same(was));
  });
});

test("the line right under a card stays where it is when the card is drawn anew", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  const live = await openLive(page);
  const id = crypto.randomUUID();
  // One line break between the two, as when the model leaves no empty line.
  live.answer(id, `A parcel weighs little.<span class="src-slot"></span>\nThe driver knows every house. ${"The driver drives the same road each day. ".repeat(80)}`);
  const check = live.own(answers[3]!);
  const first = (missing?: string): Check => {
    const claim = structuredClone(check.claims![0]!);
    if (missing) claim.place!.missing = [missing];
    return { state: "done", marks: [missing ? { mark: "half", no: 1 } : { mark: "full", no: 1 }], claims: [claim] };
  };
  live.check(id, first());
  await bubble(page, id).locator(".src-slot button").click();
  await cardAt(page, -30);
  const under = () => bubble(page, id).locator(".msg-body").evaluate((n) => {
    const text = [...n.childNodes].find((t) => t.textContent!.startsWith("The driver knows"))!;
    const letter = document.createRange();
    letter.setStart(text, 0);
    letter.setEnd(text, 1);
    return letter.getBoundingClientRect().top;
  });
  const was = await under();
  live.check(id, first("a word that takes the card another line"));
  await expect(page.locator(".is-inline .src-lacks")).toHaveCount(1);
  expect(await under()).toEqual(same(was));

  // One that fills the list goes, and the text on its two sides is joined.
  await page.setViewportSize({ width: 390, height: 600 });
  const long = first();
  long.claims![0]!.place!.around.after = "\nGlass needs a box of wood and a lid that shuts.".repeat(20);
  live.check(id, long);
  await expect(page.locator(".is-inline .src-quote")).toContainText("Glass");
  await cardAt(page, -30);
  const stood = await topOf(page, `[data-msg-id="${id}"]`);
  live.check(id, FAILED);
  await expect(page.locator(".is-inline")).toHaveCount(0);
  expect(await topOf(page, `[data-msg-id="${id}"]`)).toEqual(same(stood));
});

test("a line of which almost nothing shows is not what is held: the first one that can be read is", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  const live = await openLive(page);
  const a = answers[3]!;
  const own = live.own(a);
  const longer = live.own(a);
  longer.marks![0] = { mark: "half", no: 1 };
  longer.claims![0]!.place!.missing = ["twenty", "a word that takes the card another line and one more line after that"];
  const moved: string[] = [];
  for (const shows of [0.5, 2, 6]) {
    for (const [what, check] of [["longer", longer], ["goes", FAILED]] as const) {
      live.check(a.id, own);
      await expect(mark(page, a, 0)).toHaveCount(1);
      await mark(page, a, 0).click();
      // The line the number stands in, above its card.
      const shown = await bubble(page, a.id).locator(".msg-body").evaluate((n, shows) => {
        const chat = document.getElementById("chatMessages")!;
        const line = document.createRange();
        line.setStart(n.firstChild!, 0);
        line.setEnd(n.firstChild!, 1);
        const left = () => line.getBoundingClientRect().bottom - chat.getBoundingClientRect().top;
        chat.scrollTop += left() - shows;
        return left();
      }, shows);
      expect(Math.abs(shown - shows)).toBeLessThan(0.5);
      // Six pixels are the lower half of its letters: then it is the line itself.
      const read = `[data-msg-id="${a.id}"] .msg-body${shows > 4 ? "" : " strong"}`;
      const was = await topOf(page, read);
      live.check(a.id, check);
      await expect(page.locator(".is-inline .src-lacks")).toHaveCount(what === "longer" ? 1 : 0);
      const by = (await topOf(page, read)) - was;
      if (Math.abs(by) > 1) moved.push(`${shows} px shown, card ${what}: ${by} px`);
      if (what === "longer") await page.locator(".is-inline .src-shut").click();
    }
  }
  expect(moved).toEqual([]);
});

test("a page stands beside its answer before the list of all pages has come, and after it, and when it cannot be read", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install();
  await openAnswered(page);
  const a = answers[3]!;
  let held: Route | undefined;
  await page.route(/\/api\/wiki\/pages/, (r) => { held = r; });
  for (const what of ["comes", "fails"] as const) {
    held = undefined;
    await showPage(page, a, 0);
    await expect.poll(async () => { await page.clock.runFor(200); return marks(page).count(); }).toBe(1);
    expect((await markedPlace(page)).text).toBe("A parcel weighs at most 20 kilos.");
    await page.clock.fastForward(20_000);
    await page.clock.runFor(200);
    await expect(page.locator(".src-over-line")).toHaveText("");
    const article = inFrame(page).locator("#articleWrap > .wiki-article");
    await article.evaluate((n) => { (n as unknown as { kept: boolean }).kept = true; });
    const listed = page.waitForResponse(/\/api\/wiki\/pages/);
    if (what === "comes") await held!.continue();
    else await held!.fulfill({ status: 500, json: { error: "away" } });
    await (await listed).finished();
    await page.clock.runFor(500);
    expect([what, await article.evaluate((n) => (n as unknown as { kept?: boolean }).kept), (await markedPlace(page)).text]).toEqual([what, true, "A parcel weighs at most 20 kilos."]);
    await page.getByRole("button", { name: "All sources" }).click();
  }
});

for (const [who, width, what] of [
  ["who has not scrolled", 1440, "a line about an old copy"], ["who has scrolled", 1440, "a line about an old copy"],
  ["at the top of the page", 1440, "a line about an old copy"], ["who has scrolled", 300, "a date with no room beside it"],
] as const) {
  test(`the list of all pages comes late, with ${what}: the text stands still for a reader ${who}, at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await page.clock.install();
    await openAnswered(page);
    let held: Route | undefined;
    await page.route(/\/api\/wiki\/pages/, (r) => { held = r; });
    // Only the list knows that the wiki's sessions are counted, so that this day is shown.
    await page.route(READ, async (r) => {
      const response = await r.fetch();
      const json = await response.json() as { meta: object };
      Object.assign(json.meta, { created: "2024-09-28", updated: "2024-09-29", workedMs: Date.parse("2024-09-27T10:00:00Z") });
      await r.fulfill({ response, json });
    });
    await mark(page, answers[3]!, who === "at the top of the page" ? 0 : 2).click();
    await showIn(page.locator(".src-card.is-on:visible")).click();
    await expect.poll(async () => { await page.clock.runFor(200); return marks(page).count(); }).toBe(1);
    // The panel itself holds the sentence until then.
    await page.clock.fastForward(5_000);
    await page.clock.runFor(200);
    await inFrame(page).locator("#articleWrap").evaluate((n, who) => {
      if (who === "who has scrolled") n.scrollTop += 60;
      if (who === "at the top of the page") n.scrollTop = 0;
    }, who);
    const stands = () => marks(page).evaluate((n) => ({ text: n.getBoundingClientRect().top, edge: document.getElementById("articleWrap")!.getBoundingClientRect().top }));
    const was = await stands();
    const response = await held!.fetch();
    const json = await response.json() as object;
    Object.assign(json, what === "a line about an old copy"
      ? { mirror: { health: "failing", lastSuccessAt: null, consecutiveFailures: 3, failedObjects: 0 } }
      : { workedCoverage: { matched: 1, total: 5, returned: 1, asOfMs: Date.now() } });
    await held!.fulfill({ response, json });
    await expect.poll(async () => { await page.clock.runFor(200); return (await stands()).edge - was.edge; }).toBeGreaterThan(5);
    expect(Math.abs((await stands()).text - was.text)).toBeLessThanOrEqual(1);
  });
}

// ── A key that is held down ──

/** A new width, that the page has been told of: it shuts its drawers then, with its next frame. */
async function narrowTo(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}
/** Enter goes down on what has the focus, and repeats. */
async function holdEnter(page: Page): Promise<void> {
  for (let i = 0; i < 5; i++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
}
/** Two answers with a link to a page that the search has as a document. */
async function withDocuments(page: Page): Promise<ReturnType<Page["locator"]>> {
  await page.route("**/chat/knowledge-config", (r) => r.fulfill({ json: { viewableCollections: ["alpha"] } }));
  await page.route("**/api/search/collection/alpha/documents", (r) => r.fulfill({ json: { documents: [{ id: "tides.md", url: OUT }] } }));
  await page.route("**/api/search/document/**", (r) => r.fulfill({ json: { id: "tides.md", text: "Neap tide" } }));
  const documents = page.waitForResponse("**/api/search/collection/alpha/documents");
  const live = await openLive(page);
  await (await documents).finished();
  for (const n of [3, 4]) live.answer(`99999999-0000-4000-8000-00000000000${n}`, `<p>See <a href="${OUT}">the map</a>.</p>`);
  const links = page.locator(".index-link-inline");
  await expect(links).toHaveCount(2);
  return links;
}

test("Enter held down presses only the button it went down on", async ({ page }) => {
  const asked: string[] = [];
  page.on("dialog", (d) => { asked.push(d.message()); void d.dismiss(); });
  await page.setViewportSize({ width: 1440, height: 800 });
  const links = await withDocuments(page);
  const a = answers[3]!;
  const backdrop = page.locator("#threadModalBackdrop");
  // The window for a new thread: opened, and given up at both buttons.
  for (const shut of ["#threadModalCancel", "#threadModalClose"]) {
    await page.locator("#newThreadBtn").focus();
    await holdEnter(page);
    await expect(page.locator("#threadModalName")).toBeFocused();
    await page.locator(shut).focus();
    await holdEnter(page);
    await expect(backdrop).toBeHidden();
    await expect(page.locator("#newThreadBtn")).toBeFocused();
  }
  expect(asked).toEqual([]);
  // Space presses when it comes up.
  await page.locator("#newThreadBtn").click();
  await page.locator("#threadModalCancel").focus();
  for (let i = 0; i < 4; i++) await page.keyboard.down("Space");
  await page.keyboard.up("Space");
  await expect(backdrop).toBeHidden();

  // A page beside the answer, and back.
  await mark(page, a, 0).click();
  await showIn(lit(page)).focus();
  await holdEnter(page);
  await expect(page.locator(".src-back")).toBeFocused();
  await markedPlace(page);
  await holdEnter(page);
  await expect(over(page)).toBeHidden();
  await expect(showIn(lit(page))).toBeFocused();
  // A document, and back.
  const link = links.first();
  await link.focus();
  await holdEnter(page);
  await expect(page.locator("#docOverlay")).toBeVisible();
  await page.locator(".doc-panel-close").focus();
  await holdEnter(page);
  await expect(page.locator("#docOverlay")).toBeHidden();
  await expect(link).toBeFocused();

  // The card under the paragraph and the drawers.
  await page.setViewportSize({ width: 390, height: 800 });
  await mark(page, a, 1).click();
  await page.locator(".is-inline .src-shut").focus();
  await holdEnter(page);
  await expect(page.locator(".is-inline")).toHaveCount(0);
  await expect(mark(page, a, 1)).toBeFocused();
  for (const id of ["threadsBtn", "sideBtn"] as const) {
    await page.locator(`#${id}`).focus();
    await holdEnter(page);
    expect([id, (await drawersNow(page)).open]).toEqual([id, [id]]);
    await page.locator(COLUMN[id]).getByRole("button", { name: "Close" }).focus();
    await holdEnter(page);
    expect([id, await drawersNow(page), await focusNow(page)]).toEqual([id, FREE, id]);
  }

  // It is still the field's own, also when it went down on something else, and the button's it began on.
  await page.locator(".chat-input").evaluate((n) => {
    n.insertAdjacentHTML("beforeend", '<button id="probe">0</button>');
    document.getElementById("probe")!.addEventListener("click", (e) => { const b = e.currentTarget as HTMLElement; b.textContent = String(Number(b.textContent) + 1); });
  });
  await page.locator("#probe").focus();
  await page.keyboard.down("Shift");
  await page.keyboard.down("Enter");
  await page.locator("#chatInput").focus();
  await holdEnter(page);
  await page.keyboard.up("Shift");
  await expect(page.locator("#chatInput")).toHaveValue("\n".repeat(5));
  await expect(page.locator("#probe")).toHaveText("1");
  await page.locator("#probe").focus();
  await holdEnter(page);
  await expect(page.locator("#probe")).toHaveText("6");
});

// ── The threads ──

/** What the page asks the server for, and what it has heard: it has read the answer, and done what it does at once. */
async function listen(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { asked: string[]; heard: string[] };
    [w.asked, w.heard] = [[], []];
    const fetching = window.fetch;
    const json = Response.prototype.json;
    const hear = (r: Response) => { setTimeout(() => w.heard.push(new URL(r.url).pathname)); };
    window.fetch = (async (...a: Parameters<typeof fetch>) => {
      if (!a[1]?.method) w.asked.push(new URL(String(a[0]), location.href).pathname);
      const r = await fetching(...a);
      if (!r.ok) hear(r);
      return r;
    }) as typeof fetch;
    Response.prototype.json = async function () { const v = await json.call(this); hear(this); return v; };
  });
  const count = (what: "asked" | "heard", path: string) => page.evaluate(([what, path]) =>
    (window as unknown as Record<string, string[]>)[what!]!.filter((p) => p.startsWith(path!)).length, [what, path]);
  const LISTS = `/chat/threads/${USER}`;
  return {
    creates: async () => await count("heard", "/chat/threads") - await count("heard", "/chat/threads/"),
    /** The reads of the list that were sent. */
    lists: () => count("asked", LISTS),
    /** Every read of the list has landed, or all but those the test holds. */
    settled: (held = 0) => expect.poll(async () => await count("asked", LISTS) - await count("heard", LISTS)).toBe(held),
  };
}

/** The answers to «Create», held until the test lets each come. */
async function holdCreates(page: Page) {
  const held: Route[] = [];
  const { creates, lists, settled } = await listen(page);
  await page.route(/\/chat\/threads$/, (r) => { held.push(r); });
  return {
    held, lists, settled,
    /** The page has heard it. A read of the list that it asks for then is not awaited: `settled`. */
    async answer(n: number, how: "made" | "refused" | APIResponse = "made") {
      const before = await creates();
      if (how === "made") await held[n]!.continue();
      else await held[n]!.fulfill(how === "refused" ? { json: { error: "no" } } : { response: how });
      await expect.poll(creates).toBe(before + 1);
    },
  };
}

test("a late answer to «Create» touches only the window it belongs to", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await openAnswered(page);
  const asked: string[] = [];
  page.on("dialog", (d) => { asked.push(d.message()); void d.accept(); });
  const creates = await holdCreates(page);
  const [opener, name, save, cancel, backdrop] = ["#newThreadBtn", "#threadModalName", "#threadModalSave", "#threadModalCancel", "#threadModalBackdrop"].map((s) => page.locator(s)) as [ReturnType<Page["locator"]>, ReturnType<Page["locator"]>, ReturnType<Page["locator"]>, ReturnType<Page["locator"]>, ReturnType<Page["locator"]>];
  const title = page.locator(".chat-title");
  const was = await title.textContent();
  const create = async (called: string) => {
    const before = creates.held.length;
    await opener.click();
    await name.fill(called);
    await save.click();
    await expect.poll(() => creates.held.length).toBe(before + 1);
  };
  try {
    for (const how of ["made", "refused"] as const) {
      const [n, called] = [creates.held.length, `made late, ${how}`];
      await create(called);
      await cancel.click();
      await opener.click();
      await name.fill("half a na");
      await creates.answer(n, how);
      await creates.settled();
      await expect(page.locator(".thread-item", { hasText: called })).toHaveCount(how === "made" ? 1 : 0);
      await expect(backdrop).toBeVisible();
      await expect(name).toHaveValue("half a na");
      await expect(name).toBeFocused();
      await expect(title).toHaveText(was!);
      expect(asked).toEqual([]);
      await cancel.click();
    }
    // Pressed twice, and Enter held down: one thread. A refused one can be sent again.
    const n = creates.held.length;
    await create("made once");
    await save.click();
    await name.focus();
    await holdEnter(page);
    expect(creates.held.length).toBe(n + 1);
    await creates.answer(n, "refused");
    expect(asked).toEqual(["Failed to create thread: no"]);
    await save.click();
    await expect.poll(() => creates.held.length).toBe(n + 2);
    await creates.answer(n + 1);
    await expect(backdrop).toBeHidden();
    await expect(title).toContainText("made once");
    await expect(page.locator(".thread-item", { hasText: "made once" })).toHaveCount(1);
    // One is on its way from a new window when the refusal of an earlier one comes: a press sends no second.
    const old = creates.held.length;
    await create("made never");
    await cancel.click();
    await create("made in the new window");
    await creates.answer(old, "refused");
    await save.click();
    await save.click();
    expect(creates.held.length).toBe(old + 2);
    expect(asked).toHaveLength(1);
    await creates.answer(old + 1);
    await expect(title).toContainText("made in the new window");
  } finally {
    await sql!`DELETE FROM threads WHERE user_id = ${USER} AND name LIKE 'made %'`;
  }
});

/** Another user is chosen. */
const chooseUser = (page: Page, id: string) => page.locator("#userSelector").evaluate((n: HTMLSelectElement, to) => {
  if (![...n.options].some((o) => o.value === to)) n.append(new Option(to, to));
  n.value = to;
  n.dispatchEvent(new Event("change"));
}, id);

test.describe("a late answer to «Create» and the list", () => {
  test.beforeEach(({ page }) => page.setViewportSize({ width: 1440, height: 800 }));
  test.afterEach(async () => {
    await sql!`DELETE FROM messages WHERE thread_id IN (SELECT id FROM threads WHERE user_id LIKE ${USER + "%"} AND name LIKE 'made %')`;
    await sql!`DELETE FROM threads WHERE user_id LIKE ${USER + "%"} AND name LIKE 'made %'`;
    await sql!`UPDATE threads SET connector_id = NULL WHERE id = ${answered}`;
    await sql!`DELETE FROM connectors WHERE name LIKE 'made model%'`;
  });
  const row = (page: Page, name: string) => page.locator(".thread-item", { hasText: name });
  const LIST = /\/chat\/threads\/[^/]+\/[^/]+$/;

  /** «Create» is pressed and the window given up; the server's answer is held. */
  async function creator(page: Page) {
    const creates = await holdCreates(page);
    const send = async (name: string, more?: () => Promise<unknown>) => {
      await page.locator("#newThreadBtn").click();
      await page.locator("#threadModalName").fill(name);
      await more?.();
      const n = creates.held.length;
      await page.locator("#threadModalSave").click();
      await expect.poll(() => creates.held.length).toBe(n + 1);
      return n;
    };
    const giveUp = async (name: string, more?: () => Promise<unknown>) => {
      const n = await send(name, more);
      await page.locator("#threadModalCancel").click();
      return n;
    };
    return { ...creates, send, giveUp };
  }

  /** The next read of the list: the server has answered, and the page hears when it is let in. */
  async function holdReads(page: Page) {
    let read: ((ok: boolean) => Promise<void>) | undefined;
    await page.route(LIST, async (r) => {
      const response = await r.fetch();
      read = (ok) => (ok ? r.fulfill({ response }) : r.fulfill({ status: 500, json: {} }));
    }, { times: 1 });
    return {
      out: () => expect.poll(() => !!read).toBe(true),
      async lands(ok = true) {
        const came = page.waitForResponse(LIST);
        await read!(ok);
        await (await came).finished();
      },
    };
  }

  const makeModel = async (name = "made model") => (await sql!<{ id: string }[]>`INSERT INTO connectors (name, connector_type, model) VALUES (${name}, 'claude-cli', ${name}) RETURNING id`)[0]!.id;
  /** The next whole read of the list, made by going to another user and back. */
  async function nextRead(page: Page) {
    await chooseUser(page, "e2e-panel-other");
    await expect(page.locator("#threadList")).toHaveText("No threads");
    await chooseUser(page, USER);
    await expect(row(page, "answered")).toHaveCount(1);
  }

  test("a name that is in use: its row keeps what only the list knows, and its place", async ({ page }) => {
    const used = await newThread("made before");
    // A model that the page has not heard of.
    await sql!`UPDATE threads SET connector_id = ${await makeModel()} WHERE id = ${used}`;
    await page.route(/\/chat\/bots$/, async (r) => {
      const response = await r.fetch();
      await r.fulfill({ response, json: { ...await response.json() as object, connectors: [] } });
    });
    await sql!`INSERT INTO messages (user_id, bot_name, thread_id, role, content, created_at)
      SELECT ${USER}, ${BOT}, ${used}, 'user', 'hello ' || n, now() - interval '11 hours' FROM generate_series(1, 2) n`;
    await openAnswered(page);
    const creates = await creator(page);
    const names = () => page.locator(".thread-item-name").allTextContents();
    await expect(row(page, "made before")).toContainText(/11h ago.*made model.*2 msgs/s);
    const order = await names();
    await creates.answer(await creates.giveUp("made before", () => page.locator("#threadModalDesc").fill("said anew")));
    await expect(row(page, "made before")).toContainText(/11h ago.*said anew.*made model.*2 msgs/s);
    expect(await names()).toEqual(order);
    // Deleted in another tab: a later read of the list knows better than the answer.
    await sql!`DELETE FROM messages WHERE thread_id = ${used}`;
    await sql!`DELETE FROM threads WHERE id = ${used}`;
    await nextRead(page);
    await expect(row(page, "made before")).toHaveCount(0);
  });

  test("a name that is in use, with another model: the thread has it, and is opened with it", async ({ page }) => {
    await newThread("made before");
    const model = await makeModel();
    await openAnswered(page);
    const creates = await creator(page);
    await creates.answer(await creates.giveUp("made before", () => page.locator("#threadModalConnector").selectOption(model)));
    await expect(row(page, "made before")).toContainText("made model");
    await goTo(page, "made before");
    await expect(page.locator(".chat-title")).toContainText("made before");
    await expect(page.locator("#connectorDropdown")).toHaveValue(model);
  });

  // What becomes of the read that opens a second thread, asked for before the first one's answer.
  for (const end of ["lands", "fails", "is given up for a pick"] as const) {
    test(`while the list is read nothing is added to it, and the read ${end}`, async ({ page }) => {
      await newThread("made early");
      await openAnswered(page);
      const creates = await creator(page);
      const slow = await creates.giveUp("made slowly");
      const quick = await creates.send("made quickly");
      const reads = await holdReads(page);
      await creates.answer(quick);
      await reads.out();
      const sent = await creates.lists();
      await creates.answer(slow);
      expect(await creates.lists()).toBe(sent);
      // Until the read lands the page is as it was: the list, and the thread that is open.
      const title = page.locator(".chat-title");
      await expect(page.locator("#threadModalBackdrop")).toBeHidden();
      await expect(title).toContainText("answered");
      await expect(row(page, "made quickly")).toHaveCount(0);
      if (end === "is given up for a pick") {
        await goTo(page, "made early");
        await expect(title).toContainText("made early");
      }
      await reads.lands(end !== "fails");
      // The read opens the thread it was sent for, and only when nothing else was picked.
      await expect(row(page, "made quickly")).toHaveCount(1);
      await creates.settled();
      await expect(title).toContainText(end === "is given up for a pick" ? "made early" : "made quickly");
      if (end === "fails") await expect(page.locator("#chatLinkNotice")).toContainText("could not be read");
      // Only the pick, which had the read dropped, asks for the list once more.
      expect(await creates.lists()).toBe(end === "is given up for a pick" ? sent + 1 : sent);
      // The slow one waits for the next read, which a pick has already brought.
      await expect(row(page, "made slowly")).toHaveCount(end === "is given up for a pick" ? 1 : 0);
      await nextRead(page);
      await expect(row(page, "made slowly")).toHaveCount(1);
    });
  }

  test("a thread made in an empty list opens, also when the list cannot be read then", async ({ page }) => {
    await openAnswered(page);
    const creates = await creator(page);
    const list = page.locator("#threadList");
    await chooseUser(page, "e2e-panel-other");
    await expect(list).toHaveText("No threads");
    const n = await creates.send("made alone");
    const reads = await holdReads(page);
    await creates.answer(n);
    await reads.out();
    await expect(list).toHaveText("Loading…");
    await reads.lands(false);
    await expect(page.locator(".chat-title")).toContainText("made alone");
    await expect(row(page, "made alone")).toHaveCount(1);
    await expect(page.locator("#chatInput")).toBeEnabled();
  });

  test("one that is deleted meanwhile does not come back", async ({ page }) => {
    const used = await newThread("made before");
    await openAnswered(page);
    page.on("dialog", (d) => void d.accept());
    const creates = await creator(page);
    const n = await creates.giveUp("made before");
    const response = await creates.held[n]!.fetch();
    expect((await response.json() as { thread: { id: string } }).thread.id).toBe(used);
    await row(page, "made before").locator(".thread-item-delete").dispatchEvent("click");
    await expect(row(page, "made before")).toHaveCount(0);
    await row(page, "answered").evaluate((node) => { node.id = "old"; });
    await creates.answer(n, response);
    // The list is read and drawn anew when the answer has come.
    await expect(page.locator("#old")).toHaveCount(0);
    await expect(row(page, "made before")).toHaveCount(0);
  });

  test("another user is chosen, and the first one again: the read under way opens what it would have, and the next one brings the thread", async ({ page }) => {
    await openAnswered(page);
    const creates = await creator(page);
    const list = page.locator("#threadList");
    const n = await creates.giveUp("made meanwhile");
    await chooseUser(page, "e2e-panel-other");
    await expect(list).toHaveText("No threads");
    const reads = await holdReads(page);
    await chooseUser(page, USER);
    await reads.out();
    await creates.answer(n);
    await expect.soft(list).toHaveText("Loading…");
    await reads.lands();
    // The first one that was in that read, which has threads of other tests too.
    await expect(row(page, "answered")).toHaveCount(1);
    await expect(page.locator(".thread-item").first().locator("[aria-current]")).toHaveCount(1);
    await expect(page.locator(".chat-title")).not.toContainText("made meanwhile");
    await expect(row(page, "made meanwhile")).toHaveCount(0);
    await nextRead(page);
    await expect(row(page, "made meanwhile")).toHaveCount(1);
  });

  test("no thread is open: it is listed, and none is opened", async ({ page }) => {
    await newThread("made before");
    await openAnswered(page);
    page.on("dialog", (d) => void d.accept());
    const creates = await creator(page);
    await goTo(page, "made before");
    const n = await creates.giveUp("made late");
    await row(page, "made before").locator(".thread-item-delete").dispatchEvent("click");
    const title = page.locator(".chat-title");
    await expect(title).toHaveText("Select a thread");
    await creates.answer(n);
    await expect(row(page, "made late")).toHaveCount(1);
    await expect(title).toHaveText("Select a thread");
    await expect(page.locator(".thread-item [aria-current]")).toHaveCount(0);
  });

  test("the list could not be read: the words and «Try again» stay", async ({ page }) => {
    await openAnswered(page);
    const creates = await creator(page);
    const list = page.locator("#threadList");
    const n = await creates.giveUp("made meanwhile");
    await chooseUser(page, "e2e-panel-other");
    await expect(list).toHaveText("No threads");
    const reads = await holdReads(page);
    await chooseUser(page, USER);
    await reads.out();
    await reads.lands(false);
    const again = list.getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible();
    const sent = await creates.lists();
    await creates.answer(n);
    expect(await creates.lists()).toBe(sent);
    await expect(again).toBeVisible();
    await expect(row(page, "made meanwhile")).toHaveCount(0);
    await again.click();
    await expect(row(page, "made meanwhile")).toHaveCount(1);
    await expect(row(page, "answered")).toHaveCount(1);
  });

  test("a name that got another model in another tab, one the page has not heard of: the row names the new one", async ({ page }) => {
    const used = await newThread("made before");
    await sql!`UPDATE threads SET connector_id = ${await makeModel("made model one")} WHERE id = ${used}`;
    await openAnswered(page);
    await expect(row(page, "made before")).toContainText("made model one");
    const creates = await creator(page);
    // A name in use keeps its own model when none is chosen here.
    const n = await creates.giveUp("made before", () => page.locator("#threadModalConnector").selectOption(""));
    await sql!`UPDATE threads SET connector_id = ${await makeModel("made model two")} WHERE id = ${used}`;
    await creates.answer(n);
    await creates.settled();
    await expect(row(page, "made before")).toContainText("made model two");
  });

  test("a model that is picked before the answer comes stays", async ({ page }) => {
    const [one, two] = [await makeModel("made model one"), await makeModel("made model two")];
    await newThread("made before");
    await page.route("**/chat/preferences/**", (r) => r.fulfill({ json: {} }));
    await openAnswered(page);
    const creates = await creator(page);
    await goTo(page, "made before");
    const n = await creates.giveUp("made before", () => page.locator("#threadModalConnector").selectOption(one));
    const response = await creates.held[n]!.fetch();
    await page.locator("#connectorDropdown").selectOption(two);
    await expect(row(page, "made before")).toContainText("made model two");
    await creates.answer(n, response);
    await creates.settled();
    await expect(row(page, "made before")).toContainText("made model two");
    await expect(page.locator("#connectorDropdown")).toHaveValue(two);
  });

  // What the page learns while the read for it is under way is newer than that read.
  for (const what of ["a message comes", "a model is picked", "a thread is deleted", "another thread is made", "another user is chosen, and the first one again", "it fails"] as const) {
    test(`the read for a thread given up, and ${what} before it lands: it changes nothing`, async ({ page }) => {
      const model = await makeModel();
      const live = await openLive(page);
      await newThread("made before");
      await page.route("**/chat/preferences/**", (r) => r.fulfill({ json: {} }));
      page.on("dialog", (d) => void d.accept());
      const creates = await creator(page);
      await nextRead(page);
      await goTo(page, "answered");
      await expect(page.locator(".chat-title")).toContainText("answered");
      const broke: string[] = [];
      page.on("pageerror", (e) => broke.push(e.message));
      const n = await creates.giveUp("made late");
      const reads = await holdReads(page);
      await creates.answer(n);
      await reads.out();
      let second: typeof reads | undefined;
      const messages = PARCEL_ANSWERS.length * 2;
      await expect(row(page, "answered")).toContainText(`${messages} msgs`);
      if (what === "a message comes") {
        live.answer("99999999-0000-4000-8000-000000000004", "One more thing.");
        await expect(row(page, "answered")).toContainText(`${messages + 1} msgs`);
      } else if (what === "a model is picked") {
        await page.locator("#connectorDropdown").selectOption(model);
        await expect(row(page, "answered")).toContainText("made model");
      } else if (what === "a thread is deleted") {
        await row(page, "made before").locator(".thread-item-delete").dispatchEvent("click");
        await expect(row(page, "made before")).toHaveCount(0);
      } else if (what === "another thread is made") {
        const made = await creates.send("made too");
        second = await holdReads(page);
        await creates.answer(made);
        await second.out();
      } else if (what !== "it fails") await nextRead(page);
      const list = page.locator("#threadList");
      const was = await list.innerHTML();
      await reads.lands(what !== "it fails");
      await creates.settled(second ? 1 : 0);
      expect(await list.innerHTML()).toBe(was);
      await expect(page.locator("#chatLinkNotice")).toBeHidden();
      expect(broke).toEqual([]);
      if (second) {
        await second.lands();
        await expect(page.locator(".chat-title")).toContainText("made too");
      }
    });
  }

  test("a closed discussion of a wiki page that is open, which the list leaves out, is still known", async ({ page }) => {
    const closed = (await sql!<{ id: string }[]>`INSERT INTO threads (user_id, bot_name, name, kind, wiki, rel_path, closed_at)
      VALUES (${USER}, ${BOT}, 'made of a page', 'wiki', ${LIBRARY}, 'parcels.md', now()) RETURNING id`)[0]!.id;
    let socket!: WebSocketRoute;
    await page.routeWebSocket(/\/chat\/ws$/, (ws) => { socket = ws; ws.connectToServer(); });
    const read = page.waitForResponse(/\/messages\?thread=/);
    await page.goto(`${BASE}/chat?bot=${BOT}&user=${USER}&thread=${closed}`);
    const conversationId = /conversations\/([^/]+)/.exec((await read).url())![1]!;
    const about = page.locator("#inspectorContext");
    await expect(about).toContainText("Wiki discussion");
    const creates = await creator(page);
    await creates.answer(await creates.giveUp("made late"));
    await expect(row(page, "made late")).toHaveCount(1);
    // A message has the side column drawn anew, from what the page knows of the thread.
    socket.send(JSON.stringify({ type: "message", conversationId, message: { id: "99999999-0000-4000-8000-000000000005", sender: "bot", text: "One more thing.", threadId: closed, timestamp: Date.now() } }));
    await expect(page.locator(".msg-bot")).toHaveCount(1);
    await expect(about).toContainText("Wiki discussion");
  });

  test("another user is chosen, and the first one again, with the window still open: the thread is opened", async ({ page }) => {
    await openAnswered(page);
    const creates = await creator(page);
    const n = await creates.send("made meanwhile");
    await chooseUser(page, "e2e-panel-other");
    await expect(page.locator("#threadList")).toHaveText("No threads");
    const reads = await holdReads(page);
    await chooseUser(page, USER);
    await reads.out();
    await creates.answer(n);
    await expect(page.locator(".chat-title")).toContainText("made meanwhile");
    await expect(page.locator("#threadModalBackdrop")).toBeHidden();
    await expect(row(page, "answered")).toHaveCount(1);
  });
});

test("the window for a new thread, made narrower before it is given up: the focus goes to the button that opens the list", async ({ page }) => {
  await openAnswered(page);
  for (const way of ["Cancel", "beside"]) {
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.locator("#newThreadBtn").click();
    await expect(page.locator("#threadModalName")).toBeFocused();
    await narrowTo(page, 700);
    await expect(page.locator("#newThreadBtn")).toBeHidden();
    if (way === "Cancel") await page.locator("#threadModalCancel").press("Enter");
    else await page.locator("#threadModalBackdrop").click({ position: { x: 5, y: 5 } });
    await expect(page.locator("#threadsBtn")).toBeFocused();
    await page.keyboard.press("Enter");
    expect((await drawersNow(page)).open).toEqual(["threadsBtn"]);
    await page.keyboard.press("Escape");
  }
});

/** Answered here: the thread itself is needed by the other tests. */
async function onlyThisThread(page: Page): Promise<() => Promise<void>> {
  let held: Route | undefined;
  await page.route(/\/chat\/threads\/[^/]+$/, (r) => { if (r.request().method() === "DELETE") held = r; else void r.continue(); });
  await page.route(/\/chat\/threads\/[^/]+\/[^/]+$/, async (r) => {
    const response = await r.fetch();
    const json = await response.json() as { threads: { id: string }[] };
    await r.fulfill({ response, json: { ...json, threads: json.threads.filter((t) => t.id === answered) } });
  });
  page.on("dialog", (d) => void d.accept());
  return async () => {
    await expect.poll(() => !!held).toBe(true);
    await held!.fulfill({ json: { ok: true } });
    await expect(page.locator("#chatMessages")).toHaveText("Select a thread from the sidebar");
  };
}

for (const [width, open, focus, to] of [
  [1440, "page", "head", "newThreadBtn"], [1440, "page", "frame", "newThreadBtn"], [1440, "card", "open", "newThreadBtn"], [1440, "card", "number", "newThreadBtn"],
  [390, "page", "head", "threadsBtn"], [390, "card", "open", "threadsBtn"], [390, "card", "number", "threadsBtn"],
  [390, "side drawer", "card", "drawer-shut"], [1440, "card", "theme", "themeToggle"], [1440, "card", "nothing", "nothing"],
] as const) {
  test(`the last thread is deleted at ${width} px with the focus on: ${open}, ${focus}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const gone = await onlyThisThread(page);
    await openAnswered(page);
    const a = answers[3]!;
    const remove = () => page.locator(`.thread-item-delete[data-delete-id="${answered}"]`).dispatchEvent("click");
    if (open === "side drawer") {
      await byKey(page, "sideBtn");
      await page.locator('[data-ins-tab="sources"]').press("Enter");
      await remove();
      await page.locator("#inspectorSources .src-open").first().focus();
    } else {
      await standAt(page, a, open, focus === "theme" ? "open" : focus);
      if (focus === "theme") await page.locator("#themeToggle").focus();
      await remove();
    }
    await gone();
    // The browser takes the focus from a disabled field with its next frame.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect(await focusNow(page)).toBe(to);
    await expect(page.locator("#chatInput")).toBeDisabled();
  });
}

for (const [who, base] of [["a teammate, whose «main» is opened", NAIS_BASE], ["a reader with no thread left", BASE]] as const) {
  test(`the last thread is deleted while somebody writes: ${who}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 });
    const gone = await onlyThisThread(page);
    await openAnswered(page, base);
    const box = page.locator("#chatInput");
    const backdrop = page.locator("#threadModalBackdrop");
    // The server makes «main» when it is asked for the list anew.
    let main: Route | undefined;
    await page.route(/\/chat\/threads\/[^/]+\/[^/]+$/, (r) => { main = r; });
    await page.locator(`.thread-item-delete[data-delete-id="${answered}"]`).dispatchEvent("click");
    await box.click();
    await page.keyboard.type("hello wor");
    await gone();
    await page.keyboard.type("ld and more");
    await expect(box).toHaveValue("hello world and more");
    await expect(box).toBeFocused();
    await expect(page.locator("#chatSend")).toBeDisabled();
    // Nothing to send it to yet: it stays.
    await page.keyboard.press("Enter");
    await expect(box).toHaveValue("hello world and more");
    if (base === NAIS_BASE) {
      await expect.poll(() => !!main).toBe(true);
      await main!.fulfill({ json: { threads: [{ id: "99999999-0000-4000-8000-000000000003", name: "main", kind: "chat" }] } });
      await expect(page.locator(".chat-title")).toContainText("main");
      await expect(page.locator("#chatSend")).toBeEnabled();
    } else {
      await expect(page.locator("#threadList")).toHaveText("No threads");
      // Another user is chosen under the writer's hands.
      await chooseUser(page, "e2e-panel-other");
    }
    await page.keyboard.type(" words");
    await expect(box).toHaveValue("hello world and more words");
    await expect(box).toBeFocused();
    await expect(backdrop).toBeHidden();
  });
}

test("the message field without a thread closes when it is left, and keeps the text for the next one", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  const gone = await onlyThisThread(page);
  await openAnswered(page);
  const box = page.locator("#chatInput");
  await page.locator(`.thread-item-delete[data-delete-id="${answered}"]`).dispatchEvent("click");
  await box.click();
  await page.keyboard.type("hello");
  await gone();
  // Another window is in front for a while: the field is still the one that has the focus.
  await box.evaluate((n) => n.dispatchEvent(new FocusEvent("blur")));
  await page.keyboard.type(" world");
  await expect(box).toHaveValue("hello world");
  await page.locator("#newThreadBtn").focus();
  await expect(box).toBeDisabled();
  await expect(box).toHaveValue("hello world");
  // With a thread it opens, and leaving it then changes nothing.
  await page.unrouteAll({ behavior: "wait" });
  try {
    await page.locator("#newThreadBtn").click();
    await page.locator("#threadModalName").fill("made anew");
    await page.keyboard.press("Enter");
    await expect(page.locator(".chat-title")).toContainText("made anew");
    await expect(box).toBeEnabled();
    await box.focus();
    await page.locator("#newThreadBtn").focus();
    await expect(box).toBeEnabled();
    await expect(box).toHaveValue("hello world");
  } finally {
    await sql!`DELETE FROM threads WHERE user_id = ${USER} AND name LIKE 'made %'`;
  }
});

test("the last thread is deleted with the keyboard: the focus goes from its button to the one for a new thread", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  const gone = await onlyThisThread(page);
  await openAnswered(page);
  await page.locator(`.thread-item-delete[data-delete-id="${answered}"]`).focus();
  await page.keyboard.press("Enter");
  await gone();
  await expect(page.locator("#threadList")).toHaveText("No threads");
  await expect(page.locator("#newThreadBtn")).toBeFocused();
});

test("the last thread is deleted while somebody writes in a field of its own: the next key presses nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  const gone = await onlyThisThread(page);
  await openAnswered(page);
  // As the field for a Jira task stands under an answer.
  await bubble(page, answers[3]!.id).evaluate((n) => n.insertAdjacentHTML("beforeend", '<input id="probe">'));
  await page.locator(`.thread-item-delete[data-delete-id="${answered}"]`).dispatchEvent("click");
  await page.locator("#probe").focus();
  await page.keyboard.type("hello");
  await gone();
  await page.keyboard.type(" and more");
  expect(await focusNow(page)).toBe("nothing");
  await expect(page.locator("#threadModalBackdrop")).toBeHidden();
  await expect(page.locator("#chatInput")).toBeDisabled();
});

test("each drawer has a button that closes it, as wide as a thumb, and only while it is a drawer", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 800 });
  for (const [base, name] of [[BASE, "Close"], [NAIS_BASE, "Lukk"]] as const) {
    await page.setViewportSize({ width: 700, height: 800 });
    await openAnswered(page, base);
    for (const id of ["threadsBtn", "sideBtn"] as const) {
      const shut = page.locator(COLUMN[id]).getByRole("button", { name, exact: true });
      await expect(shut).toHaveCount(0);
      for (const by of ["key", "mouse"]) {
        await (by === "key" ? byKey(page, id) : page.locator(`#${id}`).click());
        await expect(shut).toBeInViewport({ ratio: 1 });
        const box = (await shut.boundingBox())!;
        expect([Math.min(box.width, box.height) >= 44, box.x + box.width <= 700]).toEqual([true, true]);
        if (by === "key") {
          // Reached with Tab, and not where the focus starts.
          await expect(shut).not.toBeFocused();
          for (let n = 0; n < 40 && !(await shut.evaluate((b) => b === document.activeElement)); n++) await page.keyboard.press("Tab");
          await expect(shut).toBeFocused();
          await page.keyboard.press("Enter");
        } else await shut.click();
        expect([id, by, await drawersNow(page), await focusNow(page)]).toEqual([id, by, FREE, id]);
      }
    }
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(page.locator(".sim-sidebar .drawer-shut")).toBeHidden();
    await page.setViewportSize({ width: 1440, height: 800 });
    await expect(page.locator(".drawer-shut").filter({ visible: true })).toHaveCount(0);
  }
});

test("a window dragged across a width: a focus on what is hidden goes to the column it stood in, or to its button", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await openAnswered(page);
  const name = page.locator(".thread-item-name").first();
  const landed: string[] = [];
  for (const [from, what, to] of [
    [700, "threads ×", 1200], [700, "threads ×", 900], [1000, "side ×", 1440], [700, "side ×", 1440], [700, "threads button", 1200], [1000, "side button", 1440],
    [1440, "thread", 700], [1440, "side tab", 1000], [1440, "side tab", 700], [1440, "source", 1000], [1440, "source", 700],
    [1440, "thread", 900], [1440, "thread left", 700], [1440, "message", 700], [700, "message", 1440], [1440, "theme", 700],
  ] as const) {
    await narrowTo(page, from);
    const id = what.startsWith("side") ? "sideBtn" : "threadsBtn";
    if (what.endsWith("×")) {
      await byKey(page, id);
      await page.locator(`${COLUMN[id]} .drawer-shut`).focus();
    } else if (what.endsWith("button")) await page.locator(`#${id}`).focus();
    else if (what === "side tab") await page.locator("[data-ins-tab]").first().focus();
    else if (what === "source") {
      await page.locator('[data-ins-tab="sources"]').click();
      await showIn(page.locator("#inspectorSources .src-card").first()).focus();
    } else await (what === "message" ? page.locator("#chatInput") : what === "theme" ? page.locator("#themeToggle") : name).focus();
    // A press on nothing: the reader has left it.
    if (what === "thread left") await page.locator(".chat-title").click();
    await narrowTo(page, to);
    const at = await page.evaluate(() => {
      const n = document.activeElement as HTMLElement;
      if (n === document.body) return "nothing";
      return n.checkVisibility({ visibilityProperty: true }) ? n.id || (n.closest(".sim-inspector") ? "in the side column" : n.className) : "hidden";
    });
    landed.push(`${from} ${what} ${to}: ${at}`);
  }
  expect(landed).toEqual([
    "700 threads × 1200: newThreadBtn", "700 threads × 900: newThreadBtn", "1000 side × 1440: in the side column", "700 side × 1440: in the side column",
    "700 threads button 1200: newThreadBtn", "1000 side button 1440: in the side column",
    "1440 thread 700: threadsBtn", "1440 side tab 1000: sideBtn", "1440 side tab 700: sideBtn", "1440 source 1000: sideBtn", "1440 source 700: sideBtn",
    "1440 thread 900: thread-item-name", "1440 thread left 700: nothing", "1440 message 700: chatInput", "700 message 1440: chatInput", "1440 theme 700: themeToggle",
  ]);
});

test("a thread is picked and deleted with the keyboard, and the focus lives through every new list", async ({ page }) => {
  const [two, one] = [await newThread("deleted by key"), await newThread("picked by key")];
  await page.setViewportSize({ width: 1440, height: 800 });
  const live = await openLive(page);
  page.on("dialog", (d) => void d.accept());
  const row = (id: string) => page.locator(`.thread-item[data-id="${id}"]`);
  const pick = (id: string) => row(id).locator(".thread-item-name");
  const isOpen = () => page.locator(".thread-item [aria-current]").evaluateAll((all) => all.map((n) => n.closest<HTMLElement>(".thread-item")!.dataset.id));
  try {
    expect(await isOpen()).toEqual([answered]);
    expect(await page.locator("button button, button a, a button").count()).toBe(0);
    // From the button above the list: the first thread, its delete button, the next one.
    await page.locator("#newThreadBtn").focus();
    const stops = async (key: string) => {
      await page.keyboard.press(key);
      return page.evaluate(() => { const n = document.activeElement!; return [n.closest<HTMLElement>(".thread-item")?.dataset.id, n.className]; });
    };
    const first = await page.locator(".thread-item").first().getAttribute("data-id");
    expect(await stops("Tab")).toEqual([first, "thread-item-name"]);
    expect(await stops("Tab")).toEqual([first, "thread-item-delete"]);
    // It is seen while it has the focus.
    await expect(row(first!).locator(".thread-item-delete")).toHaveCSS("opacity", "1");
    expect(await stops("Shift+Tab")).toEqual([first, "thread-item-name"]);
    await expect(row(first!)).toHaveCSS("outline-style", "solid");

    for (const key of ["Enter", "Space"]) {
      await pick(one).focus();
      await page.keyboard.press(key);
      await expect(page.locator(".chat-title")).toContainText("picked by key");
      expect([key, await isOpen()]).toEqual([key, [one]]);
      await expect(pick(one)).toBeFocused();
      await pick(answered).press("Enter");
      await expect(page.locator(".chat-title")).toContainText("answered");
      await expect(pick(answered)).toBeFocused();
    }
    // The list is drawn again with this thread in another place: a message came.
    const place = (id: string) => page.locator(".thread-item").evaluateAll((all, id) => all.findIndex((n) => (n as HTMLElement).dataset.id === id), id);
    const before = await place(answered);
    await row(answered).evaluate((n) => { (n as unknown as { old: boolean }).old = true; });
    live.answer("99999999-0000-4000-8000-000000000002", "One more thing.");
    await expect.poll(() => row(answered).evaluate((n) => !(n as unknown as { old?: boolean }).old)).toBe(true);
    expect([before, await place(answered)]).toEqual([before, before === 0 ? 0 : expect.any(Number)]);
    await expect(pick(answered)).toBeFocused();
    // And a delete button that has the focus keeps it.
    await row(two).locator(".thread-item-delete").focus();
    await row(two).evaluate((n) => { (n as unknown as { old: boolean }).old = true; });
    live.answer("99999999-0000-4000-8000-000000000006", "And another.");
    await expect.poll(() => row(two).evaluate((n) => !(n as unknown as { old?: boolean }).old)).toBe(true);
    await expect(row(two).locator(".thread-item-delete")).toBeFocused();

    // Deleted: the focus goes to the thread that stands there now, and the open one stays open.
    const next = await page.locator(".thread-item").evaluateAll((all, id) => {
      const at = all.findIndex((n) => (n as HTMLElement).dataset.id === id);
      return ((all[at + 1] ?? all[at - 1]) as HTMLElement).dataset.id!;
    }, two);
    await expect(row(two).getByRole("button", { name: "Delete thread deleted by key" })).toHaveCount(1);
    await row(two).locator(".thread-item-delete").focus();
    await page.keyboard.press("Enter");
    await expect(row(two)).toHaveCount(0);
    expect(next).not.toBe(await page.locator(".thread-item").first().getAttribute("data-id"));
    await expect(pick(next)).toBeFocused();
    expect(await isOpen()).toEqual([answered]);

    // In the drawer: a pick closes it, and gives the focus back to its button.
    await narrowTo(page, 390);
    await byKey(page, "threadsBtn");
    await pick(one).press("Enter");
    await expect(page.locator(".chat-title")).toContainText("picked by key");
    expect([await drawersNow(page), await focusNow(page)]).toEqual([FREE, "threadsBtn"]);
  } finally {
    await sql!`DELETE FROM threads WHERE id IN (${one}, ${two})`;
  }
});

test("a document opened from an answer has the focus, and gives it back to its link", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  const links = await withDocuments(page);
  const doc = page.locator("#docOverlay");
  const link = links.nth(1);
  const inDoc = () => doc.evaluate((n) => n.contains(document.activeElement));
  for (const [way, shut] of [
    ["Back", () => page.locator(".doc-panel-close").press("Enter")],
    ["a press on Back", () => page.locator(".doc-panel-close").click()],
    ["Escape", () => page.keyboard.press("Escape")],
    ["a press beside it", () => doc.click({ position: { x: 5, y: 300 } })],
  ] as const) {
    await link.press("Enter");
    await expect(doc).toBeVisible();
    await expect(page.locator("#docPanelBody")).toContainText("Neap tide");
    expect([way, await inDoc()]).toEqual([way, true]);
    await shut();
    await expect(doc).toBeHidden();
    await expect(link, way).toBeFocused();
  }
  // Something else has the focus since, and what opened it is gone.
  await link.press("Enter");
  await page.locator("#chatInput").focus();
  await page.locator(".doc-panel-close").dispatchEvent("click");
  await expect(page.locator("#chatInput")).toBeFocused();
  await link.press("Enter");
  await link.evaluate((n) => n.remove());
  await page.keyboard.press("Escape");
  await expect(doc).toBeHidden();
  // The browser takes the focus from what is hidden with its next frame.
  await expect.poll(() => focusNow(page)).toBe("nothing");
});
