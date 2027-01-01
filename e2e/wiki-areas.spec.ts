/**
 * The areas view (plan `muninn-fag-wiki-areas`, P4): an areas wiki's rail
 * section and `?area=<id>` over a seeded `kind: "areas"` `.work-map.json`.
 *
 * The counts, windows and markup are unit-tested (`wiki-areas.test.ts`); what
 * only a real page can hold:
 *
 *  1. **The rail** draws one card per area and a «Hele wikien» row, in the
 *     wiki's Norwegian chrome, and no Your work card or effort heading.
 *  2. **`?area=`** opens from a card (pushState) with three columns, survives
 *     a reload and Back; the window chips and «Uten meg» change the counts in
 *     the rail and the pane at once.
 *  3. **Effort links**: an effort of a registered work wiki opens its
 *     `?effort=` page there; an unregistered one is plain text.
 *  4. **No map** and an **unreadable map** say different things; a **work map
 *     left under an areas config** says it is another kind and draws no work
 *     surface.
 *  5. **A work wiki** keeps its effort rail and draws no Areas section; its
 *     `?area=` says it has no areas, not «no map yet».
 *  6. The selected card and the status bar paint the theme's tokens, read off
 *     a body probe, in light and dark.
 *  7. A search hides the Areas section; the pane's chips keep focus through
 *     Enter; a project or Jira facet change rewrites the open pane's links.
 *  8. P4b: the home's «Alle områder» table counts what the cards count, with
 *     a «Uten område» row (and «—» for a map without the field); an effort
 *     opens to its fag pages in place; keys link to the configured Jira
 *     browse URL (plain text without one); `?area=` fills the right panel.
 *  9. P5: a fag page's status line carries its efforts (a wiki-wide one left
 *     out) and «I arbeid» with ten open issues, Jira links or plain keys;
 *     opening the list moves neither its toggle nor «Om siden», and Tab
 *     leaves it forward.
 *
 * One muninn on its own port over six temp wikis; `WIKI_ANSWER_OWNER` is a
 * synthetic name. `SCHEDULER_ENABLED=false` keeps every map run off. No model calls.
 */

import { test, expect, type Locator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { colorParser, paintedContrast, token } from "./contrast.ts";
import { stubBootLine } from "./wiki-work-card-fixture.ts";

test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
});

const PORT = e2ePort("wiki-areas");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

/** The registered work wiki (kind work), the Norwegian areas wiki pointing at
 *  it, an English one pointing at an unregistered wiki, and two without a map. */
const WORK = "e2e-ar-work";
const FAG = "e2e-ar-fag";
const EN = "e2e-ar-en";
const NOMAP = "e2e-ar-nomap";
const BAD = "e2e-ar-bad";
/** Declares areas, but its stored map is still a work map. */
const STALE = "e2e-ar-stale";
const OWNER = "Ada Admin";
/** The Norwegian wiki's configured Jira browse URL (P4b); a synthetic host. */
const BROWSE = "https://jira.example.test/browse/";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const roots: Record<string, string> = {};
let server: ChildProcess | undefined;

const md = (title: string, extra = "") => `---\ntitle: ${title}\n${extra}---\n\nBody of ${title}.\n`;
const utc = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

function workMapJson(runAtMs: number): string {
  const e = (id: string, name: string, state: string, page: string) => ({
    id, name, aliases: [], oneLine: `${name} in short.`, state, pages: [{ id: page, role: "plan" }], why: "", confidence: 0.9, next: "", related: [], daily: [],
  });
  return JSON.stringify({
    version: 1,
    wiki: WORK,
    runAtMs,
    model: "test-model",
    coverage: { sessionsSinceMs: runAtMs - 8 * DAY, sessionsAsOfMs: runAtMs, touchWindowDays: 28, activePages: 3, threads: 0, logEntries: 0, digestChars: 1, warnings: [] },
    summary: "",
    needsYou: [],
    themes: [],
    efforts: [
      e("invoices", "Invoice rework", "active", "plans/invoices.mdx"),
      e("ledger", "Ledger cleanup", "proposed", "plans/ledger.mdx"),
      e("sweep", "Wiki sweep", "active", "plans/sweep.mdx"),
    ],
    loose: [],
  });
}

/** Five areas. Billing holds the window cases: three issues 5, 20 and 50 days
 *  before the work map's run, the 5-day one assigned to the owner. */
function areasMapJson(runAtMs: number, workWiki: string, withUnplaced = false): string {
  const issue = (key: string, days: number, assignee: string, status: string) => ({
    key, summary: `Task ${key}`, status, assignee, reporter: "Cy Cache", updated: utc(runAtMs - days * DAY),
  });
  const b1 = issue("DEMO-1", 5, OWNER, "Done");
  const b2 = issue("DEMO-2", 20, "Bo Byte", "In Progress");
  const b3 = issue("DEMO-3", 50, "Di Data", "Open");
  const effort = (id: string, name: string, state: string) => ({
    id, name, oneLine: `${name} in short.`, state,
    pages: [{ relPath: "concepts/Invoice.md", via: ["sister", "jira:DEMO-7"] }, { relPath: "concepts/Refund.md", via: ["log"] }],
  });
  const empty = (id: string, name: string) => ({ id, name, pages: [] as string[], efforts: [], epics: [], issues: [], people: [], log: [] });
  return JSON.stringify({
    version: 1,
    kind: "areas",
    runAtMs: runAtMs + HOUR,
    windows: { logDays: 45, jiraDays: 60 },
    workWiki: { name: workWiki, runAtMs },
    snapshotAt: utc(runAtMs - DAY),
    areas: [
      {
        id: "billing",
        name: "Billing",
        pages: ["concepts/Invoice.md", "concepts/Refund.md"],
        efforts: [effort("invoices", "Invoice rework", "active"), effort("ledger", "Ledger cleanup", "proposed")],
        epics: [{ key: "DEMO-100", summary: "Invoice epic", status: "Open", efforts: ["invoices"], issues: [b1, b2, b3] }],
        issues: [b1, b2, b3],
        people: [OWNER, "Cy Cache", "Bo Byte", "Di Data"],
        log: [{ date: utc(runAtMs - 2 * DAY).slice(0, 10), kind: "update", title: "Invoice page rewritten", pages: ["concepts/Invoice.md"] }],
      },
      empty("shipping", "Shipping"),
      empty("support", "Support"),
      empty("platform", "Platform"),
      empty("records", "Records"),
    ],
    // The «Whole wiki» effort reaches Refund by DEMO-7 too: one key on two of its rows.
    wholeWiki: [{ ...effort("sweep", "Wiki sweep", "active"), pages: [{ relPath: "concepts/Invoice.md", via: ["sister", "jira:DEMO-7"] }, { relPath: "concepts/Refund.md", via: ["log", "jira:DEMO-7"] }] }],
    // P4b: issues no area fits, 10 and 40 days before the run (an older map has no field).
    ...(withUnplaced ? { unplaced: [issue("DEMO-8", 10, "Bo Byte", "Open"), issue("DEMO-9", 40, "Di Data", "Open")] } : {}),
    // P5: twelve open issues Invoice cites, stored oldest first (DEMO-311); the page line sorts them newest first (DEMO-300).
    pageJira: { "concepts/Invoice.md": Array.from({ length: 12 }, (_, k) => issue(`DEMO-${311 - k}`, 11 - k, "Bo Byte", "Open")) },
    warnings: [],
  });
}

