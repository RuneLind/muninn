/**
 * The slide viewer on `/search/slides`, and the row «Slides from the video» on
 * a wiki page that is about a video.
 *
 * Unit tests cover the names, the texts and the route. Only a browser shows
 * that Back, Forward and a reload treat an open viewer as a step, that the
 * focus comes back, that a finger turns the slides and still scrolls, and that
 * the row moves nothing on the page.
 *
 * It boots its own muninn, because the slides are read from the home folder:
 * HOME is a folder made here, with pictures drawn by the browser. huginn is a
 * stub in this process.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { TEST_DATABASE_URL } from "../src/test/test-db-url.ts";
import { FIND_LAST_KEY } from "../src/dashboard/views/components/wiki-find.ts";
import { PALETTES } from "../src/dashboard/views/components/palettes.ts";
import { contrastOf, paintedContrast } from "./contrast.ts";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";

const PORT = e2ePort("slide-viewer");
const HUGINN_PORT = e2ePort("slide-viewer/huginn");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const HOSTILE = `<img src=x onerror="window.__ran=1"> tour`;
const LONG = "Sentence about the quay. ".repeat(60);

interface Tour {
  id: string;
  title: string;
  /** Second and headline. */
  slides: [number, string][];
  sections?: Record<number, string>;
  /** What the model that chose the slides said of them. */
  about?: Record<number, string>;
  length?: number;
}

const HARBOUR: Tour = {
  id: "harborTour1",
  title: "A tour of the harbour",
  slides: [[60, "The harbour crane"], [600, "x9 zz"], ...Array.from({ length: 10 }, (_, i): [number, string] => [1200 + i * 60, `The crane at quay ${i}${i === 5 ? " and the winch at the quay" : ""}`])],
  sections: { 60: "Cranes and winches" },
  length: 2400,
};
const WINCH: Tour = { id: "winchTour_2", title: "All about winches", slides: [[5, "Winch and rope"], [90, "Rope and winch"]] };
const NASTY: Tour = { id: "nastyTour_3", title: HOSTILE, slides: [[7, "Nasty lines"]], sections: { 7: HOSTILE } };
/** The first slide has no headline, and what was said of it is long. */
const ROPES: Tour = {
  id: "ropesTour_4",
  title: "Every rope has a splice",
  slides: [[30, "x9 zz"], [90, "Every rope has a splice"]],
  about: { 30: "ropes for each crane at night, with the times the pilots gave for each winch and what each of them weighs today", 90: "not needed" },
};
const TOURS = [HARBOUR, WINCH, NASTY, ROPES];

const watch = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const source = (id: string, body: string) => `---\ntitle: "Page ${id}"\ntype: source\nurl: ${watch(id)}\n---\n\n${body}`;
const PAGES: Record<string, string> = {
  "sources/harbour.md": source(HARBOUR.id, `The lead of the page. ${LONG}\n\n## First section\n\nMore, and [the winches](winches.md).\n\n${Array.from({ length: 12 }, (_, i) => `## Part ${i}\n\n${LONG}\n`).join("\n")}\n\nBack to [[winches]].\n`),
  "sources/winches.md": source(WINCH.id, "The lead.\n\n## First section\n\nText.\n"),
  "sources/shows-one.md": source(HARBOUR.id, `Text.\n\n![Slide](/api/frames/youtube/${HARBOUR.id}/60.jpg)\n\n## First section\n\nText.\n`),
  "sources/two-videos.md": source(HARBOUR.id, `Text.\n\n![Slide](/api/frames/youtube/${WINCH.id}/5.jpg)\n\n![Slide](/api/frames/youtube/${HARBOUR.id}/60.jpg)\n\n## First section\n\nText.\n`),
  "concepts/quotes.md": `---\ntitle: Quotes\ntype: concept\n---\n\nLead.\n\n![The harbour crane](/api/frames/youtube/${HARBOUR.id}/60.jpg)\n\nAfter it.\n\n- One ![Slide at 00:33:19](/api/frames/youtube/${HARBOUR.id}/1999.jpg)\n\n![Elsewhere](https://pictures.example/a.jpg)\n\n## First section\n\nText.\n`,
  "sources/ropes.md": source(ROPES.id, "The lead.\n\n## First section\n\nText.\n"),
  "sources/no-slides.md": source("nothingKept", "Text.\n\n## First section\n\nText.\n"),
  "concepts/hub.md": `---\ntitle: Hub\ntype: concept\nsources:\n  - ${watch(HARBOUR.id)}\n---\n\nSee ${watch(HARBOUR.id)}.\n\n## First section\n\nText.\n`,
};

let scratch: string;
let huginn: Server;
let muninn: ChildProcess;

const clock = (s: number) => [s / 3600, (s / 60) % 60, s % 60].map((n) => String(Math.floor(n)).padStart(2, "0")).join(":");
function savedText({ id, title, slides, sections = {}, length }: Tour) {
  const summary = slides.map(([second]) => `${sections[second] ? `## ${sections[second]}\n\n` : ""}![Slide](/api/frames/youtube/${id}/${second}.jpg)`).join("\n\n");
  const transcript = Array.from({ length: 20 }, (_, i) => `### [${clock(i * 120)}]\n\n${Array.from({ length: 200 }, (_, k) => `word${i}x${k}`).join(" ")}`).join("\n\n");
  return { text: `# ${title}\n\n${summary}\n\nWinch and rope, crane at the quay, lines.\n\n## Transcript\n\n${transcript}\n`, metadata: { author: "A. Pilot", duration_sec: length } };
}

function startHuginn(): Promise<Server> {
  const server = createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    res.writeHead(200, { "content-type": "application/json" });
    const tour = TOURS.find(({ id }) => url === `/api/document/youtube-summaries/ships/${id}.md`);
    if (tour) res.end(JSON.stringify(savedText(tour)));
    else if (url === "/api/collection/youtube-summaries/documents") res.end(JSON.stringify({ documents: TOURS.map(({ id, title }) => ({ id: `ships/${id}.md`, title, date: "2026-03-01", url: watch(id) })) }));
    else res.end(JSON.stringify({ documents: [], collections: [], status: "ok" }));
  });
  return new Promise((resolve) => server.listen(HUGINN_PORT, "127.0.0.1", () => resolve(server)));
}

