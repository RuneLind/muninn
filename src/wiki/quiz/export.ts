/**
 * The fag quiz's verdict export (plan muninn-fag-quiz, P2, D8/D9): built on
 * the server from the stored verdicts and the bank, read back by
 * `scripts/quiz-confirm.ts`. Pure: data in, text out, and the reverse.
 *
 * The document has a header a person reads — the instance it came from, with
 * `NAIS_APP_NAME` and `NAIS_CLUSTER_NAME` (only nais sets them, D8), the time,
 * then each question with its rows — and one `json` fence the script reads.
 * The rows are grouped by bank file and question id, each with its row id and
 * revision; a row on an older hash says so. A question that meets D8 in this
 * export is marked.
 */
import type { QuizQuestion } from "./bank.ts";
import { QUIZ_CONFIRMING_GROUP, quizVerdictKey } from "./evaluate.ts";

export const QUIZ_EXPORT_FORMAT = "muninn-quiz-export";
export const QUIZ_EXPORT_VERSION = 1;
const MARKER = `<!-- ${QUIZ_EXPORT_FORMAT} v${QUIZ_EXPORT_VERSION} -->`;

export interface QuizExportInstance {
  profile: string;
  /** `NAIS_APP_NAME`, null when unset (not a nais pod). */
  naisAppName: string | null;
  /** `NAIS_CLUSTER_NAME`, null when unset. */
  naisClusterName: string | null;
}

export interface QuizExportRow {
  id: string;
  revision: number;
  hash: string;
  /** The row's hash is the question's hash in the bank at export time. */
  current: boolean;
  verdict: string;
  /** The picked option (0-based), on a «fag must decide» question only. */
  option: number | null;
  comment: string;
  author: string;
  /** The author's answer groups now (`WIKI_ANSWER_GROUPS`), sorted. */
  groups: string[];
  /** Epoch ms of the last save. */
  savedAt: number;
}

export interface QuizExportPick {
  option: number;
  letter: string;
  text: string;
  /** Distinct `fag` authors who picked it on the current hash, in this export (D9). */
  authors: number;
}

export interface QuizExportQuestion {
  file: string;
  id: string;
  /** The question is still in the bank. */
  inBank: boolean;
  currentHash: string | null;
  /** The question's `audience` in the bank, null when it is not there. */
  audience: string | null;
  fagDecides: boolean;
  /** D8 counts on the current hash, `fag` members only, this export's rows. */
  stemmer: number;
  objections: number;
  /** `fag` objections on the current hash stored from earlier exports. */
  storedObjections: number;
  /** Their verdict, `feil` when any is (null when there are none): the script
   *  writes it as `objection:` (D8). */
  storedObjectionVerdict: QuizObjectionVerdict | null;
  /** The hash they were counted on, this instance's current hash (null when
   *  there are none): the script applies them only to a bank question on it. */
  storedObjectionHash: string | null;
  /** The bank holds an `objection:` on the current hash. */
  bankObjection: boolean;
  /** Meets D8 now: an `audience: fag` question (D3), a `stemmer`, no
   *  objection stored or in the bank. */
  meetsD8: boolean;
  picks: QuizExportPick[];
  rows: QuizExportRow[];
}

export interface QuizExport {
  format: typeof QUIZ_EXPORT_FORMAT;
  version: typeof QUIZ_EXPORT_VERSION;
  wiki: string;
  /** ISO time of the export. */
  exportedAt: string;
  instance: QuizExportInstance;
  questions: QuizExportQuestion[];
  /** What the export's confirm marks: `[id, revision]` of every row listed. */
  confirmRows: [string, number][];
}

/** A stored row as the export needs it. */
export interface QuizExportSourceRow {
  id: string;
  revision: number;
  bankFile: string;
  questionId: string;
  questionHash: string;
  verdict: string;
  pickedOption: number | null;
  comment: string;
  authorName: string;
  authorGroups: string[];
  updatedAt: number;
}

export type QuizObjectionVerdict = "feil" | "bred";

/** The `fag` objections stored from earlier exports on one question hash. */
export interface QuizStoredObjection {
  count: number;
  /** `feil` when any of them is. */
  verdict: QuizObjectionVerdict;
}

