/**
 * The header every page has: one row, what a day uses in it and the rest under «More ▾». `MENU` is the one list the row,
 * the panel and the phone's sheet are made from. A page draws it through `renderNav` (`shared-styles.ts`).
 * Playwright's specs load this module in Node, so it imports nothing that needs Bun.
 */
import type { AuthRole } from "../../../auth/role.ts";
import type { MuninnProfile } from "../../../config.ts";
import { escHtml } from "../../../utils/escape-html.ts";
import { homeShowsDay } from "../../home-day.ts";
import { droppedRouteGroups, servesWikiReadSliceOnly, type RouteGroup } from "../../route-groups.ts";
import { LAST_WIKI_KEY } from "./wiki-home.ts";

export type NavPage = "today" | "dashboard" | "traces" | "search" | "slides" | "research" | "logs" | "mcp-debug" | "chat" | "summaries" | "discover" | "prompts" | "serena" | "wiki" | "gardener" | "graph" | "plans" | "benchmark" | "models" | "indexing" | "agents" | "jira" | "answer-checks";
/** `group` is the route group that serves the page: a profile without it has no such page, and so no link. Null is served
 *  everywhere. `what` is the small line in the panel. */
type NavEntry = { page: NavPage; href: string; label: string; group: RouteGroup | null; what?: string };
type NavGroup = { title: string; entries: NavEntry[] };

type Menu = { daily: NavEntry[]; more: NavGroup[] };

const MENU: Menu = {
  daily: [
    { page: "today", href: "/", label: "Today", group: null },
    { page: "wiki", href: "/wiki", label: "Wiki", group: "wiki-read" },
    { page: "chat", href: "/chat", label: "Chat", group: null },
    { page: "summaries", href: "/summaries", label: "Summaries", group: "summaries" },
    { page: "slides", href: "/search/slides", label: "Slides", group: "summaries" },
    { page: "research", href: "/research", label: "Research", group: "research" },
    { page: "search", href: "/search", label: "Search", group: "search" },
    { page: "plans", href: "/plans", label: "Plans", group: "plans" },
  ],
  more: [
    { title: "Is it working?", entries: [
      { page: "dashboard", href: "/status", label: "Status", group: null, what: "what needs attention, and what just happened" },
      { page: "agents", href: "/agents", label: "Agents", group: "agents", what: "running, next and finished" },
      { page: "traces", href: "/traces", label: "Traces", group: "traces", what: "every run, step by step" },
      { page: "logs", href: "/logs", label: "Logs", group: "logs" },
    ] },
    { title: "Knowledge", entries: [
      { page: "gardener", href: "/wiki/gardener", label: "Gardener", group: "wiki-gardener", what: "drafts that wait for you" },
      { page: "discover", href: "/summaries/discover", label: "Discover", group: "summaries", what: "videos worth saving" },
      { page: "graph", href: "/graph", label: "Graph", group: "graph" },
      { page: "answer-checks", href: "/answer-checks", label: "Answer checks", group: "data" },
    ] },
    { title: "Setup and tools", entries: [
      { page: "models", href: "/models", label: "Models", group: "models" },
      { page: "indexing", href: "/indexing", label: "Indexing", group: "indexing" },
      { page: "prompts", href: "/summaries/prompts", label: "Capture prompts", group: "summaries" },
      { page: "jira", href: "/jira", label: "Jira", group: "jira" },
      { page: "serena", href: "/serena", label: "Serena", group: "tools" },
      { page: "mcp-debug", href: "/mcp-debug", label: "MCP Debug", group: "tools" },
      { page: "benchmark", href: "/benchmark", label: "Benchmark", group: "benchmark" },
    ] },
  ],
};

/** The menu's name for the page, and the page's own title. */
export const answerChecksLabel = (profile: MuninnProfile): string => (profile === "nais" ? "Sjekk av svar" : "Answer checks");

