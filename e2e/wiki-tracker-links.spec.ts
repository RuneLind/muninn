/**
 * /wiki reader — tracker links, end to end (plan "Tracker links in the wiki
 * reader", PR 1: inference, rail pills and the widened Jira facet).
 *
 * Two temp wikis in ONE muninn, the pages invented and the keys synthetic
 * (project `DEMO`, host `example.invalid`) because muninn is a public repo:
 *
 *   - `e2e-trackers` declares a `trackers` block, so its pages learn their keys
 *     from title, file name, tags, links, "created" sentences and `issue:`;
 *   - `e2e-notrackers` declares none and carries one stamped `jira:` page, the
 *     control for the hard rule that a wiki without a tracker keeps today's
 *     stamped-only facet and strip, and shows no pills.
 *
 * The fixture mirrors the plan's anchor page: one page that CREATED three keys
 * (its created-marker line has the anchor's 2/70/138 shape and a dotted URL),
 * carries two tag keys and one body mention, and has `sessions:`; plus a page
 * with inferred keys and no provenance lines, a scalar `jira:` page, an `.html`
 * page, plans (one whose key is only in its file name, one whose key is only
 * under `issue:`), and a page whose title carries `ORA-01407` and a non-project
 * key. No session or PR is shared between two pages. Fix round 1 adds a
 * link-only page (demoted: no pill, no chip), a long-titled page for the pill
 * geometry, and two FOLDS that hold a keyed page — a series and a markdown page
 * with its same-stem `.html` twin — so the facet's "chip count = rows =
 * #wikiCount" is driven through a closed fold. Fix round 2 adds a key-less
 * twin as the control for a fold-chip row's line structure, a title that fits
 * two lines only without its pill, and a key on a second, long project that is
 * wider than its title cell at the 260px rail. PR 3 extends this file with
 * Connections and Link.
 *
 * No model calls and no writes. `KNOWLEDGE_API_URL` points at a port nothing
 * binds, so the strip's huginn lookup degrades instead of reaching a real
 * corpus.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { SETTLED_CREATED_LINE, settleWikiMtimes } from "./settled-wiki.ts";
import { contrastOf, paintedContrast } from "./contrast.ts";
import { WIKI_REFETCH_MIN_INTERVAL_MS } from "../src/dashboard/views/components/wiki-refresh.ts";
import {
  RAIL_ISSUE_PILLS_COL,
  RAIL_TITLE_MIN,
  RAIL_WIDTH_KEY,
} from "../src/dashboard/views/components/wiki-rail-width.ts";

const PORT = e2ePort("wiki-tracker-links");
const BASE = `http://127.0.0.1:${PORT}`;
const WIKI = "e2e-trackers";
const WIKI_PLAIN = "e2e-notrackers";
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const READER_CONFIG = JSON.stringify({
  trackers: [
    {
      id: "jira",
      projects: ["DEMO", "DEMOPROSJEKT"],
      hosts: ["example.invalid"],
      frontmatterKeys: ["issue", "tickets"],
      planTitle: "plan(er|en)?(?!\\p{L})",
      planTitleExclude: "testplan|review av",
      createdMarkers: ["opprettet", "created"],
      statusMap: { Ferdig: "done", "Akseptanse test": "review" },
    },
  ],
});

const url = (k: string) => `https://example.invalid/browse/${k}`;

function md(fm: string[], body: string): string {
  return ["---", ...fm, SETTLED_CREATED_LINE, "---", "", body, ""].join("\n");
}

/** The anchor-shaped page: created 101–103, tags 120/121, mentions 122. */
const ANCHOR = "archive/2026-01-10-rotaarsak.mdx";
const ANCHOR_LINE =
  "Status: ferdig 2026-01-05 · grunnlag: kjørt 22.09 (**12 rader**) · Jira opprettet: " +
  `[DEMO-101](${url("DEMO-101")}) (A1 grunnfeil), ` +
  `[DEMO-102](${url("DEMO-102")}) (A2 følgefeil), ` +
  `[DEMO-103](${url("DEMO-103")}) (B) · neste steg: A2.`;

