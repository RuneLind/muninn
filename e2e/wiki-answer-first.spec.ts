/**
 * Answer first (reader calm PR 2): the reader's first screen on a plan page.
 *
 * What only a real page can answer: where the «Oppfølging» block lands against
 * the summary box in pixels (moved by the server to directly after it, before
 * the page's own prose, heading, status rows and chart), that the viewer's own
 * lanes are open at render and a Done write's in-place reload reopens none the
 * reader closed, that a status block shows three rows and a real toggle, that
 * a fold holding a DecisionLog shows its count, that a paragraph and a list
 * share one right edge at the 78ch reading measure while the figures keep the
 * column, that a fold inside a Historic, a Callout or a Query card takes no
 * measure padding of its own, that a line-owning Fact around prose stays in the
 * measure while a table it wraps keeps the column, and that nothing scrolls
 * sideways at 390 px in either lens or theme.
 * The first-screen numbers come from `countFirstScreen`, the rule
 * `scripts/first-screen-measure.ts` measures real pages with.
 *
 * One muninn on its own port, a temp git wiki with invented pages (`language:
 * no`, `roleKeys`), the owner's ident in `utvikler`, so that role's lanes are
 * the viewer's. The Done write needs the test database (the Gardener-held check
 * reads it) and `WORK_MAP_WIKIS`, as in `wiki-step-done.spec.ts`.
 * `SCHEDULER_ENABLED=false`: no model call.
 * ENV PREREQUISITE: `bun run db:setup:test`.
 *
 * SPAWN ENV: `e2eEnv()` blanks the platform tokens and the instance-profile
 * flags; the spawn sets back the answer groups it needs.
 */

import { test, expect, type Page } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
import { countFirstScreen } from "../scripts/first-screen-measure.ts";
import { LENS_KEY } from "../src/format/reader-lens.ts";

const PORT = e2ePort("wiki-answer-first");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-answer-first";
const REL = "plans/sykkelbane.mdx";
const DONE_REL = "plans/sykkelbane-done.mdx";
const NESTED_REL = "plans/sykkelbane-folder.mdx";
const BACK_REL = "plans/sykkelbane-lang.mdx";
const YEAR = new Date().getFullYear();

const LONG = "Etappen går langs elvebredden fra brua ved sentrum og videre ut mot sagbruket, der den møter turveien. ";

const lanes = [
  "<NextMoves>",
  "",
  '<Lane kind="you" role="fag">',
  "",
  "- Godkjenn fargen på rekkverket.",
  "",
  "</Lane>",
  "",
  '<Lane kind="you" role="utvikler">',
  "",
  "1. Bestill skiltene til etappe 2.",
  "2. Mål opp bredden ved brua.",
  "",
  "</Lane>",
  "",
  '<Lane kind="waiting" role="utvikler">',
  "",
  "- Svar fra entreprenøren om asfalten.",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
];

const page = (title: string) =>
  [
    "---",
    `title: ${title}`,
    "type: plan",
    "plan_status: in-flight",
    `updated: ${YEAR}-03-14`,
    "---",
    "",
    '<Tldr label="Kort fortalt">',
    "",
    "Kommunen bygger en sykkelbane langs elva i tre etapper. " + LONG.repeat(3),
    "",
    "</Tldr>",
    "",
    "Siden samler etappene, valgene og det som gjenstår. " + LONG.repeat(2),
    "",
    "## Oppsummering",
    "",
    "<StatusRows>",
    "",
    "- **Status:** pågår, etappe 1 ferdig",
    "- **Etappe 1:** ferdig i mars",
    "- **Etappe 2:** under bygging",
    "- **Etappe 3:** venter på [godkjenning](https://example.test/godkjenning)",
    "- **Budsjett:** innenfor rammen",
    "",
    "</StatusRows>",
    "",
    '<Chart kind="bars" value="Meter">',
    "",
    "| Etappe | Meter |",
    "|---|---:|",
    "| Etappe 1 | 800 |",
    "| Etappe 2 | 1200 |",
    "| Etappe 3 | 600 |",
    "",
    "</Chart>",
    "",
    ...lanes,
    "Avsnittet etter banene. " + LONG.repeat(4),
    "",
    "- Et punkt om skiltene. " + LONG.repeat(3),
    "- Et kort punkt.",
    "",
    '<Fold title="Beslutninger">',
    "",
    "<DecisionLog>",
    "",
    "- **D1** — Banen får asfalt hele veien. Kari Nordmann, 01.03.",
    "- **D2** — Rekkverket males grønt. Kari Nordmann, 05.03.",
    "- **D3** — Etappe 3 venter til våren. Ola Nordmann, 10.03.",
    "",
    "</DecisionLog>",
    "",
    "</Fold>",
    "",
  ].join("\n");

