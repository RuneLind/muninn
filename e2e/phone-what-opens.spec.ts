/**
 * What opens on a page, on a phone, on one lying down and on a wide screen: a
 * run with its steps, the panel of a request that runs, Graph and its panel, a
 * tool on MCP Debug, and text muninn did not write. The pages themselves are in
 * `pages-fit-a-phone.spec.ts`.
 *
 * On the shared server, with made-up answers and long values (`phone-fixture.ts`).
 */
import { expect, test, type Page } from "@playwright/test";
import { ADDRESS, LONG_TOOL, NOW, WORD, cut, id, missing, openRun, over, serve, shelf, size, step, wheel, words } from "./phone-fixture.ts";

test.beforeEach(async ({ page }) => { await serve(page); });

/** Whether an element is inside the screen, whole. */
const inSight = (page: Page, selector: string) => page.locator(selector).first().evaluate((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.top >= -0.5 && r.bottom <= innerHeight + 0.5; });

for (const width of [320, 390, 700, 701, 844, 1000, 1440]) {
  test(`an opened run at ${width} px: what a tool was asked is seen, and lies over nothing`, async ({ page }) => {
    await size(page, width);
    await openRun(page, 1);
    expect(await over(page)).toBe(0);
    expect(await cut(page, ".waterfall-duration"), "each step's time").toEqual([]);
    const seen = await page.locator("#waterfall").evaluate((el) => {
      const text = (e: Element) => { const range = document.createRange(); range.selectNodeContents(e); const r = range.getBoundingClientRect(), box = e.getBoundingClientRect(); return new DOMRect(r.x, r.y, Math.min(r.right, box.right) - r.x, r.height); };
      const others = [...el.querySelectorAll(".waterfall-label, .waterfall-bar, .waterfall-duration")].map((e) => [e.className, e.matches(".waterfall-bar") ? e.getBoundingClientRect() : text(e)] as const);
      return [...el.querySelectorAll<HTMLElement>(".waterfall-input")].map((e) => {
        const r = text(e), over = others.filter(([, o]) => Math.min(r.right, o.right) - Math.max(r.left, o.left) > 1 && Math.min(r.bottom, o.bottom) - Math.max(r.top, o.top) > 1);
        return { asked: e.title.slice(0, 20), enough: e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && r.width > 20 && r.width >= Math.min(80, e.scrollWidth - 1), over: over.map(([name]) => name), under: r.top >= e.parentElement!.getBoundingClientRect().bottom - 1 };
      });
    });
    expect(seen).toHaveLength(5);
    // On a wide screen only where less than 35 % is free on both sides: here 0 and 30, and beside a bar with 40 on both.
    expect(seen).toEqual(seen.map(({ asked }) => ({ asked, enough: true, over: [], under: width <= 700 || /^(the tool that|cranes)/.test(asked) })));
    const [box, list] = await page.evaluate(() => [".waterfall-container", ".trace-table"].map((s) => document.querySelector(s)!.getBoundingClientRect().width));
    expect(box, "as wide as the list").toBe(list);
    if (width <= 700) {
      expect(await page.locator(".waterfall-row").evaluateAll((els) => els.every((e) => e.querySelector(".waterfall-label")!.getBoundingClientRect().bottom <= e.querySelector(".waterfall-bar")!.getBoundingClientRect().top)), "a name over its bar").toBe(true);
      expect(await cut(page, '.waterfall-label[title*="tide"], .waterfall-label[title*="whole"]')).toEqual([]);
    }
  });

  test(`an opened run at ${width} px: a press on step 2 of 20 brings its details into sight and marks it, closing brings it back`, async ({ page }) => {
    await size(page, width, width === 844 ? 390 : 844);
    await openRun(page, 2);
    const second = step(page, "tool_2"), marked = page.locator(".waterfall-row.open");
    await expect(page.locator(".waterfall-row")).toHaveCount(22);
    // Beside the letters of its name: neither the bar nor its time.
    await second.first().locator(".waterfall-label").click({ position: { x: 24, y: 6 } });
    await expect(page.locator("#spanDetailsTitle")).toContainText("tool_2 ");
    expect(await inSight(page, "#spanDetailsTitle"), "the details' title").toBe(true);
    await expect(marked).toHaveCount(1);
    await expect(marked).toHaveAttribute("data-span-index", "3");
    expect(await marked.evaluate((e) => getComputedStyle(e).backgroundColor), "the mark is seen").not.toBe("rgba(0, 0, 0, 0)");
    await page.locator(".span-details-close").click();
    await expect(page.locator("#spanDetails")).toBeHidden();
    await expect(marked).toHaveCount(0);
    expect(await inSight(page, '[data-span-index="3"]'), "the step again").toBe(true);
  });
}

test("an opened step with an address of 120 letters pushes no page, and says it whole", async ({ page }) => {
  await size(page, 390);
  await openRun(page, 1);
  await step(page, "read_source").locator(".waterfall-bar-container").click({ position: { x: 5, y: 5 } });
  await expect(page.locator("#spanDetailsJson")).toContainText(ADDRESS);
  for (const width of [320, 390, 700, 701, 900, 901, 1100]) {
    await size(page, width);
    expect(await over(page), `${width} px`).toBe(0);
  }
  await size(page, 390);
  expect(await cut(page, "#spanDetailsJson .tdr-chip")).toEqual([]);
});