const INFERRED = "notes/inferred-only.md";
const SCALAR = "notes/scalar.md";
const STAMPED = "notes/stamped.md";
const EXPLAINER = "explainers/forklaring.html";
const STEM_PLAN = "plans/2026-01-11-demo-160-plan.md";
const ISSUE_PLAN = "plans/utrulling.md";
const PLAN_A = "plans/arbeidsplan.md";
const PLAN_B = "plans/kjoreplan.md";
const ORA = "notes/ora.md";
const PLAIN = "notes/plain.md";
/** A link is the only thing tying it to DEMO-190: demoted, like a mention. */
const LINKED = "notes/linked-only.md";
/** A title long enough to clamp at every rail width, carrying two keys. */
const LONG = "notes/long.md";
const LONG_TITLE =
  "DEMO-133 og DEMO-134 — en svært lang tittel som fortsetter over mange linjer i sidelisten, " +
  "slik at den blir klemt til to linjer ved enhver bredde på skinnen";
/** A series: only its first member carries a key, and the fold starts closed. */
const SER_A = "work/serie-a.md";
const SER_B = "work/serie-b.md";
/** A markdown page and its same-stem `.html` twin (an attachment child, folded
 *  under the page), both carrying DEMO-210. */
const TWIN_MD = "notes/tvilling.md";
const TWIN_HTML = "notes/tvilling.html";
/** The control for the twin: the same fold chip and title length, no key. */
const MIRROR_MD = "notes/speil.md";
const MIRROR_HTML = "notes/speil.html";
/** A long project key beside a fold chip: the mark must be no wider than a
 *  short key's. */
const LONG_KEY = "notes/langnokkel.md";
const LONG_KEY_HTML = "notes/langnokkel.html";
/** A title near the two-line edge at the 260px rail: the mark sits beside it. */
const TWO_LINE = "notes/to-linjer.md";
const TWO_LINE_TITLE = "DEMO-162 notater fra kjøringen i går";

const PAGES: Record<string, string> = {
  [ANCHOR]: md(
    [
      "title: Hvorfor mangler radene metadata?",
      "tags: [demo-api, demo-120, demo-121]",
      "sessions: [claude-code:00000000-0000-4000-8000-000000000001]",
    ],
    `# Hvorfor mangler radene metadata?\n\n${ANCHOR_LINE}\n\nSe også DEMO-122 for bakgrunn.`,
  ),
  [INFERRED]: md(["title: DEMO-130 og DEMO-131 — notater"], "# Notater\n\nIngen proveniens her."),
  [SCALAR]: md(["title: Skalar", "jira: DEMO-140 (kilde), ny sak under epic DEMO-141 (oppfølging)"], "# Skalar"),
  [STAMPED]: md(["title: Stemplet", "jira: [DEMO-180]"], "# Stemplet"),
  [STEM_PLAN]: md(["title: Utrulling av ny kø", "type: plan"], "# Plan\n\nIngen nøkkel i teksten."),
  [ISSUE_PLAN]: md(["title: Utrullingsplan", "type: plan", "issue: DEMO-170"], "# Utrullingsplan"),
  // A status pill and a ⚑ beside the pills: the row whose title and pill column
  // are squeezed hardest at a narrow rail.
  [PLAN_A]: md(["title: DEMO-101 — arbeidsplan", "type: plan", "plan_status: in-flight", "followups: open"], "# Arbeidsplan"),
  [PLAN_B]: md(["title: Kjøreplan for utrulling", "type: plan", "tags: [demo-121]"], "# Kjøreplan"),
  [ORA]: md(["title: Fallgruve (ORA-01407) på SAK-4711", "tags: [demo-api]"], "# Fallgruve"),
  [PLAIN]: md(["title: Vanlig side"], "# Vanlig side\n\nIngen saker."),
  [LINKED]: md(["title: Lenket side"], `# Lenket side\n\nEpic: [DEMO-190](${url("DEMO-190")}).`),
  [LONG]: md([`title: ${LONG_TITLE}`], "# Lang"),
  [SER_A]: md(["title: Serie A", "series: demo-serie", "series_label: Demo-serien", "tags: [demo-200]"], "# A"),
  [SER_B]: md(["title: Serie B", "series: demo-serie"], "# B"),
  [TWIN_MD]: md(["title: Tvilling", "tags: [demo-210]"], "# Tvilling"),
  [TWIN_HTML]: "<!doctype html><html><head><title>DEMO-210 tvilling</title></head><body></body></html>",
  [MIRROR_MD]: md(["title: Speilside"], "# Speilside"),
  [MIRROR_HTML]: "<!doctype html><html><head><title>Speil</title></head><body></body></html>",
  [TWO_LINE]: md([`title: ${TWO_LINE_TITLE}`], "# To linjer"),
  [LONG_KEY]: md(["title: Langnøkkel", "tags: [demoprosjekt-123456]"], "# Langnøkkel"),
  [LONG_KEY_HTML]: "<!doctype html><html><head><title>Lang</title></head><body></body></html>",
  [EXPLAINER]:
    "<!doctype html><html><head><title>DEMO-150 forklart</title></head>" +
    `<body><a href="${url("DEMO-199")}">DEMO-199</a></body></html>`,
};

