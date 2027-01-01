/**
 * EVERYTHING ONE CAN DO on the map of a wiki's pages (`/wiki/map`). `wiki-page-map.spec.ts` holds the way in and the main road;
 * the state, the steps and the flights are held by walks without a browser (`map-walk.test.ts`). Here is what the browser adds:
 *
 *  1. **Random walks** of real presses at 1440 and 390 px: after each a reload shows the same, and Back all the way each step.
 *  2. **Every control** does what it says, and what one presses can be seen.
 *  3. **The card's late answer** moves nothing one can press.
 *  4. **What only a browser does:** the pixel ratio, a lost pointer, a turned phone, the finger's 44 pixels, the focus.
 *
 * One instance of its own with the made-up harbour wiki, and a crowded valley. No model calls; nothing leaves the process.
 */
import { expect, test, type Page, type Route } from "@playwright/test";
import { areaInks, freshInks, SOURCE_ALPHA } from "../src/dashboard/views/page-map/map-draw.ts";
import { HUB, LONE, TWINS } from "../src/wiki/work-map/page-map-harbour-fixture.ts";
import { card, cardName, countSteps, dot, drawn, focused, harbourWikis, hash, letters, map, nameAt, openMap, pages, spotAt, standAt, still, valley, view, type Harbour } from "./harbour-map.ts";
import { e2ePort } from "./ports.ts";

/** On the runner's font every name of the made-up map fits at 390 px, and then no number is there to test. */
const WIDER = 1.3;

const MAP = `http://127.0.0.1:${e2ePort("wiki-page-map-use")}/wiki/map?wiki=harbour`;
const open = (page: Page, hash = "") => openMap(page, `${MAP}${hash}`);
const link = (rel: string) => `#page=${encodeURIComponent(rel)}`;
const zoomOf = async (page: Page) => (await view(page)).k / 390;
let harbour: Harbour;
test.beforeAll(async () => {
  harbour = await harbourWikis();
  await harbour.boot("wiki-page-map-use", ["harbour", "valley"]);
});
test.afterAll(() => harbour.stop());

