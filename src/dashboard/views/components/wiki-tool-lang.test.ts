/** What `e2e/wiki-norwegian-tools.spec.ts` cannot reach: an owner's tool says `lang="en"`, and a page's own text inside one the wiki's language. */
import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { renderWikiPage } from "../wiki-page.ts";
import { applyDiscussFrame, discussTurnBodyParts, newTurn } from "./wiki-discuss-state.ts";
import { effortStatusHtml, effortView } from "./wiki-effort-page.ts";
import { explainedMarkHtml } from "./wiki-explained-model.ts";
import { traceTurnHtml } from "./wiki-key-trace-model.ts";
import { previewAllHtml } from "./wiki-step-done.ts";
import { themeView } from "./wiki-theme-page.ts";
import { initialPanelState, parseDonePayload, walkthroughPanelHtml } from "./wiki-walkthrough-view.ts";

const page = globalThis as { __WIKI_LANGUAGE__?: string };
afterEach(() => { delete page.__WIKI_LANGUAGE__; });

/** `html` in a Norwegian page: the language each of `at` is read in. */
const read = (html: string, at: string[]) => {
  const doc = new Window().document;
  doc.body.innerHTML = `<main lang="nb">${html}</main>`;
  return at.map((sel) => doc.querySelector(sel)?.closest("[lang]")?.getAttribute("lang") ?? `no ${sel}`);
};

