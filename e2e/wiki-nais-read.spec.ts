/**
 * The wiki READ slice as a team member sees it on the nais pod:
 * `MUNINN_PROFILE=nais`, `MUNINN_AUTH=local` at role `user`, and one wiki
 * registered read-only (`WIKI_EXTRA` + `WIKI_READONLY_ROOTS`), the shape of the
 * bucket mirror.
 *
 * What a unit test cannot see and this spec asserts: the page renders a
 * Norwegian `.mdx` — a `<Callout>` and a client-rendered mermaid SVG — in both
 * colour schemes, the browser makes NO request that answers 4xx/5xx (a control
 * or panel reaching a dropped route would, as Hono's 404 or the zone's 403),
 * logs no console error, and every visible interactive control in the reader
 * is on an explicit ALLOWLIST of read controls (`READER_CONTROLS`). The
 * allowlist is independent of the selector that hides the dropped controls, so
 * a control that selector forgot shows up here as unexpected.
 *
 * The fixture is built to make controls render: a `trackers` block (graph
 * mode, issue pills), a page with `jira:`/`sessions:`/`prs:` frontmatter (the
 * provenance strip), an `<Embed>` of a same-stem `.html` (an attachment), and a
 * series. `CLAUDE_USAGE_URL` and `KNOWLEDGE_API_URL` point at closed ports, so
 * the provenance and graph legs degrade and never reach a live service, and
 * `MUNINN_BOTS_DIR` is a temp dir holding one wiki-less bot, so no developer
 * bot or bot wiki joins the registry.
 *
 * A second muninn at role `admin` carries the zone rows for both roles, next
 * to a second, WRITABLE wiki that the read slice must not serve.
 *
 * A third, read-only wiki takes answers (`WIKI_ANSWER_WIKIS`, with a stub
 * `WIKI_ANSWER_SCANNER`), for answer cards PR 5's rows: role `user` reaches GET
 * and POST `/api/wiki/answers` and nothing else under it; an admin reaches the
 * export, its confirm and the redact. Those rows write answer rows to the test
 * database, which is why the servers point `DATABASE_URL` at it.
 *
 * A fourth, read-only wiki carries an areas map (`.work-map.json`, `kind:
 * "areas"`) and no `.wiki-reader.json`, as the pod's fag wiki does (plan
 * muninn-fag-wiki-areas, P6a): the listing's marker alone shows the Areas
 * rail and pane, `GET /api/wiki/areas` is a read-slice path with no «Without
 * me» field, and the first wiki's work map is neither marked nor served.
 *
 * A fifth, read-only wiki carries the slim effort file (`.efforts.json`, plan
 * muninn-wiki-rail-tabs slice 5) beside a work-kind `.work-map.json`, as a
 * root the publisher filled: the listing's `slim` marker turns the rail's
 * three tabs on, `GET /api/wiki/efforts` is the map they and the head card and
 * effort page read, none of them prints made-up activity or confidence, and
 * none of the Your work card's three work-map requests is sent. The first wiki
 * has no such file and keeps today's rail.
 *
 * The browser drives 127.0.0.1, which takes the loopback bypass: the pinned
 * identity at role `user` with no credential — exactly the role under test.
 * The zone rows go through a forwarding header plus the token instead, as a
 * request through the pod's proxy would. No model calls; the only writes are
 * the answer rows above, to the test database.
 * The script that draws a diagram comes from a host outside; a stand-in draws here (`cdn-outage.ts`).
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { drawWithoutTheNet, isCdnOutage } from "./cdn-outage.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
import { SLIM_NEVER, slimNeverInHtml, withoutEarlierDay } from "../src/test/slim-texts.ts";
import { FIND_LAST_KEY } from "../src/dashboard/views/components/wiki-find.ts";
import { FIND_EVERY_DEBOUNCE_MS } from "../src/dashboard/views/components/wiki-find-palette.ts";
import {
  COUNT_PILL_CLASS, HISTORIC_PILL_CLASS,
  LINE_REFS_TOGGLE_CLASS,
  MOVES_PILL_CLASS,
} from "../src/dashboard/views/components/wiki-report-blocks.ts";
import { LENS_SWITCH_CLASS } from "../src/dashboard/views/components/wiki-lens.ts";
import { ABOUT_BTN_CLASS, MORE_BTN_ID } from "../src/dashboard/views/components/wiki-quiet-header.ts";
import { HEADER_HINT_TEXT } from "../src/dashboard/views/shared-styles.ts";

const PORT = e2ePort("wiki-nais-read");
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN_PORT = e2ePort("wiki-nais-read/admin");
const ADMIN_BASE = `http://127.0.0.1:${ADMIN_PORT}`;
const DEAD_HUGINN = `http://127.0.0.1:${e2ePort("wiki-nais-read/dead-huginn")}`;
const DEAD_LEDGER = `http://127.0.0.1:${e2ePort("wiki-nais-read/dead-ledger")}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "melosys-felles";
const WRITABLE = "felles-skrivbar";
const PAGE_REL = "plans/testside.mdx";
const SECRET = "e2e-wiki-nais-read-secret-not-real";
// Answer cards PR 5: a third read-only wiki that takes answers.
const ANSWERS_WIKI = "felles-svar-e2e";
const ANSWERS_REL = "plans/svar.mdx";
const ANSWERS_PAGE = [
  "---",
  "title: Svarside",
  "---",
  "",
  "# Svarside",
  "",
  '<Question id="S1" choices="Ja|Nei">',
  "",
  "Skal vi gjøre dette?",
  "",
  "</Question>",
  "",
  "<DecisionLog>",
  "",
  "- **S1** — Spørsmål.",
  "",
  "</DecisionLog>",
  "",
].join("\n");
// P6a: a read-only wiki with an areas map and no reader config.
const AREAS_WIKI = "felles-omrader-e2e";
const AREAS_RUN = Date.UTC(2026, 10, 2, 6, 0, 0);
const areasIssue = (key: string, summary: string, days: number, assignee?: string) => ({
  key, summary, status: "Open", ...(assignee ? { assignee } : {}),
  updated: new Date(AREAS_RUN - days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
});
const AREAS_MAP = {
  version: 1, kind: "areas", runAtMs: AREAS_RUN + 3_600_000, windows: { logDays: 45, jiraDays: 60 },
  workWiki: { name: "demo-work", runAtMs: AREAS_RUN }, snapshotAt: "2026-11-01T06:00:00Z",
  areas: [
    {
      id: "alfa", name: "Område alfa", pages: ["sider/en.md"], efforts: [],
      epics: [{ key: "DEMO-100", summary: "Alfa-epos", status: "Open", efforts: [], issues: [areasIssue("DEMO-1", "Sak en", 3, "Ola Alias"), areasIssue("DEMO-2", "Sak to", 4)] }],
      issues: [areasIssue("DEMO-1", "Sak en", 3, "Ola Alias"), areasIssue("DEMO-2", "Sak to", 4)],
      people: ["Ola Alias"], log: [],
    },
    { id: "beta", name: "Område beta", pages: [], efforts: [], epics: [], issues: [], people: [], log: [] },
  ],
  wholeWiki: [], unplaced: [], pageJira: {}, warnings: [],
};
const WORK_MAP = {
  version: 1, wiki: WIKI, runAtMs: AREAS_RUN, model: "m",
  coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 14, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
  summary: "WORK-MAP-MARKER", needsYou: [], themes: [], efforts: [], retired: [], loose: [],
};
// Rail tabs slice 5: a read-only wiki with the slim effort file. Every name is invented.
const EFFORTS_WIKI = "felles-innsats-e2e";
const EFFORTS_RUN = Date.UTC(2026, 11, 18, 5, 0, 0);
const EFFORTS_FILE = {
  version: 1,
  runAtMs: EFFORTS_RUN,
  placed: "2026-12-10",
  efforts: [
    {
      // harbour-c's edge crossed the unpublished harbour-b; the publisher moved it to harbour.
      id: "harbour", name: "Havnearbeid", state: "active",
      pages: [{ id: "plans/harbour-c.mdx", role: "report", derivedFrom: "plans/harbour.mdx" }, { id: "plans/harbour.mdx", role: "plan" }],
    },
    { id: "lighthouse", name: "Fyrlykt", state: "quiet", parent: "harbour", pages: [{ id: "plans/lighthouse.mdx", role: "plan" }] },
  ],
  earlier: {
    entries: [
      {
        id: "pier", name: "Bryggearbeid", state: "shipped", lastWork: "2026-03-02",
        pages: [{ id: "archive/pier-b.mdx", role: "report", source: "map" }, { id: "archive/pier.mdx", role: "plan", source: "map" }],
      },
      {
        // Every plan proposed, last worked long before the upload: only the
        // file's day, through the listing's slim flag, makes it parked (finished).
        id: "jetty", name: "Kaiarbeid", state: "quiet", lastWork: "2026-03-01",
        pages: [{ id: "plans/jetty.mdx", role: "plan", source: "map" }],
      },
    ],
    edges: [{ id: "pier", from: [["archive/pier-b.mdx", "archive/pier.mdx"]] }],
  },
};
const EFFORTS_PAGES: Record<string, string> = {
  "plans/harbour.mdx": "Havneplan",
  "plans/harbour-c.mdx": "Havnerapport",
  "plans/lighthouse.mdx": "Fyrplan",
  "archive/pier.mdx": "Bryggeplan",
  "archive/pier-b.mdx": "Bryggerapport",
  "plans/loose.mdx": "Løs plan",
  "plans/jetty.mdx": "Kaiplan",
};
/** Frontmatter beyond the title, by page. */
const EFFORTS_FM: Record<string, string> = { "plans/jetty.mdx": "plan_status: proposed\n" };
/** What the head card and the effort page must never print on a slim map:
 *  the unit guard's own list. */