let errors: string[], expected: RegExp | null;
test.beforeEach(({ page }) => {
  [errors, expected] = [[], null];
  page.on("pageerror", (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors.filter((e) => !expected?.test(e))).toEqual([]));

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

test.describe("what stands on the canvas", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  type Area = { x: number; y: number; w: number; h: number };
  /** How many of the screen's pixels in these boxes of the window have the ink: a colour, or several laid on each other. What lies over the canvas is not asked. */
  const count = (page: Page, boxes: Area[], ...inks: string[]) => page.evaluate(({ boxes, inks }) => {
    const c = document.getElementById("mapCanvas") as HTMLCanvasElement, o = c.getBoundingClientRect(), d = c.width / o.width, cx = c.getContext("2d")!;
    const probe = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d")!;
    for (const ink of inks) { probe.fillStyle = ink; probe.fillRect(0, 0, 1, 1); }
    const want = probe.getImageData(0, 0, 1, 1).data;
    return boxes.map(({ x, y, w, h }) => {
      const px = cx.getImageData(Math.round((x - o.left) * d), Math.round((y - o.top) * d), Math.max(1, Math.round(w * d)), Math.max(1, Math.round(h * d))).data;
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if ([0, 1, 2].every((j) => Math.abs(px[i + j]! - want[j]!) < 6)) n++;
      return n;
    });
  }, { boxes, inks });
  const css = (page: Page, name: string) => page.evaluate((name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || getComputedStyle(document.getElementById("map")!).getPropertyValue(name).trim(), name);
  const around = (p: { x: number; y: number }, r: number): Area => ({ x: p.x - r, y: p.y - r, w: 2 * r, h: 2 * r });
  /** Left of the dot: a title stands on the right. */
  const left = (p: { x: number; y: number }, r: number): Area => ({ x: p.x - r, y: p.y - r, w: r, h: 2 * r });
  /** Each page with no name and no other page so near, and no panel over it, and where it is in the window. */
  const alone = (page: Page, name = 12, other = 16) => page.evaluate(([name, other]) => {
    const m = window.__pageMap!, f = m.frame(), v = m.view(), r = document.getElementById("mapCanvas")!.getBoundingClientRect(), names = m.names();
    const all = m.map.pages.map((q) => ({ path: q.path, kind: q.kind, fresh: q.fresh, area: q.inArea.index, x: (f.left + f.w - f.right) / 2 + (q.at[0] - v.x) * v.k, y: (f.top + f.h - f.bottom) / 2 - (q.at[1] - v.y) * v.k }));
    return all.filter((q) => !names.some(({ box: b }) => q.x > b[0] - name && q.x < b[2] + name && q.y > b[1] - name && q.y < b[3] + name) && !all.some((o) => o !== q && Math.hypot(o.x - q.x, o.y - q.y) < other) && document.elementFromPoint(r.left + q.x, r.top + q.y)?.id === "mapCanvas").map((q) => ({ ...q, x: r.left + q.x, y: r.top + q.y }));
  }, [name, other] as const);

  test("the land, the dots, the names, a number, a hit, the open page's ring and the keyboard's cross are there, each in its own colour", async ({ page }) => {
    await letters(page, WIDER);
    await open(page);
    const text = await css(page, "--text-primary"), { fresh, glow } = freshInks(false), ground = await css(page, "--pm-page");
    const inks = map.areas.map((a) => areaInks(a.hue, false));
    expect(await css(page, "--pm-dark")).toBe("0");

    // The land and the dots, close enough for some pages to stand alone.
    const seen = { land: new Set<number>(), source: 0, subject: 0, fresh: 0 };
    for (const rel of [HUB, LONE, map.pages.find((p) => p.area === "a3")!.path]) {
      await standAt(page, rel, 4);
      for (const q of (await alone(page)).slice(0, 40)) {
        const { mark, fill } = inks[q.area]!, middle = [around(q, 1)], beside = [{ x: q.x - 14, y: q.y - 1, w: 2, h: 2 }];
        // One of its three heights is at its side.
        const land = (await Promise.all(fill.map((f) => count(page, beside, f)))).findIndex(([n]) => n! > 8);
        if (land < 0) continue;
        seen.land.add(q.area);
        if (q.kind !== "source") {
          expect(await count(page, middle, ground), q.path).not.toEqual([0]);
          expect((await count(page, [around(q, 14)], q.fresh ? fresh : mark))[0], q.path).toBeGreaterThan(20);
          seen.subject++;
        } else {
          // A dot lets a little of the land under it through, which can be another height than beside it.
          const dots = q.fresh ? [[fresh]] : fill.map((f) => [f, mark.replace(")", ` / ${SOURCE_ALPHA})`)]);
          expect(Math.max(...(await Promise.all(dots.map((d) => count(page, middle, ...d)))).flat()), q.path).toBeGreaterThan(0);
          seen.source++;
        }
        if (q.fresh) {
          expect((await count(page, [around(q, 14)], fill[land]!, glow))[0], q.path).toBeGreaterThan(20);
          seen.fresh++;
        }
      }
    }
    expect([seen.land.size > 2, seen.source > 5, seen.subject > 1, seen.fresh > 0]).toEqual([true, true, true, true]);

    // The open page has a ring, and not when it is closed.
    const at = await standAt(page, LONE), ring = async () => (await count(page, [left(await dot(page, LONE), 14)], text))[0]!;
    expect(await ring()).toBe(0);
    await page.mouse.click(at.x, at.y);
    await expect(card(page)).toBeVisible();
    await page.mouse.move(at.x - 120, at.y - 120);
    await still(page);
    expect(await ring()).toBeGreaterThan(20);
    await page.keyboard.press("Escape");
    await still(page);
    expect(await ring()).toBe(0);

    // The cross of who uses the keys, on empty ground beside the lone page.
    await standAt(page, LONE, 4, 0.08);
    const cross = async () => (await count(page, [around(await page.evaluate(() => { const r = window.__pageMap!.room(), c = document.getElementById("mapCanvas")!.getBoundingClientRect(); return { x: c.left + (r.left + r.w - r.right) / 2, y: c.top + (r.top + r.h - r.bottom) / 2 }; }), 10)], text))[0]!;
    await page.locator("#mapCanvas").focus();
    const none = await cross();
    await page.keyboard.press("ArrowLeft");
    await still(page);
    expect(await cross()).toBeGreaterThan(none + 60);
    await page.locator("#mapFind").focus();
    await expect.poll(cross).toBeLessThan(none + 20);

    // Every hit that is under no name and beside no other hit: it is drawn over the other pages.
    await page.locator("#mapFind").fill("lantern");
    await expect.poll(() => page.evaluate(() => window.__pageMap!.state().hits)).toBe(true);
    await still(page);
    await page.mouse.move(5, 5);
    const found = new Set(pages.filter((p) => p.tags.includes("lantern")).map((p) => p.path)), all = (await alone(page, -1e6, 0)).filter((q) => found.has(q.path)), hits = (await alone(page, 3, 0)).filter((q) => found.has(q.path) && all.every((o) => o.path === q.path || Math.hypot(o.x - q.x, o.y - q.y) > 14)), others = (await alone(page)).filter((q) => !found.has(q.path));
    expect([hits.length > 2, others.length > 5]).toEqual([true, true]);
    expect((await count(page, hits.map((q) => around(q, 1)), text)).filter((n) => n < 8)).toEqual([]);
    expect((await count(page, others.map((q) => around(q, 8)), text)).filter((n) => n > 0)).toEqual([]);

    // A name has its area's ink, and a number the round mark of the lists.
    await page.locator("#mapFind").fill("");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Whole map" }).click();
    await still(page);
    const names = await page.evaluate(() => {
      const c = document.getElementById("mapCanvas")!.getBoundingClientRect();
      return window.__pageMap!.names().map((n) => ({ area: n.ink!.index, number: n.number !== undefined, x: c.left + n.box[0], y: c.top + n.box[1], w: n.box[2] - n.box[0], h: n.box[3] - n.box[1] }));
    });
    expect([names.some((n) => n.number), names.some((n) => !n.number)]).toEqual([true, true]);
    for (const n of names) {
      expect((await count(page, [n], n.number ? inks[n.area]!.mark : inks[n.area]!.name))[0], JSON.stringify(n)).toBeGreaterThan(n.number ? 200 : 20);
      if (n.number) expect((await count(page, [n], ground))[0]).toBeGreaterThan(5);
    }
  });
});

test.describe("a walk of real presses", () => {
  /** What one sees. The view apart, since the finger is not exact to the last digit. */
  const seen = async (page: Page) => page.evaluate(() => {
    const shown = (q: string) => [...document.querySelectorAll<HTMLElement>(q)].filter((e) => e.checkVisibility());
    return {
      card: shown("#mapCard h2").map((e) => e.textContent), hits: shown("#mapHits [data-key]").map((e) => e.dataset.key).join(" "), said: document.getElementById("mapHitsSaid")!.textContent,
      box: (document.getElementById("mapFind") as HTMLInputElement).value.trim(), lists: shown("#mapNew, #mapAreas").map((e) => e.id), fold: document.querySelector<HTMLDetailsElement>("#mapCard details")?.open ?? false,
      names: window.__pageMap!.names().filter((n) => "area" in n.of).length > 0,
    };
  });
  const near = (a: { x: number; y: number; k: number }, b: { x: number; y: number; k: number }) => Math.hypot(a.x - b.x, a.y - b.y) * a.k < 1 && Math.abs(a.k / b.k - 1) < 0.001;

  async function walk(page: Page, seed: number, touch: boolean): Promise<void> {
    const rnd = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647, one = <T,>(of: readonly T[]): T => of[Math.floor(rnd() * of.length)]!;
    /** A press on one of these that can be seen and pressed. False when there is none. */
    const press = (q: string) => async () => {
      const some = page.locator(`#map :is(${q}):visible`), n = Math.min(12, await some.count());
      if (!n) return false;
      const e = some.nth(Math.floor(rnd() * n));
      await e.scrollIntoViewIfNeeded();
      // What lies under another panel is not there for a person.
      if (!(await e.evaluate((b) => { const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }))) return false;
      await (touch ? e.tap() : e.click());
      return true;
    };
    const at = ({ x, y }: { x: number; y: number }) => (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    /** A spot of the canvas with nothing over it. */
    const free = (p: { x: number; y: number }) => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id === "mapCanvas", p);
    const does: Record<string, () => Promise<boolean>> = {
      "a dot": async () => {
        for (let i = 0; i < 20; i++) { const p = await dot(page, one(pages).path); if (await free(p)) return await at(p), true; }
        return false;
      },
      "a name": async () => {
        const some = await page.evaluate(() => window.__pageMap!.names().map((n) => n.key));
        for (let i = 0; i < 10 && some.length; i++) { const p = (await nameAt(page, one(some)))!; if (await free(p)) return await at(p), true; }
        return false;
      },
      "a row": press(".pm-list [data-page], .pm-list [data-area]"), "a link in the card": press("#mapCard [data-area], #mapCard .pm-list [data-page]"),
      "close": press("[data-close]"), "lists": press("#mapLists"), "tab": press("[data-tab]"), "all": press("[data-all]"), "fold": press("summary"), "whole": press('[data-zoom="0"]'), "zoom": press('[data-zoom]:not([data-zoom="0"])'),
      "escape": async () => (await page.keyboard.press("Escape"), true),
      "type": async () => {
        const box = page.locator("#mapFind");
        if (!(await box.isVisible())) return false;
        await (touch ? box.tap() : box.click());
        await page.keyboard.press("ControlOrMeta+a");
        const text = one(["lantern", "the", "quay", "zzz", "bread"]);
        await page.keyboard.type(text);
        return true;
      },
      "clear": async () => { const box = page.locator("#mapFind"); if (!(await box.isVisible()) || !(await box.inputValue())) return false; await box.fill(""); return true; },
      "drag": async () => {
        if (touch) return false;
        await page.mouse.move(700, 300);
        await page.mouse.down();
        await page.mouse.move(700 + rnd() * 120, 300 + rnd() * 90, { steps: 3 });
        await page.waitForTimeout(80);
        await page.mouse.up();
        return true;
      },
    };
    await open(page);
    await page.locator("#mapCanvas").focus();
    const length = () => page.evaluate(() => history.length);
    const left = [{ s: await seen(page), v: await view(page) }], way: string[] = [];
    for (let i = 0; i < 10; i++) {
      const before = await length();
      let did = one(Object.keys(does));
      while (!(await does[did]!())) did = one(Object.keys(does));
      way.push(did);
      await still(page);
      const now = { s: await seen(page), v: await view(page) }, told = way.join(", ");
      expect({ told, focus: await focused(page) }).not.toEqual({ told, focus: "BODY" });
      expect({ told, one: (await length()) - before <= 1 }).toEqual({ told, one: true });
      if ((await length()) === before) left.pop();
      left.push(now);
      await page.reload();
      await drawn(page);
      await still(page);
      expect({ told, s: await seen(page) }).toEqual({ told, s: now.s });
      expect({ told, near: near(await view(page), now.v) }).toEqual({ told, near: true });
      if ((await focused(page)) === "BODY") await page.locator("#mapCanvas").focus();
    }
    expect(left.length).toBeGreaterThan(3);
    for (const was of left.slice(0, -1).reverse()) {
      await page.goBack();
      await still(page);
      const told = way.join(", ");
      expect({ told, s: await seen(page) }).toEqual({ told, s: was.s });
      expect({ told, near: near(await view(page), was.v) }).toEqual({ told, near: true });
      expect(await focused(page)).not.toBe("BODY");
    }
  }
  for (const seed of [11, 2_027]) test(`at 1440 px, seed ${seed}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await walk(page, seed, false);
  });
  test.describe("on a phone", () => {
    test.use(PHONE);
    for (const seed of [11, 2_027]) test(`at 390 px, seed ${seed}`, async ({ page }) => {
      test.setTimeout(90_000);
      await walk(page, seed, true);
    });
  });
});

test.describe("every control", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a press on a name goes there: an area, a place, a number and a page's title", async ({ page }) => {
    await open(page);
    const area = await page.evaluate(() => { const n = window.__pageMap!.names().find((n) => "area" in n.of && n.number === undefined)!; return { key: n.key, name: "area" in n.of ? n.of.area.name : "" }; });
    const at = (await nameAt(page, area.key))!;
    await page.mouse.click(at.x, at.y);
    await expect(cardName(page)).toHaveText(area.name);
    await still(page);
    // Close by, a place's name goes nearer and opens nothing.
    await page.keyboard.press("Escape");
    const alonePlace = () => page.evaluate(() => {
      const m = window.__pageMap!, c = document.getElementById("mapCanvas")!.getBoundingClientRect();
      // With no page under its middle: a press there opens the page.
      const v = m.view(), f = m.frame(), alone = ([l, t, r, b]: readonly number[]) => !m.map.pages.some((q) => Math.hypot((f.left + f.w - f.right) / 2 + (q.at[0] - v.x) * v.k - (l! + r!) / 2, (f.top + f.h - f.bottom) / 2 - (q.at[1] - v.y) * v.k - (t! + b!) / 2) < 20);
      return m.names().find((n) => "place" in n.of && alone(n.box) && document.elementFromPoint(c.left + (n.box[0] + n.box[2]) / 2, c.top + (n.box[1] + n.box[3]) / 2)?.id === "mapCanvas")?.key;
    });
    let place: string | undefined;
    for (const zoom of [1.8, 1.6, 2, 2.2, 2.4]) {
      await standAt(page, HUB, zoom);
      if ((place = await alonePlace())) break;
    }
    const before = await zoomOf(page), p = (await nameAt(page, place!))!;
    await page.mouse.click(p.x, p.y);
    await still(page);
    expect(await zoomOf(page)).toBeGreaterThan(before * 1.2);
    await expect(card(page)).toBeHidden();
    await page.goBack();
    await still(page);
    expect(await zoomOf(page)).toBeCloseTo(before, 3);
    await standAt(page, HUB, 8);
    const title = (await nameAt(page, `page:${HUB}`))!;
    await page.mouse.click(title.x, title.y);
    await expect(cardName(page)).toHaveText("The long quay");
  });

  test("the numbers on the map are the ones in the list under it, and a row opens its area", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await letters(page, WIDER);
    await open(page);
    const numbers = page.locator("#mapNumbers"), onMap = () => page.evaluate(() => window.__pageMap!.names().flatMap((n) => (n.number === undefined ? [] : [n.number])).sort((a, b) => a - b).join(" "));
    await expect(numbers).toBeVisible();
    expect(await numbers.locator(".pm-no").allInnerTexts()).toEqual((await onMap()).split(" "));
    const row = numbers.locator("button").last(), no = Number(await row.locator(".pm-no").innerText());
    await row.click();
    await expect(cardName(page)).toHaveText(map.areas[no - 1]!.name);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Whole map" }).click();
    await still(page);
    // The same names and numbers as at first, whatever came between.
    const first = await page.evaluate(() => JSON.stringify(window.__pageMap!.names().map((n) => [n.key, n.box])));
    await page.mouse.move(200, 380);
    await page.mouse.wheel(0, -900);
    await page.mouse.wheel(0, 500);
    await page.getByRole("button", { name: "Whole map" }).click();
    await still(page);
    expect(await page.evaluate(() => JSON.stringify(window.__pageMap!.names().map((n) => [n.key, n.box])))).toBe(first);
    // Without a flight between, also from where other names are written.
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const zoom of [0.6, 0.8, 1.1, 1.6]) for (const rel of [HUB, LONE]) {
      await standAt(page, rel, zoom);
      await still(page);
      await page.getByRole("button", { name: "Whole map" }).click();
      await still(page);
      expect(await page.evaluate(() => JSON.stringify(window.__pageMap!.names().map((n) => [n.key, n.box]))), `${rel} at ${zoom}`).toBe(first);
    }
  });

  test("while the map is dragged its names go with it or go away, and when the hand is up those that are missing come and the others stand still", async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1100 });
    await open(page);
    await standAt(page, HUB, 1.2);
    await still(page);
    /** Each name and how far its middle is from its own spot on the land. */
    const names = () => page.evaluate(() => {
      const m = window.__pageMap!, v = m.view();
      return Object.fromEntries(m.names().map((n) => {
        const [x, y] = "line" in n.of ? n.anchor! : ("page" in n.of ? n.of.page : "area" in n.of ? n.of.area : n.of.place).at;
        return [n.key, [Math.round((n.box[0] + n.box[2]) / 2 - (x - v.x) * v.k), Math.round((n.box[1] + n.box[3]) / 2 + (y - v.y) * v.k)]];
      }));
    });
    const same = (a: number[], b: number[]) => Math.abs(a[0]! - b[0]!) <= 1 && Math.abs(a[1]! - b[1]!) <= 1;
    const first = await names();
    await page.mouse.move(420, 380);
    await page.mouse.down();
    await page.mouse.move(720, 560, { steps: 25 });
    // The hand rests before it goes up, or the map would glide on.
    await page.waitForTimeout(300);
    const during = await names();
    expect(Object.keys(during).length).toBeGreaterThan(1);
    for (const [key, at] of Object.entries(during)) expect([key, first[key] && same(first[key], at)]).toEqual([key, true]);
    await page.mouse.up();
    await still(page);
    const rest = await names();
    expect(Object.keys(rest).length).toBeGreaterThan(Object.keys(during).length);
    for (const [key, at] of Object.entries(during)) if (rest[key]) expect([key, same(rest[key], at)]).toEqual([key, true]);
  });

  test("on a crowded map the areas have their names as well when the map is zoomed out as when the same address is opened", async ({ page, context }) => {
    await page.setViewportSize({ width: 820, height: 1100 });
    const url = MAP.replace("harbour", "valley"), direct = await context.newPage();
    await direct.setViewportSize({ width: 820, height: 1100 });
    await openMap(page, url);
    /** How many areas have their name, and how many well in sight have neither that nor a number. */
    const areas = (page: Page) => page.evaluate(() => {
      const m = window.__pageMap!, f = m.frame(), v = m.view(), names = m.names(), told = new Set(names.flatMap((n) => ("area" in n.of ? [n.of.area] : []))), c = document.getElementById("mapCanvas")!.getBoundingClientRect();
      const neither = m.map.areas.filter((a) => {
        const x = (f.left + f.w - f.right) / 2 + (a.at[0] - v.x) * v.k, y = (f.top + f.h - f.bottom) / 2 - (a.at[1] - v.y) * v.k;
        // Also with some space around it there is only the map.
        return !told.has(a) && [[0, 0], [-60, 0], [60, 0], [0, -60], [0, 60]].every(([dx, dy]) => document.elementFromPoint(c.left + x + dx!, c.top + y + dy!)?.id === "mapCanvas");
      });
      return { named: names.filter((n) => "area" in n.of && n.number === undefined).length, neither: neither.length };
    });
    const sum = { here: { named: 0, neither: 0 }, direct: { named: 0, neither: 0 } };
    for (const a of [4, 6, 10, 13, 22, 25]) {
      await page.evaluate(([x, y]) => window.__pageMap!.look({ x: x!, y: y!, k: 0.7 * 390 }), valley.map.areas[a]!.at);
      for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Zoom out" }).click();
      await still(page);
      await direct.goto("about:blank");
      await openMap(direct, `${url}#${await hash(page)}`);
      for (const [of, now] of [[sum.here, await areas(page)], [sum.direct, await areas(direct)]] as const) {
        of.named += now.named;
        of.neither += now.neither;
      }
    }
    expect(sum.here.neither, JSON.stringify(sum)).toBeLessThan(sum.direct.neither + 4);
    expect(sum.here.named, JSON.stringify(sum)).toBeGreaterThan(sum.direct.named - 8);
  });

  test("with less motion one sees at once where the map has gone, and a press opens what one sees there", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => {
      const real = CanvasRenderingContext2D.prototype.setTransform as (...a: unknown[]) => void;
      // The land is the only thing drawn with its y upwards: this is where the map was drawn last.
      CanvasRenderingContext2D.prototype.setTransform = function (this: CanvasRenderingContext2D, ...a: unknown[]) {
        if (this.canvas.id === "mapCanvas" && Number(a[3]) < 0) (window as unknown as { drawnAt: unknown[] }).drawnAt = a;
        return real.apply(this, a);
      } as typeof CanvasRenderingContext2D.prototype.setTransform;
    });
    await open(page);
    /** The zoom that is drawn, and how far what is drawn lies from where the map stands. */
    const off = () => page.evaluate(() => {
      const [k, , , , x, y] = (window as unknown as { drawnAt: number[] }).drawnAt as [number, number, number, number, number, number], m = window.__pageMap!, v = m.view(), f = m.frame(), c = document.getElementById("mapCanvas") as HTMLCanvasElement, d = c.width / c.clientWidth;
      return Math.round(Math.abs(k / d - v.k) + Math.abs(x / d - ((f.left + f.w - f.right) / 2 - v.x * v.k)) + Math.abs(y / d - ((f.top + f.h - f.bottom) / 2 + v.y * v.k)));
    });
    const whole = (await view(page)).k;
    await page.locator("#mapFind").fill("lantern");
    await expect.poll(async () => (await view(page)).k).toBeGreaterThan(whole * 1.05);
    await still(page);
    expect(await off()).toBe(0);
    const name = await page.evaluate(() => window.__pageMap!.names().find((n) => "area" in n.of && n.number === undefined)!.key);
    const at = (await nameAt(page, name))!;
    await page.mouse.click(at.x, at.y);
    await expect(cardName(page)).toHaveText(map.areas.find((a) => `area:${a.id}` === name)!.name);
    await still(page);
    expect(await off()).toBe(0);
    for (const go of [() => page.getByRole("button", { name: "Zoom in" }).click(), () => page.goBack(), () => page.goForward()]) {
      await go();
      await still(page);
      expect(await off()).toBe(0);
    }
  });

  for (const [width, height] of [[320, 480], [375, 600], [390, 844], [844, 390], [1000, 700], [1440, 900]] as const) test(`no name is under the list of numbers, and each number on the map is in it with its whole name, at ${width} × ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    // Without the short names some are too long for one line. Longer still they are numbers on a wide map too, and some are cut at 320 px, which a title makes up for.
    await page.route("**/api/wiki/page-map?*", async (r) => {
      const res = await r.fetch(), answer = await res.json();
      for (const a of answer.areas) {
        delete a.short;
        if (width > 1000 || width < 350) a.name += " beside the bay and the old mill";
      }
      await r.fulfill({ response: res, json: answer });
    });
    await open(page);
    const wrong = () => page.evaluate(() => {
      const m = window.__pageMap!, c = document.getElementById("mapCanvas")!.getBoundingClientRect(), list = document.getElementById("mapNumbers")!, l = list.getBoundingClientRect(), names = m.names();
      const cut = [...list.querySelectorAll<HTMLElement>("button")].filter((b) => { const r = b.getBoundingClientRect(); return r.bottom > l.bottom + 1 || r.right > l.right + 1 || !b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); });
      const under = l.width ? names.filter((n) => c.left + n.box[0] < l.right && c.left + n.box[2] > l.left && c.top + n.box[1] < l.bottom && c.top + n.box[3] > l.top).map((n) => n.key) : [];
      const listed = new Set([...list.querySelectorAll<HTMLElement>("[data-area]")].filter((b) => b.checkVisibility()).map((b) => b.dataset.area)), unsaid = names.filter((n) => n.number !== undefined && "area" in n.of && !listed.has(n.of.area.id)).map((n) => n.key);
      const ended = [...list.querySelectorAll<HTMLElement>("button")].filter((b) => b.checkVisibility() && b.title !== b.innerText.replace(/^\d+\s*/, "")).map((b) => b.querySelector("span")!).filter((e) => e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent);
      return { cut: cut.length, under, unsaid, ended };
    });
    for (const zoom of [0, 0.5, 0.8, 1.2, 1.9]) {
      if (zoom) await standAt(page, HUB, zoom);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      expect({ zoom, ...(await wrong()) }).toEqual({ zoom, cut: 0, under: [], unsaid: [], ended: [] });
    }
  });

  test("the wheel, the buttons, the keys and a double click zoom, each about its own point", async ({ page }) => {
    await open(page);
    /** The map's spot under a point, which a zoom about that point leaves there. */
    const under = (x: number, y: number) => page.evaluate(([x, y]) => { const m = window.__pageMap!, f = m.frame(), v = m.view(), r = document.getElementById("mapCanvas")!.getBoundingClientRect(); return [v.x + (x! - r.left - (f.left + f.w - f.right) / 2) / v.k, v.y - (y! - r.top - (f.top + f.h - f.bottom) / 2) / v.k]; }, [x, y]);
    const start = await zoomOf(page), spot = await under(1000, 300);
    await page.mouse.move(1000, 300);
    await page.mouse.wheel(0, -300);
    expect(await zoomOf(page)).toBeCloseTo(start * Math.exp(0.66), 2);
    const now = await under(1000, 300);
    expect(Math.hypot(now[0]! - spot[0]!, now[1]! - spot[1]!)).toBeLessThan(0.001);
    for (const [name, by] of [["Zoom in", 1.6], ["Zoom out", 0.625]] as const) {
      const was = await zoomOf(page);
      await page.getByRole("button", { name }).click();
      await still(page);
      expect((await zoomOf(page)) / was).toBeCloseTo(by, 2);
    }
    await page.locator("#mapCanvas").focus();
    for (const [key, by] of [["+", 1.4], ["-", 1 / 1.4]] as const) {
      const was = await zoomOf(page);
      await page.keyboard.press(key);
      await still(page);
      expect((await zoomOf(page)) / was).toBeCloseTo(by, 2);
    }
    // In the sea beside the land, where there is nothing to open.
    const sea = await zoomOf(page);
    await page.mouse.dblclick(1400, 90);
    await still(page);
    expect((await zoomOf(page)) / sea).toBeCloseTo(2, 2);
    const steps = await page.evaluate(() => history.length);
    await page.getByRole("button", { name: "Whole map" }).click();
    await still(page);
    expect(await zoomOf(page)).toBeCloseTo(start, 3);
    // None of the zooms was a step, and the whole map is one.
    expect(await page.evaluate(() => history.length)).toBe(steps + 1);
    await page.locator("#mapCanvas").focus();
    await page.keyboard.press("+");
    await page.keyboard.press("0");
    await still(page);
    expect(await zoomOf(page)).toBeCloseTo(start, 3);
  });

  test("a zoom button during a flight goes on from its goal, and a flight that is stopped stands there after a reload", async ({ page }) => {
    await open(page);
    await page.locator(`#mapNew [data-page="${LONE}"]`).first().click();
    await page.getByRole("button", { name: "Zoom in" }).click();
    await still(page);
    expect(await zoomOf(page)).toBeCloseTo(4.8, 1);
    const at = await dot(page, LONE), middle = await page.evaluate(() => { const r = window.__pageMap!.room(), c = document.getElementById("mapCanvas")!.getBoundingClientRect(); return { x: c.left + (r.left + r.w - r.right) / 2, y: c.top + (r.top + r.h - r.bottom) / 2 }; });
    expect(Math.hypot(at.x - middle.x, at.y - middle.y)).toBeLessThan(2);

    await page.getByRole("button", { name: "Whole map" }).click();
    await page.waitForTimeout(250);
    await page.mouse.move(700, 80);
    await page.mouse.down();
    const stopped = await view(page);
    await page.waitForTimeout(700);
    expect(await view(page)).toEqual(stopped);
    await page.mouse.move(715, 80, { steps: 3 });
    await page.mouse.up();
    await still(page);
    const here = await view(page);
    await page.reload();
    await drawn(page);
    const again = await view(page);
    expect(Math.hypot(again.x - here.x, again.y - here.y) * here.k).toBeLessThan(1);
    expect(again.k / here.k).toBeCloseTo(1, 3);
  });

  test("a double click on a name or a page is one step for Back, and the map ends where one would have taken it", async ({ page }) => {
    await open(page);
    for (const of of ["area", "place", "page"] as const) {
      const at = async () => {
        await page.evaluate((zoom) => { const m = window.__pageMap!, v = m.whole(); m.look({ ...v, k: v.k * zoom }); }, of === "area" ? 1 : 1.6);
        const key = await page.evaluate((of) => window.__pageMap!.names().find((n) => of in n.of && n.number === undefined)?.key, of);
        return of === "page" ? standAt(page, LONE, 1.5) : (await nameAt(page, key!))!;
      };
      const one = await at();
      await page.mouse.click(one.x, one.y);
      await still(page);
      const goal = await view(page);
      await page.goBack();
      await still(page);
      const two = await at(), steps = await countSteps(page);
      await page.mouse.click(two.x, two.y, { clickCount: 2, delay: 60 });
      await still(page);
      const now = await view(page);
      expect({ of, near: Math.hypot(now.x - goal.x, now.y - goal.y) * goal.k < 2 && Math.abs(now.k / goal.k - 1) < 0.01 }).toEqual({ of, near: true });
      expect({ of, steps: await steps() }).toEqual({ of, steps: 1 });
      await page.goBack();
      await still(page);
      await expect(card(page)).toBeHidden();
    }
  });

  test("where the card comes up under the hand, a double press does nothing on it, and a press after a moment does what it says, in the header too", async ({ browser }) => {
    for (const { touch, ...viewport } of [{ width: 1440, height: 900, touch: false }, { width: 390, height: 844, touch: true }]) {
      const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch }), page = await context.newPage();
      await open(page, link(LONE));
      await still(page);
      const close = card(page).getByRole("button", { name: "Close the card" }), middle = async (e: typeof close) => { const b = (await e.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
      const spots = { close: await middle(close), link: await middle(card(page).locator("a[data-read]")) };
      const press = (p: { x: number; y: number }, times: number) => (touch ? Promise.all(Array.from({ length: times }, () => page.touchscreen.tap(p.x, p.y))) : page.mouse.click(p.x, p.y, { clickCount: times }));
      // A lone page's dot where the card will have that button. Not each page can stand so far to the side.
      const under = (to: { x: number; y: number }) => page.evaluate(({ x, y }) => {
        const m = window.__pageMap!, f = m.frame(), r = document.getElementById("mapCanvas")!.getBoundingClientRect(), k = 8 * 390, dx = x - r.left - (f.left + f.w - f.right) / 2, dy = y - r.top - (f.top + f.h - f.bottom) / 2;
        return m.map.pages.find(({ at }) => {
          if (m.map.pages.some((q) => q.at !== at && Math.hypot(q.at[0] - at[0], q.at[1] - at[1]) * k < 60)) return false;
          m.look({ x: at[0] - dx / k, y: at[1] + dy / k, k });
          const v = m.view();
          return Math.hypot((at[0] - v.x) * k - dx, (v.y - at[1]) * k - dy) < 2;
        })?.path;
      }, to);
      for (const [on, to] of Object.entries(spots)) {
        await close.click();
        const path = await under(to);
        expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, to)).toBe("mapCanvas");
        const steps = await countSteps(page);
        await press(to, 2);
        await page.waitForTimeout(600);
        expect({ touch, on, map: page.url().includes("/wiki/map"), steps: await steps(), open: await page.evaluate(() => window.__pageMap!.state().open) }).toEqual({ touch, on, map: true, steps: 1, open: { page: path! } });
      }
      await press(spots.close, 1);
      await expect(card(page)).toBeHidden();
      // And nothing of it is left for what lies outside the map.
      await under(spots.close);
      await page.waitForTimeout(600);
      await press(spots.close, 2);
      await expect(card(page)).toBeVisible();
      await page.waitForTimeout(1_500);
      await expect(card(page)).toBeVisible();
      if (touch) await page.locator("body > header summary").filter({ visible: true }).first().click();
      await page.locator('body > header a[href^="/wiki"]').filter({ visible: true }).first().click();
      await page.waitForURL((url) => url.pathname === "/wiki");
      await context.close();
    }
  });

  test("a sideways swipe leaves the whole map whole and a flight on its way, and + + + with an arrow at once gives all four", async ({ page }) => {
    await open(page);
    const whole = await view(page);
    await page.mouse.move(900, 300);
    await page.mouse.wheel(120, 0);
    await page.waitForTimeout(600);
    expect(await hash(page)).toBe("");
    await page.locator(`#mapNew [data-page="${LONE}"]`).first().click();
    await page.mouse.move(700, 80);
    await page.mouse.wheel(120, 0);
    await still(page);
    expect(await zoomOf(page)).toBeCloseTo(3, 1);

    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Whole map" }).click();
    await still(page);
    await page.locator("#mapCanvas").focus();
    for (const key of ["+", "+", "+", "ArrowRight"]) await page.keyboard.press(key);
    await still(page);
    const now = await view(page);
    expect(now.k / whole.k).toBeCloseTo(1.4 ** 3, 2);
    const plain = await page.evaluate(() => { const m = window.__pageMap!, w = m.whole(), f = m.frame(), r = m.room(); return { same: (f.left - f.right) === (r.left - r.right), x: w.x }; });
    expect(plain.same).toBe(true);
    expect((now.x - plain.x) * now.k).toBeCloseTo(90, 0);
  });

  test("typing waits before the map goes to the hits, and what one does first wins", async ({ page }) => {
    await open(page);
    await page.locator("#mapFind").fill("lantern");
    const at = await spotAt(page, map.places[0]!.at as [number, number]);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 40, at.y, { steps: 3 });
    const held = await view(page);
    await page.waitForTimeout(800);
    expect(await view(page)).toEqual(held);
    await page.mouse.move(at.x + 80, at.y, { steps: 3 });
    expect((held.x - (await view(page)).x) * held.k).toBeCloseTo(40, 0);
    await page.waitForTimeout(100);
    await page.mouse.up();
  });

  test("a card opened from the map while the search waits stays in the free part", async ({ page }) => {
    await open(page);
    await standAt(page, LONE);
    await page.locator("#mapFind").fill("lantern");
    const to = await dot(page, LONE);
    await page.mouse.click(to.x, to.y);
    await page.waitForTimeout(1200);
    await expect(cardName(page)).toHaveText("The lone buoy");
    const p = await dot(page, LONE), box = (await card(page).boundingBox())!;
    expect(p.x).toBeLessThan(box.x);
    expect(p.x).toBeGreaterThan(320);
  });

  test("a very long pasted search is cut to what is looked for, in the box and in the address, and one can write in the middle of it", async ({ page }) => {
    await open(page);
    const box = page.locator("#mapFind"), long = `Counting ${Array.from({ length: 3_000 }, (_, i) => `lantern${i}`).join(" ")}`;
    // As one pastes it, and as an input method may set it, past the box's own limit.
    for (const how of ["typed", "set"]) {
      if (how === "typed") await box.evaluate((e: HTMLInputElement, text) => { e.focus(); document.execCommand("insertText", false, text); }, long);
      else await box.evaluate((e: HTMLInputElement, text) => { e.value = text; e.dispatchEvent(new Event("input", { bubbles: true })); }, long);
      await still(page);
      const value = await box.inputValue();
      expect([how, value.length <= 200, long.startsWith(value), new URLSearchParams(await hash(page)).get("find")]).toEqual([how, true, true, value]);
      await box.evaluate((e: HTMLInputElement) => e.setSelectionRange(3, 3));
      await page.keyboard.type("x");
      expect(await box.evaluate((e: HTMLInputElement) => e.selectionStart)).toBeLessThan(10);
      await box.fill("");
    }
  });

  test("the canvas, the panels and the card can be seen, and nothing scrolls the page", async ({ page }) => {
    await open(page, link(LONE));
    const seen = await page.evaluate(() => ["mapCanvas", "mapSide", "mapCard", "mapFind"].map((id) => {
      let e: Element | null = document.getElementById(id)!, all = 1;
      const r = e.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)!, over = id === "mapCanvas" || e.contains(hit);
      for (; e; e = e.parentElement) all *= Number(getComputedStyle(e).opacity) * (getComputedStyle(e).visibility === "visible" ? 1 : 0);
      return [id, all, over && r.width > 40 && r.height > 20];
    }));
    expect(seen).toEqual(["mapCanvas", "mapSide", "mapCard", "mapFind"].map((id) => [id, 1, true]));
    expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe("hidden");
    expect(await page.title()).toBe("Map — harbour — Muninn");
  });

  test("the sign beside a page goes when the button goes down", async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { said: string[] }, fill = CanvasRenderingContext2D.prototype.fillText;
      w.said = [];
      CanvasRenderingContext2D.prototype.fillText = function (...a: Parameters<typeof fill>) { w.said.push(a[0]); return fill.apply(this, a); };
    });
    await open(page);
    // Far out no page has its title but the one under the mouse.
    const at = await dot(page, LONE), said = () => page.evaluate(() => (window as unknown as { said: string[] }).said.includes("The lone buoy")), forget = () => page.evaluate(() => void ((window as unknown as { said: string[] }).said.length = 0));
    await page.mouse.move(at.x, at.y);
    await expect.poll(said).toBe(true);
    await page.mouse.down();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await forget();
    await page.mouse.move(at.x + 100, at.y, { steps: 5 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect(await said()).toBe(false);
    await page.mouse.up();
  });

  test("the sign beside a page is under the page where a panel, the list of numbers or the line that says where one is lies over it, and is left out where there is no room", async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { sign: number[] | null }, P = CanvasRenderingContext2D.prototype, box = P.roundRect, clear = P.fillRect;
      P.roundRect = function (...a: Parameters<typeof box>) { w.sign = a.slice(0, 4) as number[]; return box.apply(this, a); };
      P.fillRect = function (...a: Parameters<typeof clear>) { w.sign = null; return clear.apply(this, a); };
    });
    await letters(page, WIDER);
    // Just under the panel, and in the strip between the search box and the side of a narrow window.
    const under = [0.4, 0, 1, 4], strip = [1, 4, 0.4, 0];
    for (const [wiki, width, id, zoom, at, seen] of [["valley", 820, "mapNumbers", 1.2, under, true], ["valley", 820, "mapWhere", 3, under, true], ["harbour", 390, "mapSide", 1.5, under, true], ["harbour", 390, "mapSide", 1.5, strip, false]] as const) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("about:blank");
      await openMap(page, MAP.replace("harbour", wiki));
      await still(page);
      // A page with no title and no name over it, and the map so that it is there.
      const spot = await page.evaluate(({ id, zoom, at: [fx, dx, fy, dy] }) => {
        const m = window.__pageMap!, panel = document.getElementById(id)!, o = document.getElementById("mapCanvas")!.getBoundingClientRect();
        for (const q of m.map.pages) {
          m.look({ x: q.at[0], y: q.at[1], k: zoom * 390 });
          for (let i = 0; i < 3; i++) {
            const f = m.frame(), v = m.view(), b = panel.getBoundingClientRect(), x = b.left + b.width * fx! + dx!, y = b.top + b.height * fy! + dy!;
            const is = [o.left + (f.left + f.w - f.right) / 2 + (q.at[0] - v.x) * v.k, o.top + (f.top + f.h - f.bottom) / 2 - (q.at[1] - v.y) * v.k] as const;
            if (b.width > 60 && Math.hypot(is[0] - x, is[1] - y) < 0.5 && !m.names().some((n) => ("page" in n.of && n.of.page === q) || (n.box[0] - 8 < x - o.left && n.box[2] + 8 > x - o.left && n.box[1] - 8 < y - o.top && n.box[3] + 8 > y - o.top))) return { x, y };
            m.look({ ...v, x: v.x + (is[0] - x) / v.k, y: v.y - (is[1] - y) / v.k });
          }
        }
        return null;
      }, { id, zoom, at });
      expect([id, spot]).not.toEqual([id, null]);
      await page.mouse.move(spot!.x, spot!.y);
      await expect.poll(() => page.locator("#mapCanvas").evaluate((c) => c.classList.contains("pm-over"))).toBe(true);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      // Also when the line comes with the same picture as the sign: from further out it is not there.
      const signs = await page.evaluate(() => {
        const w = window as unknown as { sign: number[] | null }, m = window.__pageMap!, v = m.view(), first = w.sign;
        m.look({ ...v, k: v.k / 1.4 });
        m.look(v);
        return [first, w.sign];
      }), top = (await page.locator("#mapCanvas").boundingBox())!.y, over = (await page.locator(`#${id}`).boundingBox())!;
      for (const sign of signs) expect([id, width, sign !== null, sign !== null && sign[1]! + top >= over.y + over.height]).toEqual([id, width, seen, seen]);
    }
  });

  test("the sign beside a page and the hand say what a press there opens", async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { said: string[] }, fill = CanvasRenderingContext2D.prototype.fillText;
      w.said = [];
      CanvasRenderingContext2D.prototype.fillText = function (...a: Parameters<typeof fill>) { w.said.push(a[0]); return fill.apply(this, a); };
    });
    await open(page);
    let opened = 0;
    for (const [rel, zoom] of [[LONE, 1.3], [LONE, 3], [HUB, 2.2]] as const) for (const dx of [0, 7.5, 12, 16]) {
      const at = await standAt(page, rel, zoom);
      await page.mouse.move(at.x + dx + 60, at.y + 40);
      await page.mouse.move(at.x + dx, at.y);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const hand = await page.locator("#mapCanvas").evaluate((c) => c.classList.contains("pm-over"));
      const steps = await countSteps(page);
      await page.mouse.down();
      await page.mouse.up();
      const does = (await steps()) > 0;
      expect({ rel, zoom, dx, hand }).toEqual({ rel, zoom, dx, hand: does });
      if (!does) continue;
      opened++;
      await page.goBack();
      await expect(card(page)).toBeHidden();
    }
    expect(opened).toBeGreaterThan(4);
  });

  test("a drag ends when the browser takes the pointer, and when the button is up without a word", async ({ page }) => {
    await open(page);
    await page.mouse.move(800, 400);
    for (const how of ["lost", "up"] as const) {
      await page.mouse.down();
      await page.mouse.move(830, 400, { steps: 2 });
      await page.evaluate((how) => {
        const c = document.getElementById("mapCanvas")!;
        if (how === "lost") c.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1, pointerType: "mouse" }));
        else c.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", buttons: 0, clientX: 830, clientY: 400 }));
      }, how);
      const was = await view(page);
      await page.mouse.move(700, 300, { steps: 3 });
      expect({ how, x: (await view(page)).x }).toEqual({ how, x: was.x });
      await expect(page.locator("#mapCanvas")).not.toHaveClass(/pm-drag/);
      await page.mouse.up();
      await page.mouse.move(800, 400);
    }
  });

  test("a new pixel ratio and a new size draw the map again", async ({ page }) => {
    // An emulated ratio changes the number and tells nobody, so the page is told here.
    await page.addInitScript(() => {
      const w = window as unknown as { told: MediaQueryList[] }, real = window.matchMedia.bind(window);
      w.told = [];
      window.matchMedia = (q) => { const m = real(q); if (q.includes("resolution")) w.told.push(m); return m; };
    });
    await open(page);
    const size = () => page.evaluate(() => { const c = document.getElementById("mapCanvas") as HTMLCanvasElement; return [c.width / c.clientWidth, c.height / c.clientHeight].map((n) => Math.round(n * 100) / 100); });
    expect(await size()).toEqual([1, 1]);
    const cdp = await page.context().newCDPSession(page);
    for (const deviceScaleFactor of [2, 1.5]) {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor, mobile: false });
      await page.evaluate(() => (window as unknown as { told: MediaQueryList[] }).told.at(-1)!.dispatchEvent(new Event("change")));
      await expect.poll(size).toEqual([deviceScaleFactor, deviceScaleFactor]);
    }
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    const wide = await zoomOf(page);
    await page.setViewportSize({ width: 900, height: 700 });
    await expect.poll(() => page.evaluate(() => (document.getElementById("mapCanvas") as HTMLCanvasElement).clientWidth)).toBe(900);
    await expect.poll(size).toEqual([1, 1]);
    await expect.poll(() => zoomOf(page)).toBeLessThan(wide * 0.8);
    // And with the ratio as it was, so nothing but the new size can say it.
    await page.setViewportSize({ width: 1200, height: 800 });
    await expect.poll(size).toEqual([1, 1]);
    // The whole map is still the whole map.
    expect(await hash(page)).toBe("");
  });
});

