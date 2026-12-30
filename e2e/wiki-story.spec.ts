/**
 * A `<Story>` («Follow one case», `src/format/story-view.ts`) in the /wiki
 * reader: a real muninn over throwaway wikis.
 *
 * What a unit test cannot show: a click or a key press on a case button shows
 * that case's path, text and list, in that story only; from the top of the
 * buttons to the bottom of the drawing is at most 300 px and both text lines
 * stay on one line at their limits, in letters as wide as they come; the
 * drawing scrolls in its own box in a narrow window, and is whole in a Fold and
 * in More; code and pills keep «In short» one line high and wide; Tab never
 * reaches the tables under the drawing, and a jump to one shows them; and faint
 * words read at 4.5:1 in both themes.
 *
 * The window is as high as the page where the mouse is used by place: the
 * reader scrolls to the top just after it opens.
 *
 * Synthetic fixtures only: an invented library.
 */

import { test, expect, type Locator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { READER_ONLY_OFF_CLASS } from "../src/format/reader-lens.ts";
import { colorParser, paintedContrast } from "./contrast.ts";

const PORT = e2ePort("wiki-story");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const table = (head: string, rows: string[]) => [`| ${head} |`, "|---|---|---|", ...rows.map((r) => `| ${r} |`)].join("\n");
const story = (title: string, steps: string[], cases: string[]) =>
  `<Story title="${title}">\n\n${table("Step | Who | What happens", steps)}\n\n${table("Case | Path | In short", cases)}\n\n</Story>\n`;

const BOOK = story(
  "A book you want",
  [
    "Ask | You | You ask for a book.",
    "Look | The library | A librarian looks for it on the shelf.",
    "Order | The library | The library orders it from **another town**.",
    "Send | The other town | They post the book.",
    "Fetch | You | You fetch it at the desk.",
  ],
  ["On the shelf | Ask → Look → Fetch | You have it today.", "In another town | Ask → Look → Order → Send → Fetch | It takes a week."],
);
const LATE = story("A book you kept", ["Remind | The library | You get a letter.", "Bring back | You | You bring it back.", "Pay | You | You pay for a new one."], ["Found it | Remind → Bring back | Nothing to pay.", "Lost it | Remind → Pay | You pay."]);

// Every limit at once: 8 steps, 5 cases, 4 rows, 75 characters of case names and 90 in «In short».
const STEPS = "Ask Look Phone Order Send Sort Shelve Fetch".split(" ");
const WHO = ["You", "The library", "You", "The library", "The other town", "The post office", "The library", "You"];
const NAMES = ["When mum wants one", "Women who swim", "A warm summer", "Wild wet museum", "Open on Sundays"];
const SHORT = "Mmmm, we want to know how a man who swims in warm wool will manage when women warm him up.";
const FULL = story(
  "Everything at once",
  STEPS.map((s, i) => `${s} | ${WHO[i]} | ${s}, one sentence on what happens.`),
  NAMES.map((n, i) => `${n} | ${STEPS.filter((_, k) => i === 0 || k === 0 || k === 7 || k % 5 !== i).join(" → ")} | ${SHORT}`),
);

/** «In short» with inline markup, one story each; «Narrow code» is narrow as words and not as code. */
const MARKED: Record<string, string> = {
  "A pill": 'It takes a week. <Pill tone="warn">Slow</Pill> <Verdict value="no">Not today</Verdict>',
  Code: "The desk writes `book-17` on a card, and **you** get *that* card from `the desk`.",
  "Code and pill": 'Mm, we `write` the warm wool women a warm letter now and we wait. <Pill tone="rec">Swim</Pill>',
  "Narrow code": "Mmmm, we warm women when women swim now: `list.till/fill.ill/lift.lit` `tilt.ill/fill.till.i`",
  "Small text": `${SHORT.slice(0, 74)} \`warm\` him.`,
  "Line refs": "The wait of four days is set at `src/desk/loans.ts:12` and `src/desk/cards.ts:7`.",
};
const markedStory = (name: string) => story(name, ["Ask | You | You ask.", "Fetch | You | You fetch it."], [`${name} | Ask → Fetch | ${MARKED[name]}`]);

// Links and a fact-check chip in both tables: each is a tab stop there.
const LINKED = story(
  "A linked book",
  ["Ask | You | You ask, as [[two]] says.", 'Fetch | You | <Fact v="ok" n="1">You fetch it</Fact> at [the desk](https://example.com/desk).'],
  ["On the shelf | Ask → Fetch | See [[two]].", "Lent out | Ask → Fetch | You wait."],
);

const page = (title: string, body: string) => `---\ntitle: ${title}\ntype: note\n---\n\n# ${title}\n\n<Tldr>\n\n**In short:** two ways through the library.\n\n</Tldr>\n\n${body}`;
const PAGES: Record<string, string> = {
  "notes/two.mdx": page("The library", `${BOOK}\n## Later\n\n${LATE}`),
  "notes/full.mdx": page("Full", FULL),
  "notes/fold.mdx": page("Fold", `<Fold title="Everything at once">\n\n${FULL}\n</Fold>\n`).replace("\n</Tldr>", `\n<More>\n\n${BOOK}\n</More>\n\n</Tldr>`),
  "notes/pair.mdx": page("Pair", `<Fold title="Two stories">\n\nText before.\n\n${BOOK}\n${LATE}\n<Chart kind="bars" value="Days">\n\n| Books | Days |\n|---|---|\n| One | 3 |\n| Two | 5 |\n\n</Chart>\n\n</Fold>\n`),
  "notes/marked.mdx": page("Marked", Object.keys(MARKED).map(markedStory).join("\n")),
  "notes/linked.mdx": page("Linked", `Before the story.\n\n${LINKED}\nAfter it, [the end](https://example.com/end).\n`),
  "notes/refused.mdx": page("Refused", BOOK.replace("Ask → Look → Fetch", "Ask → Search → Fetch")),
};

let server: ChildProcess | undefined;
let base = "";

test.beforeAll(async ({}, info) => {
  info.setTimeout(90_000);
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-story-"));
  await mkdir(path.join(base, "notes"));
  for (const [rel, text] of Object.entries(PAGES)) await writeFile(path.join(base, rel), text, "utf8");
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...e2eEnv(), DASHBOARD_PORT: String(PORT), DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false", WIKI_EXTRA: `e2e-story=${base}` },
    stdio: "ignore",
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/wiki/pages?wiki=e2e-story`)).ok) break;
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

const open = async (p: Page, rel: string, lens = "overview") => {
  await p.goto(`${BASE}/wiki?wiki=e2e-story&relPath=${encodeURIComponent(rel)}&lens=${lens}`);
  await expect(p.locator(".wiki-article table").first()).toBeAttached();
};
const storyAt = (p: Page, title: string) => p.locator(`section.st[aria-label="${title}"]`);
const pick = (s: Locator, name: string) => s.getByRole("button", { name, exact: true });

/** The case a story shows: its button, text, list, and what is strong in the drawing. */
async function expectCase(s: Locator, name: string, short: string, steps: string[]): Promise<void> {
  await expect(s.locator('.st-pick[aria-pressed="true"]')).toHaveText([name]);
  await expect(s.locator(".st-say:visible")).toHaveCount(1);
  await expect(s.locator(".st-say:visible")).toContainText(short);
  await expect(s.locator(".st-step:visible > strong:first-child")).toHaveText(steps);
  await expect(s.locator(".st-line:visible")).toHaveCount(steps.length - 1);
  const drawn = await s.locator(".st-box").evaluateAll((boxes) =>
    boxes.map((b) => {
      const rect = b.querySelector("rect")!;
      const number = [...b.querySelectorAll(".st-num")].find((n) => getComputedStyle(n).display !== "none")?.querySelector("text")?.textContent ?? null;
      return { name: [...b.querySelectorAll(":scope > text")].map((t) => t.textContent).join(" "), number, strong: getComputedStyle(rect).strokeWidth === "2px" };
    }),
  );
  expect(drawn.filter((b) => b.strong).map((b) => b.name).sort()).toEqual([...steps].sort());
  expect(drawn.filter((b) => b.number).sort((a, b) => Number(a.number) - Number(b.number)).map((b) => b.name)).toEqual(steps);
}

const SHELF = ["On the shelf", "You have it today.", ["Ask", "Look", "Fetch"]] as const;
const TOWN = ["In another town", "It takes a week.", ["Ask", "Look", "Order", "Send", "Fetch"]] as const;
const expectBook = (s: Locator, [name, short, steps]: readonly [string, string, readonly string[]]) => expectCase(s, name, short, [...steps]);

test("the first case is shown; a click and a key press show another, in that story only", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 2400 });
  await open(p, "notes/two.mdx", "all");
  const book = storyAt(p, "A book you want");
  const late = storyAt(p, "A book you kept");
  await expectBook(book, SHELF);

  await pick(book, "In another town").click();
  await expectBook(book, TOWN);
  await expectCase(late, "Found it", "Nothing to pay.", ["Remind", "Bring back"]);

  await pick(book, "On the shelf").focus();
  await p.keyboard.press("Enter");
  await expectBook(book, SHELF);
  await p.keyboard.press("Tab");
  await p.keyboard.press("Space");
  await expectBook(book, TOWN);

  await pick(late, "Lost it").click();
  await expectCase(late, "Lost it", "You pay.", ["Remind", "Pay"]);
  await expectBook(book, TOWN);
});

test("the table button swaps the drawing and the two tables", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 2400 });
  await open(p, "notes/two.mdx", "all");
  const s = storyAt(p, "A book you want");
  // Under the drawing they are clipped to a pixel and `visibility: hidden`, so nothing reads them there.
  const tables = s.locator(".vc-table");
  await expect(tables).toHaveCSS("width", "1px");
  await pick(s, "Table").click();
  await expect(s.locator("table:visible")).toHaveCount(2);
  expect((await tables.boundingBox())!.width).toBeGreaterThan(600);
  await expect(s.locator("svg, .st-cases, .st-steps")).toHaveCount(3);
  await expect(s.locator(":is(svg, .st-cases, .st-steps):visible")).toHaveCount(0);
  await pick(s, "Drawing").click();
  await expectBook(s, SHELF);
  await expect(tables).toHaveCSS("width", "1px");
});

/** Top of the buttons to the bottom of the drawing, and lines of text above it. */
const measure = (s: Locator) =>
  s.evaluate((el) => {
    const box = (sel: string) => el.querySelector(sel)!.getBoundingClientRect();
    const says = [...el.querySelectorAll<HTMLElement>(".st-say")].find((e) => e.offsetHeight > 0)!;
    return {
      height: box(".st-svg").bottom - box(".st-cases").top,
      drawing: box(".st-svg").height,
      buttons: box(".st-cases").height,
      short: says.offsetHeight,
      room: box(".st-scroll").width - box(".st-svg").width,
      bottom: box(".st-svg").bottom,
    };
  });

test("at every limit, in wide letters: one line of buttons, one line of text, 300 px in all, on the first screen", async ({ page: p }) => {
  expect([NAMES.join("").length, SHORT.length]).toEqual([75, 90]);
  await p.setViewportSize({ width: 1440, height: 900 });
  await open(p, "notes/full.mdx");
  const s = storyAt(p, "Everything at once");
  for (const name of NAMES) {
    await pick(s, name).click();
    const m = await measure(s);
    expect(m.height, name).toBeLessThanOrEqual(300);
    expect(m, name).toMatchObject({ buttons: 24, short: 20, drawing: 240 });
    expect(m.room, name).toBeGreaterThanOrEqual(0);
    expect(m.bottom, name).toBeLessThanOrEqual(900);
  }
});

for (const [where, title] of [["a Fold", "Everything at once"], ["More", "A book you want"]] as const) {
  test(`in ${where} the whole drawing shows at full size`, async ({ page: p }) => {
    await p.setViewportSize({ width: 1440, height: 900 });
    await open(p, "notes/fold.mdx");
    const s = storyAt(p, title);
    await s.evaluate((el) => (el.closest("details")!.open = true));
    const got = await s.evaluate((el) => {
      const box = el.querySelector<HTMLElement>(".st-scroll")!;
      const [svg, view, outer] = [el.querySelector("svg.st-svg")!, box, el.closest(".fold, .tldr")!].map((e) => e.getBoundingClientRect());
      const sizes = [...el.querySelectorAll(".st-svg text")].map((t) => parseFloat(getComputedStyle(t).fontSize));
      return { cut: box.scrollWidth - box.clientWidth, right: svg!.right <= view!.right + 0.01, inside: svg!.left >= outer!.left && svg!.right <= outer!.right, width: svg!.width, text: Math.min(...sizes) >= 11 };
    });
    expect(got).toEqual({ cut: 0, right: true, inside: true, width: 662, text: true });
    await expect(s.locator(".st-scroll")).not.toHaveAttribute("tabindex");
    expect(await p.evaluate(() => { const w = document.querySelector("#articleWrap")!; return [document.documentElement, w].map((e) => e.scrollWidth - e.clientWidth); })).toEqual([0, 0]);
  });
}

/** The outer edges of a story's painted frame (its box, and what an outline or a spread shadow adds
 *  around it), the bottom of the text or block before it and the top of the block after it. */
const frame = (s: Locator) =>
  s.evaluate((el) => {
    const css = getComputedStyle(el);
    const spread = Math.max(0, ...[...css.boxShadow.matchAll(/(-?[\d.]+)px(?=\s*(?:,|$|inset))/g)].map((m) => Number(m[1])));
    const line = css.outlineStyle === "none" ? 0 : parseFloat(css.outlineWidth) + parseFloat(css.outlineOffset);
    const [r, out] = [el.getBoundingClientRect(), Math.max(spread, line)];
    const place = document.createRange();
    if (el.previousSibling) place.selectNode(el.previousSibling);
    return { top: r.top - out, bottom: r.bottom + out, before: place.getBoundingClientRect().bottom, after: el.nextElementSibling!.getBoundingClientRect().top };
  });

test("two stories after each other in a Fold keep their frames apart, and text and a chart keep their distance", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 1800 });
  await open(p, "notes/pair.mdx");
  const [book, late] = [storyAt(p, "A book you want"), storyAt(p, "A book you kept")];
  await book.evaluate((el) => (el.closest("details")!.open = true));
  const [a, b] = [await frame(book), await frame(late)];
  expect(b.top - a.bottom).toBeGreaterThanOrEqual(8);
  expect(a.top - a.before).toBeGreaterThanOrEqual(15);
  expect(b.after - b.bottom).toBeGreaterThanOrEqual(15);
});

test("with forced colours a story in a Fold still has a visible frame", async ({ page: p }) => {
  await p.emulateMedia({ forcedColors: "active" });
  await open(p, "notes/pair.mdx");
  const s = storyAt(p, "A book you want");
  await s.evaluate((el) => (el.closest("details")!.open = true));
  // The browser drops every shadow here, so the frame has to be a line.
  await expect(s).toHaveCSS("box-shadow", "none");
  const line = await s.evaluate((el) => {
    const css = getComputedStyle(el);
    const seen = (width: string, style: string, color: string) => style !== "none" && parseFloat(width) >= 1 && color !== css.backgroundColor && !/^rgba\(.*, 0\)$/.test(color);
    return seen(css.outlineWidth, css.outlineStyle, css.outlineColor) || seen(css.borderTopWidth, css.borderTopStyle, css.borderTopColor);
  });
  expect(line).toBe(true);
});

/** Where Tab stands: the control's text, and whether it is in the tables; and how wide the tables are drawn. */
const tabStop = (s: Locator) =>
  s.evaluate((el) => {
    const at = document.activeElement!;
    const tables = el.querySelector(".vc-table")!;
    return { at: at.textContent!.trim(), inStory: el.contains(at), inTables: tables.contains(at), wide: tables.getBoundingClientRect().width > 1 };
  });

test("Tab goes from the drawing's own controls past the tables, which stay shut", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 2400 });
  await open(p, "notes/linked.mdx");
  const s = storyAt(p, "A linked book");
  await pick(s, "Lent out").focus();
  const stops: Awaited<ReturnType<typeof tabStop>>[] = [];
  do {
    await p.keyboard.press("Tab");
    stops.push(await tabStop(s));
  } while (stops.at(-1)!.at !== "the end" && stops.length < 12);
  expect(stops.filter((x) => x.inTables || x.wide)).toEqual([]);
  expect(stops.map((x) => x.at)).toEqual(["two", "two", "the desk", "the end"]);
  await p.keyboard.press("Shift+Tab");
  expect(await tabStop(s)).toMatchObject({ at: "the desk", inTables: false, wide: false });
  // With the tables chosen, their links and the fact-check chip are stops again.
  await pick(s, "Table").click();
  await expect(s.locator(".vc-table").getByRole("link", { name: "two" }).first()).toBeVisible();
  await s.locator(".vc-table button.fc-chip").focus();
  expect(await tabStop(s)).toMatchObject({ inTables: true, wide: true });
});

test("a jump to something in the tables shows them, with the button pressed", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 900 });
  await open(p, "notes/linked.mdx");
  const s = storyAt(p, "A linked book");
  await s.locator(".vc-table .fc-mark").evaluate((e) => (e.id = "the-claim"));
  await p.evaluate(() => { location.hash = "the-claim"; });
  await expect(pick(s, "Table")).toHaveAttribute("aria-pressed", "true");
  await expect(pick(s, "Drawing")).toHaveAttribute("aria-pressed", "false");
  await expect(s.locator("#the-claim")).toBeInViewport();
  await expect(s.locator("svg.st-svg")).toBeHidden();
  await pick(s, "Drawing").click();
  await expect(s.locator("svg.st-svg")).toBeVisible();
  expect(await tabStop(s)).toMatchObject({ wide: false });
  // A jump to a place outside the tables leaves the drawing.
  await s.locator(".st-step").first().evaluate((e) => (e.id = "the-step"));
  await p.evaluate(() => { location.hash = "the-step"; });
  await expect(s.locator("#the-step")).toHaveClass(/wiki-hash-flash/);
  await expect(pick(s, "Drawing")).toHaveAttribute("aria-pressed", "true");
});

test("Explain reads the tables in a selection over the story, and paper has them", async ({ page: p }) => {
  await open(p, "notes/linked.mdx");
  const s = storyAt(p, "A linked book");
  const read = await p.evaluate((off) => {
    const a = document.querySelector(".wiki-article")!;
    getSelection()!.selectAllChildren(a);
    document.documentElement.classList.add(off);
    const text = getSelection()!.toString();
    document.documentElement.classList.remove(off);
    return text;
  }, READER_ONLY_OFF_CLASS);
  expect(read).toContain("Before the story.");
  expect(read).toContain("You fetch it");
  expect(read).toContain("Ask → Fetch");
  expect(read).toContain("After it, the end.");
  await p.emulateMedia({ media: "print" });
  await expect(s.locator("table:visible")).toHaveCount(2);
  await expect(s.locator("table").first()).toHaveCSS("visibility", "visible");
});

for (const lens of ["overview", "all"])
  test(`${lens}: code and pills keep «In short» one line of 20 px, with no text under 11 px`, async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 2400 });
  await open(p, "notes/marked.mdx", lens);
  const got: Record<string, unknown> = {};
  for (const name of Object.keys(MARKED)) {
    const s = storyAt(p, name);
    const small = await s.locator(".st-say").evaluate((say) =>
      [say, ...say.querySelectorAll("*")].filter((x) => x.getClientRects().length > 0 && parseFloat(getComputedStyle(x).fontSize) < 11).map((x) => x.className || x.tagName),
    );
    got[name] = { short: await s.locator(".st-short").evaluate((e) => e.getBoundingClientRect().height), small };
  }
  expect(got).toEqual(Object.fromEntries(Object.keys(MARKED).map((name) => [name, { short: 20, small: [] }])));
  // What the width estimate does not count is not drawn: a line ref's border, a cross-wiki link's arrow.
  const drawn = await storyAt(p, "Line refs").locator(".st-say").evaluate((say) => {
    const ref = say.querySelector("code.code-ref")!;
    ref.classList.add("wiki-xlink");
    return [getComputedStyle(ref).borderLeftWidth, getComputedStyle(ref, "::after").content];
  });
  expect(drawn).toEqual(["0px", "none"]);
});

test("in a narrow window the drawing scrolls in its own box, by key too, and the page does not", async ({ page: p }) => {
  await p.setViewportSize({ width: 390, height: 844 });
  await open(p, "notes/two.mdx");
  const s = storyAt(p, "A book you want");
  const box = s.locator(".st-scroll");
  const overflow = () => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await box.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await expect(box).toHaveAttribute("tabindex", "0");
  await box.focus();
  await p.keyboard.press("ArrowRight");
  await expect.poll(() => box.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
  await pick(s, "In another town").click();
  await expectBook(s, TOWN);
  // At full width it needs no scrolling, so it is no tab stop.
  await p.setViewportSize({ width: 1440, height: 900 });
  await expect(box).not.toHaveAttribute("tabindex");
});

test("a story that cannot be drawn is its two tables, with no buttons", async ({ page: p }) => {
  await open(p, "notes/refused.mdx");
  await expect(p.locator(".wiki-article table:visible")).toHaveCount(2);
  await expect(p.locator("section.st")).toHaveCount(0);
});

/** Contrast of a drawn part's paint against the fill of the box or lane behind it. */
async function drawnContrast(p: Page, s: Locator): Promise<Record<string, number>> {
  const parse = await colorParser(p);
  return s.evaluate((el, parse) => {
    const lum = (c: string) => {
      const [r, g, b] = parse(c).slice(0, 3).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const css = (e: Element, k: "fill" | "stroke") => getComputedStyle(e)[k];
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const lane = css(el.querySelector(".st-lane")!, "fill");
    const boxes = [...el.querySelectorAll(".st-box")];
    const faint = boxes.find((b) => getComputedStyle(b.querySelector("rect")!).strokeWidth === "1px")!;
    const strong = boxes.find((b) => getComputedStyle(b.querySelector("rect")!).strokeWidth === "2px")!;
    const inBox = (b: Element) => ratio(css(b.querySelector(":scope > text")!, "fill"), css(b.querySelector("rect")!, "fill"));
    const num = [...strong.querySelectorAll(".st-num")].find((n) => getComputedStyle(n).display !== "none")!;
    return {
      "text: a faint step": inBox(faint),
      "text: a step on the path": inBox(strong),
      "text: a lane's name": ratio(css(el.querySelector(".st-who")!, "fill"), lane),
      "text: a number": ratio(css(num.querySelector("text")!, "fill"), css(num.querySelector("circle")!, "fill")),
      "line: strong": ratio(css([...el.querySelectorAll(".st-line")].find((g) => getComputedStyle(g).display !== "none")!.querySelector("path")!, "stroke"), lane),
      "faint: a line": ratio(css(el.querySelector(".st-lines path")!, "stroke"), lane),
      "faint: a box": ratio(css(faint.querySelector("rect")!, "stroke"), lane),
    };
  }, parse);
}

for (const scheme of ["light", "dark"] as const) {
  test(`words read at 4.5:1 and faint lines are seen, ${scheme}`, async ({ page: p }) => {
    await p.emulateMedia({ colorScheme: scheme });
    await open(p, "notes/two.mdx");
    const s = storyAt(p, "A book you want");
    const got = await drawnContrast(p, s);
    for (const [part, ratio] of Object.entries(got)) expect(ratio, `${part}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(part.startsWith("text") ? 4.5 : part.startsWith("line") ? 3 : 1.8);
    for (const words of [pick(s, "On the shelf"), pick(s, "In another town"), s.locator(".st-say:visible"), s.locator(".st-step:visible").first()]) {
      expect(await paintedContrast(words)).toBeGreaterThanOrEqual(4.5);
    }
  });
}

test("without the page's script the first case is there, by name, and no button", async ({ page: p }) => {
  await open(p, "notes/two.mdx");
  await p.evaluate(() => document.documentElement.classList.remove("st-js"));
  const s = storyAt(p, "A book you want");
  await expect(s.locator("button:visible")).toHaveCount(0);
  await expect(s.locator(".st-say:visible")).toHaveText(["On the shelf: You have it today."]);
  await expect(s.locator(".st-step:visible")).toHaveCount(3);
  // The tables are clipped as a chart's are, and not hidden from a screen reader.
  await expect(s.locator("table")).toHaveCount(2);
  for (const t of await s.locator(".vc-table, table").all()) await expect(t).toHaveCSS("visibility", "visible");
});
