/**
 * `/search/slides`, and the line about slides on `/search`.
 *
 * Unit tests cover the matching and the route. Only a browser shows that the
 * page searches while you type, keeps its address and Back, drops a late
 * answer, puts the mark over the word on the picture, and fits a phone.
 *
 * It boots its own muninn, because the slides are read from the home folder:
 * HOME is a folder made here, with pictures drawn by the browser. huginn is a
 * stub in this process.
 */
import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SlideSearchAnswer } from "../src/dashboard/views/components/slide-search-answer.ts";
import { TEST_DATABASE_URL } from "../src/test/test-db-url.ts";
import { contrastOf } from "./contrast.ts";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";

const PORT = e2ePort("search-slides");
const HUGINN_PORT = e2ePort("search-slides/huginn");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const HOSTILE = `<img src=x onerror="window.__ran=1"> crane`;

interface Drawn {
  id: string;
  title: string;
  date: string;
  category: string;
  dark?: boolean;
  /** 4:3 instead of 16:9. */
  square?: boolean;
  /** Second and text, drawn in the middle of the picture. */
  slides: [number, string][];
}

const VIDEOS: Drawn[] = [
  { id: "craneVideo1", title: "Cranes of the harbour", date: "2026-03-01", category: "ships", dark: true, slides: [[65, "The harbour crane"], [70, "One more crane"]] },
  { id: "craneVideo2", title: "Lifting things", date: "2026-02-01", category: "ai", square: true, slides: [[3700, "A crane in the snow"]] },
  { id: "hostileVid1", title: HOSTILE, date: "2026-01-01", category: "ai", slides: [[5, `Winch ${HOSTILE}`]] },
  ...Array.from({ length: 60 }, (_, i): Drawn => ({ id: `quay${String(i).padStart(7, "0")}`, title: `Quay ${i}`, date: "2025-01-01", category: ["ships", "health", "career", "entertainment"][i % 4]!, slides: [[1, "A quay"]] })),
];

let scratch: string;
let huginn: Server;
let muninn: ChildProcess;

function startHuginn(): Promise<Server> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const documents = VIDEOS.map(({ id, title, date, category }) => ({ id: `${category}/${id}.md`, title, date, url: `https://www.youtube.com/watch?v=${id}` }));
    res.writeHead(200, { "content-type": "application/json" });
    if (url.pathname === "/api/collection/youtube-summaries/documents") res.end(JSON.stringify({ documents }));
    else if (url.pathname === "/api/search") res.end(JSON.stringify({ results: [{ id: "a.md", title: `About ${url.searchParams.get("q")}.md`, collection: "alpha", relevance: 0.5, matchedChunks: [{ content: "crane" }], metadata: {} }], reranked: true }));
    else res.end(JSON.stringify({ documents: [], collections: [], status: "ok" }));
  });
  return new Promise((resolve) => server.listen(HUGINN_PORT, "127.0.0.1", () => resolve(server)));
}

/** Draws the text on a picture; gives the picture and the box of the text in thousandths. */
async function draw(page: Page, text: string, { dark, square }: Drawn) {
  const { data, box } = await page.evaluate(([text, dark, square]) => {
    const canvas = document.createElement("canvas");
    canvas.width = square ? 960 : 1280;
    canvas.height = 720;
    const g = canvas.getContext("2d")!;
    g.fillStyle = dark ? "#101014" : "#ffffff";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = dark ? "#ffffff" : "#101014";
    g.font = "60px sans-serif";
    g.fillText(text, 200, 380);
    const width = g.measureText(text).width;
    return { data: canvas.toDataURL("image/jpeg").split(",")[1]!, box: [200 / canvas.width, 330 / 720, width / canvas.width, 65 / 720].map((x) => Math.round(x * 1000)) };
  }, [text, dark, square] as const);
  return { picture: Buffer.from(data, "base64"), line: [text, ...box] };
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(90_000);
  await assertPortFree(PORT);
  scratch = mkdtempSync(path.join(tmpdir(), "e2e-search-slides-"));
  const bot = path.join(scratch, "bots", "slidebot");
  mkdirSync(bot, { recursive: true });
  writeFileSync(path.join(bot, "CLAUDE.md"), "# Slide bot\n");
  const page = await browser.newPage();
  for (const video of VIDEOS) {
    const dir = path.join(scratch, "home", ".muninn", "frames", "youtube", video.id);
    mkdirSync(dir, { recursive: true });
    const slides: Record<string, object> = {};
    for (const [second, text] of video.slides) {
      const { picture, line } = await draw(page, text, video);
      writeFileSync(path.join(dir, `${second}.jpg`), picture);
      slides[second] = { bytes: picture.length, lines: [line] };
    }
    writeFileSync(path.join(dir, "text.json"), JSON.stringify({ v: 1, slides }));
  }
  await page.close();
  huginn = await startHuginn();
  muninn = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      HOME: path.join(scratch, "home"),
      DATABASE_URL: TEST_DATABASE_URL,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      MUNINN_BOTS_DIR: path.join(scratch, "bots"),
      KNOWLEDGE_API_URL: `http://127.0.0.1:${HUGINN_PORT}`,
      CLAUDE_USAGE_URL: "http://127.0.0.1:9",
    },
    stdio: "ignore",
  });
  await waitForOwnServer(muninn, `${BASE}/api/live`);
});

