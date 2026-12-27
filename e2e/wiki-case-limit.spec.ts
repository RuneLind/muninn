/**
 * `<CaseBoard view="limit">` in the /wiki reader (`src/format/case-limit-view.ts`,
 * the client in `views/components/wiki-case-picture.ts`): a real muninn over a
 * throwaway wiki.
 *
 * What a unit test cannot show: the line follows a real drag and the slider's
 * arrow keys, and each mark over it has a ring; the picture keeps its place at
 * every stop, also in a page scrolled to its end, and leaves no room in it
 * that nobody needs; long labels, units and
 * axis numbers stay inside it; a mark opens its
 * case and never moves the line; no mark covers another; nothing runs past the
 * page at 1440, 1280 and 390 px in either theme, and the words read at 4.5:1;
 * print keeps the picture; and the exported file works opened from disk.
 *
 * Synthetic fixtures only: an invented library.
 */

import { test, expect, type Locator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { paintedContrast } from "./contrast.ts";

const PORT = e2ePort("wiki-case-limit");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-case-limit";
const WIKI_NO = "e2e-case-limit-no";

const LABELS = 'labels="ok:came back in time,wrong:came back late,wait:still out"';
const DAYS: [number, string][] = [
  [2, "ok"], [3, "ok"], [5, "ok"], [5, "ok"], [5, "wrong"], [8, "ok"], [9, "ok"], [9, "ok"], [12, "ok"], [13, "ok"], [14, "ok"], [14, "ok"],
  [15, "wrong"], [18, "wait"], [21, "wrong"], [40, "wait"],
];
const LOANS = [
  ...DAYS.map(([d, s], i) => `- {id: LIB-${100 + i}, status: ${s}, days: ${d}, kort: Shelf ${i + 1}}`),
  "- {id: LIB-200, status: ok, kort: Nobody wrote the day down}",
  '- {id: LIB-201, status: hold, days: "7"}',
].join("\n");
const PILE = [
  ...Array.from({ length: 120 }, (_, i) => `- {id: P-${i}, status: ${i % 9 ? "ok" : "wrong"}, hours: ${(i % 24) / 24}}`),
  ...Array.from({ length: 30 }, (_, i) => `- {id: Q-${i}, status: ${i % 4 ? "ok" : "wrong"}, hours: ${(1 + i * 1.27).toFixed(2)}}`),
].join("\n");
/** One loan far away from the rest, in hours. */
const FAR = [0.5, 1.5, 2.5, 3.5, 4.5, 300.5].map((h, i) => `- {id: LIB-${i + 1}, status: ok, hours: ${h}}`).join("\n");
/** 150 loans over 60 days, 100 of them on time and 12 or 13 in each other status: the counts go from one digit to two and three. */
const MANY = Array.from({ length: 150 }, (_, i) => `- {id: M-${i}, status: ${["wrong", "wait", "hold", "none"][i % 12] ?? "ok"}, days: ${(i * i) % 61}}`).join("\n");
/** 100 loans on one value, and single ones around it. */
const TOWER = [
  ...Array.from({ length: 100 }, (_, i) => `- {id: T-${i}, status: ${i % 5 ? "ok" : "wrong"}, days: 20}`),
  ...[2, 9, 19, 21, 22, 30, 40].map((d, i) => `- {id: S-${i}, status: ${i % 2 ? "wait" : "wrong"}, days: ${d}}`),
].join("\n");
const LONG_LABEL = "came back in time after the very first reminder was sent out";
const LONG_WORD = "interlibraryloanreturnedafterthereminder";
const LONG_UNIT = "working days since the notice above";
const page = (title: string, body: string) => `---\ntitle: ${title}\ntype: note\n---\n\n# ${title}\n\n[The boards](#boards)\n\n## Boards\n\n${body}\n`;
/** The number 22 beside an id, a label, a unit and a short text, each written from left to right or from right to left. */
const RTL = [
  { id: "مرحبا بالعالم", late: "22 or later", unit: "days", kort: "7 shelves" },
  { id: "LIB-9", late: "متأخر", unit: "days", kort: "7 shelves" },
  { id: "مرحبا بالعالم", late: "متأخر", unit: "أيام", kort: "رف 7" },
  { id: "שלום עולם", late: "22 or later", unit: "days", kort: "7 shelves" },
  { id: "LIB-9", late: "באיחור", unit: "days", kort: "7 shelves" },
  { id: "שלום עולם", late: "באיחור", unit: "ימים", kort: "מדף 7" },
  // No letter from right to left: the mark, an override and an isolate left open, signs and digits.
  { id: "LIB-9\u200f", late: "9 late", unit: "\ufdfc", kort: "7 shelves\u200f" },
  { id: "LIB-9\u202eb", late: "late\u202e 7", unit: "days\u202b", kort: "7\u202e shelves" },
  { id: "LIB\u2067 9", late: "\u07c1\u07c2", unit: "\u060b", kort: "\u0663 shelves" },
];
const rtlBoard = ({ late, unit }: (typeof RTL)[number], i: number) =>
  ["limit", "dots"].map((view) => `<CaseBoard src="rtl-${i}.yaml" view="${view}" ${view === "limit" ? `number="days" limit="14" unit="${unit}" ` : ""}labels="wrong:${late}" />`).join("\n\n");
const LOANS_BOARD = `<CaseBoard src="loans.yaml" view="limit" number="days" limit="14" unit="days" ${LABELS} />`;
const FILES: Record<string, string> = {
  "loans.yaml": LOANS,
  "pile.yaml": PILE,
  "far.yaml": FAR,
  "far.mdx": page("Far", `<CaseBoard src="far.yaml" view="limit" number="hours" limit="5" unit="hours" ${LABELS} />`),
  "loans.mdx": page("Loans", `<CaseBoard src="loans.yaml" view="limit" number="days" limit="14" unit="days" ${LABELS} />`),
  "pile.mdx": page("Pile", `<CaseBoard src="pile.yaml" view="limit" number="hours" limit="2.5" unit="hours" ${LABELS} />`),
  "many.yaml": MANY,
  "many.mdx": page("Many", `<CaseBoard src="many.yaml" view="limit" number="days" limit="14" unit="days" labels="ok:came back in time,wrong:came back late,wait:still out,hold:on hold,none:lost" />`),
  "tower.yaml": TOWER,
  "tower.mdx": page("Tower", `<CaseBoard src="tower.yaml" view="limit" number="days" limit="19" unit="days" ${LABELS} />`),
  "long.mdx": page("Long", `<CaseBoard src="loans.yaml" view="limit" number="days" limit="14" unit="${LONG_UNIT}" labels="ok:${LONG_LABEL},wrong:${LONG_WORD},wait:still out" />`),
  "word.mdx": page("Word", `<CaseBoard src="loans.yaml" view="limit" number="days" limit="14" unit="${LONG_WORD}${LONG_WORD}" ${LABELS} />`),
  // The highest number has many digits: few numbers fit under the axis.
  "decimals.yaml": [3.2, 12.5, 20.1, 41.234567].map((h, i) => `- {id: LIB-${i + 1}, status: ok, hours: ${h}}`).join("\n"),
  "nine.yaml": [120, 90_000_000, 450_000_000].map((h, i) => `- {id: LIB-${i + 1}, status: ok, hours: ${h}}`).join("\n"),
  "widest.yaml": [-999_999_999.123456, -999_999_999.123455, -999_999_998.654321].map((h, i) => `- {id: LIB-${i + 1}, status: ok, hours: ${h}}`).join("\n"),
  "axis.mdx": page("Axis", [["decimals", 14], ["nine", 14], ["widest", -999_999_999]].map(([f, limit]) => `<CaseBoard src="${f}.yaml" view="limit" number="hours" limit="${limit}" />`).concat('<CaseBoard src="loans.yaml" view="limit" number="days" limit="14" />').join("\n\n")),
  "below.mdx": page("Below", `<CaseBoard src="loans.yaml" view="limit" number="days" limit="14" unit="days" ${LABELS} />\n\n${"The shelf is counted again every spring.\n\n".repeat(60)}`),
  ...Object.fromEntries(RTL.map(({ id, kort }, i) => [`rtl-${i}.yaml`, `- {id: ${id}, status: wrong, days: 22, kort: ${kort}}\n- {id: LIB-1, status: ok, days: 3}\n- {id: LIB-2, status: ok, days: 5}\n`])),
  "rtl.mdx": page("Right to left", RTL.map(rtlBoard).join("\n\n")),
  // 4, 10, 16 and 150 loans over the line at 0, and none at 40.
  ...Object.fromEntries([4, 10, 16, 150].map((n) => [`stand-${n}.yaml`, Array.from({ length: n }, (_, i) => `- {id: S-${i}, status: ${i % 3 ? "ok" : "wrong"}, days: ${1 + Math.round((i * 39) / (n - 1))}}`).join("\n")])),
  "stand.mdx": page("Stand", [4, 10, 16, 150].map((n) => `<CaseBoard src="stand-${n}.yaml" view="limit" number="days" limit="14" unit="days" />`).join("\n\n")),
  "in-fold.mdx": page("In a fold", `<Fold title="The loans" open="true">\n\n${LOANS_BOARD}\n\n</Fold>`),
  "in-callout.mdx": page("In a callout", `<Callout type="info">\n\n${LOANS_BOARD}\n\n</Callout>`),
  "in-tldr.mdx": page("In a summary", `<Tldr>\n\nThe loans of the spring.\n\n${LOANS_BOARD}\n\n</Tldr>`),
  "next.mdx": page("Next", `See [[far|the other shelf]].\n\n${LOANS_BOARD}`),
  "refused.mdx": page("Refused", `<CaseBoard src="loans.yaml" view="limit" number="weeks" limit="2" />`),
};

let server: ChildProcess | undefined;
let root = "";
let rootNo = "";

test.beforeAll(async ({}, info) => {
  info.setTimeout(90_000);
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-case-limit-"));
  rootNo = await mkdtemp(path.join(tmpdir(), "muninn-e2e-case-limit-no-"));
  for (const [rel, text] of Object.entries(FILES)) for (const dir of [root, rootNo]) await writeFile(path.join(dir, rel), text, "utf8");
  await writeFile(path.join(rootNo, ".wiki-reader.json"), '{"language": "no"}', "utf8");
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...e2eEnv(), DASHBOARD_PORT: String(PORT), DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false", WIKI_EXTRA: `${WIKI}=${root},${WIKI_NO}=${rootNo}` },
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
  for (const dir of [root, rootNo]) if (dir) await rm(dir, { recursive: true, force: true });
});

const picture = (p: Page) => p.locator(".wiki-article .cbl");
async function open(p: Page, rel: string, width = 1440, focus = false, { wiki = WIKI, height = 1000 } = {}): Promise<Locator> {
  await p.setViewportSize({ width, height });
  await p.goto(`${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(rel)}`);
  await expect(p.locator(".wiki-article .caseboard").first()).toBeVisible();
  if (focus) {
    await p.locator("body").press("f");
    await expect(p.locator("#wikiFocusExit")).toBeVisible();
  }
  return picture(p);
}
const head = (b: Locator, side: "under" | "over") => b.locator(`[data-cbl-side=${side}] strong`);
const parts = (b: Locator, side: "under" | "over") => b.locator(`[data-cbl-side=${side}] .cbl-part`);
const listed = (b: Locator) => b.locator(".cbl-list > li:visible .cbl-ref");
const mark = (b: Locator, id: string) => b.locator(`.cbl-mark[aria-label^="LIB-${id}:"]`);
const middle = async (l: Locator) => {
  const r = (await l.boundingBox())!;
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
};

/** Drag the handle until the line is `dx` px from where it stood. */
async function dragBy(p: Page, b: Locator, dx: number): Promise<void> {
  // Not scrollIntoViewIfNeeded: the reader's bar covers the top of the pane.
  await b.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const from = await middle(b.locator(".cbl-grip"));
  await p.mouse.move(from.x, from.y);
  await p.mouse.down();
  await p.mouse.move(from.x + dx / 2, from.y + 30, { steps: 5 });
  await p.mouse.move(from.x + dx, from.y + 60, { steps: 5 });
  await p.mouse.up();
}

/** Drag the line to the right of `id`'s mark, read the counts, and go on with the arrow keys. */
async function dragAndKeys(p: Page, b: Locator): Promise<void> {
  await expect(head(b, "under")).toHaveText("14 days or less: 12 cases");
  await expect(head(b, "over")).toHaveText("Over 14 days: 4 cases");
  const line = (await middle(b.locator(".cbl-line"))).x;
  expect(line).toBeGreaterThan((await middle(mark(b, "111"))).x);
  expect(line).toBeLessThan((await middle(mark(b, "112"))).x);

  await dragBy(p, b, (await middle(mark(b, "104"))).x + 4 - line);
  await expect(head(b, "over")).toHaveText("Over 5 days: 11 cases");
  await expect(parts(b, "under")).toHaveText(["…0 still out,", "✕1 came back late,", "✓4 came back in time"]);
  await expect(parts(b, "over")).toHaveText(["…2 still out,", "✕2 came back late,", "✓7 came back in time"]);
  await expect(b.locator(".cbl-grip")).toHaveText("5 days");
  await expect(listed(b)).toHaveCount(10);
  await b.getByRole("button", { name: "Show all 11" }).click();
  await expect(listed(b)).toHaveCount(11);

  // The slider takes over where the drag ended.
  await b.locator(".cbl-range").focus();
  await p.keyboard.press("ArrowLeft");
  await expect(head(b, "over")).toHaveText("Over 4 days: 14 cases");
  await p.keyboard.press("End");
  await expect(head(b, "over")).toHaveText("Over 40 days: 0 cases");
  await expect(b.locator(".cbl-over")).toBeHidden();
}

/** The ways a press ends without the page hearing `pointerup`. Each runs with the mouse's button held on `el`. */
const LOST: Record<string, (p: Page, el: Locator) => Promise<unknown>> = {
  "let go unheard": async (p) => {
    await p.evaluate(() => window.addEventListener("pointerup", (e) => e.stopImmediatePropagation(), { capture: true, once: true }));
    await p.mouse.up();
  },
  "let go unheard with the right button down": async (p) => {
    await p.mouse.down({ button: "right" });
    await p.mouse.up();
  },
  "the window loses focus": (p) => p.evaluate(() => window.dispatchEvent(new Event("blur"))),
  "the browser takes the pointer": (_p, el) => el.evaluate((n) => n.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1, bubbles: true }))),
  "the capture is lost": async (p, el) => {
    const lost = await el.evaluateHandle((n) => {
      const done = new Promise<void>((ok) => n.addEventListener("lostpointercapture", () => ok(), { once: true }));
      n.addEventListener("gotpointercapture", () => n.releasePointerCapture(1), { once: true });
      n.setPointerCapture(1);
      return { done };
    });
    // The browser says both at the next moves of the mouse.
    for (const x of [700, 701, 702]) await p.mouse.move(x, 500);
    await lost.evaluate((l) => l.done);
  },
};
const lineAt = async (b: Locator) => Number(await b.locator(".cbl-range").inputValue());
/** What a screen reader does with the slider: a push of its own size, here a quarter of a day. */
const push = (b: Locator) =>
  b.locator(".cbl-range").evaluate((r: HTMLInputElement) => {
    r.value = String(Number(r.value) + 0.25);
    r.dispatchEvent(new Event("input", { bubbles: true }));
  });

