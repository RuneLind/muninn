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
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { contrastOf, token } from "./contrast.ts";
import { countFirstScreen } from "../scripts/first-screen-measure.ts";
import { LENS_KEY } from "../src/format/reader-lens.ts";
import { MORE_KEY } from "../src/dashboard/views/components/wiki-quiet-header.ts";
import { COPIED_MS } from "../src/dashboard/views/components/copy-path.ts";

const PORT = e2ePort("wiki-quiet-header");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-quiet";
const WIKI_EN = "e2e-quiet-en";
const REL = "plans/lykt.mdx";
const ANSWERS_REL = "plans/svar.mdx";
const CREATED_REL = "plans/ny-lykt.mdx";
/** Long Norwegian dates: an old `created` and a file last changed three days
 *  ago, «opprettet 15.09 · oppdatert for 3 dager siden» (PR 947 fix round 1). */
const LONG_DATES_REL = "plans/gamle-lykter.mdx";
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

// «On this page» (D4), the status line's age and reason (D6), the chips row (D10):
// a blocked plan holding decisions, a query, a checklist and folds.
const MARKS_REL = "plans/merker.mdx";
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const BLOCKED_SINCE = localDay(new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() - 81));
const MARKS_PAGE = [
  "---",
  "title: Merker i parken",
  "type: plan",
  "plan_status: blocked",
  `status_date: ${BLOCKED_SINCE}`,
  `status_note: "BLOCKED ${BLOCKED_SINCE} on ROS approval: PRs 1-2 landed."`,
  "tags: [plan, park]",
  "---",
  "",
  "Parken venter på godkjenning.",
  "",
  "<DecisionLog>",
  "",
  "- **D1** — Vi bruker LED.",
  "- **D2** — Stolpene er grønne.",
  "",
  "</DecisionLog>",
  "",
  '<Query id="Q-1" question="Hvor mange stolper?">',
  "",
  "Tolv.",
  "",
  "</Query>",
  "",
  "<RunChecklist>",
  "",
  "- [ ] Grav.",
  "",
  "</RunChecklist>",
  "",
  '<Fold title="Første fold">',
  "",
  "Innhold.",
  "",
  '<Fold title="Inni">',
  "",
  "Dypt.",
  "",
  "</Fold>",
  "",
  "</Fold>",
  "",
  '<Fold title="Andre fold">',
  "",
  "Mer innhold.",
  "",
  "</Fold>",
  "",
].join("\n");

// A blocked plan whose reason is cut at 60 characters: the status line at phone width.
const LONG_REASON_REL = "plans/lang-grunn.mdx";
const LONG_REASON_PAGE = ["---", "title: Lang grunn", "type: plan", "plan_status: blocked", `status_date: ${BLOCKED_SINCE}`, '"status_note": x', "---", "", "Venter.", ""]
  .join("\n")
  .replace('"status_note": x', 'status_note: "BLOCKED on the security review of the new nais application manifest for the pod and its secrets"');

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
    await writeFile(path.join(root, dir, MARKS_REL), MARKS_PAGE, "utf8");
    await writeFile(path.join(root, dir, LONG_REASON_REL), LONG_REASON_PAGE, "utf8");
    await writeFile(
      path.join(root, dir, ".wiki-reader.json"),
      JSON.stringify({
        language: lang,
        idLabels: lang === "no" ? ID_LABELS : undefined,
        roleKeys: ["fag", "utvikler"],
        // `plans/` gives `plan` on the Norwegian wiki only: the head drops a PLAN badge there (D10).
        typeMap: lang === "no" ? { plans: "plan" } : undefined,
        // ⌘ Ask Claude Code in the tools.
        discuss: lang === "no" ? { handoff: true } : undefined,
      }),
      "utf8",
    );
  }
  // A page with a `<Question>`: the answer export mounts in the tools.
  await writeFile(path.join(root, "no", ANSWERS_REL), ["---", "title: Svar om lyktene", "type: plan", "---", "", '<Question id="q-1">', "", "**Hvilken farge?**", "", "</Question>", ""].join("\n"), "utf8");
  // A page created and never updated: no date in the status line.
  const longDates = path.join(root, "no", LONG_DATES_REL);
  await writeFile(longDates, ["---", "title: Gamle lykter", "type: plan", `created: ${YEAR - 1}-09-15`, "---", "", "De gamle lyktene står.", ""].join("\n"), "utf8");
  const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000);
  await utimes(longDates, threeDaysAgo, threeDaysAgo);
  await writeFile(path.join(root, "no", CREATED_REL), ["---", "title: Ny lykt ved dammen", "type: plan", `created: ${YEAR}-05-04`, "---", "", "Lykten ved dammen er bestilt.", ""].join("\n"), "utf8");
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

type StaleFlag = "none" | "stale" | "stale3" | "review" | "row";
/** The page's own stale report: quiet (nothing to check) unless `flag`; `row`
 *  is quiet with one linking row offering a verdict; `stale3` flags 3, not 2. */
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
            counts: { toCheck: flag === "stale" ? 2 : flag === "stale3" ? 3 : 0 },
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

async function open(page: Page, opts: { wiki?: string; rel?: string; lens?: "overview" | "all"; width?: number; height?: number; stale?: StaleFlag } = {}) {
  await page.setViewportSize({ width: opts.width ?? 1500, height: opts.height ?? 950 });
  await stubStale(page, opts.stale ?? "none");
  await page.goto(`${BASE}/wiki?wiki=${opts.wiki ?? WIKI}`);
  // Each open starts from no stored lens and «Mer» closed in every lens; the
  // tests of the memory itself navigate without `open`.
  await page.evaluate((ks) => ks.forEach((k) => localStorage.removeItem(k)), [LENS_KEY, MORE_KEY]);
  await page.goto(`${BASE}/wiki?wiki=${opts.wiki ?? WIKI}&relPath=${encodeURIComponent(opts.rel ?? REL)}&lens=${opts.lens ?? "overview"}`);
  await expect(page.locator(opts.rel ? ".wiki-article" : ".wiki-article .tldr")).toBeVisible();
  // The provenance strip lands after the article.
  await expect(page.locator(".wiki-prov-pending")).toHaveCount(0);
}

/** What `countFirstScreen` finds above the first sentence of `REL` in Overview at 1500×950, in order. */
const FIRST_SCREEN_OVERVIEW = [
  "⌂ e2e-quiet/plans/Nye lyktestolper i par", // the trail, one item, cut at 40 chars by the measure
  "opprettet 01.02 · oppdatert i dag", // the dates, one item on row 1 (the file was written today; no session wrote it)
  "💬 Discuss", // Discuss, row 1, left of the switch
  "OversiktAlt", // the lens switch, one group
  "Mer ▾m", // «Mer» with its key cap, pinned right of row 1
  "Pågår", // the state word (plan_status: in-flight); no date on the status line
  "✋ 2 venter på deg", // the lane control: the viewer's utvikler lane, two steps
  "Om siden ▾", // «Om siden», closed
];

