/**
 * An answer cut into claims: a paragraph, a list item, a quote or a sum each.
 * Built on `parseBlocks`, so a claim is a block the reader sees as one.
 */
import { isAbbreviation } from "./abbreviations.ts";
import { codeSpanContent, lineCodeSpanRanges } from "./code-spans.ts";
import { normalizeVerdictValue } from "./component-spec.ts";
import { replaceAngleLinks, replaceAnglePipeLinks, replaceMarkdownLinks } from "./linear-scan.ts";
import {
  headingLine,
  listItemLines,
  paragraphLines,
  parseBlocks,
  quoteLines,
  scanInlineComponents,
  type ListBlock,
} from "./markdown-ast.ts";

/** Raised when the same answer would give other claims, so that a stored check
 *  says which cut its numbers belong to. */
export const CLAIMS_VERSION = 2;

export interface Claim {
  /** Counts from 1. */
  n: number;
  /** What the reader sees, on one line. */
  text: string;
  /** The offset in the markdown right after the claim's last character. */
  end: number;
  /** The addresses it links to. */
  links: string[];
}

/** Shorter than this, a paragraph or a quote says nothing to check. */
const SHORT = 25;
/** A line that ends in «:» and is shorter than this only opens a list. */
const LEAD_IN = 90;

const URL_RE = /https?:\/\/(?:[^\s()<>"\u0000]|\([^\s()<>"\u0000]*\))+/g;
/** An address written in the text, without what follows it there: the end of a
 *  sentence, a bracket, a quote, a table cell, or bold or italic text. Not for the
 *  address of a link (`[x](…)`, `<…>`), which ends where the link says. */
export function bareAddress(found: string): string {
  let end = found.search(/[|«»]|$/);
  // A bracket that the address itself opens belongs to it («?relPath=Loans[1]»).
  const after = `.,:;!?*_~"'’”“›–—…\\${found.includes("[") ? "" : "]"}${found.includes("{") ? "" : "}"}`;
  // By hand: a pattern tied to the end starts over at every sign of a long run.
  while (end > 0 && after.includes(found[end - 1]!)) end--;
  return found.slice(0, end);
}
/** A link's address with a pair of brackets inside it. */
const BRACKETED_ADDRESS_RE = /\]\((?:[^()\s]|\([^()\s]*\))+\)/g;

/**
 * Markdown as the chat shows it, on one line. The steps are those of
 * `renderInline` (`src/web/web-format.ts`), in its order and line by line, so
 * what the chat prints as written (`<maks 5000 kr>`, `\*`) stays. Not as the
 * chat, on purpose: `<br>` is a space, a wikilink is its text, a `<Fact>` has
 * no button, and an address with brackets in it leaves nothing behind.
 * `links` collects the addresses.
 */
