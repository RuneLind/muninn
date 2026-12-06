/**
 * The /wiki page rail: full titles and a draggable, remembered width.
 *
 * What the unit tests cannot reach:
 *  1. **A long title is no longer clipped to one line.** The rule is CSS on a
 *     bundled page; `wiki-rail-width.test.ts` knows nothing about it. The
 *     assertion is the RENDERED height of the title against its line-height —
 *     two lines is the whole feature.
 *  2. **A drag changes the grid column and a reload brings it back.** The
 *     variable is set inline by pointer events and read from localStorage at
 *     boot; every link in that chain is DOM. The width is asserted on the pane's
 *     bounding box, not on the variable — a variable the grid does not read
 *     would still "persist".
 *  3. **Double-click resets to the shipped default and forgets the stored value.**
 *  4. **The two-line row**: line one is icon · title · age, every mark is on the
 *     meta line under the title, and a row with no mark stays one line. Layout
 *     is measured on the rendered rail at 260–312px.
 *
 * No model calls. ENV / SPAWN: as every spec here — `e2eEnv()` keeps this
 * muninn off Telegram/Slack and off the host's instance-profile flags.
 */

import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { SETTLED_CREATED_LINE, settleWikiMtimes } from "./settled-wiki.ts";
import {
  RAIL_WIDTH_DEFAULT,
  RAIL_WIDTH_DEFAULT_NARROW,
  RAIL_WIDTH_MIN,
  RAIL_WIDTH_KEY,
  RAIL_WIDTH_KEY_STEP,
  RAIL_WIDTH_MAX,
  RAIL_TITLE_MIN,
} from "../src/dashboard/views/components/wiki-rail-width.ts";
import { stubBootLine } from "./wiki-work-card-fixture.ts";

// The Your work card asks for its boot line; answered with a fixed payload so no spec runs git here or reaches GitHub.
test.beforeEach(async ({ page }) => {
  await stubBootLine(page);
});

const PORT = e2ePort("wiki-rail-width");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-rail";

/** Long enough to need a second line at every width the clamp allows, and
 *  shaped like the titles that motivated this: the distinguishing part is at the
 *  END. A one-line ellipsis loses exactly the "(B, follow-up)". */
const LONG_TITLE = "MELOSYS-7588/7969 — Nullable trygdesperiode-FK i grunnlag (B, follow-up)";
const LONG_REL = "long-title.md";
const SHORT_REL = "short.md";

/**
 * Rows whose marks stress the two-line row's meta line (status pill · ✋ · ⚑ ·
 * group chip · NEW). Settled (a fixed `created:` and old mtimes) so Activity
 * lifts none of the children out and the chips read their full counts. They
 * began as the edge cases of the old one-line row's width budgets (#557):
 *  - `sup10`: a superseded-only chip, `10 superseded`;
 *  - `big`: three-digit counts, `120 · 100`, beside a pill and a ⚑;
 *  - `three`: `3 attached` beside a pill and a ⚑;
 *  - `bare`: a pill and a ⚑ with no chip.
 */
const SUP10 = "plans/sup10.mdx";
const BIG = "plans/big.mdx";
const THREE = "plans/three.mdx";
const BARE = "plans/bare.mdx";
/** The crowded meta line: an in-flight pill, a ⚑, ✋ 12 and a two-kind chip
 *  (`99 attached · 99 superseded`, 170.6px, its class's widest) on one row — every mark that takes room
 *  beside the chip, at its widest realistic form. */
const CROWDED = "plans/crowded.mdx";
/** The same marks beside a LONG one-kind chip at its widest two-digit label,
 *  `99 superseded` (100.3px of chip). */
const CROWDED_LONG = "plans/crowded-long.mdx";
/** The widest pill (`superseded`), a ⚑ and ✋ 12 beside a SHORT chip at its
 *  widest two-digit label, `99 attached` (85.5px of chip), so a loosened short
 *  breakpoint clips it. */
