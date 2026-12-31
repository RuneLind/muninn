/**
 * The header and its menu (`src/dashboard/views/components/site-nav.ts`) as a browser lays it out: its height at every width
 * on every page, that nothing in it is cut or covered, and that each link in the open menu can be pressed. The pages come
 * from the config's own server, and the map from one whose first wiki has one; headers no page of its has (nine bots, role `user`, a long text of what goes on) are made
 * up here. Which links there are: `site-nav.test.ts`.
 */
import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { agentStatusHtml, agentStatusStyles } from "../src/dashboard/views/components/agent-status-ui.ts";
import { botSelectorHtml, botSelectorStyles } from "../src/dashboard/views/components/bot-selector.ts";
import { connectionStatusHtml, connectionStyles } from "../src/dashboard/views/components/connection.ts";
import { PALETTES } from "../src/dashboard/views/components/palettes.ts";
import { LAST_WIKI_KEY } from "../src/dashboard/views/components/wiki-home.ts";
import { SHARED_STYLES, renderNav } from "../src/dashboard/views/shared-styles.ts";
import { TEST_DATABASE_URL } from "../src/test/test-db-url.ts";
import { e2eEnv } from "./e2e-env.ts";
import { writeGardenWiki } from "./garden-wiki.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";

const MAP = "/wiki/map", MAP_SERVER = `http://localhost:${e2ePort("site-nav/map")}`;
/** The shared server has the wikis of the machine it is on, so whether it has a map is not known. */
const addressOf = (page: string) => (page === MAP ? MAP_SERVER + MAP : page);
let server: ChildProcess | undefined, temp = "";
test.beforeAll(async () => {
  temp = await mkdtemp(path.join(tmpdir(), "muninn-e2e-nav-"));
  const garden = path.join(temp, "garden"), bots = path.join(temp, "bots"), port = e2ePort("site-nav/map");
  await writeGardenWiki(garden);
  await mkdir(path.join(bots, "e2e-nav-bot"), { recursive: true });
  await writeFile(path.join(bots, "e2e-nav-bot", "CLAUDE.md"), "# throwaway e2e bot, no wiki\n");
  await assertPortFree(port);
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: path.resolve(new URL(".", import.meta.url).pathname, ".."),
    env: {
      ...process.env, ...e2eEnv(),
      DATABASE_URL: TEST_DATABASE_URL, DASHBOARD_PORT: String(port), DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false",
      WIKI_DIR: "", WIKI_EXTRA: `garden=${garden}`, MUNINN_BOTS_DIR: bots,
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `http://127.0.0.1:${port}/api/live`);
});
test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (temp) await rm(temp, { recursive: true, force: true });
});

const WIDTHS = [320, 360, 390, 900, 901, 1099, 1100, 1399, 1400, 1440];
/** Letters are wider on some machines. */
const SPACINGS = [0, 0.6];
/** These fill the screen, and scroll inside. */
const FULL = ["/wiki", "/chat", "/graph", "/mcp-debug", MAP];
const button = (page: Page) => page.locator("body > header details.nav-dropdown > summary").filter({ visible: true });
const openMenus = (page: Page) => page.locator("details.nav-dropdown[open]");
/** The page hears of a new width with the next frame, and closes an open menu then. */
const resize = async (page: Page, width: number, height = 844) => {
  await page.setViewportSize({ width, height });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
};
const SPACED = "* { letter-spacing: var(--test-spacing, 0px) !important; }";
const spaced = (page: Page) => page.addStyleTag({ content: SPACED });
const space = (page: Page, px: number) => page.evaluate((v) => document.documentElement.style.setProperty("--test-spacing", `${v}px`), px);

