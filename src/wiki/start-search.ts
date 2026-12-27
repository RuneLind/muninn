/**
 * The search behind the box on a wiki's first page: up to four pages, and the
 * place on each where the typed words stand. Code only, no model.
 *
 * A page whose title or alias is typed comes first; after that, pages whose
 * text says it. Text is compared by four-letter pieces of words, so a compound
 * word meets its parts. Each piece is kept once, with the passages it stands
 * in, which keeps the index small. Pure: the pages come in through
 * {@link StartPage}, and `start-search-service.ts` keeps one index per wiki.
 */
import { DEFAULT_QUESTION_LANGUAGE, type QuestionLanguage } from "../format/question-labels.ts";
import { stripSentinelLines } from "./decision-text.ts";
import { FACTCHECK_SENTINEL_START } from "./factcheck-context.ts";

/** One page, its text read only when the build reaches it. */
export interface StartPage {
  relPath: string;
  /** What a hit shows. */
  title: string;
  /** The title and every other name the page goes by. */
  names: readonly string[];
  /** The page's markdown, or null when it is gone. */
  read(): Promise<string | null>;
}

export interface StartHit {
  relPath: string;
  title: string;
  /** The heading the words stand under, or "" when `html` is the page's first lines. */
  heading: string;
  /** Escaped text, with the typed words in `<mark>`. */
  html: string;
}

export interface StartIndex {
  search(query: string, limit?: number): StartHit[];
  pages: number;
  /** Pages that were gone when the build came to them. */
  missed: number;
  passages: number;
  /** The longest the build held the event loop, in ms. */
  longestStepMs: number;
}

export const START_HITS = 4;

/** How long the build works before it lets the server answer others. */
const STEP_MS = 40;
/** How many index entries go between two looks at the clock. */
const ENTRIES_PER_LOOK = 16_384;

// ── Words ─────────────────────────────────────────────────────────────

/** Words too common to count: in a text to tell two passages apart, in a question to be what it asks about. */
interface SmallWords {
  inText: ReadonlySet<string>;
  inQuestion: ReadonlySet<string>;
}
const list = (...lines: string[]) => lines.join(" ").split(" ");
/** Each of the words with `ending` put right after it. */
const joined = (ending: string, words: string) => list(words).map((word) => word + ending);
/** What stands before «n't», as the text is cut into words. */
const BEFORE_T = "don didn doesn isn aren wasn weren hasn hadn couldn shouldn wouldn mustn mightn needn oughtn shan won ain";
/** What points or asks takes all of «'s», «'re», «'ll» and «'d». */
const POINTS_OR_ASKS = "that there what where when why how";
/** «what's» and «don't» typed without the sign. Not «ill», «id», «ive», «well», «wed», «hell», «shell», «shed» and
 *  «whore»: they are words, or a name. */