/** After `way`, the mouse moves the line no more, and the slider takes a small push again. */
async function letGo(p: Page, b: Locator, way: string): Promise<void> {
  await b.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const plot = (await b.locator(".cbl-marks").boundingBox())!;
  const y = plot.y + 45;
  await p.mouse.move(plot.x + plot.width * 0.7, y);
  await p.mouse.down();
  await p.mouse.move(plot.x + plot.width * 0.6, y, { steps: 3 });
  await LOST[way]!(p, b.locator(".cbl-marks"));
  const stood = await lineAt(b);
  await p.mouse.move(plot.x + plot.width * 0.2, y, { steps: 3 });
  expect(await lineAt(b), `${way}: the line follows the mouse`).toBe(stood);
  await p.mouse.up();
  await p.mouse.up({ button: "right" });

  await b.locator(".cbl-range").press("Home");
  const r = (await b.locator(".cbl-range").boundingBox())!;
  await p.mouse.move(r.x + 8, r.y + r.height / 2);
  await p.mouse.down();
  await LOST[way]!(p, b.locator(".cbl-range"));
  if (way.startsWith("let go")) await p.mouse.move(r.x + 8, r.y + r.height + 40);
  const before = await lineAt(b);
  await push(b);
  expect(await lineAt(b), `${way}: the slider takes a small push`).toBe(before + 1);
  await p.mouse.up();
  await p.mouse.up({ button: "right" });
}

