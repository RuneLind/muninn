/// <reference lib="dom" />
/**
 * The box on a wiki's first page: pages while you type, and «Ask the bot»,
 * which sends the question and then opens the chat on its conversation.
 * Nothing here runs at import; `renderStart` calls {@link holdStartBox} before it redraws the
 * page and puts the same element back after.
 */
import { START_QUESTION_MAX } from "../../../bots/start-page.ts";
import { codePointLength } from "../../../format/question.ts";
import type { StartAnswer } from "../../../wiki/start-search-service.ts";
import { railLanguage } from "./wiki-rail-lens.ts";
import { viewIsLive, viewToken } from "./wiki-pane-view.ts";
import { hasLongNumber, startBoxHtml, startBoxWords, startHitsHtml, type StartBoxWords, type WikiStartBox } from "./wiki-start-box-model.ts";

export const START_BOX_ID = "wikiStartBox";
const START_NOTE_ID = "wikiStartNote";
const TYPING_PAUSE_MS = 140;
const BUILDING_RETRY_MS = 500;
/** Half a minute, as long as the server waits after a build that failed. */
const BUILDING_TRIES = 60;
const ASK_LIMIT_MS = 30_000;

export interface StartBoxDeps {
  wiki: string;
  hrefOf(relPath: string): string;
  /** Leaves for the chat. */
  go(url: string): void;
  /** Shows the first page again, without a page load: the box keeps its question. */
  home(): void;
}

/** The one box, kept over every redraw with its text and its results. */
let held: { el: HTMLElement; back(): void; lang: string } | null = null;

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
    // A box that is sending stays, or a second, open one could send the question again.
    if (!held || (held.lang !== lang && !held.el.querySelector("input:disabled"))) held = { ...buildBox(box, deps, held?.el.querySelector("input")?.value ?? ""), lang };
    head.after(held.el);
    held.back();
    awayNote().replaceChildren(); // the box says it
    if (!focused?.isConnected) return;
    focused.focus({ preventScroll: true });
    if (caret) (focused as HTMLInputElement).setSelectionRange(...caret);
  };
}

/** Whom this browser's chat is set to for the bot (`loadUsersForBot`, the chat page). The server reads it only where nobody logs in. */
function chosenUser(bot: string): string | undefined {
  try {
    return localStorage.getItem(`muninn-chat-user-${bot}`) ?? undefined;
  } catch {
    return undefined;
  }
}

/** How the sending went: the line that says it, and the address of a chat to look in. */
interface Outcome {
  sent?: true;
  say: string;
  nb?: true;
  chat?: string;
}

/** Only a 202 with a conversation is «sent», and only an answer with a `code` is the route's own «no». A proxy's says neither. */
async function sendQuestion(bot: string, text: string, w: StartBoxWords): Promise<Outcome> {
  try {
    const res = await fetch("/chat/questions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bot, text, userId: chosenUser(bot) }),
      signal: AbortSignal.timeout(ASK_LIMIT_MS),
    });
    if (res.status === 401) return { say: w.loggedOut };
    const { threadId, userId, code, error } = (await res.json()) as { threadId?: unknown; userId?: string; code?: unknown; error?: string };
    if (res.status === 202 && typeof threadId === "string" && threadId.trim()) {
      return { sent: true, say: w.sent, chat: `/chat?${new URLSearchParams({ bot, thread: threadId, ...(userId ? { user: userId } : {}) })}` };
    }
    if (res.status >= 400 && typeof code === "string") {
      if (error && ["scanner_refused", "scanner_unavailable", "text_too_long"].includes(code)) return { say: error, nb: true };
      return { say: code === "no_bot" ? w.noBot : code === "no_user" ? w.noUser : code === "connector_unavailable" ? w.noModel : w.notSent };
    }
  } catch {}
  return { say: w.unsure, chat: `/chat?${new URLSearchParams({ bot })}` };
}

function chatLink(href: string, w: StartBoxWords): HTMLElement {
  const link = document.createElement("a");
  link.href = href;
  link.textContent = w.openChat;
  return link;
}

/** The line under any page of the wiki, for a reader who left the box while it sent. Empty it stays, as the box's own line does. */
function awayNote(): HTMLElement {
  let note = document.getElementById(START_NOTE_ID);
  if (!note) {
    note = document.createElement("div");
    note.id = START_NOTE_ID;
    note.className = "wiki-start-note";
    note.setAttribute("role", "status");
    document.getElementById("articleWrap")!.after(note);
  }
  return note;
}

