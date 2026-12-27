/**
 * `<Embed src="…" />` in the /wiki reader: a markdown page embedding a standalone
 * `.html` explainer (an archify diagram) inside its own body.
 *
 * What the unit tests cannot reach, and the reason this file exists:
 *
 *  1. **The frame actually loads the file.** `enhanceEmbeds` builds a URL from
 *     three parts — the page's relPath (from the /api/wiki/page payload), the
 *     resolver, and `withWiki` — and `/api/wiki/html` has to answer it. Every
 *     unit test in that chain is green with the chain broken, and the symptom is
 *     a frame showing the reader's 404 text.
 *  2. **The natural naming works.** `post.mdx` beside `post.html` — the shape a
 *     person writes first. Since the rail's grouping PR the `.html` is an
 *     ATTACHMENT of the page rather than a page the index drops, so this spec is
 *     also what pins the embed's own behaviour across that change (the route's
 *     unlisted-html fallback still exists, for the CROSS-folder twin).
 *  3. **Sandbox is on.** The frame carries the explainer view's sandbox and
 *     nothing more.
 *  4. **An escaping src stays a fallback line** — no frame, no request.
 *
 * No model calls. ENV / SPAWN ENV: as every other spec here — `e2eEnv()` keeps
 * this muninn off Telegram/Slack and off the host's instance-profile flags.
 */

import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { EMBED_FRAME_CLASS } from "../src/dashboard/views/components/wiki-embed.ts";

const PORT = e2ePort("wiki-embed");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-embed";
const FRAME = `iframe.${EMBED_FRAME_CLASS}`;

const MARKER = "ARCHIFY-E2E-MARKER-7f3a";
const HTML = `<!doctype html><html><head><title>Arch</title></head><body><h1>${MARKER}</h1><svg width="10" height="10"></svg></body></html>`;

const PAGE_REL = "blogs/2026-09-06-arch.mdx";
const HTML_REL = "blogs/2026-09-06-arch.html";
const PAGE = [
  "---",
  "title: Architecture, embedded",
  "type: blog",
  "---",
  "",
  "# Architecture, embedded",
  "",
  "Prose before.",
  "",
  '<Embed src="./2026-09-06-arch.html" height="500" title="The map" />',
  "",
  "Prose after.",
  "",
].join("\n");

// A page that adapts to the scheme it is given and paints no background, the
// shape that turns unreadable if the frame stays white under a dark scheme.
const ADAPT_REL = "blogs/adapt.mdx";
const ADAPT_HTML_REL = "blogs/adapt.html";
const ADAPT_HTML = `<!doctype html><html><head><meta name="color-scheme" content="light dark"><title>Adapt</title></head><body><p>${MARKER}</p></body></html>`;
// A differently named html is an ordinary explainer entry, opened in the
// explainer frame rather than embedded.
const ADAPT_STANDALONE_REL = "blogs/adapt-standalone.html";
const ADAPT_PAGE = ["---", "title: Adapt", "---", "", '<Embed src="./adapt.html" height="200" />', ""].join("\n");

const ESCAPE_REL = "blogs/escape.mdx";
const ESCAPE_PAGE = ["---", "title: Escape", "---", "", '<Embed src="../../etc/x.html" />', ""].join("\n");

let server: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-embed-"));
  await mkdir(path.join(root, "blogs"), { recursive: true });
  await writeFile(path.join(root, PAGE_REL), PAGE, "utf8");
  await writeFile(path.join(root, HTML_REL), HTML, "utf8");
  await writeFile(path.join(root, ESCAPE_REL), ESCAPE_PAGE, "utf8");
  await writeFile(path.join(root, ADAPT_REL), ADAPT_PAGE, "utf8");
  await writeFile(path.join(root, ADAPT_HTML_REL), ADAPT_HTML, "utf8");
  await writeFile(path.join(root, ADAPT_STANDALONE_REL), ADAPT_HTML, "utf8");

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

