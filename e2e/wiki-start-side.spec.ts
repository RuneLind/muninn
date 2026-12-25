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
import { expect, test, type Page, type Route } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { previewRoleEnv } from "../scripts/preview-role.ts";
import { THEME_KEY } from "../src/dashboard/views/components/theme.ts";
import { FLAG_HOME_CLASS } from "../src/dashboard/views/components/wiki-quiet-header.ts";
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
  await book("Plan.md", "title: Ny ovn\nplan_status: in-progress\njira: BAK-1", "Planen. Se BAK-1.");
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
const OLD_LINE = "Select a page to see its connections.";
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
  test.beforeAll(async ({}, info) => {
    info.setTimeout(90_000);
    muninn = await start("fag", PORT);
  });
  test.afterAll(() => stop(muninn));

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
    await expect(side.locator('[data-side="notes"] > ul > li')).toHaveCount(5);
    await side.getByRole("button", { name: "Vis 3 sider til" }).click();
    await expect(side.locator('[data-side="notes"] > ul > li')).toHaveCount(8);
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
      await expect(page.locator("#articleWrap .wiki-empty-state")).toContainText("No wiki named");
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

  /** The list as a wiki with a tracker, labels, projects, a session ledger and a shared copy has it. */
  const richList = async (page: Page, held: Promise<void>) => {
    await page.route("**/api/wiki/pages?*", async (route) => {
      await held;
      const res = await route.fetch();
      const body = (await res.json()) as Record<string, unknown> & { pages: Record<string, unknown>[] };
      const on = day(2);
      for (const p of body.pages) if (String(p.relPath).startsWith("bok/")) Object.assign(p, { worked: on, workedIds: ["s1"] });
      Object.assign(body.pages.find((p) => p.relPath === "bok/Plan.md")!, { project: "plan" });
      Object.assign(body, {
        folderLabels: { bok: "Kokebok", concepts: "Begreper" },
        typeMap: { bok: "note", concepts: "idea" },
        types: { order: ["note", "concept"], labels: { note: "Notater", concept: "Begreper" } },
        trackers: [{ id: "jira", label: "Saker" }],
        jira: { "BAK-1": 1 },
        projects: { plan: 3 },
        cullLabels: { marker: "utgått", toggle: "Vis utgåtte" },
        workedCoverage: { matched: 5, total: body.pages.length, returned: 5, asOfMs: Date.now() },
        fellesPublish: { bin: "/invented/publish", bucket: "invented" },
      });
      await route.fulfill({ response: res, json: body });
    });
    await page.route("**/api/wiki/page?*", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { meta: Record<string, unknown> };
      if (body.meta.relPath === "bok/Plan.md") body.meta.project = "plan";
      // As a page whose name is on more pages is called: the folder's label is not said twice in the trail.
      if (body.meta.relPath === "bok/Del 1.md") body.meta.displayTitle = "Kokebok/Del 1";
      await route.fulfill({ response: res, json: body });
    });
  };
  /** Opens a page of the wiki from the panel, as its own links do. */
  const openRel = async (page: Page, relPath: string) => {
    await page.locator('#wikiStartSide [data-side="notes"] a[data-relpath]').first().evaluate((a, rel) => {
      a.setAttribute("data-relpath", rel);
      a.setAttribute("href", `${location.pathname}${location.search}&relPath=${encodeURIComponent(rel)}`);
      (a as HTMLElement).click();
    }, relPath);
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
      const seen: string[][] = [];
      for (const late of [false, true]) {
        await page.unrouteAll({ behavior: "ignoreErrors" });
        let send!: () => void;
        const held = new Promise<void>((r) => (send = r));
        await richList(page, held);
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
    await expect(page.locator("#articleWrap .wiki-empty-state")).toHaveText("Loading wiki…");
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
        const before = await firstPageNow(page);
        expect(before[0]).toContain("Loading wiki…");
        await open(page);
        await page.goBack();
        await expect(page.locator("#wikiStartSide")).toContainText("2 svar venter");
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
        const before = await firstPageNow(page);
        expect(before[0]).toContain("No wiki named");
        await open(page);
        await page.goBack();
        await expect(page.locator("#wikiStartSide")).toContainText("2 svar venter");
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
    await expect(page.locator("#articleWrap .wiki-empty-state")).toContainText("No wiki named");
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
