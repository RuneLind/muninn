/// <reference lib="dom" />
/**
 * The box on a wiki's first page: pages while you type, and «Ask the bot»,
 * which hands the question to the chat in session storage. Nothing here runs
 * at import; `renderStart` calls {@link holdStartBox} before it redraws the
 * page and puts the same element back after.
 */
import { START_QUESTION_KEY, START_QUESTION_MAX, type StartQuestion } from "../../../bots/start-page.ts";
import { codePointLength } from "../../../format/question.ts";
import type { StartAnswer } from "../../../wiki/start-search-service.ts";
import { railLanguage } from "./wiki-rail-lens.ts";
import { hasLongNumber, startBoxHtml, startBoxWords, startHitsHtml, type WikiStartBox } from "./wiki-start-box-model.ts";

export const START_BOX_ID = "wikiStartBox";
const TYPING_PAUSE_MS = 140;
const BUILDING_RETRY_MS = 500;

export interface StartBoxDeps {
  wiki: string;
  hrefOf(relPath: string): string;
  /** Leaves for the chat. */
  go(url: string): void;
}

/** The one box, kept over every redraw with its text and its results. */
let held: { el: HTMLElement; lang: string } | null = null;

const configured = () => (window as unknown as { __WIKI_START__?: WikiStartBox | null }).__WIKI_START__ ?? null;

/** Call before the first page is redrawn; the answer puts the box back, under the heading, with the focus it had. */
export function holdStartBox(deps: StartBoxDeps): () => void {
  const box = configured();
  const focused = held?.el.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
  const caret = focused instanceof HTMLInputElement ? ([focused.selectionStart, focused.selectionEnd] as const) : null;
  return () => {
    const head = document.querySelector("#articleWrap .wiki-start > .wiki-article-head");
    if (!box || !head) return;
    const lang = railLanguage();
    if (held?.lang !== lang) held = { el: buildBox(box, deps, held?.el.querySelector("input")?.value ?? ""), lang };
    head.after(held.el);
    if (!focused?.isConnected) return;
    focused.focus({ preventScroll: true });
    if (caret) (focused as HTMLInputElement).setSelectionRange(...caret);
  };
}

function buildBox(box: WikiStartBox, deps: StartBoxDeps, typed: string): HTMLElement {
  const w = startBoxWords(railLanguage());
  const el = document.createElement("section");
  el.id = START_BOX_ID;
  el.className = "wiki-ask-box";
  el.innerHTML = startBoxHtml(box, w);
  const input = el.querySelector("input")!;
  const hits = el.querySelector<HTMLElement>(".wiki-ask-hits")!;
  const notice = el.querySelector<HTMLElement>(".wiki-ask-notice")!;
  const found = el.querySelector<HTMLElement>("[data-found]")!;
  const examples = el.querySelector<HTMLElement>(".wiki-ask-examples");
  input.value = typed;

  /** Counts what was typed: an answer to an older text is dropped. */
  let turn = 0;
  let wait: ReturnType<typeof setTimeout> | undefined;

  const say = (text: string) => {
    if (notice.textContent !== text) notice.textContent = text;
  };
  const show = (html: string, summary: string) => {
    hits.innerHTML = html;
    hits.hidden = html === "";
    if (examples) examples.hidden = !hits.hidden;
    if (found.textContent !== summary) found.textContent = summary;
  };
  const clear = (why = "") => {
    show("", "");
    say(why);
  };

  /** Why this text is neither searched nor sent, or "". Too long is said here: `maxlength` would cut a pasted text unseen. */
  const stopped = (q: string) => {
    const length = codePointLength(q);
    return hasLongNumber(q) ? w.number : length > START_QUESTION_MAX ? w.tooLong(length, START_QUESTION_MAX) : "";
  };

  const look = (pause = TYPING_PAUSE_MS) => {
    clearTimeout(wait);
    const mine = ++turn;
    const q = input.value.trim();
    const why = stopped(q);
    if (why) return clear(why);
    if (q.length < 2) return clear();
    say("");
    wait = setTimeout(() => void search(q, mine), pause);
  };

  const search = async (q: string, mine: number) => {
    let answer: StartAnswer | "refused" | "loggedOut";
    try {
      const res = await fetch("/api/wiki/start-search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wiki: deps.wiki, q }),
      });
      answer = res.status === 422 ? "refused" : res.status === 401 ? "loggedOut" : res.ok ? ((await res.json()) as StartAnswer) : { state: "failed" };
    } catch {
      answer = { state: "failed" };
    }
    if (mine !== turn) return;
    if (answer === "refused" || answer === "loggedOut") return clear(w[answer]);
    if (answer.state === "building") {
      say(w.building);
      wait = setTimeout(() => void search(q, mine), BUILDING_RETRY_MS);
    } else if (answer.state === "failed") clear(w.failed);
    else {
      say("");
      const { pages } = answer;
      show(startHitsHtml(pages, deps.hrefOf, box.bot !== null, w), pages.length ? w.count(pages.length, pages[0]!.title) : hitsNone(box, w));
    }
  };

  const ask = (bot: string) => {
    const q = input.value.trim();
    if (!q) return input.focus();
    if (stopped(q)) return look();
    const question: StartQuestion = { bot, q, at: Date.now() };
    try {
      sessionStorage.setItem(START_QUESTION_KEY, JSON.stringify(question));
    } catch {
      return say(w.noStorage);
    }
    deps.go("/chat");
  };

  input.addEventListener("input", () => look());
  el.querySelector("form")!.addEventListener("submit", (e) => {
    e.preventDefault();
    if (box.bot === null) look(0);
    else ask(box.bot);
  });
  el.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    clearTimeout(wait);
    turn++;
    if (hits.hidden && !notice.textContent) return;
    e.preventDefault();
    e.stopPropagation();
    clear();
    input.focus();
  });
  examples?.addEventListener("click", (e) => {
    const picked = (e.target as HTMLElement).closest("[data-example]");
    if (!picked) return;
    input.value = picked.textContent ?? "";
    input.focus();
    look(0);
  });
  if (typed) look();
  return el;
}

const hitsNone = (box: WikiStartBox, w: ReturnType<typeof startBoxWords>) => (box.bot === null ? w.nothing : w.nothingAsk);

/** Tests only: a new page has no box yet. */
export function __forgetStartBoxForTest(): void {
  held = null;
}