/** What is wrong with the closed header at this width. `few` is role `user`'s, whose bots are in the row from 601 px. */
const faults = (page: Page, width: number, few = false) => page.evaluate(({ width, few, full }) => {
  const header = document.querySelector<HTMLElement>("body > header")!, h = header.getBoundingClientRect(), bad: string[] = [];
  const bots = header.querySelector(".bot-selector")?.getBoundingClientRect();
  const wanted = bots && width < (few ? 601 : 1400) ? 89 : 49, token = getComputedStyle(document.documentElement).getPropertyValue("--header-h").trim();
  if (h.height !== wanted || token !== `${wanted}px`) bad.push(`the header is ${h.height} px, --header-h ${token}, wanted ${wanted}`);
  if (full && document.documentElement.scrollHeight > innerHeight) bad.push(`the page is ${document.documentElement.scrollHeight - innerHeight} px higher than the screen`);
  if (width < 1100 && header.querySelector(".agent-status")?.checkVisibility()) bad.push("what goes on is shown");
  // Where one sees only a dot, a screen reader still gets the words.
  if (header.querySelector(".status > span")?.checkVisibility({ visibilityProperty: true }) === false) bad.push("the connection has no words");
  // With or without links, bots and a menu, the last thing stands at the right end.
  const end = h.right - parseFloat(getComputedStyle(header).paddingRight), last = Math.max(...[...header.querySelectorAll(".theme-toggle, .nav-menu > summary")].map((n) => n.getBoundingClientRect().right));
  if (Math.abs(end - last) > 1) bad.push(`the header's right end is ${end}, the last thing in it ends at ${last}`);
  // The mark of the page one is on does not lift its word off the line of the others.
  const words = [...header.querySelectorAll(".nav-row .nav-link")].filter((n) => n.checkVisibility()).map((n) => { const r = document.createRange(); r.selectNode(n.firstChild!); return r.getBoundingClientRect().top; });
  if (Math.max(...words) - Math.min(...words) > 0.5) bad.push(`the words of the links stand at ${words.join(", ")}`);
  const seen = [...header.querySelectorAll<HTMLElement>("h1, a, button, summary, .status, .status-dot, .agent-status")].filter((n) => n.checkVisibility());
  for (const n of seen) {
    const r = n.getBoundingClientRect(), pill = n.matches(".bot-pill"), name = n.textContent!.trim().slice(0, 20) || n.className;
    // What of a bot stands outside its own row is reached by pushing the row sideways.
    const [from, to] = pill ? [Math.max(r.left, bots!.left), Math.min(r.right, bots!.right)] : [r.left, r.right];
    if (pill && to - from < 8) continue;
    const hit = document.elementFromPoint((from + to) / 2, r.top + r.height / 2);
    if (from < 0 || to > width || r.top < 0 || r.bottom > h.bottom) bad.push(`«${name}» is off the header`);
    if (!hit || !n.contains(hit)) bad.push(`«${name}» lies under ${hit?.className || hit?.tagName}`);
    if (!n.matches(".agent-status, .status") && n.scrollWidth > n.clientWidth + 1) bad.push(`«${name}» is cut`);
    if (width <= 900 && n.matches("a, button, summary") && !pill && r.height < 44) bad.push(`«${name}» is ${r.height} px high`);
  }
  return bad.map((b) => `${width} px: ${b}`);
}, { width, few, full: FULL.includes(new URL(page.url()).pathname) });

const everywhere = async (page: Page, few = false) => {
  const found: string[] = [];
  for (const px of SPACINGS) {
    await space(page, px);
    for (const width of [...WIDTHS, ...(few ? [600, 601] : [])]) {
      await resize(page, width);
      found.push(...(await faults(page, width, few)).map((f) => `letters +${px}, ${f}`));
    }
  }
  return found;
};

/** What is wrong with the menu once it is open: where it hangs, and whether a click on the middle of each link lands on it. */
const menuFaults = (page: Page, width: number) => button(page).evaluate((b, width) => {
  const panel = b.nextElementSibling as HTMLElement, p = panel.getBoundingClientRect(), at = b.getBoundingClientRect(), bad: string[] = [], links = [...panel.querySelectorAll("a")];
  if (links.length < 14) bad.push(`only ${links.length} links`);
  if (panel.scrollWidth > panel.clientWidth) bad.push("must be pushed sideways");
  if (p.left < 0 || p.right > width || p.bottom > innerHeight) bad.push(`is off the screen: ${p.left} to ${p.right}, down to ${p.bottom}`);
  if (width <= 900 && p.width !== width) bad.push(`is ${p.width} px wide`);
  if (!getComputedStyle(panel).backgroundColor.startsWith("rgb(")) bad.push("lets one see what is under it");
  // Where every page is served the row has room for all the groups.
  if (width > 900 && new Set([...panel.children].map((g) => g.getBoundingClientRect().top)).size > 1) bad.push("has its groups under each other");
  if (width > 900 && (Math.abs(p.right - at.right) > 1 || p.top < at.bottom - 1 || p.top > 49)) bad.push(`does not hang at its button: ${p.right}, ${p.top} at ${at.right}, ${at.bottom}`);
  for (const a of links) {
    a.scrollIntoView({ block: "nearest" });
    const r = a.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit || !a.contains(hit)) bad.push(`«${a.textContent}» lies under ${hit?.className || hit?.tagName}`);
    if (a.scrollWidth > a.clientWidth) bad.push(`«${a.textContent}» is cut`);
    if (width <= 900 && r.height < 44) bad.push(`«${a.textContent}» is ${r.height} px high`);
  }
  panel.scrollTop = 0;
  return bad.map((x) => `the menu at ${width} px ${x}`);
}, width);

/** Every page of the menu, and `/status`, which this instance has under `/`. Not `/benchmark`: it reads a table that
 *  `db/init.sql` does not make, so on a new database it is an error without a header. */
const PAGES = ["/", "/status", "/wiki", "/chat", "/summaries", "/search/slides", "/research", "/search", "/plans", "/agents", "/traces", "/logs", "/usage",
  "/wiki/gardener", "/summaries/discover", MAP, "/graph", "/answer-checks", "/models", "/indexing", "/summaries/prompts", "/jira", "/serena", "/mcp-debug"];

test("the pages below are the menu's own", async ({ page }) => {
  const listed = async (address: string) => {
    await page.goto(address);
    return page.locator(".nav-sheet a").evaluateAll((all) => all.map((a) => a.getAttribute("href")!.split("?")[0]!));
  };
  const all = [...PAGES, "/benchmark"].toSorted();
  expect([...new Set([...await listed(`${MAP_SERVER}/plans`), "/status"])].toSorted()).toEqual(all);
  expect([...new Set([...await listed("/plans"), "/status", MAP])].toSorted()).toEqual(all);
});