for (const way of Object.keys(LOST)) {
  test(`the line does not stay stuck to the pointer: ${way}`, async ({ page: p }) => {
    await letGo(p, await open(p, "loans.mdx"), way);
  });
}

/** A ctrl-click, which opens a menu on a Mac, leaves the line; a plain click moves it. */
async function ctrlClick(p: Page, b: Locator): Promise<void> {
  await b.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const plot = (await b.locator(".cbl-marks").boundingBox())!;
  const before = await lineAt(b);
  await p.keyboard.down("Control");
  await p.mouse.click(plot.x + plot.width * 0.8, plot.y + 45);
  await p.keyboard.up("Control");
  expect(await lineAt(b)).toBe(before);
  await p.mouse.click(plot.x + plot.width * 0.8, plot.y + 45);
  expect(await lineAt(b)).toBeGreaterThan(before);
}
test("a ctrl-click does not move the line", async ({ page: p }) => ctrlClick(p, await open(p, "loans.mdx")));

test("the line follows a drag and the arrow keys, and the counts follow the line", async ({ page: p }) => {
  const b = await open(p, "loans.mdx");
  await dragAndKeys(p, b);
  await p.keyboard.press("Home");
  await expect(head(b, "under")).toHaveText("0 days or less: 0 cases");
  await dragBy(p, b, 40);
  // After a drag the slider has the focus.
  await expect(b.locator(".cbl-range")).toBeFocused();
  // The thumb stands under the line, at both ends.
  for (const key of ["Home", "End"]) {
    await p.keyboard.press(key);
    await expect(b.locator(".cbl-range")).toHaveCSS("outline-style", "solid");
    const line = (await middle(b.locator(".cbl-line"))).x;
    const r = (await b.locator(".cbl-range").boundingBox())!;
    expect(Math.abs(line - (key === "Home" ? r.x + 8 : r.x + r.width - 8))).toBeLessThan(1.5);
  }
});

test("with one case far away, the keys, the handle and the slider's thumb reach the borders between the rest", async ({ page: p }) => {
  const b = await open(p, "far.mdx");
  const range = b.locator(".cbl-range");
  await range.focus();
  for (const [at, n] of [["4.5", 5], ["3.5", 4], ["2.5", 3], ["1.5", 2], ["0.5", 1], ["0", 0]] as const) {
    await p.keyboard.press("ArrowLeft");
    await expect(head(b, "under")).toHaveText(`${at} hours or less: ${n} ${n === 1 ? "case" : "cases"}`);
    await expect(range).toHaveJSProperty("value", at);
  }
  await p.keyboard.press("PageUp");
  await expect(head(b, "over")).toHaveText("Over 30 hours: 1 case");

  // By the handle, onto the third mark.
  await dragBy(p, b, (await middle(mark(b, "3"))).x - (await middle(b.locator(".cbl-line"))).x);
  await expect(head(b, "under")).toHaveText("2.5 hours or less: 3 cases");
  // By the thumb: it is let go on a stop, under the line.
  const thumb = async () => {
    const r = (await range.boundingBox())!;
    return { x: r.x + 8 + ((r.width - 16) * Number(await range.inputValue())) / 300.5, y: r.y + r.height / 2 };
  };
  const from = await thumb();
  const right = (await middle(mark(b, "6"))).x;
  await p.mouse.move(from.x, from.y);
  await p.mouse.down();
  await p.mouse.move(from.x + (right - from.x) * 0.503, from.y, { steps: 7 });
  await p.mouse.up();
  expect(Number(await range.inputValue()) % 5).toBe(0);
  await expect(head(b, "over")).toHaveText(`Over ${await range.inputValue()} hours: 1 case`);
  expect(Math.abs((await thumb()).x - (await middle(b.locator(".cbl-line"))).x)).toBeLessThan(1.5);
  await p.keyboard.press("End");
  await expect(head(b, "over")).toHaveText("Over 300.5 hours: 0 cases");
});

test("a mark opens its case, by mouse and by keys, and leaves the line where it is", async ({ page: p }) => {
  const b = await open(p, "loans.mdx");
  const say = b.locator(".cb-dots-say");
  await mark(b, "114").click();
  await expect(say).toHaveText("LIB-114 — came back late, 21 days: Shelf 15");
  await expect(head(b, "over")).toHaveText("Over 14 days: 4 cases");
  await p.keyboard.press("ArrowRight");
  await expect(mark(b, "115")).toBeFocused();
  await expect(mark(b, "115")).toHaveCSS("outline-style", "solid");
  await p.keyboard.press("Enter");
  await expect(say).toHaveText("LIB-115 — still out, 40 days: Shelf 16");
  await expect(b.locator('.cbl-mark[aria-pressed="true"]')).toHaveCount(1);
  await expect(b.locator('.cbl-mark[tabindex="0"]')).toHaveCount(1);
  await expect(b.locator(".cbl-none")).toHaveText("2 cases have no number: LIB-200, LIB-201");
  // Its id leads to its row, also one the board has folded away.
  await p.keyboard.press("Home");
  await b.locator(".cbl-none").getByRole("link", { name: "LIB-200" }).click();
  await expect(p.locator("#case-lib-200")).toBeInViewport();
});