const MADE_UP = SLIM_NEVER;
/** An effort heading's age, in its cell or its toggle's title. */
const HEADING_AGE = '#wikiList .wiki-effort-age, #wikiList .wiki-effort-toggle[title*=" ago"], #wikiList .wiki-effort-toggle[title*="just now"]';
const SCANNER_MARKER = "SYNTHETIC-SECRET-0000";
const SCANNER_STUB = `export function scanAnswer(t) { return t.includes("${SCANNER_MARKER}") ? [{ reason: "stub marker" }] : []; }\n`;

const READER_CONFIG = JSON.stringify({
  typeMap: { plans: "plan" },
  trackers: [{ id: "jira", projects: ["MELOSYS"], hosts: ["jira.example.invalid"] }],
});

const PAGE = [
  "---",
  "title: Testside for felles wiki",
  "tags: [test, melosys]",
  "jira: [MELOSYS-7790]",
  "sessions: [claude-code:0f0e2c1a-5b8e-4c33-9a51-2d8f1e7c9b10]",
  "prs: [navikt/melosys-api#123]",
  "series: felles",
  "series_label: Felles serie",
  "---",
  "",
  "# Testside for felles wiki",
  "",
  "Særnorske bokstaver: æ, ø og å. Blåbærsyltetøy på brødskiva.",
  "",
  '<Callout tone="info" title="Merk">',
  "Denne siden er speilet fra en bøtte og kan bare leses.",
  "</Callout>",
  "",
  "## Flyt",
  "",
  "```mermaid",
  "flowchart LR",
  "  A[Søknad mottatt] --> B{Gyldig?}",
  "  B -->|Ja| C[Vedtak fattet]",
  "  B -->|Nei| D[Avvist]",
  "```",
  "",
  "Se også [[annen-side]] og [MELOSYS-7790](https://jira.example.invalid/browse/MELOSYS-7790).",
  "",
  '<Embed src="./testside.html" height="200" title="Kart" />',
  "",
  // A pure line-ref group and a Historic block, so the reader's `line refs`
  // toggle and `↻ N historic` pill render and meet the allowlist below.
  "Vedtaket lagres (`Vedtak.kt:12`, `:40-44`).",
  "",
  '<Historic since="melosys-api#1" note="gammel flyt">',
  "",
  "Den gamle flyten.",
  "",
  "</Historic>",
  "",
  // A NextMoves block: the lane pills render (they carry the lane's own `who`),
  // while the /wiki ✋ chip and row flag — personal, "waiting on YOU" — do not.
  "<NextMoves>",
  "",
  '<Lane kind="you" who="Fag">',
  "",
  "- **Avklar regelen.**",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
  // A CaseBoard and a DeltaTable read from files beside the page, and a run of
  // two Query cards, so the case links and the explorer's search box and
  // chips render and meet the allowlist below.
  '<CaseBoard src="testside-res/saker.yaml" />',
  "",
  '<DeltaTable src="testside-res/kjoringer.csv" better="lower" />',
  "",
  '<Query id="Q-1" question="Hvor mange saker?" answer="Tre." uses="8045, 8306">',
  "",
  "Telling per måned.",
  "",
  "</Query>",
  "",
  '<Query id="Q-2" question="Hvilke saker har avgift?" answer="To." uses="8306">',
  "",
  "Saker med avgift.",
  "",
  "</Query>",
  "",
  // The four list wrappers, so the DecisionLog id chips (in-page anchors)
  // render and meet the allowlist below.
  '<Tldr label="Kort fortalt">',
  "",
  "Fag har svart.",
  "",
  "</Tldr>",
  "",
  "<Timeline>",
  "",
  "- **2026-09-28** — Runde 1",
  "- **29.09:** Runde 2",
  "",
  "</Timeline>",
  "",
  // A <Question> card: WIKI_ANSWER_WIKIS is unset here, so it renders
  // read-only — no composer, no answers request (answer cards D7, D14).
  '<Question id="O1" choices="A|B">',
  "",
  "Skal blokken være på norsk?",
  "",
  "</Question>",
  "",
  "<DecisionLog>",
  "",
  // Two sentences: Overview shows the first and a «mer» toggle (D6).
  "- **D1** — Ikke-yrkesaktive betaler ikke avgift. Begrunnelsen står i runde 6.",
  "- ~~**D2**~~ — Flyttet.",
  "- **O1** — Språk i blokken?",
  "",
  "</DecisionLog>",
  "",
  "<RunChecklist>",
  "",
  "- [x] Simuler",
  // Prose around the span keeps the command inline: a one-span command is a
  // fence, and the fence Copy button is outside this allowlist's question.
  "  - Kommando: kjør `POST /run` én gang",
  "- [ ] Skarp kjøring",
  "",
  "</RunChecklist>",
  "",
].join("\n");
const CASES = "- id: MEL-1\n  status: hold\n  owner: Fag\n- id: MEL-2\n  status: ok\n";
const RUNS = "Teller,08.09,18.09\nKandidater,132,16\n";
const SECOND = ["---", "title: Andre del", "series: felles", "---", "", "# Andre del", "", "Del to av serien.", ""].join("\n");
const EXPLAINER = "<!doctype html><html><head><title>Kart</title></head><body><p>Innebygd kart.</p></body></html>";
const OTHER = ["---", "title: Annen side", "---", "", "# Annen side", "", "Lenker tilbake til [[testside]] og [[andre-del]].", ""].join("\n");

const servers: ChildProcess[] = [];
let root = "";
let writableRoot = "";
let botsDir = "";
let answersRoot = "";
let areasRoot = "";
let effortsRoot = "";
let sql: ReturnType<typeof postgres> | null = null;