test("the arrow of a step only folds, and a press that ends a marking opens nothing", async ({ page }) => {
  await size(page, 1000);
  await openRun(page, 1);
  await page.locator(".waterfall-toggle[data-toggle-id]").click();
  await expect(step(page, "index.fetch")).toBeVisible();
  await expect(page.locator("#spanDetails")).toBeHidden();
  const label = (await step(page, "early_tool").locator(".waterfall-label").boundingBox())!, y = label.y + label.height / 2;
  await page.mouse.move(label.x + 32, y);
  await page.mouse.down();
  await page.mouse.move(label.x + 90, y, { steps: 5 });
  await page.mouse.up();
  expect(await page.evaluate(() => getSelection()!.toString().length)).toBeGreaterThan(3);
  await expect(page.locator("#spanDetails")).toBeHidden();
  await page.mouse.click(label.x + 40, y);
  await expect(page.locator("#spanDetailsTitle")).toContainText("early_tool");
  // The mark stays when a step is folded, and is gone in the next run.
  await page.locator(".waterfall-toggle[data-toggle-id]").click();
  await expect(step(page, "early_tool")).toHaveClass(/open/);
  await page.locator(`tr[data-trace="${id(2)}"]`).click();
  await expect(page.locator(".waterfall-row")).toHaveCount(22);
  await expect(page.locator(".waterfall-row.open")).toHaveCount(0);
});

test("a long memory on Status and a hit with many parts on Search are there to the last word when one opens them", async ({ page }) => {
  const content = "The crane lifts one crate at a time while the tide turns. ".repeat(80);
  await page.route(/\/api\/memsearch\?/, (r) => r.fulfill({ json: { results: [{ content, summary: "Crates", tags: [], username: "Ida", similarity: 0.8 }] } }));
  await page.route(/\/api\/search\/search\?/, (r) => r.fulfill({ json: { results: [{ title: "Quay", collection: "harbour", relevance: 0.8, matchedChunks: Array(6).fill({ content: content.slice(0, 1_000), relevance: 0.8 }), metadata: {} }], reranked: true } }));
  await size(page, 390);
  for (const [url, field, opens, box] of [["/status#memsearch", "#msSearchInput", ".ms-result-summary", ".ms-result-content"], ["/search", "#searchInput", ".result-chunks-toggle", ".result-chunks"]] as const) {
    await page.goto(url);
    await page.locator(field).fill("crane");
    await page.locator(field).press("Enter");
    await page.locator(opens).click();
    await expect.poll(() => page.locator(box).evaluate((e) => e.scrollHeight - e.clientHeight), `what is cut of ${box}`).toBe(0);
    expect(await page.locator(box).evaluate((e) => e.clientHeight), box).toBeGreaterThan(1_000);
  }
});

test("a memory one closes where it ends is still in sight, and nothing moves when its head is", async ({ page }) => {
  const content = "The crane lifts one crate at a time while the tide turns. ".repeat(130);
  await page.route(/\/api\/memsearch\?/, (r) => r.fulfill({ json: { results: Array(9).fill({ content, summary: "Crates", tags: [], username: "Ida", similarity: 0.8 }) } }));
  for (const [width, height] of [[390, 844], [1280, 600]] as const) {
    await size(page, width, height);
    await page.goto("/status#memsearch");
    await page.locator("#msSearchInput").fill("crane");
    await page.locator("#msSearchInput").press("Enter");
    // One among others, and the last on the page.
    for (const nth of [1, 8]) {
      const card = page.locator(".ms-result-card").nth(nth), head = card.locator(".ms-result-header");
      await card.locator(".ms-result-summary").click();
      const before = await head.boundingBox();
      await card.locator(".ms-result-summary").click();
      expect(await head.boundingBox(), `${width} px, ${nth}: closed at its head`).toEqual(before);
      await card.locator(".ms-result-summary").click();
      await card.locator(".ms-result-footer").scrollIntoViewIfNeeded();
      await expect(head).not.toBeInViewport();
      await card.locator(".ms-result-footer").click();
      await expect(card).not.toHaveClass(/expanded/);
      await expect(head, `${width} px, ${nth}: closed at its end`).toBeInViewport({ ratio: 1 });
    }
  }
});

test("the candidates of an opened search keep their heads on a phone and sort at a press", async ({ page }) => {
  await size(page, 390);
  await openRun(page, 1);
  await step(page, "search").first().click();
  const heads = page.locator(".stt-cands th"), first = page.locator(".stt-cands tbody .stt-title").first();
  await expect(heads.nth(1)).toBeVisible();
  await expect(first).toHaveText("Tern");
  await heads.nth(1).click();
  await expect(first).toHaveText("Auk");
  expect(await first.evaluate((e) => e.getBoundingClientRect().width), "room for a long title").toBeGreaterThanOrEqual(200);
  await size(page, 1101);
  const wide = await heads.nth(2).evaluate((e) => getComputedStyle(e).padding);
  for (const width of [320, 390, 700, 701, 900, 901, 1100]) {
    await size(page, width);
    expect(await over(page), `${width} px`).toBe(0);
    await expect(heads.nth(2)).toHaveCSS("padding", wide);
    expect(await page.locator(".stt-cands").evaluate((e: HTMLTableElement) => new Set([...e.rows].map((r) => r.cells[7]!.getBoundingClientRect().left)).size), `${width} px: one column`).toBe(1);
  }
});

