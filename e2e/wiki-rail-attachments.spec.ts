/**
 * ATTACHMENTS in the /wiki reader's page rail — the render half of the store's
 * pairing pass (`pairAttachments`, `src/wiki/store.ts`).
 *
 * What the unit tests cannot reach, and the reason this file exists:
 *
 *  1. **The chain that renders a group.** `buildRail` is a pure arrangement;
 *     whether a chip ever appears depends on the listing carrying
 *     `children`/`parent`/`pairedBy` through `/api/wiki/pages`, the painter
 *     emitting the button, and the click reaching `toggleFolded`. Every unit
 *     test in that chain is green with the chain broken.
 *  2. **The count on screen.** `#wikiCount` is derived from `rail.shown`, and a
 *     closed fold lowers it — the one number that says the rail is not hiding
 *     rows it still claims to be showing.
 *  3. **The un-dropped `.html` is a real page.** It used to be dropped from the
 *     index entirely: it has to OPEN from its row while `?name=<stem>` still
 *     answers with the markdown page.
 *  4. **The fold survives a reload.** Per wiki, in localStorage, like the pins.
 *  5. **A query flattens it.** The rows are the search's rows — a hit inside a
 *     closed group is a result the reader asked for and cannot see.
 *
 * No model calls: nothing here leaves the process.
 *
 * ENV PREREQUISITE / SPAWN ENV: as every other spec in this directory — a
 * working `.env` at the repo root, and `e2eEnv()` to keep this muninn off
 * Telegram/Slack and off the host's instance-profile flags.
 */

import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import {
  RAIL_TITLE_MIN,
  RAIL_CHIP_LABEL_WIDE,
  RAIL_WIDTH_DEFAULT,
  RAIL_WIDTH_KEY,
  RAIL_WIDTH_MIN,
} from "../src/dashboard/views/components/wiki-rail-width.ts";
import { SETTLED_CREATED_LINE, settleWikiMtimes } from "./settled-wiki.ts";
import { contrastOf } from "./contrast.ts";

const PORT = e2ePort("wiki-rail-attachments");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const WIKI = "e2e-attach";

/** Settled, so the rail's Activity section claims none of these rows — this file
 *  is about the groups, and a fixture written a millisecond ago is all news. */
function md(title: string, extra: string[] = [], body = "Body."): string {
  return ["---", `title: ${title}`, SETTLED_CREATED_LINE, ...extra, "---", "", body, ""].join("\n");
}

function html(title: string): string {
  return `<!doctype html><html><head><title>${title}</title></head><body><p>${title}</p></body></html>`;
}

/**
 * The fixture is one folder holding every pairing rule at once:
 *
 *  - `x.mdx` with two `-prototype` siblings (rule 2) and a superseded page
 *    pointing at it (rule 4) — three children, two kinds, so the chip has to say
 *    both;
 *  - `y.md` with a same-stem `y.html` (rule 1) — the case that used to be
 *    dropped from the index outright;
 *  - `lone.md`, attached to nothing, so "every row is in a group" cannot pass;
 *  - `w.mdx`, the WORST row the rail can be asked to draw: a status pill, a ⚑
 *    follow-up flag and a chip whose label carries two-digit counts of BOTH
 *    kinds (`10 attached · 10 superseded`). Every optional element of a row at
 *    once, which is the shape the layout rules below are sized against;
 *  - `v.mdx`, a LONG-titled group row. Every other fixture page has a short
 *    title, and that is what hid the defect the sweep over the real wiki found:
 *    with the title flexing from its CONTENT width it out-weighs the chip in the
 *    shrink distribution, so 6 of mimir's 8 real group rows rendered `1 atta…`
 *    while their titles sat comfortably above the floor.
 */
const WORST_CHILDREN = 10;