test.afterAll(async () => {
  muninn?.kill();
  await new Promise((resolve) => (huginn ? huginn.close(resolve) : resolve(null)));
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const cards = (page: Page) => page.locator(".card");
const count = (page: Page) => page.locator("#count");
const field = (page: Page) => page.getByRole("searchbox", { name: "Search the slides" });
const queryOf = (page: Page) => new URL(page.url()).search;
const chip = (page: Page, name: string) => page.getByRole("button", { name });
const chips = (page: Page) => page.locator("#chips button");

/** Holds each answer to an address with this in it until the returned function is called. */
async function hold(page: Page, part: string): Promise<() => void> {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route((url) => url.href.includes(part), async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

/** Changes what the search answers; `n` is how many cards were asked for. */
const change = (page: Page, to: (answer: SlideSearchAnswer, n: number) => unknown) =>
  page.route("**/api/slides/search?*", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: to(await response.json(), Number(new URL(route.request().url()).searchParams.get("n"))) });
  });

/** Lets a test wait until the page has read an answer and done what it does with it. */
async function watchAnswers(page: Page): Promise<(part: string) => Promise<unknown>> {
  await page.addInitScript(() => {
    const read: string[] = ((window as unknown as { __read: string[] }).__read = []);
    const json = Response.prototype.json;
    Response.prototype.json = async function () {
      const value = await json.call(this);
      setTimeout(() => read.push(this.url));
      return value;
    };
  });
  return (part) => page.waitForFunction((part) => (window as unknown as { __read: string[] }).__read.some((url) => url.includes(part)), part);
}

/** Until the page has been drawn with what has changed: by then it has scrolled and knows how high the field is. */
const drawn = (page: Page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** The colours of the picture at these points from its top left. */
async function coloursOf(page: Page, selector: string, points: [number, number][]): Promise<string[]> {
  const png = (await page.locator(selector).first().screenshot()).toString("base64");
  return page.evaluate(async ([png, points]) => {
    const img = new Image();
    img.src = `data:image/png;base64,${png}`;
    await img.decode();
    const g = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height }).getContext("2d")!;
    g.drawImage(img, 0, 0);
    return points.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data.slice(0, 3)].join());
  }, [png, points] as const);
}

test("it searches while you type, and a card leads to the video at that second", async ({ page }) => {
  await page.goto(`${BASE}/search/slides`);
  await expect(count(page)).toHaveText("Newest first · one from each video. 64 slides in 63 videos.");
  await expect(cards(page).first()).toHaveAccessibleName("Cranes of the harbour, at 1:05");
  await field(page).pressSequentially("crane");
  await expect(count(page)).toContainText("4 slides in 3 videos");
  await field(page).press("Home");
  await field(page).pressSequentially("harbour ");
  await expect(count(page)).toContainText("1 slide in 1 video");
  await expect.poll(() => queryOf(page)).toBe("?q=harbour+crane");
  const card = cards(page).first();
  await expect(card).toHaveAttribute("href", "https://www.youtube.com/watch?v=craneVideo1&t=65s");
  await expect(card).toHaveAttribute("target", "_blank");
  await expect(card).toHaveAttribute("rel", "noopener noreferrer");
  await expect(card).toHaveAccessibleDescription("«The harbour crane»");
  await expect(card.locator("img")).toHaveAttribute("alt", "Slide at 1:05: The harbour crane");
  await expect(card).toContainText("1:05 · 1 Mar 2026");
  await expect(card).not.toContainText("more in this video");
  await field(page).fill("crane");
  await expect(cards(page).filter({ hasText: "Cranes of the harbour" })).toContainText("1 more in this video");
  await field(page).fill("snow");
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page)).toHaveAccessibleName("Lifting things, at 1:01:40");
});

test("the mark lies over the word, also on a picture of another shape", async ({ page }) => {
  for (const [q, share] of [["harbour", 1], ["snow", 0.75]] as const) {
    await page.goto(`${BASE}/search/slides?q=${q}`);
    const img = page.locator(".card img");
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
    const [shot, picture, mark] = await Promise.all([".shot", ".card img", ".shot mark"].map(async (s) => (await page.locator(s).boundingBox())!));
    expect(picture!.width / shot!.width).toBeCloseTo(share, 2);
    // Where the word was drawn: canvas text starts at 200 px, and its width was measured with the same font.
    const word = await page.evaluate((q) => {
      const g = document.createElement("canvas").getContext("2d")!;
      g.font = "60px sans-serif";
      const [before, wide] = q === "harbour" ? ["The ", 1280] : ["A crane in the ", 960];
      return { left: (200 + g.measureText(before).width) / wide, width: g.measureText(q).width / wide };
    }, q);
    expect(Math.abs((mark!.x + 2 - picture!.x) / picture!.width - word.left)).toBeLessThan(0.03);
    expect(Math.abs((mark!.width - 4) / picture!.width - word.width)).toBeLessThan(0.03);
  }
});

test("a late answer does not replace a newer one", async ({ page }) => {
  const read = await watchAnswers(page);
  const release = await hold(page, "search?q=crane&");
  await page.goto(`${BASE}/search/slides`);
  await expect(cards(page).first()).toBeVisible();
  const asked = page.waitForRequest(/q=crane&/);
  await field(page).fill("crane");
  await asked;
  await field(page).fill("harbour");
  await expect(count(page)).toContainText("1 slide in 1 video");
  release();
  await read("q=crane&");
  await expect(count(page)).toContainText("1 slide in 1 video");
  await expect(cards(page)).toHaveCount(1);
});

test("a search that fails takes the old cards and chips away, and the next one brings them back", async ({ page }) => {
  await page.route("**/api/slides/search?q=broken*", (route) => route.fulfill({ status: 500, body: "no" }));
  await page.goto(`${BASE}/search/slides?q=quay`);
  await expect(cards(page)).toHaveCount(48);
  await field(page).fill("broken");
  await expect(count(page)).toHaveText("The search did not answer. Type again to try once more.");
  await expect(cards(page)).toHaveCount(0);
  await expect(chips(page)).toHaveCount(0);
  await expect(page.locator("#more")).toBeHidden();
  await expect(page.locator("#elsewhere")).toBeHidden();
  await field(page).fill("crane");
  await expect(cards(page)).toHaveCount(3);
  await expect(page.locator("#elsewhere")).toBeVisible();
});