/** A page long enough to scroll 2000 px, with a wikilink far down. */
const longPage = [
  page("Sykkelbanen, lang side"),
  ...Array.from({ length: 30 }, (_, i) => `Avsnitt ${i + 1}. ${LONG.repeat(3)}\n`),
  "## Merket",
  "",
  "Les også [[sykkelbane]] før du går videre.",
  "",
  ...Array.from({ length: 20 }, (_, i) => `Etter merket ${i + 1}. ${LONG.repeat(3)}\n`),
].join("\n");

/** Folds at every depth the measure must handle: top level, in a fold, and in
 *  blocks that sit in the measure or span the column themselves. */
const nestedPage = [
  "---",
  "title: Folder i blokker",
  "type: plan",
  "plan_status: in-flight",
  `updated: ${YEAR}-03-14`,
  "---",
  "",
  '<Tldr label="Kort fortalt">',
  "",
  "Folder på alle nivåer.",
  "",
  "</Tldr>",
  "",
  '<Fold title="Ytre">',
  "",
  "Ytre fold. " + LONG.repeat(3),
  "",
  '<Fold title="Indre">',
  "",
  "Indre fold. " + LONG.repeat(3),
  "",
  "</Fold>",
  "",
  "</Fold>",
  "",
  '<Historic since="etappe 1">',
  "",
  "Gammel tekst.",
  "",
  '<Fold title="I historikken">',
  "",
  "Fold i historikken. " + LONG.repeat(3),
  "",
  "</Fold>",
  "",
  "</Historic>",
  "",
  '<Query id="Q-1" question="Hvor lang er etappe 1?" answer="800 meter.">',
  "",
  "Lesningen av svaret.",
  "",
  '<Fold title="Om spørringen">',
  "",
  "Fold i spørringen. " + LONG.repeat(3),
  "",
  "</Fold>",
  "",
  "</Query>",
  "",
  // Line-owning Facts: one around prose, one around a table (fix round 2).
  '<Fact n="1" v="ok">',
  "Faktaavsnitt. " + LONG.repeat(3),
  "</Fact>",
  "",
  '<Fact n="2" v="ok">',
  "",
  "| Etappe | Meter |",
  "|---|---:|",
  "| Etappe 1 | 800 |",
  "",
  "</Fact>",
  "",
  '<Callout tone="info">',
  "",
  "Et varsel.",
  "",
  '<Fold title="I varselet">',
  "",
  "Fold i varselet. " + LONG.repeat(3),
  "",
  "</Fold>",
  "",
  "</Callout>",
  "",
].join("\n");

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "e2e", GIT_AUTHOR_EMAIL: "e2e@example.invalid", GIT_COMMITTER_NAME: "e2e", GIT_COMMITTER_EMAIL: "e2e@example.invalid" };
const git = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, ...args], { stdio: "ignore", env: GIT_ENV });

let server: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-answer-first-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, REL), page("Ny sykkelbane langs elva"), "utf8");
  await writeFile(path.join(root, DONE_REL), page("Sykkelbanen, med Done"), "utf8");
  await writeFile(path.join(root, NESTED_REL), nestedPage, "utf8");
  await writeFile(path.join(root, BACK_REL), longPage, "utf8");
  await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ language: "no", roleKeys: ["fag", "utvikler"] }), "utf8");
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "e2e");
  git(root, "config", "user.email", "e2e@example.invalid");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "fixture");
  await assertPortFree(PORT);
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_DIR: "",
      WIKI_EXTRA: `${WIKI}=${root}`,
      WORK_MAP_WIKIS: WIKI,
      WIKI_ANSWER_WIKIS: WIKI,
      WIKI_ANSWER_OWNER: "Test Eier (T000001)",
      // The owner is in `utvikler`: that role's lanes are the viewer's.
      WIKI_ANSWER_GROUPS: "fag=A111111;utvikler=T000001",
    },
    stdio: "ignore",
  });
  await waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${WIKI}`);
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (root) await rm(root, { recursive: true, force: true });
});

async function open(p: Page, opts: { rel?: string; lens?: "overview" | "all"; width?: number; hash?: string } = {}): Promise<void> {
  await p.setViewportSize({ width: opts.width ?? 1500, height: 950 });
  await p.goto(`${BASE}/wiki?wiki=${WIKI}`);
  await p.evaluate((k) => localStorage.removeItem(k), LENS_KEY);
  await p.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(opts.rel ?? REL)}&lens=${opts.lens ?? "overview"}${opts.hash ?? ""}`);
  await expect(p.locator(".wiki-article .tldr")).toBeVisible();
  await expect(p.locator(".wiki-prov-pending")).toHaveCount(0);
}

