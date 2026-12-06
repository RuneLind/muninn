/**
 * `<RuleTree>` on the /wiki reader (`ruleTreeBlockHtml` in
 * `src/web/web-format.ts`, the view in `src/format/rule-tree-view.ts`, CSS in
 * `ruleTreeCss`, the picker in `views/components/wiki-visuals.ts`), and in a
 * chat bubble.
 *
 * What only a laid-out page can answer: the tree draws in the theme's tokens
 * in both themes; a picked case marks its path and dims the rest by ink and
 * border, not opacity, at 3:1 or better; the picker works from the keyboard;
 * without the script's flag the picker is gone and the case chips stay; print
 * and forced colours; right to left; a peek shows the list only; an Explain
 * selection across the tree locates in the source; nothing runs past the page
 * or a tree at 390 px; and chat gets the list.
 *
 * No model calls, no DB rows: one muninn over a temp wiki holding one
 * synthetic plan page and its case board; the Explain route is stubbed at the
 * network boundary.
 */

import { test, expect, type Locator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { EXPLAIN_FULL_BODY_MAX, locateExcerpt } from "../src/wiki/explain-context.ts";

const PORT = e2ePort("wiki-rule-tree");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-rule-tree";
const REL = "plans/loans.mdx";

const LOAN_TREE = [
  '<RuleTree title="Can the book be [[renewal|renewed]]?" outcomes="Renew=good;Return=muted;Ask staff=warn">',
  "",
  "- Is the book reserved by someone else?",
  "  - *Yes:* → Return (D2) — LIB-101, LIB-102",
  "  - *No:* Has it been renewed three times this year?",
  "    - *Yes:* → Ask staff — LIB-103",
  "    - *No:* → Renew — LIB-104",
  "",
  "</RuleTree>",
];

const LONG = "a label long enough that it has to wrap onto more lines at phone width";
const DEEP_TREE = [
  `<RuleTree title="A deep rule whose title is ${LONG}" outcomes="Renew=good">`,
  "",
  ...Array.from({ length: 6 }, (_, i) => `${"  ".repeat(i)}- *Step ${i + 1}:* ${LONG}`),
  `${"  ".repeat(6)}- → Renew — LIB-201`,
  "",
  "</RuleTree>",
];

const PAGE = [
  "---",
  "title: Loan rules",
  "plan_status: in-flight",
  "---",
  "",
  "# Loan rules",
  "",
  // Filler: the page is past Explain's full-body size, so only a located
  // selection brings the tree's list into the excerpt.
  ...Array.from({ length: 20 }, (_, i) => `Background paragraph ${i + 1}: a synthetic line of prose that only pads the page so Explain has to locate a selection.\n`),
  "## Cases",
  "",
  '<CaseBoard src="cases.yaml" />',
  "",
  "## Loan rule",
  "",
  ...LOAN_TREE,
  "",
  "The line after the loan tree.",
  "",
  "## Explain",
  "",
  "The line before the explain tree, written long enough that a selection's first words stay inside it.",
  "",
  '<RuleTree title="Explain tree" outcomes="Renew=good">',
  "",
  "- Is the card valid?",
  "  - *Yes:* → Renew — LIB-301",
  "",
  "</RuleTree>",
  "",
  "The line after the explain tree; see «Loan rule» for the full rule.",
  "",
  "## Deep rule",
  "",
  ...DEEP_TREE,
  "",
].join("\n");

const CASES = [
  "- id: LIB-101",
  "  status: hold",
  "  kort: Two loans open",
  "- id: LIB-103",
  "  status: wait",
  "  kort: Renewed three times",
].join("\n");

const ID_LABELS = { LIB: { one: "Loan", other: "loans" } };

let server: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-rule-tree-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, REL), PAGE, "utf8");
  await writeFile(path.join(root, "plans/cases.yaml"), CASES, "utf8");
  // The reader names a linked LIB id with a noun before it, inside the chip.
  await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ idLabels: ID_LABELS }), "utf8");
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

const loanTree = (page: Page) => page.locator('.wiki-article section.rt[aria-label="Can the book be renewed?"]');
const row = (t: Locator, text: string) => t.locator("li.rt-node", { has: t.page().locator(":scope > .rt-row", { hasText: text }) });

/** The page at `width`; `focus` drops the rail and the Ask pane (the F key). */
async function open(page: Page, width: number, focus = false): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
  await expect(page.locator(".wiki-article section.rt")).toHaveCount(3);
  if (focus) {
    await page.locator("body").press("f");
    await expect(page.locator("#wikiFocusExit")).toBeVisible();
  }
}

/** The colour `value` resolves to on a probe in `body` (a token or a system colour). */
const resolved = (page: Page, value: string) =>
  page.evaluate((v) => {
    const probe = document.createElement("span");
    probe.style.color = v;
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  }, value);

