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
    state, stream: STREAMS[i % 7 < 4 ? 0 : i % 7 < 6 ? 1 : 2]![0], born, work: days.map((d): [number, number] => [d, 5 + dice(200)]), merged: i % 2 ? [[days.at(-1)!, `boats#${i}`] as [number, string]] : [], stillDays: state === "still" ? TODAY - days.at(-1)! : null,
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
  const box = (e: Element) => { const r = document.createRange(); r.selectNodeContents(e); const q = r.getBoundingClientRect(); return { what: e.textContent!, l: q.left, r: Math.min(q.right, e.getBoundingClientRect().right), t: q.top + 1, b: q.bottom - 1 }; };
  const all = [...document.querySelectorAll(".rv-name b, .rv-name i, .rv-label, .rv-lane, .rv-fig text")].map(box).filter((q) => q.r > q.l);
  return { names: all.length, faults: [
    ...all.flatMap((a, i) => all.slice(i + 1).filter((b) => a.l < b.r - .5 && b.l < a.r - .5 && a.t < b.b && b.t < a.b).map((b) => `${a.what} × ${b.what}`)),
    ...all.filter((a) => a.r > innerWidth || a.l < 0).map((a) => `${a.what} leaves the page`),
  ] };
});
/** The plans that are not dimmed in the picture. */
const lit = (page: Page) => page.locator(".rv-p").evaluateAll((els) => els.filter((e) => getComputedStyle(e).opacity === "1").map((e) => (e as HTMLElement).dataset.p).sort());
const listed = (page: Page) => page.locator(".rv-hits li a").evaluateAll((els) => els.map((e) => new URL((e as HTMLAnchorElement).href).searchParams.get("relPath")!.replace(/^plans\/|\.mdx$/g, "")).sort());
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

test("a pressed stream stays under the finger when the list over it comes and goes", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await open(page, "?q=warm");
  const lane = page.locator('[data-lane="rest"]');
  await lane.scrollIntoViewIfNeeded();
  const top = () => lane.evaluate((e) => Math.round(e.getBoundingClientRect().top)), before = await top();
  await lane.click();
  expect(await page.locator(".rv-hits li").count()).toBeLessThan(12);
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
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

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("the running plans are links, and a finger near a line opens a card with the way to the plan", async ({ page }) => {
    await open(page);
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
    await page.locator(".rv h1").evaluate((e) => e.scrollIntoView());
    await page.locator(".rv h1").tap();
    await expect(card).toHaveCount(0);
  });
  test("a turned phone keeps the stream one looks at", async ({ page }) => {
    await open(page);
    const lane = page.locator('[data-lane="yard"]'), top = () => lane.evaluate((e) => e.getBoundingClientRect().top);
    await lane.evaluate((e) => scrollTo(0, scrollY + e.getBoundingClientRect().top - 80));
    await page.setViewportSize({ width: 844, height: 390 });
    await expect.poll(async () => Math.abs((await top()) - 80)).toBeLessThan(3);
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

test("no plans at all is a sentence", async ({ page }) => {
  await page.route("**/api/plans/river", (r) => r.fulfill({ json: { ...DATA, plans: [], warnings: ["The wiki has no folder of plans."] } }));
  await page.goto("/plans/river");
  await expect(page.locator(".rv h1")).toHaveText("No plans to draw");
  await expect(page.locator(".rv-note")).toHaveText("The wiki has no folder of plans.");
  await expect(page.locator("#rvBody")).toBeHidden();
});