test("the address keeps the search, and Back steps through searches, not letters", async ({ page }) => {
  await page.goto(`${BASE}/search/slides`);
  await expect(cards(page).first()).toBeVisible();
  await field(page).pressSequentially("crane", { delay: 130 });
  await expect(count(page)).toContainText("4 slides");
  await page.waitForTimeout(1_600);
  await field(page).fill("quay");
  await expect(count(page)).toContainText("60 slides");
  await page.goBack();
  await expect(count(page)).toContainText("4 slides");
  await expect(field(page)).toHaveValue("crane");
  await page.goBack();
  await expect(count(page)).toContainText("Newest first");
  await expect(field(page)).toHaveValue("");
  await page.goForward();
  await expect(field(page)).toHaveValue("crane");
  await page.reload();
  await expect(field(page)).toHaveValue("crane");
  await expect(count(page)).toContainText("4 slides");
});

test("spaces at the ends of the question are no search and no step, and those of an address go", async ({ page }) => {
  await page.goto(`${BASE}/search/slides?q=%20harbour+%20`);
  await expect(cards(page)).toHaveCount(1);
  await expect(field(page)).toHaveValue("harbour");
  expect(queryOf(page)).toBe("?q=harbour");
  const asked: (string | null)[] = [];
  page.on("request", (request) => request.url().includes("/api/slides/search") && asked.push(new URL(request.url()).searchParams.get("q")));
  const steps = () => page.evaluate(() => history.length);
  const before = await steps();
  await field(page).press("End");
  await field(page).pressSequentially(" ");
  // Longer than a letter waits.
  await page.waitForTimeout(300);
  expect(asked).toEqual([]);
  expect(await steps()).toBe(before);
  await expect(field(page)).toHaveValue("harbour ");
  // The word after the space is a new search, and one step however many letters it has.
  await field(page).pressSequentially("cr", { delay: 150 });
  await expect.poll(() => asked).toEqual(["harbour c", "harbour cr"]);
  await expect.poll(() => queryOf(page)).toBe("?q=harbour+cr");
  expect(await steps()).toBe(before + 1);
  await page.goBack();
  await expect(field(page)).toHaveValue("harbour");
  await page.goForward();
  await expect(field(page)).toHaveValue("harbour cr");

  await page.goto(`${BASE}/search/slides?q=%20+`);
  await expect(count(page)).toContainText("Newest first");
  await expect(field(page)).toHaveValue("");
  expect(queryOf(page)).toBe("");
});

test("after a search that failed, a space is enough to try once more, and after one that worked it asks for nothing", async ({ page }) => {
  await page.route("**/api/slides/search?*", (route) => route.fulfill({ status: 500, body: "no" }), { times: 1 });
  await page.goto(`${BASE}/search/slides?q=crane`);
  await expect(count(page)).toHaveText("The search did not answer. Type again to try once more.");
  await field(page).press("End");
  await field(page).pressSequentially(" ");
  await expect(count(page)).toContainText("4 slides in 3 videos");
  const asked: string[] = [];
  page.on("request", (request) => request.url().includes("/api/slides/search") && asked.push(request.url()));
  for (const at of ["crane ".length, 0]) {
    await field(page).evaluate((field: HTMLInputElement, at) => field.setSelectionRange(at, at), at);
    await field(page).pressSequentially(" ");
    // Longer than a letter waits.
    await page.waitForTimeout(300);
  }
  await expect(field(page)).toHaveValue(" crane  ");
  expect(asked).toEqual([]);
});

/** Each takes nine characters in an address. The server refuses an address of 16 kB. */
const threeBytes = (letters: number) => "\u8239".repeat(letters);
const ONLY_THE_BEGINNING = "Only the beginning of the question was used.";

test("a long question in three-byte letters stays in the field as it was typed, is cut in the address, and the page says that only its beginning was used", async ({ page }) => {
  await page.goto(`${BASE}/search/slides`);
  await expect(cards(page).first()).toBeVisible();
  await field(page).focus();
  await page.keyboard.insertText(threeBytes(2_000));
  await expect(count(page)).toContainText(ONLY_THE_BEGINNING);
  await expect(count(page)).toContainText("No slide says that");
  await expect(field(page)).toHaveValue(threeBytes(2_000));
  expect(asks(page.url())).toBe(threeBytes(600));
  await page.reload();
  await expect(count(page)).toContainText(ONLY_THE_BEGINNING);
  await expect(field(page)).toHaveValue(threeBytes(600));
  await field(page).fill("crane");
  await expect(count(page)).toContainText("4 slides in 3 videos");
  await expect(count(page)).not.toContainText(ONLY_THE_BEGINNING);
});

test("a long question in the address is cut there as well, so that field, address and search agree", async ({ page }) => {
  // Two addresses that the server still takes.
  for (const q of ["crane ".repeat(334).slice(0, 2_000), threeBytes(1_600)]) {
    const asked = page.waitForRequest(/api\/slides\/search/);
    await page.goto(`${BASE}/search/slides?${new URLSearchParams({ q })}`);
    await expect(count(page)).toContainText(ONLY_THE_BEGINNING);
    const kept = q.slice(0, 600).trim();
    await expect(field(page)).toHaveValue(kept);
    expect(new URL(page.url()).searchParams.get("q")).toBe(kept);
    expect(new URL((await asked).url()).searchParams.get("q")).toBe(kept);
  }
});

/** The question in an address. */
const asks = (address: string | null) => new URL(address ?? "", BASE).searchParams.get("q");

/**
 * As typed, as it goes to the slides and stands in their page's address and in
 * every link, and what the slides answer. A field shows it as typed until the
 * page is loaded again or left and come back to. `address` and `inField` where they are not simply the typed text: the
 * browser itself makes a space of a line break.
 */
