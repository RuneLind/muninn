import { expect, test, type Page } from "@playwright/test";
import { PALETTES } from "../src/dashboard/views/components/palettes.ts";
import { COMPONENT_NAMES } from "../src/format/component-spec.ts";
import { ANSWER } from "./answer-fixture.ts";
import { colorParser, paintedMeasure, token } from "./contrast.ts";
import { drawnPages, id, openRun, serve, step } from "./phone-fixture.ts";

/**
 * The number strip, the marks, the page titles and how well the words can be read, as a browser draws them. A
 * unit test reads the CSS, and cannot see that a number is cut, that a box has
 * left its strip, or that a page's own rule wins over the shared one.
 *
 * On the shared server. The strips are filled by the pages' own scripts and then
 * with numbers of the spec's own; the marks are put in with the classes of the
 * page's own style sheet, so no rows are needed.
 *
 * Not tried: the title of /benchmark, whose table is not in `db/init.sql`.
 */

test.beforeEach(async ({ page }) => {
  // What these pages ask the search service for.
  await page.route("**/api/search/health", (r) => r.fulfill({ json: { status: "ok" } }));
  await page.route("**/api/search/collections", (r) => r.fulfill({ json: { collections: [{ name: "alpha", document_count: 29_602, chunk_count: 301_458, embedding_count: 301_458 }] } }));
  await page.route("**/api/{search,research}/{overview,document/**}", (r) => r.fulfill({ status: 503, json: { error: "not in this spec" } }));
  await page.route("**/api/indexing/overview", (r) => r.fulfill({ json: { total: 4, classes: [], tiles: [
    { label: "Healthy", value: "2", sub: "of 4 collections" }, { label: "Stale", value: "1", sub: "ferns", tone: "warning" },
    { label: "Drift", value: "0", sub: "none" }, { label: "Running", value: "1", sub: "mosses", tone: "success" },
  ] } }));
  await page.route("**/api/answer-checks?*", (r) => r.fulfill({ json: {
    outcomes: [{ state: "done", reason: null, count: 8 }, { state: "failed", reason: "time_up", count: 2 }], marks: { full: 7, red: 3 },
    medianMs: 4200, slowestMs: 17_500, answersWithRed: 2, longAnswers: 1, redCount: 0, reds: [],
  } }));
});

/** Every page with a strip, its strip, and how many boxes the page puts in it. */
const STRIPS: [string, string, number][] = [
  ["/status#overview", "#overviewTiles", 6],
  ["/status#memsearch", "#msStatsBar", 4],
  ["/traces", "#statsBar", 4],
  ["/logs", "#statsBar", 4],
  ["/search", "#statsBar", 4],
  ["/agents", ".summary-tiles", 4],
  ["/models", ".summary-tiles", 4],
  ["/indexing", ".summary-tiles", 4],
  ["/answer-checks", ".summary-tiles", 6],
];
const WIDTHS = [320, 390, 600, 601, 1100, 1440];
/** Verdana is as wide as the letters get on another machine. */
const WIDER = "* { font-family: Verdana, 'DejaVu Sans', sans-serif !important; }";

type Strip = { faults: string[]; columns: number };

/** What is wrong with a strip: a box or a text that is cut, broken inside a word, or outside. */
function strip(page: Page, selector: string, values: string[] | null): Promise<Strip> {
  return page.evaluate(([selector, values]) => {
    const el = document.querySelector<HTMLElement>(selector)!;
    const boxes = [...el.querySelectorAll<HTMLElement>(".s-tile")];
    if (values) boxes.forEach((b, i) => (b.querySelector(".s-tile-value")!.textContent = values[i % values.length]!));
    const faults: string[] = [], outer = el.getBoundingClientRect(), wide = document.documentElement.clientWidth;
    if (outer.left < 0 || outer.right > wide + 0.5) faults.push(`the strip is ${outer.left} to ${outer.right} on a screen of ${wide}`);
    if (el.scrollWidth > el.clientWidth) faults.push("the strip hides something");
    for (const b of boxes) {
      const name = b.textContent!.trim(), r = b.getBoundingClientRect();
      if (r.width === 0) faults.push(`«${name}» is not shown`);
      if (r.left < outer.left || r.right > outer.right + 0.5) faults.push(`«${name}» is outside its strip`);
      for (const part of b.children) {
        if (part.scrollWidth > part.clientWidth + 1 || part.getBoundingClientRect().right > r.right + 0.5) faults.push(`«${part.textContent}» is cut`);
        for (const node of part.childNodes) for (const word of node.textContent!.matchAll(/[^\s–—-]+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          if (new Set([...range.getClientRects()].map((x) => Math.round(x.top))).size > 1) faults.push(`«${word[0]}» is broken`);
        }
      }
    }
    return { faults, columns: new Set(boxes.map((b) => Math.round(b.getBoundingClientRect().left))).size };
  }, [selector, values] as const);
}

for (const [url, selector, boxes] of STRIPS) {
  test(`${url}: no number is cut and no box leaves the strip, at any width`, async ({ page }) => {
    await page.goto(url);
    await expect(page.locator(`${selector} .s-tile`)).toHaveCount(boxes);
    for (const wider of [false, true]) {
      if (wider) await page.addStyleTag({ content: WIDER });
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        const where = `${width} px${wider ? ", wider letters" : ""}`;
        const received = await strip(page, selector, null);
        expect(received.faults, `${where}, as received`).toEqual([]);
        const short = await strip(page, selector, ["42", "17.5s", "301,458"]);
        expect(short.faults, `${where}, short numbers`).toEqual([]);
        if (width <= 600) expect(short.columns, `${where}: two columns`).toBe(2);
        expect((await strip(page, selector, ["1,234,567,890,123", "7", "$1,234,567.89"])).faults, `${where}, long numbers`).toEqual([]);
      }
    }
  });
}

test("on /answer-checks failed checks and red marks have their tones, and a label is text", async ({ page }) => {
  await page.route("**/answer-checks", async (r) => {
    const response = await r.fetch();
    await r.fulfill({ response, body: (await response.text()).replace('"failed":"', '"failed":"<b>') });
  });
  await page.goto("/answer-checks");
  await expect(page.locator(".s-tile-label")).toHaveText(["Checks", "<b>Failed", "Left out", "Time, median", "Answers with a red mark", /^Answers with over/]);
  const tones = () => page.locator(".s-tile").evaluateAll((all) => all.map((e) => e.className));
  expect(await tones()).toEqual(["s-tile", "s-tile s-tile-warning", "s-tile", "s-tile", "s-tile s-tile-error", "s-tile"]);
  await expect(page.locator(".s-tile-sub")).toHaveText(["slowest 17.5 s", "2 of 8", "the rest is not checked"]);

  await page.route("**/api/answer-checks?*", (r) => r.fulfill({ json: {
    outcomes: [{ state: "done", reason: null, count: 8 }], marks: { full: 8 }, medianMs: 4200, slowestMs: 17_500, answersWithRed: 0, longAnswers: 0, redCount: 0, reds: [],
  } }));
  await page.reload();
  await expect(page.locator(".s-tile-sub").nth(1)).toHaveText("0 of 8");
  expect(await tones(), "nothing failed and nothing is red").toEqual(Array(6).fill("s-tile"));
});

test("the box to press on /traces is told apart by a pointer and by the keyboard, inside the strip", async ({ page }) => {
  await page.goto("/traces");
  const box = page.locator("#statsBar button.s-tile");
  await expect(box).toHaveCount(1);
  const ground = () => box.evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(await ground()).toBe(await token(page, "--bg-panel", "backgroundColor"));
  await box.hover();
  expect(await ground()).toBe(await token(page, "--bg-surface", "backgroundColor"));
  await page.locator("#filterName").focus();
  await page.keyboard.press("Shift+Tab");
  await expect(box).toBeFocused();
  await expect(box).toHaveCSS("outline-style", "solid");
  await expect(box).toHaveCSS("outline-offset", "-2px");
});

test("a box has its tone, also with forced colours and on paper, and the strip its lines", async ({ page }) => {
  await page.goto("/agents");
  await page.evaluate(() => {
    const { tileHtml } = window as unknown as { tileHtml: (t: object) => string };
    const box = document.createElement("div");
    box.id = "probe";
    box.className = "summary-tiles";
    box.style.cssText = "position: fixed; inset: 0 auto auto 0; margin: 0; z-index: 9999";
    // No text: what is seen in a box is then its tone.
    box.innerHTML = ["error", "warning", "success", "info", ""].map((tone) => tileHtml({ label: "", value: "", tone })).join("");
    document.body.append(box);
  });
  const boxes = page.locator("#probe .s-tile");
  const tones = await boxes.evaluateAll((all) => all.map((e) => {
    const label = e.firstElementChild!, dot = getComputedStyle(label, "::before");
    return { onTop: getComputedStyle(e).boxShadow, label: getComputedStyle(label).color, dot: dot.content === "none" ? "" : dot.backgroundColor };
  }));
  expect(tones).toEqual(await Promise.all(["error", "warning", "success", "info", ""].map(async (tone) => {
    const color = await token(page, `--status-${tone}`);
    return { onTop: tone ? `${color} 0px 2px 0px 0px inset` : "none", label: await token(page, tone ? `--ink-${tone}` : "--text-muted"), dot: /error|warning/.test(tone) ? color : "" };
  })));
  // Playwright's pictures are of the screen, also for print: on paper it is the browser that leaves a ground out, unless this says no.
  const kept = await boxes.first().evaluate((e) => [e.parentElement!, e].map((x) => getComputedStyle(x).printColorAdjust).concat(getComputedStyle(e.firstElementChild!, "::before").printColorAdjust));
  expect.soft(kept, "on paper: the lines, the line on top, the dot").toEqual(["exact", "exact", "exact"]);

  await page.emulateMedia({ forcedColors: "active" });
  // The edge is drawn as the letters are, and what is in a box starts as high with the thick line as without.
  await expect(page.locator("#probe")).toHaveCSS("border-color", await boxes.last().evaluate((e) => getComputedStyle(e).color));
  expect(new Set(await boxes.evaluateAll((all) => all.map((e) => e.firstElementChild!.getBoundingClientRect().top))).size).toBe(1);
  // The letters and the ground of a box are the system's own, as everywhere on the page.
  expect(await boxes.evaluateAll((all) => all.every((e) => getComputedStyle(e).backgroundColor === getComputedStyle(document.body).backgroundColor))).toBe(true);
  const places = await boxes.evaluateAll((all) => all.map((e) => ({ left: Math.round(e.getBoundingClientRect().left), top: Math.round(e.getBoundingClientRect().top), low: Math.round(e.getBoundingClientRect().bottom) - 3 })));
  const png = (await page.locator("#probe").screenshot()).toString("base64");
  const seen = await page.evaluate(async ([png, places]) => {
    const img = new Image();
    img.src = `data:image/png;base64,${png}`;
    await img.decode();
    const g = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height }).getContext("2d")!;
    g.drawImage(img, 0, 0);
    const at = (x: number, y: number) => g.getImageData(x, y, 1, 1).data.join();
    return places.map(({ left, top, low }, i) => {
      const ground = at(left + 60, low);
      let dot = 0;
      for (let y = top + 6; y < low; y++) for (let x = left + 14; x < left + 26; x++) dot += Number(at(x, y) !== ground);
      return { line: i === 0 || (at(left - 1, low) !== ground && at(left - 2, low) === ground), onTop: at(left + 60, top + 1) !== ground, dot: dot > 30 && dot < 70 };
    });
  }, [png, places] as const);
  expect(seen).toEqual([[true, true], [true, true], [true, false], [true, false], [false, false]].map(([onTop, dot]) => ({ line: true, onTop, dot })));
});

