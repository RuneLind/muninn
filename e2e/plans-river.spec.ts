/**
 * `/plans/river`: all plans over time.
 *
 * What only a real page can prove: that no two names lie on each other in the
 * letters they are drawn with, that what is lit in the picture is what the list
 * says, that Back from a plan gives the same picture at the same place, and that
 * a keyboard and a finger reach what a mouse does.
 *
 * The shell comes from the shared server and its data from here: 120 made-up plans
 * of every state. How the data is put together is in `src/plans/river.test.ts`.
 */
import { expect, test, type Page } from "@playwright/test";
import type { RiverPayload, RiverPlan, RiverState } from "../src/plans/river-types.ts";

const TODAY = Math.floor(Date.parse("2026-12-31T00:00:00Z") / 86_400_000);
const STATES: RiverState[] = ["moving", "still", "shipped", "waiting", "shipped", "dropped", "blocked", "shipped"];
const STREAMS = [["boats", "Boats and cranes", "blue"], ["yard", "The yard", "amber"], ["rest", "The rest", "grey"]] as const;
/** Numbers that look random and are the same each time. */
let seed = 11;
const dice = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
const PLANS: RiverPlan[] = Array.from({ length: 120 }, (_, i) => {
  const born = TODAY - 232 + dice(230), state = STATES[i % STATES.length]!, days = [...new Set([born, ...Array.from({ length: dice(5) }, () => Math.min(TODAY, born + dice(30)))])].sort((a, b) => a - b);
  return {
    slug: `plan-${i}`, title: `${["Warm", "Mild", "Worn"][i % 3]} ${["mooring lamps", "crane", "quay with a long name for everyone", "WWW MMM"][i % 4]} ${i}: what comes after`, url: `/wiki?wiki=harbour&relPath=plans%2Fplan-${i}.mdx`,
    state, stream: STREAMS[i % 7 < 4 ? 0 : i % 7 < 6 ? 1 : 2]![0], born, work: days.map((d): [number, number] => [d, 5 + dice(200)]), merged: i % 2 ? [[days.at(-1)!, `boats#${i}`] as [number, string]] : [], stillDays: state === "still" ? TODAY - days.at(-1)! : null, stillFrom: state === "still" ? "merged" : null,
    tags: i % 10 ? [] : ["lighthouse"], note: null, steps: i % 9 ? 0 : 2, firstStep: i % 9 ? null : i % 2 ? "Choose the colour of the lamp." : "Choose the colour of the lamp", costUSD: null,
  };
});
const DATA: RiverPayload = {
  generatedAt: Date.parse("2026-12-31T12:00:00Z"), today: TODAY, plans: PLANS, streams: STREAMS.map(([key, name, color]) => ({ key, name, color })),
  standstill: { known: true, reason: null }, history: { known: true, reason: null }, warnings: [],
};

async function open(page: Page, search = "", data: Partial<RiverPayload> = {}): Promise<void> {
  await page.route("**/api/plans/river", (r) => r.fulfill({ json: { ...DATA, ...data } }));
  await page.route((u) => u.pathname === "/wiki", (r) => r.fulfill({ contentType: "text/html", body: "<title>The plan</title><h1>The plan</h1>" }));
  await page.goto(`/plans/river${search}`);
  await expect(page.locator(".rv-fig svg").first()).toBeVisible();
}
/** Names in the picture whose letters lie on each other's, or outside the page. */
const crossings = (page: Page) => page.evaluate(() => {
  const box = (e: Element) => { const r = document.createRange(); r.selectNodeContents(e); const q = r.getBoundingClientRect(); return { what: e.textContent!, l: q.left, r: Math.min(q.right, e.getBoundingClientRect().right), t: q.top + 1, b: Math.min(q.bottom, e.getBoundingClientRect().bottom) - 1 }; };
  const all = [...document.querySelectorAll(".rv-name b, .rv-name i, .rv-label, .rv-lane, .rv-days > *, .rv-fig text")].map(box).filter((q) => q.r > q.l);
  return { names: all.length, faults: [
    ...all.flatMap((a, i) => all.slice(i + 1).filter((b) => a.l < b.r - .5 && b.l < a.r - .5 && a.t < b.b && b.t < a.b).map((b) => `${a.what} × ${b.what}`)),
    ...all.filter((a) => a.r > innerWidth || a.l < 0).map((a) => `${a.what} leaves the page`),
  ] };
});
/** The plans that are not dimmed in the picture. */
const lit = (page: Page) => page.locator(".rv-p").evaluateAll((els) => els.filter((e) => getComputedStyle(e).opacity === "1").map((e) => (e as HTMLElement).dataset.p).sort());
const listed = (page: Page) => page.locator(".rv-hits li a").evaluateAll((els) => els.map((e) => new URL((e as HTMLAnchorElement).href).searchParams.get("relPath")!.replace(/^plans\/|\.mdx$/g, "")).sort());
/** Another width, and the picture drawn for it. */
async function widen(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await expect.poll(() => page.evaluate(() => { const fig = document.getElementById("rvFig")!; return fig.querySelector("svg")!.viewBox.baseVal.width - fig.clientWidth; })).toBe(0);
}
/** After PageUp, a wheel or Space the page glides for a while. */
const atRest = (page: Page) => page.evaluate(async () => { for (let y = NaN, same = 0; same < 5; y = scrollY) { await new Promise(requestAnimationFrame); same = y === scrollY ? same + 1 : 0; } });
const still = (page: Page) => page.addStyleTag({ content: "* { transition: none !important; }" });