const CROWDED_SHORT = "plans/crowded-short.mdx";
/** A NEW in-flight plan with a ⚑ and two attachments: its meta line carries a
 *  pill, ⚑, the NEW tag and a chip, with its green age on line one. */
const NEW_FLIGHT = "plans/new-flight.mdx";
const BIG_ATTACHED = 120;
const BIG_SUPERSEDED = 100;
const md = (title: string, extra: string[] = []) =>
  ["---", `title: ${title}`, SETTLED_CREATED_LINE, ...extra, "---", "", `# ${title}`, "", "Body.", ""].join("\n");
const html = (title: string) =>
  `<!doctype html><html><head><title>${title}</title></head><body><p>${title}</p></body></html>`;
const PILL_AND_FLAG = ["plan_status: shipped", "followups: open"];
const EDGE_PAGES: Array<[string, string]> = [
  [SUP10, md("Sup ten parent plan")],
  ...Array.from({ length: 10 }, (_, i): [string, string] => [
    `plans/sup10-old-${i + 1}.md`,
    md(`Sup ten retired ${i + 1}`, ["superseded_by: [[sup10]]"]),
  ]),
  [BIG, md("Big parent plan with a long enough title", PILL_AND_FLAG)],
  ...Array.from({ length: BIG_ATTACHED }, (_, i): [string, string] => [
    `plans/big-prototype-${i + 1}.html`,
    html(`Big mock ${i + 1}`),
  ]),
  ...Array.from({ length: BIG_SUPERSEDED }, (_, i): [string, string] => [
    `plans/big-old-${i + 1}.md`,
    md(`Big retired ${i + 1}`, ["superseded_by: [[big]]"]),
  ]),
  [THREE, md("Three attached plan title", PILL_AND_FLAG)],
  ...Array.from({ length: 3 }, (_, i): [string, string] => [
    `plans/three-prototype-${i + 1}.html`,
    html(`Three mock ${i + 1}`),
  ]),
  [BARE, md("Bare plan with a pill and a flag", PILL_AND_FLAG)],
  [
    CROWDED,
    [
      "---",
      "title: Crowded plan",
      SETTLED_CREATED_LINE,
      "plan_status: in-flight",
      "followups: open",
      "---",
      "",
      "# Crowded plan",
      "",
      "<NextMoves>",
      "",
      '<Lane kind="you" who="Du">',
      "",
      ...Array.from({ length: 12 }, (_, i) => `${i + 1}. **Step ${i + 1}.**`),
      "",
      "</Lane>",
      "",
      "</NextMoves>",
      "",
    ].join("\n"),
  ],
  ...Array.from({ length: 99 }, (_, i): [string, string] => [`plans/crowded-prototype-${i + 1}.html`, html(`Crowded mock ${i + 1}`)]),
  [
    CROWDED_LONG,
    [
      "---",
      "title: Crowded long plan",
      SETTLED_CREATED_LINE,
      "plan_status: in-flight",
      "followups: open",
      "---",
      "",
      "# Crowded long plan",
      "",
      "<NextMoves>",
      "",
      '<Lane kind="you" who="Du">',
      "",
      ...Array.from({ length: 12 }, (_, i) => `${i + 1}. **Step ${i + 1}.**`),
      "",
      "</Lane>",
      "",
      "</NextMoves>",
      "",
    ].join("\n"),
  ],
  ...Array.from({ length: 99 }, (_, i): [string, string] => [
    `plans/crowded-long-old-${i + 1}.md`,
    md(`Crowded long retired ${i + 1}`, ["superseded_by: [[crowded-long]]"]),
  ]),
  [
    CROWDED_SHORT,
    [
      "---",
      "title: Crowded short plan",
      SETTLED_CREATED_LINE,
      "plan_status: superseded",
      "followups: open",
      "---",
      "",
      "# Crowded short plan",
      "",
      "<NextMoves>",
      "",
      '<Lane kind="you" who="Du">',
      "",
      ...Array.from({ length: 12 }, (_, i) => `${i + 1}. **Step ${i + 1}.**`),
      "",
      "</Lane>",
      "",
      "</NextMoves>",
      "",
    ].join("\n"),
  ],
  ...Array.from({ length: 99 }, (_, i): [string, string] => [`plans/crowded-short-prototype-${i + 1}.html`, html(`Crowded short mock ${i + 1}`)]),
  // A name-stem family of twelve superseded plans: with `group families` on, a
  // HEADER row whose one-kind roll-up reads `12 superseded`.
  ...Array.from({ length: 12 }, (_, i): [string, string] => [
    `plans/gone-slate-${i + 1}.md`,
    md(`Gone plan ${i + 1}`, ["plan_status: superseded"]),
  ]),
  // Attachments of the NEW plan, so its meta line carries NEW and a chip.
  ...Array.from({ length: 2 }, (_, i): [string, string] => [`plans/new-flight-prototype-${i + 1}.html`, html(`New flight mock ${i + 1}`)]),
  ...Array.from({ length: 99 }, (_, i): [string, string] => [
    `plans/crowded-old-${i + 1}.md`,
    md(`Crowded retired ${i + 1}`, ["superseded_by: [[crowded]]"]),
  ]),
  // No `created:` line and re-written after the settle (below): NEW in Activity.
  [
    NEW_FLIGHT,
    [
      "---",
      "title: New in-flight plan with a flag",
      "plan_status: in-flight",
      "followups: open",
      "---",
      "",
      "# New",
      "",
    ].join("\n"),
  ],
];
/** Rows on screen with every group closed and families off: the two title pages
 *  + seven parents + the new plan + the twelve `gone-slate-*` plans. */