test.beforeAll(async () => {
  const runAt = Date.now() - 2 * HOUR;
  for (const name of [WORK, FAG, EN, NOMAP, BAD, STALE]) roots[name] = await mkdtemp(path.join(tmpdir(), `muninn-e2e-${name}-`));
  await mkdir(path.join(roots[WORK]!, "plans"), { recursive: true });
  for (const [rel, title] of [["plans/invoices.mdx", "Invoice plan"], ["plans/ledger.mdx", "Ledger plan"], ["plans/sweep.mdx", "Sweep plan"]] as const) {
    await writeFile(path.join(roots[WORK]!, rel), md(title, "plan_status: in-flight\n"), "utf8");
  }
  await writeFile(path.join(roots[WORK]!, ".work-map.json"), workMapJson(runAt), "utf8");
  for (const name of [FAG, EN, NOMAP, BAD, STALE]) {
    await mkdir(path.join(roots[name]!, "concepts"), { recursive: true });
    await mkdir(path.join(roots[name]!, "sources/jira"), { recursive: true });
    await writeFile(path.join(roots[name]!, "concepts/Invoice.md"), md("Invoice"), "utf8");
    await writeFile(path.join(roots[name]!, "concepts/Refund.md"), md("Refund"), "utf8");
    await writeFile(path.join(roots[name]!, "sources/jira/DEMO-100.md"), md("DEMO-100"), "utf8");
    await writeFile(
      path.join(roots[name]!, ".wiki-reader.json"),
      JSON.stringify({ ...(name === EN ? {} : { language: "no" }), workMap: { kind: "areas" } }),
      "utf8",
    );
  }
  await writeFile(path.join(roots[FAG]!, ".work-map.json"), areasMapJson(runAt, WORK, true), "utf8");
  // A project and a Jira facet on the Norwegian wiki, for the facet-change test,
  // and an areas block naming a Jira browse URL (P4b; no run reads it here).
  const areasBlock = {
    workWiki: WORK,
    folders: ["concepts"],
    areas: [{ id: "billing", name: "Billing", tags: [], words: [] }],
    fallback: "billing",
    jira: { projectKey: "DEMO", epicTypes: ["Epic"], doneStatuses: ["Done"], browseUrl: BROWSE },
    logJoin: { minTokenLength: 8, prefixTrim: 3, tokenScore: 3, titleKeyScore: 3, bodyKeysScore: 1, bodyKeysMin: 2, minScore: 2 },
  };
  await writeFile(
    path.join(roots[FAG]!, ".wiki-reader.json"),
    JSON.stringify({ language: "no", workMap: { kind: "areas" }, project: { frontmatter: ["project"] }, areas: areasBlock }),
    "utf8",
  );
  await writeFile(path.join(roots[FAG]!, "concepts/Invoice.md"), md("Invoice", "project: reader\njira: [DEMO-7]\n"), "utf8");
  await writeFile(path.join(roots[EN]!, ".work-map.json"), areasMapJson(runAt, "unregistered-wiki"), "utf8");
  await writeFile(path.join(roots[BAD]!, ".work-map.json"), "{ not json", "utf8");
  await writeFile(path.join(roots[STALE]!, ".work-map.json"), workMapJson(runAt), "utf8");
  await assertPortFree(PORT);
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WORK_MAP_WIKIS: "",
      WIKI_DIR: "",
      WIKI_ANSWER_OWNER: `${OWNER} (Z999999)`,
      WIKI_EXTRA: [WORK, FAG, EN, NOMAP, BAD, STALE].map((n) => `${n}=${roots[n]}`).join(","),
    },
    stdio: "ignore",
    detached: true,
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${FAG}`);
});

test.afterAll(async () => {
  if (server?.pid) {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      server.kill("SIGTERM");
    }
  }
  for (const r of Object.values(roots)) await rm(r, { recursive: true, force: true });
});

const card = (page: Page, id: string) => page.locator(`#wikiList [data-area-link="${id}"]`);
const counts = (page: Page, id: string) => card(page, id).locator("[data-area-counts]");

test("the rail draws the areas and «Hele wikien» in Norwegian, and no work surface", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}`);
  await expect(page.locator('#wikiList [data-section="areas"] .wiki-sec-label')).toHaveText("Områder");
  await expect(page.locator("#wikiList [data-area-link]")).toHaveCount(5);
  await expect(page.locator('#wikiList [data-section="areas-whole"]')).toHaveText("Hele wikien");
  await expect(page.locator('#wikiList [data-area-whole="sweep"]')).toContainText("Wiki sweep");
  await expect(page.locator('#wikiList [data-area-whole="sweep"]')).not.toContainText("vedlikehold");
  await expect(page.locator("#wikiList [data-area-without-me]")).toHaveText("Uten meg");
  await expect(page.locator("#wikiList [data-area-window]")).toHaveText(["14 d", "30 d", "60 d"]);
  await expect(counts(page, "billing")).toHaveText("2 innsatser · 1 epic · 2 Jira-saker");
  await expect(card(page, "billing")).toContainText("◆ Invoice rework");
  await expect(card(page, "billing")).toContainText("✎ 1 innholdsendring");
  await expect(page.locator("#wikiList .wiki-areas-asof")).toContainText("Jira per");
  // An areas map is no work map: no Your work card, no effort heading.
  await expect(page.locator("#wikiWorkCard")).toBeHidden();
  await expect(page.locator("#wikiList .wiki-list-group.effort")).toHaveCount(0);
  // View options' checkbox says areas, and turning it off hides the section.
  await page.locator("#wikiOptionsBtn, [aria-controls='wikiOptionsPane']").first().click();
  const toggle = page.locator("#wikiEffortsToggle");
  await expect(toggle).toBeVisible();
  await expect(toggle).toContainText("vis områder");
  await page.locator("#wikiGroupEfforts").uncheck();
  await expect(page.locator('#wikiList [data-section="areas"]')).toHaveCount(0);
  await page.locator("#wikiGroupEfforts").check();
  await expect(page.locator('#wikiList [data-section="areas"]')).toHaveCount(1);
});

test("a card opens ?area= with three columns; windows and «Uten meg» change the counts", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}`);
  await card(page, "billing").click();
  await expect(page).toHaveURL(/[?&]area=billing\b/);
  const pane = page.locator("#wikiAreaPage");
  await expect(pane).toHaveAttribute("data-area", "billing");
  await expect(pane.locator("h1")).toHaveText("Billing");
  await expect(pane.locator("[data-area-col]")).toHaveCount(3);
  await expect(pane.locator('[data-area-col="wiki"]')).toContainText("Invoice page rewritten");
  await expect(pane.locator('[data-area-col="work"] h2')).toHaveText(`Innsatser i ${WORK}`);
  // Effort states read in English as on the effort page; the pages heading and the chip group's name are Norwegian.
  await expect.soft(pane.locator('[data-area-col="work"] .wiki-wm-state.wm-state-active').first()).toHaveText("aktiv");
  await expect.soft(pane.locator('[data-area-col="wiki"] h3')).toHaveText(/^Sider \(\d+\)$/);
  await expect.soft(pane.getByRole("group", { name: "Tidsvindu og filter", exact: true })).toHaveCount(1);
  await expect(pane.locator('[data-area-col="jira"] [data-area-epic="DEMO-100"]')).toContainText("Invoice epic");
  // The seeded date is days ago: in the first days of January it is last year's, and has its year.
  await expect(pane.locator('[data-area-col="jira"] h2')).toHaveText(/^Jira per \d\d\.\d\d(\.\d{4})?$/);
  await expect(pane.locator('[data-area-epic="DEMO-100"] .wiki-area-bar')).toHaveAttribute("title", /^\d+ ferdig · \d+ under arbeid · \d+ åpne$/);
  await expect(card(page, "billing")).toHaveClass(/\bsel\b/);
  await expect(pane.locator("[data-area-lead-counts]")).toContainText("2 Jira-saker i 30 d");

  await page.locator('#wikiList [data-area-window="14"]').click();
  await expect(counts(page, "billing")).toHaveText("2 innsatser · 1 epic · 1 Jira-sak");
  await expect(pane.locator("[data-area-lead-counts]")).toContainText("1 Jira-sak i 14 d");
  await page.locator('#wikiList [data-area-window="60"]').click();
  await expect(counts(page, "billing")).toHaveText("2 innsatser · 1 epic · 3 Jira-saker");
  // The epic lists its issues in the window; the owner's one goes with «Uten meg».
  await pane.locator('[data-area-epic="DEMO-100"] summary').click();
  await expect(pane.locator('[data-area-epic="DEMO-100"] [data-area-issue]')).toHaveCount(3);
  await page.locator("#wikiList [data-area-without-me]").click();
  await expect(page.locator("#wikiList [data-area-without-me]")).toHaveAttribute("aria-pressed", "true");
  await expect(counts(page, "billing")).toHaveText("2 innsatser · 1 epic · 2 Jira-saker");
  await expect(pane.locator('[data-area-epic="DEMO-100"] [data-area-issue]')).toHaveCount(2);
  await expect(pane.locator('[data-area-issue="DEMO-1"]')).toHaveCount(0);
  await expect(card(page, "billing").locator(".wiki-area-av.me")).toHaveCount(0);
  // The choice is kept per wiki: a reload keeps the area, the window and «Uten meg».
  await page.reload();
  await expect(page.locator("#wikiAreaPage")).toHaveAttribute("data-area", "billing");
  await expect(page.locator('#wikiList [data-area-window="60"]')).toHaveAttribute("aria-pressed", "true");
  await expect(counts(page, "billing")).toHaveText("2 innsatser · 1 epic · 2 Jira-saker");
  await page.locator("#wikiList [data-area-without-me]").click();
  await page.locator('#wikiList [data-area-window="30"]').click();
  // Back leaves the area for the overview.
  await page.goBack();
  await expect(page.locator("#wikiAreaPage")).toHaveCount(0);
  await expect(page).not.toHaveURL(/area=/);
});