const did = (i: number, displayName: string, end: number | null = 1_500) => ({ name: "x", displayName, input: JSON.stringify({ query: `every boat that came late to the harbour in winter ${i}` }), startedAt: NOW - 60_000 + i * 3_000, ...(end && { endedAt: NOW - 60_000 + i * 3_000 + end, durationMs: end }) });
const run = (steps: number, requestId = "r1", more: object = {}) => ({
  requestId, botName: "harbourmaster", username: "harbour", userId: "u1", kind: "chat", phase: "calling_claude", connectorLabel: "Claude SDK", model: "claude-opus-5-6", startedAt: NOW - 60_000,
  tools: Array.from({ length: steps }, (_, i) => did(i, i === 1 ? LONG_TOOL : "search_knowledge (knowledge)", i === steps - 1 ? null : 1_500)), ...more,
});
/** Opens the page with a run going on. The chat hears of it by its stream. */
async function runs(page: Page, where: string, steps: number): Promise<void> {
  if (where === "/chat") {
    await page.route("**/chat/events*", (r) => r.fulfill({ contentType: "text/event-stream", body: `event: request_progress\ndata: ${JSON.stringify(run(steps))}\n\n` }));
  }
  await page.goto(where);
  if (where === "/status") await draw(page, steps);
  await expect(page.locator(".rp-wf-row").last()).toBeVisible();
}
/** Hands Status a run by its own function. The page itself hears no more: the server's «nothing runs» would close the panel. */
async function draw(page: Page, steps: number, requestId?: string, more?: object): Promise<void> {
  await page.evaluate((run) => {
    const w = window as unknown as { updateRequestProgress: (r: object) => void; drawRun?: (r: object) => void };
    w.drawRun ??= w.updateRequestProgress;
    w.updateRequestProgress = () => {};
    w.drawRun(run);
  }, run(steps, requestId, more));
  await expect(page.locator(".rp-wf-row")).toHaveCount(steps);
  // The panel opens over a third of a second.
  await expect.poll(() => page.locator("#requestProgress").evaluate((e) => e.getAnimations().length)).toBe(0);
}

for (const where of ["/status", "/chat"]) test(`a request that runs, on ${where}: a step's name and what it was asked are whole on a phone`, async ({ page }) => {
  await size(page, 320);
  await runs(page, where, 3);
  for (const width of [320, 390, 700]) {
    await size(page, width);
    expect(await cut(page, ".rp-wf-label, .rp-wf-input"), `${width} px`).toEqual([]);
    expect(await page.locator(".rp-wf-row").evaluateAll((els) => els.map((e) => {
      const letters = (s: string) => { const range = document.createRange(); range.selectNodeContents(e.querySelector(s)!); return [...range.getClientRects()]; };
      const name = letters(".rp-wf-label").at(-1)!, asked = letters(".rp-wf-input")[0]!;
      const what = e.querySelector(".rp-wf-what")!, lines = new Set([".rp-wf-label", ".rp-wf-input"].flatMap((s) => letters(s).map((r) => Math.round(r.top)))).size;
      return { on: Math.abs(asked.top - name.top) < 2 ? asked.left - name.right > 5 : asked.left < name.left + 1, close: (what.clientHeight - 6) / lines < 15 };
    })), `${width} px: what it was asked goes on after the name, in lines no higher than small letters need`).toEqual(Array(3).fill({ on: true, close: true }));
  }
});

