/**
 * The frame around a Norwegian wiki is Norwegian. The same views are opened on two wikis that differ
 * only in `language`; every word of their pages starts with «zq». A text that is the same on both is
 * one nobody translated, so a new English one turns this red (`SAME` has those that should be equal).
 * Also `lang`, the way from one wiki to the other, and that no word is cut at three widths.
 *
 * Own muninn, as role `user` on an instance that serves the wikis read only: what a team sees. The
 * tools of an owner's machine are English (`wiki-norwegian-tools.spec.ts`).
 */
import { expect, test, type Browser, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { previewRoleEnv } from "../scripts/preview-role.ts";
import { drawWithoutTheNet } from "./cdn-outage.ts";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";

const PORT = e2ePort("wiki-norwegian-frame");
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const DAY = 86_400_000;
const day = (ago: number) => new Date(Date.now() - ago * DAY).toISOString().slice(0, 10);
let base = "";
let muninn: ChildProcess | undefined;
/** Too wide for the column, and too tall if it is turned: this diagram scrolls. */
const WIDE = Array.from({ length: 16 }, (_, i) => ` N${i}[Zqstep] --> N${i + 1}[Zqstep]`).join("\n");
const LANGS = ["no", "en"] as const;

const AREAS = {
  version: 1, kind: "areas", runAtMs: Date.now() - DAY, windows: { logDays: 45, jiraDays: 60 }, workWiki: { name: "zqwork", runAtMs: Date.now() - DAY }, snapshotAt: null,
  areas: [{ id: "zqa", name: "Zqarea", pages: ["concepts/Zqalfa.md", "concepts/Zqbeta.md"], efforts: [], epics: [], issues: [], people: [], log: [] }, { id: "zqb", name: "Zqempty", pages: [], efforts: [], epics: [], issues: [], people: [], log: [] }],
  wholeWiki: [], pageJira: {}, warnings: [],
};
const EFFORTS = {
  version: 1, runAtMs: Date.now() - DAY, placed: day(8),
  efforts: [
    { id: "zqharbour", name: "Zqharbour", state: "active", pages: [{ id: "plans/zqplan-c.mdx", role: "report", derivedFrom: "plans/zqplan.mdx" }, { id: "plans/zqplan.mdx", role: "plan" }] },
    { id: "zqlight", name: "Zqlight", state: "quiet", parent: "zqharbour", pages: [{ id: "plans/zqlight.mdx", role: "plan" }] },
  ],
  earlier: { entries: [
    { id: "zqpier", name: "Zqpier", state: "shipped", lastWork: "2026-03-02", pages: [{ id: "archive/zqpier-b.mdx", role: "report", source: "map" }, { id: "archive/zqpier.mdx", role: "plan", source: "map" }] },
    { id: "zqjetty", name: "Zqjetty", state: "quiet", lastWork: "2026-03-01", pages: [{ id: "plans/zqjetty.mdx", role: "plan", source: "map" }] },
  ], edges: [{ id: "zqpier", from: [["archive/zqpier-b.mdx", "archive/zqpier.mdx"]] }] },
};
/** One of each block with words of its own, an open one and a settled one where that makes a difference. */
const BLOCKS = [
  "Zqtext (`src/zq/Zq.kt:12-14`) zq D1.", "", "```ts", "const zq = 1;", "```", "",
  "<StatusRows>", "", "- **Zqa:** zq", "- **Zqb:** zq", "", "</StatusRows>", "",
  '<Chart kind="bars" value="Zqm">', "", "| Zq | Zqm |", "|---|---:|", "| Zqa | 8 |", "| Zqb | 12 |", "", "</Chart>", "",
  "<Glossary>", "", "- **Zqword:** zq zq.", "", "</Glossary>", "",
  ...["you", "waiting", "draft"].flatMap((kind) => ["<NextMoves>", "", `<Lane kind="${kind}"${kind === "waiting" ? "" : ` since="${day(3)}"`}>`, "", "- Zq zq.", "", "</Lane>", "", "</NextMoves>", ""]),
  '<Question id="O1" title="Zq?" choices="Zqa|Zqb">', "", "Zq zq.", "", "</Question>", "",
  "<DecisionLog>", "", "- **D1** — Zq. Zq, 01.03.", "- **D2** — Zq. Zq, 02.03.", "- **O1** — Zq?", "", "</DecisionLog>", "",
  '<Query id="Q-1" question="Zq?" answer="Zq.">', "", "Zq.", "", "</Query>", "",
  '<CaseBoard src="zqcases.yaml" labels="hold:zqhold" />', "",
  '<Fold title="Zqfold">', "", "Zq [[zqloose]].", "", "</Fold>", "",
  '<Historic since="zq">', "", "Zq.", "", "</Historic>", "",
].join("\n");
/** `created` is always said: a page without it is as old as its file, and these files are all written in one moment. */
const fm = (title: string, more: string, body: string) => `---\ntitle: ${title}\n${more}${more.includes("created:") ? "" : `\ncreated: ${day(120)}`}\n---\n# ${title}\n\n${body}\n`;

test.beforeAll(async ({}, info) => {
  info.setTimeout(90_000);
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-frame-"));
  const put = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(base, rel)), { recursive: true });
    await writeFile(path.join(base, rel), text, "utf8");
  };
  for (const lang of LANGS) {
    const a = `zqareas-${lang}`;
    await put(`${a}/.wiki-reader.json`, JSON.stringify({ language: lang }));
    await put(`${a}/.work-map.json`, JSON.stringify(AREAS));
    await put(`${a}/index.md`, "# Zqindex\n\n- [[Zqalfa]]\n");
    await put(`${a}/log.md`, "# Zqlog\n");
    await put(`${a}/concepts/Zqalfa.md`, fm("Zqalfa", `type: concept\ntags: [zqtag, zqtwo]\naliases: [Zqalias]\ncreated: ${day(40)}\nupdated: ${day(2)}`, "Zqtext [[Zqbeta]] [[Zqgone]]\n\n## Zqone\n\nZqword\n\n## Zqtwo\n\nZqword\n\n## Zqthree\n\nzq"));
    await put(`${a}/concepts/Zqbeta.md`, fm("Zqbeta", `type: concept\ncreated: ${day(0)}\nupdated: ${day(0)}`, "Zqtext [[Zqalfa]]"));
    await put(`${a}/entities/Zqperson.md`, fm("Zqperson", `type: entity\nupdated: 2025-01-02`, "Zqtext [[Zqalfa]]"));
    await put(`${a}/life/Zqlife.md`, fm("Zqlife", `type: concept\nupdated: 2025-01-02`, "Zqtext"));
    await put(`${a}/sources/Zqsource.md`, fm("Zqsource", `type: source\nurl: https://example.invalid/zq\nupdated: 2025-01-02`, "Zqtext [[Zqalfa]]"));
    await put(`${a}/concepts/Zqsheet.html`, "<!doctype html><title>Zqsheet</title><p>Zq.</p>");
    await put(`bots/zqbot-${lang}/CLAUDE.md`, "# zq\n");
    await put(`bots/zqbot-${lang}/config.json`, JSON.stringify({ startPage: { wiki: a, folders: ["concepts"], heading: "Zqheading", openNote: "Zqnote" } }));
    const w = `zqwork-${lang}`;
    await put(`${w}/.wiki-reader.json`, JSON.stringify({ language: lang, typeMap: { plans: "plan", archive: "report" }, trackers: [{ id: "jira", label: "Zqjira", projects: ["ZQ"], hosts: ["jira.example.invalid"] }], project: { pathFolders: ["archive"] } }));
    await put(`${w}/.efforts.json`, JSON.stringify(EFFORTS));
    await put(`${w}/plans/zqplan.mdx`, fm("Zqplan", `plan_status: in-flight\njira: [ZQ-1]\nsessions: [claude-code:0f0e2c1a-5b8e-4c33-9a51-2d8f1e7c9b10]\nprs: [zq/zq#12]\ntags: [zqtag]\nseries: zqs\nseries_label: Zqseries\nupdated: ${day(1)}`, "Zqtext [[zqlight]] ZQ-1\n\n## Zqone\n\n```mermaid\nflowchart LR\n A[Zq] --> B[Zq]\n```\n\n```mermaid\ngraph LR\n" + WIDE + "\n```\n\n## Zqtwo\n\nZqtext\n\n## Zqthree\n\nZq [[zqloose]]"));
    await put(`${w}/plans/zqcases.yaml`, "- id: ZQ-C1\n  status: hold\n  note: Zq\n  kort: Zq.\n");
    await put(`${w}/plans/zqblocks.mdx`, fm("Zqblocks", `plan_status: ready\nupdated: ${day(6)}`, BLOCKS));
    await put(`${w}/plans/zqplan-c.mdx`, fm("Zqreport", `series: zqs\nupdated: ${day(3)}`, "Zqtext [[zqplan]]"));
    await put(`${w}/plans/zqlight.mdx`, fm("Zqlight", `plan_status: shipped\nupdated: ${day(4)}`, "Zqtext [[zqjetty]]"));
    await put(`${w}/plans/zqjetty.mdx`, fm("Zqjetty", "plan_status: proposed", "Zqtext"));
    await put(`${w}/plans/zqloose.mdx`, fm("Zqloose", `plan_status: ready\nupdated: ${day(5)}`, "Zqtext"));
    await put(`${w}/plans/zqold.mdx`, fm("Zqold", `plan_status: superseded\nsuperseded_by: zqplan\nupdated: ${day(90)}`, "Zqtext"));
    await put(`${w}/archive/zq/zqpost.mdx`, fm("Zqpost", `signal: none\nsignal-reason: zqreason\nsuperseded_by: zqplan\nupdated: ${day(20)}`, "Zqtext"));
    await put(`${w}/archive/zq/zq.mdx`, fm("Zqhub", `updated: ${day(21)}`, "Zqtext"));
    await put(`${w}/archive/zqpier.mdx`, fm("Zqpier", `updated: 2026-03-01`, "Zqtext"));
    await put(`${w}/archive/zqpier-b.mdx`, fm("Zqpierb", `updated: 2026-03-02`, "Zqtext [[zqpier]]"));
    const o = `zqown-${lang}`;
    await put(`${o}/.wiki-reader.json`, JSON.stringify({ language: lang, typeMap: { archive: "report" }, typeLabels: { concept: "Zqideer", report: "Report" }, trackers: [{ id: "jira", label: "Zqjira", projects: ["ZQ"], hosts: ["jira.example.invalid"] }] }));
    await put(`${o}/zqmisc/Zqalfa.md`, fm("Zqalfa", "type: concept\njira: [ZQ-1]", "Zqtext [[Zqbeta]] [[Zqsaid]]"));
    await put(`${o}/zqmisc/Zqbeta.md`, fm("Zqbeta", "type: concept", "Zqtext [[Zqalfa]]"));
    await put(`${o}/zqmisc/Zqsaid.md`, fm("Zqsaid", "type: report\njira: [ZQ-1]", "Zqtext"));
    await put(`${o}/zqmisc/Zqsource.md`, fm("Zqsource", "type: source\njira: [ZQ-1]", "Zqtext [[Zqalfa]]"));
  }
  await assertPortFree(PORT);
  const root = (n: string) => path.join(base, n);
  const names = LANGS.flatMap((l) => [`zqareas-${l}`, `zqwork-${l}`, `zqown-${l}`]);
  const env = previewRoleEnv({ role: "none", wiki: names[0]!, root: root(names[0]!), roleKeys: ["fag", "utvikler"], port: PORT, botsDir: root("bots") });
  muninn = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...e2eEnv(), ...env, WIKI_EXTRA: names.map((n) => `${n}=${root(n)}`).join(","), WIKI_READONLY_ROOTS: names.map(root).join(","), WIKI_ANSWER_WIKIS: "", MUNINN_LOCAL_ROLE: "user" },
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

