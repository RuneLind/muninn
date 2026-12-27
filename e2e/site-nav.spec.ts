/**
 * The header and its menu (`src/dashboard/views/components/site-nav.ts`) as a browser lays it out: its height at every width
 * on every page, that nothing in it is cut or covered, and that each link in the open menu can be pressed. The pages come
 * from the config's own server; headers no page of its has (nine bots, role `user`, a long text of what goes on) are made
 * up here. Which links there are: `site-nav.test.ts`.
 */
import { test, expect, type Page } from "@playwright/test";
import { agentStatusHtml, agentStatusStyles } from "../src/dashboard/views/components/agent-status-ui.ts";
import { botSelectorHtml, botSelectorStyles } from "../src/dashboard/views/components/bot-selector.ts";
import { connectionStatusHtml, connectionStyles } from "../src/dashboard/views/components/connection.ts";
import { LAST_WIKI_KEY } from "../src/dashboard/views/components/wiki-home.ts";
import { SHARED_STYLES, renderNav } from "../src/dashboard/views/shared-styles.ts";

const WIDTHS = [360, 390, 900, 901, 1099, 1100, 1399, 1400, 1440];
/** Letters are wider on some machines. */
const SPACINGS = [0, 0.6];
/** These fill the screen, and scroll inside. */
const FULL = ["/wiki", "/chat", "/graph", "/mcp-debug"];
const button = (page: Page) => page.locator("body > header details.nav-dropdown > summary").filter({ visible: true });
const openMenus = (page: Page) => page.locator("details.nav-dropdown[open]");
/** The page hears of a new width with the next frame, and closes an open menu then. */
const resize = async (page: Page, width: number, height = 844) => {
  await page.setViewportSize({ width, height });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
};
const spaced = (page: Page) => page.addStyleTag({ content: "* { letter-spacing: var(--test-spacing, 0px) !important; }" });
const space = (page: Page, px: number) => page.evaluate((v) => document.documentElement.style.setProperty("--test-spacing", `${v}px`), px);