const NO_APOSTROPHE = [
  ...joined("t", `${BEFORE_T} haven can`),
  ...joined("s", `${POINTS_OR_ASKS} who here she`),
  ...joined("re", `${POINTS_OR_ASKS} you they`),
  ...joined("ll", `${POINTS_OR_ASKS} you they it who`),
  ...joined("d", `${POINTS_OR_ASKS} you they it he who`),
  ...joined("ve", "you we they who would could should might must"),
];
// Small are the classes a language adds no word to (pronouns, auxiliaries, conjunctions, pointing words) and the few
// words people ask with, in every form. The table is in the test. Beside them these count, and stay out of the lists:
// - what says when, where or on what condition: «without», «before», «after», «until», «uten», «før», «etter», «siden»
// - how much («more», «mindre»), and «annen», «annet», «andre», «andres», «anna», «annan»: «annet ledd» is a paragraph's part
// «not», «no», «only», «ikke», «ingen», «bare» are small: the page that answers is the one about the thing itself.
const ENGLISH = list(
  "the a an no not none nor only just and but so yet as because than then while whereas though although whether",
  "of with from into about in at for there here now thus hence therefore also too",
  "i me my mine myself you your yours yourself yourselves he him his himself she her hers herself it its itself oneself",
  "we us our ours ourselves they them their theirs themselves themself one ones own this that these those such",
  "what which who whom whose when where why how whatever whichever whoever whomever whenever wherever however",
  "someone somebody something somewhere anyone anybody anything anywhere everyone everybody everything everywhere nobody nothing nowhere",
  "some any all each every both either neither other others another else many much",
  "am is are was were be been being become becomes became becoming do does did doing done have has had having",
  "can cannot could may might must shall should will would ought able get gets got gotten getting",
  "ll ve re", BEFORE_T, ...NO_APOSTROPHE,
  "please need needs needed want wants wanted wish wishes wished know knows knew known tell tells told wonder wonders wondered wondering",
  "happen happens happened happening mean means meant possible way ways long often times",
);
const NORWEGIAN_IN_TEXT = list(
  "og i på av for til er en et ei som det den de at med fra om ikke skal kan har ved eller etter når denne dette disse også bare vil blir ble være var men så da der hvor hva hvilken hvilke samme egen seg sin sitt sine man må under over mot mellom uten før inn ut opp ned alle hver",
);
/** Without the words `ENGLISH` has too («for», «at», «her», «so»): they are small in both languages already. */
const NORWEGIAN_IN_QUESTION = list(
  "en et ei og eller men så samt om hvis dersom ifall såfremt fordi ettersom når da mens idet som enn skjønt både enten verken hverken hvorvidt",
  "på av til med fra ved ikke bare også derfor dernest altså likevel der hit dit nå",
  ...list("fra med av til ved i på om over under etter imot ifra").flatMap((preposition) => joined(preposition, "der her hvor")),
  "jeg meg min mi mitt du deg din di ditt dine han ham hans hun henne hennes den det dens dets vi oss vår vårt våre dere deres de dem",
  "man seg sin si sitt sine selv selve hverandre egen eget egne denne dette disse slik slikt slike sånn sånt sånne samme visse øvrig øvrige",
  "noen noe ingen ingenting alt alle hver hvert enhver ethvert annenhver annethvert begge mye mange",
  "ens noens alles begges hverandres",
  "hva hvem hvor hvilken hvilket hvilke hvordan hvorledes hvorfor slags",
  "er var være vært blir ble blei bli blitt har ha hadde hatt får få fikk fått gjør gjøre gjorde gjort gjøres",
  "kan kunne kunnet skal skulle skullet vil ville villet må måtte måttet bør burde burdet tør turde torde turt",
  "trenger trenge trengte trengt trengs behøver behøve behøvde ønsker ønske ønsket gjerne vennligst vet vite visste visst lurer lure lurte",
  "fortell forteller fortelle fortalte fortalt sier sa sagt mener mene mente ment betyr bety betydde skjer skje skjedde skjedd",
  "mulig mulige måte måter måten gjelder gjelde finnes fins fantes kaller lenge lang ofte",
  // Nynorsk, where it is written another way.
  "eg honom ho dei dykk dykkar deira hennar ein eit ikkje inkje inga berre òg difor då medan anten korkje viss såframt korvidt frå derfrå herfrå kvarfrå kvarav kvarmed kvarpå kvarom",
  "eigen eiga eige eigne sjølv sjølve kvarandre kvarandres desse nokon noko nokre noka nokor kvar kvart einkvar eitkvart einannan båe mykje",
  "kva kven kor korleis kvifor korfor vere vera vore vert verte vart vorte gjer gjere gjera hev fekk kunna skulla vilja måtta",
  "treng trengst ønskjer ønskje ynskjer ynskje venlegst veit fortel fortelje seier seie meiner meine tyder mogleg moglege måtar finst",
);
/** Small in one language, a word that counts in the other: «to» is two in Norwegian, «by» a town, «haven» the
 *  garden («haven't»), «like» equal, «same» a Sami, «hes» hoarse, «im» a thin layer; «hit» and «lure» are English
 *  words. «tore» is in no list: thunder and a man's name in Norwegian, and the past of «tear». */