/** The article's top-level blocks, by their first class (or tag). */
const topLevel = (p: Page) =>
  p.locator(".wiki-article").evaluate((a) => [...a.children].map((e) => (e.classList[0] ?? e.tagName.toLowerCase())));

const laneState = (p: Page) =>
  p.locator(".wiki-article .nm-lane").evaluateAll((ls) =>
    ls.map((l) => `${(l as HTMLElement).dataset.kind}/${(l as HTMLElement).dataset.role ?? ""}:${(l as HTMLDetailsElement).open ? "open" : "closed"}`),
  );

test.describe("the first screen at 1500 × 950 in Overview", () => {
  test("«Oppfølging» sits directly under the summary box: the lane within 60 px of it and 500 px of the top", async ({ page: p }) => {
    await open(p);
    const order = await topLevel(p);
    expect(order.slice(0, 2)).toEqual(["tldr", "next-moves"]);
    expect(order.indexOf("status-rows")).toBeGreaterThan(order.indexOf("h2"));
    const r = await p.evaluate(countFirstScreen, 950);
    expect(r.summaryBottomY).not.toBeNull();
    expect(r.lanesY).not.toBeNull();
    expect(r.summaryToLane!).toBeGreaterThanOrEqual(0);
    expect(r.summaryToLane!).toBeLessThanOrEqual(60);
    expect(r.lanesY!).toBeLessThanOrEqual(500);
    expect(r.above, r.items.join(" | ")).toBeLessThanOrEqual(10);
  });

  test("All draws the same order: a lens change never moves the block", async ({ page: p }) => {
    await open(p, { lens: "all" });
    const all = await topLevel(p);
    await p.locator(".wiki-lens-switch [data-lens='overview']").click();
    await expect(p.locator(".wiki-article")).toHaveClass(/lens-overview/);
    expect(await topLevel(p)).toEqual(all);
    expect(all.slice(0, 2)).toEqual(["tldr", "next-moves"]);
  });

  test("the viewer's own lanes are open, the others closed", async ({ page: p }) => {
    await open(p);
    expect(await laneState(p)).toEqual(["you/utvikler:open", "waiting/utvikler:open", "you/fag:closed"]);
    // A lens change re-runs nothing that opens a lane.
    await p.locator(".wiki-article .nm-lane[data-kind='waiting'] > summary").click();
    await p.locator(".wiki-lens-switch [data-lens='all']").click();
    expect(await laneState(p)).toEqual(["you/utvikler:open", "waiting/utvikler:closed", "you/fag:closed"]);
  });

  test("three status rows show, and a real toggle shows the rest", async ({ page: p }) => {
    await open(p);
    const rows = p.locator(".wiki-article section.status-rows .sr-row");
    await expect(rows).toHaveCount(5);
    const shown = () => rows.evaluateAll((rs) => rs.filter((r) => getComputedStyle(r).display !== "none").length);
    expect(await shown()).toBe(3);
    const toggle = p.locator(".wiki-article section.status-rows > button.sr-all");
    await expect(toggle).toHaveText("Vis alle 5 radene");
    await expect(p.getByRole("button", { name: "Vis alle 5 radene" })).toHaveAttribute("aria-expanded", "false");
    // A folded row's link takes no focus: it is not rendered.
    await expect(p.locator(".wiki-article section.status-rows a[href='https://example.test/godkjenning']")).toBeHidden();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveText("Vis bare de 3 første");
    expect(await shown()).toBe(5);
    await expect(p.locator(".wiki-article section.status-rows a[href='https://example.test/godkjenning']")).toBeVisible();
    // The lens does not change it.
    await p.locator(".wiki-lens-switch [data-lens='all']").click();
    expect(await shown()).toBe(5);
  });

  test("a link to a folded row shows the whole block, the toggle saying so (fix round 1 batch 4)", async ({ page: p }) => {
    // The lens names the folded rows for the toggle's aria-controls: row 5 is the second.
    await open(p, { hash: "#sr-rows-1-2" });
    const toggle = p.locator(".wiki-article section.status-rows > button.sr-all");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveText("Vis bare de 3 første");
    await expect(p.locator("#sr-rows-1-2")).toHaveClass(/sr-folded/);
    await expect(p.locator(".wiki-article section.status-rows .sr-row").nth(4)).toBeVisible();
    await expect(p.locator(".wiki-article section.status-rows a[href='https://example.test/godkjenning']")).toBeVisible();
  });

  test("the fold holding the decision log shows its count; its title stays", async ({ page: p }) => {
    await open(p);
    const summary = p.locator(".wiki-article > details.fold > summary");
    await expect(summary.locator(".fold-count")).toHaveText("3 beslutninger");
    await expect(summary.locator(".fold-count")).toHaveAttribute("data-reader-only", "");
    // At the right of the bar, on its first line.
    const box = await summary.boundingBox();
    const count = await summary.locator(".fold-count").boundingBox();
    expect(box!.x + box!.width - (count!.x + count!.width)).toBeLessThan(24);
    expect(count!.y - box!.y).toBeLessThan(20);
  });

  test("a paragraph and a list share one right edge at 78ch; the figures keep the column", async ({ page: p }) => {
    await open(p);
    const g = await p.evaluate(() => {
      const a = document.querySelector<HTMLElement>(".wiki-article")!;
      const wrap = document.querySelector<HTMLElement>(".wiki-article-wrap")!;
      const ar = a.getBoundingClientRect();
      const measureRight = ar.right - parseFloat(getComputedStyle(a).paddingRight);
      const ws = getComputedStyle(wrap);
      const columnRight = wrap.getBoundingClientRect().right - parseFloat(ws.paddingRight) - (wrap.offsetWidth - wrap.clientWidth);
      const probe = document.createElement("div");
      probe.style.width = "78ch";
      a.append(probe);
      const ch78 = probe.getBoundingClientRect().width;
      probe.remove();
      // The bare paragraph after the lanes: its widest line.
      const text = [...a.childNodes].find((n) => n.nodeType === 3 && (n.textContent ?? "").includes("Avsnittet etter banene"))!;
      const range = document.createRange();
      range.selectNodeContents(text);
      const proseRight = Math.max(...[...range.getClientRects()].map((r) => r.right));
      const right = (sel: string) => document.querySelector(sel)!.getBoundingClientRect().right;
      return {
        measure: measureRight - ar.left,
        ch78,
        measureRight,
        columnRight,
        proseRight,
        listRight: right(".wiki-article > ul"),
        listItemRight: right(".wiki-article > ul > li"),
        status: right(".wiki-article > section.status-rows"),
        chart: right(".wiki-article > section.vc"),
        tldr: right(".wiki-article > .tldr"),
        lanes: right(".wiki-article > .next-moves"),
        fold: right(".wiki-article > details.fold"),
      };
    });
    expect(Math.abs(g.measure - g.ch78)).toBeLessThan(2);
    expect(Math.abs(g.listRight - g.measureRight)).toBeLessThan(1);
    expect(Math.abs(g.listItemRight - g.measureRight)).toBeLessThan(1);
    // The paragraph wraps inside the measure and fills it to within a word.
    expect(g.proseRight).toBeLessThanOrEqual(g.measureRight + 0.5);
    expect(g.proseRight).toBeGreaterThan(g.measureRight - 80);
    expect(g.columnRight - g.measureRight).toBeGreaterThan(20);
    for (const fig of [g.status, g.chart, g.tldr, g.lanes, g.fold]) expect(Math.abs(fig - g.columnRight)).toBeLessThan(1);
  });
});