export function plainText(markdown: string, links?: string[]): string {
  return markdown
    .replace(/[\u0000\u0001]/g, "")
    .split("\n")
    .map((line) => plainLine(line, links))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function plainLine(line: string, links?: string[]): string {
  const kept: string[] = [];
  const restore = (text: string) => text.replace(/\u0000(\d+)\u0000/g, (_, k: string) => kept[+k]!);
  const keep = (text: string) => `\u0000${kept.push(restore(text)) - 1}\u0000`;
  const link = (url: string) => void (links && !links.includes(url) && links.push(url));

  let text = "";
  let at = 0;
  for (const span of lineCodeSpanRanges(line)) {
    text += line.slice(at, span.start) + keep(codeSpanContent(line, span));
    at = span.end;
  }
  text += line.slice(at);

  text = scanInlineComponents(text)
    .map((seg) => {
      if (seg.kind === "text" || seg.name === "Check" || seg.name === "Fact") return seg.text;
      const empty = seg.name === "Verdict" ? (normalizeVerdictValue(seg.attrs.value) === "yes" ? "Yes" : "No") : "";
      return keep(seg.text.trim() || empty);
    })
    .join("")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/!?\[\[(?:[^[\]|]*\|)?([^[\]|]*)\]\]/g, "$1");

  const angle = (whole: string, url: string, label = url) => (url.includes("\u0000") ? whole : `[${label}](${url})`);
  text = replaceAnglePipeLinks(text, angle);
  text = replaceAngleLinks(text, (whole, url) => angle(whole, url));

  text = text.replace(BRACKETED_ADDRESS_RE, (whole) => `${whole.slice(0, -1).replaceAll(")", "\u0001")})`);
  text = text.replace(/!\[([^[\]]+)\]\([^()]+\)/g, "!$1"); // a picture's address is no link
  text = replaceMarkdownLinks(text, (whole, label, target) => {
    if (target.includes("\u0000") && /^https?:/.test(target)) return whole;
    link(restore(target.replaceAll("\u0001", ")")).replace(/\s+"[^"]*"$/, ""));
    // An empty sign for the tag that stands there in the chat, which has none for a relative address.
    const tag = /^(?:https?:\/\/|#)/.test(target) ? keep("") : "";
    return tag + label + tag;
  }).replaceAll("\u0001", ")");
  if (links) for (const [url] of text.matchAll(URL_RE)) link(bareAddress(url));

  return restore(
    text
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/(?<!\w)\*([^*]+?)\*(?!\w)/g, "$1")
      .replace(/(?<!\w)_([^_]+?)_(?!\w)/g, "$1")
      .replace(/~~(.+?)~~/g, "$1"),
  );
}

const endsSentence = (text: string) => /[.!?…]["”»)]?$/.test(text);
const LINK_RE = /!?\[\[[^[\]]*\]\]|!?\[[^[\]]*\]\((?:[^()]|\([^()]*\))*\)|<https?:[^<>]*>|https?:\/\/[^\s<>]+/g;
const LINK_TITLE_RE = /^!?\[(?:\[(?:[^[\]|]*\|)?)?([^[\]]*)\]/;
/** A line that only names sources has less text than this beside the names. */
const DESCRIPTION = 40;
/** A link's own text that is longer than this, or ends as a sentence, says something. */
const TITLE = 60;

/** Signs, a number or an emoji before the first word of a line. */
const LEADING_RE = /^(?:\d+(?:[.)]|\ufe0f?\u20e3)|\p{Extended_Pictographic}|[^\p{L}\p{N}\u0001])+/u;
/** «Kilder», «Sources» and the like, with the words that may go on with it («i
 *  fagwikien», «used for this answer»). They are listed, and not any few words:
 *  «Kilder i fjellet er tørre» is no label. */
const LABEL_RE = new RegExp(
  "^(?:(?:(?:relevante?|brukte|used) )?(?:kilder?|kildene|kildeliste|kildehenvisning(?:er)?|referanser?|sources?|references?)|se også|see also|les mer|read more|further reading)" +
    String.raw`(?![\p{L}\p{N}]|[-‑][\p{L}\p{N}])` +
    String.raw`(?:(?:\s*[&/]\s*|\s+)(?:i|in|fra|from|på|on|til|to|for|om|about|og|and|som|that|jeg|vi|we|har|have|brukt|brukte|used|consulted|svaret|answer|dette|this|the|(?:fag)?wiki(?:en|-en)?|confluence|jira|nettet|web|videre|lesn?ing|further|reading|lenker|links|kilder|sources|referanser|references|her|here)(?![\p{L}\p{N}]|[-‑][\p{L}\p{N}])){0,5}`,
  "iu",
);
/** A name (\u0001), and a word or a number with no sign of a new part between: «[Fines] are 50 kr». */
const GOES_ON_RE = /\u0001(?:[^\p{L}\p{N}\u0001:–—,;|/(·•→+&-]|-(?=[\p{L}\p{N}]))*[\p{L}\p{N}]/u;

interface Said {
  /** Begins with a small letter. */
  small: boolean;
  /** Names a source: a link, or under a label on the same line also code. */
  named: boolean;
  /** Nothing but names, signs, «og», «se» and a short bracket. */
  bare: boolean;
  /** A name, and no more than a few words about it. */
  described: boolean;
  /** A link whose own text is a sentence. */
  inLink: boolean;
  /** Begins with a label, and only names sources after it. */
  label: boolean;
}

function said(line: string): Said {
  let inLink = false;
  const signed = line.replaceAll("\u0001", " ").replace(LINK_RE, (link) => {
    const title = LINK_TITLE_RE.exec(link)?.[1] ?? "";
    inLink ||= title.length > TITLE || endsSentence(title);
    return `\u0001${/^http/.test(link) ? link.slice(bareAddress(link).length) : ""}`;
  });
  const small = /^[\s*_~«“"'(]*\p{Ll}/u.test(signed);
  const start = LEADING_RE.exec(signed)?.[0].length ?? 0;
  const label = LABEL_RE.exec(signed.slice(start))?.[0];
  if (label) {
    let rest = "";
    let at = start + label.length;
    for (const span of lineCodeSpanRanges(signed)) {
      if (span.start < at) continue;
      rest += `${signed.slice(at, span.start)}\u0001`;
      at = span.end;
    }
    rest += signed.slice(at);
    const next = /[\p{L}\p{N}\u0001:–—(|.!?-]/u.exec(rest)?.[0];
    const names = namesIn(rest);
    if ((!next || "\u0001:–—(|-".includes(next)) && (names.named ? names.described : names.bare)) return { small, inLink, label: true, ...names };
  }
  return { small, inLink, label: false, ...namesIn(signed) };
}

function namesIn(signed: string): Pick<Said, "named" | "bare" | "described"> {
  const named = signed.includes("\u0001");
  const text = signed
    .replace(/\([^()\u0001]{0,24}\)/g, " ")
    // «og» stands between two names, or it goes on: «[Loans] og filmer er gratis».
    .replace(/(?<![\p{L}\p{N}])(?:se|see|(?:og|and)(?=[^\u0001]{0,20}\u0001))(?![\p{L}\p{N}])/giu, ",");
  const words = (part: string) => part.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const before = text.slice(0, Math.max(0, text.indexOf("\u0001")));
  // «nav-wiki [Loans]» and «The rules in chapter 2: [Loans]» name, «Children pay nothing [Loans]» says.
  const opens = /:[\s*_]*$/.test(before) || words(before.replace(/[-‑]/g, "")).split(" ").length <= 2;
  const all = words(text);
  return { named, bare: !all, described: named && opens && all.length < DESCRIPTION && !GOES_ON_RE.test(text) && !isSum(text) };
}

/**
 * What a label («Kilder») lets the next line be. `label`: it stands alone right above, so
 * a list or paragraphs may follow. `sources`: a link with a few words about it is
 * a source. `links`: the label had its sources beside it, and only bare links follow.
 */
type Reach = "label" | "sources" | "links" | undefined;

const onlyNames = (s: Said, reach: Reach) =>
  s.named && (s.bare ? !!reach || !s.inLink : (reach === "label" || reach === "sources") && s.described);

/** A sign that can end a sentence, signs that close, and the next word. */
const NEXT_RE = /([.!?…])([^\p{L}\p{N}\s]{0,20})\s+[^\p{L}\p{N}]{0,20}([\p{L}\p{N}]+)/gu;
/** After one of these a dot can also end the sentence: «filmer osv.», «50.». */
const MAY_END_RE = /(?:^|\P{L})(?:etc|osv|mv|m\.m|o\.l|\p{N}+)$/iu;
/** Whether a sentence ends before the last one. Where nobody can say, `inDoubt` decides by the next word. */
const hasSentence = (text: string, inDoubt: (next: string, sign: string) => boolean): boolean =>
  [...text.matchAll(NEXT_RE)].some(({ 1: sign, 2: closing, 3: next, index }) => {
    const word = /[\p{L}\p{N}.]*$/u.exec(text.slice(Math.max(text.lastIndexOf(" ", index), index - 40), index))![0];
    if (sign !== "." || closing || MAY_END_RE.test(word)) return inDoubt(next!, sign!);
    return !isAbbreviation(word, next!);
  });
/** Only opens a list, with no sentence before that: «Children pay nothing. This is also for:». */
const opensList = (text: string) => text.endsWith(":") && text.length < LEAD_IN && !/\d/.test(text) && !hasSentence(text, () => true);
/** «Nei, du får ikke gebyr så lenge …:» is the answer, also with a list under it. */
const isAnswer = (text: string) => /^(?:Ja|Nei|Yes|No)(?![\p{L}\p{N}])/u.test(text.replace(LEADING_RE, ""));
/** A statement with a question at its end: «…, right?», «…, ikke sant?». */
const TAG_RE = /,\s*(?!(?:hv|wh|how|når))\p{L}+(?:['’]\p{L}+)?(?: \p{L}+)?\?$/iu;
/** One question and no sentence before it. In doubt a small letter begins one only with a word that asks. */
const isQuestion = (text: string) =>
  text.endsWith("?") && !/[.!?]\s+[^\p{L}\p{N}]{0,8}\p{Lu}/u.test(text) && !TAG_RE.test(text) &&
  !hasSentence(text, (next, sign) => sign === "!" || (sign !== "?" && /^(?:hv|wh|how|når)/i.test(next)));
/** «25 + 9 = 34» is a claim, however short. */
const isSum = (text: string) => /[=≈]/.test(text) && /\d/.test(text);
const isShort = (text: string) => text.length < SHORT && !isSum(text);

/** A line of a block, and where it stands in the answer. */
interface Line {
  text: string;
  at: number;
  /** How many characters of code were taken from its end. */
  taken?: number;
}
const toLines = (texts: readonly string[], from: readonly number[] | undefined): Line[] =>
  texts.flatMap((text, k) => (from?.[k] === undefined ? [] : [{ text, at: from[k] }]));

/** A fence's first line, with what stands before it in a list item («Run: ```sh»).
 *  «```card --new``` makes a card» is no fence. */
const FENCE_RE = /^(?:\s*`{3,}(?!`)(?!.*`{3})(.*)|(.*[^\s`])\s*`{3,}[\w+#.-]*\s*)$/;
const isBareFence = (line: string) => /^\s*`{3,}\s*$/.test(line);

/**
 * The parts of one block or list item with the code left out that the parser took
 * for text: a fence in a quote, after an item's marker, or cut off. A fence never
 * reaches into the next block or item, so no line there is lost by it. `cut`: one
 * that names its language is not closed here.
 */
function withoutCode(parts: Line[][]): { parts: Line[][]; cut: boolean } {
  const all = parts.flatMap((lines, part) => lines.map((line) => ({ ...line, part })));
  let left = all.filter((l) => FENCE_RE.test(l.text)).length;
  if (!left) return { parts, cut: false };
  const lastBare = all.findLastIndex((l) => isBareFence(l.text));
  let from = -1;
  const blank = (to: number) => {
    const first = all[from]!;
    const before = FENCE_RE.exec(first.text)![2] ?? "";
    first.taken = first.text.trimEnd().length - before.length;
    first.text = before;
    for (let k = from + 1; k <= to; k++) all[k]!.text = "";
    from = -1;
  };
  all.forEach(({ text }, k) => {
    const fence = FENCE_RE.exec(text);
    if (!fence) return;
    left--;
    if (from >= 0) {
      if (isBareFence(text)) blank(k);
    } else if (isBareFence(text) ? left % 2 === 1 : !fence[2] || lastBare > k) from = k;
    // One bare fence too many: the end of code that began in another block.
    else if (isBareFence(text)) all[k]!.text = "";
  });
  const cut = from >= 0;
  if (cut) blank(all.findLastIndex((l) => l.part === all[from]!.part));
  const out: Line[][] = parts.map(() => []);
  for (const line of all) out[line.part]!.push(line);
  return { parts: out, cut };
}

/** The delimiter row of a table that need not have a bar at its ends. */
const isDelimiterRow = (line: string) => line.includes("|") && /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/.test(line.trim());

/** The paragraphs in one part. An empty one stands for the rows of a table that was cut
 *  off or stands in a quote, and for code: nothing goes on over those. */
function paragraphs(lines: Line[], afterTable = false): Line[][] {
  const out: Line[][] = [];
  let inTable = afterTable && !!lines[0]?.text.trim().startsWith("|");
  let goesOn = false;
  lines.forEach((line, k) => {
    const row = line.text.trim();
    inTable = row.includes("|") && (inTable || isDelimiterRow(lines[k + 1]?.text ?? "") || /^\|\s.*\|$/.test(row));
    const text = !!row && !inTable;
    if (text && goesOn) out.at(-1)!.push(line);
    else if (text) out.push([line]);
    if (inTable || line.taken) out.push([]);
    goesOn = text;
  });
  return out;
}

/** Lines that are read as one, because the next goes on with a small letter. */
interface Row {
  lines: Line[];
  said: Said;
}

const textOf = (rows: Row[]) => rows.flatMap((r) => r.lines.map((l) => l.text)).join(" ");
/** The last line stands in the middle of a sentence. */
const unfinished = (rows: Row[]) => !endsSentence(plainText(rows.at(-1)!.lines.at(-1)!.text));

function rowsOf(part: Line[]): Row[] {
  const rows: Row[] = [];
  for (const line of part) {
    const s = said(line.text);
    const prev = rows.at(-1);
    // A small letter begins a source too («nav-wiki [Loans]»), but not in the middle of a sentence.
    const isSource = s.label || s.described;
    if (prev && s.small && (!isSource || (!prev.said.label && !prev.said.described && unfinished(rows)))) {
      prev.lines.push(line);
      prev.said = { ...s, label: false, described: false };
    } else rows.push({ lines: [line], said: s });
  }
  for (const row of rows) if (row.lines.length > 1) row.said = said(textOf([row]));
  return rows;
}

const BADGE_RE = /^(\s*)<Verdict(?:\s+[A-Za-z][\w-]*="[^"]*")*\s*(?:\/>|>.*?<\/Verdict>)\s*/;

/**
 * The claims of an answer, in reading order. When in doubt a line is a claim: one
 * that is lost is never checked, and nobody is told. Left out: headings, a badge that
 * starts a claim and every other component, tables, code, lines that only name
 * sources, short lines that say nothing or only open a list, and a question
 * with its answer under it. A list item counts however short it is, and a short
 * answer takes its question along.
 */
export function claimsOf(markdown: string): Claim[] {
  const starts: number[] = [];
  let offset = 0;
  const lines = markdown.split("\n").map((line) => {
    starts.push(offset);
    offset += line.length + 1;
    return line.trimEnd();
  });
  const claims: Claim[] = [];

  const read = (part: Line[]) => {
    const source = part.map((l) => l.text).join("\n");
    const links: string[] = [];
    const text = plainText(source.replace(BADGE_RE, "$1"), links);
    // The badge still counts here: it can be the «Nei».
    const answers = !isShort(text) && isAnswer(plainText(source));
    return { text, links, opens: opensList(text) && !answers, asks: isQuestion(text) && !answers };
  };
  const add = (part: Line[], isItem: boolean) => {
    const { text, links } = read(part);
    if (!text || (!isItem && isShort(text))) return;
    const last = part.at(-1)!;
    claims.push({ n: claims.length + 1, text, end: starts[last.at]! + lines[last.at]!.length - (last.taken ?? 0), links });
  };

  // A question or a line that ends in «:», until we know what stands under it.
  let waiting: { part: Line[]; isItem: boolean; opens: boolean } | undefined;
  /** It had something else than a paragraph under it, or (`false`) nothing. */
  const settle = (answered: boolean) => {
    if (waiting && !answered && !waiting.opens) add(waiting.part, waiting.isItem);
    waiting = undefined;
  };
  const addText = (part: Line[], isItem: boolean, mayLead: boolean) => {
    const { text, opens, asks } = read(part);
    if (!text) return;
    if (mayLead && (asks || opens)) {
      settle(false);
      waiting = { part, isItem, opens };
    } else if (waiting && isShort(text)) {
      const both = [...waiting.part, ...part];
      waiting = undefined;
      add(both, true);
    } else {
      settle(true);
      add(part, isItem);
    }
  };
  /** The last lines, when each is one question or only opens a list, are judged alone,
   *  so that no statement before them is left out too. A few words there are their title. */
  const addRows = (rows: Row[], isItem: boolean) => {
    const leads = (part: Line[]) => read(part).opens || read(part).asks;
    const from = rows.findLastIndex((r) => !leads(r.lines)) + 1;
    const all = rows.flatMap((r) => r.lines);
    const before = rows.slice(0, from).flatMap((r) => r.lines);
    const { text } = read(before);
    const says = !!text && (isItem || !!waiting || !isShort(text));
    if (from === rows.length || (says && !leads(all) && !endsSentence(text))) return addText(all, isItem, false);
    if (says) addText(before, isItem, false);
    addText(says ? all.slice(before.length) : all, isItem, true);
  };

  /** One paragraph, without its lines that only name sources. Returns the reach for what comes next. */
  const addParagraph = (part: Line[], above: Reach, isItem: boolean, opensItem: boolean): Reach => {
    let reach = above;
    let own = false;
    let rest: Row[] = [];
    const flush = () => {
      // «- [Films]» is a claim under «You can borrow:».
      if (rest.length && (opensItem || !onlyNames(said(textOf(rest)), undefined))) addRows(rest, isItem);
      rest = [];
    };
    for (const row of rowsOf(part)) {
      const s = row.said;
      if (s.label) {
        flush();
        reach = s.named ? "links" : "label";
        own = true;
        continue;
      }
      // A link on its own line goes with the text on its sides («…, and you can read
      // more in»), but not after the end of a sentence.
      if (onlyNames(s, reach) && (reach || (rest.length && !unfinished(rest)))) {
        if (reach === "label") reach = "sources";
        continue;
      }
      rest.push(row);
      reach = undefined;
    }
    flush();
    return own && reach === "sources" ? undefined : reach;
  };
  const addParagraphs = (parts: Line[][], above: Reach, isItem = false, opensItem = false): Reach =>
    parts.reduce<Reach>((reach, part, k) => {
      const opens = opensItem && k === 0;
      return part.length ? addParagraph(part, reach === "links" && !opens ? undefined : reach, isItem, opens) : undefined;
    }, above);

  /** Returns `above`, or nothing when an item said something. */
  const addList = (list: ListBlock, above: Reach): Reach => {
    const from = listItemLines(list);
    let reach = above;
    list.items.forEach((item, k) => {
      const children = list.nested?.[k] ?? [];
      const own = [toLines(item.split("\n"), from?.[k]), ...children.map((c) => (c.type === "paragraph" ? toLines(c.text.split("\n"), paragraphLines(c)) : []))];
      const [first, ...rest] = withoutCode(own).parts;
      let now = addParagraphs(paragraphs(first!), reach, true, true);
      // A label that is the item reaches the items after it; one inside an item ends with it.
      if (!children.length && said(first![0]?.text ?? "").label) reach = now === "label" ? "sources" : now;
      else if (!now) reach = undefined;
      children.forEach((child, c) => {
        if (child.type === "paragraph") now = addParagraphs(paragraphs(rest[c]!), now, true);
        else {
          settle(true);
          const inList = now === "label" ? "sources" : above || now === "links" ? now : undefined;
          const after = child.type === "code_block" ? undefined : addList(child, inList);
          now = now === "label" ? undefined : after;
        }
        if (!now) reach = undefined;
      });
      settle(false);
    });
    return reach;
  };

  const lastFence = lines.findLastIndex((l) => FENCE_RE.test(l));
  let reach: Reach;
  let afterTable = false;
  for (const block of parseBlocks(markdown)) {
    const above = reach;
    reach = undefined;
    if (block.type === "heading") {
      settle(false);
      const s = said(lines[headingLine(block) ?? -1] ?? "");
      if (s.label && !s.named) reach = "label";
    } else if (block.type === "ul" || block.type === "ol") {
      settle(true);
      addList(block, above === "label" ? "sources" : undefined);
    } else if (block.type === "blockquote") {
      const quoted = paragraphs(withoutCode([toLines(block.lines, quoteLines(block))]).parts[0]!).flat();
      if (!quoted.length) settle(true);
      else if (addParagraphs([quoted], undefined) === "label") reach = "label";
    } else if (block.type === "text") {
      const all = toLines(block.lines, paragraphLines(block));
      const { parts, cut } = withoutCode([all]);
      reach = addParagraphs(paragraphs(parts[0]!, afterTable), above);
      // The answer was cut off inside its last code block: all after it is code.
      if (cut && lastFence <= (all.at(-1)?.at ?? -1)) break;
    } else settle(block.type === "table" || block.type === "code_block");
    afterTable = block.type === "table";
  }
  settle(false);
  return claims;
}
