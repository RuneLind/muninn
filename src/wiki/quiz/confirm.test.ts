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
function exportFor(text: string, specs: RowSpec[], stored: Record<string, Stored> = {}, at = AT): QuizExport {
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
  return parseQuizExport(formatQuizExport(buildQuizExport({ wiki: "w", exportedAt: at, instance: POD, rows, bank, storedObjections })));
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

  test("the export names the hash its stored objections were counted on", () => {
    const text = bankText([quizBlock({ id: "q" })]);
    const exp = exportFor(text, [{ id: "q" }], { q: { count: 1, verdict: "bred" } });
    expect(exp.questions[0]!.storedObjectionHash).toBe(question(text, "q").hash);
    expect(exportFor(text, [{ id: "q" }]).questions[0]!.storedObjectionHash).toBeNull();
  });

  test("a stored objection counted on another hash than the bank's: a note, it neither writes objection: nor blocks a stemmer on the bank's hash", () => {
    const pod = bankText([quizBlock({ id: "q" })]);
    // The laptop bank's question was edited after the pod's copy.
    const laptop = bankText([quizBlock({ id: "q", question: "Which fee does a ferry pay for a five-hour stay?" })]);
    const [podHash, laptopHash] = [question(pod, "q").hash, question(laptop, "q").hash];
    expect(podHash).not.toBe(laptopHash);
    const stale = apply(laptop, exportFor(pod, [{ id: "q", verdict: "usikker" }], { q: { count: 1, verdict: "feil" } }));
    expect(stale.files[0]!.changed).toBe(false);
    expect(stale.counts.objections).toBe(0);
    expect(stale.notes.join("\n")).toContain(`1 stored fag objection(s) counted on ${podHash}, not this bank's ${laptopHash}; not applied`);
    // The hash comparison ignores case.
    const upper = exportFor(laptop, [{ id: "q" }], { q: { count: 1, verdict: "feil" } });
    upper.questions[0]!.storedObjectionHash = laptopHash.toUpperCase();
    expect(question(apply(laptop, upper).files[0]!.text, "q").objection?.verdict).toBe("feil");
    const withStemmer = apply(laptop, exportFor(pod, [{ id: "q", hash: laptopHash }], { q: { count: 1, verdict: "feil" } }));
    const after = question(withStemmer.files[0]!.text, "q");
    expect(after.objection).toBeUndefined();
    expect(after.confirmed).toEqual({ hash: laptopHash, group: "fag", date: "2026-12-13", verdicts: 1 });
  });

  test("an export that carries stored objections but not their hash (taken before the field): a note, nothing written", () => {
    const text = bankText([quizBlock({ id: "q" })]);
    const exp = exportFor(text, [{ id: "q" }], { q: { count: 1, verdict: "feil" } });
    delete (exp.questions[0] as { storedObjectionHash?: unknown }).storedObjectionHash;
    const res = apply(text, exp);
    expect(res.files[0]!.changed).toBe(false);
    expect(res.notes.join("\n")).toContain("1 stored fag objection(s), but the export does not say the hash they were counted on; take a new export; nothing written");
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
    expect(after.picks).toEqual([{ hash, option: "B", date: "2026-12-13", authors: "2", export: "20261213T110000.000Z" }]);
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

  test("D17: a fag «usikker» with no pick counts for nothing: no picks entry of its own, no key from it", () => {
    const text = bankText([quizBlock({ id: "d", fagDecides: true })]);
    const unsure: RowSpec = { id: "d", verdict: "usikker" };
    // One pick beside two no-pick rows: one author, never three, and no KEY READY.
    const res = apply(text, exportFor(text, [{ id: "d", option: 1 }, unsure, unsure]));
    expect(question(res.files[0]!.text, "d").picks.map((p) => [(p as { option: string }).option, (p as { authors: string }).authors])).toEqual([["B", "1"]]);
    expect(res.notes.join("\n")).toContain("one author picked B");
    // Only no-pick rows: nothing written.
    const only = apply(text, exportFor(text, [unsure, unsure]));
    expect([only.files[0]!.changed, only.counts.picks]).toEqual([false, 0]);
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

  // Mixed line endings: each line keeps its own, an inserted line takes the
  // ending of the line above it, and untouched and refused blocks stay byte for byte.
  const crlf = (s: string) => s.replace(/\n/g, "\r\n");
  const badBlock = (id: string) => quizBlock({ id, extra: '"confirmed": {hash: 0000000000000000, group: fag, date: 2026-12-01, verdicts: 1}' });
  const confirmedLine = (text: string, id: string, eol: string) =>
    `confirmed: {hash: ${question(text, id).hash}, group: fag, date: 2026-12-13, verdicts: 1}${eol}`;
  const mixedCases: [string, (blocks: string[]) => string, [string, string]][] = [
    // An LF file whose block b alone is CRLF.
    ["an LF file with one CRLF block", (b) => bankText([b[0]!, crlf(b[1]!), b[2]!, b[3]!]), ["\n", "\r\n"]],
    // A CRLF file whose block b alone is LF.
    ["a CRLF file with one LF block", (b) => crlf(bankText(b)).replace(crlf(b[1]!), b[1]!), ["\r\n", "\n"]],
  ];
  for (const [name, build, [eolA, eolB]] of mixedCases) {
    test(`${name}: every line keeps its ending; the untouched and the refused block stay byte for byte`, () => {
      const blocks = [quizBlock({ id: "a" }), quizBlock({ id: "b", codeNote: "crlf" }), quizBlock({ id: "c", codeNote: "kept" }), badBlock("d")];
      const text = build(blocks);
      const res = apply(text, exportFor(text, [{ id: "a" }, { id: "b" }, { id: "d" }]));
      const out = res.files[0]!.text;
      expect(res.refused).toEqual([`${FILE} [d]: the edit changed the question; nothing written for it`]);
      expect(question(out, "a").confirmed?.verdicts).toBe(1);
      expect(question(out, "b").confirmed?.verdicts).toBe(1);
      // Remove exactly the two inserted lines, each with the ending of its block: the rest is the input.
      const addedB = confirmedLine(text, "b", eolB);
      const addedA = confirmedLine(text, "a", eolA);
      expect(out.includes(addedB) && out.includes(addedA)).toBe(true);
      expect(out.replace(addedB, "").replace(addedA, "")).toBe(text);
    });
  }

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

  test("D9: two exports taken the same day each keep their picks: entry; a re-run of either adds nothing", () => {
    const text = bankText([quizBlock({ id: "d", fagDecides: true })]);
    const first = apply(text, exportFor(text, [{ id: "d", option: 1 }]));
    const later = Date.parse("2026-12-13T15:00:00Z");
    const second = apply(first.files[0]!.text, exportFor(first.files[0]!.text, [{ id: "d", option: 1 }], {}, later));
    const picks = question(second.files[0]!.text, "d").picks as Record<string, string>[];
    expect(picks.map((p) => [p.option, p.date, p.authors])).toEqual([["B", "2026-12-13", "1"], ["B", "2026-12-13", "1"]]);
    expect(new Set(picks.map((p) => p.export)).size).toBe(2);
    expect(second.counts.picks).toBe(1);
    expect(apply(second.files[0]!.text, exportFor(second.files[0]!.text, [{ id: "d", option: 1 }], {}, later)).files[0]!.changed).toBe(false);
  });

  test("D9: a picks: entry written before entries named their export is kept and re-emitted as it was", () => {
    const text0 = bankText([quizBlock({ id: "d", fagDecides: true })]);
    const hash = question(text0, "d").hash;
    const legacy = `{hash: ${hash}, option: B, date: 2026-12-01, authors: 2}`;
    const text = bankText([quizBlock({ id: "d", fagDecides: true, extra: `picks: [${legacy}]` })]);
    const res = apply(text, exportFor(text, [{ id: "d", option: 0 }]));
    expect(res.files[0]!.text).toContain(`picks: [${legacy}, {hash: ${hash}, option: A, date: 2026-12-13, authors: 1, export: `);
    expect(question(res.files[0]!.text, "d").picks.length).toBe(2);
  });

  test("a block-style picks: whose items start with a bare `-` line is replaced whole", () => {
    const hash = question(bankText([quizBlock({ id: "d", fagDecides: true })]), "d").hash;
    const text = bankText([quizBlock({ id: "d", fagDecides: true, extra: `picks:\n-\n  hash: ${hash}\n  option: B\n  date: 2026-12-01\n  authors: 2` })]);
    const res = apply(text, exportFor(text, [{ id: "d", option: 0 }]));
    expect(res.refused).toEqual([]);
    expect(res.files[0]!.text).toContain(`picks: [{hash: ${hash}, option: B, date: 2026-12-01, authors: 2}, {hash: ${hash}, option: A, `);
    expect(res.files[0]!.text).not.toContain("\n-\n");
  });

  test("a bred never weakens a stored feil objection: on the same hash", () => {
    const hash = question(bankText([quizBlock({ id: "q" })]), "q").hash;
    const text = bankText([quizBlock({ id: "q", objectionHash: hash })]);
    expect(question(text, "q").objection?.verdict).toBe("feil");
    for (const exp of [exportFor(text, [{ id: "q", verdict: "bred" }]), exportFor(text, [{ id: "q" }], { q: { count: 1, verdict: "bred" } })]) {
      const res = apply(text, exp);
      expect(question(res.files[0]!.text, "q").objection?.verdict).toBe("feil");
      expect(res.files[0]!.changed).toBe(false);
    }
  });

  test("one block the writer cannot edit is refused alone: the other blocks and files are written, that block is untouched", () => {
    const other = "other.md";
    // A quoted key the writer does not see: a second `confirmed:` would make the block unreadable.
    const bad = quizBlock({ id: "b", extra: '"confirmed": {hash: 0000000000000000, group: fag, date: 2026-12-01, verdicts: 1}' });
    const text = bankText([quizBlock({ id: "a" }), bad, quizBlock({ id: "c" })]);
    const otherText = bankText([quizBlock({ id: "o" })]);
    const exp = exportFor(text, [{ id: "a" }, { id: "b" }, { id: "c" }]);
    const fromOther = exportFor(otherText, [{ id: "o" }]);
    exp.questions.push(...fromOther.questions.map((q) => ({ ...q, file: other })));
    const res = applyQuizExport([{ file: FILE, text }, { file: other, text: otherText }], exp);
    const out = res.files[0]!.text;
    expect(question(out, "a").confirmed?.verdicts).toBe(1);
    expect(question(out, "c").confirmed?.verdicts).toBe(1);
    expect(out).toContain(bad);
    expect(question(res.files[1]!.text, "o").confirmed?.verdicts).toBe(1);
    expect(res.refused).toEqual([`${FILE} [b]: the edit changed the question; nothing written for it`]);
    expect(res.counts.confirmed).toBe(3);
    expect(res.changes.map((c) => c.id)).toEqual(["a", "b", "c", "o"].filter((id) => id !== "b"));
  });

  test("a broken edit is not read back through a later block with the same id", () => {
    // The first `q` is the one the bank keeps; its edit adds a second `confirmed:`.
    // The twin already reads back as the edit wants: confirmed on the same hash.
    const bad = quizBlock({ id: "q", extra: '"confirmed": {hash: 0000000000000000, group: fag, date: 2026-12-01, verdicts: 1}' });
    const hash = question(bankText([quizBlock({ id: "q" })]), "q").hash;
    const twin = quizBlock({ id: "q", extra: `confirmed: {hash: ${hash}, group: fag, date: 2026-12-13, verdicts: 1}` });
    const text = bankText([bad, twin]);
    expect(question(text, "q").hash).toBe(hash);
    const res = apply(text, exportFor(text, [{ id: "q" }]));
    expect(parseBankFile(FILE, res.files[0]!.text).problems.length).toBe(parseBankFile(FILE, text).problems.length);
    expect(res.files[0]!.text).toBe(text);
    expect(res.refused).toEqual([`${FILE} [q]: the edit changed the question; nothing written for it`]);
    expect(res.counts.confirmed).toBe(0);
  });
});