for (let at = 0; at < PAGES.length; at += 6) {
  const some = PAGES.slice(at, at + 6);
  test(`one row, whole at every width: ${some.join(" ")}`, async ({ context }) => {
    // The header needs nothing from another server, and a page must not wait for one.
    await context.route((url) => url.hostname !== "localhost", (r) => r.abort());
    const found = await Promise.all(some.map(async (path) => {
      const page = await context.newPage();
      await page.goto(addressOf(path), { waitUntil: "domcontentloaded" });
      await spaced(page);
      const bad = await everywhere(page);
      await space(page, 0.6);
      for (const width of [360, 900, 901, 1100, 1440]) {
        await resize(page, width);
        await button(page).click();
        bad.push(...await menuFaults(page, width));
        await page.keyboard.press("Escape");
      }
      return bad.map((b) => `${path}, ${b}`);
    }));
    expect(found.flat()).toEqual([]);
  });
}

test("a page that fills the screen ends where the screen does, with a header of 49 px, of 89 and with none", async ({ page }) => {
  await page.route((url) => url.hostname !== "localhost", (r) => r.abort());
  for (const [path, what, headers] of [["/status#users", ".md-layout", [49, 89, 0]], ["/plans", ".pb-col", [49, 49, 0]], ["/wiki", ".wiki-layout", [49, 49, 0]], ["/graph", ".graph-container", [49, 49, 0]], ["/mcp-debug", ".mcp-layout", [49, 49, 0]], [MAP, "body > main", [49, 49, 0]]] as const) {
    await resize(page, 1440);
    await page.goto(addressOf(path), { waitUntil: "domcontentloaded" });
    // A column of the plans is as high as its cards, up to the screen's end.
    await page.addStyleTag({ content: '.pb-col::after { content: ""; flex: none; height: 2000px; }' });
    const box = page.locator(what).filter({ visible: true }).first();
    /** The header's height, and what is left of the screen beside it and the box. */
    const left = () => box.evaluate((n) => { const header = document.querySelector("body > header")!.getBoundingClientRect().height; return [header, innerHeight - header - n.getBoundingClientRect().height]; });
    const seen = [await left()];
    await resize(page, 1000);
    seen.push(await left());
    await page.keyboard.press("Shift+M");
    seen.push(await left());
    await page.keyboard.press("Shift+M");
    // `/status` and the board have something above the box, always as much.
    const rest = FULL.includes(path) ? 0 : seen[0]![1];
    expect([path, seen]).toEqual([path, headers.map((h) => [h, rest])]);
  }
});

/** The links and the button with the line of the current page under them. */
const lined = (page: Page) => page.locator("body > header .nav-row :is(a, summary)").filter({ visible: true }).evaluateAll((all) => all.filter((n) => getComputedStyle(n).borderBottomStyle !== "none").map((n) => n.textContent!.trim()));

const HOST = "http://header.test";
const BOTS = ["Harbour", "Meadow", "Lighthouse", "Orchard", "Quarry", "Windmill", "Tideline", "Granary"];
type Made = { bots?: number; chosen?: string; doing?: string } & Parameters<typeof renderNav>[1];
/** A page with nothing but this header on it. It has an address of its own: the scripts read the browser's storage. */
async function made(page: Page, { bots = 0, chosen = "All Bots", doing, ...options }: Made = {}, active: Parameters<typeof renderNav>[0] = "traces"): Promise<void> {
  await page.route(`${HOST}/**`, (r) => r.fulfill({ contentType: "text/html", body: "<!DOCTYPE html>" }));
  await page.goto(`${HOST}/`);
  const names = ["All Bots", ...BOTS].slice(0, bots);
  const pills = botSelectorHtml().replace(/<button[\s\S]*<\/button>/, names.map((n, i) => `<button class="bot-pill${n === chosen ? " active" : ""}" data-bot="${i ? n : ""}">${n}</button>`).join(""));
  const status = agentStatusHtml().replace('class="agent-status"', 'class="agent-status working"').replace("Idle", doing ?? "Idle");
  await page.setContent(`<!DOCTYPE html><html><head><style>${SHARED_STYLES}${connectionStyles()}${agentStatusStyles()}${botSelectorStyles()}${SPACED}</style></head><body>${
    renderNav(active, { headerLeftExtra: (doing === undefined ? "" : status) + (bots ? pills : ""), headerRight: doing === undefined ? "" : connectionStatusHtml(), ...options })
  }<main style="padding: 700px 20px 20px"><button id="below">Below</button></main></body></html>`);
}
const LONG = "read_a_page_of_the_parcel_service_rules_and_tariffs_for_2031";

