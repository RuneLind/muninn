/**
 * /wiki reader — Connections + Link, end to end (plan "Tracker links in the
 * wiki reader", PR 3).
 *
 * Three temp wikis in ONE muninn, invented pages and synthetic keys (project
 * `DEMO`, host `example.invalid`) because muninn is a public repo:
 *
 *   - `e2e-conn` declares a `trackers` block and is a stamp root, so its pages
 *     get Connections rows, status, coverage, cost, Draft plan and Link;
 *   - `e2e-conn-plain` declares none and carries one stamped `jira:` page — the
 *     control for the rule that a wiki with no tracker renders today's facet
 *     and strip chips, and no pills, no section and no Link;
 *   - `e2e-conn-ro` declares a tracker but is registered read-only
 *     (`WIKI_READONLY_ROOTS`) while still a stamp root: no Link, and the POST
 *     answers 403.
 *
 * ONE `node:http` stub plays huginn's `jira-issues` listing (with issue fields)
 * and claude-usage (`/api/jira` plus what the strip already calls). The stamper
 * is a stub shell script that does to the `jira:` line what the real CLI does
 * — append to an inline list, create the line, refuse a scalar — and prints the
 * CLI's one-line `--report`. No model call: the Draft plan dialog is opened,
 * never sent.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { SETTLED_CREATED_LINE, settleWikiMtimes } from "./settled-wiki.ts";
import { paintedContrast } from "./contrast.ts";

const PORT = e2ePort("wiki-tracker-connections");
const STUB_PORT = e2ePort("wiki-tracker-connections/stub");
const BASE = `http://127.0.0.1:${PORT}`;
const WIKI = "e2e-conn";
const WIKI_PLAIN = "e2e-conn-plain";
const WIKI_RO = "e2e-conn-ro";
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const READER_CONFIG = JSON.stringify({
  typeMap: { plans: "plan" },
  trackers: [
    {
      id: "jira",
      projects: ["DEMO", "OTHER"],
      hosts: ["example.invalid"],
      frontmatterKeys: ["issue"],
      planTitle: "plan(er|en)?(?!\\p{L})",
      planTitleExclude: "testplan|review av",
      createdMarkers: ["opprettet", "created"],
      statusMap: { "Til Utvikle": "todo", Ferdig: "done", "Akseptanse test": "review" },
      // The ledger records mentions only for the projects it tracks; OTHER is not one.
      ledgerProjects: ["DEMO"],
    },
  ],
});

const url = (k: string) => `https://example.invalid/browse/${k}`;
const md = (fm: string[], body: string) => ["---", ...fm, SETTLED_CREATED_LINE, "---", "", body, ""].join("\n");

const ANCHOR = "archive/2026-01-10-rotaarsak.mdx";
const ANCHOR_LINE =
  "Status: ferdig 2026-01-05 · grunnlag: kjørt 22.09 (**12 rader**) · Jira opprettet: " +
  `[DEMO-101](${url("DEMO-101")}) (A1 grunnfeil), ` +
  `[DEMO-102](${url("DEMO-102")}) (A2 følgefeil) og ` +
  `[DEMO-103](${url("DEMO-103")}) (B) · neste steg: A2.`;
const INFERRED = "notes/inferred-only.md";
const SCALAR = "notes/scalar.md";
const STAMPED = "notes/stamped.md";
const EXPLAINER = "explainers/forklaring.html";
const STEM_PLAN = "plans/2026-01-11-demo-160-plan.md";
const ISSUE_PLAN = "plans/utrulling.md";
const PLAN_A = "plans/arbeidsplan.md";
const PLAN_B = "plans/kjoreplan.md";
const ORA = "notes/ora.md";
const LINKED = "notes/linked-only.md";
/** Every Link-all relation (declared, created, title, stem) plus a tag, a link
 *  and a mention, and one key in each status category. */
const LINK_ALL = "notes/demo-205-samleside.md";
const PLAN_C = "plans/samleplan.md";
/** The stub stamper sleeps on these (their path says `treg`), so a Link is
 *  still in flight while the spec looks. */
