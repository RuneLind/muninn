/**
 * The fag quiz's bank format (plan muninn-fag-quiz, D4) and its question hash
 * (D8). Pure: text in, questions and problems out.
 *
 * A bank is a set of `.md` files beside the wiki, never inside it. Each
 * question is one fenced block whose info string is `quiz`, holding YAML:
 *
 * ```quiz
 * id: rate-scope
 * topic: Contributions
 * audience: fag                 # fag | utvikler
 * question: Do the three rates apply to every member?
 * options:
 *   - text: Yes, to every member
 *   - text: No, only to compulsory membership
 *     right: true
 *     note: shown after answering (optional)
 * explanation: |
 *   One or more paragraphs.
 * confluence:
 *   status: stemmer             # stemmer | utdatert | uenig med koden | ikke omtalt
 *   quote: the outdated text    # required with utdatert
 *   note: what the Confluence page says (optional)
 * sources:
 *   - kind: wiki
 *     title: Contributions, the rate section
 *     url: https://… (optional)
 * code_note: where the code does it (optional, behind «For utviklere»)
 * rests_on:
 *   page: concepts/Contributions.md
 *   quote: A sentence quoted from that page.
 * fag_decides: true             # a «fag must decide» question: no option is right
 * confirmed: {hash: …, group: fag, date: 2026-12-13, verdicts: 2}   # P2 writes these three
 * objection: {hash: …, date: 2026-12-13, verdict: feil}
 * picks: []
 * ```
 *
 * The hash is taken over D5's normal form of everything Øv shows: the
 * question, the options with their notes and which one is right, the
 * explanation, the Confluence note, the sources and the `rests_on` quote, plus
 * the `audience` (P2): moving a question from `fag` to `utvikler` changes who
 * may confirm it, so it must not keep a `fag` confirmation. Not the code note,
 * not `confirmed:`/`objection:`/`picks:`: so neither the pod copy (byte for
 * byte) nor a confirmation moves it. A hash in `confirmed:`, `objection:` or
 * `picks:` is read lowercased, so the comparison with {@link quizHash} (always
 * lowercase hex) is not case-sensitive.
 */
import { createHash } from "node:crypto";
import { parse as parseYaml } from "yaml";
import { normaliseQuizText } from "./normalise.ts";

export const QUIZ_AUDIENCES = ["fag", "utvikler"] as const;
export type QuizAudience = (typeof QUIZ_AUDIENCES)[number];
/** D10 adds `ikke omtalt`: Confluence says nothing about it. */
export const CONFLUENCE_STATUSES = ["stemmer", "utdatert", "uenig med koden", "ikke omtalt"] as const;
export type ConfluenceStatus = (typeof CONFLUENCE_STATUSES)[number];

export interface QuizOption {
  text: string;
  right: boolean;
  note?: string;
}

export interface QuizSource {
  kind: string;
  title: string;
  url?: string;
}

export interface QuizConfirmed {
  hash: string;
  group: string;
  date: string;
  verdicts: number;
}

export interface QuizObjection {
  hash: string;
  date: string;
  verdict: string;
}

export interface QuizQuestion {
  /** The bank file, relative to the bank directory. */
  file: string;
  /** 1-based line of the opening fence. */
  line: number;
  /** 1-based line of the closing fence (`scripts/quiz-confirm.ts` writes before it). */
  closeLine: number;
  id: string;
  topic: string;
  audience: QuizAudience;
  question: string;
  options: QuizOption[];
  /** A «fag must decide» question: no option is the key yet. */
  fagDecides: boolean;
  explanation: string;
  confluence: { status: ConfluenceStatus; quote?: string; note?: string };
  sources: QuizSource[];
  codeNote?: string;
  restsOn: { page: string; quote: string };
  confirmed?: QuizConfirmed;
  objection?: QuizObjection;
  picks: unknown[];
  /** {@link quizHash} of this question. */
  hash: string;
}