for (const where of ["/status", "/chat"]) for (const [width, height] of [[390, 844], [844, 390], [1000, 900], [1280, 900]] as const) {
  test(`a request that runs, on ${where} at ${width} × ${height}: what each step was asked, and nothing over the seconds`, async ({ page }) => {
    await size(page, width, height);
    await runs(page, where, 9);
    await expect(page.locator(".rp-wf-row")).toHaveCount(9);
    const steps = await page.locator(".rp-wf-row").evaluateAll((els) => els.map((e) => {
      const middle = (r: DOMRect) => (r.top + r.bottom) / 2, seconds = document.createRange();
      seconds.selectNodeContents(e.querySelector(".rp-wf-dur")!);
      const at = (s: string) => e.querySelector(s)!.getBoundingClientRect(), asked = at(".rp-wf-input"), bar = at(".rp-wf-track");
      const lines = (s: string) => [...e.querySelector(s)!.getClientRects()], names = lines(".rp-wf-label");
      return {
        name: e.querySelector(".rp-wf-label")!.textContent!, asked: asked.width, title: e.querySelector<HTMLElement>(".rp-wf-input")!.title,
        beside: Math.abs(middle(seconds.getBoundingClientRect()) - middle(at(".rp-wf-bar"))) <= 0.5,
        clear: (asked.right <= bar.left || asked.bottom <= bar.top) && lines(".rp-wf-input").every((a) => names.every((n) => a.left >= n.right || a.top >= n.bottom - 1)) && at(".rp-wf-dur").right <= document.getElementById("requestProgress")!.getBoundingClientRect().right,
      };
    }));
    for (const [i, s] of steps.entries()) {
      expect(s.asked, s.name).toBeGreaterThan(s.name === LONG_TOOL ? 60 : 100);
      expect(s).toMatchObject({ beside: true, clear: true, title: `every boat that came late to the harbour in winter ${i}` });
    }
    if (width === 390) expect(await page.locator(".rp-wf-row").first().evaluate((e) => [e.getBoundingClientRect().left, e.querySelector(".rp-wf-track")!.getBoundingClientRect().left]), "the page's margin, and a bar under its step").toEqual([16, 16]);
    // One who has just come sees the newest step, whole, under the head.
    const place = () => page.locator("#requestProgress").evaluate((e) => {
      const box = e.getBoundingClientRect(), head = e.querySelector(".rp-header")!.getBoundingClientRect(), last = [...e.querySelectorAll(".rp-wf-row")].at(-1)!.getBoundingClientRect();
      const over: string[] = [];
      for (let x = head.left + 1; x < head.right; x += 3) {
        const top = document.elementFromPoint(x, head.top + head.height / 2)!;
        if (!e.querySelector(".rp-header")!.contains(top)) over.push(top.className);
      }
      return { last: last.top >= head.bottom - 1 && last.bottom <= box.bottom + 1, head: Math.abs(head.top - box.top) < 2, solid: !/rgba|\//.test(getComputedStyle(e.querySelector(".rp-header")!).backgroundColor), over: [...new Set(over)] };
    });
    expect(await place()).toEqual({ last: true, head: true, solid: true, over: [] });
    for (const at of [0, 7, 14, 21, 28, 60]) {
      await page.locator("#requestProgress").evaluate((e, at) => { e.scrollTop = at; }, at);
      expect(await place(), `scrolled by ${at}`).toMatchObject({ head: true, over: [] });
    }
  });
}

const panel = (page: Page) => page.locator("#requestProgress");
/** What of the panel lies under its lower edge. */
const left = (page: Page) => panel(page).evaluate((e) => Math.round(e.scrollHeight - e.scrollTop - e.clientHeight));
const top = (page: Page) => panel(page).evaluate((e) => e.scrollTop);
/** Two frames: the page has heard of what came before this, a place or another size. Not by `requestAnimationFrame`, which the clock of `serve` makes a timer. */
const heard = (page: Page) => page.evaluate(async () => {
  for (let i = 0; i < 2; i++) await new Promise<void>((done) => {
    const frame = new ResizeObserver(() => { frame.disconnect(); done(); });
    frame.observe(document.documentElement);
  });
});
/** The step under the panel's head: what one reads. Of one that is nearly past, the next. */
const read = (page: Page) => panel(page).evaluate((e) => {
  const head = e.querySelector(".rp-header")!.getBoundingClientRect().bottom;
  return [...e.querySelectorAll<HTMLElement>(".rp-wf-row")].findIndex((r) => r.getBoundingClientRect().bottom > head + 4);
});
const scrollTo = async (page: Page, at: number) => { await panel(page).evaluate((e, at) => { e.scrollTop = at; }, at); await heard(page); };

test("a request with 15 steps on Status: its panel scrolls, and one who is at the end stays there, also when the phone is turned", async ({ page }) => {
  await size(page, 390);
  await runs(page, "/status", 15);
  expect(await left(page), "the newest step first").toBe(0);
  const end = await top(page);
  expect(end).toBeGreaterThan(50);
  await scrollTo(page, 0);
  await wheel(page, "#requestProgress", 2500);
  await expect.poll(() => left(page), { message: "by the wheel" }).toBe(0);
  await draw(page, 17);
  expect(await left(page), "at the end").toBe(0);
  for (const [steps, width, height] of [[18, 844, 390], [19, 390, 844]] as const) {
    await size(page, width, height);
    await expect.poll(() => left(page), { message: `turned to ${width} px` }).toBe(0);
    await draw(page, steps);
    expect(await left(page), `a step at ${width} px`).toBe(0);
  }
  await page.locator(".rp-header-left").evaluate((e: HTMLElement) => { e.style.height = "80px"; });
  await expect.poll(() => left(page), { message: "the head gets another line" }).toBe(0);
  // On a zoomed page the sum of the browser's rounded heights lies up to 2 px on either side of where it stops. That depends on width, zoom and letters: here it always does.
  for (const by of [2, -2]) {
    await size(page, 390);
    await panel(page).evaluate((e, by) => {
      const own = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight")!;
      Object.defineProperty(e, "scrollHeight", { configurable: true, get: () => own.get!.call(e) + by });
    }, by);
    await draw(page, 30);
    await scrollTo(page, 9_999);
    await size(page, 1280, 900);
    await heard(page);
    await draw(page, 34);
    expect(Math.abs(await left(page)), `a wider window, zoomed, ${by}`).toBeLessThanOrEqual(2);
    // As the zoom changes, the place is rounded once more.
    for (const maxHeight of ["200px", ""]) {
      await panel(page).evaluate((e, maxHeight) => { e.scrollTop -= 1; Object.assign(e.style, { transition: "none", maxHeight }); }, maxHeight);
      await heard(page);
      expect(Math.abs(await left(page)), `1 px and a panel of ${maxHeight || "400px"}, ${by}`).toBeLessThanOrEqual(2);
    }
  }
});

test("one who reads further up in the panel on Status keeps the step under its head, until they see the newest step again", async ({ page }) => {
  await size(page, 390);
  await runs(page, "/status", 30);
  await scrollTo(page, 625);
  // More of a step is past than a whole one is high on a wide screen.
  const at = 625 + await page.locator(".rp-wf-row").nth(await read(page) + 1).evaluate((e) => Math.round(e.getBoundingClientRect().top - document.querySelector(".rp-header")!.getBoundingClientRect().bottom)) + 30;
  await scrollTo(page, at);
  const step = await read(page);
  expect(step).toBeGreaterThan(8);
  // Turned across 700 px, on one side of it, and in a window made narrower.
  for (const [i, [width, height]] of ([[844, 390], [667, 375], [375, 667], [1280, 900], [760, 900], [390, 844]] as const).entries()) {
    await size(page, width, height);
    await heard(page);
    expect(await read(page), `turned to ${width} px`).toBe(step);
    await draw(page, 31 + i);
    expect(await read(page), `a step at ${width} px`).toBe(step);
  }
  expect(await top(page), "to the pixel").toBe(at);
  // The same place written again would end a finger's roll.
  await panel(page).evaluate((e) => {
    const own = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
    Object.defineProperty(e, "scrollTop", { configurable: true, get: () => own.get!.call(e), set: (v) => { e.dataset.written = "yes"; own.set!.call(e, v); } });
  });
  await draw(page, 37);
  expect(await panel(page).getAttribute("data-written")).toBeNull();
  // A slow finger, whose every move is as small as the browser's rounding.
  for (const [between, there] of [[true, at - 6], [false, at - 12]] as const) {
    for (let i = 0; i < 6; i++) { await scrollTo(page, await top(page) - 1); if (between) await draw(page, 37); }
    await draw(page, 37);
    expect(await top(page), `a slow finger, ${between ? "a step after each move" : "a step at last"}`).toBe(there);
  }
  // On a wide screen the steps are lower: who was near the end is at it there, and not when the screen is narrow again.
  const near = await top(page) + await left(page) - 12;
  await scrollTo(page, near);
  await size(page, 1280);
  await expect.poll(() => left(page)).toBe(0);
  await heard(page);
  await size(page, 390);
  await heard(page);
  expect(await top(page), "narrow again").toBe(near);
  // The browser can tell of the place it moved before it tells of the height: here it always does.
  for (const height of ["500px", "400px"]) {
    await panel(page).evaluate((e, height) => { e.style.transition = "none"; e.style.maxHeight = height; void e.scrollHeight; e.dispatchEvent(new Event("scroll")); }, height);
    await heard(page);
  }
  expect(await top(page), "higher and back").toBe(near);
  // Who sees the newest step there as the next one comes follows from then on.
  await size(page, 1280);
  await expect.poll(() => left(page)).toBe(0);
  await draw(page, 38);
  await draw(page, 60);
  expect(await left(page), "at the end by a turn").toBe(0);
  const above = await top(page) - 30;
  await scrollTo(page, above);
  await draw(page, 61);
  expect(await top(page), "a step above the end").toBe(above);
});

test("a scroll in the same moment as other heights in the panel on Status is the reader's, also while it opens", async ({ page }) => {
  await size(page, 390);
  await runs(page, "/status", 30);
  const end = await top(page);
  await scrollTo(page, 300);
  const step = await read(page);
  /** Both in one task, so in one frame. `late`: after the browser has told of the scrolls of that frame. */
  const both = async (at: number, style: Record<string, string>, late = false) => {
    await panel(page).evaluate((e, [at, style, late]) => {
      const now = () => { e.scrollTop = at; Object.assign(e.style, { transition: "none" }, style); };
      const frame = new ResizeObserver(() => { frame.disconnect(); now(); });
      if (late) frame.observe(document.documentElement); else now();
    }, [at, style, late] as const);
    await heard(page);
  };
  for (const maxHeight of ["300px", "600px", ""]) for (const late of [false, true]) {
    await both(900, { maxHeight: "" });
    await both(300, { maxHeight }, late);
    expect(await top(page), `a panel of ${maxHeight || "400px"}${late ? ", late in the frame" : ""}`).toBe(300);
  }
  // To the end, as the panel gets lower and higher.
  for (const maxHeight of ["300px", ""]) {
    await scrollTo(page, 300);
    await both(9_999, { maxHeight });
    await both(await top(page), { maxHeight: "250px" });
    expect(await left(page), `at the end of a panel of ${maxHeight || "400px"}`).toBe(0);
  }
  // And as the steps get lower and higher.
  for (const width of ["1100px", "250px"]) {
    await scrollTo(page, 300);
    await both(9_999, { width });
    expect(await left(page), `at the end of steps ${width} wide`).toBe(0);
    await both(9_999, { width: "" });
  }
  // The browser rounds a place by 1 px as the page's zoom changes: that is no scroll.
  await both(await top(page) - 1, { maxHeight: "200px" });
  expect(await left(page), "1 px").toBe(0);
  await both(900, { maxHeight: "" });
  await scrollTo(page, 900);
  await both(300, { width: "1100px" });
  expect(await read(page), "lower steps").toBe(step);
  await both(await top(page), { width: "" });
  expect(await top(page), "and high again").toBe(300);
  await scrollTo(page, end);
  await both(end - 5, { maxHeight: "300px" });
  expect(await top(page), "a slow finger leaves the end").toBe(end - 5);
  await both(9_999, { maxHeight: "" });
  await scrollTo(page, end - 5);
  await draw(page, 31);
  expect(await left(page), "and sees the newest step, so follows with the next").toBe(0);
  await scrollTo(page, 300);
  await scrollTo(page, await top(page) + await left(page) - 5);
  await both(await top(page), { maxHeight: "250px" });
  expect(await left(page), "nearly at the end is at the end").toBe(0);
  await panel(page).evaluate((e) => { e.removeAttribute("style"); });
  await page.evaluate(() => (window as unknown as { drawRun: (r: null) => void }).drawRun(null));
  await expect(panel(page)).toHaveCSS("max-height", "0px");
  await panel(page).evaluate((e, run) => new Promise<void>((done) => {
    const opening = new ResizeObserver(() => { if (e.clientHeight < 100) return; opening.disconnect(); e.scrollTop = 100; done(); });
    opening.observe(e);
    (window as unknown as { drawRun: (r: object) => void }).drawRun(run);
  }), run(30));
  await expect(panel(page)).toHaveCSS("max-height", "400px");
  expect(await top(page), "as it opens").toBe(100);
});

test("two requests by turns in the panel on Status: each has the reader's place", async ({ page }) => {
  await size(page, 390);
  await runs(page, "/status", 17);
  await scrollTo(page, 10);
  await draw(page, 2, "r2");
  await draw(page, 18);
  expect(await top(page), "further up").toBe(10);
  await scrollTo(page, 9_999);
  await draw(page, 2, "r2");
  await draw(page, 19);
  expect(await left(page), "at the end").toBe(0);
  // The panel closes, and the other request opens it.
  await scrollTo(page, 10);
  await page.evaluate(() => (window as unknown as { drawRun: (r: null) => void }).drawRun(null));
  await draw(page, 2, "r2");
  await draw(page, 20);
  expect(await left(page), "opened anew").toBe(0);
});

for (const where of ["/status", "/chat"]) {
  test(`a request on ${where} says on a phone all it says on a wide screen`, async ({ page }) => {
    const says = async (what: string, least: number) => {
      await size(page, 1280);
      const wide = await words(page, what);
      expect(wide[0]!.length).toBeGreaterThan(least);
      await size(page, 390);
      expect(missing(wide[0]!, (await words(page, what))[0]!)).toEqual([]);
      await size(page, 320);
      expect(await over(page)).toBe(0);
      if (where === "/status") expect(await cut(page, ".rp-header-left > *, .rp-summary > *")).toEqual([]);
    };
    await size(page, 1280);
    await runs(page, where, 2);
    await says("#requestProgress", 30);
    if (where === "/chat") return; // It closes the panel when a request is finished.
    await draw(page, 2, "r1", { phase: "completed", completed: true, completedAt: NOW, inputTokens: 48_200, outputTokens: 1_900, numTurns: 4, traceId: id(1) });
    await expect(page.locator(".rp-trace-link")).toBeVisible();
    await says(".rp-summary", 9);
  });
}

test("Graph is as large as its place, also when the phone is turned, and its last filter can be reached", async ({ page }) => {
  await size(page, 390);
  await page.goto("/graph");
  await expect(page.locator(".cat-chip")).toHaveCount(11);
  const place = () => page.evaluate(() => { const r = (s: string) => { const { width, height } = document.querySelector(s)!.getBoundingClientRect(); return `${width} × ${height}`; }; return [r("#graph-canvas canvas"), r(".graph-container")]; });
  for (const [width, height] of [[390, 844], [844, 390], [390, 844]] as const) {
    await size(page, width, height);
    await expect.poll(async () => { const [drawing, box] = await place(); return drawing === box && drawing!.startsWith(`${width} `) ? "" : `${drawing} in ${box}`; }, { message: `${width} × ${height}` }).toBe("");
  }
  await page.locator("#graph-controls > summary").click();
  await size(page, 844, 390);
  await wheel(page, ".graph-controls", 2500);
  await expect.poll(() => page.locator(".cat-chip").last().evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + 6, r.top + r.height / 2)) && r.bottom <= innerHeight; })).toBe(true);
});