/**
 * The marks of a page, by the selector of the rule that gives them their shape.
 * Every mark in the page's own style sheet is tried, named here or not: each
 * rule with a colour whose class starts as `more` says, or stands beside the
 * mark's class. A name under an ink says that the mark has it; a mark with a
 * colour that no name has must have an ink of its own. Not seen unless it is
 * named: a grey mark with no rule, a rule inside `@media` or with `:` in its
 * selector, a class that starts in another way, and a colour in a `style`.
 */
type Family = {
  size: 11 | 12; more?: string; weight?: string; least?: number;
  /** The class of the box around it. */
  in?: string;
  inks?: Record<string, string>;
  /** A solid mark whose ground is not the red of an error. */
  solid?: Record<string, string>;
  /** A mark with a line around it. */
  line?: Record<string, string>;
  /** One that may break: it can hold a whole address. */
  wrap?: "normal";
};
const GREY = "--text-muted", SOLID = "--bg-panel";
/** Colours that are older than this shape and whose ground hardly shows: the first is the wiki's
 *  purple on an inset row in a light theme, the second has the ground of such a row and shows by
 *  the line around it. */
const OLDER = ["badge-concept", "tdr-chip-muted"];
/** Grey words on a ground with a colour, both as before this shape: the units of
 *  a run stand on 10% of the accent, the name of a bot in the activity list on 8% of a warning. */
const TINTED = [".badge badge-unit", ".event-bot plain"];
/** On every page, so tried where they are used. */
const SHARED: Record<string, Family> = {
  ".kind-chip": { size: 12, more: "kind-", least: 84, inks: {
    "--ink-info": "kind-watcher", "--ink-accent": "kind-task", "--ink-magenta": "kind-capture", "--ink-cyan": "kind-digest", "--ink-success": "kind-gardener", "--ink-warning": "kind-extractor",
    [GREY]: "kind-chat kind-research kind-factcheck kind-profile",
  } },
  ".dchip": { size: 11, inks: {
    "--ink-warning": "dchip-attn dchip-fallback dchip-legacy", "--ink-accent": "dchip-config dchip-pinned", "--ink-success": "dchip-override dchip-owner", "--ink-info": "dchip-env", "--ink-magenta": "dchip-fixed",
    [GREY]: "dchip-derived dchip-default dchip-none",
  } },
};
const IN_A_RUN: Record<string, Family> = {
  ".stt-chip": { size: 11, inks: { "--ink-accent": "plain stt-chip-reinjected" } },
  ".stt-badge": { size: 11, inks: { "--ink-cyan": "plain", "--ink-warning": "stt-warn", "--ink-error": "stt-err" } },
  ".tdr-chip": { size: 11, wrap: "normal", inks: { "--ink-accent": "plain", "--ink-warning": "tdr-chip-warn", "--ink-error": "tdr-chip-err", "--ink-success": "tdr-chip-success", "--text-dim": "tdr-chip-muted" } },
};
const COLLECTION: Record<string, Family> = { ".badge": { size: 12, inks: { "--ink-cyan": "badge-collection" } } };
const MARKS: Record<string, Record<string, Family>> = {
  "/traces": {
    ".badge": { size: 12, inks: { "--ink-success": "badge-ok", [SOLID]: "badge-error", "--ink-accent": "badge-name", "--ink-warning": "badge-bot", "--ink-tool": "badge-tools", [GREY]: "badge-quiet badge-unit" } },
    ...IN_A_RUN,
  },
  "/logs": {
    ".badge": { size: 12, solid: { "badge-fatal": "--status-magenta" }, line: { "badge-warning": "--status-warning" }, inks: {
      "--ink-success": "badge-info", "--ink-warning": "badge-warning badge-bot", [SOLID]: "badge-error badge-fatal", "--ink-cyan": "badge-debug", "--ink-accent": "badge-category",
    } },
  },
  "/search": COLLECTION,
  "/search/document/alpha/one": COLLECTION,
  "/status": {
    ".kind-chip": SHARED[".kind-chip"]!,
    ".ms-badge": { size: 12, inks: { "--ink-warning": "ms-badge-bot", "--ink-info": "ms-badge-user", "--ink-magenta": "ms-badge-scope-personal", "--ink-cyan": "ms-badge-scope-shared", [GREY]: "ms-badge-tag" } },
    ".connector-type-badge": { size: 12, inks: { "--ink-info": "claude-cli", "--ink-magenta": "copilot-sdk", "--ink-success": "openai-compat" } },
    ".detail-badge": { size: 11, inks: { "--ink-success": "active enabled shared", "--ink-accent": "completed personal", [GREY]: "cancelled disabled" } },
    ".detail-mini-item .mini-badge": { size: 11, inks: { "--ink-accent": "msgs", "--ink-warning": "deadline", "--ink-info": "quiet" } },
    ".overview-event-badge": { size: 11, in: "overview-event", weight: "600", least: 40, inks: { "--ink-info": "in", "--ink-success": "out", [SOLID]: "err", [GREY]: "sys" } },
    ".event-badge": { size: 11, in: "event", weight: "600", least: 40, inks: { "--ink-info": "type-message_in", "--ink-success": "type-message_out", [SOLID]: "type-error", "--ink-warning": "type-system" } },
    ".event-bot": { size: 11 },
    ".user-platform-badge": { size: 11, inks: { "--ink-info": "telegram", "--ink-magenta": "slack_dm slack_channel slack_assistant", [GREY]: "web" } },
    ".slack-platform-badge": { size: 11, inks: { "--ink-info": "slack_dm", "--ink-success": "slack_channel", "--ink-magenta": "slack_assistant" } },
    ".task-badge": { size: 11, inks: { "--ink-info": "reminder", "--ink-magenta": "briefing", "--ink-warning": "custom", [GREY]: "disabled" } },
    ".watcher-badge": { size: 11, inks: { "--ink-info": "email", "--ink-magenta": "calendar", "--ink-success": "github", "--ink-warning": "news", "--ink-cyan": "x", [GREY]: "disabled" } },
    ".tip-badge": { size: 11, inks: { "--ink-success": "active shared", "--ink-accent": "completed personal", [GREY]: "cancelled" } },
  },
  "/agents": { ".kind-chip": SHARED[".kind-chip"]!, ".run-bot": { size: 11, wrap: "normal", inks: { "--ink-accent": "plain" } } },
  "/models": {
    ".dchip": SHARED[".dchip"]!,
    ".rt-chip": { size: 11, inks: { "--ink-success": "rt-run", "--ink-warning": "rt-next", [GREY]: "rt-last" } },
    ".chain-wins": { size: 12, inks: { "--ink-success": "plain" } },
    ".bc-conn": { size: 11, inks: { "--text-soft": "plain" } },
  },
  "/indexing": { ".dchip": SHARED[".dchip"]! },
  "/serena": { ".status-badge": { size: 12, inks: { "--ink-warning": "starting", "--ink-accent": "indexing", "--ink-success": "running", [SOLID]: "error", [GREY]: "stopped" } } },
  "/summaries": {
    ".status-badge": { size: 12, more: "status-", inks: {
      "--ink-info": "status-fetching_transcript status-downloading status-transcribing status-harvesting_captions status-duplicate", "--ink-accent": "status-summarizing status-extracting_frames status-selecting_frames",
      "--ink-warning": "status-ingesting", "--ink-success": "status-complete", [SOLID]: "status-error", [GREY]: "status-pending",
    } },
    ".category-badge": { size: 12, inks: { "--ink-accent": "plain" } },
    ".candidate-source-badge": { size: 11, inks: { "--text-soft": "plain", "--text-primary": "data-source=x" } },
  },
  "/wiki/gardener": {
    ".gard-badge": { size: 12, more: "(badge|chip)-", line: { "badge-stale-check": "--accent" }, inks: {
      "--accent-light": "badge-concept badge-stale-check", "--ink-cyan": "badge-entity badge-lint", "--ink-warning": "badge-source chip-stale chip-unresolved", "--ink-success": "badge-create chip-applied",
      "--ink-info": "badge-update chip-approved", [SOLID]: "chip-error", [GREY]: "badge-group chip-draft chip-rejected chip-delinked",
    } },
  },
};

