/**
 * An owner's tools are English on a Norwegian wiki, and say so: each stands in an element with
 * `lang="en"`, or a screen reader reads its English with Norwegian sounds. Two wikis that differ only
 * in `language` are opened, and every word of their pages starts with «zq» (as in
 * `wiki-norwegian-frame.spec.ts`). A text that is the same on both is a tool's: the nearest `lang`
 * above it must be `en`. One that differs is the frame's: it must be `nb`.
 *
 * Own muninn, as an owner has it: no role, no read-only root, a bot that answers. No model is called:
 * an answer, the sessions behind Pick up and Work threads, and a discussion are put in by the test.
 */
import { expect, test, type Browser, type Page } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL } from "../src/test/test-db-url.ts";

const PORT = e2ePort("wiki-norwegian-tools");
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const HOUR = 3_600_000;
const NOW = Date.now();
const day = (ago: number) => new Date(NOW - ago * 24 * HOUR).toISOString().slice(0, 10);
const LANGS = ["no", "en"] as const;
const PLAN = "plans/zqplan.mdx";
const FACT = "plans/zqfact.mdx";
let base = "";
let muninn: ChildProcess | undefined;

const page = (title: string, more: string, body: string) => `---\ntitle: ${title}\ncreated: ${day(120)}\n${more}\n---\n\n# ${title}\n\n${body}\n`;
const effort = (id: string, name: string, pages: string[], more: object = {}) => ({
  id, name, aliases: [], oneLine: "Zq.", state: "active", pages: pages.map((p, i) => ({ id: p, role: i ? "report" : "plan" })), why: "", confidence: 0.9, next: "Zq.", related: [], daily: [], ...more,
});
const MAP = (wiki: string) => ({
  version: 1, wiki, runAtMs: NOW - HOUR, model: "zq",
  coverage: { sessionsSinceMs: NOW - 200 * HOUR, sessionsAsOfMs: NOW, touchWindowDays: 28, activePages: 3, threads: 1, logEntries: 0, digestChars: 1, warnings: ["Zq."] },
  summary: "Zq.", themes: [], loose: [],
  needsYou: [{ title: "Zq", kind: "decision", action: "Zq.", why: "Zq.", pages: [PLAN], effort: "zqharbour", confidence: 0.9 }],
  efforts: [effort("zqharbour", "Zqharbour", [PLAN, "plans/zqplan-b.mdx"])],
});
const EARLIER = { version: 1, placed: day(8), edges: [], entries: [{ id: "zqpier", name: "Zqpier", state: "shipped", oneLine: "Zq.", pages: [{ id: "archive/zqpier.mdx", role: "plan", source: "map" }] }] };
const PREVIEW = {
  version: 1, runAtMs: NOW, model: "zq",
  entries: [{ id: "zqmoss", name: "Zqmoss", state: "shipped", oneLine: "Zq.", pages: [{ id: "archive/zqmoss.mdx", role: "plan", source: "run" }], new: true, from: [] }],
};
const CODE = "```ts\nconst zq = 1;\n```";

