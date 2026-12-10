/**
 * A Stale check passage as the STALE tab draws it (plan muninn-wiki-drift-check,
 * slice R, D37; fix round 2): marked segments computed on the FULL line with
 * the real rules, then cut on segment boundaries to the passage's window. The
 * reader only draws them, so its marks cannot drift from the rules that made
 * the passage one to check.
 *
 * - Links: the backlink graph's grammar on the raw line (`WIKILINK_RE`'s
 *   shape, `markdownLinkSpans`), «self» when the link resolves, as the graph
 *   resolves it, to the changed page. A link that crosses a code span, or sits
 *   in one, is code; a code span inside a link's label is part of the label.
 * - Dates: the claim rule's own dates on the full line ({@link claimMask} +
 *   `dateSpans`), so a date's context outside the window still counts.
 * - A link a window edge or the middle gap cuts is a `cut` segment holding
 *   the readable part of it, never self and with no date marked.
 */
import { codeSpanContent, lineCodeSpanRanges, maskLineCodeSpans } from "../format/code-spans.ts";
import { wikilinkRegExp } from "../utils/wikilink-scan.ts";
import { dateSpans } from "./date-dm.ts";
import { normalizeRelPath } from "./rel-path.ts";
import { extractMarkdownLinks, markdownLinkSpans, resolveMarkdownTargets, type WikiIndex } from "./store.ts";
import { wikilinkTarget } from "./wikilinks.ts";

/** Plain text, a date the claim rule reads, or a code span's content. */
export interface PassagePart {
  kind: "text" | "date" | "code";
  text: string;
}

/** One drawn piece of a passage. A link's `text` is its label; `parts`
 *  carries the label's dates and code when it has its own label. `gap` is
 *  the ` … ` between a two-piece window's pieces. */
export type PassageSegment = PassagePart | { kind: "gap"; text: string } | { kind: "link" | "self" | "cut"; text: string; parts?: PassagePart[] };

/** A window on a source line: its pieces as `[start, end)` on the untrimmed
 *  line, and whether `…` marks a cut head or tail (`hitWindowPieces`). */
export interface WindowPieces {
  pieces: [number, number][];
  head: boolean;
  tail: boolean;
}

/** Links become `·` runs: no claim reads them, and a link still stands as a
 *  word before a capitalised one (`[[x]] Opus 4.6` is mid-sentence). */
const filler = (s: string) => "·".repeat(s.length);

/** The line as the claim rule reads it: code spans, whole wikilinks and a
 *  markdown link's `](target)` blanked, every position kept. */
export function claimMask(line: string): string {
  return maskLineCodeSpans(line)
    .replace(/\[\[[^\]\n]*\]\]/g, filler)
    .replace(/\]\([^)\n]*\)/g, filler);
}

/** The window's text: its pieces joined by ` … `, `…` at a cut end. */
export function windowText(source: string, w: WindowPieces): string {
  return `${w.head ? "…" : ""}${w.pieces.map(([a, b]) => source.slice(a, b)).join(" … ")}${w.tail ? "…" : ""}`;
}

interface Link {
  start: number;
  end: number;
  self: boolean;
  /** The label's range, trimmed, when the link writes one. */
  label?: [number, number];
  /** What shows when it writes none (a title, a stem, a target). */
  derived?: string;
  /** The target's range: what a cut link shows when its label is not in view. */
  target: [number, number];
}

interface Atom {
  start: number;
  end: number;
  kind: "link" | "code" | "date";
  link?: Link;
}

const WIKILINK_LABEL_RE = wikilinkRegExp("label");

function trimRange(line: string, a: number, b: number): [number, number] {
  while (a < b && /\s/.test(line[a]!)) a++;
  while (b > a && /\s/.test(line[b - 1]!)) b--;
  return [a, b];
}

const inside = (s: number, e: number, a: number, b: number) => s >= a && e <= b;

/** Every link on `line`, read as the backlink graph reads it, minus those a
 *  code span overlaps other than inside their label. */
