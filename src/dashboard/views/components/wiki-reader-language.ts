/** The open wiki's language, for every script on the reader's page. A leaf
 *  module: the diagram bundle and the wiki store import from it too. */
import type { QuestionLanguage } from "../../../format/question-labels.ts";

let listed: QuestionLanguage | null = null;

/** What the page list says; it counts only where the page itself was served without a language. */
export function setListedLanguage(language: QuestionLanguage | null): void {
  listed = language;
}

/** The wiki's language: from the served page (`__WIKI_LANGUAGE__`), else from
 *  the listing; English until one arrives. */
export function railLanguage(): QuestionLanguage {
  const served = (globalThis as { __WIKI_LANGUAGE__?: QuestionLanguage | null }).__WIKI_LANGUAGE__;
  return served ?? listed ?? "en";
}
