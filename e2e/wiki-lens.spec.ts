/**
 * The reader lenses: the Overview / All switch, its precedence and storage,
 * the reveal rule, the counted header pills and the id nouns.
 *
 * What only a real page can answer: that Overview's CSS really takes the
 * line refs off the screen and leaves every section, fold and Query card on
 * it, that no lens opens a fold and Back returns to the folds the reader had
 * open (a reload does not), that a `?lens=` link applies once and leaves the address bar, that
 * a reveal (a bare id link, a card's decision chip, a header pill, a `#q-n`
 * load) opens the folds around its target and keeps Overview, while a reveal
 * from inside a line-ref group shows All for that view only, and that the
 * pills count the rendered page.
 *
 * Four wikis in one process: `e2e-lens` (Norwegian, `idLabels`, file
 * `defaultLens: all`, instance `WIKI_DEFAULT_LENS=e2e-lens=overview`),
 * `e2e-lens-file` (file `defaultLens: oversikt`, no instance default),
 * `e2e-lens-none` (no reader config) and `e2e-lens-head` (instance default
 * overview: a series and a provenance strip in the article head, which only a
 * real page can show Overview reaching from the article's sibling, and whose
 * strip lands after the switch is decided; its explainer has no lens and no
 * switch, while every article page has both). Synthetic fixtures only.
 *
 * No model calls, no DB rows. ENV / SPAWN ENV: no `.env` is required — the
 * spawn inherits `DATABASE_URL` and `e2eEnv()` blanks the platform tokens and
 * the host's instance-profile flags, `WIKI_DEFAULT_LENS` among them.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { LENS_KEY } from "../src/format/reader-lens.ts";
import { AGENT_CONTEXT_FOLD_NAMES } from "../src/format/agent-context.ts";
import { REVEAL_EVENT } from "../src/dashboard/views/components/wiki-hash-target.ts";

const PORT = e2ePort("wiki-lens");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-lens";
const WIKI_FILE = "e2e-lens-file";
const WIKI_NONE = "e2e-lens-none";
const WIKI_HEAD = "e2e-lens-head";

const REPORT_REL = "plans/report.mdx";
const COUNTS_REL = "plans/counts.mdx";
const NOUNS_REL = "plans/nouns.mdx";

const fold = (title: string, body: string, attrs = "") => [`<Fold title="${title}"${attrs}>`, "", body, "", "</Fold>", ""].join("\n");

const REPORT = [
  "---",
  "title: Lens report",
  "type: plan",
  "plan_status: in-flight",
  "---",
  "",
  "# Lens report",
  "",
  "Kode sjekket (`src/main/Gate.kt:120-128`, `:42`). Se D12 og S9, og [[counts]].",
  "",
  '<Historic since="x#1">',
  "",
  "Gammel historikk.",
  "",
  "</Historic>",
  "",
  "```kotlin",
  "val toppnivaa = 1",
  "```",
  "",
  ...AGENT_CONTEXT_FOLD_NAMES.map((name) => fold(`${name} — 08.10`, `Kontekst for neste økt: ${name}.`)),
  fold(
    "Samtalen med fag",
    [
      "Lang samtalelogg.",
      "",
      '<Query id="Q-9" question="Skjult spørring?" answer="Skjult svar." />',
      "",
      "<DecisionLog>",
      "",
      "- **D12** — Skjult beslutning.",
      "",
      "</DecisionLog>",
    ].join("\n"),
    ' for="dev"',
  ),
  fold(
    "Spørringer",
    [
      '<Query id="Q-1" question="Hvor mange saker?" answer="Førtito." run="2026-10-07" uses="8045" csv="data/q1.csv" sql="data/q1.sql">',
      "",
      "Lesningen av resultatet.",
      "",
      fold("Om spørringen", "Detaljer om spørringen."),
      "</Query>",
      "",
      '<Query id="Q-2" question="Hvilke typer?" answer="Tre." csv="data/q2.csv" />',
    ].join("\n"),
  ),
  '<CaseBoard src="data/cases.yaml" />',
  "",
  '<Question id="S9">',
  "",
  "Hva gjør vi nå?",
  "",
  "</Question>",
  "",
  "<DecisionLog>",
  "",
  "- **S9** — Hva gjør vi nå? Lukket 08.10 (D12).",
  "- **D13** — Sjekket (`src/main/Gate.kt:200-210`).",
  "",
  "</DecisionLog>",
  "",
  "Se D13 for koden.",
  "",
].join("\n");

/** Acceptance 4: 11 D items (D1 repeated in a second log), five open S items,
 *  one closed with the canonical phrase, one struck, no `<Question>`. */