test("Graph's controls are folded on an upright phone, or they lie over its nodes, and say what is chosen; on a wide screen they are open", async ({ page }) => {
  await size(page, 390);
  await serve(page, { "/api/graph/collections": { collections: [{ name: "harbour" }, { name: "wiki" }] } });
  await page.goto("/graph?collection=harbour");
  await expect(page.locator(".cat-chip")).toHaveCount(11);
  // A hundred places where the graph puts its nodes: it keeps 60 px free at each side.
  expect(await page.locator("#graph-canvas").evaluate((e) => {
    const { left, top, width, height } = e.getBoundingClientRect(), at = (i: number, all: number) => 60 + (i * (all - 120)) / 9;
    return Array.from({ length: 100 }, (_, i) => document.elementFromPoint(left + at(i % 10, width), top + at(Math.floor(i / 10), height))).filter((x) => x?.localName === "canvas").length;
  }), "nodes one can press").toBeGreaterThanOrEqual(95);
  const button = page.locator("#graph-controls > summary"), says = (what: string) => expect(button).toHaveText(what, { useInnerText: true });
  await says("Controls · harbour");
  await button.click();
  await says("Controls");
  await page.locator(".cat-chip").first().click();
  await button.click();
  await says("Controls · harbour · filtered");
  await button.click();
  await page.locator(".cat-chip").first().click();
  await page.locator("#search-input").fill("crane");
  await button.click();
  await says("Controls · harbour · filtered");
  await page.keyboard.press("Escape"); // It empties the search, also when that is folded away.
  await says("Controls · harbour");
  await button.click();
  await page.locator("#search-input").fill("  ");
  await button.click();
  await says("Controls · harbour");
  for (const [width, what] of [[700, "Controls · harbour"], [701, "Controls"], [1280, "Controls"]] as const) {
    await size(page, width);
    await page.reload();
    await expect(page.locator(".cat-chip").first()).toBeAttached();
    await says(what);
  }
  // Only a wiki has two kinds of line.
  await page.goto("/graph?collection=wiki");
  await page.locator("#edge-similarity").click();
  await button.click();
  await says("Controls · wiki · filtered");
});

