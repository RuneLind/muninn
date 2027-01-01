import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setHomeShowsDay } from "../../home-day.ts";
import { setPageMapShown } from "../../page-map-shown.ts";
import { ROUTE_GROUPS, type RouteGroup } from "../../route-groups.ts";
import { renderSearchSlidesPage } from "../search-slides-page.ts";
import { renderNav } from "../shared-styles.ts";
import { renderSummariesDiscoverPage } from "../summaries-discover-page.ts";
import { renderSummariesPromptsPage } from "../summaries-prompts-page.ts";
import { renderWikiGardenerPage } from "../wiki-gardener-page.ts";
import { menuFor, ownPages, siteHeaderHtml, type NavPage, type SiteHeaderOptions } from "./site-nav.ts";
import { ownPagesFor } from "./wiki-find.ts";

const QUIZ = "/wiki?wiki=w&quiz=1";
beforeEach(() => { setHomeShowsDay(() => true); setPageMapShown(() => true); });
afterEach(() => { setHomeShowsDay(() => false); setPageMapShown(() => false); });

const header = (over: Partial<SiteHeaderOptions> = {}) => siteHeaderHtml({ active: "chat", profile: "default", extra: "", theme: "", ...over });
/** «address label», and «*» for the page one is on, as the row, the panel under «More» and the sheet show them. */
const links = (html: string) => [...html.matchAll(/<a href="([^"]+)" class="([^"]+)"([^>]*)>([^<]*)/g)].map(([, href, cls, rest, label]) => {
  expect(rest!.includes('aria-current="page"')).toBe(/\bactive\b/.test(cls!));
  return `${href} ${label}${/\bactive\b/.test(cls!) ? " *" : ""}`;
});
const part = (html: string, from: string, to: string) => { const i = html.indexOf(from); return i < 0 ? "" : html.slice(i, html.indexOf(to, i)); };
const row = (html: string) => links(part(html, '<nav class="nav-row"', "<details").replace(/ nav-current/g, ""));
const groups = (html: string) => [...html.matchAll(/<b>([^<]*)<\/b>([\s\S]*?)<\/div>/g)].map(([, title, items]) => [title!, ...links(items!)]);
const panel = (html: string) => groups(part(html, '<div class="nav-more-panel"', "</details>"));
const sheet = (html: string) => part(html, '<nav class="nav-sheet"', "</nav>");

const ROW = ["/ Today", "/wiki Wiki", "/chat Chat", "/summaries Summaries", "/search/slides Slides", "/research Research", "/search Search", "/plans Plans"];
const KNOWLEDGE = ["Knowledge", "/wiki/gardener Gardener", "/summaries/discover Discover", "/wiki/map Map", "/graph Graph", "/answer-checks Answer checks"];
const SETUP = ["Setup and tools", "/models Models", "/indexing Indexing", "/summaries/prompts Capture prompts", "/jira Jira", "/serena Serena", "/mcp-debug MCP Debug", "/benchmark Benchmark"];