/** A block the bank could not read as a question: the lint's error, the GET's skip. */
export interface QuizBlockProblem {
  file: string;
  /** 1-based file line: the opening fence, or a YAML error's own line; 0 for a whole file. */
  line: number;
  id: string | null;
  message: string;
}

export interface ParsedBankFile {
  questions: QuizQuestion[];
  problems: QuizBlockProblem[];
}

/** Any opening fence, CommonMark's rule: up to three spaces, three or more
 *  backticks or tildes, then the info string (`quiz` for a quiz block). */
const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const QUIZ_INFO = /^[ \t]*quiz[ \t]*$/;
/** An HTML comment block (CommonMark type 2) opens on a line whose first
 *  non-space text is `<!--` and runs to the line holding `-->`. */
const OPEN_COMMENT = /^[ \t]*<!--/;

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const nonEmpty = (v: unknown): string | undefined => {
  const s = str(v)?.trim();
  return s ? s : undefined;
};
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** The YAML is read with the failsafe schema, so every scalar is a string: a
 *  hash of digits and one `e` stays a hash, never a float. A flag is the word. */
const flag = (v: unknown): boolean | undefined => (v === undefined || v === "" ? undefined : v === "true" ? true : v === "false" ? false : undefined);
const isFlag = (v: unknown) => v === undefined || v === "" || v === "true" || v === "false";
/** `null`, `~` or nothing: the field is absent. */
const absent = (v: unknown) => v === undefined || v === null || v === "" || v === "null" || v === "~";

/** The hash over D5's normal form of what Øv shows (D8): 16 hex characters. */
export function quizHash(q: Pick<QuizQuestion, "audience" | "question" | "options" | "explanation" | "confluence" | "sources" | "restsOn">): string {
  const n = normaliseQuizText;
  const canonical = {
    audience: q.audience,
    question: n(q.question),
    options: q.options.map((o) => ({ text: n(o.text), right: o.right, note: o.note === undefined ? null : n(o.note) })),
    explanation: n(q.explanation),
    confluence: {
      status: q.confluence.status,
      quote: q.confluence.quote === undefined ? null : n(q.confluence.quote),
      note: q.confluence.note === undefined ? null : n(q.confluence.note),
    },
    sources: q.sources.map((s) => ({ kind: n(s.kind), title: n(s.title), url: s.url?.trim() ?? null })),
    quote: n(q.restsOn.quote),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 16);
}