function tellAway(outcome: Outcome, deps: StartBoxDeps, w: StartBoxWords): void {
  const note = awayNote();
  const button = (text: string, press: () => void) => {
    const el = document.createElement("button");
    el.type = "button";
    el.textContent = text;
    el.addEventListener("click", press);
    return el;
  };
  const line = document.createElement("span");
  line.textContent = outcome.say;
  if (outcome.nb) line.lang = "nb";
  const back = () => {
    deps.home();
    held?.el.querySelector("input")?.focus();
  };
  note.replaceChildren(
    line,
    ...(outcome.chat ? [chatLink(outcome.chat, w)] : []),
    ...(outcome.sent ? [] : [button(w.back, back)]),
    button(w.close, () => note.replaceChildren()),
  );
}

function buildBox(box: WikiStartBox, deps: StartBoxDeps, typed: string): { el: HTMLElement; back(): void } {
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
  /** Set when the box left the page before the search was ready: asks again once it is back. */
  let again: (() => void) | undefined;

  /** The line says how the sending went: Escape leaves it. */
  let told = false;

  const say = (text: string) => {
    told = false;
    if (notice.textContent === text) return;
    notice.textContent = text;
    notice.removeAttribute("lang");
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

  const search = async (q: string, mine: number, tries = 0) => {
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
    if (answer.state === "building" && tries < BUILDING_TRIES) {
      say(w.building);
      wait = setTimeout(() => (el.isConnected ? void search(q, mine, tries + 1) : (again = () => void search(q, mine))), BUILDING_RETRY_MS);
    } else if (answer.state !== "ready") clear(w.failed);
    else {
      say("");
      const { pages } = answer;
      show(startHitsHtml(pages, deps.hrefOf, box.bot !== null, w), pages.length ? w.count(pages.length, pages[0]!.title) : hitsNone(box, w));
    }
  };

  const sending = (on: boolean) => {
    input.disabled = el.querySelector<HTMLButtonElement>("form button")!.disabled = on;
  };

  const ask = async (bot: string) => {
    const q = input.value.trim();
    if (!q) return input.focus();
    if (stopped(q)) return look();
    clearTimeout(wait);
    turn++;
    sending(true);
    say(w.sending);
    // An ordinary link, the list of wikis, a reload or Back: whoever asks for another page gets it, not the chat.
    // Only while it sends: `beforeunload` can keep the page out of the browser's memory for Back.
    let leaving = false;
    const onLeave = () => void (leaving = true);
    window.addEventListener("beforeunload", onLeave);
    const outcome = await sendQuestion(bot, q, w);
    window.removeEventListener("beforeunload", onLeave);
    // Open also when the chat is on its way: the browser can be stopped, or show this page again.
    sending(false);
    if (outcome.sent) {
      input.value = "";
      clear();
    }
    say(outcome.say);
    told = true;
    if (outcome.nb) notice.lang = "nb";
    if (outcome.chat) notice.append(" ", chatLink(outcome.chat, w));
    // Another view stands here, or a page the reader has pressed is on its way.
    if (!el.isConnected || !viewIsLive(viewToken())) return tellAway(outcome, deps, w);
    const at = document.activeElement;
    if (!at || at === document.body || el.contains(at)) input.focus();
    if (outcome.sent && !leaving) deps.go(outcome.chat!);
  };

  input.addEventListener("input", () => look());
  el.querySelector("form")!.addEventListener("submit", (e) => {
    e.preventDefault();
    if (input.disabled) return;
    if (box.bot === null) look(0);
    else void ask(box.bot);
  });
  el.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || input.disabled) return;
    clearTimeout(wait);
    turn++;
    if (hits.hidden && (told || !notice.textContent)) return;
    e.preventDefault();
    e.stopPropagation();
    show("", "");
    if (!told) say("");
    input.focus();
  });
  examples?.addEventListener("click", (e) => {
    const picked = (e.target as HTMLElement).closest("[data-example]");
    if (!picked || input.disabled) return;
    input.value = picked.textContent ?? "";
    input.focus();
    look(0);
  });
  if (typed) look();
  const back = () => {
    again?.();
    again = undefined;
  };
  return { el, back };
}

const hitsNone = (box: WikiStartBox, w: ReturnType<typeof startBoxWords>) => (box.bot === null ? w.nothing : w.nothingAsk);

/** Tests only: a new page has no box yet. */
export function __forgetStartBoxForTest(): void {
  held = null;
}
