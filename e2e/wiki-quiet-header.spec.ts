/**
 * The quiet header ("A — quiet header"): the reader's top bar with «Mer», the
 * status line under the title and «Om siden».
 *
 * What only a real page can answer: how many chips and controls sit above the
 * first sentence (`countFirstScreen`, the rule `scripts/first-screen-measure.ts`
 * measures real pages with), where the lens puts the same tool nodes (inline in
 * All, in «Mer»'s popover in Overview) and that they still work from there,
 * that «Om siden» and the popover open, close and hand focus back, that the
 * viewer's lane control opens that lane, that a flagging stale pill rises to
 * the status line, and the computed widths, overflow and theme tokens.
 *
 * Two wikis in one process: `e2e-quiet` (`language: no`, `idLabels`,
 * `roleKeys`; the owner's ident is in `utvikler`, so the utvikler lane is the
 * viewer's; `discuss.handoff`, so ⌘ Ask Claude Code is a tool; a second page
 * with a `<Question>`, so the answer export mounts) and `e2e-quiet-en`
 * (English words; ⇪ Felles allowlisted, its script a stub that exits 0).
 * Synthetic fixtures only. The stale report, the fact check and the answer
 * export's GET are stubbed per test with `page.route`; no model call, no DB rows.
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

const PORT = e2ePort("wiki-quiet-header");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-quiet";
const WIKI_EN = "e2e-quiet-en";
const REL = "plans/lykt.mdx";
const ANSWERS_REL = "plans/svar.mdx";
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

/** The page's own stale report: quiet (nothing to check) unless `flag`. */
async function stubStale(page: Page, flag: "none" | "stale" | "review"): Promise<void> {
  await page.route(
    (u) => u.pathname === "/api/wiki/stale" && u.searchParams.has("page"),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          page: { relPath: REL, title: "x" },
          hits: [],
          buckets: { counts: { toCheck: flag === "stale" ? 2 : 0 }, linking: [] },
          ...(flag === "review" ? { inReview: { fixes: 1 } } : {}),
        }),
      }),
  );
}

async function open(page: Page, opts: { wiki?: string; rel?: string; lens?: "overview" | "all"; width?: number; stale?: "none" | "stale" | "review" } = {}) {
  await page.setViewportSize({ width: opts.width ?? 1500, height: 950 });
  await stubStale(page, opts.stale ?? "none");
  await page.goto(`${BASE}/wiki?wiki=${opts.wiki ?? WIKI}`);
  await page.evaluate((k) => localStorage.removeItem(k), LENS_KEY);
  await page.goto(`${BASE}/wiki?wiki=${opts.wiki ?? WIKI}&relPath=${encodeURIComponent(opts.rel ?? REL)}&lens=${opts.lens ?? "overview"}`);
  await expect(page.locator(opts.rel ? ".wiki-article" : ".wiki-article .tldr")).toBeVisible();
  // The provenance strip lands after the article.
  await expect(page.locator(".wiki-prov-pending")).toHaveCount(0);
}

const lensOf = (page: Page) =>
  page.locator(".wiki-article").evaluate((el) => (el.classList.contains("lens-overview") ? "overview" : "all"));
