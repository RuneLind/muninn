/**
 * What the source panel says, in both languages. The page's script gets the
 * language, not the texts, so a text can take a number or a name.
 */
import type { MuninnProfile } from "../../../config.ts";

export type PanelLanguage = "nb" | "en";

/** Bokmål on the shared (`nais`) instance, English elsewhere, as `sourceCheckTexts`. */
export const panelLanguage = (profile: MuninnProfile): PanelLanguage => (profile === "nais" ? "nb" : "en");

const nb = {
  sources: "Kilder",
  threads: "Samtaler",
  close: "Lukk",
  summary: (sources: number, pages: number) => `${sources} ${sources === 1 ? "kilde" : "kilder"} på ${pages} ${pages === 1 ? "side" : "sider"}, sitert ord for ord`,
  answerTo: (question: string) => `Svar på: ${question}`,
  // The key.
  full: "står på siden",
  half: "siden sier bare en del av det",
  red: "passer ikke med siden",
  none: "ingen kilde",
  noMark: "En setning, en tabell eller en kodeblokk uten merke er ikke sjekket.",
  // The name of a mark's button.
  numbered: (no: number, where: string) => `Kilde ${no}: ${where}`,
  halfName: "sier bare en del av dette",
  redName: (where: string) => `Passer ikke med ${where}`,
  noneName: "Ingen kilde til dette",
  where: (page: string, heading: string) => (heading ? `siden ${page}, avsnittet ${heading}` : `siden ${page}`),
  // A card.
  showPlace: "Vis stedet på siden",
  newTab: "Åpne siden i en ny fane",
  answerSays: "Svaret sier",
  pageSays: "Siden sier",
  lacks: (words: string) => `Stedet sier ikke ${words}`,
  lacksSomething: "Stedet sier kanskje bare en del av dette.",
  quote: (words: string) => `«${words}»`,
  and: " eller ",
  misfits: (n: number) => (n === 1 ? "1 påstand passer ikke med siden" : `${n} påstander passer ikke med siden`),
  noSource: "Uten kilde",
  noSourceWhy: "Boten fant ikke noe sted på sidene den leste, som sier dette.",
  // How the check went.
  running: "Finner stedene på sidene …",
  unchecked: (max: number) => `Bare de ${max} første påstandene er sjekket. Resten er ikke sjekket.`,
  empty: "Svaret har ingen påstander å sjekke mot wikien.",
  failed: "Fikk ikke sjekket svaret mot wikien.",
  notChecked: "Ikke sjekket mot wikien.",
  otherSource: "Svaret bruker også andre kilder.",
  noWikiText: "Boten hentet ingen wikiside til svaret.",
  comes: "Her kommer stedene på wikien som svarene bygger på.",
  neverHere: "Svarene i denne samtalen blir ikke sjekket mot wikien.",
  // The page beside the answer.
  allSources: "Alle kilder",
  backToAnswer: "Tilbake til svaret",
  opening: "Åpner siden …",
  changed: "Siden kan være endret etter at svaret ble sjekket, så setningen er ikke merket.",
  unsure: "Fant ikke sikkert hvor på siden setningen står, så den er ikke merket.",
  gone: "Siden finnes ikke lenger i wikien.",
  notNow: "Siden kunne ikke åpnes nå. Prøv igjen om litt.",
  refused: "Siden kan ikke vises her. Den åpnes i en ny fane.",
};

const en: typeof nb = {
  sources: "Sources",
  threads: "Threads",
  close: "Close",
  summary: (sources, pages) => `${sources} ${sources === 1 ? "source" : "sources"} on ${pages} ${pages === 1 ? "page" : "pages"}, quoted word for word`,
  answerTo: (question) => `Answer to: ${question}`,
  full: "is on the page",
  half: "the page says only a part of it",
  red: "does not match the page",
  none: "no source",
  noMark: "A sentence, a table or a code block without a mark is not checked.",
  numbered: (no, where) => `Source ${no}: ${where}`,
  halfName: "says only a part of this",
  redName: (where) => `Does not match ${where}`,
  noneName: "No source for this",
  where: (page, heading) => (heading ? `the page ${page}, section ${heading}` : `the page ${page}`),
  showPlace: "Show the place on the page",
  newTab: "Open the page in a new tab",
  answerSays: "The answer says",
  pageSays: "The page says",
  lacks: (words) => `The place does not say ${words}`,
  lacksSomething: "The place may say only a part of this.",
  quote: (words) => `“${words}”`,
  and: " or ",
  misfits: (n) => (n === 1 ? "1 claim does not match the page" : `${n} claims do not match the page`),
  noSource: "Without a source",
  noSourceWhy: "The bot found no place that says this on the pages it read.",
  running: "Finding the places on the pages …",
  unchecked: (max) => `Only the first ${max} claims are checked. The rest are not checked.`,
  empty: "The answer has no claims to check against the wiki.",
  failed: "Could not check the answer against the wiki.",
  notChecked: "Not checked against the wiki.",
  otherSource: "The answer also uses other sources.",
  noWikiText: "The bot fetched no wiki page for it.",
  comes: "The places in the wiki that the answers rest on will be shown here.",
  neverHere: "The answers in this thread are not checked against the wiki.",
  allSources: "All sources",
  backToAnswer: "Back to the answer",
  opening: "Opening the page …",
  changed: "The page may have changed since the answer was checked, so the sentence is not marked.",
  unsure: "Could not tell for certain where on the page the sentence stands, so it is not marked.",
  gone: "The page is not in the wiki any more.",
  notNow: "The page could not be opened now. Try again in a while.",
  refused: "The page cannot be shown here. It opens in a new tab.",
};

export type PanelTexts = typeof nb;
export const PANEL_TEXTS: Record<PanelLanguage, PanelTexts> = { nb, en };
