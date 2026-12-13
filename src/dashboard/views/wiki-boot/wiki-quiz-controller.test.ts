/**
 * The quiz controller (plan muninn-fag-quiz, P1, fix round 1) driven over a
 * happy-dom page: the `?quiz=1` href keeps the reader's facets, a repaint
 * keeps a keyboard user's place, and Øv's picks merge across tabs. Synthetic
 * wiki and questions only.
 *
 * Own process: it installs happy-dom's globals, so it is alone in its
 * `bun test` link.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import type { QuizDeps } from "../components/wiki-quiz-controller.ts";
import type { QuizQuestionView } from "../components/wiki-quiz.ts";

type Ctl = typeof import("../components/wiki-quiz-controller.ts");
let ctl: Ctl;

const g = globalThis as unknown as Record<string, unknown>;
const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const saved = new Map<string, PropertyDescriptor | undefined>();
const realFetch = globalThis.fetch;
const bunSetTimeout = globalThis.setTimeout;

const WIKI = "demo-fag";
const SCORE_KEY = `muninn.wiki.quiz.${WIKI}`;

function question(id: string): QuizQuestionView {
  return {
    file: "bank/demo.md",
    id,
    topic: "Demo",
    audience: "fag",
    question: `Question ${id}?`,
    options: [
      { text: "Right", right: true },
      { text: "Wrong", right: false },
    ],
    fagDecides: false,
    explanation: "Because.",
    confluence: { status: "agrees" },
    sources: [],
    restsOn: { page: "concepts/One.md", quote: "one" },
    hash: `h-${id}`,
    status: "confirmed",
    ov: true,
    kontroll: true,
  };
}
const QS = [question("q1"), question("q2")];
const keyOf = (q: QuizQuestionView) => `${q.file}#${q.id}@${q.hash}`;
let groups: string[] = [];

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => bunSetTimeout(r, 0));
};

const filters = { project: "", jira: "" };
let pageHref: ((rel: string) => string | null) = () => null;
const deps = {
  WIKI: () => WIKI,
  withWiki: (u: string) => `${u}?wiki=${encodeURIComponent(WIKI)}`,
  pageHrefIfListed: (rel: string) => pageHref(rel),
  applyPendingPages: () => {},
  renderList: () => {},
  filters,
} as unknown as QuizDeps;

const wrap = () => document.getElementById("articleWrap")!;
const el = (sel: string) => wrap().querySelector<HTMLElement>(sel)!;
const click = (target: HTMLElement) => ctl.handleQuizClick(target, new MouseEvent("click", { button: 0 }) as never);
/** A keyboard user: focus the control, then activate it. */
const press = (sel: string) => {
  const b = el(sel);
  expect(b).not.toBeNull();
  b.focus();
  expect(document.activeElement === b).toBe(true);
  click(b);
};
/** The focused element, named by tag and its quiz attributes (an element dump is unreadable). */
const focused = () => {
  const a = document.activeElement as HTMLElement | null;
  if (!a) return "none";
  const attrs = Array.from(a.attributes, (x) => x.name).filter((n) => n.startsWith("data-quiz") || n === "role" || n === "class");
  return [a.tagName, ...attrs.map((n) => `${n}=${a.getAttribute(n)}`)].join(" ");
};
const stored = () => JSON.parse(localStorage.getItem(SCORE_KEY) ?? "{}") as Record<string, number>;

beforeAll(async () => {
  const win = new GlobalWindow({ url: `http://localhost:3011/wiki?wiki=${WIKI}` });
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(win))) {
    if (IGNORE.has(key)) continue;
    const cur = Object.getOwnPropertyDescriptor(globalThis, key);
    if (cur && "value" in desc && cur.value === desc.value) continue;
    saved.set(key, cur);
    const next = "value" in desc && desc.value === win ? { ...desc, value: globalThis } : desc;
    Object.defineProperty(globalThis, key, { ...next, configurable: true });
  }
  globalThis.fetch = ((input: RequestInfo | URL) => {
    if (!String(input).startsWith("/api/wiki/quiz")) return Promise.resolve(new Response("{}", { status: 404 }));
    const body = { state: "ok", wiki: WIKI, groups, questions: QS };
    return Promise.resolve(new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } }));
  }) as typeof fetch;
  ctl = await import("../components/wiki-quiz-controller.ts");
});

afterAll(() => {
  globalThis.fetch = realFetch;
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
});

beforeEach(() => {
  ctl.resetQuizForTest();
  ctl.initQuiz(deps);
  filters.project = "";
  filters.jira = "";
  groups = [];
  pageHref = () => null;
  localStorage.clear();
  document.body.innerHTML = '<div id="wikiList"></div><div id="articleWrap"></div><div id="connBody"></div>';
  ctl.setQuizListing(true);
});

async function openQuiz(): Promise<void> {
  ctl.renderQuiz();
  await settle();
  expect(wrap().querySelector("[data-quiz-key]")).not.toBeNull();
}