test("headers no page here has: many bots, one, a long text of what goes on, role user, nais", async ({ page }) => {
  const cases: [string, Made, boolean?][] = [
    ["nine bots", { bots: 9 }], ["one bot", { bots: 1 }], ["nine bots and a long text", { bots: 9, doing: LONG }], ["a long text", { doing: LONG }],
    ["nais", { bots: 3, profile: "nais", doing: "Idle" }],
    ["role user", { bots: 3, profile: "nais", role: "user", doing: LONG }, true], ["role user with a quiz", { bots: 9, profile: "nais", role: "user", quizHref: "/wiki?quiz=1" }, true], ["role user with no links", { bots: 3, role: "user" }, true],
  ];
  const found: string[] = [];
  for (const [name, options, few] of cases) {
    await made(page, options);
    found.push(...(await everywhere(page, few)).map((f) => `${name}, ${f}`));
    // Role `user` has no menu, and its links stand in the row on a phone too.
    await resize(page, 360);
    expect([name, await button(page).count(), await page.locator("body > header a").filter({ visible: true }).count()]).toEqual([name, few ? 0 : 1, !few || !options.profile ? 0 : options.quizHref ? 3 : 2]);
  }
  expect(found).toEqual([]);
});

test("the groups of More stand side by side where the row has room, and in a short row the panel is not wider than it", async ({ page }) => {
  // No «Status» here, and letters as they are: its small line and wider letters both make the panel wider.
  await made(page);
  for (const width of [901, 1100, 1440]) {
    await resize(page, width);
    await button(page).click();
    expect(await menuFaults(page, width)).toEqual([]);
    await button(page).click();
  }
  await made(page, { profile: "nais" });
  for (const width of [901, 1440]) {
    await resize(page, width);
    await button(page).click();
    expect([width, await page.locator(".nav-more-panel").evaluate((n) => [n.children.length > 1, n.getBoundingClientRect().width <= n.closest(".nav-row")!.getBoundingClientRect().width, n.scrollWidth <= n.clientWidth])]).toEqual([width, [true, true, true]]);
    await button(page).click();
  }
});

test("to the right: what goes on, the bots, the connection, the theme; the bots stand still and each can be pushed into sight", async ({ page }) => {
  await resize(page, 1440);
  await made(page, { bots: 4, doing: "Idle" });
  const left = (what: string) => page.locator(what).first().evaluate((n) => n.getBoundingClientRect().left);
  const order = await Promise.all([".nav-more", ".agent-status", ".bot-selector", ".status", ".theme-toggle"].map((w) => left(`body > header ${w}`)));
  expect(order).toEqual(order.toSorted((a, b) => a - b));
  // A page gives its parts in this order too.
  for (const [path, parts] of [["/status", "agent-status,bot-selector,status"], ["/chat", "agent-status,bot-selector"]] as const) {
    const html = await (await page.request.get(path)).text();
    expect([path, [...html.slice(html.indexOf("<header>"), html.indexOf("</header>")).matchAll(/class="(agent-status|bot-selector|status)"/g)].map((m) => m[1]).join()]).toEqual([path, parts]);
  }
  const before = await left(".bot-pill");
  await page.locator("#agentPhase").evaluate((n, text) => { n.textContent = text; }, LONG);
  expect(Math.abs(await left(".bot-pill") - before)).toBeLessThan(1);
  // The text is cut with a sign, and no bot is.
  expect(await page.locator("#agentPhase").evaluate((n) => [n.scrollWidth > n.clientWidth, getComputedStyle(n).textOverflow])).toEqual([true, "ellipsis"]);
  await made(page, { bots: 9, doing: LONG });
  for (const width of [390, 1100, 1400]) {
    await resize(page, width);
    const last = page.locator(".bot-pill").last();
    await last.scrollIntoViewIfNeeded();
    expect([width, await last.evaluate((n) => { const r = n.getBoundingClientRect(); return n.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) && r.right <= innerWidth; })]).toEqual([width, true]);
  }
});

test("the page one is on: its own link from 1100 px, More up to 1099, its name beside the title up to 900", async ({ page }) => {
  await made(page);
  for (const [width, line, name] of [[1100, ["Traces"], 0], [1099, ["More"], 0], [901, ["More"], 0], [900, [], 1]] as const) {
    await resize(page, width);
    expect([width, await lined(page), await page.locator(".nav-here").filter({ visible: true }).count()]).toEqual([width, line, name]);
  }
  // One list at a time for a screen reader, with one page marked in it.
  const lists = page.getByRole("navigation", { name: "Main" });
  await expect(lists).toHaveCount(0);
  await button(page).click();
  await expect(lists).toHaveCount(1);
  await expect(lists.locator('[aria-current="page"]')).toHaveText("Tracesevery run, step by step");
  // More than its colour tells it from its neighbours.
  const look = (name: string) => lists.getByRole("link", { name }).evaluate((n) => { const s = getComputedStyle(n); return `${s.backgroundColor} ${s.fontWeight}`; });
  expect(await look("Traces")).not.toBe(await look("Agents"));
  await resize(page, 1440);
  await expect(lists).toHaveCount(1);
  await expect(lists.getByRole("link").and(page.locator('[aria-current="page"]'))).toHaveText(["Traces"]);
  // A name with no room ends in «…», which only a block can do.
  await made(page, {}, "prompts");
  await space(page, 0.6);
  await resize(page, 320);
  expect(await page.locator(".nav-here").evaluate((n) => [n.scrollWidth > n.clientWidth, getComputedStyle(n).textOverflow, getComputedStyle(n).display])).toEqual([true, "ellipsis", "block"]);
});