for (const scheme of ["light", "dark"] as const) {
  for (const width of [1440, 1280, 390]) {
    test(`${width} px, ${scheme}: no mark covers another, nothing runs past the page, and the words can be read`, async ({ page: p }) => {
      await p.emulateMedia({ colorScheme: scheme });
      for (const rel of ["loans.mdx", "pile.mdx"]) {
        const b = await open(p, rel, width, width === 390);
        await b.scrollIntoViewIfNeeded();
        await b.screenshot({ path: test.info().outputPath(`${rel}-${width}-${scheme}.png`) });
        expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        const out = await b.evaluate((el) => {
          const board = el.closest(".caseboard")!.getBoundingClientRect();
          return [...el.querySelectorAll("*")].filter((n) => n.getClientRects().length && (n.getBoundingClientRect().right > board.right + 0.5 || n.getBoundingClientRect().left < board.left - 0.5)).map((n) => n.className);
        });
        expect(out).toEqual([]);
        if (rel === "loans.mdx") {
          const covered = await b.locator(".cbl-mark").evaluateAll((els) => {
            const r = els.map((e) => e.getBoundingClientRect());
            return r.flatMap((x, i) => r.slice(i + 1).filter((y) => x.left < y.right - 0.5 && y.left < x.right - 0.5 && x.top < y.bottom - 0.5 && y.top < x.bottom - 0.5)).length;
          });
          expect(covered).toBe(0);
        }
        for (const words of [head(b, "over"), b.locator(".cbl-part").first(), b.locator(".cbl-grip"), b.locator(".cbl-axis span").first(), b.locator(".cbl-head"), listed(b).first(), b.locator(".cbl-mark.cb-dot-wrong").last(), b.locator(".cbl-mark.cb-dot-ok").last()]) {
          expect(await paintedContrast(words), String(words)).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }
}

for (const width of [1440, 1280, 720, 390]) {
  test(`${width} px: a long label breaks inside its side, and with a long unit the handle stays in the picture with its number`, async ({ page: p }) => {
    expect([LONG_LABEL.length, LONG_WORD.length, LONG_UNIT.length]).toEqual([60, 40, 35]);
    for (const rel of ["long.mdx", "word.mdx"]) {
      const b = await open(p, rel, width, width === 390);
      await b.screenshot({ path: test.info().outputPath(`${rel}-${width}.png`) });
      const wide = () => p.evaluate(() => ["html", "#articleWrap", ".wiki-article"].map((q) => document.querySelector(q)!).map((el) => el.scrollWidth - el.clientWidth));
      expect(await wide(), rel).toEqual([0, 0, 0]);
      const outside = await b.locator(".cbl-side").evaluateAll((sides) =>
        sides.flatMap((s) => [...s.querySelectorAll("*")].filter((n) => n.getBoundingClientRect().right > s.getBoundingClientRect().right + 0.5).map((n) => n.textContent)));
      expect(outside, rel).toEqual([]);
      for (const key of ["Home", "PageUp", "PageUp", "PageUp", "PageUp", "PageUp", "End"]) {
        await b.locator(".cbl-range").press(key);
        const at = await b.evaluate((el) => {
          const box = (q: string) => el.querySelector(q)!.getBoundingClientRect();
          const [plot, grip, value] = [box(".cbl-marks"), box(".cbl-grip"), box(".cbl-grip [data-cbl-value]")];
          const inside = (a: DOMRect, o: DOMRect) => a.left >= o.left - 0.5 && a.right <= o.right + 0.5 && a.top >= o.top - 0.5 && a.bottom <= o.bottom + 0.5;
          return { grip: inside(grip, plot), number: value.width > 5 && inside(value, grip), handle: grip.width < plot.width * 0.7 };
        });
        expect(at, `${rel} ${key}`).toEqual({ grip: true, number: true, handle: true });
      }
      expect(await wide(), rel).toEqual([0, 0, 0]);
    }
    // The unit goes only where there is no room for it.
    await open(p, "loans.mdx", width, width === 390);
    expect((await picture(p).locator(".cbl-grip").evaluate((el) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      return r.getBoundingClientRect().right <= el.getBoundingClientRect().right;
    }))).toBe(true);
  });
}

/** Take the line through every stop, lowest first, and read the picture at each. */
const sweep = <T>(b: Locator, read: (box: Element) => T): Promise<T[]> =>
  b.evaluate((el, src) => {
    const range = el.querySelector<HTMLInputElement>(".cbl-range")!;
    const press = (key: string) => range.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    const { stops } = JSON.parse((el as HTMLElement).dataset.cbl!) as { stops: number[] };
    const at = new Function(`return (${src})`)() as (box: Element) => T;
    press("Home");
    return stops.map((stop, i) => {
      if (i) press("ArrowRight");
      if (Number(range.value) !== stop) throw new Error(`the line is at ${range.value}, not ${stop}`);
      return at(el);
    });
  }, read.toString());

for (const width of [360, 430, 900, 1440]) {
  test(`${width} px: the picture stays where it is at every stop of the line`, async ({ page: p }) => {
    const narrow = width < 500;
    const height = narrow ? 1750 : 1150;
    /** The picture's place in the board, and in the window. */
    const place = (box: Element) => {
      const top = box.querySelector(".cbl-plot")!.getBoundingClientRect().top;
      return [top - box.getBoundingClientRect().top, top].map((n) => Math.round(n * 10) / 10).join();
    };
    for (const rel of ["loans.mdx", "far.mdx", "long.mdx", "tower.mdx", "many.mdx"]) {
      const b = await open(p, rel, width, narrow, { height });
      // At its end the page gets shorter as the list under the picture does, and the window has to stay.
      if (rel === "loans.mdx") (await b.locator(".cbl-range").press("Home"), await toEnd(p));
      const at = await sweep(b, place);
      expect(at.length, rel).toBeGreaterThan(20);
      expect([...new Set(at)], rel).toHaveLength(1);
      if (rel === "loans.mdx") expect(await b.evaluate(() => document.querySelectorAll(".cbl-room").length), "the page got shorter").toBe(1);
      if (rel !== "many.mdx") continue;
      // Where a row breaks depends on the board's own width too: 30 widths up to this one, each with
      // none, few, some and all of the cases under the line.
      const moved = await b.evaluate((el) => {
        const press = (key: string) => el.querySelector(".cbl-range")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
        const top = () => Math.round(el.querySelector(".cbl-plot")!.getBoundingClientRect().top - el.getBoundingClientRect().top);
        const full = el.clientWidth;
        return Array.from({ length: 30 }, (_, i) => full - 4 * i).flatMap((w) => {
          (el as HTMLElement).style.inlineSize = `${w}px`;
          const tops = new Set(["Home", "PageUp", "PageUp", "End"].map((key) => (press(key), top())));
          return tops.size > 1 ? [`${w} px: ${[...tops].join(", ")}`] : [];
        });
      });
      expect(moved).toEqual([]);
    }
  });
}

/** What one walk over the states of a page covers. */
interface Walk {
  /** What stands before and after the board: nothing, a line, or this share of the window's height. */
  afters: ("nothing" | "line" | number)[];
  spots: ("end" | "near" | "whole" | "part" | "above" | "below" | "top")[];
  /** Boards by their place on the page as served; each is walked alone, or with a copy of itself above it. */
  boards: number[];
  twice?: boolean;
  open: boolean[];
}
/** Move the line and press the button in every state of `walk`, and name each state in which the picture moved, the
 *  window got emptier than the page's own end makes it, or the text after the board changed its distance to it. */
const standing = (_: Element, walk: Walk) => {
  const root = document.scrollingElement!;
  const pane = document.querySelector("#articleWrap") ?? root;
  const paneTop = () => (pane === root ? 0 : pane.getBoundingClientRect().top);
  const article = document.querySelector<HTMLElement>(".wiki-article")!;
  const served = [...article.querySelectorAll(".caseboard")].map((b) => b.outerHTML);
  const scrollTo = (top: number) => pane.scrollTo({ top, behavior: "instant" });
  // An exported file is taller than its window, also with no text in it.
  article.innerHTML = "";
  const least = Math.max(pane.scrollHeight, pane.clientHeight);
  const faults: string[] = [];
  const seen = { moves: 0, still: 0, roomy: 0, away: 0, buttons: 0, short: 0 };
  for (const n of walk.boards) for (const after of walk.afters) for (const open of walk.open) for (const spot of walk.spots) {
    const text = after === "nothing" ? "" : `<p class="after"${after === "line" ? "" : ` style="block-size: ${Math.round(after * pane.clientHeight)}px"`}>The shelf is counted again every spring.</p>`;
    article.innerHTML = `<div style="block-size: 9000px"></div>${walk.twice ? served[n]! : ""}${served[n]!}${text}`;
    const last = article.lastElementChild!;
    /** The page's own end, in the pane's scrolled content. */
    const endOf = () => last.getBoundingClientRect().bottom - paneTop() + pane.scrollTop;
    const tail = pane.scrollHeight - endOf();
    article.firstElementChild!.remove();
    const box = [...article.querySelectorAll<HTMLElement>(".cbl")].at(-1)!;
    const board = box.closest(".caseboard")!;
    const range = box.querySelector<HTMLInputElement>(".cbl-range")!;
    const plot = box.querySelector(".cbl-plot")!;
    const more = box.querySelector<HTMLElement>(".cbl-more")!;
    const press = (key: string) => void range.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    const push = (by: number) => ((range.value = String(Number(range.value) + by)), void range.dispatchEvent(new Event("input", { bubbles: true })));
    press("Home");
    if (open && more.getClientRects().length) more.click();
    scrollTo(1e6);
    const at = { r: plot.getBoundingClientRect(), t: pane.scrollTop };
    scrollTo({
      end: at.t, near: at.t - 60, top: 0,
      whole: at.t + at.r.top - paneTop() - 40, part: at.t + at.r.bottom - paneTop() - 30, above: at.t + at.r.bottom - paneTop() + 30, below: at.t + at.r.top - paneTop() - pane.clientHeight - 30,
    }[spot]);
    const look = () => {
      const [r, end, room] = [plot.getBoundingClientRect(), endOf() + tail, pane.scrollHeight];
      return {
        top: r.top, shown: r.bottom > paneTop() && r.top < paneTop() + pane.clientHeight, scrolled: pane.scrollTop, end,
        /** What the page has under its own end, and what is left to scroll. */
        room: Math.round(room - Math.max(end, least)), left: room - pane.clientHeight - pane.scrollTop,
        gap: Math.round((last === board ? 0 : last.getBoundingClientRect().top - board.getBoundingClientRect().bottom) * 10) / 10,
      };
    };
    const own = look().gap;
    const moves: [string, () => void][] = [
      ...["End", "Home", "PageUp", "PageUp", "ArrowRight", "PageDown", "ArrowLeft"].map((k): [string, () => void] => [k, () => press(k)]),
      ["push up", () => push(0.25)], ["push down", () => push(-0.25)],
      ["the button", () => more.click()], ["End", () => press("End")], ["Home", () => press("Home")], ["the button", () => more.click()],
    ];
    for (const [move, go] of moves) {
      const button = move === "the button";
      if (button && !more.getClientRects().length) continue;
      const a = look();
      go();
      const b = look();
      const bad: string[] = [];
      const still = a.shown && !button;
      seen.moves++;
      seen[button ? "buttons" : still ? "still" : "away"]++;
      if (b.end <= pane.clientHeight) seen.short++;
      if (b.gap !== own) bad.push(`${b.gap - own} px between the board and its text`);
      if (still && Math.abs(b.top - a.top) > 0.05) bad.push(`the picture moved ${b.top - a.top} px`);
      if (still && b.room > 1) (seen.roomy++, b.left > 1 && bad.push(`${b.left} px more room than it needs`));
      if (!still && b.room > 1) bad.push(`${b.room} px of room and nothing to hold`);
      if (bad.length) faults.push(`board ${n}, ${after} after, ${open ? "open" : "cut"}, ${spot}, ${move}: ${bad.join("; ")}`);
    }
  }
  return { faults: faults.slice(0, 12), count: faults.length, seen };
};
/** The states of every board: 4, 10 and 16 cases over the line, then 150. */
const WALKS: Record<string, Walk> = {
  "short lists": { boards: [0, 1, 2], open: [false, true], afters: ["nothing", "line", 0.5, 3], spots: ["end", "near", "whole", "part", "above", "below", "top"] },
  "two boards": { boards: [2], twice: true, open: [false, true], afters: ["nothing", "line"], spots: ["end", "near", "whole", "part", "above", "below", "top"] },
  "150 cases": { boards: [3], open: [false, true], afters: ["nothing", 0.5], spots: ["end", "part", "above"] },
};
for (const [width, height] of [[1440, 1500], [1440, 700], [390, 800]] as const) {
  for (const [name, walk] of Object.entries(WALKS)) {
    test(`${width} x ${height}, ${name}: the picture stands still when the line moves, and the window is never emptier for it`, async ({ page: p }) => {
      const b = (await open(p, "stand.mdx", width, width === 390, { height })).first();
      const found = await b.evaluate(standing, walk);
      expect(found.faults, `${found.count} of ${found.seen.moves}`).toEqual([]);
      // Each kind of state was there to see.
      for (const kind of ["still", "buttons"] as const) expect(found.seen[kind], kind).toBeGreaterThan(20);
      if (height < 1500) expect(found.seen.away, "away").toBeGreaterThan(20);
      else if (name === "short lists") expect(found.seen.short, "a page shorter than its window").toBeGreaterThan(20);
      // 150 rows fill the window under the picture, so nothing is ever missing there.
      if (name !== "150 cases") expect(found.seen.roomy, "roomy").toBeGreaterThan(5);
    });
  }
}

const PANE = `(document.querySelector("#articleWrap") ?? document.scrollingElement)`;
const toEnd = (p: Page) => p.evaluate(`${PANE}.scrollTo({ top: 1e6, behavior: "instant" })`);
/** Where the picture stands in the window, and the px between the end of the page's text and the end of what scrolls. */
const placeOf = (el: Element) => {
  const pane = document.querySelector("#articleWrap") ?? document.scrollingElement!;
  const board = el.closest(".caseboard")!;
  const paneTop = pane === document.scrollingElement ? 0 : pane.getBoundingClientRect().top;
  return {
    top: Math.round(el.querySelector(".cbl-marks")!.getBoundingClientRect().top * 10) / 10,
    under: Math.round(pane.scrollHeight - (board.getBoundingClientRect().bottom - paneTop + pane.scrollTop)),
    scrolled: pane.scrollTop,
    left: Math.round(pane.scrollHeight - pane.clientHeight - pane.scrollTop),
    margin: getComputedStyle(board).marginBottom,
  };
};
/** With the page scrolled to its end: every stop by key, and the handle and the slider's thumb dragged from end to end and back. */
async function staysAtTheEnd(p: Page, b: Locator, name: string): Promise<void> {
  const range = b.locator(".cbl-range");
  await range.press("Home");
  await toEnd(p);
  const start = await b.evaluate(placeOf);
  expect(start.left, name).toBeLessThanOrEqual(1);
  expect(start.scrolled, name).toBeGreaterThan(200);
  expect(start.top, `${name}: the picture is in the window`).toBeGreaterThan(0);
  const tops = (await sweep(b, placeOf)).map((at) => at.top);
  expect(tops.length, name).toBeGreaterThan(20);
  expect([...new Set(tops)], `${name}, by key`).toEqual([start.top]);
  // The room is under the text and for the window only: the board keeps its margin, and paper has no room.
  const held = await b.evaluate(placeOf);
  // The list grows into its room again.
  await range.press("Home");
  expect(await b.evaluate(placeOf), name).toEqual(start);
  await range.press("End");
  expect(held.under, name).toBeGreaterThan(start.under + 50);
  expect(held.margin, name).toBe(start.margin);
  const shown = () => b.evaluate(() => [...document.querySelectorAll(".cbl-room")].map((r) => r.getClientRects().length));
  expect(await shown(), name).toEqual([1]);
  await p.emulateMedia({ media: "print" });
  expect(await shown(), `${name}, in print`).toEqual([0]);
  expect((await b.evaluate(placeOf)).margin, `${name}, in print`).toBe(start.margin);
  await p.emulateMedia({ media: "screen" });
  await range.press("Home");
  await toEnd(p);

  for (const by of ["handle", "thumb"]) {
    const plot = (await b.locator(".cbl-marks").boundingBox())!;
    const from = by === "handle" ? { x: plot.x + 6, y: (await middle(b.locator(".cbl-grip"))).y } : await thumbOf(b);
    const seen = [(await b.evaluate(placeOf)).top];
    await p.mouse.move(from.x, from.y);
    await p.mouse.down();
    for (const i of [2, 5, 10, 15, 20, 20, 12, 4, 0, -1]) {
      await p.mouse.move(from.x + ((plot.x + plot.width - from.x) * i) / 20, from.y);
      seen.push((await b.evaluate(placeOf)).top);
      if (i === 20) await expect(b.locator(".cbl-over"), name).toBeHidden();
    }
    await p.mouse.up();
    expect(await lineAt(b), `${name}, by the ${by}`).toBe(0);
    expect([...new Set(seen)], `${name}, by the ${by}`).toEqual([start.top]);
  }
}
for (const width of [390, 1440]) {
  test(`${width} px: in a page scrolled to its end the picture stands still in the window`, async ({ page: p }) => {
    const b = await open(p, "loans.mdx", width, width === 390, { height: width === 390 ? 1750 : 1150 });
    await staysAtTheEnd(p, b, "reader");
  });
}
test("in a fold, a callout and a <Tldr> at the page's end the picture stands still, on the screen and with the box's own margin on paper", async ({ page: p }) => {
  for (const rel of ["in-fold.mdx", "in-callout.mdx", "in-tldr.mdx"]) {
    const b = await open(p, rel, 1440, false, { height: 1150 });
    await b.locator(".cbl-range").press("Home");
    await toEnd(p);
    const start = await b.evaluate(placeOf);
    expect(start.margin, rel).toBe("0px");
    await b.locator(".cbl-range").press("End");
    expect(await b.evaluate(placeOf), rel).toMatchObject({ top: start.top, margin: "0px" });
    await p.emulateMedia({ media: "print" });
    expect((await b.evaluate(placeOf)).margin, `${rel}, in print`).toBe("0px");
    await p.emulateMedia({ media: "screen" });
  }
});
test("in a box that can scroll and stands at its top, the picture stands still when the page around the box gets shorter", async ({ page: p }) => {
  const b = await open(p, "loans.mdx", 1440, false, { height: 1150 });
  // Higher than the board with an empty list, and lower than the board with a full one: the box, and the page, get shorter.
  await b.locator(".cbl-range").press("End");
  const least = await b.evaluate((el) => {
    const board = el.closest(".caseboard")!;
    const box = document.createElement("div");
    box.id = "scrolls";
    board.replaceWith(box);
    box.append(board);
    box.style.overflowY = "auto";
    box.style.maxBlockSize = `${box.clientHeight + 150}px`;
    return box.clientHeight;
  });
  await b.locator(".cbl-range").press("Home");
  await toEnd(p);
  const box = () => p.locator("#scrolls").evaluate((el) => ({ height: el.clientHeight, more: el.scrollHeight > el.clientHeight, scrolled: el.scrollTop }));
  expect(await box()).toEqual({ height: least + 150, more: true, scrolled: 0 });
  const start = (await b.evaluate(placeOf)).top;
  expect(start, "the picture is in the window").toBeGreaterThan(100);
  await b.locator(".cbl-range").press("End");
  expect(await box()).toEqual({ height: least, more: false, scrolled: 0 });
  expect((await b.evaluate(placeOf)).top).toBe(start);
});
test("the room goes as the page is scrolled up, with a wider or a narrower window and a closed fold, and is not on the next page", async ({ page: p }) => {
  const room = () => p.evaluate(() => [...document.querySelectorAll<HTMLElement>(".cbl-room")].reduce((n, r) => n + r.offsetHeight, 0));
  const scrollBy = (by: number) => p.evaluate(`${PANE}.scrollBy({ top: ${by}, behavior: "instant" })`);
  const hold = async (b: Locator) => {
    await b.locator(".cbl-range").press("Home");
    await toEnd(p);
    await b.locator(".cbl-range").press("End");
    expect(await room()).toBeGreaterThan(100);
    return room();
  };
  let b = await open(p, "in-fold.mdx", 1440, false, { height: 1150 });
  // As far up as it is scrolled, to the px; and a scroll down brings none back.
  const first = await hold(b);
  await scrollBy(-40);
  await expect.poll(room).toBeLessThanOrEqual(first - 39);
  const less = await room();
  expect(less).toBeGreaterThanOrEqual(first - 40);
  await scrollBy(1000);
  expect((await b.evaluate(placeOf)).left).toBe(0);
  expect(await room()).toBe(less);
  await scrollBy(-first);
  await expect.poll(room).toBe(0);
  // Narrower: the text is longer, and nothing is missing.
  await hold(b);
  await p.setViewportSize({ width: 700, height: 500 });
  await expect.poll(room).toBe(0);
  await p.setViewportSize({ width: 1440, height: 1150 });
  // Wider: never more than there was, and the page ends with it.
  const was = await hold(b);
  await p.setViewportSize({ width: 1800, height: 1150 });
  await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(await room()).toBeLessThanOrEqual(was);
  expect((await b.evaluate(placeOf)).left).toBe(0);
  await p.setViewportSize({ width: 1440, height: 1150 });
  // A fold closed around the board: nothing is left to hold.
  await hold(b);
  await p.locator("details.fold > summary").evaluate((el: HTMLElement) => el.click());
  await expect.poll(room).toBe(0);
  // Another page in the same reader.
  b = await open(p, "next.mdx", 1440, false, { height: 1150 });
  await hold(b);
  await p.locator(".wiki-article").getByRole("link", { name: "the other shelf" }).click();
  await expect(p.locator(".wiki-article h1, .wiki-article-head h1").first()).toHaveText("Far");
  expect(await room()).toBe(0);
});
test("with a screenful of text under the board, the board keeps its distance to it at every stop", async ({ page: p }) => {
  const b = await open(p, "below.mdx");
  const gap = (el: Element) => {
    const board = el.closest(".caseboard")!;
    const shown = (sel: string) => [...board.querySelectorAll(sel)].filter((n) => n.getClientRects().length > 0);
    const ends = [el, shown(".cb-row").at(-1)!, board].map((n) => n.getBoundingClientRect().bottom);
    const next = board.nextElementSibling!.getBoundingClientRect().top;
    return [shown(".cb-row")[0]!.getBoundingClientRect().top - ends[0]!, next - ends[1]!, next - ends[2]!].map(Math.round).join();
  };
  const before = await b.evaluate(gap);
  for (const block of ["start", "center", "end"] as const) {
    await b.evaluate((el, block) => el.scrollIntoView({ block }), block);
    expect([...new Set(await sweep(b, gap))], block).toEqual([before]);
  }
});

for (const width of [390, 768, 1440]) {
  test(`${width} px: two numbers or more stand under every axis, apart and inside the board, in both languages`, async ({ page: p }) => {
    const read: Record<string, string[][]> = {};
    for (const wiki of [WIKI, WIKI_NO]) {
      await open(p, "axis.mdx", width, width === 390, { wiki });
      const boards = p.locator(".wiki-article .cbl");
      await expect(boards).toHaveCount(4);
      const drawn = await boards.evaluateAll((els) =>
        els.map((el) => {
          const box = el.getBoundingClientRect();
          const plot = el.querySelector(".cbl-marks")!.getBoundingClientRect();
          return [...el.querySelectorAll(".cbl-axis span")].map((s, i, all) => {
            const r = s.getBoundingClientRect();
            const next = all[i + 1]?.getBoundingClientRect().left ?? Infinity;
            // A number with room for it stands over its own place.
            const place = plot.left + (plot.width * parseFloat(getComputedStyle(s).getPropertyValue("--x"))) / 100;
            const off = Math.abs((r.left + r.right) / 2 - place) > 1 && r.left > box.left + 1 && r.right < box.right - 1;
            return { text: s.textContent!, bad: [r.left < box.left - 0.5 && "left", r.right > box.right + 0.5 && "right", next - r.right < 4 && "touches", off && "off its place"].filter(Boolean) };
          });
        }),
      );
      for (const i of [0, 1, 2, 3]) await boards.nth(i).screenshot({ path: test.info().outputPath(`axis-${wiki}-${i}-${width}.png`) });
      expect(drawn.flat().filter((d) => d.bad.length)).toEqual([]);
      read[wiki] = drawn.map((d) => d.map((s) => s.text.replace(/\u00a0/g, " ")));
    }
    const days = ["0", "10", "20", "30", "40"];
    expect(read).toEqual({
      [WIKI]: [["0", "41.234567"], ["0", "450,000,000"], ["-999,999,999.123456", "-999,999,998.654321"], days],
      [WIKI_NO]: [["0", "41,234567"], ["0", "450 000 000"], ["-999 999 999,123456", "-999 999 998,654321"], days],
    });
  });
}

/** Which marks are drawn with a ring in the line's own colour, beside the marks whose number is over the line. */
const rings = (box: Element) => {
  const line = getComputedStyle(box.querySelector(".cbl-line")!).backgroundColor;
  const limit = Number(box.querySelector<HTMLInputElement>(".cbl-range")!.value);
  const marks = [...box.querySelectorAll<HTMLElement>(".cbl-mark")];
  return {
    ringed: marks.filter((m) => getComputedStyle(m).boxShadow.includes(line)).map((m) => m.title),
    over: marks.filter((m) => Number(/(\d+) days$/.exec(m.title)![1]) > limit).map((m) => m.title),
    said: marks.filter((m) => m.ariaLabel === `${m.title}, over the line`).map((m) => m.title),
    places: marks.map((m) => m.getBoundingClientRect()).map((r) => [r.x, r.y - box.getBoundingClientRect().y, r.width, r.height].join()).join(" "),
  };
};
for (const media of [{ colorScheme: "light" }, { colorScheme: "dark" }, { forcedColors: "active" }, { media: "print" }] as const) {
  test(`${Object.values(media)[0]}: a mark has a ring in the line's colour exactly when it counts as over, and its name says so`, async ({ page: p }) => {
    for (const [rel, width] of [["loans.mdx", 1440], ["tower.mdx", 1440], ["loans.mdx", 390], ["tower.mdx", 390]] as const) {
      const b = await open(p, rel, width, width === 390);
      await b.locator(".cbl-mark").last().click();
      await p.emulateMedia(media);
      await b.screenshot({ path: test.info().outputPath(`${rel}-${width}.png`) });
      const first = await b.evaluate(rings);
      expect(first.over.length).toBeGreaterThan(3);
      const all = [first, ...(await sweep(b, rings))];
      for (const at of all) {
        expect(at.ringed).toEqual(at.over);
        expect(at.said).toEqual(at.over);
      }
      expect(all.at(-1)!.over).toEqual([]);
      expect(new Set(all.map((a) => a.places)).size).toBe(1);
      await p.emulateMedia({ media: "screen", colorScheme: "light", forcedColors: "none" });
    }
  });
}

test("the ring, the focus and the pressed mark are told apart, and a tight pile keeps its colours", async ({ page: p }) => {
  const b = await open(p, "loans.mdx");
  const look = (id: string) => mark(b, id).evaluate((m) => {
    const c = getComputedStyle(m);
    return { shadow: c.boxShadow, outline: c.outlineStyle, gap: parseFloat(c.outlineOffset), reach: Math.max(0, ...[...c.boxShadow.matchAll(/0px 0px 0px (\d+)px/g)].map((x) => Number(x[1]))) };
  });
  const [under, over] = [await look("111"), await look("114")];
  expect(under.shadow).toBe("none");
  expect(over.reach).toBe(2);
  await mark(b, "111").click();
  const pressedUnder = await look("111");
  await mark(b, "114").click();
  const pressedOver = await look("114");
  expect(new Set([under, over, pressedUnder, pressedOver].map((l) => l.shadow)).size).toBe(4);
  // The pressed mark keeps the ring of its side.
  expect(pressedOver.shadow).toContain(over.shadow.split(")")[0]!);
  await p.keyboard.press("ArrowRight");
  const focused = await look("115");
  expect(focused.outline).toBe("solid");
  expect(focused.gap).toBeGreaterThan(focused.reach);
  // Pressed too, its two rings reach further out, and the focus stands outside both.
  await p.keyboard.press("Enter");
  const both = await look("115");
  expect([both.outline, both.reach, both.gap > both.reach]).toEqual(["solid", 4, true]);
  for (const colorScheme of ["light", "dark"] as const) {
    await p.emulateMedia({ colorScheme });
    await b.screenshot({ path: test.info().outputPath(`told-apart-${colorScheme}.png`) });
  }
  // With forced colours a pressed mark over the line has the page's own colour as its border, and the line's as its ring.
  await p.emulateMedia({ forcedColors: "active" });
  const [pressed, colours] = await mark(b, "115").evaluate((m) => {
    const c = getComputedStyle(m);
    const probe = m.appendChild(document.createElement("i"));
    const named = ["Canvas", "Highlight"].map((name) => ((probe.style.color = name), getComputedStyle(probe).color));
    probe.remove();
    return [{ border: c.borderTopColor, ring: c.boxShadow }, named] as const;
  });
  expect(colours[0]).not.toBe(colours[1]);
  expect(pressed).toEqual({ border: colours[0], ring: `${colours[1]} 0px 0px 0px 2px` });
  await b.screenshot({ path: test.info().outputPath("told-apart-forced.png") });
  await p.emulateMedia({ forcedColors: "none" });

  // In the pushed-together pile the ring runs along the sides only, so it hides no status's band.
  const t = await open(p, "tower.mdx");
  await t.locator(".cbl-range").press("Home");
  const spread = await t.locator('.cbl-mark[aria-label^="T-50:"]').evaluate((m) => getComputedStyle(m).boxShadow.match(/-?[\d.]+px/g)!.map(parseFloat));
  expect(spread).toEqual([0, 0, 0, 0, 2, 0, 0, 0, -2, 0, 0, 0]);
  // There the loans that came back late lie on top: over the lowest of them, what shows is late too.
  const shown = await t.locator('.cbl-mark.cb-dot-wrong[aria-label^="T-"]').evaluateAll((marks) => {
    marks[0]!.scrollIntoView({ block: "center" });
    return marks.map((m) => m.getBoundingClientRect()).map((r) => document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)!.closest(".cbl-mark")!.className);
  });
  expect(shown).toHaveLength(20);
  expect(shown.filter((c) => !c.includes("cb-dot-wrong"))).toEqual([]);
});

test("a finger drags the handle, and a scroll that starts on the picture leaves the line alone", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  const b = await open(p, "loans.mdx", 390, true);
  await b.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const cdp = await ctx.newCDPSession(p);
  const swipe = async (from: { x: number; y: number }, dx: number, dy: number) => {
    const send = (type: string, touchPoints: { x: number; y: number }[]) => cdp.send("Input.dispatchTouchEvent", { type: type as "touchStart", touchPoints });
    await send("touchStart", [from]);
    for (let i = 1; i <= 8; i++) await send("touchMove", [{ x: from.x + (dx * i) / 8, y: from.y + (dy * i) / 8 }]);
    await send("touchEnd", []);
  };
  await swipe(await middle(b.locator(".cbl-grip")), 60, 0);
  await expect(head(b, "over")).toHaveText("Over 24 days: 1 case");
  // Straight down on an empty part of the picture.
  const plot = (await b.locator(".cbl-marks").boundingBox())!;
  await swipe({ x: plot.x + plot.width * 0.7, y: plot.y + 45 }, 0, -120);
  await expect(head(b, "over")).toHaveText("Over 24 days: 1 case");

  // A finger on the slider's thumb: the line goes one way, stop by stop, and never back.
  const range = b.locator(".cbl-range");
  const thumb = async () => {
    const r = (await range.boundingBox())!;
    return { x: r.x + 8 + ((r.width - 16) * (await lineAt(b))) / 40, y: r.y + r.height / 2 };
  };
  // The page still glides after the swipe above, and a finger put down then only stops it.
  await range.evaluate(async (el) => {
    for (let still = 0, top = NaN; still < 20; ) {
      await new Promise(requestAnimationFrame);
      const now = el.getBoundingClientRect().top;
      still = now === top ? still + 1 : 0;
      top = now;
    }
    el.scrollIntoView({ block: "center" });
  });
  await range.evaluate((el: HTMLInputElement) => {
    const w = window as unknown as { seen: number[] };
    w.seen = [];
    document.addEventListener("input", () => w.seen.push(Number(el.value)));
  });
  await swipe(await thumb(), -60, 0);
  const seen = await p.evaluate(() => (window as unknown as { seen: number[] }).seen);
  expect(seen.length).toBeGreaterThan(2);
  expect(seen).toEqual([...seen].sort((x, y) => y - x));
  // A scroll that starts on the thumb: the browser takes the pointer, and a small push still moves the line after it.
  const cancelled = p.evaluate(() => new Promise((done) => document.addEventListener("pointercancel", () => done(true), { once: true })));
  await swipe(await thumb(), 0, -120);
  expect(await cancelled).toBe(true);
  const before = await lineAt(b);
  await push(b);
  expect(await lineAt(b)).toBe(before + 1);
  await ctx.close();
});

test("the counts are parted by a comma for a screen reader, and stay so when the line moves", async ({ page: p }) => {
  const b = await open(p, "loans.mdx");
  const over = b.locator("[data-cbl-side=over]");
  const heard = async () => (await over.ariaSnapshot()).replace(/\s+/g, " ");
  expect(await heard()).toMatch(/2 still out, 2 came back late, 0 came back in time/);
  await b.locator(".cbl-range").press("ArrowRight");
  expect(await heard()).toMatch(/2 still out, 1 came back late, 0 came back in time/);
  await over.screenshot({ path: test.info().outputPath("side.png") });
});

/** `parts` of a line's text, in order, that are drawn left of the part before them. */
const pulledBack = (line: Element, parts: string[]) => {
  const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  const nodes: { n: Node; from: number }[] = [];
  let text = "";
  for (let n = walk.nextNode(); n; n = walk.nextNode()) (nodes.push({ n, from: text.length }), (text += n.textContent));
  const place = (at: number, end: boolean) => nodes.findLast(({ from }) => (end ? from < at : from <= at))!;
  let [cursor, right] = [0, -Infinity];
  return parts.filter((part) => {
    const at = text.indexOf(part, cursor);
    if (at < 0) throw new Error(`no ${part} in ${text}`);
    cursor = at + part.length;
    const r = document.createRange();
    r.setStart(place(at, false).n, at - place(at, false).from);
    r.setEnd(place(cursor, true).n, cursor - place(cursor, true).from);
    const box = r.getBoundingClientRect();
    const back = box.left < right - 0.5;
    right = box.right;
    return back;
  });
};
for (const [kind, from] of [["letter", 0], ["sign or mark", RTL.length - 3]] as const) test(`a number stands to the right of the text before it, when an id, a label, a unit or a short text has a right-to-left ${kind}`, async ({ page: p }) => {
  await open(p, "rtl.mdx");
  const found: string[] = [];
  let lines = 0;
  const look = async (name: string, line: Locator, parts: string[]) => {
    await line.scrollIntoViewIfNeeded();
    const back = await line.evaluate(pulledBack as never, parts as never) as string[];
    lines++;
    if (back.length) found.push(`${name}: ${back.join(" | ")}`);
  };
  const boards = p.locator(".wiki-article .caseboard");
  await expect(boards).toHaveCount(2 * RTL.length);
  const rows = [...RTL.entries()].slice(from, from ? undefined : -3);
  for (const [i, { id, late, unit, kort }] of rows) {
    const limit = boards.nth(2 * i).locator(".cbl");
    await limit.locator('.cbl-mark[data-cbl-v="22"]').click();
    await look(`${i} limit, line`, limit.locator(".cb-dots-say"), [id, late, "22", unit, kort]);
    await look(`${i} limit, list`, limit.locator(".cbl-list > li").first(), [id, "22", unit, late, kort]);
    await look(`${i} limit, heading`, limit.locator("[data-cbl-side=over] strong > span"), ["14", unit, "1"]);
    await look(`${i} limit, count`, limit.locator("[data-cbl-side=over] [data-cbl-by=wrong] > :last-child"), ["1", late, ","]);
    const dots = boards.nth(2 * i + 1).locator(".cb-dots");
    await dots.locator(".cb-dot-wrong").click();
    await look(`${i} dots, line`, dots.locator(".cb-dots-say"), [id, late, kort]);
    await look(`${i} dots, group`, dots.locator('[data-status="wrong"] .cb-dots-label'), [late, "1"]);
    for (const [view, b] of [["limit", limit], ["dots", dots]] as const) await b.screenshot({ path: test.info().outputPath(`rtl-${i}-${view}.png`) });
  }
  expect(lines).toBe(6 * rows.length);
  expect(found).toEqual([]);
});

/** Every value of the line, at each `input` the browser sends. */
const watchLine = (b: Locator) =>
  b.locator(".cbl-range").evaluate((el: HTMLInputElement) => {
    const w = window as unknown as { seen: number[] };
    w.seen = [];
    document.addEventListener("input", () => w.seen.push(Number(el.value)));
  });
const seenLine = (p: Page) => p.evaluate(() => (window as unknown as { seen: number[] }).seen);
/** The slider's thumb, on the board of loans (0 to 40 days). */
const thumbOf = async (b: Locator) => {
  const r = (await b.locator(".cbl-range").boundingBox())!;
  return { x: r.x + 8 + ((r.width - 16) * (await lineAt(b))) / 40, y: r.y + r.height / 2 };
};
const pointer = (l: Locator, type: string, buttons: number) =>
  l.evaluate((el, [type, buttons]) => void el.dispatchEvent(new PointerEvent(type as string, { pointerId: 77, pointerType: "pen", buttons: buttons as number, bubbles: true })), [type, buttons] as const);
for (const [name, meanwhile] of Object.entries<(b: Locator, p: Page) => Promise<unknown>>({
  "the window loses focus": (_b, p) => p.evaluate(() => window.dispatchEvent(new Event("blur"))),
  "a pen hovers over the picture": (b) => pointer(b.locator(".cbl-marks"), "pointermove", 0),
  "a second pointer goes down and up beside it": async (b) => (await pointer(b, "pointerdown", 1), await pointer(b, "pointerup", 0)),
})) {
  test(`the slider's thumb is dragged one way and ${name}: the line never turns back`, async ({ page: p }) => {
    const b = await open(p, "loans.mdx");
    await b.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await b.locator(".cbl-range").press("End");
    await watchLine(b);
    const from = await thumbOf(b);
    await p.mouse.move(from.x, from.y);
    await p.mouse.down();
    for (let i = 1; i <= 60; i++) {
      if (i === 30) await meanwhile(b, p);
      await p.mouse.move(from.x - i * 4, from.y);
    }
    const seen = await seenLine(p);
    expect(seen.length).toBeGreaterThan(40);
    expect(seen).toEqual([...seen].sort((x, y) => y - x));
    expect(Math.abs((await thumbOf(b)).x - (from.x - 240)), "the line ends on the stop nearest the thumb").toBeLessThan(((await b.locator(".cbl-range").boundingBox())!.width - 16) / 80 + 1);
    await p.mouse.up();
    const stood = await lineAt(b);
    await push(b);
    expect(await lineAt(b)).toBe(stood + 1);
    await p.keyboard.press("ArrowLeft");
    expect(await lineAt(b)).toBe(stood);
  });
}
test("a finger drags the slider while a second finger taps and a mouse hovers: the line never turns back", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  const b = await open(p, "loans.mdx", 390, true);
  const cdp = await ctx.newCDPSession(p);
  const send = (type: string, touchPoints: { x: number; y: number; id: number }[]) => cdp.send("Input.dispatchTouchEvent", { type: type as "touchStart", touchPoints });
  const plot = b.locator(".cbl-marks");
  for (const second of ["the picture", "the slider"]) {
    await b.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await b.locator(".cbl-range").press("End");
    await watchLine(b);
    const from = await thumbOf(b);
    const box = (await plot.boundingBox())!;
    const tap = second === "the picture" ? { x: box.x + 30, y: box.y + 45, id: 1 } : { x: from.x - 200, y: from.y, id: 1 };
    const finger = (i: number) => ({ x: from.x - i * 3, y: from.y, id: 0 });
    await send("touchStart", [finger(0)]);
    for (let i = 1; i <= 50; i++) {
      await send("touchMove", [finger(i)]);
      if (i === 15) await p.mouse.move(box.x + 60, box.y + 45, { steps: 3 });
      if (i === 30) (await send("touchStart", [finger(i), tap]), await send("touchEnd", [finger(i)]));
    }
    await send("touchEnd", []);
    const seen = await seenLine(p);
    expect(seen.length, second).toBeGreaterThan(20);
    expect(seen, second).toEqual([...seen].sort((x, y) => y - x));
    const stood = await lineAt(b);
    await push(b);
    expect(await lineAt(b), second).toBe(stood + 1);
  }
  await ctx.close();
});

