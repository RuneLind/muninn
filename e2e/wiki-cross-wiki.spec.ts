/**
 * Cross-wiki links (`src/wiki/cross-wiki.ts`): a path to a page in another
 * registered wiki is a link, and a page's `sister:` is a chip in its header.
 *
 * What the unit tests cannot reach: the page route building its targets from
 * the registry and the other wiki's index, the link being an ordinary
 * navigation that lands on the other wiki's page (the shell's click delegate
 * reads `wiki-link` anchors as pages of the wiki on screen, and must not take
 * this one), the chip painted from the `twins` field in both lenses, the way
 * back through the twin's own chip, and the read scope: on the pod's read
 * slice a path into a wiki that slice does not serve stays code.
 *
 * Three muninns over two fixture wikis in OS temp dirs, registered via
 * `WIKI_EXTRA`. The roots are temp paths no page could spell, so every path on
 * a page uses the other wiki's `rootAliases` (`e2e-fag/wiki`, `e2e-kode`),
 * which is what makes a path written on one machine resolve on another. One
 * muninn on the full surface; two on the nais profile at role `user`, with one
 * and with both roots in `WIKI_READONLY_ROOTS`.
 */

import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const BASE = `http://127.0.0.1:${e2ePort("wiki-cross-wiki")}`;
const SLICE_ONE = `http://127.0.0.1:${e2ePort("wiki-cross-wiki/slice-one")}`;
const SLICE_BOTH = `http://127.0.0.1:${e2ePort("wiki-cross-wiki/slice-both")}`;
const SECRET = "e2e-cross-wiki-secret-0123456789";
const VIA_PROXY = { "x-forwarded-for": "203.0.113.9", "x-muninn-token": SECRET };

const KODE = "e2e-xw-kode";
const FAG = "e2e-xw-fag";
const KODE_PAGE = "concepts/arsavregning.md";
const KODE_TWO = "plans/to-tvillinger.md";
const FAG_PAGE = "concepts/Årsavregning.md";
const FAG_OTHER = "concepts/Vedtak og vedtaksdato.md";
const KODE_LONG = "plans/lang-tvilling.md";
const FAG_LONG = "concepts/lang-tittel.md";
const KODE_GLOSS = "plans/ordliste-tvilling.mdx";
/** ~100 characters: the «+N» list must widen for it, not wrap it in a 240 px box. */
const LONG_TITLE = "Årsavregning av trygdeavgift for frivillige medlemmer med inntekt fra flere land og flere skatteår";

const KODE_MD = [
  "---",
  "title: Årsavregning i koden",
  "sister: /Users/someone/elsewhere/e2e-fag/wiki/concepts/Årsavregning.md",
  "---",
  "",
  "# Årsavregning i koden",
  "",
  "Regelen står i `e2e-fag/wiki/concepts/Årsavregning.md`, og vedtaket i",
  "`e2e-fag/wiki/concepts/Vedtak og vedtaksdato.md § Klagefrist`.",
  "",
  "Denne finnes ikke: `e2e-fag/wiki/concepts/Borte.md`.",
  "",
  "```",
  "e2e-fag/wiki/concepts/Årsavregning.md",
  "```",
  "",
].join("\n");
const KODE_TWO_MD = [
  "---",
  "title: To tvillinger",
  "sister:",
  "  - /x/e2e-fag/wiki/concepts/Årsavregning.md",
  "  - /x/e2e-fag/wiki/concepts/Vedtak og vedtaksdato.md",
  "---",
  "",
  "# To tvillinger",
  "",
  "Tekst.",
  "",
].join("\n");
const FAG_MD = [
  "---",
  "title: Årsavregning",
  "sister: /Users/other/code/e2e-kode/concepts/arsavregning.md",
  "---",
  "",
  "# Årsavregning",
  "",
  "Fagregelen. Koden: `e2e-kode/concepts/arsavregning.md`.",
  "",
].join("\n");
const KODE_LONG_MD = [
  "---",
  "title: Lang tvilling",
  "sister:",
  "  - /x/e2e-fag/wiki/concepts/Årsavregning.md",
  "  - /x/e2e-fag/wiki/concepts/lang-tittel.md",
  "---",
  "",
  "# Lang tvilling",
  "",
  "Tekst.",
  "",
].join("\n");
/** Two twins and a `<Glossary>` term: a definition shown by hover is an Escape owner registered before the list's. */
const KODE_GLOSS_MD = [
  "---",
  "title: Ordliste-tvilling",
  "sister:",
  "  - /x/e2e-fag/wiki/concepts/Årsavregning.md",
  "  - /x/e2e-fag/wiki/concepts/Vedtak og vedtaksdato.md",
  "---",
  "",
  "# Ordliste-tvilling",
  "",
  "<Glossary>",
  "",
  "- **Hold:** a case kept back until the desk has looked at it.",
  "",
  "</Glossary>",
  "",
  "## Bruk",
  "",
  "A Hold stops the line until the desk clears it.",
  "",
].join("\n");
const FAG_LONG_MD = ["---", `title: ${LONG_TITLE}`, "---", "", `# ${LONG_TITLE}`, "", "Tekst.", ""].join("\n");
const FAG_OTHER_MD = ["---", "title: Vedtak og vedtaksdato", "---", "", "# Vedtak og vedtaksdato", "", "## Klagefrist", "", "Seks uker.", ""].join("\n");