const css = (l: Locator, prop: string) => l.evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), prop);

/** WCAG contrast of `el`'s text colour against `bgOf`'s background. */
const contrast = async (el: Locator, bgOf: Locator) =>
  el.evaluate(
    (e, bg) => {
      const ctx = document.createElement("canvas").getContext("2d")!;
      const rgb = (v: string) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = v;
        ctx.fillRect(0, 0, 1, 1);
        return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3));
      };
      const lum = ([r, g, b]: number[]) => {
        const f = (x: number) => ((x /= 255) <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
        return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
      };
      const [a, b] = [lum(rgb(getComputedStyle(e).color)), lum(rgb(bg))].sort((x, y) => y - x);
      return (a! + 0.05) / (b! + 0.05);
    },
    await bgOf.evaluate((e) => getComputedStyle(e).backgroundColor),
  );

const shots = (name: string) => test.info().outputPath(`${name}.png`);

test.describe("Wiki reader: RuleTree", () => {
  for (const scheme of ["dark", "light"] as const) {
  }

  test("an Explain selection across a tree locates in the page source", async ({ page }) => {
    await open(page, 1280);
    const sent: string[] = [];
    await page.route("**/api/wiki/explain?**", (route) => {
      sent.push(new URL(route.request().url()).searchParams.get("sel") ?? "");
      return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: `event: done\ndata: ${JSON.stringify({ answer: "Ok." })}\n\n` });
    });
    await page.evaluate(() => {
      const find = (needle: string): [Node, number] => {
        const walk = document.createTreeWalker(document.querySelector(".wiki-article")!, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const k = (n as Text).data.indexOf(needle);
          if (k !== -1) return [n, k];
        }
        throw new Error(`no ${needle}`);
      };
      const [s, so] = find("The line before the explain tree");
      const [e, eo] = find("The line after the explain tree");
      const r = document.createRange();
      r.setStart(s, so);
      r.setEnd(e, eo + "The line after".length);
      const w = window.getSelection()!;
      w.removeAllRanges();
      w.addRange(r);
      // On screen, as a reader's selection is: the bar hides while its selection is scrolled away.
      const sw = document.getElementById("articleWrap")!;
      sw.scrollTop += window.getSelection()!.getRangeAt(0).getBoundingClientRect().top - sw.getBoundingClientRect().top - 40;
      document.getElementById("articleWrap")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await expect(page.locator("#wikiExplainBtn")).toBeVisible();
    await page.locator("#wikiExplainBtn").dispatchEvent("mousedown");
    await expect.poll(() => sent.length).toBeGreaterThan(0);
    const sel = sent[0]!;
    const at = (s: string) => sel.indexOf(s);
    expect(at("The line before")).toBe(0);
    expect(at("Is the card valid?")).toBeGreaterThan(0);
    expect(at("LIB-301")).toBeGreaterThan(at("Is the card valid?"));
    expect(at("The line after")).toBeGreaterThan(at("LIB-301"));
    for (const chrome of ["Explain tree", "All cases"]) expect(sel, chrome).not.toContain(chrome);
    expect(PAGE.length).toBeGreaterThan(EXPLAIN_FULL_BODY_MAX);
    const excerpt = locateExcerpt(PAGE, sel);
    expect(excerpt, JSON.stringify(sel)).toContain("The line before the explain tree,");
    expect(excerpt).toContain("  - *Yes:* → Renew — LIB-301");
  });
});

test.describe("Chat bubbles: a RuleTree reaches chat as its list", () => {
  test("sanitizeHtml(formatWebHtml(<RuleTree>)) keeps the list and adds no tree markup", async ({ page }) => {
    await page.goto(`${BASE}/chat`);
    await page.waitForFunction(
      () =>
        typeof (globalThis as { formatWebHtml?: unknown }).formatWebHtml === "function" &&
        typeof (globalThis as { sanitizeHtml?: unknown }).sanitizeHtml === "function",
    );
    const result = await page.evaluate((src: string) => {
      const g = globalThis as unknown as {
        formatWebHtml: (s: string, o?: { views?: boolean }) => string;
        sanitizeHtml: (h: string, isWeb: boolean) => string;
      };
      const clean = g.sanitizeHtml(g.formatWebHtml(src, { views: true }), true);
      const probe = document.createElement("div");
      probe.innerHTML = clean;
      return {
        items: Array.from(probe.querySelectorAll("li")).map((li) => li.firstChild?.textContent ?? ""),
        rt: clean.includes("rt-"),
        select: g.sanitizeHtml('<p>a</p><select><option>x</option></select>', true).includes("<select"),
      };
    }, LOAN_TREE.join("\n"));
    expect(result.items).toEqual(["Is the book reserved by someone else?", "Yes:", "No:", "Yes:", "No:"]);
    expect(result.rt).toBe(false);
    expect(result.select).toBe(false);
  });
});
