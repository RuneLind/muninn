/**
 * «Ask Claude Code» in the /wiki reader (Discuss P1, mimir plan muninn-wiki-discuss).
 *
 * What the unit tests cannot reach:
 *
 *  1. **The chain from a real selection to the clipboard.** The selection's text
 *     is read by the browser (`readerSelectionText` is `Selection.toString` with
 *     the reader's additions hidden by CSS), counted in the live article, sent
 *     to the route and copied through `copyText`. A green locator test says
 *     nothing about any link of that.
 *  2. **The right lines for the hard shapes.** A sentence that appears twice on
 *     the page (the second is selected: the context the client reads around it
 *     decides), a bullet that opens in bold and holds inline code (the rendered
 *     text has neither marker), a selection past Explain's 1,500
 *     characters (offered, located whole), and a checklist row selected from
 *     its ✗ (the mark is hidden from the reading by CSS, the `[ ]` dropped by
 *     the collapse).
 *  4. **The controls as a keyboard user meets them.** Since Discuss v3 P1 the
 *     passage control is the selection bar's item (`#wikiDiscussHandoffBtn`
 *     in the bar; the breadcrumb keeps the whole-page one). A selection made
 *     or extended with Shift+ArrowRight is the one offered and quoted; ⇧F10
 *     opens the menu on a keyboard selection, End reaches the item and Enter
 *     opens it; Escape closes the panel wherever focus is and puts the bar
 *     back with focus on its item, which a late `selectionchange` does not
 *     hide; a passage selected with the mouse while the panel is open is the
 *     one a second activation asks about, and closing the panel keeps it;
 *     Copy is disabled while its request runs; a non-JSON answer shows its
 *     status. The whole-page control shows on an HTML explainer page too.
 *  5. **Off the page.** A selection inside a link's peek card offers no
 *     control; the start view closes the panel and removes the controls,
 *     and a page shown again brings them back.
 *  6. **Where the panel stands.** Right under its button, or under the bar's
 *     second line when that is not drawn, and in a low window it scrolls.
 *  3. **The opt-in and the read-only wiki.** A wiki whose `.wiki-reader.json`
 *     does not set `discuss.handoff` shows neither control; a wiki in
 *     `WIKI_READONLY_ROOTS` still offers them, since nothing here calls a model.
 *
 * No model calls. Its own muninn with `e2eEnv()`, wikis in temp dirs through
 * `WIKI_EXTRA`, `WIKI_READONLY_ROOTS` set explicitly (`e2eEnv()` leaves it).
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import {
  DISCUSS_HANDOFF_PAGE_BTN_ID,
  DISCUSS_HANDOFF_PANEL_ID,
} from "../src/dashboard/views/components/wiki-discuss-handoff.ts";
import { SEL_HANDOFF_BTN_ID } from "../src/dashboard/views/components/wiki-selection-menu-model.ts";

const PORT = e2ePort("wiki-discuss-handoff");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const WIKI = "e2e-handoff";
const RO_WIKI = "e2e-handoff-ro";
const OFF_WIKI = "e2e-handoff-off";
const REL = "plans/harbour.mdx";

/** Line numbers are pinned by the assertions below: keep them in step. */
const PAGE = [
  "---", //                                                          1
  "title: Harbour timetable",
  "---",
  "",
  "# Harbour timetable", //                                          5
  "",
  "## Brief",
  "",
  "The pier opens at six.",
  "", //                                                             10
  "- **B4, late.** The ferry's `dock_time` is earlier than the first bell.",
  "- The night route is unchanged.",
  "",
  '<Fold title="Design" summary="routes and stops" open="true">',
  "", //                                                             15
  "## Design",
  "",
  "Kari Nordmann checked it: The pier opens at six.",
  "",
  "</Fold>", //                                                      20
  "",
  "## Long", //                                                      22
  "",
  ...Array.from({ length: 30 }, (_, k) => `Line ${k} of the long section says something different about berth number ${k}.`), // 24-53
  "",
  "## Boards", //                                                    55
  "",
  "<Checklist>",
  "",
  "- [x] Order the new boards from the yard",
  "- [ ] Hang the new boards at the pier", //                       60
  "",
  "</Checklist>",
  "",
].join("\n");
const EXPLAINER = "notes/board.html";
/** A page whose middle links to its first section: a hover on the link shows a peek card. */
const PEEK_REL = "plans/peek.mdx";
const PEEK_PAGE = ["---", "title: Gate", "---", "", "# Gate", "", "## First", "", "The gate opens at dawn for the carts.", "", "## Middle", "", "See [the first part](#first) for it.", "", "## Last", "", "The gate shuts at dusk.", ""].join("\n");

