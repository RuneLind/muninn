import { execFileSync } from "node:child_process";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { PALETTES } from "../src/dashboard/views/components/palettes.ts";
import { paintedMeasure } from "./contrast.ts";

/**
 * `/search`: what a result says about its document, and a search that lives in the address bar.
 *
 * A unit test covers the title and the facts line. This proves the inline page script uses them, escapes them, and
 * that reload, Back and an emptied search work, which only a browser shows. Huginn is stubbed with `page.route`, on
 * the shared 3011 server.
 */
const ROWS = [
  {
    title: "2026-11-07-tides.mdx", collection: "alpha", relevance: 0.75, confidenceBand: "medium", matchedChunks: [{ content: "Neap tide", relevance: 0.75 }],
    metadata: { title: "Tides <b>for</b> agents", date: "2026-07-05", author: "Berit Quay" },
  },
  { title: "Harbour notes.md", collection: "beta", relevance: 0.6, confidenceBand: "medium", matchedChunks: [{ content: "Quay", relevance: 0.6 }], metadata: {} },
];

/** On an empty place the small second line is fainter than the sentence it belongs to, and can be read, in the four themes. */
async function expectFainterHint(page: Page): Promise<void> {
  const measured = await page.locator("#results .empty").evaluate((e, [themes, contrast]) => themes.map(([theme, palette]) => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    if (palette) root.dataset.palette = palette;
    else delete root.dataset.palette;
    return { theme: palette || theme, sentence: contrast(e, true, false), hint: contrast(e.querySelector(".empty-hint")!, true, false) };
  }), [[["light", ""], ["dark", ""], ...PALETTES.map((p) => [p.base, p.id])], await paintedMeasure(page)] as const);
  expect(measured.filter(({ sentence, hint }) => !(hint >= 4.5 && sentence > hint))).toEqual([]);
}

async function stubHuginn(page: Page, { reranked, ...more }: { reranked?: boolean; corrective?: object; rows?: object[] }): Promise<string[]> {
  const asked: string[] = [];
  const { rows = ROWS, ...extra } = more as { rows?: typeof ROWS };
  await page.route("**/api/search/health", (r) => r.fulfill({ json: { status: "ok" } }));
  await page.route("**/api/search/collections", (r) =>
    r.fulfill({ json: { collections: [{ name: "alpha", document_count: 1 }, { name: "beta", document_count: 1 }] } }),
  );
  await page.route("**/api/search/search?*", (r) => {
    const url = new URL(r.request().url());
    asked.push(url.search);
    const collection = url.searchParams.get("collection");
    return r.fulfill({ json: { results: rows.filter((x) => !collection || x.collection === collection), reranked, ...extra } });
  });
  return asked;
}

test("a result shows its own title, date, author and collection", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  await page.goto("/search?q=tide");
  const cards = page.locator(".result-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0).locator(".result-title")).toHaveText("Tides <b>for</b> agents");
  await expect(cards.nth(0).locator(".result-facts")).toHaveText("2026-07-05 · Berit Quay");
  await expect(cards.nth(0)).toContainText("alpha");
  await expect(cards.nth(1).locator(".result-title")).toHaveText("Harbour notes");
  await expect(cards.nth(1).locator(".result-facts")).toHaveCount(0);
  // The bar is the score itself, so the last row is not drawn as empty.
  await expect(cards.nth(1).locator(".chunk-score-fill").first()).toHaveAttribute("style", "width:60%");
});

test("no score is shown when huginn did not rerank", async ({ page }) => {
  await stubHuginn(page, { reranked: false });
  await page.goto("/search?q=tide");
  await expect(page.locator(".result-card")).toHaveCount(2);
  await expect(page.locator("#results")).not.toContainText("0.75");
  await expect(page.locator("#results .chunk-score-bar")).toHaveCount(0);
});

const ROUGH = "2 results, roughly sorted. Some may not hold your words. Choose a collection for a better answer.";