/** The menu as this instance serves it. Where `/` is not the page for a day it is the old dashboard, which is `/status` too. */
export function menuFor(profile: MuninnProfile, dropped = droppedRouteGroups(profile)): Menu {
  const day = homeShowsDay();
  const served = (entries: NavEntry[]) => entries
    .filter((e) => (e.group === null || !dropped.has(e.group)) && (day || e.href !== "/status"))
    .map((e): NavEntry => (e.page === "today" && !day ? { ...e, page: "dashboard", label: "Dashboard" } : e.page === "answer-checks" ? { ...e, label: answerChecksLabel(profile) } : e));
  return { daily: served(MENU.daily), more: MENU.more.map((g) => ({ ...g, entries: served(g.entries) })).filter((g) => g.entries.length > 0) };
}

export type SiteHeaderOptions = {
  active: NavPage; profile: MuninnProfile; role?: AuthRole | null; quizHref?: string | null;
  /** What stands to the right, in this order: what goes on, the bots, the connection. */
  extra: string; theme: string;
  menu?: Menu;
};

export function siteHeaderHtml({ active, profile, role, quizHref, extra, theme, menu = menuFor(profile) }: SiteHeaderOptions): string {
  const title = `<h1 title="Press ⇧M (Shift+M) to hide or show the header"><span>M</span>uninn</h1>`;
  const mark = (on: boolean) => (on ? ' aria-current="page"' : "");
  if (role === "user") {
    // data-user-nav: the reader moves the mark between Wiki and Quiz (`markUserNav`).
    const link = (page: string, href: string, label: string) => `<a href="${escHtml(href)}" class="nav-link${page === active ? " active" : ""}" data-user-nav="${page}"${mark(page === active)}>${label}</a>`;
    // Off the wiki read slice this role reaches the chat only.
    const links = servesWikiReadSliceOnly(profile) ? `<nav class="nav-row" aria-label="Main">${link("wiki", "/wiki", "Wiki")}${link("chat", "/chat", "Chat")}${quizHref ? link("quiz", quizHref, "Quiz") : ""}</nav>` : "";
    return `<header class="nav-few">${title}${links}${extra}${theme}</header>`;
  }
  const { daily, more } = menu, current = more.flatMap((g) => g.entries).find((e) => e.page === active), here = current ?? daily.find((e) => e.page === active);
  const link = (e: NavEntry) => `<a href="${e.href}" class="nav-link${e === current ? " nav-current" : ""}${e === here ? " active" : ""}"${mark(e === here)}>${e.label}</a>`;
  const item = (e: NavEntry) => `<a href="${e.href}" class="nav-item${e === here ? " active" : ""}"${mark(e === here)}>${e.label}${e.what ? `<small>${e.what}</small>` : ""}</a>`;
  const groups = more.map((g) => `<div class="nav-group"><b>${g.title}</b>${g.entries.map(item).join("")}</div>`).join("");
  const panel = groups && `<details class="nav-dropdown nav-more${current ? " has-current" : ""}"><summary class="nav-link">More <span class="nav-caret" aria-hidden="true"></span></summary><div class="nav-more-panel">${groups}</div></details>`;
  return `<header>${title}
    <nav class="nav-row" aria-label="Main">${daily.map(link).join("")}${current ? link(current) : ""}${panel}</nav>
    <span class="nav-here">${here?.label ?? ""}</span>${extra}${theme}
    <details class="nav-dropdown nav-menu"><summary><span class="nav-bars" aria-hidden="true"></span>Menu</summary><nav class="nav-sheet" aria-label="Main"><div class="nav-group nav-daily">${daily.map(item).join("")}</div>${groups}</nav></details>
  </header>`;
}