test("the quiz href carries the reader's project and jira facets, as the area and effort links do", () => {
  expect(ctl.quizHref()).toBe(`/wiki?wiki=${WIKI}&quiz=1`);
  filters.project = "Demo Proj";
  filters.jira = "DEMO-1";
  const href = new URL(ctl.quizHref(), "http://localhost");
  expect(href.searchParams.get("quiz")).toBe("1");
  expect(href.searchParams.get("project")).toBe("Demo Proj");
  expect(href.searchParams.get("jira")).toBe("DEMO-1");
});

test("a picked option moves focus to the result, which is a status region; Neste keeps focus on Neste", async () => {
  await openQuiz();
  press('[data-quiz-pick="1"]');
  const result = el(".wiki-quiz-verdict");
  expect(result.getAttribute("role")).toBe("status");
  expect(focused()).toBe(`DIV class=wiki-quiz-verdict bad role=status`);
  press('[data-quiz-step="1"]');
  expect(el("[data-quiz-key]").getAttribute("data-quiz-key")).toBe(keyOf(QS[1]!));
  expect(focused()).toBe("BUTTON data-quiz-step=1");
  // The last Neste lands on the summary, which has no Neste: its heading, not the pane's.
  press('[data-quiz-step="1"]');
  expect(wrap().querySelector("[data-quiz-summary]")).not.toBeNull();
  expect(document.activeElement === el("[data-quiz-summary] h2")).toBe(true);
});

test("a Kontroll verdict keeps focus on the same verdict button after the repaint", async () => {
  groups = ["fag"];
  await openQuiz();
  press('[data-quiz-pick="0"]');
  press('[data-quiz-verdict="bred"]');
  expect(focused()).toBe("BUTTON data-quiz-verdict=bred");
  expect(el('[data-quiz-verdict="bred"]').getAttribute("aria-pressed")).toBe("true");
});

test("Øv's pick merges with what another tab stored behind this tab's cache", async () => {
  await openQuiz();
  click(el('[data-quiz-pick="0"]'));
  expect(stored()).toEqual({ [keyOf(QS[0]!)]: 0 });
  // Another tab answers a question this tab has cached as unanswered.
  localStorage.setItem(SCORE_KEY, JSON.stringify({ ...stored(), "bank/other.md#x@h-x": 1 }));
  click(el('[data-quiz-step="1"]'));
  click(el('[data-quiz-pick="1"]'));
  expect(stored()).toEqual({ [keyOf(QS[0]!)]: 0, "bank/other.md#x@h-x": 1, [keyOf(QS[1]!)]: 1 });
});

test("a storage event from another tab refreshes the cache and the pane", async () => {
  await openQuiz();
  expect(el('[data-quiz-pick="0"]').hasAttribute("disabled")).toBe(false);
  const value = JSON.stringify({ [keyOf(QS[0]!)]: 1 });
  localStorage.setItem(SCORE_KEY, value);
  window.dispatchEvent(new StorageEvent("storage", { key: SCORE_KEY, newValue: value }));
  expect(el('[data-quiz-pick="0"]').hasAttribute("disabled")).toBe(true);
  // The other tab's «Start på nytt»: this tab's next pick does not bring it back.
  localStorage.removeItem(SCORE_KEY);
  window.dispatchEvent(new StorageEvent("storage", { key: SCORE_KEY, newValue: null }));
  expect(el('[data-quiz-pick="0"]').hasAttribute("disabled")).toBe(false);
  click(el('[data-quiz-step="1"]'));
  click(el('[data-quiz-pick="0"]'));
  expect(stored()).toEqual({ [keyOf(QS[1]!)]: 0 });
});

test("a repaint the user did not trigger keeps focus on a plain link in the pane, and takes none from outside it", async () => {
  pageHref = (rel) => `/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(rel)}`;
  await openQuiz();
  click(el('[data-quiz-pick="0"]'));
  const link = el("a[data-relpath]");
  const href = link.getAttribute("href");
  link.focus();
  expect(document.activeElement === link).toBe(true);
  // Another tab answers q2: the storage event repaints this pane.
  const value = JSON.stringify({ ...stored(), [keyOf(QS[1]!)]: 1 });
  localStorage.setItem(SCORE_KEY, value);
  window.dispatchEvent(new StorageEvent("storage", { key: SCORE_KEY, newValue: value }));
  expect(link.isConnected).toBe(false);
  const now = document.activeElement as HTMLElement;
  expect(now.tagName).toBe("A");
  expect(now.getAttribute("href")).toBe(href);
  // Focus outside the pane: a repaint leaves it where it is.
  const outside = document.createElement("input");
  document.body.appendChild(outside);
  outside.focus();
  window.dispatchEvent(new StorageEvent("storage", { key: SCORE_KEY, newValue: value }));
  expect(document.activeElement === outside).toBe(true);
});