for (const [url, families] of Object.entries(MARKS)) {
  test(`${url}: its marks have one shape, each its own colour, and can be read in every theme and on paper`, async ({ page }) => {
    await page.goto(url);
    const themes = [["light", ""], ["dark", ""], ...PALETTES.map((p) => [p.base, p.id])];
    const [parse, contrast] = await Promise.all([colorParser(page), paintedMeasure(page)]);
    const handle = await page.evaluateHandle(([families, everywhere, themes, parse, contrast, GREY, SOLID, OLDER, TINTED]) => {
      const faults: string[] = [], root = document.documentElement, body = document.createElement("div");
      document.body.append(body);
      const classes = (s: string) => [...s.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!);
      const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).filter((r) => r instanceof CSSStyleRule);
      // What `MARK` gives a rule, and nothing else on these pages has.
      const shapes = rules.filter((r) => r.style.padding === "1px 8px" && r.style.lineHeight === "1.5" && r.style.whiteSpace === "nowrap").map((r) => r.selectorText);
      const missing = shapes.filter((s) => !families[s] && !everywhere.includes(s));
      if (missing.length) faults.push(`marks this test does not know: ${missing}`);

      const marks = Object.entries(families).flatMap(([base, f]) => {
        const around = [...classes(base).slice(0, -1), ...(f.in ? [f.in] : [])], own = classes(base).at(-1)!, more = new RegExp(`^${f.more ?? `${own}-`}`);
        const found = new Map<string, HTMLElement>();
        const add = (name: string, cls: string[], outer: string[], data?: string) => {
          const box = document.createElement("div"), mark = document.createElement("span");
          box.className = outer.join(" ");
          mark.className = [own, ...cls].join(" ");
          if (data) mark.dataset.source = data;
          mark.textContent = "ok";
          box.append(mark);
          body.append(box);
          found.set(name, mark);
        };
        add("plain", [], around);
        for (const r of rules) for (const s of r.selectorText.split(",").map((x) => x.trim())) {
          const parts = s.split(/\s+/), last = classes(parts.at(-1)!), outer = classes(parts.slice(0, -1).join(" "));
          if (s.includes(":") || outer.includes(own) || !/(^|[ ;{])(background|color)(-color)?:/.test(r.cssText) || !last.some((c) => c === own || more.test(c))) continue;
          const data = /\[data-source="(.*)"\]/.exec(s)?.[1], cls = last.filter((c) => c !== own);
          const name = data ? `data-source=${data}` : [...outer.filter((c) => !around.includes(c)), ...cls].join(" ");
          if (name && !found.has(name)) add(name, cls, [...around, ...outer], data);
        }
        for (const name of Object.values(f.inks ?? {}).join(" ").split(" ")) if (name && !found.has(name)) add(name, [name], around);
        return [...found].map(([name, mark]) => ({ f, base, name, mark, ink: Object.entries(f.inks ?? {}).find(([, names]) => names.split(" ").includes(name))?.[0] ?? (name === "plain" ? GREY : undefined) }));
      });

      /** A mark of this page that is on a list and does not need it is a fault as well. */
      const needed = new Set<string>(), may = (list: readonly string[], name: string) => list.includes(name) && !!needed.add(name);
      const probe = document.createElement("i");
      body.append(probe);
      const color = (token: string) => ((probe.style.color = `var(${token})`), getComputedStyle(probe).color);
      const bright = ([r, g, b]: number[]) => 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      /** Its place on the colour wheel, and how far it is from a grey. */
      const hue = ([r, g, b]: number[]) => ({ at: (Math.atan2(Math.sqrt(3) * (g! - b!), 2 * r! - g! - b!) * 180) / Math.PI, far: Math.max(r!, g!, b!) - Math.min(r!, g!, b!) });
      for (const { f, base, name, mark } of marks) {
        const s = getComputedStyle(mark), seen = [s.padding, s.borderRadius, s.fontWeight, s.fontSize, Number.parseFloat(s.lineHeight) / Number.parseFloat(s.fontSize), s.letterSpacing, s.textTransform, s.whiteSpace].join(" ");
        const right = `1px 8px 4px ${f.weight ?? 500} ${f.size}px 1.5 normal none ${f.wrap ?? "nowrap"}`;
        if (seen !== right) faults.push(`${base} ${name}: ${seen}, not ${right}`);
        if (f.least && mark.getBoundingClientRect().width !== f.least) faults.push(`${base} ${name}: ${mark.getBoundingClientRect().width} px wide`);
      }
      for (const [theme, palette] of themes) for (const ground of ["--bg-panel", "--bg-inset"]) {
        root.dataset.theme = theme;
        if (palette) root.dataset.palette = palette;
        else delete root.dataset.palette;
        body.style.background = `var(${ground})`;
        const under = parse(getComputedStyle(body).backgroundColor);
        for (const { f, base, name, mark, ink } of marks) {
          const s = getComputedStyle(mark), fault = (what: string) => faults.push(`${base} ${name} on ${ground}, ${theme} ${palette}: ${what}`);
          const [r, g, b, a] = parse(s.backgroundColor), own = [r, g, b].map((v, i) => v * a + under[i]! * (1 - a)), word = parse(s.color);
          if (ink && s.color !== color(ink)) fault(`its word is ${s.color}, not ${ink}`);
          if (!ink) for (const other of marks) if (other.f === f && other.mark !== mark && getComputedStyle(other.mark).color === s.color) fault(`the colour of ${other.name}`);
          const line = f.line?.[name];
          if (line ? !s.boxShadow.startsWith(`${color(line)} 0px 0px 0px 1px`) : s.boxShadow !== "none") fault(`the line around it is ${s.boxShadow}`);
          const ratio = contrast(mark, false, false), lined = s.borderTopWidth !== "0px", older = lined || (ground === "--bg-inset" && theme === "light");
          if (ratio < 4.5) fault(`its word has ${ratio.toFixed(2)}`);
          if (ink === SOLID) {
            if (s.backgroundColor !== color(f.solid?.[name] ?? "--status-error")) fault(`its ground is ${s.backgroundColor}`);
            continue;
          }
          if (a === 0) continue; // only the line
          const apart = Math.max(...own.map((v, i) => Math.abs(v - under[i]!)));
          if (apart < 12 && !(older && may(OLDER, name))) fault(`its ground is ${apart.toFixed(0)} from the one under it`);
          if (theme === "light" && bright(own) < bright(word)) fault("darker than its word");
          const [w, o] = [hue(word), hue([r, g, b])], turn = Math.abs(((w.at - o.at + 540) % 360) - 180);
          // Within 40 degrees: a neighbour on the wheel passes, cyan for blue or orange for yellow.
          const wrong = ink?.startsWith("--text") ? o.far >= 20 && !may(TINTED, `${base} ${name}`) : o.far < 15 || turn > 40;
          if (wrong) fault(`its ground ${s.backgroundColor} is not the colour of its word ${s.color}`);
        }
      }
      for (const { base, name } of marks) for (const [list, on] of [[OLDER, name], [TINTED, `${base} ${name}`]] as const) if (list.includes(on) && !needed.has(on)) faults.push(`${on} needs its place on the list no longer`);
      return { faults, paper: marks.map(({ base, name, mark, ink }) => ({ name: `${base} ${name}`, mark, keeps: ink === SOLID ? "exact" : "economy" })) };
    }, [families, Object.keys(SHARED), themes, parse, contrast, GREY, SOLID, OLDER, TINTED] as const);
    expect(await handle.evaluate((h) => h.faults)).toEqual([]);
    // A browser prints without grounds, and in a light theme the word of a solid mark is as pale as paper.
    // It darkens the pale words of a dark theme by itself, but not where the ground is kept.
    await page.emulateMedia({ media: "print" });
    expect(await handle.evaluate((h) => h.paper.flatMap(({ name, mark, keeps }) => {
      const is = getComputedStyle(mark).printColorAdjust;
      return is === keeps ? [] : [`${name}: ${is}, not ${keeps}`];
    })), "on paper a solid mark keeps its ground, and no other does").toEqual([]);
  });
}

test("every kind of job is as wide as the next, with wider letters too", async ({ page }) => {
  await page.goto("/agents");
  const names = page.locator("#probe .kind-chip");
  const widths = () => page.evaluate(() => {
    document.getElementById("probe")?.remove();
    const box = document.createElement("div");
    box.id = "probe";
    const kindChip = (window as unknown as { kindChip: (kind: string) => string }).kindChip;
    box.innerHTML = ["chat", "scheduled_task", "watcher", "gardener_drain", "capture", "research", "digest", "factcheck", "extractor", "profile", "work_map", "decision_triage"].map(kindChip).join("");
    document.body.append(box);
    return [...box.children].map((e) => e.getBoundingClientRect().width);
  });
  expect(new Set(await widths())).toEqual(new Set([84]));
  await expect(names).toHaveText(["Chat", "Task", "Watcher", "Gardener", "Capture", "Research", "Digest", "Fact check", "Extractor", "Profile", "Work map", "Triage"]);
  await page.addStyleTag({ content: WIDER });
  expect(new Set(await widths())).toEqual(new Set([84]));
});

test("a user's marks and the tooltip say where they write from in words", async ({ page }) => {
  const at = Date.now();
  await page.route(/\/api\/users(\?|$)/, (r) => r.fulfill({ json: { users: [
    { userId: "u1", username: "ada", platform: "slack_assistant", messageCount: 2, lastActive: at }, { userId: "u2", username: "bo", platform: "web", messageCount: 1, lastActive: at },
    { userId: "u3", username: "cy", platform: "<b>x", messageCount: 1, lastActive: at },
  ] } }));
  await page.route("**/api/slack-analytics*", (r) => r.fulfill({ json: {
    totalMessages: 1_000_000, uniqueUsers: 2345, totalPersonalMemories: 40, totalSharedMemories: 4,
    platformBreakdown: ["slack_assistant", "slack_dm", "slack_channel", "slack_channel_listen"].map((platform, i) => ({ platform, messages: i ? 1204 : 1, users: i ? 1204 : 1 })),
    users: [{ userId: "u1", username: "christoffer", messageCount: 1204, personalMemories: 1300, sharedMemories: 4, primaryPlatform: "slack_assistant", lastSeen: at }],
  } }));
  await page.goto("/status#users");
  await expect(page.locator("#usersMasterList .user-platform-badge")).toHaveText(["Slack assistant", "Web", "<b>x"]);
  await expect(page.locator("#usersDetailContent .detail-user-name .user-platform-badge")).toHaveText("Slack assistant");
  await page.locator('[data-tab="slack"]').click();
  await expect(page.locator(".slack-breakdown .slack-platform-badge")).toHaveText(["Slack assistant", "Slack DM", "Slack channel", "Slack channel listen"]);
  await expect(page.locator(".slack-user-item .slack-user-meta")).toHaveText("1,204 msgs · 1,304 mem · Slack assistant");
  await expect(page.locator("#slackPanel .panel-header")).toHaveText(/ 1,000,000\s*$/);
  await expect(page.locator("#slackContent .s-tile")).toHaveText(["Messages1,000,000", "Users2,345", "Personal memories40", "Shared memories4"]);
  await expect(page.locator(".slack-breakdown-row").first()).toHaveText("Slack assistant1 msg1 user");
  await expect(page.locator(".slack-breakdown-row").nth(1)).toHaveText("Slack DM1,204 msgs1,204 users");
  await page.locator(".slack-user-item").hover();
  await expect(page.locator("#tooltip")).toContainText("Platform: Slack assistantMessages: 1,204");
  // The numbers and the mark beside a name leave it its room: they go under it where both do not fit.
  for (const [width, under] of [[320, true], [1100, false]] as const) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.locator(".slack-user-item").evaluate((e) => {
      const name = e.querySelector(".slack-user-name")!, meta = e.querySelector(".slack-user-meta")!;
      return { whole: name.scrollWidth <= name.clientWidth, under: meta.getBoundingClientRect().top >= name.getBoundingClientRect().bottom };
    }), `the row of a user at ${width} px`).toEqual({ whole: true, under });
  }
});

test("a job is written by its kind, in what runs and in what comes next, and one with no name of its own is called by it", async ({ page }) => {
  // What the stream sends goes into the page's own list, and is drawn and read in one go.
  const draw = { "/status": "nowRuns = runs; nowUpNext = next; renderNow(); renderOverviewTiles();", "/agents": "renderRunning(runs); renderUpNext(next); renderTiles();" };
  for (const [url, script] of Object.entries(draw)) {
    await page.goto(url);
    for (const [kind, name, mark = name] of [["factcheck", "Fact check"], ["work_map", "Work map"], ["decision_triage", "Decision triage", "Triage"], ["digest", "Wiki digest", "Digest"], ["watcher", "Watcher"]]) {
      const seen = await page.evaluate(`{ const runs = [{ requestId: "r1", kind: "${kind}", phase: "running_task", startedAt: Date.now() }], next = [{ kind: "${kind}", name: "ferns", nextRunAt: Date.now() + 60000 }]; ${script}
        [document.querySelector(".now-run-name, .run-title").textContent, [...document.querySelectorAll(".s-tile")].find((t) => /^Running/.test(t.textContent)).querySelector(".s-tile-sub").textContent.split(" \u00b7 ")[0],
        ...[...document.querySelectorAll("#runningZone .kind-chip, #upNextCard .kind-chip, #nowBody .kind-chip")].map((e) => e.textContent)] }`);
      expect(seen, `${url}, ${kind}: on its card, in the strip, and its mark in both lists`).toEqual([name, name, mark, mark]);
    }
  }
});