const LETTERS = "ABCDEFGHIJ";
export const optionLetter = (n: number) => LETTERS[n] ?? String(n + 1);

const isFag = (groups: readonly string[]) => groups.includes(QUIZ_CONFIRMING_GROUP);
const isObjection = (v: string) => v === "feil" || v === "bred";

/**
 * Build the export from the unexported rows, the bank's questions and the
 * `fag` objections stored from earlier exports (`quizVerdictKey` → count and verdict).
 */
export function buildQuizExport(input: {
  wiki: string;
  exportedAt: number;
  instance: QuizExportInstance;
  rows: readonly QuizExportSourceRow[];
  bank: readonly QuizQuestion[];
  storedObjections: ReadonlyMap<string, QuizStoredObjection>;
}): QuizExport {
  const byQuestion = new Map<string, QuizExportSourceRow[]>();
  for (const r of input.rows) {
    const k = `${r.bankFile}#${r.questionId}`;
    const list = byQuestion.get(k) ?? [];
    list.push(r);
    byQuestion.set(k, list);
  }
  const bankByKey = new Map(input.bank.map((q) => [`${q.file}#${q.id}`, q]));
  const questions: QuizExportQuestion[] = [];
  const keys = [...byQuestion.keys()].sort((a, b) => {
    const qa = bankByKey.get(a);
    const qb = bankByKey.get(b);
    // Bank order first, then the questions no longer in the bank by name.
    if (qa && qb) return input.bank.indexOf(qa) - input.bank.indexOf(qb);
    if (qa || qb) return qa ? -1 : 1;
    return a.localeCompare(b);
  });
  for (const k of keys) {
    const rows = byQuestion.get(k)!;
    const q = bankByKey.get(k);
    const current = q?.hash ?? null;
    const onCurrent = rows.filter((r) => r.questionHash === current);
    const fagCurrent = onCurrent.filter((r) => isFag(r.authorGroups));
    const stemmer = fagCurrent.filter((r) => r.verdict === "stemmer").length;
    const objections = fagCurrent.filter((r) => isObjection(r.verdict)).length;
    const stored = q ? input.storedObjections.get(quizVerdictKey(q.file, q.id, q.hash)) : undefined;
    const storedObjections = stored?.count ?? 0;
    const bankObjection = !!q && q.objection?.hash === q.hash;
    const counts = new Map<number, number>();
    if (q?.fagDecides) {
      for (const r of fagCurrent) if (r.pickedOption !== null) counts.set(r.pickedOption, (counts.get(r.pickedOption) ?? 0) + 1);
    }
    const picks = [...counts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([option, authors]) => ({ option, letter: optionLetter(option), text: q?.options[option]?.text ?? "", authors }));
    const [file, id] = [rows[0]!.bankFile, rows[0]!.questionId];
    questions.push({
      file,
      id,
      inBank: !!q,
      currentHash: current,
      audience: q?.audience ?? null,
      fagDecides: q?.fagDecides ?? false,
      stemmer,
      objections,
      storedObjections,
      storedObjectionVerdict: storedObjections > 0 ? stored!.verdict : null,
      storedObjectionHash: storedObjections > 0 ? q!.hash : null,
      bankObjection,
      meetsD8: !!q && q.audience === QUIZ_CONFIRMING_GROUP && !q.fagDecides && stemmer > 0 && objections === 0 && storedObjections === 0 && !bankObjection,
      picks,
      rows: rows.map((r) => ({
        id: r.id,
        revision: r.revision,
        hash: r.questionHash,
        current: r.questionHash === current,
        verdict: r.verdict,
        option: r.pickedOption,
        comment: r.comment,
        author: r.authorName,
        groups: [...r.authorGroups].sort(),
        savedAt: r.updatedAt,
      })),
    });
  }
  return {
    format: QUIZ_EXPORT_FORMAT,
    version: QUIZ_EXPORT_VERSION,
    wiki: input.wiki,
    exportedAt: new Date(input.exportedAt).toISOString(),
    instance: input.instance,
    questions,
    confirmRows: questions.flatMap((q) => q.rows.map((r) => [r.id, r.revision] as [string, number])),
  };
}

/** `2026-12-13`, the export's date in Oslo: what the bank's `date:` fields get. */
export function quizExportDate(exportedAtIso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(exportedAtIso));
}