test("a search over everything that was not reranked says its order is rough, until one collection is searched", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await stubHuginn(page, { reranked: false });
  await page.goto("/search?q=tide");
  const count = page.locator("#resultCount");
  await expect(count).toHaveText(ROUGH);
  // The row of number cards already makes the page wider than the phone, so the line is measured by itself.
  expect(await count.evaluate((el) => el.getBoundingClientRect().left + el.scrollWidth)).toBeLessThanOrEqual(390);

  await page.selectOption("#filterCollection", "beta");
  await search(page, "tide");
  await expect(count).toHaveText("1 result");
});

test("the count stands alone when huginn reranked or does not say", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  await page.goto("/search?q=tide");
  await expect(page.locator("#resultCount")).toHaveText("2 results");
  await stubHuginn(page, {});
  await page.reload();
  await expect(page.locator("#resultCount")).toHaveText("2 results");
});

test("no results are not called roughly sorted", async ({ page }) => {
  await stubHuginn(page, { reranked: false, rows: [] });
  await page.goto("/search?q=tide");
  await expect(page.locator("#results")).toContainText("No results found");
  await expect(page.locator("#resultCount")).toHaveText("");
  await expectFainterHint(page);
});

test("a search survives a reload, and Back returns to the one before", async ({ page }) => {
  const asked = await stubHuginn(page, { reranked: true });
  await page.goto("/search");
  const empty = await page.locator("#results").innerText();
  await expect(page.locator("#filterCollection option")).toHaveCount(3);

  await page.fill("#searchInput", "tide & time");
  await page.press("#searchInput", "Enter");
  await expect(page.locator(".result-card")).toHaveCount(2);
  await page.selectOption("#filterCollection", "beta");
  await page.selectOption("#filterLimit", "25");
  await page.press("#searchInput", "Enter");
  await expect(page.locator(".result-card")).toHaveCount(1);
  await expect(page).toHaveURL(/\/search\?q=tide\+%26\+time&collection=beta&limit=25$/);

  await page.reload();
  await expect(page.locator(".result-card")).toHaveCount(1);
  await expect(page.locator("#searchInput")).toHaveValue("tide & time");
  await expect(page.locator("#filterCollection")).toHaveValue("beta");
  await expect(page.locator("#filterLimit")).toHaveValue("25");
  expect(new URLSearchParams(asked.at(-1)).get("collection")).toBe("beta");

  await page.goBack();
  await expect(page.locator(".result-card")).toHaveCount(2);
  await expect(page.locator("#filterCollection")).toHaveValue("");
  await page.goBack();
  await expect(page.locator(".result-card")).toHaveCount(0);
  await expect(page.locator("#searchInput")).toHaveValue("");
  expect(await page.locator("#results").innerText()).toBe(empty);
});

/** Holds every search whose words are in `held` until the returned function answers it. */
async function holdSearches(page: Page, held: string[]): Promise<(query: string) => void> {
  const waiting = new Map<string, () => void>();
  await page.route("**/api/search/search?*", async (r) => {
    const query = new URL(r.request().url()).searchParams.get("q") ?? "";
    if (held.includes(query)) await new Promise<void>((done) => waiting.set(query, done));
    await r.fulfill({ json: { results: [{ title: `${query}.md`, collection: "alpha", relevance: 0.5, matchedChunks: [] }], reranked: true } }).catch(() => {});
  });
  return (query) => waiting.get(query)?.();
}

async function search(page: Page, query: string): Promise<void> {
  await page.fill("#searchInput", query);
  await page.press("#searchInput", "Enter");
}

test("Back during a search frees the button", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  await holdSearches(page, ["older"]);
  const button = page.locator("#searchBtn");
  await page.goto("/search");
  await search(page, "older");
  await expect(button).toBeDisabled();
  await page.goBack();
  await expect(page.locator("#searchInput")).toHaveValue("");
  await expect(button).toBeEnabled();
  await expect(button).toHaveText("Search");
});