/** Where the bots have a row of their own, where role `user` has it, and where the menu is a button with a sheet. */
const BELOW = "(max-width: 1399.98px)", FEW_BELOW = "(max-width: 600.98px)", SHEET_BELOW = "(max-width: 900.98px)";
/** The bots in a row of their own, under the first. `header` says whose. */
const botsBelow = (header: string) => `
      html:not(.header-hidden):has(> body > ${header} > .bot-selector) { --header-h: 89px; }
      body > ${header} > .bot-selector { position: absolute; inset: 48px 0 auto; height: 40px; padding: 0 16px; border-top: 1px solid var(--border-subtle); }`;
/** The mark of the page one is on: a line under it. A border, because forced colours take shadows and grounds away. */
const LINE = "height: 48px; padding-top: 2px; border-bottom: 2px solid var(--accent); border-radius: 0; color: var(--text-primary); font-weight: 600; background: none;";

export const SITE_NAV_STYLES = `
    /* The header (components/site-nav.ts). --header-h is its real height; a page that fills the screen subtracts it. */
    html { --header-h: 49px; }
    body > header {
      position: relative; flex: none; height: var(--header-h); padding: 0 20px;
      display: flex; align-items: flex-start; gap: 14px;
      background: var(--bg-panel); border-bottom: 1px solid var(--border-primary);
    }
    body > header > * { height: 48px; display: flex; align-items: center; flex: none; margin: 0; }
    body > header h1 { font-size: 16px; font-weight: 650; letter-spacing: -0.01em; color: var(--text-primary); }
    body > header h1 span { color: var(--accent); }
    body > header > .nav-row { position: relative; margin-left: 4px; margin-right: auto; }
    body > header > h1:not(:has(~ .nav-row)) { margin-right: auto; }
    .nav-link {
      display: inline-flex; align-items: center; height: 30px; padding: 0 10px; border-radius: 8px;
      font-size: 13px; white-space: nowrap; color: var(--text-muted); text-decoration: none; transition: color 0.15s, background 0.15s;
    }
    .nav-link:hover, .nav-dropdown[open] > summary { color: var(--text-primary); background: var(--bg-hover); }
    .nav-link.active { ${LINE} }
    body > header :is(a, button, summary):focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: 8px; }
    .nav-dropdown > summary { list-style: none; cursor: pointer; user-select: none; gap: 4px; }
    .nav-dropdown > summary::-webkit-details-marker { display: none; }
    /* Drawn: the sign for it is another one in each browser, and very small. Its own colour: with the button's, which
       changes slowly, Safari's engine turns it in jerks. */
    .nav-caret { width: 6px; height: 6px; margin: 0 2px 0 3px; color: var(--text-muted); border: solid; border-width: 0 1.5px 1.5px 0; transform: translateY(-2px) rotate(45deg); transition: transform 0.15s ease; }
    .nav-dropdown[open] .nav-caret { transform: translateY(1px) rotate(225deg); }
    /* The panel hangs from the right end of the row, where its button is, and is never wider than the row: so it is never
       off the screen, whatever stands in the row. In a short row its groups stand under each other. */
    .nav-more-panel {
      position: absolute; top: 49px; right: 0; z-index: 60; width: max-content; max-width: 100%;
      max-height: calc(100dvh - 49px); overflow-y: auto; overscroll-behavior: contain;
      display: flex; flex-wrap: wrap; gap: 4px 12px; padding: 14px;
      background: var(--bg-panel); border: 1px solid var(--border-secondary); border-radius: 0 0 12px 12px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
    }
    .nav-group { display: flex; flex-direction: column; gap: 1px; }
    .nav-more-panel .nav-group { flex: 1 1 160px; min-width: 160px; }
    .nav-group > b { padding: 2px 10px 6px; font-size: 12px; font-weight: 600; color: var(--text-dim); }
    .nav-item { display: block; padding: 7px 10px; border-radius: 8px; font-size: 14px; line-height: 1.3; color: var(--text-secondary); text-decoration: none; }
    .nav-item small { display: block; font-size: 12px; font-weight: 400; color: var(--text-dim); }
    .nav-item:hover { color: var(--text-primary); background: var(--bg-hover); }
    .nav-item.active { color: var(--text-primary); font-weight: 600; background: var(--bg-surface); }
    body > header > :is(.nav-here, .nav-menu) { display: none; }

    body > header > .bot-selector { flex: 0 1 auto; min-width: 0; overflow-x: auto; scrollbar-width: thin; }
    /* What goes on can have any length: it is cut short before a bot is. */
    body > header > .agent-status { flex: 0 1000 auto; min-width: 0; height: 28px; margin-top: 10px; overflow: hidden; white-space: nowrap; }
    body > header > .agent-status > * { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    body > header > .agent-status > .agent-spinner { flex: none; }
    body > header > .status { font-size: 12px; }

    @media ${BELOW} {${botsBelow("header:not(.nav-few)")}
    }
    @media (max-width: 1099.98px) {
      body > header > .agent-status, .nav-link.nav-current { display: none; }
      .nav-more.has-current > .nav-link { ${LINE} }
      /* The connection is a dot here; its words are left for a screen reader. */
      body > header > .status { width: 20px; gap: 0; justify-content: center; }
      body > header > .status > span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    }
    @media ${SHEET_BELOW} {
      body > header .theme-toggle { width: 44px; height: 44px; }
      .nav-few .nav-link:not(.active) { height: 44px; }
      body > header:not(.nav-few) { gap: 0; padding: 0 6px 0 16px; }
      body > header:not(.nav-few) > .nav-row { display: none; }
      body > header > .nav-here { display: block; flex: 1 1 0; min-width: 0; margin-left: 10px; line-height: 48px; font-size: 14px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .nav-here::before { content: ""; display: inline-block; width: 1px; height: 16px; margin-right: 10px; vertical-align: -3px; background: var(--border-secondary); }
      body > header > .nav-menu { display: flex; }
      .nav-menu > summary { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 10px; border-radius: 8px; font-size: 14px; color: var(--text-secondary); }
      .nav-bars { width: 16px; height: 10px; border-block: 2px solid currentColor; position: relative; }
      .nav-bars::after { content: ""; position: absolute; inset: 2px 0 auto; border-top: 2px solid; }
      .nav-sheet {
        position: absolute; top: 49px; left: 0; right: 0; z-index: 60; max-height: calc(100dvh - 49px); overflow-y: auto; overscroll-behavior: contain;
        display: grid; grid-template-columns: 1fr 1fr; gap: 14px 6px; padding: 10px 10px 32px;
        background: var(--bg-panel); border-bottom: 1px solid var(--border-secondary); box-shadow: 0 16px 32px rgba(0, 0, 0, 0.22);
      }
      .nav-sheet .nav-item { padding: 13px 10px; }
      .nav-sheet .nav-item small { display: none; }
      .nav-sheet .nav-daily { grid-column: 1 / -1; display: grid; grid-template-columns: 1fr 1fr; padding-bottom: 10px; border-bottom: 1px solid var(--border-primary); }
      .nav-sheet .nav-daily .nav-item { font-size: 16px; }
    }
    @media ${FEW_BELOW} {${botsBelow("header.nav-few")}
      body > header.nav-few { gap: 4px; padding: 0 6px 0 16px; }
    }
    /* Forced colours take the ground of the dot and of the open «Menu»: the dot is full when connected and a ring when not. */
    @media (forced-colors: active) {
      body > header .status-dot { border: 2px solid; }
      body > header .status-dot.connected { border-width: 4px; }
      .nav-menu[open] > summary { padding: 0 9px; border: 1px solid; }
    }
`;