const CLOSED_ROWS = 2 + 7 + 1 + 12;

let server: ChildProcess | undefined;
let root = "";

/** A second wiki, with a work map (P4): one effort fold row at its widest — a
 *  name far past any rail, the longest state word, ✋ 12 (twelve Needs-you
 *  items) and a four-status roll-up — and a short-named one beside it. Its
 *  pages are new, so Activity holds them. D14: the long fold's ⓘ popover
 *  carries a one-line summary far past the rail with a page link in it; its
 *  body the longest role words and «+1 more» (nine pages, past the cut of
 *  eight), and a derived-from chain three deep, so one row sits at the
 *  tree's indent cap (plan `muninn-wiki-rail-effort-headings`, D4). */
const EF_WIKI = "e2e-rail-efforts-width";
let efRoot = "";
const EF_LONG_NAME = "An effort whose name runs far past the widest rail the reader allows — the plan, its follow-up, the report and the explainer";
const EF_PAGES: Array<[string, string, string]> = [
  ["plans/ef-a.md", "Effort page A", "in-flight"],
  ["plans/ef-b.md", "Effort page B", "shipped"],
  ["plans/ef-c.md", "Effort page C", "proposed"],
  ["plans/ef-d.md", "Effort page D", "superseded"],
  ["plans/ef-short.md", "Short effort page", "in-flight"],
  ["plans/ef-e.md", "Effort page E with a title long enough to wrap inside the fold", "in-flight"],
  ["plans/ef-f.md", "Effort page F", "in-flight"],
  ["plans/ef-g.md", "Effort page G", "proposed"],
  ["plans/ef-h.md", "Effort page H", "shipped"],
  ["plans/ef-i.md", "Effort page I", "in-flight"],
];
const EF_OLD = new Set(["plans/ef-f.md", "plans/ef-g.md", "plans/ef-h.md", "plans/ef-i.md"]);
/** The long effort's pages: every one but the short effort's. */
const EF_LONG_PAGES = EF_PAGES.filter(([id]) => id !== "plans/ef-short.md").map(([id]) => id);
/** A chain a ← b ← c ← e: e, the long title, is derived three levels deep. */
const EF_DERIVED: Record<string, string> = { "plans/ef-b.md": "plans/ef-a.md", "plans/ef-c.md": "plans/ef-b.md", "plans/ef-e.md": "plans/ef-c.md" };
// ~300 chars: long enough that an unclamped summary runs to 8 lines at 260 px (measured).
const EF_ONELINE =
  "Carry ⟦plans/ef-a.md⟧ through review, then fold the follow-up, the report and the explainer into one long-running piece of work that keeps going " +
  "until every open question is settled, every reviewer has signed off, the explainer matches the code and the report records what the campaign measured.";
