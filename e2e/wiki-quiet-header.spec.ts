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
import { contrastOf, token } from "./contrast.ts";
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
  "Mer ▾m", // «Mer» with its key cap, pinned right of row 1
  "💬 Discuss", // Discuss, row 2 (no bar date: the status line has `updated`, and no session wrote it)
  "Pågår", // the state word (plan_status: in-flight)
  "oppdatert 14.03", // `updated`, this year, so no year printed
  "✋ 2 venter på deg", // the lane control: the viewer's utvikler lane, two steps
  "Om siden ▾", // «Om siden», closed
];

// The bar's children in order (D2, plans/muninn-wiki-page-header-more): row 1 is
// the trail, the switch and «Mer»; the break; row 2 is Overview's one date where
// the page has one, the tools and Discuss; then the legend row and the `?`
// sheet's template. The one date's place is pinned where it is drawn.
const BAR_ORDER = ["wiki-bc-trail", "wiki-lens-switch", "wiki-bc-more", "wiki-bc-break", "wiki-bc-tools", "wiki-bc-discuss", "wiki-bc-pop", "TEMPLATE"];
const barOrder = (page: Page) =>
  page.locator("#wikiBreadcrumb").evaluate((bc) =>
    Array.from(bc.children)
      .map((c) => (c.tagName === "TEMPLATE" ? "TEMPLATE" : c.className.split(" ")[0]!))
      .filter((c, i, all) => c !== "wiki-bc-date-one" || all[i - 1] === "wiki-bc-break"),
  );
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

  // A dialog or panel opened from a tool hands focus back to its opener, which
  // is displayed while «Mer» is open.
  const surfaces = [
    { name: "📤 Share", tool: "#wikiShareBtn", open: "#wikiShare", wiki: WIKI },
    { name: "⌘ Ask Claude Code", tool: "#wikiDiscussHandoffPageBtn", open: "#wikiDiscussHandoffPanel", wiki: WIKI },
    { name: "⇪ Felles", tool: "#wikiFellesBtn", open: "dialog[open]", wiki: WIKI_EN },
  ];
  for (const s of surfaces) {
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

  // PR 930 fix round 2 batch 2, finding 3: the declared gap as it is today
  // (`closePanel` gives focus back to an opener that is hidden). When the gap
  // is fixed, this test and the notes' «Declared gap» change together.
  for (const path of ["v from Copy, Escape", "«Mer» closed by click, × clicked", "«Mer» closed by click, × by Enter", "«Mer» closed by click, Escape"] as const) {
  }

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
      }
    }
  }

  // Fix round 1 batch 7 (finding 1): «Mer» sits before the tools it reveals,
  // so pressing it moves nothing a second click could land on.
  const moreBox = (page: Page) => page.evaluate(() => {
    const r = document.getElementById("wikiMoreBtn")!.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const sameBox = (a: { x: number; y: number; w: number; h: number }, b: typeof a, what: string) => {
    for (const k of ["x", "y", "w", "h"] as const) expect(Math.abs(a[k] - b[k]), `${what}: ${k} ${a[k]} → ${b[k]}`).toBeLessThanOrEqual(0.5);
  };
  /** Row 1 and row 2 (D2): how far «Mer»'s right edge sits from the bar's
   *  content edge, and whether 💬 Discuss starts below «Mer». */
  const rows = (page: Page) => page.evaluate(() => {
    const bar = document.getElementById("wikiBreadcrumb")!;
    const edge = bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight);
    const more = document.getElementById("wikiMoreBtn")!.getBoundingClientRect();
    const discuss = document.getElementById("wikiDiscussBtn")!.getBoundingClientRect();
    return { moreGap: Math.abs(edge - more.right), discussBelow: discuss.top >= more.bottom - 1 };
  });
  for (const width of [390, 768, 1100, 1500]) {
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
  }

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
  }

  /** Hold a mouse press on the flagged pill in the status line. */
  async function pressPill(page: Page): Promise<void> {
    const box = (await page.locator(".wiki-status-line #wikiStalePill .wiki-stale-pill").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
  }
  const staleTab = (page: Page) => page.locator('.wiki-conn-tab[data-conntab="stale"]');

  for (const lens of ["overview", "all"] as const) {
  }

  for (const width of [390, 768, 1100, 1500]) {
    for (const lens of ["overview", "all"] as const) {
    }
  }

  for (const scheme of ["light", "dark"] as const) {
  }

  /** Run the standalone export against this spec's server; resolves to its exit code. */
  const runExport = (out: string, lens: "overview" | "all") =>
    new Promise<number>((resolve) => {
      const p = spawn("bun", ["scripts/wiki-export-html.ts", WIKI, REL, out, "--base", BASE, "--lens", lens], { cwd: REPO_ROOT, stdio: "ignore", detached: true });
      p.on("exit", (code) => resolve(code ?? 1));
    });

  for (const lens of ["overview", "all"] as const) {
  }
});