test.describe("the card", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  const late = async (page: Page, ms: number) => page.route("**/api/wiki/page-map/card?*", async (r) => {
    await new Promise((done) => setTimeout(done, ms));
    await r.continue().catch(() => {});
  });

  for (const ms of [400, 700]) test(`is there at once, and an answer ${ms} ms late moves nothing one can press`, async ({ page }) => {
    await late(page, ms);
    await open(page);
    await page.locator(`#mapNew [data-page="${LONE}"]`).first().click();
    await expect(cardName(page)).toHaveText("The lone buoy", { timeout: 300 });
    const places = () => card(page).evaluate((c) => [".pm-go", ".pm-close", "h2"].map((q) => { const r = c.querySelector(q)!.getBoundingClientRect(); return [r.left, r.top]; }));
    const was = await places();
    expect(await card(page).locator("[data-late]").innerText()).toBe("");
    const nearest = card(page).locator(".pm-list [data-page]").nth(2);
    await nearest.focus();
    const key = await focused(page);
    await expect(card(page).locator("[data-late]")).toContainText("The lone buoy is a page about the harbour.");
    expect(await places()).toEqual(was);
    expect(await focused(page)).toBe(key);
  });

  test("an answer for a page one has left is not shown on the next, and a refused one is asked for again", async ({ page }) => {
    let asked = 0;
    await page.route("**/api/wiki/page-map/card?*", async (r) => {
      const lone = r.request().url().includes(encodeURIComponent(LONE));
      if (lone && asked++ === 0) return r.fulfill({ status: 500, body: "" });
      // The one that is left answers first, while the next still waits for its own.
      await new Promise((done) => setTimeout(done, lone ? 400 : 1800));
      await r.continue().catch(() => {});
    });
    await open(page, link(LONE));
    await expect(card(page).locator("[data-late]")).toHaveText("The first lines could not be read. Try again");
    await card(page).locator(".pm-list [data-page]").first().click();
    await page.goBack();
    await expect(cardName(page)).toHaveText("The lone buoy");
    await card(page).locator(".pm-list [data-page]").first().click();
    const other = await cardName(page).innerText();
    await page.waitForTimeout(700);
    expect(await card(page).locator("[data-late]").innerText()).toBe("");
    await expect(card(page).locator("[data-late]")).toContainText(other);
    expect(asked).toBe(2);
  });

  test("stands as far down as it was when it is whole again: Back, Back from the reader and a reload; a hand on it wins, and opened anew it starts at its top", async ({ page }) => {
    let held: Promise<void> | null = null, go = () => {}, pictured = true;
    const LONG = "It lies far out and rings when the sea is high. ".repeat(6).trim();
    const hold = () => void (held = new Promise((r) => (go = r)));
    await page.route("**/api/wiki/page-map/card?*", async (r) => {
      await held;
      const res = await r.fetch().catch(() => null);
      if (res) await r.fulfill({ response: res, json: { ...(await res.json()), first: LONG, ...(pictured ? { picture: { src: "youtube", id: "made-up", second: 3 } } : {}) } }).catch(() => {});
    });
    await page.route("**/api/frames/**", async (r) => {
      await held;
      await new Promise((done) => setTimeout(done, 200));
      await r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"/>' }).catch(() => {});
    });
    const scroll = card(page).locator(".pm-scroll"), top = () => scroll.evaluate((e) => e.scrollTop), down = (to: number) => scroll.evaluate((e, to) => (e.scrollTop = to), to);
    const whole = async () => {
      await expect(card(page).locator("[data-late]")).toContainText(LONG);
      if (pictured) await expect.poll(() => card(page).locator("img").evaluateAll((all) => all.length === 1 && (all[0] as HTMLImageElement).naturalWidth > 0)).toBe(true);
    };
    for (const [width, height] of [[390, 844], [844, 390], [1440, 620]] as const) {
      pictured = width !== 844;
      await page.setViewportSize({ width, height });
      await page.goto("about:blank");
      await open(page, link(LONE));
      await whole();
      await down(9999);
      const was = await top(), same = async (when: string) => {
        await whole();
        await expect.poll(async () => [width, when, Math.abs((await top()) - was) < 2]).toEqual([width, when, true]);
      };
      expect(was).toBeGreaterThan(40);
      await card(page).locator(".pm-list [data-page]").last().click();
      await expect(cardName(page)).not.toHaveText("The lone buoy");
      expect(await top()).toBe(0);
      await page.goBack();
      await same("Back");
      // A press by hand would bring the link into sight first.
      await card(page).locator(".pm-go").evaluate((a: HTMLElement) => a.click());
      await expect(page.locator(".wiki-article-head h1")).toBeVisible();
      hold();
      await page.goBack();
      await drawn(page);
      // The address is written in between, and the card is still short.
      await still(page);
      expect(await top()).toBeLessThan(was - 2);
      go();
      await same("Back from the reader");
      await still(page);
      hold();
      await page.reload();
      await drawn(page);
      go();
      await same("a reload");
      await page.locator("[data-close]").click();
      await page.evaluate((rel) => { const w = window.__pageMap!, [x, y] = w.map.byPath.get(rel)!.at; w.look({ x, y, k: 4 * 390 }); }, LONE);
      const at = await dot(page, LONE);
      await page.mouse.click(at.x, at.y);
      await expect(cardName(page)).toHaveText("The lone buoy");
      expect(await top()).toBe(0);
      if (width !== 844) continue;
      await down(9999);
      await still(page);
      hold();
      await page.reload();
      await drawn(page);
      await still(page);
      await down(5);
      go();
      await whole();
      await still(page);
      expect(await top()).toBe(5);
    }
  });

  test("whose answer fails or never comes says so, with a way on, and nothing one can press moves; closed it asks no more", async ({ page }) => {
    let asked = 0, how: "never" | "broken" | "reading" | "right" = "never";
    await page.route("**/api/wiki/page-map/card?*", (r) => {
      asked++;
      if (how === "broken") return r.fulfill({ json: null });
      if (how === "reading") return r.fulfill({ status: 503, json: { error: "The wiki is still being read.", loading: true } });
      if (how === "right") return r.continue();
    });
    await page.clock.install();
    await open(page, link(LONE));
    await still(page);
    const slot = card(page).locator("[data-late]"), again = slot.getByRole("button"), FAILED = "The first lines could not be read. Try again";
    const places = () => card(page).evaluate((c) => [...c.querySelectorAll("button:not([data-again]), a")].map((b) => b.getBoundingClientRect().top));
    const was = await places();
    await expect(slot).toBeEmpty();
    await page.clock.runFor(18_000);
    await expect(slot).toHaveText(FAILED);
    expect(await places()).toEqual(was);
    how = "broken";
    const before = asked;
    await again.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => asked).toBe(before + 1);
    await expect(slot).toHaveText(FAILED);
    expect(await focused(page)).toBe("card:again");
    how = "never";
    // Who scrolls on while it is asked again stays there when that fails too.
    await page.setViewportSize({ width: 700, height: 240 });
    await again.click();
    const text = card(page).locator(".pm-scroll"), end = await text.evaluate((e) => (e.scrollTop = 9999, e.scrollTop));
    expect((await again.boundingBox())!.y + 20).toBeLessThan((await text.boundingBox())!.y);
    await page.clock.runFor(18_000);
    await expect(slot).toHaveText(FAILED);
    expect(await text.evaluate((e) => e.scrollTop)).toBe(end);
    expect(await focused(page)).toBe("card:again");
    await page.setViewportSize({ width: 1440, height: 900 });
    await again.click();
    await expect(slot).toHaveText("The first lines could not be read. Trying again…");
    await again.click({ force: true });
    expect(await places()).toEqual(was);
    expect(asked).toBe(before + 3);
    await page.clock.runFor(18_000);
    await expect(slot).toHaveText(FAILED);
    how = "right";
    await again.click();
    await expect(slot).toHaveText("The lone buoy is a page about the harbour.");
    expect(await focused(page)).toMatch(/^card/);

    how = "reading";
    await card(page).locator(".pm-list [data-page]").first().click();
    const first = asked;
    await page.clock.runFor(5_000);
    await expect.poll(() => asked).toBeGreaterThan(first);
    await page.locator("[data-close]").click();
    await still(page);
    const closed = asked;
    await page.clock.runFor(10_000);
    await page.evaluate(() => fetch("/api/live"));
    expect(asked).toBe(closed);
  });

  test("that loses its question says so a moment later, also after a press that did not lead away, and «Try again» works at once after the browser kept the page", async ({ page }) => {
    let ask: Route | null = null, asked = 0;
    await page.route("**/api/wiki/page-map/card?*", (r) => void (ask = r, asked++));
    await page.clock.install();
    await open(page);
    // A link that leads nowhere, as when one stops a slow page.
    await page.route("**/*", (r) => (r.request().isNavigationRequest() ? r.fulfill({ status: 204 }) : r.fallback()));
    await page.clock.pauseAt(Date.now() + 60_000);
    const slot = card(page).locator("[data-late]"), again = slot.getByRole("button"), FAILED = "The first lines could not be read. Try again";
    const lose = async () => {
      await ask!.abort();
      ask = null;
      await page.evaluate(() => fetch("/api/live"));
      // Safari loses it when one goes to another page, and who has left by now never sees the sentence.
      await page.clock.runFor(500);
      expect(await slot.innerText()).not.toContain("Try again");
      await page.clock.runFor(1_500);
      await expect(slot).toHaveText(FAILED);
    };
    for (const [rel, link, modifiers] of [[LONE, 'body > header a[href^="/wiki"]', []], [HUB, ".pm-go", []], [TWINS[0], ".pm-go", ["Alt"]]] as const) {
      await page.evaluate((rel) => { location.hash = `#page=${encodeURIComponent(rel)}`; }, rel);
      await expect.poll(() => ask !== null).toBe(true);
      const went = link === ".pm-go" && modifiers.length ? null : page.waitForRequest((r) => r.isNavigationRequest());
      await page.locator(link).filter({ visible: true }).first().click({ modifiers: [...modifiers], noWaitAfter: true });
      await went;
      await lose();
    }
    const before = asked;
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await again.click();
    await expect(slot).toHaveText("The first lines could not be read. Trying again…");
    expect(asked).toBe(before + 1);
    await lose();
  });

  test("no name is under it, also with the fold of every page open, and × stays in sight when it is scrolled", async ({ page }) => {
    await open(page, "#area=a0");
    await still(page);
    await card(page).locator("summary").click();
    await expect(card(page).locator(".pm-all li").first()).toBeVisible();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const under = await page.evaluate(() => { const o = document.getElementById("mapCanvas")!.getBoundingClientRect(), b = document.getElementById("mapCard")!.getBoundingClientRect(); return window.__pageMap!.names().filter((n) => n.box[2] + o.left > b.left && n.box[0] + o.left < b.right && n.box[3] + o.top > b.top && n.box[1] + o.top < b.bottom).map((n) => n.key); });
    expect(under).toEqual([]);
    const scroll = card(page).locator(".pm-scroll");
    await scroll.evaluate((e) => (e.scrollTop = e.scrollHeight));
    expect(await scroll.evaluate((e) => e.scrollTop)).toBeGreaterThan(100);
    expect(await card(page).locator(".pm-close").evaluate((b) => { const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })).toBe(true);
    // A reload has it open, and as far down.
    const was = await scroll.evaluate((e) => e.scrollTop);
    await still(page);
    await page.reload();
    await drawn(page);
    await expect(card(page).locator("details")).toHaveAttribute("open", "");
    expect(await scroll.evaluate((e) => e.scrollTop)).toBeCloseTo(was, -1);
  });

  test("a card on the untouched whole map is there after a reload, with the map as it was", async ({ page }) => {
    await open(page);
    const at = await dot(page, LONE), was = await view(page);
    await page.mouse.click(at.x, at.y);
    await expect(card(page)).toBeVisible();
    await still(page);
    expect(await view(page)).toEqual(was);
    await page.reload();
    await drawn(page);
    await still(page);
    expect(await view(page)).toEqual(was);
    await expect(card(page)).toBeVisible();
  });

  test("a page and an area that are gone are said once, and taken out of the address", async ({ page }) => {
    for (const [hash_, said] of [["#page=gone.md", "The page in this link is no longer on the map."], ["#area=gone", "The area in this link is no longer on the map."]] as const) {
      await page.goto("about:blank");
      await open(page, hash_);
      await expect(page.locator("#mapLost")).toHaveText(said);
      expect(await hash(page)).toBe("");
      await page.reload();
      await drawn(page);
      await expect(page.locator("#mapLost")).toHaveText("");
    }
  });
});