function lineLinksForSegments(line: string, code: { start: number; end: number }[], fromRelPath: string, targetKey: string, index: Pick<WikiIndex, "resolve">): Link[] {
  const all: Link[] = [];
  for (const m of line.matchAll(WIKILINK_LABEL_RE)) {
    const bang = m.index! > 0 && line[m.index! - 1] === "!";
    const start = m.index! - (bang ? 1 : 0);
    const end = m.index! + m[0].length;
    const raw = m[1]!;
    const t = wikilinkTarget(raw);
    const meta = t ? index.resolve(t) : null;
    const self = !!meta && normalizeRelPath(meta.relPath) === targetKey;
    const target: [number, number] = [m.index! + 2, m.index! + 2 + raw.length];
    const lab = m[2];
    const label = lab !== undefined && lab.trim() ? trimRange(line, end - 2 - lab.length, end - 2) : undefined;
    const stemOf = (s: string) => s.replace(/#.*$/, "").trim().replace(/^.*\//, "").replace(/\.(md|mdx|html)$/i, "");
    const derived = label ? undefined : self ? (meta!.displayTitle ?? meta!.title) : t ? stemOf(raw.replace(/\\/g, "")) : raw.trim();
    all.push({ start, end, self, target, ...(label ? { label } : { derived }) });
  }
  for (const s of markdownLinkSpans(line)) {
    const open = s.start + (s.image ? 1 : 0);
    const close = line.indexOf("]", open + 1);
    const target: [number, number] = [close + 2, s.end - 1];
    const self = !s.image && resolveMarkdownTargets(fromRelPath, extractMarkdownLinks(line.slice(s.start, s.end))).includes(targetKey);
    const label = trimRange(line, open + 1, close);
    let derived = line.slice(target[0], target[1]);
    try {
      derived = decodeURIComponent(derived);
    } catch { /* keep it raw */ }
    all.push({ start: s.start, end: s.end, self, target, ...(label[1] > label[0] ? { label } : { derived: derived.trim() }) });
  }
  all.sort((a, b) => a.start - b.start);
  const out: Link[] = [];
  for (const l of all) {
    if (out.length && l.start < out[out.length - 1]!.end) continue;
    const codeOk = code.every((c) => c.end <= l.start || c.start >= l.end || (l.label && inside(c.start, c.end, l.label[0], l.label[1])));
    if (codeOk) out.push(l);
  }
  return out;
}

/**
 * The segments of a passage whose window `w` sits on `line`, the linking
 * page's raw source line. `targetKey` is the changed page's normalized
 * relPath, `fromRelPath` the linking page.
 */
export function passageSegments(line: string, w: WindowPieces, fromRelPath: string, targetKey: string, index: Pick<WikiIndex, "resolve">): PassageSegment[] {
  const codeRanges = lineCodeSpanRanges(line);
  const links = lineLinksForSegments(line, codeRanges, fromRelPath, targetKey, index);
  const inLink = (s: number, e: number) => links.find((l) => s < l.end && e > l.start);
  const dates = dateSpans(claimMask(line));
  const atoms: Atom[] = links.map((l) => ({ start: l.start, end: l.end, kind: "link", link: l }));
  for (const c of codeRanges) if (!inLink(c.start, c.end)) atoms.push({ start: c.start, end: c.end, kind: "code" });
  for (const [s, e] of dates) if (!inLink(s, e)) atoms.push({ start: s, end: e, kind: "date" });
  atoms.sort((a, b) => a.start - b.start);

  const code = (c: { start: number; end: number; runLen: number }) => codeSpanContent(line, c);
  /** The plain/date/code parts of `[a, b)`, a link label's inside. */
  const parts = (a: number, b: number): PassagePart[] => {
    const marks: { start: number; end: number; part: PassagePart }[] = [];
    for (const c of codeRanges) if (inside(c.start, c.end, a, b)) marks.push({ start: c.start, end: c.end, part: { kind: "code", text: code(c) } });
    for (const [s, e] of dates) if (inside(s, e, a, b) && !marks.some((m) => s < m.end && e > m.start)) marks.push({ start: s, end: e, part: { kind: "date", text: line.slice(s, e) } });
    marks.sort((x, y) => x.start - y.start);
    const out: PassagePart[] = [];
    let at = a;
    for (const m of marks) {
      if (m.start > at) out.push({ kind: "text", text: line.slice(at, m.start) });
      out.push(m.part);
      at = m.end;
    }
    if (b > at) out.push({ kind: "text", text: line.slice(at, b) });
    return out;
  };
  /** A cut link's readable part in `[a, b)`: its label there, else its target's last path segment there. */
  const cutText = (l: Link, a: number, b: number): string => {
    if (l.label) {
      const s = Math.max(l.label[0], a);
      const e = Math.min(l.label[1], b);
      if (e > s) return line.slice(s, e).trim();
    }
    const s = Math.max(l.target[0], a);
    const e = Math.min(l.target[1], b);
    return e > s ? line.slice(s, e).replace(/\\/g, "").replace(/^.*\//, "").trim() : "";
  };

  const out: PassageSegment[] = [];
  const push = (seg: PassageSegment) => {
    const last = out[out.length - 1];
    if (seg.kind === "text" && last?.kind === "text") last.text += seg.text;
    else out.push(seg);
  };
  if (w.head) push({ kind: "text", text: "…" });
  w.pieces.forEach(([a, b], i) => {
    if (i > 0) push({ kind: "gap", text: " … " });
    let at = a;
    for (const x of atoms) {
      if (x.end <= a || x.start >= b) continue;
      const s = Math.max(x.start, a);
      const e = Math.min(x.end, b);
      if (s > at) push({ kind: "text", text: line.slice(at, s) });
      at = e;
      const whole = x.start >= a && x.end <= b;
      if (x.kind === "date") push({ kind: whole ? "date" : "text", text: line.slice(s, e) });
      else if (x.kind === "code") {
        const c = codeRanges.find((r) => r.start === x.start)!;
        push({ kind: "code", text: whole ? code(c) : line.slice(s, e).replace(/^`+|`+$/g, "") });
      } else {
        const l = x.link!;
        if (!whole) {
          const text = cutText(l, s, e);
          if (text) push({ kind: "cut", text });
        } else if (l.label) {
          const p = parts(l.label[0], l.label[1]);
          push({ kind: l.self ? "self" : "link", text: line.slice(l.label[0], l.label[1]), ...(p.some((q) => q.kind !== "text") ? { parts: p } : {}) });
        } else push({ kind: l.self ? "self" : "link", text: l.derived || "…" });
      }
    }
    if (b > at) push({ kind: "text", text: line.slice(at, b) });
  });
  if (w.tail) push({ kind: "text", text: "…" });
  return out;
}