function boot(port: number, role: "user" | "admin"): void {
  const base = `http://127.0.0.1:${port}`;
  servers.push(
    spawn("bun", ["run", "src/index.ts"], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        ...e2eEnv(),
        DASHBOARD_PORT: String(port),
        DASHBOARD_HOST: "127.0.0.1",
        SCHEDULER_ENABLED: "false",
        MUNINN_PROFILE: "nais",
        MUNINN_AUTH: "local",
        MUNINN_LOCAL_TOKEN: SECRET,
        MUNINN_LOCAL_USER: "e2e-nais-reader",
        MUNINN_LOCAL_ROLE: role,
        MUNINN_ADMIN_IDENTS: "A123456",
        MUNINN_ALLOWED_ORIGINS: base,
        // The writable wiki FIRST: a bare request would default to it if the
        // read slice served every registered wiki.
        WIKI_EXTRA: `${WRITABLE}=${writableRoot},${WIKI}=${root},${ANSWERS_WIKI}=${answersRoot},${AREAS_WIKI}=${areasRoot},${EFFORTS_WIKI}=${effortsRoot}`,
        WIKI_READONLY_ROOTS: `${root},${answersRoot},${areasRoot},${effortsRoot}`,
        WIKI_ANSWER_WIKIS: ANSWERS_WIKI,
        WIKI_ANSWER_SCANNER: path.join(answersRoot, ".scanner", "stub.mjs"),
        DATABASE_URL: TEST_DB,
        KNOWLEDGE_API_URL: DEAD_HUGINN,
        CLAUDE_USAGE_URL: DEAD_LEDGER,
        MUNINN_BOTS_DIR: botsDir,
      },
      stdio: "ignore",
    }),
  );
}

async function waitUp(base: string): Promise<void> {
  const deadline = Date.now() + 40_000;
  for (;;) {
    try {
      if ((await fetch(`${base}/api/live`)).ok) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("nais muninn did not start on " + base);
    await new Promise((r) => setTimeout(r, 400));
  }
}

test.beforeAll(async ({}, info) => {
  info.setTimeout(90_000);
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-nais-read-"));
  writableRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-nais-rw-"));
  // One wiki-less bot: muninn refuses to boot with none, and no developer
  // bot (or its wiki) under bots/ may join the registry.
  botsDir = await mkdtemp(path.join(tmpdir(), "muninn-e2e-nais-bots-"));
  await mkdir(path.join(botsDir, "e2e-nais-bot"));
  await writeFile(path.join(botsDir, "e2e-nais-bot", "CLAUDE.md"), "# throwaway e2e bot, no wiki\n", "utf8");
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, ".wiki-reader.json"), READER_CONFIG, "utf8");
  await writeFile(path.join(root, PAGE_REL), PAGE, "utf8");
  await writeFile(path.join(root, "plans/testside.html"), EXPLAINER, "utf8");
  await mkdir(path.join(root, "plans", "testside-res"), { recursive: true });
  await writeFile(path.join(root, "plans/testside-res/saker.yaml"), CASES, "utf8");
  await writeFile(path.join(root, "plans/testside-res/kjoringer.csv"), RUNS, "utf8");
  await writeFile(path.join(root, "plans/andre-del.mdx"), SECOND, "utf8");
  await writeFile(path.join(root, "annen-side.md"), OTHER, "utf8");
  await writeFile(path.join(writableRoot, "hemmelig.md"), "# Hemmelig\n\nSkal ikke vises.\n", "utf8");
  // A work map on the first wiki (never marked or served on the slice), an
  // areas map on the writable one (never served), and the areas wiki itself.
  await writeFile(path.join(root, ".work-map.json"), JSON.stringify(WORK_MAP), "utf8");
  await writeFile(path.join(writableRoot, ".work-map.json"), JSON.stringify(AREAS_MAP), "utf8");
  areasRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-nais-areas-"));
  await mkdir(path.join(areasRoot, "sider"), { recursive: true });
  await writeFile(path.join(areasRoot, "sider/en.md"), "---\ntitle: Side en\n---\n\n# Side en\n\nEn fagside.\n", "utf8");
  await writeFile(path.join(areasRoot, ".work-map.json"), JSON.stringify(AREAS_MAP), "utf8");
  // The slim effort file beside a work-kind map the read slice never reads.
  effortsRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-nais-efforts-"));
  await mkdir(path.join(effortsRoot, "plans"), { recursive: true });
  await mkdir(path.join(effortsRoot, "archive"), { recursive: true });
  for (const [rel, title] of Object.entries(EFFORTS_PAGES)) {
    await writeFile(path.join(effortsRoot, rel), `---\ntitle: ${title}\n${EFFORTS_FM[rel] ?? ""}---\n\n# ${title}\n\nEn side.\n`, "utf8");
  }
  await writeFile(path.join(effortsRoot, ".efforts.json"), JSON.stringify(EFFORTS_FILE), "utf8");
  await writeFile(path.join(effortsRoot, ".work-map.json"), JSON.stringify({ ...WORK_MAP, wiki: EFFORTS_WIKI }), "utf8");
  answersRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-nais-answers-"));
  await mkdir(path.join(answersRoot, "plans"), { recursive: true });
  await writeFile(path.join(answersRoot, ANSWERS_REL), ANSWERS_PAGE, "utf8");
  // A dot directory: the wiki index never scans it.
  await mkdir(path.join(answersRoot, ".scanner"), { recursive: true });
  await writeFile(path.join(answersRoot, ".scanner", "stub.mjs"), SCANNER_STUB, "utf8");
  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  await sql.unsafe(readFileSync(path.join(REPO_ROOT, "db/migrations/082-wiki-answers.sql"), "utf8"));
  await sql`DELETE FROM wiki_answers WHERE wiki = ${ANSWERS_WIKI}`;

  boot(PORT, "user");
  boot(ADMIN_PORT, "admin");
  await Promise.all([waitUp(BASE), waitUp(ADMIN_BASE)]);
});

test.afterAll(async () => {
  for (const s of servers) s.kill("SIGTERM");
  if (root) await rm(root, { recursive: true, force: true });
  if (writableRoot) await rm(writableRoot, { recursive: true, force: true });
  if (botsDir) await rm(botsDir, { recursive: true, force: true });
  if (answersRoot) await rm(answersRoot, { recursive: true, force: true });
  if (areasRoot) await rm(areasRoot, { recursive: true, force: true });
  if (effortsRoot) await rm(effortsRoot, { recursive: true, force: true });
  if (sql) await sql`DELETE FROM wiki_answers WHERE wiki = ${ANSWERS_WIKI}`;
  await sql?.end();
});