// The bar's children in order (D2, plans/muninn-wiki-page-header-more, as the
// header follow-up amends it): row 1 is the trail, the dates, 💬 Discuss, the
// switch and «Mer»; the break; row 2 the tools; then the legend row and the
// `?` sheet's template. The dates are there only on a page that has one, so
// they are pinned by the dates tests, not here.
const BAR_ORDER = ["wiki-bc-trail", "wiki-bc-discuss", "wiki-lens-switch", "wiki-bc-more", "wiki-bc-break", "wiki-bc-tools", "wiki-bc-pop", "TEMPLATE"];
const barOrder = (page: Page) =>
  page.locator("#wikiBreadcrumb").evaluate((bc) =>
    Array.from(bc.children)
      .map((c) => (c.tagName === "TEMPLATE" ? "TEMPLATE" : c.className.split(" ")[0]!))
      .filter((c) => c !== "wiki-bc-date" && c !== "wiki-bc-date-one"),
  );
/** Two frames: row 1's dates and Discuss are placed by a ResizeObserver
 *  (placeBarRow1), which runs at the next rendering step after a resize. */
const settle = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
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
    // The status line holds state, lane control and «Om siden»; no date (the bar has them), no type word.
    const line = page.locator(".wiki-status-line");
    await expect(line.locator(".wiki-sl-state")).toHaveText("Pågår");
    await expect(line).not.toContainText("oppdatert");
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
    // Order in the bar: row 1 trail, (dates,) Discuss, switch, «Mer»; the break; row 2 the tools; the legend row.
    expect(await barOrder(page)).toEqual(BAR_ORDER);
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
    // «On this page» (D4): this page's marks, not the static legend.
    await expect(pop(page).locator(".wiki-pm-head")).toHaveText("På siden");
    await expect(pop(page).locator(".wiki-pm-chip")).toHaveText(["Pågår", "✋ 2 venter på deg", "1 beslutning", "1 åpent"]);
    await expect(pop(page).locator(".wiki-legend")).toHaveCount(0);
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
    // «Mer» was left open in Overview, so it is open again (remembered per lens).
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
    await expect(fc).toBeVisible();
    await more(page).click();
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

  // PR 930 fix round 2 batch 2, finding 3: the declared gap as it is today
  // (`closePanel` gives focus back to an opener that is hidden). When the gap
  // is fixed, this test and the notes' «Declared gap» change together.
  for (const path of ["v from Copy, Escape", "«Mer» closed by click, × clicked", "«Mer» closed by click, × by Enter", "«Mer» closed by click, Escape"] as const) {
    test(`declared gap, Ask Claude Code with its opener hidden: ${path}`, async ({ page }) => {
      await page.route(
        (u) => u.pathname === "/api/wiki/discuss/handoff",
        (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ prompt: "EN LEDETEKST" }) }),
      );
      const panel = page.locator("#wikiDiscussHandoffPanel");
      const opener = page.locator("#wikiDiscussHandoffPageBtn");
      if (path === "v from Copy, Escape") {
        await open(page, { lens: "all" });
        await opener.click();
        await expect(panel).toBeVisible();
        await panel.locator('[data-handoff="copy"]').focus();
        await page.keyboard.press("v");
        expect(await lensOf(page)).toBe("overview");
        await expect(opener).toBeHidden();
        await page.keyboard.press("Escape");
      } else {
        await open(page);
        await more(page).click();
        await opener.click();
        await expect(panel).toBeVisible();
        await more(page).click();
        await expect(opener).toBeHidden();
        if (path.endsWith("× clicked")) await panel.locator('[data-handoff="close"]').click();
        else if (path.endsWith("× by Enter")) {
          await panel.locator('[data-handoff="close"]').focus();
          await page.keyboard.press("Enter");
        } else await page.keyboard.press("Escape");
      }
      await expect(panel).toBeHidden();
      // After a frame: a focused element that is no longer displayed is blurred then.
      const now = await page.evaluate(
        () => new Promise<string>((r) => requestAnimationFrame(() => requestAnimationFrame(() => {
          const a = document.activeElement!;
          r(a === document.body ? "body" : a.id || a.className);
        }))),
      );
      expect(now).toBe(path.endsWith("Escape") && path.startsWith("«Mer»") ? "wikiMoreBtn" : "body");
    });
  }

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
  // Fix round 2 batch 2, finding 1: `lineref` is the «line refs» toggle in
  // «Om siden», which `applyLens` itself sets `hidden` (blurred before the
  // header's hook runs); `series` a link put into a series strip, outside
  // «Om siden», which Overview hides in the head.
  // `dispatch` runs the switch button's click with no focus move, so
  // the switch path meets every starting focus; a real click focuses the button.
  const ARTICLE_LINK = ".wiki-article a[href]:not(.code-ref-group *)";
  type Spot = "in-about" | "tool" | "more" | "about-btn" | "article-link" | "body" | "hidden-ref" | "lineref" | "series";
  for (const how of ["v", "click", "dispatch"] as const) {
    for (const change of ["all→overview", "overview+mer→all"] as const) {
      for (const spot of ["in-about", "tool", "more", "about-btn", "article-link", "body", "hidden-ref", "lineref", "series"] as Spot[]) {
        if ((spot === "hidden-ref" || spot === "lineref" || spot === "series") && change !== "all→overview") continue;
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
          } else if (spot === "lineref") {
            await aboutBtn(page).focus();
            await tabTo(page, "#wikiAboutPage .wiki-lineref-toggle");
            await expect(page.locator("#wikiAboutPage .wiki-lineref-toggle")).toBeFocused();
          } else if (spot === "series") {
            await about(page).evaluate((a) => a.insertAdjacentHTML("afterend", '<div class="wiki-series-head"><a href="#lykt" id="probeSeries">serie</a></div>'));
            await page.locator("#probeSeries").focus();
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
            : (spot === "in-about" || spot === "lineref") && !toAll ? ".wiki-status-line .wiki-about-btn"
            : (spot === "tool" || spot === "hidden-ref" || spot === "series") && !toAll ? "#wikiMoreBtn"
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
    const TOOLS = "Flere verktøy, og hva som er på siden (m)";
    const LEGEND = "Hva som er på siden (m)";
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

  test("another page, Back and a reload keep «Mer» as the reader left it in the lens", async ({ page }) => {
    await open(page);
    // Chosen, so stored: the next page opens in Overview too.
    await page.locator('.wiki-lens-switch [data-lens="overview"]').click();
    await page.keyboard.press("v");
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("overview");
    await more(page).click();
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
    await page.locator(`#wikiList .wiki-list-item[data-relpath="${ANSWERS_REL}"]`).click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Svar om lyktene");
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
    await expect(pop(page)).toBeVisible();
    await more(page).click();
    await page.goBack();
    await expect(page.locator(".wiki-article .tldr")).toBeVisible();
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    await expect(pop(page)).toBeHidden();
    await more(page).click();
    await page.reload();
    await expect(page.locator(".wiki-article .tldr")).toBeVisible();
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
    await expect(pop(page)).toBeVisible();
    await more(page).click();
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
    await expect(more(page)).toHaveAttribute("title", "What is on this page (m)");
    const fc = page.locator("#wikiFactcheckArticleBtn");
    await expect(fc).toBeVisible();
    await more(page).click();
    await expect(pop(page)).toBeVisible();
    await more(page).click();
    await expect(pop(page)).toBeHidden();
    await expect(fc).toBeVisible();
    await expect(more(page)).toHaveAttribute("aria-controls", "wikiMorePop");
    await expect(more(page)).toHaveAttribute("title", "What is on this page (m)");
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
  const moreBox = (page: Page) => page.evaluate(() => {
    const r = document.getElementById("wikiMoreBtn")!.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const sameBox = (a: { x: number; y: number; w: number; h: number }, b: typeof a, what: string) => {
    for (const k of ["x", "y", "w", "h"] as const) expect(Math.abs(a[k] - b[k]), `${what}: ${k} ${a[k]} → ${b[k]}`).toBeLessThanOrEqual(0.5);
  };
  /** Row 1 (D2 as the header follow-up amends it): how far «Mer»'s right
   *  edge sits from the bar's content edge, and whether 💬 Discuss is on
   *  «Mer»'s line, left of the switch. */
  const rows = (page: Page) => page.evaluate(() => {
    const bar = document.getElementById("wikiBreadcrumb")!;
    const edge = bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight);
    const more = document.getElementById("wikiMoreBtn")!.getBoundingClientRect();
    const sw = bar.querySelector(".wiki-lens-switch")!.getBoundingClientRect();
    const discuss = document.getElementById("wikiDiscussBtn")!.getBoundingClientRect();
    const mid = (r: DOMRect) => (r.top + r.bottom) / 2;
    return { moreGap: Math.abs(edge - more.right), discussRow1: Math.abs(mid(discuss) - mid(more)) <= 2 && discuss.right <= sw.left };
  });
  for (const width of [390, 768, 1100, 1500]) {
    test(`«Mer» holds still when pressed at ${width}px, short and long trail, both lenses, at one place in both; the bar's order; Discuss on row 1`, async ({ page }) => {
      for (const rel of [REL, LONG_TITLE_REL]) {
        const xByLens: number[] = [];
        for (const lens of ["overview", "all"] as const) {
          await open(page, { rel, lens, width });
          const what = `${rel} ${lens} ${width}px`;
          expect(await barOrder(page), what).toEqual(BAR_ORDER);
          const before = await moreBox(page);
          xByLens.push(before.x);
          const r = await rows(page);
          expect(r.moreGap, `${what} «Mer» pinned right`).toBeLessThanOrEqual(1);
          // Below 460px of bar content Discuss gives row 1 back to the trail (a phone).
          expect(r.discussRow1, `${what} Discuss on row 1`).toBe(width > 390);
          await more(page).click();
          await expect(more(page)).toHaveAttribute("aria-expanded", "true");
          if (lens === "overview") await expect(page.locator("#wikiFactcheckArticleBtn")).toBeVisible();
          sameBox(before, await moreBox(page), `${what} open`);
          expect((await rows(page)).discussRow1, `${what} open: Discuss on row 1`).toBe(width > 390);
          await more(page).click();
          await expect(more(page)).toHaveAttribute("aria-expanded", "false");
          sameBox(before, await moreBox(page), `${what} closed again`);
          if (width === 390) {
            await more(page).click();
            expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${what} page scroll`).toBeLessThanOrEqual(0);
          }
        }
        // Acceptance 1: «Mer»'s left edge is the same in both lenses.
        expect(Math.abs(xByLens[0]! - xByLens[1]!), `${rel} ${width}px «Mer» x across lenses`).toBeLessThanOrEqual(0.5);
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

  test("Tab from open «Mer» in Overview reaches the first tool, and «On this page» after the last", async ({ page }) => {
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
    expect(await page.evaluate(() => !!document.activeElement?.closest("#wikiMorePop"))).toBe(true);
    // Discuss is on row 1 now, before the switch: Shift+Tab from «Mer» crosses the switch to it.
    await more(page).focus();
    await tabTo(page, "#wikiDiscussBtn", true);
  });

  // Finding 2, as the header follow-up amends it: a re-apply of the same lens
  // leaves «Mer» as it is; a lens change and another page set it as the
  // reader last left it in that lens.
  test("«Mer» stays open on a same-lens re-apply; a lens change gives that lens's own state; another page keeps it", async ({ page }) => {
    await open(page, { lens: "overview" });
    for (const lens of ["overview", "all"] as const) {
      await page.locator(`.wiki-lens-switch [data-lens="${lens}"]`).click();
      // All was never opened: a lens change gives that lens's own state, closed.
      await expect(more(page)).toHaveAttribute("aria-expanded", "false");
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
    // Both lenses were left open: a change keeps it open in each.
    await page.locator('.wiki-lens-switch [data-lens="overview"]').click();
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
    await expect(tools(page)).toBeVisible();
    // Closed in Overview, still open in All: each lens keeps its own.
    await more(page).click();
    await expect(tools(page)).toBeHidden();
    await page.locator('.wiki-lens-switch [data-lens="all"]').click();
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
    await page.locator('.wiki-lens-switch [data-lens="overview"]').click();
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    await page.locator(`#wikiList .wiki-list-item[data-relpath="${ANSWERS_REL}"]`).click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Svar om lyktene");
    expect(await lensOf(page)).toBe("overview");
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
    // The viewer's lane opens at render (reader calm PR 2); closed by the
    // reader, the control opens it again.
    await expect(lane).toHaveAttribute("open", "");
    await lane.locator(":scope > summary").click();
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

  // «One home for updated» (header follow-up): the status line names no date,
  // with or without frontmatter `updated`; the bar has the page's dates.
  test("the status line shows no date, with `updated` or only `created`", async ({ page }) => {
    for (const rel of [REL, CREATED_REL]) {
      await open(page, { rel });
      await expect(page.locator(".wiki-status-line")).toBeVisible();
      await expect(page.locator(".wiki-status-line")).not.toContainText(/oppdatert|opprettet/);
    }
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

  /** Hold a mouse press on the flagged pill in the status line. */
  async function pressPill(page: Page): Promise<void> {
    const box = (await page.locator(".wiki-status-line #wikiStalePill .wiki-stale-pill").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
  }
  const staleTab = (page: Page) => page.locator('.wiki-conn-tab[data-conntab="stale"]');

  test("a press held across a repaint that does not move the pill (flagged → flagged, another count) opens STALE on release", async ({ page }) => {
    await open(page, { lens: "all", stale: "stale" });
    await pressPill(page);
    await restub(page, "stale3");
    await clickCheck(page);
    await expect(page.locator(".wiki-status-line #wikiStalePill .wiki-stale-pill")).toContainText("3");
    await expect(staleTab(page)).not.toHaveClass(/\bactive\b/);
    await page.mouse.up();
    await expect(staleTab(page)).toHaveClass(/\bactive\b/);
  });

  for (const lens of ["overview", "all"] as const) {
    test(`${lens}: a repaint to quiet during a held press puts the pill in the chip row at once, not on release`, async ({ page }) => {
      await open(page, { lens, stale: "stale" });
      await pressPill(page);
      await restub(page, "none");
      await clickCheck(page);
      await expect(page.locator(".wiki-meta-row #wikiStalePill .wiki-stale-pill.none")).toHaveCount(1);
      await expect(page.locator(".wiki-status-line #wikiStalePill")).toHaveCount(0);
      await page.mouse.up();
      // Declared limitation: the press is lost; logged, not pinned.
      console.log(`press across a moving repaint (${lens}): STALE tab ${(await staleTab(page).getAttribute("class"))?.includes("active") ? "opened" : "not opened"}`);
    });
  }

  // The header follow-up: the dates are on row 1 after the trail in both
  // lenses, every slot where the bar is wide and D8's one date (every slot in
  // its title) below 1000px of bar.
  test("the bar's dates in both lenses: every slot on row 1 when wide, the one date when narrower, on row 2 when narrower still", async ({ page }) => {
    const place = (page: Page, sel: string) => page.evaluate((sel) => {
      const d = document.querySelector(`#wikiBreadcrumb > ${sel}`)!.getBoundingClientRect();
      const more = document.getElementById("wikiMoreBtn")!.getBoundingClientRect();
      const trail = document.querySelector("#wikiBreadcrumb > .wiki-bc-trail")!.getBoundingClientRect();
      if (Math.abs((d.top + d.bottom) / 2 - (more.top + more.bottom) / 2) <= 2 && d.left >= trail.right - 1) return "row 1";
      return d.top >= more.bottom ? "below" : "elsewhere";
    }, sel);
    for (const lens of ["overview", "all"] as const) {
      // 1500px: a 818px bar; 1000px: 674; 820px: 494 (the bar's content width decides).
      await open(page, { rel: CREATED_REL, lens, width: 1500 });
      const slots = page.locator("#wikiBreadcrumb > .wiki-bc-date");
      const one = page.locator("#wikiBreadcrumb > .wiki-bc-date-one");
      await expect(slots, lens).toBeVisible();
      await expect(slots, lens).toContainText(/opprettet 04\.05/);
      await expect(slots).toHaveAttribute("title", new RegExp(`opprettet ${YEAR}-05-04`));
      await expect(one, lens).toBeHidden();
      expect(await place(page, ".wiki-bc-date"), `${lens} slots`).toBe("row 1");
      await page.setViewportSize({ width: 1000, height: 950 });
      await settle(page);
      await expect(slots, lens).toBeHidden();
      await expect(one, lens).toBeVisible();
      // The file was written today, so `pageHeaderDates` gives an update: the word follows the slot.
      await expect(one).toHaveText(/^(oppdatert|opprettet) (i dag|i går|for \d+ dager siden|\d{2}\.\d{2})$/);
      await expect(one).toHaveAttribute("title", new RegExp(`opprettet ${YEAR}-05-04`));
      expect(await place(page, ".wiki-bc-date-one"), `${lens} one date at 1000px`).toBe("row 1");
      await page.setViewportSize({ width: 820, height: 950 });
      await settle(page);
      await expect(one, lens).toBeVisible();
      expect(await place(page, ".wiki-bc-date-one"), `${lens} one date at 820px`).toBe("below");
    }
  });

  // D3: `m` opens and closes «Mer», ⇧M is the site menu's, typing is typing.
  test("m opens and closes «Mer» in both lenses; ⇧M leaves it; m in a text field is a character", async ({ page }) => {
    for (const lens of ["overview", "all"] as const) {
      await open(page, { lens });
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press("m");
      await expect(more(page), lens).toHaveAttribute("aria-expanded", "true");
      await expect(pop(page)).toBeVisible();
      if (lens === "overview") await expect(page.locator("#wikiFactcheckArticleBtn")).toBeVisible();
      await page.keyboard.press("m");
      await expect(more(page), lens).toHaveAttribute("aria-expanded", "false");
      await page.keyboard.press("Shift+M");
      await expect(more(page), `${lens} ⇧M`).toHaveAttribute("aria-expanded", "false");
      await page.keyboard.press("Shift+M");
    }
    await page.locator(".wiki-conn-tab[data-conntab='ask']").click();
    const input = page.locator("#wikiAskInput");
    await input.click();
    await input.press("m");
    await input.press("?");
    await expect(input).toHaveValue("m?");
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#wikiKeySheet")).toHaveCount(0);
  });

  // D3: `?` opens the keys and marks sheet, a modal that holds focus and every key.
  test("? opens the keys sheet: focus inside, no reader key under it, Escape and a click outside close it", async ({ page }) => {
    await open(page);
    await more(page).focus();
    await page.keyboard.press("?");
    const sheet = page.locator("#wikiKeySheet");
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveAttribute("role", "dialog");
    await expect(sheet).toHaveAttribute("aria-modal", "true");
    await expect(sheet.locator(".wiki-key-row")).toHaveCount(10);
    await expect(sheet.locator(".wiki-legend-pair")).toHaveText(["D7Beslutning", "S4Spørsmål"]);
    await expect(sheet.locator(".wiki-key-sheet-close")).toBeFocused();
    const before = await page.evaluate(() => ({
      theme: document.documentElement.getAttribute("data-theme"),
      cls: document.documentElement.className,
      lens: document.querySelector(".wiki-article")!.classList.contains("lens-overview"),
      focusMode: !!document.querySelector("#wikiFocusExit:not([hidden])"),
      fs: !!document.fullscreenElement,
    }));
    for (const k of ["f", "t", "v", "g", "]", "m", "Tab"]) await page.keyboard.press(k);
    await expect(sheet.locator(".wiki-key-sheet-close")).toBeFocused();
    const after = await page.evaluate(() => ({
      theme: document.documentElement.getAttribute("data-theme"),
      cls: document.documentElement.className,
      lens: document.querySelector(".wiki-article")!.classList.contains("lens-overview"),
      focusMode: !!document.querySelector("#wikiFocusExit:not([hidden])"),
      fs: !!document.fullscreenElement,
    }));
    expect(after).toEqual(before);
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(more(page)).toBeFocused();
    // A click outside the sheet closes it too.
    await page.keyboard.press("?");
    await expect(sheet).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(sheet).toHaveCount(0);
  });

  // PR 940 fix round 1 batch 1: the sheet is opaque on a token the page defines,
  // in both themes, compared to that token resolved on a probe (not a literal).
  test("the keys sheet has an opaque background, the page's surface token, in light and dark", async ({ page }) => {
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await open(page);
      await page.keyboard.press("?");
      const c = await page.evaluate(() => {
        const probe = document.createElement("div");
        probe.style.background = "var(--bg-surface)";
        document.body.appendChild(probe);
        const want = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return { got: getComputedStyle(document.getElementById("wikiKeySheet")!).backgroundColor, want };
      });
      expect(c.want, `${scheme}: the token resolves`).not.toMatch(/^rgba\(0, 0, 0, 0\)$|^transparent$/);
      expect(c.got, scheme).toBe(c.want);
      await page.keyboard.press("Escape");
    }
  });

  // PR 940 fix round 1 batch 1: a page change closes the sheet, like the Share dialog.
  test("the keys sheet closes when the page changes (Back), and opens again on the new page", async ({ page }) => {
    await open(page);
    await page.locator(`#wikiList .wiki-list-item[data-relpath="${ANSWERS_REL}"]`).click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Svar om lyktene");
    await page.keyboard.press("?");
    await expect(page.locator("#wikiKeySheet")).toBeVisible();
    await page.evaluate(() => history.back());
    await expect(page.locator(".wiki-article .tldr")).toBeVisible();
    await expect(page.locator("#wikiKeySheet")).toHaveCount(0);
    await expect(page.locator(".wiki-key-sheet-scrim")).toHaveCount(0);
    await page.keyboard.press("?");
    await expect(page.locator("#wikiKeySheet")).toBeVisible();
  });

  // PR 940 fix round 1 batch 1: a press inside the sheet that ends outside it is a drag, not an outside click.
  // PR 940 fix round 2 batch 2: the other direction, a press on the scrim released inside the sheet.
  test("a drag from the scrim into the keys sheet leaves it open", async ({ page }) => {
    await open(page);
    await page.keyboard.press("?");
    const title = (await page.locator(".wiki-key-sheet-title").boundingBox())!;
    await page.mouse.move(5, 5);
    await page.mouse.down();
    await page.mouse.move(title.x + 4, title.y + title.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator("#wikiKeySheet")).toBeVisible();
  });

  test("a drag from inside the keys sheet to the scrim leaves it open", async ({ page }) => {
    await open(page);
    await page.keyboard.press("?");
    const title = (await page.locator(".wiki-key-sheet-title").boundingBox())!;
    await page.mouse.move(title.x + 4, title.y + title.height / 2);
    await page.mouse.down();
    await page.mouse.move(5, 5, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator("#wikiKeySheet")).toBeVisible();
  });

  // PR 940 fix round 1 batch 2: rows 1 and 2 are 7px apart (the old
  // single-row bar's wrap distance), not two gaps.
  test("rows 1 and 2 are 7px apart, not two row-gaps", async ({ page }) => {
    for (const lens of ["overview", "all"] as const) {
      await open(page, { lens, width: 1500 });
      // Overview has no row 2 until «Mer» shows the tools.
      if (lens === "overview") await more(page).click();
      const gap = await page.evaluate(() => {
        // Row 2's first line: the topmost displayed item after the break.
        const more = document.getElementById("wikiMoreBtn")!.getBoundingClientRect();
        const row2 = Array.from(document.querySelectorAll("#wikiBreadcrumb > .wiki-bc-break ~ *, #wikiBreadcrumb > .wiki-bc-break ~ #wikiBcTools > *"))
          .map((c) => c.getBoundingClientRect())
          .filter((r) => r.width > 0 && r.height > 0);
        return Math.min(...row2.map((r) => r.top)) - more.bottom;
      });
      expect(gap, lens).toBeGreaterThanOrEqual(5);
      expect(gap, lens).toBeLessThanOrEqual(9);
    }
  });

  // PR 940 fix round 2 batch 1, as the header follow-up moves the dates to
  // row 1: whichever dates show are never clipped, and row 1 stays one line
  // (the trail, the dates, Discuss, the switch and «Mer» share a middle).
  test("a date always shows, unclipped, and row 1 is one line with a legible trail, from 760 to 1920px, both lenses", async ({ page }) => {
    const bad: string[] = [];
    for (const lens of ["overview", "all"] as const) {
      await open(page, { rel: CREATED_REL, lens, width: 1920 });
      for (let width = 760; width <= 1920; width += 40) {
        await page.setViewportSize({ width, height: 950 });
        await settle(page);
        const m = await page.evaluate(() => {
          const bar = document.getElementById("wikiBreadcrumb")!;
          const shown = Array.from(bar.querySelectorAll<HTMLElement>(":scope > .wiki-bc-date, :scope > .wiki-bc-date-one")).filter((e) => e.getClientRects().length);
          const clipped = shown.filter((e) => e.scrollWidth > e.clientWidth + 1).length;
          // Row 1's items: an item the narrow rules sent to the row under it (order 1) is not one.
          const row1 = [".wiki-bc-trail", ".wiki-bc-date", ".wiki-bc-date-one", ".wiki-bc-discuss", ".wiki-lens-switch", ".wiki-bc-more"]
            .map((c) => bar.querySelector<HTMLElement>(`:scope > ${c}`))
            .filter((e): e is HTMLElement => !!e && e.getClientRects().length > 0 && getComputedStyle(e).order === "0")
            .map((e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; });
          const trail = bar.querySelector(":scope > .wiki-bc-trail")!.getBoundingClientRect().width;
          return { shown: shown.length, clipped, spread: Math.max(...row1) - Math.min(...row1), trail };
        });
        if (m.shown !== 1 || m.clipped || m.spread > 2 || m.trail < 120) bad.push(`${lens} ${width}px: ${JSON.stringify(m)}`);
      }
    }
    expect(bad.join("\n")).toBe("");
  });

  // PR 947 fix round 1 batch 1 (finding 2): which date fits row 1 is measured
  // from the dates' own width, not guessed per bar width, so long Norwegian
  // dates never wrap row 1 or crush the trail.
  test("long Norwegian dates: row 1 stays one line and the trail at least 140px, 760 to 1920px, both lenses", async ({ page }) => {
    const bad: string[] = [];
    for (const lens of ["overview", "all"] as const) {
      await open(page, { rel: LONG_DATES_REL, lens, width: 1920 });
      await expect(page.locator("#wikiBreadcrumb > .wiki-bc-date")).toContainText("for 3 dager siden");
      for (let width = 760; width <= 1920; width += 20) {
        await page.setViewportSize({ width, height: 950 });
        await settle(page);
        const m = await page.evaluate(() => {
          const bar = document.getElementById("wikiBreadcrumb")!;
          const more = document.getElementById("wikiMoreBtn")!.getBoundingClientRect();
          const trail = bar.querySelector(":scope > .wiki-bc-trail")!.getBoundingClientRect();
          const mid = (r: DOMRect) => (r.top + r.bottom) / 2;
          const shown = Array.from(bar.querySelectorAll<HTMLElement>(":scope > .wiki-bc-date, :scope > .wiki-bc-date-one")).filter((e) => e.getClientRects().length);
          return { trail: Math.round(trail.width), moreOnTrailLine: Math.abs(mid(more) - mid(trail)) <= 2, shown: shown.length };
        });
        if (m.trail < 140 || !m.moreOnTrailLine || m.shown !== 1) bad.push(`${lens} ${width}px: ${JSON.stringify(m)}`);
      }
    }
    expect(bad.join("\n")).toBe("");
  });

  // PR 947 fix round 2 batch 1: placing row 1 changes the bar's height, so an
  // observer on the bar itself raised "ResizeObserver loop completed with
  // undelivered notifications" as a window error each time the dates moved
  // rows. None may be raised. Read after each lens's sweep: the init script
  // starts a fresh list on every navigation, and `open` navigates.
  test("placing row 1 raises no window error across a resize sweep, both lenses", async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __roErrors: string[] };
      w.__roErrors = [];
      window.addEventListener("error", (e) => w.__roErrors.push(String(e.message)));
    });
    for (const lens of ["overview", "all"] as const) {
      await open(page, { rel: LONG_DATES_REL, lens, width: 1920 });
      for (const width of [1920, 1280, 900, 760, 1120, 1500, 800, 1920]) {
        await page.setViewportSize({ width, height: 950 });
        await settle(page);
      }
      expect(await page.evaluate(() => (window as unknown as { __roErrors: string[] }).__roErrors), lens).toEqual([]);
    }
  });

  // PR 940 fix round 2 batch 1: every line of the bar after row 1 sits 7px
  // below the one above it, row 2's own wrapped lines and the legend row too.
  test("row 2's wrapped lines and the legend row sit 7px below the line above", async ({ page }) => {
    await open(page, { lens: "all", width: 800 });
    await more(page).click();
    const gaps = await page.evaluate(() => {
      const bar = document.getElementById("wikiBreadcrumb")!;
      const boxes = Array.from(bar.querySelectorAll(":scope > *, :scope > #wikiBcTools > *"))
        .map((c) => c.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0);
      // Distinct lines by top edge, then each line's top minus the previous line's bottom.
      const lines: { top: number; bottom: number }[] = [];
      for (const r of boxes.sort((a, b) => a.top - b.top)) {
        const l = lines.find((x) => r.top < x.bottom - 2);
        if (l) l.bottom = Math.max(l.bottom, r.bottom);
        else lines.push({ top: r.top, bottom: r.bottom });
      }
      return lines.slice(1).map((l, k) => Math.round(l.top - lines[k]!.bottom));
    });
    // Row 1, the tools, the legend row: at least two gaps.
    expect(gaps.length, `lines: ${gaps}`).toBeGreaterThanOrEqual(2);
    for (const g of gaps) expect(g, `gaps ${gaps}`).toBeGreaterThanOrEqual(6);
  });

  // PR 940 fix round 1 batch 4: Overview's one date is text a new reader reads: ≥ 4.5:1 in both themes.
  test("Overview's one bar date reads at 4.5:1 or better in light and dark", async ({ page }) => {
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await open(page, { rel: CREATED_REL });
      expect(await contrastOf(page.locator("#wikiBreadcrumb > .wiki-bc-date-one")), scheme).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("English words", async ({ page }) => {
    await open(page, { wiki: WIKI_EN });
    const line = page.locator(".wiki-status-line");
    await expect(line.locator(".wiki-sl-state")).toHaveText("In flight");
    await expect(line).not.toContainText("updated");
    await expect(line.locator(".wiki-sl-waiting")).toHaveText("✋ 2 waiting for you");
    await expect(aboutBtn(page)).toHaveText(/^About this page/);
    await expect(more(page)).toHaveText(/^More/);
    await expect(more(page)).toHaveAttribute("title", "More tools, and what is on this page (m)");
    await page.keyboard.press("v");
    await expect(more(page)).toHaveAttribute("title", "What is on this page (m)");
    await page.keyboard.press("v");
    await more(page).click();
    await expect(pop(page).locator(".wiki-pm-head")).toHaveText("On this page");
    await expect(pop(page).locator(".wiki-pm-chip")).toHaveText(["In flight", "✋ 2 waiting for you", "1 decision", "1 open"]);
  });

  test("the head at most 92ch wide: the title, the status line and «Om siden», in focus mode at 1500 px", async ({ page }) => {
    await open(page, { lens: "all" });
    // Focus mode hides the side panes, so the column is wider than 92ch at 1500 px.
    await page.locator('[data-pane-toggle="focus"]:visible').first().click();
    const w = await page.evaluate(() => {
      const box = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) throw new Error(`missing ${sel}`);
        // 92ch in the element's own font, in px.
        const s = document.createElement("span");
        s.style.cssText = "position:absolute;visibility:hidden;width:92ch";
        el.append(s);
        const ch = s.getBoundingClientRect().width;
        s.remove();
        return { w: el.getBoundingClientRect().width, max: parseFloat(getComputedStyle(el).maxWidth), ch };
      };
      return {
        article: box("#articleWrap > .wiki-article"),
        title: box(".wiki-article-head > h1"),
        line: box(".wiki-status-line"),
        about: box("#wikiAboutPage"),
      };
    });
    console.log(`head width: ${JSON.stringify(w)}`);
    // The column is wider than 92ch, or nothing below is tested.
    expect(w.article.w).toBeGreaterThan(w.article.ch + 1);
    for (const k of ["title", "line", "about"] as const) {
      expect(w[k].max, k).toBeCloseTo(w[k].ch, 0);
      expect(w[k].w, k).toBeLessThanOrEqual(w[k].ch + 0.5);
    }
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
    test(`theme tokens in ${scheme}: «On this page» and the status line`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await open(page);
      await more(page).click();
      const got = await page.evaluate(() => {
        const cs = (sel: string) => getComputedStyle(document.querySelector(sel)!);
        return {
          head: cs("#wikiMorePop .wiki-pm-head").color,
          chip: cs("#wikiMorePop .wiki-pm-chip").color,
          chipBorder: cs("#wikiMorePop .wiki-pm-chip").borderTopColor,
          help: cs("#wikiMorePop .wiki-pm-help").color,
          state: cs(".wiki-sl-state").color,
          dot: cs(".wiki-status-line .wiki-sl-dot").backgroundColor,
        };
      });
      expect(got.head).toBe(await token(page, "--text-muted"));
      expect(got.chip).toBe(await token(page, "--text-primary"));
      expect(got.chipBorder).toBe(await token(page, "--border-secondary"));
      expect(got.help).toBe(await token(page, "--text-muted"));
      expect(got.state).toBe(await token(page, "--text-primary"));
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
      // The lane control's title as the reader gives it.
      await open(page, { lens });
      const readerTitle = await page.locator(".wiki-status-line .wiki-sl-waiting").getAttribute("title");
      expect(readerTitle).toBeTruthy();
      await page.unrouteAll();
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
      // The lane control jumps in the reader only: here it is disabled, with the reader's title.
      const lane = page.locator(".wiki-status-line .wiki-sl-waiting");
      await expect(lane).toBeDisabled();
      await expect(lane).toHaveAttribute("title", readerTitle!);
      expect(errors).toEqual([]);
    });
  }
});

// ── Page header PR 2 (mimir plans/muninn-wiki-page-header-more D4–D7, D9, D10) ──
test.describe("Wiki reader: «On this page», the status line's age, the title leaf", () => {
  const chips = (page: Page) => pop(page).locator(".wiki-pm-chip");
  const moreLeft = (page: Page) => more(page).evaluate((b) => Math.round(b.getBoundingClientRect().left));

  for (const lens of ["overview", "all"] as const) {
    test(`«On this page» in ${lens}: a chip per mark the page holds, its legend line as title, More pinned`, async ({ page }) => {
      await open(page, { rel: MARKS_REL, lens });
      const left = await moreLeft(page);
      await page.keyboard.press("m");
      await expect(chips(page)).toHaveText(["Blokkert i 81 dager", "2 beslutninger", "1 spørring", "☑ 1 sjekkliste", "▸ 2 foldinger"]);
      await expect(pop(page).locator('[data-mark="folds"]')).toHaveAttribute("title", /Deler som åpnes og lukkes/);
      await expect(pop(page).locator(".wiki-pm-status")).toHaveAttribute("title", /Planens status/);
      expect(await moreLeft(page)).toBe(left);
    });
  }

  test("a chip reveals its target: the folds open around it", async ({ page }) => {
    await open(page, { rel: MARKS_REL, lens: "all" });
    const first = page.locator(".wiki-article details.fold").first();
    await first.evaluate((d) => ((d as HTMLDetailsElement).open = false));
    await more(page).click();
    await pop(page).locator('[data-mark="folds"]').click();
    await expect(first).toHaveAttribute("open", "");
    await expect(first).toBeInViewport();
  });

  test("the row's last control opens the ? sheet, and closing it returns there", async ({ page }) => {
    await open(page, { rel: MARKS_REL });
    await more(page).click();
    const help = pop(page).locator(".wiki-pm-help");
    await help.click();
    await expect(page.locator("#wikiKeySheet")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#wikiKeySheet")).toHaveCount(0);
    await expect(help).toBeFocused();
  });

  test("a page holding no mark and no status: no chip", async ({ page }) => {
    await open(page, { rel: CREATED_REL });
    await more(page).click();
    await expect(chips(page)).toHaveCount(0);
    await expect(pop(page).locator(".wiki-pm-help")).toBeVisible();
  });

  test("the ✋ chip equals the status line's «✋ N», in the viewer's view and «Se som rolle»", async ({ page }) => {
    await open(page, { rel: LANES_REL, lens: "all" });
    const ctl = page.locator(".wiki-status-line .wiki-sl-waiting");
    // The chip reads as the status line's own control (fix round 1 batch 2).
    const youChip = pop(page).locator('[data-mark="you"]');
    await more(page).click();
    await expect(ctl).toHaveText("✋ 2 venter på deg");
    await expect(youChip).toHaveText("✋ 2 venter på deg");
    await about(page).locator(".wiki-role-view select").selectOption("fag");
    await expect(ctl).toHaveText("✋ 3 venter på deg");
    await expect(youChip).toHaveText("✋ 3 venter på deg");
  });

  test("the status line: «Blokkert i 81 dager · on ROS approval», «Om siden» right after it (D6, D9)", async ({ page }) => {
    await open(page, { rel: MARKS_REL });
    const line = page.locator(".wiki-status-line");
    await expect(line.locator(".wiki-sl-state")).toHaveAttribute("title", new RegExp(`^${BLOCKED_SINCE} — BLOCKED`));
    await expect(line.locator(".wiki-sl-age")).toHaveText("i 81 dager");
    await expect(line.locator(".wiki-sl-reason")).toHaveText("· on ROS approval");
    // Not floated to the far right: «Om siden» follows the line's last item.
    const gap = await line.evaluate((l) => {
      const btn = l.querySelector(".wiki-about-btn")!;
      const prev = btn.previousElementSibling!;
      const last = [prev, ...prev.querySelectorAll("*")].filter((e) => e.getClientRects().length).pop() ?? prev;
      return btn.getBoundingClientRect().left - Math.max(...[...l.children].filter((c) => c !== btn && c.getClientRects().length).map((c) => c.getBoundingClientRect().right), last.getBoundingClientRect().right);
    });
    expect(gap).toBeLessThan(30);
  });

  test("a lifted late status-date line hides the age, never the reason (D6)", async ({ page }) => {
    await page.route(
      (u) => u.pathname === "/api/wiki/claim-check",
      (route) => route.fulfill({ status: 200, json: { verdict: "late", statusDate: BLOCKED_SINCE, newest: { pr: "RuneLind/muninn#802", repo: "RuneLind/muninn", n: 802, mergedDay: localDay(new Date()) } } }),
    );
    await open(page, { rel: MARKS_REL });
    const line = page.locator(".wiki-status-line");
    await expect(line.locator('.wiki-sl-flags [data-status-date="late"]')).toBeVisible();
    await expect(line.locator(".wiki-sl-age")).toBeHidden();
    await expect(line.locator(".wiki-sl-reason")).toBeVisible();
  });

  // D7, in both lenses since the header follow-up, and the leaf is then the way back to the top.
  for (const lens of ["overview", "all"] as const) {
    test(`${lens}: the trail ends at the folder; the title joins it once the H1 scrolls out and takes the pane back to the top; More does not move (D7)`, async ({ page }) => {
      await open(page, { rel: MARKS_REL, lens, width: 1100, height: 500 });
      const leaf = page.locator("#wikiBreadcrumb .wiki-bc-cur");
      const wrapTop = () => page.evaluate(() => document.getElementById("articleWrap")!.scrollTop);
      await expect(page.locator("#wikiBreadcrumb .wiki-bc-folder")).toBeVisible();
      await expect(leaf).toBeHidden();
      const left = await moreLeft(page);
      await page.evaluate(() => {
        const w = document.getElementById("articleWrap")!;
        w.scrollTop = w.scrollHeight;
      });
      await expect(leaf).toBeVisible();
      await expect(leaf).toHaveText("Merker i parken");
      await expect(leaf).toHaveAttribute("title", "Tilbake til toppen");
      expect(await moreLeft(page)).toBe(left);
      await leaf.click();
      await expect.poll(wrapTop).toBe(0);
      await expect(leaf).toBeHidden();
      // By keyboard too.
      await page.evaluate(() => {
        const w = document.getElementById("articleWrap")!;
        w.scrollTop = w.scrollHeight;
      });
      await expect(leaf).toBeVisible();
      await leaf.focus();
      await page.keyboard.press("Enter");
      await expect.poll(wrapTop).toBe(0);
      // A lens change re-renders nothing: still hidden at the top.
      await page.keyboard.press("v");
      await expect(leaf).toBeHidden();
    });
  }

  test("All's chips row drops the type badge its folder says, the status chip and a tag equal to the type (D10)", async ({ page }) => {
    await open(page, { rel: MARKS_REL, lens: "all" });
    const row = page.locator(".wiki-meta-row");
    await expect(row.locator(".wiki-badge")).toHaveCount(0);
    await expect(row.locator(".wiki-status")).toHaveCount(0);
    await expect(row.locator(".wiki-tag")).toHaveText(["park"]);
    // The stale pill stays: it is the STALE tab's entry point.
    await expect(row.locator("#wikiStalePill")).toHaveCount(1);
    // A wiki whose folders give no type keeps the badge (there, with no typeMap, `plan` is no known type: `note`).
    await open(page, { wiki: WIKI_EN, rel: MARKS_REL, lens: "all" });
    await expect(page.locator(".wiki-meta-row .wiki-badge")).toHaveText(["note"]);
  });
});

test.describe("Wiki reader: «On this page» on an explainer (PR 941 fix round 1 batch 1)", () => {
  test("«Mer» on an explainer: the ? link opens the sheet", async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 950 });
    await stubStale(page, "none");
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent("plans/forklaring.html")}`);
    await expect(page.locator(".wiki-explainer-frame")).toBeVisible();
    await more(page).click();
    await pop(page).locator(".wiki-pm-help").click();
    await expect(page.locator("#wikiKeySheet")).toBeVisible();
  });
});

test.describe("Wiki reader: the status line at phone width (PR 941 fix round 1 batch 4)", () => {
  test("a long blocked reason wraps as text after the word: the age starts on the word's line, the dot centred on it", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await stubStale(page, "none");
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(LONG_REASON_REL)}&lens=overview`);
    await expect(page.locator(".wiki-status-line .wiki-sl-reason")).toBeVisible();
    const g = await page.locator(".wiki-status-line .wiki-sl-state").evaluate((st) => {
      const word = Array.from(st.childNodes).find((n) => n.nodeType === 3 && n.textContent!.trim())!;
      const r = document.createRange();
      r.selectNodeContents(word);
      const w = r.getBoundingClientRect();
      const age = st.querySelector(".wiki-sl-age")!.getClientRects()[0]!;
      const dot = st.querySelector(".wiki-sl-dot")!.getBoundingClientRect();
      return { wordTop: w.top, wordMid: (w.top + w.bottom) / 2, ageTop: age.top, dotMid: (dot.top + dot.bottom) / 2, lines: st.getClientRects().length, h: st.getBoundingClientRect().height };
    });
    expect(Math.abs(g.ageTop - g.wordTop), JSON.stringify(g)).toBeLessThan(2);
    expect(Math.abs(g.dotMid - g.wordMid), JSON.stringify(g)).toBeLessThan(2);
  });
});


test.describe("Wiki reader: an empty «On this page» (PR 941 fix round 1 batch 5)", () => {
  test("a page holding no mark and no status: no «On this page» head, only the ? link", async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 950 });
    await stubStale(page, "none");
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(CREATED_REL)}&lens=all`);
    await expect(page.locator(".wiki-article")).toBeVisible();
    await page.locator("#wikiMoreBtn").click();
    await expect(page.locator("#wikiMorePop .wiki-pm-help")).toBeVisible();
    await expect(page.locator("#wikiMorePop .wiki-pm-head")).toBeHidden();
  });
});

test.describe("Wiki reader: page header PR 941 fix round 2", () => {
  const routeLate = (page: Page) =>
    page.route(
      (u) => u.pathname === "/api/wiki/claim-check",
      (route) => route.fulfill({ status: 200, json: { verdict: "late", statusDate: BLOCKED_SINCE, newest: { pr: "RuneLind/muninn#802", repo: "RuneLind/muninn", n: 802, mergedDay: localDay(new Date()) } } }),
    );
  const reasonGap = (page: Page) =>
    page.locator(".wiki-status-line .wiki-sl-state").evaluate((st) => {
      const word = Array.from(st.childNodes).find((n) => n.nodeType === 3 && n.textContent!.trim())!;
      const r = document.createRange();
      r.selectNodeContents(word);
      const reason = st.querySelector(".wiki-sl-reason")!.getClientRects()[0]!;
      return { gap: reason.left - r.getBoundingClientRect().right, top: reason.top - r.getBoundingClientRect().top };
    });

  test("with the age hidden under a late line, the reason sits 6 px after the word", async ({ page }) => {
    await routeLate(page);
    await open(page, { rel: MARKS_REL });
    await expect(page.locator(".wiki-status-line .wiki-sl-age")).toBeHidden();
    const g = await reasonGap(page);
    expect(Math.abs(g.gap - 6), JSON.stringify(g)).toBeLessThan(1.5);
  });

  test("with the age shown, the reason sits 6 px after it (class check, round 3)", async ({ page }) => {
    await open(page, { rel: MARKS_REL });
    const gap = await page.locator(".wiki-status-line .wiki-sl-state").evaluate((st) => {
      const age = st.querySelector(".wiki-sl-age")!.getBoundingClientRect();
      return st.querySelector(".wiki-sl-reason")!.getClientRects()[0]!.left - age.right;
    });
    expect(Math.abs(gap - 6), String(gap)).toBeLessThan(1.5);
  });

  test("at 390 px a long reason's first line starts on the word's line", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await stubStale(page, "none");
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(LONG_REASON_REL)}&lens=overview`);
    await expect(page.locator(".wiki-status-line .wiki-sl-reason")).toBeVisible();
    const g = await reasonGap(page);
    expect(Math.abs(g.top), JSON.stringify(g)).toBeLessThan(2);
  });

  test("the «On this page» head shows when the row holds chips, the status chip alone included", async ({ page }) => {
    for (const rel of [MARKS_REL, LONG_REASON_REL]) {
      await open(page, { rel });
      await page.locator("#wikiMoreBtn").click();
      await expect(page.locator("#wikiMorePop .wiki-pm-head"), rel).toBeVisible();
      await page.unrouteAll();
    }
  });

  test("the ? sheet lists each mark's line on a line of its own", async ({ page }) => {
    await open(page, { rel: MARKS_REL });
    await page.keyboard.press("?");
    const tops = await page.locator("#wikiKeySheet .wiki-legend-marks li").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    expect(tops.length).toBe(9);
    expect(new Set(tops).size).toBe(9);
  });
});