const ONLY_ENGLISH = list("to or on by if haven like same hes im");
const ONLY_NORWEGIAN = new Set(list("bare den hit inn lure man men sin alt dine fins ham mens oss vet ens"));
const inEnglish = (norwegian: string[]) => new Set([...ENGLISH, ...ONLY_ENGLISH, ...norwegian.filter((w) => !ONLY_NORWEGIAN.has(w))]);
/** Per wiki language. Both lists hold the other language's words too: a question may be asked in either. */
const SMALL: Record<QuestionLanguage, SmallWords> = {
  no: { inText: new Set([...NORWEGIAN_IN_TEXT, ...ENGLISH]), inQuestion: new Set([...NORWEGIAN_IN_QUESTION, ...ENGLISH]) },
  en: { inText: inEnglish(NORWEGIAN_IN_TEXT), inQuestion: inEnglish(NORWEGIAN_IN_QUESTION) },
};
/** «IT» is not «it»: a small word in capitals means something else. */
const inCapitals = (written: string) => written.length > 1 && written === written.toUpperCase() && written !== written.toLowerCase();

/** `normalize("NFC")` puts a run of marks on one letter in order, in quadratic time: only the first 30 are kept. */
const nfc = (text: string) => text.replace(/(\p{M}{30})\p{M}+/gu, "$1").normalize("NFC");

const writtenWords = (text: string): string[] => text.normalize("NFC").match(/\p{L}+\d*|\d+/gu) ?? [];

/** The words of a text that carry its meaning: words, codes («A12») and numbers. */
function contentWords(text: string, small: SmallWords): string[] {
  const out: string[] = [];
  for (const written of writtenWords(text)) {
    const w = written.toLowerCase();
    if (small.inQuestion.has(w) ? inCapitals(written) : w.length > 1 || /\d/.test(w)) out.push(w);
  }
  return out;
}

/** The words of a page's name; a name that is one small word keeps it. */
function nameWords(name: string, small: SmallWords): string[] {
  const all = writtenWords(name);
  return all.length === 1 ? [all[0]!.toLowerCase()] : contentWords(name, small);
}

/** The same word: equal, or one begins the other, or two long words that differ
 *  only at the end. A word with a digit is a code and must be equal. */
export function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const shorter = Math.min(a.length, b.length);
  if (shorter < 4 || a.charCodeAt(0) !== b.charCodeAt(0) || /\d/.test(a) || /\d/.test(b)) return false;
  if (a.startsWith(b) || b.startsWith(a)) return true;
  return shorter > 6 && a.slice(0, shorter - 2) === b.slice(0, shorter - 2);
}

/** The four-letter pieces of a text, each with how often it stands there. A small word that `counts` is one
 *  piece, in capitals, so it meets no other word's. In a question the small words that do not count give none. */
function pieces(text: string, small: SmallWords, counts: (written: string) => boolean, isQuestion = false): Map<string, number> {
  const out = new Map<string, number>();
  const add = (piece: string) => out.set(piece, (out.get(piece) ?? 0) + 1);
  for (const written of text.match(/\p{L}+/gu) ?? []) {
    const word = written.toLowerCase();
    if (small.inQuestion.has(word)) {
      if (counts(written)) add(word.toUpperCase());
      else if (isQuestion) continue;
    }
    if (word.length <= 2 || small.inText.has(word)) continue;
    const padded = ` ${word} `;
    for (let i = 0; i + 4 <= padded.length; i++) add(padded.slice(i, i + 4));
  }
  return out;
}

/** The numbers in a text, spelled one way: «1 200» is 1200 and «7.7» is 7,7. */
function numbersIn(text: string): Set<string> {
  const joined = text.replace(/(\d)[ \u00a0\u202f](?=\d{3}\b)/g, "$1");
  return new Set((joined.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(".", ",")));
}

// ── Passages ──────────────────────────────────────────────────────────

// A pattern looks through the rest of the text again from every «[» that nothing closes, so a page
// of them held the server for many seconds. These walk the text once.

/** Where `sign` stands next, or Infinity. For places asked in rising order: the text is read once in all. */
function nextOf(text: string, sign: string): (from: number) => number {
  let at = text.indexOf(sign);
  return (from) => {
    if (at !== -1 && at < from) at = text.indexOf(sign, from);
    return at === -1 ? Infinity : at;
  };
}

