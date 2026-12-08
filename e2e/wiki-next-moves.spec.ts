/**
 * `<NextMoves>` end to end: the compact «Oppfølging» block in the /wiki reader
 * (reader lenses PR 3; chat keeps the grid), the header pills
 * that count it and jump to it, the lane ages computed in the browser, and the
 * two surfaces that derive "waiting on you" from the same block — the /plans
 * board's toggle and the /wiki ✋ chip and row flag.
 *
 * What only a real page can answer: that each lane is one closed line that
 * opens to its body and nothing overflows at phone width, that a pill opens a
 * closed fold and the lane and scrolls to it, that "not sent · N d" is computed from the viewer's clock (pinned here,
 * with the timezone), that the toggle brings a SHIPPED plan onto a board whose
 * default scope hides that column, and that every muted line reads at 4.5:1 in
 * both themes.
 *
 * The settled-questions lane (plan muninn-wiki-settled-questions-lane, PR 1):
 * decided and closed `<Question>` cards move into a closed «Avklart»/"Settled"
 * lane, one row per card that opens to the card, and a waiting-lane item that
 * only names its card is not printed. A real page answers that the rows open
 * and hide the card's own head, that `#nm-q-<id>` and the pointer line open
 * both `<details>`, that no header pill counts the lane, and that its text
 * reads at 4.5:1.
 *
 * No model calls, no DB rows. The temp wiki is registered as `mimir` because
 * that is the name the /plans board reads; `CLAUDE_USAGE_URL` points at a
 * reserved dead port so the board renders no money.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { paintedContrast } from "./contrast.ts";
import { SETTLED_CREATED_LINE, settleWikiMtimes } from "./settled-wiki.ts";
import { MOVES_AGE_CLASS, MOVES_PILL_CLASS } from "../src/dashboard/views/components/wiki-report-blocks.ts";

const PORT = e2ePort("wiki-next-moves");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "mimir";
// 2026-10-01 10:00 in Oslo: the waiting lane (since 09-30) is 1 day old, the
// draft lane (since 09-29) 2 days.
const NOW = new Date("2026-10-01T10:00:00+02:00");
const TZ = "Europe/Oslo";

const LANES = [
  "<NextMoves>",
  "",
  '<Lane kind="you" who="Du">',
  "",
  "1. **Send Slack-utkastet fra runde 4.** Blokkerer Å3 og Å4.",
  "   - a nested note, not a step",
  "2. **Opprett oppgave 3 i Jira.**",
  "",
  "</Lane>",
  "",
  '<Lane kind="waiting" who="Venter på fag" since="2026-09-30">',
  "",
  "- Å1 — henlegge de fire årsavregningene? (sendt 30.09)",
  "",
  "</Lane>",
  "",
  '<Lane kind="draft" who="Utkast, ikke sendt" since="2026-09-29">',
  "",
  "- Å3 — MEL-368918 skal ikke årsavregnes?",
  "- Å4 — 826477",
  "",
  "</Lane>",
  "",
  '<Lane kind="blocked" who="Blokkert">',
  "",
  "- Person 1404 — venter på: oppgave 3 i prod.",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
];

const NESTED = [
  "<NextMoves>",
  "",
  '<Lane kind="you">',
  "",
  "- **Outer step.**",
  "",
  "<NextMoves>",
  "",
  '<Lane kind="you">',
  "",
  "- Inner one.",
  "- Inner two.",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
];

const plan = (title: string, status: string, body: string[]) =>
  ["---", `title: ${title}`, `plan_status: ${status}`, SETTLED_CREATED_LINE, "---", "", `# ${title}`, "", ...body, ""].join(
    "\n",
  );

const FILLER = Array.from({ length: 40 }, (_, i) => `Filler paragraph ${i + 1}.\n`);

const FILES: Record<string, string> = {
  // In flight, lanes at the top of the page.
  "plans/report.mdx": plan("Report page", "in-flight", ["Konklusjon først.", "", ...LANES, "", ...FILLER]),
  // Shipped, and still waiting on the reader: the board's default scope hides it.
  "plans/shipped-waits.mdx": plan("Shipped but waiting", "shipped", [
    "<NextMoves>",
    "",
    '<Lane kind="you">',
    "",
    "- **Run the backfill on a quiet day.** Then check /summaries.",
    "",
    "</Lane>",
    "",
    "</NextMoves>",
  ]),
  // Lanes inside a CLOSED fold, below filler: the pill must open it and scroll.
  "plans/folded.mdx": plan("Folded page", "in-flight", [...FILLER, '<Fold title="Status">', "", ...LANES, "", "</Fold>"]),
  // Nobody waiting.
  "plans/idle.mdx": plan("Idle plan", "in-flight", ["Nothing to do."]),
  // A lane quoted in a code fence is documentation, not a block.
  "plans/quoted.mdx": plan("Quoted grammar", "proposed", ["```mdx", ...LANES, "```"]),
  // Settled: lanes two components deep (Fold > Historic) render but count nowhere.
  "plans/settled.mdx": plan("Settled page", "in-flight", ['<Fold title="Old">', "", '<Historic since="x">', "", ...LANES, "", "</Historic>", "", "</Fold>"]),
  // Task markers: [x] is done, [ ] counts; a Callout inside a lane under a Fold
  // renders; the house DD.MM.YYYY date is aged like an ISO one.
  "plans/tasks.mdx": plan("Task lane", "in-flight", [
    '<Fold title="Status" open="true">',
    "",
    "<NextMoves>",
    "",
    '<Lane kind="you" who="Du">',
    "",
    "- [x] Sendte utkastet.",
    "- [ ] **Opprett oppgaven.**",
    "",
    '<Callout tone="warn" title="Merk">',
    "Fristen er fredag.",
    "</Callout>",
    "",
    "</Lane>",
    "",
    '<Lane kind="waiting" who="Venter på fag" since="28.09.2026">',
    "",
    "- Svar på Å1",
    "",
    "</Lane>",
    "",
    '<Lane kind="draft" since="2026-09-29">',
    "",
    "- [x] Å2 — sendt",
    "- [ ] Å3 — utkast",
    "",
    "</Lane>",
    "",
    "</NextMoves>",
    "",
    "</Fold>",
  ]),
  // An empty-state line is not a step: the you lane counts 0.
  "plans/prose.mdx": plan("Prose lane", "in-flight", [
    "<NextMoves>",
    "",
    '<Lane kind="you" who="Du">',
    "",
    "Ingenting å gjøre nå.",
    "",
    "</Lane>",
    "",
    "</NextMoves>",
  ]),
  // A NextMoves nested inside a lane is not a block: the reader's pill, the
  // index and the board count the outer lane alone (1), in and out of a Fold.
  "plans/nested.mdx": plan("Nested block", "in-flight", NESTED),
  "plans/nested-fold.mdx": plan("Nested block in a fold", "in-flight", ['<Fold title="Status" open="true">', "", ...NESTED, "", "</Fold>"]),
  // A lane inside a resolved Callout renders but counts nowhere.
  "plans/resolved.mdx": plan("Resolved page", "in-flight", ['<Callout resolved="2026-09-01" title="Done">', "", ...LANES, "", "</Callout>"]),
  // Abandoned with a you step: like superseded, history on the board.
  "plans/abandoned-waits.mdx": plan("Abandoned but waiting", "abandoned", [
    "<NextMoves>",
    "",
    '<Lane kind="you">',
    "",
    "- **Dead step.**",
    "",
    "</Lane>",
    "",
    "</NextMoves>",
  ]),
  // Superseded with a you step: history on the board, still a page on /wiki.
  "plans/superseded-waits.mdx": plan("Superseded but waiting", "superseded", [
    "<NextMoves>",
    "",
    '<Lane kind="you">',
    "",
    "- **Old step.**",
    "",
    "</Lane>",
    "",
    "</NextMoves>",
  ]),
};

// The settled-questions lane. No `you` lane on these pages, so the ✋ counts
// the tests above assert are unchanged.
const qcard = (id: string, body: string) => [`<Question id="${id}" to="fag">`, "", body, "", "</Question>", ""];
const QLOG = [
  "<DecisionLog>",
  "",
  "- **D7** — The letter goes out as option A, with the old wording.",
  "- **D8** — The decision waits for the yearly run.",
  "- **S1** — Closed 2026-09-30 (D7).",
  "- **S2** — Closed 2026-09-30 (D99).",
  "- **S3** — Closed 2026-09-30 (D8).",
  "- **S4** — open.",
  "",
  "</DecisionLog>",
];
FILES["plans/settled-q.mdx"] = plan("Settled questions", "in-flight", [
  "<NextMoves>",
  "",
  '<Lane kind="waiting" who="Waiting on fag" since="2026-09-30">',
  "",
  "- **S4**",
  "",
  "</Lane>",
  "",
  '<Lane kind="blocked" who="Blocked">',
  "",
  "- Person 1404 waits on task 3.",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
  ...qcard("S1", "**Should the letter go out as A or B?** Fag answered on the 30th, with a long reason that runs on."),
  ...qcard("S2", "Does this also cover old cases? More context here."),
  ...qcard("S4", "Is a first decision needed?"),
  "**What.** The prose starts here.",
  "",
  ...FILLER,
  '<Fold title="The conversation with fag">',
  "",
  ...qcard("S3", "**Do we wait for the yearly run?**"),
  "</Fold>",
  "",
  ...QLOG,
]);
// Settled cards and no block: the page gets a block for them, before the first card.
FILES["plans/settled-noblock.mdx"] = plan("Settled, no block", "in-flight", [
  ...qcard("S1", "**Should the letter go out as A or B?**"),
  ...qcard("S2", "Does this also cover old cases?"),
  ...QLOG,
]);
// A settled card with no prose to lead with: its row has no title (fix round 2).
FILES["plans/settled-noprose.mdx"] = plan("Settled, no prose", "in-flight", [
  "<NextMoves>",
  "",
  '<Lane kind="waiting" who="Waiting on fag">',
  "",
  "- Call fag.",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
  '<Question id="S1" to="fag">',
  "",
  "```text",
  "only code here",
  "```",
  "",
  "</Question>",
  "",
  ...QLOG,
]);
// A block inside a Historic takes no settled card (acceptance 8).
FILES["plans/settled-historic.mdx"] = plan("Settled, historic block", "in-flight", [
  '<Historic since="v1">',
  "",
  "<NextMoves>",
  "",
  '<Lane kind="waiting" who="Waiting on fag">',
  "",
  "- Old question.",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
  "</Historic>",
  "",
  ...qcard("S1", "**Should the letter go out as A or B?**"),
  ...QLOG,
]);

let server: ChildProcess | undefined;
let root = "";

async function open(page: Page, rel: string): Promise<void> {
  await page.clock.setFixedTime(NOW);
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(rel)}`);
  await expect(page.locator(".wiki-article")).toBeVisible();
}

test.use({ timezoneId: TZ });

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-next-moves-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
  for (const [rel, text] of Object.entries(FILES)) await writeFile(path.join(root, rel), text, "utf8");
  await settleWikiMtimes(root);

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${root}`,
      CLAUDE_USAGE_URL: `http://127.0.0.1:${e2ePort("wiki-next-moves/dead-ledger")}`,
    },
    stdio: "ignore",
  });
  const deadline = Date.now() + 40_000;
  for (;;) {
    try {
      const [a, b] = await Promise.all([fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`), fetch(`${BASE}/api/plans/board`)]);
      if (a.ok && b.ok) break;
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

test.describe("NextMoves in the reader", () => {
  test("the reader's compact block: a title, a count line, one closed line per lane; no overflow at 390", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, "plans/report.mdx");
    const block = page.locator(".wiki-article .next-moves.nm-compact");
    await expect(block.locator(".nm-title")).toHaveText("Follow-up");
    // No role on these lanes: each phrase is the lane's own label (D16).
    await expect(block.locator(".nm-sum")).toHaveText(
      "Du: 2 tasks · Venter på fag: 1 task · Utkast, ikke sendt: 2 drafts · 1 blocked",
    );
    const lanes = block.locator(".nm-lanes > .nm-lane");
    await expect(lanes).toHaveCount(4);
    await expect(lanes.nth(0)).toHaveAttribute("data-kind", "you");
    await expect(lanes.nth(0).locator(".nm-who")).toHaveText("Du");
    await expect(lanes.nth(0).locator(".nm-count")).toHaveText("2 tasks");
    await expect(lanes.nth(0).locator(".nm-peek")).toHaveText("Send Slack-utkastet fra runde 4.");
    await expect(lanes.nth(3)).toHaveAttribute("data-kind", "blocked");
    // Closed: one line each. A click opens the body; a nested item renders
    // inside its step and is not counted.
    for (const i of [0, 1, 2, 3]) expect(await lanes.nth(i).evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
    const head = (await lanes.nth(0).locator(":scope > .nm-head").boundingBox())!;
    expect(head.height).toBeLessThan(40);
    await lanes.nth(0).locator(":scope > .nm-head").click();
    await expect(lanes.nth(0).locator(".nm-body > ol > li")).toHaveCount(2);
    await expect(lanes.nth(0).locator(".nm-body > ol > li ul li")).toHaveText("a nested note, not a step");

    await page.setViewportSize({ width: 390, height: 844 });
    // At 390 px the reader's rail and pane leave the article no width at all
    // (pre-existing; see wiki-tracker-graph.spec.ts). Focus mode is how a phone
    // reads a page, so the block is measured there.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("f");
    await expect.poll(async () => (await page.locator(".wiki-article").boundingBox())!.width).toBeGreaterThan(250);
    const fits = await block.evaluate((el) => {
      const art = el.closest(".wiki-article")!.getBoundingClientRect();
      const heads = Array.from(el.querySelectorAll(".nm-head")).map((l) => l.getBoundingClientRect());
      return el.scrollWidth <= el.clientWidth + 1 && heads.every((r) => r.right <= art.right + 1);
    });
    expect(fits).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });

  // D10 (mimir plans/muninn-wiki-effort-line-and-page-chain): an open lane's
  // head does not repeat its first item; question chips and progress stay.
  test("an open lane hides its text peek and keeps its question chips", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, "plans/settled-q.mdx");
    const lanes = page.locator(".wiki-article .next-moves.nm-compact .nm-lanes > .nm-lane");
    const blocked = lanes.and(page.locator('[data-kind="blocked"]'));
    const waiting = lanes.and(page.locator('[data-kind="waiting"]'));
    const textPeek = blocked.locator(":scope > .nm-head > .nm-peek:not(.nm-peek-q)");
    const chips = waiting.locator(":scope > .nm-head > .nm-peek.nm-peek-q");
    await expect(textPeek).toHaveText("Person 1404 waits on task 3.");
    await expect(textPeek).toBeVisible();
    await expect(chips).toBeVisible();
    await blocked.locator(":scope > .nm-head").click();
    await expect(blocked).toHaveJSProperty("open", true);
    await expect(textPeek).toBeHidden();
    await waiting.locator(":scope > .nm-head").click();
    await expect(waiting).toHaveJSProperty("open", true);
    await expect(chips).toBeVisible();
    await expect(chips.locator(".nm-qid")).toHaveText(["S4"]);
    // Closed again, the text peek is back.
    await blocked.locator(":scope > .nm-head").click();
    await expect(textPeek).toBeVisible();
  });
});
