import { expect, test, type Page } from "@playwright/test";
import { PALETTES } from "../src/dashboard/views/components/palettes.ts";
import { colorParser, paintedMeasure, token } from "./contrast.ts";

/**
 * The number strip, the marks and the page titles, as a browser draws them. A
 * unit test reads the CSS, and cannot see that a number is cut, that a box has
 * left its strip, or that a page's own rule wins over the shared one.
 *
 * On the shared server. The strips are filled by the pages' own scripts and then
 * with numbers of the spec's own; the marks are put in with the classes the
 * pages' scripts write, so no rows are needed.
 *
 * Not tried: the title of /benchmark, whose table is not in `db/init.sql`.
 */

test.beforeEach(async ({ page }) => {
  // What these pages ask the search service for.
  await page.route("**/api/search/health", (r) => r.fulfill({ json: { status: "ok" } }));
  await page.route("**/api/search/collections", (r) => r.fulfill({ json: { collections: [{ name: "alpha", document_count: 29_602, chunk_count: 301_458, embedding_count: 301_458 }] } }));
  await page.route("**/api/{indexing,search,research}/{overview,document/**}", (r) => r.fulfill({ status: 503, json: { error: "not in this spec" } }));
});

/** Every page with a strip, and its strip. */
const STRIPS: [string, string][] = [
  ["/status#overview", "#overviewTiles"],
  ["/status#memsearch", "#msStatsBar"],
  ["/traces", "#statsBar"],
  ["/logs", "#statsBar"],
  ["/search", "#statsBar"],
  ["/agents", ".summary-tiles"],
  ["/models", ".summary-tiles"],
  ["/indexing", ".summary-tiles"],
  ["/answer-checks", ".summary-tiles"],
];
const WIDTHS = [320, 390, 600, 601, 1100, 1440];
/** Verdana is as wide as the letters get on another machine. */
const WIDER = "* { font-family: Verdana, 'DejaVu Sans', sans-serif !important; }";

type Strip = { faults: string[]; columns: number; boxes: number };

/** What is wrong with a strip: a box or a text that is cut, broken inside a word, or outside. */
function strip(page: Page, selector: string, values: string[] | null): Promise<Strip> {
  return page.evaluate(([selector, values]) => {
    const el = document.querySelector<HTMLElement>(selector)!;
    const tileHtml = (window as unknown as { tileHtml?: (t: object) => string }).tileHtml;
    if (!el.children.length) el.innerHTML = ["Running", "Up next", "Finished", "Spend · last hr"].map((label) => tileHtml!({ label, value: "0", sub: "none so far" })).join("");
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
    return { faults, columns: new Set(boxes.map((b) => Math.round(b.getBoundingClientRect().left))).size, boxes: boxes.length };
  }, [selector, values] as const);
}

for (const [url, selector] of STRIPS) {
  test(`${url}: no number is cut and no box leaves the strip, at any width`, async ({ page }) => {
    await page.goto(url);
    await expect(page.locator(selector)).toBeAttached();
    for (const wider of [false, true]) {
      if (wider) await page.addStyleTag({ content: WIDER });
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        const where = `${width} px${wider ? ", wider letters" : ""}`;
        const received = await strip(page, selector, null);
        expect(received.boxes, where).toBeGreaterThan(3);
        expect(received.faults, `${where}, as received`).toEqual([]);
        const short = await strip(page, selector, ["42", "17.5s", "301,458"]);
        expect(short.faults, `${where}, short numbers`).toEqual([]);
        if (width <= 600) expect(short.columns, `${where}: two columns`).toBe(2);
        expect((await strip(page, selector, ["1,234,567,890,123", "7", "$1,234,567.89"])).faults, `${where}, long numbers`).toEqual([]);
      }
    }
  });
}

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

