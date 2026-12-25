/**
 * A `<TryRule>` (a rule with a number to drag, `src/format/try-rule-view.ts`)
 * in the /wiki reader: a real muninn over a throwaway wiki.
 *
 * What a unit test cannot show: a mouse held on the slider, or in the picture,
 * keeps its hold while the picture changes under it; the slider's thumb stands
 * under the picture's own line, from end to end; the keys go through the stops;
 * the table button swaps the tables in, and paper has them; an exported file
 * opened from disk answers the same; nothing pushes the page sideways on a
 * phone; and the words read at 4.5:1 in both themes.
 *
 * With TRY_RULE_SHOTS=<folder> it also writes a screenshot of each page in
 * light and dark at 1440, 1280 and 390 px.
 *
 * Synthetic fixtures only: an invented parcel service and library.
 */

import { test, expect, type Locator, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { paintedContrast } from "./contrast.ts";

const PORT = e2ePort("wiki-try-rule");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const SHOTS = process.env.TRY_RULE_SHOTS;

const table = (head: string, rows: string[]) => [`| ${head} |`, `|${"---|".repeat(head.split("|").length)}`, ...rows.map((r) => `| ${r} |`)].join("\n");
const rule = (title: string, head: string, rows: string[], examples: string, cases: string[]) => `<TryRule title="${title}">\n\n${table(head, rows)}\n\n${table(examples, cases)}\n\n</TryRule>\n`;

const PARCEL = rule(
  "What does the parcel cost?",
  "Name | Rule",
  ["Weight | 0–20 kg", "Price per kg | $3", "Ceiling | $40", "By weight | Price per kg × Weight", "**Postage** | the lower of By weight and Ceiling"],
  "Example | Weight | Postage",
  ["A small box | 5 kg | $15", "A heavy box | 18 kg | $40"],
);
const LOAN = rule(
  "Hva må låneren betale?",
  "Navn | Regel",
  ["Lån | 0–50 000 kr", "Fribeløp | 9 500 kr", "Rente | 7,5 %", "Vanlig rente | Rente × Lån", "40 %-grensen | 40 % × (Lån − Fribeløp), minst 0", "**Å betale** | det laveste av Vanlig rente og 40 %-grensen, rundet ned"],
  "Eksempel | Lån | Rente | Vanlig rente | Å betale",
  ["Middels lån i år | 11 000 kr | | 825 kr | 600 kr", "Stort lån i fjor | 40 000 kr | 7,0 % | 2 800 kr | 2 800 kr", "Stort lån i år | 40 000 kr | | 3 000 kr | 3 000 kr", "Lite lån | 9 000 kr | | | 0 kr"],
);
const LATE = rule("What does a late book cost?", "Name | Rule", ["Days late | 0–60 days", "Fee | $0.50", "**To pay** | Fee × Days late"], "Example | Days late | To pay", ["Ten days | 10 days | $5"]);

const page = (title: string, body: string) => `---\ntitle: ${title}\ntype: note\n---\n\n# ${title}\n\n<Tldr>\n\n**In short:** a number to drag.\n\n</Tldr>\n\n${body}`;
const PAGES: Record<string, string> = {
  "notes/parcel.mdx": page("Parcel", PARCEL),
  "notes/fault.mdx": page("Fault", PARCEL.replace("| $15 |", "| $16 |")),
  "notes/two.mdx": page("Two rules", `${PARCEL}\n## Later\n\n${LATE}`),
  "notes/fold.mdx": page("Fold", `<Fold title="The rule">\n\n${PARCEL}\n</Fold>\n`),
};
const PAGES_NO: Record<string, string> = { "notes/loan.mdx": page("Lån", LOAN) };

let server: ChildProcess | undefined;
let base = "";

test.beforeAll(async ({}, info) => {
  info.setTimeout(90_000);
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-try-rule-"));
  for (const [wiki, pages] of [["en", PAGES], ["no", PAGES_NO]] as const) {
    await mkdir(path.join(base, wiki, "notes"), { recursive: true });
    await writeFile(path.join(base, wiki, ".wiki-reader.json"), JSON.stringify({ language: wiki }), "utf8");
    for (const [rel, text] of Object.entries(pages)) await writeFile(path.join(base, wiki, rel), text, "utf8");
  }
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...e2eEnv(), DASHBOARD_PORT: String(PORT), DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false", WIKI_EXTRA: `e2e-try-en=${base}/en,e2e-try-no=${base}/no` },
    stdio: "ignore",
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/wiki/pages?wiki=e2e-try-no`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (base) await rm(base, { recursive: true, force: true });
});

const wikiOf = (rel: string) => (rel in PAGES_NO ? "e2e-try-no" : "e2e-try-en");
const open = async (p: Page, rel: string) => {
  await p.goto(`${BASE}/wiki?wiki=${wikiOf(rel)}&relPath=${encodeURIComponent(rel)}&lens=all`);
  await expect(p.locator(".wiki-article table").first()).toBeAttached();
};
const ruleAt = (p: Page, title: string) => p.locator(`section.try[aria-label="${title}"]`);
const button = (s: Locator, name: string) => s.getByRole("button", { name, exact: true });
const slider = (s: Locator) => s.getByRole("slider");
/** The number and the answer. The text's hard spaces count as spaces. */
const says = async (s: Locator, x: string, answer: string) => {
  await expect(s.locator("[data-try-x]")).toHaveText(x);
  await expect(s.locator("[data-try-answer]")).toHaveText(answer);
};
const box = async (l: Locator) => (await l.boundingBox())!;
/** Where the dragged number is shown: the middle of the slider's thumb, the picture's line, and the dot. */
const places = (s: Locator) =>
  s.evaluate((el) => {
    const input = el.querySelector<HTMLInputElement>("input.try-slider")!;
    const r = input.getBoundingClientRect();
    const share = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min));
    const shown = el.querySelector(".try-draw:not([hidden])")!;
    const [hair, dot, area] = [".try-hair", ".try-dot", ".try-area"].map((sel) => shown.querySelector(sel)!.getBoundingClientRect());
    return { thumb: r.left + 9 + share * (r.width - 18), hair: hair!.left, dot: dot!.left + dot!.width / 2, left: area!.left, right: area!.right };
  });

test("the slider keeps its hold while the picture changes, and its thumb stands under the picture's line", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 1000 });
  await open(p, "notes/parcel.mdx");
  const s = ruleAt(p, "What does the parcel cost?");
  await says(s, "5 kg", "$15");
  await s.scrollIntoViewIfNeeded();
  const r = await box(slider(s));
  const at = (share: number) => r.x + 9 + share * (r.width - 18);
  await p.mouse.move(at(0.25), r.y + r.height / 2);
  await p.mouse.down();
  // Seen on the way, so one jump at the end does not pass.
  for (const [share, x, answer] of [[0.4, "8 kg", "$24"], [0.65, "13 kg", "$39"], [0.7, "14 kg", "$40"], [1, "20 kg", "$40"], [0.5, "10 kg", "$30"], [0, "0 kg", "$0"], [0.6, "12 kg", "$36"]] as const) {
    await p.mouse.move(at(share), r.y + r.height / 2, { steps: 4 });
    await says(s, x, answer);
    const m = await places(s);
    expect(Math.abs(m.thumb - m.hair)).toBeLessThan(1.5);
    expect(Math.abs(m.dot - m.hair)).toBeLessThan(1.5);
    expect(Math.abs(m.hair - (m.left + share * (m.right - m.left)))).toBeLessThan(1.5);
  }
  await p.mouse.up();
  await p.mouse.move(at(0.1), r.y + r.height / 2);
  await says(s, "12 kg", "$36");
  await expect(s.locator(".try-why")).toHaveText("By weight decides: $3 × 12 kg. Ceiling would have given $40.");
});

test("a drag in the picture does the same, also outside it, until the button is let go", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 1000 });
  await open(p, "notes/two.mdx");
  const s = ruleAt(p, "What does the parcel cost?");
  await s.scrollIntoViewIfNeeded();
  const r = await box(s.locator(".try-area"));
  const to = (share: number, down = 0.5) => p.mouse.move(r.x + share * r.width, r.y + down * r.height, { steps: 5 });
  await to(0.2);
  await says(s, "5 kg", "$15");
  await p.mouse.down();
  await says(s, "4 kg", "$12");
  await to(0.9);
  await says(s, "18 kg", "$40");
  await expect(s.locator(".try-name.try-now")).toHaveText("Ceiling");
  await to(0.5, 1.6);
  await says(s, "10 kg", "$30");
  await to(1.2);
  await says(s, "20 kg", "$40");
  await p.mouse.up();
  await to(0.1);
  await says(s, "20 kg", "$40");
  // The other rule on the page stood still, and the drag marked no text.
  await says(ruleAt(p, "What does a late book cost?"), "10 days", "$5");
  expect(await p.evaluate(() => getSelection()!.toString())).toBe("");
});

test("the slider has a name and a spoken value, and the keys move it", async ({ page: p }) => {
  await open(p, "notes/parcel.mdx");
  const s = ruleAt(p, "What does the parcel cost?");
  await expect(slider(s)).toHaveAccessibleName("Weight");
  await slider(s).focus();
  for (const [key, x, answer] of [["ArrowRight", "6 kg", "$18"], ["ArrowLeft", "5 kg", "$15"], ["PageUp", "7 kg", "$21"], ["End", "20 kg", "$40"], ["Home", "0 kg", "$0"]] as const) {
    await p.keyboard.press(key);
    await says(s, x, answer);
    expect((await slider(s).getAttribute("aria-valuetext"))!.replaceAll("\u00a0", " ")).toBe(`${x}, Postage ${answer}`);
  }
  await expect(slider(s)).toHaveCSS("outline-style", "solid");
  await p.keyboard.press("Tab");
  await expect(button(s, "A small box")).toBeFocused();
  await p.keyboard.press("Tab");
  await p.keyboard.press("Enter");
  await says(s, "18 kg", "$40");
  // Past the examples the next stop is no link or button in the hidden tables.
  await p.keyboard.press("Tab");
  expect(await s.evaluate((el) => el.contains(document.activeElement))).toBe(false);
});

test("in Norwegian, an example with its own rate is named for as long as it is in use", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 1000 });
  await open(p, "notes/loan.mdx");
  const s = ruleAt(p, "Hva må låneren betale?");
  await says(s, "11 000 kr", "600 kr");
  await expect(s.locator(".try-note")).toBeHidden();
  await button(s, "Stort lån i fjor").click();
  await says(s, "40 000 kr", "2 800 kr");
  await expect(s.locator("[data-try-changed]")).toHaveText("med Rente 7,0 %, som i «Stort lån i fjor»");
  await expect(s.locator(".try-why")).toHaveText("Vanlig rente bestemmer: 7,0 % × 40 000 kr. 40 %-grensen ville gitt 12 200 kr.");
  await slider(s).focus();
  await p.keyboard.press("ArrowRight");
  await says(s, "40 200 kr", "2 814 kr");
  await expect(s.locator(".try-note")).toBeVisible();
  await expect(s.locator(".vc-table td", { hasText: "7,5 %" })).toHaveCount(1);
  await button(s, "Bruk regelens egne tall").click();
  await says(s, "40 200 kr", "3 015 kr");
  await expect(s.locator(".try-note")).toBeHidden();
  await expect(slider(s)).toBeFocused();
});

test("the table button swaps the picture and the two tables, and paper has the tables", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 1000 });
  await open(p, "notes/parcel.mdx");
  const s = ruleAt(p, "What does the parcel cost?");
  await expect(s.locator(".vc-table")).toHaveCSS("visibility", "hidden");
  await button(s, "Table").click();
  await expect(s.locator("table:visible")).toHaveCount(2);
  await expect(s.locator(":is(.try-area, input, .try-say):visible")).toHaveCount(0);
  await button(s, "Drawing").click();
  await expect(s.locator(".try-area:visible")).toHaveCount(1);
  await says(s, "5 kg", "$15");
  await p.emulateMedia({ media: "print" });
  await expect(s.locator("table:visible")).toHaveCount(2);
  await expect(s.locator("table").first()).toHaveCSS("visibility", "visible");
  await expect(s.locator(".try-area:visible")).toHaveCount(0);
});

test("a rule with a fault is its title, its two tables and why", async ({ page: p }) => {
  await open(p, "notes/fault.mdx");
  await expect(p.locator("section.try")).toHaveCount(0);
  await expect(p.locator(".wiki-article table:visible")).toHaveCount(2);
  await expect(p.locator(".try-title")).toHaveText("What does the parcel cost?");
  await expect(p.locator(".try-fault")).toHaveText("Not drawn: the example «A small box» says «Postage» is $16, and the rule gives $15.");
});

test("without the page's script the picture stands at the first example, over the two tables", async ({ page: p }) => {
  await open(p, "notes/parcel.mdx");
  await p.evaluate(() => document.documentElement.classList.remove("try-js"));
  const s = ruleAt(p, "What does the parcel cost?");
  await expect(s.locator(":is(button, input):visible")).toHaveCount(0);
  await expect(s.locator(".try-why:visible")).toHaveText("By weight decides: $3 × 5 kg. Ceiling would have given $40.");
  await expect(s.locator("table:visible")).toHaveCount(2);
  expect((await box(s.locator(".vc-table"))).height).toBeGreaterThan(100);
});

test("the exported file, opened from disk, has a slider and examples that work, and its two tables with scripts off", async ({ page: p, browser }) => {
  test.setTimeout(90_000);
  const out = path.join(base, "loan.html");
  const run = spawnSync("bun", ["--no-env-file", "scripts/wiki-export-html.ts", "e2e-try-no", "notes/loan.mdx", out, "--base", BASE, "--lens", "all"], { cwd: REPO_ROOT, encoding: "utf8" });
  expect(run.status, run.stderr + run.stdout).toBe(0);
  await p.setViewportSize({ width: 1440, height: 1000 });
  await p.goto(pathToFileURL(out).href);
  const s = ruleAt(p, "Hva må låneren betale?");
  await says(s, "11 000 kr", "600 kr");
  expect((await box(s.locator(".vc-table"))).height).toBeLessThan(2);
  await expect(s.locator(".try-area:visible")).toHaveCount(1);
  await s.scrollIntoViewIfNeeded();
  const r = await box(s.locator(".try-draw:not([hidden]) .try-area"));
  await p.mouse.move(r.x + r.width * 0.5, r.y + 40);
  await p.mouse.down();
  await p.mouse.move(r.x + r.width * 0.8, r.y + 40, { steps: 6 });
  await says(s, "40 000 kr", "3 000 kr");
  await p.mouse.up();
  await button(s, "Stort lån i fjor").click();
  await says(s, "40 000 kr", "2 800 kr");
  await expect(s.locator(".try-draw:visible")).toHaveCount(1);
  const m = await places(s);
  expect(Math.abs(m.thumb - m.hair)).toBeLessThan(1.5);
  await button(s, "Tabell").click();
  await expect(s.locator("table:visible")).toHaveCount(2);
  const still = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1440, height: 1000 } });
  try {
    const q = await still.newPage();
    await q.goto(pathToFileURL(out).href);
    const off = ruleAt(q, "Hva må låneren betale?");
    await expect(off.locator(":is(button, input):visible")).toHaveCount(0);
    await expect(off.locator("table")).toHaveCount(2);
    // A clipped table counts as visible: its frame has to have a size too.
    for (const t of await off.locator("table").all()) await expect(t).toBeVisible();
    expect((await box(off.locator(".vc-table"))).height).toBeGreaterThan(100);
  } finally {
    await still.close();
  }
  if (SHOTS) {
    await button(s, "Tegning").click();
    await p.screenshot({ path: path.join(SHOTS, "exported-1440.png"), fullPage: true });
  }
});

for (const width of [1440, 1280, 390]) {
  test(`at ${width} px nothing goes sideways, no two texts of the picture touch, and a drag works`, async ({ page: p }) => {
    await p.setViewportSize({ width, height: 900 });
    for (const [rel, title] of [["notes/parcel.mdx", "What does the parcel cost?"], ["notes/loan.mdx", "Hva må låneren betale?"], ["notes/fold.mdx", "What does the parcel cost?"]] as const) {
      await open(p, rel);
      const s = ruleAt(p, title);
      await s.evaluate((el) => el.closest("details")?.setAttribute("open", ""));
      const got = await s.evaluate((el) => {
        const root = document.documentElement;
        const frame = el.getBoundingClientRect();
        const texts = [...el.querySelectorAll<HTMLElement>(".try-draw:not([hidden]) :is(.try-name, .try-side span, .try-under span, .try-ends span)")].filter((t) => t.textContent && t.offsetWidth > 0);
        const boxes = texts.map((t) => {
          const range = document.createRange();
          range.selectNodeContents(t);
          return { text: t.textContent!, r: range.getBoundingClientRect() };
        });
        const touch = boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.r.left < b.r.right && b.r.left < a.r.right && a.r.top + 1 < b.r.bottom && b.r.top + 1 < a.r.bottom).map((b) => `${a.text} / ${b.text}`));
        return { sideways: root.scrollWidth - root.clientWidth, article: document.querySelector("#articleWrap")!.scrollWidth - document.querySelector("#articleWrap")!.clientWidth, outside: boxes.filter(({ r }) => r.left < frame.left || r.right > frame.right).map((b) => b.text), touch };
      });
      expect(got, rel).toEqual({ sideways: 0, article: 0, outside: [], touch: [] });
      await s.locator(".try-area:visible").scrollIntoViewIfNeeded();
      const r = await box(s.locator(".try-area:visible"));
      await p.mouse.move(r.x + 2, r.y + 20);
      await p.mouse.down();
      // The sentence over the picture gets longer and shorter: the picture stays under the hand.
      const tops = new Set<number>();
      for (let i = 1; i <= 20; i++) {
        await p.mouse.move(r.x + (r.width * i) / 20, r.y + 20);
        tops.add(await s.locator(".try-area:visible").evaluate((el) => Math.round(el.getBoundingClientRect().top)));
      }
      await p.mouse.up();
      expect([...tops], rel).toHaveLength(1);
      expect(await slider(s).inputValue()).toBe(rel === "notes/loan.mdx" ? "50000" : "20");
    }
  });
}

for (const scheme of ["light", "dark"] as const) {
  test(`words read at 4.5:1, ${scheme}`, async ({ page: p }) => {
    await p.emulateMedia({ colorScheme: scheme });
    await p.setViewportSize({ width: 1440, height: 1000 });
    await open(p, "notes/loan.mdx");
    const s = ruleAt(p, "Hva må låneren betale?");
    await button(s, "Stort lån i fjor").click();
    const shown = s.locator('[data-try-set="1"]');
    for (const words of [s.locator(".try-big"), s.locator(".try-why"), s.locator("[data-try-changed]"), button(s, "Bruk regelens egne tall"), shown.locator(".try-name.try-now"), shown.locator(".try-side span").first(), shown.locator(".try-under span").first(), shown.locator(".try-ends span").first(), s.locator(".try-range span"), button(s, "Stort lån i fjor"), button(s, "Lite lån")]) {
      expect(await paintedContrast(words), String(words)).toBeGreaterThanOrEqual(4.5);
    }
    await open(p, "notes/fault.mdx");
    expect(await paintedContrast(p.locator(".try-fault"))).toBeGreaterThanOrEqual(4.5);
  });
}

// Not `test.skip`: CI fails on a skip that e2e/ci-expected-skips.txt does not list.
if (SHOTS) test("screenshots", async ({ page: p }) => {
  test.setTimeout(120_000);
  for (const colorScheme of ["light", "dark"] as const) {
    await p.emulateMedia({ colorScheme });
    for (const width of [1440, 1280, 390]) {
      await p.setViewportSize({ width, height: width === 390 ? 1300 : 900 });
      for (const rel of [...Object.keys(PAGES), ...Object.keys(PAGES_NO)]) {
        await open(p, rel);
        await p.evaluate(() => document.querySelectorAll(".fold").forEach((d) => d.setAttribute("open", "")));
        if (rel === "notes/loan.mdx") await button(p.locator("section.try"), "Stort lån i fjor").click();
        await p.screenshot({ path: path.join(SHOTS, `${path.basename(rel, ".mdx")}-${colorScheme}-${width}.png`) });
      }
    }
  }
});