/** Every non-mention key and the pages carrying it — the facet's ground truth. */
const KEY_PAGES: Record<string, string[]> = {
  "DEMO-101": [ANCHOR, PLAN_A],
  "DEMO-102": [ANCHOR],
  "DEMO-103": [ANCHOR],
  "DEMO-120": [ANCHOR],
  "DEMO-121": [ANCHOR, PLAN_B],
  "DEMO-130": [INFERRED],
  "DEMO-131": [INFERRED],
  "DEMO-133": [LONG],
  "DEMO-134": [LONG],
  "DEMO-140": [SCALAR],
  "DEMO-141": [SCALAR],
  "DEMO-150": [EXPLAINER],
  "DEMO-160": [STEM_PLAN],
  "DEMO-162": [TWO_LINE],
  "DEMOPROSJEKT-123456": [LONG_KEY],
  "DEMO-170": [ISSUE_PLAN],
  "DEMO-180": [STAMPED],
  "DEMO-200": [SER_A],
  "DEMO-210": [TWIN_MD, TWIN_HTML],
};
const KEY_COUNT = Object.keys(KEY_PAGES).length;

/** The control wiki: one stamped page, and an inferred-shaped page that must
 *  stay key-less there. */
const PLAIN_PAGES: Record<string, string> = {
  [STAMPED]: PAGES[STAMPED]!,
  [INFERRED]: PAGES[INFERRED]!,
};

let server: ChildProcess | undefined;
const roots: string[] = [];

async function writeWiki(pages: Record<string, string>, config?: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-trackers-"));
  roots.push(root);
  for (const [rel, body] of Object.entries(pages)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), body, "utf8");
  }
  if (config) await writeFile(path.join(root, ".wiki-reader.json"), config, "utf8");
  await settleWikiMtimes(root);
  return root;
}