test("a fold's prose ends on the 78ch edge wherever the fold sits, and a fold in a fold keeps its 1rem inset", async ({ page: p }) => {
  await open(p, { rel: NESTED_REL, lens: "all" });
  const g = await p.evaluate(() => {
    const a = document.querySelector<HTMLElement>(".wiki-article")!;
    a.querySelectorAll<HTMLDetailsElement>("details.fold").forEach((d) => (d.open = true));
    const measureRight = a.getBoundingClientRect().right - parseFloat(getComputedStyle(a).paddingRight);
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    // A fold's body by its title, and the widest line of its own first paragraph.
    const body = (title: string) => {
      const fold = [...a.querySelectorAll("details.fold")].find((d) => d.querySelector(":scope > summary")?.textContent?.includes(title))!;
      return fold.querySelector<HTMLElement>(":scope > .fold-body")!;
    };
    const fold = (title: string) => {
      const b = body(title);
      const text = [b, ...b.querySelectorAll("*")].flatMap((e) => [...e.childNodes]).find((n) => n.nodeType === 3 && (n.textContent ?? "").includes("Etappen går"))!;
      const range = document.createRange();
      range.selectNodeContents(text);
      return { pad: parseFloat(getComputedStyle(b).paddingRight), right: Math.max(...[...range.getClientRects()].map((r) => r.right)) };
    };
    return { measureRight, rem, outer: fold("Ytre"), inner: fold("Indre"), historic: fold("I historikken"), query: fold("Om spørringen"), callout: fold("I varselet") };
  });
  // The top-level fold's prose fills the measure to within a word.
  expect(g.outer.right).toBeLessThanOrEqual(g.measureRight + 0.5);
  expect(g.outer.right).toBeGreaterThan(g.measureRight - 80);
  // A fold in a fold pads as its parent does: the declared 1rem inset.
  expect(g.inner.pad).toBeCloseTo(g.outer.pad, 1);
  // A fold inside any other block takes no measure padding of its own: in a
  // Historic or a Callout its prose ends on the measure, in a Query card (full
  // column) with the card's own prose.
  for (const f of [g.historic, g.query, g.callout]) expect(f.pad).toBeCloseTo(g.rem, 1);
  for (const f of [g.historic, g.callout]) {
    expect(f.right).toBeLessThanOrEqual(g.measureRight + 0.5);
    expect(f.right).toBeGreaterThan(g.measureRight - 120);
  }
});

