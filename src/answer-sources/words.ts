/**
 * Whether a text says some words. Both are read as words, numbers and signs, so
 * that two ways of writing the same are equal: «5 000 kr» and «5000kr», «7,5%»
 * and «7.5 percent», «three-week» and «three week». A word counts only whole,
 * and a number only with what belongs to it: «§ 5bis», «80 km/h», «10–20 %» and
 * «15 %» do not say «§ 5», «80 km», «20 %» and «15». In doubt the answer is no.
 */

interface Token {
  /** A word without capitals and accents, the value of a number, or a sign. */
  key: string;
  number: boolean;
  from: number;
  to: number;
  /** It belongs to the token before it: «bis» in «5bis», «%» in «5 %», «5» in «§ 5». */
  tied: boolean;
}

const TOKEN = new RegExp(
  [
    // «5 000» and «5.000,50»
    "(?<groups>[1-9]\\d{0,2}(?:[ .\\u00a0\\u2009\\u202f]\\d{3})+)(?:[.,](?<rest>\\d+))?(?![.,]?\\d)",
    // «7,5», «7:30» and «01.12.2026»
    "(?<plain>\\d+(?:[.,:]\\d+)*|\\p{N})",
    // Between two numbers: «10–20», «883/2004», «1. – 5. May»
    "(?<=\\d\\.?\\s?)(?<joint>[-–−/])(?=\\s?\\d)",
    // The end of a table cell after a number: «5 · kr 10» does not say «5 kr».
    "(?<=\\d\\s?)·",
    "\\p{L}[\\p{L}\\p{M}\\p{N}]*(?:_+[\\p{L}\\p{M}\\p{N}]+)*",
    "[%‰§\\p{Sc}]",
    // A minus, and not the dash in «5 %–10 %»
    "(?<![\\p{L}\\p{M}\\p{N}%‰\\p{Sc}])[-–−](?=\\d)",
  ].join("|"),
  "gu",
);
const SAME = new Map([["prosent", "%"], ["percent", "%"], ["pst", "%"], ["promille", "‰"], ["–", "-"], ["−", "-"]]);

const JOINT = /^[–/]$/;
const SIGN = /^[-%‰§·\p{Sc}]$/u;
const SIGN_BEFORE = /^[-§\p{Sc}]$/u;
const SIGN_AFTER = /^[%‰\p{Sc}]$/u;

/** «å» is a letter of its own. */
const softened = (word: string) =>
  word.normalize("NFC").replace(/[À-ÖØ-öø-ž]/g, (c) => (/[åÅ]/.test(c) ? c : c.normalize("NFD")[0]!)).toLowerCase();

function keyOf(raw: string, { groups, rest, plain, joint }: Record<string, string | undefined>): string {
  if (groups) return groups.replace(/\D/g, "") + (rest ? `.${rest}` : "");
  if (joint) return joint === "/" ? "/" : "–";
  if (!plain) return SAME.get(softened(raw)) ?? softened(raw);
  return /^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/.test(plain) ? plain.replace(/,/g, "") : plain.replace(/^(\d+),(\d+)$/, "$1.$2");
}

function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const [before, first] = [tokens.at(-1), tokens.at(-2)];
    const token = { key: keyOf(m[0], m.groups!), number: !!(m.groups!.groups ?? m.groups!.plain), from: m.index, to: m.index + m[0].length, tied: false };
    if (before) {
      const gap = text.slice(before.to, token.from);
      token.tied =
        JOINT.test(token.key) || JOINT.test(before.key) ||
        // «5bis», «7½», «three-week» and «5-percent», but not «25 %-rule»
        (/^[-‑]?$/.test(gap) && !SIGN.test(before.key)) ||
        // «80 km/h», «80 km / h» and «5/month», but not «film/book» and «ab-10 / ab-12»
        (before.number ? gap === "/" : first?.number === true && /^\s?\/\s?$/.test(gap)) ||
        // «5 %», «§ 5» and «-5». The «€» of «5 € 10 loaves» is taken already.
        (/^\s?$/.test(gap) && ((before.number && SIGN_AFTER.test(token.key)) || (SIGN_BEFORE.test(before.key) && !before.tied && token.number)));
    }
    tokens.push(token);
  }
  return tokens;
}

/** «% of it» may be read alone in «5 % of it»; a tied word or number may not. */
const opens = (t: Token) => !t.tied || SIGN_AFTER.test(t.key);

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

/** Another ending counts for a word of seven letters or more, as «bakeriet»
 *  and «bakeriene»: up to three letters after its stem. */
const stemOf = (key: string) => (/^\p{L}{7,}$/u.test(key) ? key.replace(/(?:ene|en|et|er|e)$/, "") : undefined);
const hasStem = (key: string, stem: string) => key.startsWith(stem) && /^\p{L}{0,3}$/u.test(key.slice(stem.length));
/** With more words than this, only the same endings count: trying each word at each place takes too long. */
const MAX_WITH_ENDINGS = 40;

/** Where `text` says `words`. Both as their reader sees them, without markdown. */
export function placesOf(text: string, words: string): [number, number][] {
  if (!hasText(words)) return [];
  const said = tokensOf(text);
  const parts = keysOf(tokensOf(words));
  const stems = parts.map(stemOf);
  const same = (key: string | undefined, k: number) => key === parts[k] || (key !== undefined && stems[k] !== undefined && hasStem(key, stems[k]));
  const starts =
    parts.length > MAX_WITH_ENDINGS ? startsOf(keysOf(said), parts) : [...said.keys()].filter((i) => parts.every((_, k) => same(said[i + k]?.key, k)));
  return starts.filter((i) => opens(said[i]!) && !said[i + parts.length]?.tied).map((i) => [said[i]!.from, said[i + parts.length - 1]!.to]);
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
  const found = new Set<string>();
  for (const words of named) {
    if (!hasText(words)) continue;
    const parts = tokensOf(words);
    const [start, end] = [parts[0]!.from, parts.at(-1)!.to];
    let places = startsOf(keys, keysOf(parts)).map((i) => [i, i + parts.length - 1] as const);
    if (!places.length) {
      // A part of a word, as «5» of «15»: the whole word is what the claim says.
      const at = startsOf(lower(claim), lower(words.slice(start, end)))[0];
      if (at === undefined) continue;
      places = [[all.findIndex((t) => t.to > at), all.findLastIndex((t) => t.from < at + end - start)]];
    }
    const [head, tail] = [words.slice(0, start).trimStart(), words.slice(end).trimEnd()];
    let done = -1;
    for (let [i, j] of places) {
      if (i <= done || j < i) continue;
      while (!opens(all[i]!)) i--;
      while (all[j + 1]?.tied) j++;
      done = j;
      const [from, to] = [all[i]!.from, all[j]!.to];
      found.add(claim.slice(claim.endsWith(head, from) ? from - head.length : from, claim.startsWith(tail, to) ? to + tail.length : to));
    }
  }
  return [...found];
}