test("a search hides the Areas section, so the hits head the rail; clearing it brings the section back", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}`);
  await expect(page.locator('#wikiList [data-section="areas"]')).toHaveCount(1);
  await page.locator("#wikiSearch").fill("Refund");
  await expect(page.locator('#wikiList [data-section="areas"]')).toHaveCount(0);
  await expect(page.locator('#wikiList .wiki-list-item[data-relpath="concepts/Refund.md"]').first()).toBeInViewport();
  await expect(page.locator("#wikiList [data-area-link]")).toHaveCount(0);
  await page.locator("#wikiSearch").fill("");
  await expect(page.locator('#wikiList [data-section="areas"]')).toHaveCount(1);
});

test("a window chip and «Uten meg» in the pane keep keyboard focus through Enter", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}&area=billing`);
  for (const sel of ['[data-area-window="14"]', "[data-area-without-me]", '[data-area-window="30"]', "[data-area-without-me]"]) {
    const chip = page.locator(`#wikiAreaPage ${sel}`);
    await chip.focus();
    const pressed = await chip.getAttribute("aria-pressed");
    await page.keyboard.press("Enter");
    await expect(chip).not.toHaveAttribute("aria-pressed", pressed!);
    await expect(chip).toBeFocused();
  }
});

test("a project or Jira facet change rewrites the open area pane's links", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}&area=billing`);
  const link = page.locator('#wikiAreaPage [data-area-col="wiki"] a[data-relpath="concepts/Invoice.md"]').first();
  await expect(link).toHaveAttribute("href", /relPath=concepts%2FInvoice\.md/);
  await expect(link).not.toHaveAttribute("href", /project=/);
  await page.locator("#wikiFiltersBtn").click();
  await page.locator('#projectChips [data-project="reader"]').click();
  await expect.poll(() => new URL(page.url()).searchParams.get("project")).toBe("reader");
  await expect(page.locator("#wikiAreaPage")).toHaveAttribute("data-area", "billing");
  await expect(link).toHaveAttribute("href", /[?&]project=reader\b/);
  await page.locator('#jiraChips [data-jira="DEMO-7"]').click();
  await expect.poll(() => new URL(page.url()).searchParams.get("jira")).toBe("DEMO-7");
  await expect(page.locator("#wikiAreaPage")).toHaveAttribute("data-area", "billing");
  await expect(link).toHaveAttribute("href", /[?&]jira=DEMO-7\b/);
});

test("an effort of a registered work wiki opens its ?effort= page; an unregistered one is text", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}&area=billing`);
  const link = page.locator('#wikiAreaPage [data-area-col="work"] a[data-area-effort="invoices"]');
  await expect(link).toHaveAttribute("href", `/wiki?wiki=${WORK}&effort=invoices`);
  await expect(page.locator(`#wikiList a[data-area-effort="sweep"]`)).toHaveAttribute("href", `/wiki?wiki=${WORK}&effort=sweep`);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`wiki=${WORK}&effort=invoices`));
  await expect(page.locator("#wikiEffortPage")).toHaveAttribute("data-effort", "invoices");

  await page.goto(`${BASE}/wiki?wiki=${EN}&area=billing`);
  await expect(page.locator('#wikiList [data-section="areas"] .wiki-sec-label')).toHaveText("Areas");
  await expect(page.locator('#wikiList [data-section="areas-whole"]')).toHaveText("Whole wiki");
  await expect(page.locator("#wikiList [data-area-without-me]")).toHaveText("Without me");
  await expect(counts(page, "billing")).toHaveText("2 efforts · 1 epic · 2 Jira issues");
  await expect(page.locator('#wikiAreaPage [data-area-effort="invoices"]')).toHaveCount(1);
  await expect(page.locator('#wikiAreaPage a[data-area-effort="invoices"]')).toHaveCount(0);
  await expect(page.locator(`#wikiList a[data-area-effort="sweep"]`)).toHaveCount(0);
});