test("what comes next: a sentence breaks before the dot, a time stays on one line", async ({ page }) => {
  await page.route("**/api/agents/overview", (r) => r.fulfill({ json: { running: [], recent: [], errors: [], upNext: [
    { kind: "watcher", name: "news", bot: "e2e", nextRunAt: Date.now(), label: "queued for next tick" },
    { kind: "scheduled_task", name: "water the ferns", bot: "e2e", nextRunAt: Date.now() + (13 * 60 + 47) * 60_000 },
  ] } }));
  await page.goto("/agents");
  const when = page.locator("#upNextCard .un-when");
  await expect(when).toHaveText(["queued for next tick", /^in 13h 4\dm$/]);
  for (const [width, letters] of [[390, "0"], [1100, "0"], [1100, "1.5px"]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.addStyleTag({ content: `.un-when { letter-spacing: ${letters}; }` });
    const seen = await when.evaluateAll((all) => all.map((e) => {
      const range = document.createRange();
      range.selectNodeContents(e);
      const rows = [...range.getClientRects()];
      return { before: Math.max(...rows.map((r) => r.right)) < e.nextElementSibling!.getBoundingClientRect().left, oneLine: rows.length === 1 };
    }));
    expect(seen, `${width} px, letters ${letters} apart`).toEqual([{ before: true, oneLine: false }, { before: true, oneLine: true }]);
  }
});

test("the chosen bot is told apart in every theme, and the tabs have their air", async ({ page }) => {
  await page.route("**/api/bots", (r) => r.fulfill({ json: { bots: ["ada"] } }));
  await page.goto("/status");
  await expect(page.locator(".bot-pill")).toHaveText(["All Bots", "Ada"]);
  const [parse, contrast] = await Promise.all([colorParser(page), paintedMeasure(page)]);
  const faults = await page.evaluate(([themes, parse, contrast]) => {
    const root = document.documentElement, [chosen, other] = document.querySelectorAll<HTMLElement>(".bot-pill");
    const edge = document.createElement("i");
    chosen!.parentElement!.append(edge);
    return themes.flatMap(([theme, palette]) => {
      root.dataset.theme = theme;
      if (palette) root.dataset.palette = palette;
      else delete root.dataset.palette;
      // The edge lies on the pill's own ground. As a ground beside it, it is measured against the header.
      const { borderTopColor, backgroundColor } = getComputedStyle(chosen!), others = getComputedStyle(other!);
      const [r, g, b, a] = parse(borderTopColor), [x, y, z, o] = parse(backgroundColor), all = a + o * (1 - a);
      edge.style.background = `rgb(${[[r, x], [g, y], [b, z]].map(([v, w]) => (v! * a + w! * o * (1 - a)) / all)} / ${all})`.replaceAll(",", " ");
      const ratio = contrast(edge, false, true);
      return ratio >= 3 && parse(others.borderTopColor)[3] === 0 && parse(others.backgroundColor)[3] === 0 ? [] : [`${theme} ${palette}: ${ratio.toFixed(2)}, the other ${others.borderTopColor}`];
    });
  }, [[["light", ""], ["dark", ""], ...PALETTES.map((p) => [p.base, p.id])], parse, contrast] as const);
  expect(faults).toEqual([]);

  const air = () => page.evaluate(() => document.querySelector(".section-tab")!.getBoundingClientRect().top - document.querySelector(".section-tabs")!.getBoundingClientRect().top);
  expect(await air()).toBe(14);
  const count = page.locator("#tabCount-users");
  await count.evaluate((e) => (e.textContent = "3"));
  await expect(count).toBeVisible();
  await count.evaluate((e) => (e.textContent = ""));
  await expect(count).toBeHidden();
  await page.goto("/summaries");
  expect(await air()).toBe(0);
});

test("a long name on a mark is whole on a small phone and ends in dots over 700 px, and marks and times go to the next line whole", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const long = "ferns-and-mosses-".repeat(12);
  /** Inside the box around it, is the mark whole, or cut with dots? */
  const shown = (e: Element) => {
    const s = getComputedStyle(e), r = e.getBoundingClientRect(), box = e.parentElement!.getBoundingClientRect();
    if (r.left < box.left - 0.5 || r.right > box.right + 0.5 || box.right > innerWidth) return "outside its box";
    return e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight ? "whole" : s.textOverflow === "ellipsis" && s.overflow === "hidden" ? "dots" : "cut";
  };
  const onBoth = async (mark: string, name: string) => {
    for (const [width, is] of [[701, "dots"], [320, "whole"]] as const) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.locator(mark).evaluate(shown), `${name} at ${width} px`).toBe(is);
    }
  };
  await page.goto(`/search/document/${long}/one`);
  await expect(page.locator("#docCollection")).toHaveText(long);
  await expect(page.locator("#docCollection"), "the whole name under the pointer").toHaveAttribute("title", long);
  await onBoth("#docCollection", "a collection on a document's own page");

  await page.goto("/status#memsearch");
  await page.evaluate(`msRenderResults([{ similarity: 0.5, scope: "personal", botName: "gardener", username: "ada-of-the-fern-house", summary: "ferns", content: "water", tags: ["${long}"], createdAt: 0 }], "")`);
  await onBoth(".ms-badge-tag", "a memory's tag");
  const card = await page.locator(".ms-result-card").evaluate((e) => {
    const marks = [...e.querySelectorAll(".ms-result-meta > *")].map((m) => m.getBoundingClientRect());
    return { rows: new Set(marks.map((r) => Math.round(r.top))).size > 1, inside: marks.every((r) => r.right <= e.getBoundingClientRect().right) };
  });
  expect(card, "the marks beside a memory's score").toEqual({ rows: true, inside: true });

  // On a computer that list is a column, and as narrow.
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.addStyleTag({ content: WIDER });
  await page.locator('[data-tab="schedules-watchers"]').click();
  const times = await page.evaluate(`(() => {
    const list = document.getElementById("atMasterList");
    list.innerHTML = renderAtWatcherRow({ name: "ferns", type: "consolidation-gardener", enabled: true, intervalMs: 49620000, lastRunAt: Date.now() - 49620000 }, 0, false);
    const spans = [...list.querySelectorAll(".md-row-meta > span:not([class])")], right = list.querySelector(".md-row").getBoundingClientRect().right;
    return spans.map((e) => { const range = document.createRange(); range.selectNodeContents(e); return [range.getClientRects().length, e.getBoundingClientRect().right <= right]; });
  })()`);
  expect(times, "the times under Schedules").toEqual([[1, true], [1, true]]);
});

/** What is wrong with the labels, the heads of tables and the titles of cards that are to be seen now.
 *  `.t-label` is the «api:» in the small line of times under an event, there when the database has one. */
const letters = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>("th, label, h3, h4, h5, [class$=label]:not(.t-label)")].filter((e) => e.offsetParent && e.textContent!.trim()).flatMap((e) => {
  const s = getComputedStyle(e), size = Number.parseFloat(s.fontSize);
  // The name of a tab and of the panel at the side are over the cards, not on one.
  const right = e.matches("h3:not(.connectors-toolbar h3, .detail-header h3)") ? size === 14 && s.fontWeight === "600" : size >= 12;
  return right && s.textTransform === "none" ? [] : [`${location.pathname} ${e.localName}.${e.className} «${e.textContent!.trim().slice(0, 30)}»: ${s.fontSize}, ${s.fontWeight}, ${s.textTransform}`];
}));

const THEMES = [["light", ""], ["dark", ""], ...PALETTES.map((p) => [p.base, p.id])];
/** The words to be seen now that have less than 4.5 to 1 on what is painted behind them, in the four themes: as they
 *  stand, with the pointer on each of them, and the hint in each empty field. White on the accent and the M in the menu are
 *  the brand's. With `control` also every control the page's style sheet changes under the pointer, there or not:
 *  one is made from each rule, on the three grounds a page has, and `control` has to be among them.
 *  Not seen: a rule for `:focus`, and a word on a picture or a gradient. */
async function faint(page: Page, control?: string): Promise<string[]> {
  const [parse, contrast] = await Promise.all([colorParser(page), paintedMeasure(page)]);
  return page.evaluate(([themes, parse, contrast, control]) => {
    const root = document.documentElement, was = [root.dataset.theme, root.dataset.palette], still = document.createElement("style"), accent = document.createElement("i"), made = document.createElement("div");
    // A step's time on /traces is in its bar and stands beside it: without the bar's ground it is measured where it is read.
    still.textContent = "* { transition: none !important; animation: none !important; } .waterfall-bar { background-color: transparent !important; } :where([data-made] :is(button, a)) { color: inherit; background: none; }";
    made.dataset.made = "";
    accent.style.cssText = "color: var(--on-accent); background: var(--accent)";
    // In the page's own box: on some pages it is the one that names the colours.
    (document.querySelector(".pb, .ja") ?? document.body).append(still, accent, made);
    const all = (list: CSSRuleList): CSSStyleRule[] => [...list].flatMap((r) => (r instanceof CSSStyleRule ? [r] : r instanceof CSSMediaRule && matchMedia(r.conditionText).matches ? all(r.cssRules) : []));
    const rules = [...document.styleSheets].flatMap((sheet) => all(sheet.cssRules)), pointed = rules.map((r) => [r, r.selectorText] as const).filter(([, s]) => /:(hover|active)\b/.test(s));
    /** A class nobody has weighs as much as `:hover` does, so every element is under the pointer at once, and the same rule wins. */
    const point = (on: boolean) => pointed.forEach(([r, s]) => (r.selectorText = on ? s.replace(/:(hover|active)\b/g, ":not(.nobody)") : s));
    const above = (e: Element): Element[] => (e.parentElement && e !== made ? [e, ...above(e.parentElement)] : [e]);
    const seen = (e: Element) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const same = (a: string, b: string) => parse(a).join() === parse(b).join();
    const faults: string[] = [];
    const measure = (state: string, words: Element[], fields: HTMLInputElement[] = []) => themes.forEach(([theme, palette]) => {
      root.dataset.theme = theme;
      if (palette) root.dataset.palette = palette;
      else delete root.dataset.palette;
      const brand = getComputedStyle(accent), usual = Math.min(4.5, contrast(accent, true, false));
      const fault = (e: Element, text: string, what: string) => faults.push(`${location.pathname}${location.hash}, ${theme} ${palette}${state}: ${e.localName}.${e.className} «${text.trim().slice(0, 30)}» ${what}`);
      for (const e of words) {
        const ratio = contrast(e, true, false), s = getComputedStyle(e), least = same(s.color, brand.color) && same(s.backgroundColor, brand.backgroundColor) ? usual : 4.5;
        if (!(ratio >= least)) fault(e, e.textContent!, ratio.toFixed(2));
        if (above(e).some((x) => getComputedStyle(x).filter !== "none")) fault(e, e.textContent!, "is under a filter, which this cannot measure");
      }
      for (const e of fields) {
        const { color, opacity } = getComputedStyle(e, "::placeholder"), own = e.style.cssText;
        e.style.setProperty("color", `color-mix(in srgb, ${color} ${Number(opacity) * 100}%, transparent)`, "important");
        const ratio = contrast(e, true, false);
        e.style.cssText = own;
        if (!(ratio >= 4.5)) fault(e, e.placeholder, `${ratio.toFixed(2)}, its hint`);
      }
    });
    for (const on of [false, true]) {
      point(on);
      const words = [...document.querySelectorAll("body *")].filter((e) => [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && /[\p{L}\p{N}]/u.test(n.textContent!))
        && seen(e) && !e.closest("svg, option, script, style, :disabled, header h1 span") && e.getBoundingClientRect().width > 1);
      measure(on ? ", under the pointer" : "", words, on ? [] : [...document.querySelectorAll<HTMLInputElement>("input, textarea")].filter((e) => e.placeholder && !e.value && !e.disabled && seen(e)));
    }
    if (control) {
      const looks = (e: Element) => above(e).map((x) => { const s = getComputedStyle(x); return [s.color, s.backgroundColor, s.backgroundImage, s.boxShadow, s.borderColor, s.opacity, s.filter]; }).join();
      const controls = new Map<string, Element>();
      point(false);
      for (const r of rules) for (const selector of r.selectorText.split(/,(?![^(]*\))/).map((x) => x.trim())) {
        // What a rule asks for beyond names, tags and attributes goes. Left out: a bar and a sign, which are no words, events that
        // are dimmed on purpose, and what `src/format` draws for the wiki too.
        const parts = selector.replace(/:is\(([^,()]*)([^()]|\([^()]*\))*\)/g, "$1").replace(/:(not|has)\((\([^()]*\)|[^()])*\)|:[\w-]+|\s*[>+~]\s*(?=\S)/g, (x) => (x.startsWith(":") ? "" : " ")).trim();
        if (!parts || controls.has(parts) || /:|[()]|^(html|body)\b|(^| )(input|select|textarea|svg|text|path|circle|rect|img)(?![\w-])|overview-bar|msg-feedback|feed-dim|fc-chip|diagram-expand/.test(parts)) continue;
        let at: Element = made;
        for (const part of parts.split(/\s+/)) {
          const e = document.createElement(/^[a-z][\w-]*/i.exec(part)?.[0] ?? "div");
          for (const [, name] of part.matchAll(/\.([\w-]+)/g)) e.classList.add(name!);
          for (const [, name, , value] of part.matchAll(/\[([\w-]+)([*^$~|]?=)?"?([^"\]]*)"?\]/g)) e.setAttribute(name!, value!);
          at.append(e);
          at = e;
        }
        at.append("word");
        controls.set(parts, at);
      }
      // What shows only while its row is pointed at is shown.
      for (const e of controls.values()) for (const x of above(e) as HTMLElement[]) if (getComputedStyle(x).opacity === "0") x.style.cssText = "opacity: 1; pointer-events: auto";
      const before = new Map([...controls].map(([name, e]) => [name, looks(e)]));
      point(true);
      const changed = [...controls].filter(([name, e]) => looks(e) !== before.get(name) && seen(e) && getComputedStyle(e).pointerEvents !== "none" && !e.closest("[disabled], [aria-disabled]"));
      if (!changed.some(([name]) => name === control)) faults.push(`${location.pathname}: ${control} is not among the ${changed.length} controls that change under the pointer`);
      for (const ground of ["--bg-page", "--bg-panel", "--bg-surface"]) {
        made.style.background = `var(${ground})`;
        measure(`, under the pointer, on ${ground}`, changed.map(([, e]) => e));
      }
    }
    point(false);
    [root.dataset.theme, root.dataset.palette] = was as [string, string];
    for (const name of ["theme", "palette"]) if (root.dataset[name] === "undefined") delete root.dataset[name];
    for (const e of [still, accent, made]) e.remove();
    return faults;
  }, [THEMES, parse, contrast, control] as const);
}