test("with forced colours and on paper the strip keeps its lines, and a box its tone", async ({ page }) => {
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
  // Playwright's pictures are of the screen, also for print: on paper it is the browser that leaves a ground out, unless this says no.
  const kept = await boxes.first().evaluate((e) => [e.parentElement!, e].map((x) => getComputedStyle(x).printColorAdjust).concat(getComputedStyle(e.firstElementChild!, "::before").printColorAdjust));
  expect.soft(kept, "on paper: the lines, the line on top, the dot").toEqual(["exact", "exact", "exact"]);

  await page.emulateMedia({ forcedColors: "active" });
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
      return { line: i === 0 || (at(left - 1, low) !== ground && at(left - 2, low) === ground), onTop: at(left + 60, top + 1) !== ground, dot: dot > 30 };
    });
  }, [png, places] as const);
  expect(seen).toEqual([[true, true], [true, true], [true, false], [true, false], [false, false]].map(([onTop, dot]) => ({ line: true, onTop, dot })));
});

type Mark = { cls: string; size: 11 | 12; ink?: string; in?: string; weight?: string; least?: number; wrap?: "normal" };
/** The marks of each page, by the classes its script writes. `in` is the class of the box around one, `wrap` says that one may break: it can hold a whole address. */
const MARKS: Record<string, Mark[]> = {
  "/traces": [
    { cls: "badge badge-ok", size: 12, ink: "--ink-success" }, { cls: "badge badge-error", size: 12, ink: "--bg-panel" },
    { cls: "badge badge-quiet", size: 12, ink: "--text-muted" }, { cls: "badge badge-unit", size: 12, ink: "--text-muted" },
    { cls: "stt-chip", size: 11 }, { cls: "stt-badge", size: 11 }, { cls: "tdr-chip", size: 11, wrap: "normal" },
  ],
  "/logs": [
    { cls: "badge badge-info", size: 12, ink: "--ink-success" }, { cls: "badge badge-warning", size: 12, ink: "--ink-warning" },
    { cls: "badge badge-error", size: 12, ink: "--bg-panel" }, { cls: "badge badge-fatal", size: 12, ink: "--bg-panel" },
  ],
  "/search": [{ cls: "badge badge-collection", size: 12, ink: "--ink-cyan" }],
  "/search/document/alpha/one": [{ cls: "badge badge-collection", size: 12 }],
  "/status": [
    { cls: "ms-badge ms-badge-bot", size: 12, ink: "--ink-warning" }, { cls: "connector-type-badge", size: 12, ink: "--text-muted" },
    { cls: "kind-chip kind-watcher", size: 12, least: 84 },
    ...["kind-chat", "kind-research", "kind-factcheck", "kind-profile"].map((kind): Mark => ({ cls: `kind-chip ${kind}`, size: 12, ink: "--text-muted", least: 84 })),
    { cls: "detail-badge active", size: 11, ink: "--ink-success" }, { cls: "detail-badge cancelled", size: 11, ink: "--text-muted" }, { cls: "detail-badge disabled", size: 11, ink: "--text-muted" },
    { cls: "detail-badge completed", size: 11, ink: "--accent-light" }, { cls: "detail-badge personal", size: 11, ink: "--accent-light" },
    { cls: "mini-badge", size: 11, in: "detail-mini-item" }, { cls: "mini-badge msgs", size: 11, in: "detail-mini-item", ink: "--accent-light" },
    { cls: "mini-badge deadline", size: 11, in: "detail-mini-item", ink: "--ink-warning" }, { cls: "mini-badge quiet", size: 11, in: "detail-mini-item", ink: "--ink-info" },
    { cls: "overview-event-badge sys", size: 11, in: "overview-event", ink: "--text-muted", weight: "600", least: 40 },
    { cls: "overview-event-badge err", size: 11, in: "overview-event", ink: "--bg-panel", weight: "600", least: 40 },
    { cls: "event-badge", size: 11, in: "event type-error", ink: "--bg-panel", weight: "600", least: 40 },
    { cls: "event-badge", size: 11, in: "event type-system", ink: "--ink-warning", weight: "600", least: 40 },
    { cls: "event-bot", size: 11 }, { cls: "user-platform-badge web", size: 11, ink: "--text-muted" }, { cls: "slack-platform-badge", size: 11 },
    { cls: "user-platform-badge telegram", size: 11, ink: "--ink-info" }, { cls: "user-platform-badge slack_dm", size: 11, ink: "--ink-magenta" },
    { cls: "task-badge reminder", size: 11, ink: "--ink-info" }, { cls: "watcher-badge news", size: 11, ink: "--ink-warning" },
    { cls: "watcher-badge github", size: 11, ink: "--ink-success" }, { cls: "watcher-badge x", size: 11, ink: "--ink-cyan" },
    { cls: "watcher-badge disabled", size: 11, ink: "--text-muted" }, { cls: "task-badge disabled", size: 11, ink: "--text-muted" },
    { cls: "tip-badge shared", size: 11, ink: "--ink-success" }, { cls: "tip-badge cancelled", size: 11, ink: "--text-muted" },
    { cls: "tip-badge completed", size: 11, ink: "--accent-light" }, { cls: "tip-badge personal", size: 11, ink: "--accent-light" },
  ],
  "/agents": [{ cls: "kind-chip kind-task", size: 12, least: 84 }, { cls: "kind-chip", size: 12, ink: "--text-muted", least: 84 }],
  "/models": [
    { cls: "dchip dchip-env", size: 11, ink: "--ink-info" }, { cls: "dchip dchip-legacy", size: 11, ink: "--ink-warning" },
    ...["derived", "default", "none"].map((origin): Mark => ({ cls: `dchip dchip-${origin}`, size: 11, ink: "--text-muted" })),
    { cls: "rt-chip rt-run", size: 11, ink: "--ink-success" }, { cls: "bc-conn", size: 11 },
  ],
  "/indexing": [{ cls: "dchip dchip-attn", size: 11, ink: "--ink-warning" }],
  "/serena": [{ cls: "status-badge stopped", size: 12, ink: "--text-muted" }, { cls: "status-badge running", size: 12, ink: "--ink-success" }, { cls: "status-badge error", size: 12, ink: "--bg-panel" }],
  "/summaries": [{ cls: "status-badge status-pending", size: 12 }, { cls: "status-badge status-error", size: 12, ink: "--bg-panel" }, { cls: "candidate-source-badge", size: 11 }],
  "/wiki/gardener": [
    { cls: "gard-badge badge-source", size: 12, ink: "--ink-warning" }, { cls: "gard-badge chip-error", size: 12, ink: "--bg-panel" },
    ...["badge-group", "chip-draft", "chip-rejected", "chip-delinked"].map((cls): Mark => ({ cls: `gard-badge ${cls}`, size: 12, ink: "--text-muted" })),
  ],
};