test.describe("the search", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Back has the card that was open when it began, and the first letters are the only step", async ({ page }) => {
    await open(page, link(LONE));
    await still(page);
    const steps = await page.evaluate(() => history.length);
    await page.locator("#mapFind").click();
    await page.keyboard.type("lantern", { delay: 40 });
    await still(page);
    await expect(card(page)).toBeHidden();
    expect(await page.evaluate(() => history.length)).toBe(steps + 1);
    await page.goBack();
    await expect(cardName(page)).toHaveText("The lone buoy");
    await expect(page.locator("#mapFind")).toHaveValue("");
    await page.goForward();
    await expect(page.locator("#mapFind")).toHaveValue("lantern");
  });

  test("an area comes first and opens, and none found leads to the search inside the pages", async ({ page }) => {
    await open(page);
    const { name, id } = map.areas[4]!;
    await page.locator("#mapFind").fill(name);
    const first = page.locator("#mapHits button").first();
    await expect(first).toHaveAttribute("data-area", id);
    await expect(first).toContainText(/An area with \d+ pages/);
    // Safari's Enter for a letter that is being composed.
    await page.locator("#mapFind").dispatchEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
    await still(page);
    await expect(card(page)).toBeHidden();
    await page.keyboard.press("Enter");
    await expect(cardName(page)).toHaveText(name);

    await page.locator("#mapFind").fill("zzzz");
    await expect(page.locator("#mapHitsSaid")).toHaveText("No area has these words in its name, and no page in its title, other names or tags.");
    await expect(page.locator("#mapNew, #mapAreas, #mapHits").filter({ visible: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Search inside the pages" }).click();
    await expect(page.locator("#wikiFindInput")).toHaveValue("zzzz");
    await expect(page.locator("#wikiFindInput")).toBeFocused();
    await page.keyboard.press("Escape");
    // The line for screen readers was there from the start.
    await page.locator("#mapFind").fill("");
    await expect(page.locator("#mapHitsSaid")).toHaveText("");
    await expect(page.locator("#mapHitsSaid[role=status]")).toHaveCount(1);
  });

  test("the answer says what was looked at, has the way on over the hits, and the area it names has its name on the map", async ({ page }) => {
    const { name, id } = map.areas[6]!, box = async (of: string) => (await page.locator(of).first().boundingBox())!;
    for (const [width, height] of [[1440, 900], [390, 844], [844, 390]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto("about:blank");
      await open(page);
      await page.locator("#mapFind").fill("maps");
      const said = page.locator("#mapHitsSaid"), inside = page.getByRole("button", { name: "Search inside the pages" });
      await expect(said).toHaveText(new RegExp(`^\\d+ pages found by title, other name or tag, all in ${name}$`));
      const [line, button, hit] = [await box("#mapHitsSaid"), await box("#mapInside"), await box("#mapHits button")], list = await box("#mapHits"), middle = button.y + button.height / 2;
      // On a low window its room for a finger reaches over the line and the first hit, its words do not.
      expect({ width, under: middle > line.y + line.height, over: middle < hit.y, whole: hit.y + hit.height <= list.y + list.height + 1 }).toEqual({ width, under: true, over: true, whole: true });
      // Two lines at most, with the room around them, and a wide font's.
      if (width === 390) expect(line.height).toBeLessThan(62);
      await expect.poll(() => page.evaluate((key) => window.__pageMap!.view().k > 390 && window.__pageMap!.names().some((n) => n.key === key), `area:${id}`)).toBe(true);
      await page.locator("#mapHits [data-page]").first().click();
      await expect(card(page)).toBeVisible();
      await expect(inside).toBeVisible({ visible: width > 700 && height > 480 });
      await page.goBack();
      await inside.click();
      await expect(page.locator("#wikiFindInput")).toHaveValue("maps");
      await expect(page.locator("#wikiFindInput")).toBeFocused();
    }
  });

  test("the whole map with a card or hits is in the part that is free", async ({ page }) => {
    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto("about:blank");
      await open(page, "#at=0%2C0%2C4&find=lantern");
      await page.getByRole("button", { name: "Whole map" }).click();
      await still(page);
      // Turned, and after a reload there, it is the whole map in what is free now.
      const inside = () => page.evaluate(() => {
        const m = window.__pageMap!, [l, b, r, t] = m.map.reach, f = m.frame(), room = m.room(), v = m.view(), x = (s: number) => (f.left + f.w - f.right) / 2 + (s - v.x) * v.k, y = (s: number) => (f.top + f.h - f.bottom) / 2 - (s - v.y) * v.k;
        return [x(l) >= room.left - 1, x(r) <= room.w - room.right + 1, y(t) >= room.top - 1, y(b) <= room.h - room.bottom + 1];
      });
      await page.setViewportSize({ width: height, height: width });
      await still(page);
      expect([width, "turned", ...(await inside())]).toEqual([width, "turned", true, true, true, true]);
      await page.reload();
      await drawn(page);
      expect([width, "loaded again", ...(await inside())]).toEqual([width, "loaded again", true, true, true, true]);
      await page.setViewportSize({ width, height });
      await still(page);
      const reach = await page.evaluate(() => { const [l, b, r, t] = window.__pageMap!.map.reach; return [[l, t], [r, b]] as [number, number][]; });
      const [a, b] = [await spotAt(page, reach[0]!), await spotAt(page, reach[1]!)], side = (await page.locator("#mapSide").boundingBox())!, zoom = (await page.locator(".pm-zoom").boundingBox())!;
      expect({ width, clear: width > 700 ? a.x >= side.x + side.width : a.y >= side.y + side.height, over: b.y <= zoom.y + (width > 700 ? zoom.height : 0) }).toEqual({ width, clear: true, over: true });
    }
  });
});

test("the focus is never lost: the lists, Escape, × and Back, wide and on a phone", async ({ page }) => {
  const row = `new:${LONE}`;
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("about:blank");
    await open(page);
    const lists = page.locator("#mapLists");
    if (width < 700) {
      await lists.focus();
      await page.keyboard.press("Enter");
    }
    await page.locator(`#mapNew [data-page="${LONE}"]`).focus();
    await page.keyboard.press("Enter");
    expect(await focused(page)).toBe("card");
    await page.goBack();
    expect([width, await focused(page)]).toEqual([width, row]);
    await page.goForward();
    // Where it was while that is there; on a phone the lists have closed again.
    await expect.poll(() => focused(page)).toBe(width < 700 ? "card" : row);
    await card(page).locator(".pm-close").focus();
    await page.keyboard.press("Enter");
    // On a phone the lists have closed, and their button stands in.
    expect([width, await focused(page)]).toEqual([width, width < 700 ? "lists" : row]);
    await page.locator("#mapFind").focus();
    await page.keyboard.type("lantern");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    expect([width, await focused(page)]).toEqual([width, "box"]);
    await page.keyboard.press("Escape");
    expect([width, await focused(page)]).toEqual([width, "box"]);
  }
});

