/**
 * Whether a text says some words. Both are read as words, numbers and signs, so
 * that two ways of writing the same are equal: «5 000 kr» and «5000kr», «7,5%»
 * and «7.5 percent», «three-week» and «three week».
 *
 * A word counts only whole, and a number only with all that belongs to it. The
 * code lists what is harmless beside a number, and every other sign belongs to
 * it. On both sides of a number the signs must be the same too: «5 kr. 10
 * loaves» does not say «kr 10». In doubt the answer is no.
 */

import { plainText } from "../format/claims.ts";

type Kind = "number" | "word" | "sign";
interface Token {
  kind: Kind;
  /** A word without capitals and accents, the value of a number, or a sign. */
  key: string;
  from: number;
  to: number;
  /** It belongs to the token before it, so neither of them is said alone. */
  tied: boolean;
  /** What stands between it and the token before it, without spaces, when one of the two is no word. */
  gap: string;
}

/** Brackets, quotation marks, the signs of a sentence, and those that part what
 *  stands on their two sides. «·» stands between two cells of a table. */
const PARTS = "()\\[\\]{}«»“”„‟‘’‚‛‹›\"'`´.,;:!?…¡¿·•|=←→↔⇐⇒⇔";
const TOKEN = new RegExp(
  [
    // «->» parts as «→» does.
    "(?<arrow>[-=]>)",
    // «5 000» and «5.000,50»
    "(?<groups>[1-9]\\d{0,2}(?:(?:[ \\u00a0\\u2009\\u202f]\\d{3})+|(?:\\.\\d{3})+))(?:[.,](?<rest>\\d+))?(?!\\d)",
    // «7,5» and «01.12.2026»
    "(?<plain>\\d+(?:[.,]\\d+)*|\\p{N})",
    "(?<word>\\p{L}[\\p{L}\\p{M}\\p{N}]*(?:_+[\\p{L}\\p{M}\\p{N}]+)*)",
    // Not the hyphen that joins: «three-week», «ab-10» and «25 %-rule»
    `(?![-‐‑](?=\\p{L})(?<=[\\p{L}\\p{M}\\p{N}%‰].)|[-‐‑](?=\\p{N})(?<=\\p{L}\\p{M}*.))(?:§+|!==|=/=|[<>!]=|\\+/?[-−]|[^\\s\\p{Cf}${PARTS}])`,
  ].join("|"),
  "gu",
);
/** Of the signs that part, those that do so also with no space: «art. 13(1)» and
 *  «n=5». The others leave one number: «5'000», «100,-», «5...10» and «5·10». */