test("a line-owning Fact around prose ends on the 78ch edge; one around a table gives the table the column (fix round 2)", async ({ page: p }) => {
  await open(p, { rel: NESTED_REL, lens: "all" });
  const g = await p.evaluate(() => {
    const a = document.querySelector<HTMLElement>(".wiki-article")!;
    const wrap = document.querySelector<HTMLElement>(".wiki-article-wrap")!;
    const measureRight = a.getBoundingClientRect().right - parseFloat(getComputedStyle(a).paddingRight);
    const ws = getComputedStyle(wrap);
    const columnRight = wrap.getBoundingClientRect().right - parseFloat(ws.paddingRight) - (wrap.offsetWidth - wrap.clientWidth);
    const facts = [...a.querySelectorAll<HTMLElement>(":scope > .fc-mark-block")];
    const prose = facts.find((f) => f.textContent?.includes("Faktaavsnitt"))!;
    const text = [...prose.childNodes].find((n) => n.nodeType === 3 && (n.textContent ?? "").includes("Faktaavsnitt"))!;
    const range = document.createRange();
    range.selectNodeContents(text);
    const table = facts.map((f) => f.querySelector<HTMLElement>(":scope > table")).find(Boolean)!;
    return {
      measureRight,
      columnRight,
      facts: facts.length,
      proseBox: prose.getBoundingClientRect().right,
      proseText: Math.max(...[...range.getClientRects()].map((r) => r.right)),
      table: table.getBoundingClientRect().right,
    };
  });
  expect(g.facts).toBe(2);
  expect(g.columnRight - g.measureRight).toBeGreaterThan(20);
  // The prose Fact's box and its text end on the measure, the text filling it to within a word.
  expect(Math.abs(g.proseBox - g.measureRight)).toBeLessThan(1);
  expect(g.proseText).toBeLessThanOrEqual(g.measureRight + 0.5);
  expect(g.proseText).toBeGreaterThan(g.measureRight - 80);
  // The table the other Fact wraps reaches the column, as a bare table does.
  expect(Math.abs(g.table - g.columnRight)).toBeLessThan(1);
});

test("a Done write's reload reopens no lane the reader closed, keeps one the reader opened, and keeps the status rows expanded", async ({ page: p }) => {
  await open(p, { rel: DONE_REL });
  expect(await laneState(p)).toEqual(["you/utvikler:open", "waiting/utvikler:open", "you/fag:closed"]);
  await p.locator(".wiki-article .nm-lane[data-kind='waiting'] > summary").click();
  await p.locator(".wiki-article .nm-lane[data-role='fag'] > summary").click();
  // The status block the reader expanded stays expanded too (fix round 1 batch 4).
  const toggle = p.locator(".wiki-article section.status-rows > button.sr-all");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const li = p.locator(".wiki-article .nm-lane[data-role='utvikler'][data-kind='you'] .nm-body li", { hasText: "Bestill skiltene" });
  await li.locator("[data-step-done]").click();
  await li.locator("[data-step-done-confirm]").click();
  await expect(p.locator(".wiki-article .nm-lane[data-role='utvikler'][data-kind='you'] .nm-body li", { hasText: "Bestill skiltene" })).toHaveCount(0);
  expect(await laneState(p)).toEqual(["you/utvikler:open", "waiting/utvikler:closed", "you/fag:open"]);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toHaveText("Vis bare de 3 første");
  await expect(p.locator(".wiki-article section.status-rows a[href='https://example.test/godkjenning']")).toBeVisible();
});

