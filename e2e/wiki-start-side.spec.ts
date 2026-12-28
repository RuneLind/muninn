/**
 * The side panel of a wiki's first page, as four people see it on the pod's
 * shape (`previewRoleEnv`): somebody in `fag`, somebody in another group,
 * somebody in none, and an instance where nobody logs in.
 *
 * What a unit test cannot see: that the login decides what the page asks for
 * and what the route answers, that the reader's side pane holds the panel on
 * the first page and a page's own links on that page (by link, Back and
 * reload), and where the panel stands when the window has no room for the pane.
 *
 * The wiki is invented. No model is called; no quiz answer is written.
 */
import { expect, test, type Browser, type BrowserContext, type Page, type Route } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { previewRoleEnv } from "../scripts/preview-role.ts";
import { THEME_KEY } from "../src/dashboard/views/components/theme.ts";
import { FLAG_HOME_CLASS } from "../src/dashboard/views/components/wiki-quiet-header.ts";
import { SIDE_PANE_HIDDEN_MAX, SIDE_WAIT_MS } from "../src/dashboard/views/components/wiki-start-side-model.ts";
import { WIKI_READ_SLICE_CLASS } from "../src/dashboard/views/components/wiki-read-slice.ts";
import { QUIZ_FIXTURE_PAGE, QUIZ_FIXTURE_PAGE_REL, quizBankFile, quizBlock } from "../src/test/quiz-fixture.ts";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";

const PORT = e2ePort("wiki-start-side");
const OTHERS_PORT = e2ePort("wiki-start-side/others");
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-bakeriet";
const NOTE = "Ikke avklart med bakeren";
const DAY = 86_400_000;
const day = (ago: number) => {
  const d = new Date(Date.now() - ago * DAY);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
};
const page$ = (created: string, updated: string, title: string, body: string) => `---\ntype: concept\ntitle: ${title}\ncreated: ${created}\nupdated: ${updated}\n---\n# ${title}\n\n${body}\n`;
const note = (about: string) => `\n> [!warning] ${about} — ikke avklart med bakeren\n> De to bøkene sier ulike ting.\n`;

let base = "";
const start = async (role: string, port: number, more: Record<string, string> = {}): Promise<ChildProcess> => {
  await assertPortFree(port);
  const env = previewRoleEnv({ role, wiki: WIKI, root: path.join(base, "wiki"), roleKeys: ["fag", "utvikler"], port, botsDir: path.join(base, "bots"), quizBank: path.join(base, "quiz") });
  const child = spawn("bun", ["run", "src/index.ts"], { cwd: REPO_ROOT, env: { ...process.env, ...e2eEnv(), ...env, ...more }, stdio: "ignore" });
  await waitForOwnServer(child, `http://127.0.0.1:${port}/api/live`, 40_000);
  return child;
};
const stop = async (child: ChildProcess | undefined) => {
  if (!child || child.exitCode !== null) return;
  const gone = new Promise((r) => child.once("exit", r));
  child.kill("SIGTERM");
  await gone;
};

test.beforeAll(async () => {
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-start-side-"));
  const put = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(base, rel)), { recursive: true });
    await writeFile(path.join(base, rel), text, "utf8");
  };
  await put("wiki/.wiki-reader.json", JSON.stringify({ language: "no" }));
  await put("wiki/index.md", "# Bakeriet\n\n- [[Rugbrød]]\n");
  await put(`wiki/${QUIZ_FIXTURE_PAGE_REL}`, QUIZ_FIXTURE_PAGE);
  await put("wiki/concepts/Rugbrød.md", page$(day(1), day(1), "Rugbrød", `Rug, vann og salt. Se [[Surdeig]].${note("Hvor lenge rugbrødet hever")}${note("Salt i deigen")}`));
  await put("wiki/concepts/Surdeig.md", page$("2025-03-01", day(3), "Surdeig", `Mel og vann som gjærer. Brukes i [[Rugbrød]].${note("Temperaturen i kjelleren når surdeigen får stå over natten før en helligdag")}`));
  // An .html page has only its file's date, today: no news.
  await put("wiki/concepts/Bakekurs.html", "<!doctype html><title>Bakekurs</title><p>Slik baker du.</p>");
  // A day that has not come, and more notes and more pages on one day than the panel shows.
  await put("wiki/concepts/Julekake.md", page$("2025-03-01", day(-3), "Julekake", "Kommer senere."));
  for (const n of [1, 2, 3, 4, 5, 6]) await put(`wiki/concepts/Kake ${n}.md`, page$("2025-03-01", day(5), `Kake ${n}`, `En kake.${note(`Glasur på kake ${n}`)}`));
  // Pages whose view reads the list, none with a date: they are no news and have no note.
  const book = (rel: string, more: string, body: string) => put(`wiki/bok/${rel}`, `---\ntype: note\ntags: [ovn]\n${more}\n---\n# ${path.basename(rel, ".md")}\n\n${body}\n`);
  const long = Array.from({ length: 40 }, (_, i) => `- Punkt ${i + 1} om ovnen.`).join("\n");
  await book("Del 1.md", "series: ovnene\nseries_label: Ovnene", "Første del. Se [[Del 2]].");
  await book("Del 2.md", "series: ovnene", `Andre del.\n\n<Fold title="Mer om steinen">\n\nSteinen er varm.\n\n</Fold>\n\n${long}`);
  await book("Plan.md", "title: Ny ovn\nplan_status: in-flight\njira: BAK-1", "Planen. Se BAK-1.");
  await book("Gammel.md", "signal: none\nsuperseded_by: Plan", "Den gamle planen.");
  await book("Rekke.md", "", '<PageChain title="Rekken">\n\n- [[Plan]]\n- [[Del 1]]\n\n</PageChain>\n\nSe [[Bakekurs]].');
  await put("wiki/.work-map.json", JSON.stringify({
    version: 1, kind: "areas", runAtMs: Date.now() - DAY, windows: { logDays: 45, jiraDays: 60 }, workWiki: { name: "verkstedet", runAtMs: Date.now() - DAY }, snapshotAt: null,
    areas: [{ id: "broed", name: "Brød", pages: ["concepts/Rugbrød.md", "concepts/Surdeig.md"], efforts: [], epics: [], issues: [], people: [], log: [] }],
    wholeWiki: [], pageJira: {}, warnings: [],
  }));
  await put("quiz/bread.md", quizBankFile([quizBlock({ id: "a" }), quizBlock({ id: "b", question: "Which fee does a cargo ship pay?" }), quizBlock({ id: "c", fagDecides: true, question: "Should a ferry ever pay no fee?" }), quizBlock({ id: "d", audience: "utvikler", question: "Which table holds the fee?" })]));
  await put("bots/e2e-bakeren/CLAUDE.md", "# throwaway e2e bot\n");
  await put("bots/e2e-bakeren/config.json", JSON.stringify({ startPage: { wiki: WIKI, folders: ["concepts"], heading: "Hva lurer du på om bakeriet?", openNote: NOTE } }));
});
test.afterAll(async () => {
  if (base) await rm(base, { recursive: true, force: true });
});

const first = (port: number) => `http://127.0.0.1:${port}/wiki?wiki=${WIKI}`;
const panel = (page: Page) => page.locator("#connBody > #wikiStartSide");
const focusMode = (page: Page) => page.locator(".wiki-layout.focus-mode");
/** What the pane says on a wiki with no panel. */
const OLD_LINE = /Select a page to see its connections|Velg en side for å se koblingene/;
const heads = (page: Page) => page.locator("#wikiStartSide h2").allTextContents();
/** The person opens the first page: its requests, and what the route says when it is asked directly. */
const visit = async (page: Page, port: number) => {
  const asked: string[] = [];
  page.on("request", (r) => void (/open-notes|quiz\/overview/.test(r.url()) && asked.push(new URL(r.url()).pathname)));
  await page.goto(first(port));
  await expect(page.locator("#wikiStartSide")).toContainText("Nytt i wikien");
  const direct = await page.request.get(`http://127.0.0.1:${port}/api/wiki/open-notes?wiki=${WIKI}`);
  return { asked, status: direct.status(), body: await direct.text() };
};
/** The panel waits for its answers however slow the machine is. */
const patient = (context: BrowserContext) =>
  context.addInitScript((wait) => {
    const real = window.setTimeout;
    window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => real(fn, ms === wait ? 60_000 : ms, ...args)) as typeof window.setTimeout;
  }, SIDE_WAIT_MS);