/** A picture with the text at its top; every other one is light. */
async function draw(page: Page, text: string, dark: boolean) {
  const { data, width } = await page.evaluate(([text, dark]) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 1280, height: 720 });
    const g = canvas.getContext("2d")!;
    g.fillStyle = dark ? "#101014" : "#ffffff";
    g.fillRect(0, 0, 1280, 720);
    g.fillStyle = dark ? "#ffffff" : "#101014";
    g.font = "80px sans-serif";
    g.fillText(text, 128, 200);
    return { data: canvas.toDataURL("image/jpeg").split(",")[1]!, width: g.measureText(text).width };
  }, [text, dark] as const);
  return { picture: Buffer.from(data, "base64"), line: [text, 100, 185, Math.round(width / 1.28), 100] };
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(90_000);
  await assertPortFree(PORT);
  scratch = mkdtempSync(path.join(tmpdir(), "e2e-slide-viewer-"));
  const bot = path.join(scratch, "bots", "slidebot");
  const wiki = path.join(scratch, "wiki");
  mkdirSync(bot, { recursive: true });
  writeFileSync(path.join(bot, "CLAUDE.md"), "# Slide bot\n");
  writeFileSync(path.join(bot, "config.json"), JSON.stringify({ wikiDir: wiki }));
  for (const [file, text] of Object.entries(PAGES)) {
    mkdirSync(path.dirname(path.join(wiki, file)), { recursive: true });
    writeFileSync(path.join(wiki, file), text);
  }
  const page = await browser.newPage();
  for (const { id, slides, about } of TOURS) {
    const dir = path.join(scratch, "home", ".muninn", "frames", "youtube", id);
    mkdirSync(dir, { recursive: true });
    const read: Record<string, object> = {};
    for (const [i, [second, text]] of slides.entries()) {
      const { picture, line } = await draw(page, text, i % 2 === 0);
      writeFileSync(path.join(dir, `${second}.jpg`), picture);
      read[second] = { bytes: picture.length, lines: [line] };
    }
    writeFileSync(path.join(dir, "text.json"), JSON.stringify({ v: 1, slides: read }));
    if (about) writeFileSync(path.join(dir, "about.json"), JSON.stringify({ v: 1, slides: Object.fromEntries(Object.entries(about).map(([second, about]) => [second, { kind: "chart", about }])) }));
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

const viewer = (page: Page) => page.getByRole("dialog");
const heading = (page: Page) => viewer(page).getByRole("heading", { level: 3 });
const close = (page: Page) => viewer(page).getByRole("button", { name: "Close" });
const current = (page: Page) => viewer(page).locator(".sv-thumbs [aria-current=true]");
const facts = (page: Page) => viewer(page).locator(".sv-head p");
const card = (page: Page, title: string) => page.locator(".card", { hasText: title });

async function openHarbour(page: Page): Promise<Locator> {
  await page.goto(`${BASE}/search/slides?q=harbour`);
  const found = card(page, HARBOUR.title);
  await found.click();
  await expect(facts(page)).toContainText("12 slides");
  return found;
}

/** Holds every answer about `id` until it is released, and then gives it with these facts changed. */
async function hold(page: Page, id: string, changed: object = {}): Promise<() => Promise<void>> {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const route = `**/api/slides/video/youtube/${id}`;
  await page.route(route, async (r) => {
    await held;
    const response = await r.fetch();
    await r.fulfill({ response, json: { ...((await response.json()) as object), ...changed } });
  });
  return async () => {
    const late = page.waitForResponse((res) => res.url().endsWith(`/video/youtube/${id}`));
    release();
    await (await late).finished();
    await page.waitForTimeout(100);
  };
}

/** A closed viewer takes its step in the history with it, a moment later. */
const stepIsGone = (page: Page) => expect.poll(() => page.evaluate(() => "slideViewer" in ((history.state as object | null) ?? {}))).toBe(false);

const countOf = (page: Page, part: string) => {
  const seen: string[] = [];
  page.on("request", (req) => void (req.url().includes(part) && seen.push(req.url())));
  return seen;
};

const THEMES = [{ id: "light", base: "light" }, { id: "dark", base: "dark" }, ...PALETTES];
const inTheme = (page: Page, id: string) => page.addInitScript((id) => localStorage.setItem("muninn-theme", id), id);

type Rgb = [number, number, number];
/** What is painted in this row of pixels, from left to right, or in this column, from top to bottom. */
async function painted(page: Page, x: number, y: number, width: number, height = 1): Promise<Rgb[]> {
  const shot = await page.screenshot({ clip: { x, y, width, height } });
  return page.evaluate(async ([png, width, height]) => {
    const img = Object.assign(new Image(), { src: `data:image/png;base64,${png}` });
    await img.decode();
    const g = Object.assign(document.createElement("canvas"), { width, height }).getContext("2d")!;
    g.drawImage(img, 0, 0);
    return Array.from({ length: width * height }, (_, i) => [...g.getImageData(i % width, Math.floor(i / width), 1, 1).data].slice(0, 3) as Rgb);
  }, [shot.toString("base64"), width, height] as const);
}
function contrast(a: Rgb, b: Rgb): number {
  const light = (c: Rgb) => c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
  const [low, high] = [light(a), light(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
}

/** `--border-secondary` has 1.33 or more here, beside a white slide in the light themes and a dark one in the dark ones; `--border-primary` has 1.2 or less in the search. */
const SEEN = 1.25;
/** How much the strongest line at a picture's side differs from both the picture and what is beside it: the least of its four sides. */
async function edgeOf(shot: Locator): Promise<number> {
  await shot.scrollIntoViewIfNeeded();
  await expect(shot.locator("img")).toHaveJSProperty("naturalWidth", 1280);
  const { x, y, width, height } = (await shot.boundingBox())!;
  const [left, right, top, bottom] = [x, x + width, y, y + height].map(Math.round) as [number, number, number, number];
  const [across, down] = [Math.round(x + width * 0.7), Math.round(y + height / 2)];
  const sides = {
    left: await painted(shot.page(), left - 3, down, 9),
    right: (await painted(shot.page(), right - 6, down, 9)).reverse(),
    top: await painted(shot.page(), across, top - 3, 1, 9),
    bottom: (await painted(shot.page(), across, bottom - 6, 1, 9)).reverse(),
  };
  return Math.min(
    ...Object.entries(sides).map(([side, line]) => {
      // The picture itself is whole up to its side.
      expect(contrast(line[5]!, line[8]!), side).toBeLessThan(1.02);
      return Math.max(...line.map((c) => Math.min(contrast(c, line[0]!), contrast(c, line[8]!))));
    }),
  );
}

test.describe("the viewer", () => {
  test("shows the slide with the words marked, what was said, where it stands, and the ways on", async ({ page }) => {
    await openHarbour(page);
    await expect(viewer(page)).toHaveAccessibleName(HARBOUR.title);
    await expect(facts(page)).toHaveText("A. Pilot · 1 Mar 2026 · 40 min · 12 slides");
    await expect(heading(page)).toHaveText("The harbour crane");
    await expect(viewer(page).locator(".sv-time")).toContainText("1:00");
    const side = viewer(page).locator(".sv-side");
    await expect(side).toContainText("In the summary, underCranes and winches");
    // A slide after one minute is in the middle of a piece of two.
    await expect(side.locator(".sv-said")).toContainText(/^… word0x9\d .*word0x100 .*…$/);
    const play = viewer(page).getByRole("link", { name: "Play from 1:00" });
    await expect(play).toHaveAttribute("href", `${watch(HARBOUR.id)}&t=60s`);
    await expect(play).toHaveAttribute("target", "_blank");
    await expect(play).toHaveAttribute("rel", "noopener noreferrer");
    await expect(viewer(page).getByRole("link", { name: "Wiki page" })).toHaveAttribute("href", "/wiki?wiki=slidebot&relPath=sources%2Fharbour.md");
    await expect(viewer(page).locator(".sv-stage img")).toHaveJSProperty("naturalWidth", 1280);
    await expect(viewer(page).locator(".sv-stage mark")).toHaveCount(1);
    await expect(current(page)).toHaveAccessibleName("The harbour crane, at 1:00");
    await expect(viewer(page).getByRole("group", { name: "The video's slides" }).getByRole("button")).toHaveCount(12);
    const places = await viewer(page).locator(".sv-track i").evaluateAll((marks) => marks.map((m) => (m as HTMLElement).style.left));
    expect(places.slice(0, 3)).toEqual(["2.5%", "25%", "50%"]);
    await expect(viewer(page).locator(".sv-ends > span").last()).toHaveText("40:00");
    // A screen reader hears of the next slide, and has the small pictures in place of the marks.
    await expect(viewer(page).locator(".sv-time")).toHaveAttribute("aria-live", "polite");
    await expect(viewer(page).locator(".sv-track")).toHaveAttribute("aria-hidden", "true");
    // The line around the picture lies on it, so it needs the picture's round corners.
    await expect(viewer(page).locator(".sv-stage img")).toHaveCSS("border-radius", "8px");
  });

  test("the keys go through all slides and around, and only the first keeps its marks", async ({ page }) => {
    await openHarbour(page);
    await page.keyboard.press("ArrowRight");
    await expect(heading(page)).toHaveText("Slide 2 of 12");
    await expect(viewer(page).locator(".sv-stage img")).toHaveAttribute("src", /\/600\.jpg$/);
    await expect(viewer(page).locator("mark")).toHaveCount(0);
    await expect(current(page)).toHaveAccessibleName("Slide 2 of 12, at 10:00");
    await expect(current(page)).toHaveCount(1);
    await expect(viewer(page).getByRole("link", { name: "Play from 10:00" })).toBeVisible();
    await expect(viewer(page).locator(".sv-side")).toContainText("In the summary, underCranes and winches");
    await page.keyboard.press("ArrowLeft");
    await expect(viewer(page).locator(".sv-stage mark")).toHaveCount(1);
    await page.keyboard.press("ArrowLeft");
    await expect(heading(page)).toHaveText("The crane at quay 9");
    await expect(current(page)).toBeInViewport({ ratio: 0.9 });
    for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowRight");
    await expect(heading(page)).toHaveText("The crane at quay 9");
    // With another key held it is the browser's, and alone it is only the viewer's.
    await page.evaluate(() => {
      const w = window as { __taken?: boolean[] };
      w.__taken = [];
      window.addEventListener("keydown", (e: KeyboardEvent) => e.key.startsWith("Arrow") && setTimeout(() => w.__taken!.push(e.defaultPrevented)), true);
    });
    for (const key of ["Control+ArrowRight", "Alt+ArrowRight", "Meta+ArrowRight"]) await page.keyboard.press(key);
    await expect(heading(page)).toHaveText("The crane at quay 9");
    await page.keyboard.press("ArrowRight");
    await expect(heading(page)).toHaveText("The harbour crane");
    await expect.poll(() => page.evaluate(() => (window as { __taken?: boolean[] }).__taken)).toEqual([false, false, false, true]);
  });

  test("a small picture or a place on the length leads to its slide, and the focus follows the keys", async ({ page }) => {
    await openHarbour(page);
    await viewer(page).getByRole("button", { name: "The crane at quay 0, at 20:00" }).click();
    await expect(heading(page)).toHaveText("The crane at quay 0");
    await page.keyboard.press("ArrowRight");
    await expect(current(page)).toBeFocused();
    await expect(current(page)).toHaveAccessibleName("The crane at quay 1, at 21:00");
    const track = (await viewer(page).locator(".sv-track").boundingBox())!;
    await page.mouse.click(track.x + track.width * 0.22, track.y + 5);
    await expect(heading(page)).toHaveText("Slide 2 of 12");
  });

  test("«Play from …» and «Wiki page» keep the focus from slide to slide, so the keys go on", async ({ page }) => {
    await openHarbour(page);
    for (const name of [/^Play from/, "Wiki page"]) {
      const link = viewer(page).getByRole("link", { name });
      await link.focus();
      for (const [key, slide] of [["ArrowRight", "Slide 2 of 12"], ["ArrowRight", "The crane at quay 0"], ["ArrowLeft", "Slide 2 of 12"], ["ArrowLeft", "The harbour crane"]] as const) {
        await page.keyboard.press(key);
        await expect(heading(page)).toHaveText(slide);
        await expect(link).toBeFocused();
      }
    }
  });

  test("Escape, the cross and a click outside close it; the focus and the search are as they were", async ({ page }) => {
    const found = await openHarbour(page);
    const searches = countOf(page, "/api/slides/search");
    const address = page.url();
    await expect(close(page)).toBeFocused();
    const ways = [
      () => page.keyboard.press("Escape"),
      () => close(page).click(),
      () => page.mouse.click(5, 5),
      () => page.goBack(),
    ];
    for (const way of ways) {
      // As in Safari, which gives no focus to what is clicked.
      if (!(await viewer(page).isVisible())) await found.evaluate((card: HTMLElement) => (card.blur(), card.click()));
      await expect(viewer(page)).toBeVisible();
      await way();
      await expect(viewer(page)).toBeHidden();
      await expect(found).toBeFocused();
      expect(page.url()).toBe(address);
      // So Back leaves the page it was opened on.
      await stepIsGone(page);
      // And what the browser does with the page's place after Back from another page is as it was.
      await expect.poll(() => page.evaluate(() => history.scrollRestoration)).toBe("auto");
    }
    expect(searches).toEqual([]);
    // A step that the page makes at the same address is the page's own: it hears of the way back.
    await page.evaluate(() => {
      history.pushState({ own: true }, "");
      addEventListener("popstate", () => ((window as { __heard?: boolean }).__heard = true));
    });
    await page.goBack();
    await expect.poll(() => page.evaluate(() => (window as { __heard?: boolean }).__heard)).toBe(true);
    await page.goBack();
    expect(page.url()).toBe("about:blank");
  });

  test("a click between its parts, and a drag that ends outside, do not close it", async ({ page }) => {
    await openHarbour(page);
    const box = (await viewer(page).boundingBox())!;
    await page.mouse.click(box.x + 3, box.y + box.height / 2);
    const said = (await viewer(page).locator(".sv-said").boundingBox())!;
    await page.mouse.move(said.x + 20, said.y + 20);
    await page.mouse.down();
    await page.mouse.move(5, 5);
    await page.mouse.up();
    await page.waitForTimeout(100);
    await expect(viewer(page)).toBeVisible();
  });

  test("Forward opens it again, and a reload opens the slide on screen, with the marks on theirs", async ({ page }) => {
    await openHarbour(page);
    await page.goBack();
    await expect(viewer(page)).toBeHidden();
    await page.goForward();
    await expect(heading(page)).toHaveText("The harbour crane");
    await expect(viewer(page).locator(".sv-stage mark")).toHaveCount(1);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => page.evaluate(() => (history.state as { slideViewer: { at: number } }).slideViewer.at)).toBe(600);
    const release = await hold(page, HARBOUR.id);
    await page.reload();
    await expect(viewer(page).locator(".sv-time")).toHaveText("10:00");
    // The card's address is that of its own slide's second, not of this one's.
    await expect(viewer(page).locator(".sv-go a:visible, .sv-go a[href]")).toHaveCount(0);
    await release();
    await expect(facts(page)).toContainText("12 slides");
    await expect(heading(page)).toHaveText("Slide 2 of 12");
    await expect(viewer(page).locator("mark")).toHaveCount(0);
    await expect(viewer(page).getByRole("link", { name: "Wiki page" })).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await expect(viewer(page).locator(".sv-stage mark")).toHaveCount(1);
    await page.goBack();
    await expect(viewer(page)).toBeHidden();
    await expect(page.locator("#count")).toContainText("1 slide in 1 video");
  });

  for (const older of [false, true]) {
    test(`Back, Forward and Escape one right after the other close it and stay on the page${older ? ", also in a browser without the Navigation API" : ""}`, async ({ page }) => {
      if (older) await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
      await openHarbour(page);
      const address = page.url();
      for (let i = 0; i < 15; i++) {
        await page.goBack();
        await page.goForward();
        await page.keyboard.press("Escape");
        await stepIsGone(page);
        expect(page.url()).toBe(address);
        await expect(viewer(page)).toBeHidden();
        await page.goForward();
        await expect(viewer(page)).toBeVisible();
      }
      await page.keyboard.press("Escape");
      await stepIsGone(page);
      await page.goBack();
      expect(page.url()).toBe("about:blank");
    });
  }

  test("closing it while the reader's own Back is under way goes one step, not two", async ({ page }) => {
    const found = await openHarbour(page);
    const address = page.url();
    for (let i = 0; i < 10; i++) {
      await page.evaluate(() => {
        const dialog = document.querySelector("dialog")!;
        dialog.addEventListener("close", () => history.back(), { capture: true, once: true });
        dialog.close();
      });
      await stepIsGone(page);
      await page.waitForTimeout(50); // a second step would come now
      expect(page.url()).toBe(address);
      await expect(viewer(page)).toBeHidden();
      await found.click();
      await expect(viewer(page)).toBeVisible();
    }
  });

  test("a step back that does not take place is no error on the page", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await openHarbour(page);
    // In Safari it is enough that the reader goes elsewhere in the same moment. Chromium only gives up a step that a page refuses.
    await page.evaluate(() => (window as unknown as { navigation: EventTarget }).navigation.addEventListener("navigate", (e) => e.preventDefault(), { once: true }));
    await page.keyboard.press("Escape");
    await expect(viewer(page)).toBeHidden();
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => "slideViewer" in (history.state as object))).toBe(true);
    expect(errors).toEqual([]);
  });

  for (const [when, closed] of [["before the browser has told of the closing", false], ["while its step is on the way out", true]] as const) {
    test(`opened again ${when}, it stays open and has one step`, async ({ page }) => {
      const found = await openHarbour(page);
      await found.evaluate(async (card, closed) => {
        const dialog = document.querySelector("dialog")!;
        const told = new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }));
        dialog.close();
        if (closed) await told;
        (card as HTMLElement).click();
      }, closed);
      await page.waitForTimeout(100); // the step on its way out is gone now
      await expect(viewer(page)).toBeVisible();
      expect(await page.evaluate(() => "slideViewer" in (history.state as object))).toBe(true);
      await page.keyboard.press("Escape");
      await stepIsGone(page);
      await expect(found).toBeFocused();
      await page.goBack();
      expect(page.url()).toBe("about:blank");
    });
  }

  for (const older of [false, true]) {
    test(`two steps back from an open viewer show the page's own step${older ? ", also in a browser without the Navigation API" : ""}`, async ({ page }) => {
      if (older) await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
      await page.goto(`${BASE}/search/slides`);
      await expect(page.locator(".card")).toHaveCount(TOURS.length);
      await page.waitForTimeout(100); // a search under way would write its address in the same step
      await page.locator("#chips button", { hasText: "Ships" }).click();
      await expect.poll(() => page.url()).toContain("cat=ships");
      await expect(page.locator("#chips button", { hasText: "Ships" })).toHaveAttribute("aria-pressed", "true");
      await page.locator(".card").first().click();
      await expect(viewer(page)).toBeVisible();
      await page.evaluate(() => history.go(-2));
      await expect(viewer(page)).toBeHidden();
      await expect.poll(() => page.url()).toBe(`${BASE}/search/slides`);
      await expect(page.locator("#chips button", { hasText: "Ships" })).toHaveAttribute("aria-pressed", "false");
    });

    test(`two steps back at once from an open viewer, and forward: the search is at the reader's place${older ? ", also in a browser without the Navigation API" : ""}`, async ({ page }) => {
      if (older) await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
      await page.setViewportSize({ width: 1280, height: 420 });
      await page.goto(`${BASE}/search/slides`);
      await expect(page.locator(".card")).toHaveCount(TOURS.length);
      await page.waitForTimeout(100); // a search under way would write its address in the same step
      const ships = page.locator("#chips button", { hasText: "Ships" });
      await ships.click();
      await expect(ships).toHaveAttribute("aria-pressed", "true");
      const found = page.locator(".card").last();
      await found.evaluate((card) => {
        window.scrollTo(0, 150);
        (card as HTMLElement).click();
      });
      await expect(viewer(page)).toBeVisible();
      expect(await page.evaluate(() => scrollY)).toBe(150);
      await page.waitForTimeout(300); // the browser notes a place a moment after the scroll
      await page.evaluate(() => {
        history.back();
        history.back();
      });
      await expect(ships).toHaveAttribute("aria-pressed", "false");
      await expect(viewer(page)).toBeHidden();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.goForward();
      await expect(ships).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(150);
      expect(await page.evaluate(() => history.scrollRestoration)).toBe("auto");
    });
  }

  for (const [how, back] of [["in a new step", 1], ["in a new step", 2], ["in the viewer's step", 1]] as const) {
    test(`a question sent ${how} just as a card is opened, and ${back} back: the answer is the address's`, async ({ page }) => {
      const newStep = how === "in a new step";
      await page.goto(`${BASE}/search/slides?q=${newStep ? "harbour" : "harbou"}`);
      await expect(page.locator("#count")).toContainText("1 slide");
      await page.waitForTimeout(100);
      if (newStep) await page.evaluate(() => dispatchEvent(new PopStateEvent("popstate"))); // as a pause does
      else await page.locator("#q").fill("harbour"); // the question before went on until now
      await page.waitForTimeout(200);
      await page.evaluate(() => {
        const field = document.querySelector<HTMLInputElement>("#q")!;
        field.value = "winch";
        field.dispatchEvent(new Event("input"));
        document.querySelector<HTMLElement>(".card")!.click();
      });
      await expect.poll(() => page.url()).toContain("q=winch");
      await expect(card(page, WINCH.title)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(viewer(page)).toBeHidden();
      const isHarbour = async () => {
        await expect(page.locator("#q")).toHaveValue("harbour");
        await expect(page.locator(".card")).toHaveCount(1);
        await expect(card(page, HARBOUR.title)).toHaveCount(1);
        expect(page.url()).toContain("q=harbour");
      };
      await page.evaluate((back) => history.go(-back), back);
      await isHarbour();
      if (back === 2 || !newStep) return expect(viewer(page)).toBeHidden();
      await expect(viewer(page)).toHaveAccessibleName(HARBOUR.title);
      await page.keyboard.press("Escape");
      await stepIsGone(page);
      await isHarbour();
    });
  }

  test("with Cmd or Ctrl, or the middle button, a card is a link to the video", async ({ page, context }) => {
    await context.route("https://www.youtube.com/**", (route) => route.fulfill({ body: "the video" }));
    await page.goto(`${BASE}/search/slides?q=harbour`);
    for (const how of [{ modifiers: ["ControlOrMeta" as const] }, { button: "middle" as const }]) {
      const opens = context.waitForEvent("page");
      await card(page, HARBOUR.title).click(how);
      const tab = await opens;
      await tab.waitForURL(`${watch(HARBOUR.id)}&t=60s`);
      await tab.close();
      await expect(viewer(page)).toBeHidden();
    }
  });

  test("the picture is there before the answer, and a late answer does not fill the next video", async ({ page }) => {
    const release = await hold(page, HARBOUR.id);
    await page.goto(`${BASE}/search/slides`);
    await card(page, HARBOUR.title).click();
    await expect(viewer(page)).toHaveAccessibleName(HARBOUR.title);
    await expect(viewer(page).locator(".sv-stage img")).toHaveJSProperty("naturalWidth", 1280);
    await expect(facts(page)).toHaveText("");
    await close(page).click();
    await card(page, WINCH.title).click();
    await expect(facts(page)).toHaveText("A. Pilot · 1 Mar 2026 · 2 slides");
    await release();
    await expect(viewer(page)).toHaveAccessibleName(WINCH.title);
    await expect(viewer(page).locator(".sv-thumbs button")).toHaveCount(2);
    // Nobody knows how long this one is, but it goes on after its last slide.
    await expect(viewer(page).locator(".sv-ends > span").last()).toHaveText("");
    expect(await viewer(page).locator(".sv-track i").evaluateAll((marks) => marks.map((mark) => parseFloat((mark as HTMLElement).style.left) < 100))).toEqual([true, true]);
  });

  test("when the connection is lost, the slide is still there and it says so", async ({ page }) => {
    await page.route("**/api/slides/video/**", (route) => route.abort());
    await page.goto(`${BASE}/search/slides?q=harbour`);
    await card(page, HARBOUR.title).click();
    await expect(facts(page)).toContainText("did not load");
    await expect(viewer(page).locator(".sv-stage img")).toHaveJSProperty("naturalWidth", 1280);
    // In a low window the facts have one line; this sentence is not cut there.
    await page.setViewportSize({ width: 320, height: 480 });
    expect(await facts(page).evaluate((p) => p.scrollWidth - p.clientWidth)).toBeLessThanOrEqual(0);
    expect((await look(page)).whole).toBe(true);
  });

  test("markup in a title or a heading is shown as text", async ({ page }) => {
    await page.goto(`${BASE}/search/slides?q=nasty`);
    await page.locator(".card").click();
    await expect(viewer(page)).toHaveAccessibleName(HOSTILE);
    await expect(viewer(page).locator(".sv-side")).toContainText("onerror");
    await expect(viewer(page).locator("img")).toHaveCount(2);
    expect(await page.evaluate(() => (window as { __ran?: number }).__ran)).toBeUndefined();
  });

  for (const { id, base } of THEMES) {
    test(`${id}: every text can be read, and what has the focus or is on screen can be told`, async ({ page }) => {
      await inTheme(page, id);
      await openHarbour(page);
      for (const text of ["h2", "h3", ".sv-head p", ".sv-time span", ".sv-side b", ".sv-side p", ".sv-said", ".sv-btn", ".sv-quiet", ".sv-ends > span", ".sv-thumbs button[aria-current=true] > span", ".sv-thumbs button[aria-current=false] > span", ".sv-close"]) {
        expect(await contrastOf(viewer(page).locator(text).first()), text).toBeGreaterThanOrEqual(4.5);
      }
      // The picture, the length and the small pictures stand in the window without scrolling.
      expect(await viewer(page).evaluate((d) => d.scrollHeight - d.clientHeight)).toBeLessThanOrEqual(1);
      expect(await paintedContrast(viewer(page).locator(".sv-track [aria-current=true]"), { fill: true })).toBeGreaterThanOrEqual(3);
      await page.keyboard.press("Tab"); // the ring comes with the keyboard only
      for (const name of [/^Play from/, "Wiki page"]) {
        const link = viewer(page).getByRole("link", { name });
        const { x, y, height } = (await link.boundingBox())!;
        const beside = () => painted(page, Math.round(x) - 7, Math.round(y + height / 2), 16);
        const rest = await beside();
        await link.focus();
        const ringed = await beside();
        expect(Math.max(...ringed.slice(0, 7).map((c) => contrast(c, ringed[0]!)))).toBeGreaterThanOrEqual(3);
        await close(page).focus();
        await link.hover();
        const under = (await beside())[15]!;
        expect(under).not.toEqual(rest[15]);
        const ink = await link.evaluate((e) => getComputedStyle(e).color.match(/\d+/g)!.map(Number) as [number, number, number]);
        expect(contrast(under, ink), `${name} under the pointer`).toBeGreaterThanOrEqual(4.5);
        await page.mouse.move(5, 5);
      }
    });

    test(`${id}: a picture as light or dark as the page has an edge, in the search, the viewer and the row`, async ({ page }) => {
      await inTheme(page, id);
      const [words, at] = base === "light" ? ["winch+quay", 7] : ["harbour", 0];
      await page.goto(`${BASE}/search/slides?q=${words}`);
      const found = card(page, HARBOUR.title);
      expect(await edgeOf(found.locator(".shot"))).toBeGreaterThan(SEEN);
      await found.click();
      await expect(facts(page)).toContainText("12 slides");
      expect(await edgeOf(viewer(page).locator(".sv-stage .shot"))).toBeGreaterThan(SEEN);
      expect(await edgeOf(thumbs(page).nth(at + 2).locator(".shot"))).toBeGreaterThan(SEEN);
      await page.goto(wikiPage("sources/harbour.md"));
      // The first and the last one of its colour.
      for (const i of [at % 2, 10 + (at % 2)]) expect(await edgeOf(shots(page).nth(i).locator(".shot"))).toBeGreaterThan(SEEN);
    });
  }
});