test("print keeps the picture and leaves the controls out; a board that cannot be drawn says why", async ({ page: p }) => {
  const b = await open(p, "loans.mdx");
  await p.emulateMedia({ media: "print" });
  await expect(b.locator(".cbl-mark").first()).toBeVisible();
  await expect(b.locator(".cbl-line")).toBeVisible();
  await expect(b.locator(".cbl-range, .cbl-more")).toHaveCount(2);
  for (const c of await b.locator(".cbl-range, .cbl-more").all()) await expect(c).toBeHidden();
  await b.screenshot({ path: test.info().outputPath("print.png") });
  await p.emulateMedia({ media: "screen" });

  // A list cut at ten says so on paper, where its button does not show.
  const cut = await open(p, "many.mdx");
  await p.emulateMedia({ media: "print" });
  await expect(listed(cut)).toHaveCount(10);
  await expect(cut.locator(".cbl-more")).toBeHidden();
  const [, all] = /: (\d+) cases$/.exec(await head(cut, "over").innerText())!;
  await expect(cut.locator(".cbl-head")).toHaveText(`The cases over the line, highest first: 10 of ${all}`);
  await cut.locator(".cbl-over").screenshot({ path: test.info().outputPath("print-cut.png") });
  await p.emulateMedia({ media: "screen" });

  await open(p, "refused.mdx");
  await expect(picture(p)).toHaveCount(0);
  await expect(p.locator(".caseboard .cb-warning")).toHaveText('No picture, only the rows: no case has a number in "weeks"');
  await expect(p.locator(".caseboard .cb-row:visible").first()).toBeVisible();
});