test("a press has the focus also where a clicked button gets none, and text in the card counts as the card", async ({ page }) => {
  // As Safari does: what is around the button and can have the focus gets it, else nothing.
  await page.addInitScript(() => addEventListener("mousedown", (e) => {
    const b = (e.target as Element).closest("#map :is(button, a, summary)");
    if (!b) return;
    e.preventDefault();
    const around = b.parentElement!.closest<HTMLElement>("[tabindex]");
    if (around) around.focus({ preventScroll: true });
    else (document.activeElement as HTMLElement).blur();
  }, true));
  const row = `new:${LONE}`, press = (key: string) => page.locator(`[data-key="${key}"]`).click(), has = async (what: string, key: string) => expect({ what, has: await focused(page) }).toEqual({ what, has: key });
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await press(row);
  await has("a row", "card");
  await press("card:close");
  await has("× after a row", row);
  await press(row);
  await card(page).locator(".pm-list [data-page]").first().click();
  await press("card:close");
  await has("× after a neighbour in the card", row);
  await press("tab:areas");
  await has("a tab", "tab:areas");
  await press("areas:a3");
  await press("card:fold");
  await has("the fold", "card:fold");
  await press("areas:a3");
  await has("an area's row again", "areas:a3");
  await press("zoom:in");
  await has("a zoom button", "zoom:in");
  await press("tab:new");
  await press(row);
  await card(page).locator(".pm-small").first().click({ position: { x: 4, y: 4 } });
  await page.setViewportSize({ width: 1300, height: 900 });
  await still(page);
  expect(await focused(page)).toMatch(/^card/);
  await page.keyboard.press("Escape");
  await has("Escape after a press on the card's text", row);

  await page.setViewportSize({ width: 390, height: 844 });
  await press("lists");
  await has("Lists", "lists");
  await press(row);
  await has("a row on a phone", "card");
  await press("card:close");
  await has("× on a phone", "lists");
});