describe("an owner's tools on a Norwegian wiki", () => {
  test("in the served page: the links at the top, the row under them, the tabs and their panes", async () => {
    const html = (await renderWikiPage({ wikis: ["w"], selected: "w", wikiRoot: "/tmp/w", language: "no", gardener: true, gardenerPending: 2 })).replace(/<script\b[^>]*>[\s\S]*?<\/script>|<!DOCTYPE[^>]*>/g, "");
    const tools = [".wiki-gardener-badge", "#wikiBoardLink", "#wikiPresence", "#wikiFellesSync", "#wikiCoverageFoot", "#staleBody .wiki-conn-empty", "#wikiAskInput", "#explainedBody", ...["stale", "ask", "explained"].map((t) => `[data-conntab="${t}"]`), ...["ask", "explained"].map((t) => `[data-pane-open="${t}"]`)];
    expect(read(html, tools)).toEqual(tools.map(() => "en"));
    const frame = ["#wikiSearch", '[data-conntab="conn"]', "#connBody", "#articleWrap", "#wikiList"];
    expect(read(html, frame)).toEqual(frame.map(() => "nb"));
  });

  test("a page's own text in one is in the wiki's language: an answer, a traced answer, a quote", () => {
    const parts = () => {
      const t = newTurn("t", "zq", null);
      applyDiscussFrame(t, "turn", { turnId: "id", seq: 1 });
      applyDiscussFrame(t, "delta", { text: "Zq." });
      const s = initialPanelState("a.md", { heading: "Zq", ordinal: 0, count: 1 });
      s.phase = "ready";
      s.result = parseDonePayload({ heading: "Zq", steps: [{ title: "Zq", text: "Zq.", quote: "Zq." }], quiz: [], dropped: [] })!;
      const html = `<div lang="en">${discussTurnBodyParts(t, true, true).join("")}${traceTurnHtml({ question: "zq", answerHtml: "<i>Zq</i>", state: "done" })}${walkthroughPanelHtml(s)}</div>`;
      return read(html, [".wiki-discuss-answer", ".wiki-trace-a i", ".wiki-wt-quote", ".wiki-trace-q", ".wiki-wt-steps"]);
    };
    expect(parts()).toEqual(["en", "en", "en", "en", "en"]);
    page.__WIKI_LANGUAGE__ = "no";
    expect(parts()).toEqual(["nb", "nb", "nb", "en", "en"]);
  });

  test("on an effort's page: what only the organize run says, and not the frame's words beside it", () => {
    page.__WIKI_LANGUAGE__ = "no";
    const now = Date.now();
    const effort = (id: string, more: object = {}) => ({ id, name: id, aliases: [], oneLine: "", state: "active", pages: [{ id: `${id}.md`, role: "plan" }], why: "", confidence: 0.8, next: "", related: [], daily: [], ...more });
    const map = {
      version: 1, wiki: "w", runAtMs: now, model: "zq", summary: "", themes: [], loose: [], retired: [{ id: "zqold", name: "Zqold", lastActive: now }],
      coverage: { sessionsSinceMs: now - 9e8, sessionsAsOfMs: now, touchWindowDays: 28, activePages: 1, threads: 0, logEntries: 0, digestChars: 1, warnings: [] },
      needsYou: [{ title: "Zq", kind: "decision", why: "", action: "", pages: ["zqa.md"], effort: "zqa" }],
      efforts: [effort("zqa", { proposedName: "Zq", related: [{ id: "zqb", why: "" }] }), effort("zqb")],
    } as unknown as Parameters<typeof effortView>[0]["map"];
    const earlier = { entries: [{ id: "zqpast", name: "Zqpast", state: "shipped", oneLine: "", pages: [{ id: "zqa.md", role: "plan", source: "map" }] }], edges: [] } as unknown as Parameters<typeof effortView>[0]["earlier"];
    const view = (id: string, slim = false) => {
      const v = effortView({ map, earlier, pages: [{ relPath: "zqa.md", title: "Zqa" }, { relPath: "zqb.md", title: "Zqb" }], id, wiki: "w", startHref: "/", hrefFor: String, effortHref: String, now, slim });
      return `<div>${v.article}</div><aside>${v.connections}</aside>`;
    };
    const kept = [".wiki-ef-crumbs", "h1", "section .wiki-ef-pages"];
    const open = [".wiki-ef-proposal", ".wiki-ef-needs", ".wiki-ef-activity", ".wiki-ef-foot", "aside .wiki-ef-conn-title"];
    expect(read(view("zqa"), [...open, ...kept, "aside .wiki-wm-state"])).toEqual([...open.map(() => "en"), "nb", "nb", "nb", "nb"]);
    expect(read(view("zqgone"), [".wiki-ef-gone", ".wiki-ef-gone-home a", "aside div", "h1"])).toEqual(["en", "en", "en", "nb"]);
    expect(read(view("zqgone", true), [".wiki-ef-gone", ".wiki-ef-gone-home a", "aside div"])).toEqual(["nb", "nb", "nb"]);
    expect(read(view("zqold"), [".wiki-ef-gone", "[data-effort-last-active]", ".wiki-ef-foot", "aside div", ".wiki-wm-state"])).toEqual(["en", "en", "en", "en", "nb"]);
  });

  test("the mark after an explained passage is English in the page's text", () => {
    expect(read(`<p>Zq${explainedMarkHtml("g", 2)}</p>`, [".wiki-explained-mark", "p"])).toEqual(["en", "nb"]);
  });

  test("the steps that «Remove checked steps» takes away are in the wiki's language, its own words in English", () => {
    const html = () => `<div lang="en">${previewAllHtml({ steps: [{ key: "k", lead: "Zq", text: "Zq" }], removed: [{ line: 1, text: "Zq" }], renumbered: [], lanesRemoved: 0, blocksRemoved: 0, logNote: "", logEntry: "" } as unknown as Parameters<typeof previewAllHtml>[0])}</div>`;
    const at = [".wiki-step-done-steps li", ".wiki-step-done-lines", ".wiki-step-done-head"];
    expect(read(html(), at)).toEqual(["en", "en", "en"]);
    page.__WIKI_LANGUAGE__ = "no";
    expect(read(html(), at)).toEqual(["nb", "nb", "en"]);
  });

  test("the crumbs of a theme page: the frame's names are Norwegian, the theme map's words English", () => {
    page.__WIKI_LANGUAGE__ = "no";
    const now = Date.now();
    const theme = { id: "zqa", name: "Zqa", aliases: [], oneLine: "", takeaway: "", disagreement: "", readFirst: [], hubs: [], domain: "ai", state: "active", pages: [], why: "", confidence: 0.8, next: "", related: [], daily: [], weekly: [] };
    const map = {
      version: 1, kind: "themes", wiki: "w", runAtMs: now, model: "zq", summary: "", themes: [], loose: [], needsYou: [], efforts: [theme],
      retired: [{ id: "zqold", name: "Zqold", lastActive: now, weekly: [] }], coverage: { windowDays: 28, warnings: [] },
    } as unknown as Parameters<typeof themeView>[0]["map"];
    const view = (id: string) => themeView({ map, pages: [], id, wiki: "w", startHref: "/", hrefFor: String, effortHref: String, now }).article;
    const [nav, home, tail] = [".wiki-ef-crumbs", ".wiki-ef-crumbs [data-effort-home]", ".wiki-ef-crumb-theme"];
    expect(read(view("zqa"), [nav, home])).toEqual(["nb", "en"]);
    expect(read(view("zqold"), [nav, home, tail])).toEqual(["nb", "en", "en"]);
    expect(read(view("zqgone"), [nav, home])).toEqual(["nb", "en"]);
    const status = (themes: boolean) => effortStatusHtml({ wiki: "w", startHref: "/", id: "zqa", themes }, "loading");
    expect([...read(status(true), [home]), ...read(status(false), [home])]).toEqual(["en", "nb"]);
  });
});