test.beforeAll(async ({}, info) => {
  info.setTimeout(90_000);
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-tools-"));
  const put = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(base, rel)), { recursive: true });
    await writeFile(path.join(base, rel), text, "utf8");
  };
  for (const lang of LANGS) {
    const w = `zqtools-${lang}`;
    await put(`${w}/.wiki-reader.json`, JSON.stringify({ language: lang, typeMap: { plans: "plan", archive: "report" }, keys: [{ name: "case", pattern: "ZQK-\\d+" }], trackers: [{ id: "jira", label: "Zqjira", projects: ["ZQ"], hosts: ["jira.example.invalid"] }] }));
    await put(`${w}/.wiki-agent.md`, "# Zq\n\nZq.\n");
    await put(`${w}/.work-map.json`, JSON.stringify(MAP(w)));
    await put(`${w}/.work-map-earlier.json`, JSON.stringify(EARLIER));
    await put(`${w}/.work-map-preview.json`, JSON.stringify(PREVIEW));
    await put(`${w}/index.md`, "# Zqindex\n\n- [[zqplan]]\n");
    await put(`${w}/log.md`, `# Zqlog\n\n## [${day(1)}] note | Zq\n\n- Zq [[zqplan]].\n`);
    await put(`${w}/${PLAN}`, page("Zqplan", `plan_status: in-flight\njira: [ZQ-1]\nseries: zqs\nseries_label: Zqseries\nupdated: ${day(1)}`,
      ["Zqtext [[zqplan-b]] ZQK-10 zq.", "", "## Zqone", "", CODE, "", "<NextMoves>", "", `<Lane kind="you" since="${day(3)}">`, "", "- [ ] Zq zqone.", "- Zq zqtwo.", "", "</Lane>", "", "</NextMoves>", "", "## Zqtwo", "", "Zqtext zq zq zq zq zq."].join("\n")));
    await put(`${w}/plans/zqplan-b.mdx`, page("Zqplanb", `series: zqs\nupdated: ${day(2)}`, "Zqtext [[zqplan]] ZQK-10."));
    await put(`${w}/plans/zqloose.mdx`, page("Zqloose", `plan_status: ready\nupdated: ${day(2)}`, "Zqtext."));
    await put(`${w}/${FACT}`, page("Zqfact", `updated: ${day(4)}`,
      ['<Fact n="1" v="bad">Zq zq zq.</Fact>', "", "<!-- factcheck:start -->", `<FactCheck date="${day(3)}" ok="0" warn="0" bad="1">`, "", "### ❌ Claim 1/1 — Zq", "", "Zq.", "", CODE, "", "</FactCheck>", "<!-- factcheck:end -->"].join("\n")));
    await put(`${w}/archive/zqpier.mdx`, page("Zqpier", "updated: 2026-03-01", "Zqtext"));
    await put(`${w}/archive/zqmoss.mdx`, page("Zqmoss", "updated: 2026-03-02", "Zqtext"));
  }
  for (const lang of LANGS) {
    const git = (...args: string[]) => execFileSync("git", ["-C", path.join(base, `zqtools-${lang}`), "-c", "user.name=zq", "-c", "user.email=zq@example.invalid", ...args]);
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "Zq ZQK-10");
  }
  await put("bots/zqbot/CLAUDE.md", "# zq\n");
  await put("bots/zqbot/config.json", JSON.stringify({ connector: "claude-sdk", model: "claude-sonnet-4-5" }));
  await assertPortFree(PORT);
  const names = LANGS.map((l) => `zqtools-${l}`);
  muninn = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env, ...e2eEnv(), DATABASE_URL: TEST_DATABASE_URL, DASHBOARD_PORT: String(PORT), DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false",
      MUNINN_BOTS_DIR: path.join(base, "bots"), RESEARCH_BOT: "zqbot", WIKI_EXTRA: names.map((n) => `${n}=${path.join(base, n)}`).join(","), WIKI_ANSWER_WIKIS: names.join(","), WORK_MAP_WIKIS: names.join(","), WIKI_ANSWER_OWNER: "Zq Zq (X000001)",
      MUNINN_AGENT_CWD: base, ANTHROPIC_BASE_URL: "http://127.0.0.1:9", ANTHROPIC_API_KEY: "sk-e2e-dummy", ANTHROPIC_AUTH_TOKEN: "", CLAUDE_CODE_OAUTH_TOKEN: "", CLAUDE_CONFIG_DIR: path.join(base, "claude"),
    },
    stdio: "ignore",
  });
  await waitForOwnServer(muninn, `http://127.0.0.1:${PORT}/api/live`, 40_000);
});
test.afterAll(async () => {
  if (muninn && muninn.exitCode === null) {
    const gone = new Promise((r) => muninn!.once("exit", r));
    muninn.kill("SIGTERM");
    await gone;
  }
  if (base) await rm(base, { recursive: true, force: true });
});