test("a card half under the search field shows nothing beside it", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 420 });
  await page.goto(`${BASE}/search/slides`);
  const shot = page.locator(".card .shot").first();
  await expect(page.locator(".card")).toHaveCount(TOURS.length);
  const { x, right, y } = await shot.evaluate((picture) => {
    const field = document.querySelector(".find")!;
    // Scrolled, the field stands at the top of the window.
    scrollBy(0, picture.getBoundingClientRect().top - field.getBoundingClientRect().height + 60);
    const [under, over] = [picture.getBoundingClientRect(), field.getBoundingClientRect()];
    return { x: Math.round(under.left), right: Math.round(under.right), y: Math.round(over.bottom) - 30 };
  });
  expect((await shot.boundingBox())!.y).toBeLessThan(y - 20);
  for (const [side, from] of [["left", x - 4], ["right", right]] as const) {
    const beside = await painted(page, from, y, 4);
    expect(beside, side).toEqual(Array(4).fill(beside[side === "left" ? 0 : 3]));
  }
});

const shots = (page: Page) => rowOf(page).getByRole("button");
const videoAsked = (page: Page) => countOf(page, "/api/slides/video/");
const thumbs = (page: Page) => viewer(page).locator(".sv-thumbs button");
const play = (page: Page) => viewer(page).getByRole("link", { name: /^Play from/ });
const said = (page: Page) => viewer(page).locator(".sv-said");
/** The box beside the picture that scrolls. */
const texts = (page: Page) => viewer(page).getByRole("group", { name: "About this slide" });
/** Which marks on the length are the current one. */
const onLength = (page: Page) => viewer(page).locator(".sv-track i").evaluateAll((marks) => marks.flatMap((mark, i) => (mark.getAttribute("aria-current") === "true" ? [i] : [])));
const rowAt = (page: Page) => viewer(page).locator(".sv-thumbs").evaluate((row) => row.scrollLeft);

/** Gives the answers in turn: what huginn's documents add is left out, or none comes. The rest are the server's own. */
async function answers(page: Page, ...turns: ("without texts" | "fails" | { title: string | null } | { page: string | null; author?: string })[]): Promise<void> {
  await page.route("**/api/slides/video/**", async (route) => {
    const turn = turns.shift();
    if (!turn) return route.continue();
    if (turn === "fails") return route.fulfill({ status: 500, json: { error: "down" } });
    const response = await route.fetch();
    const whole = (await response.json()) as { slides: object[] };
    const json = turn === "without texts" ? { ...whole, author: null, length: null, slides: whole.slides.map((s) => ({ ...s, said: null, section: null })) } : { ...whole, ...turn };
    await route.fulfill({ response, json });
  });
}

/** Where these parts of the viewer stand. The width of a title and the height of a name follow their words. */
const places = (page: Page, parts: string[]) =>
  viewer(page).evaluate((d, parts) => Object.fromEntries(parts.map((part) => {
    const box = d.querySelector(part === "dialog" ? ":scope" : part)?.getBoundingClientRect() ?? d.getBoundingClientRect();
    return [part, [box.left, box.top, part === "h2" ? 0 : box.width, part === ".sv-time h3" ? 0 : box.height].map(Math.round)];
  })), parts);