const SLOW = "notes/treg.md";
const SLOW_BACK = "notes/treg-igjen.md";
const FOCUS = "notes/fokus.md";
/** Where the hostile POSTs aim — a page of its own, so a spawn that should
 *  not happen cannot damage a page another case reads. */
const HOSTILE = "notes/hostile.md";
/** Fix round 2: a focused key anchor survives the deferred redraw. */
const FOCUS_ANCHOR = "notes/fokus-anker.md";
/** Slow (`treg`), so a Link is still in flight while focus moves to Draft plan. */
const FOCUS_DRAFT = "notes/treg-fokus.md";
/** A link-only key, so a Link adds it to the Jira facet. */
const FACET = "notes/fasett.md";
/** Rewritten on disk mid-spec to carry no key; the `sessions:` line keeps its
 *  provenance block, so the deferred answer arrives WITHOUT `issues`. */
const EMPTIED = "notes/toemt.md";
/** Slow, so the spec can stamp the second key by hand while Link all's first
 *  POST is still in flight. */
const SKIP = "notes/treg-hopp.md";

const PAGES: Record<string, string> = {
  [ANCHOR]: md(
    [
      "title: Hvorfor mangler radene metadata?",
      "tags: [demo-api, demo-120, demo-121]",
      "sessions: [claude-code:00000000-0000-4000-8000-000000000031]",
    ],
    `# Hvorfor mangler radene metadata?\n\n${ANCHOR_LINE}\n\nSe også DEMO-122 for bakgrunn.`,
  ),
  [INFERRED]: md(["title: DEMO-130 og DEMO-131 — notater (OTHER-7)"], "# Notater\n\nIngen proveniens her."),
  [SCALAR]: md(["title: Skalar", "tags: [demo-142]", "jira: DEMO-140 (kilde), ny sak under epic DEMO-141"], "# Skalar"),
  [STAMPED]: md(["title: Stemplet", "jira: [DEMO-180]"], "# Stemplet"),
  [STEM_PLAN]: md(["title: Utrulling av ny kø", "type: plan"], "# Plan\n\nIngen nøkkel i teksten."),
  [ISSUE_PLAN]: md(["title: Utrullingsplan", "type: plan", "issue: DEMO-170"], "# Utrullingsplan"),
  [PLAN_A]: md(["title: DEMO-101 — arbeidsplan", "type: plan"], "# Arbeidsplan"),
  [PLAN_B]: md(["title: Kjøreplan for utrulling", "type: plan", "tags: [demo-121]"], "# Kjøreplan"),
  [ORA]: md(["title: Fallgruve (ORA-01407) på SAK-4711", "tags: [demo-api]"], "# Fallgruve"),
  [LINKED]: md(["title: Lenket side"], `# Lenket side\n\nEpic: [DEMO-190](${url("DEMO-190")}).`),
  [LINK_ALL]: md(
    ["title: DEMO-201 samleside", "issue: DEMO-202", "tags: [demo-206]"],
    `# Samleside\n\nJira opprettet: [DEMO-203](${url("DEMO-203")}). Epic: [DEMO-207](${url("DEMO-207")}).\n\nSe også DEMO-208.`,
  ),
  [PLAN_C]: md(["title: Samleplan", "type: plan", "issue: DEMO-203"], "# Samleplan"),
  [SLOW]: md(["title: DEMO-211 og DEMO-212 treg"], `# Treg\n\nEpic: [DEMO-213](${url("DEMO-213")}).`),
  [SLOW_BACK]: md(["title: DEMO-221 treg igjen"], "# Treg igjen"),
  [FOCUS]: md(["title: DEMO-231 og DEMO-232 fokus"], "# Fokus"),
  [HOSTILE]: md(["title: DEMO-241 mål"], "# Mål"),
  [FOCUS_ANCHOR]: md(["title: DEMO-251 og DEMO-252 anker"], "# Anker"),
  [FOCUS_DRAFT]: md(["title: DEMO-261 og DEMO-262 treg fokus"], "# Treg fokus"),
  [FACET]: md(["title: Fasett"], `# Fasett\n\nEpic: [DEMO-271](${url("DEMO-271")}).`),
  [EMPTIED]: md(
    ["title: DEMO-281 tømt", "sessions: [claude-code:00000000-0000-4000-8000-000000000081]"],
    "# Tømt",
  ),
  [SKIP]: md(["title: DEMO-291 og DEMO-292 treg hopp"], "# Treg hopp"),
  [EXPLAINER]:
    "<!doctype html><html><head><title>DEMO-150 forklart</title></head>" +
    `<body><a href="${url("DEMO-199")}">DEMO-199</a></body></html>`,
};