for (const width of [1024, 1440, 1920]) for (const zoom of ["", "?zoom=six"]) {
  test(`no two names lie on each other at ${width} px${zoom && ", six weeks"}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, zoom);
    const { names, faults } = await crossings(page);
    expect(faults).toEqual([]);
    expect(names).toBeGreaterThan(40);
    expect(await page.locator(".rv-label").count()).toBeGreaterThan(8);
  });
}

test("the title counts, and every plan is one line that leads to it", async ({ page }) => {
  await open(page);
  const n = (s: RiverState) => PLANS.filter((p) => p.state === s).length;
  await expect(page.locator(".rv h1")).toHaveText(`${n("moving")} of ${n("moving") + n("still")} running plans are moving`);
  await expect(page.locator(".rv-lead a").first()).toHaveAttribute("href", "/plans?still=1");
  expect(await page.locator(".rv-p").evaluateAll((els) => els.map((e) => `${(e as HTMLElement).dataset.p} ${e.getAttribute("href")}`).sort())).toEqual(PLANS.map((p) => `${p.slug} ${p.url}`).sort());
  // The one with a number of days beside it is the one that stands still.
  expect(await page.locator(".rv-name i").evaluateAll((els) => els.filter((e) => e.textContent).length)).toBe(n("still"));
});

test("a month: the list is what is lit, and the address keeps it", async ({ page }) => {
  await open(page);
  await still(page);
  const august: [number, number] = [TODAY - 152, TODAY - 122], want = PLANS.filter((p) => p.work.some(([d]) => d >= august[0] && d <= august[1])).map((p) => p.slug).sort();
  await page.getByRole("button", { name: "August" }).click();
  await expect(page.locator(".rv-hits h2")).toContainText(`${want.length} plans were worked on in August`);
  expect(await lit(page)).toEqual(want);
  if (await page.locator("#rvMore").count()) {
    await page.locator("#rvMore").click();
    // The first name that was not there has the focus.
    await expect(page.locator(".rv-hits li a").nth(12)).toBeFocused();
  }
  expect(await listed(page)).toEqual(want);
  await expect(page).toHaveURL(/\?from=2026-08-01&to=2026-08-31$/);
  await page.reload();
  await expect(page.locator(".rv-hits h2")).toContainText("in August");
  await page.locator('[data-lane="yard"]').click();
  await page.locator("#rvClear").click();
  await expect(page.locator(".rv-hits")).toBeHidden();
  await expect(page).toHaveURL(/\/plans\/river$/);
});

test("a search looks in names and tags, with a stream and a month", async ({ page }) => {
  await open(page);
  await still(page);
  await page.locator("#rvFind").fill("lighthouse");
  expect(await lit(page)).toEqual(PLANS.filter((p) => p.tags.length).map((p) => p.slug).sort());
  await page.locator('[data-lane="yard"]').click();
  expect(await lit(page)).toEqual(PLANS.filter((p) => p.tags.length && p.stream === "yard").map((p) => p.slug).sort());
  await page.locator("#rvFind").fill("no-such-thing");
  await expect(page.locator(".rv-hits")).toContainText("No plan has «no-such-thing» in The yard");
  expect(await lit(page)).toEqual([]);
});

test("Back from a plan gives the same choice at the same place", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await open(page, "?count=off");
  await page.locator("#rvSix").click();
  await page.locator("#rvFind").fill("warm");
  const name = page.locator(".rv-name.lit").last();
  await name.scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 40);
  await page.waitForTimeout(100);
  const y = await page.evaluate(() => scrollY);
  expect(y).toBeGreaterThan(200);
  await name.click();
  await expect(page).toHaveTitle("The plan");
  await page.goBack();
  await expect(page.locator(".rv-fig svg")).toBeVisible();
  await expect(page.locator("#rvSix")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#rvFind")).toHaveValue("warm");
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(y);
  expect(new URL(page.url()).searchParams.get("count")).toBe("off");
});

test("a stream is a list, and stays under the finger when that comes and goes", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await open(page);
  const lane = page.locator('[data-lane="yard"]'), top = () => lane.evaluate((e) => Math.round(e.getBoundingClientRect().top));
  await lane.evaluate((e) => scrollTo(0, scrollY + e.getBoundingClientRect().top - 200));
  const before = await top();
  await lane.click();
  await expect(page.locator(".rv-hits h2")).toContainText(`${PLANS.filter((p) => p.stream === "yard").length} plans in The yard`);
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
  await lane.click();
  await expect(page.locator(".rv-hits")).toBeHidden();
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
});

test("what is not lit does not answer: no card, no link, and the arrows pass it by", async ({ page }) => {
  await open(page, "?q=lighthouse");
  await still(page);
  const want = await lit(page), dim = page.locator(".rv-name:not(.lit)").first();
  await dim.scrollIntoViewIfNeeded();
  const box = (await dim.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 7);
  await page.mouse.click(box.x + 20, box.y + 7);
  await expect(page.locator(".rv-card")).toHaveCount(0);
  await expect(page).toHaveURL(/q=lighthouse$/);
  await page.locator('.rv-p[tabindex="0"]').focus();
  await page.keyboard.press("Home");
  const seen = new Set<string>();
  for (let i = 0; i < want.length + 3; i++) {
    seen.add(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.p!));
    await page.keyboard.press("ArrowRight");
  }
  expect([...seen].sort()).toEqual(want);
});

test("six weeks: the list says how many of its plans are not in the picture, and a stream counts those that are", async ({ page }) => {
  await open(page, "?zoom=six&q=warm");
  const all = PLANS.filter((p) => p.title.startsWith("Warm")).length, drawn = await page.locator(".rv-p.lit").count();
  expect(drawn).toBeLessThan(all);
  await expect(page.locator(".rv-hits p")).toHaveText(`Running ones first, then the newest. ${all - drawn} of them are not in the picture: they are not running, and were not worked on in these six weeks.`);
  const counted = await page.locator(".rv-lane small").evaluateAll((els) => els.reduce((n, e) => n + parseInt(e.textContent!), 0));
  expect(counted).toBe(await page.locator(".rv-p").count());
});

test("six weeks: a search that finds one plan says when it is not in the picture", async ({ page }) => {
  const old: RiverPlan = { ...PLANS[0]!, slug: "lonely", title: "A lonely buoy", url: "/wiki?wiki=harbour&relPath=plans%2Flonely.mdx", state: "waiting", stillDays: null, stillFrom: null, born: TODAY - 200, work: [[TODAY - 199, 40]], merged: [] };
  await open(page, "?zoom=six&q=lonely", { plans: [...PLANS, old] });
  await expect(page.locator(".rv-hits h2")).toContainText("1 plan with «lonely»");
  await expect(page.locator(".rv-hits p")).toHaveText("It is not in the picture: it is not running, and was not worked on in these six weeks.");
  await page.locator("#rvAll").click();
  await expect(page.locator(".rv-p.lit")).toHaveCount(1);
  await expect(page.locator(".rv-hits p")).toHaveCount(0);
});

test("six weeks with an older month in the address shows the whole time", async ({ page }) => {
  await open(page, "?zoom=six&from=2026-08-01&to=2026-08-31");
  await expect(page.locator("#rvAll")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".rv-span")).toHaveCount(1);
});

test("a plan that waits for the reader has a mark, and the lead names the one that has stood still the longest", async ({ page }) => {
  await open(page);
  expect(await page.locator(".rv-name:has(.rv-you)").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.p).sort())).toEqual(PLANS.filter((p) => p.steps && ["moving", "still"].includes(p.state)).map((p) => p.slug).sort());
  const longest = PLANS.filter((p) => p.state === "still").sort((a, b) => b.stillDays! - a.stillDays!)[0]!;
  await expect(page.locator(".rv-lead")).toContainText(`${longest.stillDays} days.`);
  await expect(page.locator(".rv-lead a").last()).toHaveAttribute("href", longest.url);
});

test("the days stay in view at the top of the window", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await open(page);
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  const month = page.locator(".rv-days span", { hasText: "October" });
  expect((await month.boundingBox())!.y).toBe(0);
  expect(await month.evaluate((e) => { const r = e.getBoundingClientRect(); return document.elementFromPoint(r.x + 5, r.y + 9) === e; })).toBe(true);
});

test("a scrollbar that takes room: the picture is as wide as what is left", async ({ page }) => {
  // Playwright hides scrollbars. This takes the room one would, at the moment it would: when the picture makes the page long.
  await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => { const s = document.createElement("style"); s.textContent = "html:has(.rv-fig svg) { padding-right: 15px; }"; document.head.append(s); }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  expect(await page.evaluate(() => document.getElementById("rvFig")!.clientWidth)).toBe(1440 - 48 - 15);
  await expect.poll(() => page.evaluate(() => document.querySelector<SVGSVGElement>("#rvFig svg")!.viewBox.baseVal.width - document.getElementById("rvFig")!.clientWidth)).toBe(0);
  expect((await crossings(page)).faults).toEqual([]);
});

test("another width: the stream one looks at stays, and so does the plan with the focus", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 440 });
  // A browser may tell of a scroll between the new width and the drawing for it. Here it always does.
  await page.addInitScript(() => window.addEventListener("resize", () => window.dispatchEvent(new Event("scroll"))));
  await open(page);
  const lane = page.locator('[data-lane="yard"]'), top = () => lane.evaluate((e) => e.getBoundingClientRect().top), at = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.p ?? null);
  await lane.evaluate((e) => scrollTo(0, scrollY + e.getBoundingClientRect().top - 200));
  // The page hears of the scroll in the next frame.
  await page.waitForTimeout(100);
  await page.locator('.rv-p[tabindex="0"]').evaluate((e) => (e as unknown as HTMLElement).focus({ preventScroll: true }));
  expect(await page.locator("#rvFig").evaluate((e) => e.getBoundingClientRect().top)).toBeLessThan(0);
  const slug = await at();
  expect(slug).not.toBeNull();
  for (const width of [1100, 700, 1300]) {
    const before = await top();
    await widen(page, width, 440);
    await expect(page.locator("#rvFig")).toHaveClass(width < 908 ? /is-phone/ : /^((?!is-phone).)*$/);
    await expect.poll(async () => Math.abs((await top()) - before), `at ${width}`).toBeLessThan(3);
    expect(await at(), `at ${width}`).toBe(slug);
  }
});

test("another width: a fold, and a link in it, keep the focus; so does the fold's stream when there are no folds", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 600 });
  await open(page, "", { plans: PLANS.map((p) => ({ ...p, title: `${p.title.split(":")[0]} beside the new crane and the old lighthouse` })) });
  const fold = page.locator('.rv-others[data-fold="yard"]'), link = fold.locator("a").nth(3), at = (sel: string) => page.evaluate((s) => document.activeElement!.matches(s), sel);
  const plan = async () => page.evaluate(() => document.activeElement!.getAttribute("href"));
  const top = () => fold.locator("summary").evaluate((e) => e.getBoundingClientRect().top);
  await fold.locator("summary").focus();
  await page.evaluate((y) => scrollBy(0, y - 100), await top());
  await page.waitForTimeout(100);
  await page.keyboard.press("Enter");
  await expect(link).toBeVisible();
  await page.waitForTimeout(100);
  const before = await top();
  await widen(page, 690, 600);
  await expect.poll(() => at('.rv-others[data-fold="yard"][open] > summary')).toBe(true);
  // What opened moved the next stream far down. The fold is what one looks at.
  await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThan(2);
  await link.focus();
  const href = (await plan())!;
  await widen(page, 680, 600);
  await expect.poll(plan).toBe(href);
  // So narrow that many of the names over it take a line more.
  const far = fold.locator("a").nth(12), farTop = () => far.evaluate((e) => e.getBoundingClientRect().top);
  await page.evaluate((y) => scrollBy(0, y - 70), await farTop());
  await page.waitForTimeout(100);
  const was = await farTop(), high = await page.locator("#rvFig").evaluate((e) => e.clientHeight);
  await widen(page, 360, 600);
  await expect.poll(() => page.locator("#rvFig").evaluate((e) => e.clientHeight)).toBeGreaterThan(high + 100);
  await expect.poll(async () => Math.abs((await farTop()) - was)).toBeLessThan(30);
  // The same plan is a line in the wide picture, and in its fold again when that is gone.
  await widen(page, 1200, 600);
  await expect(page.locator("#rvFig")).not.toHaveClass(/is-phone/);
  await expect.poll(plan).toBe(href);
  await widen(page, 700, 600);
  await expect(page.locator("#rvFig")).toHaveClass(/is-phone/);
  await expect.poll(plan).toBe(href);
  await fold.locator("summary").focus();
  await widen(page, 1200, 600);
  await expect.poll(() => at('[data-lane="yard"]')).toBe(true);
});

test("another width: deep in a stream one stays in it, also in the last", async ({ page }) => {
  for (const [key, deep] of [["yard", .4], ["yard", .8], ["rest", .8]] as const) {
    await page.setViewportSize({ width: 700, height: 300 });
    await open(page);
    await page.locator(`.rv-others[data-fold="${key}"] summary`).click();
    await page.evaluate(([k, d]) => { const r = document.querySelector(`[data-lane="${k}"]`)!.closest("section")!.getBoundingClientRect(); scrollTo(0, scrollY + r.top + r.height * Number(d)); }, [key, deep] as const);
    await page.waitForTimeout(100);
    await widen(page, 1300, 300);
    await expect(page.locator("#rvFig")).not.toHaveClass(/is-phone/);
    // Its button, which stands in the middle of the wide stream, is in the window.
    const middle = () => page.locator(`[data-lane="${key}"]`).evaluate((e) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; });
    await expect.poll(middle, `${key} at ${deep}`).toBeGreaterThan(60);
    expect(await middle(), `${key} at ${deep}`).toBeLessThan(300);
    await page.unrouteAll();
  }
});

for (const [from, to, search, open_] of [[700, 1300, "", false], [700, 1300, "", true], [1300, 700, "?zoom=six", false], [1300, 700, "?zoom=six", true], [908, 907, "?zoom=six", false], [907, 908, "?zoom=six", false]] as const) {
  test(`from ${from} to ${to} px${search && ", six weeks"}: the stream that fills the window is at its top afterwards, wherever one is, folds ${open_ ? "open" : "closed"}`, async ({ page }) => {
    const high = 400, TOP = 60;
    await page.setViewportSize({ width: 700, height: high });
    await open(page, search);
    if (open_) for (const s of await page.locator(".rv-others summary").all()) await s.evaluate((e) => (e as HTMLElement).click());
    await widen(page, from, high);
    /** Each stream's button, and what its lines take up: in the wide picture the bed, which is a little lower than the stream. */
    const streams = () => page.evaluate(() => ({
      y: Math.round(scrollY), end: document.documentElement.scrollHeight - innerHeight,
      list: [...document.querySelectorAll<HTMLElement>("#rvFig [data-lane]")].map((e) => { const r = (e.closest("section") ?? document.querySelector(`[data-bed="${e.dataset.lane}"]`)!).getBoundingClientRect(), b = e.getBoundingClientRect(); return { key: e.dataset.lane!, top: r.top, bottom: r.bottom, button: b.top, buttonEnd: b.bottom }; }),
    }));
    // From where the top of the picture has left the window: before that nothing moves.
    const start = (await streams()).list[0]!.top + (await streams()).y - TOP + 40, end = (await streams()).end;
    let deep = 0;
    for (let i = 0; i < 12; i++) {
      await widen(page, from, high);
      await page.evaluate((y) => scrollTo(0, y), start + ((end - start) * i) / 11);
      await page.waitForTimeout(60);
      const seen = (await streams()).list.map((s) => ({ ...s, px: Math.min(s.bottom, high) - Math.max(s.top, TOP) })).sort((a, b) => b.px - a.px), most = seen[0]!;
      // Two streams that share the window: either will do.
      if (most.px - seen[1]!.px < 80) continue;
      await widen(page, to, high);
      const now = await streams(), then = now.list.find((s) => s.key === most.key)!, what = `${most.key} at place ${i}: ${JSON.stringify({ most, then, y: now.y, end: now.end })}`;
      expect(then.buttonEnd > 0 && then.button < high, `${what}: its button or its beginning is there`).toBe(true);
      if (Math.abs(then.button - most.button) < 3) continue;
      deep++;
      // The bed begins up to 60 px under the top of its stream, where the names at its side need the room.
      if (now.y < now.end - 1 && now.y > 0) { expect(then.top, what).toBeGreaterThanOrEqual(TOP - 2); expect(then.top, what).toBeLessThanOrEqual(TOP + (to < 908 ? 2 : 60)); }
    }
    expect(deep).toBeGreaterThan(0);
  });
}

test("the script takes the layout the styles have, also where a scrollbar or a zoom makes the picture narrower than the window says", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.addInitScript(() => addEventListener("DOMContentLoaded", () => { document.getElementById("rvFig")!.style.width = "calc(845px + (100vw - 900px) * .004)"; }));
  await open(page, "", { plans: PLANS.map((p) => ({ ...p, title: `${p.title.split(":")[0]} beside the new crane and the old lighthouse, where the ferries lie in winter` })) });
  await expect(page.locator("#rvFig")).not.toHaveClass(/is-phone/);
  expect((await crossings(page)).faults).toEqual([]);
  const over = await page.evaluate(() => { const right = document.getElementById("rvFig")!.getBoundingClientRect().right; return [...document.querySelectorAll(".rv-name i, .rv-name b")].filter((e) => e.getBoundingClientRect().right > right + 1).length; });
  expect(over).toBe(0);
  // The other layout at the same number of whole pixels: 907.6 and 908.4 px are like that.
  const whole = () => page.locator("#rvFig").evaluate((e) => e.clientWidth), wide = await whole();
  await page.setViewportSize({ width: 900, height: 800 });
  await expect(page.locator("#rvFig")).toHaveClass(/is-phone/);
  expect(await whole()).toBe(wide);
});

test("another width at the top of the page: it stays at the top", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 760 });
  // A low first stream, whose button is in the upper half of the window.
  await open(page, "", { plans: PLANS.filter((p, i) => p.stream !== "boats" || i < 9) });
  expect(await page.locator('[data-lane="boats"]').evaluate((e) => e.getBoundingClientRect().top)).toBeLessThan(380);
  // 1300 and then 920: the buttons over the picture take more lines, and all under them moves down.
  for (const width of [1300, 920, 700, 1300]) {
    await widen(page, width, 760);
    await page.waitForTimeout(60);
    expect(await page.evaluate(() => scrollY), `${width}`).toBe(0);
  }
});

test("a narrow window without a finger: Tab reaches every plan", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 800 });
  const few = PLANS.slice(0, 16);
  await open(page, "", { plans: few });
  await page.locator("#rvFind").focus();
  const seen = new Set<string>();
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Tab");
    const e = await page.evaluate(() => { const a = document.activeElement!; return { href: a.getAttribute("href"), fold: a.matches("summary") && !(a.parentNode as HTMLDetailsElement).open }; });
    if (e.fold) await page.keyboard.press("Enter");
    if (e.href) seen.add(e.href);
  }
  expect(few.filter((p) => !seen.has(p.url)).map((p) => p.slug)).toEqual([]);
});

test("a long stream name does not lie on the next one", async ({ page }) => {
  const long = STREAMS.map(([key, , color], i) => ({ key, color, name: `${["Cranes", "Lamps", "Ferries"][i]} of the whole harbour and of every quay that lies along it` }));
  await open(page, "", { streams: long, plans: STREAMS.map(([key]) => PLANS.find((p) => p.stream === key)!) });
  expect((await crossings(page)).faults).toEqual([]);
  await expect(page.locator(".rv-lane").first()).toHaveAttribute("title", long[0]!.name);
  // Where a stream is high enough, its name is whole. How many lines each may have: `nameLines` in `river-layout.test.ts`.
  await page.unrouteAll();
  await open(page, "", { streams: long });
  const whole = await page.locator(".rv-lane > span").evaluateAll((els) => els.map((e) => e.scrollHeight <= e.clientHeight + 1));
  expect(whole).toContain(true);
  expect((await crossings(page)).faults).toEqual([]);
});

test("small streams keep their names apart when a stretch of time is chosen", async ({ page }) => {
  const small = STREAMS.map(([key, , color], i) => ({ key, color, name: ["Boats, cranes and lamps", "The yard and the quays", "The rest of the harbour"][i]! }));
  await open(page, "", { streams: small, plans: STREAMS.map(([key]) => PLANS.find((p) => p.stream === key)!) });
  const when = page.locator("#rvWhen button"), n = await when.count();
  expect(n).toBeGreaterThan(5);
  for (let i = 0; i < n; i++) {
    await when.nth(i).click();
    expect((await crossings(page)).faults, await when.nth(i).innerText()).toEqual([]);
  }
  // Letters as wide as another machine may have them: the line under a name is still one line.
  await page.locator("#rvClear").click();
  await page.addStyleTag({ content: ".rv-lane small { letter-spacing: 1.5px; }" });
  expect(await page.locator(".rv-lane small").evaluateAll((els) => els.map((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getClientRects().length; }))).toEqual([1, 1, 1]);
  expect((await crossings(page)).faults).toEqual([]);
});

for (const width of [907, 908, 909]) {
  test(`where the two layouts meet, at ${width} px, names stay in the picture and the script and the styles agree`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await open(page, "", { plans: PLANS.map((p) => ({ ...p, title: `${p.title.split(":")[0]} beside the new crane and the old lighthouse, where the ferries lie in winter` })) });
    const over = await page.evaluate(() => { const right = document.getElementById("rvFig")!.getBoundingClientRect().right; return [...document.querySelectorAll(".rv-name i, .rv-name b")].filter((e) => e.getBoundingClientRect().right > right + 1).length; });
    expect(over).toBe(0);
    await expect(page.locator("#rvFig")).toHaveClass(width < 908 ? /is-phone/ : /^(?!.*is-phone)/);
    // Large buttons go with the narrow layout.
    expect(await page.locator("#rvAll").evaluate((e) => e.getBoundingClientRect().height >= 38)).toBe(width < 908);
  });
}

test("the picture says how its plans are reached in the layout it has", async ({ page }) => {
  const fig = page.locator("#rvFig");
  await page.setViewportSize({ width: 1200, height: 700 });
  await open(page);
  await expect(fig).toHaveAttribute("aria-label", /Tab once to reach the plans, then use the arrows/);
  await widen(page, 700, 700);
  await expect(fig).toHaveAttribute("aria-label", /^All plans over time.*links under/);
  await expect(fig).not.toHaveAttribute("aria-label", /arrows/);
  await widen(page, 1200, 700);
  await expect(fig).toHaveAttribute("aria-label", /then use the arrows/);
});

test("a tester's ?count=off holds for the tab", async ({ page }) => {
  await open(page, "?count=off");
  expect(await page.evaluate(() => sessionStorage.getItem("muninn.count.off"))).toBe("1");
});

test("the one Tab stop is a plan that is lit, also when the choice changes while the page is open", async ({ page }) => {
  await open(page);
  const stop = () => page.locator('.rv-p[tabindex="0"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.p!));
  const before = await stop();
  expect(before).toHaveLength(1);
  const word = PLANS.find((p) => p.slug === before[0])!.title.startsWith("Warm") ? "Mild" : "Warm";
  await page.locator("#rvFind").fill(word);
  await expect.poll(async () => (await lit(page)).length).toBeLessThan(PLANS.length);
  const after = await stop();
  expect(after).toHaveLength(1);
  expect(PLANS.find((p) => p.slug === after[0])!.title).toMatch(new RegExp(`^${word}`));
});

test("the keyboard: one stop for the plans, the arrows inside, a card for where one is, Enter opens", async ({ page }) => {
  await open(page);
  const stops = () => page.locator('.rv-fig [tabindex="0"]').count();
  expect(await stops()).toBe(2);
  await page.locator("#rvFind").focus();
  while (!(await page.evaluate(() => document.activeElement!.matches(".rv-p")))) await page.keyboard.press("Tab");
  await page.keyboard.press("Home");
  const seen = new Set<string>();
  for (let last = ""; ;) {
    const slug = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.p!);
    if (slug === last) break;
    seen.add((last = slug));
    await page.keyboard.press("ArrowRight");
  }
  expect(seen.size).toBe(PLANS.length);
  expect(await stops()).toBe(2);
  await page.keyboard.press("ArrowUp");
  const slug = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.p!), plan = PLANS.find((p) => p.slug === slug)!;
  await expect(page.locator(".rv-card h3")).toHaveText(plan.title);
  await page.keyboard.press("Escape");
  await expect(page.locator(".rv-card")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`plan-${slug.slice(5)}\\.mdx`));
});

test("a mouse: the card says what the line is and does not lie on its name", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  for (const slug of PLANS.filter((p) => p.state === "still" && p.steps).slice(0, 4).map((p) => p.slug)) {
    const name = page.locator(`.rv-name[data-p="${slug}"]`);
    await name.scrollIntoViewIfNeeded();
    await name.hover();
    const card = page.locator(".rv-card");
    await expect(card).toContainText("Waits for you: Choose the colour of the lamp. And 1 more.");
    const [a, b] = [(await card.boundingBox())!, (await name.boundingBox())!];
    expect(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height).toBe(false);
  }
});

test("a mouse after the keys: the card goes when the page scrolls away under it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await open(page);
  await page.locator("#rvFind").press("a");
  await page.locator("#rvFind").press("Backspace");
  await page.locator(".rv-name").nth(3).hover();
  const was = (await page.locator(".rv-card h3").textContent())!, card = page.locator(".rv-card", { hasText: was });
  await page.mouse.wheel(0, 220);
  await expect(card).toHaveCount(0);
});

/** The plan with the focus, how far its line is from the top of the window, and the plan of the card with the card's place. */
const cardNow = async (page: Page) => {
  await atRest(page);
  await page.waitForTimeout(40);
  const now = await page.evaluate(() => {
    const line = document.activeElement?.closest<HTMLElement>(".rv-p"), card = document.querySelector(".rv-card"), r = line?.querySelector(".rv-hit")?.getBoundingClientRect();
    return { focus: line?.dataset.p ?? null, y: r ? Math.round(r.top + r.height / 2) : null, title: card?.querySelector("h3")!.textContent ?? null, at: card ? Math.round(card.getBoundingClientRect().top) : null, cards: document.querySelectorAll(".rv-card").length };
  });
  return { ...now, own: now.title !== null && now.title === PLANS.find((p) => p.slug === now.focus)?.title };
};
async function tabToPlans(page: Page): Promise<void> {
  await page.locator("#rvFind").focus();
  while (!(await page.evaluate(() => document.activeElement!.matches(".rv-p")))) await page.keyboard.press("Tab");
}

test("the plan one went to with a key has its card, and has it as long as its line is in the window", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 400 });
  await open(page);
  await page.mouse.move(2, 300);
  const press = async (...keys: string[]) => { for (const k of keys) await page.keyboard.press(k); return cardNow(page); };
  const has = (n: Awaited<ReturnType<typeof cardNow>>, what: string) => { expect(n, what).toMatchObject({ own: true, cards: 1 }); expect(n.y, what).toBeGreaterThan(0); expect(n.y, what).toBeLessThan(400); expect(n.at, what).toBeGreaterThanOrEqual(0); expect(n.at, what).toBeLessThan(400); return n; };
  const none = (n: Awaited<ReturnType<typeof cardNow>>, what: string) => { expect(n, `${what}, with the line at ${n.y}`).toMatchObject({ title: null, cards: 0 }); return n; };
  await tabToPlans(page);
  has(await cardNow(page), "Tab");
  has(await press("ArrowDown"), "an arrow to another plan");
  const last = has(await press("End"), "End").focus;
  none(await press("PageUp"), "PageUp takes the line out of the window");
  expect(has(await press("ArrowRight"), "an arrow where no plan is further on").focus).toBe(last);
  none(await press("PageUp"), "PageUp again");
  expect(has(await press("End"), "End where one is already").focus).toBe(last);
  const first = has(await press("Home"), "Home").focus;
  none(await press("PageDown"), "PageDown");
  expect(has(await press("ArrowLeft"), "an arrow back from the first").focus).toBe(first);
  // Two keys at once, the second while the page glides after the first.
  expect(has(await press("PageDown", "End"), "a key while the page glides").focus).toBe(last);
  has(await press("ArrowUp", "ArrowUp", "ArrowLeft", "ArrowUp"), "keys one after the other");
  // A scroll that leaves the line in the window takes the card along; a longer one takes it away; back again it is there.
  const before = has(await press("End"), "End");
  await page.mouse.wheel(0, -60);
  const moved = has(await cardNow(page), "a small scroll");
  expect(moved.y! - before.y!).toBe(60);
  expect(moved.at).not.toBe(before.at);
  await page.mouse.wheel(0, -2000);
  none(await cardNow(page), "a long scroll");
  await page.mouse.wheel(0, 4000);
  expect(has(await cardNow(page), "and back").focus).toBe(last);
  // Put away, it does not come with a scroll, but with a key.
  none(await press("Escape"), "Escape");
  await page.mouse.wheel(0, -40);
  none(await cardNow(page), "a scroll after Escape");
  has(await press("ArrowUp"), "a key after Escape");
  // Shift and Tab leave the plans.
  none(await press("Shift+Tab"), "the focus goes");
  await page.mouse.wheel(0, -40);
  none(await cardNow(page), "a scroll after the focus went");
});

test("a card does not come with a focus that no key moved: another width, or a press of the mouse", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await open(page);
  await page.mouse.move(2, 300);
  await tabToPlans(page);
  await page.evaluate((y) => scrollBy(0, y! - 250), (await cardNow(page)).y);
  const at = (await cardNow(page)).focus;
  expect(await cardNow(page)).toMatchObject({ own: true, cards: 1 });
  await widen(page, 1200, 500);
  const narrower = await cardNow(page);
  expect(narrower).toMatchObject({ focus: at, title: null });
  expect(Math.abs(narrower.y! - 250), "the line is still in the window").toBeLessThan(150);
  await page.evaluate(() => scrollBy(0, -30));
  expect(await cardNow(page)).toMatchObject({ focus: at, title: null });
  await page.keyboard.press("ArrowUp");
  expect(await cardNow(page)).toMatchObject({ own: true, cards: 1 });
  // A press on another line gives it the focus. Let go somewhere else, so it is no click.
  await page.keyboard.press("Home");
  const home = (await cardNow(page)).focus;
  const spot = await page.evaluate((not) => {
    for (const g of document.querySelectorAll<HTMLElement>("a.rv-p")) {
      const r = g.querySelector(".rv-hit")!.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (g.dataset.p !== not && y > 60 && y < innerHeight - 60 && document.elementFromPoint(x, y)?.closest("a.rv-p") === g) return { x, y, slug: g.dataset.p! };
    }
    return null;
  }, home);
  await page.mouse.move(spot!.x, spot!.y);
  await page.mouse.down();
  // The press puts the mouse's card away, and the focus it gives brings none.
  const down = await cardNow(page);
  expect(down.focus).toBe(spot!.slug);
  expect(down.title).toBeNull();
  await page.mouse.move(2, 300);
  await page.mouse.up();
  const pressed = await cardNow(page);
  expect(pressed.focus).not.toBeNull();
  expect(pressed.title).toBeNull();
  await page.keyboard.press("ArrowRight");
  const next = await cardNow(page);
  expect(next).toMatchObject({ own: true, cards: 1 });
  expect(next.focus).not.toBe(pressed.focus);
});

test("a mouse that rests while the picture moves from under it leaves the keys' card alone", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await open(page);
  await tabToPlans(page);
  await page.keyboard.press("Home");
  const rest = [640, 100] as const, inPicture = () => page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest("#rvFig")), rest);
  /** Puts the top of the picture at a height in the window. */
  const topAt = (y: number) => page.evaluate((y) => scrollBy(0, document.querySelector("#rvFig")!.getBoundingClientRect().top - y), y);
  await topAt(80);
  await page.mouse.move(...rest);
  expect(await inPicture()).toBe(true);
  expect(await cardNow(page)).toMatchObject({ own: true, cards: 1 });
  await topAt(120);
  await atRest(page);
  expect(await inPicture()).toBe(false);
  // As below: the browser tells of it by itself, some time after.
  await page.mouse.move(...rest);
  expect(await cardNow(page)).toMatchObject({ own: true, cards: 1 });
});

for (const key of ["Tab", "ArrowDown"]) {
  test(`one who comes back to the window has the focus and no card: ${key}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await open(page);
    await page.mouse.move(2, 300);
    await tabToPlans(page);
    if (key !== "Tab") await page.keyboard.press(key);
    const was = await cardNow(page);
    expect(was).toMatchObject({ own: true, cards: 1 });
    // What a browser does when another window comes to the front, and when this one comes back.
    await page.evaluate(() => { const e = document.activeElement as HTMLElement; e.blur(); window.dispatchEvent(new Event("blur")); (window as unknown as { was: HTMLElement }).was = e; });
    expect((await cardNow(page)).title).toBeNull();
    await page.evaluate(() => { window.dispatchEvent(new Event("focus")); (window as unknown as { was: HTMLElement }).was.focus(); });
    expect(await cardNow(page)).toMatchObject({ focus: was.focus, title: null });
    await page.keyboard.press("ArrowDown");
    expect(await cardNow(page)).toMatchObject({ own: true, cards: 1 });
  });
}