const about = (page: Page) => page.locator("#wikiAboutPage");
const aboutBtn = (page: Page) => page.locator(".wiki-status-line .wiki-about-btn");
const more = (page: Page) => page.locator("#wikiMoreBtn");
const pop = (page: Page) => page.locator("#wikiMorePop");
const tools = (page: Page) => page.locator("#wikiBcTools");
/** Tab forward until `sel` has focus (at most 20 presses). */
async function tabTo(page: Page, sel: string): Promise<void> {
  for (let i = 0; i < 20; i++) {
    if (await page.evaluate((s) => document.activeElement?.matches(s) ?? false, sel)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached ${sel}`);
}

test.describe("Wiki reader: the quiet header", () => {
  test("Overview: at most 10 items above the first sentence, the tools in «Mer», «Om siden» closed", async ({ page }) => {
    await open(page);
    expect(await lensOf(page)).toBe("overview");
    const r = await page.evaluate(countFirstScreen, 950);
    console.log(`first screen, Overview: ${r.above} above — ${r.items.join(" | ")}`);
    expect(r.above).toBeLessThanOrEqual(10);
    // The status line holds state, date, lane control and «Om siden»; no type word.
    const line = page.locator(".wiki-status-line");
    await expect(line.locator(".wiki-sl-state")).toHaveText("Pågår");
    await expect(line.locator(".wiki-sl-updated")).toHaveText("oppdatert 14.03");
    await expect(line).not.toContainText("plan");
    await expect(aboutBtn(page)).toHaveAttribute("aria-expanded", "false");
    await expect(aboutBtn(page)).toHaveAttribute("aria-controls", "wikiAboutPage");
    await expect(about(page)).toBeHidden();
    // The secondary tools are the popover's, and hidden with it.
    await expect(pop(page).locator("#wikiBcTools")).toHaveCount(1);
    await expect(tools(page)).toBeHidden();
    // Exactly one lens switch, in the top bar; no chip.
    await expect(page.locator(".wiki-lens-switch")).toHaveCount(1);
    await expect(page.locator("#wikiBreadcrumb > .wiki-lens-switch")).toHaveCount(1);
    await expect(page.locator(".wiki-bc-lens")).toHaveCount(0);
  });

  test("All: «Om siden» open with the chip row and the Jira row; the tools inline in the bar", async ({ page }) => {
    await open(page, { lens: "all" });
    expect(await lensOf(page)).toBe("all");
    await expect(aboutBtn(page)).toHaveAttribute("aria-expanded", "true");
    await expect(about(page)).toBeVisible();
    await expect(about(page).locator(".wiki-meta-row .wiki-tag").first()).toBeVisible();
    await expect(about(page).locator(".wiki-prov-jira-row")).toBeVisible();
    await expect(page.locator("#wikiBreadcrumb > #wikiBcTools")).toHaveCount(1);
    await expect(page.locator("#wikiBreadcrumb #wikiFactcheckArticleBtn")).toBeVisible();
    await expect(page.locator("#wikiBreadcrumb .wiki-bc-copy").first()).toBeVisible();
    await expect(pop(page).locator("#wikiBcTools")).toHaveCount(0);
    // Order in the bar: trail, switch, tools, Discuss, «Mer».
    const order = await page.locator("#wikiBreadcrumb").evaluate((bc) => Array.from(bc.children).map((c) => c.className.split(" ")[0]));
    expect(order.slice(0, 5)).toEqual(["wiki-bc-trail", "wiki-lens-switch", "wiki-bc-tools", "wiki-bc-discuss", "wiki-bc-more"]);
  });

  test("«Om siden» opens and closes for this view; v swaps the lens and the header follows", async ({ page }) => {
    await open(page);
    await aboutBtn(page).click();
    await expect(about(page)).toBeVisible();
    await expect(aboutBtn(page)).toHaveAttribute("aria-expanded", "true");
    // Overview's head rule still hides the cost line inside it.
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
    await expect(page.locator("#wikiBreadcrumb > #wikiBcTools")).toHaveCount(1);
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("overview");
    await expect(about(page)).toBeHidden();
    await expect(pop(page).locator("#wikiBcTools")).toHaveCount(1);
  });

  test("«Mer»: opens on click, closes on Escape and outside click with focus back, holds the legend", async ({ page }) => {
    await open(page);
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    await more(page).click();
    await expect(pop(page)).toBeVisible();
    await expect(more(page)).toHaveAttribute("aria-expanded", "true");
    await expect(pop(page).locator(".wiki-legend")).toContainText("venter på deg");
    await expect(pop(page).locator(".wiki-legend-pair")).toHaveText(["D7Beslutning", "S4Spørsmål"]);
    await expect(pop(page).locator(".wiki-legend-state")).toContainText(["Pågår"]);
    await expect(pop(page).locator(".wiki-legend-state .wiki-sl-dot").first()).toHaveText("");
    // Every tool is reachable by keyboard from «Mer».
    await page.keyboard.press("Tab");
    const first = await page.evaluate(() => document.activeElement?.closest("#wikiMorePop") !== null);
    expect(first).toBe(true);
    await page.keyboard.press("Escape");
    await expect(pop(page)).toBeHidden();
    await expect(more(page)).toBeFocused();
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");

    await more(page).click();
    await expect(pop(page)).toBeVisible();
    // Outside: the title's left edge, clear of the right-aligned popover.
    await page.locator(".wiki-article-head h1").click({ position: { x: 4, y: 4 } });
    await expect(pop(page)).toBeHidden();
    await expect(more(page)).toBeFocused();

    // In All the popover holds the legend only.
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("all");
    await more(page).click();
    await expect(pop(page).locator(".wiki-legend")).toBeVisible();
    await expect(pop(page).locator("#wikiBcTools")).toHaveCount(0);
  });

  test("«Mer»: a click on a control outside closes it and that control keeps focus", async ({ page }) => {
    await open(page);
    await more(page).click();
    await expect(pop(page)).toBeVisible();
    await page.locator("#wikiSearch").click();
    await page.keyboard.type("abc");
    await expect(pop(page)).toBeHidden();
    await expect(page.locator("#wikiSearch")).toBeFocused();
    await expect(page.locator("#wikiSearch")).toHaveValue("abc");
  });

  test("«Mer»: a click on the lens switch closes it and focus does not jump to «Mer»", async ({ page }) => {
    await open(page);
    await more(page).click();
    await expect(pop(page)).toBeVisible();
    await page.locator('#wikiBreadcrumb > .wiki-lens-switch button[data-lens="all"]').click();
    await expect(pop(page)).toBeHidden();
    await expect(more(page)).not.toBeFocused();
  });

  test("«Mer»: Tab or Shift+Tab out of it closes it and focus stays where it went", async ({ page }) => {
    await open(page);
    await more(page).click();
    await expect(pop(page)).toBeVisible();
    // Backwards from «Mer»: to 💬 Discuss, outside the popover.
    await page.keyboard.press("Shift+Tab");
    await expect(pop(page)).toBeHidden();
    const at = await page.evaluate(() => {
      const a = document.activeElement;
      return { body: a === document.body, outside: !!a && !a.closest("#wikiMorePop") && a.id !== "wikiMoreBtn" };
    });
    expect(at).toEqual({ body: false, outside: true });
  });

  test("«Mer»: an Escape that closes it reaches no other handler", async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      (window as unknown as { escSeen: number }).escSeen = 0;
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") (window as unknown as { escSeen: number }).escSeen++;
      });
    });
    await more(page).click();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    await expect(pop(page)).toBeHidden();
    expect(await page.evaluate(() => (window as unknown as { escSeen: number }).escSeen)).toBe(0);
  });

  test("«Mer»: Escape in a control another feature focuses reaches that control", async ({ page }) => {
    await open(page);
    await more(page).click();
    await expect(pop(page)).toBeVisible();
    // `/` opens the find palette and focuses its input by script.
    await page.keyboard.press("/");
    await expect(page.locator("#wikiFindInput")).toBeFocused();
    // The palette's own Escape closes it.
    await page.keyboard.press("Escape");
    await expect(page.locator("#wikiFindScrim")).toHaveCount(0);
    await expect(pop(page)).toBeHidden();
  });

  test("the tools work from the popover: copy path and Fact check do what the inline buttons do", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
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
    const copy = page.locator("#wikiBcTools .wiki-bc-copy[data-copy-path]");
    const wanted = await copy.getAttribute("data-copy-path");
    expect(wanted).toContain(REL);
    await more(page).click();
    // The very node, inside the open popover.
    await expect(pop(page).locator("#wikiBcTools .wiki-bc-copy[data-copy-path]")).toBeVisible();
    await copy.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(wanted);
    // Used: the popover closes.
    await expect(pop(page)).toBeHidden();

    await more(page).click();
    await expect(pop(page).locator("#wikiFactcheckArticleBtn")).toBeVisible();
    await page.locator("#wikiFactcheckArticleBtn").click();
    await expect.poll(() => factchecks).toBe(1);
    await expect(page.locator("#wikiFactcheckAppendBtn")).toBeVisible();
    await expect(pop(page)).toBeHidden();
  });

  // A dialog or panel opened from a tool hands focus back to its opener; in
  // Overview the opener is in the closed popover, so focus goes to «Mer».
  const surfaces = [
    { name: "📤 Share", tool: "#wikiShareBtn", open: "#wikiShare", wiki: WIKI },
    { name: "⌘ Ask Claude Code", tool: "#wikiDiscussHandoffPageBtn", open: "#wikiDiscussHandoffPanel", wiki: WIKI },
    { name: "⇪ Felles", tool: "#wikiFellesBtn", open: "dialog[open]", wiki: WIKI_EN },
  ];
  for (const s of surfaces) {
    test(`${s.name} opened from «Mer» by keyboard: Escape puts focus on «Mer»; in All on the tool`, async ({ page }) => {
      await open(page, { wiki: s.wiki });
      await more(page).focus();
      await page.keyboard.press("Enter");
      await expect(pop(page)).toBeVisible();
      await tabTo(page, `#wikiMorePop ${s.tool}`);
      await page.keyboard.press("Enter");
      await expect(page.locator(s.open)).toBeVisible();
      // Focus is in the surface before it closes.
      await expect.poll(() => page.evaluate((sel) => !!document.activeElement?.closest(sel), s.open)).toBe(true);
      await page.keyboard.press("Escape");
      await expect(page.locator(s.open)).toBeHidden();
      await expect(more(page)).toBeFocused();

      await open(page, { wiki: s.wiki, lens: "all" });
      await page.locator("#wikiBreadcrumb > .wiki-lens-switch button").first().focus();
      await tabTo(page, `#wikiBreadcrumb > #wikiBcTools ${s.tool}`);
      await page.keyboard.press("Enter");
      await expect(page.locator(s.open)).toBeVisible();
      await expect.poll(() => page.evaluate((sel) => !!document.activeElement?.closest(sel), s.open)).toBe(true);
      await page.keyboard.press("Escape");
      await expect(page.locator(s.open)).toBeHidden();
      await expect(page.locator(s.tool)).toBeFocused();
    });
  }

  test("a surface from «Mer» that closes: «Mer» takes no focus while a modal is open or focus went to another overlay", async ({ page }) => {
    // Another modal (one that took no focus) is still open when Share closes.
    await open(page);
    await more(page).click();
    await pop(page).locator("#wikiShareBtn").click();
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#wikiShare"))).toBe(true);
    await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<div id="qhModal" role="dialog" aria-modal="true">Annen dialog</div>'));
    await page.keyboard.press("Escape");
    await expect(page.locator("#wikiShare")).toHaveCount(0);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 50)));
    await expect(more(page)).not.toBeFocused();

    // Ask Claude Code's panel goes and focus lands in another overlay in the same task.
    await open(page);
    await more(page).click();
    await pop(page).locator("#wikiDiscussHandoffPageBtn").click();
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("#wikiDiscussHandoffPanel"))).toBe(true);
    await page.evaluate(() => {
      document.body.insertAdjacentHTML("beforeend", '<div id="qhOther"><button id="qhOtherBtn">Annen</button></div>');
      document.getElementById("wikiDiscussHandoffPanel")!.remove();
      document.getElementById("qhOtherBtn")!.focus();
    });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 50)));
    await expect(page.locator("#qhOtherBtn")).toBeFocused();
  });

  test("⧉ Copy path in «Mer»: the result shows in the open popover, then it closes", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(page);
    await more(page).click();
    const copy = pop(page).locator(".wiki-bc-copy[data-copy-path]");
    await copy.click();
    await expect(pop(page).locator(".wiki-bc-copy[data-copy-path]", { hasText: "✓" })).toBeVisible();
    await expect(copy).toHaveAttribute("aria-label", /^Copied — /);
    await expect(pop(page)).toBeHidden();
    await expect(more(page)).toBeFocused();
  });

  test("⧉ Copy path in «Mer» with the clipboard failing: the failure shows in the open popover", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("denied")) } });
      document.execCommand = () => false;
    });
    await open(page);
    await more(page).click();
    await pop(page).locator(".wiki-bc-copy[data-copy-path]").click();
    await expect(pop(page).locator(".wiki-bc-copy[data-copy-path]", { hasText: "✕" })).toBeVisible();
    await expect(pop(page).locator(".wiki-bc-copy[data-copy-path]")).toHaveAttribute("aria-label", /^Copy failed — /);
    await expect(pop(page)).toBeHidden();
  });

  for (const clip of ["clipboard API", "no clipboard API (execCommand)"] as const) {
    test(`the answer export in «Mer», ${clip}: its message shows in the open popover, then it closes`, async ({ page, context }) => {
      if (clip === "clipboard API") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      // The tailnet's plain-HTTP path: copyText stages a textarea, which takes focus.
      else
        await page.addInitScript(() => {
          Object.defineProperty(navigator, "clipboard", { value: undefined });
          document.execCommand = () => true;
        });
      await page.route(
        (u) => u.pathname === "/api/wiki/answers/export",
        (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ block: "", rows: [], count: 0, orphanCount: 0, again: { block: "SVAR-BLOKK", rows: [["a-1", 1]], count: 1 } }),
          }),
      );
      await open(page, { rel: ANSWERS_REL });
      await more(page).click();
      const again = pop(page).locator('#wikiAnswerExport [data-answer-export="again"]');
      await expect(again).toBeEnabled();
      await again.click();
      const msg = pop(page).locator("#wikiAnswerExport .wiki-answer-export-msg[role=status]");
      await expect(msg).toBeVisible();
      await expect(msg).toHaveText(/1 (svar|answer)/);
      await expect(pop(page)).toBeHidden();
    });
  }

  test("v with «Mer» open closes it before the tools move; focus stays on a shown control", async ({ page }) => {
    await open(page);
    await more(page).click();
    const copy = pop(page).locator(".wiki-bc-copy[data-copy-path]");
    await copy.focus();
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("all");
    await expect(pop(page)).toBeHidden();
    await expect(more(page)).toHaveAttribute("aria-expanded", "false");
    // The very tool, now inline and displayed.
    await expect(page.locator("#wikiBreadcrumb > #wikiBcTools .wiki-bc-copy[data-copy-path]")).toBeFocused();

    // All → Overview with the (legend-only) popover open, focus on <body>
    // after a click on the legend.
    await more(page).click();
    await expect(pop(page)).toBeVisible();
    await pop(page).locator(".wiki-legend-title").click();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await page.keyboard.press("v");
    expect(await lensOf(page)).toBe("overview");
    await expect(pop(page)).toBeHidden();
    await expect(more(page)).toBeFocused();
  });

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
    expect(r.above).toBeLessThanOrEqual(10);

    await page.unrouteAll();
    await open(page, { stale: "none" });
    await expect(page.locator(".wiki-meta-row #wikiStalePill .wiki-stale-pill")).toHaveCount(1);
    await expect(page.locator(".wiki-status-line #wikiStalePill")).toHaveCount(0);

    await page.unrouteAll();
    await open(page, { stale: "review" });
    await expect(page.locator(".wiki-status-line #wikiStalePill .wiki-stale-pill-review")).toBeVisible();
  });

  test("English words", async ({ page }) => {
    await open(page, { wiki: WIKI_EN });
    const line = page.locator(".wiki-status-line");
    await expect(line.locator(".wiki-sl-state")).toHaveText("In flight");
    await expect(line.locator(".wiki-sl-updated")).toHaveText(`updated ${YEAR}-03-14`);
    await expect(line.locator(".wiki-sl-waiting")).toHaveText("✋ 2 waiting for you");
    await expect(aboutBtn(page)).toHaveText(/^About this page/);
    await expect(more(page)).toHaveText(/^More/);
    await more(page).click();
    await expect(pop(page).locator(".wiki-legend-pair")).toHaveText(["D7Decision", "S4Question"]);
  });

  test("reading width: a paragraph, a list item and a quote at 78ch, the summary box at 92ch", async ({ page }) => {
    await open(page, { lens: "all" });
    const w = await page.evaluate(() => {
      const probe = (ch: number, el: Element) => {
        const s = document.createElement("span");
        s.style.cssText = `position:absolute;visibility:hidden;width:${ch}ch`;
        el.append(s);
        const px = s.getBoundingClientRect().width;
        s.remove();
        return px;
      };
      const p = document.querySelector(".wiki-article li > p")!;
      const li = document.querySelector(".wiki-article li")!;
      const quote = document.querySelector(".wiki-article blockquote")!;
      const tldr = document.querySelector(".wiki-article .tldr")!;
      return {
        p: getComputedStyle(p).maxWidth,
        p78: probe(78, p),
        li: getComputedStyle(li).maxWidth,
        li78: probe(78, li),
        quote: getComputedStyle(quote).maxWidth,
        quote78: probe(78, quote),
        tldr: getComputedStyle(tldr).maxWidth,
        tldr92: probe(92, tldr),
        line: getComputedStyle(document.querySelector(".wiki-status-line")!).maxWidth,
      };
    });
    expect(parseFloat(w.p)).toBeCloseTo(w.p78, 0);
    expect(parseFloat(w.li)).toBeCloseTo(w.li78, 0);
    expect(parseFloat(w.quote)).toBeCloseTo(w.quote78, 0);
    expect(parseFloat(w.tldr)).toBeCloseTo(w.tldr92, 0);
    expect(w.line).not.toBe("none");
  });

  for (const width of [390, 1500]) {
    for (const lens of ["overview", "all"] as const) {
      test(`no horizontal overflow at ${width}px in ${lens}`, async ({ page }) => {
        await open(page, { width, lens });
        if (lens === "overview") await more(page).click();
        const m = await page.evaluate(() => {
          const over = (sel: string) => {
            const el = document.querySelector(sel);
            return el ? el.scrollWidth - el.clientWidth : -1;
          };
          const wrap = document.querySelector("#articleWrap")!.getBoundingClientRect();
          const popR = document.querySelector("#wikiMorePop:not([hidden])")?.getBoundingClientRect();
          return {
            doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            bar: over("#wikiBreadcrumb"),
            head: over(".wiki-article-head"),
            line: over(".wiki-status-line"),
            wrap: over("#articleWrap"),
            pop: popR ? { left: popR.left, right: popR.right, vw: window.innerWidth } : null,
            wrapRight: wrap.right,
          };
        });
        console.log(`overflow ${width} ${lens}: ${JSON.stringify(m)}`);
        expect(m.doc).toBe(0);
        expect(m.bar).toBe(0);
        expect(m.head).toBe(0);
        expect(m.line).toBe(0);
        expect(m.wrap).toBe(0);
        if (m.pop) {
          expect(m.pop.left).toBeGreaterThanOrEqual(0);
          expect(m.pop.right).toBeLessThanOrEqual(m.pop.vw);
        }
      });
    }
  }

  for (const scheme of ["light", "dark"] as const) {
    test(`theme tokens in ${scheme}: the popover and the status line`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await open(page);
      await more(page).click();
      const got = await page.evaluate(() => {
        const cs = (sel: string) => getComputedStyle(document.querySelector(sel)!);
        return {
          popBg: cs("#wikiMorePop").backgroundColor,
          popInk: cs("#wikiMorePop").color,
          state: cs(".wiki-sl-state").color,
          updated: cs(".wiki-sl-updated").color,
          dot: cs(".wiki-status-line .wiki-sl-dot").backgroundColor,
        };
      });
      expect(got.popBg).toBe(await token(page, "--bg-panel", "backgroundColor"));
      expect(got.popInk).toBe(await token(page, "--text-primary"));
      expect(got.state).toBe(await token(page, "--text-primary"));
      expect(got.updated).toBe(await token(page, "--text-muted"));
      expect(got.dot).toBe(await token(page, "--accent", "backgroundColor"));
    });
  }
});