/** Record every same-origin response that failed, and every console error. */
function watch(page: Page): { failed: string[]; errors: string[] } {
  const failed: string[] = [];
  const errors: string[] = [];
  page.on("response", (res) => {
    const u = new URL(res.url());
    if (u.origin === BASE && res.status() >= 400) failed.push(`${res.status()} ${res.request().method()} ${u.pathname}`);
  });
  page.on("console", (m) => {
    if (m.type() === "error" && !isCdnOutage(m)) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return { failed, errors };
}

/**
 * The interactive controls a reader may see under the read slice — each a READ
 * control (navigation, filters, view toggles, links into the reader or out to
 * the tracker). Deliberately NOT derived from `WIKI_READ_SLICE_HIDDEN_SELECTOR`:
 * a control that selector forgot must fail here, not pass by construction.
 */
const READER_CONTROLS = [
  // The rail: wiki picker, search, sort, facets, folds, pins (localStorage), resizer.
  "#wikiSelect",
  "#wikiSearch",
  "#wikiSort",
  "#wikiFiltersBtn",
  "#wikiOptionsBtn",
  "#wikiGroupFamilies",
  "[data-view-option-off]",
  "#wikiFolder",
  ".wiki-chip",
  ".wiki-pin",
  ".wiki-group-fold",
  ".wiki-fold-chip",
  "#wikiRailResizer",
  // The right pane's drag handle (localStorage only).
  "#wikiPaneResizer",
  // The breadcrumb: overview link, ⧉ Copy path, ⌖ Show in list, graph mode.
  "a.wiki-bc-wiki",
  "#wikiCopyPathBtn",
  "#wikiLocateBtn",
  "#wikiGraphToggle",
  // The start view's two tabs (Atlas is absent under the slice).
  '.wiki-tab[data-tab="hubs"]',
  '.wiki-tab[data-tab="timeline"]',
  // Graph mode (a `wiki-read` route): level, depth and the nodes, which open a
  // client-side card.
  "#wikiGraphLevel",
  "#wikiGraphDepth",
  "[data-graph-node]",
  "[data-graph-card-close]",
  "[data-graph-focus]",
  // The provenance strip: the Jira key narrows the list client-side, the line
  // opens the chain, ⧉ copies a session id, retry refetches the strip.
  "[data-prov-jira]",
  "[data-prov-toggle]",
  "[data-prov-retry]",
  "[data-sess-copy]",
  // Related work: the order toggle (localStorage) and the ▸ second hop, which
  // reads `/api/wiki/related` — a read-slice path.
  "[data-rel-order]",
  "[data-rel-hop]",
  // In-reader links, the embed's own tab (`/api/wiki/html`), and the rail tabs.
  "a.wiki-link",
  "a.embed-open",
  '.wiki-conn-tab[data-conntab="conn"]',
  ".wiki-pane-btn",
  // The report-block chrome: the line-ref toggle (localStorage) and the
  // historic pill (scrolls within the page).
  `.${LINE_REFS_TOGGLE_CLASS}`,
  `.${HISTORIC_PILL_CLASS}`,
  // The NextMoves lane pills (scroll within the page).
  `.${MOVES_PILL_CLASS}`,
  // The counted pills (scroll within the page), the lens switch (a class on
  // the article, localStorage), and the quiet header's «Mer» and «Om siden»
  // (each shows or hides a part of the page).
  `.${COUNT_PILL_CLASS}`,
  `.${LENS_SWITCH_CLASS} button`,
  `#${MORE_BTN_ID}`,
  `.${ABOUT_BTN_CLASS}`,
  // CaseBoard row links and Query id links (in-page anchors), and the Query
  // explorer's search box and uses chips (client-side filters).
  "a.cb-id",
  "a.query-id",
  // DecisionLog id chips (in-page anchors), and a <Question> card's id chip,
  // which links its DecisionLog item.
  "a.dl-id",
  "a.q-id",
  // A DecisionLog item's «mer» toggle in Overview (a class on the item), and
  // Overview's compact-list toggles (D41, D42): «Vis alle», a case's «mer»,
  // the `ok` group's «+ N til». Each toggles a class, no request.
  "button.dl-more",
  "button.dl-all",
  "button.cb-more",
  "button.cb-okmore",
  ".qx-search",
  ".qx-chip",
  // A mermaid diagram's ⤢ (opens a client-side <dialog>, no request) and its
  // body as a keyboard scroll stop while the drawing is wider than the column.
  ".diagram-expand",
  '.diagram-body[role="region"]',
  // Out to the tracker.
  'a[href^="https://"][target="_blank"]',
  // The Areas rail and pane (P6a): links into the reader (`?area=`, «Alle
  // områder», the area's pages), the window chips (localStorage) and an
  // epic's fold. «Uten meg» is not here: the slice serves no owner name.
  "[data-area-link]",
  "[data-areas-all]",
  "[data-area-window]",
  "a.wiki-ef-plink",
  "details[data-area-epic] > summary",
  // The rail's three tabs on a slim effort file (rail tabs slice 5): the tab
  // strip, «Collapse all», the rail lens and its help, an effort heading's fold, ⓘ (a client-side
  // popover) and «Open →» (the effort page), «Earlier in this effort»'s fold,
  // the Earlier tab's chips, Latest's jump to an effort and «show more», and
  // «elsewhere»'s link to another tab. Each reads the cached map or the
  // listing, or writes localStorage; none sends a request. The effort page's
  // breadcrumb and links into it.
  "[data-rail-tab]",
  "[data-rail-collapse]",
  // Effort mode's rail lens switch (localStorage) and its «?» help (a client-side popover).
  "[data-rail-lens]",
  "[data-rail-help]",
  ".wiki-effort-fold",
  "[data-effort-info]",
  "a.wiki-effort-open",
  ".wiki-earlier-in-fold",
  "[data-rail-earlier-chip]",
  "[data-rail-effort-jump]",
  "[data-latest-more]",
  "[data-rail-tab-go]",
  "a.wiki-ef-crumb",
  "a.wiki-ef-elink",
  "[data-effort-link]",
  "[data-series-go]",
  ".wiki-hc-line",
];

/** Every visible interactive element inside the reader that is on no allowlist
 *  entry, described well enough to decide whether to hide it or allow it. */
async function unexpectedControls(page: Page): Promise<string[]> {
  return page.evaluate((allow) => {
    const interactive = 'button, a[href], input, select, textarea, [role="button"], [tabindex]:not([tabindex="-1"])';
    const scope = document.querySelector(".wiki-layout") ?? document.body;
    return Array.from(scope.querySelectorAll<HTMLElement>(interactive))
      .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden")
      .filter((el) => !allow.some((sel) => el.matches(sel)))
      .map((el) => {
        const attrs = Array.from(el.attributes)
          .filter((a) => a.name !== "style")
          .map((a) => `${a.name}="${a.value.slice(0, 60)}"`)
          .join(" ");
        return `<${el.tagName.toLowerCase()} ${attrs}> ${(el.textContent ?? "").trim().slice(0, 40)}`;
      });
  }, READER_CONTROLS);
}

/** Every link or form target in the reader that names an `/api/` path outside
 *  the read slice. */
async function apiLinksOutsideSlice(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const slice = [
      "/api/wiki/pages",
      "/api/wiki/page",
      "/api/wiki/page/provenance",
      "/api/wiki/related",
      "/api/wiki/decision-chain",
      "/api/wiki/ref",
      "/api/wiki/html",
      "/api/wiki/graph",
      "/api/wiki/areas",
      "/api/wiki/efforts",
    ];
    return Array.from(document.querySelectorAll<HTMLElement>("a[href], iframe[src], form[action]"))
      .map((el) => el.getAttribute("href") ?? el.getAttribute("src") ?? el.getAttribute("action") ?? "")
      .filter((u) => {
        const p = new URL(u, location.href);
        return p.origin === location.origin && p.pathname.startsWith("/api/") && !slice.includes(p.pathname);
      });
  });
}