/** Points «Wiki» at the wiki on screen or last opened, lets Tab follow the bots, keeps the chosen one in sight, and closes an open menu. `renderNav` puts it in its own script, once a page. */
export function siteNavScript(role: AuthRole | null | undefined, profile: MuninnProfile): string {
  const wiki = role === "user" ? servesWikiReadSliceOnly(profile) : menuFor(profile).daily.some((e) => e.page === "wiki");
  // `__WIKI_ROOT__` is a string only when the reader serves the wiki it names: `__WIKI_NAME__` alone is also set on the
  // «No wiki named X» page. A bare /wiki opens the server's own choice of wiki. The script stands above the header, so it
  // waits for the document.
  const rewrite = !wiki ? "" : `
      document.addEventListener('DOMContentLoaded', function() {
        try {
          var served = typeof window.__WIKI_ROOT__ === 'string' && typeof window.__WIKI_NAME__ === 'string';
          var wiki = served ? window.__WIKI_NAME__ : localStorage.getItem(${JSON.stringify(LAST_WIKI_KEY)});
          if (wiki) document.querySelectorAll('body > header a[href="/wiki"]').forEach(function(a) {
            a.setAttribute('href', '/wiki?wiki=' + encodeURIComponent(wiki));
          });
        } catch (e) { /* storage unavailable: keep the bare link */ }
      });`;
  const below = role === "user" ? FEW_BELOW : BELOW;
  return `${rewrite}
      // Under the first row the bots come last for Tab too. CSS cannot say it: with reading-flow Chromium skips «Menu».
      document.addEventListener('DOMContentLoaded', function() {
        const header = document.querySelector('body > header'), bots = header && header.querySelector('.bot-selector');
        if (!bots) return;
        // The chosen bot is brought into sight, with 16 px beside it, once for each choice and each width of the row: the
        // same list drawn again leaves the row where it was pushed to. After a press on a bot the row stays: moved, it
        // would lay the next bot under a second press. A hidden header has no places, so its class is watched too.
        let shown;
        const key = function(bot) { return bot.dataset.bot + ' ' + bots.clientWidth; };
        const show = function() {
          const bot = bots.querySelector('.bot-pill.active');
          if (!bot || !bots.clientWidth || key(bot) === shown) return;
          shown = key(bot);
          const b = bot.getBoundingClientRect(), r = bots.getBoundingClientRect();
          bots.scrollLeft += Math.min(0, b.left - r.left - 16) + Math.max(0, b.right - r.right + 16);
        };
        const rows = window.matchMedia('${below}'), place = function() {
          // A move takes the focus away and sets the row back to its start.
          const at = bots.contains(document.activeElement) && document.activeElement;
          header.insertBefore(bots, rows.matches ? null : header.querySelector('.status, .theme-picker'));
          if (at) at.focus({ preventScroll: true });
          shown = null;
          show();
        };
        place();
        rows.addEventListener('change', place);
        window.addEventListener('resize', show);
        // Before the page's own listener, which marks the bot.
        bots.addEventListener('click', function(e) { const bot = e.target.closest('.bot-pill'); if (bot) shown = key(bot); }, true);
        const seen = new MutationObserver(show);
        seen.observe(bots, { childList: true, subtree: true, attributeFilter: ['class'] });
        seen.observe(document.documentElement, { attributeFilter: ['class'] });
      });
      const closeMenus = function(which) {
        document.querySelectorAll('details.nav-dropdown[open]').forEach(function(d) { if (which(d)) d.removeAttribute('open'); });
      };
      document.addEventListener('click', function(e) {
        closeMenus(function(d) { return !d.contains(e.target) || e.target.closest('a'); });
      });
      document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') closeMenus(function(d) {
          if (d.contains(document.activeElement)) d.querySelector('summary').focus();
          return true;
        });
        // Out of an open menu the focus would go on under it. The browser moves it after this event.
        if (e.key === 'Tab') setTimeout(function() { closeMenus(function(d) { return !d.contains(document.activeElement); }); });
      });
      // The other width has the other button: a menu left open there would be open unseen, and ⇧M waits for it.
      window.matchMedia('${SHEET_BELOW}').addEventListener('change', function() { closeMenus(function() { return true; }); });`;
}