const EF_ROLES = ["prototype", "explainer", "spin-off", "followup", "reference"];
const efMap = (runAtMs: number) =>
  JSON.stringify({
    version: 1, wiki: EF_WIKI, runAtMs, model: "test-model",
    coverage: { sessionsSinceMs: runAtMs, sessionsAsOfMs: runAtMs, touchWindowDays: 28, activePages: 5, threads: 0, logEntries: 0, digestChars: 1, warnings: [] },
    summary: "", themes: [], loose: [],
    needsYou: Array.from({ length: 12 }, (_, i) => ({ title: `Step ${i + 1}`, kind: "decision", why: "", action: "", pages: [], effort: "long" })),
    efforts: [
      {
        id: "long", name: EF_LONG_NAME, aliases: [], oneLine: EF_ONELINE, state: "proposed",
        pages: EF_LONG_PAGES.map((id, i) => ({ id, role: EF_ROLES[i % EF_ROLES.length]!, ...(EF_DERIVED[id] ? { derivedFrom: EF_DERIVED[id] } : {}) })),
        why: "", confidence: 1, next: "", related: [], daily: [],
      },
      { id: "short", name: "Short", aliases: [], oneLine: "", state: "active", pages: [{ id: "plans/ef-short.md", role: "plan" }], why: "", confidence: 1, next: "", related: [], daily: [] },
    ],
  });

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-rail-"));
  await writeFile(
    path.join(root, LONG_REL),
    ["---", `title: ${LONG_TITLE}`, SETTLED_CREATED_LINE, "---", "", `# ${LONG_TITLE}`, "", "Body.", ""].join("\n"),
    "utf8",
  );
  // `created:` pinned like the fixture's other pages (all but the `.html`
  // attachments and the deliberately new plan): on Linux `utimes` leaves the
  // birthtime at now, so without it these two read as NEW (CI run 38313899886).
  await writeFile(path.join(root, SHORT_REL), ["---", "title: Short", SETTLED_CREATED_LINE, "---", "", "# Short", "", "Body.", ""].join("\n"), "utf8");
  for (const [rel, body] of EDGE_PAGES) {
    await mkdir(path.join(root, path.dirname(rel)), { recursive: true });
    await writeFile(path.join(root, rel), body, "utf8");
  }
  await settleWikiMtimes(root);
  // Re-created AFTER the settle: on macOS `utimes` moves the birthtime back with
  // the mtime, and the oldest creation signal wins.
  const fresh = EDGE_PAGES.find(([rel]) => rel === NEW_FLIGHT)![1];
  await rm(path.join(root, NEW_FLIGHT));
  await writeFile(path.join(root, NEW_FLIGHT), fresh, "utf8");

  efRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-rail-ef-"));
  await mkdir(path.join(efRoot, "plans"), { recursive: true });
  for (const [rel, title, status] of EF_PAGES) {
    const settled = EF_OLD.has(rel) ? [SETTLED_CREATED_LINE] : [];
    await writeFile(path.join(efRoot, rel), ["---", `title: ${title}`, `plan_status: ${status}`, ...settled, "---", "", `# ${title}`, ""].join("\n"), "utf8");
    // The four pages that take the fold past its cut are old, so Activity
    // keeps room for the short effort's page; the fold lists them anyway.
    // `created:` too: on Linux `utimes` leaves the birthtime at now, which
    // reads as a new page (CI run 47498488943).
    if (EF_OLD.has(rel)) {
      const old = new Date(Date.now() - 20 * 24 * 3_600_000);
      await utimes(path.join(efRoot, rel), old, old);
    }
  }
  await writeFile(path.join(efRoot, ".work-map.json"), efMap(Date.now()), "utf8");
  // Norwegian, so the ACTIVITY heading carries the longer Oversikt/Alt (effort-headings D7).
  await writeFile(path.join(efRoot, ".wiki-reader.json"), JSON.stringify({ language: "no" }), "utf8");

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${root},${EF_WIKI}=${efRoot}`,
    },
    stdio: "ignore",
  });

  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`);
      if (res.ok) break;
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
  if (efRoot) await rm(efRoot, { recursive: true, force: true });
});

