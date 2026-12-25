/** The words, the markup and the CSS of the box on a wiki's first page. The behaviour is `wiki-start-box.ts`. */
import { START_QUESTION_MAX } from "../../../bots/start-page.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import type { StartHit } from "../../../wiki/start-search.ts";
import { escHtml as esc } from "./escape.ts";

/** What the server gives the page (`window.__WIKI_START__`). */
export interface WikiStartBox {
  heading: string;
  note?: string;
  examples: string[];
  /** The bot «Ask the bot» sends to; null when this viewer has no chat. */
  bot: string | null;
}

const NO = {
  placeholder: "Skriv et spørsmål",
  ask: "Spør boten",
  search: "Søk",
  examples: "Prøv:",
  found: "Her står det noe om dette",
  nothing: "Ingen side har disse ordene. Prøv et annet ord.",
  nothingAsk: "Ingen side har disse ordene. Spør boten, eller prøv et annet ord.",
  count: (n: number, first: string) => (n === 1 ? `1 side funnet: ${first}` : `${n} sider funnet. Den første er ${first}`),
  building: "Søket gjøres klart. Treffene kommer om et øyeblikk.",
  number: "Teksten har seks sifre eller flere på rad, så den blir ikke sendt. Ta ut tallet.",
  refused: "Teksten ser ut til å ha et fødselsnummer, så den ble stoppet. Ta ut tallet.",
  failed: "Søket virker ikke akkurat nå. Prøv igjen om litt.",
  noStorage: "Nettleseren lot ikke spørsmålet bli med til chatten. Åpne chatten og skriv det der.",
};
export type StartBoxWords = typeof NO;
const EN: StartBoxWords = {
  placeholder: "Write a question",
  ask: "Ask the bot",
  search: "Search",
  examples: "Try:",
  found: "These pages say something about it",
  nothing: "No page has these words. Try another word.",
  nothingAsk: "No page has these words. Ask the bot, or try another word.",
  count: (n, first) => (n === 1 ? `1 page found: ${first}` : `${n} pages found. The first is ${first}`),
  building: "The search is getting ready. The pages will show in a moment.",
  number: "The text has six digits or more in a row, so it is not sent. Take the number out.",
  refused: "The text looks like it holds a national identity number, so it was stopped. Take the number out.",
  failed: "The search does not work right now. Try again in a while.",
  noStorage: "The browser did not let the question come along to the chat. Open the chat and write it there.",
};
export const startBoxWords = (lang: QuestionLanguage): StartBoxWords => (lang === "no" ? NO : EN);

/** Six digits or more, also with spaces, dots or dashes between («010190 12345»): such a text stays in the browser. */
export const hasLongNumber = (text: string) => /\p{Nd}(?:[\s.\p{Pd}\p{Cf}\u2212]*\p{Nd}){5,}/u.test(text);

export function startBoxHtml(box: WikiStartBox, w: StartBoxWords): string {
  return (
    `<h2><label for="startBoxInput">${esc(box.heading)}</label></h2>` +
    `<form class="wiki-ask-row" autocomplete="off"><input type="text" id="startBoxInput" maxlength="${START_QUESTION_MAX}" placeholder="${esc(w.placeholder)}"` +
    `${box.note ? ' aria-describedby="startBoxNote"' : ""}><button type="submit">${esc(box.bot === null ? w.search : w.ask)}</button></form>` +
    (box.note ? `<p class="wiki-ask-note" id="startBoxNote">${esc(box.note)}</p>` : "") +
    '<p class="wiki-ask-notice" role="status"></p>' +
    (box.examples.length
      ? `<div class="wiki-ask-examples"><span>${esc(w.examples)}</span>${box.examples.map((q) => `<button type="button" data-example>${esc(q)}</button>`).join("")}</div>`
      : "") +
    '<div class="wiki-ask-hits" hidden></div><p class="wiki-sr-only" aria-live="polite" data-found></p>'
  );
}

