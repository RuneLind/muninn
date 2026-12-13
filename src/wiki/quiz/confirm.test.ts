/**
 * D8 and D9 applied to a bank from one export (`applyQuizExport`), one test per
 * rule. The pod-only refusal is in `scripts/quiz-confirm.test.ts`, where the
 * bank path is.
 */
import { describe, expect, test } from "bun:test";
import { quizBankFile, quizBlock } from "../../test/quiz-fixture.ts";
import { parseBank, parseBankFile } from "./bank.ts";
import { applyQuizExport } from "./confirm.ts";
import { buildQuizExport, formatQuizExport, parseQuizExport, type QuizExport, type QuizExportSourceRow } from "./export.ts";

const FILE = "harbour.md";
const POD = { profile: "nais", naisAppName: "quiz-app", naisClusterName: "test-gcp" };
/** 13.12.2026 12:00 Oslo. */
const AT = Date.parse("2026-12-13T11:00:00Z");

function bankText(blocks: string[]): string {
  return quizBankFile(blocks);
}

let n = 0;
type RowSpec = { id: string; verdict?: string; option?: number; groups?: string[]; hash?: string; author?: string };

/** An export over `text`'s questions with these rows (each on the current hash unless given). */
type Stored = number | { count: number; verdict: "feil" | "bred" };
function exportFor(text: string, specs: RowSpec[], stored: Record<string, Stored> = {}): QuizExport {
  const bank = parseBank([{ file: FILE, text }]).questions;
  const rows: QuizExportSourceRow[] = specs.map((s) => {
    const q = bank.find((x) => x.id === s.id)!;
    return {
      id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
      revision: 1,
      bankFile: FILE,
      questionId: s.id,
      questionHash: s.hash ?? q.hash,
      verdict: s.verdict ?? (s.option !== undefined ? "usikker" : "stemmer"),
      pickedOption: s.option ?? null,
      comment: "",
      authorName: s.author ?? `Person ${n}`,
      authorGroups: s.groups ?? ["fag"],
      updatedAt: AT,
    };
  });
  const storedObjections = new Map(
    Object.entries(stored).map(([id, v]) => [`${FILE}#${id}@${bank.find((q) => q.id === id)!.hash}`, typeof v === "number" ? { count: v, verdict: "feil" as const } : v]),
  );
  // Through the text form and back, as the script reads it.
  return parseQuizExport(formatQuizExport(buildQuizExport({ wiki: "w", exportedAt: AT, instance: POD, rows, bank, storedObjections })));
}

const apply = (text: string, exp: QuizExport) => applyQuizExport([{ file: FILE, text }], exp);
const question = (text: string, id: string) => parseBankFile(FILE, text).questions.find((q) => q.id === id)!;