const RUN = "5f0a1c1e-0000-4000-8000-0000000000fe";
/** What opens the parts of a page that are closed or empty at first. */
const OPENED: Record<string, (page: Page) => Promise<unknown>> = {
  "/agents": async (page) => {
    await page.locator("#agLedger > summary").click();
    await expect(page.locator(".lg-table thead th").first()).toBeVisible();
    await expect(page.locator(".lg-table thead .num").first(), "less room where it is empty").toHaveCSS("padding-left", "7px");
    // A card of its own: the page draws its list again whenever the server says so.
    await page.evaluate(`document.body.insertAdjacentHTML("beforeend", runCardHtml({ requestId: "r1", kind: "gardener_drain", startedAt: Date.now(), progress: { done: 1, total: 3, currentItem: "ferns" } }))`);
    await expect(page.locator(".run-prog-label")).toBeVisible();
  },
  "/traces": async (page) => {
    // By its address once the list is there. Under its row the heads of the list lend it their size.
    await expect(page.locator('#traceList tr[data-trace="another"]')).toBeVisible();
    await page.evaluate(`location.hash = "${RUN}"`);
    await page.locator("#waterfall [data-span-index]").last().click();
    await expect(page.locator(".stt-cands th").first()).toBeVisible();
    await expect(page.locator(".stt-cands th").first(), "less room where it is empty").toHaveCSS("padding-right", "2px");
    // The times of a search, each on its own colour: huginn's as above, and the other kind's.
    await page.evaluate(`document.querySelector(".stt-strip").insertAdjacentHTML("afterend", sttRenderYggTimings({ embedding: 2, fts: 2, semantic: 2, name: 2, rrf: 2 }))`);
    await expect(page.locator(".stt-strip-seg").getByText("2ms")).toHaveCount(10);
    await page.evaluate("openPromptModal()"); // the opened step lies over the button for it
    await expect(page.locator(".prompt-pass-label")).toHaveText("chat");
    await expect(page.locator(".current-message-label")).toBeVisible();
  },
  "/search": async (page) => {
    await page.evaluate(`renderResults([{ collection: "alpha", title: "ferns", matchedChunks: [{ content: "water them" }] }], "ferns", false)`);
    await page.locator(".result-chunks-toggle").click();
    await expect(page.locator(".chunk-label")).toBeVisible();
  },
  "/answer-checks": (page) => expect(page.locator(".ac-page h3").last()).toBeVisible(),
};

test("a page's title has one size and is whole on a small phone, and its labels, heads and cards' titles have theirs", async ({ page }) => {
  await page.route("**/api/agents/ledger*", (r) => r.fulfill({ json: { days: 14, from: 0, countedAt: 14 * 86_400_000, failedRounds: 0, rows: [
    { name: "watcher:news", watcherName: "ferns", bot: "e2e", runs: 1, quiet: 0, overlap: 0, unfinished: 0, failed: 0, slept: 0, failedStep: 0, medianMs: 1, maxMs: 1, tokens: 1, costUsd: 0, pricedRuns: 1, priceableRuns: 1, partlyPricedRuns: 0, output: [] },
  ] } }));
  const span = { traceId: RUN, kind: "root", status: "ok", startedAt: Date.now(), durationMs: 9, attributes: {} };
  const searchTrace = { schemaVersion: 1, query: { raw: "ferns" }, collections: [{ name: "alpha", timingsMs: { indexFetch: 2, chunkLoad: 2, rerank: 2, titleBoost: 2, assembly: 2 }, candidates: [{ docTitle: "ferns", stages: {} }] }] };
  await page.route("**/api/traces?*", (r) => r.fulfill({ json: { traces: [{ ...span, traceId: "another", name: "chat" }] } }));
  await page.route(`**/api/traces/${RUN}`, (r) => r.fulfill({ json: { spans: [{ ...span, id: "s1", parentId: null, name: "chat" }, { ...span, id: "s2", parentId: "s1", kind: "span", name: "search", attributes: { searchTrace } }] } }));
  await page.route(`**/api/prompts/${RUN}*`, (r) => r.fulfill({ json: { systemPrompt: "Be kind.", userPrompt: "When do I water them?", pass: "" } }));
  const pages: [string, string][] = [
    ...["/agents", "/models", "/indexing", "/traces", "/logs", "/search"].map((url): [string, string] => [url, ".pghdr-title"]),
    ["/plans", ".pb h1"], ["/answer-checks", ".ac-page h2"], ["/serena", ".page-header h1"], ["/wiki/gardener", ".gard-head h1"],
    ["/summaries", ".sum-page-head h2"], ["/summaries/discover", ".dsc-head h2"], ["/summaries/prompts", ".pm-head h2"],
    ["/jira", ".ja h1"],
    // The page of a wiki that is not there has the same head as a board.
    ["/wiki/issues?wiki=none", ".board-head h1"],
  ];
  const says: Record<string, [string, string]> = {
    "/traces": ["Traces", "What muninn has run, newest first. Open one to see its steps."],
    "/logs": ["Logs", "What the program wrote while it worked."],
    "/search": ["Search", "Finds documents by what they are about, in all collections or one."],
  };
  const faults: string[] = [];
  for (const [url, selector] of pages) {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const title = page.locator(selector).first();
    for (const [width, size] of [[320, "20px"], [1440, "24px"]] as const) {
      await page.setViewportSize({ width, height: 900 });
      const seen = await title.evaluate((e) => {
        const s = getComputedStyle(e), r = e.getBoundingClientRect();
        return { size: s.fontSize, weight: s.fontWeight, whole: e.scrollWidth <= e.clientWidth + 1 && r.left >= 0 && r.right <= document.documentElement.clientWidth };
      });
      expect(seen, `${url} at ${width} px`).toEqual({ size, weight: "650", whole: true });
    }
    if (says[url]) expect(await page.locator(".pghdr-title, .pghdr-lead").allTextContents()).toEqual(says[url]);
    await OPENED[url]?.(page);
    if (!/summaries|jira|issues/.test(url)) faults.push(...await letters(page));
    if (!/issues/.test(url)) faults.push(...await faint(page));
  }
  await page.goto("/status");
  for (const tab of await page.locator("[data-tab]:visible").all()) {
    await tab.click();
    faults.push(...await letters(page), ...await faint(page));
  }
  await page.locator('[data-tab="connectors"]').click();
  await page.locator(".connector-add-btn").click();
  await expect(page.locator(".connector-modal-header h3")).toBeVisible();
  faults.push(...await letters(page));
  expect(faults).toEqual([]);
});