test.describe("until the answer is there", () => {
  test("the row and the viewer share one request, and once it is answered each opening asks anew", async ({ page }) => {
    const asked = videoAsked(page);
    const release = await hold(page, HARBOUR.id);
    await page.goto(wikiPage("sources/harbour.md"));
    await shots(page).nth(2).click();
    await expect(heading(page)).toHaveText("Slide 3 of 12");
    await expect(thumbs(page)).toHaveCount(12);
    await release();
    await expect(facts(page)).toContainText("12 slides");
    await expect(heading(page)).toHaveText("The crane at quay 0");
    await expect(shots(page).nth(0)).toHaveAccessibleName("1:00 The harbour crane");
    expect(asked).toHaveLength(1);
    await page.unroute(`**/api/slides/video/youtube/${HARBOUR.id}`);
    await page.goBack();
    await expect(viewer(page)).toBeHidden();
    await page.goForward();
    await expect.poll(() => asked.length).toBe(2);
    await page.keyboard.press("Escape");
    await stepIsGone(page);
    await shots(page).nth(0).click();
    await expect.poll(() => asked.length).toBe(3);
    await expect(shots(page).nth(0)).toHaveAccessibleName("1:00 The harbour crane");
  });

  test("two videos at once have a request each", async ({ page }) => {
    const asked = videoAsked(page);
    const releases = [await hold(page, HARBOUR.id), await hold(page, WINCH.id)];
    await page.goto(`${BASE}/search/slides`);
    for (const { title } of [HARBOUR, WINCH]) {
      await card(page, title).click();
      await page.keyboard.press("Escape");
      await stepIsGone(page);
    }
    await card(page, HARBOUR.title).click();
    for (const release of releases.reverse()) await release();
    await expect(facts(page)).toContainText("12 slides");
    expect(asked.map((url) => url.split("/").at(-1))).toEqual([HARBOUR.id, WINCH.id]);
  });

  test("closed and opened again before the answer: still one request, and it fills the viewer", async ({ page }) => {
    const asked = videoAsked(page);
    const release = await hold(page, HARBOUR.id);
    await page.goto(`${BASE}/search/slides?q=harbour`);
    for (let i = 0; i < 3; i++) {
      await card(page, HARBOUR.title).click();
      await expect(viewer(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await stepIsGone(page);
    }
    await card(page, HARBOUR.title).click();
    await release();
    await expect(facts(page)).toContainText("12 slides");
    await expect(said(page)).toBeVisible();
    expect(asked).toHaveLength(1);
  });

  test("an answer that comes after the viewer was closed opens nothing, and the next opening asks", async ({ page }) => {
    const asked = videoAsked(page);
    const release = await hold(page, HARBOUR.id);
    await page.goto(`${BASE}/search/slides?q=harbour`);
    await card(page, HARBOUR.title).click();
    await page.keyboard.press("Escape");
    await stepIsGone(page);
    await release();
    await expect(viewer(page)).toBeHidden();
    await card(page, HARBOUR.title).click();
    await expect(facts(page)).toContainText("12 slides");
    expect(asked).toHaveLength(2);
  });

  test("after an answer that fails or lacks the texts or the wiki page, the next opening has them", async ({ page }) => {
    await answers(page, "fails", "without texts", { page: null }, { page: "//elsewhere.test/page", author: "B. Pilot" });
    await page.goto(`${BASE}/search/slides?q=harbour`);
    const wiki = viewer(page).getByRole("link", { name: "Wiki page" });
    const withoutPage = (author: string) => async () => {
      await expect(facts(page)).toHaveText(`${author} · 1 Mar 2026 · 40 min · 12 slides`);
      await expect(said(page)).toBeVisible();
      await expect(wiki).toHaveCount(0);
    };
    // The last answer stands until the new one is there, so each has other facts than the one before.
    const seen = [
      async () => expect(facts(page)).toContainText("did not load"),
      async () => {
        await expect(facts(page)).toHaveText("1 Mar 2026 · 12 slides");
        await expect(said(page)).toHaveCount(0);
        await expect(wiki).toBeVisible();
      },
      withoutPage("A. Pilot"),
      withoutPage("B. Pilot"),
      async () => {
        await expect(wiki).toBeVisible();
        await expect(facts(page)).toHaveText("A. Pilot · 1 Mar 2026 · 40 min · 12 slides");
      },
    ];
    for (const isAsAnswered of seen) {
      await card(page, HARBOUR.title).click();
      await isAsAnswered();
      await page.keyboard.press("Escape");
      await stepIsGone(page);
    }
  });

  test("a slide that was kept after the first opening is there at the next one", async ({ page }) => {
    const folder = path.join(scratch, "home", ".muninn", "frames", "youtube", WINCH.id);
    const later = path.join(folder, "120.jpg");
    let second = 5;
    await page.route("**/api/slides/search?**", async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as { hits: object[] };
      await route.fulfill({ response, json: { ...json, hits: json.hits.map((hit) => ({ ...hit, second })) } });
    });
    await page.goto(`${BASE}/search/slides?q=winc`);
    await card(page, WINCH.title).click();
    await expect(facts(page)).toContainText("2 slides");
    await page.keyboard.press("Escape");
    await stepIsGone(page);
    copyFileSync(path.join(folder, "90.jpg"), later);
    try {
      second = 120;
      await page.locator("#q").fill("winch");
      await expect(card(page, WINCH.title)).toHaveAccessibleName(/2:00$/);
      await card(page, WINCH.title).click();
      await expect(viewer(page).locator(".sv-time")).toContainText("2:00");
      await expect(facts(page)).toContainText("3 slides");
      await expect(viewer(page).locator(".sv-time")).toContainText("2:00");
      await expect(current(page)).toHaveAccessibleName(/2:00$/);
    } finally {
      rmSync(later);
    }
  });

  test("a video opened twice is whole at once the second time, stays so while it asks, and also when that fails", async ({ page }) => {
    await page.goto(`${BASE}/search/slides?q=harbour`);
    const isWhole = async () => {
      await expect(facts(page)).toHaveText("A. Pilot · 1 Mar 2026 · 40 min · 12 slides", { timeout: 500 });
      await expect(heading(page)).toHaveText("The harbour crane", { timeout: 500 });
      await expect(said(page)).toBeVisible({ timeout: 500 });
      await expect(thumbs(page).nth(11)).toBeVisible({ timeout: 500 });
      await expect(viewer(page).locator(".sv-track")).toBeVisible({ timeout: 500 });
    };
    await card(page, HARBOUR.title).click();
    await expect(facts(page)).toContainText("12 slides");
    await page.keyboard.press("ArrowRight");
    await expect(heading(page)).toHaveText("Slide 2 of 12");
    await page.keyboard.press("Escape");
    await stepIsGone(page);
    const release = await hold(page, HARBOUR.id);
    await card(page, HARBOUR.title).click();
    await isWhole();
    // Made anew, a small picture is blank for a moment.
    const small = await thumbs(page).nth(3).elementHandle();
    await still(texts(page));
    const before = await places(page, ["dialog", "h2", ".sv-head p", ".sv-stage", ".sv-time h3", ".sv-said", ".sv-btn", ".sv-track", ".sv-thumbs"]);
    await release();
    await isWhole();
    expect(await places(page, Object.keys(before))).toEqual(before);
    expect(await small!.evaluate((thumb) => thumb.isConnected)).toBe(true);
    await page.keyboard.press("Escape");
    await stepIsGone(page);
    await page.unroute(`**/api/slides/video/youtube/${HARBOUR.id}`);
    await answers(page, "fails");
    const failed = page.waitForResponse((res) => res.status() === 500);
    await card(page, HARBOUR.title).click();
    await failed;
    await page.waitForTimeout(100);
    await isWhole();
  });

  test("another video, opened at the same second, shows nothing of the one before", async ({ page }) => {
    await page.route("**/api/slides/search?**", async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as { hits: object[] };
      await route.fulfill({ response, json: { ...json, hits: json.hits.map((hit) => ({ ...hit, second: 60 })) } });
    });
    await page.goto(`${BASE}/search/slides`);
    await card(page, HARBOUR.title).click();
    await expect(facts(page)).toContainText("12 slides");
    await page.keyboard.press("Escape");
    await stepIsGone(page);
    await hold(page, WINCH.id);
    await card(page, WINCH.title).click();
    await expect(viewer(page)).toHaveAccessibleName(WINCH.title);
    await expect(facts(page)).toHaveText("");
    await expect(said(page)).toHaveCount(0);
    await expect(thumbs(page)).toHaveCount(1);
  });

  test("a request that hangs is given up after ten seconds, and the next opening asks again", async ({ page }) => {
    await page.addInitScript(() => {
      const after = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = (ms) => after(((window as { __waits?: number }).__waits = ms) / 20);
    });
    const asked = videoAsked(page);
    let hangs = true;
    await page.route("**/api/slides/video/**", (route) => (hangs ? undefined : route.continue()));
    await page.goto(wikiPage("sources/harbour.md"));
    await expect(shots(page).first()).toBeVisible();
    await shots(page).nth(0).click();
    await expect(facts(page)).toContainText("did not load");
    expect(await page.evaluate(() => (window as { __waits?: number }).__waits)).toBe(10_000);
    expect(asked).toHaveLength(1);
    await expect(shots(page).nth(0)).toHaveAccessibleName("1:00 Slide 1");
    hangs = false;
    await page.keyboard.press("Escape");
    await stepIsGone(page);
    await shots(page).nth(0).click();
    await expect(facts(page)).toContainText("12 slides");
    expect(asked).toHaveLength(2);
  });

  test("the answer leaves the small pictures as they stand: the row's place, the focus and a press", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 720 });
    const release = await hold(page, HARBOUR.id);
    await page.goto(wikiPage("sources/harbour.md"));
    await shots(page).nth(0).click();
    await expect(thumbs(page)).toHaveCount(12);
    await viewer(page).locator(".sv-thumbs").evaluate((row) => (row.scrollLeft = 300));
    const { x, y } = (await thumbs(page).nth(5).boundingBox())!;
    await page.mouse.move(x + 60, y + 30);
    await page.mouse.down();
    await expect(thumbs(page).nth(5)).toBeFocused();
    await release();
    await expect(facts(page)).toContainText("12 slides");
    expect(await rowAt(page)).toBe(300);
    await expect(thumbs(page).nth(5)).toBeFocused();
    await expect(thumbs(page).nth(5)).toHaveAccessibleName("The crane at quay 3, at 23:00");
    await expect(current(page)).toHaveAccessibleName("The harbour crane, at 1:00");
    expect(await onLength(page)).toEqual([0]);
    await page.mouse.up();
    await expect(heading(page)).toHaveText("The crane at quay 3");
    await expect(current(page)).toHaveAccessibleName("The crane at quay 3, at 23:00");
  });

  test("an answer without the opened slide shows the first one, in the row and after a reload too", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 720 });
    const slides = HARBOUR.slides.slice(0, 10).map(([second, name]) => ({ second, name, section: null, said: null, url: watch(HARBOUR.id) }));
    const release = await hold(page, HARBOUR.id, { slides });
    await page.goto(wikiPage("sources/harbour.md"));
    await shots(page).nth(11).click();
    await expect(heading(page)).toHaveText("Slide 12 of 12");
    await expect.poll(() => rowAt(page)).toBeGreaterThan(300);
    await thumbs(page).nth(11).focus();
    await release();
    const isFirst = async () => {
      await expect(facts(page)).toContainText("10 slides");
      await expect(heading(page)).toHaveText("The harbour crane");
      await expect(viewer(page).locator(".sv-stage img")).toHaveAttribute("src", /\/60\.jpg$/);
      await expect(thumbs(page)).toHaveCount(10);
      await expect(current(page)).toHaveAccessibleName("The harbour crane, at 1:00");
      expect(await onLength(page)).toEqual([0]);
      expect(await rowAt(page)).toBe(0);
    };
    await isFirst();
    await expect(current(page)).toBeFocused();
    await expect.poll(() => page.evaluate(() => (history.state as { slideViewer: { at: number } }).slideViewer.at)).toBe(60);
    await page.reload();
    await isFirst();
  });

  test("an answer with another slide in place of one shows that one's small picture", async ({ page }) => {
    const slides = HARBOUR.slides.map(([second, name], i) => ({ second: i === 11 ? second + 30 : second, name, section: null, said: null, url: i === 0 ? "javascript:void 0" : watch(HARBOUR.id) }));
    const release = await hold(page, HARBOUR.id, { slides });
    await page.goto(wikiPage("sources/harbour.md"));
    await shots(page).nth(0).click();
    await expect(thumbs(page).nth(11).locator("img")).toHaveAttribute("src", /\/1740\.jpg$/);
    await release();
    await expect(thumbs(page).nth(11).locator("img")).toHaveAttribute("src", /\/1770\.jpg$/);
    await expect(thumbs(page).nth(11)).toHaveText("29:30");
    // And an address that is not one of the web is no link.
    await expect(play(page)).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await expect(play(page)).toBeVisible();
  });

  test("a small picture that did not load gets another try at the next opening", async ({ page }) => {
    let lost = true;
    await page.route("**/api/frames/**/600.jpg", (route) => (lost ? route.abort() : route.continue()));
    const missing = page.waitForEvent("requestfailed", (req) => req.url().endsWith("/600.jpg"));
    const found = await openHarbour(page);
    await missing;
    lost = false;
    await page.keyboard.press("Escape");
    await stepIsGone(page);
    await found.click();
    await expect(thumbs(page).nth(1).locator("img")).toHaveJSProperty("naturalWidth", 1280);
  });

  // A name of two lines on a phone, facts of two lines, and texts higher than the picture in a low window.
  const WINCH_AT = 1500;
  const winchName = HARBOUR.slides.find(([second]) => second === WINCH_AT)![1];
  const longFacts = { author: "A. Pilot of the Long Harbour" };
  for (const [width, height] of [[1280, 720], [840, 480], [375, 700], [812, 375], [568, 320], [932, 430]] as const) {
    test(`${width}×${height}: from the search, or after a reload, only what is known, and nothing moves when the rest comes`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const release = await hold(page, HARBOUR.id, longFacts);
      await page.goto(`${BASE}/search/slides?q=winch+quay`);
      await card(page, HARBOUR.title).click();
      const parts = ["dialog", "h2", ".sv-close", ".sv-stage", ".sv-time span", ".sv-time h3", ".sv-btn"];
      const waits = async () => {
        await expect(viewer(page).locator(".sv-stage img")).toHaveJSProperty("naturalWidth", 1280);
        await expect(viewer(page).locator(".sv-time")).toHaveText("25:00");
        await expect(viewer(page)).not.toContainText(" of 1");
        await expect(play(page)).toHaveAttribute("href", `${watch(HARBOUR.id)}&t=${WINCH_AT}s`);
        for (const later of [".sv-thumbs button", ".sv-track", ".sv-ends > span"]) await expect(viewer(page).locator(later).first(), later).toBeHidden();
        return places(page, parts);
      };
      const before = await waits();
      await page.reload();
      expect(await waits()).toEqual(before);
      // A finger or a key on the link is not lost to the answer.
      await play(page).evaluate((link) => link.focus({ preventScroll: true }));
      await release();
      await expect(facts(page)).toContainText("12 slides");
      await expect(heading(page)).toHaveText(winchName);
      await expect(thumbs(page)).toHaveCount(12);
      for (const later of [".sv-thumbs button", ".sv-track", ".sv-ends > span"]) await expect(viewer(page).locator(later).first(), later).toBeVisible();
      await expect(play(page)).toBeFocused();
      expect(await places(page, parts)).toEqual(before);
      await expect(current(page)).toHaveAccessibleName(`${winchName}, at 25:00`);
      expect(await onLength(page)).toEqual([7]);
      const { row, small } = await viewer(page).evaluate((d) => ({ row: d.getBoundingClientRect(), small: d.querySelector(".sv-thumbs [aria-current=true]")!.getBoundingClientRect() }));
      expect([small.left >= row.left, small.right <= row.right]).toEqual([true, true]);
    });

    test(`${width}×${height}: from the row, nothing that is seen moves when the rest comes`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const release = await hold(page, HARBOUR.id, longFacts);
      await page.goto(wikiPage("sources/harbour.md"));
      await shots(page).nth(7).click();
      await expect(heading(page)).toHaveText("Slide 8 of 12");
      // Where they stand depends on the length, which is not known yet.
      await expect(viewer(page).locator(".sv-track")).toBeHidden();
      await expect(play(page)).toHaveCount(0);
      const parts = ["dialog", "h2", ".sv-close", ".sv-stage", ".sv-time span", ".sv-time h3"];
      // On a phone they stand below the texts, so they come with them.
      if (width > 820) parts.push(".sv-thumbs", ".sv-thumbs button");
      else await expect(thumbs(page).first()).toBeHidden();
      const before = await places(page, parts);
      await page.keyboard.press("ArrowRight");
      await expect(heading(page)).toHaveText("Slide 9 of 12");
      await page.keyboard.press("ArrowLeft");
      await release();
      await expect(heading(page)).toHaveText(winchName);
      await expect(viewer(page).locator(".sv-track")).toBeVisible();
      await expect(thumbs(page).first()).toBeVisible();
      expect(await places(page, parts)).toEqual(before);
    });

    test(`${width}×${height}: when no answer comes, what is known stays, and no room is kept for the rest`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.route("**/api/slides/video/**", (route) => route.fulfill({ status: 500 }));
      await page.goto(`${BASE}/search/slides?q=harbour`);
      await card(page, HARBOUR.title).click();
      await expect(facts(page)).toContainText("did not load");
      await expect(viewer(page)).not.toContainText(" of 1");
      await expect(play(page)).toHaveAttribute("href", `${watch(HARBOUR.id)}&t=60s`);
      for (const gone of [".sv-thumbs", ".sv-ends", "h3"]) expect(await viewer(page).locator(gone).evaluate((e) => e.getClientRects().length), gone).toBe(0);
      // Scrolled to its end, there is room under what is lowest, as at the other sides.
      const room = await viewer(page).evaluate((d) => {
        d.scrollTop = d.scrollHeight;
        return d.getBoundingClientRect().bottom - Math.max(...[".sv-stage", ".sv-btn"].map((part) => d.querySelector(part)!.getBoundingClientRect().bottom));
      });
      expect(room).toBeGreaterThanOrEqual(16);
      await page.goto(wikiPage("sources/harbour.md"));
      await shots(page).nth(2).click();
      await expect(facts(page)).toContainText("did not load");
      await expect(heading(page)).toHaveText("Slide 3 of 12");
      await expect(thumbs(page).nth(2)).toBeVisible();
      await expect(current(page)).toHaveAccessibleName("Slide 3 of 12, at 20:00");
      await expect(viewer(page).locator(".sv-track")).toBeVisible();
      expect(await onLength(page)).toEqual([2]);
      await expect(play(page)).toHaveCount(0);
    });
  }

  test("an address that is no web address gets no «Play from»", async ({ page }) => {
    await page.route("**/api/slides/search?**", async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as { hits: object[] };
      await route.fulfill({ response, json: { ...json, hits: json.hits.map((hit) => ({ ...hit, url: "javascript:void 0" })) } });
    });
    const release = await hold(page, HARBOUR.id);
    await page.goto(`${BASE}/search/slides?q=harbour`);
    await page.locator(".card").click();
    await expect(viewer(page)).toBeVisible();
    await expect(viewer(page).locator(".sv-go a:visible, .sv-go a[href]")).toHaveCount(0);
    await release();
    await expect(play(page)).toBeVisible();
  });

  test("it keeps the title it was opened with, and takes the answer's only when it had none", async ({ page }) => {
    let title = HARBOUR.title;
    let from = {};
    await page.route("**/api/slides/search?**", async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as { hits: object[] };
      await route.fulfill({ response, json: { ...json, hits: json.hits.map((hit) => ({ ...hit, ...from, title })) } });
    });
    const cases: [string, string | null, string][] = [
      [HARBOUR.title, null, HARBOUR.title],
      [HARBOUR.title, "", HARBOUR.title],
      [HARBOUR.title, "Another title", HARBOUR.title],
      ["Video from YouTube", "Another title", "Another title"],
      ["Video from YouTube", null, "Video from YouTube"],
      ["", null, "Video from YouTube"],
      [" ", " ", "Video from YouTube"],
    ];
    for (const [opened, answered, shown] of cases) {
      title = opened;
      await page.unroute("**/api/slides/video/**");
      await answers(page, { title: answered });
      await page.goto("about:blank");
      await page.goto(`${BASE}/search/slides?q=harbour`);
      await page.locator(".card").click();
      await expect(facts(page)).toContainText("12 slides");
      await expect(viewer(page), `${opened} | ${answered}`).toHaveAccessibleName(shown);
      // A long one is cut on screen, and can be read whole there too.
      await expect(viewer(page).getByRole("heading", { level: 2 })).toHaveAttribute("title", shown);
    }
    // The name of the place the video is at, when nobody knows more.
    title = "";
    from = { src: "vimeo", id: "77" };
    await page.goto(`${BASE}/search/slides?q=harbou`);
    await page.locator(".card").click();
    await expect(viewer(page)).toHaveAccessibleName("Video from Vimeo");
  });
});

/** A finger or two, as the browser itself sees them: it decides whether the page scrolls. */
async function drag(page: Page, from: [number, number], to: [number, number], fingers = 1): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const at = (i: number) => Array.from({ length: fingers }, (_, id) => ({ id, x: from[0] + ((to[0] - from[0]) * i) / 8, y: from[1] + ((to[1] - from[1]) * i) / 8 + 60 * id }));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
  for (let i = 1; i <= 8; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(i) });
    await page.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

const smallestTarget = (all: Locator) => all.evaluateAll((els) => Math.min(...els.map((e) => Math.min(e.getBoundingClientRect().height, e.getBoundingClientRect().width))));
const smallestText = (root: Locator) =>
  root.evaluate((r) => Math.min(...[...r.querySelectorAll<HTMLElement>("*")].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())).map((e) => parseFloat(getComputedStyle(e).fontSize))));

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 700 }, hasTouch: true, isMobile: true });

  test("the viewer fills the screen; a finger sideways turns, up and down scrolls", async ({ page }) => {
    await openHarbour(page);
    const box = (await viewer(page).boundingBox())!;
    expect([box.x, box.y, box.width, box.height].map(Math.round)).toEqual([0, 0, 375, 700]);
    expect(await smallestTarget(viewer(page).locator("button, a, .sv-track"))).toBeGreaterThanOrEqual(40);
    expect(await smallestText(viewer(page))).toBeGreaterThanOrEqual(12);
    expect(await viewer(page).evaluate((d) => d.scrollWidth)).toBe(375);
    const stage = (await viewer(page).locator(".sv-stage").boundingBox())!;
    const [left, right, middle] = [stage.x + 40, stage.x + stage.width - 40, stage.y + stage.height / 2];
    await drag(page, [right, middle], [left, middle + 10]);
    await expect(heading(page)).toHaveText("Slide 2 of 12");
    await drag(page, [left, middle], [right, middle]);
    await expect(heading(page)).toHaveText("The harbour crane");
    await drag(page, [left + 60, middle], [left + 30, middle]);
    await expect(heading(page)).toHaveText("The harbour crane");
    await drag(page, [left + 60, middle + 60], [left + 10, middle - 140]);
    await expect.poll(() => viewer(page).evaluate((d) => d.scrollTop)).toBeGreaterThan(50);
    await expect(heading(page)).toHaveText("The harbour crane");
    await expect(close(page)).toBeInViewport();
  });

  for (const [width, height] of [[375, 740], [320, 568], [812, 375]] as const) {
    test(`${width}×${height}: a small picture or a place on the length brings the large picture into view`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openHarbour(page);
      const thumb = thumbs(page).nth(4);
      const track = viewer(page).locator(".sv-track");
      await scrollTo(page, 9_999);
      if (height < 740) expect((await look(page)).whole).toBe(false);
      await thumb.tap();
      await expect(heading(page)).toHaveText("The crane at quay 2");
      expect(await still(viewer(page))).toBe(0);
      expect(await look(page)).toMatchObject({ whole: true, focusSeen: true });
      const { left, right } = await thumb.evaluate((e) => e.getBoundingClientRect());
      expect([left >= 0, right <= width]).toEqual([true, true]);
      await scrollTo(page, 9_999);
      await track.tap({ position: { x: 5, y: 20 } });
      await expect(heading(page)).toHaveText("The harbour crane");
      expect(await still(viewer(page))).toBe(0);
      expect((await look(page)).whole).toBe(true);
      // With the keyboard, by Enter and from slide to slide, the focus is never out of sight.
      for (const key of ["Enter", "ArrowRight"]) {
        await thumb.focus();
        await page.keyboard.press(key);
        await expect(heading(page)).toHaveText("The crane at quay 2");
        expect(await still(viewer(page))).toBe(0);
        expect(await look(page)).toMatchObject({ whole: true, focusSeen: true });
        await page.keyboard.press("ArrowLeft");
        await expect(heading(page)).toHaveText("The crane at quay 1");
      }
    });
  }

  test("a finger across the picture, or a late answer, leaves the reader's place", async ({ page }) => {
    await page.setViewportSize({ width: 812, height: 375 });
    const release = await hold(page, HARBOUR.id);
    await page.goto(`${BASE}/search/slides?q=harbour`);
    await card(page, HARBOUR.title).tap();
    await scrollTo(page, 40);
    expect((await look(page)).scrolled).toBe(40);
    await release();
    await expect(facts(page)).toContainText("12 slides");
    expect((await look(page)).scrolled).toBe(40);
    const stage = (await viewer(page).locator(".sv-stage").boundingBox())!;
    await drag(page, [stage.x + 300, stage.y + 150], [stage.x + 100, stage.y + 150]);
    await expect(heading(page)).toHaveText("Slide 2 of 12");
    expect((await look(page)).scrolled).toBe(40);
    // So do the arrow keys from the button and from the picture.
    for (const [part, name] of [[play(page), "The crane at quay 0"], [viewer(page).locator(".sv-stage"), "The crane at quay 1"]] as const) {
      await part.evaluate((e) => e.focus({ preventScroll: true }));
      await page.keyboard.press("ArrowRight");
      await expect(heading(page)).toHaveText(name);
      expect(await still(viewer(page))).toBe(40);
    }
    // Two fingers make the picture larger. They turn nothing, and then one moves the picture about.
    await drag(page, [stage.x + 300, stage.y + 100], [stage.x + 100, stage.y + 100], 2);
    await expect(heading(page)).toHaveText("The crane at quay 1");
    await page.evaluate(() => Object.defineProperty(visualViewport, "scale", { value: 2 }));
    await drag(page, [stage.x + 300, stage.y + 150], [stage.x + 100, stage.y + 150]);
    await expect(heading(page)).toHaveText("The crane at quay 1");
  });

  test("the row on a wiki page scrolls by itself, and the page is no wider than the screen", async ({ page }) => {
    await page.goto(wikiPage("sources/harbour.md"));
    const row = rowOf(page);
    await expect(row.getByRole("button")).toHaveCount(12);
    await row.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    expect(await page.locator("#articleWrap").evaluate((w) => w.scrollWidth - w.clientWidth)).toBeLessThanOrEqual(0);
    expect(await smallestTarget(row.getByRole("button"))).toBeGreaterThanOrEqual(40);
    expect(await smallestText(row)).toBeGreaterThanOrEqual(12);
    const shots = (await row.locator(":scope > div").boundingBox())!;
    await drag(page, [300, shots.y + 60], [60, shots.y + 60]);
    await expect.poll(() => row.locator(":scope > div").evaluate((d) => d.scrollLeft)).toBeGreaterThan(100);
    await expect(viewer(page)).toBeHidden();
    await row.getByRole("button").nth(1).tap();
    await expect(viewer(page)).toBeVisible();
  });
});