/** What is wrong with the closed header at this width. `few` is role `user`'s, whose bots are in the row from 601 px. */
const faults = (page: Page, width: number, few = false) => page.evaluate(({ width, few, full }) => {
  const header = document.querySelector<HTMLElement>("body > header")!, h = header.getBoundingClientRect(), bad: string[] = [];
  const bots = header.querySelector(".bot-selector")?.getBoundingClientRect();
  const wanted = bots && width < (few ? 601 : 1400) ? 89 : 49, token = getComputedStyle(document.documentElement).getPropertyValue("--header-h").trim();
  if (h.height !== wanted || token !== `${wanted}px`) bad.push(`the header is ${h.height} px, --header-h ${token}, wanted ${wanted}`);
  if (full && document.documentElement.scrollHeight > innerHeight) bad.push(`the page is ${document.documentElement.scrollHeight - innerHeight} px higher than the screen`);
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
const PAGES = ["/", "/status", "/wiki", "/chat", "/summaries", "/search/slides", "/research", "/search", "/plans", "/agents", "/traces", "/logs",
  "/wiki/gardener", "/summaries/discover", "/graph", "/answer-checks", "/models", "/indexing", "/summaries/prompts", "/jira", "/serena", "/mcp-debug"];

test("the pages below are the menu's own", async ({ page }) => {
  await page.goto("/plans");
  const listed = await page.locator(".nav-sheet a").evaluateAll((all) => all.map((a) => a.getAttribute("href")!.split("?")[0]));
  expect([...new Set([...listed, "/status"])].toSorted()).toEqual([...PAGES, "/benchmark"].toSorted());
});

for (let at = 0; at < PAGES.length; at += 6) {
  const some = PAGES.slice(at, at + 6);
  test(`one row, whole at every width: ${some.join(" ")}`, async ({ context }) => {
    // The header needs nothing from another server, and a page must not wait for one.
    await context.route((url) => url.hostname !== "localhost", (r) => r.abort());
    const found = await Promise.all(some.map(async (path) => {
      const page = await context.newPage();
      await page.goto(path, { waitUntil: "domcontentloaded" });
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

const HOST = "http://header.test";
type Made = { bots?: number; doing?: string } & Parameters<typeof renderNav>[1];
/** A page with nothing but this header on it. It has an address of its own: the scripts read the browser's storage. */
async function made(page: Page, { bots = 0, doing, ...options }: Made = {}, active: Parameters<typeof renderNav>[0] = "traces"): Promise<void> {
  await page.route(`${HOST}/**`, (r) => r.fulfill({ contentType: "text/html", body: "<!DOCTYPE html>" }));
  await page.goto(`${HOST}/`);
  const names = ["All Bots", "Harbour", "Meadow", "Lighthouse", "Orchard", "Quarry", "Windmill", "Tideline", "Granary"].slice(0, bots);
  const pills = botSelectorHtml().replace(/<button[\s\S]*<\/button>/, names.map((n, i) => `<button class="bot-pill${i ? "" : " active"}">${n}</button>`).join(""));
  const status = agentStatusHtml().replace('class="agent-status"', 'class="agent-status working"').replace("Idle", doing ?? "Idle");
  await page.setContent(`<!DOCTYPE html><html><head><style>${SHARED_STYLES}${connectionStyles()}${agentStatusStyles()}${botSelectorStyles()}</style></head><body>${
    renderNav(active, { headerLeftExtra: (doing === undefined ? "" : status) + (bots ? pills : ""), headerRight: doing === undefined ? "" : connectionStatusHtml(), ...options })
  }<main style="padding: 700px 20px 20px"><button id="below">Below</button></main></body></html>`);
  await spaced(page);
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
  const lined = () => page.locator("body > header .nav-row :is(a, summary)").filter({ visible: true }).evaluateAll((all) => all.filter((n) => getComputedStyle(n).boxShadow !== "none").map((n) => n.textContent!.trim()));
  for (const [width, line, name] of [[1100, ["Traces"], 0], [1099, ["More ▾"], 0], [901, ["More ▾"], 0], [900, [], 1]] as const) {
    await resize(page, width);
    expect([width, await lined(), await page.locator(".nav-here").filter({ visible: true }).count()]).toEqual([width, line, name]);
  }
  // One list at a time for a screen reader, with one page marked in it.
  const lists = page.getByRole("navigation", { name: "Main" });
  await expect(lists).toHaveCount(0);
  await button(page).click();
  await expect(lists).toHaveCount(1);
  await expect(lists.locator('[aria-current="page"]')).toHaveText("Tracesevery run, step by step");
  await resize(page, 1440);
  await expect(lists).toHaveCount(1);
  await expect(lists.getByRole("link").and(page.locator('[aria-current="page"]'))).toHaveText(["Traces"]);
});

test("Tab goes through the header in the order of the eye, and each stop can be seen", async ({ page }) => {
  await made(page, { bots: 2 });
  for (const [width, stops] of [[390, "◐ Menu All Bots Harbour"], [1000, "Today Wiki Chat Summaries Slides Research Search Plans More ▾ ◐ All Bots Harbour"], [1440, "Today Wiki Chat Summaries Slides Research Search Plans Traces More ▾ All Bots Harbour ◐"]] as const) {
    // This instance has no page for a day.
    const wanted = stops.replace("Today", "Dashboard");
    await resize(page, width);
    await page.locator("body > header h1").evaluate((n) => { n.tabIndex = -1; n.focus(); });
    const seen: string[] = [];
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press("Tab");
      const at = await page.evaluate(() => {
        const n = document.activeElement!, r = n.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return n.id === "below" ? null : `${n.textContent!.trim()}${n.contains(hit) && getComputedStyle(n).outlineWidth === "2px" ? "" : " (not seen)"}`;
      });
      if (at === null) break;
      seen.push(at);
    }
    expect([width, seen.join(" ")]).toEqual([width, wanted]);
  }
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
  await button(page).click();
  await resize(page, 390);
  await expect(openMenus(page)).toHaveCount(0);
});

test("both links to the wiki lead to the wiki last opened", async ({ page }) => {
  await page.goto("/plans");
  await page.evaluate((key) => localStorage.setItem(key, "Harbour notes"), LAST_WIKI_KEY);
  await page.reload();
  expect(await page.locator("body > header a").filter({ hasText: /^Wiki$/ }).evaluateAll((all) => all.map((a) => a.getAttribute("href")))).toEqual(["/wiki?wiki=Harbour%20notes", "/wiki?wiki=Harbour%20notes"]);
});
