/**
 * The Stale check's date rule, dependency-free so the reader's bundle can
 * mark the same dates in a passage that made it one to check
 * (`wiki-stale-tab.ts`). `stale.ts`'s claim rule reads it; it moved here
 * whole from there (plan muninn-wiki-drift-check, slice R).
 */

/**
 * A `D.M` date (F2; the class-check rule, stated in `src/wiki/CLAUDE.md`). D and
 * M are a whole number token's two parts (no digit or `.` before, no digit
 * after: `1.2.3` and `D.2.1` hold none), 1–31 and 1–12. `D.M.YYYY` is a date whatever precedes it. Otherwise
 * it is no date when followed by `.digit`, `%`, `+`, `×`, a letter, a unit word
 * after a space or a range to one (`9.5–10.6 min`), or, when D or M has one
 * digit, `-letter` (`4.4-versjon`; `08.09-sakene` is a date); when glued to a
 * letter or a letter-hyphen before it (`v1.2`, `GPT‑5.6`); when one space after
 * a whole version word (`section 4.2`, `art. 13.1`); or, both single digits,
 * one space after a capitalised word (`Opus 4.6`, `CDM 4.4`, `S4 2.1`).
 * Accepted: `bun 1.3`, `Node 22.12`, `sedVer 4.4` read as dates; `Mandag 4.6`
 * as a version. A missed date is a missed stale passage, a false one costs
 * one on-demand check.
 */
const DM_RE = /(?<![\p{N}.])(0?[1-9]|[12]\d|3[01])\.(0?[1-9]|1[0-2])(\.\d{4})?(?![\p{N}]|\.\p{N})/gu;
/** The units a space may separate from the number: kept from fix round 2. */
const DM_UNITS = "%|×|x|ms|s|sek|sec|min|minutter|minutes|h|t|timer|hours|kB|KB|MB|GB|TB|k|oz|px|pt|em|rem";
const DM_AFTER = new RegExp(`^(?:\\s*[–—-]\\s*\\d+(?:[.,]\\d+)?)?(?:[\\p{L}%+×]|\\s+(?:${DM_UNITS})(?![\\p{L}\\p{N}]))`, "u");
/** `-letter` after the match, past the same optional range: excludes only a single-digit day or month. */
const DM_AFTER_HYPHEN_WORD = /^(?:\s*[–—-]\s*\d+(?:[.,]\d+)?)?[-‐‑]\p{L}/u;
/** Glued on the left: a letter, or a letter and a hyphen (`GPT‑5.6`). */
const DM_GLUED = /(?:\p{L}|\p{L}[-‐‑])$/u;
/** A version word one space before, as a whole word only (`over 3.10` is a date). */
const DM_VERSION_WORD = /(?<![\p{L}\p{N}])(?:version|versjon|ver|v|section|seksjon|kapittel|kap\.|art\.|artikkel) $/iu;
/** A word one space before that starts with a capital or is caps and
 *  digits: `Opus`, `CDM`, `S4`, `5G`. */
const DM_CAPITAL_WORD = /(?<![\p{L}\p{N}])(?:\p{Lu}[\p{L}\p{N}]*|[\p{Lu}\p{N}]*\p{Lu}[\p{Lu}\p{N}]*) $/u;

export function hasDateDM(text: string): boolean {
  return dateDMSpan(text) !== null;
}

/** Every `D.M` date in `text` per {@link hasDateDM}, as `[start, end]`, in order. */
export function* dateDMSpans(text: string): Generator<[number, number]> {
  for (const m of text.matchAll(DM_RE)) {
    const span: [number, number] = [m.index!, m.index! + m[0].length];
    if (m[3]) {
      yield span; // a year, whatever precedes it
      continue;
    }
    const after = text.slice(m.index! + m[0].length);
    if (DM_AFTER.test(after)) continue;
    if ((m[1]!.length === 1 || m[2]!.length === 1) && DM_AFTER_HYPHEN_WORD.test(after)) continue;
    const before = text.slice(0, m.index);
    if (DM_GLUED.test(before) || DM_VERSION_WORD.test(before)) continue;
    if (m[1]!.length === 1 && m[2]!.length === 1 && DM_CAPITAL_WORD.test(before)) continue;
    yield span;
  }
}

/** The first `D.M` date in `text` per {@link hasDateDM}, as `[start, end]`. */
export function dateDMSpan(text: string): [number, number] | null {
  for (const span of dateDMSpans(text)) return span;
  return null;
}

/** An ISO calendar day (`2026-10-23`), the claim rule's other date form. */
const ISO_DAY_RE = /(?<![\p{N}])20\d\d-[01]\d-[0-3]\d(?![\p{N}])/gu;

/** The first ISO day in `text`, as `[start, end]`. */
export function isoDaySpan(text: string): [number, number] | null {
  for (const m of text.matchAll(ISO_DAY_RE)) return [m.index!, m.index! + m[0].length];
  return null;
}

/** Every date the Stale check's claim rule reads in `text` (`D.M`,
 *  `D.M.YYYY`, an ISO day), as sorted, non-overlapping `[start, end]` spans:
 *  what the STALE tab marks in a passage. */
export function dateSpans(text: string): [number, number][] {
  const iso = [...text.matchAll(ISO_DAY_RE)].map((m): [number, number] => [m.index!, m.index! + m[0].length]);
  const all = [...dateDMSpans(text), ...iso].sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out: [number, number][] = [];
  for (const s of all) if (!out.length || s[0] >= out[out.length - 1]![1]) out.push(s);
  return out;
}
