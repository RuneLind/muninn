/** The words, the markup and the CSS of the box on a wiki's first page. The behaviour is `wiki-start-box.ts`. */
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import type { StartHit } from "../../../wiki/start-search.ts";
import { holdsIdentityNumber, isDatedIdentityNumber } from "../../../utils/identity-number.ts";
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
  // Also shown when every word is too common, when a page has only some of them, and under a long question.
  nothing: "Fant ingen side som passer. Prøv andre ord.",
  nothingAsk: "Fant ingen side som passer. Prøv andre ord, eller spør boten.",
  count: (n: number, first: string) => (n === 1 ? `1 side funnet: ${first}` : `${n} sider funnet. Den første er ${first}`),
  building: "Søket gjøres klart. Treffene kommer om et øyeblikk.",
  number: "Ikke sendt: tallet kan være et fødselsnummer. Ta det bort, eller skriv dato slik: 1. desember.",
  tooLong: (n: number, max: number) => `Teksten er på ${n} tegn, og grensen er ${max}. Derfor blir den ikke sendt. Gjør den kortere.`,
  refused: "Teksten ser ut til å ha et fødselsnummer, så den ble stoppet. Ta ut tallet.",
  loggedOut: "Du er logget ut. Last siden på nytt for å logge inn.",
  failed: "Søket virker ikke akkurat nå. Prøv igjen om litt.",
  sending: "Spørsmålet sendes til boten.",
  sent: "Spørsmålet er sendt.",
  noBot: "Spørsmålet ble ikke sendt: boten er ikke her.",
  noUser: "Spørsmålet ble ikke sendt: boten har ingen bruker her.",
  noModel: "Spørsmålet ble ikke sendt: botens modell kan ikke brukes her. Velg en annen i chatten, eller si fra til en administrator.",
  notSent: "Spørsmålet ble ikke sendt. Prøv igjen.",
  unsure: "Det er ikke sikkert at spørsmålet ble sendt. Se i chatten før du sender det på nytt.",
  openChat: "Åpne chatten",
  back: "Til spørsmålet",
  close: "Lukk",
};
export type StartBoxWords = typeof NO;
const EN: StartBoxWords = {
  placeholder: "Write a question",
  ask: "Ask the bot",
  search: "Search",
  examples: "Try:",
  found: "These pages say something about it",
  nothing: "No page fits. Try other words.",
  nothingAsk: "No page fits. Try other words, or ask the bot.",
  count: (n, first) => (n === 1 ? `1 page found: ${first}` : `${n} pages found. The first is ${first}`),
  building: "The search is getting ready. The pages will show in a moment.",
  number: "Not sent: this could be an identity number. Take it out, or write the date as 1 December.",
  tooLong: (n, max) => `The text is ${n} characters long, and the limit is ${max}. So it is not sent. Make it shorter.`,
  refused: "The text looks like it holds a national identity number, so it was stopped. Take the number out.",
  loggedOut: "You are logged out. Load the page again to log in.",
  failed: "The search does not work right now. Try again in a while.",
  sending: "Sending the question to the bot.",
  sent: "The question is sent.",
  noBot: "The question was not sent: the bot is not here.",
  noUser: "The question was not sent: the bot has no user here.",
  noModel: "The question was not sent: the bot's model cannot be used here. Choose another one in the chat, or tell an administrator.",
  notSent: "The question was not sent. Try again.",
  unsure: "The question may not have been sent. Look in the chat before you send it again.",
  openChat: "Open the chat",
  back: "Back to the question",
  close: "Close",
};
export const startBoxWords = (lang: QuestionLanguage): StartBoxWords => (lang === "no" ? NO : EN);

/** What a digit of any script is worth: every script has its ten in a row, zero first. */
function worthOf(digit: string): number {
  if (digit <= "9") return Number(digit);
  const code = digit.codePointAt(0)!;
  let before = 0;
  while (/\p{Nd}/u.test(String.fromCodePoint(code - before - 1))) before++;
  return before % 10;
}

/** How the digits of a birth date stand: day, month, year, and `c` for its century. */
const DATES = ["ddmmyy", "ddmmccyy", "ccyymmdd"];
/** Fewer digits, or an order few use: read only when the last five stand together, which a list of small numbers has not. */
const LOOSE_DATES = ["dmmyy", "ddmyy", "dmyy", "dmmccyy", "ddmccyy", "dmccyy", "ccyymmd", "ccyymdd", "ccyymd", "yymmdd"];