for (const scheme of ["light", "dark"] as const) {
  test(`a role-user renders the page in ${scheme} — Callout, mermaid, no dead controls`, async ({ browser }, info) => {
    const context = await browser.newContext({ colorScheme: scheme });
    await drawWithoutTheNet(context);
    const page = await context.newPage();
    const seen = watch(page);
    const answerRequests: string[] = [];
    page.on("request", (req) => {
      if (new URL(req.url()).pathname.startsWith("/api/wiki/answers")) answerRequests.push(req.url());
    });

    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(PAGE_REL)}`);
    await expect(page.locator(".callout-info .callout-title")).toHaveText("Merk");
    await expect(page.locator("#articleWrap")).toContainText("Blåbærsyltetøy på brødskiva");
    await expect(page.locator("#articleWrap svg").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#articleWrap svg").first()).toContainText("Søknad mottatt");
    // Role `user`'s header: its own two links (no quiz bank here) and nothing
    // of the operator's. ⇧M hides it, as the reading below wants the height.
    await expect(page.locator("header nav a")).toHaveText(["Wiki", "Chat"]);
    await page.keyboard.press("Shift+M");
    await expect(page.locator("body > header")).toBeHidden();
    // The rail's own read surface is there…
    await expect(page.locator(".wiki-conn-tab.active")).toHaveText("Connections");
    // …and the Ask tab, which reaches /api/wiki/ask, is not.
    await expect(page.locator('[data-conntab="ask"]')).toBeHidden();
    // Let lazy loaders (Similar, coverage footer) fire if anything would.
    await page.waitForTimeout(1_500);

    // The attachment's frame and the provenance strip rendered, so their
    // controls were on screen for the allowlist check below.
    await expect(page.locator("#articleWrap iframe").first()).toBeVisible();
    await expect(page.locator("[data-prov-toggle]")).toBeVisible();
    await expect(page.locator(`.${LINE_REFS_TOGGLE_CLASS}`)).toBeVisible();
    await expect(page.locator(`.${HISTORIC_PILL_CLASS}`)).toBeVisible();
    await expect(page.locator(".wiki-article .nm-lane.nm-you")).toBeVisible();
    await expect(page.locator(`.${MOVES_PILL_CLASS}-you`)).toHaveText("✋ Fag · 1");
    // The file-backed blocks rendered from their files, and the explorer's
    // controls are on screen for the allowlist check.
    await expect(page.locator(".wiki-article .cb-row#case-mel-1 a.cb-id")).toBeVisible();
    await expect(page.locator(".wiki-article td.dt-delta.dt-good")).toHaveText("✓ -116 (-87.9%)");
    await expect(page.locator(".wiki-article .qx-search")).toBeVisible();
    await expect(page.locator(".wiki-article .qx-chip")).toHaveCount(2);
    // The list wrappers rendered, so the id chips are on screen too.
    await expect(page.locator(".wiki-article section.tldr .tldr-label")).toHaveText("Kort fortalt");
    await expect(page.locator(".wiki-article section.gtl .gtl-date")).toHaveText(["2026-09-28", "29.09"]);
    await expect(page.locator(".wiki-article .dl-item#d1 a.dl-id")).toBeVisible();
    await expect(page.locator(".wiki-article .dl-item.dl-dim#d2")).toBeVisible();
    await expect(page.locator(".wiki-article .rc-count")).toHaveText("1 av 2 steg");
    // The personal ✋ surfaces are absent on a shared instance: the page's row
    // in the rail carries no flag, and the status row offers no chip.
    await expect(page.locator(`.wiki-list-item[data-relpath="${PAGE_REL}"]`)).toBeVisible();
    await expect(page.locator(".wiki-moves-flag")).toHaveCount(0);
    await expect(page.locator("#statusChips [data-waiting]")).toHaveCount(0);
    // The <Question> card is read-only: WIKI_ANSWER_WIKIS is unset, so the
    // page carries no answers flag and the client asks for nothing.
    await expect(page.locator(".wiki-article section.question")).toHaveAttribute("data-wiki-answerable", "false");
    await expect(page.locator(".wiki-article .q-composer, .wiki-article .q-answers, .wiki-article .q-edit")).toHaveCount(0);
    expect(answerRequests).toEqual([]);
    expect(await unexpectedControls(page)).toEqual([]);
    expect(await apiLinksOutsideSlice(page)).toEqual([]);
    // In Overview a two-sentence decision carries the «mer» toggle, which
    // meets the allowlist too.
    await page.locator(`.${LENS_SWITCH_CLASS} button[data-lens="overview"]`).click();
    await expect(page.locator(".wiki-article .dl-item#d1 button.dl-more")).toBeVisible();
    expect(await unexpectedControls(page)).toEqual([]);
    // Open the provenance chain: its rows carry controls of their own.
    // Overview hides the cost line and its chain, so open it in All.
    await page.locator(`.${LENS_SWITCH_CLASS} button[data-lens="all"]`).click();
    await page.locator("[data-prov-toggle]").click();
    await expect(page.locator("#wikiProvChain")).toBeVisible();
    expect(await unexpectedControls(page)).toEqual([]);
    // The mermaid ⤢ is a live read control here: it opens the full-window
    // copy client-side, and the close button returns.
    await page.locator("#articleWrap .diagram-expand").first().click();
    await expect(page.locator("dialog.diagram-dialog svg")).toContainText("Søknad mottatt");
    await page.locator(".diagram-dialog-close").click();
    await expect(page.locator("dialog.diagram-dialog")).toBeHidden();
    expect(seen.failed).toEqual([]);
    expect(seen.errors).toEqual([]);
    // The scheme actually applied: the body background follows it.
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const [r = 0, g = 0, b = 0] = (bg.match(/\d+/g) ?? []).map(Number);
    const luminance = (r + g + b) / 3;
    expect(scheme === "dark" ? luminance < 100 : luminance > 150, `body background ${bg}`).toBe(true);

    await info.attach(`reader-${scheme}.png`, { body: await page.screenshot(), contentType: "image/png" });

    // Graph mode is in the slice on a tracker wiki: it answers, and its own
    // controls are read controls too.
    await page.locator("#wikiGraphToggle").click();
    await expect(page.locator("#wikiGraphToggle")).toHaveAttribute("aria-pressed", "true");
    await page.locator('[data-graph-node^="issue:"]').first().click();
    await page.waitForTimeout(1_000);
    const graphControls = await unexpectedControls(page);
    // Re-rooting refetches the graph: still inside the slice.
    await page.locator("[data-graph-focus]").first().click();
    await page.waitForTimeout(1_000);
    expect(seen.failed).toEqual([]);
    expect(seen.errors).toEqual([]);
    expect(graphControls).toEqual([]);
    await context.close();
  });
}

test("a role-user opens Related work's second hop — a read-slice GET, no page or attachment of the open one", async ({ page }) => {
  const seen = watch(page);
  const hops: number[] = [];
  page.on("response", (res) => {
    if (new URL(res.url()).pathname === "/api/wiki/related") hops.push(res.status());
  });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(PAGE_REL)}`);
  const row = page.locator(".wiki-conn-item.wiki-conn-related", { hasText: "Annen side" });
  await expect(row).toBeVisible();
  await row.locator("[data-rel-hop]").click();
  const hopRows = page.locator(".wiki-rel-hop-row");
  // `annen-side` links back to the open page and on to `andre-del`: the hop
  // holds `andre-del` and never the page that is open, nor its attachment.
  await expect(hopRows).toHaveText([/Andre del/]);
  const hopBody = page.locator('.wiki-rel-hop-body[data-rel-hop-for="annen-side.md"]');
  await expect(hopBody).toContainText("Related to Annen side");
  await expect(hopBody).not.toContainText("Testside");
  await expect(hopBody).not.toContainText("Kart");
  expect(hops).toEqual([200]);
  // The ▸ is a reader control; nothing in the open hop is an unexpected one.
  expect(await unexpectedControls(page)).toEqual([]);
  expect(seen.failed).toEqual([]);
  expect(seen.errors).toEqual([]);
});

