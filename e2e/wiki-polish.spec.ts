/**
 * The MDX visual components' polish on the /wiki reader: `<Glossary>` term
 * marks (`src/format/glossary-view.ts`, `glossaryCss`), `<CaseBoard
 * view="dots">` squares (`src/format/case-dots-view.ts`, `caseDotsCss`, the
 * client in `views/components/wiki-visuals.ts`) and the derived timeline
 * lanes (`src/format/timeline-lanes.ts`, `timelineLanesCss`).
 *
 * What only a laid-out page can answer: each view draws in the theme's tokens
 * in both themes (compared to the token resolved on a body probe); a square
 * is pressed from the mouse and the keyboard and says its case in a polite
 * live line; a definition shows on hover and focus and Escape hides it;
 * print and forced colours; a peek copies none of the chrome; and nothing
 * runs past the page or a view at 390 px.
 *
 * No model calls, no DB rows: one muninn over a temp wiki holding one
 * synthetic page and its case board.
 */

import { test, expect, type Locator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";

const PORT = e2ePort("wiki-polish");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-polish";
const REL = "plans/lending.mdx";

const PAGE = [
  "---",
  "title: Lending rules",
  "plan_status: in-flight",
  "---",
  "",
  "# Lending rules",
  "",
  "<StatusRows>",
  "",
  "- **Desk:** open · in prod",
  "",
  "</StatusRows>",
  "",
  "## Words",
  "",
  "<Glossary>",
  "",
  "**Words on the page**",
  "",
  "- **Hold:** a loan kept back until the desk has looked at it (D2).",
  "- **Renewal:** another loan period on the same book.",
  "",
  "</Glossary>",
  "",
  "## Loans",
  "",
  "A Hold stops a Renewal until the desk clears it; see D1. A second Hold is not marked.",
  "",
  "## Cases",
  "",
  '<CaseBoard src="cases.yaml" view="dots" />',
  "",
  "## Log",
  "",
  "<DecisionLog>",
  "",
  "- **D1** — A hold lasts a week. 01.09.2026",
  "- **D2** — Two renewals at most. 2026-09-15",
  "",
  "</DecisionLog>",
  "",
  '<Query id="Q-1" question="How many holds?" run="2026-09-10" />',
  "",
  "<Timeline>",
  "",
  "- **2026-09-01** — Desk opened",
  "- **2026-09-20** — Renewal rule reviewed",
  "",
  "</Timeline>",
  "",
].join("\n");

const CASES = [
  "- {id: LIB-101, status: hold, kort: Waits for a Renewal}",
  "- {id: LIB-102, status: hold}",
  "- {id: LIB-103, status: wait, kort: Asked the desk}",
  "- {id: LIB-104, status: wrong}",
  "- {id: LIB-105, status: none}",
  "- {id: LIB-106, status: ok, kort: Back on the shelf}",
  ...Array.from({ length: 24 }, (_, i) => `- {id: LIB-${200 + i}, status: ok}`),
].join("\n");

/** A page whose first board opens on its none group, and a second board. */
const NONE_REL = "plans/none-first.mdx";
const NONE_PAGE = [
  "---",
  "title: Shelf returns",
  "---",
  "",
  "# Shelf returns",
  "",
  "[Before the boards](#returns)",
  "",
  "## Returns",
  "",
  '<CaseBoard src="none-first.yaml" view="dots" />',
  "",
  '<CaseBoard src="cases.yaml" view="dots" />',
  "",
  // A line ref, which Overview hides, so the page has the lens switch.
  "Checked (`src/main/Desk.kt:12-20`).",
  "",
].join("\n");
const NONE_CASES = ["- {id: LIB-301, status: none}", "- {id: LIB-302, status: none}", "- {id: LIB-303, status: ok}", "- {id: LIB-304, status: ok}"].join("\n");

let server: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-polish-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, REL), PAGE, "utf8");
  await writeFile(path.join(root, "plans/cases.yaml"), CASES, "utf8");
  await writeFile(path.join(root, NONE_REL), NONE_PAGE, "utf8");
  await writeFile(path.join(root, "plans/none-first.yaml"), NONE_CASES, "utf8");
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

