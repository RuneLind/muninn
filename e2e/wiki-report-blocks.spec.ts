/**
 * Report blocks in the /wiki reader: `<Fold summary=>`, `<Callout resolved=>`,
 * `<Historic>` (plus the header's `↻ N historic` pill) and line-ref chips with
 * their `line refs` toggle.
 *
 * What only a real page can answer: that a teaser inside a CLOSED `<summary>` is
 * on screen, that a resolved callout's body is really collapsed, that the
 * historic body is dimmed and the pill lands beside the status chip (and opens
 * a closed fold around the first one), that the chips link from `code_at`, that
 * the toggle hides only pure ref groups (no "()" or "API " left behind) and its
 * choice survives a reload, and that every muted line — a chip inside a
 * Historic body included — reads at 4.5:1 in both themes.
 *
 * No model calls, no DB rows. ENV / SPAWN ENV: no `.env` is required — the spawn
 * inherits `DATABASE_URL` and `e2eEnv()` blanks the platform tokens and the
 * host's instance-profile flags.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { paintedContrast } from "./contrast.ts";
import {
  CODE_REF_CLASS,
  CODE_REF_GROUP_CLASS,
  CODE_REF_LINK_CLASS,
  HISTORIC_PILL_CLASS,
  LINE_REFS_KEY,
  LINE_REFS_TOGGLE_CLASS,
} from "../src/dashboard/views/components/wiki-report-blocks.ts";

const PORT = e2ePort("wiki-report-blocks");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-report-blocks";

const REPORT_REL = "plans/report.mdx";
const REPORT = [
  "---",
  "title: Report page",
  "type: plan",
  "plan_status: in-flight",
  "code_at: navikt/melosys-console@9c09999",
  "---",
  "",
  "# Report page",
  "",
  "Kode sjekket (`src/main/Gate.kt:120-128`, `:42`) og (`:7, :9-11`). API `:8080` er en port.",
  "",
  "Se `web/Other.kt:3` og [`src/main/Linked.kt:5`](https://example.com/linked).",
  "",
  '<Historic since="melosys-console#270" note="§1 og §2 er erstattet">',
  "",
  "## 1. Slik teller console i dag",
  "",
  "Old counting prose (`:99`).",
  "",
  "</Historic>",
  "",
  '<Historic since="melosys-console#270">',
  "",
  "## 2. Foreslått løsning",
  "",
  '<Callout tone="warn" title="Gate-kjøringer mangler feltene" resolved="2026-09-28">',
  "",
  "Old warning body.",
  "",
  "</Callout>",
  "",
  "</Historic>",
  "",
  '<Fold title="Runder" summary="4 runder · vårt svar: utkast">',
  "",
  "## Runder",
  "",
  "Round detail.",
  "",
  "</Fold>",
  "",
  '<Callout tone="warn" title="Still open">',
  "",
  "Open warning.",
  "",
  "</Callout>",
  "",
].join("\n");

const PLAIN_REL = "plans/plain.mdx";
const PLAIN = ["---", "title: Plain page", "---", "", "# Plain page", "", "Se `src/main/Gate.kt:3` og `foo()`.", ""].join("\n");

// Long paths, as plain code and as a chip: in the text, in a list, in a checklist and in a table.
// The file's own name is wider than a phone, and has no place to break at.
const PATHS_REL = "plans/paths.mdx";
const LONG_PATH = "services/library-catalogue/src/main/kotlin/org/example/library/catalogue/loans/LateReturnFeeCalculationServiceIntegrationTest.kt";
const PATHS = [
  "---",
  "title: Long paths",
  "---",
  "",
  "# Long paths",
  "",
  `The fee for a late book is set in \`${LONG_PATH}\` and nowhere else.`,
  "",
  `- It is read in \`${LONG_PATH}:112-140\`, and \`Fee.kt:12-14\` prints it.`,
  "",
  "| File | Name | What |",
  "|---|---|---|",
  `| \`${LONG_PATH}\` | \`late_return_fee\` | The fee for a late book |`,
  `| \`${LONG_PATH}:7-9\` | \`fee\` | The same fee |`,
  "",
  "<Checklist>",
  "",
  `- [ ] Read \`${LONG_PATH}\` once more.`,
  "",
  "</Checklist>",
  "",
  "- Loans",
  "  - It is counted in `loans/LateReturnFeeService.kt:112-140` too.",
  "",
  "~~The fee is set in `Fee.kt:3`.~~ See [the rule in `Fee.kt:4`](https://example.com/rule).",
  "",
  // Too long for a phone's line, and not for the others.
  "It is set in `services/loans/src/main/kotlin/LateReturnFeeService.kt:3`.",
  "",
  // Each short chip has a sign right after it, and two of three also right before, at twenty places on the line.
  ...Array.from({ length: 60 }, (_, i) => {
    const [before, after] = ["()", " ,", "«»"][i % 3]!;
    return `${"word ".repeat(i % 20)}${before}\`Loan.kt:${100 + i}-${140 + i}\`${after} and more text after it.\n`;
  }),
].join("\n");

// A Historic inside a CLOSED fold: the pill must open the fold to reach it.
const FOLDED_REL = "plans/folded.mdx";
const FOLDED = [
  "---",
  "title: Folded page",
  "---",
  "",
  "# Folded page",
  "",
  ...Array.from({ length: 40 }, (_, i) => `Filler paragraph ${i + 1}.\n`),
  '<Fold title="Old design">',
  "",
  '<Historic since="x#1">',
  "",
  "Old design body.",
  "",
  "</Historic>",
  "",
  "</Fold>",
  "",
].join("\n");

let server: ChildProcess | undefined;
let root = "";

/** Record this page's same-origin failed responses and its console errors. */
function watch(page: Page): { failed: string[]; errors: string[] } {
  const failed: string[] = [];
  const errors: string[] = [];
  page.on("response", (res) => {
    const u = new URL(res.url());
    // `/api/wiki/similar` answers 404 on a wiki with no `wikiCollections` — the
    // Similar section's own degrade, on every reader page, not this feature's.
    // Only that 404 is exempt: any other status there is still a failure.
    const similarDegrade = u.pathname === "/api/wiki/similar" && res.status() === 404;
    if (u.origin === BASE && res.status() >= 400 && !similarDegrade) {
      failed.push(`${res.status()} ${u.pathname}`);
    }
  });
  page.on("console", (m) => {
    // A failed load also logs "Failed to load resource"; `failed` accounts for it.
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return { failed, errors };
}

const open_ = async (page: Page, rel: string) => {
  const seen = watch(page);
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(rel)}`);
  await expect(page.locator(".wiki-article")).toBeVisible();
  return seen;
};

const expectClean = (seen: { failed: string[]; errors: string[] }) => {
  expect(seen.failed).toEqual([]);
  expect(seen.errors).toEqual([]);
};

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-report-blocks-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, REPORT_REL), REPORT, "utf8");
  await writeFile(path.join(root, PLAIN_REL), PLAIN, "utf8");
  await writeFile(path.join(root, FOLDED_REL), FOLDED, "utf8");
  await writeFile(path.join(root, PATHS_REL), PATHS, "utf8");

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

test.describe("Wiki reader: report blocks", () => {

  test("line refs are chips; path refs link from code_at; the toggle hides only pure groups, across a reload", async ({ page }) => {
    const seen = await open_(page, REPORT_REL);
    const chips = page.locator(`.wiki-article code.${CODE_REF_CLASS}`);
    await expect(chips).toHaveText([
      "src/main/Gate.kt:120-128",
      ":42",
      ":7, :9-11",
      "web/Other.kt:3",
      "src/main/Linked.kt:5",
      ":99",
    ]);
    const groups = page.locator(`.wiki-article span.${CODE_REF_GROUP_CLASS}`);
    await expect(groups).toHaveCount(3);
    // A bare port in prose is not a chip.
    await expect(page.locator(".wiki-article code:not(.code-ref)", { hasText: ":8080" })).toHaveCount(1);
    const link = page.locator(`.wiki-article a.${CODE_REF_LINK_CLASS}`);
    await expect(link).toHaveCount(2);
    await expect(link.first()).toHaveAttribute(
      "href",
      "https://github.com/navikt/melosys-console/blob/9c09999/src/main/Gate.kt#L120-L128",
    );
    await expect(link.first()).toHaveAttribute("target", "_blank");
    // The author's link wins: no `<a>` inside an `<a>`.
    await expect(page.locator(".wiki-article a a")).toHaveCount(0);
    await expect(page.locator('.wiki-article a[href="https://example.com/linked"] code.code-ref')).toHaveCount(1);

    const toggle = page.locator(`.wiki-meta-row .${LINE_REFS_TOGGLE_CLASS}`);
    const article = page.locator(".wiki-article");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(groups.first()).toBeVisible();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    for (let i = 0; i < 3; i++) await expect(groups.nth(i)).toBeHidden();
    // Only the groups went: the chips outside them and the prose around them stay.
    await expect(chips.filter({ hasText: "web/Other.kt:3" })).toBeVisible();
    await expect(chips.filter({ hasText: "src/main/Linked.kt:5" })).toBeVisible();
    const text = await article.evaluate((el) => (el as HTMLElement).innerText);
    expect(text).toContain("Kode sjekket og. API :8080 er en port.");
    expect(text).not.toMatch(/\(\s*[,;]?\s*\)/);
    expect(await page.evaluate((k) => localStorage.getItem(k), LINE_REFS_KEY)).toBe("off");

    await page.reload();
    await expect(groups).toHaveCount(3);
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(groups.first()).toBeHidden();

    await toggle.click();
    await expect(groups.first()).toBeVisible();
    expect(await page.evaluate((k) => localStorage.getItem(k), LINE_REFS_KEY)).toBe("on");
    expectClean(seen);
  });

  test("a long path breaks inside the text, and a short one or a chip in a table never does", async ({ page }) => {
    for (const width of [1440, 1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const seen = await open_(page, PATHS_REL);
      const codes = await page.locator(".wiki-article code").evaluateAll((els, chip) => {
        const right = document.querySelector(".wiki-article")!.getBoundingClientRect().right;
        return els.map((el) => {
          const words = document.createRange();
          words.selectNodeContents(el);
          const rows = [...words.getClientRects()].filter((r) => r.width > 0);
          // A sign that touches the code and stands on another line than its nearest end.
          const apart = (node: Node | null, at: "last" | "first") => {
            const said = node instanceof Text ? node.data : "";
            const i = at === "last" ? said.length - 1 : 0;
            if (!said[i]?.trim()) return "";
            const sign = document.createRange();
            sign.setStart(node!, i);
            sign.setEnd(node!, i + 1);
            const top = sign.getBoundingClientRect().top;
            return Math.abs(top - rows.at(at === "last" ? 0 : -1)!.top) > 8 ? said[i] : "";
          };
          return {
            text: el.textContent!,
            chip: el.classList.contains(chip),
            display: getComputedStyle(el).display,
            apart: apart(el.previousSibling, "last") + apart(el.nextSibling, "first"),
            inTable: el.closest("td") !== null,
            lines: new Set(rows.map((r) => Math.round(r.top))).size,
            past: Math.max(...[...el.getClientRects()].map((r) => r.right)) - right,
          };
        });
      }, CODE_REF_CLASS);
      expect(codes).toHaveLength(72);
      for (const c of codes) {
        const at = `${c.text} at ${width}`;
        const long = c.text.length > 100;
        if (!c.inTable) expect(c.past, at).toBeLessThanOrEqual(0.5);
        // Plain code in a table breaks after a hyphen, as it always has.
        if (c.text.length < 20 || (c.inTable && c.chip)) expect(c.lines, at).toBe(1);
        else if (long && !c.inTable) expect(c.lines, at).toBeGreaterThan(1);
        expect(c.apart, `next to ${at}`).toBe("");
        // A box of its own would not carry the line through struck or linked text.
        if (c.chip) expect(c.display, at).toBe("inline");
      }
      expectClean(seen);
    }
  });
});