/** One block's YAML read as a question, or the reason it cannot be. */
function readBlock(doc: unknown, file: string, line: number, closeLine: number): QuizQuestion | QuizBlockProblem {
  const problem = (message: string, id: string | null = null): QuizBlockProblem => ({ file, line, id, message });
  if (!isRecord(doc)) return problem("the block is not a YAML mapping");
  const id = nonEmpty(doc.id);
  if (!id) return problem("no id");
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id)) return problem(`id "${id}" must be letters, digits, ".", "_" or "-"`, id);
  const fail = (message: string) => problem(message, id);
  const topic = nonEmpty(doc.topic);
  if (!topic) return fail("no topic");
  const audience = nonEmpty(doc.audience);
  if (!audience || !(QUIZ_AUDIENCES as readonly string[]).includes(audience)) return fail(`audience must be ${QUIZ_AUDIENCES.join(" or ")}`);
  const question = nonEmpty(doc.question);
  if (!question) return fail("no question");
  if (!Array.isArray(doc.options) || doc.options.length < 2) return fail("options must be a list of at least two");
  const options: QuizOption[] = [];
  for (const [i, raw] of doc.options.entries()) {
    const o = typeof raw === "string" ? { text: raw } : raw;
    if (!isRecord(o)) return fail(`option ${i + 1} is neither text nor a mapping`);
    const text = nonEmpty(o.text);
    if (!text) return fail(`option ${i + 1} has no text`);
    if (!isFlag(o.right)) return fail(`option ${i + 1}: right must be true or false`);
    const note = nonEmpty(o.note);
    options.push({ text, right: flag(o.right) === true, ...(note ? { note } : {}) });
  }
  if (!isFlag(doc.fag_decides)) return fail("fag_decides must be true or false");
  const fagDecides = flag(doc.fag_decides) === true;
  const rights = options.filter((o) => o.right).length;
  if (fagDecides && rights > 0) return fail("a fag_decides question marks no option right");
  if (!fagDecides && rights === 0) return fail("no option is marked right, and the question is not fag_decides");
  if (rights > 1) return fail("more than one option is marked right");
  const explanation = nonEmpty(doc.explanation);
  if (!explanation) return fail("no explanation");
  if (!isRecord(doc.confluence)) return fail("no confluence mapping");
  const status = nonEmpty(doc.confluence.status);
  if (!status || !(CONFLUENCE_STATUSES as readonly string[]).includes(status)) {
    return fail(`confluence.status must be one of: ${CONFLUENCE_STATUSES.join(", ")}`);
  }
  const cQuote = nonEmpty(doc.confluence.quote);
  if (status === "utdatert" && !cQuote) return fail("confluence.status utdatert needs a quote");
  const cNote = nonEmpty(doc.confluence.note);
  if (!Array.isArray(doc.sources) || doc.sources.length === 0) return fail("sources must be a non-empty list");
  const sources: QuizSource[] = [];
  for (const [i, s] of doc.sources.entries()) {
    if (!isRecord(s)) return fail(`source ${i + 1} is not a mapping`);
    const kind = nonEmpty(s.kind);
    const title = nonEmpty(s.title);
    if (!kind || !title) return fail(`source ${i + 1} needs kind and title`);
    const url = nonEmpty(s.url);
    if (url && !/^https?:\/\//i.test(url)) return fail(`source ${i + 1}: url must be http(s)`);
    sources.push({ kind, title, ...(url ? { url } : {}) });
  }
  if (!isRecord(doc.rests_on)) return fail("no rests_on mapping");
  const page = nonEmpty(doc.rests_on.page);
  const quote = nonEmpty(doc.rests_on.quote);
  if (!page || !quote) return fail("rests_on needs page and quote");
  const codeNote = nonEmpty(doc.code_note);
  let confirmed: QuizConfirmed | undefined;
  if (!absent(doc.confirmed)) {
    const c = doc.confirmed;
    if (!isRecord(c) || !nonEmpty(c.hash)) return fail("confirmed needs a hash");
    const verdicts = Number(str(c.verdicts));
    confirmed = { hash: nonEmpty(c.hash)!.toLowerCase(), group: nonEmpty(c.group) ?? "", date: nonEmpty(c.date) ?? "", verdicts: Number.isFinite(verdicts) ? verdicts : 0 };
  }
  let objection: QuizObjection | undefined;
  if (!absent(doc.objection)) {
    const o = doc.objection;
    if (!isRecord(o) || !nonEmpty(o.hash)) return fail("objection needs a hash");
    objection = { hash: nonEmpty(o.hash)!.toLowerCase(), date: nonEmpty(o.date) ?? "", verdict: nonEmpty(o.verdict) ?? "" };
  }
  if (!absent(doc.picks) && !Array.isArray(doc.picks)) return fail("picks must be a list");
  const base = {
    audience: audience as QuizAudience,
    question,
    options,
    explanation,
    confluence: { status: status as ConfluenceStatus, ...(cQuote ? { quote: cQuote } : {}), ...(cNote ? { note: cNote } : {}) },
    sources,
    restsOn: { page, quote },
  };
  return {
    file,
    line,
    closeLine,
    id,
    topic,
    fagDecides,
    ...base,
    ...(codeNote ? { codeNote } : {}),
    ...(confirmed ? { confirmed } : {}),
    ...(objection ? { objection } : {}),
    picks: Array.isArray(doc.picks) ? doc.picks : [],
    hash: quizHash(base),
  };
}

