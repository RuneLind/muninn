/**
 * Answer first (reader calm PR 2): the reader's first screen on a plan page.
 *
 * What only a real page can answer: where the «Oppfølging» block lands against
 * the summary box in pixels (moved by the server to directly after it, before
 * the page's own prose, heading, status rows and chart), that the viewer's own
 * lanes are open at render and a Done write's in-place reload reopens none the
 * reader closed, that a status block shows three rows and a real toggle, that
 * a fold holding a DecisionLog shows its count, that body prose, a list and a
 * Fact's prose reach the same right edge as the figures and a fold's prose
 * fills a fold body that spans the column (the
 * body has no reading width: 78ch prose beside full-column figures was removed,
 * D25), and that nothing scrolls sideways at 390 px in either lens or theme.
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
  test("«Oppfølging» sits directly under the summary box: the lane within 60 px of it and 520 px of the top", async ({ page: p }) => {
    await open(p);
    const order = await topLevel(p);
    expect(order.slice(0, 2)).toEqual(["tldr", "next-moves"]);
    expect(order.indexOf("status-rows")).toBeGreaterThan(order.indexOf("h2"));
    const r = await p.evaluate(countFirstScreen, 950);
    expect(r.summaryBottomY).not.toBeNull();
    expect(r.lanesY).not.toBeNull();
    expect(r.summaryToLane!).toBeGreaterThanOrEqual(0);
    expect(r.summaryToLane!).toBeLessThanOrEqual(60);
    // 500 until Overview got larger letters (D4 of the plan for a page made for reading); the runner measured 507.
    expect(r.lanesY!).toBeLessThanOrEqual(520);
    expect(r.above, r.items.join(" | ")).toBeLessThanOrEqual(10);
  });
});

/** Back's variants: the stored lens the reader chose, or none, and the
 *  `?lens=` the page was opened with (fix round 2). */
const BACK_VARIANTS = [
  { stored: "overview", lens: "overview" },
  { stored: null, lens: "overview" },
  { stored: null, lens: "all" },
] as const;
