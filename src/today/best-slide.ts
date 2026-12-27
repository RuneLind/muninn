/** Which slide of a saved video says the most, by the text read from it. Pure. */
import type { SlideLine } from "../summaries/slide-text.ts";

/** What a slide shows. `screen` is a recorded screen full of small text. */
export const SLIDE_KINDS = ["numbers", "text", "little", "code", "screen"] as const;
export type SlideKind = (typeof SLIDE_KINDS)[number];

const KIND_POINTS: Record<SlideKind, number> = { numbers: 3, text: 2, little: 0, code: 0, screen: -2 };

const CODE_RE = /(=>|\bconst\b|\bimport\b|\bfunction\b|\breturn\b|[{};]\s*$|\bdef\b|npm |bun |git |\$ |~\/|\.(?:ts|js|py|md|json|sh)\b|SELECT |<\/?\w+>)/;
const NUMBER_RE = /\d[\d.,]*\s?(?:%|[KMBT]\b|x\b)?/g;

/** At least two digits: a single one is a list's or a page's number. */
const hasTwoDigits = (s: string) => s.replace(/\D/g, "").length >= 2;

export function slideKind(lines: readonly SlideLine[]): SlideKind {
  const code = lines.filter(([text]) => CODE_RE.test(text)).length;
  const small = lines.filter(([, , , , height]) => height < 22).length;
  const numbers = (lines.map(([text]) => text).join("\n").match(NUMBER_RE) ?? []).filter(hasTwoDigits).length;
  if (lines.length <= 3) return "little";
  if (code >= 4 && code / lines.length > 0.15) return "code";
  if (lines.length > 34 && small / lines.length > 0.6) return "screen";
  return numbers >= 5 && numbers / lines.length >= 0.28 ? "numbers" : "text";
}

export function slidePoints(lines: readonly SlideLine[]): number {
  const upper = lines.filter(([text, , top]) => top < 520 && text.replace(/[^\p{L}]/gu, "").length >= 4);
  const tallest = Math.max(0, ...upper.map(([, , , , height]) => height));
  return KIND_POINTS[slideKind(lines)] + (lines.length >= 6 && lines.length <= 28 ? 1.5 : 0) + Math.min(tallest, 70) / 35;
}

/** The second of the best slide, the earliest of equals; null when no slide has text. */
export function bestSlide(slides: ReadonlyMap<number, readonly SlideLine[]>): number | null {
  const scored = [...slides].filter(([, lines]) => lines.length > 0).map(([sec, lines]) => ({ sec, points: slidePoints(lines) }));
  return scored.sort((a, b) => b.points - a.points || a.sec - b.sec)[0]?.sec ?? null;
}

const FIGURE_RE = /\$?\d[\d.,]*\d?\s?(?:%|K\b|M\b|B\b|T\b|x\b|trillion|billion|million)?/g;
const YEAR_RE = /^(?:1[89]|20)\d\d$/;

/** How many different figures a text gives. */
export function countFigures(text: string): number {
  const found = text.replace(/https?:\S+/g, "").match(FIGURE_RE) ?? [];
  return new Set(found.map((f) => f.replace(/\s/g, "").replace(/[.,]$/, "")).filter((f) => hasTwoDigits(f) && !YEAR_RE.test(f))).size;
}