/** Rows of the spec's own for the tabs of /status. */
const LONG = [`the "north" <b>greenhouse</b> beside the old mill`, "a second name that is just as long as the first"];
async function statusRows(page: Page): Promise<void> {
  const at = Date.now() - 90_000, day = (i: number) => `2026-03-${String(i + 1).padStart(2, "0")}`;
  const task = { id: "t1", title: "water the ferns", taskType: "reminder", enabled: true, scheduleHour: 7, scheduleMinute: 0, nextRunAt: at + 9e6, userId: "u1" };
  const goal = { id: "g1", title: "Repot the ferns", status: "active", tags: ["ferns"], userId: "u1", createdAt: at };
  const watcher = { id: "w1", name: "news", type: "news", enabled: true, intervalMs: 36e5, lastRunAt: at, userId: "u1", config: {} };
  const answers: [string, object][] = [
    ["users", { users: [{ userId: "u1", username: "ada", platform: "web", messageCount: 2, lastActive: at }] }],
    ["users/u1/overview", {
      messagesByDay: [2, 5].map((count, i) => ({ date: day(i), count })), tokensByDay: [], avgResponseMs: 900, modelDistribution: [{ model: "fern-1", count: 3 }],
      recentActivity: ["message_in", "message_out", "error", "system"].map((type) => ({ type, text: "ferns", timestamp: at, durationMs: 1200 })),
    }],
    ["activity", { events: ["message_in", "message_out", "error", "system"].map((type, i) => ({ id: `e${i}`, type, text: "ferns", timestamp: at, botName: "e2e", username: "ada", durationMs: 1200, metadata: { apiMs: 900, inputTokens: 10, outputTokens: 5 } })) }],
    ["memories*", { memories: [LONG, ["ferns"], []].map((tags, i) => ({ id: `m${i}`, summary: "Ferns like shade", content: "Ferns like shade", scope: i ? "shared" : "personal", tags, userId: "u1", createdAt: at - 40 * 864e5 })) }],
    ["goals", { goals: [goal, { ...goal, id: "g2", status: "completed" }] }],
    ["tasks", { tasks: [task, { ...task, id: "t2", enabled: false }] }],
    ["watchers", { watchers: [watcher, { ...watcher, id: "w2", enabled: false }] }],
    ["activity/job/*", { events: [] }],
    ["slack-analytics", { totalMessages: 5, uniqueUsers: 1, totalPersonalMemories: 2, totalSharedMemories: 1, platformBreakdown: [{ platform: "slack_dm", messages: 5, users: 1 }], users: [{ userId: "u1", username: "ada", messageCount: 5, personalMemories: 2, sharedMemories: 1, primaryPlatform: "slack_dm", lastSeen: at }] }],
  ];
  for (const [path, json] of answers) await page.route((url) => new RegExp(`^/api/${path.replaceAll("*", ".*")}$`).test(url.pathname), (r) => r.fulfill({ json }));
}

test("the words of /status, /models and an empty chat can be read in every theme", async ({ page }) => {
  await statusRows(page);
  await page.goto("/status#overview");
  for (const type of ["message_in", "message_out", "error", "system"]) await expect(page.locator(`#feed .type-${type}`).first()).toBeVisible();
  const faults = await faint(page);
  /** What is on a tab when it is measured. */
  const tabs: Record<string, string[]> = {
    users: [".overview-event-time", ".overview-chart-labels", ".detail-user-avatar", "#usersMasterList .user-avatar"],
    "memories-goals": [".mg-pill-count", "#mgMasterList .tag", "#mgMasterList .md-row.off"],
    "schedules-watchers": [".at-pill-count", "#atMasterList .md-row.off"],
    slack: ["#slackContent .s-tile-label", ".slack-user-item"],
    memsearch: [".ms-mode-pill.active"],
  };
  for (const [tab, seen] of Object.entries(tabs)) {
    await page.locator(`[data-tab="${tab}"]`).click();
    if (tab === "schedules-watchers") await expect(page.locator("#atMasterList .md-row.off"), "a task and a watcher that are off").toHaveCount(2);
    for (const what of seen) await expect(page.locator(what).first(), `${tab}: ${what}`).toBeVisible();
    faults.push(...await faint(page));
  }
  await page.locator('[data-tab="users"]').click();
  await page.locator(".detail-user-avatar").evaluate((e) => {
    const colours = (window as unknown as { _avatarPalette: string[] })._avatarPalette;
    e.after(...colours.map((c) => Object.assign(e.cloneNode(true), { style: `background: ${c}` })));
  });
  await expect(page.locator(".detail-user-avatar")).toHaveCount(16);
  faults.push(...await faint(page));

  await page.evaluate("renderUsers([])");
  await expect(page.locator("#usersMasterList .panel-empty")).toBeVisible();
  faults.push(...await faint(page));

  // The form for a new user. Its button was white on white.
  await page.locator("#addUserBtn").click();
  const create = page.locator(".create-user-form .btn-create");
  await expect(create).toBeVisible();
  await expect(create).toHaveCSS("background-color", await token(page, "--accent", "backgroundColor"));
  await expect(create).toHaveCSS("color", await token(page, "--on-accent"));
  faults.push(...await faint(page));

  await page.goto("/models");
  await expect(page.locator(".lc-val.none").first()).toBeVisible();
  faults.push(...await faint(page));
  await page.goto("/chat");
  await expect(page.locator(".empty-state").first()).toBeVisible();
  faults.push(...await faint(page));
  expect(faults).toEqual([]);
});

test("a count is set off from the name it follows and fainter than it, on the filters and the tags of /status", async ({ page }) => {
  await statusRows(page);
  await page.goto("/status");
  await page.addStyleTag({ content: "* { transition: none !important; }" });
  const [parts, contrast, faults] = [["memories-goals", "schedules-watchers"], await paintedMeasure(page), [] as string[]];
  for (const [width, wider] of [[1280, false], [390, false], [390, true]] as const) {
    await page.setViewportSize({ width, height: 900 });
    if (wider) await page.addStyleTag({ content: WIDER });
    for (const part of parts) {
      await page.locator(`[data-tab="${part}"]`).click();
      await expect(page.locator(`[data-section="${part}"] .md-row`).first()).toBeVisible();
      const { seen, wrong } = await page.evaluate(([part, themes, contrast]) => {
        const w = window as unknown as Record<string, (...given: unknown[]) => void>, tags = { 2026: 3, tides: 1204, "cranes-that-stand-idle-in-winter": 12 }, wrong: string[] = [];
        if (part === "memories-goals") {
          w.renderMgTypeFilters!(1204, 7);
          w.renderMgScopeFilters!(Array.from({ length: 1204 }, (_, i) => ({ scope: i < 3 ? "shared" : "personal" })));
          w.renderMgTagPills!(tags);
          w.renderMgOverview!(tags, [], []);
        } else {
          w.renderAtTypeFilters!(1204, 7);
          w.renderAtStatusFilters!(Array.from({ length: 1204 }, (_, i) => ({ enabled: i < 3 })), []);
        }
        const counts = [...document.querySelectorAll<HTMLElement>(`[data-section="${part}"] [class$=pill-count]`)].filter((e) => e.checkVisibility());
        const box = (n: Node) => { const range = document.createRange(); range.setStart(n, 0); range.setEnd(n, n instanceof Text ? n.data.trimEnd().length : n.childNodes.length); return range.getBoundingClientRect(); };
        for (const chosen of [true, false]) for (const e of counts) {
          const pill = e.parentElement!;
          if (chosen && pill.closest(".mg-tag-cloud")) continue; // a press there chooses the filter of that name
          const fault = (what: string) => wrong.push(`${innerWidth} px, ${pill.textContent}${chosen ? ", chosen" : ""}: ${what}`);
          pill.classList.toggle("active", chosen);
          const name = box(pill.firstChild!), count = box(e), edge = pill.getBoundingClientRect();
          if (!(count.left - name.right >= 4 && count.left - name.right <= 8) || Math.abs(count.top - name.top) > 1) fault(`${(count.left - name.right).toFixed(1)} px after its name`);
          if (!/\S \d+$/.test(pill.textContent!)) fault("no space before it, so it is copied and read as one word");
          if (count.right > edge.right || edge.right > innerWidth) fault("is not whole");
          if (!(Number(getComputedStyle(e).fontWeight) < Number(getComputedStyle(pill).fontWeight))) fault("is as heavy as its name");
          for (const [theme, palette] of themes) {
            const root = document.documentElement;
            root.dataset.theme = theme;
            if (palette) root.dataset.palette = palette;
            else delete root.dataset.palette;
            const [a, b] = [contrast(pill, true, false), contrast(e, true, false)];
            if (!(b >= 4.5 && b < a)) fault(`${theme} ${palette}: ${b.toFixed(2)}, its name ${a.toFixed(2)}`);
          }
        }
        return { seen: counts.map((e) => e.parentElement!.textContent), wrong };
      }, [part, THEMES, contrast] as const);
      expect(seen.length, `${part} at ${width} px: ${seen}`).toBe(part === "memories-goals" ? 11 : 5);
      faults.push(...wrong);
    }
  }
  expect(faults).toEqual([]);
});