test("the exported file works opened from disk", async ({ browser }) => {
  test.setTimeout(90_000);
  const out = test.info().outputPath("loans.html");
  const code = await new Promise<number | null>((done) => {
    spawn("bun", ["scripts/wiki-export-html.ts", WIKI, "loans.mdx", out, "--base", BASE], { cwd: REPO_ROOT, stdio: "ignore" }).on("exit", done);
  });
  expect(code).toBe(0);
  const p = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const errors: string[] = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(pathToFileURL(out).href);
  const b = picture(p);
  await b.screenshot({ path: test.info().outputPath("export.png") });
  await dragAndKeys(p, b);
  await mark(b, "114").click();
  await expect(b.locator(".cb-dots-say")).toHaveText("LIB-114 — came back late, 21 days: Shelf 15");
  await b.locator(".cbl-none").getByRole("link", { name: "LIB-200" }).click();
  await expect(p.locator("#case-lib-200")).toBeInViewport();
  for (const way of Object.keys(LOST)) await letGo(p, b, way);
  await b.locator(".cbl-range").press("Home");
  await ctrlClick(p, b);
  await p.setViewportSize({ width: 1280, height: 1600 });
  await staysAtTheEnd(p, b, "exported file");
  await p.setViewportSize({ width: 1280, height: 1300 });
  const walk: Walk = { boards: [0], open: [false, true], afters: ["nothing", 0.5], spots: ["end", "whole", "part", "above"] };
  const found = await b.evaluate(standing, walk);
  expect(found.faults).toEqual([]);
  expect(found.seen.roomy).toBeGreaterThan(20);
  expect(errors).toEqual([]);
  await p.close();
});
