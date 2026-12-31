/**
 * THE MAP of a wiki's pages (`/wiki/map`, `src/dashboard/views/page-map/`) in a browser. The unit tests beside those files
 * hold what is drawn where; here is what only a browser shows:
 *
 *  1. **A click on a dot of the canvas** opens the right page's card, and Back takes away one choice at a time.
 *  2. **The keyboard** reaches a page without the canvas.
 *  3. **A phone:** one finger moves the map and two zoom it, and the page itself stays.
 *  4. **The count** of openings is sent once, and not by a tester, also when the tester comes back.
 *  5. **The way in** is there with the map's file and only then: in the menu, the find box and the wiki's start view.
 *
 * Two instances of its own: one whose first wiki is the made-up harbour wiki with a map (`page-map-harbour-fixture.ts`), and one
 * whose first wiki has none. No model calls; nothing leaves the process.
 */
import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
import { harbourMap, HUB, LONE, NORWEGIAN, TWINS } from "../src/wiki/work-map/page-map-harbour-fixture.ts";
import { PALETTES } from "../src/dashboard/views/components/palettes.ts";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";

const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const BASE = `http://127.0.0.1:${e2ePort("wiki-page-map")}`, BARE = `http://127.0.0.1:${e2ePort("wiki-page-map/bare")}`;
const MAP = `${BASE}/wiki/map?wiki=harbour`;
const { map, pages } = harbourMap(new Date().toLocaleDateString("sv", { timeZone: "Europe/Oslo" }));
const servers: ChildProcess[] = [], temp: string[] = [];
let logDir = "";

async function boot(name: "wiki-page-map" | "wiki-page-map/bare", wikis: [string, string][], bots: string): Promise<void> {
  const port = e2ePort(name);
  await assertPortFree(port);
  const server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env, ...e2eEnv(),
      DATABASE_URL: TEST_DB, DASHBOARD_PORT: String(port), DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: wikis.map(([n, r]) => `${n}=${r}`).join(","), WIKI_PAGE_MAP_LOG_DIR: logDir, MUNINN_BOTS_DIR: bots,
    },
    stdio: "ignore",
  });
  servers.push(server);
  await waitForOwnServer(server, `http://127.0.0.1:${port}/api/live`);
}

test.beforeAll(async () => {
  const dir = async (name: string) => { const d = await mkdtemp(path.join(tmpdir(), `muninn-e2e-map-${name}-`)); temp.push(d); return d; };
  const harbour = await dir("harbour"), bare = await dir("bare"), bots = await dir("bots");
  for (const folder of ["sources", "concepts"]) await mkdir(path.join(harbour, folder));
  const list = (name: string, some: string[]) => (some.length ? [`${name}: [${some.join(", ")}]`] : []);
  await Promise.all(pages.map((p) => writeFile(path.join(harbour, p.path), ["---", `title: "${p.title}"`, `created: ${p.day}`, ...list("aliases", p.names), ...list("tags", p.tags), "---", "", p.first, "", ...p.links.map((to) => `[[${to.split("/")[1]!.replace(".md", "")}]]`), ""].join("\n"))));
  await writeFile(path.join(harbour, ".page-map.json"), JSON.stringify(map));
  await writeFile(path.join(harbour, "sources", "not-yet.md"), "---\ntitle: Not yet\n---\n\nIt has no place.\n");
  await writeFile(path.join(bare, "index.md"), "# Bare\n");
  await mkdir(path.join(bots, "e2e-map-bot"));
  await writeFile(path.join(bots, "e2e-map-bot", "CLAUDE.md"), "# throwaway e2e bot, no wiki\n");
  logDir = await dir("log");
  await boot("wiki-page-map", [["harbour", harbour], ["bare", bare]], bots);
  await boot("wiki-page-map/bare", [["bare", bare], ["harbour", harbour]], bots);
});
test.afterAll(async () => {
  for (const s of servers) s.kill("SIGTERM");
  await Promise.all(temp.map((d) => rm(d, { recursive: true, force: true })));
});