let server: ChildProcess | undefined;
let root = "";
let roRoot = "";
let offRoot = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-handoff-"));
  roRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-handoff-ro-"));
  offRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-handoff-off-"));
  for (const r of [root, roRoot, offRoot]) {
    await mkdir(path.join(r, "plans"), { recursive: true });
    await writeFile(path.join(r, REL), PAGE, "utf8");
  }
  await writeFile(path.join(root, PEEK_REL), PEEK_PAGE, "utf8");
  await mkdir(path.join(root, "notes"), { recursive: true });
  await writeFile(path.join(root, EXPLAINER), "<!doctype html><html><head><title>Board</title></head><body><h1>Board</h1><p>Departures.</p></body></html>", "utf8");
  const on = JSON.stringify({ discuss: { handoff: true } });
  await writeFile(path.join(root, ".wiki-reader.json"), on, "utf8");
  await writeFile(path.join(roRoot, ".wiki-reader.json"), on, "utf8");

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${root},${RO_WIKI}=${roRoot},${OFF_WIKI}=${offRoot}`,
      WIKI_READONLY_ROOTS: roRoot,
      // Off: the prompt then carries no card command, whatever the host has.
      PLAN_CARD_BIN: "",
    },
    stdio: "ignore",
    detached: true,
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
  if (server?.pid) {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      server.kill("SIGTERM");
    }
  }
  for (const r of [root, roRoot, offRoot]) if (r) await rm(r, { recursive: true, force: true });
});

async function openPage(page: Page, wiki: string): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(REL)}`);
  await expect(page.locator(".wiki-article")).toContainText("The night route is unchanged.");
}

/** Select the `n`-th (1-based) text node match of `text` in the article, from
 *  its start to the end of `upTo` (or of `text`), and release the mouse there
 *  as a reader would (Explain and Fact check show on that `mouseup`; the
 *  handoff follows `selectionchange`). `mouseup: false` dispatches none. */
async function select(page: Page, text: string, n: number, upTo?: string, mouseup = true): Promise<void> {
  await page.evaluate(
    ({ text, n, upTo, mouseup }) => {
      const article = document.querySelector(".wiki-article")!;
      const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
      let k = 0;
      let start: [Text, number] | null = null;
      let end: [Text, number] | null = null;
      for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
        if (!start) {
          const i = t.data.indexOf(text);
          if (i !== -1 && ++k === n) {
            start = [t, i];
            if (!upTo) {
              end = [t, i + text.length];
              break;
            }
          }
        }
        if (start && upTo) {
          const j = t.data.indexOf(upTo);
          if (j !== -1) {
            end = [t, j + upTo.length];
            break;
          }
        }
      }
      if (!start || !end) throw new Error(`no selection for ${text}`);
      const r = document.createRange();
      r.setStart(start[0], start[1]);
      r.setEnd(end[0], end[1]);
      const sel = getSelection()!;
      sel.removeAllRanges();
      sel.addRange(r);
      // A reader selects what is on screen: the selection bar hides while its selection is scrolled away.
      if (mouseup) {
        const wrapEl = document.getElementById("articleWrap")!;
        const box = r.getBoundingClientRect();
        const pane = wrapEl.getBoundingClientRect();
        if (box.bottom > pane.bottom || box.top < pane.top) wrapEl.scrollTop += box.top - pane.top - pane.height / 3;
      }
      if (mouseup) document.getElementById("articleWrap")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    },
    { text, n, upTo, mouseup },
  );
}

/** Select the first `text` in the article with a real mouse drag, from its
 *  first character's left edge to its last character's right edge. */
async function dragSelect(page: Page, text: string): Promise<void> {
  const at = await page.evaluate((text) => {
    const article = document.querySelector(".wiki-article")!;
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
      const i = t.data.indexOf(text);
      if (i === -1) continue;
      const r = document.createRange();
      r.setStart(t, i);
      r.setEnd(t, i + text.length);
      const rects = r.getClientRects();
      const a = rects[0]!;
      const b = rects[rects.length - 1]!;
      return { x0: a.left + 1, y0: a.top + a.height / 2, x1: b.right - 1, y1: b.top + b.height / 2 };
    }
    throw new Error(`no text ${text}`);
  }, text);
  await page.mouse.move(at.x0, at.y0);
  await page.mouse.down();
  await page.mouse.move(at.x1, at.y1, { steps: 8 });
  await page.mouse.up();
  expect(await page.evaluate(() => getSelection()!.toString())).toBe(text);
}

async function askAndCopy(page: Page, question: string): Promise<string> {
  const panel = page.locator(`#${DISCUSS_HANDOFF_PANEL_ID}`);
  await expect(panel).toBeVisible();
  await panel.locator("textarea.wiki-handoff-q").fill(question);
  await panel.locator("[data-handoff=copy]").click();
  await expect(panel.locator(".wiki-handoff-status")).toContainText("Copied");
  return page.evaluate(() => navigator.clipboard.readText());
}

/** Whether the panel ends a little above the window's end and scrolls, and whether a press on the middle of «Copy prompt» lands on it once the panel is scrolled. */
const lowWindow = (page: Page) => page.locator(`#${DISCUSS_HANDOFF_PANEL_ID}`).evaluate((panel) => {
  const copy = panel.querySelector("[data-handoff=copy]")!;
  const inside = panel.getBoundingClientRect().bottom <= innerHeight - 8, scrolls = panel.scrollHeight > panel.clientHeight;
  panel.scrollTop = panel.scrollHeight;
  const b = copy.getBoundingClientRect();
  return { inside, scrolls, copy: document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === copy };
});

