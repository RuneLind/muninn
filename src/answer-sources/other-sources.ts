/** Whether an answer rests on something else than the wiki. Rule: `CLAUDE.md` in this folder. */
import type { ToolCall } from "../types.ts";
import { bareAddress } from "../format/claims.ts";
import { returnedText, wasCut } from "./pieces.ts";

type Call = Pick<ToolCall, "input" | "output">;

const PIECE_RE = /[\p{L}\p{N}]+/gu;
/** Signs that make one name of the words around them: `SHELF-12`, `MAX_DAYS`, `desk.yml`. */
const JOINERS = "-_./:#@";
const ADDRESS_RE = /https?:\/\/(?:[^\s()<>"`]|\([^\s()<>"`]*\))+/giu;
const CODE_MARK_RE = /`+|<\/?(?:code|pre)>/gi;

/** A text as its reader sees it: no escapes, one kind of hyphen, and nothing that has no width. */
const plain = (text: string) => text
  .replace(/&#(\d{1,6});/g, (_, code: string) => String.fromCharCode(+code))
  .replace(/&amp;/g, "&")
  .replace(/\\([_*#.-])/g, "$1")
  .normalize("NFKC")
  .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "")
  .replace(/[\u2010-\u2015\u2212]/g, "-");

/** What a tool returned, and once more without JSON's escapes when it has any. */
function toolText(text: string): string {
  if (!text.includes("\\")) return plain(text);
  const read = text
    .replace(/(?<!\\)\\+u([0-9a-f]{4})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    .replace(/(?<!\\)\\+[nrt]/g, " ")
    .replace(/(?<!\\)\\+(["/])/g, "$1");
  return `${plain(text)}\n${plain(read)}`;
}

/** A word as it is looked up. «12s» is 12, and a commit is known by its first seven signs. */
function keyOf(piece: string): string {
  const word = piece.toLowerCase().replace(/^(\p{N}+)\p{L}{1,2}$/u, "$1");
  return word.length <= 40 && /^[0-9a-f]{7,}$/.test(word) && /\d/.test(word) && /[a-f]/.test(word) ? word.slice(0, 7) : word;
}

/** The words of a text, and each pair that a sign joins. */
function* termsOf(text: string): Generator<{ key: string; word?: string; at: number }> {
  let before = { key: "", end: NaN };
  for (const { 0: word, index: at } of text.matchAll(PIECE_RE)) {
    const key = keyOf(word);
    const sign = text[at - 1] ?? "";
    yield { key, word, at };
    if (before.end === at - 1 && JOINERS.includes(sign)) yield { key: `${before.key}-${key}`, at };
    if (sign === "#") yield { key: `#${key}`, at };
    before = { key, end: at + word.length };
  }
}
const keysOf = (text: string) => new Set([...termsOf(text)].map((term) => term.key));

/** Where the answer has code: from a mark to the next of its kind, or to the end. */
function codeSpans(answer: string): [number, number][] {
  const spans: [number, number][] = [];
  let open: { mark: string; at: number } | null = null;
  for (const { 0: found, index } of answer.matchAll(CODE_MARK_RE)) {
    const mark = found.toLowerCase();
    if (!open) {
      if (!mark.startsWith("</")) open = { mark: mark.replace("<", "</"), at: index + found.length };
    } else if (mark === open.mark) {
      spans.push([open.at, index]);
      open = null;
    }
  }
  if (open) spans.push([open.at, answer.length]);
  return spans;
}

/** What an answer names so that it can be found again, with the key of each: a pair with
 *  a sign between, a number, a word with capitals inside, and all that stands as code.
 *  Plain words cannot. A word with capitals is itself only when written the same way:
 *  `WAITING` is not «waiting». */
function namesIn(answer: string): Map<string, string> {
  const code = codeSpans(answer);
  let span = 0;
  const names = new Map<string, string>();
  for (const { key, word, at } of termsOf(answer)) {
    while (span < code.length && code[span]![1] <= at) span++;
    const inCode = span < code.length && code[span]![0] <= at;
    if (word !== undefined && /\p{Ll}\p{Lu}|^\p{Lu}{2}/u.test(word)) names.set(word, key);
    else if (inCode || word === undefined || /\p{N}/u.test(word)) names.set(key, key);
  }
  return names;
}

function addressesIn(text: string): string[] {
  return [...text.matchAll(ADDRESS_RE)].map(([found]) => {
    const address = bareAddress(found).replace(/#(?!\/).*$/, "").replace(/\/$/, "");
    try {
      return decodeURI(address);
    } catch {
      return address;
    }
  });
}

/**
 * Whether the answer names something that another tool gave and the wiki's tools
 * did not, or links to an address that they did not give. In doubt it does: when
 * the other tool's text is missing, or was cut and so may have held the name.
 * What stands in a wiki call's own input does not count as given by that call: a
 * search says the word it looked for. `answer` comes without the addresses of its
 * links to the wiki.
 */
export function restsOnOthers(answer: string, others: readonly Call[], wiki: readonly Call[]): boolean {
  if (others.some((call) => call.output === undefined)) return true;
  const shown = plain(answer);
  const given = wiki.map((call) => ({ text: toolText(returnedText(call.output ?? "")), asked: keysOf(toolText(call.input ?? "")) }));

  const addresses = new Set(given.flatMap(({ text }) => addressesIn(text)));
  if (addressesIn(shown).some((address) => !addresses.has(address))) return true;

  const names = namesIn(shown);
  for (const { text, asked } of given) for (const { key, word } of termsOf(text)) {
    if (asked.has(key)) continue;
    names.delete(key);
    if (word) names.delete(word);
  }
  if (!names.size) return false;
  if (others.some((call) => wasCut(call.output!))) return true;
  const keys = new Set(names.values());
  return others.some((call) => [...termsOf(toolText(call.output!))].some(({ key }) => keys.has(key)));
}