const ODD: { name: string; typed: string; address?: string; inField?: string; kept: string; found: string }[] = [
  { name: "700 spaces between two words", typed: `crane${" ".repeat(700)}harbour`, kept: "crane harbour", found: "1 slide in 1 video" },
  { name: "line breaks, a tab and a no-break space", typed: " one\r\n\r\nmore\tcrane\u00a0 ", inField: " one  more\tcrane\u00a0 ", kept: "one more crane", found: "1 slide in 1 video" },
  { name: "599 letters and an emoji", typed: `crane ${"y".repeat(593)}\u{1f6a2}`, kept: `crane ${"y".repeat(593)}`, found: "4 slides in 3 videos" },
  { name: "half an emoji", typed: "crane \ufffd\ufffd\ufffd more", address: "crane+%ED%A0%BD+more", kept: "crane \ufffd\ufffd\ufffd more", found: "1 slide in 1 video" },
];
for (const { name, typed, address = encodeURIComponent(typed), inField = typed, kept, found } of ODD) {
  test(`${name}: what goes to the slides, and every link, is the same question on both pages`, async ({ page }) => {
    const asked: (string | null)[] = [];
    page.on("request", (request) => request.url().includes("/api/slides/search") && asked.push(asks(request.url())));
    const elsewhere = page.locator("#elsewhere a");
    const slidesSay = async (inField: string) => {
      await expect(count(page)).toContainText(found);
      await expect(field(page)).toHaveValue(inField);
      expect(asks(page.url())).toBe(kept);
      expect(asked.at(-1)).toBe(kept);
      expect(asks(await elsewhere.getAttribute("href"))).toBe(kept);
      expect(await elsewhere.textContent()).toBe(`Search summaries and transcripts for «${kept}»`);
      expect(asks(await page.locator("#otherSearch").getAttribute("href"))).toBe(kept);
    };
    await page.goto(`${BASE}/search/slides?q=${address}`);
    await slidesSay(kept);

    await page.goto(`${BASE}/search/slides`);
    await expect(count(page)).toContainText("Newest first");
    await field(page).focus();
    await page.keyboard.insertText(typed);
    // Nothing is written back.
    await slidesSay(inField);
    await page.goBack();
    await expect(field(page)).toHaveValue("");
    await page.goForward();
    await slidesSay(kept);

    const toSlides = page.locator("#otherSearch");
    const line = page.locator("#slidesLine a");
    await page.goto(`${BASE}/search?q=${address}`);
    await expect(line).toContainText(found);
    expect([asked.at(-1), asks(await line.getAttribute("href")), asks(await toSlides.getAttribute("href"))]).toEqual([kept, kept, kept]);
    await page.goto(`${BASE}/search`);
    await page.locator("#searchInput").focus();
    await page.keyboard.insertText(typed);
    expect(asks(await toSlides.getAttribute("href"))).toBe(kept);
    await page.locator("#searchInput").press("Enter");
    await expect(line).toContainText(found);
    expect([asked.at(-1), asks(await line.getAttribute("href")), asks(await toSlides.getAttribute("href"))]).toEqual([kept, kept, kept]);
    await line.click();
    await slidesSay(kept);
  });
}

test("a second space between two words asks for nothing, and stays where it was typed", async ({ page }) => {
  await page.goto(`${BASE}/search/slides?q=harbour+crane`);
  await expect(count(page)).toContainText("1 slide in 1 video");
  const asked: string[] = [];
  page.on("request", (request) => request.url().includes("/api/slides/search") && asked.push(request.url()));
  await field(page).press("Home");
  for (let i = 0; i < "harbour".length; i++) await field(page).press("ArrowRight");
  await field(page).pressSequentially("  ");
  // Longer than a letter waits.
  await page.waitForTimeout(300);
  expect(asked).toEqual([]);
  await expect(field(page)).toHaveValue("harbour   crane");
  await field(page).pressSequentially("x");
  await expect.poll(() => asked.map(asks)).toEqual(["harbour x crane"]);
  await expect(field(page)).toHaveValue("harbour  x crane");
});

test("a long question on /search reaches the slides by the switch and by the line", async ({ page }) => {
  await page.goto(`${BASE}/search`);
  const toSlides = page.locator("#otherSearch");
  const line = page.locator("#slidesLine a");
  await page.locator("#searchInput").fill(threeBytes(2_000));
  await expect(toSlides).toHaveAttribute("href", `/search/slides?${new URLSearchParams({ q: threeBytes(600) })}`);
  await toSlides.click();
  await expect(count(page)).toContainText(ONLY_THE_BEGINNING);
  await expect(field(page)).toHaveValue(threeBytes(600));

  await page.goto(`${BASE}/search`);
  await searchDocuments(page, `${"crane ".repeat(50)}${threeBytes(1_800)}`);
  await expect(line).toHaveText("4 slides in 3 videos say the beginning of this too");
  await line.click();
  await expect(count(page)).toContainText(`4 slides in 3 videos`);
  await expect(count(page)).toContainText(ONLY_THE_BEGINNING);
});

test("letters that come fast are one question, and one that waits when Back is pressed is dropped", async ({ page }) => {
  await page.goto(`${BASE}/search/slides`);
  await expect(cards(page).first()).toBeVisible();
  const asked: string[] = [];
  page.on("request", (request) => request.url().includes("/api/slides/search") && asked.push(new URL(request.url()).searchParams.get("q") ?? ""));
  const type = (...texts: string[]) =>
    page.evaluate((texts) => {
      const field = document.querySelector<HTMLInputElement>("#q")!;
      for (const text of texts) {
        field.value = text;
        field.dispatchEvent(new Event("input"));
      }
    }, texts);
  await type("c", "cr", "crane");
  await expect(count(page)).toHaveText(/^4 slides/);
  expect(asked).toEqual(["crane"]);
  await page.evaluate(() => {
    const field = document.querySelector<HTMLInputElement>("#q")!;
    field.value = "cranes";
    field.dispatchEvent(new Event("input"));
    history.back();
  });
  await expect(count(page)).toContainText("Newest first");
  // Longer than a letter waits, and begun after it.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));
  expect(asked).toEqual(["crane", ""]);
  await expect(field(page)).toHaveValue("");
});