describe("the menu", () => {
  test("the default profile has every page, in the row and in three groups", () => {
    const html = header({ active: "today" });
    expect(row(html)).toEqual(["/ Today *", ...ROW.slice(1)]);
    expect(panel(html)).toEqual([["Is it working?", "/status Status", "/agents Agents", "/traces Traces", "/logs Logs", "/usage Usage"], KNOWLEDGE, SETUP]);
    expect(html).toContain("Status<small>what needs attention, and what just happened</small>");
  });

  test("where `/` is not the page for a day it is the Dashboard, and there is no Status", () => {
    setHomeShowsDay(() => false);
    const html = header({ active: "dashboard" });
    expect(row(html)).toEqual(["/ Dashboard *", ...ROW.slice(1)]);
    expect(panel(html)[0]).toEqual(["Is it working?", "/agents Agents", "/traces Traces", "/logs Logs", "/usage Usage"]);
    expect(html).toContain('<span class="nav-here">Dashboard</span>');
  });

  test("the map has a row only where the wiki has one, and never on nais", () => {
    expect(row(header({ active: "map" })).at(-1)).toBe("/wiki/map Map *");
    expect(renderNav("chat", { profile: "nais" })).not.toContain("/wiki/map");
    // Nor is the disk asked there.
    let asked = 0;
    setPageMapShown(() => (asked++, true));
    renderNav("chat", { profile: "nais" });
    expect(asked).toBe(0);
    setPageMapShown(() => false);
    expect(panel(header())[1]).toEqual(KNOWLEDGE.filter((l) => !l.includes("map")));
    expect(renderNav("chat")).not.toContain("/wiki/map");
  });

  test("«map» and «kart» find the map alone where it has a row, and else the graph; «graf» is always the graph", () => {
    const found = (profile: "default" | "nais") => ["map", "kart", "graf"].map((typed) => ownPagesFor(typed, ownPages(profile)).map((p) => p.href));
    const MAP = ["/wiki/map"], GRAPH = ["/graph"];
    expect([found("default"), found("nais")]).toEqual([[MAP, MAP, GRAPH], [GRAPH, GRAPH, GRAPH]]);
    setPageMapShown(() => false);
    expect([found("default"), found("nais")]).toEqual([[GRAPH, GRAPH, GRAPH], [GRAPH, GRAPH, GRAPH]]);
  });

  test("nais has only what it serves, and its own name for the answer checks", () => {
    setHomeShowsDay(() => false);
    const html = header({ profile: "nais" });
    expect(row(html)).toEqual(["/ Dashboard", "/wiki Wiki", "/chat Chat *", "/research Research", "/search Search"]);
    expect(panel(html)).toEqual([
      ["Is it working?", "/agents Agents", "/traces Traces", "/usage Usage"],
      ["Knowledge", "/graph Graph", "/answer-checks Sjekk av svar"],
      ["Setup and tools", "/models Models", "/indexing Indexing", "/jira Jira", "/serena Serena", "/mcp-debug MCP Debug"],
    ]);
    // Neither in a link nor in a script: the page would be a 404.
    for (const gone of ["/plans", "/logs", "/summaries", "/wiki/gardener", "/benchmark"]) expect(renderNav("chat", { profile: "nais" })).not.toContain(`"${gone}`);
  });

  test("a group with nothing left goes, and «More» when all are gone", () => {
    setHomeShowsDay(() => false);
    const without = (...kept: RouteGroup[]) => { const gone = new Set(ROUTE_GROUPS.filter((g) => !kept.includes(g))); return header({ menu: menuFor("default", gone) }); };
    expect(panel(without("logs", "jira"))).toEqual([["Is it working?", "/logs Logs"], ["Setup and tools", "/jira Jira"]]);
    const none = without();
    expect(row(`${none}<details`)).toEqual(["/ Dashboard", "/chat Chat *"]);
    expect(none).not.toContain("nav-more");
    expect(groups(sheet(none))).toEqual([]);
  });

  test("the phone's sheet has the same links as the row and the panel", () => {
    for (const profile of ["default", "nais"] as const) {
      const html = header({ profile, active: "agents" });
      const daily = row(html).filter((l) => l !== "/agents Agents *");
      expect(links(part(sheet(html), '<div class="nav-group nav-daily">', "</div>"))).toEqual(daily);
      expect(groups(sheet(html))).toEqual(panel(html));
    }
  });

  test("a page is marked once in each list, and one under More also stands in the row, after Plans", () => {
    const { daily, more } = menuFor("default");
    const under = more.flatMap((g) => g.entries);
    expect(new Set([...daily, ...under].map((e) => e.page)).size).toBe(25);
    for (const entry of [...daily, ...under]) {
      const html = header({ active: entry.page }), mine = `${entry.href} ${entry.label} *`, inMore = under.includes(entry);
      expect([entry.page, row(html)]).toEqual([entry.page, inMore ? [...ROW, mine] : ROW.map((l) => (mine.startsWith(l) ? mine : l))]);
      const marked = (all: string[]) => all.filter((l) => l.endsWith("*"));
      expect([entry.page, marked(panel(html).flat()), marked(links(sheet(html)))]).toEqual([entry.page, inMore ? [mine] : [], [mine]]);
      expect(html.includes("nav-more has-current")).toBe(inMore);
      expect(html).toContain(`<span class="nav-here">${entry.label}</span>`);
    }
  });
});