/** Every text a reader can see, hear or hover, with the nearest `lang` above it: `lang`, kind, text, where. */
const spoken = (p: Page): Promise<string[]> =>
  p.evaluate(() => {
    const out = new Set<string>();
    const add = (el: Element, kind: string, s: string | null | undefined) => {
      const t = (s ?? "").replace(/\s+/g, " ").trim();
      if (t.replace(/[\w./-]*zq[\w./#:-]*/gi, "").replace(/[^\p{L}]/gu, "").length < 2) return;
      const cls = (e: Element | null) => (e?.getAttribute("class") ?? "").split(" ")[0];
      out.add([el.closest("[lang]")!.getAttribute("lang"), kind, t, `${el.closest("[id]")?.id ?? ""}/${cls(el.parentElement)}/${cls(el)}`].join("\t"));
    };
    for (const el of document.body.querySelectorAll<HTMLElement>("*")) {
      if (el.closest("script, style, body > header, .wiki-sel-sha")) continue;
      const shown = el instanceof HTMLOptionElement ? !el.hidden && !!el.closest("select")?.checkVisibility() : el.checkVisibility({ visibilityProperty: true });
      if (!shown) continue;
      for (const n of el.childNodes) if (n.nodeType === 3) add(el, "text", n.nodeValue);
      for (const a of ["title", "aria-label", "placeholder", "alt", "aria-description", "data-tip"]) if (el.hasAttribute(a)) add(el, a, el.getAttribute(a));
    }
    return [...out];
  });

const url = (lang: string, more = "") => `http://127.0.0.1:${PORT}/wiki?wiki=zqtools-${lang}${more}`;
const at = (lang: string, rel = PLAN, more = "&lens=all") => url(lang, `&relPath=${encodeURIComponent(rel)}${more}`);
const settle = (p: Page) => p.waitForTimeout(700);

/** The listing with two sessions' work on it: what claude-usage tells an owner's muninn. */
async function withWork(p: Page): Promise<void> {
  const session = (id: string, h: number) => ({ id, provider: "claude", first: NOW - (h + 1) * HOUR, last: NOW - h * HOUR, title: "Zq session" });
  const threads = [
    { key: PLAN, pages: [PLAN], touched: ["plans/zqloose.mdx"], sessions: [session("a1", 2), session("a2", 5)] },
    { key: "plans/zqplan-b.mdx", pages: ["plans/zqplan-b.mdx"], touched: [], sessions: [session("b1", 6)] },
    { key: FACT, pages: [FACT], touched: ["archive/zqpier.mdx"], sessions: [session("c1", 7)] },
  ];
  const evidence = {
    version: 1, threads: { candidates: 3, shipped: 3 },
    relations: { complete: true, reasons: [], series: {}, projects: {}, related: [[PLAN, "plans/zqplan-b.mdx"]], issues: [], ambiguousIssues: [], relatedSkipped: { skipped: 0, ambiguous: 0 } },
    contributions: { complete: true, reasons: [], cut: [], rows: threads.flatMap((t) => t.sessions.map((s) => [`claude-code:${s.id}`, t.key, t.key, "focus", 9, s.first, s.last])) },
  };
  await p.route("**/api/wiki/pages*", async (r) => {
    const res = await r.fetch();
    const body = await res.json();
    for (const x of body.pages) {
      const h = x.relPath === PLAN ? 2 : x.relPath === "plans/zqplan-b.mdx" ? 6 : x.relPath === FACT ? 7 : 0;
      if (h) x.work = { sinceMs: NOW - 190 * HOUR, state: "F", focusMs: NOW - h * HOUR, events: [[NOW - h * HOUR, 30, "focus"]] };
    }
    await r.fulfill({ response: res, json: { ...body, work: { asOfMs: NOW, sinceMs: NOW - 190 * HOUR, threads, evidence } } });
  });
}
const noEfforts = async (p: Page) => {
  await settle(p);
  await p.click("#wikiOptionsBtn");
  await p.uncheck("#wikiGroupEfforts");
  await p.keyboard.press("Escape");
};
/** Every group and thread that is closed, opened. */
const openThreads = async (p: Page) => {
  for (let i = 0; i < 4 && (await p.locator(".wiki-thread-fold.folded").count()); i++) await p.locator(".wiki-thread-fold.folded").first().click();
};
const select = async (p: Page) => {
  await expect(p.locator("#articleWrap .wiki-article")).toBeVisible();
  await settle(p);
  await p.locator("#articleWrap .wiki-article").getByText("zq zq zq zq zq").first().click({ clickCount: 3, position: { x: 20, y: 8 } });
};
const ANSWER = `Zq.\n\n${CODE}`;
const sse = (events: [string, object][]) => ({ contentType: "text/event-stream", body: events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("") });

const answer = async (p: Page, l: string) => {
  await p.route("**/api/wiki/ask?*", (r) => r.fulfill(sse([["sources", { citations: [{ n: 1, title: "Zq", name: "zqplan", relPath: PLAN, snippet: "Zq." }] }], ["delta", { text: ANSWER }], ["done", { answer: ANSWER, cited: [1] }], ["end", {}]])));
  await p.goto(at(l));
  await p.click('[data-conntab="ask"]');
  await p.fill("#wikiAskInput", "zq zq?");
  await p.click("#wikiAskBtn");
  await expect(p.locator("#askAnswerBody .fence-copy")).toBeVisible();
};

/** A tool, how to reach it, and what it must hold in English on the Norwegian wiki. */
const TOOLS: [name: string, open: (p: Page, lang: string) => Promise<unknown>, holds: string][] = [
  ["start", async (p, l) => { await withWork(p); await p.goto(url(l)); }, "#wikiWorkCard"],
  ["atlas", async (p, l) => { await p.goto(url(l)); await p.click('.wiki-tab[data-tab="atlas"]'); }, "#startBody"],
  ["stale on the first page", async (p, l) => { await p.goto(url(l)); await p.click('.wiki-tab[data-tab="stale"]'); }, "#startBody"],
  ["threads and Pick up", async (p, l) => { await withWork(p); await p.goto(url(l)); await noEfforts(p); }, ".wiki-pickup"],
  ["an open thread", async (p, l) => { await withWork(p); await p.goto(url(l)); await noEfforts(p); await openThreads(p); }, ".wiki-thread-touched"],
  ["Group menu", async (p, l) => { await withWork(p); await p.goto(url(l)); await noEfforts(p); await p.locator("[data-work-group-menu]").click(); }, "#wikiWorkMenu"],
  ["Sessions", async (p, l) => { await withWork(p); await p.goto(url(l)); await noEfforts(p); await p.locator("[data-work-group-menu]").click(); await p.locator('[data-work-stop="sessions"]').click(); }, ".wiki-thread-session-card"],
  ["a preview of the run", async (p, l) => { await p.goto(url(l)); await p.locator("[data-rail-tab]").nth(2).click(); await p.locator('[data-rail-earlier-chip="preview"]').click(); }, ".wiki-rail-preview-line"],
  ["Ask", async (p, l) => { await p.goto(at(l)); await p.click('[data-conntab="ask"]'); }, "#askBody"],
  ["Stale", async (p, l) => { await p.goto(at(l)); await p.click('[data-conntab="stale"]'); }, "#staleBody"],
  ["Explained", async (p, l) => { await p.goto(at(l)); await p.click('[data-conntab="explained"]'); }, "#explainedBody"],
  ["the closed pane", async (p, l) => { await p.goto(at(l)); await settle(p); await p.keyboard.press("]"); }, '[data-pane-open="ask"]'],
  ["an answer", answer, "#wikiFollowupBar"],
  ["the links beside an answer", async (p, l) => { await answer(p, l); await p.click('[data-conntab="conn"]'); }, "#connBody .wiki-conn-empty"],
  ["the page's tools", async (p, l) => { await p.goto(at(l)); await p.locator("#wikiMoreBtn").click(); }, "#wikiFactcheckArticleBtn"],
  ["Share", async (p, l) => { await p.goto(at(l)); await p.locator("#wikiMoreBtn").click(); await p.click("#wikiShareBtn"); }, ".wiki-share"],
  ["series menu", async (p, l) => { await p.goto(url(l)); await noEfforts(p); await p.locator(".wiki-series-menu-btn").first().dispatchEvent("click"); }, ".wiki-series-menu"],
  ["group's menu", async (p, l) => { await withWork(p); await p.goto(url(l)); await noEfforts(p); await p.locator("[data-work-card-menu]").first().click(); }, "#wikiWorkPop"],
  ["thread menu", async (p, l) => { await withWork(p); await p.goto(url(l)); await noEfforts(p); await openThreads(p); await p.locator(".wiki-thread-gbody .wiki-series-menu-btn, .wiki-list-item[data-section=threads] .wiki-series-menu-btn").first().dispatchEvent("click"); }, ".wiki-series-menu"],
  ["selection bar", async (p, l) => { await p.goto(at(l)); await select(p); }, "#wikiSelBar"],
  ["selection menu", async (p, l) => { await p.goto(at(l)); await select(p); await p.locator("#articleWrap .wiki-article").getByText("zq zq zq zq zq").first().click({ button: "right", position: { x: 20, y: 8 } }); }, "#wikiSelMenu"],
  ["Explain's card", async (p, l) => { await p.goto(at(l)); await select(p); await p.locator('#wikiSelBar [data-selact="explain"]').click(); }, ".wiki-sel-card"],
  ["Discuss", async (p, l) => { await p.goto(at(l)); await p.locator("#wikiDiscussBtn").click(); }, ".wiki-sel-card"],
  ["Done on a step", async (p, l) => { await p.goto(at(l)); await p.locator(".nm-you").getByText(/^(Se alle|See all)/).click(); await p.locator("[data-step-done]").first().click(); }, ".wiki-step-done-panel"],
  ["fact check on the page", async (p, l) => { await p.goto(at(l, FACT)); await p.locator(".fc-chip").first().click(); }, ".fc-card"],
  ["key trace", async (p, l) => { await p.goto(at(l)); await p.locator(".wiki-article .wiki-key").first().hover(); await p.locator("[data-key-trace]").click(); }, ".wiki-sel-card"],
  ["New chat", async (p, l) => { await p.goto(at(l)); await p.click('[data-conntab="ask"]'); await p.fill("#wikiAskInput", "zq zq?"); await p.click("#wikiNewChatBtn"); }, "#wikiChatOpt"],
  ["effort page", async (p, l) => { await withWork(p); await p.goto(url(l, "&effort=zqharbour")); }, "#wikiEffortPage"],
  ["find in every wiki", async (p, l) => { await p.goto(url(l)); await settle(p); await p.keyboard.press("ControlOrMeta+k"); await p.keyboard.type("zqplan"); await settle(p); }, ".wiki-find"],
  ["find a report in every wiki", async (p, l) => { await p.goto(url(l)); await settle(p); await p.keyboard.press("ControlOrMeta+k"); await p.keyboard.type("zqpier"); await settle(p); }, ".wiki-find-every-row .wiki-find-type"],
];
/** The same word in both languages, or a name of a folder, a file or a model. */
const SAME = ["plans", "plans/", "archive/", ".mdx", "-b.mdx", "Wiki", "Esc", "Ctrl K", "Jira", "Jira (1)", "ts", "const", "index", "log", "plan", "Plan", "case", "Muninn", "Enter", "Ctrl", "Tab"];
/** English that stays under `nb`: a hover on a row whose own words are Norwegian, and what the fact-check blocks write into the page itself. */
const MIXED = [/^title\t(.*\s)?In the Zq\S+ work thread$/, /^title\t[\d-]+ \(worked\)$/, /\t(Claim 1 — corrected|❌ Claim 1\/1 — Zq|Fact-checked|[✓⚠✗] \d (confirmed|needs care|corrected))$/];

async function visit(browser: Browser, [name, open, holds]: (typeof TOOLS)[number], lang: string): Promise<string[]> {
  const p = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  p.setDefaultTimeout(8_000);
  try {
    await open(p, lang);
    await expect(p.locator(holds).first()).toBeAttached();
    await settle(p);
    return await spoken(p);
  } finally {
    await p.close();
  }
}

test("a tool in English says `en`, and the frame around it `nb`", async ({ browser }) => {
  test.setTimeout(300_000);
  const wrong: string[] = [];
  const found = new Map<string, string>();
  for (let i = 0; i < TOOLS.length; i += 4) {
    await Promise.all(TOOLS.slice(i, i + 4).map(async (tool) => {
      try {
        const [no, en] = [await visit(browser, tool, "no"), await visit(browser, tool, "en")];
        const norm = (x: string) => x.replaceAll("zqtools-no", "zqtools").replaceAll("zqtools-en", "zqtools");
        const said = new Set(en.map((x) => norm(x).split("\t").slice(1, 3).join("\t")));
        for (const x of no.map(norm)) {
          const [lang, kind, text] = x.split("\t") as [string, string, string];
          if (SAME.includes(text) || MIXED.some((m) => m.test(`${kind}\t${text}`))) continue;
          const should = said.has(`${kind}\t${text}`) ? "en" : "nb";
          if (lang !== should) found.set(x, `${tool[0]}: should be ${should}`);
        }
      } catch (e) {
        wrong.push(`${tool[0]}: ${String(e).replace(/\s+/g, " ").slice(0, 300)}`);
      }
    }));
  }
  expect.soft(wrong).toEqual([]);
  expect([...found].map(([x, why]) => `${why}: ${x}`)).toEqual([]);
});

test("the text of a page keeps the wiki's language inside an English tool", async ({ page: p }) => {
  for (const [lang, copy] of [["no", "Kopier"], ["en", "Copy"]] as const) {
    for (const name of ["an answer", "fact check on the page"]) {
      await TOOLS.find((t) => t[0] === name)![1](p, lang);
      await expect(p.locator(name === "an answer" ? "#askAnswerBody .fence-copy" : ".fc-card .fence-copy")).toHaveText(copy);
      await p.unrouteAll({ behavior: "ignoreErrors" });
    }
  }
});