/** Puts one mark in the page, in the box a script would write it in. */
function put(page: Page, mark: Mark): Promise<void> {
  return page.evaluate(([cls, around]) => {
    document.getElementById("probe")?.remove();
    const box = document.createElement("div");
    box.id = "probe";
    box.innerHTML = `<div class="${around ?? ""}"><span class="${cls}">ok</span></div>`;
    document.body.append(box);
  }, [mark.cls, mark.in] as const);
}

for (const [url, marks] of Object.entries(MARKS)) {
  test(`${url}: its marks have one shape`, async ({ page }) => {
    await page.goto(url);
    for (const mark of marks) {
      const name = `.${mark.cls}${mark.in ? ` in .${mark.in}` : ""}`;
      await put(page, mark);
      const seen = await page.locator("#probe span").evaluate((e) => {
        const s = getComputedStyle(e);
        return {
          padding: s.padding, corners: s.borderRadius, weight: s.fontWeight, size: s.fontSize, lines: Number.parseFloat(s.lineHeight) / Number.parseFloat(s.fontSize),
          spread: s.letterSpacing, capitals: s.textTransform, wrap: s.whiteSpace, color: s.color, width: e.getBoundingClientRect().width,
        };
      });
      const { color, width, ...shape } = seen;
      expect(shape, name).toEqual({ padding: "1px 8px", corners: "4px", weight: mark.weight ?? "500", size: `${mark.size}px`, lines: 1.5, spread: "normal", capitals: "none", wrap: mark.wrap ?? "nowrap" });
      if (mark.ink) expect(color, `${name}: its colour`).toBe(await token(page, mark.ink));
      if (mark.least) expect(width, `${name}: its width`).toBe(mark.least);
    }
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
  ] } }));
  await page.route("**/api/slack-analytics*", (r) => r.fulfill({ json: {
    totalMessages: 5, uniqueUsers: 1, totalPersonalMemories: 0, totalSharedMemories: 0,
    platformBreakdown: ["slack_assistant", "slack_dm", "slack_channel", "slack_channel_listen"].map((platform) => ({ platform, messages: 1, users: 1 })),
    users: [{ userId: "u1", username: "ada", messageCount: 5, personalMemories: 0, sharedMemories: 0, primaryPlatform: "slack_assistant", lastSeen: at }],
  } }));
  await page.goto("/status#users");
  await expect(page.locator("#usersMasterList .user-platform-badge")).toHaveText(["Slack assistant", "Web"]);
  await expect(page.locator("#usersDetailContent .detail-user-name .user-platform-badge")).toHaveText("Slack assistant");
  await page.locator('[data-tab="slack"]').click();
  await expect(page.locator(".slack-breakdown .slack-platform-badge")).toHaveText(["Slack assistant", "Slack DM", "Slack channel", "Slack channel listen"]);
  await expect(page.locator(".slack-user-item .slack-platform-badge")).toHaveText("Slack assistant");
  await page.locator(".slack-user-item").hover();
  await expect(page.locator("#tooltip")).toContainText("Platform: Slack assistant");
});