/** `html` in a hit is escaped by the server, with the typed words marked. */
export function startHitsHtml(hits: readonly StartHit[], hrefOf: (relPath: string) => string, canAsk: boolean, w: StartBoxWords): string {
  if (hits.length === 0) return `<p class="wiki-ask-none">${esc(canAsk ? w.nothingAsk : w.nothing)}</p>`;
  return (
    `<p class="wiki-ask-found">${esc(w.found)}</p>` +
    hits
      .map(
        (h) =>
          `<a class="wiki-ask-hit" href="${esc(hrefOf(h.relPath))}" data-relpath="${esc(h.relPath)}"><b>${esc(h.title)}</b>` +
          `<span>${h.heading ? `<i>${esc(h.heading)}</i>` : ""}<em>${h.html}</em></span></a>`,
      )
      .join("")
  );
}

export function startBoxStyles(): string {
  return `
    .wiki-ask-box { margin: 4px 0 24px; padding: 18px 20px 16px; border: 1px solid var(--border-primary); border-radius: 12px; background: var(--bg-surface); }
    .wiki-start .wiki-ask-box h2 { margin: 0 0 10px; font-size: 18px; }
    .wiki-ask-row { display: flex; gap: 8px; }
    .wiki-ask-row input { flex: 1; min-width: 0; font: inherit; font-size: 16px; padding: 10px 13px; border-radius: 9px; border: 1.5px solid var(--accent); background: var(--bg-panel); color: var(--text-primary); }
    .wiki-ask-row button { font: inherit; font-size: 14px; font-weight: 600; padding: 10px 18px; border: 0; border-radius: 9px; background: var(--accent); color: var(--on-accent, #fff); cursor: pointer; }
    .wiki-ask-box :is(input, button, a):focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; }
    .wiki-ask-note { margin: 8px 2px 0; font-size: 12.5px; color: var(--text-muted); }
    .wiki-ask-notice { margin: 10px 2px 0; font-size: 13.5px; color: var(--text-primary); }
    .wiki-ask-notice:empty { display: none; }
    .wiki-ask-examples { display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; margin-top: 12px; font-size: 13px; color: var(--text-muted); }
    .wiki-ask-examples[hidden], .wiki-ask-hits[hidden] { display: none; }
    .wiki-ask-examples button { font: inherit; text-align: left; padding: 4px 11px; border-radius: 14px; border: 1px solid var(--border-secondary); background: var(--bg-panel); color: var(--text-secondary); cursor: pointer; }
    .wiki-ask-examples button:hover { border-color: var(--accent); color: var(--text-primary); }
    .wiki-ask-hits { margin-top: 14px; }
    .wiki-ask-found { margin: 0 0 4px; font-size: 12px; font-weight: 600; color: var(--accent-light); }
    .wiki-ask-none { margin: 0; font-size: 13.5px; color: var(--text-secondary); }
    .wiki-ask-hit { display: flex; gap: 12px; padding: 7px 0; border-top: 1px solid var(--border-primary); text-decoration: none; font-size: 13px; color: var(--text-secondary); }
    .wiki-ask-hit b { flex: 0 0 190px; min-width: 0; overflow-wrap: anywhere; color: var(--text-primary); font-weight: 600; }
    .wiki-ask-hit span { min-width: 0; overflow-wrap: anywhere; }
    .wiki-ask-hit i { color: var(--text-muted); }
    .wiki-ask-hit em { font-style: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; line-height: 1.45; }
    .wiki-ask-hit mark { background: color-mix(in srgb, var(--accent) 24%, transparent); color: inherit; border-radius: 3px; }
    .wiki-ask-hit:hover b { text-decoration: underline; }
    @media (max-width: 700px) {
      .wiki-ask-box { padding: 14px; }
      .wiki-ask-row { flex-wrap: wrap; }
      .wiki-ask-row input { flex-basis: 100%; }
      .wiki-ask-hit { flex-direction: column; gap: 2px; }
      .wiki-ask-hit b { flex-basis: auto; }
    }
  `;
}