/** huginn's `jira-issues` listing, with issue fields. */
const ISSUES: Record<string, { title: string; status: string; updated: string }> = {
  "DEMO-101": { title: "Grunnfeilen", status: "Akseptanse test", updated: "2026-01-04T10:00:00.000+0100" },
  "DEMO-102": { title: "Følgefeilen", status: "Til Utvikle", updated: "2026-01-02T03:04:05.000+0100" },
  "DEMO-103": { title: "Opprydding", status: "Ferdig", updated: "2026-01-03T09:00:00.000+0100" },
  "DEMO-120": { title: "Tag en", status: "Ferdig", updated: "2025-12-01T09:00:00.000+0100" },
  "DEMO-121": { title: "Tag to", status: "Til Utvikle", updated: "2025-12-02T09:00:00.000+0100" },
  "DEMO-130": { title: "Notat en", status: "Til Utvikle", updated: "2025-11-01T09:00:00.000+0100" },
  // One key per status category (DEMO-206 is absent: "not in huginn").
  "DEMO-201": { title: "Aktiv", status: "In Progress", updated: "2026-01-05T09:00:00.000+0100" },
  "DEMO-202": { title: "Ikke startet", status: "Til Utvikle", updated: "2026-01-05T09:00:00.000+0100" },
  "DEMO-203": { title: "I test", status: "Akseptanse test", updated: "2026-01-05T09:00:00.000+0100" },
  "DEMO-205": { title: "Ferdig sak", status: "Ferdig", updated: "2026-01-05T09:00:00.000+0100" },
  "DEMO-251": { title: "Anker", status: "Til Utvikle", updated: "2026-01-06T09:00:00.000+0100" },
  "DEMO-261": { title: "Fokus", status: "Til Utvikle", updated: "2026-01-06T09:00:00.000+0100" },
};

/** The stub stamper — the real CLI's `jira:` behaviour, one report line. */
const stubStamper = (log: string) => [
  "#!/bin/bash",
  `printf '%s\\n' "$*" >> '${log}'`,
  'key=""; file=""',
  'while [ $# -gt 0 ]; do',
  '  case "$1" in',
  '    --jira) key="$2"; shift 2;;',
  '    --file) file="$2"; shift 2;;',
  "    *) shift;;",
  "  esac",
  "done",
  'case "$file" in *treg*) sleep 1.5;; esac',
  'report() { printf \'{"outcome":"%s"%s,"path":"%s"}\\n\' "$1" "$2" "$file"; exit 0; }',
  '[ -f "$file" ] || report skipped \',"reason":"missing-file"\'',
  'if grep -q "^jira: \\[" "$file"; then',
  '  grep -q "^jira: \\[.*$key" "$file" && report unchanged \',"reason":"already-stamped"\'',
  '  sed -i.bak "s|^jira: \\[\\([^]]*\\)\\]|jira: [\\1, $key]|" "$file"',
  "elif grep -q '^jira:' \"$file\"; then",
  "  report skipped ',\"reason\":\"not-inline-list\"'",
  "else",
  '  sed -i.bak "1a\\\\',
  'jira: [$key]',
  '" "$file"',
  "fi",
  'rm -f "$file.bak"',
  "report written ''",
  "",
].join("\n");