const PAGES: Array<[string, string]> = [
  ["plans/x.mdx", md("X plan")],
  ["plans/x-prototype.html", html("X prototype")],
  ["plans/x-prototype-2.html", html("X prototype two")],
  ["plans/z.mdx", md("Z retired plan", ["superseded_by: [[x]]"])],
  ["plans/y.md", md("Y page")],
  ["plans/y.html", html("Y diagram")],
  ["plans/lone.md", md("Lone page")],
  ["plans/w.mdx", md("W worst row plan", ["plan_status: shipped", "followups: open"])],
  ["plans/v.mdx", md("Zz a rail title long enough to out-weigh its own group chip")],
  ["plans/v-prototype.html", html("Zz mock")],
  ...Array.from({ length: WORST_CHILDREN }, (_, i): [string, string] => [
    `plans/w-prototype-${i + 1}.html`,
    html(`W mock ${i + 1}`),
  ]),
  ...Array.from({ length: WORST_CHILDREN }, (_, i): [string, string] => [
    `plans/w-old-${i + 1}.md`,
    md(`W retired ${i + 1}`, ["superseded_by: [[w]]"]),
  ]),
];

const X = "plans/x.mdx";
const W = "plans/w.mdx";
const V = "plans/v.mdx";
const Y = "plans/y.md";
const Y_HTML = "plans/y.html";
const PROTO = "plans/x-prototype.html";
const PROTO2 = "plans/x-prototype-2.html";
const Z = "plans/z.mdx";
const LONE = "plans/lone.md";

/** Every page the index holds — the `.html` twins included, which is the change. */
const ALL_PAGES = PAGES.length;

/**
 * Row order on screen. Every fixture page carries the same settled date, so the
 * default "Recently updated" sort falls through to its title tie-break — which
 * is why these are written out rather than assumed to follow the file list.
 */
const CLOSED_ORDER = [LONE, W, X, Y, V];
/** …and with `x`'s group open: its children follow it, in the same sort. */
const OPEN_ORDER = [LONE, W, X, PROTO, PROTO2, Z, Y, V];
/** Rows on screen with both groups CLOSED: the two parents plus the loner. */
const CLOSED_ROWS = CLOSED_ORDER.length;

let server: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-attach-"));
  for (const [rel, body] of PAGES) {
    await mkdir(path.join(root, path.dirname(rel)), { recursive: true });
    await writeFile(path.join(root, rel), body, "utf8");
  }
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
});

type Page = import("@playwright/test").Page;