test("the overview makes no request outside the read slice, and has no Atlas tab — even linked", async ({ page }) => {
  const seen = watch(page);
  const paths: string[] = [];
  page.on("request", (req) => {
    const u = new URL(req.url());
    if (u.origin === BASE) paths.push(u.pathname);
  });

  await page.goto(`${BASE}/wiki?wiki=${WIKI}&view=atlas`);
  await expect(page.locator(".wiki-tab.active")).toHaveText("Hubs");
  await expect(page.locator('.wiki-tab[data-tab="atlas"]')).toHaveCount(0);
  await page.waitForTimeout(1_500);

  expect(paths.filter((p) => p.startsWith("/api/wiki/") && p !== "/api/wiki/pages")).toEqual([]);
  expect(await unexpectedControls(page)).toEqual([]);
  expect(seen.failed).toEqual([]);
  expect(seen.errors).toEqual([]);
});

test("the find palette ranks locally and never asks for the Everywhere section", async ({ page }) => {
  const seen = watch(page);
  const paths: string[] = [];
  page.on("request", (req) => {
    const u = new URL(req.url());
    if (u.origin === BASE) paths.push(u.pathname);
  });
  // Kept by a browser that has been on a muninn with more: here only the open wiki's page is a row, and nothing is asked about it.
  const kept = [{ page: { title: "Elsewhere", type: "plan", relPath: "plans/x.mdx", wiki: "another" } }, { own: { href: "/traces", label: "Traces" } }, { page: { title: "Kept here", type: "plan", relPath: "plans/kept.mdx", wiki: WIKI } }];
  await page.addInitScript(([k, v]) => { try { localStorage.setItem(k!, v!); } catch { /* a framed page has none */ } }, [FIND_LAST_KEY, JSON.stringify(kept)]);
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(PAGE_REL)}`);
  await expect(page.locator("#wikiList .wiki-list-item").first()).toBeVisible();
  await page.locator("body").press("/");
  await expect(page.locator("#wikiFindSide h3")).toHaveText("Kept here");
  await expect(page.locator("#wikiFindList .wiki-find-row")).toHaveCount(1);
  await page.locator("#wikiFindInput").fill("annen side");
  await expect(page.locator("#wikiFindList .wiki-find-row").first()).toBeVisible();
  // Past the Everywhere debounce, with margin: a fetch would have been sent by
  // now. The request listener above is the assertion; the wait only bounds it.
  await page.waitForTimeout(FIND_EVERY_DEBOUNCE_MS * 3);
  expect(paths).not.toContain("/api/wiki/find-everywhere");
  // Nor is there the header's button, or anything of the box on the other pages.
  await expect(page.locator("#navFind")).toHaveCount(0);
  expect(paths.filter((p) => /find-(names|box|card)/.test(p))).toEqual([]);
  await expect(page.locator("#wikiFindEvery")).toBeEmpty();
  expect(seen.failed).toEqual([]);
  expect(seen.errors).toEqual([]);
});

test("P6a: an areas wiki with no reader config shows Areas from the listing's marker, with no «Uten meg»", async ({ page }) => {
  const seen = watch(page);
  const areasGets: number[] = [];
  page.on("response", (res) => {
    if (new URL(res.url()).pathname === "/api/wiki/areas") areasGets.push(res.status());
  });
  await page.goto(`${BASE}/wiki?wiki=${AREAS_WIKI}`);
  await expect(page.locator('#wikiList a.wiki-area-card[data-area-link]')).toHaveCount(2);
  await expect(page.locator('#wikiList [data-area-link="alfa"]')).toContainText("Område alfa");
  await page.locator('#wikiList [data-area-link="alfa"]').click();
  await expect(page.locator("#articleWrap h1")).toHaveText("Område alfa");
  // The issue with no assignee is shown, not hidden as «mine».
  await page.locator('#articleWrap details[data-area-epic="DEMO-100"] > summary').click();
  await expect(page.locator('#articleWrap details[data-area-epic="DEMO-100"]')).toContainText("DEMO-2");
  await expect(page.locator("[data-area-without-me]")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("Uten meg");
  expect(areasGets.length).toBeGreaterThan(0);
  expect(areasGets.every((s) => s === 200)).toBe(true);
  expect(await unexpectedControls(page)).toEqual([]);
  expect(await apiLinksOutsideSlice(page)).toEqual([]);
  expect(seen.failed).toEqual([]);
  expect(seen.errors).toEqual([]);
});

test("slice 5: a slim effort file draws the three tabs, the tree, the head card and the effort page, with nothing made up", async ({ page }) => {
  const seen = watch(page);
  const workMapRequests: string[] = [];
  const effortGets: number[] = [];
  page.on("request", (req) => {
    const p = new URL(req.url()).pathname;
    if (p.startsWith("/api/wiki/work-map")) workMapRequests.push(p);
  });
  page.on("response", (res) => {
    if (new URL(res.url()).pathname === "/api/wiki/efforts") effortGets.push(res.status());
  });
  await page.goto(`${BASE}/wiki?wiki=${EFFORTS_WIKI}&relPath=${encodeURIComponent("plans/harbour-c.mdx")}`);
  // The tabs, from the listing's slim marker.
  await expect(page.locator("[data-rail-tab]")).toHaveCount(3);
  await expect(page.locator('[data-rail-tab="efforts"]')).toHaveAttribute("aria-selected", "true");
  const efforts = page.locator("#wikiList [data-effort-info]");
  await expect(efforts).toHaveCount(2);
  await expect(page.locator('#wikiList [data-effort-info="harbour"]')).toBeVisible();
  await expect(page.locator('#wikiList [data-effort-info="lighthouse"]')).toBeVisible();
  // No effort heading carries an age: a page's time here is its upload time.
  await expect(page.locator(HEADING_AGE)).toHaveCount(0);
  // The tree: harbour-c hangs under harbour, its edge moved past the unpublished page.
  await expect(page.locator('#wikiList .wiki-list-item[data-relpath="plans/harbour-c.mdx"]')).toHaveAttribute("data-tree-level", "1");
  await expect(page.locator('#wikiList .wiki-list-item[data-relpath="plans/harbour.mdx"]')).toHaveAttribute("data-tree-level", "0");
  // The head card on the article: the effort's name and the pages, no activity, no run time.
  const card = page.locator(".wiki-effort-card");
  await expect(card).toContainText("Havnearbeid");
  await card.locator(".wiki-hc-line").click();
  await expect(card.locator('[data-series-go="plans/harbour.mdx"]')).toBeVisible();
  const cardText = (await card.textContent()) ?? "";
  expect(MADE_UP.filter((re) => re.test(cardText)).map(String)).toEqual([]);
  await expect(card.locator(".wiki-hc-spark, .wiki-ef-strip")).toHaveCount(0);
  expect(await unexpectedControls(page)).toEqual([]);

  // The Earlier tab: the earlier effort with its day, the loose page in no effort.
  await page.locator('[data-rail-tab="earlier"]').click();
  await expect(page.locator('#wikiList [data-effort-info="pier"]')).toBeVisible();
  await expect(page.locator("#wikiList")).toContainText("Bryggearbeid");
  await expect(page.locator(HEADING_AGE)).toHaveCount(0);
  await expect(page.locator("[data-rail-earlier-chip]").first()).toBeVisible();
  // The proposed jetty is dated by its file day, not its upload time: finished, no open end.
  await expect(page.locator('[data-rail-earlier-chip="open"] .wiki-rail-tab-n')).toHaveText("0");
  await expect(page.locator('[data-rail-earlier-chip="finished"] .wiki-rail-tab-n')).toHaveText("2");
  await page.locator('[data-rail-earlier-chip="none"]').click();
  await expect(page.locator('#wikiList .wiki-list-item[data-relpath="plans/loose.mdx"]')).toBeVisible();
  expect(await unexpectedControls(page)).toEqual([]);
  await page.locator('[data-rail-earlier-chip="all"]').click();
  await page.locator('[data-rail-tab="latest"]').click();
  await expect(page.locator('[data-rail-tab="latest"]')).toHaveAttribute("aria-selected", "true");
  // «Not in an effort yet» is never drawn: the mirror gives no git times.
  await expect(page.locator("#wikiList")).not.toContainText("Not in an effort yet");
  expect(await unexpectedControls(page)).toEqual([]);

  // The effort page, from the heading's link.
  await page.locator('[data-rail-tab="efforts"]').click();
  // «Open →» shows on hover or focus: reach it as a keyboard reader does.
  await page.locator('#wikiList a.wiki-effort-open[data-effort-link="harbour"]').focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#wikiEffortPage h1")).toHaveText("Havnearbeid");
  await expect(page.locator("#wikiEffortPage .wiki-ef-page")).toHaveCount(2);
  await expect(page.locator('#wikiEffortPage .wiki-ef-page[data-depth="1"]')).toContainText("Havnerapport");
  const effortText = `${await page.locator("#wikiEffortPage").textContent()} ${await page.locator("#connBody").textContent()}`;
  expect(MADE_UP.filter((re) => re.test(effortText)).map(String)).toEqual([]);
  await expect(page.locator("#wikiEffortPage .wiki-ef-strip")).toHaveCount(0);
  expect(await unexpectedControls(page)).toEqual([]);
  // The earlier effort's page: «earlier» and the file's day.
  await page.goto(`${BASE}/wiki?wiki=${EFFORTS_WIKI}&effort=pier`);
  await expect(page.locator("#wikiEffortPage h1")).toHaveText("Bryggearbeid");
  await expect(page.locator("#wikiEffortPage")).toContainText("last worked on 2026-03-02");
  await expect(page.locator('#wikiEffortPage .wiki-ef-page[data-depth="1"]')).toContainText("Bryggerapport");
  // Its own day, the file's `lastWork`, is the one «last worked on» it may print.
  const earlierHtml = `${await page.locator("#wikiEffortPage").innerHTML()} ${await page.locator("#connBody").innerHTML()}`;
  expect(slimNeverInHtml(withoutEarlierDay(earlierHtml, "2026-03-02"))).toEqual([]);

  expect(effortGets.length).toBeGreaterThan(0);
  expect(effortGets.every((st) => st === 200)).toBe(true);
  // The Your work card's three requests (/api/wiki/work-map, /checks, /refresh) are never sent.
  expect(workMapRequests).toEqual([]);
  expect(await apiLinksOutsideSlice(page)).toEqual([]);
  expect(seen.failed).toEqual([]);
  expect(seen.errors).toEqual([]);
});

test("slice 5: a wiki with no effort file keeps today's rail — no tabs, no efforts GET", async ({ page }) => {
  const seen = watch(page);
  const effortGets: string[] = [];
  page.on("request", (req) => {
    const p = new URL(req.url()).pathname;
    if (p === "/api/wiki/efforts" || p.startsWith("/api/wiki/work-map")) effortGets.push(p);
  });
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(PAGE_REL)}`);
  await expect(page.locator(`#wikiList .wiki-list-item[data-relpath="${PAGE_REL}"]`)).toBeVisible();
  await page.waitForTimeout(1_000);
  await expect(page.locator("[data-rail-tab]")).toHaveCount(0);
  await expect(page.locator(".wiki-effort-card")).toHaveCount(0);
  expect(effortGets).toEqual([]);
  expect(seen.failed).toEqual([]);
  expect(seen.errors).toEqual([]);
});