test.describe("Wiki reader: <Embed src>", () => {
  test("the same-stem .html is an ATTACHMENT of the page and still embeds", async ({ page }) => {
    // Precondition for the whole spec: the shape under test is the same-folder
    // same-stem pair. Since the rail's grouping PR it is an ATTACHMENT — in the
    // index, folded under its page — where it used to be dropped outright; the
    // embed itself is unchanged either way, which is what the rest asserts.
    const listing = (await (await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`)).json()) as {
      pages?: Array<{ relPath: string; parent?: string; pairedBy?: string }>;
    } | Array<{ relPath: string; parent?: string; pairedBy?: string }>;
    const pages = Array.isArray(listing) ? listing : (listing.pages ?? []);
    expect(pages.map((p) => p.relPath)).toContain(PAGE_REL);
    expect(pages.find((p) => p.relPath === HTML_REL)).toMatchObject({
      parent: PAGE_REL,
      pairedBy: "stem",
    });

    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(PAGE_REL)}`);
    const frame = page.locator(FRAME);
    await expect(frame).toHaveCount(1);
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts allow-popups allow-downloads");
    await expect(frame).toHaveAttribute("title", "The map");
    await expect(frame).toHaveAttribute(
      "src",
      new RegExp(`/api/wiki/html\\?relPath=${encodeURIComponent(HTML_REL).replace(/[.]/g, "\\.")}.*wiki=${WIKI}`),
    );
    expect(await frame.evaluate((el) => (el as HTMLElement).style.height)).toBe("500px");
    // The acceptance: the file's own content is on screen inside the frame.
    await expect(page.frameLocator(FRAME).locator("h1")).toHaveText(MARKER);
    // An "open in new tab" link beside the frame, pointing at the SAME url the
    // frame loads — the standalone viewer, from inside the page that embeds it.
    // (The rail's group is the other way in, since the grouping PR.)
    const open = page.locator(".embed-open");
    await expect(open).toHaveCount(1);
    await expect(open).toHaveAttribute("target", "_blank");
    await expect(open).toHaveAttribute("rel", /noopener/);
    expect(await open.getAttribute("href")).toBe(await frame.getAttribute("src"));
    // A quiet secondary affordance: its colour is the muted token, not the
    // article's external-link blue — compared against the token resolved on a
    // body probe, never a literal (a literal passes against the wrong rule).
    const muted = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--text-muted)";
      document.body.appendChild(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    });
    await expect(open).toHaveCSS("color", muted);
    // The bytes the link opens top-level carry the sandbox the iframe applies.
    const res = await page.request.get(`${BASE}${await open.getAttribute("href")}`);
    expect(res.headers()["content-security-policy"]).toBe("sandbox allow-scripts allow-popups allow-downloads");
    // …and the page around it kept its prose and its fallback line is gone.
    await expect(page.locator(".wiki-article")).toContainText("Prose after.");
    await expect(page.locator(".embed-fallback")).toHaveCount(0);
  });

  test.describe("the frame follows the reader's theme", () => {
    // Both frames, on a light OS and on a dark one: on a light OS a missing
    // Light rule changes nothing, so only the dark OS pins it, and vice versa.
    // Playwright's own scheme emulation stays off (colorScheme: null), because
    // it overrides every frame and would hide what the frame's color-scheme
    // does; the dark OS is Blink's preferredColorScheme setting (0 = dark).
    const CASES = [
      { name: "<Embed> frame", cls: "wiki-embed-frame", rel: ADAPT_REL },
      { name: "explainer frame", cls: "wiki-explainer-frame", rel: ADAPT_STANDALONE_REL },
    ];
    for (const os of ["light", "dark"] as const) {
      for (const c of CASES) {
        test(`${c.name}, ${os} OS: Light and Dark reach the framed page, System leaves it on the OS`, async ({ playwright }) => {
          const browser = await playwright.chromium.launch(
            os === "dark" ? { args: ["--blink-settings=preferredColorScheme=0"] } : {},
          );
          try {
            const page = await (await browser.newContext({ colorScheme: null })).newPage();
            const sel = `iframe.${c.cls}`;
            await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(c.rel)}`);
            await expect(page.frameLocator(sel).locator("p")).toHaveText(MARKER);
            const frame = page.frames().find((f) => f !== page.mainFrame() && f.url().includes("/api/wiki/html"))!;
            const scheme = (f: { evaluate: typeof page.evaluate }) =>
              f.evaluate(() => (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
            expect(await scheme(page.mainFrame())).toBe(os);
            // The frame element's own background: what shows behind the framed
            // page's text when the two share a scheme. When they differ, Chromium
            // paints the framed page's canvas opaque over it, so this is read
            // only under an explicit theme, where they always share one.
            const backdrop = () =>
              page.locator(sel).evaluate((el) => {
                const [r, g, b] = getComputedStyle(el).backgroundColor.match(/\d+/g)!.map(Number);
                return (0.2126 * r! + 0.7152 * g! + 0.0722 * b!) / 255;
              });
            const text = () =>
              frame.evaluate(() => {
                const [r, g, b] = getComputedStyle(document.querySelector("p")!).color.match(/\d+/g)!.map(Number);
                return (0.2126 * r! + 0.7152 * g! + 0.0722 * b!) / 255;
              });
            const setTheme = (t: string | null) =>
              page.evaluate(
                (v) => (v ? document.documentElement.setAttribute("data-theme", v) : document.documentElement.removeAttribute("data-theme")),
                t,
              );

            for (const t of ["dark", "light"] as const) {
              await setTheme(t);
              await expect.poll(() => scheme(frame)).toBe(t);
              // Light text on a dark backdrop, or dark on light: never the same side.
              expect(Math.abs((await text()) - (await backdrop()))).toBeGreaterThan(0.5);
            }
            await setTheme(null);
            await expect.poll(() => scheme(frame)).toBe(os);
          } finally {
            await browser.close();
          }
        });
      }
    }
  });

  test("a src that escapes the root leaves the fallback line and makes no request", async ({ page }) => {
    const requests: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/wiki/html")) requests.push(r.url());
    });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(ESCAPE_REL)}`);
    await expect(page.locator(".embed-fallback")).toHaveText(/Embedded page:/);
    await expect(page.locator(FRAME)).toHaveCount(0);
    expect(requests).toEqual([]);
  });
});