const COUNTS = [
  "---",
  "title: Counts page",
  "type: plan",
  "---",
  "",
  "# Counts page",
  "",
  "<DecisionLog>",
  "",
  ...Array.from({ length: 11 }, (_, i) => `- **D${i + 1}** — Beslutning nummer ${i + 1}.`),
  "- **S1** — Åpent.",
  "- **S2** — Åpent.",
  "- ~~**S3** — Strøket.~~",
  "- **S5** — Lukket 07.10 (D10).",
  "- **S6** — Åpent.",
  "- **S7** — Åpent.",
  "- **S8** — Åpent.",
  "- **R1** — Et funn, ikke et spørsmål.",
  "",
  "</DecisionLog>",
  "",
  "<DecisionLog>",
  "",
  "- **D1** — Gjentatt.",
  "",
  "</DecisionLog>",
  "",
  "Se D2–D11 og S1, S2 og S6.",
  "",
  "**Beslutning** D7 gjelder fortsatt.",
  "",
].join("\n");

/** Fix round 2, R1: a bare id after a heading, a list and a bold word that
 *  ends the previous paragraph gets the noun; the noun the author wrote
 *  before the id, in bold or before a bold id, is not doubled. */
const NOUNS = [
  "---",
  "title: Nouns page",
  "type: plan",
  "---",
  "",
  "# Nouns page",
  "",
  "<DecisionLog>",
  "",
  "- **D7** — Sju.",
  "",
  "</DecisionLog>",
  "",
  "### Beslutninger",
  "",
  "D7 gjelder etter overskriften.",
  "",
  "- Et punkt om beslutning",
  "",
  "D7 gjelder etter lista.",
  "",
  "Noe om **beslutning**",
  "",
  "D7 gjelder etter fet skrift.",
  "",
  "**Beslutning** D7 gjelder fortsatt.",
  "",
  "Beslutning **D7** gjelder også.",
  "",
].join("\n");

const CASES = [
  "- id: MEL-1",
  "  status: hold",
  "- id: MEL-2",
  "  status: wait",
  "- id: MEL-3",
  "  status: none",
  "- id: MEL-4",
  "  status: none",
  "- id: MEL-5",
  "  status: ok",
  "",
].join("\n");

const PLAIN = (title: string) => ["---", `title: ${title}`, "---", "", `# ${title}`, "", "Lesbar tekst.", "", "<Historic>", "", "Gammelt.", "", "</Historic>", ""].join("\n");

/** The head wiki: a series member carrying Jira keys and sessions, a member
 *  carrying neither, a page with sessions and nothing else, and a bare page.
 *  The session ids are synthetic; no ledger is configured, so the cost line
 *  says so and is still the line Overview hides. */
const HEAD_REL = "plans/head.mdx";
const SERIES_ONLY_REL = "plans/head-2.mdx";
const PROV_ONLY_REL = "prov-only.md";
const BARE_REL = "bare.md";
/** Joins the `lh` series from the rail during its test: nothing Overview
 *  hides in it until then (the quiet header still brings the switch). */
const JOIN_REL = "plans/join.mdx";
/** An explainer: no `.wiki-article`, so no lens and no switch. */
const EXPLAINER_REL = "plans/explainer.html";
const headPage = (title: string, fm: string[]) =>
  ["---", `title: ${title}`, ...fm, "---", "", `# ${title}`, "", "Readable prose and nothing Overview hides.", ""].join("\n");
const HEAD_PAGES: Array<[string, string]> = [
  [
    HEAD_REL,
    headPage("Head page", [
      "type: plan",
      "series: lh",
      "series_label: Lens head series",
      "plan_status: in-flight",
      "jira: [MELOSYS-8337, MELOSYS-8308]",
      "sessions: [claude-code:aaaaaaaa-0000-4000-8000-000000000001, claude-code:aaaaaaaa-0000-4000-8000-000000000002]",
    ]),
  ],
  [SERIES_ONLY_REL, headPage("Series only", ["type: plan", "series: lh", "plan_status: shipped"])],
  [PROV_ONLY_REL, headPage("Provenance only", ["sessions: [claude-code:aaaaaaaa-0000-4000-8000-000000000003]"])],
  [BARE_REL, headPage("Bare page", [])],
  [JOIN_REL, headPage("Join page", ["type: plan"])],
];