const themes = ["light", "dark"] as const;
/** One look at the first page in each theme and width: where the panel stands, and nothing wider than the window. */
const looks = (who: string, port: number, ready: string) => {
  for (const theme of themes) {
    for (const width of [1440, 1280, 390]) {
      test(`${who}, ${theme}, ${width} px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [THEME_KEY, theme]);
        await page.goto(first(port));
        const side = page.locator("#wikiStartSide");
        await expect(side).toContainText(ready);
        await expect(side).toBeVisible();
        if (width === 390) expect(await side.evaluate((el) => el.previousElementSibling?.id)).toBe("wikiAreasOverview");
        else await expect(panel(page)).toHaveCount(1);
        // Set by hand to look at them; CI writes none.
        const shot = async (name: string) => void (process.env.E2E_SHOTS && (await page.screenshot({ path: path.join(process.env.E2E_SHOTS, `${name}-${theme}-${width}.png`) })));
        await shot(who);
        if (width === 390) {
          await side.scrollIntoViewIfNeeded();
          await side.evaluate((el) => el.scrollIntoView());
          await shot(`${who}-panel`);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
        expect(await side.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
        await page.keyboard.press("Tab");
        const link = side.locator("a").first();
        expect(await link.evaluate((el) => { (el as HTMLElement).focus(); const s = getComputedStyle(el); return `${s.outlineStyle} ${s.outlineWidth}`; })).toBe("solid 2px");
      });
    }
  }
};

test.describe("somebody in the group fag", () => {
  let muninn: ChildProcess | undefined;
  /** The clock of every page whose list is compared with another reading's: a row's title holds its age and a score that falls with it. */
  let heldNow = 0;
  /** Makes each answer with the list another than the last: the reader draws nothing again for the same one. */
  let reads = 0;
  test.beforeAll(async ({}, info) => {
    info.setTimeout(90_000);
    muninn = await start("fag", PORT);
    heldNow = Date.now();
  });
  test.afterAll(() => stop(muninn));
  test.beforeEach(async ({ context }, info) => {
    if (!info.title.startsWith("late answers")) await patient(context);
  });

  test("sees the notes, what is new and the quiz's two numbers", async ({ page }) => {
    const { asked, status, body } = await visit(page, PORT);
    const side = panel(page);
    await expect(side).toContainText("9 merknader på 8 sider.");
    expect(await heads(page)).toEqual([NOTE, "Nytt i wikien", "Quiz"]);
    expect(asked.sort()).toEqual(["/api/wiki/open-notes", "/api/wiki/quiz/overview"]);
    expect([status, JSON.parse(body).notes]).toEqual([200, 9]);
    // The page with most notes first, and what they are about.
    const top = side.locator('[data-side="notes"] > ul > li').first();
    await expect(top.locator("a")).toHaveText("Rugbrød");
    await top.locator("summary").click();
    await expect(top.locator("details li")).toHaveText(["Hvor lenge rugbrødet hever", "Salt i deigen"]);
    await expect(side.locator(".wiki-side-pages > li")).toHaveCount(5);
    await side.getByRole("button", { name: "Vis 3 sider til" }).click();
    await expect(side.locator(".wiki-side-pages > li")).toHaveCount(8);
    await expect(side.getByRole("button", { name: "Vis færre" })).toBeFocused();
    await expect(top.locator("details")).toHaveAttribute("open", "");

    const days = side.locator('[data-side="news"] li');
    await expect(days).toHaveCount(4);
    await expect(days.nth(0)).toContainText("Ny side: Rugbrød");
    await expect(days.nth(1)).toContainText("Oppdatert: Surdeig");
    await expect(days.nth(2)).toContainText("Oppdatert: Kake 1, Kake 2, Kake 3 og 3 til");
    await expect(days.nth(3)).toContainText("1. mars 2025Ny side: Julekake");
    await expect(side).not.toContainText("Bakekurs");
    await expect(side).toContainText("2 svar venter på at fag bekrefter dem.");
    await expect(side).toContainText("1 spørsmål trenger at fag velger svaret.");
  });

  test("to a page and back: by link, by Back and by a reload, the pane holds what belongs there", async ({ page }) => {
    await page.goto(first(PORT));
    await expect(panel(page)).toContainText("9 merknader");
    const links = page.locator("#connBody .wiki-conn-section");
    const onPage = async (name: string) => {
      await expect(page.locator("#articleWrap h1")).toHaveText(name);
      await expect(links.first()).toBeVisible();
      await expect(page.locator("#wikiStartSide")).toHaveCount(0);
    };
    const onFirst = async () => {
      await expect(panel(page)).toContainText("9 merknader");
      await expect(panel(page)).toContainText("Nytt i wikien");
      await expect(links).toHaveCount(0);
      await expect(page.locator("#connBody > *")).toHaveCount(1);
    };
    await panel(page).locator('[data-side="news"]').getByRole("link", { name: "Surdeig" }).click();
    await onPage("Surdeig");
    await page.reload();
    await onPage("Surdeig");
    await page.goBack();
    await onFirst();
    await page.goForward();
    await onPage("Surdeig");
    await page.goBack();
    await onFirst();
    await page.reload();
    await onFirst();
    // A start tab redraws the page: the panel stands, with one request for each visit.
    const asked: string[] = [];
    page.on("request", (r) => void (r.url().includes("open-notes") && asked.push(r.url())));
    await page.locator('.wiki-tab[data-tab="timeline"]').click();
    await expect(page.locator('.wiki-tab[data-tab="timeline"]')).toHaveClass(/active/);
    await onFirst();
    expect(asked).toEqual([]);
  });

  test("the quiz link opens the overview, a reload too, and Back is the first page", async ({ page }) => {
    await page.goto(first(PORT));
    await panel(page).getByRole("link", { name: "Åpne oversikten" }).click();
    const overview = page.locator('[data-quiz-ov-state="ok"]');
    await expect(overview).toBeVisible();
    await page.reload();
    await expect(overview).toBeVisible();
    await expect(focusMode(page)).toHaveCount(1);
    await page.goBack();
    await expect(panel(page)).toBeVisible();
    await expect(panel(page)).toContainText("2 svar venter");
    await expect(page.locator("#wikiList")).toBeVisible();
  });

  test("on a phone, Back from the quiz is the first page, not the page list", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(first(PORT));
    await page.locator("#wikiStartSide").getByRole("link", { name: "Åpne oversikten" }).click();
    await expect(page.locator('[data-quiz-ov-state="ok"]')).toBeVisible();
    await page.goBack();
    await expect(page.locator("#wikiAreasOverview + #wikiStartSide")).toBeVisible();
    await expect(focusMode(page)).toHaveCount(0);
  });

  test("the full page the reader turned on stays, with the quiz in between and when they chose it there", async ({ page }) => {
    await page.goto(first(PORT));
    await panel(page).getByRole("link", { name: "Åpne oversikten" }).click();
    const overview = page.locator('[data-quiz-ov-state="ok"]');
    await expect(overview).toBeVisible();
    await page.goBack();
    await expect(page.locator(".wiki-start")).toBeVisible();
    await expect(focusMode(page)).toHaveCount(0);
    await page.locator("body").press("f");
    await expect(focusMode(page)).toHaveCount(1);
    await page.goForward();
    await expect(overview).toBeVisible();
    await page.goBack();
    await expect(page.locator(".wiki-start")).toBeVisible();
    await expect(focusMode(page)).toHaveCount(1);
    await page.locator("body").press("Escape");
    // The quiz's own full page, taken off and put on again by the reader.
    await page.goForward();
    await expect(overview).toBeVisible();
    await page.locator("body").press("Escape");
    await page.locator("body").press("f");
    await page.goBack();
    await expect(page.locator(".wiki-start")).toBeVisible();
    await expect(focusMode(page)).toHaveCount(1);
  });

  test("from the quiz to a page the full page stands, and it ends at the first page", async ({ page }) => {
    await page.goto(first(PORT));
    await panel(page).getByRole("link", { name: "Surdeig" }).first().click();
    await expect(page.locator("#articleWrap h1")).toHaveText("Surdeig");
    await page.locator("#wikiList .wiki-quiz-rail-link").click();
    await expect(page.locator("#wikiQuizPage")).toBeVisible();
    await page.goBack();
    await expect(page.locator("#articleWrap h1")).toHaveText("Surdeig");
    await expect(focusMode(page)).toHaveCount(1);
    await page.goBack();
    await expect(panel(page)).toBeVisible();
  });

  for (const width of [1280, 390]) {
    const place = width === 390 ? "#articleWrap #wikiStartSide" : "#connBody > #wikiStartSide";

    test(`the page list is late, ${width} px: the panel stands meanwhile, and asks once`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      let send!: () => void;
      const held = new Promise<void>((r) => (send = r));
      await page.route("**/api/wiki/pages?*", async (route) => (await held, route.continue()));
      const asked: string[] = [];
      page.on("request", (r) => void (/open-notes|quiz\/overview/.test(r.url()) && asked.push(r.url())));
      await page.goto(first(PORT));
      const side = page.locator(place);
      await expect(side).toBeVisible();
      await expect(side).toContainText("9 merknader på 8 sider.");
      await expect(side).toContainText("2 svar venter");
      await expect(side).toContainText("Henter det som er nytt …");
      await expect(page.locator("body")).not.toContainText(OLD_LINE);
      send();
      await expect(page.locator("#wikiStartSide")).toContainText("Ny side: Rugbrød");
      await expect(page.locator("#wikiStartSide")).toBeVisible();
      await expect(page.locator("#wikiStartSide")).not.toContainText("Henter");
      expect(asked).toHaveLength(2);
    });

    test(`the page list fails, ${width} px: the notes and the numbers stand, and what is new says so`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.route("**/api/wiki/pages?*", (route) => route.fulfill({ status: 500, json: { error: "no" } }));
      await page.goto(first(PORT));
      const side = page.locator(place);
      await expect(side).toBeVisible();
      await expect(side).toContainText("9 merknader på 8 sider.");
      await expect(side).toContainText("2 svar venter");
      await expect(side).toContainText("Det som er nytt kunne ikke hentes nå.");
      await expect(page.locator("#articleWrap .wiki-empty-state")).toBeVisible();
      await expect(page.locator("body")).not.toContainText(OLD_LINE);
      if (process.env.E2E_SHOTS) await page.screenshot({ path: path.join(process.env.E2E_SHOTS, `list-fails-${width}.png`) });
      await page.locator("body").press("/");
      await expect(page.locator(".wiki-find-empty").first()).toHaveText("Kunne ikke hente sidene.");
      await page.keyboard.press("Escape");
      // The window crosses the width where the pane is hidden: the panel goes along.
      await page.setViewportSize({ width: width === 390 ? 1280 : 1000, height: 900 });
      await expect(page.locator(width === 390 ? "#connBody > #wikiStartSide" : "#articleWrap #wikiStartSide")).toBeVisible();
    });
  }

  test("an address to anything but the first page has no panel, also when the page list fails", async ({ page }) => {
    const asked: string[] = [];
    page.on("request", (r) => void (r.url().includes("open-notes") && asked.push(r.url())));
    await page.route("**/api/wiki/pages?*", (route) => route.fulfill({ status: 500, json: { error: "no" } }));
    for (const more of ["&relPath=concepts%2FSurdeig.md", "&page=Surdeig", "&quiz=1", "&effort=ovn", "&area=broed", "&display=graph&issue=jira%3ABAK-1"]) {
      await page.goto(first(PORT) + more);
      await expect(page.locator("#articleWrap .wiki-empty-state")).toContainText("Kunne ikke hente wikien");
      await expect(page.locator("#wikiStartSide")).toHaveCount(0);
    }
    expect(asked).toEqual([]);
  });

  test("a page opened from the panel before the page list has come stays, and the list fills beside it", async ({ page }) => {
    let send!: () => void;
    const held = new Promise<void>((r) => (send = r));
    await page.route("**/api/wiki/pages?*", async (route) => (await held, route.continue()));
    await page.goto(first(PORT));
    await panel(page).getByRole("link", { name: "Rugbrød" }).click();
    await expect(page.locator("#articleWrap h1")).toHaveText("Rugbrød");
    send();
    await expect(page.locator("#wikiList .wiki-quiz-rail-link")).toBeVisible();
    await expect(page.locator("#articleWrap h1")).toHaveText("Rugbrød");
    await expect(page.locator("#connBody .wiki-conn-section").first()).toBeVisible();
    await page.goBack();
    await expect(panel(page)).toContainText("Ny side: Rugbrød");
  });

  test("a page opened from the panel before the page list fails stays open", async ({ page }) => {
    let fail!: () => void;
    const held = new Promise<void>((r) => (fail = r));
    await page.route("**/api/wiki/pages?*", async (route) => (await held, route.fulfill({ status: 500, json: { error: "no" } })));
    await page.goto(first(PORT));
    await panel(page).getByRole("link", { name: "Rugbrød" }).click();
    await expect(page.locator("#articleWrap h1")).toHaveText("Rugbrød");
    const answered = page.waitForResponse(/api\/wiki\/pages/);
    fail();
    await answered;
    await page.waitForTimeout(200);
    await expect(page.locator("#articleWrap h1")).toHaveText("Rugbrød");
    await expect(page.locator("#wikiStartSide")).toHaveCount(0);
    await page.goBack();
    await expect(panel(page)).toContainText("Det som er nytt kunne ikke hentes nå.");
  });

  /** A session worked on Rugbrød, the day before its «updated»: on the list's row and in the page's own answer. */
  const workedMs = Date.parse(`${day(2)}T12:00:00`);
  /** The list as a wiki with a tracker, labels, projects, a session ledger and a shared copy has it. */
  const richList = async (page: Page, held: Promise<void>, lang?: "en", over: Record<string, unknown> = {}, datesOf: (relPath: string) => Record<string, unknown> = () => ({})) => {
    await page.route("**/api/wiki/pages?*", async (route) => {
      await held;
      const res = await route.fetch();
      const body = (await res.json()) as Record<string, unknown> & { pages: Record<string, unknown>[] };
      Object.assign(body.pages.find((p) => p.relPath === "concepts/Rugbrød.md")!, { workedMs });
      Object.assign(body.pages.find((p) => p.relPath === "bok/Plan.md")!, { project: "plan" });
      for (const p of body.pages) Object.assign(p, datesOf(p.relPath as string));
      // Known to the list alone, and its reason to the page's own answer alone.
      Object.assign(body.pages.find((p) => p.relPath === "concepts/Bakekurs.html")!, { culled: true });
      Object.assign(body, {
        // The reader's clock is never behind this one.
        scannedAt: heldNow - 60_000,
        folderLabels: { bok: "Kokebok", concepts: "Begreper" },
        typeMap: { bok: "note", concepts: "idea" },
        types: { order: ["note", "concept"], labels: { note: "Notater", concept: "Begreper" } },
        trackers: [{ id: "jira", label: "Saker" }],
        jira: { "BAK-1": 1 },
        projects: { plan: 3 },
        cullLabels: { marker: "utgått", toggle: "Vis utgåtte" },
        workedCoverage: { matched: 5, total: body.pages.length, returned: 5, asOfMs: heldNow + ++reads },
        fellesPublish: { bin: "/invented/publish", bucket: "invented" },
        ...(lang ? { language: lang } : {}),
        ...over,
      });
      await route.fulfill({ response: res, json: body });
    });
    await page.route("**/api/wiki/page?*", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { meta?: Record<string, unknown>; reader?: Record<string, unknown> };
      if (!body.meta) return route.fulfill({ response: res, json: body });
      if (lang) Object.assign(body.reader ?? {}, { language: lang });
      if (body.meta.relPath === "bok/Plan.md") body.meta.project = "plan";
      Object.assign(body.meta, datesOf(body.meta.relPath as string));
      if (body.meta.relPath === "concepts/Rugbrød.md") body.meta.workedMs = workedMs;
      // An issue the page's area works on, whose key is also the name of a page.
      if (body.meta.relPath === "concepts/Rugbrød.md") Object.assign(body, { areas: { workWiki: "verkstedet", efforts: [], issues: [{ key: "SURDEIG", summary: "Mer deig", status: "Åpen" }], jiraBrowseUrl: null } });
      if (body.meta.relPath === "concepts/Bakekurs.html") Object.assign(body.meta, { culled: true, cullReason: "Kurset er slutt", supersededBy: "bok/Plan.md" });
      // As a page whose name is on more pages is called: the folder's label is not said twice in the trail.
      if (body.meta.relPath === "bok/Del 1.md") body.meta.displayTitle = "Kokebok/Del 1";
      await route.fulfill({ response: res, json: body });
    });
  };
  /** Presses a link to a page of the wiki in the panel, as its own links are. */
  const clickRel = (page: Page, relPath: string) =>
    page.locator('#wikiStartSide [data-side="notes"] a[data-relpath]').first().evaluate((a, rel) => {
      a.setAttribute("data-relpath", rel);
      a.setAttribute("href", `${location.pathname}${location.search}&relPath=${encodeURIComponent(rel)}`);
      (a as HTMLElement).click();
    }, relPath);
  const openRel = async (page: Page, relPath: string) => {
    await clickRel(page, relPath);
    await expect.poll(() => new URL(page.url()).searchParams.get("relPath")).toBe(relPath);
    await expect(page.locator("#wikiSimilar, .wiki-explainer-frame")).not.toHaveCount(0);
  };
  /** Everything that stands on an open page, once nothing more comes: the bar, the article, the pane beside it. */
  const pageNow = async (page: Page) => {
    await page.waitForLoadState("networkidle");
    return page.evaluate(() =>
      ["wikiBreadcrumb", "articleWrap", "wikiConnections", "connBody"].flatMap((id) => {
        const el = document.getElementById(id);
        return el ? el.innerHTML.replace(/></g, ">\n<").split("\n") : [];
      }),
    );
  };

  for (const rel of ["bok/Del 1.md", "bok/Del 2.md", "bok/Plan.md", "bok/Gammel.md", "bok/Rekke.md", "concepts/Rugbrød.md", "concepts/Julekake.md", QUIZ_FIXTURE_PAGE_REL, "index.md", "concepts/Bakekurs.html"]) {
    test(`${rel} opened before the page list comes has all it has when the list is on time`, async ({ page }) => {
      await page.clock.setFixedTime(heldNow);
      const seen: string[][] = [];
      for (const late of [false, true]) {
        await page.unrouteAll({ behavior: "ignoreErrors" });
        let send!: () => void;
        const held = new Promise<void>((r) => (send = r));
        // With no work map, whose answer draws the card and the path of pages again by itself.
        await richList(page, held, undefined, rel === "bok/Rekke.md" ? { workMap: undefined } : {});
        await page.route("**/api/wiki/similar?*", (route) => route.fulfill({ json: { similar: [{ name: "Rugbrød", title: "Rugbrød", relPath: "concepts/Rugbrød.md", type: "concept", relevance: 1 }] } }));
        // This page as on an instance with the wiki's tools, where the head also has the Stale check's place.
        if (rel === "bok/Plan.md") await page.route((url) => url.pathname === "/wiki", async (route) => {
          const res = await route.fetch();
          const html = (await res.text()).replace(new RegExp(`\\b${WIKI_READ_SLICE_CLASS}\\b`), "").replace(/(window\.__WIKI_READONLY(?:_WIKI)?__ = )true/g, "$1false");
          await route.fulfill({ response: res, body: html });
        });
        if (!late) send();
        await page.goto(first(PORT));
        await expect(page.locator("#wikiStartSide")).toContainText(late ? "9 merknader" : "Ny side: Rugbrød");
        await openRel(page, rel);
        if (rel === "bok/Plan.md") await expect(page.locator("#wikiSimilar")).toContainText("Similar (1)");
        send();
        await expect(page.locator("#wikiList .wiki-quiz-rail-link")).toHaveCount(1);
        await expect(page.locator(`.wiki-meta-row > .${FLAG_HOME_CLASS}`)).toHaveCount(rel === "bok/Plan.md" ? 1 : 0);
        seen.push(await pageNow(page));
      }
      expect(seen[1]).toEqual(seen[0]!);
    });
  }

  // The table: whatever is opened, and whenever the list comes, what stands is what a list on time gives.
  type When = "on time" | "late" | "between the click and the answer" | "after a failed try";
  interface Case { address?: string; click?: string; width?: number; lang?: "en"; act?: (page: Page) => Promise<void>; from?: string; datesOf?: (relPath: string) => Record<string, unknown> }
  /** One reader in a browser of their own: what stands when the list has come, and again when it has been read once more. */
  const standsAfter = async (browser: Browser, when: When, { address, click, width = 1280, lang, act, from = "", datesOf }: Case) => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      const page = await context.newPage();
      await patient(context);
      // «After a failed try» comes back a minute later once more than the others, before its first reading.
      await page.clock.setFixedTime(heldNow - (when === "after a failed try" ? 60_000 : 0));
      let asked = 0;
      page.on("request", () => void asked++);
      page.on("requestfinished", () => void asked--);
      page.on("requestfailed", () => void asked--);
      const stands = () =>
        page.evaluate(() => {
          const html = (id: string) => document.getElementById(id)!.outerHTML.replace(/></g, ">\n<").split("\n");
          const bar = document.getElementById("wikiBreadcrumb")!;
          return [location.pathname + location.search + location.hash, document.querySelector(".wiki-layout")!.className, ...(bar.style.display === "none" ? [] : html("wikiBreadcrumb")), ...html("articleWrap"), ...html("connBody"), ...html("wikiList"), ...html("wikiCount")];
        });
      /** Nothing is on its way but what the test holds back, and nothing moves. */
      const still = async (held = 0) => {
        let last = "";
        await expect(async () => {
          const now = JSON.stringify(await stands());
          const same = now === last && asked === held;
          last = now;
          expect(same).toBe(true);
        }).toPass({ intervals: [120], timeout: 15_000 });
        return stands();
      };
      if (address !== undefined) {
        // The step after the first page is the address: Forward opens it in the page that waits for its list.
        await page.goto(first(PORT) + from);
        await expect(page.locator("#wikiStartSide")).toContainText("Ny side");
        await page.evaluate((to) => (history.pushState({}, "", to), history.back()), first(PORT) + address);
        await expect.poll(() => page.url()).toBe(first(PORT) + from);
      }
      let sendList!: () => void, sendPage!: () => void;
      const list = new Promise<void>((r) => (sendList = r));
      const answer = new Promise<void>((r) => (sendPage = r));
      await richList(page, list, lang, {}, datesOf);
      if (when === "after a failed try") await page.route("**/api/wiki/pages?*", (route) => route.fulfill({ status: 500, json: { error: "no" } }), { times: 1 });
      if (when === "between the click and the answer") await page.route("**/api/wiki/page?*", async (route) => (await answer, route.fallback()));
      if (lang) await page.route((url) => url.pathname === "/wiki", async (route) => {
        const res = await route.fetch();
        await route.fulfill({ response: res, body: (await res.text()).replace('__WIKI_LANGUAGE__ = "no"', '__WIKI_LANGUAGE__ = "en"') });
      });
      if (when === "on time") sendList();
      await (address === undefined ? page.goto(first(PORT) + from) : page.reload());
      const side = page.locator("#wikiStartSide");
      await expect(side).toContainText(when === "on time" ? "Rugbrød" : lang ? "9 notes" : "9 merknader");
      if (when === "on time") await expect(page.locator("#wikiList .wiki-quiz-rail-link")).toHaveCount(1);
      if (address !== undefined) await page.goForward();
      if (click !== undefined) await clickRel(page, click);
      await act?.(page);
      if (when === "after a failed try") {
        await still();
        sendList();
        await comeBack(page);
      } else if (when !== "on time") {
        const more = when === "late" ? 0 : 1;
        await expect.poll(() => asked).toBe(1 + more);
        await still(1 + more);
        sendList();
      }
      await expect(page.locator("#wikiList .wiki-quiz-rail-link")).toHaveCount(1);
      if (when === "between the click and the answer") {
        await still(1);
        sendPage();
      }
      const seen = [await still()];
      await comeBack(page);
      await page.waitForTimeout(100);
      seen.push(await still());
      return seen;
    } finally {
      await context.close();
    }
  };
  const sameAsOnTime = async (browser: Browser, whens: When[], c: Case) => {
    // By Forward to an issue's graph the list beside it keeps the first page's mark, as on any wiki; drawn new, it has none.
    const unmarked = (seen: string[][]) => (c.address?.includes("issue=") ? seen.map((lines) => lines.map((l) => l.replace(/(wiki-area-card all) sel(".*) aria-current="page"/, "$1$2"))) : seen);
    const onTime = unmarked(await standsAfter(browser, "on time", c));
    for (const when of whens) expect.soft(unmarked(await standsAfter(browser, when, c)), when).toEqual(onTime);
    return onTime[0]!.join("\n");
  };

  // Opened from the panel. The widths: the bar measures what it has room for.
  for (const [click, width, lang, whens] of [
    ["concepts/Rugbrød.md", 1280, undefined, ["late", "between the click and the answer", "after a failed try"]],
    ["concepts/Rugbrød.md", 1000, "en", ["late"]],
    ["concepts/Rugbrød.md", 700, undefined, ["late"]],
    ["bok/Del 2.md", 1000, undefined, ["late"]],
    ["bok/Plan.md", 1280, "en", ["late", "between the click and the answer"]],
    ["concepts/Bakekurs.html", 1280, undefined, ["late", "between the click and the answer", "after a failed try"]],
    ["concepts/Borte.md", 1280, undefined, ["late", "between the click and the answer", "after a failed try"]],
  ] as [string, number, "en" | undefined, When[]][]) {
    test(`the table: ${click} from the panel, ${width} px${lang ? ", in English" : ""}`, async ({ browser }) => {
      const onTime = await sameAsOnTime(browser, whens, { click, width, lang });
      if (click.endsWith(".html")) expect(onTime.split("wiki-explainer-frame").length).toBe(2);
      if (click.endsWith(".html")) expect(onTime).toContain("Kurset er slutt");
      if (click.includes("Rugbrød")) expect(onTime).toContain("wiki-bc-worked");
      if (click.includes("Rugbrød")) expect(onTime).toMatch(/data-area-issue="SURDEIG">\n?<span>\n?<a /);
      if (click.includes("Borte")) expect(onTime).toContain("wiki-empty-state");
    });
  }

  // By Forward, while the list is on its way.
  for (const [address, holds, lang] of [
    ["", 'id="wikiStartBox"'],
    ["&view=timeline", 'wiki-tab active" data-tab="timeline"'],
    ["&relPath=bok%2FPlan.md", "wikiGraphToggle"],
    ["&relPath=bok%2FPlan.md&display=graph", 'id="wikiGraph"'],
    ["&relPath=concepts%2FBakekurs.html", "wiki-explainer-frame"],
    ["&relPath=concepts%2FBorte.md", "wiki-empty-state"],
    ["&page=Surdeig", "Surdeig"],
    ["&page=Bakekurs", "wiki-explainer-frame"],
    ["&quiz=1", "wikiQuizPage"],
    ["&quiz=1", "wikiQuizPage", "en"],
    ["&quiz=overview", 'data-quiz-ov-state="ok"'],
    ["&area=broed", "wikiAreaPage"],
    ["&area=borte", "wikiAreaPage"],
    ["&effort=ovn", "wikiEffortPage"],
    ["&display=graph&issue=jira%3ABAK-1", "BAK-1"],
    ["&project=plan&jira=BAK-1", "project=plan"],
    ["&project=borte", 'id="wikiStartBox"'],
    ["&relPath=bok%2FPlan.md&project=plan", "project=plan"],
  ] as [string, string, "en"?][]) {
    test(`the table: the address ${address || "of the first page"}${lang ? ", in English" : ""}`, async ({ browser }) => {
      expect(await sameAsOnTime(browser, ["late", "after a failed try"], { address, lang })).toContain(holds);
    });
  }

  for (const narrowed of ["project=plan", "jira=BAK-1"]) {
    test(`the table: a page from a first page that is narrowed by ${narrowed} keeps that in its address`, async ({ browser }) => {
      const [address] = (await sameAsOnTime(browser, ["late"], { from: `&${narrowed}&lens=overview`, click: "bok/Plan.md" })).split("\n");
      expect(address).toContain(narrowed);
    });
  }

  /** A page changed on the day a session last worked on it, so its head leaves «upd» out, once the list says so. */
  const datedPage = (relPath: string, workedDay: string) => (rel: string) =>
    rel === relPath ? { created: "2025-03-01", updated: day(2), workedMs: Date.parse(`${workedDay}T12:00:00`) } : {};
  /** What stands in a page's meta row, in its order. */
  const metaRow = (page: Page) => page.locator(".wiki-meta-row > *").evaluateAll((els) => els.filter((el) => el.textContent).map((el) => `${el.className}: ${(el as HTMLElement).innerText}`));

  for (const [click, before, after] of [
    ["bok/Del 2.md", "ovn", 'id="wikiGraphToggle"'],
    ["bok/Plan.md", "ovn", 'class="wiki-project-hub"'],
    ["concepts/Bakekurs.html", 'class="wiki-badge', 'id="wikiGraphToggle"'],
  ] as const) {
    test(`the table: ${click}, worked on the day it was changed: the dates in its head stand where they do on time`, async ({ browser }) => {
      const onTime = await sameAsOnTime(browser, ["late"], { click, datesOf: datedPage(click, day(2)) });
      const row = onTime.slice(onTime.indexOf('class="wiki-meta-row"'));
      const at = [before, "data-head-dropped", after].map((part) => row.indexOf(part));
      expect(at).toEqual([...at].sort((a, b) => a - b));
      expect(at).not.toContain(-1);
    });
  }

  for (const [who, at] of [["the text stands still for a reader who has scrolled", 200], ["a reader at the very top keeps the title", 0]] as const) {
    test(`a late page list gives the bar one more line on a phone: ${who}`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 600 });
      let send!: () => void;
      await richList(page, new Promise<void>((r) => (send = r)), undefined, {}, datedPage("bok/Del 2.md", day(9)));
      await page.goto(first(PORT));
      await expect(page.locator("#wikiStartSide")).toContainText("9 merknader");
      await openRel(page, "bok/Del 2.md");
      const wrap = page.locator("#articleWrap");
      await wrap.evaluate((n, at) => { n.scrollTop = at; }, at);
      const stands = () => wrap.evaluate((n) => ({ edge: n.getBoundingClientRect().top, text: n.querySelector(".wiki-article > :last-child")!.getBoundingClientRect().top, scrolled: n.scrollTop }));
      const was = await stands();
      send();
      await expect(page.locator("#wikiList .wiki-quiz-rail-link")).toHaveCount(1);
      const now = await stands();
      expect(now.edge - was.edge).toBeGreaterThan(10);
      if (at) expect(Math.abs(now.text - was.text)).toBeLessThanOrEqual(1);
      else expect(now.scrolled).toBe(0);
    });
  }

  for (const [width, moves] of [[1280, "nothing"], [320, "the text"]] as const) {
    test(`a late page list that moves ${moves}, at ${width} px, while the page is on its way to its top: it gets there`, async ({ page }) => {
      await page.setViewportSize({ width, height: 600 });
      let send!: () => void;
      await richList(page, new Promise<void>((r) => (send = r)), undefined, {}, datedPage("bok/Del 2.md", day(9)));
      await page.goto(first(PORT));
      await expect(page.locator("#wikiStartSide")).toContainText("9 merknader");
      await openRel(page, "bok/Del 2.md");
      const wrap = page.locator("#articleWrap");
      await wrap.evaluate((n) => { n.querySelector<HTMLElement>(".wiki-article")!.style.paddingBottom = "6000px"; n.scrollTop = 4000; });
      const [top, edge] = [() => wrap.evaluate((n) => n.scrollTop), () => wrap.evaluate((n) => n.getBoundingClientRect().top)];
      const was = await edge();
      await page.locator("#wikiBreadcrumb .wiki-bc-cur").click();
      await expect.poll(top).toBeLessThan(4000);
      send();
      await expect(page.locator("#wikiList .wiki-quiz-rail-link")).toHaveCount(1);
      if (moves === "nothing") expect(await edge()).toBe(was);
      else expect(await edge()).toBeGreaterThan(was + 10);
      await expect.poll(top).toBe(0);
    });
  }

  test("the page list after a late one is the first to know the sessions: the dates change in their place", async ({ page }) => {
    const over: Record<string, unknown> = { workedCoverage: { matched: 0, total: 5, returned: 0, asOfMs: Date.now() } };
    let send!: () => void;
    await richList(page, new Promise<void>((r) => (send = r)), undefined, over, datedPage("bok/Plan.md", day(2)));
    await page.goto(first(PORT));
    await expect(page.locator("#wikiStartSide")).toContainText("9 merknader");
    await openRel(page, "bok/Plan.md");
    send();
    await expect(page.locator(".wiki-project-hub")).toHaveCount(1);
    const before = await metaRow(page);
    expect(before.slice(1).map((part) => part.replace(/^([\w-]+).*?: /, "$1: "))).toEqual([`wiki-dates: 2025-03-01 · oppdatert ${day(2)}`, "wiki-project-hub: 3 sider om plan", "wiki-graph-toggle: ◇ Graf"]);
    // It waits until the reader goes on; the page they leave stands while the next one is on its way.
    delete over.workedCoverage;
    const second = page.waitForResponse((r) => r.url().includes("/api/wiki/pages?"));
    await comeBack(page);
    await (await second).finished();
    await page.route("**/api/wiki/page?*relPath=bok%2FDel%201.md*", () => new Promise<void>(() => {}));
    await page.locator("#wikiList [data-relpath='bok/Del 1.md']").first().click();
    await expect(page.locator(".wiki-dates [data-head-dropped]")).toHaveCount(1);
    expect(await metaRow(page)).toEqual(before.map((part) => part.replace(` · oppdatert ${day(2)}`, "")));
  });

  test("the table: a page that is gone, opened from a page, leaves that page's bar as the list has it", async ({ browser }) => {
    const act = async (page: Page) => {
      await expect(page.locator("#wikiSimilar")).toHaveCount(1);
      await page.locator("#articleWrap .wiki-article a[data-relpath]").first().evaluate((a) => (a.setAttribute("data-relpath", "bok/Borte.md"), (a as HTMLElement).click()));
      await expect(page.locator("#articleWrap .wiki-empty-state")).toBeVisible();
    };
    expect(await sameAsOnTime(browser, ["late"], { click: "bok/Del 1.md", act })).toContain("Koblingene kan ikke vises");
  });

  for (const [what, cut] of [["is gone", false], ["cannot be fetched", true]] as const) {
    test(`a page that ${what}, opened from a page: the dates get the room that the lens switch leaves in the bar`, async ({ page }) => {
      await richList(page, Promise.resolve());
      await page.setViewportSize({ width: 1800, height: 900 });
      await page.goto(`${first(PORT)}&relPath=bok%2FDel%201.md`);
      const bar = page.locator("#wikiBreadcrumb");
      await expect(bar.locator(".wiki-lens-switch")).toBeVisible();
      await expect(bar).toHaveAttribute("data-dates", /^(all|one)$/);
      // The widest pane with no room for every date beside the switch, whatever the font.
      await bar.evaluate(async (el) => {
        const pane = el.parentElement!;
        for (let width = pane.clientWidth; el.dataset.dates === "all" && width > 200; width -= 10) {
          pane.style.maxWidth = `${width}px`;
          await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
        }
      });
      await expect(bar).toHaveAttribute("data-dates", "one");
      if (cut) await page.route("**/api/wiki/page?*", (route) => route.abort());
      await page.locator("#articleWrap .wiki-article a[data-relpath]").first().evaluate((a) => (a.setAttribute("data-relpath", "bok/Borte.md"), (a as HTMLElement).click()));
      await expect(page.locator("#articleWrap .wiki-empty-state")).toBeVisible();
      await expect(bar.locator(".wiki-lens-switch")).toHaveCount(0);
      await expect(bar).toHaveAttribute("data-dates", "all");
    });
  }

  test("a wiki with no panel is as it was before there was one: what stands before the list, and what the list then does", async ({ page }) => {
    await page.route((url) => url.pathname === "/wiki", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, body: (await res.text()).replace(/(__WIKI_(?:START|LANGUAGE|START_SIDE)__ = ).*;/g, "$1null;") });
    });
    // The steps after the first page: a page, and the quiz.
    await page.goto(first(PORT));
    await expect(page.locator("#wikiList .wiki-quiz-rail-link")).toHaveCount(1);
    await expect(page.locator("#wikiStartSide")).toHaveCount(0);
    await page.evaluate((to) => {
      for (const more of ["&relPath=bok%2FDel%202.md", "&quiz=1"]) history.pushState({}, "", to + more);
      history.go(-2);
    }, first(PORT));
    await expect.poll(() => page.url()).toBe(first(PORT));
    let send!: () => void;
    await richList(page, new Promise<void>((r) => (send = r)));
    await page.reload();
    await page.goForward();
    await expect(page.locator("#wikiSimilar")).toHaveCount(1);
    await page.locator("#articleWrap details.fold > summary").focus();
    await page.goForward();
    // In English until the list says the wiki's language, and then drawn again in it.
    await expect(page.locator("#wikiQuizPage")).toContainText("Check the key");
    send();
    await expect(page.locator("#wikiQuizPage [data-quiz-mode]")).toHaveText(["Kontroller fasiten", /^Øv/, "Oversikt"]);
    await page.locator('[data-quiz-mode="oversikt"]').click();
    await expect(page.locator('[data-quiz-ov-state="ok"]')).toBeVisible();
    expect(new URL(page.url()).searchParams.get("quiz")).toBe("1");
    // The full page the quiz turned on stands on the first page too.
    await page.goBack();
    await expect(page.locator(".wiki-series-strip")).toHaveCount(1);
    await page.goBack();
    await expect(page.locator("#articleWrap .wiki-start")).toHaveCount(1);
    await expect(focusMode(page)).toHaveCount(1);
  });

  test("a wiki with no panel: the first page is drawn before the list, and the list waits until the reader leaves the page they opened", async ({ page }) => {
    await page.route((url) => url.pathname === "/wiki", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, body: (await res.text()).replace(/(__WIKI_(?:START|LANGUAGE|START_SIDE)__ = ).*;/g, "$1null;") });
    });
    await page.goto(first(PORT));
    await expect(page.locator("#wikiList .wiki-quiz-rail-link")).toHaveCount(1);
    await page.evaluate((to) => (history.pushState({}, "", to), history.back()), `${first(PORT)}&relPath=bok%2FDel%202.md`);
    await expect.poll(() => page.url()).toBe(first(PORT));
    let send!: () => void;
    await page.route("**/api/wiki/pages?*", async (route) => (await new Promise<void>((r) => (send = r)), route.continue()));
    await page.reload();
    const opened = async () => {
      await page.goForward();
      await expect(page.locator("#wikiSimilar")).toHaveCount(1);
    };
    await opened();
    const count = page.locator("#wikiCount");
    await expect(count).toHaveText("0 / 0");
    await page.goBack();
    await expect(page.locator("#articleWrap .wiki-start")).toHaveCount(1);
    await opened();
    const now = () => page.evaluate(() => ["#wikiBreadcrumb", ".wiki-article-head", "#wikiCount"].map((el) => document.querySelector(el)!.outerHTML));
    const before = await now();
    const answered = page.waitForResponse(/api\/wiki\/pages/);
    send();
    await answered;
    await page.waitForTimeout(300);
    expect(await now()).toEqual(before);
    await page.goBack();
    await expect(page.locator("#wikiList .wiki-quiz-rail-link")).toHaveCount(1);
    await expect(count).not.toHaveText("0 / 0");
  });

  for (const [width, box, leaving] of [[1280, "#connBody", false], [390, "#articleWrap", false], [390, "#articleWrap", true]] as const) {
    test(`the table: the reader has scrolled down in the panel, ${width} px${leaving ? ", and a page is on its way" : ""}: what they read and the focus stay when the list comes`, async ({ page }) => {
      await page.setViewportSize({ width, height: 420 });
      let send!: () => void;
      await richList(page, new Promise<void>((r) => (send = r)));
      await page.goto(first(PORT));
      const topic = page.locator('#wikiStartSide [data-side="notes"] details').first();
      await topic.locator("summary").click();
      await topic.locator("summary").focus();
      if (leaving) {
        await page.route("**/api/wiki/page?*", () => {});
        await clickRel(page, "bok/Plan.md");
      }
      await page.locator(box).evaluate((el) => (el.scrollTop = 90));
      const now = () => topic.evaluate((el, sel) => ({ at: Math.round(el.getBoundingClientRect().top), open: (el as HTMLDetailsElement).open, focus: el.contains(document.activeElement), scrolled: document.querySelector(sel)!.scrollTop > 0 }), box);
      const before = await now();
      expect(before).toMatchObject({ open: true, focus: true, scrolled: true });
      send();
      await drawnInFull(page);
      // The page that is held back keeps the network busy.
      if (leaving) await page.waitForTimeout(300);
      else await page.waitForLoadState("networkidle");
      const { at, ...rest } = await now();
      expect(rest).toMatchObject({ open: true, focus: true, scrolled: true });
      // The first page's own style is a few pixels off the loading line's.
      expect(Math.abs(at - before.at)).toBeLessThan(10);
    });
  }

  test("the table: scrolled a little at 390 px, with the panel low in the window: the areas that come late move nothing", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 500 });
    let send!: () => void;
    const held = new Promise<void>((r) => (send = r));
    await page.route("**/api/wiki/areas*", async (route) => (await held, route.continue()));
    await page.goto(first(PORT));
    const wrap = page.locator("#articleWrap");
    await expect(page.locator("#articleWrap #wikiStartSide")).toContainText("Ny side");
    await wrap.evaluate((el) => (el.scrollTop = 12));
    const low = () => page.evaluate(() => document.getElementById("wikiStartSide")!.getBoundingClientRect().top);
    expect(await low()).toBeGreaterThan(300);
    const before = await low();
    send();
    await expect.poll(low).toBeGreaterThan(before);
    expect(await wrap.evaluate((el) => el.scrollTop)).toBe(12);
  });

  test("the table: links that could not be fetched are not put back by the list from the visit before", async ({ page }) => {
    let send!: () => void;
    await richList(page, new Promise<void>((r) => (send = r)));
    await page.goto(first(PORT));
    await openRel(page, "concepts/Bakekurs.html");
    await expect(page.locator("#wikiSimilar")).toHaveCount(1);
    await page.goBack();
    await expect(panel(page)).toBeVisible();
    // The first answer says it is an explainer; the second, for its links, fails.
    let n = 0;
    await page.route("**/api/wiki/page?*", (route) => (++n === 2 ? route.abort() : route.fallback()));
    await clickRel(page, "concepts/Bakekurs.html");
    const pane = page.locator("#connBody");
    await expect(pane).toHaveText("Koblingene kan ikke vises.");
    send();
    await expect(page.locator("#wikiList .wiki-quiz-rail-link")).toHaveCount(1);
    await expect(pane).toHaveText("Koblingene kan ikke vises.");
  });

  test("the table: while a page from the panel is still on its way, the first page stands in full once the list has come", async ({ page }) => {
    let send!: () => void;
    await richList(page, new Promise<void>((r) => (send = r)));
    await page.route("**/api/wiki/page?*", () => {});
    await page.goto(first(PORT));
    await expect(page.locator("#wikiStartSide")).toContainText("9 merknader");
    await clickRel(page, "bok/Plan.md");
    send();
    await drawnInFull(page);
  });

  for (const how of ["comes late", "fails, and comes at a later try"]) {
    test(`the page list ${how} under an open page: the place, the fold, the marked text and the focus stand, and the page gets its series once`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 420 });
      let send!: () => void;
      const held = new Promise<void>((r) => (send = r));
      await richList(page, held);
      if (how !== "comes late") await page.route("**/api/wiki/pages?*", (route) => route.fulfill({ status: 500, json: { error: "no" } }), { times: 1 });
      await page.goto(first(PORT));
      await expect(page.locator("#wikiStartSide")).toContainText("9 merknader");
      await openRel(page, "bok/Del 2.md");
      await expect(page.locator(".wiki-article-head .wiki-series-strip")).toHaveCount(0);
      const hop = page.locator("#connBody .wiki-related button[data-rel-hop]").first();
      await hop.click();
      await page.locator("#articleWrap details.fold > summary").click();
      await page.evaluate(() => {
        const wrap = document.getElementById("articleWrap")!;
        wrap.querySelector<HTMLElement>(".wiki-article")!.dataset.mark = "drawn before the list";
        getSelection()!.selectAllChildren(wrap.querySelectorAll(".wiki-article li")[11]!);
      });
      await hop.focus();
      await page.locator("#articleWrap").evaluate((el) => el.scrollTo(0, 300));
      await page.locator("#connBody").evaluate((el) => (el.scrollTop = 40));
      const now = () =>
        page.evaluate(() => {
          const wrap = document.getElementById("articleWrap")!;
          const text = [...wrap.querySelectorAll(".wiki-article li")][11]!;
          return {
            // Where the text being read is in the window: a card that comes above it must not push it.
            at: Math.round(text.getBoundingClientRect().top),
            fold: wrap.querySelector<HTMLDetailsElement>("details.fold")!.open,
            marked: String(getSelection()),
            same: wrap.querySelector<HTMLElement>(".wiki-article")!.dataset.mark,
            focus: [document.activeElement!.getAttribute("data-rel-hop"), document.activeElement!.getAttribute("aria-expanded")],
            pane: document.getElementById("connBody")!.scrollTop,
          };
        });
      const before = await now();
      expect([before.fold, before.marked]).toEqual([true, "Punkt 12 om ovnen."]);
      expect(before.focus).toEqual(["bok/Del 1.md", "true"]);
      send();
      if (how !== "comes late") await comeBack(page);
      const strip = page.locator(".wiki-article-head .wiki-series-strip");
      await expect(strip).toContainText("Ovnene");
      expect(await now()).toEqual(before);
      // Read again, the list adds nothing twice.
      await comeBack(page);
      await page.waitForLoadState("networkidle");
      for (const once of [strip, page.locator("#wikiGraphToggle"), page.locator("#wikiFellesBtn"), page.locator(".wiki-bc-date")]) await expect(once).toHaveCount(1);
    });
  }

  test("an explainer opened before the page list comes is drawn once: the frame is not loaded again", async ({ page }) => {
    let send!: () => void;
    await richList(page, new Promise<void>((r) => (send = r)));
    const frames: string[] = [];
    page.on("request", (r) => void (r.url().includes("/api/wiki/html?") && frames.push(r.url())));
    await page.goto(first(PORT));
    await expect(page.locator("#wikiStartSide")).toContainText("9 merknader");
    await openRel(page, "concepts/Bakekurs.html");
    send();
    await expect(page.locator("#wikiGraphToggle")).toHaveCount(1);
    await page.waitForLoadState("networkidle");
    expect(frames).toHaveLength(1);
    await page.goBack();
    await drawnInFull(page);
  });

  test("the page list fails while a page is on its way: no error in between, and the page comes", async ({ page }) => {
    const hold = async (url: string, answer: (route: Route) => Promise<void>) => {
      let go!: () => void;
      const held = new Promise<void>((r) => (go = r));
      await page.route(url, async (route) => (await held, answer(route)));
      return go;
    };
    const failList = await hold("**/api/wiki/pages?*", (route) => route.fulfill({ status: 500, json: { error: "no" } }));
    const sendPage = await hold("**/api/wiki/page?*", (route) => route.continue());
    await page.goto(first(PORT));
    const asked = page.waitForRequest(/api\/wiki\/page\?/);
    await panel(page).getByRole("link", { name: "Rugbrød" }).click();
    await asked;
    const answered = page.waitForResponse(/api\/wiki\/pages/);
    failList();
    await answered;
    await page.waitForTimeout(200);
    await expect(page.locator("#articleWrap .wiki-empty-state")).toHaveText("Henter wikien …");
    sendPage();
    await expect(page.locator("#articleWrap h1")).toHaveText("Rugbrød");
  });

  test("the overview opened from the panel before the page list fails stays open", async ({ page }) => {
    let fail!: () => void;
    const held = new Promise<void>((r) => (fail = r));
    await page.route("**/api/wiki/pages?*", async (route) => (await held, route.fulfill({ status: 500, json: { error: "no" } })));
    await page.goto(first(PORT));
    await panel(page).getByRole("link", { name: "Åpne oversikten" }).click();
    const overview = page.locator('[data-quiz-ov-state="ok"]');
    await expect(overview).toBeVisible();
    const answered = page.waitForResponse(/api\/wiki\/pages/);
    fail();
    await answered;
    await page.waitForTimeout(200);
    await expect(overview).toBeVisible();
  });

  /** What the first page shows, as a reader sees it: the middle and the list beside it. */
  const firstPageNow = (page: Page) => page.evaluate(() => ["articleWrap", "wikiList", "wikiCount"].map((id) => document.getElementById(id)!.innerText.trim()));
  const openFromPanel = {
    "a page": async (page: Page) => {
      await page.locator("#wikiStartSide").getByRole("link", { name: "Rugbrød" }).click();
      await expect(page.locator("#articleWrap h1")).toHaveText("Rugbrød");
    },
    "the quiz": async (page: Page) => {
      await page.locator("#wikiStartSide").getByRole("link", { name: "Åpne oversikten" }).click();
      await expect(page.locator('[data-quiz-ov-state="ok"]')).toBeVisible();
    },
  };
  /** {@link drawnInFull}, while the panel is held back. */
  const drawnUnseen = async (page: Page) => {
    await expect(page.locator("#wikiAreasOverview")).toBeVisible();
    await expect(page.locator("#wikiStartSide")).toContainText("Ny side: Rugbrød");
  };
  const drawnInFull = async (page: Page) => {
    await expect(page.locator("#wikiAreasOverview")).toBeVisible();
    await expect(page.locator("#wikiStartBox")).toBeVisible();
    await expect(page.locator("#articleWrap .wiki-empty-state")).toHaveCount(0);
    await expect(page.locator("#wikiStartSide")).toContainText("Ny side: Rugbrød");
  };
  /** The reader comes back to the window a minute later: the list is asked for again. */
  const comeBack = (page: Page) =>
    page.evaluate(() => {
      const later = Date.now() + 60_000;
      Date.now = () => later;
      window.dispatchEvent(new Event("focus"));
    });

  for (const [what, open] of Object.entries(openFromPanel)) {
    for (const width of [1280, 390]) {
      test(`Back from ${what} while the page list is on its way, ${width} px: the first page as it stood, and in full when the list comes`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        let send!: () => void;
        const held = new Promise<void>((r) => (send = r));
        await page.route("**/api/wiki/pages?*", async (route) => (await held, route.continue()));
        await page.goto(first(PORT));
        await expect(page.locator("#wikiStartSide")).toContainText("2 svar venter");
        await expect(page.locator("#wikiStartSide")).toBeVisible();
        const before = await firstPageNow(page);
        expect(before[0]).toContain("Henter wikien …");
        await open(page);
        await page.goBack();
        await expect(page.locator("#wikiStartSide")).toContainText("2 svar venter");
        await expect(page.locator("#wikiStartSide")).toBeVisible();
        expect(await firstPageNow(page)).toEqual(before);
        await expect(focusMode(page)).toHaveCount(0);
        send();
        await drawnInFull(page);
      });

      test(`Back from ${what} after the page list failed, ${width} px: the same error, and in full when a later try works`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        let works = false;
        await page.route("**/api/wiki/pages?*", (route) => (works ? route.continue() : route.fulfill({ status: 500, json: { error: "no" } })));
        await page.goto(first(PORT));
        await expect(page.locator("#wikiStartSide")).toContainText("2 svar venter");
        await expect(page.locator("#wikiStartSide")).toContainText("kunne ikke hentes nå");
        await expect(page.locator("#wikiStartSide")).toBeVisible();
        const before = await firstPageNow(page);
        expect(before[0]).toContain("Kunne ikke hente wikien");
        await open(page);
        await page.goBack();
        await expect(page.locator("#wikiStartSide")).toContainText("2 svar venter");
        await expect(page.locator("#wikiStartSide")).toBeVisible();
        expect(await firstPageNow(page)).toEqual(before);
        works = true;
        await comeBack(page);
        await drawnInFull(page);
      });
    }
  }

  test("the page list fails under an open page: Back is the first page with the error", async ({ page }) => {
    let fail!: () => void;
    const held = new Promise<void>((r) => (fail = r));
    await page.route("**/api/wiki/pages?*", async (route) => (await held, route.fulfill({ status: 500, json: { error: "no" } })));
    await page.goto(first(PORT));
    await openFromPanel["a page"](page);
    const answered = page.waitForResponse(/api\/wiki\/pages/);
    fail();
    await answered;
    await page.waitForTimeout(200);
    await page.goBack();
    await expect(page.locator("#articleWrap .wiki-empty-state")).toContainText("Kunne ikke hente wikien");
    await expect(page.locator("#articleWrap .wiki-start")).toHaveCount(0);
  });

  for (const tab of ["Kontroller fasiten", "Oversikt"]) {
    test(`the page list comes, and is read again, under the open quiz (${tab}): the place, the focus and what is typed stand`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 420 });
      let send!: () => void;
      const held = new Promise<void>((r) => (send = r));
      let extra = "";
      await page.route("**/api/wiki/pages?*", async (route) => {
        await held;
        const res = await route.fetch();
        const body = (await res.json()) as { pages: { title: string }[] };
        if (extra) body.pages[0]!.title = extra;
        await route.fulfill({ response: res, json: body });
      });
      await page.goto(first(PORT));
      await openFromPanel["the quiz"](page);
      const quiz = page.locator("#wikiQuizPage");
      if (tab !== "Oversikt") {
        await quiz.locator('[data-quiz-mode="kontroll"]').click();
        // An ordinary question: its pick stays in the browser, and nothing is saved.
        await quiz.locator('[data-quiz-step="1"]').click();
        await expect(quiz.locator("[data-quiz-verdict]")).toHaveCount(0);
        await quiz.locator("[data-quiz-pick]").first().click();
        await expect(quiz.locator("[data-quiz-verdict]").first()).toBeVisible();
        await quiz.locator("[data-quiz-comment]").fill("Hva med ferger?");
        await quiz.locator("[data-quiz-comment]").evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(4, 7));
        // Its source is on a page nobody can say is in the wiki yet.
        await expect(quiz.locator(".wiki-quiz-src a[data-relpath]")).toHaveCount(0);
      } else await quiz.locator("[data-quiz-ov-toggle]").last().focus();
      await page.locator("#articleWrap").evaluate((el) => el.scrollTo(0, 150));
      const now = () =>
        page.evaluate(() => {
          const wrap = document.getElementById("articleWrap")!;
          const at = document.activeElement as HTMLElement;
          const box = wrap.querySelector<HTMLTextAreaElement>("[data-quiz-comment]");
          return { top: wrap.scrollTop, focus: at.outerHTML.slice(0, 120), comment: box && [box.value, box.selectionStart, box.selectionEnd], text: wrap.innerText, same: (wrap.firstElementChild as HTMLElement).dataset.mark };
        });
      await page.locator("#articleWrap > *").first().evaluate((el) => (el.dataset.mark = "drawn before the list"));
      const before = await now();
      expect(before.top).toBe(150);
      expect(before.comment).toEqual(tab === "Oversikt" ? null : ["Hva med ferger?", 4, 7]);
      expect(before.focus).toContain(tab === "Oversikt" ? "data-quiz-ov-toggle" : "data-quiz-comment");
      send();
      await expect(page.locator("#wikiList .wiki-quiz-rail-link")).toHaveCount(1);
      expect(await now()).toEqual(before);
      if (tab !== "Oversikt") await expect(quiz.locator(".wiki-quiz-src a[data-relpath]")).toHaveCount(1);
      extra = "Nytt navn";
      await comeBack(page);
      await expect(page.locator("#wikiList")).toContainText("Nytt navn");
      expect(await now()).toEqual(before);
      // Another question, tab or address is still read from its top.
      const top = () => page.locator("#articleWrap").evaluate((el) => el.scrollTop);
      if (tab !== "Oversikt") {
        await quiz.locator('[data-quiz-step="1"]').click();
        expect(await top()).toBe(0);
      }
      await page.locator("#articleWrap").evaluate((el) => el.scrollTo(0, 150));
      await page.evaluate(() => (document.querySelector("#wikiList .wiki-quiz-rail-link") as HTMLElement).click());
      expect(await top()).toBe(0);
    });
  }

  for (const how of ["late", "failing"]) {
    test(`the quiz is in the wiki's language with a ${how} page list`, async ({ page }) => {
      await page.route("**/api/wiki/pages?*", (route) => (how === "late" ? new Promise<void>(() => {}) : route.fulfill({ status: 500, json: { error: "no" } })));
      await page.goto(first(PORT));
      await openFromPanel["the quiz"](page);
      await expect(page.locator("#wikiQuizPage [data-quiz-mode]")).toHaveText(["Kontroller fasiten", /^Øv/, "Oversikt"]);
      await page.locator('[data-quiz-mode="kontroll"]').click();
      await expect(page.locator("#wikiQuizPage")).toContainText("Hviler på");
    });
  }

  test("the window gets narrow and wide again: the panel moves under the areas and back", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(first(PORT));
    await expect(panel(page)).toBeVisible();
    await page.setViewportSize({ width: 1000, height: 900 });
    await expect(page.locator("#wikiAreasOverview + #wikiStartSide")).toBeVisible();
    await page.locator("#wikiStartSide").getByRole("link", { name: "Surdeig" }).first().click();
    await expect(page.locator("#articleWrap h1")).toHaveText("Surdeig");
    await expect(page.locator("#wikiStartSide")).toHaveCount(0);
    await page.goBack();
    await expect(page.locator("#wikiAreasOverview + #wikiStartSide")).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(panel(page)).toBeVisible();
  });

  /** The notes on this many pages, as the route gives them. */
  const manyNotes = (n: number) => ({ notes: n, pages: Array.from({ length: n }, (_, i) => ({ relPath: `concepts/Kake ${i}.md`, title: `Kake ${i}`, topics: [`Glasur ${i}`] })) });
  /** Letters as wide as on GitHub's machines, and wider. */
  const spaced = (page: Page, em: number) => page.addStyleTag({ content: `* { letter-spacing: ${em}em !important; }` });

  for (const width of [390, 900, 1100, 1101, 1280, 1440]) {
    test(`the rest of the notes shown and folded again, ${width} px: the button stays where it was pressed, with the focus, and Tab goes to the first new page`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.route("**/api/wiki/open-notes?*", (route) => route.fulfill({ json: manyNotes(29) }));
      await page.goto(first(PORT));
      await drawnInFull(page);
      const pane = page.locator(width <= SIDE_PANE_HIDDEN_MAX ? "#articleWrap" : "#connBody");
      const button = page.locator("#wikiStartSide [data-note-rest]");
      /** Where the button is, what is above it on the screen, and the focus. */
      const now = () =>
        button.evaluate((el) => {
          const wrap = el.closest("#connBody, #articleWrap")!;
          const [at, box] = [el.getBoundingClientRect(), wrap.getBoundingClientRect()];
          const above = [...document.querySelectorAll("#wikiStartSide a, #wikiStartSide summary")].map((a) => Math.round(a.getBoundingClientRect().top)).filter((top) => top < at.top && top > box.top);
          return { top: Math.round(at.top), above, inside: at.top >= box.top && at.bottom <= box.bottom, focus: document.activeElement === el, open: el.getAttribute("aria-expanded") };
        });
      /** Something that a reader could scroll away from is what the button is measured against. */
      const settled = async () => (await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))), now());
      for (const [em, by] of [[0, "mouse"], [0, "keyboard"], [0.05, "mouse"], [0.05, "keyboard"]] as const) {
        if (em) await spaced(page, em);
        const press = async () => {
          if (by === "mouse") return button.click();
          await button.focus();
          await page.keyboard.press("Enter");
        };
        await button.scrollIntoViewIfNeeded();
        const before = await settled();
        expect(before).toMatchObject({ inside: true, open: "false" });
        await press();
        await expect(button).toHaveText("Vis færre");
        await expect(page.locator("#wikiStartSide .wiki-side-pages > li")).toHaveCount(29);
        expect(await settled()).toEqual({ ...before, focus: true, open: "true" });
        if (by === "keyboard") {
          await page.keyboard.press("Tab");
          await expect(page.locator("#wikiStartSide").getByRole("link", { name: "Kake 5", exact: true })).toBeFocused();
          await page.keyboard.press("Shift+Tab");
        }
        // Further down in the list, the button near the top of the pane.
        await button.evaluate((el) => {
          const wrap = el.closest("#connBody, #articleWrap")!;
          wrap.scrollTop += el.getBoundingClientRect().top - wrap.getBoundingClientRect().top - 40;
        });
        const far = await settled();
        expect(far.inside).toBe(true);
        await press();
        await expect(button).toHaveText("Vis 24 sider til");
        const folded = await settled();
        expect(folded).toMatchObject({ inside: true, focus: true, open: "false" });
        // Where it stood, or lower when the page now ends before that.
        const atEnd = await pane.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1);
        if (atEnd) expect(folded.top).toBeGreaterThanOrEqual(far.top);
        else expect(folded.top).toBe(far.top);
      }
    });
  }

  test("Enter on the button when it is scrolled out of sight: folded, it is on the screen", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.route("**/api/wiki/open-notes?*", (route) => route.fulfill({ json: manyNotes(29) }));
    await page.goto(first(PORT));
    await drawnInFull(page);
    const button = page.locator("#wikiStartSide [data-note-rest]");
    await button.click();
    await page.locator("#wikiStartSide .wiki-side-pages > li").nth(20).evaluate((el) => el.scrollIntoView({ block: "start" }));
    await expect(button).not.toBeInViewport();
    await page.keyboard.press("Enter");
    await expect(button).toHaveText("Vis 24 sider til");
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect(button).toBeFocused();
  });

  const ANSWERS = { open: "**/api/wiki/open-notes?*", quiz: "**/api/wiki/quiz/overview?*" };
  /** Holds an answer back until the test sends it, as it is or as an error. */
  const holdBack = async (page: Page, url: string) => {
    let send!: (how: "comes" | "fails") => void;
    const held = new Promise<"comes" | "fails">((r) => (send = r));
    await page.route(url, async (route) => ((await held) === "comes" ? route.continue() : route.fulfill({ status: 500, json: { error: "no" } })));
    return send;
  };
  /** Where everything a reader can press stands, once it can be seen, and the page under the panel. */
  const pressable = (page: Page) =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('#wikiStartSide [data-side="news"] a, #wikiStartSide [data-side="quiz"] a, .wiki-start .wiki-tab, #startBody a')]
        .filter((el) => el.checkVisibility({ visibilityProperty: true }))
        .map((el) => `${el.textContent} ${Math.round(el.getBoundingClientRect().top)}`),
    );

  for (const width of [1280, 390]) {
    for (const how of ["comes", "fails"] as const) {
      for (const em of [0, 0.05, 0.15]) {
        test(`late answers, ${width} px, ${em} em wider letters: when each ${how}, nothing a reader can press moves`, async ({ page }) => {
          await page.setViewportSize({ width, height: 900 });
          await page.addInitScript((e) => document.addEventListener("DOMContentLoaded", () => document.head.insertAdjacentHTML("beforeend", `<style>* { letter-spacing: ${e}em !important; }</style>`)), em);
          const notes = await holdBack(page, ANSWERS.open);
          const quiz = await holdBack(page, ANSWERS.quiz);
          await page.goto(first(PORT));
          await drawnInFull(page);
          const side = page.locator("#wikiStartSide");
          await expect(side).toBeVisible();
          await expect(side).toContainText("Henter merknadene …");
          await expect(side).toContainText("Henter tallene …");
          await page.waitForTimeout(100);
          const before = await pressable(page);
          expect(before.join()).toContain("Rugbrød");
          expect(before.join()).toContain("Åpne oversikten");
          notes(how);
          const told = side.locator('[data-side="notes"]');
          await expect(told).toContainText(how === "comes" ? "9 merknader på 8 sider." : "Merknadene kunne ikke hentes nå.");
          expect(await pressable(page)).toEqual(before);
          quiz(how);
          await expect(side).toContainText(how === "comes" ? "2 svar venter på at fag bekrefter dem. 1 spørsmål" : "Tallene kunne ikke hentes nå.");
          expect(await pressable(page)).toEqual(before);
          if (process.env.E2E_SHOTS && !em) await page.screenshot({ path: path.join(process.env.E2E_SHOTS, `late-${how}-${width}.png`) });
          if (how === "fails") return;
          // The reader unfolds them, and they are as on any visit.
          await told.locator("summary").first().click();
          await expect(told.locator(".wiki-side-pages > li")).toHaveCount(5);
          await expect(told.getByRole("button", { name: "Vis 3 sider til" })).toBeVisible();
        });
      }
    }

    test(`answers in time, ${width} px: from the moment something can be pressed, it stands`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const notes = await holdBack(page, ANSWERS.open);
      const quiz = await holdBack(page, ANSWERS.quiz);
      await page.goto(first(PORT));
      await drawnUnseen(page);
      expect((await pressable(page)).join()).not.toMatch(width === 390 ? /./ : /Rugbrød \d|oversikten/);
      quiz("comes");
      await page.waitForTimeout(100);
      await expect(page.locator("#wikiStartSide")).toBeHidden();
      notes("comes");
      await expect(page.locator("#wikiStartSide")).toBeVisible();
      await expect(page.locator('#wikiStartSide [data-side="notes"] > .wiki-side-pages > li')).toHaveCount(5);
      const before = await pressable(page);
      expect(before.join()).toContain("Rugbrød");
      await page.waitForTimeout(200);
      expect(await pressable(page)).toEqual(before);
    });

    test(`late answers on a later visit, ${width} px: what stood there stands, and the new ones are there next time`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const side = page.locator("#wikiStartSide");
      const visitAgain = async () => {
        await side.locator('[data-side="news"]').getByRole("link", { name: "Surdeig" }).click();
        await expect(page.locator("#articleWrap h1")).toHaveText("Surdeig");
        await page.goBack();
        await drawnInFull(page);
        await expect(side).toBeVisible();
      };
      await page.goto(first(PORT));
      await expect(side).toContainText("9 merknader på 8 sider.");
      await drawnInFull(page);
      let send!: () => void;
      const held = new Promise<void>((r) => (send = r));
      await page.route(ANSWERS.open, async (route) => (await held, route.fulfill({ json: manyNotes(2) })));
      await visitAgain();
      const before = await pressable(page);
      const answered = page.waitForResponse(/open-notes/);
      send();
      await answered;
      await page.waitForTimeout(100);
      expect(await pressable(page)).toEqual(before);
      await expect(side).toContainText("9 merknader på 8 sider.");
      await visitAgain();
      await expect(side).toContainText("2 merknader på 2 sider.");
    });
  }

  for (const by of ["keyboard", "mouse"] as const) {
    test(`late answers under the reader's hand, ${by}: the link to the overview still opens it`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      const notes = await holdBack(page, ANSWERS.open);
      const quiz = await holdBack(page, ANSWERS.quiz);
      await page.goto(first(PORT));
      await drawnInFull(page);
      const side = page.locator("#wikiStartSide");
      await expect(side).toContainText("Henter tallene …");
      const link = side.getByRole("link", { name: "Åpne oversikten" });
      if (by === "keyboard") await link.focus();
      else {
        await link.hover();
        await page.mouse.down();
      }
      notes("comes");
      quiz("comes");
      await expect(side).toContainText("9 merknader på 8 sider.");
      await expect(side).toContainText("2 svar venter på at fag bekrefter dem.");
      if (by === "keyboard") {
        expect(await link.evaluate((el) => document.activeElement === el)).toBe(true);
        await page.keyboard.press("Enter");
      } else await page.mouse.up();
      await expect(page.locator('[data-quiz-ov-state="ok"]')).toBeVisible({ timeout: 10_000 });
    });
  }

  /** What the panel's links say the page list is narrowed to: one line when they all say the same. */
  const narrowedTo = (page: Page) =>
    page.locator("#wikiStartSide a").evaluateAll((links) =>
      [...new Set(links.map((a) => {
        const p = new URL((a as HTMLAnchorElement).href).searchParams;
        return `${p.get("project") ?? "-"} ${p.get("jira") ?? "-"}`;
      }))].join("\n"),
    );
  /** A chip of the page list, also while its row is folded. */
  const chip = (page: Page, which: string) => page.locator(`:is(#projectChips, #jiraChips) ${which}`).evaluate((el) => (el as HTMLElement).click());

  for (const width of [1280, 390]) {
    test(`a project or an issue picked and cleared while the first page stands, ${width} px: every link of the panel follows, and nothing moves`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await richList(page, Promise.resolve());
      await page.goto(first(PORT));
      await drawnInFull(page);
      const side = page.locator("#wikiStartSide");
      await expect(side).toContainText("2 svar venter");
      await side.locator('[data-side="notes"] summary').first().click();
      const stands = () => side.locator("a, summary, p, li").evaluateAll((els) => els.map((el) => `${el.textContent} ${el.getBoundingClientRect().top - document.getElementById("wikiStartSide")!.getBoundingClientRect().top}`));
      const before = await stands();
      expect(await narrowedTo(page)).toBe("- -");
      for (const [which, now] of [['[data-project="plan"]', "plan -"], ['[data-jira="BAK-1"]', "plan BAK-1"], ['[data-project=""]', "- BAK-1"], ['[data-jira="BAK-1"]', "- -"]] as const) {
        await chip(page, which);
        expect({ which, now: await narrowedTo(page) }).toEqual({ which, now });
        expect(await stands()).toEqual(before);
      }
    });
  }

  test("Back and Forward between two filters: the panel's links follow, and the one in use keeps the focus", async ({ page }) => {
    await richList(page, Promise.resolve());
    await page.goto(first(PORT));
    await drawnInFull(page);
    await page.evaluate(() => history.pushState(null, "", `${location.pathname}${location.search}&project=plan&jira=BAK-1`));
    await page.locator('#wikiStartSide [data-side="news"] a').first().focus();
    for (const [go, now] of [["goBack", "- -"], ["goForward", "plan BAK-1"], ["goBack", "- -"]] as const) {
      await page[go]();
      await expect.poll(() => narrowedTo(page)).toBe(now);
      await expect(page.locator('#wikiStartSide [data-side="news"] a').first()).toBeFocused();
    }
  });

  test("Back to a page that is slow to come, with no page list yet: the panel's links have that address's filter", async ({ page }) => {
    await richList(page, new Promise<void>(() => {}));
    await page.route("**/api/wiki/page?*", () => {});
    await page.goto(`${first(PORT)}&project=plan`);
    await expect(page.locator("#wikiStartSide")).toContainText("2 svar venter");
    expect(await narrowedTo(page)).toBe("plan -");
    await page.evaluate(() => {
      const here = location.href;
      history.replaceState(null, "", `${here.replace("&project=plan", "")}&relPath=bok%2FPlan.md`);
      history.pushState(null, "", here);
      history.back();
    });
    await expect.poll(() => narrowedTo(page)).toBe("- -");
  });

  for (const by of ["keyboard", "mouse"] as const) {
    test(`late answers after a filter was picked, ${by}: the link in use stays the same one, and opens its page with the filter`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await richList(page, Promise.resolve());
      const notes = await holdBack(page, ANSWERS.open);
      const quiz = await holdBack(page, ANSWERS.quiz);
      await page.goto(first(PORT));
      await drawnInFull(page);
      const side = page.locator("#wikiStartSide");
      await expect(side).toContainText("Henter tallene …");
      const link = side.locator('[data-side="news"]').getByRole("link", { name: "Surdeig" });
      if (by === "keyboard") await link.focus();
      else {
        await link.hover();
        await page.mouse.down();
      }
      await chip(page, '[data-project="plan"]');
      notes("comes");
      quiz("comes");
      await expect(side).toContainText("9 merknader på 8 sider.");
      await expect(side).toContainText("2 svar venter på at fag bekrefter dem.");
      if (by === "keyboard") {
        await expect(link).toBeFocused();
        await page.keyboard.press("Enter");
      } else await page.mouse.up();
      await expect(page.locator("#articleWrap h1")).toHaveText("Surdeig");
      expect(new URL(page.url()).searchParams.get("project")).toBe("plan");
    });
  }

  test("a new page list puts a page above the link in use: the focus stays on that link, and Enter opens its page", async ({ page }) => {
    let more = false;
    await page.route("**/api/wiki/pages?*", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { pages: Record<string, unknown>[] };
      if (more) Object.assign(body.pages.find((p) => p.relPath === "concepts/Kake 1.md")!, { updated: day(0) });
      await route.fulfill({ response: res, json: body });
    });
    await page.goto(first(PORT));
    await drawnInFull(page);
    const news = page.locator('#wikiStartSide [data-side="news"]');
    await news.getByRole("link", { name: "Surdeig" }).focus();
    more = true;
    await comeBack(page);
    await expect(news.locator("li").first()).toContainText("Oppdatert: Kake 1");
    await expect(news.getByRole("link", { name: "Surdeig" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#articleWrap h1")).toHaveText("Surdeig");
  });

  test("a new page list, read while the first page stands, changes what is new there", async ({ page }) => {
    let title = "";
    await page.route("**/api/wiki/pages?*", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { pages: { relPath: string; title: string }[] };
      if (title) body.pages.find((p) => p.relPath === "concepts/Rugbrød.md")!.title = title;
      await route.fulfill({ response: res, json: body });
    });
    await page.goto(first(PORT));
    await drawnInFull(page);
    title = "Grovbrød";
    await comeBack(page);
    await expect(page.locator('#wikiStartSide [data-side="news"]')).toContainText("Ny side: Grovbrød");
  });

  test("a very long title with no space in it stays inside the panel", async ({ page }) => {
    await page.route(ANSWERS.open, (route) => route.fulfill({ json: { notes: 1, pages: [{ relPath: "concepts/Rugbrød.md", title: "Rugbrødsdeigshevetid".repeat(8), topics: ["Surdeigstemperatur".repeat(8)] }] } }));
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(first(PORT));
      const side = page.locator("#wikiStartSide");
      await side.locator("summary").click();
      expect(await side.evaluate((el) => [el, el.parentElement!].map((box) => box.scrollWidth - box.clientWidth))).toEqual([0, 0]);
    }
  });

  /** The wiki as one that no bot names. */
  const noPanel = (page: Page) =>
    page.route((url) => url.pathname === "/wiki", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, body: (await res.text()).replace(/(__WIKI_(?:START|LANGUAGE|START_SIDE)__ = ).*;/g, "$1null;") });
    });

  test("the side pane goes away at 1100 px, on a wiki with the panel and on one without", async ({ page }) => {
    for (const panelled of [true, false]) {
      if (!panelled) await noPanel(page);
      for (const [width, pane] of [[1101, true], [1100, false]] as const) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(first(PORT));
        await expect(page.locator("#wikiAreasOverview")).toBeVisible();
        expect({ panelled, width, pane: await page.locator(".wiki-conn-pane").isVisible() }).toEqual({ panelled, width, pane });
        await expect(page.locator("#articleWrap #wikiStartSide")).toHaveCount(panelled && !pane ? 1 : 0);
      }
    }
  });

  test("a wiki with no panel: an explainer whose answer comes before the page list is drawn as before there was one", async ({ page }) => {
    await noPanel(page);
    await page.goto(first(PORT));
    await expect(page.locator("#wikiList .wiki-quiz-rail-link")).toHaveCount(1);
    await page.evaluate((to) => (history.pushState({}, "", to), history.back()), `${first(PORT)}&relPath=concepts%2FBakekurs.html`);
    await expect.poll(() => page.url()).toBe(first(PORT));
    await page.route("**/api/wiki/pages?*", () => {});
    await page.reload();
    await page.goForward();
    await expect(page.locator("#articleWrap .wiki-article")).toHaveCount(1);
    await expect(page.locator(".wiki-explainer-frame")).toHaveCount(0);
  });

  looks("fag", PORT, "2 svar venter");
});

for (const [who, role, env] of [
  ["somebody in another group", "utvikler", {}],
  ["somebody in no group", "none", {}],
  // The instance's owner is in `fag` here, and still no visitor is.
  ["an instance where nobody logs in", "fag", { MUNINN_AUTH: "off", WIKI_ANSWER_OWNER: "Eier (X900001)" }],
] as const) {
  test.describe(who, () => {
    let muninn: ChildProcess | undefined;
    test.beforeAll(async ({}, info) => {
      info.setTimeout(90_000);
      muninn = await start(role, OTHERS_PORT, env);
    });
    test.afterAll(() => stop(muninn));

    test("sees what is new and nothing else, and the route says no", async ({ page }) => {
      const { asked, status, body } = await visit(page, OTHERS_PORT);
      await page.waitForTimeout(300);
      expect(await heads(page)).toEqual(["Nytt i wikien"]);
      expect(asked).toEqual([]);
      expect([status, JSON.parse(body).code]).toEqual([403, "not_in_group"]);
      expect(body + (await page.content())).not.toContain(NOTE);
    });

    if (role === "utvikler") looks("developer", OTHERS_PORT, "Nytt i wikien");
  });
}