test("the arrow of More turns, and the open Menu has another ground", async ({ page }) => {
  await resize(page, 1000);
  await made(page, {}, "plans");
  /** Which way the drawn arrow points: 45 is down, -135 up. */
  const arrow = () => page.locator(".nav-caret").evaluate((n) => {
    const s = getComputedStyle(n), m = new DOMMatrix(s.transform);
    return [n.textContent, s.borderRightStyle, s.borderBottomStyle, parseFloat(s.width) >= 6, Math.round(Math.atan2(m.b, m.a) * 180 / Math.PI)];
  });
  const color = () => page.locator(".nav-caret").evaluate((n) => getComputedStyle(n).color);
  const before = await color();
  expect(await arrow()).toEqual(["", "solid", "solid", true, 45]);
  await button(page).click();
  await expect.poll(arrow).toEqual(["", "solid", "solid", true, -135]);
  // A colour that changes with the button's makes the arrow turn in jerks in Safari's engine.
  expect(await color()).toBe(before);
  await button(page).click();

  await resize(page, 390);
  const ground = () => button(page).evaluate((n) => getComputedStyle(n).backgroundColor);
  const closed = await ground();
  await button(page).click();
  expect(await ground()).not.toBe(closed);
});

test("forced colours take grounds and shadows, and one still sees the connection, the three bars, the open Menu and the page one is on", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await resize(page, 390);
  await made(page, { doing: "Idle" });
  // What is drawn with a border: how wide it is, and how wide the thing itself.
  const drawn = (what: string, side: "Top" | "Bottom" = "Top", pseudo?: string) => page.locator(what).evaluate((n, [side, pseudo]) => {
    const s = getComputedStyle(n, pseudo || null);
    return s[`border${side}Style` as "borderTopStyle"] === "solid" ? [parseFloat(s[`border${side}Width` as "borderTopWidth"]), parseFloat(s.width)] : "nothing";
  }, [side, pseudo ?? ""] as const);
  // The dot is a ring, and full once connected.
  expect(await drawn(".status-dot")).toEqual([2, 8]);
  await page.locator(".status-dot").evaluate((n) => n.classList.add("connected"));
  expect(await drawn(".status-dot")).toEqual([4, 8]);
  // The three bars of «Menu».
  expect([await drawn(".nav-bars"), await drawn(".nav-bars", "Top", "::after"), await drawn(".nav-bars", "Bottom")]).toEqual([[2, 16], [2, 16], [2, 16]]);
  expect(await drawn(".nav-menu > summary")).toBe("nothing");
  const closed = await button(page).boundingBox();
  await button(page).click();
  expect((await drawn(".nav-menu > summary"))[0]).toBe(1);
  // It takes the room it had: what stands beside it does not jump.
  expect(await button(page).boundingBox()).toEqual(closed);
  for (const [width, line] of [[1000, "More"], [1440, "Traces"]] as const) {
    await resize(page, width);
    expect([width, await lined(page)]).toEqual([width, [line]]);
  }
});

test("Tab goes through the header in the order of the eye, and each stop can be seen", async ({ page }) => {
  const user: Made = { profile: "nais", role: "user" };
  for (const [options, width, stops] of [
    [{}, 390, "Find a page ◐ Menu All Bots Harbour"], [{}, 1000, "Today Wiki Chat Summaries Slides Research Search Plans More Find a page ◐ All Bots Harbour"], [{}, 1440, "Today Wiki Chat Summaries Slides Research Search Plans Traces More All Bots Harbour Find a page ◐"],
    [user, 600, "Wiki Chat ◐ All Bots Harbour"], [user, 1000, "Wiki Chat All Bots Harbour ◐"],
  ] as const) {
    await made(page, { bots: 2, ...options });
    // This instance has no page for a day.
    const wanted = stops.replace("Today", "Dashboard");
    await resize(page, width);
    await page.locator("body > header h1").evaluate((n) => { n.tabIndex = -1; n.focus(); });
    const seen: string[] = [];
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press("Tab");
      const at = await page.evaluate(() => {
        const n = document.activeElement!, r = n.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return n.id === "below" ? null : `${n.textContent!.trim() || n.getAttribute("aria-label")}${n.contains(hit) && getComputedStyle(n).outlineWidth === "2px" ? "" : " (not seen)"}`;
      });
      if (at === null) break;
      seen.push(at);
    }
    expect([width, seen.join(" ")]).toEqual([width, wanted]);
  }
});