let server: ChildProcess | undefined;
let stub: Server | undefined;
let root = "";
let plainRoot = "";
let roRoot = "";
let stampBin = "";
let stampLog = "";
const jiraAsked: string[] = [];

async function writeWiki(pages: Record<string, string>, config?: string): Promise<string> {
  const r = await mkdtemp(path.join(tmpdir(), "muninn-e2e-conn-"));
  for (const [rel, body] of Object.entries(pages)) {
    await mkdir(path.dirname(path.join(r, rel)), { recursive: true });
    await writeFile(path.join(r, rel), body, "utf8");
  }
  if (config) await writeFile(path.join(r, ".wiki-reader.json"), config, "utf8");
  await settleWikiMtimes(r);
  return r;
}

test.beforeAll(async () => {
  root = await writeWiki(PAGES, READER_CONFIG);
  plainRoot = await writeWiki({ [STAMPED]: PAGES[STAMPED]!, [INFERRED]: PAGES[INFERRED]! });
  roRoot = await writeWiki({ [INFERRED]: PAGES[INFERRED]! }, READER_CONFIG);
  stampBin = path.join(root, "..", `e2e-conn-stamp-${process.pid}.sh`);
  stampLog = `${stampBin}.log`;
  await writeFile(stampLog, "", "utf8");
  await writeFile(stampBin, stubStamper(stampLog), { mode: 0o755 });

  stub = createServer((req, res) => {
    const u = new URL(req.url ?? "/", `http://127.0.0.1:${STUB_PORT}`);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (u.pathname === "/api/collection/jira-issues/documents") {
      const withFields = u.searchParams.get("include_issue_fields") === "true";
      return json(200, {
        documents: Object.entries(ISSUES).map(([key, f]) => ({
          id: `${key}_${f.title.replace(/\s+/g, "_")}.md`,
          url: url(key),
          ...(withFields ? { title: f.title, status: f.status, updated: f.updated } : {}),
        })),
      });
    }
    if (u.pathname === "/api/jira") {
      const key = u.searchParams.get("key") ?? "";
      jiraAsked.push(key);
      return json(200, { key, sessions: [{}, {}, {}], totalCost: 4.5, costedSessions: 3, truncated: false, limit: 2000 });
    }
    if (u.pathname === "/api/sessions-by-id") {
      const ids = (u.searchParams.get("ids") ?? "").split(",").filter(Boolean);
      return json(200, { sessions: ids.map((sessionId) => ({ sessionId, missing: true })), limit: 200, truncated: false });
    }
    if (u.pathname === "/api/merges") return json(200, { merges: [], truncated: false, limit: 200 });
    if (u.pathname === "/api/session-handoff") return json(404, { error: "no such session" });
    json(404, { error: "not stubbed" });
  });
  await new Promise<void>((r) => stub!.listen(STUB_PORT, "127.0.0.1", r));

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      KNOWLEDGE_API_URL: `http://127.0.0.1:${STUB_PORT}`,
      WIKI_EXTRA: `${WIKI}=${root},${WIKI_PLAIN}=${plainRoot},${WIKI_RO}=${roRoot}`,
      WIKI_READONLY_ROOTS: roRoot,
      // AFTER `e2eEnv()`, which blanks every one of these.
      WIKI_STAMP_BIN: stampBin,
      WIKI_STAMP_ROOTS: `${root}:${roRoot}`,
      WIKI_STAMP_BUN: "/bin/bash",
      CLAUDE_USAGE_URL: `http://127.0.0.1:${STUB_PORT}`,
    },
    stdio: "ignore",
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  await new Promise<void>((r) => (stub ? stub.close(() => r()) : r()));
  for (const r of [root, plainRoot, roRoot]) if (r) await rm(r, { recursive: true, force: true });
  if (stampBin) await rm(stampBin, { force: true });
  if (stampLog) await rm(stampLog, { force: true });
});