// ---- the zone rows, both roles, through the proxy path -------------------

/** A forwarding header takes a request out of the loopback bypass, so the
 *  token and `MUNINN_LOCAL_ROLE` decide the role — as through the pod's proxy. */
const VIA_PROXY = { "x-forwarded-for": "203.0.113.9", "x-muninn-token": SECRET };
const ZONE_REFUSAL = { error: "forbidden", reason: "admin-only route" };
const Q = `wiki=${WIKI}`;

/** Every read-slice path, each with parameters that make it answer 200. */
const READS = [
  `/wiki?${Q}`,
  `/api/wiki/pages?${Q}`,
  `/api/wiki/page?${Q}&relPath=${encodeURIComponent(PAGE_REL)}`,
  `/api/wiki/page/provenance?${Q}&relPath=${encodeURIComponent(PAGE_REL)}`,
  `/api/wiki/related?${Q}&relPath=annen-side.md&exclude=${encodeURIComponent(PAGE_REL)}`,
  `/api/wiki/decision-chain?${Q}&relPath=${encodeURIComponent(PAGE_REL)}`,
  `/api/wiki/ref?${Q}&relPath=${encodeURIComponent(PAGE_REL)}&ids=D1`,
  `/api/wiki/html?${Q}&relPath=plans/testside.html`,
  `/api/wiki/graph?${Q}&scope=wiki&level=1&depth=0`,
  `/api/wiki/areas?wiki=${AREAS_WIKI}`,
  `/api/wiki/efforts?wiki=${EFFORTS_WIKI}`,
];
const TOOL_GETS = [`/api/wiki/explain?${Q}`, `/api/wiki/ask?${Q}`, `/api/wiki/factcheck?${Q}`, `/api/wiki/similar?${Q}`];
const TOOL_POSTS = [
  "/api/wiki/provenance/stamp",
  "/api/wiki/series",
  "/api/wiki/share",
  "/api/wiki/walkthrough",
  "/api/wiki/remember",
  "/api/wiki/factcheck/append",
  "/api/wiki/ask/chat",
];

async function probe(base: string, p: string, method: "GET" | "POST" = "GET") {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: method === "POST" ? { ...VIA_PROXY, "content-type": "application/json" } : VIA_PROXY,
    ...(method === "POST" ? { body: "{}" } : {}),
    redirect: "manual",
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* HTML */
  }
  return { status: res.status, body, text };
}