/** What a page is measured with: a control its style sheet changes under the pointer, and what puts rows on it or opens them. */
const POINTED: [url: string, control: string, open?: (page: Page) => Promise<unknown>][] = [
  ["/traces", ".waterfall-bar.kind-tool", async (page) => {
    await openRun(page, 1);
    await step(page, "early_tool").locator(".waterfall-label").click();
    await expect(page.locator(".waterfall-row.open .waterfall-input")).toBeVisible();
    await expect(page.locator(".trace-table tr.expanded .badge-name").first()).toBeVisible();
  }],
  ["/logs", ".log-table tr.log-row", async (page) => {
    await page.locator(".log-row").first().click();
    await expect(page.locator(".log-row.expanded .badge-category")).toBeVisible();
  }],
  ["/mcp-debug", ".btn-disconnect", async (page) => {
    await page.locator("#botSelect option", { hasText: "Harbour" }).waitFor({ state: "attached" });
    await page.locator("#botSelect").selectOption("harbour");
    await page.locator('.btn-connect[data-server="quay"]').click();
    await page.locator(".tool-item").first().click();
    await expect(page.locator(".btn-disconnect, .btn-connect")).toHaveText(["Disconnect", "Connect"]);
  }],
  ["/serena", ".btn", (page) => expect(page.locator(".instance-actions .btn")).toHaveText(["Stop", "Index", "Start", "Index"])],
  ["/research", ".ask-btn", (page) => expect(page.locator("#askInput")).toBeVisible()],
  ["/graph", ".conn-item", (page) => expect(page.locator(".cat-chip").first()).toBeVisible()],
  ["/models", ".btn-save"],
  ["/status", ".at-toggle-btn.enabled"],
  ["/plans", ".pb-chip"],
  ["/jira", ".ja-secondary"],
  ["/search", ".search-btn"],
  ["/search/slides", ".sv-btn"],
  ["/summaries", ".sum-links-btn.primary", async (page) => {
    await page.locator("#pasteToggleBtn").click();
    await expect(page.locator(".submit-form button")).toBeVisible();
  }],
  ["/summaries/discover", ".dsc-btn.dsc-primary", (page) => page.locator(".dsc-page").evaluate((e) => e.insertAdjacentHTML("beforeend",
    '<div class="dsc-card"><button class="dsc-btn dsc-primary">Summarize</button><button class="dsc-btn dsc-done" aria-disabled="true">Queued</button></div>'))],
  ["/wiki/gardener", ".gard-backlog .gard-btn.bk-run"],
  ["/benchmark/runs/r1", ".rejudge-form button", (page) => expect(page.locator(".rejudge-form button")).toHaveText("Re-judge")],
  ["/chat", ".chat-input button", async (page) => {
    await expect(page.locator(".thread-item.active .thread-item-tag")).toBeVisible();
    await expect(page.locator(".ins-user-avatar")).toBeVisible();
    await expect(page.locator("#insMemories .ins-tag")).toBeVisible();
    await expect(page.locator("#chatInput"), "its hint is measured").toBeEnabled();
    await page.evaluate(() => {
      document.getElementById("chatMessages")!.insertAdjacentHTML("beforeend", `<div class="msg msg-peer"><div class="msg-head"><span class="msg-head-name">ferry</span><span class="msg-peer-tag">peer</span><span class="msg-head-time">12:00</span></div>
        <div class="msg-body web-content"><a href="#">The tide table</a> <a href="#" class="index-link-inline">Index</a></div></div>`);
      // The round picture the panel drew, in each colour the page's script gives a user.
      const picture = document.querySelector<HTMLElement>(".ins-user-avatar")!, colours = [...document.scripts].map((s) => /_avatarPalette = \[([^\]]*)/.exec(s.textContent!)?.[1]).find(Boolean)!.match(/#\w{6}/g)!;
      picture.after(...colours.map((c) => { const e = picture.cloneNode(true) as HTMLElement; e.style.backgroundColor = c; return e; }));
    });
    await expect(page.locator(".ins-user-avatar")).toHaveCount(16);
  }],
];

test("words can be read under the pointer, on a row that is open or chosen, and as the hint of an empty field", async ({ page }) => {
  const instance = { name: "quay", displayName: "Quay", projectPath: "/srv/quay", port: 7, botName: "harbour" }, benchmark = drawnPages();
  await serve(page, {
    "/api/mcp/config": { mcpServers: { quay: {}, mole: {} } },
    "/api/serena/instances": { instances: [{ ...instance, status: "running" }, { ...instance, name: "mole", status: "stopped" }] },
    // The chat with a bot, a user and a thread, so that it draws its list and the panel beside it.
    "/chat/bots": { bots: [{ name: "harbour" }] },
    "/api/users": { users: [{ userId: "u1", username: "ada" }] },
    "/chat/bot-preferences/harbour/default-user": { userId: "u1" },
    "/chat/conversations": { conversation: { id: "c1", type: "web", userId: "u1", botName: "harbour", messages: [] } },
    "/api/memories/user/u1": { memories: [{ summary: "Ferns like shade", tags: ["ferns"] }] },
    "/api/goals/u1": { goals: [{ title: "Repot the ferns", status: "active" }] },
    "/api/scheduled-tasks/u1": { tasks: [] },
    "/chat/threads/u1/harbour": { threads: [{ id: "t1", name: "peer:cranes", description: "Which cranes stand idle", connectorName: "quay", messageCount: 2, updatedAt: 1 }] },
    "/chat/conversations/c1/messages": { messages: [] }, "/chat/preferences/u1/harbour": { connectorId: null }, "/chat/mcp-status/harbour": { servers: [] },
    "/chat/context-usage/u1/harbour": { inputTokens: 48_200, outputTokens: 1_900, contextWindow: 200_000 }, "/chat/tool-usage/u1/harbour": { tools: [] },
  });
  await page.route((u) => u.pathname in benchmark, (r) => r.fulfill({ contentType: "text/html", body: benchmark[new URL(r.request().url()).pathname]! }));
  const faults: string[] = [];
  for (const [url, control, open] of POINTED) {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await open?.(page);
    faults.push(...await faint(page, control));
  }
  expect(faults).toEqual([]);
});

test("a button and a link that have the accent's letters already answer to the pointer with their line", async ({ page }) => {
  await page.goto("/summaries");
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<div class="doc-panel-notice" style="position: fixed; inset: 0 auto auto 0; z-index: 9999"><a href="#">the tide table</a></div>'));
  const link = page.locator(".doc-panel-notice a").last();
  await expect(link).toHaveCSS("text-decoration-thickness", "auto");
  await link.hover();
  await expect.soft(link).toHaveCSS("text-decoration-thickness", "2px");
  await page.goto("/search");
  await page.evaluate(`renderResults([{ collection: "alpha", title: "ferns", matchedChunks: [{ content: "water them" }] }], "ferns", false)`);
  const button = page.locator(".result-chunks-toggle");
  await expect(button).toHaveCSS("text-decoration-line", "none");
  await button.hover();
  await expect(button).toHaveCSS("text-decoration-line", "underline");
});

test("no box of an answer has text under 11 px or a label in capitals, in the chat and on /research", async ({ page }) => {
  expect(COMPONENT_NAMES.filter((name) => !ANSWER.includes(`<${name}`)), "boxes the answer lacks").toEqual([]);
  for (const [url, before, after] of [
    ["/chat", '<div class="msg msg-bot"><div class="msg-body web-content" id="answer">', "</div></div>"],
    ["/chat", '<div class="research-card-body web-content" id="answer">', "</div>"],
    ["/chat", '<div class="jira-card-body web-content" id="answer">', "</div>"],
    ["/research", '<div class="answer-body" id="answer">', "</div>"],
  ] as const) {
    await page.goto(url);
    const { texts, lacks, wrong } = await page.evaluate(([answer, before, after]) => {
      const w = window as unknown as Record<string, (...given: unknown[]) => string>;
      // As the page does it: the chat cleans what it draws, and drops a class it does not know.
      const html = before.includes("web-content") ? w.sanitizeHtml!(w.formatWebHtml!(answer, { tightHeadings: true }), true) : w.formatWebHtml!(answer);
      document.body.insertAdjacentHTML("beforeend", before + html + after);
      const root = document.getElementById("answer")!, wrong: string[] = [];
      root.querySelectorAll("details").forEach((d) => (d.open = true));
      const texts = [...root.querySelectorAll("*")].filter((e) => [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && /[\p{L}\p{N}✓✗]/u.test(n.textContent!)));
      for (const e of texts) {
        const s = getComputedStyle(e);
        // A size of 11 px is worked out from an em, and may be a hair less.
        if (Number.parseFloat(s.fontSize) < 10.99 || s.textTransform !== "none" || s.letterSpacing !== "normal") wrong.push(`${location.pathname} .${root.className.split(" ")[0]} ${e.localName}.${e.className} «${e.textContent!.trim().slice(0, 30)}»: ${s.fontSize}, ${s.textTransform}, ${s.letterSpacing}`);
      }
      return { texts: texts.length, lacks: [".pill", ".tldr-label", ".q-label", ".fc-count", ".filetree code"].filter((s) => !root.querySelector(s)), wrong };
    }, [ANSWER, before, after] as const);
    expect(lacks, `${url}: small text that is not there to be measured`).toEqual([]);
    expect(texts, `${url}: texts`).toBeGreaterThan(130);
    expect.soft(wrong).toEqual([]);
  }
});

test("what is off, over or not used can be told from what is not, with forced colours too", async ({ page }) => {
  await serve(page);
  const box = (html: string) => `(() => { document.getElementById("probe")?.remove(); document.body.insertAdjacentHTML("beforeend", '<div id="probe" style="position: fixed; inset: 0 auto auto 0; z-index: 9999; width: 400px; padding: 8px; background: var(--bg-panel)"></div>'); document.getElementById("probe").innerHTML = ${html}; })()`;
  const probe = "#probe", row = { id: "t1", title: "Water the ferns", name: "ferns", taskType: "reminder", type: "news", scheduleHour: 7, scheduleMinute: 0, intervalMs: 36e5, userId: "u1", config: {} };
  /** The page, what is looked at, and the script that puts it on, or off: `ON` in it is true or false. */
  const states: [url: string, what: string, script: string][] = [
    ...["info", "warning", "error", "debug", "fatal"].map((level): [string, string, string] => ["/logs", `.level-pill[data-level="${level}"]`, `document.querySelectorAll(".level-pill").forEach((e) => { if (e.classList.contains("active") !== ON) e.click(); })`]),
    ["/graph", ".cat-chip >> nth=0", `{ const chip = document.querySelector(".cat-chip"); if (chip.classList.contains("active") !== ON) chip.click(); }`],
    ["/research", probe, box(`sourcesHtml([{ n: 1, title: "Tide tables", badge: "Harbour", relevance: 0.5 }, { n: 2, title: "Cranes", badge: "Harbour" }], [ON ? 1 : 2]).split('<div class="source-row').slice(0, 2).join('<div class="source-row')`)],
    ["/status", probe, box(`renderAtTaskRow({ ...${JSON.stringify(row)}, enabled: ON }, 0, false)`)],
    ["/status", probe, box(`renderAtWatcherRow({ ...${JSON.stringify(row)}, enabled: ON }, 0, false)`)],
    ["/status", probe, box(`renderWatcherDetailsTab({ ...${JSON.stringify(row)}, enabled: ON })`)],
    ["/status", probe, box(`renderGoalRow({ ...${JSON.stringify(row)}, status: ON ? "active" : "completed", createdAt: 0 }, false)`)],
    ["/agents", probe, box(`runCardHtml({ requestId: "r1", kind: "watcher", name: "ferns", phase: "running_task", startedAt: Date.now(), completed: !ON })`)],
    // Queued cannot be pressed, Saved can. With one word on both, only the look says so.
    ["/summaries/discover", probe, box(`'<button class="dsc-btn dsc-done"' + (ON ? "" : ' aria-disabled="true"') + ">word</button>"`)],
  ];
  const faults: string[] = [];
  let at = "";
  for (const [url, what, script] of states) {
    if (url !== at) {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      // In these letters 500 is as thin as 400, as on other machines: a name's weight alone tells nothing there.
      await page.addStyleTag({ content: WIDER });
    }
    at = url;
    await page.locator(what.replace(probe, "body")).waitFor();
    for (const forcedColors of ["none", "active"] as const) {
      await page.emulateMedia({ forcedColors });
      const look = async (on: boolean) => {
        await page.evaluate(script.replaceAll("ON", String(on)));
        const box = (await page.locator(what).boundingBox())!;
        return { size: `${box.width} by ${box.height}`, picture: (await page.locator(what).screenshot({ animations: "disabled" })).toString("base64") };
      };
      const [on, off] = [await look(true), await look(false)], name = `${url}, ${script.match(/render\w+|\w+Html/)?.[0] ?? what}, forced colours ${forcedColors}`;
      if (forcedColors === "active") expect(await look(true), `${url}: one state always looks the same`).toEqual(on);
      if (on.picture === off.picture) faults.push(`${name}: looks the same`);
      if (what !== probe && on.size !== off.size) faults.push(`${name}: ${on.size}, and off ${off.size}`);
    }
  }
  expect(faults).toEqual([]);
});

test("on /graph every category has its colour, on its chip, on its mark and see-through on the drawing", async ({ page }) => {
  // «ai» is on the page's list of colours, the harbour's are not. The last page is in no cluster, so it has one mark.
  const nodes = ["ai", "harbour/cranes", "harbour/tides"].map((category, i) => ({ id: `d${i}`, title: `A page about ${category}`, category, community: [0, 1, -1][i] }));
  await serve(page, { "/api/graph/similarity": { nodes, edges: [{ source: "d0", target: "d1", similarity: 0.8 }], communities: [{ id: 0, name: "Ferries", size: 2 }, { id: 1, name: "Quays", size: 2 }], stats: {} } });
  // In place of the library: what the page gives it, to call the drawing and the press on a page here.
  await page.addInitScript(() => {
    const given: Record<string, unknown> = { graphData: { nodes: [], links: [] } };
    const graph: object = new Proxy({}, { get: (_, name: string) => (...values: unknown[]) => (values.length ? ((given[name] = values[0]), graph) : given[name]) });
    Object.assign(window, { given, ForceGraph: () => () => graph });
  });
  await page.goto("/graph");
  const [parse, contrast] = await Promise.all([colorParser(page), paintedMeasure(page)]);
  const faults: string[] = [];
  for (const mode of ["category", "community"]) {
    await page.locator(`#mode-${mode}`).click();
    await expect(page.locator(".cat-chip"), mode).toHaveCount(mode === "category" ? 3 : 2);
    faults.push(...await page.evaluate(([mode, themes, parse, contrast]) => {
      const { given } = window as unknown as { given: { graphData: { nodes: { id: string; category: string; community: number }[] }; onNodeClick: (n: object) => void; onNodeHover: (n: object) => void; nodeCanvasObject: (n: object, g: object, scale: number) => void } };
      const faults: string[] = [], root = document.documentElement, still = document.createElement("style");
      still.textContent = "* { transition: none !important; }";
      document.body.append(still);
      const chips = [...document.querySelectorAll<HTMLElement>(".cat-chip")], marks = [...chips], line = (e: Element) => parse(getComputedStyle(e).borderTopColor).slice(0, 3).join();
      if (new Set(chips.map(line)).size < chips.length) faults.push(`${mode}: two chips have one colour`);
      const chip = (n: { category: string; community: number }) => chips.find((e) => e.dataset.cat === String(mode === "category" ? n.category : n.community));
      for (const n of given.graphData.nodes) {
        given.onNodeClick(n);
        const seen = [...document.querySelectorAll<HTMLElement>("#detail-content .cat-badge")];
        if (seen.length !== (n.community < 0 ? 1 : 2)) faults.push(`${n.id}: ${seen.length} marks`);
        if (chip(n) && line(chip(n)!) !== line(seen[mode === "category" ? 0 : 1]!)) faults.push(`${mode}, ${n.id}: its mark has another colour than its chip`);
        // The next page takes its place: kept beside it, in a box like its own.
        seen.forEach((e) => { const kept = document.getElementById("detail-panel")!.appendChild(document.createElement("div")); kept.className = "meta"; kept.append(e); marks.push(e); });
      }
      for (const [theme, palette] of themes) {
        root.dataset.theme = theme;
        if (palette) root.dataset.palette = palette;
        else delete root.dataset.palette;
        for (const e of marks) {
          const s = getComputedStyle(e), [r, g, b, a] = parse(s.backgroundColor), fault = (what: string) => faults.push(`${mode}, ${theme} ${palette}: ${e.className} «${e.textContent}» ${what}`);
          if (!(a > 0.1 && a < 0.2) || Math.max(r, g, b) - Math.min(r, g, b) < 60) fault(`has the ground ${s.backgroundColor}`);
          if (parse(s.borderTopColor).slice(0, 3).join() !== [r, g, b].join()) fault(`has the line ${s.borderTopColor}`);
          if (!(contrast(e, true, false) >= 4.5)) fault(`has ${contrast(e, true, false).toFixed(2)}`);
        }
      }
      document.querySelectorAll(".detail-panel > .meta").forEach((e) => e.remove());
      document.getElementById("detail-close")!.click();
      // With the pointer on one page the others are see-through, each in its own colour.
      const drawn = (n: object) => {
        const g = document.createElement("canvas").getContext("2d")!, seen: string[] = [];
        g.fill = () => void seen.push(String(g.fillStyle));
        given.nodeCanvasObject(n, g, 0.1);
        return seen[0]!;
      };
      for (const n of given.graphData.nodes) {
        given.onNodeHover(n);
        const full = parse(drawn(n));
        given.onNodeHover({});
        const pale = parse(drawn(n));
        if (full[3] !== 1 || pale.slice(0, 3).join() !== full.slice(0, 3).join() || !(pale[3] > 0.1 && pale[3] < 0.15)) faults.push(`${mode}, ${n.id} on the drawing: ${full}, and set aside ${pale}`);
        if (chip(n) && line(chip(n)!) !== full.slice(0, 3).join()) faults.push(`${mode}, ${n.id}: another colour on the drawing than on its chip`);
      }
      return faults;
    }, [mode, THEMES, parse, contrast] as const));
  }
  expect(faults).toEqual([]);
});

test("each part of a prompt has a title in its own colour, in every theme", async ({ page }) => {
  const system = ["You look after the harbour.", "You are currently talking to: Ada", "## Verktøyrestriksjoner", "Your memories about this user:", "Shared team knowledge:", "User's active goals:", "User's scheduled tasks:",
    "Recent proactive messages sent to user (last 24h):", "Relevant company knowledge (from Notion):", "## Slack Channel Posting", "## Channel Context"].join("\n\nthe tide\n\n");
  const prompt = { systemPrompt: system, userPrompt: "<conversation_history>\nUser: When is it high?\n</conversation_history>\n\nAnd now?" };
  await serve(page, { [`/api/prompts/${id(1)}`]: prompt });
  await page.goto(`/traces#${id(1)}/prompt`);
  const [contrast, seen] = [await paintedMeasure(page), {} as Record<string, Record<string, string>>];
  const faults: string[] = [];
  for (const tab of ["user", "system"]) {
    await page.locator(tab === "user" ? "#tabUser" : "#tabSystem").click();
    await expect(page.locator(".prompt-section-title").first()).toBeVisible();
    const titles = await page.evaluate(([themes, contrast]) => themes.map(([theme, palette]) => {
      const root = document.documentElement;
      root.dataset.theme = theme;
      if (palette) root.dataset.palette = palette;
      else delete root.dataset.palette;
      return [`${theme} ${palette}`, [...document.querySelectorAll<HTMLElement>(".prompt-section-title")].map((e) => {
        const ratio = contrast(e, true, false), own = getComputedStyle(e).color;
        e.style.color = `oklab(from ${own} l a b)`; // the numbers of how far apart two colours look
        const looks = getComputedStyle(e).color;
        e.style.color = "";
        return [e.textContent!.trim(), looks, ratio] as const;
      })] as const;
    }), [THEMES, contrast] as const);
    for (const [theme, all] of titles) for (const [name, looks, ratio] of all) {
      (seen[theme] ??= {})[name] = looks;
      if (!(ratio >= 4.5)) faults.push(`${theme}: «${name}» has ${ratio.toFixed(2)}`);
    }
  }
  /** Two kinds of memories, and two parts that come from Slack: one colour for both, as it always was. */
  const PAIRS = ["Personal Memories and Shared Memories", "Slack Posting and Channel Context"];
  for (const [theme, titles] of Object.entries(seen)) {
    const all = Object.entries(titles).map(([name, looks]) => [name, looks.match(/-?[\d.]+/g)!.map(Number)] as const);
    expect(all.map(([name]) => name), theme).toEqual(["Conversation History", "Persona", "User Identity", "Tool Restrictions", "Personal Memories", "Shared Memories", "Goals", "Scheduled Tasks", "Alerts", "Knowledge", "Slack Posting", "Channel Context"]);
    all.forEach(([name, a], i) => all.slice(i + 1).forEach(([other, b]) => {
      const far = Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
      if (PAIRS.includes(`${name} and ${other}`) ? far !== 0 : far < 0.05) faults.push(`${theme}: «${name}» and «${other}» are ${far.toFixed(3)} apart`);
    }));
  }
  expect(faults).toEqual([]);
});

test("on the lists of Status a date and a time stand on one line before the tags, a tag is whole unless it is longer than its row, and nothing leaves the row", async ({ page }) => {
  await statusRows(page);
  await page.goto("/status#memories-goals");
  const row = page.locator("#mgMasterList .md-row").filter({ hasText: "north" });
  await expect(row.locator(".tag")).toHaveText(LONG);
  expect(await row.locator(".tag").evaluateAll((all) => all.map((t) => t.getAttribute("title")))).toEqual(LONG);
  await expect(row.locator("b")).toHaveCount(0);
  /** Rows of each list as the page draws them, and what is wrong with them. A script of the page's own would draw them
   *  again, so both are done in one go. */
  const measure = (list: string, rows: string) => page.evaluate(`((list) => {
    const day = 864e5, at = Date.now() - 6e4, faults = [];
    let dots = 0;
    const tags = [["tide", "quay"], ["a crane that lifts nine lamps at one go", "the ferry that is late every other day!"], ["${"harbour-".repeat(12)}"], ["cranes", "a rather longer name"]];
    list.innerHTML = ${rows};
    for (const row of list.querySelectorAll(".md-row")) {
      const meta = row.querySelector(".md-row-meta"), right = meta.getBoundingClientRect().right + 0.5;
      const lines = (e) => { const range = document.createRange(); range.selectNodeContents(e); return range.getClientRects().length; };
      if (row.scrollWidth > row.clientWidth) faults.push("a row runs out");
      if (row.querySelector(".tag ~ :not(.tag)")) faults.push("a date stands after the tags");
      for (const e of meta.children) {
        const text = "«" + e.textContent.slice(0, 40) + "»";
        if (e.getBoundingClientRect().right > right) faults.push(text + " leaves its row");
        const cut = e.scrollWidth > e.clientWidth && getComputedStyle(e).overflow !== "visible";
        if (!e.matches(".tag")) { if (lines(e) > 1 || cut) faults.push(text + " is not whole on one line"); continue; }
        if (!cut) continue;
        dots++;
        if (e.scrollWidth < meta.clientWidth - 2 || innerWidth <= 700 || getComputedStyle(e).textOverflow !== "ellipsis") faults.push(text + " is cut");
      }
    }
    return { rows: list.children.length, faults, dots };
  })(document.getElementById("${list}"))`) as Promise<{ rows: number; faults: string[]; dots: number }>;
  const LISTS = [
    ["memories-goals", "mgMasterList", 16, `tags.flatMap((tags, id) => [3, 40].flatMap((days) => [
      renderMemoryRow({ id, scope: "personal", summary: "The crane by the quay", tags, createdAt: at - days * day }, false),
      renderGoalRow({ id, status: "active", title: "Mend the lamp", tags, deadline: at + (days === 3 ? 1.5 : 2.5) * day, createdAt: at - days * day }, false)])).join("")`],
    ["schedules-watchers", "atMasterList", 2, `renderAtTaskRow({ title: "Tide tables", taskType: "briefing", enabled: true, scheduleHour: 7, scheduleMinute: 5, scheduleDays: [1, 2, 3], nextRunAt: Date.now() + 6e5 }, 0, false)
      + renderAtWatcherRow({ name: "Cranes", type: "consolidation-gardener", enabled: true, intervalMs: 49620000, lastRunAt: at - 3 * day }, 0, false)`],
    ["users", "usersMasterList", 1, `(renderUsers([{ userId: "u1", username: "the-keeper-of-the-quay-".repeat(3), platform: "slack_assistant", messageCount: 123456, lastActive: at - 3 * day }]), list.innerHTML)`],
  ] as const;
  const faults: string[] = [];
  for (const wider of [false, true]) {
    if (wider) await page.addStyleTag({ content: WIDER });
    for (const [tab, list, many, rows] of LISTS) {
      await page.locator(`[data-tab="${tab}"]`).click();
      for (const width of [320, 390, 1000, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        const is = await measure(list, rows), where = `${tab}, ${width} px${wider ? ", wider letters" : ""}`;
        expect(is.rows, where).toBe(many);
        faults.push(...is.faults.map((f) => `${where}: ${f}`));
        if (width > 700 && list === "mgMasterList") expect(is.dots, `${where}: the tag longer than any row, on two memories and two goals`).toBeGreaterThanOrEqual(4);
      }
    }
  }
  expect(faults).toEqual([]);
});