test("Tab out of an open menu closes it, so the focus is not under it; a focus() by script leaves it open", async ({ page }) => {
  await made(page, { bots: 3 });
  // The header looks at the focus in a timer that Tab starts; one started after it ends after it.
  const press = async (key: string) => { await page.keyboard.press(key); await page.evaluate(() => new Promise((r) => setTimeout(r))); };
  // Where the focus is, and what lies there.
  const at = () => page.evaluate(() => {
    const n = document.activeElement!, r = n.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return `${n.textContent!.trim() || n.getAttribute("aria-label")}${n.contains(hit) ? "" : " (not seen)"}`;
  });
  for (const [width, after, before] of [[390, "All Bots", "◐"], [1000, "Find a page", "Plans"]] as const) {
    await resize(page, width);
    const links = openMenus(page).locator(".nav-item");
    await button(page).press("Enter");
    // From link to link, and back to the button, it stays.
    await press("Tab");
    await expect(links.first()).toBeFocused();
    await expect(openMenus(page)).toHaveCount(1);
    await links.nth(-2).focus();
    await press("Tab");
    await expect(links.last()).toBeFocused();
    await press("Tab");
    await expect(openMenus(page), `Tab at ${width} px`).toHaveCount(0);
    expect([width, await at()]).toEqual([width, after]);

    await button(page).press("Enter");
    await links.first().focus();
    await press("Shift+Tab");
    await expect(button(page)).toBeFocused();
    await expect(openMenus(page)).toHaveCount(1);
    await press("Shift+Tab");
    await expect(openMenus(page), `Shift+Tab at ${width} px`).toHaveCount(0);
    expect([width, await at()]).toEqual([width, before]);

    await button(page).click();
    await page.locator("#below").focus();
    await page.evaluate(() => new Promise((r) => setTimeout(r)));
    await expect(openMenus(page)).toHaveCount(1);
    await button(page).click();
    await expect(openMenus(page)).toHaveCount(0);
  }
});

/** Where the chosen bot stands: whole inside its row and the screen, with nothing over it, or not; and how far the row and the page are pushed. */
const chosen = (page: Page) => page.locator(".bot-selector").evaluate((row) => {
  const bot = row.querySelector<HTMLElement>(".bot-pill.active")!, b = bot.getBoundingClientRect(), r = row.getBoundingClientRect();
  // Nothing is there when the page is scrolled past the header.
  const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
  return { bot: bot.dataset.bot, pushed: row.scrollLeft, page: scrollY, whole: b.left > r.left - 1 && b.right < Math.min(r.right, innerWidth) + 1 && (!hit || hit === bot) };
});
/** Pushes the row as a hand does, and says how far it went. */
const push = (page: Page, by: number) => page.locator(".bot-selector").evaluate((row, by) => { row.scrollLeft = by; return row.scrollLeft; }, by);

test("the chosen bot is whole however far its row is pushed, and nothing but a hand pushes it", async ({ page }) => {
  const found: string[] = [];
  let pushed = 0;
  for (const [name, options, widths] of [
    ["nine bots", { bots: 9, doing: LONG }, [320, 390, 844, 1390, 1400, 1440]], ["role user", { bots: 9, profile: "nais", role: "user" }, [390, 600, 601]], ["two bots", { bots: 2 }, [390, 1440]],
  ] as [string, Made, number[]][]) {
    await made(page, options);
    for (const width of widths) {
      await resize(page, width);
      const seen = await page.locator(".bot-selector").evaluate((row) => {
        const bad: string[] = [], pills = [...row.querySelectorAll<HTMLElement>(".bot-pill")], room = row.scrollWidth - row.clientWidth;
        let pushed = 0;
        for (const at of new Set([0, 90, room / 2, room].map((x) => Math.min(Math.round(x), room)))) {
          row.scrollLeft = at;
          if (row.scrollLeft) pushed++;
          for (const bot of pills) {
            for (const p of pills) p.classList.toggle("active", p === bot);
            const b = bot.getBoundingClientRect(), r = row.getBoundingClientRect();
            const whole = b.left > r.left - 1 && b.right < Math.min(r.right, innerWidth) + 1 && document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2) === bot;
            if (!whole || Math.abs(row.scrollLeft - at) > 1 || document.documentElement.scrollWidth > innerWidth) bad.push(`«${bot.textContent}», pushed ${at}: ${b.left} to ${b.right} in ${r.left} to ${r.right}, pushed ${row.scrollLeft} now`);
          }
        }
        return { bad, pushed };
      });
      pushed += seen.pushed;
      found.push(...seen.bad.map((b) => `${name} at ${width} px, ${b}`));
    }
  }
  expect(found).toEqual([]);
  expect(pushed).toBeGreaterThan(15);

  // Where all of them have room nothing moves.
  await made(page, { bots: 4 });
  await resize(page, 1440);
  const places = () => page.locator(".bot-pill").evaluateAll((all) => all.map((n) => n.getBoundingClientRect().left));
  const before = await places();
  await page.locator(".bot-pill").evaluateAll((all) => all.forEach((b, i) => b.classList.toggle("active", i === 3)));
  expect(await places()).toEqual(before);
});

test("the text beside the row takes room from it, and the chosen bot is still whole", async ({ page }) => {
  await resize(page, 1440);
  await made(page, { bots: 9, chosen: "Granary", doing: LONG });
  await push(page, 9999);
  const wide = () => page.locator(".bot-selector").evaluate((n) => n.clientWidth);
  const before = await wide();
  await page.locator("body > header > .status > span").evaluate((n) => { n.textContent = "Reconnecting..."; });
  expect(await wide()).toBeLessThan(before);
  expect(await chosen(page)).toMatchObject({ bot: "Granary", whole: true });
});