/** Every `[[…]]` replaced by `shown(start, end)`, the places of its signs; null leaves it as written. */
function wikiLinksOf(text: string, shown: (start: number, end: number) => string | null, embeds = false): string {
  const opens = nextOf(text, "[[");
  const closes = nextOf(text, "]");
  let out = "";
  let from = 0;
  for (let i = opens(0); i !== Infinity; ) {
    const end = closes(i + 2);
    if (end === Infinity) break;
    const words = text[end + 1] === "]" ? shown(i, end) : null;
    if (words === null) {
      i = opens(i + 1);
      continue;
    }
    out += text.slice(from, embeds && i > from && text[i - 1] === "!" ? i - 1 : i) + words;
    from = end + 2;
    i = opens(from);
  }
  return out + text.slice(from);
}

/** `[[page|label]]`, and `![[…]]` with `embeds`, as the label. */
function labelsOf(text: string, embeds: boolean): string {
  const bar = nextOf(text, "|");
  return wikiLinksOf(text, (start, end) => {
    const label = bar(start + 2) + 1;
    return label > start + 3 && label < end ? text.slice(label, end) : null;
  }, embeds);
}

/** `[[page#heading]]` as what stands last in it. */
const targetsOf = (text: string) =>
  wikiLinksOf(text, (start, end) => (end > start + 2 ? (text.slice(start + 2, end).split("#").pop() ?? "") : null));

/** `[text](address)` as its text; the address may hold parentheses, one deep. */
function linkTextsOf(text: string): string {
  const opens = nextOf(text, "[");
  const closes = nextOf(text, "]");
  const first = { open: nextOf(text, "("), close: nextOf(text, ")") };
  const later = { open: nextOf(text, "("), close: nextOf(text, ")") };
  // Once an address has no end, every «)» from there on closes a pair inside it, for a later address
  // too: that one ends at its first parenthesis or not at all, so `later` never has to go back.
  const addressEnd = (start: number): number => {
    let at = first.close(start);
    if (at < first.open(start)) return at;
    for (;;) {
      const inside = at + 1;
      at = later.close(inside);
      if (at === Infinity || at < later.open(inside)) return at;
    }
  };
  let out = "";
  let from = 0;
  for (let i = opens(0); i !== Infinity; ) {
    const label = closes(i + 1);
    if (label === Infinity) break;
    const end = text[label + 1] === "(" ? addressEnd(label + 2) : Infinity;
    if (end !== Infinity) {
      out += text.slice(from, i) + text.slice(i + 1, label);
      from = end + 1;
      i = opens(from);
    } else i = opens(i + 1);
  }
  return out + text.slice(from);
}

