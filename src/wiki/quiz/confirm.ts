/**
 * D8 and D9 applied to a bank from one export (plan muninn-fag-quiz, P2): what
 * `scripts/quiz-confirm.ts` writes into the bank files. Pure: bank texts and
 * an export in, new texts and a report out. Every rule reads the TARGET
 * bank's own hash for a question, never the export's: an export taken before
 * an edit counts nothing on the edited question.
 *
 * Per `audience: fag` question in the export, `fag` members' rows on the
 * current hash only. A question of any other audience gets a note and no
 * write: who confirms it is not ruled (D3).
 *  - **objection:** a `feil` or `bred` in the export, or a `fag` objection on
 *    the hash stored from an earlier export, removes `confirmed:` and writes
 *    `objection: {hash, date, verdict}` (`feil` when any of them is `feil`).
 *    Stored objections count only when the hash the export counted them on
 *    (`storedObjectionHash`) is the bank's; on another hash they get a note
 *    and count for nothing, and an export without that hash writes nothing
 *    for the question.
 *  - **confirmed:** at least one `stemmer`, no objection in the export or
 *    stored, and no `objection:` in the bank on that hash: `confirmed: {hash, group: fag, date, verdicts: <stemmer count>}`. A
 *    question already confirmed on its hash is left as it is (a re-run of the
 *    same export changes nothing). `usikker` counts for neither.
 *  - **picks (D9):** on a «fag must decide» question, one entry per option
 *    picked in this export, `{hash, option, date, authors, export}`, merged
 *    into `picks:`. `export` is the export's time, so a re-run of one export
 *    adds nothing and a second export the same day adds its own entry; an
 *    entry from before `export` existed never matches. Counts are never added
 *    up across entries. Two distinct authors on one option and none on
 *    another is a key ready to write; any second option is a conflict for
 *    Rune. The script writes no key: the session does, which gives the
 *    question a new hash that needs a fresh `stemmer`.
 *
 * The fields are written as one-line flow mappings, appended before the
 * block's closing fence (or where the field was). Every line keeps its own
 * line ending; a written line takes the ending of the line above it (or of
 * the field line it replaces), so a file with mixed endings keeps them. Every edited file is parsed
 * again and each touched question must keep its id and hash and read back
 * what was written, and the file must have no more unreadable blocks than
 * before. A question that fails is refused alone (`refused`), its block left
 * byte for byte; the file's other edits are kept.
 */
import { parseBank, parseBankFile, type QuizQuestion } from "./bank.ts";
import { QUIZ_CONFIRMING_GROUP } from "./evaluate.ts";
import { optionLetter, quizExportDate, type QuizExport } from "./export.ts";

export interface QuizConfirmChange {
  file: string;
  id: string;
  kind: "confirmed" | "objection" | "picks";
  detail: string;
}

export interface QuizConfirmResult {
  files: { file: string; text: string; changed: boolean }[];
  changes: QuizConfirmChange[];
  /** Lines a person reads: skips, conflicts, keys ready, counts. */
  notes: string[];
  /** Questions whose edit failed a check: nothing written for them. */
  refused: string[];
  counts: { rows: number; currentRows: number; confirmed: number; objections: number; picks: number };
}

/** A top-level field line inside a quiz block's YAML. The lines this file
 *  edits keep their own ending (`\n`, `\r\n` or none on the last line). */
const TOP_KEY = /^([A-Za-z_][\w-]*)[ \t]*:/;

/** The lines of field `key` inside the block (exclusive bounds), or null. */
function fieldRange(lines: string[], open: number, close: number, key: string): [number, number] | null {
  for (let i = open + 1; i < close; i++) {
    const m = TOP_KEY.exec(lines[i]!);
    if (!m || m[1] !== key) continue;
    let j = i + 1;
    // Continuation: an indented line, a block sequence item at column 0, or a blank line.
    while (j < close && (lines[j]!.trim() === "" || /^[ \t]/.test(lines[j]!) || /^-([ \t\r\n]|$)/.test(lines[j]!))) j++;
    // Blank lines before the next field stay with it.
    while (j > i + 1 && lines[j - 1]!.trim() === "") j--;
    return [i, j];
  }
  return null;
}