let errors: string[];
test.beforeEach(({ page }) => {
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

const drawn = (page: Page) => page.waitForFunction(() => (window.__pageMap?.ms.length ?? 0) > 0);
const open = async (page: Page, url = MAP) => {
  await page.goto(url);
  await drawn(page);
};
const card = (page: Page) => page.locator("#mapCard");
const view = (page: Page) => page.evaluate(() => window.__pageMap!.view());
const hash = (page: Page) => page.evaluate(() => new URLSearchParams(location.hash.slice(1)).toString());
/** The map stands still, and the address has what it shows. */
const still = async (page: Page) => {
  let last = "";
  await expect.poll(async () => { const now = JSON.stringify([await view(page), await hash(page)]), same = now === last; last = now; return same; }, { intervals: [300] }).toBe(true);
};
/** Where a page's dot is in the window. */
const dot = (page: Page, rel: string) => page.evaluate((rel) => {
  const m = window.__pageMap!, f = m.frame(), v = m.view(), at = m.map.byPath.get(rel)!.at, r = document.getElementById("mapCanvas")!.getBoundingClientRect();
  return { x: r.left + (f.left + f.w - f.right) / 2 + (at[0] - v.x) * v.k, y: r.top + (f.top + f.h - f.bottom) / 2 - (at[1] - v.y) * v.k };
}, rel);
/** Stand so close to a page that it is alone, a little beside the middle. */
const standAt = async (page: Page, rel: string) => {
  await page.evaluate((rel) => { const m = window.__pageMap!, [x, y] = m.map.byPath.get(rel)!.at; m.look({ x: x + 0.05, y: y + 0.05, k: 4 * 390 }); }, rel);
  return dot(page, rel);
};
/** How many colours the drawing has on a coarse grid. */
const colours = (page: Page) => page.evaluate(() => {
  const c = document.getElementById("mapCanvas") as HTMLCanvasElement, d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data, seen = new Set<number>();
  for (let i = 0; i < d.length; i += 4 * 97) seen.add((d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!);
  return seen.size;
});

test("the map comes with every area, the new pages and how it is made", async ({ page }) => {
  await open(page);
  expect(await page.evaluate(() => new Set(window.__pageMap!.names().flatMap((n) => ("area" in n.of ? [n.of.area.name] : []))).size)).toBe(map.areas.length);
  expect(await colours(page)).toBeGreaterThan(20);
  await expect(page.locator("#mapLead")).toHaveText(`${pages.length} pages in the harbour wiki, 13 of them new.`);
  await expect(page.locator("#mapWaiting")).toHaveText("1 page gets its place tonight.");
  await expect(page.locator("#mapMade")).toContainText("Claude gave 12 of the 30 names. The last page was placed on ");
  await expect(page.locator("#mapList .pm-new")).toHaveCount(13);
  await expect(page.locator(`#mapList .pm-new a[href$="${encodeURIComponent(LONE)}"]`)).toHaveText("Read");
  await page.getByRole("button", { name: "Areas", exact: true }).click();
  await expect(page.locator("#mapList [data-area]")).toHaveCount(map.areas.length);
  // No scroll bar of the page's own.
  expect(await page.evaluate(() => [document.documentElement.scrollHeight - innerHeight, document.documentElement.scrollWidth - innerWidth])).toEqual([0, 0]);
});

test("a click on a page opens its card, and the link opens the page in the reader", async ({ page }) => {
  await open(page);
  const at = await standAt(page, LONE);
  await page.mouse.click(at.x + 3, at.y - 3);
  await expect(card(page).locator("h2")).toHaveText("The lone buoy");
  await expect(card(page)).toContainText("The lone buoy is a page about the harbour.");
  await expect(card(page).locator(".pm-list [data-page]")).toHaveCount(5);
  await card(page).getByRole("link", { name: "Open in the wiki" }).click();
  await expect(page.locator(".wiki-article-head h1")).toHaveText("The lone buoy");
  await page.goBack();
  await expect(card(page).locator("h2")).toHaveText("The lone buoy");
});

test("Back takes away one choice at a time, and a reload comes back to the same view", async ({ page }) => {
  await open(page);
  const whole = await view(page);
  await page.getByRole("button", { name: "Areas", exact: true }).click();
  await page.locator('#mapList [data-area="a4"]').click();
  await expect(card(page).locator("h2")).toHaveText("Bread");
  await still(page);
  const area = await view(page);
  expect(area.k).toBeGreaterThan(whole.k * 1.5);
  await card(page).locator(".pm-list [data-page]").first().click();
  await expect(card(page).locator("h2")).not.toHaveText("Bread");
  const subject = await card(page).locator("h2").innerText();
  await still(page);
  // The map moved by hand is no choice.
  await page.mouse.move(900, 600);
  await page.mouse.down();
  await page.mouse.move(820, 560, { steps: 4 });
  await page.waitForTimeout(80);
  await page.mouse.up();
  await still(page);
  await card(page).locator(".pm-list [data-page]").first().click();
  await expect(card(page).locator("h2")).not.toHaveText(subject);
  await still(page);

  const here = await view(page), title = await card(page).locator("h2").innerText();
  await page.reload();
  await drawn(page);
  await expect(card(page).locator("h2")).toHaveText(title);
  const again = await view(page);
  expect(Math.hypot(again.x - here.x, again.y - here.y)).toBeLessThan(0.002);
  expect(again.k / here.k).toBeCloseTo(1, 1);

  await page.goBack();
  await expect(card(page).locator("h2")).toHaveText(subject);
  await page.goBack();
  await expect(card(page).locator("h2")).toHaveText("Bread");
  expect((await view(page)).k / area.k).toBeCloseTo(1, 1);
  await page.goBack();
  await expect(card(page)).toBeHidden();
  expect((await view(page)).k / whole.k).toBeCloseTo(1, 1);
  await expect(page.getByRole("button", { name: "Areas", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("with the keyboard only: search, open, close, and read every page of an area", async ({ page }) => {
  await open(page);
  for (let i = 0; i < 60 && !(await page.locator("#mapFind").evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(page.locator("#mapFind")).toBeFocused();
  await page.keyboard.type("kjokkengarden");
  await expect(page.locator("#mapHitsSaid")).toHaveText("1 page on the map");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#mapHits button").first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(card(page).locator("h2")).toHaveText("Kjøkkengården på øya");
  await expect(card(page).locator("h2")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card(page)).toBeHidden();
  await expect(page.locator("#mapHits button").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#mapFind")).toHaveValue("");
  await expect(page.locator("#mapHits")).toBeHidden();

  await page.locator('[data-tab="areas"]').focus();
  await page.keyboard.press("Enter");
  await page.locator('#mapList [data-area="a11"]').focus();
  await page.keyboard.press("Enter");
  await expect(card(page).locator("h2")).toBeFocused();
  await card(page).locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(card(page).locator(".pm-all [data-page]")).toHaveCount(27);
  await card(page).locator(`.pm-all [data-page="${TWINS[1]}"]`).focus();
  await page.keyboard.press("Enter");
  await expect(card(page).locator("h2")).toHaveText("Twin two");
  // On the map itself the arrows move it, and Enter opens what is in the middle.
  await page.keyboard.press("Escape");
  await standAt(page, LONE);
  await page.locator("#mapCanvas").focus();
  const from = await view(page);
  await page.keyboard.press("ArrowLeft");
  expect((await view(page)).x).toBeLessThan(from.x);
  await page.evaluate((rel) => { const m = window.__pageMap!, [x, y] = m.map.byPath.get(rel)!.at; m.look({ x, y, k: 4 * 390 }); }, LONE);
  await page.keyboard.press("Enter");
  await expect(card(page).locator("h2")).toHaveText("The lone buoy");
});

test("each look has its own land, and a change of look draws the map again", async ({ page }) => {
  await open(page);
  // The sea beside the map and the land in the middle of it.
  const ground = () => page.evaluate(() => { const c = document.getElementById("mapCanvas") as HTMLCanvasElement, cx = c.getContext("2d")!; return [[c.width - 9, c.height * 0.4], [c.width * 0.6, c.height * 0.5]].map(([x, y]) => [...cx.getImageData(x!, y!, 1, 1).data].join()).join(" "); });
  const seen = new Set<string>();
  let before = "";
  for (const { id, base } of [{ id: "light", base: "light" }, { id: "dark", base: "dark" }, ...PALETTES]) {
    await page.evaluate(({ id, base }) => { const d = document.documentElement.dataset; d.theme = base; if (id === base) delete d.palette; else d.palette = id; }, { id, base });
    await expect.poll(ground).not.toBe(before);
    if (!before) await page.waitForTimeout(100);
    seen.add((before = await ground()));
  }
  expect(seen.size).toBe(4);
  expect(PALETTES).toHaveLength(2);
});

test("a wiki with no map says so and has a way back, and one that does not read may be tried again", async ({ page }) => {
  const res = await page.goto(`${BASE}/wiki/map?wiki=bare`);
  expect(res!.status()).toBe(404);
  await expect(page.locator("main")).toContainText("This wiki has no map.");
  await page.getByRole("link", { name: "Back to the wiki" }).click();
  await expect(page).toHaveURL(`${BASE}/wiki?wiki=bare`);

  let asked = 0;
  await page.route("**/api/wiki/page-map?*", (r) => (asked++, r.fulfill({ status: 503, json: { error: "The map of this wiki cannot be read." } })));
  await page.clock.install();
  await page.goto(MAP);
  await expect(page.locator("#mapSaid")).toContainText("The map of this wiki cannot be read.");
  await page.clock.runFor(10_000);
  expect(asked).toBe(1);
  await page.unroute("**/api/wiki/page-map?*");
  await page.getByRole("button", { name: "Try again" }).click();
  await drawn(page);
});

test("while the wiki is still being read the page says so and asks again by itself, for a minute at most", async ({ page }) => {
  let asked = 0, until = 3;
  await page.route("**/api/wiki/page-map?*", (r) => (++asked < until ? r.fulfill({ status: 503, json: { error: "The wiki took too long to read.", loading: true } }) : r.continue()));
  await page.clock.install();
  await page.goto(MAP);
  await expect(page.locator("#mapSaid")).toHaveText("The wiki is being read. The map comes by itself in a moment.");
  expect(asked).toBe(1);
  await page.clock.runFor(2_000);
  await expect.poll(() => asked).toBe(2);
  await expect(page.locator("#mapSaid")).toBeVisible();
  await page.clock.runFor(2_000);
  await drawn(page);
  await expect(page.locator("#mapSaid")).toHaveCount(0);

  [asked, until] = [0, Infinity];
  await page.goto("about:blank");
  await page.goto(MAP);
  for (let n = 1; n <= 31; n++) {
    await expect.poll(() => asked).toBe(n);
    await page.clock.runFor(2_000);
    await page.evaluate(() => 0);
  }
  await expect(page.locator("#mapSaid")).toContainText("The wiki took too long to read.");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await page.clock.runFor(10_000);
  expect(asked).toBe(31);
});

/** The page's own scroll and zoom. */
const pageStands = (page: Page) => page.evaluate(() => [scrollX, scrollY, visualViewport!.scale, visualViewport!.offsetLeft, visualViewport!.offsetTop]);

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("one finger moves the map and two zoom it, and the page stays", async ({ page }) => {
    await open(page);
    const cdp = await page.context().newCDPSession(page), stands = await pageStands(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", ...at: [number, number][]) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at.map(([x, y], id) => ({ x, y, id })) });
    await touch("touchStart", [200, 420]);
    for (let i = 1; i <= 8; i++) await touch("touchMove", [200 + i * 6, 420 + i * 10]);
    await page.waitForTimeout(100);
    const was = await page.evaluate(() => window.__pageMap!.whole());
    await touch("touchEnd");
    const one = await view(page);
    // 48 to the right and 80 down on the screen: the middle is now to the left and higher up.
    expect((was.x - one.x) * one.k).toBeCloseTo(48, 0);
    expect((one.y - was.y) * one.k).toBeCloseTo(80, 0);
    expect(one.k).toBe(was.k);
    expect(await pageStands(page)).toEqual(stands);

    // Both fingers move: from 60 to 180 px apart, about a middle that stays.
    const at = () => page.evaluate(() => { const m = window.__pageMap!, f = m.frame(), v = m.view(), r = document.getElementById("mapCanvas")!.getBoundingClientRect(); return [v.x + (200 - r.left - (f.left + f.w - f.right) / 2) / v.k, v.y - (420 - r.top - (f.top + f.h - f.bottom) / 2) / v.k]; });
    const under = await at();
    await touch("touchStart", [170, 420], [230, 420]);
    for (let i = 1; i <= 10; i++) await touch("touchMove", [170 - i * 6, 420], [230 + i * 6, 420]);
    await touch("touchEnd");
    expect((await view(page)).k / one.k).toBeCloseTo(3, 1);
    const after = await at();
    expect(Math.hypot(after[0]! - under[0]!, after[1]! - under[1]!)).toBeLessThan(0.01);
    expect(await pageStands(page)).toEqual(stands);
    await expect(card(page)).toBeHidden();
  });

  test("a tap beside a lone page opens it, one between two goes nearer, and with one hand one finds, opens and goes back", async ({ page }) => {
    await open(page);
    const at = await standAt(page, LONE);
    await page.touchscreen.tap(at.x + 6, at.y);
    await expect(card(page).locator("h2")).toHaveText("The lone buoy");
    await card(page).getByRole("button", { name: "Close the card" }).tap();
    await expect(card(page)).toBeHidden();
    const twin = await standAt(page, TWINS[0]);
    const k = (await view(page)).k;
    await page.touchscreen.tap(twin.x + 3, twin.y);
    await still(page);
    expect((await view(page)).k).toBeGreaterThan(k * 2);
    await expect(card(page)).toBeHidden();

    await page.locator("#mapFind").tap();
    await page.keyboard.type("long quay");
    await page.locator("#mapHits button").first().tap();
    await expect(card(page).locator("h2")).toHaveText("The long quay");
    await expect(page.locator("#mapHits")).toBeHidden();
    // The dot is seen above the card.
    await still(page);
    const box = (await card(page).boundingBox())!, hub = await dot(page, HUB);
    expect(hub.y).toBeLessThan(box.y);
    expect(hub.y).toBeGreaterThan(130);
    // No text of the card runs in under its button.
    const under = () => card(page).evaluate((c) => { const x = c.querySelector(".pm-close")!.getBoundingClientRect(), r = document.createRange(); return [...c.querySelectorAll("h2, p")].filter((n) => (r.selectNodeContents(n), [...r.getClientRects()].some((b) => b.right > x.left && b.left < x.right && b.top < x.bottom && b.bottom > x.top))).length; });
    expect(await under()).toBe(0);
    const go = card(page).getByRole("link", { name: "Open in the wiki" });
    expect((await go.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await go.tap();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("The long quay");
    await page.goBack();
    await expect(card(page).locator("h2")).toHaveText("The long quay");

    await card(page).locator('[data-area="a0"]').tap();
    await expect(card(page).locator("h2")).toHaveText("Boats and ferries");
    expect(await under()).toBe(0);
    await page.goBack();
    await expect(card(page).locator("h2")).toHaveText("The long quay");

    // The lists cover the map, and a page in them opens on it.
    await page.goBack();
    await page.getByRole("button", { name: "Lists" }).tap();
    await page.locator('[data-tab="new"]').tap();
    await page.locator(`#mapList [data-page="${LONE}"]`).tap();
    await expect(card(page).locator("h2")).toHaveText("The lone buoy");
    await expect(page.locator("#mapList")).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  });
});

test("an opening is counted once, and a tester's not, also when the tester has been away", async ({ browser }) => {
  const lines = async () => (await readFile(path.join(logDir, "opened.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { wiki: string }).wiki);
  /** A tab, as a person's or as a driven browser's, and what it sends. */
  const tab = async (driven: boolean) => {
    const context = await browser.newContext(), page = await context.newPage(), sent: string[] = [];
    if (!driven) await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
    page.on("request", (r) => { if (r.url().endsWith("/page-map/opened")) sent.push(r.postData() ?? ""); });
    return { page, sent, end: () => context.close() };
  };
  const person = await tab(false), counted = person.page.waitForResponse((r) => r.url().endsWith("/page-map/opened"));
  await open(person.page);
  expect((await counted).status()).toBe(204);
  await person.page.locator('[data-tab="areas"]').click();
  await person.page.locator('#mapList [data-area="a4"]').click();
  await still(person.page);
  expect(person.sent).toEqual(['{"wiki":"harbour"}']);
  expect(await lines()).toEqual(["harbour"]);
  await person.end();

  const tester = await tab(false);
  await open(tester.page, `${MAP}&count=off`);
  await tester.page.goto(`${BASE}/plans`);
  await tester.page.locator(".nav-more > summary").click();
  await tester.page.locator('.nav-more a[href^="/wiki/map"]').click();
  await expect(tester.page).toHaveURL(/\/wiki\/map(?!.*count)/);
  await drawn(tester.page);
  await tester.page.waitForTimeout(300);
  const driven = await tab(true);
  await open(driven.page);
  await driven.page.waitForTimeout(300);
  expect([tester.sent, driven.sent, await lines()]).toEqual([[], [], ["harbour"]]);
  await tester.end();
  await driven.end();
});

test("the menu, the find box and the wiki's start view lead to the map where the wiki has one, and only there", async ({ page }) => {
  await page.route((u) => u.hostname !== "127.0.0.1", (r) => r.abort());
  const own = (q: string) => page.locator("#wikiFindList .wiki-find-row", { hasText: q });
  await page.goto(`${BASE}/plans`);
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator("#wikiFindInput").fill("kart");
  await expect(own("Map")).toHaveCount(1);
  await expect(own("Graph")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/wiki\/map/);
  await drawn(page);
  await expect(page.locator('.nav-row > [aria-current="page"]')).toHaveText("Map");

  await page.goto(`${BASE}/wiki?wiki=harbour`);
  await expect(page.locator('.wiki-tab[data-tab="atlas"]')).toBeVisible();
  await page.locator("a.wiki-tab", { hasText: "Map" }).click();
  await expect(page).toHaveURL(MAP);
  await drawn(page);

  await page.goto(`${BASE}/wiki?wiki=bare`);
  await expect(page.locator('.wiki-tab[data-tab="atlas"]')).toBeVisible();
  await expect(page.locator("a.wiki-tab")).toHaveCount(0);

  await page.goto(`${BARE}/plans`);
  await expect(page.locator('.nav-more a[href="/graph"]')).toHaveCount(1);
  await expect(page.locator('a[href^="/wiki/map"]')).toHaveCount(0);
  // Its map is still there for who asks for it, and then the menu marks the wiki.
  await page.goto(`${BARE}/wiki/map?wiki=harbour`);
  await drawn(page);
  await expect(page.locator('.nav-row > [aria-current="page"]')).toHaveText("Wiki");
});

test("the header holds with one row more in the menu, from 360 to 1600 px", async ({ page }) => {
  await open(page);
  for (const width of [360, 390, 700, 820, 900, 1100, 1241, 1400, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const menu = page.locator("body > header details.nav-dropdown > summary").filter({ visible: true });
    await menu.click();
    const bad = await page.evaluate(() => {
      const header = document.querySelector("body > header")!, bad: string[] = [];
      if (header.getBoundingClientRect().height !== 49) bad.push(`the header is ${header.getBoundingClientRect().height} px`);
      if (document.documentElement.scrollWidth > innerWidth) bad.push("the page is wider than the window");
      const links = [...document.querySelectorAll<HTMLElement>("body > header :is(a, button, summary)")].filter((n) => n.checkVisibility());
      if (!links.some((n) => n.getAttribute("href") === "/wiki/map")) bad.push("there is no map");
      for (const n of links) {
        n.scrollIntoView({ block: "nearest" });
        const r = n.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 14));
        if (r.left < 0 || r.right > innerWidth || n.scrollWidth > n.clientWidth + 1) bad.push(`«${n.textContent}» is cut`);
        if (!hit || !n.contains(hit)) bad.push(`«${n.textContent}» is covered`);
      }
      return bad;
    });
    expect([width, bad]).toEqual([width, []]);
    await page.keyboard.press("Escape");
  }
});