test("what is typed before the first answer is no step of its own", async ({ page }) => {
  const read = await watchAnswers(page);
  const release = await hold(page, "search?n=");
  await page.goto(`${BASE}/search/slides`);
  const steps = await page.evaluate(() => history.length);
  await field(page).fill("cra");
  await expect.poll(() => queryOf(page)).toBe("?q=cra");
  release();
  await read("search?n=");
  await field(page).fill("crane");
  await expect.poll(() => queryOf(page)).toBe("?q=crane");
  expect(await page.evaluate(() => history.length)).toBe(steps);
});

test("a chip shows the choice before the answer is there", async ({ page }) => {
  await page.goto(`${BASE}/search/slides?q=crane`);
  await expect(chips(page)).toHaveCount(3);
  const release = await hold(page, "cat=ai");
  await chip(page, "AI 2").click();
  await expect(chip(page, "AI 2")).toHaveAttribute("aria-pressed", "true");
  await expect(cards(page)).toHaveCount(3);
  // The second press takes it off, although no answer has come.
  await chip(page, "AI 2").click();
  await expect(chip(page, "AI 2")).toHaveAttribute("aria-pressed", "false");
  await expect(chip(page, "All")).toHaveAttribute("aria-pressed", "true");
  expect(queryOf(page)).toBe("?q=crane");
  release();
});

for (const kind of ["little", "nothing"]) {
  test(`the kind «${kind}» in the address is none to choose`, async ({ page }) => {
    await page.goto(`${BASE}/search/slides?q=crane&kind=${kind}`);
    await expect(count(page)).toContainText("4 slides");
    await expect(chip(page, "All")).toHaveAttribute("aria-pressed", "true");
    expect(queryOf(page)).toBe("?q=crane");
  });
}

test("a chosen category stays in view when nothing in it has the words", async ({ page }) => {
  await page.goto(`${BASE}/search/slides?q=quay&cat=ai`);
  await expect(count(page)).toContainText("No slide says that");
  await expect(chip(page, "AI 0")).toHaveAttribute("aria-pressed", "true");
  await expect(chips(page)).toHaveText(["All", "Career 15", "Entertainment 15", "Health 15", "Ships 15", "AI 0"]);
});

test("without words the line counts what is shown, and says «Newest first» only of videos with a date", async ({ page }) => {
  await page.goto(`${BASE}/search/slides?cat=ai`);
  await expect(count(page)).toHaveText("Newest first · one from each video. 2 slides in 2 videos.");
  await change(page, (answer) => ({ ...answer, hits: answer.hits.map((hit) => ({ ...hit, date: null })) }));
  await page.reload();
  await expect(count(page)).toHaveText("One from each video · 2 slides in 2 videos.");
});

test("what the line says of no slides at all, and of more than are shown", async ({ page }) => {
  await change(page, (answer) => ({ ...answer, videos: 201 }));
  await page.goto(`${BASE}/search/slides?q=crane`);
  await expect(count(page)).toContainText("The best 200 are shown.");
  await change(page, (answer) => ({ ...answer, ofSlides: 0, slides: 0, videos: 0, hits: [] }));
  await page.reload();
  await expect(count(page)).toHaveText("No slide has been read yet");
});

test("a chip narrows the search, says how many, and a second press takes it off", async ({ page }) => {
  await page.goto(`${BASE}/search/slides?q=crane`);
  await expect(chip(page, "All")).toHaveAttribute("aria-pressed", "true");
  await expect(chips(page)).toHaveText(["All", "AI 2", "Ships 2"]);
  await chip(page, "AI 2").click();
  await expect(count(page)).toContainText("2 slides in 2 videos");
  await expect(chip(page, "AI 2")).toHaveAttribute("aria-pressed", "true");
  await expect(chip(page, "AI 2")).toBeFocused();
  await expect(chip(page, "Ships 2")).toBeVisible();
  expect(queryOf(page)).toBe("?q=crane&cat=ai");
  await chip(page, "AI 2").click();
  await expect(count(page)).toContainText("4 slides in 3 videos");
  await page.goBack();
  await expect(count(page)).toContainText("2 slides in 2 videos");
});

test("«Show more» after 48, and / puts the cursor in the field", async ({ page }) => {
  await page.goto(`${BASE}/search/slides?q=quay`);
  await expect(field(page)).toBeFocused();
  await expect(cards(page)).toHaveCount(48);
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(cards(page)).toHaveCount(60);
  await expect(cards(page).nth(48)).toBeFocused();
  await expect(page.getByRole("button", { name: "Show more" })).toBeHidden();
  // Together with Ctrl or Cmd it is the browser's.
  for (const keys of ["Control+/", "Meta+/"]) await page.keyboard.press(keys);
  await expect(cards(page).nth(48)).toBeFocused();
  await page.keyboard.press("/");
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("quay");
  // In the field it is a letter like any other.
  await field(page).fill("24");
  await field(page).pressSequentially("/7");
  await expect(field(page)).toHaveValue("24/7");
  await expect.poll(() => queryOf(page)).toBe("?q=24%2F7");
  await field(page).fill("quay");
  await expect(cards(page)).toHaveCount(48);
  // A chip begins from the top too.
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(cards(page)).toHaveCount(60);
  await chip(page, "Ships 15").click();
  await expect(cards(page)).toHaveCount(15);
  await chip(page, "Ships 15").click();
  await expect(cards(page)).toHaveCount(48);
});