test("no areas map yet and an unreadable map say different things", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${NOMAP}`);
  await expect(page.locator('#wikiList [data-areas-state="no-map"]')).toContainText("Ingen områdekart ennå");
  await page.goto(`${BASE}/wiki?wiki=${BAD}`);
  await expect(page.locator('#wikiList [data-areas-state="map-error"]')).toContainText("Kunne ikke lese områdekartet");
  await expect(page.locator('#wikiList [data-areas-state="no-map"]')).toHaveCount(0);
});

test("a work map left under an areas config says it is another kind and draws no work surface", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${STALE}`);
  await expect(page.locator('#wikiList [data-areas-state="other-kind"]')).toContainText("et arbeidskart, ikke et områdekart");
  await expect(page.locator('#wikiList [data-areas-state="no-map"]')).toHaveCount(0);
  await expect(page.locator("#wikiWorkCard")).toBeHidden();
  await expect(page.locator("#wikiList .wiki-list-group.effort")).toHaveCount(0);
});

test("?area= on a work wiki says it has no areas, not «no map yet», and leads back", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${WORK}&area=billing`);
  const pane = page.locator('#wikiAreaPage[data-area-status="not-areas"]');
  await expect(pane).toContainText("This wiki has no areas.");
  await expect(pane).not.toContainText("No areas map yet");
  await pane.locator("a[data-area-back]").click();
  await expect(page.locator("#wikiAreaPage")).toHaveCount(0);
  await expect(page).not.toHaveURL(/area=/);
});

test("a work wiki keeps its effort rail and draws no Areas section", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${WORK}`);
  await expect(page.locator("#wikiWorkCard")).toBeVisible();
  await expect(page.locator('#wikiList .wiki-list-group.effort[data-effort="invoices"]')).toBeVisible();
  await expect(page.locator('#wikiList [data-section="areas"]')).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const) {
  test(`the selected card and the status bar paint the theme's tokens (${theme})`, async ({ page }) => {
    await page.goto(`${BASE}/wiki?wiki=${FAG}&area=billing`);
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    const sel = card(page, "billing");
    await expect(sel).toHaveClass(/\bsel\b/);
    expect(await sel.evaluate((el) => getComputedStyle(el).borderTopColor)).toBe(await token(page, "--accent"));
    const done = sel.locator(".wiki-area-bar > i.done");
    expect(await done.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(await token(page, "--status-success", "backgroundColor"));
    const work = sel.locator(".wiki-area-bar > i.work");
    expect(await work.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(await token(page, "--status-warning", "backgroundColor"));
    const open = sel.locator(".wiki-area-bar > i.open");
    expect(await open.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(await token(page, "--status-info", "backgroundColor"));
    const name = sel.locator(".wiki-area-name");
    expect(await name.evaluate((el) => getComputedStyle(el).color)).toBe(await token(page, "--text-primary"));
  });
}

/** How visible an element's outline is: its fill, or its border ring when it
 *  has one, composited over what its ancestors paint, against that backdrop.
 *  WCAG 1.4.11 holds such a shape to 3:1. */
async function edgeContrast(loc: Locator): Promise<number> {
  const parse = await colorParser(loc.page());
  return loc.evaluate((el, parse) => {
    type C = { r: number; g: number; b: number; a: number };
    const rgba = (c: string): C => {
      const [r, g, b, a] = parse(c);
      return { r, g, b, a };
    };
    const over = (f: C, b: C): C => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
    const layers: C[] = [];
    for (let n = el.parentElement; n; n = n.parentElement) {
      const c = rgba(getComputedStyle(n).backgroundColor);
      if (c.a === 0) continue;
      layers.push(c);
      if (c.a >= 1) break;
    }
    let behind: C = { r: 255, g: 255, b: 255, a: 1 };
    for (const l of layers.reverse()) behind = over(l, behind);
    const lum = ({ r, g, b }: C) => {
      const ch = (v: number) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
    };
    const ratio = (x: C, y: C) => (Math.max(lum(x), lum(y)) + 0.05) / (Math.min(lum(x), lum(y)) + 0.05);
    const cs = getComputedStyle(el);
    const fill = over(rgba(cs.backgroundColor), behind);
    const ring = parseFloat(cs.borderTopWidth) >= 1 ? ratio(over(rgba(cs.borderTopColor), fill), behind) : 0;
    return Math.max(ratio(fill, behind), ring);
  }, parse);
}

/** A computed colour's hue in degrees. */
async function hueOf(loc: Locator, prop: "color" | "backgroundColor"): Promise<number> {
  const parse = await colorParser(loc.page());
  return loc.evaluate(
    (el, [parse, prop]) => {
      const [r, g, b] = parse(getComputedStyle(el)[prop as "color"]).map((v) => v / 255) as [number, number, number];
      const max = Math.max(r, g, b);
      const d = max - Math.min(r, g, b);
      if (d === 0) return 0;
      const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return (h * 60 + 360) % 360;
    },
    [parse, prop] as const,
  );
}
const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

/** An element's border box, its borders, and its text's glyph box (a Range over its contents), in px. */
async function boxes(loc: Locator) {
  return loc.evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    const t = r.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const border = { x: parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth), y: parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth) };
    return { w: b.width, h: b.height, left: b.left, right: b.right, top: b.top, bottom: b.bottom, border, textW: t.width, textH: t.height, textLeft: t.left, textRight: t.right, textTop: t.top, textBottom: t.bottom };
  });
}

/** The OS scheme (System's palettes) and the two explicit bases. */
const MODES = [
  { name: "system dark", scheme: "dark", attr: null },
  { name: "system light", scheme: "light", attr: null },
  { name: "base dark", scheme: "dark", attr: "dark" },
  { name: "base light", scheme: "light", attr: "light" },
] as const;