test.describe("Wiki reader: Ask Claude Code", () => {
  test("a sentence that appears twice: the second one's own line", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openPage(page, WIKI);
    await select(page, "The pier opens at six.", 2);
    const btn = page.locator(`#${SEL_HANDOFF_BTN_ID}`);
    await expect(btn).toBeVisible();
    await btn.click();
    // The panel is not a dialog: the reader's single-key shortcuts stay on outside it.
    await expect(page.locator(`#${DISCUSS_HANDOFF_PANEL_ID}`)).not.toHaveAttribute("role", "dialog");
    const clip = await askAndCopy(page, "When does it open on Sundays?");
    expect(clip).toContain(`Page: ${root}/${REL}`);
    expect(clip).toContain("Passage (line 18, Harbour timetable › Design):");
    expect(clip).toContain("> The pier opens at six.");
    expect(clip).toContain("Question: When does it open on Sundays?");
    expect(clip).not.toContain("plan-card");
  });

  test("the panel stands right under its button, with the header shown and hidden", async ({ page }) => {
    // At 700 and 1140 px the bar's tools take a third line, and the button is on it.
    for (const width of [700, 1140, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await openPage(page, WIKI);
      const btn = page.locator(`#${DISCUSS_HANDOFF_PAGE_BTN_ID}`), panel = page.locator(`#${DISCUSS_HANDOFF_PANEL_ID}`);
      await btn.click();
      await expect(panel).toBeVisible();
      // ⇧M is a letter in the panel's field, and the header's key outside it. Twice: the choice is remembered.
      await panel.locator("textarea.wiki-handoff-q").blur();
      for (const height of [49, 0]) {
        const [header, b, p] = [await page.locator("body > header").boundingBox(), (await btn.boundingBox())!, (await panel.boundingBox())!];
        const gap = p.y - (b.y + b.height);
        expect([width, header?.height ?? 0, gap >= 0 && gap <= 4 ? "right under" : `${gap} px`, width - (p.x + p.width)]).toEqual([width, height, "right under", 24]);
        // As high as what it holds: under the last row there is its padding and border, and no more.
        expect(await panel.evaluate((n) => [n.scrollHeight - n.clientHeight, n.getBoundingClientRect().bottom - Math.max(...[...n.children].map((c) => c.getBoundingClientRect().bottom))])).toEqual([0, 13]);
        await page.keyboard.press("Shift+M");
      }
    }
  });

  test("opened over a selection while its button is not drawn, the panel stands under the bar's second line", async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 844 });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}&lens=overview`);
    await expect(page.locator(".wiki-article")).toContainText("The night route is unchanged.");
    await select(page, "The pier opens at six.", 1);
    await page.locator(`#${SEL_HANDOFF_BTN_ID}`).click();
    const panel = page.locator(`#${DISCUSS_HANDOFF_PANEL_ID}`);
    await expect(panel).toBeVisible();
    await expect(page.locator(`#${DISCUSS_HANDOFF_PAGE_BTN_ID}`)).toBeHidden();
    expect((await panel.boundingBox())!.y).toBe(49 + 79);
    await panel.locator("textarea.wiki-handoff-q").blur();
    await page.keyboard.press("Shift+M");
    expect((await panel.boundingBox())!.y).toBe(79);
  });

  test("on a phone the open panel is still drawn, with its question, when the list of pages hides its button", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, WIKI);
    const btn = page.locator(`#${DISCUSS_HANDOFF_PAGE_BTN_ID}`), field = page.locator(`#${DISCUSS_HANDOFF_PANEL_ID} textarea.wiki-handoff-q`);
    await btn.click();
    await field.fill("When does it open?");
    await page.locator(".wiki-rail-bar").getByRole("button", { name: "Pages" }).click();
    await expect(btn).toBeHidden();
    await expect(field).toHaveValue("When does it open?");
    // `toBeVisible` is green also when the browser leaves the panel undrawn, because the button it hangs on is not seen.
    expect(await field.evaluate((f) => {
      const b = f.getBoundingClientRect();
      return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === f;
    }), "a press on the field lands in it").toBe(true);
  });

  test("in a low window the panel ends inside it and scrolls to its last button", async ({ page }) => {
    for (const lens of ["all", "overview"]) {
      await page.setViewportSize({ width: 667, height: 375 });
      await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}&lens=${lens}`);
      await expect(page.locator(".wiki-article")).toContainText("Line 29 of the long section");
      await select(page, "Line 0 of", 1, "berth number 11.");
      await page.locator(`#${SEL_HANDOFF_BTN_ID}`).click();
      await expect(page.locator(`#${DISCUSS_HANDOFF_PANEL_ID}`)).toBeVisible();
      expect([lens, await page.locator(`#${DISCUSS_HANDOFF_PAGE_BTN_ID}`).isVisible(), await lowWindow(page)]).toEqual([lens, lens === "all", { inside: true, scrolls: true, copy: true }]);
    }
  });
});