const ending = (line: string) => (line.endsWith("\r\n") ? "\r\n" : line.endsWith("\n") ? "\n" : "");

/** Set (or with `value` null, remove) one top-level field of a block.
 *  Returns the change in line count. A replaced field's line keeps the
 *  ending of its first line; an added one takes the ending of the line above. */
function setField(lines: string[], open: number, close: number, key: string, value: string | null): number {
  const at = fieldRange(lines, open, close, key);
  const eol = ending(lines[at ? at[0] : close - 1]!);
  const next = value === null ? [] : [`${key}: ${value}${eol}`];
  if (at) {
    lines.splice(at[0], at[1] - at[0], ...next);
    return next.length - (at[1] - at[0]);
  }
  if (value === null) return 0;
  lines.splice(close, 0, ...next);
  return next.length;
}

/** A flow-mapping scalar this writer emits unquoted. */
const SAFE = /^[A-Za-z0-9][\w.-]*$/;

function flow(fields: Record<string, string | number>): string {
  const parts = Object.entries(fields).map(([k, v]) => {
    const s = String(v);
    if (!SAFE.test(s)) throw new Error(`refusing to write "${s}" for ${k}: not a plain scalar`);
    return `${k}: ${s}`;
  });
  return `{${parts.join(", ")}}`;
}

interface PickEntry {
  hash: string;
  option: string;
  date: string;
  authors: string;
  /** The export's time, compact (`20261213T110000.000Z`); absent on an older entry. */
  export?: string;
}

/** The bank's `picks:` as entries this writer can re-emit, or null when one is not. */
function readPicks(raw: unknown[]): PickEntry[] | null {
  const out: PickEntry[] = [];
  for (const p of raw) {
    if (!p || typeof p !== "object" || Array.isArray(p)) return null;
    const r = p as Record<string, unknown>;
    const keys = Object.keys(r);
    if (keys.some((k) => !["hash", "option", "date", "authors", "export"].includes(k))) return null;
    const vals = [r.hash, r.option, r.date, r.authors, ...("export" in r ? [r.export] : [])];
    if (vals.some((v) => typeof v !== "string" || !SAFE.test(v))) return null;
    out.push({
      hash: (r.hash as string).toLowerCase(),
      option: r.option as string,
      date: r.date as string,
      authors: r.authors as string,
      ...("export" in r ? { export: r.export as string } : {}),
    });
  }
  return out;
}

function picksValue(entries: readonly PickEntry[]): string {
  return `[${entries.map((e) => flow({ hash: e.hash, option: e.option, date: e.date, authors: e.authors, ...(e.export ? { export: e.export } : {}) })).join(", ")}]`;
}

/** Apply one export to a bank's files. A question whose edit fails a check
 *  is refused alone, never half written. */