describe("role `user`", () => {
  test("on nais: Wiki, Chat and, where there is one, the quiz, with no menu", () => {
    const html = header({ profile: "nais", role: "user", quizHref: QUIZ });
    expect(row(html + "<details")).toEqual(["/wiki Wiki", "/chat Chat *", "/wiki?wiki=w&amp;quiz=1 Quiz"]);
    expect([...html.matchAll(/data-user-nav="(\w+)"/g)].map((m) => m[1])).toEqual(["wiki", "chat", "quiz"]);
    expect(links(header({ profile: "nais", role: "user", active: "wiki" }))).toEqual(["/wiki Wiki *", "/chat Chat"]);
    expect(html).not.toMatch(/<details|nav-here|nav-sheet/);
  });

  test("a quiz address cannot leave its attribute", () => {
    expect(header({ profile: "nais", role: "user", quizHref: '/wiki?wiki="><b>' })).toContain('href="/wiki?wiki=&quot;&gt;&lt;b&gt;"');
  });

  test("on the default profile it reaches the chat only, and has no links", () => {
    const html = renderNav("chat", { profile: "default", role: "user", quizHref: QUIZ });
    expect(html).not.toMatch(/<nav|<a |<details/);
    expect(html).not.toContain('a[href="/wiki"]');
  });
});

test("the pages that stood under a neighbour's name mark themselves", async () => {
  const pages: [NavPage, string][] = [
    ["slides", await renderSearchSlidesPage({ slides: true })],
    ["discover", await renderSummariesDiscoverPage({ shelves: [], hidden: 0 })],
    ["prompts", renderSummariesPromptsPage({ botName: "harbour", botDir: "", bots: [], kinds: [], rows: [], visualDetail: "" })],
    ["gardener", await renderWikiGardenerPage()],
  ];
  for (const [page, html] of pages) {
    const { label } = [...menuFor("default").daily, ...menuFor("default").more.flatMap((g) => g.entries)].find((e) => e.page === page)!;
    expect(new Set([...part(html, "<header>", "</header>").matchAll(/aria-current="page">([^<]*)/g)].map((m) => m[1]))).toEqual(new Set([label]));
  }
});

describe("the find box", () => {
  const box = (html: string) => [html.includes('id="navFind"'), html.includes("/find-box.js"), html.includes("window.__find")];

  test("every page has its button and its small piece; the reader has the button and the pages, and its own keys", () => {
    expect(box(renderNav("chat"))).toEqual([true, true, true]);
    expect(box(renderNav("wiki"))).toEqual([true, true, true]);
    expect(box(renderNav("wiki", { reader: true }))).toEqual([true, false, true]);
  });

  test("neither for role user nor where the wiki tools are not served", () => {
    expect(box(renderNav("chat", { role: "user" }))).toEqual([false, false, false]);
    expect(box(renderNav("chat", { profile: "nais" }))).toEqual([false, false, false]);
    expect(box(renderNav("wiki", { profile: "nais", reader: true }))).toEqual([false, false, false]);
  });

  test("it knows the menu's pages and no other, and the script is one a browser can read", () => {
    const html = renderNav("chat"), menu = menuFor("default");
    const own = JSON.parse(html.match(/window\.__find = \{ own: (\[.*?\]), code: null \}/)![1]!) as { href: string; label: string }[];
    expect(own.map((p) => `${p.href} ${p.label}`)).toEqual([...menu.daily, ...menu.more.flatMap((g) => g.entries)].map((e) => `${e.href} ${e.label}`));
    for (const [, js] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) expect(() => new Function(js!)).not.toThrow();
  });
});