test.beforeEach(({ context }) => drawWithoutTheNet(context));

/** Every text a reader can see, hear or hover, outside the common header and the page's own text (a diagram that is not drawn yet shows its source). */
const texts = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const out = new Set<string>();
    const add = (el: Element, kind: string, s: string | null | undefined) => {
      const t = (s ?? "").replace(/\s+/g, " ").trim();
      const words = t.replace(/[\w./-]*zq[\w./#:-]*/gi, "").replace(/[^\p{L}]/gu, "");
      if (words.length < 2) return;
      const near = el.closest("[id]")?.id ?? "";
      out.add(`${kind}\t${t}\t${near}/${(el as HTMLElement).className?.toString().split(" ")[0] ?? ""}`);
    };
    add(document.documentElement, "title", document.title);
    for (const el of document.body.querySelectorAll<HTMLElement>("*")) {
      if (el.closest("script, style, body > header, code.language-mermaid")) continue;
      const shown = el instanceof HTMLOptionElement ? !el.hidden && !!el.closest("select")?.checkVisibility() : el.checkVisibility({ visibilityProperty: true });
      if (!shown) continue;
      for (const n of el.childNodes) if (n.nodeType === 3) add(el, "text", n.nodeValue);
      for (const a of ["title", "aria-label", "placeholder", "alt", "aria-description", "data-tip"]) if (el.hasAttribute(a)) add(el, a, el.getAttribute(a));
      for (const p of ["::before", "::after"]) {
        const c = getComputedStyle(el, p).content;
        if (c && /^"/.test(c)) add(el, p, c.slice(1, -1));
      }
    }
    return [...out];
  });

const url = (wiki: string, more = "") => `http://127.0.0.1:${PORT}/wiki?wiki=${wiki}${more}`;
const settle = (page: Page) => page.waitForTimeout(700);
/** A view, how to reach it, and a text it must show in Norwegian. */
type State = [name: string, open: (page: Page, lang: string) => Promise<void>, says: string];
const STATES: State[] = [
  ["areas start", async (p, l) => void (await p.goto(url(`zqareas-${l}`))), "Flest lenker"],
  ["areas timeline", async (p, l) => { await p.goto(url(`zqareas-${l}`)); await p.locator('.wiki-tab[data-tab="timeline"]').click({ timeout: 3000 }); }, "Tidslinje"],
  ["areas area", async (p, l) => void (await p.goto(url(`zqareas-${l}`, "&area=zqa"))), "Du er her"],
  ["areas empty area", async (p, l) => void (await p.goto(url(`zqareas-${l}`, "&area=zqb"))), "Ingen innsatser."],
  ["areas page", async (p, l) => void (await p.goto(url(`zqareas-${l}`, "&relPath=concepts%2FZqalfa.md"))), "Relaterte sider"],
  ["areas source", async (p, l) => void (await p.goto(url(`zqareas-${l}`, "&relPath=sources%2FZqsource.md"))), "Åpne kilden ↗"],
  ["areas html", async (p, l) => void (await p.goto(url(`zqareas-${l}`, "&relPath=concepts%2FZqsheet.html"))), "Koblinger"],
  ["missing page", async (p, l) => void (await p.goto(url(`zqareas-${l}`, "&relPath=concepts%2FZqnone.md"))), "Denne siden finnes ikke i wikien."],
  ["areas page all", async (p, l) => { await p.goto(url(`zqareas-${l}`, "&relPath=concepts%2FZqalfa.md&lens=all")); }, "Lenket fra"],
  ["areas page agent", async (p, l) => { await p.goto(url(`zqareas-${l}`, "&relPath=concepts%2FZqalfa.md&lens=agent")); }, "Lenker til"],
  ["more menu", async (p, l) => { await p.goto(url(`zqareas-${l}`, "&relPath=concepts%2FZqalfa.md")); await p.locator("#wikiMoreBtn").click({ timeout: 3000 }); }, "Kopier filstien til siden"],
  ["keys", async (p, l) => { await p.goto(url(`zqareas-${l}`, "&relPath=concepts%2FZqalfa.md")); await settle(p); await p.keyboard.press("?"); }, "Taster og merker"],
  ["search hits", async (p, l) => { await p.goto(url(`zqareas-${l}`)); await settle(p); await p.fill("#wikiSearch", "zqalf"); }, "Begreper med flest lenker"],
  ["search none", async (p, l) => { await p.goto(url(`zqareas-${l}`)); await settle(p); await p.fill("#wikiSearch", "zqzqzq"); }, "Ingen sider passer."],
  ["filters", async (p, l) => { await p.goto(url(`zqareas-${l}`)); await settle(p); await p.click("#wikiFiltersBtn"); await p.locator("#typeChips .wiki-chip").nth(1).click(); }, "Alle typer"],
  ["sort created", async (p, l) => { await p.goto(url(`zqareas-${l}`)); await settle(p); await p.selectOption("#wikiSort", "created"); }, "Sist oppdatert"],
  ["sort backlinks", async (p, l) => { await p.goto(url(`zqareas-${l}`)); await settle(p); await p.selectOption("#wikiSort", "backlinks"); }, "Sist lagt til"],
  ["sort title", async (p, l) => { await p.goto(url(`zqareas-${l}`)); await settle(p); await p.selectOption("#wikiSort", "title"); }, "Tittel A–Å"],
  ["options", async (p, l) => { await p.goto(url(`zqwork-${l}`)); await settle(p); await p.click("#wikiOptionsBtn"); }, "samle etter innsats"],
  ["options on", async (p, l) => { await p.goto(url(`zqwork-${l}`)); await settle(p); await p.click("#wikiOptionsBtn"); await p.check("#wikiGroupFamilies"); }, "samle sider som hører sammen"],
  ["options no efforts", async (p, l) => { await p.goto(url(`zqwork-${l}`)); await settle(p); await p.click("#wikiOptionsBtn"); await p.uncheck("#wikiGroupEfforts"); }, "Aktivitet"],
  ["focus", async (p, l) => { await p.goto(url(`zqareas-${l}`, "&relPath=concepts%2FZqalfa.md")); await settle(p); await p.keyboard.press("f"); }, "Avslutt fokus"],
  ["right hidden", async (p, l) => { await p.goto(url(`zqareas-${l}`, "&relPath=concepts%2FZqalfa.md")); await settle(p); await p.keyboard.press("]"); }, "Vis koblinger (])"],
  ["find", async (p, l) => { await p.goto(url(`zqareas-${l}`)); await settle(p); await p.keyboard.press("ControlOrMeta+k"); await settle(p); }, "Skriv for å finne sider i denne wikien."],
  ["find hits", async (p, l) => { await p.goto(url(`zqareas-${l}`)); await settle(p); await p.keyboard.press("ControlOrMeta+k"); await settle(p); await p.keyboard.type("zqalf"); }, "Treff"],
  ["find none", async (p, l) => { await p.goto(url(`zqareas-${l}`)); await settle(p); await p.keyboard.press("ControlOrMeta+k"); await settle(p); await p.keyboard.type("zqzqzq"); }, "↑↓ flytt · ↵ åpne · ⇧↵ ny fane · esc lukk"],
  ["selection", async (p, l) => { await p.goto(url(`zqareas-${l}`, "&relPath=concepts%2FZqalfa.md&lens=all")); await settle(p); await p.locator("#articleWrap").getByText("Zqword").first().click({ clickCount: 3 }); }, "Koblinger"],
  ["right click", async (p, l) => { await p.goto(url(`zqareas-${l}`, "&relPath=concepts%2FZqalfa.md&lens=all")); await settle(p); await p.locator("#articleWrap").getByText("Zqword").first().click({ clickCount: 3 }); await p.locator("#articleWrap").getByText("Zqword").first().click({ button: "right" }); }, "Koblinger"],
  ["work start", async (p, l) => void (await p.goto(url(`zqwork-${l}`))), "Innsatser"],
  ["work timeline", async (p, l) => { await p.goto(url(`zqwork-${l}`)); await p.locator('.wiki-tab[data-tab="timeline"]').click({ timeout: 3000 }); }, "oppdatert"],
  ["work tab 2", async (p, l) => { await p.goto(url(`zqwork-${l}`)); await p.locator("[data-rail-tab]").nth(1).click({ timeout: 3000 }); }, "I dag"],
  ["work tab 3", async (p, l) => { await p.goto(url(`zqwork-${l}`)); await p.locator("[data-rail-tab]").nth(2).click({ timeout: 3000 }); }, "Uferdige"],
  ["work tab 1 help", async (p, l) => { await p.goto(url(`zqwork-${l}`)); await p.locator("[data-rail-tab]").nth(0).click({ timeout: 3000 }); await p.locator("[data-rail-help]").first().click({ timeout: 3000 }); }, "Innsatser"],
  ["work effort info", async (p, l) => { await p.goto(url(`zqwork-${l}`)); await p.locator("[data-effort-info]").first().dispatchEvent("click"); }, "Åpne innsatsen →"],
  ["work filters", async (p, l) => { await p.goto(url(`zqwork-${l}`)); await settle(p); await p.click("#wikiFiltersBtn"); await p.locator("#statusChips .wiki-chip").nth(1).click(); }, "Alle statuser"],
  ["work page", async (p, l) => void (await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqplan.mdx"))), "I serien Zqseries"],
  ["work page all", async (p, l) => void (await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqplan.mdx&lens=all"))), "Lenker til"],
  ["work page more", async (p, l) => { await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqplan.mdx&lens=all")); await p.locator("#wikiMoreBtn").click({ timeout: 3000 }); }, "Vis i sidelisten"],
  ["work page graph", async (p, l) => void (await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqplan.mdx&display=graph"))), "Kolonner"],
  ["work superseded", async (p, l) => void (await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqold.mdx"))), "Erstattet av «Zqplan»"],
  ["work effort page", async (p, l) => void (await p.goto(url(`zqwork-${l}`, "&effort=zqharbour"))), "Del-innsatser"],
  ["work effort none", async (p, l) => void (await p.goto(url(`zqwork-${l}`, "&effort=zqnone"))), "Denne innsatsen finnes ikke her."],
  ["blocks", async (p, l) => void (await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqblocks.mdx"))), "Om siden"],
  ["blocks about", async (p, l) => { await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqblocks.mdx")); await p.locator(".wiki-about-btn").click(); }, "Om siden"],
  ["blocks all", async (p, l) => void (await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqblocks.mdx&lens=all"))), "Om siden"],
  ["blocks agent", async (p, l) => void (await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqblocks.mdx&lens=agent"))), "Om siden"],
  ["link card", async (p, l) => { await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqblocks.mdx&lens=all")); await settle(p); await p.locator("a.wiki-ref").first().hover(); await p.locator(".wiki-ref-peek").waitFor(); }, "Gå til ↓"],
  ["link followed", async (p, l) => { await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqblocks.mdx&lens=all")); await settle(p); await p.locator("a.wiki-ref").first().click(); }, "↩ Tilbake"],
  ["code copied", async (p, l) => { await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqblocks.mdx")); await p.evaluate(() => { navigator.clipboard.writeText = async () => {}; }); await p.locator(".fence-copy").first().click(); }, "Kopiert"],
  ["project", async (p, l) => void (await p.goto(url(`zqwork-${l}`, "&relPath=archive%2Fzq%2Fzq.mdx&lens=all"))), "Vis bare sidene i dette prosjektet"],
  ["list failed", async (p, l) => { await p.route("**/api/wiki/pages*", (r) => r.fulfill({ status: 500, body: "{}" })); await p.goto(url(`zqwork-${l}`)); }, "Kunne ikke hente wikien"],
  ["list gone", async (p, l) => { await p.route("**/api/wiki/pages*", (r) => r.fulfill({ status: 404, json: { error: "wiki directory not found", pages: [] } })); await p.goto(url(`zqwork-${l}`)); }, "Fant ikke sidene til wikien"],
  ["list aborted", async (p, l) => { await p.route("**/api/wiki/pages*", (r) => r.abort()); await p.goto(url(`zqwork-${l}`)); }, "Kunne ikke hente wikien. Prøv igjen om litt."],
  ["list text", async (p, l) => { await p.route("**/api/wiki/pages*", (r) => r.fulfill({ body: "zq" })); await p.goto(url(`zqwork-${l}`)); }, "Kunne ikke hente wikien. Prøv igjen om litt."],
  ...(["starting", "degraded", "failing", "refused", "zq"].map((health, i): State => [`mirror ${health}`, async (p: Page, l: string) => {
    await p.route("**/api/wiki/pages*", async (r) => { const at = await r.fetch(); await r.fulfill({ response: at, json: { ...(await at.json()), mirror: { health, lastSuccessAt: i === 2 ? null : Date.now() - [0, 0, 9e5, 1e7, 3e8][i]!, consecutiveFailures: 1, failedObjects: i } } }); });
    await p.goto(url(`zqwork-${l}`));
  }, ["Wikien blir hentet nå. Noen sider kan mangle.", "1 side eller fil ble ikke oppdatert", "den får ikke hentet nye sider", "Wikien blir ikke oppdatert lenger", "Wikien kan være utdatert"][i]!])),
  ["list held", async (p, l) => { await p.route("**/api/wiki/pages*", () => {}); await p.goto(url(`zqwork-${l}`)); }, "Henter wikien …"],
  ["list held start box", async (p, l) => { await p.route("**/api/wiki/pages*", () => {}); await p.goto(url(`zqareas-${l}`)); }, "Søk i titler, stikkord og filnavn …"],
  ["page failed", async (p, l) => { await p.route("**/api/wiki/page?*", (r) => r.fulfill({ status: 500, body: "{}" })); await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqplan.mdx")); }, "Koblingene kan ikke vises."],
  ["page aborted", async (p, l) => { await p.route("**/api/wiki/page?*", (r) => r.abort()); await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqplan.mdx")); }, "Kunne ikke hente siden. Prøv igjen om litt."],
  ["page held", async (p, l) => { await p.route("**/api/wiki/page?*", () => {}); await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqplan.mdx")); }, "Henter"],
  ["effort map failed", async (p, l) => { await p.route("**/api/wiki/efforts*", (r) => r.fulfill({ status: 500, body: "{}" })); await p.goto(url(`zqwork-${l}`, "&effort=zqharbour")); }, "Kunne ikke hente innsatsene."],
  ["effort map held", async (p, l) => { await p.route("**/api/wiki/efforts*", () => {}); await p.goto(url(`zqwork-${l}`, "&effort=zqharbour")); }, "Henter innsatsene …"],
  ["graph card", async (p, l) => { await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqplan.mdx&lens=all")); await p.locator("#wikiGraphToggle").dispatchEvent("click"); await settle(p); await p.locator(".wiki-graph-node").nth(0).click(); }, "Vis ut fra denne"],
  ["issue graph", async (p, l) => { await p.goto(url(`zqwork-${l}`, "&display=graph&issue=jira%3AZQ-1")); }, "Sak i Jira"],
  ["issue graph, no page", async (p, l) => { await p.goto(url(`zqwork-${l}`, "&display=graph&issue=jira%3AZQ-99")); }, "Ingen sider i wikien handler om denne saken. Se om saksnummeret er riktig."],
  ["show retired", async (p, l) => { await p.goto(url(`zqwork-${l}`)); await settle(p); await p.selectOption("#wikiSort", "title"); await p.click("#wikiOptionsBtn"); await p.check("#wikiShowRetired"); }, "Vis utgåtte (1)"],
  ["retired page", async (p, l) => void (await p.goto(url(`zqwork-${l}`, "&relPath=archive%2Fzq%2Fzqpost.mdx"))), "Utgått"],
  ["pins", async (p, l) => { await p.goto(url(`zqwork-${l}`)); await settle(p); await p.locator("[data-rail-tab]").nth(1).click(); await p.locator('.wiki-list-item[data-relpath="plans/zqloose.mdx"] .wiki-pin').dispatchEvent("click"); await p.locator("[data-rail-tab]").nth(0).click(); }, "Festet"],
  ["series open", async (p, l) => { await p.goto(url(`zqwork-${l}`)); await settle(p); await p.click("#wikiOptionsBtn"); await p.uncheck("#wikiGroupEfforts"); await settle(p); await p.locator(".wiki-group-fold", { hasText: "Zqseries" }).dispatchEvent("click"); }, "Skjul serien Zqseries"],
  ["fold open", async (p, l) => { await p.goto(url(`zqwork-${l}`)); await settle(p); await p.locator(".wiki-fold-chip").first().dispatchEvent("click"); }, "Aktivitet"],
  ["efforts help", async (p, l) => { await p.goto(url(`zqwork-${l}`)); await settle(p); await p.locator("[data-rail-tab]").nth(2).click(); await p.locator(".wiki-earlier-chip").nth(3).click(); }, "Uten innsats"],
  ["wide diagram", async (p, l) => void (await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqplan.mdx"))), "Diagram, kan rulles sidelengs"],
  ["diagram", async (p, l) => { await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqplan.mdx")); await p.locator(".diagram-expand").first().click(); }, "Lukk diagrammet"],
  ["hop", async (p, l) => { await p.goto(url(`zqareas-${l}`, "&relPath=concepts%2FZqalfa.md")); await p.locator(".wiki-rel-hop").first().click(); }, "Ingen andre sider er relatert til Zqbeta."],
  ["hop with pages", async (p, l) => { await p.goto(url(`zqwork-${l}`, "&relPath=plans%2Fzqplan.mdx")); await p.locator(".wiki-rel-hop").first().click(); }, "Relatert til"],
  ["phone", async (p, l) => { await p.setViewportSize({ width: 390, height: 844 }); await p.goto(url(`zqwork-${l}`)); }, "Vis eller skjul sidelisten"],
  ["phone rail", async (p, l) => { await p.setViewportSize({ width: 390, height: 844 }); await p.goto(url(`zqwork-${l}`)); await settle(p); await p.click("#wikiRailToggle"); }, "Filtre"],
];

/** What is the same in both languages, and should be: names of folders and files, and words that are the same word. */
const SAME = [
  "concepts", "concepts/", "a.md", "concepts 3", "entities 1", "life 1", "sources", "sources 1", "plans", "plans 7", "ts", "const", "hold", "archive", "archive 3", "index", "log",
  "Wiki", "Wiki — Muninn", "Esc", "Ctrl K", "Jira", "Jira (1)", "0 epics", "Epics", "plan", "plan: Zqplan", "0f0e2c1a", "claude-code",
];

/** One view in one language: its texts, once it says `says`. */
async function visit(browser: Browser, [, open, says]: State, lang: (typeof LANGS)[number]): Promise<string[]> {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10_000);
  try {
    await drawWithoutTheNet(page.context());
    await open(page, lang);
    if (lang === "no") await expect.poll(async () => (await texts(page)).some((t) => t.includes(says)), { message: `«${says}»`, timeout: 10_000 }).toBe(true);
    await settle(page);
    return await texts(page);
  } finally {
    await page.close();
  }
}

test("every view is in the wiki's language, with no English left on a Norwegian wiki", async ({ browser }) => {
  test.setTimeout(600_000);
  const left = new Map<string, string>();
  const wrong: string[] = [];
  for (let i = 0; i < STATES.length; i += 4) {
    await Promise.all(STATES.slice(i, i + 4).map(async (state) => {
      try {
        const [no, en] = [await visit(browser, state, "no"), await visit(browser, state, "en")];
        const norm = (x: string) => x.replaceAll("-no", "-xx").replaceAll("-en", "-xx");
        const enN = new Set(en.map(norm));
        for (const t of no) if (enN.has(norm(t)) && !SAME.includes(norm(t).split("\t")[1]!)) left.set(norm(t), state[0]);
      } catch (e) {
        wrong.push(`${state[0]}: ${String(e).replace(/\s+/g, " ").slice(0, 300)}`);
      }
    }));
  }
  expect.soft(wrong).toEqual([]);
  expect([...left].map(([t, name]) => `${name}: ${t}`)).toEqual([]);
});

test("`lang` and the words follow the wiki the reader picks, there and back", async ({ page }) => {
  const frame = async (lang: string | null, header: string | null, search: string, tab: string, intro: string) => {
    await expect(page.locator("#wikiSearch")).toHaveAttribute("placeholder", search);
    await expect(page.locator('.wiki-tab[data-tab="timeline"]')).toHaveText(tab);
    await expect(page.locator(".wiki-start .wiki-article-head")).toContainText(intro);
    expect(await page.evaluate(() => [document.documentElement.lang, document.body.getAttribute("lang"), document.querySelector("body > header")!.getAttribute("lang")])).toEqual(["en", lang, header]);
  };
  await page.goto(url("zqwork-no"));
  await frame("nb", "en", "Søk i titler, stikkord og filnavn …", "Tidslinje", "Finn en side med søket");
  await page.selectOption("#wikiSelect", "zqwork-en");
  await frame(null, null, "Search titles, aliases, tags, paths…", "Timeline", "Browse by search");
  await page.selectOption("#wikiSelect", "zqareas-no");
  await frame("nb", "en", "Søk i titler, stikkord og filnavn …", "Tidslinje", "Finn en side med søket");
});

test("the frame keeps the language the page was served with, whatever a later answer says", async ({ page }) => {
  await page.route("**/api/wiki/page?*", async (r) => {
    const at = await r.fetch();
    const body = await at.json();
    await r.fulfill({ response: at, json: { ...body, reader: { ...body.reader, language: "en" } } });
  });
  await page.goto(url("zqwork-no", "&relPath=plans%2Fzqblocks.mdx&lens=all"));
  await expect(page.locator(".wiki-about-btn")).toContainText("Om siden");
  await expect(page.locator("#wikiMoreBtn")).toContainText("Mer");
  await expect(page.locator(".wiki-lens-switch")).toContainText("Oversikt");
  await expect(page.locator(".wiki-lineref-toggle").first()).toContainText("linjehenvisninger");
});

/** A request that fails, the view it is for, what the reader is told, the technical reason, and what an English wiki says. */
const LOGGED_OUT = "Du er logget ut. Last siden på nytt for å logge inn.";
const LOGGED_OUT_EN = "You are logged out. Load the page again to log in.";
type Answer = "abort" | [status: number, body: string];
const refused: Answer = [401, '{"error":"unauthorized"}'];
/** What a proxy or a login page answers with: a status and no JSON. */
const HTML = "<h1>zq</h1>";
const NO_JSON = `Unexpected token '<', "${HTML}" is not valid JSON`;
const PAGE_FAILED = "Kunne ikke hente siden. Prøv igjen om litt.";
const GRAPH_FAILED = "Grafen kan ikke vises. Prøv igjen om litt.";
const SHEET = "&relPath=concepts%2FZqsheet.html";
const FAILS: [name: string, api: string, answer: Answer, wiki: string, view: string, no: string, why: string, en: string][] = [
  ["page", "page?*", [500, '{"error":"no index here"}'], "zqwork", "&relPath=plans%2Fzqplan.mdx", "Kunne ikke hente siden. Prøv igjen om litt.", "HTTP 500: no index here", "no index here"],
  ["page, logged out", "page?*", refused, "zqwork", "&relPath=plans%2Fzqplan.mdx", LOGGED_OUT, "HTTP 401: unauthorized", "unauthorized"],
  ["page, no answer", "page?*", "abort", "zqwork", "&relPath=plans%2Fzqplan.mdx", "Kunne ikke hente siden. Prøv igjen om litt.", "Failed to fetch", "Failed to load page: Failed to fetch"],
  ["page, no JSON", "page?*", [502, HTML], "zqwork", "&relPath=plans%2Fzqplan.mdx", PAGE_FAILED, `HTTP 502: ${NO_JSON}`, `Failed to load page: ${NO_JSON}`],
  ["html page", "page?*", [500, '{"error":"no index here"}'], "zqareas", SHEET, PAGE_FAILED, "HTTP 500: no index here", "no index here"],
  ["html page, no reason", "page?*", [500, "{}"], "zqareas", SHEET, PAGE_FAILED, "HTTP 500", "Failed to load page: HTTP 500"],
  ["html page, logged out", "page?*", refused, "zqareas", SHEET, LOGGED_OUT, "HTTP 401: unauthorized", LOGGED_OUT_EN],
  ["html page, logged out, no JSON", "page?*", [401, HTML], "zqareas", SHEET, LOGGED_OUT, `HTTP 401: ${NO_JSON}`, LOGGED_OUT_EN],
  ["html page, no answer", "page?*", "abort", "zqareas", SHEET, PAGE_FAILED, "Failed to fetch", "Failed to load page: Failed to fetch"],
  ["list", "pages*", [200, "zq"], "zqwork", "", "Kunne ikke hente wikien. Prøv igjen om litt.", "malformed response", "Failed to load wiki: malformed response"],
  ["list, no answer", "pages*", "abort", "zqwork", "", "Kunne ikke hente wikien. Prøv igjen om litt.", "Failed to fetch", "Failed to load wiki: Failed to fetch"],
  ["list, logged out", "pages*", refused, "zqwork", "", LOGGED_OUT, "HTTP 401: unauthorized", "No wiki named zqwork-en. Add it as a bot wikiDir or a WIKI_EXTRA entry."],
  ["areas", "areas*", [500, "{}"], "zqareas", "&area=zqa", "Kunne ikke hente områdene.", "HTTP 500", "Couldn’t load the areas: HTTP 500"],
  ["areas, logged out", "areas*", refused, "zqareas", "&area=zqa", LOGGED_OUT, "HTTP 401", "Couldn’t load the areas: HTTP 401"],
  ["efforts", "efforts*", [500, "{}"], "zqwork", "&effort=zqharbour", "Kunne ikke hente innsatsene.", "HTTP 500", "Couldn’t load the published efforts: HTTP 500"],
  ["efforts, logged out", "efforts*", refused, "zqwork", "&effort=zqharbour", LOGGED_OUT, "HTTP 401", "Couldn’t load the published efforts: HTTP 401"],
  ["graph", "graph?*", [500, '{"error":"no index here"}'], "zqwork", "&relPath=plans%2Fzqplan.mdx&display=graph", "Grafen kan ikke vises. Prøv igjen om litt.", "HTTP 500: no index here", "no index here"],
  ["graph, logged out", "graph?*", refused, "zqwork", "&relPath=plans%2Fzqplan.mdx&display=graph", LOGGED_OUT, "HTTP 401: unauthorized", "unauthorized"],
  ["graph, no JSON", "graph?*", [502, HTML], "zqwork", "&relPath=plans%2Fzqplan.mdx&display=graph", GRAPH_FAILED, `HTTP 502: ${NO_JSON}`, "Graph unavailable."],
  ["graph, logged out, no JSON", "graph?*", [401, HTML], "zqwork", "&relPath=plans%2Fzqplan.mdx&display=graph", LOGGED_OUT, `HTTP 401: ${NO_JSON}`, "Graph unavailable."],
  ["graph, no answer", "graph?*", "abort", "zqwork", "&relPath=plans%2Fzqplan.mdx&display=graph", GRAPH_FAILED, "Failed to fetch", "Graph unavailable."],
];
for (const [name, api, answer, wiki, view, no, why, en] of FAILS) {
  test(`a request that fails is told in plain words, its reason in a hover: ${name}`, async ({ page }) => {
    await page.route(`**/api/wiki/${api}`, (r) => (answer === "abort" ? r.abort() : r.fulfill({ status: answer[0], body: answer[1] })));
    await page.goto(url(`${wiki}-no`, view));
    const said = page.getByText(no, { exact: true });
    await expect(said.first()).toBeVisible();
    for (const el of await said.all()) await expect(el).toHaveAttribute("title", why);
    expect(await page.locator("body").innerText()).not.toContain(why.replace(/^HTTP \d+: /, ""));
    await page.goto(url(`${wiki}-en`, view));
    await expect(page.getByText(en, { exact: true }).first()).toBeVisible();
    await expect(page.getByTitle(why, { exact: true })).toHaveCount(0);
  });
}

for (const [lang, said, none] of [["no", LOGGED_OUT, "Koblingene kan ikke vises."], ["en", LOGGED_OUT_EN, "Connections unavailable."]] as const) {
  test(`an HTML page after the login is over: a sentence in place of the frame, and the right pane is done (${lang})`, async ({ page }) => {
    for (const api of ["page?*", "html?*"]) await page.route(`**/api/wiki/${api}`, (r) => r.fulfill({ status: 401, json: { error: "unauthorized", reason: "zq" } }));
    await page.goto(url(`zqareas-${lang}`, SHEET));
    await expect(page.locator("#connBody")).toHaveText(none);
    await expect(page.locator("#articleWrap > [data-load-error='failed']")).toHaveText(said);
    await expect(page.locator(".wiki-explainer-frame")).toHaveCount(0);
    await expect(page.locator("#articleWrap h1")).toHaveText("Zqsheet");
  });
}

test("an HTML page that is gone says so, and one that failed stays under the graph", async ({ page }) => {
  await page.route("**/api/wiki/page?*", (r) => r.fulfill({ status: 404, json: { error: 'no wiki page for relPath "zq"' } }));
  await page.goto(url("zqareas-no", SHEET));
  await expect(page.locator("#articleWrap > [data-load-error='gone']")).toHaveText("Denne siden finnes ikke i wikien.");
  await page.evaluate(() => document.getElementById("articleWrap")!.classList.add("wiki-graph-on"));
  await expect(page.locator("#articleWrap > [data-load-error]")).toBeHidden();
});

for (const [name, body] of [["JSON", '{"error":"unauthorized"}'], ["no JSON", HTML]] as const) {
  test(`a late failure of an HTML page leaves the page opened since alone (${name})`, async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/wiki/page?*Zqsheet*", async (r) => { await held; await r.fulfill({ status: 401, body }); });
    await page.goto(url("zqareas-no", SHEET));
    await expect(page.locator(".wiki-explainer-frame")).toBeVisible();
    await page.locator('.wiki-list-item[data-relpath="concepts/Zqalfa.md"]').first().click();
    await expect(page.locator("#articleWrap .wiki-article")).toContainText("Zqword");
    await expect(page.locator("#connBody .wiki-conn-group").first()).toBeVisible();
    const late = page.waitForResponse((r) => /api\/wiki\/page\?.*Zqsheet/.test(r.url()));
    release();
    await late;
    await settle(page);
    await expect(page.locator("#connBody .wiki-conn-group").first()).toBeVisible();
    await expect(page.locator("#articleWrap .wiki-article")).toContainText("Zqword");
    await expect(page.locator("[data-load-error]")).toHaveCount(0);
  });
}

test("a wiki's own word for a type stands wherever the type is named; without one the built-in word does", async ({ page }) => {
  const named = async (lang: string) => {
    const at = async (sel: string) => (await page.locator(sel).allTextContents()).map((x) => x.replace(/ \d+$/, "").trim());
    await page.goto(url(`zqown-${lang}`));
    await expect(page.locator(".wiki-list-item")).toHaveCount(4);
    const out: Record<string, string[]> = { hubs: await at(".wiki-start h2, .wiki-start h3"), icons: [...new Set(await at(".wiki-list-item .wiki-type-icon title"))].sort() };
    await page.click("#wikiFiltersBtn");
    out.filter = (await at("#typeChips .wiki-chip")).slice(1);
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("zqalfa");
    out.find = [(await page.locator(".wiki-find-type").first().textContent())!];
    await page.goto(url(`zqown-${lang}`, "&relPath=zqmisc%2FZqalfa.md&lens=all"));
    await expect(page.locator(".wiki-conn-group").first()).toBeVisible();
    out.badge = await at(".wiki-article-head .wiki-badge");
    out.links = [...new Set(await at(".wiki-conn-group"))].sort();
    await page.goto(url(`zqown-${lang}`, "&relPath=zqmisc%2FZqalfa.md&display=graph"));
    await expect(page.locator(".wiki-graph-node").first()).toBeVisible();
    out.graph = [...new Set(await at('.wiki-graph-lane[data-lane="page"] .wiki-graph-node-hint'))].sort();
    return out;
  };
  expect(await named("no")).toEqual({
    hubs: ["Zqideer med flest lenker", "Kilder med flest lenker", "Report med flest lenker"], icons: ["Report", "Zqideer", "kilde"], filter: ["Zqideer", "Kilder", "Report"],
    find: ["Zqideer"], badge: ["Zqideer"], links: ["Kilder", "Report", "Zqideer"], graph: ["Report", "Zqideer", "kilde"],
  });
  expect(await named("en")).toEqual({
    hubs: ["Top concepts by connections", "Top sources by connections", "Top report by connections"], icons: ["concept", "report", "source"], filter: ["Concepts", "Sources", "Report"],
    find: ["concept"], badge: ["concept"], links: ["Concepts", "Report", "Sources"], graph: ["concept", "report", "source"],
  });
});

/** What the page list is answered with: its pages, none, the state of its copy, or no list. */
type List = "held" | "failed" | "pages" | "none" | { mirror: string; last: number | null; pages?: true };
const [NONE_FIT, NONE, FETCHING, NOT_FETCHED, COPYING] = ["Ingen sider passer.", "Wikien har ingen sider ennå.", "Henter sidene …", "Kunne ikke hente sidene.", "Wikien blir hentet nå. Noen sider kan mangle."];
/** A page list with nothing to show: the answers to its requests in turn, and what the list and the timeline say after each. */
const EMPTY_LISTS: [name: string, steps: [List, string][]][] = [
  ["on its way, then failed", [["held", FETCHING], ["failed", NOT_FETCHED]]],
  ["failed, then come and empty", [["failed", NOT_FETCHED], ["none", NONE]]],
  ["empty", [["none", NONE]]],
  ["pages the search does not fit, then a failed refresh", [["pages", NONE_FIT], ["failed", NONE_FIT]]],
  ["first copy, then a finished and empty one", [[{ mirror: "starting", last: null }, COPYING], ["none", NONE]]],
  ["first copy with some pages", [[{ mirror: "starting", last: null, pages: true }, NONE_FIT]]],
  ["a copy without some of its pages, none of them here", [[{ mirror: "degraded", last: null }, NOT_FETCHED], [{ mirror: "degraded", last: 1 }, NOT_FETCHED]]],
  ["a copy that cannot be updated, no page here", [[{ mirror: "failing", last: null }, NOT_FETCHED], [{ mirror: "refused", last: null }, NOT_FETCHED]]],
  ["a copy out of date, with pages", [[{ mirror: "degraded", last: 1, pages: true }, NONE_FIT]]],
];
for (const [name, steps] of EMPTY_LISTS) {
  test(`the list and the timeline say that the wiki has no pages only when that is known: ${name}`, async ({ page }) => {
    for (const lang of ["no", "en"] as const) {
      let answer = steps[0]![0];
      let release = () => {};
      await page.route("**/api/wiki/pages*", async (r) => {
        if (answer === "held") await new Promise<void>((go) => (release = go));
        if (answer === "failed") return r.fulfill({ status: 500, body: "{}" });
        const at = await r.fetch();
        const body = await at.json();
        const none = answer === "none" || (typeof answer === "object" && !answer.pages);
        const mirror = typeof answer === "object" ? { mirror: { health: answer.mirror, lastSuccessAt: answer.last, consecutiveFailures: 1, failedObjects: 1 } } : {};
        await r.fulfill({ response: at, json: { ...body, ...(none ? { pages: [] } : {}), ...mirror } });
      });
      const listed = () => page.waitForResponse("**/api/wiki/pages*");
      /** Back to the first page, which draws it without asking for the list. */
      const drawStart = async () => {
        await page.evaluate(() => { history.pushState({}, "", location.href); history.back(); });
        await expect(page.locator(".wiki-start")).toBeVisible();
      };
      const first = answer === "held" ? null : listed();
      await page.goto(url(`zqwork-${lang}`, "&view=timeline"));
      await first;
      if (answer === "failed") {
        // Nothing has been searched for: the list is as empty as it was.
        await expect(page.locator("#articleWrap > [data-load-error='failed']")).toBeVisible();
        await expect(page.locator("#wikiList")).toBeEmpty();
      }
      await drawStart();
      await page.fill("#wikiSearch", "zqzqzq");
      const says = async (text: string) => {
        const [list, timeline] = lang === "en" ? ["No pages match.", "No dated pages match the current filters."] : [text, text === NONE_FIT ? "Ingen sider med dato passer med filtrene." : text];
        await expect.soft(page.locator("#wikiList > .wiki-conn-empty")).toHaveText(list);
        await expect.soft(page.locator("#startBody > .wiki-conn-empty")).toHaveText(timeline);
      };
      await says(steps[0]![1]);
      for (const [i, [next, text]] of steps.slice(1).entries()) {
        const came = listed();
        answer = next;
        // The reader is back in the tab a while later, which asks for the list again.
        if (steps[i]![0] === "held") release();
        else await page.evaluate((ms) => { const now = Date.now() + ms; Date.now = () => now; window.dispatchEvent(new Event("focus")); }, 31_000);
        await came;
        await settle(page);
        // A failed first request puts its message where the first page was.
        if (next === "failed" && steps[i]![0] === "held") await expect(page.locator("#wikiList > .wiki-conn-empty")).toHaveText(lang === "en" ? "No pages match." : text);
        if (!(await page.locator(".wiki-start").isVisible())) await drawStart();
        await says(text);
      }
      await page.unrouteAll({ behavior: "ignoreErrors" });
    }
  });
}

test("a page's role in an effort has the built-in word on its row", async ({ page }) => {
  for (const [lang, roles] of [["no", ["plan", "rapport"]], ["en", ["plan", "report"]]] as const) {
    await page.goto(url(`zqwork-${lang}`, "&effort=zqharbour"));
    await expect(page.locator(".wiki-ef-role").first()).toBeVisible();
    expect([...new Set(await page.locator(".wiki-ef-role").allTextContents())].sort()).toEqual([...roles]);
  }
});

test("the button on a code block takes the nearest `lang` above it: `body` here, `html` on the chat's page", async ({ page }) => {
  await page.goto(url("zqwork-no", "&relPath=plans%2Fzqblocks.mdx"));
  const button = page.locator(".fence-copy").first();
  await expect(button).toHaveAccessibleName("Kopier koden");
  await page.evaluate(() => {
    document.body.removeAttribute("lang");
    document.documentElement.lang = "nb";
    navigator.clipboard.writeText = async () => {};
  });
  await button.click();
  await expect(button).toHaveText("Kopiert");
  await expect(button).toHaveAccessibleName("Kopiert");
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error("zq"); };
    document.execCommand = () => false;
  });
  await button.click();
  await expect(button).toHaveText("Fikk ikke kopiert");
  await page.evaluate(() => void (document.documentElement.lang = "en"));
  await button.click();
  await expect(button).toHaveText("Copy failed");
  await expect(button).toHaveAccessibleName("Copy failed code block");
});

/** The frame's own parts whose words are cut: narrower than their text, or past the edge of the window. */
const cut = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const ink = document.createElement("canvas").getContext("2d")!;
    const wide = (el: Element, text: string) => {
      const c = getComputedStyle(el);
      ink.font = c.font;
      return ink.measureText(text).width + parseFloat(c.paddingLeft) + parseFloat(c.paddingRight);
    };
    const out: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth) out.push(`the page is ${document.documentElement.scrollWidth} px wide`);
    const parts = "button, summary, label, .wiki-count, .wiki-sec-label, .wiki-empty-state, .wiki-conn-empty, .wiki-conn-label, .wiki-start h1, .wiki-hub-sub, .wiki-mirror-status, .wiki-ef-tldr-label, .wiki-ef-h";
    for (const el of document.querySelectorAll<HTMLElement>(".wiki-layout :is(" + parts + "), .wiki-find *")) {
      const box = el.getBoundingClientRect();
      if (!box.width || !el.checkVisibility({ visibilityProperty: true }) || el.classList.contains("wiki-sr-only") || el.closest("[inert], .wiki-graph-node")) continue;
      const text = el.textContent!.replace(/\s+/g, " ").trim();
      if (/^\W*zq/i.test(text)) continue;
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "visible") out.push(`${el.className}: ${text}`);
      if (box.right > innerWidth + 1 || box.left < -1) out.push(`outside: ${el.className}: ${text}`);
    }
    for (const el of document.querySelectorAll<HTMLSelectElement>(".wiki-layout select")) {
      if (el.checkVisibility() && wide(el, el.selectedOptions[0]?.text ?? "") > el.clientWidth + 1) out.push(`select: ${el.selectedOptions[0]!.text}`);
    }
    for (const el of document.querySelectorAll<HTMLInputElement>(".wiki-layout input[placeholder], .wiki-find input")) {
      if (el.checkVisibility() && !el.value && wide(el, el.placeholder) > el.clientWidth + 1) out.push(`placeholder: ${el.placeholder}`);
    }
    return out;
  });

for (const width of [390, 768, 1280]) {
  test(`no word of the frame is cut at ${width} px`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 844 });
    const found: string[] = [];
    const look = async (name: string, says: string) => {
      await expect.poll(async () => (await texts(page)).some((t) => t.includes(says)), { message: `${name}: «${says}»` }).toBe(true);
      await settle(page);
      for (const t of await cut(page)) found.push(`${name}: ${t}`);
    };
    const list = async () => { if (width < 1000) await page.click("#wikiRailToggle"); };
    await page.goto(url("zqareas-no"));
    await look("start", "Flest lenker");
    await list();
    await page.click("#wikiFiltersBtn");
    await look("list", "Alle typer");
    await page.goto(url("zqwork-no"));
    await look("work", "Tidslinje");
    await list();
    await look("tabs", "Innsatser");
    await page.click("#wikiOptionsBtn");
    await look("options", "samle etter innsats");
    await page.goto(url("zqwork-no", "&relPath=plans%2Fzqplan.mdx&lens=all"));
    await look("page", "Pågår");
    await page.click("#wikiMoreBtn");
    await look("more", "Vis i sidelisten");
    await page.goto(url("zqwork-no", "&effort=zqharbour"));
    await look("effort", "Del-innsatser");
    await page.goto(url("zqwork-no", "&relPath=plans%2Fzqplan.mdx&lens=all&display=graph"));
    await look("graph", "Kolonner");
    await page.keyboard.press("ControlOrMeta+k");
    await look("find", "Skriv for å finne sider i denne wikien.");
    expect(found).toEqual([]);
  });
}
