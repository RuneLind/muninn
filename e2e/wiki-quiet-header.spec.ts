/**
 * The quiet header ("A — quiet header"): the reader's top bar with «Mer», the
 * status line under the title and «Om siden».
 *
 * What only a real page can answer: how many chips and controls sit above the
 * first sentence (`countFirstScreen`, the rule `scripts/first-screen-measure.ts`
 * measures real pages with), that «Mer» is a disclosure toggled only by its
 * button (the tools displayed inline while it is open in Overview, always in
 * All; the legend an in-flow row of the bar), that a tool used from it shows
 * its result and gets focus back from the surface it opened because it stays
 * displayed, that «Om siden» opens and closes, that the viewer's lane control
 * opens that lane, that a flagging stale pill rises to the status line, the
 * computed widths, overflow and theme tokens, and that the standalone export
 * (`scripts/wiki-export-html.ts`, run against this spec's server into the
 * test's output dir) opens from disk with a working lens switch and «Om siden».
 *
 * Two wikis in one process: `e2e-quiet` (`language: no`, `idLabels`,
 * `roleKeys`; the owner's ident is in `utvikler`, so the utvikler lane is the
 * viewer's; `discuss.handoff`, so ⌘ Ask Claude Code is a tool; a second page
 * with a `<Question>`, so the answer export mounts) and `e2e-quiet-en`
 * (English words; ⇪ Felles allowlisted, its script a stub that exits 0).
 * Synthetic fixtures only. The stale report, the fact check and the answer
 * export's GET are stubbed per test with `page.route`; no model call, no DB rows.
 * The lane-control table rewrites the page payload's `reader.roles.viewer` the
 * same way, to view `plans/baner*.mdx` as each role and as no role.
 *
 * SPAWN ENV: `e2eEnv()` blanks the platform tokens and the instance-profile
 * flags; the spawn sets back the answer groups it needs.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { token } from "./contrast.ts";
import { countFirstScreen } from "../scripts/first-screen-measure.ts";
import { LENS_KEY } from "../src/format/reader-lens.ts";
import { COPIED_MS } from "../src/dashboard/views/components/copy-path.ts";

const PORT = e2ePort("wiki-quiet-header");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-quiet";
const WIKI_EN = "e2e-quiet-en";
const REL = "plans/lykt.mdx";
const ANSWERS_REL = "plans/svar.mdx";
const CREATED_REL = "plans/ny-lykt.mdx";
const YEAR = new Date().getFullYear();

const PAGE = (lang: "no" | "en") =>
  [
    "---",
    `title: ${lang === "no" ? "Nye lyktestolper i parken" : "New lamp posts in the park"}`,
    "type: plan",
    "plan_status: in-flight",
    `created: ${YEAR}-02-01`,
    `updated: ${YEAR}-03-14`,
    "tags: [lykt, park, vinter]",
    "jira: [QH-101, QH-102]",
    "---",
    "",
    '<Tldr label="Kort fortalt">',
    "",
    "Parken får nye lyktestolper før vinteren. Siden samler valgene og det som gjenstår.",
    "",
    "</Tldr>",
    "",
    "<StatusRows>",
    "",
    "- **Status:** pågår, to stolper står",
    "- **Jira:** QH-101 opprettet",
    "",
    "</StatusRows>",
    "",
    "<NextMoves>",
    "",
    '<Lane kind="you" role="utvikler">',
    "",
    "- Monter den tredje stolpen.",
    "- Koble strømmen i skapet.",
    "",
    "</Lane>",
    "",
    '<Lane kind="waiting" role="fag">',
    "",
    "- Svar på fargevalget.",
    "",
    "</Lane>",
    "",
    "</NextMoves>",
    "",
    "Koden ligger i stolpemodulen (`src/lykt/stolpe.ts:12-20`).",
    "",
    // A list item with a second paragraph: the reader's one `<p>` (top-level
    // prose is bare text between <br>s).
    "- Et punkt om lyktene i parken. " + "Skrevet langt nok til å gå over flere linjer på en bred skjerm. ".repeat(4),
    "",
    "  Et andre avsnitt i punktet, " + "også langt nok til å brytes ved den lesbare bredden på en bred skjerm. ".repeat(4),
    "",
    "> Et sitat om parken.",
    "",
    "<DecisionLog>",
    "",
    "- **D1** — Vi bruker LED-pærer.",
    "- **S1** — Hvilken farge skal stolpene ha?",
    "",
    "</DecisionLog>",
    "",
  ].join("\n");

const WIDTH_REL = "plans/bredde.mdx";
const LONG = (what: string) => `${what} ` + "går langt nok til å fylle hele bredden av en bred skjerm og litt til. ".repeat(5);
const WIDTH_PAGE = [
  "---",
  "title: Bredden på lyktestiene",
  "type: plan",
  "plan_status: in-flight",
  `updated: ${YEAR}-03-14`,
  "---",
  "",
  '<Tldr label="Kort fortalt">',
  "",
  `- ${LONG("Et punkt i sammendraget")}`,
  "",
  "</Tldr>",
  "",
  "<StatusRows>",
  "",
  `- **Status:** ${LONG("Statusraden")}`,
  "",
  "</StatusRows>",
  "",
  "<NextMoves>",
  "",
  '<Lane kind="you" role="utvikler">',
  "",
  `- ${LONG("Et steg i banen")}`,
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
  `- ${LONG("Et punkt øverst på siden")}`,
  "",
  `> ${LONG("Et sitat øverst på siden")}`,
  "",
  '<Fold title="Detaljer om stien" open="true">',
  "",
  `- ${LONG("Et punkt i folden")}`,
  "",
  "</Fold>",
  "",
  "<DecisionLog>",
  "",
  "- **D1** — Stien får lys hele veien. Fag, 01.10 (runde 1).",
  "",
  "</DecisionLog>",
  "",
].join("\n");

// Whose lanes the lane control counts: two roles' `you` lanes (fag first as
// written), a `waiting` lane of utvikler's own, and a done step that is no
// open step. DONE_LANES_REL: utvikler's `you` lane has every step done.
const LANES_REL = "plans/baner.mdx";
const DONE_LANES_REL = "plans/baner-ferdig.mdx";
const lanesPage = (title: string, lanes: string[][]) =>
  ["---", `title: ${title}`, "type: plan", "---", "", "<NextMoves>", "", ...lanes.flatMap((l) => [...l, ""]), "</NextMoves>", "", "Banene i parken.", ""].join("\n");
const LANES_PAGE = lanesPage("Banene i parken", [
  ['<Lane kind="you" role="fag">', "", "- Velg farge.", "- Velg høyde.", "- Velg pære.", "", "</Lane>"],
  ['<Lane kind="you" role="utvikler">', "", "- [ ] Monter stolpen.", "- [ ] Koble strømmen.", "- [x] Grav grøften.", "", "</Lane>"],
  ['<Lane kind="waiting" role="utvikler">', "", "- Svar 1.", "- Svar 2.", "- Svar 3.", "- Svar 4.", "", "</Lane>"],
]);
const DONE_LANES_PAGE = lanesPage("Ferdige baner i parken", [
  ['<Lane kind="you" role="utvikler">', "", "- [x] Monter stolpen.", "- [x] Koble strømmen.", "", "</Lane>"],
  ['<Lane kind="you" role="fag">', "", "- Velg farge.", "", "</Lane>"],
]);

// A title long enough that the trail alone is wider than the bar at 390–1100.
const LONG_TITLE_REL = "plans/lang-tittel.mdx";
const LONG_TITLE_PAGE = [
  "---",
  "title: En svært lang tittel om lyktestolpene langs den gamle stien gjennom parken og videre ned mot dammen ved bekken",
  "type: plan",
  "plan_status: in-flight",
  `updated: ${YEAR}-03-14`,
  "---",
  "",
  "Stien får lys.",
  "",
].join("\n");

const ID_LABELS = {
  S: { one: "Spørsmål", other: "spørsmål" },
  D: { one: "Beslutning", other: "beslutninger" },
};

let server: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-quiet-"));
  for (const [dir, lang] of [["no", "no"], ["en", "en"]] as const) {
    await mkdir(path.join(root, dir, "plans"), { recursive: true });
    await writeFile(path.join(root, dir, REL), PAGE(lang), "utf8");
    await writeFile(path.join(root, dir, LANES_REL), LANES_PAGE, "utf8");
    await writeFile(path.join(root, dir, DONE_LANES_REL), DONE_LANES_PAGE, "utf8");
    await writeFile(
      path.join(root, dir, ".wiki-reader.json"),
      JSON.stringify({
        language: lang,
        idLabels: lang === "no" ? ID_LABELS : undefined,
        roleKeys: ["fag", "utvikler"],
        // ⌘ Ask Claude Code in the tools.
        discuss: lang === "no" ? { handoff: true } : undefined,
      }),
      "utf8",
    );
  }
  // A page with a `<Question>`: the answer export mounts in the tools.
  await writeFile(path.join(root, "no", ANSWERS_REL), ["---", "title: Svar om lyktene", "type: plan", "---", "", '<Question id="q-1">', "", "**Hvilken farge?**", "", "</Question>", ""].join("\n"), "utf8");
  // A page created and never updated: no date in the status line.
  await writeFile(path.join(root, "no", CREATED_REL), ["---", "title: Ny lykt ved dammen", "type: plan", `created: ${YEAR}-05-04`, "---", "", "Lykten ved dammen er bestilt.", ""].join("\n"), "utf8");
  // The reading-width page: prose at the top and in a fold, and long lines in
  // the components that keep their own width.
  await writeFile(path.join(root, "no", WIDTH_REL), WIDTH_PAGE, "utf8");
  await writeFile(path.join(root, "no", LONG_TITLE_REL), LONG_TITLE_PAGE, "utf8");
  // An explainer: no lens, so the tools stay displayed whatever «Mer» does.
  await writeFile(path.join(root, "no", "plans", "forklaring.html"), "<!doctype html><html><head><title>Forklaring om lyktene</title></head><body><p>Lyktene forklart.</p></body></html>", "utf8");
  // ⇪ Felles on the English wiki only; nothing here runs the script but its status.
  await writeFile(path.join(root, "felles-stub.ts"), "process.exit(0);\n", "utf8");
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${path.join(root, "no")},${WIKI_EN}=${path.join(root, "en")}`,
      WIKI_ANSWER_WIKIS: `${WIKI},${WIKI_EN}`,
      WIKI_ANSWER_GROUPS: "fag=X100031;utvikler=X100032",
      WIKI_ANSWER_OWNER: "Test Eier (X100032)",
      FELLES_WIKI_PUBLISH_BIN: path.join(root, "felles-stub.ts"),
      FELLES_WIKI_PUBLISH_WIKIS: WIKI_EN,
    },
    stdio: "ignore",
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (root) await rm(root, { recursive: true, force: true });
});

type StaleFlag = "none" | "stale" | "review" | "row";
/** The page's own stale report: quiet (nothing to check) unless `flag`; `row`
 *  is quiet with one linking row offering a verdict. */