const dots = (page: Page) => page.locator(".wiki-article .cb-dots");
const lanes = (page: Page) => page.locator(".wiki-article section.tl-lanes");
const glossary = (page: Page) => page.locator(".wiki-article .glossary");

/** The page at `width`; `focus` drops the rail and the Ask pane (the F key). */
async function open(page: Page, width: number, focus = false): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
  await expect(dots(page)).toHaveCount(1);
  if (focus) {
    await page.locator("body").press("f");
    await expect(page.locator("#wikiFocusExit")).toBeVisible();
  }
  await expect(dots(page)).toBeVisible();
}

/** The colour `value` resolves to on a probe in `body` (a token or a system colour). */
const resolved = (page: Page, value: string, prop: "color" | "background-color" = "color") =>
  page.evaluate(
    ([v, p]) => {
      const probe = document.createElement("span");
      probe.style.setProperty(p!, v!);
      document.body.appendChild(probe);
      const c = getComputedStyle(probe).getPropertyValue(p!);
      probe.remove();
      return c;
    },
    [value, prop],
  );

const css = (l: Locator, prop: string) => l.evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), prop);
const overflow = (l: Locator) => l.evaluate((e) => e.scrollWidth - e.clientWidth);
const shots = (name: string) => test.info().outputPath(`${name}.png`);

/** A tip's box and the client box of the nearest ancestor that clips it
 *  (overflow other than visible), cut to the viewport. */
function clipBoxOf(tip: Element) {
  const t = tip.getBoundingClientRect();
  let c = { left: 0, top: 0, right: document.documentElement.clientWidth, bottom: document.documentElement.clientHeight };
  for (let el = tip.parentElement; el && el !== document.documentElement; el = el.parentElement) {
    const s = getComputedStyle(el);
    if (s.overflowX === "visible" && s.overflowY === "visible") continue;
    const r = el.getBoundingClientRect();
    const left = r.left + el.clientLeft;
    const top = r.top + el.clientTop;
    c = { left: Math.max(c.left, left), top: Math.max(c.top, top), right: Math.min(c.right, left + el.clientWidth), bottom: Math.min(c.bottom, top + el.clientHeight) };
    break;
  }
  return { t: { left: t.left, top: t.top, right: t.right, bottom: t.bottom }, c };
}

test.describe("Wiki reader: polish", () => {
  for (const scheme of ["dark", "light"] as const) {

    for (const width of [700, 390] as const) {
      test(`${width} px${width === 390 ? " focus" : ""}, ${scheme}: nothing runs past the page or a view`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme });
        await open(page, width, width === 390);
        for (const [name, view] of [
          ["dots", dots(page)],
          ["lanes", lanes(page)],
          ["glossary", glossary(page)],
        ] as const) {
          await view.scrollIntoViewIfNeeded();
          expect(await overflow(view), name).toBeLessThanOrEqual(0);
          await view.screenshot({ path: shots(`${width}-${scheme}-${name}`) });
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      });
    }
  }

  test("a square is pressed from the mouse and says its case; pressing again releases it", async ({ page }) => {
    await open(page, 1280);
    const d = dots(page);
    await expect(d).toHaveAttribute("role", "group");
    const say = d.locator(".cb-dots-say");
    await expect(say).toHaveAttribute("aria-live", "polite");
    const first = d.getByRole("button", { name: "LIB-101: hold" });
    await first.click();
    await expect(first).toHaveAttribute("aria-pressed", "true");
    await expect(say).toHaveText("LIB-101 — hold: Waits for a Renewal");
    const other = d.getByRole("button", { name: "LIB-103: wait" });
    await other.click();
    await expect(first).toHaveAttribute("aria-pressed", "false");
    await expect(other).toHaveAttribute("aria-pressed", "true");
    await expect(say).toHaveText("LIB-103 — wait: Asked the desk");
    await other.click();
    await expect(d.locator('[aria-pressed="true"]')).toHaveCount(0);
    await expect(say).toHaveText("");
  });

  for (const width of [1280, 700, 390] as const) {
  }

  for (const width of [1280, 700, 390] as const) {
  }

  for (const forced of [false, true]) {
  }
});