test("a job that runs with no name of its own is called by its kind", async ({ page }) => {
  // What the stream sends goes into the page's own list, and is drawn and read in one go.
  const draw = { "/status": "nowRuns = runs; renderNow(); renderOverviewTiles();", "/agents": "renderRunning(runs); renderTiles();" };
  for (const [url, script] of Object.entries(draw)) {
    await page.goto(url);
    for (const [kind, name] of [["factcheck", "Fact check"], ["work_map", "Work map"], ["decision_triage", "Decision triage"], ["digest", "Wiki digest"], ["watcher", "Watcher"]]) {
      const seen = await page.evaluate(`{ const runs = [{ requestId: "r1", kind: "${kind}", phase: "running_task", startedAt: Date.now() }]; ${script}
        [document.querySelector(".now-run-name, .run-title").textContent, [...document.querySelectorAll(".s-tile")].find((t) => /^Running/.test(t.textContent)).querySelector(".s-tile-sub").textContent.split(" \u00b7 ")[0]] }`);
      expect(seen, `${url}, ${kind}: on its card and in the strip`).toEqual([name, name]);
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

test("a mark can be read, and is seen as one, in every theme and on paper", async ({ page }) => {
  const themes = [["light", ""], ["dark", ""], ...PALETTES.map((p) => [p.base, p.id])];
  const faults: string[] = [];
  for (const [url, marks] of Object.entries(MARKS)) {
    await page.goto(url);
    const [parse, contrast] = await Promise.all([colorParser(page), paintedMeasure(page)]);
    faults.push(...await page.evaluate(([url, marks, themes, parse, contrast]) => {
      const faults: string[] = [], bright = ([r, g, b]: number[]) => 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      const box = document.createElement("div"), root = document.documentElement;
      document.body.append(box);
      for (const [base, palette] of themes) for (const ground of ["--bg-panel", "--bg-inset"]) for (const m of marks) {
        root.dataset.theme = base;
        if (palette) root.dataset.palette = palette;
        else delete root.dataset.palette;
        box.innerHTML = `<div class="${m.in ?? ""}" style="background: var(${ground})"><span class="${m.cls}">ok</span></div>`;
        const mark = box.querySelector("span")!, seen = getComputedStyle(mark), where = `${url} .${m.cls} on ${ground}, ${base} ${palette}`;
        const under = parse(getComputedStyle(mark.parentElement!).backgroundColor), [r, g, b, a] = parse(seen.backgroundColor);
        const own = [r, g, b].map((v, i) => v * a + under[i]! * (1 - a)), apart = Math.max(...own.map((v, i) => Math.abs(v - under[i]!)));
        const ratio = contrast(mark, false, false);
        if (ratio < 4.5) faults.push(`${where}: its word has ${ratio.toFixed(2)}`);
        if (apart < 12) faults.push(`${where}: its ground is ${apart.toFixed(0)} from the one under it`);
        if (base === "light" && m.ink !== "--bg-panel" && bright(own) < bright(parse(seen.color))) faults.push(`${where}: darker than its word`);
      }
      box.remove();
      return faults;
    }, [url, marks, themes, parse, contrast] as const));
    // A browser prints without grounds, and the word of a solid mark is as pale as paper.
    await page.emulateMedia({ media: "print" });
    for (const mark of marks.filter((m) => m.ink === "--bg-panel")) {
      await put(page, mark);
      const kept = await page.locator("#probe span").evaluate((e) => getComputedStyle(e).printColorAdjust);
      if (kept !== "exact") faults.push(`${url} .${mark.cls}: no ground on paper (${kept})`);
    }
    await page.emulateMedia({ media: null });
  }
  expect(faults).toEqual([]);
});

/** What is wrong with the labels, the heads of tables and the titles of cards that are to be seen now. */
const letters = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>("th, label, h3, h4, h5, [class$=label]")].filter((e) => e.offsetParent && e.textContent!.trim()).flatMap((e) => {
  const s = getComputedStyle(e), size = Number.parseFloat(s.fontSize);
  // The name of a tab and of the panel at the side are over the cards, not on one.
  const right = e.matches("h3:not(.connectors-toolbar h3, .detail-header h3)") ? size === 14 && s.fontWeight === "600" : size >= 12;
  return right && s.textTransform === "none" ? [] : [`${location.pathname} ${e.localName}.${e.className} «${e.textContent!.trim().slice(0, 30)}»: ${s.fontSize}, ${s.fontWeight}, ${s.textTransform}`];
}));

const RUN = "5f0a1c1e-0000-4000-8000-0000000000fe";
/** What opens the parts of a page that are closed or empty at first. */
const OPENED: Record<string, (page: Page) => Promise<unknown>> = {
  "/agents": async (page) => {
    await page.locator("#agLedger > summary").click();
    await expect(page.locator(".lg-table thead th").first()).toBeVisible();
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
  const searchTrace = { schemaVersion: 1, query: { raw: "ferns" }, collections: [{ name: "alpha", candidates: [{ docTitle: "ferns", stages: {} }] }] };
  await page.route("**/api/traces?*", (r) => r.fulfill({ json: { traces: [{ ...span, traceId: "another", name: "chat" }] } }));
  await page.route(`**/api/traces/${RUN}`, (r) => r.fulfill({ json: { spans: [{ ...span, id: "s1", parentId: null, name: "chat" }, { ...span, id: "s2", parentId: "s1", kind: "span", name: "search", attributes: { searchTrace } }] } }));
  await page.route(`**/api/prompts/${RUN}*`, (r) => r.fulfill({ json: { systemPrompt: "Be kind.", userPrompt: "When do I water them?", pass: "" } }));
  const pages: [string, string][] = [
    ...["/agents", "/models", "/indexing", "/traces", "/logs", "/search"].map((url): [string, string] => [url, ".pghdr-title"]),
    ["/plans", ".pb h1"], ["/answer-checks", ".ac-page h2"], ["/serena", ".page-header h1"], ["/wiki/gardener", ".gard-head h1"],
    ["/summaries", ".sum-page-head h2"], ["/summaries/discover", ".dsc-head h2"], ["/summaries/prompts", ".pm-head h2"],
    ["/jira", ".ja h1"],
  ];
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
    await OPENED[url]?.(page);
    if (!/summaries|jira/.test(url)) faults.push(...await letters(page));
  }
  await page.goto("/status");
  for (const tab of await page.locator("[data-tab]:visible").all()) {
    await tab.click();
    faults.push(...await letters(page));
  }
  await page.locator('[data-tab="connectors"]').click();
  await page.locator(".connector-add-btn").click();
  await expect(page.locator(".connector-modal-header h3")).toBeVisible();
  faults.push(...await letters(page));
  expect(faults).toEqual([]);
});