test("a mouse that rests in the picture leaves the keys' card alone, until it moves", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await open(page);
  const names = (await page.locator(".rv-name").first().boundingBox())!, rest = [names.x + 40, 260] as const;
  await tabToPlans(page);
  let onName = 0;
  for (const key of ["End", "Home", "End", "ArrowUp"]) {
    await page.keyboard.press(key);
    await atRest(page);
    // What a browser does by itself some time after a scroll: it tells of a move to where the mouse was.
    await page.mouse.move(...rest);
    onName += await page.evaluate(([x, y]) => Number(document.elementFromPoint(x, y)?.closest(".rv-name") !== null), rest);
    expect(await cardNow(page), key).toMatchObject({ own: true, cards: 1 });
  }
  expect(onName).toBeGreaterThan(1);
  const name = page.locator(".rv-name").filter({ visible: true }), n = await name.evaluateAll((els) => els.findIndex((e) => { const r = e.getBoundingClientRect(); return r.top > 60 && r.bottom < innerHeight - 60; }));
  await name.nth(n).hover();
  const slug = await name.nth(n).getAttribute("data-p");
  expect((await cardNow(page)).title).toBe(PLANS.find((p) => p.slug === slug)!.title);
  const on = (await name.nth(n).boundingBox())!;
  await page.mouse.move(names.x - 8, on.y - 30);
  await expect(page.locator(".rv-card")).toHaveCount(await page.evaluate(([x, y]) => Number(document.elementFromPoint(x!, y!)?.closest("a.rv-p, .rv-name") !== null), [names.x - 8, on.y - 30]));
  await name.nth(n).hover();
  await page.mouse.wheel(0, -200);
  await expect(page.locator(".rv-card", { hasText: PLANS.find((p) => p.slug === slug)!.title })).toHaveCount(0);
});