/** Back's variants: the stored lens the reader chose, or none, and the
 *  `?lens=` the page was opened with (fix round 2). */
const BACK_VARIANTS = [
  { stored: "overview", lens: "overview" },
  { stored: null, lens: "overview" },
  { stored: null, lens: "all" },
] as const;

for (const v of BACK_VARIANTS) {
  test(`Back returns to the same place: the lane the reader closed stays closed, the status rows stay expanded (stored lens ${v.stored ?? "none"}, ?lens=${v.lens})`, async ({ page: p }) => {
    await open(p, { rel: BACK_REL, lens: v.lens });
    // `?lens=` is for the first render only, and Back renders the entry in the
    // stored lens (All when none is stored), as on main.
    if (v.stored) await p.evaluate(([k, l]) => localStorage.setItem(k, l), [LENS_KEY, v.stored] as const);
    expect(await laneState(p)).toEqual(["you/utvikler:open", "waiting/utvikler:open", "you/fag:closed"]);
    // The viewer's own lanes closed, the status rows expanded: both differ from
    // what a fresh render of the page draws.
    await p.locator(".wiki-article .nm-lane[data-kind='you'][data-role='utvikler'] > summary").click();
    await p.locator(".wiki-article .nm-lane[data-kind='waiting'] > summary").click();
    const toggle = p.locator(".wiki-article section.status-rows > button.sr-all");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const link = p.locator(".wiki-article a", { hasText: "sykkelbane" }).last();
    await link.evaluate((a) => a.scrollIntoView({ block: "center" }));
    // The heading above the link, against the pane's top.
    const where = () =>
      p.evaluate(() => {
        const wrap = document.getElementById("articleWrap")!;
        const h = [...document.querySelectorAll(".wiki-article h2, .wiki-article h3")].find((e) => e.textContent?.includes("Merket"))!;
        return { scrollTop: wrap.scrollTop, y: Math.round(h.getBoundingClientRect().top - wrap.getBoundingClientRect().top) };
      });
    const before = await where();
    expect(before.scrollTop).toBeGreaterThan(2000);
    await link.click();
    await expect(p).toHaveURL(/relPath=plans%2Fsykkelbane\.mdx/);
    await expect(p.locator(".wiki-article h1, .wiki-article-head")).toContainText("Ny sykkelbane langs elva");
    await p.goBack();
    await expect(p).toHaveURL(/relPath=plans%2Fsykkelbane-lang\.mdx/);
    await expect(p.locator(".wiki-article-head")).toContainText("Sykkelbanen, lang side");
    expect(await laneState(p)).toEqual(["you/utvikler:closed", "waiting/utvikler:closed", "you/fag:closed"]);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    if (v.stored === "overview") {
      await expect.poll(async () => (await where()).y).toBe(before.y);
    } else {
      // Pre-existing, not this PR's: Back in All lands 23 px off, and a page
      // opened with `?lens=overview` and no stored lens comes back in All 32 px
      // off, the same on main e9cf1538 (fix round 2). The bound keeps the
      // lanes and rows from adding to it.
      await p.waitForTimeout(500);
      expect(Math.abs((await where()).y - before.y)).toBeLessThanOrEqual(40);
    }
  });
}

test.describe("at 390 px nothing scrolls sideways", () => {
  for (const lens of ["overview", "all"] as const) {
    for (const scheme of ["light", "dark"] as const) {
      test(`${lens}, ${scheme}`, async ({ page: p }) => {
        await p.emulateMedia({ colorScheme: scheme });
        await open(p, { lens, width: 390 });
        const o = await p.evaluate(() => {
          const wrap = document.querySelector<HTMLElement>(".wiki-article-wrap")!;
          return { wrap: wrap.scrollWidth - wrap.clientWidth, doc: document.documentElement.scrollWidth - document.documentElement.clientWidth };
        });
        expect(o).toEqual({ wrap: 0, doc: 0 });
        expect((await topLevel(p)).slice(0, 2)).toEqual(["tldr", "next-moves"]);
      });
    }
  }
});