for (const m of MODES) {
  test(`avatars and state chips read in ${m.name}; the three status bands are three hues`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: m.scheme });
    await page.goto(`${BASE}/wiki?wiki=${FAG}&area=billing`);
    if (m.attr) await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), m.attr);
    const avs = [card(page, "billing").locator(".wiki-area-av:not(.me)").first(), page.locator("#wikiAreaPage .wiki-area-lead .wiki-area-av:not(.me)").first()];
    for (const av of avs) {
      await expect(av).toBeVisible();
      expect.soft(await av.evaluate((el) => getComputedStyle(el).color)).toBe(await token(page, "--text-secondary"));
      expect.soft(await av.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(10);
      expect.soft(await paintedContrast(av)).toBeGreaterThanOrEqual(4.5);
      expect.soft(await edgeContrast(av)).toBeGreaterThanOrEqual(3);
      // Geometry: a box of at least 20px that holds its initials unclipped.
      const g = await boxes(av);
      expect.soft(Math.min(g.w, g.h), "avatar box").toBeGreaterThanOrEqual(20);
      expect.soft(g.textLeft, "initials inside the box").toBeGreaterThanOrEqual(g.left);
      expect.soft(g.textRight, "initials inside the box").toBeLessThanOrEqual(g.right);
      expect.soft(g.textTop, "initials inside the box").toBeGreaterThanOrEqual(g.top);
      expect.soft(g.textBottom, "initials inside the box").toBeLessThanOrEqual(g.bottom);
    }
    for (const state of ["proposed", "active"]) {
      const chip = page.locator(`#wikiAreaPage [data-area-col="work"] .wiki-wm-state.wm-state-${state}`).first();
      await expect(chip).toBeVisible();
      expect.soft(await paintedContrast(chip)).toBeGreaterThanOrEqual(4.5);
      expect.soft(await edgeContrast(chip)).toBeGreaterThanOrEqual(3);
      // The ring adds its 1px a side and no vertical padding: the chip is its text line plus the ring.
      const g = await boxes(chip);
      expect.soft(g.h, "chip height").toBeLessThanOrEqual(g.textH + g.border.y + 0.5);
    }
    const bar = card(page, "billing").locator(".wiki-area-bar");
    const [done, work, open] = await Promise.all(["done", "work", "open"].map((k) => hueOf(bar.locator(`i.${k}`), "backgroundColor")));
    for (const [a, b] of [[done, work], [done, open], [work, open]] as const) expect.soft(hueGap(a!, b!), `hues ${a} vs ${b}`).toBeGreaterThanOrEqual(60);
  });
}

for (const m of MODES.slice(0, 2)) {
  test(`an epic shows a disclosure mark and keeps its page link outside <summary> (${m.name})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: m.scheme });
    await page.goto(`${BASE}/wiki?wiki=${FAG}&area=billing`);
    const epic = page.locator('#wikiAreaPage [data-area-epic="DEMO-100"]');
    const summary = epic.locator("summary");
    const mark = () => summary.evaluate((el) => getComputedStyle(el, "::before").content);
    await expect(summary).toBeVisible();
    // The glyph is decoration: the accessible name starts with the Jira key.
    await expect(summary).toHaveAccessibleName(/^DEMO-100 /);
    expect(await mark()).toBe('"▸" / ""');
    expect(await summary.evaluate((el) => getComputedStyle(el, "::before").color)).toBe(await token(page, "--text-soft"));
    await expect(summary.locator("a")).toHaveCount(0);
    // The ▸ mark ends before the Jira key starts.
    const markBox = await summary.evaluate((el) => {
      const b = getComputedStyle(el, "::before");
      return { right: el.getBoundingClientRect().left + parseFloat(b.left) + parseFloat(b.width), w: parseFloat(b.width) };
    });
    expect(markBox.w, "the mark has a width").toBeGreaterThan(0);
    expect((await boxes(summary.locator(".wiki-area-key"))).textLeft, "the key starts after the mark").toBeGreaterThanOrEqual(markBox.right);
    // The keyboard opens it, and the epic's page link is then a plain link in the body.
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(epic).toHaveAttribute("open", "");
    expect(await mark()).toBe('"▾" / ""');
    const link = epic.locator('a[data-relpath="sources/jira/DEMO-100.md"]');
    await expect(link).toBeVisible();
    await link.click();
    await expect.poll(() => new URL(page.url()).searchParams.get("relPath")).toBe("sources/jira/DEMO-100.md");
  });
}

// ── P4b ─────────────────────────────────────────────────────────────────
const overview = (page: Page) => page.locator("#wikiAreasOverview");
const ovCell = (page: Page, row: string, col: string) => overview(page).locator(`[data-area-row="${row}"] [data-col="${col}"]`);

test("the home shows «Alle områder»: per area what its card counts, and «Uten område» in the window", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}`);
  await expect(overview(page).locator("h2")).toHaveText("Alle områder");
  await expect(overview(page).locator("tbody tr[data-area-row]")).toHaveCount(6);
  await expect(overview(page).locator("thead th")).toHaveText(["Område", "Sider", "Endret 45 d", "Innsatser", "Epics", "Jira-saker 30 d", "Personer"]);
  await expect(page.locator("#wikiList [data-areas-all]")).toHaveAttribute("aria-current", "page");
  // Each row's efforts, epics and issues equal its card's, in every window.
  const agree = async () => {
    for (const id of ["billing", "shipping", "support", "platform", "records"]) {
      const text = await counts(page, id).innerText();
      const n = (re: RegExp) => Number(text.match(re)?.[1] ?? 0);
      await expect(ovCell(page, id, "issues")).toHaveText(String(n(/(\d+) Jira-sak/)));
      await expect(ovCell(page, id, "epics")).toHaveText(String(n(/(\d+) epic/)));
      await expect(ovCell(page, id, "efforts")).toHaveText(String(n(/(\d+) innsats/)));
    }
  };
  await expect(ovCell(page, "billing", "issues")).toHaveText("2");
  await expect(ovCell(page, "billing", "pages")).toHaveText("2");
  await expect(ovCell(page, "billing", "changes")).toHaveText("1");
  await expect(ovCell(page, "none", "issues")).toHaveText("1");
  await agree();
  // The table's chips and the rail's share one choice.
  await overview(page).locator('[data-area-window="60"]').click();
  await expect(page.locator('#wikiList [data-area-window="60"]')).toHaveAttribute("aria-pressed", "true");
  await expect(ovCell(page, "billing", "issues")).toHaveText("3");
  await expect(ovCell(page, "none", "issues")).toHaveText("2");
  // The change column counts the stored log window, whatever the chip.
  await expect(overview(page).locator("thead th")).toHaveText(["Område", "Sider", "Endret 45 d", "Innsatser", "Epics", "Jira-saker 60 d", "Personer"]);
  await agree();
  await overview(page).locator("[data-area-without-me]").click();
  await expect(ovCell(page, "billing", "issues")).toHaveText("2");
  await agree();
  await overview(page).locator("[data-area-without-me]").click();
  await overview(page).locator('[data-area-window="30"]').click();
  // A row opens its area; «Alle områder» in the rail comes back home.
  await overview(page).locator('a[data-area-link="billing"]').click();
  await expect(page).toHaveURL(/[?&]area=billing\b/);
  await expect(page.locator("#wikiList [data-areas-all]")).not.toHaveAttribute("aria-current", "page");
  await page.locator("#wikiList [data-areas-all]").click();
  await expect(page).not.toHaveURL(/area=/);
  await expect(overview(page).locator("tbody tr[data-area-row]")).toHaveCount(6);
  // A map written before the field: «—», not an error.
  await page.goto(`${BASE}/wiki?wiki=${EN}`);
  await expect(overview(page).locator("h2")).toHaveText("All areas");
  await expect(ovCell(page, "none", "issues").locator('[aria-hidden="true"]')).toHaveText("—");
  await expect(ovCell(page, "billing", "issues")).toHaveText("2");
  // A work wiki's home has no such table.
  await page.goto(`${BASE}/wiki?wiki=${WORK}`);
  await expect(page.locator("#wikiWorkCard")).toBeVisible();
  await expect(overview(page)).toHaveCount(0);
});