const standsAt = (box: Locator) => box.evaluate((e) => e.scrollTop);
/** Where a box stands once it has not moved in ten frames. */
const still = (box: Locator) =>
  box.evaluate((e) => new Promise<number>((resolve) => {
    let [last, same] = [e.scrollTop, 0];
    const look = () => {
      same = e.scrollTop === last ? same + 1 : 0;
      last = e.scrollTop;
      if (same < 10) requestAnimationFrame(look);
      else resolve(last);
    };
    requestAnimationFrame(look);
  }));
/** End, and on while the box is on its way there. */
async function pressEnd(page: Page, box: Locator): Promise<void> {
  await page.keyboard.press("End");
  await expect.poll(() => standsAt(box), { intervals: [5] }).toBeGreaterThan(0);
}
const scrollTo = (page: Page, top: number) => viewer(page).evaluate((d, top) => void (d.scrollTop = top), top);
/** What stands in the window below the head: the whole picture, and what has the focus. */
const look = (page: Page) =>
  viewer(page).evaluate((d) => {
    const top = d.querySelector(".sv-head")!.getBoundingClientRect().bottom - 0.5;
    const bottom = Math.min(innerHeight, d.getBoundingClientRect().bottom) + 0.5;
    const shot = d.querySelector(".sv-stage .shot")!.getBoundingClientRect();
    const focus = document.activeElement!.getBoundingClientRect();
    return { whole: shot.top >= top && shot.bottom <= bottom, focusSeen: focus.top >= -0.5 && focus.bottom <= bottom, scrolled: Math.round(d.scrollTop) };
  });