test("the chat and Traces draw their bots with the chosen one in sight", async ({ page }) => {
  // One bot of this instance under nine made-up names.
  const bots = [...BOTS, "Weathervane"].map((b) => b.toLowerCase()), last = bots.at(-1)!;
  await page.route("**/chat/bots", async (r) => { const real = await (await r.fetch()).json(); await r.fulfill({ json: { ...real, bots: bots.map((name) => ({ ...real.bots[0], name })) } }); });
  await page.route((url) => url.pathname === "/api/bots", (r) => r.fulfill({ json: { bots } }));
  await page.addInitScript((bot) => localStorage.setItem("muninn-selected-bot", bot), last);
  await resize(page, 390);
  for (const path of ["/chat", "/traces"]) {
    await page.goto(path);
    await expect(page.locator(".bot-pill.active")).toHaveAttribute("data-bot", last);
    for (const by of [0, 9999]) {
      await push(page, by);
      expect([path, by, await chosen(page)]).toMatchObject([path, by, { bot: last, whole: true, page: 0 }]);
    }
  }
});

test("a second press on the same place chooses no other bot, also when the page grows at the first", async ({ playwright }) => {
  // In Playwright's own browser no scrollbar takes room.
  const browser = await playwright.chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] }), page = await browser.newPage();
  await resize(page, 390, 1000);
  await made(page, { bots: 9 });
  // As `/logs` and `/agents` do: the list is another one with each bot. The page gets a scrollbar that takes room.
  await page.addStyleTag({ content: "html::-webkit-scrollbar { width: 15px } main { height: 200px } main.long { height: 3000px }" });
  await page.locator(".bot-selector").evaluate((row) => row.addEventListener("click", (e) => {
    const bot = (e.target as Element).closest(".bot-pill");
    if (!bot) return;
    for (const p of row.querySelectorAll(".bot-pill")) p.classList.toggle("active", p === bot);
    document.querySelector("main")!.classList.add("long");
  }));
  const room = () => page.evaluate(() => document.documentElement.clientWidth);
  for (const [name, seen] of [["Quarry", 20], ["Quarry", 40], ["Tideline", 20], ["Tideline", 40]] as const) {
    await page.evaluate(() => { document.querySelector("main")!.classList.remove("long"); document.querySelectorAll(".bot-pill").forEach((p, i) => p.classList.toggle("active", !i)); });
    await expect.poll(room).toBe(390);
    // So much of it at the right edge, and the pointer where the scrollbar will not be.
    const at = await page.locator(`.bot-pill[data-bot=${name}]`).evaluate((n, seen) => {
      const row = n.parentElement!, right = row.getBoundingClientRect().right;
      row.scrollLeft += n.getBoundingClientRect().left - right + seen;
      const b = n.getBoundingClientRect();
      return { x: right - seen + 3, y: b.top + b.height / 2, pushed: row.scrollLeft };
    }, seen);
    await page.mouse.dblclick(at.x, at.y);
    await expect.poll(room).toBe(375);
    expect([name, seen, await chosen(page)]).toMatchObject([name, seen, { bot: name, whole: true, pushed: at.pushed }]);
  }
  await browser.close();
});

/** How much of the focused bot one sees: whether it is whole inside the row, and how many of five points along it are not under another. */
const focused = (page: Page) => page.evaluate(() => {
  const n = document.activeElement as HTMLElement, b = n.getBoundingClientRect(), r = n.parentElement!.getBoundingClientRect();
  const free = [0.1, 0.3, 0.5, 0.7, 0.9].filter((x) => document.elementFromPoint(b.left + b.width * x, b.top + b.height / 2) === n).length;
  return { bot: n.textContent, whole: b.left > r.left - 1 && b.right < r.right + 1, free };
});

test("Tab brings each bot in whole and beside the chosen one, in both directions", async ({ page }) => {
  await resize(page, 390);
  await made(page, { bots: 9 });
  const names = ["All Bots", ...BOTS], found: string[] = [];
  for (const active of ["All Bots", "Lighthouse", "Orchard", "Granary"]) {
    await page.locator(".bot-pill").evaluateAll((all, active) => all.forEach((b) => b.classList.toggle("active", b.textContent === active)), active);
    for (const [key, order] of [["Tab", names], ["Shift+Tab", names.toReversed()]] as const) {
      await page.locator(".bot-pill").filter({ hasText: order[0] }).focus();
      for (const name of order.slice(1)) {
        await page.keyboard.press(key);
        const at = await focused(page);
        // With wide letters the edge of one can be under the chosen one, not more.
        if (at.bot !== name || !at.whole || at.free < 4) found.push(`«${active}» chosen, ${key} to «${name}»: ${JSON.stringify(at)}`);
      }
    }
  }
  expect(found).toEqual([]);
});