test("an effort opens to the fag pages it reaches, with how; it stays open through a repaint; «Hele wikien» too", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}&area=billing`);
  const fold = page.locator('#wikiAreaPage [data-area-effort-card="invoices"] details[data-area-pages="invoices"]');
  await expect(fold.locator("summary")).toHaveText("Invoice rework: 2 sider");
  await expect(fold).not.toHaveAttribute("open", "");
  await fold.locator("summary").click();
  await expect(fold).toHaveAttribute("open", "");
  const invoice = fold.locator('[data-area-page="concepts/Invoice.md"]');
  await expect(invoice.locator("a[data-relpath]")).toHaveText("Invoice");
  await expect(invoice.locator(".wiki-area-via")).toHaveText("søster · DEMO-7 (åpnes i ny fane)");
  await expect(invoice.locator('a[data-area-jira="DEMO-7"]')).toHaveAttribute("href", `${BROWSE}DEMO-7`);
  await expect(fold.locator('[data-area-page="concepts/Refund.md"] .wiki-area-via')).toHaveText("logg");
  // The effort's own link to the work wiki stays.
  await expect(page.locator('#wikiAreaPage a[data-area-effort="invoices"]')).toHaveAttribute("href", `/wiki?wiki=${WORK}&effort=invoices`);
  // A window change repaints the pane; the list stays open.
  await page.locator('#wikiList [data-area-window="14"]').click();
  await expect(page.locator("[data-area-lead-counts]")).toContainText("i 14 d");
  await expect(fold).toHaveAttribute("open", "");
  await page.locator('#wikiList [data-area-window="30"]').click();
  // «Hele wikien» in the rail opens the same way, and a page in it opens in the reader.
  const whole = page.locator('#wikiList [data-area-whole="sweep"] details[data-area-pages="sweep"]');
  await whole.locator("summary").click();
  await expect(whole).toHaveAttribute("open", "");
  await whole.locator('a[data-relpath="concepts/Refund.md"]').click();
  await expect.poll(() => new URL(page.url()).searchParams.get("relPath")).toBe("concepts/Refund.md");
  await expect(page.locator('#wikiList [data-area-whole="sweep"] details[data-area-pages="sweep"]')).toHaveAttribute("open", "");
});

test("keys and epics link to the configured Jira browse URL, the stub page stays second; none configured, plain text", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}&area=billing`);
  const jira = page.locator('#wikiAreaPage [data-area-col="jira"]');
  const issueKey = jira.locator('[data-area-issue="DEMO-2"] a[data-area-jira="DEMO-2"]');
  await expect(issueKey).toHaveAttribute("href", `${BROWSE}DEMO-2`);
  await expect(issueKey).toHaveAttribute("target", "_blank");
  await expect(issueKey).toHaveAttribute("rel", "noopener noreferrer");
  const epic = jira.locator('[data-area-epic="DEMO-100"]');
  await epic.locator("summary").click();
  await expect(epic.locator('.wiki-area-epic-page a[data-area-jira="DEMO-100"]')).toHaveAttribute("href", `${BROWSE}DEMO-100`);
  const stub = epic.locator('.wiki-area-epic-page a.wiki-area-stub[data-relpath="sources/jira/DEMO-100.md"]');
  await expect(stub).toHaveText("side");
  await expect(epic.locator("summary a")).toHaveCount(0);
  // No browse URL on the English wiki: keys stay text, the stub link as before.
  await page.goto(`${BASE}/wiki?wiki=${EN}&area=billing`);
  await expect(page.locator("#wikiAreaPage a[data-area-jira]")).toHaveCount(0);
  await expect(page.locator('#wikiAreaPage [data-area-issue="DEMO-2"] .wiki-area-key')).toHaveText("DEMO-2");
});

test("?area= fills the right panel with the area's pages, people and efforts; «Uten meg» narrows the people", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}&area=billing`);
  const conn = page.locator("#connBody");
  await expect(conn.locator('[data-area-conn="pages"] .wiki-ef-conn-title')).toHaveText("Sider i området (2)");
  await expect(conn.locator('[data-area-conn="pages"] a[data-relpath="concepts/Invoice.md"]')).toHaveText("Invoice");
  await expect(conn.locator('[data-area-conn="efforts"] .wiki-ef-conn-title')).toHaveText("Innsatser (2)");
  await expect(conn.locator('[data-area-conn="efforts"] a[data-area-effort="invoices"]')).toHaveText("Invoice rework");
  // 30 days: DEMO-1 (Ada, Cy) and DEMO-2 (Bo, Cy).
  await expect(conn.locator(".wiki-area-person")).toHaveText([OWNER, "Cy Cache", "Bo Byte"]);
  await page.locator("#wikiList [data-area-without-me]").click();
  await expect(conn.locator(".wiki-area-person")).toHaveText(["Bo Byte", "Cy Cache"]);
  await page.locator("#wikiList [data-area-without-me]").click();
  // A page link in the panel opens the page; going home leaves the area panel.
  await conn.locator('[data-area-conn="pages"] a[data-relpath="concepts/Invoice.md"]').click();
  await expect.poll(() => new URL(page.url()).searchParams.get("relPath")).toBe("concepts/Invoice.md");
  await expect(conn.locator("[data-area-conn]")).toHaveCount(0);
});

test("a screen reader hears the effort on a page fold, «ny fane» on a Jira link, and a panel person's name once", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}&area=billing`);
  await expect.soft(page.locator('#wikiAreaPage details[data-area-pages="invoices"] > summary')).toHaveAccessibleName("Invoice rework: 2 sider");
  await expect.soft(page.locator('#wikiList details[data-area-pages="sweep"] > summary')).toHaveAccessibleName(/^Wiki sweep: \d+ sider?$/);
  // The issue sits in its epic's fold: a closed fold's content has no name.
  await page.locator('#wikiAreaPage [data-area-epic="DEMO-100"] > summary').click();
  await expect.soft(page.locator('#wikiAreaPage [data-area-issue="DEMO-2"] a[data-area-jira="DEMO-2"]')).toHaveAccessibleName("DEMO-2 (åpnes i ny fane)");
  // Those names hold words nobody sees: the .wiki-sr-only rule must clip them to a 1 px box.
  for (const sr of [
    page.locator('#wikiAreaPage [data-area-issue="DEMO-2"] a[data-area-jira="DEMO-2"] .wiki-sr-only'),
    page.locator('#wikiAreaPage details[data-area-pages="invoices"] > summary .wiki-sr-only'),
  ]) {
    const hidden = await sr.evaluate((el) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return { position: s.position, overflow: s.overflow, clipPath: s.clipPath, w: r.width, h: r.height };
    });
    expect.soft(hidden).toEqual({ position: "absolute", overflow: "hidden", clipPath: "inset(50%)", w: 1, h: 1 });
  }
  const person = page.locator("#connBody [data-area-conn=\"people\"] li").filter({ hasText: "Bo Byte" });
  await expect.soft(person).toMatchAriaSnapshot("- listitem: Bo Byte");
});