test.describe("a finger on a wide window", () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true });
  test("asks what a line is, and does not follow it", async ({ page }) => {
    await open(page);
    const hit = page.locator(".rv-p .rv-hit").nth(20), slug = await hit.evaluate((e) => (e.parentNode as HTMLElement).dataset.p!);
    await hit.scrollIntoViewIfNeeded();
    await hit.tap();
    await expect(page.locator(".rv-card.is-pinned h3")).toHaveText(PLANS.find((p) => p.slug === slug)!.title);
    await expect(page).toHaveURL(/\/plans\/river$/);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("the running plans are links, and a finger near a line opens a card with the way to the plan", async ({ page }) => {
    // A long note, so the card fills its half and would lie on the finger in the other.
    await open(page, "", { plans: PLANS.map((p) => ({ ...p, note: "The crane by the quay is painted in May, and the lamps after it. ".repeat(6) })) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    expect((await crossings(page)).faults).toEqual([]);
    expect(await page.locator(".rv-name").count()).toBe(PLANS.filter((p) => ["moving", "still"].includes(p.state)).length);
    const hit = page.locator(".rv-p .rv-hit").nth(30), slug = await hit.evaluate((e) => (e.parentNode as HTMLElement).dataset.p!);
    await hit.scrollIntoViewIfNeeded();
    const box = (await hit.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    const card = page.locator(".rv-card.is-pinned");
    await expect(card.locator("h3")).toHaveText(PLANS.find((p) => p.slug === slug)!.title);
    // It lies on the half of the screen that was not touched.
    for (const at of [150, 700]) {
      await page.keyboard.press("Escape");
      await hit.evaluate((e, y) => scrollBy(0, e.getBoundingClientRect().top - y), at);
      const spot = (await hit.boundingBox())!, y = spot.y + spot.height / 2;
      await page.touchscreen.tap(spot.x + spot.width / 2, y);
      const over = (await card.boundingBox())!;
      expect(over.y > y || over.y + over.height < y, `touched at ${y}, the card from ${over.y} to ${over.y + over.height}`).toBe(true);
      expect(over.y).toBeGreaterThan(48);
    }
    await expect(card.getByRole("link", { name: "Open the plan" })).toHaveAttribute("href", PLANS.find((p) => p.slug === slug)!.url);
    await card.getByRole("button", { name: "Close" }).tap();
    await expect(card).toHaveCount(0);
  });
  test("the plans that do not run are in a fold, and Back finds it open at the same place", async ({ page }) => {
    await open(page);
    const fold = page.locator(".rv-others").first(), link = fold.locator("a").nth(12);
    await expect(link).toBeHidden();
    await fold.locator("summary").tap();
    await link.scrollIntoViewIfNeeded();
    await page.waitForTimeout(100);
    const y = await page.evaluate(() => scrollY);
    await link.tap();
    await expect(page).toHaveTitle("The plan");
    await page.goBack();
    await expect(link).toBeVisible();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(y);
  });
});

test("what could not be read is said, and the rest is drawn", async ({ page }) => {
  await open(page, "", { standstill: { known: false, reason: "the ledger did not answer" }, history: { known: false, reason: "Git did not answer." }, warnings: ["plans/streams.yaml has a colour nobody knows."], plans: PLANS.map((p) => (p.state === "moving" || p.state === "still" ? { ...p, state: "unknown" as const, stillDays: null } : p)) });
  await expect(page.locator(".rv h1")).toHaveText(/^\d+ plans are running$/);
  await expect(page.locator(".rv-lead")).toContainText("the ledger did not answer");
  await expect(page.locator(".rv-note")).toHaveText([/history could not be read.*Git did not answer\./, /a colour nobody knows/]);
  await expect(page.locator(".rv-p")).toHaveCount(PLANS.length);
});

test("no answer: it says so, and Try again draws", async ({ page }) => {
  let down = true;
  await page.route("**/api/plans/river", (r) => (down ? r.fulfill({ status: 500, body: "" }) : r.fulfill({ json: DATA })));
  await page.goto("/plans/river");
  await expect(page.locator("#rvSay")).toContainText("could not be read: the server answered 500");
  down = false;
  await page.locator("#rvAgain").click();
  await expect(page.locator(".rv-p")).toHaveCount(PLANS.length);
  await expect(page.locator("#rvSay")).toBeHidden();
});

test("an answer that cannot be drawn says so too, and a second try answers once", async ({ page }) => {
  let odd = true;
  await page.route("**/api/plans/river", (r) => r.fulfill({ json: odd ? { ...DATA, plans: [{ ...PLANS[0], work: null }, ...PLANS.slice(1)] } : DATA }));
  await page.goto("/plans/river");
  await expect(page.locator("#rvAgain")).toBeVisible();
  await expect(page.locator("#rvBody")).toBeHidden();
  odd = false;
  await page.locator("#rvAgain").click();
  await expect(page.locator(".rv-p")).toHaveCount(PLANS.length);
  // What the first try had set up would make a card of its own.
  await page.locator(".rv-name").nth(3).hover();
  await expect(page.locator(".rv-card")).toHaveCount(1);
});

test("no plans at all is a sentence", async ({ page }) => {
  await page.route("**/api/plans/river", (r) => r.fulfill({ json: { ...DATA, plans: [], warnings: ["The wiki has no folder of plans."] } }));
  await page.goto("/plans/river");
  await expect(page.locator(".rv h1")).toHaveText("No plans to draw");
  await expect(page.locator(".rv-note")).toHaveText("The wiki has no folder of plans.");
  await expect(page.locator("#rvBody")).toBeHidden();
});