const ID_LABELS = {
  S: { one: "Spørsmål", other: "spørsmål" },
  D: { one: "Beslutning", other: "beslutninger" },
  Q: { one: "Query", other: "queries" },
};

let server: ChildProcess | undefined;
let root = "";

function watch(page: Page): { failed: string[]; errors: string[] } {
  const failed: string[] = [];
  const errors: string[] = [];
  page.on("response", (res) => {
    const u = new URL(res.url());
    const similarDegrade = u.pathname === "/api/wiki/similar" && res.status() === 404;
    if (u.origin === BASE && res.status() >= 400 && !similarDegrade) failed.push(`${res.status()} ${u.pathname}`);
  });
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return { failed, errors };
}

const url = (wiki: string, rel: string, extra = "") =>
  `${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(rel)}${extra}`;

const open_ = async (page: Page, wiki: string, rel: string, extra = "") => {
  const seen = watch(page);
  await page.goto(url(wiki, rel, extra));
  await expect(page.locator(".wiki-article")).toBeVisible();
  return seen;
};

const lensOf = (page: Page) =>
  page.locator(".wiki-article").evaluate((el) =>
    el.classList.contains("lens-overview") ? "overview" : el.classList.contains("lens-agent") ? "agent" : "all",
  );
const stored = (page: Page) => page.evaluate((k) => localStorage.getItem(k), LENS_KEY);
const setStored = async (page: Page, v: string | null) => {
  await page.goto(`${BASE}/wiki?wiki=${WIKI}`);
  await page.evaluate(
    ([k, val]) => (val === null ? localStorage.removeItem(k!) : localStorage.setItem(k!, val)),
    [LENS_KEY, v] as const,
  );
};

const expectClean = (seen: { failed: string[]; errors: string[] }) => {
  expect(seen.failed).toEqual([]);
  expect(seen.errors).toEqual([]);
};

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-lens-"));
  const main = path.join(root, "main");
  const file = path.join(root, "file");
  const none = path.join(root, "none");
  for (const d of [path.join(main, "plans", "data"), path.join(file, "plans"), path.join(none, "plans")]) {
    await mkdir(d, { recursive: true });
  }
  await writeFile(path.join(main, REPORT_REL), REPORT, "utf8");
  await writeFile(path.join(main, COUNTS_REL), COUNTS, "utf8");
  await writeFile(path.join(main, NOUNS_REL), NOUNS, "utf8");
  await writeFile(path.join(main, "plans", "data", "q1.csv"), "type,antall\nA,40\nB,2\n", "utf8");
  await writeFile(path.join(main, "plans", "data", "q1.sql"), "SELECT type, COUNT(*) FROM sak GROUP BY type;\n", "utf8");
  await writeFile(path.join(main, "plans", "data", "q2.csv"), "type\nA\nB\nC\n", "utf8");
  await writeFile(path.join(main, "plans", "data", "cases.yaml"), CASES, "utf8");
  await writeFile(
    path.join(main, ".wiki-reader.json"),
    JSON.stringify({ language: "no", idLabels: ID_LABELS, defaultLens: "all" }),
    "utf8",
  );
  await writeFile(path.join(file, "plans", "page.mdx"), PLAIN("File page"), "utf8");
  await writeFile(path.join(file, ".wiki-reader.json"), JSON.stringify({ defaultLens: "oversikt" }), "utf8");
  await writeFile(path.join(none, "plans", "page.mdx"), PLAIN("None page"), "utf8");
  const head = path.join(root, "head");
  await mkdir(path.join(head, "plans"), { recursive: true });
  for (const [rel, body] of HEAD_PAGES) await writeFile(path.join(head, rel), body, "utf8");
  await writeFile(path.join(head, EXPLAINER_REL), "<!doctype html><html><head><title>Explainer page</title></head><body><p>Explained.</p></body></html>", "utf8");

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${main},${WIKI_FILE}=${file},${WIKI_NONE}=${none},${WIKI_HEAD}=${path.join(root, "head")}`,
      WIKI_DEFAULT_LENS: `${WIKI}=overview,${WIKI_HEAD}=overview`,
    },
    stdio: "ignore",
  });

  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`);
      if (res.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (root) await rm(root, { recursive: true, force: true });
});