test("the «Alle områder» table is named by its heading, each «—» reads as words, and «Uten område» explains itself without hover", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}`);
  await expect(overview(page).locator("table")).toHaveAccessibleName("Alle områder");
  for (const col of ["pages", "changes", "efforts", "epics", "people"]) await expect(ovCell(page, "none", col)).toHaveAccessibleName("telles ikke");
  await expect(overview(page).locator("#wikiAreasOvNone")).toBeVisible();
  await expect(overview(page).locator("#wikiAreasOvNone")).toHaveText("Uten område: Jira-saker som ikke passer i noe område, endret fra 30 dager før arbeidskartet ble kjørt.");
  await expect(overview(page).locator('[data-area-row="none"] th')).toHaveAccessibleDescription("Uten område: Jira-saker som ikke passer i noe område, endret fra 30 dager før arbeidskartet ble kjørt.");
  await page.goto(`${BASE}/wiki?wiki=${EN}`);
  await expect(overview(page).locator("table")).toHaveAccessibleName("All areas");
  await expect(ovCell(page, "none", "pages")).toHaveAccessibleName("not counted");
  await expect(ovCell(page, "none", "issues")).toHaveAccessibleName("not stored");
  await expect(overview(page).locator("#wikiAreasOvNone")).toHaveText("No area: Jira issues that fit no area, updated since 30 days before the work map's run. Not in this map: the next areas run stores it.");
});

test("the numeric column heads line up with their numbers; the area column stays left", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}`);
  await expect(ovCell(page, "billing", "issues")).toBeVisible();
  // The painted text's edges (a Range over the cell's contents), not the cells' boxes, which share a column.
  const edges = await overview(page).locator("table").evaluate((t) => {
    const box = (el: Element) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      return r.getBoundingClientRect();
    };
    const heads = [...t.querySelectorAll("thead th")];
    const row = t.querySelector('tbody tr[data-area-row="billing"]')!;
    return heads.map((th, i) => ({ col: (row.children[i] as HTMLElement).dataset.col ?? "area", head: box(th), cell: box(row.children[i]!) }))
      .map((e) => ({ col: e.col, left: Math.abs(e.head.left - e.cell.left), right: Math.abs(e.head.right - e.cell.right) }));
  });
  expect(edges.map((e) => e.col)).toEqual(["area", "pages", "changes", "efforts", "epics", "issues", "people"]);
  expect(edges[0]!.left).toBeLessThanOrEqual(1);
  for (const e of edges.slice(1)) expect(e.right, `${e.col}: ${JSON.stringify(edges)}`).toBeLessThanOrEqual(1);
});

for (const theme of ["light", "dark"] as const) {
  test(`the «Alle områder» table and the area's panel paint the theme's tokens (${theme})`, async ({ page }) => {
    await page.goto(`${BASE}/wiki?wiki=${FAG}`);
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    const link = overview(page).locator('a[data-area-link="billing"]');
    await expect(link).toBeVisible();
    expect(await link.evaluate((el) => getComputedStyle(el).color)).toBe(await token(page, "--accent-light"));
    expect(await ovCell(page, "billing", "issues").evaluate((el) => getComputedStyle(el).color)).toBe(await token(page, "--text-primary"));
    expect(await overview(page).locator('[data-area-row="none"] th').evaluate((el) => getComputedStyle(el).color)).toBe(await token(page, "--text-soft"));
    expect(await overview(page).locator("thead th").first().evaluate((el) => getComputedStyle(el).color)).toBe(await token(page, "--text-soft"));
    expect.soft(await paintedContrast(link)).toBeGreaterThanOrEqual(4.5);
    expect.soft(await paintedContrast(ovCell(page, "billing", "issues"))).toBeGreaterThanOrEqual(4.5);
    const all = page.locator("#wikiList [data-areas-all]");
    expect(await all.evaluate((el) => getComputedStyle(el).borderTopColor)).toBe(await token(page, "--accent"));
    await overview(page).locator('a[data-area-link="billing"]').click();
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    const person = page.locator("#connBody .wiki-area-person").first();
    await expect(person).toBeVisible();
    expect(await person.evaluate((el) => getComputedStyle(el).color)).toBe(await token(page, "--text-primary"));
    expect.soft(await paintedContrast(person)).toBeGreaterThanOrEqual(4.5);
    const fold = page.locator('#wikiAreaPage details[data-area-pages="invoices"] > summary');
    expect(await fold.evaluate((el) => getComputedStyle(el).color)).toBe(await token(page, "--text-secondary"));
    expect.soft(await paintedContrast(fold)).toBeGreaterThanOrEqual(4.5);
  });
}

test("rail focus survives a rail repaint on «Alle områder» and on a «Hele wikien» page-list toggle", async ({ page }) => {
  // A script click on a chip repaints the rail without moving focus, as a background repaint does.
  const repaintBy = (sel: string) => page.evaluate((s) => (document.querySelector(s) as HTMLElement).click(), sel);
  await page.goto(`${BASE}/wiki?wiki=${FAG}`);
  const all = page.locator("#wikiList [data-areas-all]");
  await all.focus();
  await repaintBy('#wikiAreasOverview [data-area-window="14"]');
  await expect(page.locator('#wikiList [data-area-window="14"]')).toHaveAttribute("aria-pressed", "true");
  await expect(all).toBeFocused();
  const summary = page.locator('#wikiList details[data-area-pages="sweep"] > summary');
  await summary.focus();
  await repaintBy('#wikiAreasOverview [data-area-window="30"]');
  await expect(page.locator('#wikiList [data-area-window="30"]')).toHaveAttribute("aria-pressed", "true");
  await expect(summary).toBeFocused();
  // A page link and a Jira key inside the fold come back too, on their own row
  // (a link in a closed <details> takes no focus: open it first).
  await summary.click();
  await expect(page.locator('#wikiList details[data-area-pages="sweep"]')).toHaveAttribute("open", "");
  const row = (rel: string) => page.locator(`#wikiList details[data-area-pages="sweep"] [data-area-page="${rel}"]`);
  const pageLink = row("concepts/Refund.md").locator("a[data-relpath]");
  await pageLink.focus();
  await repaintBy('#wikiAreasOverview [data-area-window="14"]');
  await expect(page.locator('#wikiList [data-area-window="14"]')).toHaveAttribute("aria-pressed", "true");
  await expect(pageLink).toBeFocused();
  // DEMO-7 sits on two rows; the second one's key must come back, not the first's.
  const keys = page.locator('#wikiList details[data-area-pages="sweep"] a[data-area-jira="DEMO-7"]');
  await expect(keys).toHaveCount(2);
  const keyRow = (el: Element) => el.closest("[data-area-page]")?.getAttribute("data-area-page");
  expect(await keys.nth(0).evaluate(keyRow)).toBe("concepts/Invoice.md");
  const key = row("concepts/Refund.md").locator('a[data-area-jira="DEMO-7"]');
  await key.focus();
  await repaintBy('#wikiAreasOverview [data-area-window="30"]');
  await expect(page.locator('#wikiList [data-area-window="30"]')).toHaveAttribute("aria-pressed", "true");
  await expect(key).toBeFocused();
  expect(await page.evaluate(() => document.activeElement?.closest("[data-area-page]")?.getAttribute("data-area-page"))).toBe("concepts/Refund.md");
});