const APART = /[()[\]{}«»“”„‟‹›";!?¡¿|=←→↔⇐⇒⇔>]/;
/** Joins two words. A sign that nobody sees, as a soft hyphen, does too. */
const HYPHEN = /^(?:[-‐‑]|\p{Cf}+)$/u;
const SAME = new Map([
  ["prosent", "%"], ["percent", "%"], ["pst", "%"], ["pct", "%"], ["promille", "‰"], ["§§", "§"],
  ["<=", "≤"], [">=", "≥"], ["!=", "≠"], ["!==", "≠"], ["=/=", "≠"], ["+/-", "±"], ["+/−", "±"], ["+-", "±"], ["+−", "±"], ["⁄", "/"], ["∕", "/"],
]);

/** Any dash or minus gets the key «-». */
const DASH = /^[\p{Pd}−]$/u;
/** Stands after its number: «5 %». */
const SHARE = /^[%‰°]$/;
/** «5 %-poeng» and «5 % points» are another unit than «5 %». «25 %-regelen» is not. */
const POINTS = /^(?:poeng(?:et)?|points?|pp|pts?)$/;
/** After one of these a letter alone belongs to the number: «art. 14 a» is another rule than «art. 14». */
const RULE =
  /^(?:§|arts?|artik(?:kel|kelen|ler|lene)|articles?|paragraf(?:en|er|ene)?|paragraphs?|paras?|sect?|sections?|kap|kapit(?:tel(?:et)?|let|ler|lene)|chap|chapters?|pkt|punkt(?:et|er|ene)?|point|nr|nummer(?:et)?|clauses?|regel(?:en)?|regler|reglene|rules?|vedlegg(?:et|ene)?|annex(?:es)?|appendix|appendices|ledd(?:et|ene)?|avsnitt(?:et|ene)?|bilag(?:et|ene)?)$/;
/** Those with a full stop of their own. After another word it ends a sentence: «That breaks the rule. 5 a day». */
const RULE_WITH_STOP = /^(?:arts?|paras?|sect?|kap|chap|pkt|nr)$/;
/** After one of these «a» can be the article: «Under article 14 a person may leave». */
const ENGLISH_RULE = /^(?:articles?|sections?|rules?|chapters?|paragraphs?|clauses?|point|annex(?:es)?|appendix|appendices)$/;
/** No article stands before one of these, so in «article 14 a applies» the «a» is the letter. */
const AFTER_LETTER =
  /^(?:nr|nos?|og|eller|and|or|to|of|in|is|are|was|has|may|must|shall|the|that|which|if|when|applies|says)$/;
const MONTH =
  /^(?:jan(?:uary?)?|feb(?:ruary?)?|mar(?:s|ch)?|apr(?:il)?|mai|may|june?|juni|july?|juli|aug(?:ust)?|sept?(?:ember)?|o[kc]t(?:ober)?|nov(?:ember)?|de[sc](?:ember)?)$/;
/** «20 or -5 or 3» is no range, as «5 weeks -10 weeks» is. */
const JOINS_WORDS = /^(?:and|or|to|og|eller|til)$/;
/** Kept as a word when it stands by no number: «a share in %». */
const NAMED = /^[%‰°§\p{Sc}]$/u;
/** Marks a line and belongs to nothing: «✅ 5», «5 @». */
const MARK = /^(?:[@✓✗✘●○■□◆◇▪▫◦‣▸►\uFE0F]|(?![↔-↪⬅-⬇⤴⤵✖➕-➗])\p{Extended_Pictographic})$/u;
/** Across a space these do not belong to the number after them: «5 % + 3 %». */
const HARMLESS_BEFORE = new RegExp(`^[-+×*÷&/\\\\]$|${MARK.source}`, "u");
/** Nor these to the number before them: «kap. 2 § 2-5». */
const HARMLESS_AFTER = new RegExp(`^[§#№]$|${MARK.source}`, "u");
/** Where nothing stands before one of these, it is the number's own: «- 5 %» in a cell. */
const PLUS_MINUS = /^[-+÷]$/;
const NOTHING_BEFORE = /[:;|·=([{]$/;

/** «å» is a letter of its own. */
const softened = (word: string) =>
  word.normalize("NFC").replace(/[À-ÖØ-öø-ž]/g, (c) => (/[åÅ]/.test(c) ? c : c.normalize("NFD")[0]!)).toLowerCase();

function keyOf(raw: string, { groups, rest, plain, word }: Record<string, string | undefined>): string {
  if (groups) return groups.replace(/\D/g, "") + (rest ? `.${rest}` : "");
  if (!plain) {
    const key = word ? softened(raw) : DASH.test(raw) ? "-" : raw;
    return SAME.get(key) ?? key;
  }
  return /^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/.test(plain) ? plain.replace(/,/g, "") : plain.replace(/^(\d+),(\d+)$/, "$1.$2");
}

function tokensOf(text: string): Token[] {
  const found = [...text.matchAll(TOKEN)].filter((m) => !m.groups!.arrow).map((m, k, all) => {
    const kind: Kind = m.groups!.groups || m.groups!.plain ? "number" : m.groups!.word ? "word" : "sign";
    const last = k ? all[k - 1]! : undefined;
    const before = last ? text.slice(last.index + last[0].length, m.index) : " ";
    return {
      kind,
      raw: m[0],
      key: keyOf(m[0], m.groups!),
      from: m.index,
      to: m.index + m[0].length,
      before,
      near: !/\s/.test(before) && !APART.test(before),
      /** A number, or a digit in a word, stands in the same run of characters without a space. */
      inNumber: /\p{N}/u.test(m[0]),
      /** A number is next, with signs before it or without, also across a space. */
      ahead: false,
    };
  });
  for (let k = 1; k < found.length; k++) if (found[k]!.near) found[k]!.inNumber ||= found[k - 1]!.inNumber;
  for (let k = found.length - 2; k >= 0; k--) {
    const next = found[k + 1]!;
    if (next.near) found[k]!.inNumber ||= next.inNumber;
    found[k]!.ahead = /^\s*$/.test(next.before) && (next.kind === "number" || (next.kind === "sign" && next.ahead));
  }
  /** The word after `k` when a number follows it: «kr» in «≥ kr 5». */
  const wordAhead = (k: number) => {
    const next = found[k + 1];
    return next?.kind === "word" && next.ahead && /^\s*$/.test(next.before) ? next.key : undefined;
  };

  const tokens: Token[] = [];
  let gap = "";
  let near = true;
  /** Where the chain starts that the last token is tied to. */
  let start = -1;
  /** The last token ends an amount: a number, its sign, or the word right after it («80 km» in «80 km/h»). */
  let amount = false;
  /** Or it is the word after a number with a point: «5. May». */
  let ordinal = false;
  /** Or it is the points of a share: «5 %-poeng». */
  let points = false;
  /** Where the last number stands. */
  let lastNumber = -1;
  /** The word that says what the last number counts: «art» in «art. 14», «art. 14–15» and «art. 13 (1)». */
  const wordBefore = (inBrackets: boolean): string => {
    let at = start;
    if (inBrackets) {
      if (tokens[at]?.gap !== "(" || tokens[at - 1]?.kind !== "number") return "";
      for (at--; tokens[at]!.tied; at--);
    }
    const first = tokens[at];
    if (first?.kind !== "number") return first?.key ?? "";
    const before = tokens[at - 1]?.key ?? "";
    return first.gap === "" || (first.gap === "." && RULE_WITH_STOP.test(before)) ? before : "";
  };
  /** The dash `k` stands right before a number, and both sides are alike: «5 weeks -10 weeks», «5. mai -10. juni».
   *  Only before a number: before a word it would read a long text again at each dash. */
  const alike = (k: number): boolean => {
    if (found[k - 1]?.kind !== "word" || found[k + 1]?.kind !== "number") return false;
    const one = tokens.slice(lastNumber + 1);
    const other = found.slice(k + 2, k + 2 + one.length);
    if (!/^\.?\s*$/.test(other[0]?.before ?? "-")) return false;
    const months = MONTH.test(one[0]!.key) && MONTH.test(other[0]!.key);
    return months || (!JOINS_WORDS.test(one[0]!.key) && one.every((t, i) => t.key === other[i]?.key));
  };
  /** So many of the next tokens are tied: the word and the number after «≥» in «≥ kr 5». */
  let more = 0;
  found.forEach((t, k) => {
    const { key, from, to, inNumber } = t;
    let kind = t.kind;
    gap += t.before.replace(/[^\S\n]+/g, "");
    near &&= t.near;
    const last = tokens.at(-1);
    const beside = !!last && near;
    const inLine = !!last && !near && gap === "";
    const spaced = !!last && !near && /^\n*$/.test(gap);
    const hyphen = beside && HYPHEN.test(t.before);
    const number = last?.kind === "number";
    const sign = last?.kind === "sign";
    /** The last token is a sign that ends its number: the «€» of «5 €» and the «+» of «5+». */
    const closed = sign && last.tied && (NAMED.test(last.key) || found[k - 1]!.near);
    /** The last token ends a number that can still take a sign: «5» and «5+». */
    const open = number || (sign && last.tied && !NAMED.test(last.key));
    if (kind === "word" && SHARE.test(key) && spaced) kind = "sign";

    const next = found[k + 1];
    const afterPoints = points;
    points = false;

    let tied = more-- > 0;
    if (tied) {
      // Told so by the sign before it.
    } else if (kind === "word") {
      // A line that begins with a capital does not go on from the one above.
      const goesOn = gap === "" || (/^\n+$/.test(gap) && /^\p{Ll}/u.test(t.raw));
      points =
        sign && /[%‰]/.test(last.key) && POINTS.test(key) &&
        (hyphen || goesOn || (gap === "." && /^p[sc]t$/.test(found[k - 1]!.raw) && /^\p{Ll}/u.test(t.raw)));
      const rule = number && /^(?![iå])\p{L}$/u.test(key) && (goesOn || gap === ")") ? wordBefore(gap === ")") : "";
      const article = t.raw === "a" && ENGLISH_RULE.test(rule) && next?.kind === "word" && /^\s+$/.test(next.before) && next.key.length > 1 && !AFTER_LETTER.test(next.key);
      tied = beside
        ? !(hyphen && SHARE.test(last.key) && !points) && (inNumber || hyphen || (sign && last.tied))
        : (spaced && last?.key === "/") || points || (RULE.test(rule) && !article) || (inLine && number && key === "x");
    } else if (kind === "number") {
      tied =
        beside ||
        (sign && (inLine ? !SHARE.test(last.key) : spaced && !closed)) ||
        // «5 000 000», «5 x 10» and the 10 of «5–kr 10»
        (inLine && (number || (last!.tied && !afterPoints && (last!.key === "x" || tokens.at(-2)?.kind === "sign"))));
    } else if (beside && (inNumber || amount)) tied = true;
    else if (key === "/") tied = amount && /^\.?$/.test(gap);
    else if (key === "±") {
      tied = amount && gap === "";
      if (tied && wordAhead(k) !== undefined) more = 2;
    } else if (key === "-") {
      const glued = !t.near && !!next?.near;
      const both = !glued || alike(k);
      // The true minus is the sign of the number it joins, and «7 % − 5 %» is a sum. «5 kr − 10 kr» can be a range.
      const minus = t.raw === "−" && (sign ? amount : glued && !number);
      const range = !minus && (number || sign || ((amount || ordinal) && both)) && (gap === "" || (gap === "." && both));
      // «kr 5 – kr 10»
      const again = range && start > 0 && wordAhead(k) === tokens[start - 1]!.key;
      tied = range && (t.ahead || again);
      if (again) more = 2;
    } else tied = spaced && open && (inLine || SHARE.test(key)) && !HARMLESS_AFTER.test(key);

    if (kind === "sign" && !tied) {
      const lone = (PLUS_MINUS.test(key) && (last ? NOTHING_BEFORE.test(gap) : true)) || (key === "-" && ((t.raw === "−" && (!amount || afterPoints)) || next?.before === ""));
      const belongs = lone || !HARMLESS_BEFORE.test(key);
      const withWord = belongs && !NAMED.test(key) && wordAhead(k) !== undefined;
      if (!(inNumber && next?.near) && !(belongs && t.ahead) && !withWord) {
        // It belongs to no number, so it parts what stands on its two sides.
        if (!NAMED.test(key)) return void (gap += key);
        kind = "word";
      } else {
        // «US$ 5» and «≥ € 5»
        tied = beside || (spaced && sign && !closed);
        if (withWord) more = 2;
      }
    }
    if (tied && kind !== "word" && amount && last!.kind === "word") {
      // «5 kr – 10 kr» does not say «5» either.
      last!.tied = true;
    }
    // Between two words nothing counts, nor the border between a column's name and
    // its cell: «Week · 5» says «week 5», and «5 kr · 10» not «kr 10».
    const nothing = hyphen || (kind === "word" ? !number && !sign : kind === "number" && last?.kind === "word" && !amount && gap === "·");
    tokens.push({ kind, key, from, to, tied, gap: nothing ? "" : tied ? gap.replaceAll("\n", "") : gap });
    if (!tied) start = tokens.length - 1;
    if (kind === "number") lastNumber = tokens.length - 1;
    ordinal = kind === "word" && number && gap === ".";
    amount = tokens[start]!.kind !== "word" || (amount && (tied || (kind === "word" && gap === "" && last!.kind !== "word")));
    gap = "";
    near = true;
  });
  return tokens;
}

/** Each place where `part` stands in `all`, in one pass (Knuth, Morris and Pratt):
 *  a plain search holds the process for seconds on a long run of one sign. */
function startsOf(all: ArrayLike<string>, part: ArrayLike<string>): number[] {
  const back = [0];
  const next = (k: number, x: string) => {
    while (k > 0 && part[k] !== x) k = back[k - 1]!;
    return part[k] === x ? k + 1 : 0;
  };
  for (let i = 1; i < part.length; i++) back.push(next(back[i - 1]!, part[i]!));
  const starts: number[] = [];
  for (let i = 0, k = 0; i < all.length; i++) if ((k = next(k, all[i]!)) === part.length) starts.push(i - k + 1);
  return starts;
}

const keysOf = (tokens: readonly Token[]) => tokens.map((t) => t.key);
/** The only letter that gets longer without its capital is «İ». */
const lower = (text: string) => text.replaceAll("İ", "I").toLowerCase();
const hasText = (words: string) => /[\p{L}\p{N}]/u.test(words);
/** The letters and digits of a text, or its signs, and where each of them stood. */
function bare(text: string, signs: boolean): { text: string; at: number[] } {
  const only = signs ? new RegExp(`[^\\s\\p{Cf}${PARTS}]`, "gu") : /[\p{L}\p{N}]/gu;
  const found = [...lower(text).matchAll(only)];
  // A character outside the basic plane is two long.
  return { text: found.map((m) => m[0]).join(""), at: found.flatMap((m) => (m[0].length === 2 ? [m.index, m.index + 1] : [m.index])) };
}

/** Another ending counts for a word of seven letters or more, as «bakeriet»
 *  and «bakeriene»: up to three letters after its stem. */
const stemOf = (key: string) => (/^\p{L}{7,}$/u.test(key) ? key.replace(/(?:ene|en|et|er|e)$/, "") : undefined);
const hasStem = (key: string, stem: string) => key.startsWith(stem) && /^\p{L}{0,3}$/u.test(key.slice(stem.length));
/** With more words than this, only the same endings count: trying each word at each place takes too long. */
const MAX_WITH_ENDINGS = 40;

/** Where `text` says `words`. Both as their reader sees them, without markdown. */
export function placesOf(text: string, words: string): [number, number][] {
  const [said, parts] = [tokensOf(text), tokensOf(words)];
  if (!parts.length) return [];
  const [first, rest] = [parts[0]!, parts.slice(1)];
  const link = (t: Token) => `${t.gap} ${t.key}`;
  const stems = parts.map((t) => stemOf(t.key));
  const same = (t: Token | undefined, k: number) =>
    !!t && (t.key === parts[k]!.key || (stems[k] !== undefined && hasStem(t.key, stems[k]))) && (k === 0 || t.gap === parts[k]!.gap);
  const starts =
    parts.length > MAX_WITH_ENDINGS
      ? startsOf(said.map(link), rest.map(link)).map((i) => i - 1).filter((i) => said[i]?.key === first.key)
      : [...said.keys()].filter((i) => parts.every((_, k) => same(said[i + k], k)));
  return starts.filter((i) => !said[i]!.tied && !said[i + parts.length]?.tied).map((i) => [said[i]!.from, said[i + parts.length - 1]!.to]);
}

/**
 * The `named` words as the claim has them, once for each way it writes them:
 * whole words, and a number with what belongs to it. «5» in «5 % for 5 weeks»
 * is both «5 %» and «5», as nobody says which one is meant. The signs around the
 * words come along where the claim has them too, as in «(42 days)».
 */
export function wordsIn(claim: string, named: readonly string[]): string[] {
  const all = tokensOf(claim);
  const keys = keysOf(all);
  const own: ReturnType<typeof bare>[] = [];
  const found = new Set<string>();
  for (const written of named) {
    const words = plainText(written);
    const parts = tokensOf(words);
    let places = parts.length ? startsOf(keys, keysOf(parts)).map((i) => [i, i + parts.length - 1] as const) : [];
    if (!places.length) {
      // A part of a word, as «5» of «15», the same without a sign or a space, as
      // «100 kr» of «100,- kr», or a sign alone. Words that are not found count as said.
      const signs = !hasText(words);
      const sought = bare(words, signs).text;
      const { text, at } = (own[+signs] ??= bare(claim, signs));
      const start = sought ? startsOf(text, sought)[0] : undefined;
      if (start === undefined) continue;
      const [first, last] = [at[start]!, at[start + sought.length - 1]!];
      places = [[all.findIndex((t) => t.to > first), all.findLastIndex((t) => t.from <= last)]];
    }
    const [head, tail] = parts.length ? [words.slice(0, parts[0]!.from).trimStart(), words.slice(parts.at(-1)!.to).trimEnd()] : ["", ""];
    let done = -1;
    for (let [i, j] of places) {
      if (i <= done || j < i) continue;
      while (all[i]!.tied) i--;
      while (all[j + 1]?.tied) j++;
      done = j;
      const [from, to] = [all[i]!.from, all[j]!.to];
      found.add(claim.slice(claim.endsWith(head, from) ? from - head.length : from, claim.startsWith(tail, to) ? to + tail.length : to));
    }
  }
  return [...found];
}