test("«Show more» leaves the cursor where it has been put since", async ({ page }) => {
  await page.goto(`${BASE}/search/slides?q=quay`);
  await expect(cards(page)).toHaveCount(48);
  const release = await hold(page, "n=96");
  await page.getByRole("button", { name: "Show more" }).click();
  await field(page).focus();
  release();
  await expect(cards(page)).toHaveCount(60);
  await expect(field(page)).toBeFocused();
});

test("a card without a picture has no rings, and an address that is none leads nowhere", async ({ page }) => {
  await page.route("**/api/frames/**", (route) => route.abort());
  await change(page, (answer) => ({ ...answer, hits: answer.hits.map((hit) => ({ ...hit, url: "javascript:alert(1)" })) }));
  await page.goto(`${BASE}/search/slides?q=harbour`);
  await expect(cards(page)).toHaveCount(1);
  await expect(page.locator(".shot mark")).toHaveCount(0);
  expect(await cards(page).getAttribute("href")).toBeNull();
});

test("a white slide has an edge on the light page, and the ring at hover is seen", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`${BASE}/search/slides?q=quay`);
  const img = page.locator(".card img").first();
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
  const [edge, slide] = await coloursOf(page, ".shot", [[0, 60], [10, 60]]);
  expect(slide).toBe("255,255,255");
  expect(edge).not.toBe(slide);
  await page.locator(".card").first().hover();
  const accent = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.color = "var(--accent)";
    const colour = getComputedStyle(probe).color.match(/\d+/g)!.slice(0, 3).join();
    probe.remove();
    return colour;
  });
  // Beside the picture, where nothing can lie over it.
  expect(await coloursOf(page, "main", await page.locator(".shot").first().evaluate((shot) => {
    const [picture, main] = [shot.getBoundingClientRect(), shot.closest("main")!.getBoundingClientRect()];
    const [x, y] = [Math.round(picture.left - main.left), Math.round(picture.top - main.top + 60)];
    return [[x - 2, y], [x - 1, y]] as [number, number][];
  }))).toEqual([accent, accent]);
});

test("the field stays in view, and pictures far down are not fetched yet", async ({ page }) => {
  await page.goto(`${BASE}/search/slides?q=quay`);
  await expect(cards(page)).toHaveCount(48);
  expect(await page.locator(".card img").last().getAttribute("loading")).toBe("lazy");
  await cards(page).last().scrollIntoViewIfNeeded();
  await expect(field(page)).toBeInViewport();
});

for (const [width, look] of [[1280, ""], [375, ""], [760, "larger text"]] as const) {
  test(`going up with Shift+Tab at ${width} px${look && `, ${look}`}, no card lies under the field`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await page.goto(`${BASE}/search/slides`);
    await expect(cards(page)).toHaveCount(48);
    // The field grows after the page has been drawn.
    if (look) await page.addStyleTag({ content: "#q { font-size: 30px } #chips button { font-size: 30px }" });
    await drawn(page);
    await cards(page).nth(23).focus();
    const under: string[] = [];
    for (let i = 22; i >= 0; i--) {
      await page.keyboard.press("Shift+Tab");
      await expect(cards(page).nth(i)).toBeFocused();
      const [top, bottom] = await page.evaluate(() => [document.activeElement!.getBoundingClientRect().top, document.querySelector(".find")!.getBoundingClientRect().bottom]);
      // The line round the focused card is drawn 6 px outside it.
      if (top! - 6 < bottom!) under.push(`card ${i}: ${Math.round(bottom! - top!)} px`);
    }
    expect(under).toEqual([]);
  });
}

test("after a press on a card, too, there is room for the field when the browser scrolls to it", async ({ page }) => {
  await page.goto(`${BASE}/search/slides`);
  await expect(cards(page)).toHaveCount(48);
  const room = () => page.evaluate(() => [getComputedStyle(document.documentElement).scrollPaddingTop, `${(document.querySelector(".find") as HTMLElement).offsetHeight + 12}px`]);
  expect((await room())[0]).toBe("auto");
  // The button stays down: a whole click would open the video.
  await cards(page).first().hover();
  await page.mouse.down();
  await expect(cards(page).first()).toBeFocused();
  const [given, wanted] = await room();
  expect(given).toBe(wanted);
});

test("in a low window a card that does not fit is not hidden more by the field than below the window", async ({ page }) => {
  await page.setViewportSize({ width: 812, height: 375 });
  await page.goto(`${BASE}/search/slides`);
  await expect(cards(page)).toHaveCount(48);
  await cards(page).nth(12).focus();
  for (let i = 11; i >= 6; i--) {
    await page.keyboard.press("Shift+Tab");
    await expect(cards(page).nth(i)).toBeFocused();
    const [under, below] = await page.evaluate(() => {
      const { top, bottom } = document.activeElement!.getBoundingClientRect();
      return [document.querySelector(".find")!.getBoundingClientRect().bottom - top, bottom - innerHeight];
    });
    expect(under!, `card ${i}`).toBeLessThanOrEqual(below!);
  }
});

for (const width of [1280, 375]) {
  test(`at ${width} px the page stays where it is when the field or a chip is used far down`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await page.goto(`${BASE}/search/slides`);
    await expect(cards(page)).toHaveCount(48);
    await cards(page).nth(8).focus();
    await page.evaluate(() => scrollTo(0, 400));
    const stays = async (after: string) => {
      await drawn(page);
      expect(await page.evaluate(() => scrollY), after).toBe(400);
    };
    await page.keyboard.press("/");
    await expect(field(page)).toBeFocused();
    await stays("/");
    await field(page).pressSequentially(" ");
    await stays("a letter");
    await page.keyboard.press("Tab");
    await expect(chip(page, "All")).toBeFocused();
    await stays("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(chips(page).nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(cards(page)).not.toHaveCount(48);
    await expect(chips(page).nth(1)).toBeFocused();
    await stays("a chip");
  });
}