/** Is this the pod's export (D8)? Profile `nais` and both nais names set. */
export function isPodExport(instance: QuizExportInstance): boolean {
  return instance.profile === "nais" && !!instance.naisAppName?.trim() && !!instance.naisClusterName?.trim();
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** The export as one document: the header and rows to read, the JSON to parse. */
export function formatQuizExport(exp: QuizExport): string {
  const i = exp.instance;
  const lines = [
    MARKER,
    `# Fag quiz verdicts: ${exp.wiki}`,
    "",
    `- Instance: profile ${i.profile}; NAIS_APP_NAME=${i.naisAppName ?? "(unset)"}; NAIS_CLUSTER_NAME=${i.naisClusterName ?? "(unset)"}`,
    `- ${isPodExport(i) ? "A pod export: it may confirm the real bank (D8)." : "Not a pod export: scripts/quiz-confirm.ts refuses it for huginn-nav/quiz/ (D8)."}`,
    `- Exported: ${exp.exportedAt}`,
    `- ${exp.confirmRows.length} verdict row(s) on ${exp.questions.length} question(s)`,
    "",
  ];
  let file = "";
  for (const q of exp.questions) {
    if (q.file !== file) {
      file = q.file;
      lines.push(`## ${file}`, "");
    }
    const state = !q.inBank
      ? "not in the bank any more"
      : q.audience !== QUIZ_CONFIRMING_GROUP
        ? `audience ${q.audience}: who confirms ${q.audience} questions is not ruled (D3)`
        : q.fagDecides
          ? `«fag must decide»: ${q.picks.map((p) => `${p.letter} ${p.authors}`).join(", ") || "no pick"}`
          : `${q.meetsD8 ? "MEETS D8" : "does not meet D8"} (stemmer ${q.stemmer}, objections ${q.objections}${q.storedObjections ? `, ${q.storedObjections} stored earlier (${q.storedObjectionVerdict})` : ""}${q.bankObjection ? ", objection: in the bank" : ""})`;
    lines.push(`### ${q.id} — hash ${q.currentHash ?? "-"} — ${state}`);
    for (const r of q.rows) {
      const what = r.option !== null ? `pick ${optionLetter(r.option)}` : r.verdict;
      const groups = r.groups.length ? r.groups.join(",") : "no group";
      lines.push(`- row ${r.id} r${r.revision}: ${what} by ${oneLine(r.author)} (${groups}) on ${r.current ? "the current hash" : `an older version (${r.hash})`}`);
      if (r.comment.trim()) lines.push(`  > ${oneLine(r.comment)}`);
    }
    lines.push("");
  }
  lines.push("```json", JSON.stringify(exp, null, 2), "```", "");
  return lines.join("\n");
}

/** The export read back: from the document, or from the route's JSON reply
 *  (`{block}`) saved as is. Throws with the reason when it is not one. */
export function parseQuizExport(text: string): QuizExport {
  let doc = text;
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{")) {
    const outer = JSON.parse(trimmed) as { block?: unknown };
    if (typeof outer.block !== "string") throw new Error("a JSON file without a `block` string is not a quiz export");
    doc = outer.block;
  }
  if (!doc.includes(MARKER)) throw new Error(`not a quiz export (no "${MARKER}" line)`);
  const m = /^```json\n([\s\S]*?)\n```$/m.exec(doc);
  if (!m) throw new Error("the export has no json block");
  const exp = JSON.parse(m[1]!) as QuizExport;
  if (exp.format !== QUIZ_EXPORT_FORMAT || exp.version !== QUIZ_EXPORT_VERSION) throw new Error("the export's format or version is not this script's");
  if (typeof exp.wiki !== "string" || !exp.instance || typeof exp.instance.profile !== "string" || !Array.isArray(exp.questions)) {
    throw new Error("the export's json block is malformed");
  }
  if (Number.isNaN(Date.parse(exp.exportedAt))) throw new Error("the export has no valid exportedAt");
  for (const q of exp.questions) {
    if (typeof q.file !== "string" || typeof q.id !== "string" || !Array.isArray(q.rows)) throw new Error("the export's json block is malformed");
  }
  return exp;
}