test.describe("zone rows under nais — role `user`", () => {
  test("GET / lands on the wiki, not the chat", async () => {
    const res = await fetch(`${BASE}/`, { headers: VIA_PROXY, redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/wiki");
  });

  test("every read-slice path passes the zone and answers 200", async () => {
    for (const p of READS) {
      expect(`${p} → ${(await probe(BASE, p)).status}`).toBe(`${p} → 200`);
    }
  });

  test("a POST to a read-slice path is the zone's 403", async () => {
    for (const p of ["/api/wiki/pages", "/api/wiki/page"]) {
      const r = await probe(BASE, p, "POST");
      expect(`${p} → ${r.status}`).toBe(`${p} → 403`);
      expect(r.body).toEqual(ZONE_REFUSAL);
    }
  });

  test("Explain, Ask, Stamp and the wiki writes are the zone's 403", async () => {
    for (const p of TOOL_GETS) {
      const r = await probe(BASE, p);
      expect(`GET ${p} → ${r.status}`).toBe(`GET ${p} → 403`);
      expect(r.body).toEqual(ZONE_REFUSAL);
    }
    for (const p of TOOL_POSTS) {
      const r = await probe(BASE, p, "POST");
      expect(`POST ${p} → ${r.status}`).toBe(`POST ${p} → 403`);
      expect(r.body).toEqual(ZONE_REFUSAL);
    }
  });

  test("P6a: the areas GET serves an areas map without «Without me»; a work map is neither marked nor served", async () => {
    const areas = await probe(BASE, `/api/wiki/areas?wiki=${AREAS_WIKI}`);
    expect(areas.status).toBe(200);
    const body = areas.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["jiraBrowseUrl", "map"]);
    expect((body.map as { areas: { id: string }[] }).areas.map((a) => a.id)).toEqual(["alfa", "beta"]);
    expect(((await probe(BASE, `/api/wiki/pages?wiki=${AREAS_WIKI}`)).body as Record<string, unknown>).workMap).toEqual({ runAt: AREAS_MAP.runAtMs, kind: "areas" });
    const work = await probe(BASE, `/api/wiki/areas?${Q}`);
    expect(work.body).toEqual({ map: null, jiraBrowseUrl: null });
    expect(work.text).not.toContain("WORK-MAP-MARKER");
    expect("workMap" in ((await probe(BASE, `/api/wiki/pages?${Q}`)).body as Record<string, unknown>)).toBe(false);
    // The writable wiki's areas map is not served, and the work-map routes stay admin.
    expect((await probe(BASE, `/api/wiki/areas?wiki=${WRITABLE}`)).status).toBe(404);
    for (const p of [`/api/wiki/work-map?${Q}`, `/api/wiki/work-map/checks?${Q}`]) {
      const r = await probe(BASE, p);
      expect(`${p} → ${r.status}`).toBe(`${p} → 403`);
    }
    expect((await probe(BASE, `/api/wiki/areas?wiki=${AREAS_WIKI}`, "POST")).status).toBe(403);
  });

  test("slice 5: the slim marker and GET /api/wiki/efforts in the work-map GET's shape; a work map beside it is never served", async () => {
    const listing = (await probe(BASE, `/api/wiki/pages?wiki=${EFFORTS_WIKI}`)).body as { workMap?: Record<string, unknown> };
    expect(listing.workMap).toMatchObject({ runAt: EFFORTS_RUN, slim: true });
    expect(typeof listing.workMap!.earlierAt).toBe("number");
    const got = await probe(BASE, `/api/wiki/efforts?wiki=${EFFORTS_WIKI}`);
    expect(got.status).toBe(200);
    const body = got.body as { map: { efforts: { id: string; oneLine: string; confidence: number; daily: unknown[] }[]; needsYou: unknown[] }; earlier: { entries: { id: string; lastWork?: string }[] }; organizable: boolean };
    expect(body.organizable).toBe(false);
    expect(body.map.efforts.map((e) => e.id)).toEqual(["harbour", "lighthouse"]);
    expect(body.map.efforts.every((e) => e.oneLine === "" && e.confidence === 0 && e.daily.length === 0)).toBe(true);
    expect(body.earlier.entries).toMatchObject([{ id: "pier", lastWork: "2026-03-02" }, { id: "jetty", lastWork: "2026-03-01" }]);
    expect(got.text).not.toContain("WORK-MAP-MARKER");
    // The areas wiki's marker wins and its efforts GET serves no map; the writable wiki is not served.
    expect(((await probe(BASE, `/api/wiki/efforts?wiki=${AREAS_WIKI}`)).body as { map: unknown }).map).toBeNull();
    expect((await probe(BASE, `/api/wiki/efforts?wiki=${WRITABLE}`)).status).toBe(404);
    expect((await probe(BASE, `/api/wiki/efforts?wiki=${EFFORTS_WIKI}`, "POST")).status).toBe(403);
  });

  test("the writable wiki is not served, and the picker does not list it", async () => {
    const page = await probe(BASE, `/api/wiki/page?wiki=${WRITABLE}&name=hemmelig`);
    expect(page.status).toBe(404);
    const html = (await probe(BASE, "/wiki")).text;
    expect(html).toContain(WIKI);
    expect(html).not.toContain(WRITABLE);
  });
});

test.describe("zone rows under nais — role `admin`", () => {
  test("every read-slice path answers 200", async () => {
    for (const p of READS) {
      expect(`${p} → ${(await probe(ADMIN_BASE, p)).status}`).toBe(`${p} → 200`);
    }
  });

  test("the tool routes pass the zone and meet no handler — absent, not denied", async () => {
    for (const p of TOOL_GETS) {
      const r = await probe(ADMIN_BASE, p);
      expect(`GET ${p} → ${r.status}`).toBe(`GET ${p} → 404`);
      expect(r.body).not.toEqual(ZONE_REFUSAL);
    }
    for (const p of TOOL_POSTS) {
      const r = await probe(ADMIN_BASE, p, "POST");
      expect(`POST ${p} → ${r.status}`).toBe(`POST ${p} → 404`);
    }
  });

  test("the writable wiki is not served to an admin either", async () => {
    expect((await probe(ADMIN_BASE, `/api/wiki/page?wiki=${WRITABLE}&name=hemmelig`)).status).toBe(404);
  });
});

// ---- answer cards PR 5: the read slice's one write ------------------------

const ANSWERS = "/api/wiki/answers";
const ANSWERS_Q = `${ANSWERS}?wiki=${ANSWERS_WIKI}&relPath=${encodeURIComponent(ANSWERS_REL)}`;
const answerBody = (body: string) => ({ wiki: ANSWERS_WIKI, relPath: ANSWERS_REL, questionId: "S1", choice: "Ja", body });

async function send(base: string, method: string, p: string, body?: unknown) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { ...VIA_PROXY, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json: json as Record<string, unknown> | null };
}

test.describe("answers under nais — role `user`", () => {
  test("GET and POST /api/wiki/answers pass the zone; the scanner refuses its marker", async () => {
    expect((await send(BASE, "GET", ANSWERS_Q)).status).toBe(200);
    expect((await send(BASE, "HEAD", ANSWERS_Q)).status).toBe(200);
    // The refusal first: once this identity has a live answer to S1, a second
    // new answer is 409 already_answered before the scanner runs.
    const refused = await send(BASE, "POST", ANSWERS, answerBody(`med ${SCANNER_MARKER}`));
    expect(refused.status).toBe(422);
    expect(refused.json!.reasons).toEqual(["stub marker"]);
    const saved = await send(BASE, "POST", ANSWERS, answerBody("Ja, fra en kollega."));
    expect(saved.status).toBe(201);
  });

  test("every other method on the path, and export, confirm and redact, are the zone's 403", async () => {
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const r = await send(BASE, method, ANSWERS, {});
      expect(`${method} → ${r.status}`).toBe(`${method} → 403`);
      expect(r.json).toEqual(ZONE_REFUSAL);
    }
    const id = "00000000-0000-4000-8000-000000000000";
    for (const [method, p, body] of [
      ["GET", `${ANSWERS}/export?wiki=${ANSWERS_WIKI}&relPath=${encodeURIComponent(ANSWERS_REL)}`, undefined],
      ["POST", `${ANSWERS}/export/confirm`, { wiki: ANSWERS_WIKI, relPath: ANSWERS_REL, rows: [[id, 1]] }],
      ["POST", `${ANSWERS}/redact`, { answerId: id }],
    ] as const) {
      const r = await send(BASE, method, p, body);
      expect(`${method} ${p} → ${r.status}`).toBe(`${method} ${p} → 403`);
      expect(r.json).toEqual(ZONE_REFUSAL);
    }
  });
});

test.describe("answers under nais — role `admin`", () => {
  test("export, confirm and redact pass the zone and answer", async () => {
    const exp = await send(ADMIN_BASE, "GET", `${ANSWERS}/export?wiki=${ANSWERS_WIKI}&relPath=${encodeURIComponent(ANSWERS_REL)}`);
    expect(exp.status).toBe(200);
    const rows = exp.json!.rows as [string, number][];
    expect(rows.length).toBeGreaterThan(0);
    const confirm = await send(ADMIN_BASE, "POST", `${ANSWERS}/export/confirm`, { wiki: ANSWERS_WIKI, relPath: ANSWERS_REL, rows });
    expect(confirm.status).toBe(200);
    const redact = await send(ADMIN_BASE, "POST", `${ANSWERS}/redact`, { answerId: rows[0]![0] });
    expect(redact.status).toBe(200);
    expect(redact.json!.redacted).toBe(true);
  });
});