async function stubStale(page: Page, flag: StaleFlag): Promise<void> {
  await page.route(
    (u) => u.pathname === "/api/wiki/stale" && u.searchParams.has("page"),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          page: { relPath: REL, title: "x" },
          hits: [],
          buckets: {
            counts: { toCheck: flag === "stale" ? 2 : 0 },
            linking: flag === "row" ? [{ relPath: ANSWERS_REL, title: "Svar om lyktene", bucket: "toCheck", passages: [{ line: 1, text: "Lyktene står.", claim: "Lyktene står." }] }] : [],
          },
          ...(flag === "review" ? { inReview: { fixes: 1 } } : {}),
        }),
      }),
  );
}

/** Answer the page's next stale reports with `flag`; Check fails at once,
 *  which reloads the report. */
async function restub(page: Page, flag: StaleFlag): Promise<void> {
  await page.unrouteAll();
  await stubStale(page, flag);
  await page.route("**/api/wiki/stale/check", (r) => r.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
}
/** Check from the STALE tab, without moving focus or the pointer. */
async function clickCheck(page: Page): Promise<void> {
  await page.evaluate(() => document.getElementById("wikiStaleCheckBtn")!.click());
}

async function open(page: Page, opts: { wiki?: string; rel?: string; lens?: "overview" | "all"; width?: number; stale?: StaleFlag } = {}) {
  await page.setViewportSize({ width: opts.width ?? 1500, height: 950 });
  await stubStale(page, opts.stale ?? "none");
  await page.goto(`${BASE}/wiki?wiki=${opts.wiki ?? WIKI}`);
  await page.evaluate((k) => localStorage.removeItem(k), LENS_KEY);
  await page.goto(`${BASE}/wiki?wiki=${opts.wiki ?? WIKI}&relPath=${encodeURIComponent(opts.rel ?? REL)}&lens=${opts.lens ?? "overview"}`);
  await expect(page.locator(opts.rel ? ".wiki-article" : ".wiki-article .tldr")).toBeVisible();
  // The provenance strip lands after the article.
  await expect(page.locator(".wiki-prov-pending")).toHaveCount(0);
}

/** What `countFirstScreen` finds above the first sentence of `REL` in Overview at 1500×950, in order. */
const FIRST_SCREEN_OVERVIEW = [
  "⌂ e2e-quiet/plans/Nye lyktestolper i par", // the trail, one item, cut at 40 chars by the measure
  "OversiktAlt", // the lens switch, one group
  "Mer ▾", // «Mer», before the tools it reveals (hidden in Overview) and Discuss
  "💬 Discuss", // Discuss, at the bar's right edge
  "Pågår", // the state word (plan_status: in-flight)
  "oppdatert 14.03", // `updated`, this year, so no year printed
  "✋ 2 venter på deg", // the lane control: the viewer's utvikler lane, two steps
  "Om siden ▾", // «Om siden», closed
];

const lensOf = (page: Page) =>
  page.locator(".wiki-article").evaluate((el) => (el.classList.contains("lens-overview") ? "overview" : "all"));
const about = (page: Page) => page.locator("#wikiAboutPage");
const aboutBtn = (page: Page) => page.locator(".wiki-status-line .wiki-about-btn");
const more = (page: Page) => page.locator("#wikiMoreBtn");
const pop = (page: Page) => page.locator("#wikiMorePop");
const tools = (page: Page) => page.locator("#wikiBcTools");
/** Tab (Shift+Tab when `back`) until `sel` has focus (at most 20 presses). */
async function tabTo(page: Page, sel: string, back = false): Promise<void> {
  for (let i = 0; i < 20; i++) {
    if (await page.evaluate((s) => document.activeElement?.matches(s) ?? false, sel)) return;
    await page.keyboard.press(back ? "Shift+Tab" : "Tab");
  }
  throw new Error(`Tab never reached ${sel}`);
}

test.describe("Wiki reader: the quiet header", () => {
  test("Overview: at most 10 items above the first sentence, the tools hidden behind «Mer», «Om siden» closed", async ({ page }) => {
    await open(page);
    expect(await lensOf(page)).toBe("overview");
    const r = await page.evaluate(countFirstScreen, 950);
    expect(r.items).toEqual(FIRST_SCREEN_OVERVIEW);
    expect(typeof r.firstSentenceY).toBe("number");
    expect(r.above).toBe(FIRST_SCREEN_OVERVIEW.length);
    expect(r.above).toBeLessThanOrEqual(10);
    // The status line holds state, date, lane control and «Om siden»; no type word.
    const line = page.locator(".wiki-status-line");
    await expect(line.locator(".wiki-sl-state")).toHaveText("Pågår");
    await expect(line.locator(".wiki-sl-updated")).toHaveText("oppdatert 14.03");
    await expect(line).not.toContainText("plan");
    await expect(aboutBtn(page)).toHaveAttribute("aria-expanded", "false");
    await expect(aboutBtn(page)).toHaveAttribute("aria-controls", "wikiAboutPage");
    await expect(about(page)).toBeHidden();
    // The secondary tools stay in the bar, not displayed while «Mer» is closed.
    await expect(page.locator("#wikiBreadcrumb > #wikiBcTools")).toHaveCount(1);
    await expect(page.locator("#wikiFactcheckArticleBtn")).toBeHidden();
    await expect(pop(page)).toBeHidden();
    // Exactly one lens switch, in the top bar; no chip.
    await expect(page.locator(".wiki-lens-switch")).toHaveCount(1);
    await expect(page.locator("#wikiBreadcrumb > .wiki-lens-switch")).toHaveCount(1);
    await expect(page.locator(".wiki-bc-lens")).toHaveCount(0);
  });

  test("All: «Om siden» open with the chip row and the Jira row; the tools displayed in the bar with «Mer» closed", async ({ page }) => {
    await open(page, { lens: "all" });
    expect(await lensOf(page)).toBe("all");
    await expect(aboutBtn(page)).toHaveAttribute("aria-expanded", "true");
    await expect(about(page)).toBeVisible();
    await expect(about(page).locator(".wiki-meta-row .wiki-tag").first()).toBeVisible();
    await expect(about(page).locator(".wiki-prov-jira-row")).toBeVisible();
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#wikiBreadcrumb > #wikiBcTools")).toHaveCount(1);
    await expect(page.locator("#wikiBreadcrumb #wikiFactcheckArticleBtn")).toBeVisible();
    await expect(page.locator("#wikiBreadcrumb .wiki-bc-copy").first()).toBeVisible();
    // Order in the bar: trail, switch, «Mer», tools, Discuss, the legend row.
    const order = await page.locator("#wikiBreadcrumb").evaluate((bc) => Array.from(bc.children).map((c) => c.className.split(" ")[0]));
    expect(order.slice(0, 6)).toEqual(["wiki-bc-trail", "wiki-lens-switch", "wiki-bc-more", "wiki-bc-tools", "wiki-bc-discuss", "wiki-bc-pop"]);
  });

  test("«Om siden» opens and closes for this view; v swaps the lens and the header follows", async ({ page }) => {
    await open(page);
    await aboutBtn(page).click();
    await expect(about(page)).toBeVisible();
    await expect(aboutBtn(page)).toHaveAttribute("aria-expanded", "true");
    await aboutBtn(page).click();
    await expect(about(page)).toBeHidden();
    // Closed means nothing in it takes focus.
    const focusable = await about(page).evaluate((el) => {
      const b = el.querySelector<HTMLElement>("button, a[href]");
      b?.focus();
      return document.activeElement === b;
    });
    expect(focusable).toBe(false);

    await page.locator(".wiki-article h3, .wiki-article .tldr").first().click();
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("all");
    await expect(about(page)).toBeVisible();
    await expect(page.locator("#wikiFactcheckArticleBtn")).toBeVisible();
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("overview");
    await expect(about(page)).toBeHidden();
    await expect(page.locator("#wikiFactcheckArticleBtn")).toBeHidden();
  });

  test("«Mer» toggles only on its own button: click, Enter and Space; outside click, Escape, Tab away and Locate leave it open", async ({ page }) => {
    await open(page);
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    await more(page).click();
    await expect(pop(page)).toBeVisible();
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
    await expect(pop(page).locator(".wiki-legend")).toContainText("venter på deg");
    await expect(pop(page).locator(".wiki-legend-pair")).toHaveText(["D7Beslutning", "S4Spørsmål"]);
    await expect(pop(page).locator(".wiki-legend-state")).toContainText(["Pågår"]);
    await more(page).click();
    await expect(pop(page)).toBeHidden();
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    for (const key of ["Enter", " "]) {
      await more(page).focus();
      await page.keyboard.press(key);
      await expect(pop(page)).toBeVisible();
      await expect(more(page)).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press(key);
      await expect(pop(page)).toBeHidden();
      await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    }
    await more(page).click();
    // A click outside: the title.
    await page.locator(".wiki-article-head h1").click({ position: { x: 4, y: 4 } });
    // Escape with focus on body, on «Mer» and on a tool.
    await page.keyboard.press("Escape");
    await more(page).focus();
    await page.keyboard.press("Escape");
    await page.locator("#wikiFactcheckArticleBtn").focus();
    await page.keyboard.press("Escape");
    // Tab away, past the bar into the page.
    await more(page).focus();
    for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.id)).not.toBe("wikiMoreBtn");
    // A click on a control elsewhere, and a tool used.
    await page.locator("#wikiSearch").click();
    await page.locator("#wikiLocateBtn").click();
    await expect(pop(page)).toBeVisible();
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#wikiLocateBtn")).toBeVisible();
  });

  test("Overview shows the tools inline while «Mer» is open; the container stays the bar's, the same node across a lens change", async ({ page }) => {
    await open(page);
    const fc = page.locator("#wikiFactcheckArticleBtn");
    await expect(fc).toBeHidden();
    await expect(more(page)).toHaveAttribute("aria-controls", "wikiBcTools wikiMorePop");
    await more(page).click();
    await expect(fc).toBeVisible();
    await expect(page.locator("#wikiLocateBtn")).toBeVisible();
    await expect(page.locator("#wikiShareBtn")).toBeVisible();
    // Inline: in the bar's first row, above the legend row.
    const rows = await page.evaluate(() => ({
      tool: document.getElementById("wikiFactcheckArticleBtn")!.getBoundingClientRect().bottom,
      legend: document.getElementById("wikiMorePop")!.getBoundingClientRect().top,
      inPop: !!document.getElementById("wikiBcTools")!.closest("#wikiMorePop"),
    }));
    expect(rows.inPop).toBe(false);
    expect(rows.tool).toBeLessThanOrEqual(rows.legend);
    const handle = await tools(page).elementHandle();
    expect(await page.evaluate((h) => h!.parentElement?.id, handle)).toBe("wikiBreadcrumb");
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("all");
    expect(await page.evaluate((h) => h === document.getElementById("wikiBcTools") && h!.parentElement?.id === "wikiBreadcrumb", handle)).toBe(true);
    await expect(fc).toBeVisible();
    await expect(more(page)).toHaveAttribute("aria-controls", "wikiMorePop");
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("overview");
    expect(await page.evaluate((h) => h === document.getElementById("wikiBcTools") && h!.parentElement?.id === "wikiBreadcrumb", handle)).toBe(true);
    await expect(fc).toBeHidden();
  });

  test("a late mount (the answer export) is displayed in Overview with «Mer» open and in All, hidden with it closed", async ({ page }) => {
    await page.route(
      (u) => u.pathname === "/api/wiki/answers/export",
      (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ block: "", rows: [], count: 0, orphanCount: 0, again: { block: "SVAR-BLOKK", rows: [["a-1", 1]], count: 1 } }) }),
    );
    await open(page, { rel: ANSWERS_REL });
    const exp = page.locator("#wikiBcTools > #wikiAnswerExport");
    await expect(exp).toHaveCount(1);
    const again = exp.locator('[data-answer-export="again"]');
    await expect(again).toBeHidden();
    await more(page).click();
    await expect(again).toBeVisible();
    await more(page).click();
    await expect(again).toBeHidden();
    // All by the URL: the tools stay displayed with «Mer» closed.
    await open(page, { rel: ANSWERS_REL, lens: "all" });
    expect(await lensOf(page)).toBe("all");
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    await expect(again).toBeVisible();
  });

  test("the tools work from «Mer»: Fact check does what the inline button does and «Mer» stays open", async ({ page }) => {
    let factchecks = 0;
    await page.route("**/api/wiki/factcheck?**", (route) => {
      factchecks++;
      return route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: `event: done\ndata: ${JSON.stringify({ answer: "Alt stemmer.", baseHash: "h1" })}\n\n`,
      });
    });
    await open(page);
    await more(page).click();
    await page.locator("#wikiFactcheckArticleBtn").click();
    await expect.poll(() => factchecks).toBe(1);
    await expect(page.locator("#wikiFactcheckAppendBtn")).toBeVisible();
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
  });

  // A dialog or panel opened from a tool hands focus back to its opener, which
  // is displayed while «Mer» is open.
  const surfaces = [
    { name: "📤 Share", tool: "#wikiShareBtn", open: "#wikiShare", wiki: WIKI },
    { name: "⌘ Ask Claude Code", tool: "#wikiDiscussHandoffPageBtn", open: "#wikiDiscussHandoffPanel", wiki: WIKI },
    { name: "⇪ Felles", tool: "#wikiFellesBtn", open: "dialog[open]", wiki: WIKI_EN },
  ];
  for (const s of surfaces) {
    test(`${s.name} opened by keyboard from open «Mer» in Overview: Escape puts focus back on the tool`, async ({ page }) => {
      await open(page, { wiki: s.wiki });
      await more(page).focus();
      await page.keyboard.press("Enter");
      await expect(more(page)).toHaveAttribute("aria-expanded", "true");
      // The tools come after «Mer» in the bar.
      await tabTo(page, `#wikiBcTools ${s.tool}`);
      await page.keyboard.press("Enter");
      await expect(page.locator(s.open)).toBeVisible();
      await expect.poll(() => page.evaluate((sel) => !!document.activeElement?.closest(sel), s.open)).toBe(true);
      await page.keyboard.press("Escape");
      await expect(page.locator(s.open)).toBeHidden();
      await expect(page.locator(s.tool)).toBeFocused();
      await expect(page.locator(s.tool)).toBeVisible();
    });
  }

  /** Open Ask Claude Code from open «Mer» in Overview with a click. */
  async function askFromMore(page: Page): Promise<void> {
    await page.route(
      (u) => u.pathname === "/api/wiki/discuss/handoff",
      (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ prompt: "EN LEDETEKST" }) }),
    );
    await open(page);
    await more(page).click();
    await page.locator("#wikiDiscussHandoffPageBtn").click();
    await expect(page.locator("#wikiDiscussHandoffPanel")).toBeVisible();
  }

  test("⌘ Ask Claude Code from «Mer» without navigator.clipboard (execCommand): copy the prompt, Escape → focus on the tool", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: undefined });
      document.execCommand = () => true;
    });
    await askFromMore(page);
    await page.locator("#wikiDiscussHandoffPanel .wiki-handoff-q").fill("Hvorfor LED?");
    await page.locator('#wikiDiscussHandoffPanel [data-handoff="copy"]').click();
    await expect(page.locator("#wikiDiscussHandoffPanel .wiki-handoff-status")).toHaveText(/^Copied/);
    await page.keyboard.press("Escape");
    await expect(page.locator("#wikiDiscussHandoffPanel")).toBeHidden();
    await expect(page.locator("#wikiDiscussHandoffPageBtn")).toBeFocused();
    await expect(page.locator("#wikiDiscussHandoffPageBtn")).toBeVisible();
  });

  test("⌘ Ask Claude Code from «Mer», then a click on article text, then Escape → focus on the tool", async ({ page }) => {
    await askFromMore(page);
    await page.locator(".wiki-article .tldr").click();
    await page.keyboard.press("Escape");
    await expect(page.locator("#wikiDiscussHandoffPanel")).toBeHidden();
    await expect(page.locator("#wikiDiscussHandoffPageBtn")).toBeFocused();
    await expect(page.locator("#wikiDiscussHandoffPageBtn")).toBeVisible();
  });

  test("⧉ Copy path in open «Mer»: the displayed ✓, and «Mer» still open", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(page);
    await more(page).click();
    const copy = page.locator("#wikiBcTools .wiki-bc-copy[data-copy-path]");
    const wanted = await copy.getAttribute("data-copy-path");
    await copy.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(wanted);
    await expect(copy).toHaveText("✓");
    await expect(copy).toBeVisible();
    await expect(copy).toHaveAttribute("aria-label", /^Copied — /);
    await page.waitForTimeout(COPIED_MS + 300);
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
    await expect(copy).toBeVisible();
  });

  test("⧉ Copy path in open «Mer» with the clipboard failing: the displayed ✕, and «Mer» still open", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("denied")) } });
      document.execCommand = () => false;
    });
    await open(page);
    await more(page).click();
    const copy = page.locator("#wikiBcTools .wiki-bc-copy[data-copy-path]");
    await copy.click();
    await expect(copy).toHaveText("✕");
    await expect(copy).toBeVisible();
    await expect(copy).toHaveAttribute("aria-label", /^Copy failed — /);
    await page.waitForTimeout(COPIED_MS + 300);
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
  });

  test("the answer export used twice from open «Mer»: its message is displayed both times and «Mer» stays open", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.route(
      (u) => u.pathname === "/api/wiki/answers/export",
      (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ block: "", rows: [], count: 0, orphanCount: 0, again: { block: "SVAR-BLOKK", rows: [["a-1", 1]], count: 1 } }) }),
    );
    await open(page, { rel: ANSWERS_REL });
    await more(page).click();
    const again = page.locator('#wikiAnswerExport [data-answer-export="again"]');
    const msg = page.locator("#wikiAnswerExport .wiki-answer-export-msg[role=status]");
    for (let i = 0; i < 2; i++) {
      await expect(again).toBeEnabled();
      await again.click();
      await expect(msg).toBeVisible();
      await expect(msg).toHaveText(/1 svar/);
      await page.waitForTimeout(COPIED_MS + 300);
      await expect(more(page)).toHaveAttribute("aria-expanded", "true");
      await expect(msg).toBeVisible();
    }
  });

  test("an export message nobody asked for (a failed load landing late) changes nothing about «Mer»", async ({ page }) => {
    await page.route(
      (u) => u.pathname === "/api/wiki/answers/export",
      async (route) => {
        await new Promise((r) => setTimeout(r, 1500));
        await route.fulfill({ status: 500, contentType: "application/json", body: "{}" }).catch(() => {});
      },
    );
    await open(page, { rel: ANSWERS_REL });
    await more(page).click();
    const msg = page.locator("#wikiAnswerExport .wiki-answer-export-msg[role=status]");
    await expect(msg).not.toHaveText("", { timeout: 5000 });
    await page.waitForTimeout(COPIED_MS + 300);
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
    await expect(msg).toBeVisible();
  });

  test("v: Overview with «Mer» open → All closes it and a focused tool keeps focus", async ({ page }) => {
    await open(page);
    await more(page).click();
    const copy = page.locator("#wikiBcTools .wiki-bc-copy[data-copy-path]");
    await copy.focus();
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("all");
    await expect(pop(page)).toBeHidden();
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    await expect(copy).toBeVisible();
    await expect(copy).toBeFocused();
  });

  test("v: All with focus on an inline tool → Overview puts focus on «Mer»", async ({ page }) => {
    await open(page, { lens: "all" });
    const copy = page.locator("#wikiBcTools .wiki-bc-copy[data-copy-path]");
    await copy.focus();
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("overview");
    await expect(copy).toBeHidden();
    await expect(more(page)).toBeFocused();
  });

  test("v with «Mer» closed and focus on a page control leaves focus there", async ({ page }) => {
    await open(page);
    await aboutBtn(page).focus();
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("all");
    await expect(aboutBtn(page)).toBeFocused();
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("overview");
    await expect(aboutBtn(page)).toBeFocused();
  });

  // PR 930 fix round 1 batch 8, finding 1: a lens change that hides the
  // focused control. Focus inside «Om siden» and on a tool is reached with Tab;
  // «Mer», the «Om siden» button and the article link with `.focus()`; body by
  // blurring; `hidden-ref` is a link put into a line-ref group, which Overview
  // hides in the article (the fixture's refs name no repo, so are no links).
  // `dispatch` runs the switch button's click with no focus move, so
  // the switch path meets every starting focus; a real click focuses the button.
  const ARTICLE_LINK = ".wiki-article a[href]:not(.code-ref-group *)";
  type Spot = "in-about" | "tool" | "more" | "about-btn" | "article-link" | "body" | "hidden-ref";
  for (const how of ["v", "click", "dispatch"] as const) {
    for (const change of ["all→overview", "overview+mer→all"] as const) {
      for (const spot of ["in-about", "tool", "more", "about-btn", "article-link", "body", "hidden-ref"] as Spot[]) {
        if (spot === "hidden-ref" && change !== "all→overview") continue;
        test(`focus after a lens change: ${how}, ${change}, from ${spot}`, async ({ page }) => {
          const toAll = change === "overview+mer→all";
          await open(page, { lens: toAll ? "overview" : "all" });
          if (toAll) await more(page).click();
          if (spot === "in-about") {
            if (toAll) await aboutBtn(page).click();
            await aboutBtn(page).focus();
            await tabTo(page, "#wikiAboutPage :is(a[href], button)");
          } else if (spot === "tool") {
            await more(page).focus();
            await tabTo(page, "#wikiBcTools .wiki-bc-copy[data-copy-path]");
          } else if (spot === "more") await more(page).focus();
          else if (spot === "about-btn") await aboutBtn(page).focus();
          else if (spot === "article-link") await page.locator(ARTICLE_LINK).first().focus();
          else if (spot === "hidden-ref") {
            await page.locator(".wiki-article .code-ref-group").first().evaluate((g) => g.insertAdjacentHTML("beforeend", '<a href="#lykt" id="probeRef">ref</a>'));
            await page.locator("#probeRef").focus();
          }
          else await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          const before = await page.evaluate(() => {
            const a = document.activeElement!;
            a.setAttribute("data-focus-was", "");
            return a === document.body ? "body" : `${a.tagName}.${a.className}`;
          });
          expect(before === "body").toBe(spot === "body");
          const target = toAll ? "all" : "overview";
          const sw = `.wiki-lens-switch [data-lens="${target}"]`;
          if (how === "v") await page.keyboard.press("v");
          else if (how === "click") await page.locator(sw).click();
          else await page.locator(sw).evaluate((b: HTMLElement) => b.click());
          expect(await lensOf(page)).toBe(target);
          const want =
            how === "click" ? sw
            : spot === "in-about" && !toAll ? ".wiki-status-line .wiki-about-btn"
            : (spot === "tool" || spot === "hidden-ref") && !toAll ? "#wikiMoreBtn"
            : "[data-focus-was]";
          const now = await page.evaluate((sel) => {
            const a = document.activeElement!;
            return { body: a === document.body, matches: a.matches(sel), displayed: a.getClientRects().length > 0, what: `${a.tagName}.${a.className}` };
          }, want);
          // Body only when it was body (and no click focused the switch).
          expect(now, `from ${before}`).toEqual({ body: spot === "body" && how !== "click", matches: true, displayed: true, what: now.what });
        });
      }
    }
  }

  // PR 930 fix round 1 batch 8, finding 3: «Mer»'s title names the tools only where it shows them.
  test("«Mer»'s title follows the lens: Overview, v, v, a page opened in All, another page", async ({ page }) => {
    const TOOLS = "Flere verktøy og forklaring av merkene";
    const LEGEND = "Forklaring av merkene";
    const titleFor = async () => ((await lensOf(page)) === "overview" ? TOOLS : LEGEND);
    await open(page);
    await expect(more(page)).toHaveAttribute("title", TOOLS);
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("all");
    await expect(more(page)).toHaveAttribute("title", LEGEND);
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("overview");
    await expect(more(page)).toHaveAttribute("title", TOOLS);
    await open(page, { lens: "all" });
    await expect(more(page)).toHaveAttribute("title", LEGEND);
    await page.locator(`#wikiList .wiki-list-item[data-relpath="${ANSWERS_REL}"]`).click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Svar om lyktene");
    await expect(more(page)).toHaveAttribute("title", await titleFor());
    await page.keyboard.press("v");
    await expect(more(page)).toHaveAttribute("title", await titleFor());
  });

  test("another page and a re-render set «Mer» closed", async ({ page }) => {
    await open(page);
    await more(page).click();
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
    await page.locator(`#wikiList .wiki-list-item[data-relpath="${ANSWERS_REL}"]`).click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Svar om lyktene");
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    await expect(pop(page)).toBeHidden();
    await more(page).click();
    await page.goBack();
    await expect(page.locator(".wiki-article .tldr")).toBeVisible();
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    await expect(pop(page)).toBeHidden();
    // Back on a page with tools that follow the lens: hidden in Overview only.
    const fc = page.locator("#wikiFactcheckArticleBtn");
    if ((await lensOf(page)) === "overview") await expect(fc).toBeHidden();
    else await expect(fc).toBeVisible();
  });

  test("an explainer after an Overview page: no lens, so closing «Mer» leaves the tools displayed", async ({ page }) => {
    await open(page);
    await page.locator(`#wikiList .wiki-list-item[data-relpath="plans/forklaring.html"]`).click();
    await expect(page.locator(".wiki-explainer-frame")).toHaveCount(1);
    // A fresh bar is closed: no lens re-closes it on an explainer.
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    await expect(pop(page)).toBeHidden();
    // No lens, so the legend only, as drawn and after «Mer» is used (an explainer's bar is in English).
    await expect(more(page)).toHaveAttribute("title", "What the marks mean");
    const fc = page.locator("#wikiFactcheckArticleBtn");
    await expect(fc).toBeVisible();
    await more(page).click();
    await expect(pop(page)).toBeVisible();
    await more(page).click();
    await expect(pop(page)).toBeHidden();
    await expect(fc).toBeVisible();
    await expect(more(page)).toHaveAttribute("aria-controls", "wikiMorePop");
    await expect(more(page)).toHaveAttribute("title", "What the marks mean");
  });

  test("with «Mer» open the scroller under the bar still lands an in-page jump in view", async ({ page }) => {
    await open(page, { width: 390 });
    await more(page).click();
    await aboutBtn(page).click();
    await about(page).locator(".wiki-count-pill-open").click();
    const r = await page.evaluate(() => {
      const t = document.getElementById("s1")!.getBoundingClientRect();
      const wrap = document.getElementById("articleWrap")!.getBoundingClientRect();
      const bar = document.getElementById("wikiBreadcrumb")!.getBoundingClientRect();
      return { t: t.top, wrap: wrap.top, bar: bar.bottom, vh: window.innerHeight };
    });
    expect(r.wrap).toBeGreaterThanOrEqual(r.bar - 1);
    expect(r.t).toBeGreaterThanOrEqual(r.wrap);
    expect(r.t).toBeLessThan(r.vh);
  });

  // Fix round 1 batch 7 (finding 1): «Mer» sits before the tools it reveals,
  // so pressing it moves nothing a second click could land on.
  const BAR_ORDER = ["wiki-bc-trail", "wiki-lens-switch", "wiki-bc-more", "wiki-bc-tools", "wiki-bc-discuss", "wiki-bc-pop"];
  const barOrder = (page: Page) => page.locator("#wikiBreadcrumb").evaluate((bc) => Array.from(bc.children).map((c) => c.className.split(" ")[0]));
  const moreBox = (page: Page) => page.evaluate(() => {
    const r = document.getElementById("wikiMoreBtn")!.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const sameBox = (a: { x: number; y: number; w: number; h: number }, b: typeof a, what: string) => {
    for (const k of ["x", "y", "w", "h"] as const) expect(Math.abs(a[k] - b[k]), `${what}: ${k} ${a[k]} → ${b[k]}`).toBeLessThanOrEqual(0.5);
  };
  /** How far 💬 Discuss's right edge sits from the bar's content edge. */
  const discussGap = (page: Page) => page.evaluate(() => {
    const bar = document.getElementById("wikiBreadcrumb")!;
    const edge = bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight);
    return Math.abs(edge - document.getElementById("wikiDiscussBtn")!.getBoundingClientRect().right);
  });
  for (const width of [390, 768, 1100, 1500]) {
    test(`«Mer» holds still when pressed at ${width}px, short and long trail, both lenses; the bar's order; Discuss at the right edge`, async ({ page }) => {
      for (const rel of [REL, LONG_TITLE_REL]) {
        for (const lens of ["overview", "all"] as const) {
          await open(page, { rel, lens, width });
          const what = `${rel} ${lens} ${width}px`;
          expect(await barOrder(page), what).toEqual(BAR_ORDER);
          const before = await moreBox(page);
          expect(await discussGap(page), `${what} Discuss edge`).toBeLessThanOrEqual(1);
          await more(page).click();
          await expect(more(page)).toHaveAttribute("aria-expanded", "true");
          if (lens === "overview") await expect(page.locator("#wikiFactcheckArticleBtn")).toBeVisible();
          sameBox(before, await moreBox(page), `${what} open`);
          expect(await discussGap(page), `${what} open: Discuss edge`).toBeLessThanOrEqual(1);
          await more(page).click();
          await expect(more(page)).toHaveAttribute("aria-expanded", "false");
          sameBox(before, await moreBox(page), `${what} closed again`);
          if (width === 390) {
            await more(page).click();
            expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${what} page scroll`).toBeLessThanOrEqual(0);
          }
        }
      }
    });
  }

  /** Count tool effects: non-GET requests, fact-check requests and clipboard writes. */
  async function watchTools(page: Page): Promise<{ hits: string[] }> {
    const seen = { hits: [] as string[] };
    page.on("request", (r) => {
      const p = new URL(r.url()).pathname;
      if (r.method() !== "GET" || p.startsWith("/api/wiki/factcheck")) seen.hits.push(`${r.method()} ${p}`);
    });
    await page.route("**/api/wiki/factcheck?**", (route) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: "event: done\ndata: {}\n\n" }));
    await page.addInitScript(() => {
      const w = window as unknown as { __writes: number };
      w.__writes = 0;
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => void w.__writes++, readText: async () => "" } });
      document.execCommand = () => (w.__writes++, true);
    });
    return seen;
  }
  const writes = (page: Page) => page.evaluate(() => (window as unknown as { __writes: number }).__writes);

  for (const width of [768, 1100, 1500]) {
    test(`a double-click on «Mer» in Overview at ${width}px ends closed and fires no tool; so do two clicks at its first place`, async ({ page }) => {
      const seen = await watchTools(page);
      for (const rel of [REL, LONG_TITLE_REL]) {
        await open(page, { rel, width });
        await more(page).dblclick();
        await expect(more(page)).toHaveAttribute("aria-expanded", "false");
        await expect(tools(page)).toBeHidden();
        const at = await moreBox(page);
        await page.mouse.click(at.x + at.w / 2, at.y + at.h / 2);
        await page.waitForTimeout(400);
        await page.mouse.click(at.x + at.w / 2, at.y + at.h / 2);
        await expect(more(page)).toHaveAttribute("aria-expanded", "false");
        await expect(tools(page)).toBeHidden();
      }
      await page.waitForTimeout(300);
      expect(seen.hits).toEqual([]);
      expect(await writes(page)).toBe(0);
    });
  }

  test("Tab from open «Mer» in Overview reaches the first tool, and Discuss after the last", async ({ page }) => {
    await open(page);
    await more(page).click();
    await more(page).focus();
    await page.keyboard.press("Tab");
    const first = await page.evaluate(() => {
      const a = document.activeElement!;
      const tools = document.getElementById("wikiBcTools")!;
      const focusables = Array.from(tools.querySelectorAll<HTMLElement>("button, a[href], input, select, [tabindex]")).filter((e) => e.getClientRects().length > 0 && !(e as HTMLButtonElement).disabled);
      return { inTools: tools.contains(a), isFirst: a === focusables[0], last: focusables[focusables.length - 1]?.id ?? "" };
    });
    expect(first.inTools).toBe(true);
    expect(first.isFirst).toBe(true);
    await tabTo(page, `#${first.last}`);
    await page.keyboard.press("Tab");
    await expect(page.locator("#wikiDiscussBtn")).toBeFocused();
  });

  // Finding 2: «Mer» closes on a lens CHANGE and a new page, not on a re-apply of the same lens.
  test("«Mer» stays open on a same-lens re-apply; a lens change and another page close it", async ({ page }) => {
    for (const lens of ["overview", "all"] as const) {
      await open(page, { lens });
      await more(page).click();
      await page.locator(`.wiki-lens-switch [data-lens="${lens}"]`).click();
      await expect(more(page)).toHaveAttribute("aria-expanded", "true");
      await expect(pop(page)).toBeVisible();
      await expect(page.locator("#wikiFactcheckArticleBtn")).toBeVisible();
    }
    // The reveal re-apply: a reveal of something Overview hides applies All, here again in All.
    const hidden = page.locator(".wiki-article .code-ref-group").first();
    await expect(hidden).toHaveCount(1);
    await hidden.evaluate((el) => el.dispatchEvent(new CustomEvent("wiki:reveal", { bubbles: true })));
    expect(await lensOf(page)).toBe("all");
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
    await expect(pop(page)).toBeVisible();
    // A change closes it.
    await page.locator('.wiki-lens-switch [data-lens="overview"]').click();
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    await expect(tools(page)).toBeHidden();
    await more(page).click();
    await page.locator(`#wikiList .wiki-list-item[data-relpath="${ANSWERS_REL}"]`).click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Svar om lyktene");
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
  });

  test("«Om siden» on a same-lens re-apply goes back to the lens's state (All: open), as before", async ({ page }) => {
    await open(page, { lens: "all" });
    await aboutBtn(page).click();
    await expect(about(page)).toBeHidden();
    await page.locator('.wiki-lens-switch [data-lens="all"]').click();
    await expect(about(page)).toBeVisible();
    await expect(aboutBtn(page)).toHaveAttribute("aria-expanded", "true");
  });

  // Finding 3: a late append to the bar lands above the legend row.
  test("something appended to the bar's end later sits above the legend row", async ({ page }) => {
    await open(page);
    await more(page).click();
    await page.locator("#wikiBreadcrumb").evaluate((bc) => bc.insertAdjacentHTML("beforeend", '<button type="button" id="lateItem">Sen</button>'));
    const r = await page.evaluate(() => ({
      late: document.getElementById("lateItem")!.getBoundingClientRect().top,
      legend: document.getElementById("wikiMorePop")!.getBoundingClientRect().top,
    }));
    expect(r.late).toBeLessThan(r.legend);
  });


  // Whose lanes count: the page payload's `reader.roles.viewer` is replaced per
  // case, so the real view (not «Se som rolle») runs as that viewer.
  const laneCases: { wiki: string; rel: string; viewer: string[]; label: string; why: string }[] = [
    { wiki: WIKI, rel: LANES_REL, viewer: ["utvikler"], label: "✋ 2 venter på deg", why: "own you lane only: not fag's, not the own waiting lane, not the done step" },
    { wiki: WIKI_EN, rel: LANES_REL, viewer: ["utvikler"], label: "✋ 2 waiting for you", why: "the same in English" },
    { wiki: WIKI, rel: LANES_REL, viewer: ["fag"], label: "✋ 3 venter på deg", why: "the other role's own lane, not utvikler's" },
    { wiki: WIKI, rel: LANES_REL, viewer: ["drift"], label: "✋ Fag · 5", why: "only other roles' you lanes: the lane pill's own label" },
    { wiki: WIKI, rel: LANES_REL, viewer: [], label: "✋ Fag · 5", why: "no role: the lane pill's own label" },
    { wiki: WIKI, rel: DONE_LANES_REL, viewer: ["utvikler"], label: "✋ Fag · 1", why: "own you lane with every step done: the lane pill's own label" },
  ];
  for (const c of laneCases) {
    test(`the lane control as viewer [${c.viewer.join(",")}] on ${c.wiki} ${c.rel}: «${c.label}» (${c.why})`, async ({ page }) => {
      await page.route(
        (u) => u.pathname === "/api/wiki/page",
        async (route) => {
          const res = await route.fetch();
          const body = await res.json();
          body.reader.roles.viewer = c.viewer;
          await route.fulfill({ response: res, json: body });
        },
      );
      await open(page, { wiki: c.wiki, rel: c.rel });
      const line = page.locator(".wiki-status-line");
      await expect(line.locator(".wiki-sl-waiting")).toHaveText(c.label);
      if (c.label.startsWith("✋ Fag")) await expect(line).not.toContainText(/venter på deg|waiting for you/);
    });
  }

  test("the viewer's lane control reads «venter på deg» and opens that lane", async ({ page }) => {
    await open(page);
    const ctl = page.locator(".wiki-status-line .wiki-sl-waiting");
    await expect(ctl).toHaveText("✋ 2 venter på deg");
    // The other pills stay in the chip row.
    await expect(about(page).locator(".wiki-moves-pill-waiting")).toHaveCount(1);
    await expect(about(page).locator(".wiki-moves-pill-you")).toHaveCount(0);
    const lane = page.locator('.wiki-article .nm-lane[data-role="utvikler"]');
    await expect(lane).not.toHaveAttribute("open", "");
    await ctl.click();
    await expect(lane).toHaveAttribute("open", "");
    await expect(lane).toBeInViewport();

    // «Se som rolle» re-derives it: as fag, the you lane is not the viewer's.
    await page.keyboard.press("v");
    await about(page).locator(".wiki-role-view select").selectOption("fag");
    await expect(ctl).toHaveText(/^✋ Utvikler · 2$|^✋ 2 for you$/);
  });

  test("a flagged stale pill shows in the status line; a quiet one stays under «Om siden»", async ({ page }) => {
    await open(page, { stale: "stale" });
    const inLine = page.locator(".wiki-status-line #wikiStalePill .wiki-stale-pill");
    await expect(inLine).toBeVisible();
    const r = await page.evaluate(countFirstScreen, 950);
    // The Overview list with the flagged pill in the status line, before «Om siden».
    const withPill = [...FIRST_SCREEN_OVERVIEW.slice(0, -1), "⚠ 0 stale status lines · 2 linking pages", "Om siden ▾"];
    expect(r.items).toEqual(withPill);
    expect(typeof r.firstSentenceY).toBe("number");
    expect(r.above).toBe(withPill.length);
    expect(r.above).toBeLessThanOrEqual(10);

    await page.unrouteAll();
    await open(page, { stale: "none" });
    await expect(page.locator(".wiki-meta-row #wikiStalePill .wiki-stale-pill")).toHaveCount(1);
    await expect(page.locator(".wiki-status-line #wikiStalePill")).toHaveCount(0);

    await page.unrouteAll();
    await open(page, { stale: "review" });
    await expect(page.locator(".wiki-status-line #wikiStalePill .wiki-stale-pill-review")).toBeVisible();
  });

  test("a page with only `created` shows no date in the status line", async ({ page }) => {
    await open(page, { rel: CREATED_REL });
    await expect(page.locator(".wiki-status-line")).toBeVisible();
    await expect(page.locator(".wiki-status-line .wiki-sl-updated")).toHaveCount(0);
    await expect(page.locator(".wiki-status-line")).not.toContainText("oppdatert");
  });

  test("Overview: a flagged pill with keyboard focus repainted quiet goes into the closed «Om siden», focus to its button", async ({ page }) => {
    await open(page, { stale: "stale" });
    const pill = page.locator(".wiki-status-line #wikiStalePill .wiki-stale-pill");
    await expect(pill).toBeVisible();
    await aboutBtn(page).focus();
    await tabTo(page, ".wiki-status-line #wikiStalePill .wiki-stale-pill", true);
    await restub(page, "none");
    await clickCheck(page);
    await expect(page.locator(".wiki-meta-row #wikiStalePill .wiki-stale-pill.none")).toHaveCount(1);
    await expect(about(page)).toBeHidden();
    await expect(aboutBtn(page)).toBeFocused();
  });

  test("All: a flagged pill with keyboard focus repainted quiet keeps focus in the open «Om siden»", async ({ page }) => {
    await open(page, { lens: "all", stale: "stale" });
    await aboutBtn(page).focus();
    await tabTo(page, ".wiki-status-line #wikiStalePill .wiki-stale-pill", true);
    await restub(page, "none");
    await clickCheck(page);
    const quiet = page.locator(".wiki-meta-row #wikiStalePill .wiki-stale-pill.none");
    await expect(quiet).toBeVisible();
    await expect(quiet).toBeFocused();
  });

  test("a quiet pill with keyboard focus in the open «Om siden» repainted flagged rises with focus", async ({ page }) => {
    await open(page, { lens: "all", stale: "row" });
    await aboutBtn(page).focus();
    await tabTo(page, ".wiki-meta-row #wikiStalePill .wiki-stale-pill.none");
    await restub(page, "stale");
    await page.route("**/api/wiki/stale/verdict", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await page.evaluate(() => document.querySelector<HTMLElement>('#staleBody [data-stale-verdict="true"]')!.click());
    const flagged = page.locator(".wiki-status-line #wikiStalePill .wiki-stale-pill:not(.none)");
    await expect(flagged).toBeVisible();
    await expect(flagged).toBeFocused();
  });

  test("a press under way on the flagged pill survives a repaint to quiet: the click opens STALE, then the pill goes home", async ({ page }) => {
    await open(page, { lens: "all", stale: "stale" });
    const pill = page.locator("#wikiStalePill .wiki-stale-pill");
    const box = (await pill.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await restub(page, "none");
    await clickCheck(page);
    await expect(page.locator("#wikiStalePill .wiki-stale-pill.none")).toHaveCount(1);
    await page.mouse.up();
    await expect(page.locator('.wiki-conn-tab[data-conntab="stale"]')).toHaveClass(/\bactive\b/);
    await expect(page.locator(".wiki-meta-row #wikiStalePill .wiki-stale-pill.none")).toHaveCount(1);
  });

  test("English words", async ({ page }) => {
    await open(page, { wiki: WIKI_EN });
    const line = page.locator(".wiki-status-line");
    await expect(line.locator(".wiki-sl-state")).toHaveText("In flight");
    await expect(line.locator(".wiki-sl-updated")).toHaveText(`updated ${YEAR}-03-14`);
    await expect(line.locator(".wiki-sl-waiting")).toHaveText("✋ 2 waiting for you");
    await expect(aboutBtn(page)).toHaveText(/^About this page/);
    await expect(more(page)).toHaveText(/^More/);
    await expect(more(page)).toHaveAttribute("title", "More tools, and what the marks mean");
    await page.keyboard.press("v");
    await expect(more(page)).toHaveAttribute("title", "What the marks mean");
    await page.keyboard.press("v");
    await more(page).click();
    await expect(pop(page).locator(".wiki-legend-pair")).toHaveText(["D7Decision", "S4Question"]);
  });

  test("reading width: top-level prose and a fold's prose at 78ch; components keep their own width", async ({ page }) => {
    await open(page, { rel: WIDTH_REL, lens: "all" });
    await page.locator("li.dl-item#d1 .dl-when").waitFor();
    // Focus mode hides the side panes, so the column is wider than 92ch at 1500 px.
    await page.locator('[data-pane-toggle="focus"]:visible').first().click();
    const w = await page.evaluate(() => {
      /** `ch` ch in `el`'s own font, in px. */
      const probe = (ch: number, el: Element) => {
        const s = document.createElement("span");
        s.style.cssText = `position:absolute;visibility:hidden;width:${ch}ch`;
        el.append(s);
        const px = s.getBoundingClientRect().width;
        s.remove();
        return px;
      };
      const q = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) throw new Error(`missing ${sel}`);
        return el;
      };
      const box = (sel: string, ch: number) => {
        const el = q(sel);
        return { w: el.getBoundingClientRect().width, max: parseFloat(getComputedStyle(el).maxWidth), ch: probe(ch, el) };
      };
      const row = q("li.dl-item#d1");
      const list = q("ul.dl-list");
      return {
        article: box("#articleWrap > .wiki-article", 92),
        topList: box("#articleWrap > .wiki-article > ul", 78),
        topLi: box("#articleWrap > .wiki-article > ul > li", 78),
        quote: box("#articleWrap > .wiki-article > blockquote", 78),
        foldList: box("#articleWrap > .wiki-article details.fold > .fold-body > ul", 78),
        tldrLi: box(".wiki-article .tldr li", 78),
        tldr: box(".wiki-article .tldr", 92),
        laneLi: box(".wiki-article .next-moves li", 78),
        lanes: box(".wiki-article .next-moves", 92),
        statusRows: box(".wiki-article .status-rows", 92),
        line: box(".wiki-status-line", 92),
        title: box(".wiki-article-head > h1", 92),
        about: box("#wikiAboutPage", 92),
        dl: {
          when: q("li.dl-item#d1 .dl-when").getBoundingClientRect().right,
          row: row.getBoundingClientRect().right,
          list: list.getBoundingClientRect().right,
          listW: list.getBoundingClientRect().width,
          // On the list: the row's compact CSS hides any child after its date cell.
          ch78: probe(78, list),
          rowMax: getComputedStyle(row).maxWidth,
        },
      };
    });
    console.log(`reading width: ${JSON.stringify(w)}`);
    // The column is wider than the wide measure, or nothing below is tested.
    expect(w.article.w).toBeGreaterThan(w.article.ch + 1);
    // Top-level prose and a fold's prose: at most 78ch, capped by the rule.
    for (const k of ["topList", "quote", "foldList"] as const) {
      expect(w[k].max, k).toBeCloseTo(w[k].ch, 0);
      expect(w[k].w, k).toBeLessThanOrEqual(w[k].ch + 0.5);
    }
    expect(w.topLi.w).toBeLessThanOrEqual(w.topLi.ch + 0.5);
    // The summary box and the lanes keep 92ch for their own lists.
    expect(w.tldrLi.w).toBeGreaterThan(w.tldrLi.ch + 1);
    expect(w.laneLi.w).toBeGreaterThan(w.laneLi.ch + 1);
    // A DecisionLog row spans its list: the date cell at the row's edge, not at 78ch.
    expect(w.dl.rowMax).toBe("none");
    expect(w.dl.listW).toBeGreaterThan(w.dl.ch78 + 1);
    expect(Math.abs(w.dl.when - w.dl.row)).toBeLessThanOrEqual(1);
    expect(Math.abs(w.dl.row - w.dl.list)).toBeLessThanOrEqual(1);
    // The wide blocks and the head: at most 92ch, capped by the rule.
    for (const k of ["tldr", "lanes", "statusRows", "line", "title", "about"] as const) {
      expect(w[k].max, k).toBeCloseTo(w[k].ch, 0);
      expect(w[k].w, k).toBeLessThanOrEqual(w[k].ch + 0.5);
    }
    // An Ask answer is no page article: nothing in it is capped. (Opening a
    // real one needs a model; the stylesheet is what decides, so a copy of its
    // markup in the pane answers for it.)
    const ask = await page.evaluate(() => {
      const d = document.createElement("div");
      d.className = "wiki-article wiki-ask-article";
      d.innerHTML = "<ul><li>Et svar.</li></ul><blockquote>Et sitat.</blockquote>";
      document.getElementById("articleWrap")!.append(d);
      const got = ["ul", "li", "blockquote"].map((t) => getComputedStyle(d.querySelector(t)!).maxWidth);
      d.remove();
      return got;
    });
    expect(ask).toEqual(["none", "none", "none"]);
  });

  for (const width of [390, 768, 1100, 1500]) {
    for (const lens of ["overview", "all"] as const) {
      test(`no horizontal overflow at ${width}px in ${lens}, «Mer» closed and open`, async ({ page }) => {
        await open(page, { width, lens });
        for (const state of ["closed", "open"] as const) {
          if (state === "open") await more(page).click();
          await expect(more(page)).toHaveAttribute("aria-expanded", state === "open" ? "true" : "false");
          const m = await page.evaluate(() => {
            const over = (sel: string) => {
              const el = document.querySelector(sel);
              return el ? el.scrollWidth - el.clientWidth : -1;
            };
            const bar = document.getElementById("wikiBreadcrumb")!.getBoundingClientRect();
            const pop = document.getElementById("wikiMorePop")!.getBoundingClientRect();
            return {
              doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              bar: over("#wikiBreadcrumb"),
              head: over(".wiki-article-head"),
              line: over(".wiki-status-line"),
              wrap: over("#articleWrap"),
              popOut: pop.width > 0 ? Math.max(bar.left - pop.left, pop.right - bar.right) : 0,
            };
          });
          console.log(`overflow ${width} ${lens} ${state}: ${JSON.stringify(m)}`);
          expect(m.doc).toBe(0);
          expect(m.bar).toBe(0);
          expect(m.head).toBe(0);
          expect(m.line).toBe(0);
          expect(m.wrap).toBe(0);
          expect(m.popOut).toBeLessThanOrEqual(0);
        }
      });
    }
  }

  for (const scheme of ["light", "dark"] as const) {
    test(`theme tokens in ${scheme}: the legend row and the status line`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await open(page);
      await more(page).click();
      const got = await page.evaluate(() => {
        const cs = (sel: string) => getComputedStyle(document.querySelector(sel)!);
        return {
          legend: cs("#wikiMorePop .wiki-legend").color,
          title: cs("#wikiMorePop .wiki-legend-title").color,
          idBg: cs("#wikiMorePop .wiki-legend-id").backgroundColor,
          idInk: cs("#wikiMorePop .wiki-legend-id").color,
          state: cs(".wiki-sl-state").color,
          updated: cs(".wiki-sl-updated").color,
          dot: cs(".wiki-status-line .wiki-sl-dot").backgroundColor,
        };
      });
      expect(got.legend).toBe(await token(page, "--text-secondary"));
      expect(got.title).toBe(await token(page, "--text-primary"));
      expect(got.idBg).toBe(await token(page, "--tint-neutral", "backgroundColor"));
      expect(got.idInk).toBe(await token(page, "--text-primary"));
      expect(got.state).toBe(await token(page, "--text-primary"));
      expect(got.updated).toBe(await token(page, "--text-muted"));
      expect(got.dot).toBe(await token(page, "--accent", "backgroundColor"));
    });
  }

  /** Run the standalone export against this spec's server; resolves to its exit code. */
  const runExport = (out: string, lens: "overview" | "all") =>
    new Promise<number>((resolve) => {
      const p = spawn("bun", ["scripts/wiki-export-html.ts", WIKI, REL, out, "--base", BASE, "--lens", lens], { cwd: REPO_ROOT, stdio: "ignore", detached: true });
      p.on("exit", (code) => resolve(code ?? 1));
    });

  for (const lens of ["overview", "all"] as const) {
    test(`the standalone export captured in ${lens}: its own lens switch, «Om siden» follows the lens and its button`, async ({ page }) => {
      test.setTimeout(120_000);
      const out = test.info().outputPath(`lykt-${lens}.html`);
      expect(await runExport(out, lens)).toBe(0);
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(e.message));
      await page.setViewportSize({ width: 1500, height: 950 });
      await page.goto(`file://${out}`);
      // Nothing from the reader's top bar reaches the file.
      await expect(page.locator("#wikiMoreBtn, #wikiBcTools, #wikiMorePop, .wiki-legend, #wikiBreadcrumb")).toHaveCount(0);
      const sw = page.locator(".wiki-article-head .wiki-lens-switch");
      await expect(sw.locator("button")).toHaveText(["Oversikt", "Alt"]);
      await expect(sw.locator("button.on")).toHaveAttribute("data-lens", lens);
      const chips = page.locator("#wikiAboutPage .wiki-meta-row .wiki-tag").first();
      const btn = page.locator(".wiki-status-line > .wiki-about-btn");
      await expect(btn).toBeEnabled();
      // The initial state is the capture's lens, consistent across article, switch and «Om siden».
      await expect(page.locator(".wiki-article")).toHaveClass(new RegExp(`\\blens-${lens}\\b`));
      if (lens === "overview") await expect(chips).toBeHidden();
      else await expect(chips).toBeVisible();
      await expect(btn).toHaveAttribute("aria-expanded", String(lens === "all"));
      await sw.locator('[data-lens="all"]').click();
      await expect(chips).toBeVisible();
      await expect(btn).toHaveAttribute("aria-expanded", "true");
      await sw.locator('[data-lens="overview"]').click();
      await expect(chips).toBeHidden();
      await expect(btn).toHaveAttribute("aria-expanded", "false");
      await btn.click();
      await expect(chips).toBeVisible();
      await expect(btn).toHaveAttribute("aria-expanded", "true");
      await btn.click();
      await expect(chips).toBeHidden();
      // The lane control jumps in the reader only: here it is disabled and says so.
      const lane = page.locator(".wiki-status-line .wiki-sl-waiting");
      await expect(lane).toBeDisabled();
      await expect(lane).toHaveAttribute("title", "Works in the muninn reader");
      expect(errors).toEqual([]);
    });
  }
});
