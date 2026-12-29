/** Whether an answer rests on something else than the wiki. Rule: `CLAUDE.md` in this folder. */
import { bareAddress } from "../format/claims.ts";
import { returnedText, wasCut } from "./pieces.ts";

const WORD_RE = /[\p{L}\p{N}_]+(?:[-.][\p{L}\p{N}_]+)*/gu;
const ADDRESS_RE = /https?:\/\/[^\s()<>"`\]]+/giu;
const CODE_RE = /`([^`\n]+)`/g;

/** An issue's number, or a word with «_» or a capital after a small letter, as code has them. */
const isName = (word: string) => /^\p{Lu}[\p{Lu}\p{N}]+-\p{N}+$/u.test(word) || /\p{Ll}\p{Lu}/u.test(word) || /[\p{L}\p{N}]_[\p{L}\p{N}]/u.test(word);
const isFile = (word: string) => /^[^.]{3,}\.[a-z]{1,5}$/.test(word);

/** The words of a text, and the parts of one with points in it: `Desk.findLoan` is three. */
const wordsOf = (text: string) => [...text.matchAll(WORD_RE)].flatMap(([word]) => (word.includes(".") ? [word, ...word.split(".")] : [word]));

/** What an answer names by a sign of its own, so that it can be found again: prose cannot. */
function namesIn(answer: string): Set<string> {
  const names = wordsOf(answer).filter((word) => isName(word) || isFile(word));
  for (const [, code] of answer.matchAll(CODE_RE)) names.push(...wordsOf(code!));
  return new Set(names);
}

/**
 * Whether the answer names something that another tool gave and the wiki's tools
 * did not, or links to an address that they did not give. In doubt it does: when
 * the other tool's text is missing, or was cut and so may have held the name.
 * `answer` comes without the addresses of its links to the wiki.
 */
export function restsOnOthers(answer: string, others: readonly (string | undefined)[], wiki: readonly string[]): boolean {
  if (others.some((output) => output === undefined)) return true;
  const fromWiki = wiki.join("\n");
  const linked = [...answer.matchAll(ADDRESS_RE)].map(([address]) => bareAddress(address).replace(/#.*$/, ""));
  if (linked.some((address) => !fromWiki.includes(address))) return true;

  const wikiWords = new Set(wordsOf(fromWiki));
  const names = [...namesIn(answer)].filter((name) => !wikiWords.has(name));
  if (!names.length) return false;
  if (others.some((output) => wasCut(output!))) return true;
  const otherWords = new Set(others.flatMap((output) => wordsOf(returnedText(output!))));
  return names.some((name) => otherWords.has(name));
}