test.describe("where there is little room", () => {
  const titled = (page: Page, title: () => string) =>
    page.route("**/api/slides/search?**", async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as { hits: object[] };
      await route.fulfill({ response, json: { ...json, hits: json.hits.map((hit) => ({ ...hit, title: title() })) } });
    });
  const LONG_TITLE = "How the harbour at the end of the long quay got its second crane, and what the pilots said about it afterwards, part two of three. ".repeat(3).trim();
  for (const [width, height] of [[812, 375], [667, 375], [568, 320], [932, 430], [1280, 400], [1280, 501], [820, 520], [320, 568]] as const) {
    test(`${width}×${height}: the slide is seen whole and not small, under a low head, whatever the title`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      let title = HARBOUR.title;
      await titled(page, () => title);
      // A slide of 4:3 stands in the middle, with its mark on its word.
      const narrow = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="720"><rect width="960" height="720" fill="#246"/></svg>`;
      for (const shape of [16 / 9, 4 / 3]) {
        if (shape < 1.5) await page.route("**/api/frames/**/60.jpg", (route) => route.fulfill({ contentType: "image/svg+xml", body: narrow }));
        for (title of [HARBOUR.title, LONG_TITLE]) {
          await page.goto("about:blank");
          await page.goto(`${BASE}/search/slides?q=harbour`);
          await page.locator(".card").click();
          await expect(facts(page)).toContainText("12 slides");
          await expect(viewer(page)).toHaveAccessibleName(title);
          await expect.poll(() => viewer(page).locator(".sv-stage img").evaluate((img) => Number((img.clientWidth / img.clientHeight).toFixed(1)))).toBe(Number(shape.toFixed(1)));
          expect((await look(page)).whole).toBe(true);
          const [head, shot, img, mark, cross] = await viewer(page).evaluate((d) => [".sv-head", ".sv-stage .shot", ".sv-stage img", ".sv-stage mark", ".sv-close"].map((part) => d.querySelector(part)!.getBoundingClientRect()));
          expect(head!.height).toBeLessThan(height / 3);
          expect(shot!.height).toBeGreaterThan(Math.min(height * 0.6, ((width - 34) * 9) / 16));
          if (width <= 820) expect(shot!.left).toBeCloseTo(width - shot!.right, 0);
          // Below it the time, or 10 px of the length's marks, is seen: there is more to scroll to.
          const [next, edge] = width <= 820 ? ([".sv-time span", height - 10] as const) : ([".sv-track i", height - 26] as const);
          if (height <= 500) expect((await viewer(page).locator(next).first().boundingBox())!.y).toBeLessThan(edge);
          expect(img!.left - shot!.left).toBeCloseTo(shot!.right - img!.right, 0);
          // Of the mark's box, 2 px on each side are its room round the word.
          expect((mark!.left + 2 - img!.left) / img!.width).toBeCloseTo(0.229, 2);
          expect((mark!.top + 2 - img!.top) / img!.height).toBeCloseTo(0.185, 2);
          expect(Math.min(cross!.width, cross!.height)).toBeGreaterThanOrEqual(44);
          await expect(close(page)).toBeInViewport({ ratio: 1 });
          const before = await places(page, [".sv-stage", ".sv-stage .shot"]);
          await page.keyboard.press("ArrowRight");
          await expect(heading(page)).toHaveText("Slide 2 of 12");
          expect(await places(page, [".sv-stage", ".sv-stage .shot"])).toEqual(before);
        }
      }
    });
  }

  test("in a higher window the picture takes what the length and the small pictures leave, under a title of two lines too", async ({ page }) => {
    await titled(page, () => LONG_TITLE.slice(0, 150));
    await page.goto(`${BASE}/search/slides?q=harbour`);
    await page.locator(".card").click();
    await expect(facts(page)).toContainText("12 slides");
    for (const height of [710, 750, 790]) {
      await page.setViewportSize({ width: 1280, height });
      const [toScroll, spare] = await viewer(page).evaluate((d) => [d.scrollHeight - d.clientHeight, innerHeight - 32 - d.getBoundingClientRect().height]);
      expect(toScroll, `1280×${height}`).toBeLessThanOrEqual(0);
      expect(spare, `1280×${height}`).toBeLessThan(10);
    }
  });

  test("a window that gets higher does not get a much smaller picture", async ({ page }) => {
    await openHarbour(page);
    // In a low one the head is as high as the cross.
    const headIsLow = async () => expect((await viewer(page).locator(".sv-head").boundingBox())!.height).toBeLessThan(56);
    for (const width of [1280, 1024]) {
      let last = 0;
      for (const height of [320, 340, 375, 400, 430, 460, 499, 500, 501, 520, 560, 600, 640, 680, 700, 720, 800, 1000]) {
        await page.setViewportSize({ width, height });
        const picture = (await viewer(page).locator(".sv-stage").boundingBox())!;
        expect((await look(page)).whole, `${width}×${height}`).toBe(true);
        expect(picture.width, `${width}×${height}`).toBeGreaterThan((last * 5) / 6);
        last = picture.width;
        if (height <= 500) await headIsLow();
      }
      // Where all fits, only the viewer's own width is the limit.
      expect(last).toBeGreaterThan(width === 1280 ? 870 : 620);
    }
    await page.setViewportSize({ width: 320, height: 480 });
    await headIsLow();
  });

  test("opened again, by a click or by Forward, it stands at its top", async ({ page }) => {
    await page.setViewportSize({ width: 812, height: 375 });
    await page.goto(`${BASE}/search/slides`);
    const open = (title: string) => () => card(page, title).click();
    for (const again of [open(WINCH.title), open(HARBOUR.title), open(HARBOUR.title), () => page.goForward()]) {
      await again();
      await expect(facts(page)).toContainText(" slides");
      expect(await look(page)).toMatchObject({ whole: true, scrolled: 0 });
      await scrollTo(page, 9_999);
      expect((await look(page)).whole).toBe(false);
      await page.keyboard.press("Escape");
      await stepIsGone(page);
    }
  });

  test("chosen while the window still scrolls, a slide is seen from the top", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 340 });
    await openHarbour(page);
    await pressEnd(page, viewer(page));
    await thumbs(page).nth(4).evaluate((e: HTMLElement) => e.click());
    await expect(heading(page)).toHaveText("The crane at quay 2");
    expect(await still(viewer(page))).toBe(0);
  });

  test("Page Down from the cross skips nothing, at the opening and after Tab has come back to it", async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 520 });
    await titled(page, () => LONG_TITLE);
    await page.goto(`${BASE}/search/slides?q=harbour`);
    await page.locator(".card").click();
    await expect(facts(page)).toContainText("12 slides");
    const seen = await viewer(page).evaluate((d) => d.clientHeight - d.querySelector(".sv-head")!.clientHeight);
    for (const back of [false, true]) {
      if (back) {
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        await scrollTo(page, 0);
      }
      await expect(close(page)).toBeFocused();
      expect(await still(viewer(page))).toBe(0);
      await page.keyboard.press("PageDown");
      await expect.poll(() => standsAt(viewer(page))).toBeGreaterThan(0);
      expect(await still(viewer(page))).toBeLessThanOrEqual(seen);
    }
  });

  for (const [width, height, letters] of [[568, 320, 0], [414, 736, 0], [820, 520, 0], [568, 320, 20], [375, 740, 20]] as const) {
    test(`${width}×${height}${letters ? ", with larger letters" : ""}: back with Shift+Tab nothing that has the focus stands under the head, and the cross moves nothing`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const slides = HARBOUR.slides.map(([second]) => ({ second, url: watch(HARBOUR.id), name: null, section: null, said: LONG }));
      const release = await hold(page, HARBOUR.id, { slides, author: "The very long name of a channel about harbours, cranes and winches in the far north" });
      await titled(page, () => LONG_TITLE);
      await page.goto(`${BASE}/search/slides?q=harbour`);
      if (letters) await page.addStyleTag({ content: `.slide-viewer * { font-size: ${letters}px !important; }` });
      await page.locator(".card").click();
      await release();
      await expect(thumbs(page)).toHaveCount(12);
      const belowHead = (link: Locator) => link.evaluate((a) => a.getBoundingClientRect().top - document.querySelector(".sv-head")!.getBoundingClientRect().bottom);
      // The buttons stand just under the head, where the browser alone takes them for seen.
      await viewer(page).evaluate((d) => {
        d.querySelector<HTMLElement>(".sv-thumbs button")!.focus({ preventScroll: true });
        d.scrollTop += d.querySelector(".sv-btn")!.getBoundingClientRect().bottom - d.querySelector(".sv-head")!.getBoundingClientRect().bottom;
      });
      for (const name of ["Wiki page", /^Play from/]) {
        await page.keyboard.press("Shift+Tab");
        const link = viewer(page).getByRole("link", { name });
        await expect(link).toBeFocused();
        // With the ring, which reaches 4 px out.
        expect(await belowHead(link)).toBeGreaterThanOrEqual(4);
      }
      const { scrolled } = await look(page);
      expect(scrolled).toBeGreaterThan(0);
      await page.keyboard.press("Shift+Tab");
      await expect(close(page)).toBeFocused();
      expect((await look(page)).scrolled).toBe(scrolled);
      // A button that is seen below the head stays where it is, but not where the head would cut its ring.
      const wiki = viewer(page).getByRole("link", { name: "Wiki page" });
      for (const gap of [10, 1]) {
        const from = await viewer(page).evaluate((d, gap) => {
          d.querySelector<HTMLElement>(".sv-thumbs button")!.focus({ preventScroll: true });
          d.scrollTop += d.querySelector(".sv-btn")!.getBoundingClientRect().top - d.querySelector(".sv-head")!.getBoundingClientRect().bottom - gap;
          return Math.round(d.scrollTop);
        }, gap);
        await page.keyboard.press("Shift+Tab");
        await expect(wiki).toBeFocused();
        expect(await belowHead(wiki)).toBeGreaterThanOrEqual(4);
        if (gap === 10) expect((await look(page)).scrolled).toBe(from);
      }
      // The lower edge does not cut one either.
      const toEdge = () => viewer(page).evaluate((d) => d.getBoundingClientRect().bottom - d.querySelector(".sv-thumbs button")!.getBoundingClientRect().bottom);
      await viewer(page).evaluate((d, by) => void (d.scrollTop -= by), (await toEdge()) - 1);
      expect(Math.round(await toEdge())).toBeLessThan(4);
      await page.keyboard.press("Tab");
      await expect(thumbs(page).first()).toBeFocused();
      expect(await toEdge()).toBeGreaterThanOrEqual(4);
    });
  }

  const LONG_TEXTS = HARBOUR.slides.map(([second]) => ({ second, url: watch(HARBOUR.id), name: "A name for this slide that is quite a bit longer than most and takes three lines", section: "What the pilots said about the second crane and the long quay", said: LONG }));
  async function openWith(page: Page, slides: object[]): Promise<void> {
    const release = await hold(page, HARBOUR.id, { slides });
    await page.goto(`${BASE}/search/slides?q=harbour`);
    await card(page, HARBOUR.title).click();
    await release();
    await expect(said(page)).toBeAttached();
  }

  test("texts longer than the picture is high scroll beside it, and what is below it is still seen", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 340 });
    const release = await hold(page, HARBOUR.id, { slides: LONG_TEXTS });
    await page.goto(`${BASE}/search/slides?q=harbour`);
    await card(page, HARBOUR.title).click();
    const parts = ["dialog", ".sv-stage", ".sv-time span", ".sv-btn", ".sv-ends", ".sv-thumbs"];
    const before = await places(page, parts);
    await release();
    await expect(said(page)).toBeAttached();
    expect(await places(page, parts)).toEqual(before);
    const measure = () =>
      viewer(page).evaluate((d) => {
        const at = (part: string) => d.querySelector(part)!.getBoundingClientRect();
        const [side, box, go] = [at(".sv-side"), at(".sv-texts"), at(".sv-btn")];
        return { side: Math.round(side.height), picture: Math.round(at(".sv-stage").height), mark: d.getBoundingClientRect().bottom - at(".sv-track i").top, buttonsSeen: go.top > side.top && go.bottom <= side.bottom, apart: go.top - box.bottom, lastLine: Math.round(box.bottom - at(".sv-said").bottom) };
      });
    for (const [width, height] of [[844, 340], [844, 390], [1280, 400], [844, 700], [1280, 720]] as const) {
      await page.setViewportSize({ width, height });
      const size = `${width}×${height}`;
      const { side, picture, mark, buttonsSeen, apart, lastLine } = await measure();
      expect(mark, size).toBeGreaterThanOrEqual(10);
      expect(buttonsSeen, size).toBe(true);
      // Under buttons that lie on the texts a strip of cut letters can show.
      expect(apart, size).toBeGreaterThanOrEqual(0);
      // As high as the picture, with room for the texts where there is some.
      expect(side, size).toBe(Math.max(picture, height > 500 ? 290 : 0));
      expect(lastLine, size).toBeLessThan(0);
      // Tab leads to them, and the keys that scroll reach their end.
      await close(page).focus();
      await page.keyboard.press("Tab");
      await expect(texts(page)).toBeFocused();
      await page.keyboard.press("End");
      // Clear of the lower edge, where they fade.
      await expect.poll(async () => (await measure()).lastLine, size).toBeGreaterThanOrEqual(16);
      // The next slide's texts are seen from their start, also while the last ones still move.
      await page.keyboard.press("Home");
      await expect.poll(() => standsAt(texts(page)), size).toBe(0);
      await pressEnd(page, texts(page));
      await page.keyboard.press("ArrowRight");
      expect(await still(texts(page)), size).toBe(0);
      await expect(texts(page)).toBeFocused();
    }
    // An answer that changes nothing on this slide leaves the texts where the reader is in them.
    await page.keyboard.press("Escape");
    await stepIsGone(page);
    await page.unroute(`**/api/slides/video/youtube/${HARBOUR.id}`);
    const other = await hold(page, HARBOUR.id, { slides: LONG_TEXTS, author: "B. Pilot" });
    await card(page, HARBOUR.title).click();
    expect(await still(texts(page))).toBe(0);
    await texts(page).evaluate((box) => (box.scrollTop = 90));
    await other();
    await expect(facts(page)).toContainText("B. Pilot");
    expect(await still(texts(page))).toBe(90);
  });

  test("no letters are seen below the buttons, wherever the texts stand", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    const release = await hold(page, HARBOUR.id, { slides: LONG_TEXTS });
    // From the search Chromium draws the texts in another way, and no strip was seen there.
    await page.goto(wikiPage("sources/harbour.md"));
    await rowOf(page).getByRole("button").first().click();
    await release();
    await expect(said(page)).toBeAttached();
    const box = (await viewer(page).locator(".sv-side").boundingBox())!;
    const below = Math.ceil(await play(page).evaluate((a) => a.getBoundingClientRect().bottom)) + 1;
    for (const top of [20, 35, 50, 65, 80]) {
      await texts(page).evaluate((e, top) => void (e.scrollTop = top), top);
      const strip = await painted(page, Math.ceil(box.x), below, 300, 6);
      expect(Math.max(...strip.map((c) => contrast(c, strip.at(-1)!))), `${top}`).toBeLessThan(1.02);
    }
  });

  test("a window made narrow and wide again keeps the focus on the texts, and the next slide's stand at their start", async ({ page }) => {
    await openWith(page, LONG_TEXTS);
    await said(page).click({ position: { x: 20, y: 5 } });
    await texts(page).evaluate((e) => void (e.scrollTop = 90));
    await page.setViewportSize({ width: 700, height: 720 });
    await page.keyboard.press("ArrowRight");
    await expect(viewer(page).locator(".sv-time span")).toHaveText("10:00");
    await page.setViewportSize({ width: 1280, height: 720 });
    expect(await still(texts(page))).toBe(0);
    await page.keyboard.press("ArrowRight");
    await expect(viewer(page).locator(".sv-time span")).toHaveText("20:00");
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => standsAt(texts(page))).toBeGreaterThan(0);
  });

  test("Tab from the cross leads to the texts where they scroll, and else to «Play from …»", async ({ page }) => {
    // At 900px there is room for all of it, also in the wider letters of a CI runner, and at 340px in no letters.
    await openWith(page, LONG_TEXTS.map((s) => ({ ...s, name: "The harbour crane", said: LONG.slice(0, 250) })));
    for (const height of [900, 340, 900]) {
      await page.setViewportSize({ width: 1280, height });
      await close(page).focus();
      await page.keyboard.press("Tab");
      await expect(height === 340 ? texts(page) : play(page)).toBeFocused();
      if (height > 340) continue;
      // The ring is whole: it lies inside, where the head cannot cover it.
      const [x, y, wide, high] = await texts(page).evaluate((e) => { const { left, top, width, height } = e.getBoundingClientRect(); return [left, top, width, height].map(Math.round) as [number, number, number, number]; });
      const sides = [await painted(page, x, y + 60, 5), await painted(page, x + wide - 5, y + 60, 5), await painted(page, x + wide - 30, y, 1, 5), await painted(page, x + wide - 30, y + high - 5, 1, 5)];
      for (const side of sides) expect(Math.max(...side.map((c) => contrast(c, sides[0]![4]!)))).toBeGreaterThanOrEqual(3);
      await page.keyboard.press("ArrowDown");
      await expect.poll(() => standsAt(texts(page))).toBeGreaterThan(0);
    }
  });
});

const wikiPage = (relPath: string) => `${BASE}/wiki?wiki=slidebot&relPath=${encodeURIComponent(relPath)}`;
const rowOf = (page: Page) => page.getByRole("region", { name: "Slides from the video" });
const firstSection = (page: Page) => page.locator(".wiki-article").getByRole("heading", { name: "First section" });
const paneTop = (page: Page) => page.locator("#articleWrap").evaluate((w) => w.scrollTop);
const topOf = async (l: Locator) => Math.round((await l.boundingBox())!.y);

test.describe("the row on a wiki page", () => {
  test("stands before the first section, with times and names, and opens the viewer", async ({ page }) => {
    await page.goto(wikiPage("sources/harbour.md"));
    const row = rowOf(page);
    await expect(row).toContainText("12, in order. Open one to see what was said.");
    await expect(row.getByRole("button").nth(0)).toHaveAccessibleName("1:00 The harbour crane");
    await expect(row.getByRole("button").nth(1)).toHaveAccessibleName("10:00 Slide 2");
    expect(await row.evaluate((r) => [r.previousSibling?.textContent?.includes("Sentence about the quay."), r.nextElementSibling?.textContent?.includes("First section")])).toEqual([true, true]);
    // It is the reader's, not the page's own text.
    await expect(row).toHaveAttribute("data-reader-only", "");
    const reads = countOf(page, "/api/wiki/page?");
    await row.getByRole("button").nth(2).click();
    await expect(heading(page)).toHaveText("The crane at quay 0");
    await expect(viewer(page)).toHaveAccessibleName(`Page ${HARBOUR.id}`);
    // The reader's own keys and link handling hear nothing from it.
    await page.evaluate(() => ["keydown", "click"].forEach((type) => document.addEventListener(type, () => ((window as { __reached?: string }).__reached = type))));
    await viewer(page).locator(".sv-head h2").click();
    await page.keyboard.press("h");
    expect(await page.evaluate(() => (window as { __reached?: string }).__reached)).toBeUndefined();
    await page.keyboard.press("ArrowRight");
    await expect(heading(page)).toHaveText("The crane at quay 1");
    await page.goBack();
    await expect(viewer(page)).toBeHidden();
    await expect(row.getByRole("button").nth(2)).toBeFocused();
    await expect(firstSection(page)).toBeVisible();
    await page.goForward();
    await expect(viewer(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(viewer(page)).toBeHidden();
    await stepIsGone(page);
    expect(reads).toEqual([]);
    expect(readFileSync(path.join(scratch, "wiki", "sources/harbour.md"), "utf8")).toBe(PAGES["sources/harbour.md"]!);
    await page.goForward();
    await expect(viewer(page)).toBeVisible();
    await page.reload();
    await expect(heading(page)).toHaveText("The crane at quay 0");
    await expect(row.getByRole("button")).toHaveCount(12);
  });

  test("has no «Wiki page» in its viewer, also after a reload", async ({ page }) => {
    await page.goto(wikiPage("sources/harbour.md"));
    await rowOf(page).getByRole("button").first().click();
    for (const again of [true, false]) {
      await expect(viewer(page).getByRole("link", { name: "Play from 1:00" })).toBeVisible();
      await expect(viewer(page).getByRole("link", { name: "Wiki page" })).toHaveCount(0);
      if (again) await page.reload();
    }
  });

  test("on a page opened at a heading, the viewer leaves the place and the focus as they were", async ({ page }) => {
    await page.goto(`${wikiPage("sources/harbour.md")}#part-3`);
    await expect.poll(() => paneTop(page)).toBeGreaterThan(1_000);
    const shot = rowOf(page).getByRole("button").nth(1);
    await shot.scrollIntoViewIfNeeded();
    const place = await paneTop(page);
    expect(place).toBeLessThan(1_000);
    const isAsItWas = async () => {
      await expect(viewer(page)).toBeHidden();
      await stepIsGone(page);
      await page.waitForTimeout(50); // a scroll would come now
      expect(await paneTop(page)).toBe(place);
      await expect(shot).toBeFocused();
    };
    /** The reader's Back is done before the browser tells of a closing that came first. */
    const backFirst = () =>
      page.evaluate(() => {
        const dialog = document.querySelector("dialog")!;
        const wait = (e: Event) => {
          e.stopImmediatePropagation();
          setTimeout(() => dialog.dispatchEvent(new Event("close")), 30);
        };
        dialog.addEventListener("close", wait, { capture: true, once: true });
        dialog.close();
        history.back();
      });
    // Safari goes to the heading before it tells of a step, so it is told not to before the viewer's step is there.
    await page.evaluate(() => {
      const { pushState } = history;
      history.pushState = function (...step) {
        (window as { __before?: string }).__before = history.scrollRestoration;
        pushState.apply(this, step);
      };
    });
    for (const way of [() => page.keyboard.press("Escape"), () => close(page).click(), () => page.goBack(), backFirst]) {
      await shot.click();
      await expect(viewer(page)).toBeVisible();
      expect(await page.evaluate(() => (window as { __before?: string }).__before)).toBe("manual");
      await way();
      await isAsItWas();
      await page.goForward();
      await expect(viewer(page)).toBeVisible();
      expect(await paneTop(page)).toBe(place);
      await way();
      await isAsItWas();
    }
  });

  test("a page opened at a heading leaves nothing to the next one: the browser goes to its headings again", async ({ page }) => {
    await page.goto(`${wikiPage("sources/harbour.md")}#part-3`);
    await expect.poll(() => paneTop(page)).toBeGreaterThan(1_000);
    await rowOf(page).getByRole("button").nth(1).click();
    await expect(viewer(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await stepIsGone(page);
    await page.evaluate(() => (location.hash = "part-5"));
    const atFive = await paneTop(page);
    expect(await page.evaluate(() => history.scrollRestoration)).toBe("auto");
    await page.goBack();
    await expect.poll(() => paneTop(page)).toBeLessThan(atFive);
    await page.goForward();
    await expect.poll(() => paneTop(page)).toBe(atFive);
  });

  for (const back of [1, 2]) {
    test(`a page that lands under the open viewer, and ${back} back: the article is the address's`, async ({ page }) => {
      await page.goto(wikiPage("sources/harbour.md"));
      await expect(shots(page)).toHaveCount(12);
      let land = () => {};
      const held = new Promise<void>((resolve) => (land = resolve));
      await page.route("**/api/wiki/page?*winches*", async (route) => {
        await held;
        await route.continue();
      });
      await page.locator(".wiki-article a", { hasText: "winches" }).first().click();
      await shots(page).nth(1).click();
      await expect(viewer(page)).toBeVisible();
      land();
      const title = page.locator("#articleWrap h1");
      await expect(title).toHaveText(`Page ${WINCH.id}`);
      await page.keyboard.press("Escape");
      await expect(viewer(page)).toBeHidden();
      expect(page.url()).toContain("winches");
      await page.evaluate((back) => history.go(-back), back);
      await expect.poll(() => page.url()).toContain("harbour");
      await expect(title).toHaveText(`Page ${HARBOUR.id}`);
      if (back === 1) {
        await expect(viewer(page)).toHaveAccessibleName(`Page ${HARBOUR.id}`);
        await page.keyboard.press("Escape");
        await stepIsGone(page);
      }
      await expect(viewer(page)).toBeHidden();
      await expect(title).toHaveText(`Page ${HARBOUR.id}`);
      expect(page.url()).toContain("harbour");
    });
  }

  test("Back from the viewer does not fetch the page again, also at an older kind of address", async ({ page }) => {
    await page.goto(`${BASE}/wiki?wiki=slidebot&page=harbour`);
    await rowOf(page).getByRole("button").first().click();
    await expect(viewer(page)).toBeVisible();
    const reads = countOf(page, "/api/wiki/page?");
    await page.goBack();
    await expect(viewer(page)).toBeHidden();
    await page.waitForTimeout(100);
    expect(reads).toEqual([]);
    expect(page.url()).toContain("page=harbour");
  });

  test("not on a page that quotes a slide itself, that only names a video, or whose video has none", async ({ page }) => {
    for (const relPath of ["sources/shows-one.md", "sources/no-slides.md", "concepts/hub.md"]) {
      const asked = countOf(page, "/api/slides/video/");
      await page.goto(wikiPage(relPath));
      await expect(firstSection(page)).toBeVisible();
      await expect(page.locator(".page-slides")).toHaveCount(0);
      expect(asked).toEqual([]);
    }
  });

  test("a slide the page quotes: as much room under it as over it, none for its unseen words, which a selection reads; a picture of another shape moves nothing", async ({ page }) => {
    const narrow = `<svg xmlns="http://www.w3.org/2000/svg" width="1116" height="720"/>`;
    let load = () => {};
    const held = new Promise<void>((resolve) => (load = resolve));
    await page.route("**/api/frames/**/60.jpg", async (r) => {
      await held;
      await r.fulfill({ contentType: "image/svg+xml", body: narrow });
    });
    await page.goto(`${wikiPage("concepts/quotes.md")}&lens=all`);
    const picture = page.locator(".wiki-article").getByRole("img", { name: "The harbour crane" });
    const read = () =>
      picture.evaluate((img: HTMLImageElement) => {
        const article = img.closest(".wiki-article")!;
        const text = (words: string) => {
          const w = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
          for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) if (n.data.includes(words)) return n;
          throw new Error(words);
        };
        const [lead, after, range] = [text("Lead."), text("After it."), document.createRange()];
        const box = (n: Text) => (range.setStart(n, n.data.search(/\S/)), range.setEnd(n, n.data.trimEnd().length), range.getBoundingClientRect());
        const y = box(after).top;
        const [over, under] = [img.getBoundingClientRect().top - box(lead).bottom, y - img.getBoundingClientRect().bottom];
        range.setStart(lead, 0);
        range.setEnd(after, after.data.length);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
        return { over, under, y, natural: img.naturalWidth, read: getSelection()!.toString().replace(/\s+/g, " ").trim() };
      });
    const before = await read();
    load();
    await expect.poll(async () => (await read()).natural).toBe(1116);
    const now = await read();
    expect(now.y).toBe(before.y);
    expect(now.over).toBeGreaterThan(8);
    expect(Math.abs(now.under - now.over)).toBeLessThanOrEqual(3); // half an empty line is 11
    expect(now.read).toBe("Lead. !The harbour crane After it.");
  });

  for (const lens of ["all", "overview"]) {
    test(`a slide the page quotes is drawn in ${lens}: in its room, never wider than the text; one that is not kept is its name`, async ({ page }) => {
      const pictures = countOf(page, ".jpg");
      let load = () => {};
      const held = new Promise<void>((resolve) => (load = resolve));
      await page.route("**/api/frames/**", async (r) => {
        await held;
        await r.continue();
      });
      await page.goto(`${wikiPage("concepts/quotes.md")}&lens=${lens}`);
      const article = page.locator(".wiki-article");
      const picture = article.getByRole("img", { name: "The harbour crane" });
      const top = () => firstSection(page).evaluate((e) => e.getBoundingClientRect().top);
      const before = await top();
      load();
      await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1280);
      expect(await top()).toBe(before);
      const [shown, text] = await Promise.all([picture, article].map((l) => l.evaluate((e) => e.getBoundingClientRect().toJSON() as DOMRect)));
      expect(shown!.width).toBeGreaterThan(300);
      expect(shown!.right).toBeLessThanOrEqual(text!.right);
      expect(shown!.width / shown!.height).toBeCloseTo(16 / 9, 1);
      // Its «!» stands in the text, unseen.
      await expect(article.getByRole("listitem")).toHaveText("One !Slide at 00:33:19");
      expect(await article.locator("li span").evaluate((e) => e.getBoundingClientRect().width)).toBe(0);
      // Any other address stays text, and is never asked for.
      await expect(article.getByRole("img")).toHaveCount(1);
      expect(pictures).toEqual([`${BASE}/api/frames/youtube/${HARBOUR.id}/60.jpg`]);
    });
  }

  test("its room is there with the text: nothing moves when the names come", async ({ page }) => {
    const release = await hold(page, HARBOUR.id);
    await page.addInitScript(() => {
      const w = window as { __rowWithText?: boolean };
      new MutationObserver(() => {
        if (document.querySelector(".wiki-article :is(h2, h3)")) w.__rowWithText ??= !!document.querySelector(".page-slides");
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto(wikiPage("sources/harbour.md"));
    await expect(rowOf(page).getByRole("button").first()).toHaveAccessibleName("1:00 Slide 1");
    expect(await page.evaluate(() => (window as { __rowWithText?: boolean }).__rowWithText)).toBe(true);
    const [section, row] = [await topOf(firstSection(page)), (await rowOf(page).boundingBox())!];
    await release();
    // This name takes two lines.
    await expect(rowOf(page).getByRole("button").nth(7)).toHaveAccessibleName("25:00 The crane at quay 5 and the winch at the quay");
    expect(await topOf(firstSection(page))).toBe(section);
    expect(await rowOf(page).boundingBox()).toEqual(row);
  });

  test("a late answer does not land on the page the reader went to", async ({ page }) => {
    const release = await hold(page, HARBOUR.id);
    await page.goto(wikiPage("sources/harbour.md"));
    await page.locator(".wiki-article a", { hasText: "winches" }).first().click();
    const names = rowOf(page).locator(".page-slides-name");
    await expect(names).toHaveText(["Winch and rope", "Rope and winch"]);
    await release();
    await expect(names).toHaveText(["Winch and rope", "Rope and winch"]);
    await expect(rowOf(page)).toHaveCount(1);
  });

  test("Back leads to the place the reader left, also before the names are there", async ({ page }) => {
    const release = await hold(page, HARBOUR.id);
    await page.goto(wikiPage("sources/harbour.md"));
    await expect(rowOf(page).getByRole("button").first()).toHaveAccessibleName("1:00 Slide 1");
    const last = page.locator(".wiki-article a", { hasText: "winches" }).last();
    await last.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const [scrolled, linkTop] = [await paneTop(page), await topOf(last)];
    expect(scrolled).toBeGreaterThan(1_000);
    await last.click();
    await expect(rowOf(page).getByRole("button")).toHaveCount(2);
    await page.goBack();
    await expect(rowOf(page).getByRole("button")).toHaveCount(12);
    await expect.poll(() => paneTop(page)).toBe(scrolled);
    await release();
    expect(await paneTop(page)).toBe(scrolled);
    expect(await topOf(last)).toBe(linkTop);
  });

  for (const [width, relPath, count] of [[1440, "sources/harbour.md", 12], [1440, "sources/winches.md", 2], [375, "sources/harbour.md", 12], [375, "sources/winches.md", 2]] as const) {
    test(`${width} px, ${count} slides: with the keyboard the focused slide is whole in the row, and the page stays`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await page.goto(wikiPage(relPath));
      await expect(shots(page)).toHaveCount(count);
      const row = rowOf(page).locator(":scope > div");
      await row.evaluate((r) => r.scrollIntoView({ block: "center" }));
      const placeNow = async () => [await paneTop(page), await page.evaluate(() => scrollY)];
      const place = await placeNow();
      const isWhole = async (i: number) => {
        await expect(shots(page).nth(i)).toBeFocused();
        const { ring, out } = await shots(page).nth(i).evaluate((shot) => {
          const { outlineWidth, outlineOffset, outlineStyle } = getComputedStyle(shot);
          const [at, row, more] = [shot.getBoundingClientRect(), shot.parentElement!.getBoundingClientRect(), parseFloat(outlineWidth) + parseFloat(outlineOffset)];
          return { ring: outlineStyle, out: Math.max(row.left - (at.left - more), at.right + more - row.right, row.top - (at.top - more)) };
        });
        expect(ring).toBe("solid");
        expect(out, `slide ${i + 1}`).toBeLessThan(1);
        expect(await placeNow()).toEqual(place);
      };
      await shots(page).first().evaluate((shot) => shot.focus({ preventScroll: true }));
      for (let i = 0; i < count; i++) {
        if (i) await page.keyboard.press("Tab");
        await isWhole(i);
      }
      for (let i = count - 2; i >= 0; i--) {
        await page.keyboard.press("Shift+Tab");
        await isWhole(i);
      }
      // Clicked where it was half out of the row, and closed with the keyboard.
      await row.evaluate((r) => (r.scrollLeft = 120));
      const box = (await shots(page).first().boundingBox())!;
      await page.mouse.click(box.x + box.width - 20, box.y + 40);
      await expect(viewer(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(viewer(page)).toBeHidden();
      await isWhole(0);
    });
  }

  test("with the mouse the row stays where the reader scrolled it", async ({ page }) => {
    await page.goto(wikiPage("sources/harbour.md"));
    const row = rowOf(page).locator(":scope > div");
    await row.scrollIntoViewIfNeeded();
    await row.evaluate((r) => (r.scrollLeft = 120));
    const box = (await shots(page).first().boundingBox())!;
    await page.mouse.click(box.x + box.width - 20, box.y + 40);
    await expect(viewer(page)).toBeVisible();
    expect(await row.evaluate((r) => r.scrollLeft)).toBe(120);
    await close(page).click();
    await expect(viewer(page)).toBeHidden();
    await expect(shots(page).first()).toBeFocused();
    expect(await row.evaluate((r) => r.scrollLeft)).toBe(120);
  });

  test("a window that is left and come back to leaves the row where the reader had it", async ({ page }) => {
    await page.goto(wikiPage("sources/harbour.md"));
    const row = rowOf(page).locator(":scope > div");
    await shots(page).first().evaluate((shot) => shot.focus({ preventScroll: true }));
    await page.keyboard.press("Tab");
    await expect(shots(page).nth(1)).toBeFocused();
    await row.evaluate((r) => (r.scrollLeft = 900));
    // Playwright keeps every page focused, so these are the events that Chromium and Safari send when a window is left and come back to: the slide stays the focused one.
    await shots(page).nth(1).evaluate((shot) => {
      for (const type of ["focusout", "focusin"]) shot.dispatchEvent(new FocusEvent(type, { bubbles: true }));
    });
    expect(await row.evaluate((r) => r.scrollLeft)).toBe(900);
    // The keys still bring a slide in.
    await page.keyboard.press("Tab");
    await expect(shots(page).nth(2)).toBeFocused();
    await expect(shots(page).nth(2)).toBeInViewport({ ratio: 1 });
    // And no further than it takes: this one begins at 224, and its ring is 3 px wide.
    await row.evaluate((r) => (r.scrollLeft = 300));
    await shots(page).nth(1).evaluate((shot) => shot.focus({ preventScroll: true }));
    expect(await row.evaluate((r) => r.scrollLeft)).toBe(224);
  });

  for (const { id } of THEMES) {
    test(`${id}: its texts can be read`, async ({ page }) => {
      await inTheme(page, id);
      await page.goto(wikiPage("sources/harbour.md"));
      await expect(rowOf(page).getByRole("button").first()).toHaveAccessibleName("1:00 The harbour crane");
      for (const text of ["p b", "p", "button > span", ".page-slides-name"]) {
        expect(await contrastOf(rowOf(page).locator(text).first()), text).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});

for (const [width, height] of [[1280, 800], [375, 700], [320, 568]] as const) {
  test(`${width}×${height}: a slide without a headline is called what it was said to show, cut when that is long`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(wikiPage("sources/ropes.md"));
    const name = "Ropes for each crane at night, with the times the pilots gave for each winch and what each of them…";
    await expect(rowOf(page).getByRole("button").first()).toHaveAccessibleName(`0:30 ${name}`);
    await expect(rowOf(page).getByRole("button").nth(1)).toHaveAccessibleName("1:30 Every rope has a splice");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await rowOf(page).getByRole("button").first().click();
    await expect(heading(page)).toHaveText(name);
    await expect(current(page)).toHaveAccessibleName(`${name}, at 0:30`);
    // The whole name is seen, on as many lines as it needs, and nothing is wider than the window.
    await heading(page).scrollIntoViewIfNeeded();
    expect(await heading(page).evaluate((h) => h.scrollHeight - h.clientHeight)).toBeLessThanOrEqual(1);
    await expect(heading(page)).toBeInViewport({ ratio: 1 });
    expect(await viewer(page).evaluate((d) => d.scrollWidth - d.clientWidth)).toBe(0);
  });
}

test.describe("in the find box", () => {
  const field = (page: Page) => page.locator("#wikiFindInput");
  const slides = (page: Page) => page.locator(".wiki-find-slide-row");
  const side = (page: Page) => page.locator("#wikiFindSide");
  const tab = (page: Page, name: string) => page.locator(`[data-find-tab="${name}"]`);
  const SEARCH = "**/api/slides/search?*";
  async function find(page: Page, where: string, words: string): Promise<void> {
    await page.goto(BASE + where);
    await page.keyboard.press("ControlOrMeta+k");
    await expect(field(page)).toBeFocused();
    if (words) await page.keyboard.type(words);
  }

  test("the slides stand under the pages, with their picture and minute, and Enter opens the page with that slide; Back closes it, and then goes back", async ({ page }) => {
    await find(page, "/traces", "winch");
    await expect(page.locator("#wikiFindSlides")).toContainText("On the slides · 2 videos");
    await expect(slides(page)).toHaveCount(2);
    expect(await page.locator("#wikiFindList [data-find-row]").evaluateAll((rows) => rows.every((r, i) => Number(r.getAttribute("data-find-row")) === i) && rows.length > 2)).toBe(true);
    await page.keyboard.type(" rope");
    await tab(page, "slides").click();
    await expect(slides(page)).toHaveCount(1);
    await expect(slides(page).first()).toHaveClass(/active/);
    await expect(slides(page).first().locator("img")).toHaveJSProperty("naturalWidth", 1280);
    await expect(side(page).locator("img")).toHaveJSProperty("naturalWidth", 1280);
    await expect(slides(page).first()).toContainText(`Page ${WINCH.id}`);
    await expect(side(page)).toContainText("at 0:05 in the video");
    await expect(side(page).locator("mark").first()).toHaveText("Winch");
    await field(page).fill("wínch rope");
    await expect(slides(page).first().locator("mark").first()).toHaveText("Winch");
    await expect(side(page).locator("mark").first()).toHaveText("Winch");
    await page.keyboard.press("Enter");
    await expect(heading(page)).toHaveText("Winch and rope");
    await expect(firstSection(page)).toBeAttached();
    expect(new URL(page.url()).searchParams.get("relPath")).toBe("sources/winches.md");
    expect(page.url()).not.toContain("slide=");
    await page.goBack();
    await expect(viewer(page)).toBeHidden();
    await expect(firstSection(page)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(`${BASE}/traces`);
  });

  test("a slide opened last is the first thing in an empty box, and opens again", async ({ page }) => {
    await find(page, "/traces", "winch rope");
    await tab(page, "slides").click();
    await expect(slides(page)).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(heading(page)).toHaveText("Winch and rope");
    await find(page, "/graph", "");
    await expect(slides(page)).toHaveCount(1);
    await expect(slides(page)).toHaveClass(/active/);
    await expect(side(page).locator("img")).toHaveJSProperty("naturalWidth", 1280);
    await page.keyboard.press("Enter");
    await expect(heading(page)).toHaveText("Winch and rope");
  });

  test("a slide that is gone leaves an empty place in the row and the panel", async ({ page }) => {
    await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [FIND_LAST_KEY, JSON.stringify([{ slide: { src: "youtube", id: WINCH.id, second: 99, title: "Gone", says: "s", href: "/wiki" } }])]);
    await find(page, "/traces", "");
    for (const img of [slides(page).locator("img"), side(page).locator("img")]) await expect(img).toHaveCSS("visibility", "hidden");
  });

  test("in the reader the page is opened in place, also when it is the page one is on", async ({ page }) => {
    await page.goto(wikiPage("concepts/hub.md"));
    await expect(firstSection(page)).toBeVisible();
    await page.evaluate(() => void ((window as { __same?: number }).__same = 1));
    for (const time of ["the page is another", "the page is this one"]) {
      await page.keyboard.press("ControlOrMeta+k");
      await field(page).fill("winch rope");
      await slides(page).filter({ hasText: `Page ${WINCH.id}` }).click();
      await expect(heading(page), time).toHaveText("Winch and rope");
      expect(await page.evaluate(() => (window as { __same?: number }).__same), time).toBe(1);
      expect(new URL(page.url()).searchParams.get("relPath")).toBe("sources/winches.md");
      await page.keyboard.press("Escape");
      await expect(viewer(page)).toBeHidden();
      await stepIsGone(page);
    }
  });

  /** Holds what `glob` asks for until the returned function is called. */
  async function held(page: Page, glob: string): Promise<() => void> {
    let go = () => {};
    const wait = new Promise<void>((r) => (go = r));
    await page.route(glob, async (r) => { await wait; await r.fallback().catch(() => {}); });
    return go;
  }
  /** «Everywhere» has one page, whatever is typed. */
  const onePage = (page: Page) => page.route("**/api/wiki/find-everywhere?*", async (r) => {
    const body = await (await r.fetch()).json();
    await r.fulfill({ json: { ...body, results: [{ wiki: "slidebot", relPath: "sources/ropes.md", title: "Found in the texts", type: "source", score: 1, head: true, legs: { text: { rank: 1 } } }] } });
  });
  const everywhere = (page: Page) => page.locator(".wiki-find-every-row");

  test("a tab without slides shows none, also when the words change there or the slides come while one is in it", async ({ page }) => {
    await find(page, "/traces", "winch");
    await expect(slides(page)).toHaveCount(2);
    for (const name of ["pages", "plans", "own"]) {
      await tab(page, name).click();
      await expect(page.locator("#wikiFindSlides"), name).toBeEmpty();
      await expect(page.locator("#wikiFindGo"), name).not.toContainText("All slides");
    }
    await tab(page, "pages").click();
    await field(page).fill("zzzqq");
    await expect(page.locator("#wikiFindList [data-find-row]")).toHaveText([/Search the texts for «zzzqq»/]);
    await page.waitForTimeout(300);
    await expect(page.locator("#wikiFindSlides")).toBeEmpty();
    // The rows are numbered as if there were none, so Enter opens the one that is seen.
    await expect(page.locator("#wikiFindList [data-find-row]")).toHaveAttribute("data-find-row", "0");
    await tab(page, "all").click();
    const go = await held(page, SEARCH);
    await field(page).fill("winch rope");
    await tab(page, "own").click();
    const came = page.waitForResponse(SEARCH);
    go();
    await came;
    await page.waitForTimeout(100);
    await expect(page.locator("#wikiFindSlides")).toBeEmpty();
    await tab(page, "all").click();
    await expect(slides(page)).toHaveCount(1);
  });

  test("slides that come leave the choice and the focus on their row", async ({ page }) => {
    await onePage(page);
    const go = await held(page, SEARCH);
    await find(page, "/traces", "winch");
    await expect(everywhere(page)).toHaveCount(1);
    while (!(await everywhere(page).getAttribute("class"))!.includes("active")) await page.keyboard.press("ArrowDown");
    await everywhere(page).focus();
    go();
    await expect(slides(page)).toHaveCount(2);
    await expect(everywhere(page)).toHaveClass(/active/);
    await expect(everywhere(page)).toBeFocused();
    await expect(slides(page).and(page.locator(".active"))).toHaveCount(0);
    await field(page).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => new URL(page.url()).searchParams.get("relPath")).toBe("sources/ropes.md");
  });

  test("Enter in All before the slides have come, with no page of that name: the first slide opens, also when «Everywhere» came before it; an arrow takes the Enter back", async ({ page }) => {
    for (const how of ["the names first", "the names last", "an arrow"]) {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await onePage(page);
      const go = await held(page, SEARCH), names = how === "the names last" ? await held(page, "**/api/wiki/find-names?*") : null;
      await page.goto("about:blank");
      await find(page, "/traces", "crane");
      if (!names) await expect(page.locator(".wiki-find-names:not(.waiting)")).toContainText("No pages match.");
      await page.keyboard.press("Enter");
      names?.();
      await expect(everywhere(page), how).toHaveCount(1);
      if (how === "an arrow") {
        await page.keyboard.press("ArrowDown");
        go();
        await expect(slides(page).first()).toBeVisible();
        await page.waitForTimeout(150);
        expect(page.url()).toBe(`${BASE}/traces`);
      } else {
        await page.waitForTimeout(100);
        expect(page.url(), how).toBe(`${BASE}/traces`);
        go();
        await expect(heading(page), how).toContainText("crane");
        expect(new URL(page.url()).searchParams.get("relPath"), how).toBe("sources/harbour.md");
      }
    }
  });

  test("Enter on the search of the texts among the slides opens it, also when the names have failed in All", async ({ page }) => {
    await page.route("**/api/wiki/find-names?*", (r) => (new URL(r.request().url()).searchParams.get("q") ? r.fulfill({ status: 500, body: "" }) : r.continue()));
    await find(page, "/traces", "zqzq");
    await expect(page.locator(".wiki-find-names")).toContainText("Muninn does not answer.");
    await tab(page, "slides").click();
    await expect(page.locator("#wikiFindSlides")).toContainText("No slide says that.");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${BASE}/search?q=zqzq`);
  });

  test("an Enter that waits for the slides has chosen: the mouse changes nothing, no slides open nothing, and a page whose name comes meanwhile is the one", async ({ page }) => {
    const start = async (words: string) => {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await onePage(page);
      const go = await held(page, SEARCH);
      await page.goto("about:blank");
      await find(page, "/traces", words);
      await expect(everywhere(page)).toHaveCount(1);
      return go;
    };
    // The search in the texts is there alone until «Everywhere» comes, so that is held here.
    let go = await start("crane");
    await page.goto("about:blank");
    const every = await held(page, "**/api/wiki/find-everywhere?*");
    await find(page, "/traces", "crane");
    await expect(page.locator(".wiki-find-names:not(.waiting)")).toContainText("No pages match.");
    await page.keyboard.press("Enter");
    every();
    await expect(everywhere(page)).toHaveCount(1);
    await everywhere(page).hover();
    await page.locator("#wikiFindGo [data-find-row]").first().hover();
    // Not marked either: what is marked is what Enter opens.
    await expect(page.locator("#wikiFindGo .active")).toHaveCount(0);
    go();
    await expect(heading(page)).toContainText("crane");

    go = await start("zqzq");
    await page.goto("about:blank");
    const later = await held(page, "**/api/wiki/find-everywhere?*");
    await find(page, "/traces", "zqzq");
    await expect(page.locator(".wiki-find-names:not(.waiting)")).toContainText("No pages match.");
    await page.keyboard.press("Enter");
    later();
    await expect(everywhere(page)).toHaveCount(1);
    const none = page.waitForResponse(SEARCH);
    go();
    await none;
    await page.waitForTimeout(200);
    expect(page.url()).toBe(`${BASE}/traces`);

    go = await start("zqzq");
    await page.goto("about:blank");
    // One wiki is still read, and brings a page of that name.
    await page.route("**/api/wiki/find-names?*", async (r) => {
      const url = new URL(r.request().url()), again = url.searchParams.has("again");
      if (again && url.searchParams.get("q")) url.searchParams.set("q", "quotes");
      const body = await (await r.fetch({ url: url.href })).json();
      await r.fulfill({ json: { ...body, lists: { ...body.lists, loading: again ? [] : ["other"] } } });
    });
    await find(page, "/traces", "crane");
    await expect(page.locator(".wiki-find-names:not(.waiting)")).toContainText("No pages match.");
    await page.keyboard.press("Enter");
    await expect(page.locator(".wiki-find-names .wiki-find-row")).toHaveCount(1);
    go();
    await expect.poll(() => new URL(page.url()).searchParams.get("relPath")).toBe("concepts/quotes.md");
  });

  test("letters of a composition take an Enter back that waits for the slides", async ({ page }) => {
    const go = await held(page, SEARCH);
    await find(page, "/traces", "");
    await tab(page, "slides").click();
    const asked = page.waitForRequest(SEARCH);
    await page.keyboard.type("winch rope");
    await page.keyboard.press("Enter");
    await asked;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "é", selectionStart: 1, selectionEnd: 1 });
    await expect(field(page)).toHaveValue("winch ropeé");
    const came = page.waitForResponse(SEARCH);
    go();
    await came;
    await page.waitForTimeout(200);
    expect(page.url()).toBe(`${BASE}/traces`);
    await expect(field(page)).toBeVisible();
  });

  test("a slide that is on the screen is not drawn anew when more comes below it", async ({ page }) => {
    await onePage(page);
    const go = await held(page, "**/api/wiki/find-everywhere?*");
    await find(page, "/traces", "winch");
    await expect(slides(page)).toHaveCount(2);
    await slides(page).first().evaluate((el) => void ((el as { __same?: number }).__same = 1));
    go();
    await expect(everywhere(page)).toHaveCount(1);
    expect(await slides(page).first().evaluate((el) => (el as { __same?: number }).__same)).toBe(1);
  });

  test("a slide from a video with no page opens the slide search, and its title is not markup", async ({ page }) => {
    await find(page, "/traces", "nasty");
    await expect(slides(page)).toHaveCount(1);
    await expect(slides(page)).toContainText(HOSTILE);
    await tab(page, "slides").click();
    await expect(side(page).locator("h3")).toHaveText(HOSTILE);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${BASE}/search/slides?q=nasty`);
    expect(await page.evaluate(() => (window as { __ran?: number }).__ran)).toBeUndefined();
  });

  test("Enter before the slides have come opens the first one when it comes, and one more letter takes it back", async ({ page }) => {
    let go = () => {};
    let held = new Promise<void>((r) => (go = r));
    const asked: string[] = [];
    await page.route(SEARCH, async (r) => { asked.push(new URL(r.request().url()).searchParams.get("q")!); await held; await r.continue().catch(() => {}); });
    await find(page, "/traces", "");
    await tab(page, "slides").click();
    await page.keyboard.type("winch");
    await page.keyboard.press("Enter");
    await page.keyboard.type(" rope");
    await expect.poll(() => asked.at(-1)).toBe("winch rope");
    go();
    await expect(slides(page)).toHaveCount(1);
    expect(page.url()).toBe(`${BASE}/traces`);
    held = new Promise<void>((r) => (go = r));
    await field(page).fill("rope winch");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);
    expect(page.url()).toBe(`${BASE}/traces`);
    go();
    await expect(heading(page)).toHaveText("Winch and rope");
  });

  test("an address with a slide opens it on a page with a row and on one that shows a slide itself; a slide that is not there opens nothing", async ({ page }) => {
    for (const file of ["sources/harbour.md", "sources/shows-one.md", "sources/two-videos.md"]) {
      await page.goto(`${wikiPage(file)}&slide=1260`);
      await expect(heading(page), file).toHaveText("The crane at quay 1");
      expect(page.url()).not.toContain("slide=");
      await page.goto("about:blank");
    }
    for (const where of [`${wikiPage("sources/harbour.md")}&slide=61`, `${wikiPage("sources/harbour.md")}&slide=x`, `${wikiPage("sources/shows-one.md")}&slide=61`, `${wikiPage("concepts/quotes.md")}&slide=60`, `${wikiPage("sources/no-slides.md")}&slide=60`]) {
      await page.goto(where);
      await expect(firstSection(page)).toBeVisible();
      await page.waitForTimeout(200);
      await expect(viewer(page), where).toHaveCount(0);
    }
  });

  test("a slide whose page never came is forgotten: after the start page, after another page, after one that did not come either, and after an error", async ({ page }) => {
    const list = (relPath: string) => page.locator(`#wikiList [data-relpath="${relPath}"], .wiki-sidebar [data-relpath="${relPath}"]`).first();
    for (const how of ["the start page", "another page", "another page that is slow too", "an error", "no answer"]) {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await page.goto(`${BASE}/wiki?wiki=slidebot`);
      await list("concepts/hub.md").click();
      await expect(firstSection(page)).toBeVisible();
      let asked = 0, go = () => {};
      const wait = new Promise<void>((r) => (go = r));
      await page.route("**/api/wiki/page?*harbour*", async (r) => {
        if (asked++) return r.continue();
        if (how === "no answer") return r.abort();
        if (how === "an error") return r.fulfill({ status: 500, json: { error: "no" } });
        await wait;
        await r.continue().catch(() => {});
      });
      await page.keyboard.press("ControlOrMeta+k");
      await field(page).fill("crane");
      await slides(page).first().click();
      await expect.poll(() => asked, how).toBe(1);
      if (how === "the start page") await page.goBack();
      else if (how === "another page that is slow too") {
        await page.route("**/api/wiki/page?*two-videos*", () => {});
        const next = page.waitForRequest("**/api/wiki/page?*two-videos*");
        await list("sources/two-videos.md").click();
        await next;
      } else if (how === "another page") await list("sources/two-videos.md").click();
      else await expect(page.locator("#articleWrap .wiki-article")).toHaveCount(0);
      if (how !== "another page that is slow too") await expect(page.locator(".wiki-article").getByText("See https"), how).toHaveCount(0);
      if (how === "another page") await expect(page).toHaveURL(/two-videos/);
      await page.waitForTimeout(150);
      await expect(viewer(page), how).toHaveCount(0);
      await list("sources/harbour.md").click();
      await expect(rowOf(page), how).toBeVisible();
      await page.waitForTimeout(200);
      await expect(viewer(page), how).toHaveCount(0);
      go();
    }
  });

  test("an address with a slide whose page an answer came before opens it neither then nor from the answer's link", async ({ page }) => {
    let go = () => {};
    const wait = new Promise<void>((r) => (go = r));
    await page.route("**/api/wiki/pages?*", async (r) => { await wait; await r.continue().catch(() => {}); });
    await page.route("**/api/wiki/ask?*", (r) => r.fulfill({ contentType: "text/event-stream", body: ([
      ["sources", { citations: [{ n: 1, title: "Harbour", pageName: "harbour", pageRelPath: "sources/harbour.md" }] }],
      ["delta", { text: "At quay 1 [1]." }], ["done", { answer: "At quay 1 [1].", cited: [1] }], ["end", {}],
    ] as const).map(([e, d]) => `event: ${e}
data: ${JSON.stringify(d)}

`).join("") }));
    await page.goto(`${wikiPage("sources/harbour.md")}&slide=60`);
    await page.locator('[data-conntab="ask"]').click();
    await page.locator("#wikiAskInput").fill("Where is the crane?");
    await page.locator("#wikiAskBtn").click();
    const link = page.locator('#articleWrap [data-relpath="sources/harbour.md"]').first();
    await expect(link).toBeVisible();
    const came = page.waitForResponse("**/api/wiki/pages?*");
    go();
    await (await came).finished();
    await page.waitForTimeout(100);
    await expect(viewer(page)).toHaveCount(0);
    await link.click();
    await expect(rowOf(page)).toBeVisible();
    await page.waitForTimeout(200);
    await expect(viewer(page)).toHaveCount(0);
  });

  test("an address with a slide and no page opens it on none", async ({ page }) => {
    await page.goto(`${BASE}/wiki?wiki=slidebot&slide=60`);
    await page.locator('[data-relpath="sources/harbour.md"]').first().click();
    await expect(rowOf(page)).toBeVisible();
    await page.waitForTimeout(200);
    await expect(viewer(page)).toHaveCount(0);
  });

  test("an address with a slide says so only until it is read: another page first, then Back and a reload open no slide", async ({ page }) => {
    let asked = 0;
    await page.route("**/api/wiki/page?*harbour*", (r) => (asked++ ? r.continue() : undefined));
    await page.goto(`${wikiPage("sources/harbour.md")}&slide=1260`);
    await expect.poll(() => asked).toBe(1);
    await page.keyboard.press("ControlOrMeta+k");
    await field(page).fill("no-slides");
    await expect(page.locator(".wiki-find-names .wiki-find-row")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/no-slides/);
    await page.goBack();
    await expect(rowOf(page)).toBeVisible();
    expect(page.url()).not.toContain("slide=");
    await page.reload();
    await expect(rowOf(page)).toBeVisible();
    await page.waitForTimeout(200);
    await expect(viewer(page)).toHaveCount(0);
  });

  test("on a phone a slide has its picture beside the words, and nothing runs out of the box", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await find(page, "/traces", "winch quay");
    await tab(page, "slides").click();
    await expect(slides(page)).toHaveCount(1);
    await expect(side(page)).toBeHidden();
    const img = (await slides(page).first().locator("img").boundingBox())!, title = (await slides(page).first().locator(".wiki-find-title").boundingBox())!;
    expect(img.x + img.width).toBeLessThanOrEqual(title.x);
    // The words found are seen, not cut off: the last «quay» stands at the end of a line that is too long for the room.
    const mark = (await slides(page).filter({ hasText: "quay 5" }).locator("mark").last().boundingBox())!, row = (await slides(page).filter({ hasText: "quay 5" }).locator(".wiki-find-why").boundingBox())!;
    expect(mark.x + mark.width).toBeLessThanOrEqual(row.x + row.width);
    expect(mark.y + mark.height).toBeLessThanOrEqual(row.y + row.height + 1);
    expect(await page.locator("#wikiFind").evaluate((b) => [...b.querySelectorAll("*")].filter((e) => e.getClientRects().length && (e.getBoundingClientRect().right > innerWidth + 1)).map((e) => e.className))).toEqual([]);
    await context.close();
  });
});