/** As if the word stood on slides of so many videos. */
const answerWith = (page: Page, videos: number) =>
  change(page, (answer, n) => ({ ...answer, videos, hits: Array.from({ length: Math.min(n, videos) }, (_, i) => answer.hits[i % answer.hits.length]) }));

// With 60 the button goes, with 100 it stays.
for (const videos of [60, 100]) test(`in a low window «Show more» leaves the page where it is, with ${videos} videos`, async ({ page }) => {
  await page.setViewportSize({ width: 812, height: 375 });
  await answerWith(page, videos);
  await page.goto(`${BASE}/search/slides?q=quay`);
  await expect(cards(page)).toHaveCount(48);
  const end = await page.evaluate(() => (scrollTo(0, document.body.scrollHeight), scrollY));
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(cards(page).nth(48)).toBeFocused();
  await drawn(page);
  expect(await page.evaluate(() => scrollY)).toBe(end);
});

test("«Show more» stops at 200", async ({ page }) => {
  await answerWith(page, 300);
  await page.goto(`${BASE}/search/slides?q=quay`);
  const more = page.getByRole("button", { name: "Show more" });
  for (const shown of [48, 96, 144, 192]) {
    await expect(cards(page)).toHaveCount(shown);
    await more.click();
  }
  await expect(cards(page)).toHaveCount(200);
  await expect(more).toBeHidden();
});

test("nothing found, and the way to the same search in documents and back", async ({ page }) => {
  await page.goto(`${BASE}/search/slides`);
  await expect(page.locator("#elsewhere")).toBeHidden();
  await field(page).fill("nowhere & never");
  await expect(count(page)).toContainText("No slide says that");
  await expect(cards(page)).toHaveCount(0);
  await expect(page.locator("#elsewhere a")).toBeVisible();
  await expect(page.locator("#elsewhere a")).toHaveAttribute("href", "/search?q=nowhere+%26+never");
  await page.getByRole("navigation", { name: "Search in" }).getByRole("link", { name: "Documents" }).click();
  await expect(page.locator("#searchInput")).toHaveValue("nowhere & never");
  await page.locator("#searchInput").fill("harbour");
  await page.getByRole("navigation", { name: "Search in" }).getByRole("link", { name: "Slides" }).click();
  await expect(field(page)).toHaveValue("harbour");
  await expect(cards(page)).toHaveCount(1);
});

/** Searches from the field of `/search`. */
async function searchDocuments(page: Page, q: string): Promise<void> {
  await page.locator("#searchInput").fill(q);
  await page.locator("#searchInput").press("Enter");
}

test("/search says how many slides say it too", async ({ page }) => {
  const read = await watchAnswers(page);
  const line = page.locator("#slidesLine a");
  const asked: string[] = [];
  page.on("request", (request) => /\/api\/(slides|search)\/search/.test(request.url()) && asked.push(request.url().slice(BASE.length)));
  await page.goto(`${BASE}/search`);
  await expect(line).toBeHidden();
  await page.locator("#searchBtn").click();
  await searchDocuments(page, "crane");
  await expect(line).toHaveText("4 slides in 3 videos say this too");
  await expect(line).toHaveAttribute("href", "/search/slides?q=crane");
  // Nothing for the empty field, and of the slides only the numbers: no cards, and no wait for their titles.
  expect(asked).toEqual(["/api/slides/search?q=crane&n=0", "/api/search/search?q=crane&limit=10"]);
  await page.goBack();
  await expect(page.locator("#searchInput")).toHaveValue("");
  await expect(line).toBeHidden();
  await expect(page.locator("#otherSearch")).toHaveAttribute("href", "/search/slides");
  await searchDocuments(page, "harbour");
  await expect(line).toHaveText("1 slide in 1 video says this too");
  await searchDocuments(page, "nowhere");
  await read("slides/search?q=nowhere");
  await expect(page.locator(".result-card")).toContainText("About nowhere");
  await expect(line).toBeHidden();

  const release = await hold(page, "slides/search?q=snow");
  await searchDocuments(page, "snow");
  await expect(page.locator(".result-card")).toContainText("About snow");
  await searchDocuments(page, "harbour");
  await expect(line).toHaveText("1 slide in 1 video says this too");
  release();
  await read("slides/search?q=snow");
  await expect(line).toHaveAttribute("href", "/search/slides?q=harbour");
  await page.goto(`${BASE}/search?q=crane`);
  await expect(line).toHaveText("4 slides in 3 videos say this too");
});

for (const width of [1280, 390, 375]) {
  test(`/search at ${width} px: nothing moves when the line comes, changes and goes`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const read = await watchAnswers(page);
    const line = page.locator("#slidesLine a");
    const places = () => page.locator(".search-switch, #statsBar, #searchInput, .filters, #resultCount, .result-card").evaluateAll((all) => all.map((e) => Math.round(e.getBoundingClientRect().top)));
    const release = await hold(page, "slides/search?q=crane");
    await page.goto(`${BASE}/search`);
    const field = (await page.locator("#searchInput").boundingBox())!.y;
    await page.goto(`${BASE}/search?q=crane`);
    await expect(page.locator(".result-card")).toContainText("About crane");
    await expect(line).toBeHidden();
    const before = await places();
    expect(before).toHaveLength(6);
    release();
    await expect(line).toHaveText("4 slides in 3 videos say this too");
    await expect(line).toBeVisible();
    expect(await places()).toEqual(before);
    expect((await page.locator("#searchInput").boundingBox())!.y).toBe(field);
    // At 375 px it depends on the letters of the machine whether there is room beside the switch: both are right.
    if (width !== 375) {
      const [beside, toggle] = [(await line.boundingBox())!, (await page.locator(".search-switch").boundingBox())!];
      expect(beside.x >= toggle.x + toggle.width && beside.y < toggle.y + toggle.height, "the line stands beside the switch").toBe(true);
    }
    // The longest one can be higher than its place.
    for (const text of ["", "1,204 slides in 1,038 videos say the beginning of this too"]) {
      expect(await line.evaluate((a, text) => {
        if (text) a.textContent = text;
        const range = document.createRange(), box = (e: Element) => e.getBoundingClientRect();
        range.selectNodeContents(a);
        const words = range.getBoundingClientRect(), touched = ["header", ".search-switch", ".pghdr-title"].filter((s) => {
          const r = box(document.querySelector(s)!);
          return words.left < r.right && words.right > r.left && words.top < r.bottom && words.bottom > r.top;
        });
        return { touched, whole: words.left >= 0 && words.right <= Math.min(innerWidth, box(a).right) && words.height > 0 };
      }, text), text || "the line").toEqual({ touched: [], whole: true });
    }
    expect(await places()).toEqual(before);
    for (const q of ["harbour", "nowhere"]) {
      await searchDocuments(page, q);
      await read(`slides/search?q=${q}`);
      await expect(page.locator(".result-card")).toContainText(`About ${q}`);
      expect(await places(), q).toEqual(before);
    }
  });
}