const RAIL = ".wiki-layout > .wiki-pane:first-child";
const HANDLE = "#wikiRailResizer";

async function open(page: import("@playwright/test").Page): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}`);
  await expect(page.locator(".wiki-list-item")).toHaveCount(CLOSED_ROWS);
}

async function railWidth(page: import("@playwright/test").Page): Promise<number> {
  const box = await page.locator(RAIL).boundingBox();
  if (!box) throw new Error("rail not laid out");
  return Math.round(box.width);
}

test.describe("Wiki rail: full titles + remembered width", () => {

  test("dragging the handle widens the rail, and a reload keeps it", async ({ page }) => {
    await open(page);
    const before = await railWidth(page);
    expect(before).toBe(RAIL_WIDTH_DEFAULT);

    const hb = await page.locator(HANDLE).boundingBox();
    if (!hb) throw new Error("handle not laid out");
    const x0 = hb.x + hb.width / 2;
    const y0 = hb.y + hb.height / 2;
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move(x0 + 60, y0, { steps: 6 });
    await page.mouse.move(x0 + 120, y0, { steps: 6 });
    await page.mouse.up();

    const after = await railWidth(page);
    expect(after).toBeGreaterThanOrEqual(before + 110);
    expect(after).toBeLessThanOrEqual(before + 130);

    // The stored value is what a reload reads — assert it, then assert the reload.
    const stored = await page.evaluate((k) => localStorage.getItem(k), RAIL_WIDTH_KEY);
    expect(Number(stored)).toBe(after);

    await page.reload();
    await expect(page.locator(".wiki-list-item")).toHaveCount(CLOSED_ROWS);
    expect(await railWidth(page)).toBe(after);
  });

  test("losing pointer capture mid-drag ends the drag instead of leaving the page in drag state", async ({
    page,
  }) => {
    await open(page);
    const hb = await page.locator(HANDLE).boundingBox();
    if (!hb) throw new Error("handle not laid out");
    const x0 = hb.x + hb.width / 2;
    const y0 = hb.y + hb.height / 2;
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move(x0 + 80, y0, { steps: 4 });
    await expect(page.locator("body")).toHaveClass(/wiki-rail-dragging/);
    // A right-click's context-menu gesture (measured in review) drops the capture
    // and the handle never sees the pointerup; Playwright's mouse cannot reproduce
    // that gesture, so the browser-fired event is dispatched directly. Before the
    // fix the body kept `user-select: none` + col-resize until a reload, and any
    // later hover over the handle resized the rail with no button held.
    await page.locator(HANDLE).evaluate((el) => {
      el.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1, bubbles: true }));
    });
    await expect(page.locator("body")).not.toHaveClass(/wiki-rail-dragging/);
    const settled = await railWidth(page);
    expect(settled).toBeGreaterThan(RAIL_WIDTH_DEFAULT);
    // Still physically captured by Playwright's mouse, so these moves reach the
    // handle — with no drag in progress they must not resize.
    await page.mouse.move(x0 + 140, y0, { steps: 3 });
    expect(await railWidth(page)).toBe(settled);
    await page.mouse.up();
    // The width the drag reached before losing capture is what gets remembered.
    expect(Number(await page.evaluate((k) => localStorage.getItem(k), RAIL_WIDTH_KEY))).toBe(settled);
  });
});