test("Graph's folded controls are as wide as their words, a long name breaks 16 px from the edge, and one who comes by Tab sees the ring whole", async ({ page }) => {
  await serve(page, { "/api/graph/collections": { collections: [{ name: "harbour" }, { name: WORD }, { name: WORD + WORD }] } });
  const box = page.locator("#graph-controls");
  // Up to 700 px the page itself lets a word break.
  for (const [name, wide, width] of [[WORD + WORD, true, 701], ["harbour", false, 320], [WORD, true, 320]] as const) {
    await size(page, width);
    await page.goto(`/graph?collection=${name}`);
    await expect(page.locator("#controls-say")).toHaveText(`· ${name}`);
    await box.evaluate((e: HTMLDetailsElement) => { e.open = false; });
    expect(await box.evaluate((e) => { const r = e.getBoundingClientRect(); return { left: r.left === 16, right: innerWidth - r.right, fits: e.scrollWidth <= e.clientWidth }; }), name).toEqual({ left: wide, right: 16, fits: true });
  }
  await page.locator("#graph-controls > summary").press("Shift");
  expect(await page.locator("#graph-controls > summary").evaluate((e) => { const s = getComputedStyle(e); return s.outlineStyle !== "none" && Number.parseFloat(s.outlineWidth) + Number.parseFloat(s.outlineOffset) <= 0; }), "the ring is inside the box that would cut it").toBe(true);
});