test("/search with huginn down: the line leads to the slides, and Back and a reload bring the question again", async ({ page }) => {
  await page.route("**/api/search/{health,search?*}", (route) => route.fulfill({ status: 503, json: { error: "Knowledge API unreachable" } }));
  await page.goto(`${BASE}/search`);
  await expect(page.locator("#errorBanner")).toBeVisible();
  await page.locator("#searchInput").fill("crane");
  await page.locator("#searchBtn").click();
  const line = page.locator("#slidesLine a");
  await expect(line).toHaveText("4 slides in 3 videos say this too");
  await line.click();
  await expect(cards(page)).toHaveCount(3);
  await page.goBack();
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await expect(page.locator("#searchInput")).toHaveValue("crane");
    await expect(line).toHaveText("4 slides in 3 videos say this too");
  }
});

for (const width of [1280, 375]) {
  test(`/search at ${width} px: the red line has room above it, and takes none when it is not shown`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const spaceUnderSwitch = (below: string) =>
      page.evaluate((below) => document.querySelector(below)!.getBoundingClientRect().top - document.querySelector(".search-switch-row")!.getBoundingClientRect().bottom, below);
    await page.goto(`${BASE}/search?q=crane`);
    await expect(page.locator(".result-card")).toHaveCount(1);
    expect(await spaceUnderSwitch(".page-top")).toBe(0);
    await page.route("**/api/search/{health,search?*}", (route) => route.fulfill({ status: 503, body: "{}" }));
    await page.reload();
    await expect(page.locator("#errorBanner")).toBeVisible();
    expect(await spaceUnderSwitch("#errorBanner")).toBe(12);
  });
}

test("markup in a title or on a slide is shown as text", async ({ page }) => {
  await page.goto(`${BASE}/search/slides?q=winch`);
  await expect(cards(page).locator("b")).toHaveText(HOSTILE);
  await expect(cards(page).locator(".said")).toHaveText(`«Winch ${HOSTILE}»`);
  await expect(cards(page).locator("img")).toHaveCount(1);
  expect(await page.evaluate(() => (window as { __ran?: number }).__ran)).toBeUndefined();
});

test("a phone: one column, nothing wider than the screen, targets to press", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto(`${BASE}/search/slides?q=crane`);
  await expect(cards(page)).toHaveCount(3);
  // The keyboard of the phone would cover the cards.
  await expect(field(page)).not.toBeFocused();
  const lefts = await cards(page).evaluateAll((all) => all.map((c) => c.getBoundingClientRect().left));
  expect(new Set(lefts).size).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  const heights = await page.locator(".slides a, .slides button:visible, .slides input").evaluateAll((all) => all.map((e) => e.getBoundingClientRect().height));
  expect(heights.length).toBeGreaterThan(6);
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(40);
  // Every chip is on one line then, which scrolls by itself.
  await page.goto(`${BASE}/search/slides`);
  await expect(page.locator("#chips button")).toHaveCount(6);
  expect(await page.locator("#chips").evaluate((chips) => chips.scrollWidth > chips.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.goto(`${BASE}/search?q=crane`);
  await expect(page.locator("#slidesLine a")).toBeVisible();
  for (const target of ["#slidesLine a", ".search-switch a >> nth=0", ".search-switch a >> nth=1"]) {
    expect((await page.locator(target).boundingBox())!.height).toBeGreaterThanOrEqual(40);
  }
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`${colorScheme}: every text can be read, and the mark is seen on a dark and on a light slide`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto(`${BASE}/search/slides?q=crane`);
    await expect(cards(page)).toHaveCount(3);
    for (const text of ["#count", "#count b", ".lead", ".card b", ".card .said", ".card > span:last-child", "#chips button[aria-pressed=true]", "#chips button[aria-pressed=false]", ".search-switch a[aria-current]", ".search-switch a:not([aria-current])", "#elsewhere", "#elsewhere a"]) {
      expect(await contrastOf(page.locator(text).first()), text).toBeGreaterThanOrEqual(4.5);
    }
    const rings = await page.locator(".shot mark").first().evaluate((mark) => getComputedStyle(mark).boxShadow.match(/rgba?\([^)]+\)/g)!);
    const luminance = (rgb: string) => {
      const [r, g, b] = rgb.match(/[\d.]+/g)!.map((v) => (Number(v) / 255 <= 0.04045 ? Number(v) / 255 / 12.92 : ((Number(v) / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    for (const slide of ["rgb(16, 16, 20)", "rgb(255, 255, 255)"]) {
      const contrast = (ring: string) => (Math.max(luminance(ring), luminance(slide)) + 0.05) / (Math.min(luminance(ring), luminance(slide)) + 0.05);
      expect(Math.max(...rings.map(contrast)), slide).toBeGreaterThanOrEqual(4.5);
    }
  });
}