test("an older search neither frees the button nor shows its answer while a newer one runs", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  const answer = await holdSearches(page, ["older", "newer"]);
  const button = page.locator("#searchBtn");
  await page.goto("/search");
  await search(page, "older");
  await search(page, "newer");
  await expect(page).toHaveURL(/q=newer$/);
  answer("older");
  // Long enough for the older answer to reach the page.
  await page.waitForTimeout(300);
  await expect(button).toBeDisabled();
  await expect(page.locator("#results")).toHaveText("Searching knowledge base...");
  answer("newer");
  await expect(page.locator(".result-title")).toHaveText("newer");
  await expect(button).toBeEnabled();
});

test("a # link neither searches again nor clears what the reader typed", async ({ page }) => {
  const asked = await stubHuginn(page, { reranked: true });
  await page.goto("/search?q=tide");
  await expect(page.locator(".result-card")).toHaveCount(2);
  await page.fill("#searchInput", "half typed");
  await page.evaluate(() => { location.hash = "section"; });
  await expect(page).toHaveURL(/#section$/);
  await page.goBack();
  await expect(page).toHaveURL(/\?q=tide$/);
  await page.waitForTimeout(200);
  await expect(page.locator("#searchInput")).toHaveValue("half typed");
  expect(asked).toHaveLength(1);
});

test("a # link on a page with no search keeps what the reader typed", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  await page.goto("/search");
  await page.fill("#searchInput", "half typed");
  await page.evaluate(() => { location.hash = "section"; });
  await expect(page).toHaveURL(/#section$/);
  await page.waitForTimeout(200);
  await expect(page.locator("#searchInput")).toHaveValue("half typed");
});

test("the same search in another encoding adds no history entry", async ({ page }) => {
  const asked = await stubHuginn(page, { reranked: true });
  await page.goto("/search?limit=10&q=tide%20time");
  await expect(page.locator(".result-card")).toHaveCount(2);
  const entries = await page.evaluate(() => history.length);
  await page.press("#searchInput", "Enter");
  await expect.poll(() => asked.length).toBe(2);
  expect(await page.evaluate(() => history.length)).toBe(entries);
});

const COLLECTIONS = [{ name: "alpha", document_count: 3 }, { name: "beta", document_count: 4 }];
const cards = (page: Page) => page.locator("#statsBar .s-tile-value").allInnerTexts();

test("a search in the address runs at once, and the collection list leaves the form alone", async ({ page }) => {
  const asked = await stubHuginn(page, { reranked: true });
  let answerList = () => {};
  await page.route("**/api/search/collections", async (r) => {
    await new Promise<void>((done) => { answerList = done; });
    await r.fulfill({ json: { collections: COLLECTIONS } });
  });
  await page.goto("/search?q=tide&collection=beta");
  await expect(page.locator(".result-card")).toHaveCount(1);
  await expect(page.locator("#filterCollection")).toHaveValue("beta");
  await page.fill("#searchInput", "half typed");

  answerList();
  await expect.poll(() => cards(page)).toEqual(["1", "4", "0", "0"]);
  await expect(page.locator("#searchInput")).toHaveValue("half typed");
  await expect(page.locator("#filterCollection")).toHaveValue("beta");
  expect(await page.locator("#filterCollection option").evaluateAll((all) => all.map((o) => (o as HTMLOptionElement).value))).toEqual(["", "alpha", "beta"]);
  expect(asked).toHaveLength(1);
});

test("the cards show no number they do not have", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  await page.goto("/search?q=tide&collection=beta");
  await expect.poll(() => cards(page)).toEqual(["1", "1", "0", "0"]);
  // Not in the list: the numbers on the cards were another collection's.
  await page.evaluate(() => { history.pushState(null, "", "?q=tide&collection=gone"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect.poll(() => cards(page)).toEqual(["-", "-", "-", "-"]);
  await page.selectOption("#filterCollection", "");
  await expect.poll(() => cards(page)).toEqual(["2", "2", "0", "0"]);
});

test("without the collection list the cards stay empty and the search still runs", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  await page.route("**/api/search/collections", (r) => r.fulfill({ status: 503, json: { error: "down" } }));
  await page.goto("/search?q=tide");
  await expect(page.locator(".result-card")).toHaveCount(2);
  expect(await cards(page)).toEqual(["-", "-", "-", "-"]);
});

// Playwright's Chromium runs without the back-forward cache, which would bring the draft back.
test("Back from another page shows the address's search, not an unsent draft", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  await page.goto("/search?q=tide&collection=beta");
  await expect(page.locator("#filterCollection option")).toHaveCount(3);
  await page.fill("#searchInput", "half typed");
  await page.selectOption("#filterLimit", "50");
  await page.selectOption("#filterCollection", "alpha");
  await page.goto("about:blank");
  await page.goBack();
  await expect(page.locator(".result-card")).toHaveCount(1);
  await page.waitForTimeout(200);
  await expect(page.locator("#searchInput")).toHaveValue("tide");
  await expect(page.locator("#filterLimit")).toHaveValue("10");
  await expect(page.locator("#filterCollection")).toHaveValue("beta");
  await expect(page.locator("#filterCollection option:checked")).toHaveText("beta (1 docs)");
});

test("Forward returns to the search Back left, and a # link after Back does not search again", async ({ page }) => {
  const asked = await stubHuginn(page, { reranked: true });
  await page.goto("/search?q=tide");
  await search(page, "quay");
  await expect(page).toHaveURL(/q=quay$/);
  await page.goBack();
  await expect(page.locator("#searchInput")).toHaveValue("tide");
  await page.goForward();
  await expect(page.locator("#searchInput")).toHaveValue("quay");
  await page.goBack();
  await expect(page.locator("#searchInput")).toHaveValue("tide");
  await expect.poll(() => asked.map((a) => new URLSearchParams(a).get("q"))).toEqual(["tide", "quay", "tide", "quay", "tide"]);
  await page.fill("#searchInput", "half typed");
  await page.evaluate(() => { location.hash = "section"; });
  await expect(page).toHaveURL(/#section$/);
  await page.waitForTimeout(200);
  await expect(page.locator("#searchInput")).toHaveValue("half typed");
  expect(asked).toHaveLength(5);
});

/** Serves `/search` as a machine with slides has it, or one without: the shared server is started on both kinds. */
async function serveSearchPage(page: Page, slides: boolean): Promise<void> {
  const script = `import { renderSearchPage } from "./src/dashboard/views/search-page.ts"; process.stdout.write(await renderSearchPage({ slides: ${slides} }));`;
  const cwd = path.resolve(new URL(".", import.meta.url).pathname, "..");
  const body = execFileSync("bun", ["--no-env-file", "-e", script], { cwd, encoding: "utf8" });
  await page.route((url) => url.pathname === "/search", (r) => r.fulfill({ contentType: "text/html; charset=utf-8", body }));
}

for (const slides of [true, false]) {
  test(`before a search the page says what it is for, ${slides ? "with" : "without"} slides`, async ({ page }) => {
    await stubHuginn(page, { reranked: true });
    await serveSearchPage(page, slides);
    await page.goto("/search");
    await expect(page.locator("#searchInput")).toHaveAttribute("placeholder", "What are you looking for?");
    const says = "Ask for something you half remember, in your own words.";
    await expect(page.locator("#results")).toHaveText(slides ? `${says} For a word or a figure on a slide, choose Slides.` : says);
    // No picture.
    expect(await page.locator("#results").innerText()).not.toMatch(/\p{Extended_Pictographic}/u);
    if (slides) await expectFainterHint(page);
  });
}

const huginnDown = (page: Page) => page.route("**/api/search/health", (r) => r.fulfill({ status: 503, json: { error: "down" } }));

test("without slides, when the health check fails the page says so, and neither the button nor Enter searches", async ({ page }) => {
  const asked = await stubHuginn(page, { reranked: true });
  await serveSearchPage(page, false);
  await huginnDown(page);
  await page.goto("/search");
  await expect(page.locator("#errorBanner")).toBeVisible();
  await expect(page.locator("#searchBtn")).toBeDisabled();
  await search(page, "tide");
  await page.waitForTimeout(200);
  expect(asked).toHaveLength(0);
  await expect(page).toHaveURL(/\/search$/);
});

test("with slides, a search is an ordinary one also when the health check fails", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  await serveSearchPage(page, true);
  await huginnDown(page);
  await page.route("**/api/slides/search?*", (r) => r.fulfill({ json: { slides: 2, videos: 1 } }));
  await page.route("**/api/search/search?*", (r) => r.fulfill({ status: 503, json: { error: "Knowledge API unreachable" } }));
  const button = page.locator("#searchBtn");
  const results = page.locator("#results");
  await page.goto("/search");
  await expect(page.locator("#errorBanner")).toBeVisible();
  await expect(button).toBeEnabled();
  const steps = await page.evaluate(() => history.length);
  await button.click();
  expect(await page.evaluate(() => history.length)).toBe(steps);

  await page.fill("#searchInput", "tide");
  await button.click();
  await expect(page).toHaveURL(/\/search\?q=tide$/);
  await expect(results).toHaveText("Search failed: Knowledge API unreachable");
  await expect(page.locator("#slidesLine a")).toHaveText("2 slides in 1 video say this too");
  await expect(page.locator("#errorBanner")).toBeVisible();
  await expect(button).toBeEnabled();
  await search(page, "quay");
  await expect(page).toHaveURL(/\/search\?q=quay$/);
  await page.goBack();
  await expect(page.locator("#searchInput")).toHaveValue("tide");
  await expect(results).toHaveText("Search failed: Knowledge API unreachable");
});

/**
 * A machine with slides, or one without, and a huginn that can be away: `up` says what the health check, the list of
 * collections and a search get from now on. `asked` counts them. The answers of one in `held` wait for `release`.
 */
async function comingAndGoing(page: Page, { slides = true, up = false }: { slides?: boolean; up?: boolean } = {}) {
  await stubHuginn(page, { reranked: true });
  await serveSearchPage(page, slides);
  await page.route("**/api/slides/search?*", (r) => r.fulfill({ json: { slides: 0, videos: 0 } }));
  const huginn = { health: up, collections: up, search: up };
  const asked = { health: 0, collections: 0, search: 0 };
  const held = new Map<string, () => void>();
  const holding = new Set<string>();
  for (const what of ["health", "collections", "search"] as const) {
    await page.route((url) => url.pathname === `/api/search/${what}`, async (r) => {
      asked[what]++;
      const answers = huginn[what];
      if (holding.delete(what)) await new Promise<void>((done) => held.set(what, done));
      return answers ? r.fallback() : r.fulfill({ status: 503, json: { error: "Knowledge API unreachable" } });
    });
  }
  return {
    asked,
    say: (now: Partial<typeof huginn>) => Object.assign(huginn, now),
    /** The next one asked for gets what holds when it is asked, but only at `release`. */
    hold: (what: keyof typeof huginn) => holding.add(what),
    release: async (what: keyof typeof huginn) => {
      await expect.poll(() => held.has(what)).toBe(true);
      const answered = page.waitForResponse((res) => new URL(res.url()).pathname === `/api/search/${what}`);
      held.get(what)!();
      await (await answered).finished();
      // The page has read it once a later answer has come and gone.
      await page.evaluate(() => fetch("/favicon.svg").then((res) => res.text()));
    },
  };
}
const redLine = (page: Page) => page.locator("#errorBanner");
const offered = (page: Page) => page.locator("#filterCollection option").evaluateAll((all) => all.map((o) => (o as HTMLOptionElement).value));
const back = { health: true, collections: true, search: true };
const away = { health: false, collections: false, search: false };

test("with slides, the first search that huginn answers takes the red line away and brings the collections", async ({ page }) => {
  const { asked, say } = await comingAndGoing(page);
  await page.goto("/search?collection=beta");
  await expect(redLine(page)).toBeVisible();
  await search(page, "tide");
  await expect(page.locator("#results")).toHaveText("Search failed: Knowledge API unreachable");
  await expect(redLine(page)).toBeVisible();
  expect([await offered(page), await cards(page)]).toEqual([["", "beta"], ["-", "-", "-", "-"]]);
  expect(asked.collections).toBe(1);

  say(back);
  await search(page, "quay");
  await expect(page.locator(".result-card")).toHaveCount(1);
  await expect(redLine(page)).toBeHidden();
  await expect.poll(() => cards(page)).toEqual(["1", "1", "0", "0"]);
  expect(await offered(page)).toEqual(["", "alpha", "beta"]);
  await expect(page.locator("#filterCollection")).toHaveValue("beta");
  await page.selectOption("#filterCollection", "alpha");

  // Away once more: the result says it, and what is there stays.
  say(away);
  await search(page, "neap");
  await expect(page.locator("#results")).toHaveText("Search failed: Knowledge API unreachable");
  await expect(redLine(page)).toBeHidden();
  expect(await offered(page)).toEqual(["", "alpha", "beta"]);
  expect(asked).toEqual({ health: 1, collections: 2, search: 3 });
});

test("with slides, Back to a search that huginn answers now takes the red line away too", async ({ page }) => {
  const { say } = await comingAndGoing(page);
  await page.goto("/search?q=tide");
  await search(page, "quay");
  await expect(page).toHaveURL(/q=quay$/);
  await expect(page.locator("#results")).toContainText("Search failed");
  await expect(redLine(page)).toBeVisible();
  say(back);
  await page.goBack();
  await expect(page.locator(".result-card")).toHaveCount(2);
  await expect(redLine(page)).toBeHidden();
  await expect.poll(() => offered(page)).toEqual(["", "alpha", "beta"]);
});

test("with slides, a health check that fails after a search was answered does not bring the red line back", async ({ page }) => {
  const { say, hold, release } = await comingAndGoing(page);
  hold("health");
  await page.goto("/search?q=tide");
  await expect(page.locator("#results")).toContainText("Search failed");
  say(back);
  await search(page, "quay");
  await expect(page.locator(".result-card")).toHaveCount(2);
  await release("health");
  await expect(redLine(page)).toBeHidden();
  await expect(page.locator("#searchBtn")).toBeEnabled();
});

for (const comes of [true, false]) {
  test(`with slides, the first list of collections ${comes ? "comes" : "fails"} after the second: each is offered once, and the chosen one stays`, async ({ page }) => {
    const { asked, say, hold, release } = await comingAndGoing(page);
    say({ collections: comes });
    hold("collections");
    await page.goto("/search?collection=beta");
    await expect(redLine(page)).toBeVisible();
    await expect.poll(() => asked.collections).toBe(1);
    say(back);
    await search(page, "tide");
    await expect.poll(() => cards(page)).toEqual(["1", "1", "0", "0"]);
    await page.selectOption("#filterCollection", "alpha");
    await release("collections");
    expect(await offered(page)).toEqual(["", "alpha", "beta"]);
    await expect(page.locator("#filterCollection")).toHaveValue("alpha");
    await search(page, "quay");
    await expect(page.locator(".result-card")).toHaveCount(1);
    expect(asked).toEqual({ health: 1, collections: 2, search: 2 });
  });
}

test("without slides, an answered search changes nothing about the red line, the button and the collections", async ({ page }) => {
  const { asked, say, hold, release } = await comingAndGoing(page, { slides: false });
  say({ search: true });
  hold("health");
  await page.goto("/search?q=tide");
  await expect(page.locator(".result-card")).toHaveCount(2);
  await release("health");
  await expect(redLine(page)).toBeVisible();
  await expect(page.locator("#searchBtn")).toBeDisabled();
  await page.evaluate(() => { history.pushState(null, "", "?q=quay"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect.poll(() => asked.search).toBe(2);
  await expect(page.locator(".result-card")).toHaveCount(2);
  await expect(redLine(page)).toBeVisible();
  await expect(page.locator("#searchBtn")).toBeDisabled();
  expect(asked).toEqual({ health: 1, collections: 1, search: 2 });
});

test("one collection shows when it was updated in place of the count, and all collections the count again", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  const updatedTime = new Date(Date.now() - 2.5 * 3600_000).toISOString();
  await page.route("**/api/search/collections", (r) => r.fulfill({ json: { collections: [{ ...COLLECTIONS[0], updatedTime }, COLLECTIONS[1]] } }));
  await page.goto("/search?collection=alpha");
  const first = page.locator("#statCollections");
  const label = page.locator("#statCollectionsLabel");
  await expect(first).toHaveText("2h ago");
  await page.setViewportSize({ width: 320, height: 800 });
  const fits = await first.evaluate((e) => {
    const range = document.createRange(), strip = e.closest(".summary-tiles")!.getBoundingClientRect(), box = e.parentElement!.getBoundingClientRect();
    range.selectNodeContents(e);
    const lines = [...range.getClientRects()];
    return { oneLine: lines.length === 1, inside: lines[0]!.left >= strip.left && lines[0]!.right <= strip.right, halfTheStrip: box.width < strip.width * 0.6 };
  });
  expect(fits).toEqual({ oneLine: true, inside: true, halfTheStrip: true });
  await expect(first).not.toHaveAttribute("title", "");
  await expect(label).toHaveText("Updated");
  await page.selectOption("#filterCollection", "");
  await expect(first).toHaveText("2");
  await expect(first).toHaveAttribute("title", "");
  await expect(label).toHaveText("Collections");
});

test("the score is shown when huginn says it did not search again in other words", async ({ page }) => {
  await stubHuginn(page, { reranked: true, corrective: { rescueFired: false } });
  await page.goto("/search?q=tide");
  await expect(page.locator(".result-score").first()).toHaveText("0.750");
});

test("a new search closes the open document", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  await page.route("**/api/search/document/**", (r) => r.fulfill({ json: { text: "Neap tide", metadata: {} } }));
  const panel = page.locator("#docOverlay");
  await page.goto("/search?q=tide");
  await expect(page.locator(".result-card")).toHaveCount(2);
  await page.evaluate(() => (window as unknown as { openDocPanel: (c: string, d: string) => void }).openDocPanel("alpha", "tides.mdx"));
  await expect(panel).toHaveClass(/visible/);
  await search(page, "quay");
  await expect(page).toHaveURL(/q=quay$/);
  await expect(panel).not.toHaveClass(/visible/);
});

test("no score is shown when huginn searched again in other words, whose rows may carry a rank", async ({ page }) => {
  await stubHuginn(page, { reranked: true, corrective: { rescueFired: true } });
  await page.goto("/search?q=tide");
  await expect(page.locator(".result-card")).toHaveCount(2);
  await expect(page.locator("#results")).not.toContainText("0.75");
});

test("long unbroken text stays inside its card on a phone", async ({ page }) => {
  const long = "x".repeat(200);
  await page.setViewportSize({ width: 390, height: 800 });
  await stubHuginn(page, {
    reranked: true,
    rows: [{ title: "a.md", collection: long, relevance: 0.5, matchedChunks: [{ heading: long, content: long, relevance: 0.5 }], metadata: { title: long, author: long } }],
  });
  await page.goto("/search?q=tide");
  await expect(page.locator(".result-facts")).toHaveText(long);
  await page.click(".result-chunks-toggle");
  const out = await page.locator(".result-card").evaluate((card) => {
    const edge = Math.min(card.getBoundingClientRect().right, innerWidth);
    return [...card.querySelectorAll("*")].filter((el) => el.getBoundingClientRect().right > edge + 1 || (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow === "visible" && el.clientWidth > 0)).map((el) => el.className);
  });
  expect(out).toEqual([]);
});

test("Back to another search closes the open document, a # link does not", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  await page.route("**/api/search/document/**", (r) => r.fulfill({ json: { text: "Neap tide", metadata: {} } }));
  const panel = page.locator("#docOverlay");
  await page.goto("/search?q=tide");
  await search(page, "quay");
  await expect(page.locator(".result-card")).toHaveCount(2);
  await page.evaluate(() => (window as unknown as { openDocPanel: (c: string, d: string) => void }).openDocPanel("alpha", "tides.mdx"));
  await expect(panel).toHaveClass(/visible/);
  await page.evaluate(() => { location.hash = "section"; });
  await page.goBack();
  await expect(page).toHaveURL(/\?q=quay$/);
  await page.waitForTimeout(200);
  await expect(panel).toHaveClass(/visible/);
  await page.goBack();
  await expect(page.locator("#searchInput")).toHaveValue("tide");
  await expect(panel).not.toHaveClass(/visible/);
});

test("a card draws its own score and escapes what the document says", async ({ page }) => {
  const markup = `<img src=x onerror="window.ran = 1">`;
  // No reranked flag: an older huginn, whose scores are real.
  await stubHuginn(page, { rows: [{ title: "a.md", collection: "alpha", relevance: 0.6, confidenceBand: "high", matchedChunks: [], metadata: { author: markup, date: markup } }] });
  await page.goto("/search?q=tide");
  await expect(page.locator(".result-facts")).toHaveText(`${markup} · ${markup}`);
  await expect(page.locator(".result-score")).toHaveText("0.600");
  await expect(page.locator(".result-score-fill")).toHaveAttribute("style", "width:60%");
  await expect(page.locator(".result-score-fill")).toHaveClass(/score-high/);
  expect(await page.evaluate(() => (window as unknown as { ran?: number }).ran)).toBeUndefined();
});

test("an address with an unknown collection or number of results is searched as it is shown", async ({ page }) => {
  const asked = await stubHuginn(page, { reranked: true });
  await page.goto("/search?q=tide&collection=gone&limit=33");
  await expect(page.locator("#results")).toContainText("No results found");
  await expect(page.locator("#filterCollection")).toHaveValue("gone");
  await expect(page.locator("#filterLimit")).toHaveValue("10");
  expect(Object.fromEntries(new URLSearchParams(asked[0]))).toEqual({ q: "tide", collection: "gone", limit: "10" });
});

test("a long heading leaves the score and the chunk number on one line on a small phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const heading = "How the harbour office plans maintenance of the northern quay in winter";
  await stubHuginn(page, {
    reranked: true,
    rows: [{ title: "a.md", collection: "harbour-office-transcripts", relevance: 0.75, matchedChunks: [{ heading, content: "Neap tide", relevance: 0.75 }], metadata: {} }],
  });
  await page.goto("/search?q=tide");
  await page.click(".result-chunks-toggle");
  for (const part of [".result-score", ".chunk-score", ".chunk-label"]) {
    const lines = await page.locator(part).evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    });
    expect(lines, part).toBe(1);
  }
});