test("the dialog for a connector is no higher than a phone: its × and «Save» are in sight, and its fields scroll", async ({ page }) => {
  await page.goto("/status#connectors");
  await page.locator(".connector-card").first().waitFor();
  const body = page.locator(".connector-modal-body"), last = page.locator("#connectorTimeout");
  for (const [width, height, scrolls] of [[390, 664, true], [320, 568, true], [844, 390, true], [1280, 900, false]] as const) {
    await size(page, width, height);
    await page.evaluate(() => (window as unknown as { openConnectorModal: () => void }).openConnectorModal());
    const at = `${width} × ${height}`;
    for (const part of [".connector-modal-close", ".connector-modal-header h3", ".connector-modal-body label", ".connector-modal-footer .primary"]) expect(await inSight(page, part), `${at}: ${part}`).toBe(true);
    // From the second time on it was closed at its end.
    expect(await body.evaluate((e: HTMLElement) => ({ from: e.scrollTop, scrolls: e.scrollHeight > e.clientHeight, whole: e.offsetWidth === e.parentElement!.clientWidth })), at).toEqual({ from: 0, scrolls, whole: true });
    expect(await page.locator(".connector-modal").evaluate((e) => { const r = e.getBoundingClientRect(); return Math.min(r.top, innerHeight - r.bottom); }), `${at}: to the screen's edge`).toBeGreaterThanOrEqual(12);
    await last.focus();
    expect(await last.evaluate((e) => { const r = e.getBoundingClientRect(); return [r.top + 1, r.bottom - 1].every((y) => document.elementFromPoint(r.left + 9, y) === e); }), `${at}: the last field`).toBe(true);
    await page.locator(".connector-modal-close").click();
  }
});

test("the dialog for a connector on a phone: a swipe moves its fields, and at their end not the page behind it", async ({ page }) => {
  await size(page, 390, 664);
  await page.goto("/status#connectors");
  await page.locator(".connector-card").first().waitFor();
  await page.evaluate(() => (window as unknown as { openConnectorModal: () => void }).openConnectorModal());
  const fields = ".connector-modal-body", at = () => page.locator(fields).evaluate((e) => [Math.round(scrollY), e.scrollTop]);
  const end = await page.locator(fields).evaluate((e) => { document.body.style.minHeight = "3000px"; window.scrollTo(0, 100); return e.scrollHeight - e.clientHeight; });
  expect(end).toBeGreaterThan(50);
  await wheel(page, fields, 5000);
  await expect.poll(at, "the fields are at their end").toEqual([100, end]);
  // Off the fields and back: the next turn is a new swipe, which Chromium would else keep in the box it began in.
  await page.mouse.move(4, 330);
  await wheel(page, fields, 300);
  // Beside the dialog the page moves. It comes to its top only when the turn before it did not reach the page.
  await page.mouse.move(4, 330);
  await page.mouse.wheel(0, -100);
  await expect.poll(at, "the page moved by the turn beside the dialog only").toEqual([0, end]);
});

test("Graph's closed panel takes no focus, and the open one is no wider than the screen", async ({ page }) => {
  await size(page, 320);
  await page.goto("/graph");
  await expect(page.locator(".cat-chip").first()).toBeAttached();
  expect(await page.evaluate(() => {
    document.getElementById("detail-close")!.focus();
    return [document.activeElement!.id, document.querySelector(".graph-container")!.scrollLeft];
  })).toEqual(["", 0]);
  await page.locator("#detail-panel").evaluate((e) => e.classList.add("open"));
  await expect.poll(() => page.locator("#detail-panel").evaluate((e) => { const r = e.getBoundingClientRect(); return [r.left >= 0, r.right]; })).toEqual([true, 320]);
  await page.locator("#detail-close").focus();
  await expect(page.locator("#detail-close")).toBeFocused();
});