/** Every top-level `quiz` block in one bank file. A block that is not a
 *  question is a problem; an unclosed fence is one too. Fences follow
 *  CommonMark, not the reader's `readerFencedLines` (backticks only, an
 *  unclosed opener stays prose): a fence of N backticks or tildes closes only
 *  on the same character, N or more, so a `quiz` example inside a
 *  ````markdown fence is text, and an outer fence never closed runs to the end
 *  of the file. A block inside an HTML comment (`<!--` opening a line,
 *  outside a fence) is skipped. Ids are not checked across files here: {@link parseBank} does
 *  that. */
export function parseBankFile(file: string, text: string): ParsedBankFile {
  const out: ParsedBankFile = { questions: [], problems: [] };
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const comment = OPEN_COMMENT.exec(lines[i]!);
    if (comment) {
      // A commented-out block is not a question: skip to the line holding `-->`.
      let end = i;
      if (!lines[i]!.slice(comment[0].length).includes("-->")) {
        end = i + 1;
        while (end < lines.length && !lines[end]!.includes("-->")) end++;
      }
      i = end;
      continue;
    }
    const open = OPEN_FENCE.exec(lines[i]!);
    if (!open) continue;
    const fence = open[1]!;
    // A backtick fence's info string holds no backtick (CommonMark), else it is inline code.
    if (fence[0] === "`" && open[2]!.includes("`")) continue;
    const isQuiz = QUIZ_INFO.test(open[2]!);
    const close = new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`);
    let end = i + 1;
    while (end < lines.length && !close.test(lines[end]!)) end++;
    if (end >= lines.length) {
      const message = isQuiz ? "the quiz block is never closed" : "a fenced block is never closed, so nothing after it is read";
      out.problems.push({ file, line: i + 1, id: null, message });
      break;
    }
    if (!isQuiz) {
      i = end;
      continue;
    }
    let doc: unknown;
    try {
      doc = parseYaml(lines.slice(i + 1, end).join("\n"), { schema: "failsafe" });
    } catch (e) {
      // The parser's `linePos` is 1-based within the block, whose first line is
      // file line i + 2 (measured). The clamp to the closing fence is a guard: the
      // `yaml` package's current placement of an end-of-input error never reaches it.
      const pos = (e as { linePos?: { line: number; col: number }[] }).linePos?.[0];
      const at = pos ? Math.min(i + 1 + pos.line, end + 1) : i + 1;
      const reason = (e as Error).message.split("\n")[0]!.replace(/ at line \d+, column \d+:?$/, "");
      const where = pos ? ` (line ${at}, column ${pos.col})` : "";
      out.problems.push({ file, line: at, id: null, message: `the block is not valid YAML: ${reason}${where}` });
      i = end;
      continue;
    }
    const read = readBlock(doc, file, i + 1, end + 1);
    if ("message" in read) out.problems.push(read);
    else out.questions.push(read);
    i = end;
  }
  return out;
}

/** Every file of a bank, ids checked across them: a second question with an
 *  id already taken is a problem, and only the first is kept. */
export function parseBank(files: readonly { file: string; text: string }[]): ParsedBankFile {
  const out: ParsedBankFile = { questions: [], problems: [] };
  const seen = new Map<string, string>();
  for (const f of files) {
    const parsed = parseBankFile(f.file, f.text);
    out.problems.push(...parsed.problems);
    for (const q of parsed.questions) {
      const first = seen.get(q.id);
      if (first !== undefined) {
        out.problems.push({ file: q.file, line: q.line, id: q.id, message: `id "${q.id}" is already used in ${first}` });
        continue;
      }
      seen.set(q.id, `${q.file}:${q.line}`);
      out.questions.push(q);
    }
  }
  return out;
}