test("a line break in the address is a space and the spaces around its words go, in the search and in the form", async ({ page }) => {
  const asked = await stubHuginn(page, { reranked: true });
  await page.goto("/search?q=%20neap%0D%0Atide%0Anow%0Dor%20");
  await expect(page.locator(".result-card")).toHaveCount(2);
  await expect(page.locator("#searchInput")).toHaveValue("neap tide now or");
  expect(new URLSearchParams(asked[0]).get("q")).toBe("neap tide now or");
  const entries = await page.evaluate(() => history.length);
  await page.press("#searchInput", "Enter");
  await expect.poll(() => asked.length).toBe(2);
  expect(await page.evaluate(() => history.length)).toBe(entries);
});

test("a document opened from a result has the focus, gives it back, and Enter held down does not open it again", async ({ page }) => {
  await stubHuginn(page, { reranked: true, rows: ROWS.map((r, i) => ({ ...r, id: `${i}.md` })) });
  await page.route("**/api/search/document/**", (r) => r.fulfill({ json: { text: "Neap tide", metadata: {} } }));
  await page.goto("/search?q=tide");
  const link = page.locator(".index-link").nth(1);
  const panel = page.locator("#docOverlay");
  await link.press("Enter");
  await expect(page.locator("#docPanelBody")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(link).toBeFocused();
  // Held down on Back, whose close puts the focus on the link.
  await link.press("Enter");
  await page.locator(".doc-panel-close").focus();
  for (let i = 0; i < 4; i++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(panel).toBeHidden();
  await expect(link).toBeFocused();
  // A new search has the focus in its field, and keeps it there.
  await link.press("Enter");
  await expect(panel).toBeVisible();
  await search(page, "quay");
  await expect(panel).toBeHidden();
  await expect(page.locator("#searchInput")).toBeFocused();
});