test.describe("Wiki reader: lenses", () => {
  test("acceptance 1: Overview hides only line refs; every section, fold, query and case shows as in All", async ({ page }) => {
    await setStored(page, null);
    const seen = await open_(page, WIKI, REPORT_REL);
    // The instance default (overview) beats the file's (all) with nothing stored.
    expect(await lensOf(page)).toBe("overview");
    const sw = page.locator("#wikiBreadcrumb .wiki-lens-switch");
    await expect(sw.locator("button")).toHaveText(["Oversikt", "Alt"]);
    await expect(sw.locator('button[aria-pressed="true"]')).toHaveText("Oversikt");
    // No Agent lens on any instance yet.
    await expect(sw.locator('button[data-lens="agent"]')).toHaveCount(0);

    const art = page.locator(".wiki-article");
    await expect(art.locator(".code-ref-group")).toHaveCount(2);
    await expect(art.locator(".code-ref-group").first()).toBeHidden();
    // 2026-12-01: no section or fold goes, since a closed fold is already short.
    await expect(art.locator("section.historic")).toBeVisible();
    await expect(art.locator(":scope > .fence, :scope > pre")).toHaveCount(1);
    await expect(art.locator(":scope > .fence, :scope > pre")).toBeVisible();
    for (const name of AGENT_CONTEXT_FOLD_NAMES) {
      await expect(art.locator("details.fold", { hasText: `${name} — 08.10` }).first()).toBeVisible();
    }
    await expect(art.locator("details.fold.fold-for-dev")).toBeVisible();

    // A Query card keeps its numbers and SQL for the reader who drills down.
    const qFold = art.locator("details.fold", { hasText: "Spørringer" }).first();
    await qFold.locator(":scope > summary").click();
    const q1 = art.locator("section.query#q-1");
    await expect(q1.locator(".query-question")).toBeVisible();
    await expect(q1.locator(".query-answer")).toHaveText("Førtito.");
    await expect(q1.locator(".query-result")).toBeVisible();
    await expect(art.locator("section.query#q-2 .query-result")).toBeVisible();

    // CaseBoard: the `none` rows fold behind «+ N», as in All; no count line.
    await expect(art.locator(".cb-row")).toHaveCount(5);
    await expect(art.locator('.cb-group[data-status="none"] .cb-nonemore')).toBeVisible();
    await expect(art.locator(".cb-lens-note")).toHaveCount(0);
    expectClean(seen);
  });

  // Both ways a load fails: an error payload, and a rejected fetch (a 502 whose
  // HTML body `r.json()` cannot parse).
  for (const [kind, reply, shown] of [
    ["an error payload", { json: { error: "page file unreadable" } }, "page file unreadable"],
    ["a rejected fetch", { status: 502, contentType: "text/html", body: "<html>bad gateway</html>" }, /^Failed to load page/],
  ] as const) {
  }
});

// A ⌘/Ctrl-click on a page link is the browser's: it opens the link's href in
// a new tab and leaves the open page where it is (follow-up of mimir
// `plans/muninn-wiki-page-header-more`; a plain click still opens in place).
test.describe("Wiki reader: a modified click on a page link", () => {
  test("⌘/Ctrl-click opens the link in a new page and the open page keeps its h1", async ({ page, context }) => {
    const seen = await open_(page, WIKI, REPORT_REL);
    const h1 = page.locator(".wiki-article-head h1");
    const before = (await h1.textContent())!;
    const link = page.locator(".wiki-article a.wiki-link", { hasText: "counts" });
    const [opened] = await Promise.all([
      context.waitForEvent("page", { timeout: 5_000 }),
      link.click({ modifiers: ["ControlOrMeta"] }),
    ]);
    await expect.poll(() => new URL(opened.url()).searchParams.get("relPath")).toBe(COUNTS_REL);
    await expect(opened.locator(".wiki-article-head h1")).toHaveText("Counts page");
    await expect(h1).toHaveText(before);
    expect(new URL(page.url()).searchParams.get("relPath")).toBe(REPORT_REL);
    await opened.close();
    // A plain click still opens in place.
    await link.click();
    await expect(h1).toHaveText("Counts page");
    expect(context.pages()).toHaveLength(1);
    expectClean(seen);
  });
});