export function applyQuizExport(files: readonly { file: string; text: string }[], exp: QuizExport): QuizConfirmResult {
  const date = quizExportDate(exp.exportedAt);
  const exportId = new Date(exp.exportedAt).toISOString().replace(/[-:]/g, "");
  const notes: string[] = [];
  const refused: string[] = [];
  const changes: QuizConfirmChange[] = [];
  const counts = { rows: 0, currentRows: 0, confirmed: 0, objections: 0, picks: 0 };
  const bank = parseBank(files);
  for (const p of bank.problems) notes.push(`bank problem left alone: ${p.file}:${p.line}${p.id ? ` [${p.id}]` : ""} ${p.message}`);
  const byKey = new Map(bank.questions.map((q) => [`${q.file}#${q.id}`, q]));

  // Planned field writes per question, applied per file afterwards.
  const plans = new Map<QuizQuestion, Map<string, string | null>>();
  /** How many `picks:` entries a question must read back. */
  const pickTotals = new Map<QuizQuestion, number>();
  const plan = (q: QuizQuestion, key: string, value: string | null) => {
    const m = plans.get(q) ?? new Map<string, string | null>();
    m.set(key, value);
    plans.set(q, m);
  };

  for (const eq of exp.questions) {
    counts.rows += eq.rows.length;
    const q = byKey.get(`${eq.file}#${eq.id}`);
    if (!q) {
      notes.push(`${eq.file} [${eq.id}]: not in this bank, ${eq.rows.length} row(s) skipped`);
      continue;
    }
    try {
      const current = eq.rows.filter((r) => typeof r.hash === "string" && r.hash.toLowerCase() === q.hash);
      counts.currentRows += current.length;
      const older = eq.rows.length - current.length;
      if (older > 0) notes.push(`${q.file} [${q.id}]: ${older} row(s) on an older version, not counted`);
      const fag = current.filter((r) => Array.isArray(r.groups) && r.groups.includes(QUIZ_CONFIRMING_GROUP));
      const outside = current.length - fag.length;
      if (outside > 0) notes.push(`${q.file} [${q.id}]: ${outside} row(s) from outside the ${QUIZ_CONFIRMING_GROUP} group, not counted`);
      if (q.audience !== QUIZ_CONFIRMING_GROUP) {
        notes.push(`${q.file} [${q.id}]: who confirms ${q.audience} questions is not ruled (D3); nothing written`);
        continue;
      }

      if (q.fagDecides) {
        const byOption = new Map<number, number>();
        for (const r of fag) if (Number.isInteger(r.option) && r.option! >= 0 && r.option! < q.options.length) byOption.set(r.option!, (byOption.get(r.option!) ?? 0) + 1);
        if (byOption.size === 0) continue;
        const existing = readPicks(q.picks);
        if (existing === null) {
          notes.push(`${q.file} [${q.id}]: picks: holds an entry this script cannot rewrite; picks left alone`);
          continue;
        }
        const added: PickEntry[] = [...byOption.entries()]
          .sort(([a], [b]) => a - b)
          .map(([o, n]) => ({ hash: q.hash, option: optionLetter(o), date, authors: String(n), export: exportId }));
        const same = (a: PickEntry, b: PickEntry) => a.hash === b.hash && a.option === b.option && a.authors === b.authors && a.export === b.export;
        const merged = [...existing, ...added.filter((a) => !existing.some((e) => same(e, a)))];
        if (merged.length !== existing.length) {
          plan(q, "picks", picksValue(merged));
          pickTotals.set(q, merged.length);
          changes.push({ file: q.file, id: q.id, kind: "picks", detail: added.map((a) => `${a.option}×${a.authors}`).join(", ") });
        }
        if (byOption.size > 1) {
          notes.push(`${q.file} [${q.id}]: the picks differ (${added.map((a) => `${a.option}×${a.authors}`).join(", ")}): for Rune, no key`);
        } else {
          const [o, n] = [...byOption.entries()][0]!;
          notes.push(
            n >= 2
              ? `${q.file} [${q.id}]: KEY READY — ${n} authors picked ${optionLetter(o)} and none another: write \`right: true\` on it and remove \`fag_decides\`; the new hash needs a fresh stemmer`
              : `${q.file} [${q.id}]: one author picked ${optionLetter(o)}: a key needs two who agree in one export`,
          );
        }
        continue;
      }

      const stemmer = fag.filter((r) => r.verdict === "stemmer").length;
      const objections = fag.filter((r) => r.verdict === "feil" || r.verdict === "bred");
      let stored = eq.storedObjections ?? 0;
      if (stored > 0) {
        // Counted on the exporting instance's hash: they apply only when it is this bank's.
        const on = typeof eq.storedObjectionHash === "string" ? eq.storedObjectionHash.toLowerCase() : null;
        if (on === null) {
          notes.push(`${q.file} [${q.id}]: ${stored} stored fag objection(s), but the export does not say the hash they were counted on; take a new export; nothing written`);
          continue;
        }
        if (on !== q.hash) {
          notes.push(`${q.file} [${q.id}]: ${stored} stored fag objection(s) counted on ${on}, not this bank's ${q.hash}; not applied`);
          stored = 0;
        }
      }
      if (objections.length > 0 || stored > 0) {
        const storedVerdict = stored > 0 ? eq.storedObjectionVerdict : null;
        if (stored > 0 && storedVerdict !== "feil" && storedVerdict !== "bred") {
          notes.push(`${q.file} [${q.id}]: ${stored} stored fag objection(s), but the export does not say their verdict; take a new export; nothing written`);
          continue;
        }
        // Never weakens: a `feil` already in the bank on this hash stays `feil`.
        const bankFeil = q.objection?.hash === q.hash && q.objection.verdict === "feil";
        const verdict = objections.some((r) => r.verdict === "feil") || storedVerdict === "feil" || bankFeil ? "feil" : "bred";
        const value = flow({ hash: q.hash, date, verdict });
        const already = q.objection?.hash === q.hash && !q.confirmed;
        if (!already || q.objection?.verdict !== verdict) {
          plan(q, "confirmed", null);
          plan(q, "objection", value);
          changes.push({ file: q.file, id: q.id, kind: "objection", detail: `${verdict} (${objections.length} row(s)${stored > 0 ? `, ${stored} stored from an earlier export` : ""})${q.confirmed ? ", confirmed: removed" : ""}` });
        }
        continue;
      }
      if (stemmer === 0) continue;
      if (q.objection?.hash === q.hash) {
        notes.push(`${q.file} [${q.id}]: ${stemmer} stemmer, but the bank holds an objection: on this hash; not confirmed`);
        continue;
      }
      if (q.confirmed?.hash === q.hash) {
        notes.push(`${q.file} [${q.id}]: already confirmed on this hash; left as it is`);
        continue;
      }
      plan(q, "confirmed", flow({ hash: q.hash, group: QUIZ_CONFIRMING_GROUP, date, verdicts: stemmer }));
      changes.push({ file: q.file, id: q.id, kind: "confirmed", detail: `${stemmer} stemmer${q.confirmed ? ` (replaces a stale confirmed: ${q.confirmed.hash})` : ""}` });
    } catch (e) {
      plans.delete(q);
      refused.push(`${q.file} [${q.id}]: ${(e as Error).message}; nothing written for it`);
    }
  }

  /** Why this question's edit in `text` fails its read-back, or null. */
  const readBackFailure = (file: string, text: string, q: QuizQuestion): string | null => {
    // By its opening line, not its id: a later block with the same id must not answer for it.
    const r = parseBankFile(file, text).questions.find((x) => x.line === q.line);
    if (!r || r.id !== q.id || r.hash !== q.hash) return "the edit changed the question";
    const want = plans.get(q)!;
    if (want.has("confirmed") && (want.get("confirmed") === null ? r.confirmed !== undefined : r.confirmed?.hash !== q.hash)) return "confirmed: does not read back";
    if (want.has("objection") && r.objection?.hash !== q.hash) return "objection: does not read back";
    if (want.has("picks") && readPicks(r.picks)?.length !== pickTotals.get(q)) return "picks: does not read back";
    return null;
  };

  const out: QuizConfirmResult["files"] = [];
  for (const f of files) {
    const touched = bank.questions.filter((q) => q.file === f.file && plans.has(q)).sort((a, b) => b.line - a.line);
    if (touched.length === 0) {
      out.push({ file: f.file, text: f.text, changed: false });
      continue;
    }
    const bom = f.text.startsWith("﻿") ? "﻿" : "";
    // Each line with its own ending, so joining with "" gives the text back.
    let lines: string[] = f.text.slice(bom.length).match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const problemsBefore = parseBank([f]).problems.length;
    // Bottom-up, so an earlier block's line numbers stay valid. Each block is
    // edited on a copy and kept only when it reads back and breaks no block.
    for (const q of touched) {
      const next = [...lines];
      let close = q.closeLine - 1;
      for (const [key, value] of plans.get(q)!) close += setField(next, q.line - 1, close, key, value);
      const text = bom + next.join("");
      const failure =
        readBackFailure(f.file, text, q) ??
        (parseBank([{ file: f.file, text }]).problems.length > problemsBefore ? "the edit made a block unreadable" : null);
      if (failure) {
        plans.delete(q);
        refused.push(`${f.file} [${q.id}]: ${failure}; nothing written for it`);
      } else lines = next;
    }
    const text = bom + lines.join("");
    out.push({ file: f.file, text, changed: text !== f.text });
  }
  // Only the questions whose edit was kept count.
  const kept = new Set([...plans.keys()].map((q) => `${q.file}#${q.id}`));
  const written = changes.filter((c) => kept.has(`${c.file}#${c.id}`));
  for (const c of written) counts[c.kind === "confirmed" ? "confirmed" : c.kind === "objection" ? "objections" : "picks"]++;
  return { files: out, changes: written, notes, refused, counts };
}