test("the focus never comes to something that lies under a panel, and comes to it again when the panel has gone", async ({ page }) => {
  test.setTimeout(90_000);
  /** Each stop of Tab in the map's page, forwards and back, and those of them one cannot see. The map itself is seen when a strip of it is. */
  const stops = async () => {
    const all = new Set<string>(), under = new Set<string>();
    await page.locator("#mapCanvas").focus();
    for (const key of ["Tab", "Shift+Tab"]) for (let i = 0; i < 300; i++) {
      await page.keyboard.press(key);
      const at = await page.evaluate(() => {
        const e = document.activeElement as HTMLElement, w = window as unknown as { last?: HTMLElement }, r = e.getBoundingClientRect();
        if (!document.getElementById("map")!.contains(e)) return void w.last?.focus();
        w.last = e;
        const free = [1, 3, 5, 7, 9].flatMap((x) => [1, 3, 5, 7, 9].map((y) => (e.id === "mapCanvas" ? [x / 10, y / 10] : [0.5, 0.5]))).filter(([x, y]) => e.contains(document.elementFromPoint(r.left + r.width * x!, r.top + r.height * y!)));
        return { key: e.dataset.key!, seen: free.length > 4 };
      });
      if (!at) break;
      all.add(at.key);
      if (!at.seen) under.add(at.key);
    }
    return { all, under: [...under] };
  };
  for (const [width, height] of [[390, 844], [844, 390], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("about:blank");
    await open(page);
    const folded = width < 1000, always = ["map", "box", "zoom:in", "zoom:whole", ...(folded ? ["lists"] : [])];
    // Open lists leave most of the map free on a phone on its side and little of it on an upright one, and a card there leaves the search and «Lists» free.
    const beside = width === 844 ? ["map"] : [], under = width === 844 ? [] : ["map"], over = width === 844 ? [] : always.filter((k) => !k.startsWith("zoom") && k !== "map");
    const look = async (what: string, there: string[], gone: string[] = []) => {
      const { all, under } = await stops();
      expect({ width, what, under, missing: there.filter((k) => !all.has(k)), gone: gone.filter((k) => all.has(k)) }).toEqual({ width, what, under: [], missing: [], gone: [] });
    };
    await look("nothing open", always);
    if (folded) {
      await page.locator("#mapLists").click();
      await look("the new pages", ["lists", "box", `new:${LONE}`, ...beside], ["zoom:in", ...under]);
      await page.locator('[data-tab="areas"]').click();
      await look("the areas", ["lists", "box", "areas:a3", ...beside], ["zoom:in", ...under]);
      await page.locator("#mapLists").click();
    }
    await page.locator("#mapFind").fill("lantern");
    await look("a search", always);
    await page.locator("#mapFind").press("Enter");
    await look("a page's card", ["map", "card:close", "card:go", ...over], width === 844 ? ["box", "lists", "zoom:in"] : folded ? ["zoom:in"] : []);
    await page.keyboard.press("Escape");
    await page.locator("#mapFind").fill("");
    await look("the card closed", always);
    await page.goto("about:blank");
    await open(page, "#area=a3");
    await look("an area's card", ["map", "card:close", "card:fold", ...over], width === 844 ? ["box", "lists", "zoom:in"] : folded ? ["zoom:in"] : []);
    if (!folded) continue;
    // Forward to an open panel takes the focus from what it lies over.
    await page.goto("about:blank");
    await open(page);
    const [hides, shows] = width === 390 ? ["map", "lists"] : ["box", "card"];
    if (width === 390) await page.locator("#mapLists").click();
    else {
      await page.locator("#mapFind").fill("lantern");
      await page.locator("#mapFind").press("Enter");
    }
    await page.goBack();
    await page.locator(`[data-key="${hides}"]`).focus();
    await page.goForward();
    await expect.poll(() => focused(page)).toBe(shows);
  }
});

/** What has the focus is marked as such. The browser's own mark counts as neither. */
const marked = (page: Page) => page.evaluate(() => { const s = getComputedStyle(document.activeElement!); return s.outlineStyle !== "none" && (s.outlineStyle === "solid" && parseFloat(s.outlineWidth) >= 2 ? true : "the browser's own"); });

test("the focus is marked after a key and not after a press", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const row = page.locator(`[data-key="new:${LONE}"]`), sees = async (what: string, key: string, mark: boolean) => expect({ what, key: await focused(page), mark: await marked(page) }).toEqual({ what, key, mark });
  await row.focus();
  await page.keyboard.press("Enter");
  await sees("Enter on a row", "card", true);
  await page.locator("[data-close]").click();
  await sees("a press on ×", `new:${LONE}`, false);
  await row.click();
  await sees("a press on a row", "card", false);
  // Copying the text is no use of the keys.
  await page.keyboard.press("ControlOrMeta+c");
  await sees("a key held with a letter", "card", false);
  await page.keyboard.press("Escape");
  await sees("Escape", `new:${LONE}`, true);
  await page.mouse.click(1400, 90);
  await sees("a press on the map", "map", false);
  await page.keyboard.press("ArrowLeft");
  await sees("an arrow key", "map", true);
  await page.locator("#mapFind").click();
  await sees("a press in the search", "box", false);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await sees("Tab back to the search", "box", true);
  // In Safari this is the way to the buttons. Where the focus goes then differs from system to system.
  await page.locator("#mapFind").click();
  await page.keyboard.press("Alt+Tab");
  expect(await marked(page)).toBe(true);

  // The page is new after Back from the reader, and what was used is remembered.
  const read = page.locator(`[data-key="read:${LONE}"]`);
  for (const by of ["the keys", "the mouse"] as const) {
    if (by === "the keys") {
      await read.focus();
      await page.keyboard.press("Enter");
    } else await read.click();
    await expect(page.locator(".wiki-article-head h1")).toBeVisible();
    await page.goBack();
    await drawn(page);
    await sees(`Back from the reader by ${by}`, `read:${LONE}`, by === "the keys");
  }
});