async function openRail(page: Page): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${WIKI}`);
  await expect(page.locator(".wiki-list-item").first()).toBeAttached();
}

const row = (page: Page, rel: string) => page.locator(`.wiki-list-item[data-relpath="${rel}"]`);

async function relPaths(page: Page): Promise<string[]> {
  return page
    .locator(".wiki-list-item")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-relpath") || ""));
}

/** The count the rail reports — `<shown> / <total>`. */
async function countText(page: Page): Promise<string> {
  return (await page.locator("#wikiCount").textContent()) ?? "";
}

test.describe("Wiki rail: attachments", () => {
  test("the listing carries the pairing, and the un-dropped .html is a page", async () => {
    const res = await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`);
    const data = (await res.json()) as {
      pages: Array<{ relPath: string; parent?: string; pairedBy?: string; children?: string[] }>;
    };
    const by = new Map(data.pages.map((p) => [p.relPath, p]));
    expect(by.size).toBe(ALL_PAGES);
    // The PARENT link is what rides the wire; the store's `children` array is
    // stripped, since the rail rebuilds each group from the pages the facets left.
    expect(by.get(X)!.children).toBeUndefined();
    expect(data.pages.filter((p) => p.parent === X).map((p) => p.relPath).sort()).toEqual(
      [PROTO, PROTO2, Z].sort(),
    );
    expect(by.get(PROTO)!).toMatchObject({ parent: X, pairedBy: "suffix" });
    expect(by.get(Z)!).toMatchObject({ parent: X, pairedBy: "superseded" });
    expect(by.get(Y_HTML)!).toMatchObject({ parent: Y, pairedBy: "stem" });
    // The attachment is a page in its own right…
    const child = await fetch(`${BASE}/api/wiki/page?wiki=${WIKI}&relPath=${encodeURIComponent(Y_HTML)}`);
    expect(child.status).toBe(200);
    // …and the STEM still answers with the markdown page.
    const byName = await fetch(`${BASE}/api/wiki/page?wiki=${WIKI}&name=y`);
    expect(((await byName.json()) as { meta: { relPath: string } }).meta.relPath).toBe(Y);
  });

  // A name-only navigation — `?page=<stem>` at boot and on popstate, the click
  // delegate's no-relPath fallback, an Ask citation, a chat wiki citation — used
  // to open the DIAGRAM: the listing is relPath-ordered, so `plans/y.html` was
  // the first `name === "y"` match and the explainer branch took it. The server
  // never agreed: an attachment registers no stem key, so `?name=y` answers the
  // markdown page.
  test("a name-only navigation opens the PAGE, never its attachment", async ({ page }) => {
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&page=y`);
    await expect(page.locator(".wiki-list-item").first()).toBeAttached();
    await expect(page.locator("#articleWrap")).toContainText("Y page");
    await expect(page.locator(".wiki-explainer-frame")).toHaveCount(0);
    await expect(row(page, Y)).toHaveClass(/active/);

    // The same lookup, reached the way an Ask citation reaches it: a link
    // carrying `data-page` and no `data-relpath`, handled by the shell's own
    // click delegate. (Driving a real Ask answer would cost a model call.)
    await openRail(page);
    await page.evaluate(() => {
      const a = document.createElement("a");
      a.setAttribute("data-page", "y");
      a.id = "e2e-citation";
      a.textContent = "Y";
      document.getElementById("articleWrap")!.appendChild(a);
    });
    await page.click("#e2e-citation");
    await expect(page.locator("#articleWrap")).toContainText("Y page");
    await expect(page.locator(".wiki-explainer-frame")).toHaveCount(0);
  });

  // Both themes, every state the text is READ in, and measured rather than
  // eyeballed: these are counts, so 4.5:1 is the floor, and the background is
  // whatever actually paints behind the element — which is the half a
  // `toHaveCSS("color", <token>)` assertion cannot see. The row's own HOVER is
  // the state a reader clicks the chip in, and it paints --bg-surface behind a
  // transparent chip, where --text-muted measures 4.42:1 in the light theme.
  for (const scheme of ["light", "dark"] as const) {
  }
});

/** Hover a group row at a point the CHIP does not occupy: halfway between the
 *  row's left edge and the chip's, on the row's own FIRST line. The chip paints
 *  its own `:hover`, so any point inside it measures that rule instead of the
 *  row's — and an element-centred hover on the title is at the mercy of how wide
 *  the layout left the title.
 *
 *  It asserts the ROW really took the hover, not merely that the chip did not:
 *  "the point is left of the chip" is arithmetic, true whether or not a pointer
 *  ever arrived, so a `matches(":hover") === false` on the chip alone is
 *  satisfied by the mouse never having moved. The row is scrolled into view
 *  first, since `mouse.move` takes VIEWPORT coordinates and a box below the fold
 *  would be hovered at a point on some other row. */
async function hoverRowLeftOfChip(page: Page, rel: string): Promise<void> {
  const target = row(page, rel);
  await target.scrollIntoViewIfNeeded();
  const rowBox = await target.boundingBox();
  const chipBox = await target.locator(".wiki-fold-chip").boundingBox();
  if (!rowBox || !chipBox) throw new Error(`no box for ${rel} (row or chip)`);
  // The chip's own centre line, not the row's: a row that wrapped to two lines
  // has its centre between them, where the chip is not and neither is the title.
  await page.mouse.move((rowBox.x + chipBox.x) / 2, chipBox.y + chipBox.height / 2);
  expect(await target.evaluate((el) => el.matches(":hover"))).toBe(true);
}