describe("applyQuizExport", () => {
  test("a fag stemmer on the current hash confirms, counting the verdicts", () => {
    const text = bankText([quizBlock({ id: "q" })]);
    const res = apply(text, exportFor(text, [{ id: "q" }, { id: "q" }, { id: "q", verdict: "usikker" }]));
    const after = question(res.files[0]!.text, "q");
    expect(after.confirmed).toEqual({ hash: question(text, "q").hash, group: "fag", date: "2026-12-13", verdicts: 2 });
    expect(after.hash).toBe(question(text, "q").hash);
    expect(res.counts.confirmed).toBe(1);
    expect(res.files[0]!.text).toContain(`confirmed: {hash: ${after.hash}, group: fag, date: 2026-12-13, verdicts: 2}\n\`\`\``);
  });

  test("usikker alone, a row on an older hash, a row from outside fag: none of them confirms", () => {
    const text = bankText([quizBlock({ id: "q" })]);
    const res = apply(
      text,
      exportFor(text, [
        { id: "q", verdict: "usikker" },
        { id: "q", hash: "0000000000000000" },
        { id: "q", groups: ["utvikler"] },
        { id: "q", groups: [] },
      ]),
    );
    expect(res.files[0]!.changed).toBe(false);
    expect(res.counts).toMatchObject({ rows: 4, currentRows: 3, confirmed: 0 });
    expect(res.notes.join("\n")).toContain("1 row(s) on an older version, not counted");
    expect(res.notes.join("\n")).toContain("2 row(s) from outside the fag group, not counted");
  });

  test("an objection removes confirmed: and writes objection: (feil wins over bred)", () => {
    const text0 = bankText([quizBlock({ id: "q" })]);
    const hash = question(text0, "q").hash;
    const text = bankText([quizBlock({ id: "q", confirmedHash: hash })]);
    for (const [verdicts, want] of [[["bred"], "bred"], [["bred", "feil"], "feil"]] as const) {
      const res = apply(text, exportFor(text, [{ id: "q" }, ...verdicts.map((verdict) => ({ id: "q", verdict }))]));
      const after = question(res.files[0]!.text, "q");
      expect(after.confirmed).toBeUndefined();
      expect(after.objection).toEqual({ hash, date: "2026-12-13", verdict: want });
      expect(res.files[0]!.text).not.toContain("confirmed:");
    }
  });

  test("an objection: in the bank on that hash blocks confirmation", () => {
    const hash = question(bankText([quizBlock({ id: "q" })]), "q").hash;
    const text = bankText([quizBlock({ id: "q", objectionHash: hash })]);
    const res = apply(text, exportFor(text, [{ id: "q" }]));
    expect(res.files[0]!.changed).toBe(false);
    expect(res.notes.join("\n")).toContain("the bank holds an objection: on this hash");
  });

  test("an objection on an older hash does not block: the question was edited since", () => {
    const text = bankText([quizBlock({ id: "q", objectionHash: "0000000000000000" })]);
    const res = apply(text, exportFor(text, [{ id: "q" }]));
    expect(question(res.files[0]!.text, "q").confirmed?.verdicts).toBe(1);
    // The old objection stays as a record.
    expect(question(res.files[0]!.text, "q").objection?.hash).toBe("0000000000000000");
  });

  test("a fag objection stored from an earlier export blocks confirmation", () => {
    const text = bankText([quizBlock({ id: "q" })]);
    const res = apply(text, exportFor(text, [{ id: "q" }], { q: 1 }));
    expect(question(res.files[0]!.text, "q").confirmed).toBeUndefined();
    expect(question(res.files[0]!.text, "q").objection?.verdict).toBe("feil");
    expect(res.counts.confirmed).toBe(0);
  });

  test("a stored fag objection on a confirmed hash removes confirmed: and writes objection: with the stored verdict; a re-run changes nothing", () => {
    const hash = question(bankText([quizBlock({ id: "q" })]), "q").hash;
    const text = bankText([quizBlock({ id: "q", confirmedHash: hash })]);
    const res = apply(text, exportFor(text, [{ id: "q" }], { q: { count: 1, verdict: "feil" } }));
    const after = question(res.files[0]!.text, "q");
    expect(after.confirmed).toBeUndefined();
    expect(after.objection).toEqual({ hash, date: "2026-12-13", verdict: "feil" });
    expect(res.counts.objections).toBe(1);
    const again = apply(res.files[0]!.text, exportFor(res.files[0]!.text, [{ id: "q" }], { q: { count: 1, verdict: "feil" } }));
    expect(again.files[0]!.changed).toBe(false);
    // A stored bred alone writes bred.
    const bred = apply(text, exportFor(text, [{ id: "q" }], { q: { count: 2, verdict: "bred" } }));
    expect(question(bred.files[0]!.text, "q").objection?.verdict).toBe("bred");
  });

  test("D3: an utvikler question is neither confirmed, objected to nor picked, even by a member of both groups; the export does not mark it", () => {
    const text = bankText([quizBlock({ id: "u", audience: "utvikler" }), quizBlock({ id: "v", audience: "utvikler", fagDecides: true })]);
    const both = ["fag", "utvikler"];
    for (const specs of [[{ id: "u", groups: both }], [{ id: "u", groups: both, verdict: "feil" }], [{ id: "v", groups: both, option: 1 }, { id: "v", groups: both, option: 1 }]]) {
      const exp = exportFor(text, specs);
      expect(exp.questions.every((q) => !q.meetsD8)).toBe(true);
      const res = apply(text, exp);
      expect(res.files[0]!.changed).toBe(false);
      expect(res.counts).toMatchObject({ confirmed: 0, objections: 0, picks: 0 });
      expect(res.notes.join("\n")).toContain("who confirms utvikler questions is not ruled (D3)");
    }
  });

  test("a question already confirmed on its hash is left alone, so a re-run changes nothing; a stale confirmed: is replaced", () => {
    const hash = question(bankText([quizBlock({ id: "q" })]), "q").hash;
    const confirmed = bankText([quizBlock({ id: "q", confirmedHash: hash })]);
    expect(apply(confirmed, exportFor(confirmed, [{ id: "q" }])).files[0]!.changed).toBe(false);
    const stale = bankText([quizBlock({ id: "q", confirmedHash: "0000000000000000" })]);
    const res = apply(stale, exportFor(stale, [{ id: "q" }]));
    expect(question(res.files[0]!.text, "q").confirmed?.hash).toBe(hash);
    expect(res.files[0]!.text.match(/confirmed:/g)!.length).toBe(1);
  });

  test("the hash comparison ignores case: an uppercase confirmed: hash is the current one", () => {
    const hash = question(bankText([quizBlock({ id: "q" })]), "q").hash;
    const text = bankText([quizBlock({ id: "q", confirmedHash: hash.toUpperCase() })]);
    expect(question(text, "q").confirmed?.hash).toBe(hash);
    expect(apply(text, exportFor(text, [{ id: "q" }])).files[0]!.changed).toBe(false);
  });

  test("D9: picks are merged as counts per option, never added up; two agreeing authors make a key ready, nothing written to the options", () => {
    const text = bankText([quizBlock({ id: "d", fagDecides: true })]);
    const hash = question(text, "d").hash;
    const res = apply(text, exportFor(text, [{ id: "d", option: 1 }, { id: "d", option: 1 }]));
    const after = question(res.files[0]!.text, "d");
    expect(after.picks).toEqual([{ hash, option: "B", date: "2026-12-13", authors: "2" }]);
    expect(after.fagDecides).toBe(true);
    expect(after.options.some((o) => o.right)).toBe(false);
    expect(res.notes.join("\n")).toContain("KEY READY — 2 authors picked B");
    // A second export's picks are a second entry; the same export again adds nothing.
    const second = apply(res.files[0]!.text, exportFor(res.files[0]!.text, [{ id: "d", option: 1 }]));
    expect(question(second.files[0]!.text, "d").picks.length).toBe(2);
    expect(second.notes.join("\n")).toContain("one author picked B: a key needs two who agree in one export");
    const again = apply(res.files[0]!.text, exportFor(res.files[0]!.text, [{ id: "d", option: 1 }, { id: "d", option: 1 }]));
    expect(again.files[0]!.changed).toBe(false);
  });

  test("D9: a differing pick goes to Rune, no key", () => {
    const text = bankText([quizBlock({ id: "d", fagDecides: true })]);
    const res = apply(text, exportFor(text, [{ id: "d", option: 1 }, { id: "d", option: 1 }, { id: "d", option: 0 }]));
    expect(question(res.files[0]!.text, "d").picks.map((p) => (p as { option: string }).option)).toEqual(["A", "B"]);
    expect(res.notes.join("\n")).toContain("the picks differ (A×1, B×2): for Rune, no key");
    expect(res.notes.join("\n")).not.toContain("KEY READY");
  });

  test("only the touched block changes; the rest of the file, CRLF line ends and other questions stay byte for byte", () => {
    const lf = bankText([quizBlock({ id: "a" }), quizBlock({ id: "b", codeNote: "kept" })]) + "\nTrailing prose.\n";
    const text = lf.replace(/\n/g, "\r\n");
    const res = apply(text, exportFor(text, [{ id: "a" }]));
    const out = res.files[0]!.text;
    expect(out.includes("\r\n")).toBe(true);
    expect(out.replace(/\r\n/g, "").includes("\n")).toBe(false);
    const added = `confirmed: {hash: ${question(text, "a").hash}, group: fag, date: 2026-12-13, verdicts: 1}\r\n`;
    expect(out.replace(added, "")).toBe(text);
  });

  test("a question the export names but the bank does not hold is skipped", () => {
    const text = bankText([quizBlock({ id: "q" })]);
    const exp = exportFor(text, [{ id: "q" }]);
    const res = apply(bankText([quizBlock({ id: "other" })]), exp);
    expect(res.files[0]!.changed).toBe(false);
    expect(res.notes.join("\n")).toContain("[q]: not in this bank, 1 row(s) skipped");
  });

  test("a picks: entry the writer cannot re-emit leaves picks alone", () => {
    const text = bankText([quizBlock({ id: "d", fagDecides: true, extra: 'picks: [{hash: aa, option: B, date: 2026-12-01, authors: 2, note: "hand written"}]' })]);
    const res = apply(text, exportFor(text, [{ id: "d", option: 1 }, { id: "d", option: 1 }]));
    expect(res.files[0]!.changed).toBe(false);
    expect(res.notes.join("\n")).toContain("picks: holds an entry this script cannot rewrite");
  });
});