test.beforeAll(async () => {
  const root = await writeWiki(PAGES, READER_CONFIG);
  const rootPlain = await writeWiki(PLAIN_PAGES);
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      KNOWLEDGE_API_URL: "http://127.0.0.1:9",
      WIKI_EXTRA: `${WIKI}=${root},${WIKI_PLAIN}=${rootPlain}`,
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
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

async function openReader(page: Page, query: string): Promise<void> {
  const listing = page.waitForResponse((r) => r.url().includes("/api/wiki/pages"), { timeout: 15_000 });
  await page.goto(`${BASE}/wiki?${query}`);
  await listing;
  await expect(page.locator(".wiki-list-item").first()).toBeVisible();
}

const row = (page: Page, rel: string) => page.locator(`.wiki-list-item[data-relpath="${rel}"]`);
const pills = (page: Page, rel: string) => row(page, rel).locator(".wiki-issue-pill[data-issue-key]");

async function listedRelPaths(page: Page): Promise<string[]> {
  return (await page.locator(".wiki-list-item").evaluateAll((els) => els.map((e) => e.getAttribute("data-relpath") ?? ""))).sort();
}

/** `#wikiCount` reads `shown / total`; the shown half. */
async function shownCount(page: Page): Promise<number> {
  return Number((await page.locator("#wikiCount").textContent())!.split("/")[0]!.trim());
}

/**
 * For every row carrying an issue mark, a mark whose box is NOT wholly inside the row
 * and inside every clipping ancestor — `toBeVisible()` passes on an element a
 * line clamp has hidden, so the geometry is the only honest test.
 */
async function clippedPillRows(page: Page): Promise<string[]> {
  return page.locator(".wiki-list-item").evaluateAll((rows, [maxCol, minText]) => {
    const bad: string[] = [];
    for (const row of rows) {
      const pills = Array.from(row.querySelectorAll(".wiki-issue-pill")) as HTMLElement[];
      for (const pill of pills) {
        const r = pill.getBoundingClientRect();
        let ok = r.width > 0 && r.height > 0;
        for (let a = pill.parentElement; a && ok; a = a.parentElement) {
          const cs = getComputedStyle(a);
          if (a !== row && cs.overflow === "visible" && cs.overflowY === "visible") continue;
          const b = a.getBoundingClientRect();
          if (r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5 || r.left < b.left - 0.5 || r.right > b.right + 0.5) ok = false;
          if (a === row) break;
        }
        // Beside the title text or under it, never over it.
        const text = row.querySelector(".wiki-list-title-text");
        if (ok && text) {
          const t = text.getBoundingClientRect();
          if (r.left < t.right - 0.5 && r.top < t.bottom - 0.5) ok = false;
        }
        if (!ok) bad.push(`${row.getAttribute("data-relpath")} ${pill.getAttribute("data-issue-keys")}`);
      }
      // The column: at most its max-width, inside the title cell, and never
      // narrower than its mark; a mark never narrower than its content.
      const col = row.querySelector(".wiki-issue-pills");
      if (col) {
        const c = col.getBoundingClientRect();
        const cell = row.querySelector(".wiki-list-title")!.getBoundingClientRect();
        if (c.left < cell.left - 0.5 || c.right > cell.right + 0.5) bad.push(`${row.getAttribute("data-relpath")} column outside the title cell`);
        for (const pill of pills) {
          if (pill.scrollWidth > pill.clientWidth + 1) bad.push(`${row.getAttribute("data-relpath")} ${pill.getAttribute("data-issue-keys")} squeezed`);
        }
        // The mark's OWN box against the budget: the column is a plain block, so
        // a mark wider than the budget overflows it rather than being clamped.
        for (const pill of pills) {
          const w = pill.getBoundingClientRect().width;
          if (w > maxCol + 0.5) bad.push(`${row.getAttribute("data-relpath")} ${pill.getAttribute("data-issue-keys")} mark ${w}px`);
        }
        for (const pill of pills) {
          const r = pill.getBoundingClientRect();
          if (r.left < c.left - 0.5 || r.right > c.right + 0.5) bad.push(`${row.getAttribute("data-relpath")} ${pill.getAttribute("data-issue-keys")} outside its column`);
        }
        // Beside the mark, the text keeps its floor.
        const text = row.querySelector(".wiki-list-title-text");
        if (text) {
          const t = text.getBoundingClientRect();
          if (c.top < t.bottom - 0.5 && t.width < minText - 0.5) bad.push(`${row.getAttribute("data-relpath")} text ${t.width}px beside the pills`);
        }
      }
      // The title + pill column fit the box the row gave them — an overflow
      // lands on the status pill beside it, which no clip test can see.
      const mid = row.querySelector(".wiki-list-mid") as HTMLElement | null;
      if (pills.length && mid && mid.scrollWidth > mid.clientWidth + 1) {
        bad.push(`${row.getAttribute("data-relpath")} overflows its title box by ${mid.scrollWidth - mid.clientWidth}px`);
      }
    }
    return bad;
  }, [RAIL_ISSUE_PILLS_COL, RAIL_TITLE_MIN] as const);
}

/**
 * Whether a row's type icon, title cell and ★+date share one line box — the row's
 * line STRUCTURE, which a mark must not change.
 */
async function oneLine(page: Page, rel: string): Promise<boolean> {
  return row(page, rel).evaluate((el) => {
    const box = (sel: string) => el.querySelector(sel)!.getBoundingClientRect();
    const dot = box(".wiki-type-icon");
    const title = box(".wiki-list-title");
    const end = box(".wiki-list-end");
    return dot.top < title.top + 16 && Math.abs(end.top - title.top) < 6;
  });
}

test.describe("Wiki reader: tracker links", () => {
  test("the index carries every relation; the listing drops mentions (API)", async () => {
    const res = await fetch(`${BASE}/api/wiki/page?wiki=${WIKI}&relPath=${encodeURIComponent(ANCHOR)}`);
    const body = (await res.json()) as { meta: { issues: { key: string; relations: string[] }[] } };
    const byKey = Object.fromEntries(body.meta.issues.map((r) => [r.key, r.relations]));
    for (const k of ["DEMO-101", "DEMO-102", "DEMO-103"]) expect(byKey[k]![0]).toBe("created");
    expect(byKey["DEMO-120"]).toEqual(["tag"]);
    expect(byKey["DEMO-121"]).toEqual(["tag"]);
    expect(byKey["DEMO-122"]).toEqual(["mention"]);

    const listing = (await (await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`)).json()) as {
      pages: { relPath: string; issues?: { key: string; relations: string[] }[] }[];
      jira: Record<string, number>;
    };
    const anchor = listing.pages.find((p) => p.relPath === ANCHOR)!;
    expect(anchor.issues!.map((r) => r.key)).not.toContain("DEMO-122");
    expect(anchor.issues!.every((r) => !r.relations.includes("mention"))).toBe(true);
    // The facet map is exactly the ground truth — no mention, no link-only key, no ORA.
    expect(listing.jira).toEqual(Object.fromEntries(Object.entries(KEY_PAGES).map(([k, v]) => [k, v.length])));
    for (const p of [ORA, PLAIN, LINKED]) expect(listing.pages.find((x) => x.relPath === p)!.issues).toBeUndefined();

    // A link-only key is demoted: in the page's full issues, nowhere else.
    const linked = (await (
      await fetch(`${BASE}/api/wiki/page?wiki=${WIKI}&relPath=${encodeURIComponent(LINKED)}`)
    ).json()) as { meta: { issues: { key: string; relations: string[] }[] } };
    expect(linked.meta.issues).toEqual([{ tracker: "jira", key: "DEMO-190", relations: ["link", "mention"] }]);
  });

  test("1: a mark on every keyed row, outline when inferred, none on a key-less row, child count unchanged", async ({ page }) => {
    await openReader(page, `wiki=${WIKI}`);
    // Folded rows (the series and the twin) are checked by the facet case,
    // which opens them.
    const folded = new Set([SER_A, TWIN_HTML]);
    for (const rel of new Set(Object.values(KEY_PAGES).flat())) {
      if (folded.has(rel)) continue;
      await expect(row(page, rel).locator(".wiki-issue-pill").first()).toBeVisible();
    }
    for (const rel of [ORA, PLAIN, LINKED]) await expect(row(page, rel).locator(".wiki-issue-pill")).toHaveCount(0);

    await expect(pills(page, STAMPED)).toHaveClass("wiki-issue-pill");
    // One mark per row, whatever the key count; the count is painted beside the glyph.
    await expect(pills(page, SCALAR)).toHaveCount(1);
    await expect(pills(page, SCALAR)).not.toHaveClass(/inferred/);
    await expect(pills(page, SCALAR)).toHaveText("2");
    // Stamped paints a FILLED ticket, inferred an outline one; no box around
    // either (a dashed box around an outline glyph blurred into a smudge at 1x).
    const paint = (rel: string) =>
      pills(page, rel).evaluate((el) => ({
        fill: getComputedStyle(el.querySelector(".wiki-issue-glyph path")!).fill,
        border: getComputedStyle(el).borderTopStyle,
      }));
    expect((await paint(STAMPED)).fill).not.toBe("none");
    expect((await paint(INFERRED)).fill).toBe("none");
    expect((await paint(STAMPED)).border).toBe("none");
    expect((await paint(INFERRED)).border).toBe("none");

    // The anchor carries five non-mention keys: one mark counting 5, strongest first.
    await expect(pills(page, ANCHOR)).toHaveCount(1);
    await expect(pills(page, ANCHOR)).toHaveAttribute("data-issue-rel", "created");
    await expect(pills(page, ANCHOR)).toHaveText("5");
    expect((await pills(page, ANCHOR).getAttribute("data-issue-keys"))!.split(" ")).toHaveLength(5);

    // The pills live INSIDE the title element: the row grows no child.
    const counts = await page.evaluate(
      ([a, b]) =>
        [a, b].map((rel) => document.querySelector(`.wiki-list-item[data-relpath="${rel}"]`)!.children.length),
      [ANCHOR, PLAIN],
    );
    expect(counts[0]).toBe(counts[1]);
    await expect(row(page, ANCHOR).locator(".wiki-list-title .wiki-issue-pills")).toHaveCount(1);
  });

  // The mark is a glyph, not a key: it sits BESIDE the title on its first line,
  // at the narrowest rail too. (The old key pill wrapped under the title there;
  // the mark trades that extra line for 15px of title width — 11px plus the
  // gap.) A long key does not widen it, and a count stays inside the budget.
  for (const width of [260, 300]) {
  }

  for (const scheme of ["light", "dark"] as const) {
  }
});