test("a bot keeps the focus and the row its place when the window changes, and the page stays", async ({ page }) => {
  await resize(page, 390);
  await made(page, { bots: 9 });
  await page.locator(".bot-pill").last().focus();
  await resize(page, 375);
  expect(await focused(page)).toMatchObject({ bot: "Granary", free: 5 });

  // The bots move to the other row, and back.
  await resize(page, 1440);
  await made(page, { bots: 9, doing: LONG });
  const third = page.locator(".bot-pill").nth(2);
  const now = () => third.evaluate((n) => [n === document.activeElement, getComputedStyle(n).outlineStyle, n.parentElement!.nextElementSibling === null]);
  await page.locator(".bot-pill").nth(1).focus();
  await page.keyboard.press("Tab");
  expect(await now()).toEqual([true, "solid", false]);
  await resize(page, 1390);
  expect(await now()).toEqual([true, "solid", true]);
  await resize(page, 1440);
  expect(await now()).toEqual([true, "solid", false]);
  // After a press with the mouse there is no ring, and none comes.
  await page.locator("#below").focus();
  await third.click();
  await resize(page, 1390);
  expect(await now()).toEqual([true, "none", true]);

  // Role user's bots move at 600 px, where the row is too short on both sides.
  await resize(page, 620, 500);
  await made(page, { bots: 9, chosen: "Granary", profile: "nais", role: "user" });
  await third.focus();
  await page.evaluate(() => scrollTo(0, 60));
  await push(page, 40);
  for (const width of [590, 620]) {
    await resize(page, width, 500);
    expect([width, await chosen(page), (await now())[0]]).toEqual([width, { bot: "Granary", whole: true, pushed: 40, page: 60 }, true]);
  }
});

test("nothing shows through the chosen bot, in every theme and from the moment it is chosen", async ({ page }) => {
  await resize(page, 390);
  await made(page, { bots: 9 });
  const seen = await page.locator(".bot-pill").evaluateAll((all, palettes) => {
    const root = document.documentElement, pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    return [["light"], ["dark"], ...palettes].map(([base, palette], i) => {
      root.dataset.theme = base;
      if (palette) root.dataset.palette = palette; else delete root.dataset.palette;
      all.forEach((b, k) => b.classList.toggle("active", k === i));
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = getComputedStyle(all[i]!).backgroundColor;
      pen.fillRect(0, 0, 1, 1);
      return `${palette ?? base} ${pen.getImageData(0, 0, 1, 1).data[3]}`;
    });
  }, PALETTES.map((p) => [p.base, p.id]));
  expect(seen).toEqual(["light", "dark", ...PALETTES.map((p) => p.id)].map((name) => `${name} 255`));
});

test("in a low window the open menu scrolls to its last link", async ({ page }) => {
  await made(page);
  for (const width of [390, 1000]) {
    await resize(page, width, 300);
    await button(page).click();
    expect(await menuFaults(page, width)).toEqual([]);
    await page.keyboard.press("Escape");
  }
});

test("Escape, a click beside, a click on a link and another width close the menu; ⇧M waits for it", async ({ page }) => {
  await made(page, { bots: 3 });
  // A link is pressed, but the page stays.
  await page.evaluate(() => window.addEventListener("click", (e) => { if ((e.target as Element).closest("a")) e.preventDefault(); }));
  const height = () => page.evaluate(() => [document.querySelector("body > header")!.getBoundingClientRect().height, getComputedStyle(document.documentElement).getPropertyValue("--header-h").trim()]);
  for (const [width, high] of [[390, 89], [1000, 89], [1440, 49]] as const) {
    await resize(page, width);
    const menu = page.locator(width > 900 ? "details.nav-more" : "details.nav-menu");
    // From a link inside, the focus goes back to the button.
    await button(page).press("Enter");
    await menu.locator(".nav-item").first().focus();
    await page.keyboard.press("Shift+M");
    expect([width, await height(), await openMenus(page).count()]).toEqual([width, [high, `${high}px`], 1]);
    await page.keyboard.press("Escape");
    await expect(openMenus(page)).toHaveCount(0);
    await expect(button(page)).toBeFocused();
    // From elsewhere it stays where it is.
    await button(page).press("Enter");
    await page.locator("#below").focus();
    await page.keyboard.press("Escape");
    await expect(openMenus(page)).toHaveCount(0);
    await expect(page.locator("#below")).toBeFocused();
    await button(page).click();
    // On a phone the open sheet covers all but the header.
    await page.locator(width > 900 ? "#below" : "body > header h1").click();
    await expect(openMenus(page)).toHaveCount(0);
    await button(page).click();
    await menu.getByRole("link", { name: "Agents" }).click();
    await expect(openMenus(page)).toHaveCount(0);
    await page.keyboard.press("Shift+M");
    expect([width, await height()]).toEqual([width, [0, "0px"]]);
    await page.keyboard.press("Shift+M");
    expect([width, await height()]).toEqual([width, [high, `${high}px`]]);
  }
  // The two widths on each side of the one where the other button comes.
  for (const [from, to] of [[901, 900], [900, 901]] as const) {
    await resize(page, from);
    await button(page).click();
    await expect(openMenus(page)).toHaveCount(1);
    await resize(page, to);
    await expect(openMenus(page), `${from} to ${to} px`).toHaveCount(0);
  }
});

test("both links to the wiki lead to the wiki last opened", async ({ page }) => {
  await page.goto("/plans");
  await page.evaluate((key) => localStorage.setItem(key, "Harbour notes"), LAST_WIKI_KEY);
  await page.reload();
  expect(await page.locator("body > header a").filter({ hasText: /^Wiki$/ }).evaluateAll((all) => all.map((a) => a.getAttribute("href")))).toEqual(["/wiki?wiki=Harbour%20notes", "/wiki?wiki=Harbour%20notes"]);
});