/** Markdown as the words a reader sees. */
function plainText(md: string): string {
  // After the last «>» no tag ends, and none is looked for.
  const tagsEnd = md.lastIndexOf(">") + 1;
  const untagged = md.slice(0, tagsEnd).replace(/<\/?[a-z][^>]*>/gi, "") + md.slice(tagsEnd);
  return linkTextsOf(targetsOf(labelsOf(untagged, true)))
    .replace(/[*`]/g, "")
    .replace(/\\([*_|])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** `stripSentinelLines` reads the whole page again for every block. A page the reader wrote has one;
 *  one with more than this many keeps its marker lines in the search. */
const FACT_CHECKS_MAX = 5;
const factCheckBlocks = (raw: string) => raw.split("\n").filter((line) => line.trim() === FACTCHECK_SENTINEL_START).length;

const withoutFrontmatter = (raw: string) => raw.replace(/^---\n[\s\S]*?\n---\n/, "");

interface Passage {
  /** The headings above it, outermost first, without the page's title: its first `#` heading. */
  headings: string[];
  text: string;
}

/** The page piece by piece: a paragraph, a list item, a table row or one
 *  paragraph of a callout. Code blocks and a table's header row are left out. */
function* passagesOf(raw: string): Generator<Passage> {
  const path: string[] = [];
  let titled = false;
  let buffer: string[] = [];
  let inCode = false;
  let inTable = false;
  const take = (): Passage[] => {
    const text = plainText(buffer.join("\n"));
    buffer = [];
    return text.length > 12 ? [{ headings: path.filter(Boolean), text }] : [];
  };
  for (const line of withoutFrontmatter(raw).split("\n")) {
    if (line.startsWith("```")) {
      yield* take();
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const heading = /^(#{1,6})\s+(\S.*)?$/.exec(line);
    if (heading) {
      yield* take();
      const depth = heading[1]!.length;
      path.length = Math.min(path.length, depth - 1);
      const words = plainText(heading[2] ?? "");
      const isTitle: boolean = depth === 1 && words !== "" && !titled;
      titled ||= isTitle;
      path[depth - 1] = isTitle ? "" : words;
      inTable = false;
      continue;
    }
    if (/^\s*$/.test(line) || /^>\s*$/.test(line)) {
      yield* take();
      continue;
    }
    if (line.startsWith("|")) {
      yield* take();
      const cells = tableCells(line);
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      if (!inTable) {
        inTable = true;
        continue;
      }
      buffer = [cells.join(" · ")];
      yield* take();
      continue;
    }
    inTable = false;
    const item = /^\s*(?:[-*]|\d+\.)\s+/.exec(line);
    if (item) {
      yield* take();
      buffer = [line.slice(item[0].length)];
      continue;
    }
    if (line.startsWith(">")) {
      const opensCallout = /^>\s*\[!/.test(line);
      if (opensCallout) yield* take();
      buffer.push(line.replace(/^>\s?/, "").replace(/^\[!\w+\][+-]?\s*/, ""));
      // A callout's own title is a passage of its own.
      if (opensCallout) yield* take();
      continue;
    }
    buffer.push(line);
  }
  yield* take();
}

function tableCells(line: string): string[] {
  return labelsOf(line.replace(/\\\|/g, "\u0000"), false)
    .split("|")
    .slice(1, -1)
    .map((cell) => cell.replace(/\u0000/g, "|").trim());
}

/** Under these a developer or a list of links would look, not somebody with a
 *  question: a chapter is left out of the search when its whole heading is one of
 *  these. «History of the hall» says more, and is searched.
 *  «See also» is not here: leaving it out changed the measured answers. */
const LEFT_OUT = new Set([
  "kilder", "kilder i koden", "for utviklere", "kode", "i kode-wikien", "se også", "implementasjon", "historikk",
  "implementasjonshistorikk", "versjonshistorikk", "relaterte", "relaterte sider",
  "sources", "sources in the code", "for developers", "code", "implementation", "history",
  "implementation history", "version history", "changelog", "change log", "related", "related pages",
]);
const leftOut = (heading: string) => LEFT_OUT.has(heading.toLowerCase().replace(/:$/, ""));
/** These, further in or with more words, only push the passage down. «Kilder», «Code», «History» and the other
 *  short ones are not here: further in, or in «Changelog (2025)», they are searched at full weight. */
const PUSHED_DOWN = /Kilder i koden|For utviklere|Se også|Implementasjonshistorikk|Sources in the code|For developers|Implementation history/;
const PUSH_DOWN = 0.06;

/** The page's first ordinary paragraph. */
function leadOf(raw: string): string {
  const blocks = withoutFrontmatter(raw).replace(/^#.*$/m, "").split(/\n\s*\n/);
  return plainText(blocks.find((b) => b.trim() && !/^[>#|]/.test(b.trim())) ?? "");
}

// ── What a hit shows ──────────────────────────────────────────────────

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ESCAPES[c]!);

const SHOWN_CHARS = 170;

/** A stretch of the text around the first typed word, escaped, with every typed word marked. */
export function markWords(text: string, typed: readonly string[]): string {
  const found = [...text.matchAll(/\p{L}+\d*|\d+/gu)]
    .filter((m) => typed.some((w) => m[0] === w || sameWord(m[0].toLowerCase(), w)))
    .map((m) => ({ start: m.index, end: m.index + m[0].length }));
  const first = found[0]?.start ?? 0;
  const from = first > 60 ? text.indexOf(" ", first - 45) + 1 : 0;
  const to = Math.min(text.length, from + SHOWN_CHARS);
  let html = "";
  let at = from;
  for (const { start, end } of found) {
    if (start < at || end > to) continue;
    html += `${escapeHtml(text.slice(at, start))}<mark>${escapeHtml(text.slice(start, end))}</mark>`;
    at = end;
  }
  const end = to < text.length ? Math.max(at, text.lastIndexOf(" ", to)) : to;
  return `${from ? "… " : ""}${html}${escapeHtml(text.slice(at, end))}${end < text.length ? " …" : ""}`;
}

// ── The index ─────────────────────────────────────────────────────────

const HEADING_SEP = " › ";
/** A piece cut from a string keeps the whole string in memory; a copy does not. */
const ownCopy = (s: string) => Buffer.from(s).toString();
const sum = (values: Iterable<number>) => {
  let total = 0;
  for (const v of values) total += v;
  return total;
};

interface Held {
  small: SmallWords;
  /** The small words that are the whole name of a page. */
  smallNames: Set<string>;
  pages: { relPath: string; title: string; lead: string; names: string[][] }[];
  /** On how many pages a word stands. */
  pagesWithWord: Map<string, number>;
  // Per passage, by its number.
  pageOf: number[];
  headingOf: string[];
  textOf: string[];
  pushDown: number[];
  lengths: Float64Array;
  averageLength: number;
  passagesWithNumber: Map<string, number[]>;
  /** The entries of the piece with number `g` stand at firstEntry[g] … firstEntry[g + 1]. */
  pieceIds: Map<string, number>;
  firstEntry: Int32Array;
  /** Per entry: the passage, and how often the piece stands in it. */
  where: Int32Array;
  counts: Uint8Array;
}

/** A piece few passages have weighs more than one that many have. */
const rarity = (passages: number, withPiece: number) => Math.log(1 + (passages || 1) / (withPiece || 0.5));

export async function buildStartIndex(
  pages: readonly StartPage[],
  pause: () => Promise<void> = () => Bun.sleep(0),
  language: QuestionLanguage = DEFAULT_QUESTION_LANGUAGE,
): Promise<StartIndex> {
  let stepStart = performance.now();
  let longestStepMs = 0;
  const endStep = () => {
    longestStepMs = Math.max(longestStepMs, performance.now() - stepStart);
  };
  const due = () => performance.now() - stepStart > STEP_MS;
  const rest = async () => {
    endStep();
    await pause();
    stepStart = performance.now();
  };

  const small = SMALL[language];
  const kept: Held["pages"] = [];
  const pagesWithWord = new Map<string, number>();
  const pageOf: number[] = [];
  const headingOf: string[] = [];
  const textOf: string[] = [];
  const pushDown: number[] = [];
  const passagesWithNumber = new Map<string, number[]>();
  // One entry per piece per passage, sorted by piece below.
  const pieceIds = new Map<string, number>();
  const inCapitalsIds = new Set<number>();
  let entryPiece: number[] = [];
  let entryPassage: number[] = [];
  let entryCount: number[] = [];

  for (const page of pages) {
    endStep();
    const text = await page.read();
    stepStart = performance.now();
    if (text === null) continue;
    // The reader hides these comment lines and no other: any other comment it prints as written.
    const written = nfc(text.replace(/\r\n/g, "\n"));
    const raw = factCheckBlocks(written) > FACT_CHECKS_MAX ? written : stripSentinelLines(written);
    const p = kept.length;
    kept.push({
      relPath: page.relPath,
      title: page.title,
      lead: ownCopy(leadOf(raw)),
      names: page.names.map((n) => nameWords(nfc(n), small)).filter((n) => n.length > 0),
    });
    const wordsHere = new Set<string>();
    for (const passage of passagesOf(raw)) {
      if (leftOut(passage.headings[0] ?? "")) continue;
      const i = pageOf.length;
      const headingPath = passage.headings.join(HEADING_SEP);
      pageOf.push(p);
      headingOf.push(ownCopy(headingPath));
      textOf.push(ownCopy(passage.text));
      pushDown.push(PUSHED_DOWN.test(headingPath) ? PUSH_DOWN : 0);
      for (const w of contentWords(`${headingPath} ${passage.text}`, small)) wordsHere.add(w);
      for (const n of numbersIn(passage.text)) {
        const list = passagesWithNumber.get(n);
        if (list) list.push(i);
        else passagesWithNumber.set(ownCopy(n), [i]);
      }
      for (const [piece, count] of pieces(`${passage.headings.at(-1) ?? ""} ${passage.text}`, small, inCapitals)) {
        let id = pieceIds.get(piece);
        if (id === undefined) {
          pieceIds.set(ownCopy(piece), (id = pieceIds.size));
          if (inCapitals(piece)) inCapitalsIds.add(id);
        }
        entryPiece.push(id);
        entryPassage.push(i);
        entryCount.push(Math.min(count, 255));
      }
      if (due()) await rest();
    }
    for (const w of wordsHere) {
      const n = pagesWithWord.get(w);
      pagesWithWord.set(n ? w : ownCopy(w), (n ?? 0) + 1);
    }
    if (due()) await rest();
  }

  const entries = entryPiece.length;
  const passages = pageOf.length;
  const firstEntry = new Int32Array(pieceIds.size + 1);
  // By number: a finished `for … of` in an async function still holds its array.
  for (let e = 0; e < entries; e++) firstEntry[entryPiece[e]! + 1]!++;
  for (let g = 0; g < pieceIds.size; g++) firstEntry[g + 1]! += firstEntry[g]!;
  await rest();
  const next = firstEntry.slice();
  const where = new Int32Array(entries);
  const counts = new Uint8Array(entries);
  for (let e = 0; e < entries; e++) {
    const to = next[entryPiece[e]!]!++;
    where[to] = entryPassage[e]!;
    counts[to] = entryCount[e]!;
    if (e % ENTRIES_PER_LOOK === 0 && due()) await rest();
  }
  entryPiece = entryPassage = entryCount = [];

  const lengths = new Float64Array(passages);
  for (let g = 0, seen = 0; g < pieceIds.size; g++) {
    // A small word in capitals does not make a passage longer: most questions do not ask about it.
    if (inCapitalsIds.has(g)) continue;
    const weight = rarity(passages, firstEntry[g + 1]! - firstEntry[g]!);
    for (let e = firstEntry[g]!; e < firstEntry[g + 1]!; e++) lengths[where[e]!]! += ((1 + Math.log(counts[e]!)) * weight) ** 2;
    seen += firstEntry[g + 1]! - firstEntry[g]!;
    if (seen > ENTRIES_PER_LOOK) {
      seen = 0;
      if (due()) await rest();
    }
  }
  let averageLength = 0;
  for (let i = 0; i < passages; i++) {
    lengths[i] = Math.sqrt(lengths[i]!) || 1;
    averageLength += lengths[i]! / passages;
  }
  endStep();

  const smallNames = new Set(kept.flatMap((p) => p.names).filter((n) => n.length === 1 && small.inQuestion.has(n[0]!)).map((n) => n[0]!));
  const held: Held = {
    small, smallNames,
    pages: kept, pagesWithWord, pageOf, headingOf, textOf, pushDown, passagesWithNumber,
    pieceIds, firstEntry, where, counts, lengths, averageLength,
  };
  return { search: (query, limit) => searchIn(held, query, limit), pages: kept.length, missed: pages.length - kept.length, passages, longestStepMs };
}

/** The passages closest to the question, best first. */
function closest(ix: Held, query: string, smallAsked: ReadonlySet<string>, limit: number): { i: number; score: number }[] {
  const { firstEntry, where, counts, lengths, averageLength, pushDown } = ix;
  const passages = ix.pageOf.length;
  const dot = new Float64Array(passages);
  let squares = 0;
  for (const [piece, count] of pieces(query, ix.small, (written) => smallAsked.has(written.toLowerCase()), true)) {
    const id = ix.pieceIds.get(piece);
    const from = id === undefined ? 0 : firstEntry[id]!;
    const to = id === undefined ? 0 : firstEntry[id + 1]!;
    const weight = rarity(passages, to - from);
    const mine = (1 + Math.log(count)) * weight;
    squares += mine * mine;
    for (let e = from; e < to; e++) dot[where[e]!]! += mine * (1 + Math.log(counts[e]!)) * weight;
  }
  const queryLength = Math.sqrt(squares) || 1;
  const sharedNumbers = new Float64Array(passages);
  for (const n of numbersIn(query)) {
    const list = ix.passagesWithNumber.get(n) ?? [];
    for (const i of list) sharedNumbers[i]! += Math.log(1 + passages / list.length) / Math.log(1 + passages);
  }
  return Array.from(dot, (d, i) => {
    // Between cosine and plain overlap, so a one-line row does not beat the paragraph that says it.
    const closeness = d / (queryLength * (0.55 * lengths[i]! + 0.45 * averageLength));
    return { i, score: closeness + 0.12 * Math.min(sharedNumbers[i]!, 3) - pushDown[i]! };
  })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** The small words the question does ask about: written in capitals, or a page's name when
 *  nothing else is asked. In a question all in capitals the capitals say nothing. */
function smallWordsAsked(ix: Held, query: string, nothingElse: boolean): Set<string> {
  const written = writtenWords(query);
  const capitalsTell = written.length === 1 || /\p{Ll}/u.test(query);
  const asked = written.filter((word) => {
    const w = word.toLowerCase();
    if (!ix.small.inQuestion.has(w)) return false;
    return (nothingElse && ix.smallNames.has(w)) || (capitalsTell && inCapitals(word));
  });
  return new Set(asked.map((w) => w.toLowerCase()));
}

function searchIn(ix: Held, asked: string, limit = START_HITS): StartHit[] {
  const { pages, pageOf, headingOf, textOf, small } = ix;
  // Once, first: a letter in two parts splits the word in every step below.
  const query = nfc(asked);
  const plain = [...new Set(contentWords(query, small))].filter((w) => !small.inQuestion.has(w));
  const smallAsked = smallWordsAsked(ix, query, plain.length === 0);
  const typed = [...plain, ...smallAsked];
  if (typed.length === 0) return [];
  // «IT» is marked where it stands in capitals, not at every «it».
  const marked = [...plain, ...[...smallAsked].map((w) => w.toUpperCase())];
  const weights = new Map<string, number>(typed.map((w) => [w, 0]));
  for (const [word, n] of ix.pagesWithWord) {
    for (const w of typed) if (sameWord(word, w)) weights.set(w, Math.max(weights.get(w)!, n));
  }
  for (const [w, n] of weights) weights.set(w, Math.log(1 + pages.length / (n || 0.5)));
  const weightOf = (words: string[]) => sum(words.map((w) => weights.get(w)!));
  // A small word adds to a page's share and is not needed for it: «is it NOT allowed» asks what «is it allowed» does.
  const needed = plain.length > 0 ? plain : typed;
  const total = weightOf(needed);
  /** The share of the question that these of its words make up. */
  const share = (words: string[]) => weightOf(words) / total;

  const inName = pages.map(({ names }) =>
    Math.max(
      0,
      ...names.map((name) => {
        const hit = typed.filter((w) => name.some((x) => sameWord(x, w)));
        if (hit.length === 0) return 0;
        const ofName = name.filter((x) => hit.some((w) => sameWord(x, w))).length / name.length;
        return share(hit) * (0.6 + 0.4 * ofName);
      }),
    ),
  );

  const best = new Map<number, { i: number; score: number; cover: number }>();
  const passagesHit = new Map<number, number>();
  for (const { i, score: closeness } of closest(ix, query, smallAsked, 60)) {
    const p = pageOf[i]!;
    const words = [...new Set(contentWords(`${headingOf[i]} ${textOf[i]}`, small))];
    const cover = share(typed.filter((w) => words.some((x) => sameWord(x, w))));
    const score = closeness * (0.35 + 0.65 * cover);
    passagesHit.set(p, (passagesHit.get(p) ?? 0) + 1);
    if (score > (best.get(p)?.score ?? -Infinity)) best.set(p, { i, score, cover });
  }

  // A page shows only when its name or one passage holds most of the question.
  const enough = needed.length > 2 ? 0.5 : 0.6;
  return pages
    .map((_, p) => ({
      p,
      passage: best.get(p),
      cover: Math.max(inName[p]!, best.get(p)?.cover ?? 0),
      score: 1.1 * inName[p]! + 1.5 * (best.get(p)?.score ?? 0) + 0.03 * Math.min(6, passagesHit.get(p) ?? 0),
    }))
    .filter((row) => row.cover >= enough)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ p, passage }) => {
      const page = pages[p]!;
      // The name says it all: the page's first lines tell more than a passage that happens to hold the word.
      const named = page.names.some((name) => needed.every((w) => name.some((x) => sameWord(x, w) && Math.abs(x.length - w.length) < 4)));
      const shown = !named && passage && passage.cover >= 0.5 ? passage.i : null;
      return {
        relPath: page.relPath,
        title: page.title,
        heading: shown === null ? "" : headingOf[shown]!.split(HEADING_SEP).pop()!,
        html: markWords(shown === null ? page.lead : textOf[shown]!, marked),
      };
    });
}