test("a page that fails to load from ?area= leaves no area panel beside its error", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}&area=billing`);
  const conn = page.locator("#connBody");
  await expect(conn.locator('[data-area-conn="pages"]')).toHaveCount(1);
  // A page gone since the listing: the reader's own popstate route loads it.
  await page.evaluate((w) => {
    history.pushState({}, "", `/wiki?wiki=${w}&relPath=concepts%2FGone-${Date.now()}.md`);
    dispatchEvent(new PopStateEvent("popstate", { state: {} }));
  }, FAG);
  await expect(page.locator("#articleWrap > .wiki-empty-state")).toBeVisible();
  await expect(conn.locator("[data-area-conn]")).toHaveCount(0);
  await expect(conn).toHaveText("Koblingene kan ikke vises.");
});

test("a fag page's status line shows its efforts and «I arbeid» with ten issues; keys link to Jira, plain without a URL (P5)", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}&relPath=concepts%2FInvoice.md`);
  const line = page.locator("#articleWrap .wiki-status-line > [data-page-areas]");
  // The two billing efforts, moving first; the wiki-wide «Wiki sweep» reaches the page too but is left out.
  await expect(line.locator("[data-page-effort]")).toHaveCount(2);
  await expect(line.locator('[data-page-effort="sweep"]')).toHaveCount(0);
  await expect(line.locator('[data-page-effort="invoices"] a[data-area-effort="invoices"]')).toHaveAttribute("href", `/wiki?wiki=${WORK}&effort=invoices`);
  const toggle = line.locator("button[data-page-work]");
  const fold = page.locator("#articleWrap .wiki-status-line > [data-page-work-list]");
  await expect(toggle).toHaveText("I arbeid · 12 åpne Jira-saker");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(fold).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(fold).toBeVisible();
  const rows = fold.locator("[data-area-issue]");
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toHaveAttribute("data-area-issue", "DEMO-300");
  await expect(fold.locator("[data-page-work-more]")).toHaveText("+2 til");
  const key = rows.first().locator('a[data-area-jira="DEMO-300"]');
  await expect(key).toHaveAttribute("href", `${BROWSE}DEMO-300`);
  await expect(key).toHaveAttribute("target", "_blank");
  await expect(key).toHaveAccessibleName("DEMO-300 (åpnes i ny fane)");
  await expect(rows.first().locator(".wiki-area-via")).toHaveText(/^Open · Bo Byte · \d+d$/);
  // Open, the list takes a row of its own below «Om siden», the full width of
  // the status line (that nothing moves is the next test's).
  const status = page.locator("#articleWrap .wiki-status-line");
  const [aboutBox, foldBox, lineBox] = await Promise.all([status.locator(".wiki-about-btn").boundingBox(), fold.boundingBox(), status.boundingBox()]);
  expect(foldBox!.y).toBeGreaterThan(aboutBox!.y + aboutBox!.height - 1);
  expect(foldBox!.width).toBeGreaterThan(lineBox!.width - 2);
  // A page with no effort and no open issue draws nothing.
  await page.goto(`${BASE}/wiki?wiki=${FAG}&relPath=sources%2Fjira%2FDEMO-100.md`);
  await expect(page.locator("#articleWrap .wiki-status-line")).toHaveCount(1);
  await expect(page.locator("#articleWrap [data-page-areas]")).toHaveCount(0);
  // English chrome, no browse URL and an unregistered work wiki: plain keys and plain effort names.
  await page.goto(`${BASE}/wiki?wiki=${EN}&relPath=concepts%2FInvoice.md`);
  const en = page.locator("#articleWrap .wiki-status-line > [data-page-areas]");
  await expect(en.locator("button[data-page-work]")).toHaveText("In the works · 12 open Jira issues");
  await expect(en.locator("a[data-area-effort]")).toHaveCount(0);
  await expect(en.locator('[data-page-effort="invoices"] .wiki-area-effort-text')).toHaveText("Invoice rework");
  await en.locator("button[data-page-work]").click();
  const enList = page.locator("#articleWrap .wiki-status-line > [data-page-work-list]");
  await expect(enList.locator("a[data-area-jira]")).toHaveCount(0);
  await expect(enList.locator('[data-area-issue="DEMO-300"] .wiki-area-key')).toHaveText("DEMO-300");
});

test("«I arbeid» opens and closes without moving its toggle or «Om siden» at three widths (P5 fix round 1)", async ({ page }) => {
  const toggle = page.locator('#articleWrap .wiki-status-line [data-fk="page-work"]');
  const about = page.locator("#articleWrap .wiki-status-line .wiki-about-btn");
  const boxes = async () => {
    const [t, a] = await Promise.all([toggle.boundingBox(), about.boundingBox()]);
    return { toggle: t, about: a };
  };
  // Wide enough that the line fits one row, a common laptop width, and a narrow one.
  for (const width of [1800, 1280, 900]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${BASE}/wiki?wiki=${FAG}&relPath=concepts%2FInvoice.md`);
    await expect(page.locator("#articleWrap [data-area-issue]").first()).toBeHidden();
    const closed = await boxes();
    await toggle.click();
    await expect(page.locator("#articleWrap [data-area-issue]").first()).toBeVisible();
    expect({ width, ...(await boxes()) }).toEqual({ width, ...closed });
    await toggle.click();
    await expect(page.locator("#articleWrap [data-area-issue]").first()).toBeHidden();
    expect({ width, ...(await boxes()) }).toEqual({ width, ...closed });
  }
});

test("Tab from the last «I arbeid» key moves forward on screen, never back up to «Om siden» (P5 fix round 1)", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${FAG}&relPath=concepts%2FInvoice.md`);
  await page.locator('#articleWrap .wiki-status-line [data-fk="page-work"]').click();
  const lastKey = page.locator("#articleWrap [data-area-issue] a.wiki-area-key").last();
  await lastKey.focus();
  await page.keyboard.press("Tab");
  // Both boxes read in one frame: the Tab may scroll the article.
  const next = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    const keys = document.querySelectorAll("#articleWrap [data-area-issue] a.wiki-area-key");
    const key = keys[keys.length - 1]!.getBoundingClientRect();
    return { tag: el?.tagName ?? "", isAbout: !!el?.classList.contains("wiki-about-btn"), top: el ? el.getBoundingClientRect().top : -1, keyBottom: key.bottom };
  });
  expect(next.isAbout).toBe(false);
  expect(next.tag).not.toBe("BODY");
  expect(next.top).toBeGreaterThanOrEqual(next.keyBottom - 1);
});