test("after a press on plain text Escape closes what is open, and the focus is on what opened it", async ({ page }) => {
  const row = `new:${LONE}`, press = (on: string, at = { x: 4, y: 4 }) => page.locator(on).first().click({ position: at }), sees = async (what: string, key: string, shut: string) => {
    await expect(page.locator(shut), what).toBeHidden();
    expect({ what, key: await focused(page) }).toEqual({ what, key });
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  for (const on of ["#mapLead", ".pm-key", "body > header"]) {
    await press(`[data-key="${row}"]`);
    await press(on);
    expect([on, await focused(page)]).toEqual([on, "BODY"]);
    await page.keyboard.press("Escape");
    await sees(on, row, "#mapCard");
  }
  // What has the focus in the header has its own keys, and an open menu there takes the first Escape.
  await press(`[data-key="${row}"]`);
  const menu = page.locator("body > header details:visible > summary").first();
  await menu.focus();
  await page.keyboard.press("Escape");
  await expect(card(page)).toBeVisible();
  await menu.click();
  await expect(page.locator("body > header details[open]")).toHaveCount(1);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press("Escape");
  await expect(page.locator("body > header details[open]")).toHaveCount(0);
  await expect(card(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await sees("after the menu", row, "#mapCard");
  await press(`[data-key="${row}"]`);
  await page.locator("#themeToggle").click();
  await expect(page.locator("#themeMenu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#themeMenu")).toBeHidden();
  await expect(card(page)).toBeVisible();

  // With the focus in the search the card goes and the words stay, which the browser itself would empty, as at an Escape for a letter that is being composed.
  const box = page.locator("#mapFind");
  await box.fill("lantern");
  await box.press("Enter");
  await box.click();
  await page.keyboard.press("Escape");
  await expect(card(page)).toBeHidden();
  await expect(box).toHaveValue("lantern");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "s", selectionStart: 1, selectionEnd: 1 });
  await expect(box).toHaveValue("lanterns");
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 229 });
  await still(page);
  await expect(box).toHaveValue("lanterns");
  expect(await hash(page)).toContain("find=lanterns");

  // As a screen reader presses, a click with no pointer before it: where the main pointer is a mouse no keyboard would come up over the map.
  await page.goto("about:blank");
  await open(page);
  for (const on of [`[data-key="${row}"]`, '[data-tab="areas"]', "#mapCard .pm-close"]) await page.locator(on).evaluate((e: HTMLElement) => e.click());
  await sees("× with no pointer", "box", "#mapCard");

  // The page and its list stay where they are, and the text can be marked.
  await page.setViewportSize({ width: 390, height: 500 });
  await press("#mapLists");
  const stands = () => page.evaluate(() => [scrollX, scrollY, ...[...document.querySelectorAll("#map [data-scroll]")].map((e) => Math.round(e.scrollTop))]), key = page.locator(".pm-key");
  await page.locator("#mapSide").evaluate((e) => { e.scrollTop = e.scrollHeight; });
  const was = await stands(), text = (await key.boundingBox())!;
  expect(was[2]).toBeGreaterThan(0);
  await page.mouse.move(text.x + 24, text.y + 8);
  await page.mouse.down();
  await page.mouse.move(text.x + 90, text.y + 8, { steps: 4 });
  await page.mouse.up();
  expect(await page.evaluate(() => String(getSelection()).length)).toBeGreaterThan(2);
  expect(await stands()).toEqual(was);
  await page.keyboard.press("Escape");
  await sees("the lists", "lists", "#mapMore");
});

test("a map that comes late after a reload takes neither the focus nor Escape from the find box that is open by then", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const row = page.locator(`[data-key="new:${LONE}"]`), find = page.locator("#wikiFindInput");
  for (const left of ["card", `new:${LONE}`]) {
    await page.goto("about:blank");
    await open(page);
    await row.click();
    if (left !== "card") await page.goBack();
    await expect.poll(() => focused(page)).toBe(left);
    await still(page);
    let come = () => {};
    const wait = new Promise<void>((done) => (come = done));
    await page.route("**/api/wiki/page-map?*", async (r) => (await wait, r.continue()));
    await page.reload();
    await page.locator("#navFind").click();
    await expect(find).toBeFocused();
    await page.keyboard.type("ab");
    come();
    await drawn(page);
    await page.keyboard.type("cd");
    await expect(find).toHaveValue("abcd");
    await expect(find).toBeFocused();
    await page.unrouteAll();
    if (left !== "card") continue;
    await page.keyboard.press("Escape");
    await expect(find).toHaveCount(0);
    await expect(card(page)).toBeVisible();
    // Nothing has the focus, and the box is still what is on top.
    await page.locator("#navFind").click();
    await expect(find).toBeFocused();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("Escape");
    await expect(card(page)).toBeVisible();
  }
});

for (const [width, height, instead] of [[390, 844, "lists"], [820, 1180, "map"]] as const) test.describe(`a finger at ${width} px`, () => {
  test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });
  test("never brings the focus to the search box by itself, which would bring up the keyboard; who taps it has it", async ({ page }) => {
    const close = card(page).locator(".pm-close"), sees = async (what: string, key: string) => expect.poll(async () => ({ what, key: await focused(page) })).toEqual({ what, key });
    const search = async () => {
      await page.goto("about:blank");
      await open(page);
      await page.locator("#mapFind").tap();
      await page.keyboard.type("lantern");
      await sees("typing", "box");
      await page.keyboard.press("Enter");
      await sees("Enter", "card");
    };
    await search();
    await close.tap();
    await sees("× after Enter", instead);
    await search();
    await page.goBack();
    await expect(card(page)).toBeHidden();
    await sees("Back", instead);
    await page.goForward();
    await expect(card(page)).toBeVisible();
    await sees("Forward", instead);
    await page.setViewportSize({ width: height, height: width });
    await close.tap();
    await expect(card(page)).toBeHidden();
    expect(await focused(page)).not.toBe("box");
    await page.setViewportSize({ width, height });
    await still(page);
    expect(await focused(page)).not.toBe("box");
    await search();
    // That Enter may be from the keyboard on the screen, so it is no use of the keys.
    expect(await marked(page)).toBe(false);
    if (width < 700) return;
    await page.goto("about:blank");
    await open(page);
    // As a screen reader presses: a click with no pointer before it.
    for (const on of [page.locator(`[data-key="new:${LONE}"]`), page.locator('[data-tab="areas"]'), close]) await on.evaluate((e: HTMLElement) => e.click());
    await sees("× after another tab", instead);
  });
});

test.describe("a tap", () => {
  test.use(PHONE);
  test("on the map leaves no frame around it, and Tab after it has a mark", async ({ page }) => {
    await open(page);
    await page.touchscreen.tap(200, 380);
    await still(page);
    expect([await focused(page), await marked(page)]).toEqual(["map", false]);
    await page.keyboard.press("Tab");
    expect(await marked(page)).toBe(true);
  });
});