test("MCP Debug: the chosen tool under the list on a phone, beside it on one lying down, where four tools and more are seen", async ({ page }) => {
  await size(page, 390);
  await page.goto("/mcp-debug");
  await page.locator("#botSelect option", { hasText: "Harbour" }).waitFor({ state: "attached" });
  await page.locator("#botSelect").selectOption("harbour");
  await page.locator(".btn-connect").click();
  await page.locator(".tool-item").first().click();
  const place = () => page.evaluate(() => {
    const [list, chosen] = [".left-panel", ".right-panel"].map((s) => document.querySelector(s)!.getBoundingClientRect());
    const tools = [...document.querySelectorAll(".tool-item-name")].filter((e) => { const r = e.getBoundingClientRect(); return r.top >= list!.top && r.bottom <= Math.min(list!.bottom, innerHeight); }).length;
    return { under: chosen!.top >= list!.bottom, width: chosen!.width, list: list!.height, tools };
  });
  const upright = await place();
  expect(upright).toMatchObject({ under: true, width: 390 });
  expect(upright.list).toBeLessThanOrEqual(844 * 0.45 + 1);
  await wheel(page, ".left-panel", 5000);
  await expect.poll(() => page.locator(".tool-item").last().evaluate((e) => e.getBoundingClientRect().bottom <= document.querySelector(".left-panel")!.getBoundingClientRect().bottom)).toBe(true);
  await size(page, 667, 375);
  expect((await place()).list, "a small phone lying down").toBe(240);
  for (const [width, height] of [[844, 390], [701, 844]] as const) {
    await size(page, width, height);
    await page.locator(".left-panel").evaluate((e) => { e.scrollTop = 0; });
    const beside = await place();
    expect(beside, `${width} px`).toMatchObject({ under: false, width: width - 320 });
    expect(beside.tools, `${width} px`).toBeGreaterThanOrEqual(4);
  }
});

/** Where text muninn did not write is drawn, and how it comes there. */
const TEXTS: [string, string, (page: Page) => Promise<unknown>][] = [
  ["a found document", ".doc-content", (page) => page.goto("/search/document/harbour/Boats.md")],
  ["a summary opened from the shelf", "#docPanelBody", async (page) => { await page.goto("/summaries"); await shelf(page); await page.locator(".recent-item").first().click(); }],
  ["a summary as it is written", ".summary-area", (page) => copy(page, "/summaries", ".summary-area")],
  ["an answer of Research", ".answer-body", (page) => copy(page, "/research", ".answer-body")],
  ["the chat", ".msg-body", (page) => copy(page, "/chat", ".msg-body.web-content")],
];
/** The drawn document, in a page's own box for such text. */
async function copy(page: Page, url: string, selector: string): Promise<void> {
  await page.goto("/search/document/harbour/Boats.md");
  await page.locator(".doc-content table").waitFor();
  const html = await page.locator(".doc-content").innerHTML();
  await page.goto(url);
  await page.evaluate(([html, selector]) => {
    let e = document.querySelector<HTMLElement>(selector!);
    if (!e) {
      // In the chat a list of its own: the page draws the real one again when its answers come.
      const list = document.getElementById("chatMessages")?.cloneNode() as HTMLElement | undefined;
      if (list) document.getElementById("chatMessages")!.before(list);
      (list ?? document.querySelector(".page-content")!).insertAdjacentHTML("beforeend", `<div class="msg msg-bot"><div class="${selector!.slice(1).replaceAll(".", " ")}"></div></div>`);
      e = document.querySelector<HTMLElement>(selector!)!;
    }
    e.classList.remove("empty");
    e.innerHTML = html!;
    for (let x: HTMLElement | null = e; x; x = x.parentElement) if (getComputedStyle(x).display === "none") x.style.display = "block";
  }, [html, selector]);
}
for (const [name, selector, show] of TEXTS) {
  test(`an address of 100 letters and a table of five columns fit a phone in ${name}`, async ({ page }) => {
    await size(page, 390);
    await show(page);
    await page.locator(`${selector} table`).waitFor();
    for (const width of [320, 390]) {
      await size(page, width);
      const faults = await page.locator(selector).last().evaluate((box) => {
        const right = box.getBoundingClientRect().right, table = box.querySelector("table")!, seen = (e: Element) => e.getBoundingClientRect();
        return [
          document.documentElement.scrollWidth > document.documentElement.clientWidth && "the page is too wide",
          box.scrollWidth > box.clientWidth && "its box is too wide",
          ...[...box.querySelectorAll("p, p > *, h2, table")].filter((e) => seen(e).right > right + 1).map((e) => `${e.tagName} sticks out`),
          table.scrollWidth > table.clientWidth && getComputedStyle(table).overflowX !== "auto" && "the table's end cannot be reached",
          ...[...table.querySelectorAll("code")].filter((e) => e.getClientRects().length > 1).map((e) => `«${e.textContent}» in the table is broken`),
          [...table.querySelectorAll("td")].some((e) => seen(e).height > 260) && "a column is squeezed",
        ].filter(Boolean);
      });
      expect(faults, `${width} px`).toEqual([]);
    }
  });
}
