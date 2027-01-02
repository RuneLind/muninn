/**
 * What the source panel and the line under an answer say, in both languages. The panel's script has them
 * all and is told the language, so a text can take a number or a name. The page's script gets only `check`.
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
  none: "fant ingen kilde",
  noMark: "En setning, en tabell eller en kodeblokk uten merke er ikke sjekket.",
  // The name of a mark's button.
  numbered: (no: number, where: string) => `Kilde ${no}: ${where}`,
  halfName: "sier bare en del av dette",
  redName: (where: string) => `Passer ikke med ${where}`,
  noneName: "Fant ingen kilde til dette",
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
  noSource: "Fant ingen kilde",
  noSourceWhy: "Sjekken fant ikke noe sted som sier dette, i det den kunne lese av sidene svaret lenker til.",
  // How the check went, under the answer and in the panel. The last three: why there was none.
  check: {
    running: "Sjekker svaret mot wikien …",
    step1: "Sjekker, steg 1 av 2: finner hver påstand i wikien. Det kan ta et par minutter.",
    step2: "Sjekker, steg 2 av 2: sammenligner ordene i påstandene med wikien.",
    done: "Sjekket mot wikien. Det som ikke har merke, er ikke sjekket.",
    failed: "Fikk ikke sjekket svaret mot wikien.",
    other_source: "Ikke sjekket mot wikien: svaret bruker også andre kilder.",
    no_wiki_text: "Ikke sjekket mot wikien: fant ingen wikitekst å sjekke mot.",
    none: "Ikke sjekket mot wikien.",
  },
  // For an answer with more than `max` claims, `skipped` of the first ones not checked either.
  unchecked: (max: number, skipped: number) => `Bare ${skipped ? `${max - skipped} av ` : ""}de ${max} første påstandene er sjekket. Resten er ikke sjekket.`,
  skipped: (n: number) => (n === 1 ? "1 påstand ble ikke sjekket. Den har ikke noe merke." : `${n} påstander ble ikke sjekket. De har ikke noe merke.`),
  comes: "Her kommer stedene i wikien som svarene bygger på.",
  notSoFar: "Svarene så langt er ikke sjekket mot wikien. Kildene til nye svar kommer her.",
  neverHere: "Svarene i denne samtalen blir ikke sjekket mot wikien.",
  // The page beside the answer.
  allSources: "Alle kilder",
  backToAnswer: "Tilbake til svaret",
  opening: "Åpner siden …",
  changed: "Siden kan være endret etter at svaret ble sjekket, så setningen er ikke merket.",
  unsure: "Fant ikke sikkert hvor på siden setningen står, så den er ikke merket.",
  gone: "Siden finnes ikke lenger i wikien.",
  notNow: "Siden kunne ikke åpnes nå. Prøv igjen om litt.",
  refused: "Siden kan ikke vises her. Åpne den i en ny fane.",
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
  none: "found no source",
  noMark: "A sentence, a table or a code block without a mark is not checked.",
  numbered: (no, where) => `Source ${no}: ${where}`,
  halfName: "says only a part of this",
  redName: (where) => `Does not match ${where}`,
  noneName: "Found no source for this",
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
  noSource: "Found no source",
  noSourceWhy: "The check found no place that says this, in what it could read of the pages the answer links to.",
  check: {
    running: "Checking the answer against the wiki …",
    step1: "Checking, step 1 of 2: finding each claim in the wiki. It can take two minutes.",
    step2: "Checking, step 2 of 2: comparing the words of each claim with the wiki.",
    done: "Checked against the wiki. What has no mark is not checked.",
    failed: "Could not check the answer against the wiki.",
    other_source: "Not checked against the wiki: the answer also uses other sources.",
    no_wiki_text: "Not checked against the wiki: found no wiki text to check against.",
    none: "Not checked against the wiki.",
  },
  unchecked: (max, skipped) => `Only ${skipped ? `${max - skipped} of ` : ""}the first ${max} claims ${max - skipped === 1 ? "is" : "are"} checked. The rest are not checked.`,
  skipped: (n) => (n === 1 ? "1 claim was not checked. It has no mark." : `${n} claims were not checked. They have no mark.`),
  comes: "The places in the wiki that the answers rest on will be shown here.",
  notSoFar: "The answers so far are not checked against the wiki. The sources for new answers will be shown here.",
  neverHere: "The answers in this thread are not checked against the wiki.",
  allSources: "All sources",
  backToAnswer: "Back to the answer",
  opening: "Opening the page …",
  changed: "The page may have changed since the answer was checked, so the sentence is not marked.",
  unsure: "Could not tell for certain where on the page the sentence stands, so it is not marked.",
  gone: "The page is not in the wiki any more.",
  notNow: "The page could not be opened now. Try again in a while.",
  refused: "The page cannot be shown here. Open it in a new tab.",
};

export type PanelTexts = typeof nb;
export const PANEL_TEXTS: Record<PanelLanguage, PanelTexts> = { nb, en };

/** What is said of a check in this state: the step a running one is at, and why there was none. */
export function checkLine({ check }: PanelTexts, state: string, reason = "", step?: number): string {
  const texts: Record<string, string> = check;
  return texts[state === "left-out" ? reason : state === "running" && step ? `step${step}` : state] ?? check.none;
}