const servers: ChildProcess[] = [];
let kodeRoot = "";
let fagRoot = "";
let botsDir = "";

function boot(port: number, env: Record<string, string>): void {
  servers.push(
    spawn("bun", ["run", "src/index.ts"], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        ...e2eEnv(),
        DASHBOARD_PORT: String(port),
        DASHBOARD_HOST: "127.0.0.1",
        SCHEDULER_ENABLED: "false",
        DATABASE_URL: TEST_DB,
        WIKI_EXTRA: `${KODE}=${kodeRoot},${FAG}=${fagRoot}`,
        MUNINN_BOTS_DIR: botsDir,
        ...env,
      },
      stdio: "ignore",
      detached: true,
    }),
  );
}

async function waitUp(base: string): Promise<void> {
  const deadline = Date.now() + 40_000;
  for (;;) {
    try {
      if ((await fetch(`${base}/api/live`)).ok) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("muninn did not start on " + base);
    await new Promise((r) => setTimeout(r, 400));
  }
}

test.beforeAll(async ({}, info) => {
  info.setTimeout(120_000);
  kodeRoot = realpathSync(await mkdtemp(path.join(tmpdir(), "muninn-e2e-xw-kode-")));
  fagRoot = realpathSync(await mkdtemp(path.join(tmpdir(), "muninn-e2e-xw-fag-")));
  await mkdir(path.join(kodeRoot, "concepts"), { recursive: true });
  await mkdir(path.join(kodeRoot, "plans"), { recursive: true });
  await mkdir(path.join(fagRoot, "concepts"), { recursive: true });
  await writeFile(path.join(kodeRoot, KODE_PAGE), KODE_MD, "utf8");
  await writeFile(path.join(kodeRoot, KODE_TWO), KODE_TWO_MD, "utf8");
  await writeFile(path.join(kodeRoot, KODE_LONG), KODE_LONG_MD, "utf8");
  await writeFile(path.join(kodeRoot, KODE_GLOSS), KODE_GLOSS_MD, "utf8");
  // `discuss.handoff`: «Ask Claude Code» on the full-surface server (admin), for the +N list's focus test.
  await writeFile(path.join(kodeRoot, ".wiki-reader.json"), JSON.stringify({ rootAliases: ["e2e-kode"], discuss: { handoff: true } }), "utf8");
  await writeFile(path.join(fagRoot, FAG_PAGE), FAG_MD, "utf8");
  await writeFile(path.join(fagRoot, FAG_OTHER), FAG_OTHER_MD, "utf8");
  await writeFile(path.join(fagRoot, FAG_LONG), FAG_LONG_MD, "utf8");
  await writeFile(path.join(fagRoot, ".wiki-reader.json"), JSON.stringify({ rootAliases: ["e2e-fag/wiki"] }), "utf8");
  botsDir = await mkdtemp(path.join(tmpdir(), "muninn-e2e-xw-bots-"));
  await mkdir(path.join(botsDir, "e2e-xw-bot"));
  await writeFile(path.join(botsDir, "e2e-xw-bot", "CLAUDE.md"), "# throwaway e2e bot, no wiki\n", "utf8");

  boot(e2ePort("wiki-cross-wiki"), {});
  const slice = (port: number, roots: string) =>
    boot(port, {
      MUNINN_PROFILE: "nais",
      MUNINN_AUTH: "local",
      MUNINN_LOCAL_TOKEN: SECRET,
      MUNINN_LOCAL_USER: "e2e-xw-reader",
      MUNINN_LOCAL_ROLE: "user",
      MUNINN_ADMIN_IDENTS: "A123456",
      MUNINN_ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
      WIKI_READONLY_ROOTS: roots,
    });
  slice(e2ePort("wiki-cross-wiki/slice-one"), kodeRoot);
  slice(e2ePort("wiki-cross-wiki/slice-both"), `${kodeRoot},${fagRoot}`);
  await Promise.all([BASE, SLICE_ONE, SLICE_BOTH].map(waitUp));
});

test.afterAll(async () => {
  for (const s of servers) {
    try {
      if (s.pid) process.kill(-s.pid, "SIGTERM");
    } catch {
      s.kill("SIGTERM");
    }
  }
  for (const d of [kodeRoot, fagRoot, botsDir]) if (d) await rm(d, { recursive: true, force: true });
});

const pageUrl = (wiki: string, rel: string) => `${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(rel)}`;
const apiPage = (base: string, wiki: string, rel: string) =>
  fetch(`${base}/api/wiki/page?wiki=${wiki}&relPath=${encodeURIComponent(rel)}`, { headers: VIA_PROXY });

test.describe("Wiki reader: cross-wiki links", () => {
  test("a path to a page in the other wiki is a link that lands on it, and back undoes it", async ({ page }) => {
    await page.goto(pageUrl(KODE, KODE_PAGE));
    const links = page.locator(".wiki-article a.wiki-xlink");
    // Two pages named; the dead path and the fenced one stay as written.
    await expect(links).toHaveCount(2);
    await expect(page.locator(".wiki-article code", { hasText: "Borte.md" })).toHaveCount(1);
    await expect(page.locator(".wiki-article a.wiki-xlink", { hasText: "Borte.md" })).toHaveCount(0);
    await expect(page.locator(".wiki-article pre a")).toHaveCount(0);
    await expect(links.first()).toHaveAttribute("href", `/wiki?wiki=${FAG}&relPath=${encodeURIComponent(FAG_PAGE)}`);
    await expect(links.first()).toHaveAttribute("title", `${FAG} · Årsavregning`);
    // Not a same-wiki link: nothing the shell's click delegate keys on.
    expect(await links.first().evaluate((a) => a.classList.contains("wiki-link") || a.hasAttribute("data-relpath") || a.hasAttribute("data-wiki-page"))).toBe(false);

    await links.first().click();
    await expect(page).toHaveURL(new RegExp(`wiki=${FAG}&relPath=${encodeURIComponent(FAG_PAGE).replace(/%/g, "%")}`));
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Årsavregning");
    await expect(page.locator(".wiki-article")).toContainText("Fagregelen.");

    await page.goBack();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Årsavregning i koden");
  });

  test("the ⇄ marker shows in both themes but is not read as part of the link's name", async ({ page }) => {
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(pageUrl(KODE, KODE_PAGE));
      const link = page.locator(".wiki-article a.wiki-xlink").first();
      await expect(link.locator("code")).toHaveText(`e2e-fag/wiki/${FAG_PAGE}`);
      // Generated content with no alt text joins the accessible name.
      await expect(link).toHaveAccessibleName(`e2e-fag/wiki/${FAG_PAGE}`);
      const marker = await link.evaluate((a) => getComputedStyle(a, "::after").content);
      expect(marker, scheme).toContain("⇄");
      // `content` stays set when the marker is hidden: pin what is drawn. It
      // takes room after the code, and is visible in a colour that shows.
      const drawn = await link.evaluate((a) => {
        const after = getComputedStyle(a, "::after");
        const code = a.querySelector("code")!;
        return {
          room: a.getBoundingClientRect().width - code.getBoundingClientRect().width,
          visibility: after.visibility,
          opacity: Number(after.opacity),
          color: after.color,
        };
      });
      expect(drawn.room, scheme).toBeGreaterThanOrEqual(4);
      expect(drawn.visibility, scheme).toBe("visible");
      expect(drawn.opacity, scheme).toBeGreaterThan(0.5);
      expect(drawn.color, scheme).not.toMatch(/^rgba\([^)]*,\s*0\)$|^transparent$/);
    }
  });

  test("a § tail opens the other page at that heading", async ({ page }) => {
    await page.goto(pageUrl(KODE, KODE_PAGE));
    const link = page.locator(".wiki-article a.wiki-xlink").nth(1);
    await expect(link).toHaveAttribute("href", `/wiki?wiki=${FAG}&relPath=${encodeURIComponent(FAG_OTHER)}#Klagefrist`);
    await link.click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Vedtak og vedtaksdato");
    await expect(page).toHaveURL(/#Klagefrist$/);
  });

  test("the twin chip sits in the status line in both lenses and leads there and back", async ({ page }) => {
    await page.goto(pageUrl(KODE, KODE_PAGE));
    const chip = page.locator(".wiki-article-head .wiki-status-line > .wiki-sl-twins > a.wiki-sl-twin");
    await expect(chip).toHaveCount(1);
    await expect(chip).toContainText(FAG);
    await expect(chip).toContainText("Årsavregning");
    await expect(page.locator(".wiki-sl-twin-more")).toHaveCount(0);
    for (const lens of ["overview", "all"]) {
      await page.locator(`.wiki-lens-switch button[data-lens="${lens}"]`).evaluate((b: HTMLElement) => b.click());
      await expect(chip).toBeVisible();
    }
    await chip.click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Årsavregning");
    // The fag page names the kode page back: its chip is the way home.
    const back = page.locator(".wiki-status-line a.wiki-sl-twin");
    await expect(back).toContainText("Årsavregning i koden");
    await back.click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Årsavregning i koden");
    await expect(page).toHaveURL(new RegExp(`wiki=${KODE}&`));
  });

  test("a page with two twins shows the first and +1, and the rest in the list", async ({ page }) => {
    await page.goto(pageUrl(KODE, KODE_TWO));
    await expect(page.locator(".wiki-status-line a.wiki-sl-twin")).toContainText("Årsavregning");
    const more = page.locator(".wiki-status-line .wiki-sl-twin-more");
    await expect(more.locator("summary")).toHaveText("+1");
    const item = more.locator("a.wiki-sl-twin-item");
    await expect(item).toBeHidden();
    await more.locator("summary").click();
    await expect(item).toBeVisible();
    await item.click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Vedtak og vedtaksdato");
  });

  test("the +N list closes on Escape, with focus back on its summary, and on a pointer-down outside", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(pageUrl(KODE, KODE_TWO));
    const more = page.locator(".wiki-status-line .wiki-sl-twin-more");
    const summary = more.locator("summary");
    const isOpen = () => more.evaluate((d: HTMLDetailsElement) => d.open);
    // Focus inside: on an item of the list.
    await summary.click();
    await more.locator("a.wiki-sl-twin-item").focus();
    await page.keyboard.press("Escape");
    await expect.poll(isOpen).toBe(false);
    await expect(summary).toBeFocused();
    // Focus elsewhere while it is open: Escape still closes it.
    await summary.click();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Escape");
    await expect.poll(isOpen).toBe(false);
    await expect(summary).toBeFocused();
    // A click on the heading, then one on the article's body below the list.
    await summary.click();
    await page.locator(".wiki-article-head h1").click();
    await expect.poll(isOpen).toBe(false);
    await summary.click();
    await expect.poll(isOpen).toBe(true);
    await page.mouse.click(720, 820);
    await expect.poll(isOpen).toBe(false);
    // A click inside the list is not outside: it stays open.
    await summary.click();
    await page.locator(".wiki-sl-twin-menu").click({ position: { x: 2, y: 2 } });
    await expect.poll(isOpen).toBe(true);
  });

  test("Escape with the key sheet in front of the open +N list closes the sheet, and leaves focus in it until then", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(pageUrl(KODE, KODE_TWO));
    const more = page.locator(".wiki-status-line .wiki-sl-twin-more");
    const summary = more.locator("summary");
    const sheet = page.locator("#wikiKeySheet");
    const isOpen = () => more.evaluate((d: HTMLDetailsElement) => d.open);
    // With focus on «+N» (Chromium focuses a clicked summary), `?` moves focus
    // into the sheet, and the list closes through focusout as focus leaves it.
    await summary.click();
    await expect(summary).toBeFocused();
    await page.keyboard.press("?");
    await expect(sheet).toBeVisible();
    await expect.poll(isOpen).toBe(false);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    // The list stays open behind the sheet only when focus was outside the list
    // (nowhere, or in another element) as the sheet opened. Toggle is a queued task, and its handler refocuses the
    // summary when focus is nowhere: wait for it to run before the blur, so the
    // blur cannot come first. (Our listener is added after the module's, so it
    // runs after it.)
    await more.evaluate((d: HTMLDetailsElement) => {
      (window as unknown as { toggled: Promise<void> }).toggled = new Promise((r) => {
        const opened = () => d.open && (d.removeEventListener("toggle", opened), r());
        d.addEventListener("toggle", opened);
      });
    });
    await summary.click();
    await page.evaluate(() => (window as unknown as { toggled: Promise<void> }).toggled);
    expect(await isOpen()).toBe(true);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("?");
    await expect(sheet).toBeVisible();
    // One Escape: the sheet in front closes; the list behind it is not touched
    // and focus is never pulled out of the sheet onto the list's summary.
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(summary).not.toBeFocused();
    expect(await isOpen()).toBe(true);
    // The next Escape is the list's.
    await page.keyboard.press("Escape");
    await expect.poll(isOpen).toBe(false);
    await expect(summary).toBeFocused();
  });

  test("the +N list opened with focus nowhere focuses its summary, the stand-in for Safari's unfocused click", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(pageUrl(KODE, KODE_TWO));
    const more = page.locator(".wiki-status-line .wiki-sl-twin-more");
    const summary = more.locator("summary");
    await expect(summary).toHaveText("+1");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(summary).not.toBeFocused();
    // Opening it without a click, as Safari's click leaves focus: nowhere.
    await more.evaluate((d: HTMLDetailsElement) => {
      d.open = true;
    });
    // The focus is given on the toggle event, a task later: poll for it. With
    // focus starting inside the list, the focusout close and Tab work from it.
    await expect(summary).toBeFocused();
    // Only an opening gives it: a close with focus nowhere (blur, then a
    // pointer-down on the unfocusable heading) leaves focus nowhere. Wait for
    // the closing toggle (our listener runs after the module's), then check.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await more.evaluate((d: HTMLDetailsElement) => {
      (window as unknown as { closed: Promise<void> }).closed = new Promise((r) => {
        const shut = () => !d.open && (d.removeEventListener("toggle", shut), r());
        d.addEventListener("toggle", shut);
      });
    });
    await page.locator(".wiki-article-head h1").click();
    await page.evaluate(() => (window as unknown as { closed: Promise<void> }).closed);
    expect(await more.evaluate((d: HTMLDetailsElement) => d.open)).toBe(false);
    await expect(summary).not.toBeFocused();
  });

  test("Escape with the +N list closed goes on to the page: a document listener sees it, and the key sheet closes on one", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(pageUrl(KODE, KODE_TWO));
    const more = page.locator(".wiki-status-line .wiki-sl-twin-more");
    await expect(more.locator("summary")).toHaveText("+1");
    await page.evaluate(() => {
      (window as unknown as { escSeen: number }).escSeen = 0;
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !e.defaultPrevented) (window as unknown as { escSeen: number }).escSeen++;
      });
    });
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => (window as unknown as { escSeen: number }).escSeen)).toBe(1);
    await page.keyboard.press("?");
    await expect(page.locator("#wikiKeySheet")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#wikiKeySheet")).toHaveCount(0);
  });

  test("on a phone the open +N list stays inside the article pane, which gains no sideways scroll", async ({ page }) => {
    for (const [width, height] of [
      [390, 844],
      [320, 640],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(pageUrl(KODE, KODE_LONG));
      const more = page.locator(".wiki-status-line .wiki-sl-twin-more");
      const menu = more.locator(".wiki-sl-twin-menu");
      await more.locator("summary").click();
      await expect(menu).toContainText(LONG_TITLE);
      // The clamp runs on the toggle event, a task after the click: poll for it.
      const fit = () =>
        menu.evaluate((el) => {
          const wrap = document.getElementById("articleWrap")!;
          const w = wrap.getBoundingClientRect();
          const r = el.getBoundingClientRect();
          const left = w.left + wrap.clientLeft;
          return {
            inside: r.left >= left && r.right <= left + wrap.clientWidth,
            noScroll: wrap.scrollWidth === wrap.clientWidth,
          };
        });
      await expect.poll(fit, { message: `${width}px` }).toEqual({ inside: true, noScroll: true });
    }
  });

  test("the +N list widens for a long title and stays inside a narrow viewport", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(pageUrl(KODE, KODE_LONG));
    const more = page.locator(".wiki-status-line .wiki-sl-twin-more");
    const menu = more.locator(".wiki-sl-twin-menu");
    await more.locator("summary").click();
    await expect(menu).toContainText(LONG_TITLE);
    const wide = await menu.boundingBox();
    expect(wide!.width).toBeGreaterThan(400);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(pageUrl(KODE, KODE_LONG));
    await more.locator("summary").click();
    await expect(menu).toBeVisible();
    // The shift runs on the toggle event, a task after the click: poll for it.
    const inside = () =>
      menu.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= document.documentElement.clientWidth;
      });
    await expect.poll(inside).toBe(true);
  });

  test("Ask Claude Code opened by keyboard from the open +N list closes the list, and one Escape closes the panel", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(pageUrl(KODE, KODE_TWO));
    const more = page.locator(".wiki-status-line .wiki-sl-twin-more");
    const summary = more.locator("summary");
    const opener = page.locator("#wikiDiscussHandoffPageBtn");
    const panel = page.locator("#wikiDiscussHandoffPanel");
    const isOpen = () => more.evaluate((d: HTMLDetailsElement) => d.open);
    await expect(opener).toBeVisible();
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect.poll(isOpen).toBe(true);
    await summary.evaluate((s) => {
      (window as unknown as { summaryFocus: number }).summaryFocus = 0;
      s.addEventListener("focus", () => (window as unknown as { summaryFocus: number }).summaryFocus++);
    });
    const summaryFocus = () => page.evaluate(() => (window as unknown as { summaryFocus: number }).summaryFocus);
    // Focus leaves the list for the opener (as Tab would), and Enter opens the panel.
    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(panel).toBeVisible();
    await expect(panel.locator(".wiki-handoff-q")).toBeFocused();
    expect.soft(await isOpen(), "focus left the list: it closed").toBe(false);
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    expect(await isOpen()).toBe(false);
    expect(await summaryFocus()).toBe(0);

    // A list open while focus stays in the panel's box (a click that takes no
    // focus, as in Safari): the Escape is the panel's, and the list stays.
    await opener.press("Enter");
    await expect(panel.locator(".wiki-handoff-q")).toBeFocused();
    await more.evaluate((d: HTMLDetailsElement) => (d.open = true));
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    expect(await isOpen()).toBe(true);
    expect(await summaryFocus()).toBe(0);
  });

  test("Escape with a glossary definition shown beside the open +N list hides only the definition", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(pageUrl(KODE, KODE_GLOSS));
    const more = page.locator(".wiki-status-line .wiki-sl-twin-more");
    const summary = more.locator("summary");
    const mark = page.locator(".wiki-article .gl-mark").first();
    const isOpen = () => more.evaluate((d: HTMLDetailsElement) => d.open);
    await summary.click();
    await expect.poll(isOpen).toBe(true);
    await mark.hover();
    await expect(mark.locator(".gl-tip")).toBeVisible();
    // The definition's capture listener is registered first and takes this Escape.
    await page.keyboard.press("Escape");
    await expect(mark.locator(".gl-tip")).toBeHidden();
    expect(await isOpen()).toBe(true);
    // The next Escape is the list's.
    await page.keyboard.press("Escape");
    await expect.poll(isOpen).toBe(false);
    await expect(summary).toBeFocused();
  });

  test("an open +N list refits inside the article pane when the window narrows to phone width", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(pageUrl(KODE, KODE_LONG));
    const more = page.locator(".wiki-status-line .wiki-sl-twin-more");
    const menu = more.locator(".wiki-sl-twin-menu");
    await more.locator("summary").click();
    await expect(menu).toContainText(LONG_TITLE);
    await expect.poll(async () => (await menu.boundingBox())!.width).toBeGreaterThan(400);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await more.evaluate((d: HTMLDetailsElement) => d.open)).toBe(true);
    const fit = () =>
      menu.evaluate((el) => {
        const wrap = document.getElementById("articleWrap")!;
        const r = el.getBoundingClientRect();
        const left = wrap.getBoundingClientRect().left + wrap.clientLeft;
        return { inside: r.left >= left && r.right <= left + wrap.clientWidth, noScroll: wrap.scrollWidth === wrap.clientWidth };
      });
    await expect.poll(fit).toEqual({ inside: true, noScroll: true });
  });

  test("a page with no sister has an empty slot, and navigating to it clears the chip", async ({ page }) => {
    await page.goto(pageUrl(FAG, FAG_OTHER));
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Vedtak og vedtaksdato");
    await expect(page.locator(".wiki-status-line > .wiki-sl-twins")).toBeEmpty();
    await expect(page.locator(".wiki-status-line > .wiki-sl-twins")).toBeHidden();
  });

  test("the read slice links only into a wiki it serves", async () => {
    // Only the kode wiki is served: the fag wiki is not readable, so no link and no twin.
    const one = await apiPage(SLICE_ONE, KODE, KODE_PAGE);
    expect(one.status).toBe(200);
    const oneBody = (await one.json()) as { html: string; twins?: unknown };
    expect(oneBody.html).not.toContain("wiki-xlink");
    expect(oneBody.html).toContain("<code>e2e-fag/wiki/concepts/Årsavregning.md</code>");
    expect(oneBody.twins).toBeUndefined();
    expect((await apiPage(SLICE_ONE, FAG, FAG_PAGE)).status).toBe(404);

    // Both served: the same page links and names its twin.
    const both = await apiPage(SLICE_BOTH, KODE, KODE_PAGE);
    expect(both.status).toBe(200);
    const bothBody = (await both.json()) as { html: string; twins?: { wiki: string; relPath: string; title: string; href: string }[] };
    expect(bothBody.html.match(/class="wiki-xlink"/g)?.length).toBe(2);
    expect(bothBody.twins).toEqual([
      { wiki: FAG, relPath: FAG_PAGE, title: "Årsavregning", href: `/wiki?wiki=${FAG}&relPath=${encodeURIComponent(FAG_PAGE)}` },
    ]);
  });
});