test("Read in the list marks the page, and Back has the list where it was, on a phone open too", async ({ page }) => {
  for (const [width, height] of [[1100, 420], [390, 500]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("about:blank");
    await open(page);
    await page.evaluate(() => localStorage.removeItem("muninn.map.read.v1:harbour"));
    await page.reload();
    await drawn(page);
    if (width < 700) await page.getByRole("button", { name: "Lists" }).click();
    const read = page.locator("#mapNew .pm-new").last(), rel = await read.locator("[data-page]").getAttribute("data-page");
    await expect(page.locator("#mapNew .pm-read")).toHaveCount(0);
    await read.locator("a").scrollIntoViewIfNeeded();
    const was = (await read.boundingBox())!.y;
    await read.locator("a").click();
    await expect(page.locator(".wiki-article-head h1")).toBeVisible();
    await page.goBack();
    await drawn(page);
    const again = page.locator(`#mapNew [data-page="${rel}"]`);
    await expect(again.locator(".pm-read")).toHaveText("read");
    expect(Math.abs((await page.locator("#mapNew .pm-new").last().boundingBox())!.y - was)).toBeLessThan(30);
  }
});

test("what one has read says so in an open card too, at once and when the browser kept the page", async ({ page, context }) => {
  // Paths with «å» as two signs, as a Mac may have them; what is remembered has it as one.
  await page.route("**/api/wiki/page-map?*", async (r) => {
    const res = await r.fetch(), answer = await res.json() as { pages: { path: string; area: string }[] };
    for (const p of answer.pages) if (p.area === "a0") p.path = p.path.replace("/", "/a\u030a-");
    await r.fulfill({ response: res, json: answer });
  });
  await open(page, "#area=a0");
  await card(page).locator("summary").click();
  const [one, two] = await page.evaluate(() => window.__pageMap!.map.pages.filter((p) => p.area === "a0").sort((a, b) => b.day.localeCompare(a.day)).slice(0, 2).map((p) => p.path)) as [string, string];
  const row = (rel: string) => card(page).locator(`.pm-all [data-page="${rel}"] .pm-read`);
  await expect(card(page).locator(".pm-all li").first()).toBeVisible();
  await expect(card(page).locator(".pm-read")).toHaveCount(0);
  const reader = context.waitForEvent("page");
  await page.locator(`#mapNew a[data-read="${one}"]`).click({ modifiers: ["ControlOrMeta"] });
  await (await reader).close();
  await expect(page.locator(`#mapNew [data-page="${one}"] .pm-read`)).toHaveText("read");
  await expect(row(one)).toHaveText("read");
  await page.evaluate((two) => {
    localStorage.setItem("muninn.map.read.v1:harbour", JSON.stringify([two.normalize("NFC")]));
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  }, two);
  await expect(row(two)).toHaveText("read");
  await expect(card(page).locator(".pm-all .pm-read")).toHaveCount(2);
});

test("a small upright window has the search over the map and the card under it, and the map between them", async ({ page }) => {
  for (const [width, height] of [[320, 480], [390, 510], [390, 361], [375, 553]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("about:blank");
    await open(page);
    const box = async (of: string) => (await page.locator(of).boundingBox())!, whole = await zoomOf(page);
    expect((await box("#mapFind")).width).toBeGreaterThan(width / 2);
    await page.locator("#mapFind").fill("lantern");
    await expect(page.locator("#mapHits button").first()).toBeInViewport();
    // The map waits a little for more letters before it goes to the hits.
    await expect.poll(() => zoomOf(page)).not.toBe(whole);
    await still(page);
    const all = await page.evaluate(() => { const m = window.__pageMap!; return [...document.querySelectorAll<HTMLElement>("#mapHits [data-page]")].map((b) => m.map.byPath.get(b.dataset.page!)!.at); }), side = await box("#mapSide");
    // A quarter of the height is map, also with a long list of hits.
    expect(await page.evaluate(() => { const f = window.__pageMap!.room(); return (f.h - f.top - f.bottom) / f.h; })).toBeGreaterThan(0.24);
    for (const at of all) expect((await spotAt(page, at)).y).toBeGreaterThan(side.y + side.height);
    await page.locator("#mapHits [data-page]").first().click();
    await still(page);
    const [search, one, go, canvas] = [await box("#mapSide"), await box("#mapCard"), await box(".pm-go"), await box("#mapCanvas")];
    expect({ width, wide: one.width > width * 0.9, third: one.y - search.y - search.height > canvas.height * (height < 440 ? 0.15 : 0.3), whole: go.y + go.height <= one.y + one.height }).toEqual({ width, wide: true, third: true, whole: true });
    // On one line.
    expect(await page.locator(".pm-go").evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getClientRects().length; })).toBe(1);
    await expect(page.locator("#mapHitsSaid")).toContainText("pages");
  }
});

test("a phone that is turned with a search open has the hits in the middle of what is free", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await open(page);
  await page.locator("#mapFind").fill("lantern");
  await still(page);
  const off = async () => {
    const r = await page.evaluate(() => { const m = window.__pageMap!, f = m.room(), c = document.getElementById("mapCanvas")!.getBoundingClientRect(); return { x: c.left + (f.left + f.w - f.right) / 2, y: c.top + (f.top + f.h - f.bottom) / 2, at: [...document.querySelectorAll<HTMLElement>("#mapHits [data-page]")].map((b) => m.map.byPath.get(b.dataset.page!)!.at) }; });
    const spots = await Promise.all(r.at.map((at) => spotAt(page, at))), middle = (of: number[]) => (Math.min(...of) + Math.max(...of)) / 2;
    return Math.hypot(middle(spots.map((s) => s.x)) - r.x, middle(spots.map((s) => s.y)) - r.y);
  };
  // The map waits a little for more letters.
  await expect.poll(off).toBeLessThan(10);
  for (const [width, height] of [[390, 844], [844, 390]] as const) {
    await page.setViewportSize({ width, height });
    await expect.poll(off).toBeLessThan(10);
    await still(page);
  }
});

test("a phone that is turned with the lists open has them closed, and an open page stays in sight", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await letters(page, WIDER);
  await open(page);
  await page.getByRole("button", { name: "Lists" }).click();
  await page.setViewportSize({ width: 1100, height: 700 });
  await expect(page.locator("#mapSide")).not.toHaveClass(/pm-open/);
  await expect(page.locator("#mapNew")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("#mapNew")).toBeHidden();
  await expect(page.locator("#mapNumbers")).toBeVisible();

  await page.locator("#mapFind").fill("lone buoy");
  await page.keyboard.press("Enter");
  await still(page);
  for (const [width, height] of [[844, 390], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await still(page);
    const p = await dot(page, LONE);
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, p)).toBe("mapCanvas");
  }
});

for (const [width, height] of [[390, 844], [820, 1180], [844, 390]] as const) test.describe(`a finger at ${width} × ${height}`, () => {
  test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });
  test("has 44 pixels on every button, link and fold", async ({ page }) => {
    await open(page);
    const small = async (what: string) => {
      const bad = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#map :is(button, a, summary, input)")].filter((e) => e.checkVisibility()).map((e) => [e.dataset.key ?? e.textContent, e.getBoundingClientRect()] as const).filter(([, r]) => r.height < 43.9 || r.width < 43.9).map(([name, r]) => `${name} ${Math.round(r.width)} × ${Math.round(r.height)}`));
      expect({ what, bad }).toEqual({ what, bad: [] });
    };
    await small("the map");
    const lists = page.getByRole("button", { name: "Lists" });
    if (await lists.isVisible()) await lists.tap();
    await small("new");
    await page.locator('[data-tab="areas"]').tap();
    await small("areas");
    await page.locator('#mapAreas [data-area="a0"]').tap();
    await still(page);
    await card(page).locator("summary").scrollIntoViewIfNeeded();
    await card(page).locator("summary").tap();
    await small("an area");
    await card(page).locator(".pm-list [data-page]").first().tap();
    await small("a page");
    await page.locator("[data-close]").tap();
    await page.locator("#mapFind").fill("the");
    await small("hits");
    await page.locator("#mapFind").fill("zzzz");
    await small("no hits");
  });
});

test("a lost line, a broken answer and a drawing that throws are said in the page's own words", async ({ page }) => {
  expected = /areas|undefined|broken/;
  const said = page.locator("#mapSaid"), again = page.getByRole("button", { name: "Try again" });
  await page.route("**/api/wiki/page-map?*", (r) => r.abort());
  await page.goto(MAP);
  await expect(said).toHaveText("The map did not come. Try again");
  await page.unrouteAll();
  await page.route("**/api/wiki/page-map?*", async (r) => {
    const res = await r.fetch(), body = (await res.json()) as { areas: unknown[] };
    await r.fulfill({ response: res, json: { ...body, areas: body.areas.slice(1) } });
  });
  await again.click();
  await expect(said).toHaveText("The map could not be drawn. Try again");
  await page.unrouteAll();
  await again.click();
  await drawn(page);
  await expect(said).toBeHidden();
  // Also when it was drawn before.
  await page.evaluate(() => { CanvasRenderingContext2D.prototype.fillRect = () => { throw new Error("broken"); }; });
  await page.mouse.move(800, 400);
  await page.mouse.wheel(0, -100);
  await expect(said).toHaveText("The map could not be drawn. Try again");
  await expect(again).toBeVisible();
});

test("a question for the map that is never answered has an end", async ({ page }) => {
  await page.route("**/api/wiki/page-map?*", () => {});
  await page.clock.install();
  await page.goto(MAP);
  const said = page.locator("#mapSaid");
  // The server itself may wait twenty seconds.
  await page.clock.runFor(21_000);
  await expect(said).toHaveText("Drawing the map…");
  await page.clock.runFor(20_000);
  await expect(said).toHaveText("The map did not come. Try again");
  await page.unrouteAll();
  await page.getByRole("button", { name: "Try again" }).click();
  await drawn(page);
});

for (const [name, broken, what] of [
  ["a change of size", "fillRect", (page: Page) => page.setViewportSize({ width: 1100, height: 800 })],
  ["Back", "setAttribute", (page: Page) => page.goBack()],
  ["a press", "setAttribute", (page: Page) => page.locator('[data-tab="areas"]').click()],
] as const) test(`a drawing that throws after ${name} is said in the page's own words`, async ({ page }) => {
  expected = /broken/;
  await open(page);
  await page.locator(`#mapNew [data-page="${LONE}"]`).first().click();
  await still(page);
  await page.evaluate((broken) => {
    if (broken === "fillRect") CanvasRenderingContext2D.prototype.fillRect = () => { throw new Error("broken"); };
    else Element.prototype.setAttribute = () => { throw new Error("broken"); };
  }, broken);
  await what(page);
  await expect(page.locator("#mapSaid")).toHaveText("The map could not be drawn. Try again");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("when the browser refuses to write the address the page goes on, and writes it when it can", async ({ page }) => {
  await open(page);
  // As Safari does after 100 times in ten seconds.
  await page.evaluate(() => {
    const w = window as unknown as { full: boolean };
    w.full = true;
    for (const name of ["pushState", "replaceState"] as const) {
      const real = history[name];
      history[name] = function (...a: Parameters<typeof real>) { if (w.full) throw new DOMException("too many", "SecurityError"); return real.apply(this, a); };
    }
  });
  await page.locator(`#mapNew [data-page="${LONE}"]`).first().click();
  await expect(cardName(page)).toHaveText("The lone buoy");
  await page.mouse.move(700, 80);
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(600);
  await expect(page.locator("#mapSaid")).toBeHidden();
  expect(await hash(page)).toBe("");
  await page.evaluate(() => void ((window as unknown as { full: boolean }).full = false));
  await expect.poll(() => hash(page), { timeout: 10_000 }).toContain("page=");
  await page.goBack();
  await expect(card(page)).toBeHidden();
  expect(await hash(page)).toBe("");
});

test("the header's Wiki leads to the wiki of the map", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("muninn.wiki.last.v1", "another"));
  await open(page);
  const href = await page.locator('.nav-row > a[href^="/wiki"]', { hasText: "Wiki" }).getAttribute("href");
  expect(new URL(href!, MAP).searchParams.get("wiki")).toBe("harbour");
});