/**
 * A birth date and the five digits after it, whatever signs but letters stand between. It starts where a group of
 * digits starts and ends where one ends, or a list of years or dates would now and then hold one by chance.
 */
const holdsNumberInSigns = (text: string) =>
  text.split(/\p{L}+/u).some((part) => {
    const groups = (part.match(/\p{Nd}+/gu) ?? []).map((group) => Array.from(group, worthOf).join(""));
    const digits = groups.join("");
    /** True where a group starts, and where the last one ends. */
    const edge: boolean[] = [];
    let end = 0;
    for (const group of ["", ...groups]) edge[(end += group.length)] = true;

    const isNumber = (start: number, date: string) => {
      const five = start + date.length;
      if (!edge[five + 5]) return false;
      const read = (letter: string) => digits.slice(start + date.indexOf(letter), start + date.lastIndexOf(letter) + 1);
      if (date.includes("c") && !["18", "19", "20"].includes(read("c"))) return false;
      return isDatedIdentityNumber([...read("d").padStart(2, "0"), ...read("m").padStart(2, "0"), ...read("y"), ...digits.slice(five, five + 5)].map(Number));
    };
    const fiveTogether = (at: number) => ![1, 2, 3, 4].some((n) => edge[at + n]);
    /** One digit is a day or a month only when it stands alone. */
    const alone = (at: number) => edge[at] && edge[at + 1];
    const isLoose = (start: number, date: string) =>
      fiveTogether(start + date.length) && ["d", "m"].every((letter) => date.includes(letter + letter) || alone(start + date.indexOf(letter)));
    return edge.some((_, start) => DATES.some((date) => isNumber(start, date)) || LOOSE_DATES.some((date) => isLoose(start, date) && isNumber(start, date)));
  });

/**
 * Such a text stays in the browser: six digits with only spaces, dots or dashes between («010190 12345»), a birth
 * date and five digits that are an identity number, or what the server's own check finds. Six digits with other
 * signs are a question: «883/2004, 987/2009».
 */
export const hasLongNumber = (text: string) =>
  /\p{Nd}(?:[\s.\p{Pd}\p{Cf}\u2212]*\p{Nd}){5}/u.test(text) || holdsNumberInSigns(text) || holdsIdentityNumber(text);

export function startBoxHtml(box: WikiStartBox, w: StartBoxWords): string {
  return (
    `<h2><label for="startBoxInput">${esc(box.heading)}</label></h2>` +
    `<form class="wiki-ask-row" autocomplete="off"><input type="text" id="startBoxInput" placeholder="${esc(w.placeholder)}"` +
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
    .wiki-ask-row input::placeholder { color: var(--text-muted); opacity: 1; }
    .wiki-ask-row button { font: inherit; font-size: 14px; font-weight: 600; padding: 10px 18px; border: 0; border-radius: 9px; background: var(--accent); color: var(--on-accent, #fff); cursor: pointer; }
    .wiki-ask-row :disabled { opacity: 0.6; cursor: default; }
    .wiki-ask-box :is(input, button, a):focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; }
    .wiki-ask-note { margin: 8px 2px 0; font-size: 12.5px; color: var(--text-muted); }
    .wiki-ask-notice { margin: 10px 2px 0; font-size: 13.5px; color: var(--text-primary); }
    /* Empty it stays on the page, or a screen reader may not say the text that comes into it. */
    .wiki-ask-notice:empty { margin: 0; }
    .wiki-ask-notice a { color: var(--accent-light); }
    /* The last row of the article's pane: it covers nothing of the page. */
    .wiki-start-note { flex-shrink: 0; display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: baseline; padding: 10px 20px; border-top: 1px solid var(--border-primary); font-size: 13.5px; color: var(--text-primary); }
    .wiki-start-note:empty { padding: 0; border: 0; }
    .wiki-start-note a { color: var(--accent-light); }
    .wiki-start-note button { font: inherit; font-size: 13px; padding: 3px 10px; border: 1px solid var(--border-secondary); border-radius: 7px; background: var(--bg-panel); color: var(--text-primary); cursor: pointer; }
    .wiki-start-note :is(a, button):focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; }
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