async function openPage(page: Page, wiki: string, rel: string): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(rel)}`);
  await expect(page.locator(".wiki-article-head h1")).toBeVisible();
}

const section = (page: Page) => page.locator("#wikiConnIssues");
const issueRow = (page: Page, key: string) => page.locator(`#wikiConnIssues .wiki-issue-row[data-issue-row="${key}"]`);
/** The deferred rows have landed: a status pill is only in them. */
const deferred = (page: Page, key: string) => expect(issueRow(page, key).locator(".wiki-issue-status")).toBeVisible();

test.describe("Wiki reader: Connections + Link", () => {
  test("3: the anchor page lists created here ×3, tag ×2, and the body key on the mention line", async ({ page }) => {
    await openPage(page, WIKI, ANCHOR);
    for (const key of ["DEMO-101", "DEMO-102", "DEMO-103"]) {
      await expect(issueRow(page, key).locator(".wiki-issue-rel")).toHaveText("created here");
    }
    for (const key of ["DEMO-120", "DEMO-121"]) {
      await expect(issueRow(page, key).locator(".wiki-issue-rel")).toHaveText("tag");
    }
    await expect(section(page).locator(".wiki-issue-mentions")).toContainText("DEMO-122");
    await expect(issueRow(page, "DEMO-122")).toHaveCount(0);
    // The section sits above the mini-graph, which draws the issue keys too.
    const order = await page.locator("#connBody").evaluate((el) =>
      Array.from(el.children).map((c) => c.id || c.className),
    );
    expect(order.indexOf("wikiConnIssues")).toBeLessThan(order.findIndex((c) => String(c).includes("wiki-mini-graph")));
    await expect(page.locator('.wiki-mini-graph [data-mini-issue="DEMO-101"]')).toHaveCount(1);
  });

  test("7: Link writes `jira: [KEY]`, the row turns solid, and a repeat answers `unchanged` 200", async ({ page }) => {
    await openPage(page, WIKI, INFERRED);
    await deferred(page, "DEMO-130");
    await expect(issueRow(page, "DEMO-130")).toHaveClass(/inferred/);
    await issueRow(page, "DEMO-130").locator("[data-issue-link]").click();
    await expect(issueRow(page, "DEMO-130")).toHaveClass(/stamped/);
    await expect(issueRow(page, "DEMO-130").locator("[data-issue-link]")).toHaveCount(0);
    expect(await readFile(path.join(root, INFERRED), "utf8")).toMatch(/^jira: \[DEMO-130\]$/m);
    const again = await page.request.post(`${BASE}/api/wiki/provenance/stamp`, {
      headers: { "content-type": "application/json" },
      data: { wiki: WIKI, relPath: INFERRED, tracker: "jira", key: "DEMO-130" },
    });
    expect(again.status()).toBe(200);
    expect((await again.json()).outcome).toBe("unchanged");
    await page.reload();
    await expect(issueRow(page, "DEMO-130")).toHaveClass(/stamped/);
  });

  test("7: the scalar page shows the not-inline-list state", async ({ page }) => {
    await openPage(page, WIKI, SCALAR);
    await deferred(page, "DEMO-142");
    await issueRow(page, "DEMO-142").locator("[data-issue-link]").click();
    const msg = issueRow(page, "DEMO-142").locator('[data-issue-state="not-inline-list"]');
    await expect(msg).toContainText("is not an inline");
    await expect(issueRow(page, "DEMO-142")).toHaveClass(/inferred/);
    // The Link the reader pressed is back, and focus returns to it.
    await expect(issueRow(page, "DEMO-142").locator("[data-issue-link]")).toBeFocused();
  });

  test("7: the read-only shape offers no Link and answers 403", async ({ page }) => {
    await openPage(page, WIKI_RO, INFERRED);
    await expect(issueRow(page, "DEMO-130")).toBeVisible();
    await deferred(page, "DEMO-130");
    await expect(section(page).locator("[data-issue-link], [data-issue-link-all]")).toHaveCount(0);
    const res = await page.request.post(`${BASE}/api/wiki/provenance/stamp`, {
      headers: { "content-type": "application/json" },
      data: { wiki: WIKI_RO, relPath: INFERRED, tracker: "jira", key: "DEMO-130" },
    });
    expect(res.status()).toBe(403);
  });

  test("11: the stem-only and issue:-only plans show stem and declared, each covered; ORA and SAK nowhere", async ({ page }) => {
    await openPage(page, WIKI, STEM_PLAN);
    await expect(issueRow(page, "DEMO-160").locator(".wiki-issue-rel")).toHaveText("file name");
    await expect(issueRow(page, "DEMO-160").locator(".wiki-issue-cover")).toHaveText("this page is the plan");
    await openPage(page, WIKI, ISSUE_PLAN);
    await expect(issueRow(page, "DEMO-170").locator(".wiki-issue-rel")).toHaveText("declared");
    await expect(issueRow(page, "DEMO-170").locator(".wiki-issue-cover")).toHaveText("this page is the plan");
    await openPage(page, WIKI, ORA);
    await expect(section(page)).toHaveCount(0);
    for (const bad of ["ORA-01407", "SAK-4711"]) {
      await expect(page.locator(`[data-issue-key="${bad}"], [data-issue-keys~="${bad}"], [data-issue-row="${bad}"], #jiraChips [data-jira="${bad}"]`)).toHaveCount(0);
    }
  });

  // ── Fix round 1 ─────────────────────────────────────────────────────────────

  test("Link all writes exactly the declared, created, title and stem keys; the mini-graph and the rail turn solid", async ({ page }) => {
    await openPage(page, WIKI, LINK_ALL);
    await deferred(page, "DEMO-201");
    // Five counting keys, four drawn: the fifth is counted on the graph, not dropped.
    const graph = page.locator(".wiki-mini-graph");
    await expect(graph.locator("[data-mini-issue]")).toHaveCount(4);
    await expect(graph.locator(".mini-issue.inferred")).toHaveCount(4);
    await expect(graph.locator(".wiki-mini-more")).toContainText("+1 issue");
    const railPill = page.locator(`.wiki-list-item[data-relpath="${LINK_ALL}"] .wiki-issue-pill`).first();
    await expect(railPill).toHaveClass(/inferred/);

    const linkAll = section(page).locator("[data-issue-link-all]");
    await expect(linkAll).toHaveText("Link all (4)");
    await linkAll.click();
    for (const key of ["DEMO-202", "DEMO-203", "DEMO-201", "DEMO-205"]) {
      await expect(issueRow(page, key)).toHaveClass(/stamped/);
    }
    const bytes = await readFile(path.join(root, LINK_ALL), "utf8");
    expect(bytes.match(/^jira:.*$/gm)).toEqual(["jira: [DEMO-202, DEMO-203, DEMO-201, DEMO-205]"]);
    // The tag, the link and the mention are not written.
    await expect(issueRow(page, "DEMO-206")).toHaveClass(/inferred/);

    await expect(graph.locator(".mini-issue.inferred")).toHaveCount(0);
    await expect(graph.locator('[data-mini-issue="DEMO-202"]')).toHaveCount(1);
    await expect(railPill).not.toHaveClass(/inferred/);
    await expect(railPill).toHaveAttribute("data-issue-rel", "stamped");
  });

  test("while Link all runs every Link control is disabled, and the file gets each key once", async ({ page }) => {
    await openPage(page, WIKI, SLOW);
    await deferred(page, "DEMO-211");
    await section(page).locator("[data-issue-link-all]").click();
    // The stub sleeps 1.5 s a key, so the first POST is still in flight here.
    await expect(section(page).locator("[data-issue-link-all]")).toBeDisabled();
    await expect(section(page).locator('[data-issue-link="DEMO-212"]')).toBeDisabled();
    await expect(section(page).locator('[data-issue-link="DEMO-213"]')).toBeDisabled();
    await expect(issueRow(page, "DEMO-212")).toHaveClass(/stamped/, { timeout: 10_000 });
    await expect(section(page).locator('[data-issue-link="DEMO-213"]')).toBeEnabled();
    const bytes = await readFile(path.join(root, SLOW), "utf8");
    expect(bytes.match(/^jira:.*$/gm)).toEqual(["jira: [DEMO-211, DEMO-212]"]);
  });

  test("leaving and returning mid-Link keeps that page's Links disabled until the POST lands", async ({ page }) => {
    await openPage(page, WIKI, SLOW_BACK);
    await deferred(page, "DEMO-221");
    await issueRow(page, "DEMO-221").locator("[data-issue-link]").click();
    await page.locator(`.wiki-list-item[data-relpath="${FOCUS}"]`).click();
    await expect(page.locator(".wiki-article-head h1")).toContainText("fokus");
    await page.locator(`.wiki-list-item[data-relpath="${SLOW_BACK}"]`).click();
    await expect(page.locator(".wiki-article-head h1")).toContainText("treg igjen");
    const link = issueRow(page, "DEMO-221").locator("[data-issue-link]");
    // Still in flight: the control is there, and it is disabled.
    await expect(link).toBeDisabled();
    await expect(issueRow(page, "DEMO-221")).toHaveClass(/stamped/, { timeout: 10_000 });
    const bytes = await readFile(path.join(root, SLOW_BACK), "utf8");
    expect(bytes.match(/^jira:.*$/gm)).toEqual(["jira: [DEMO-221]"]);
  });

  for (const scheme of ["light", "dark"] as const) {
  }

  test("hostile keys answer 4xx and never reach the stamper", async ({ page }) => {
    const before = await readFile(stampLog, "utf8");
    for (const key of ["ſemo-1", "ıther-1", `DEMO-${"1".repeat(200_000)}`, "FOO-1", "DEMO-0145"]) {
      const res = await page.request.post(`${BASE}/api/wiki/provenance/stamp`, {
        headers: { "content-type": "application/json" },
        data: { wiki: WIKI, relPath: HOSTILE, tracker: "jira", key },
      });
      expect(res.status(), key.slice(0, 12)).toBeGreaterThanOrEqual(400);
      expect(res.status(), key.slice(0, 12)).toBeLessThan(500);
    }
    expect(await readFile(stampLog, "utf8")).toBe(before);
    expect(await readFile(path.join(root, HOSTILE), "utf8")).toBe(PAGES[HOSTILE]);
  });

  test("Link all skips a key stamped while it ran, and spawns the stamper once", async ({ page }) => {
    await openPage(page, WIKI, SKIP);
    await deferred(page, "DEMO-291");
    const spawnsFor = async () => (await readFile(stampLog, "utf8")).split("\n").filter((l) => l.includes(SKIP)).length;
    expect(await spawnsFor()).toBe(0);
    await expect(section(page).locator("[data-issue-link-all]")).toHaveText("Link all (2)");
    await section(page).locator("[data-issue-link-all]").click();
    // The first POST (DEMO-291) has reached the stub, which sleeps 1.5 s before
    // it reads the file: stamp DEMO-292 by hand in that window. A 50 ms poll
    // keeps the default backoff from eating the window on a slow runner.
    await expect.poll(spawnsFor, { intervals: [50] }).toBe(1);
    const file = path.join(root, SKIP);
    const bytes = await readFile(file, "utf8");
    await writeFile(file, bytes.replace("---\n", "---\njira: [DEMO-292]\n"), "utf8");
    await expect(issueRow(page, "DEMO-291")).toHaveClass(/stamped/, { timeout: 10_000 });
    await expect(issueRow(page, "DEMO-292")).toHaveClass(/stamped/);
    // Link all is over (no row reads `linking…`) and spawned nothing for DEMO-292.
    await expect(section(page)).not.toContainText("linking…", { timeout: 10_000 });
    expect(await spawnsFor()).toBe(1);
    expect((await readFile(file, "utf8")).match(/^jira:.*$/gm)).toEqual(["jira: [DEMO-292, DEMO-291]"]);
  });
});
