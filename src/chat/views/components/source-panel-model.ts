/** What the source panel shows of one checked answer. No DOM here. */
import { MAX_CHECKED_CLAIMS } from "../../../answer-sources/limits.ts";
import type { ShownClaim, ShownMark, ShownPlace } from "../../../answer-sources/shown.ts";
import type { PanelTexts } from "./source-panel-texts.ts";

/** One sentence of a page, and the claims that rest on it. */
export interface SourceCard {
  kind: "full" | "half" | "red";
  /** Missing on a red card. */
  no?: number;
  place: ShownPlace;
  claims: { index: number; text: string; mark: ShownMark["mark"]; missing: string[] }[];
}

export interface PanelAnswer {
  reds: SourceCard[];
  sources: SourceCard[];
  /** Claims the check found no source for, by their index in the answer. */
  without: { index: number; text: string }[];
  pages: number;
  /** Whether the answer has more claims than are checked. */
  past: boolean;
  /** How many of the claims that should be checked were not. */
  skipped: number;
}

/** One place of a page, as `shownMarks` tells them apart. */
export const placeKey = ({ wiki, relPath, heading, around, nth }: ShownPlace): string => JSON.stringify([wiki, relPath, heading, around.sentence, nth ?? 0]);

/** The place's heading; "" when it only says the title again. */
export const headingOf = ({ title, heading }: ShownPlace): string => (heading === title ? "" : heading);

/** A claim's text around the sentence reaches out to the words it was found to say. The shared card shows them all. */
function wider(a: ShownPlace["around"], b: ShownPlace["around"]): ShownPlace["around"] {
  const before = a.before.length >= b.before.length ? a : b;
  const after = a.after.length >= b.after.length ? a : b;
  return { before: before.before, sentence: a.sentence, after: after.after, moreBefore: before.moreBefore, moreAfter: after.moreAfter };
}

export function panelAnswer(marks: readonly ShownMark[], claims: readonly ShownClaim[]): PanelAnswer {
  const cards = new Map<string, SourceCard>();
  const without: PanelAnswer["without"] = [];
  marks.forEach((m, index) => {
    const claim = claims[index];
    if (!claim) return;
    if (m.mark === "none") without.push({ index, text: claim.text });
    if (!claim.place || !(m.mark === "full" || m.mark === "half" || m.mark === "red")) return;
    const key = m.mark === "red" ? `red ${placeKey(claim.place)}` : String(m.no);
    const card = cards.get(key) ?? { kind: m.mark, ...(m.no ? { no: m.no } : {}), place: claim.place, claims: [] };
    if (m.mark === "half") card.kind = "half";
    card.place = { ...card.place, around: wider(card.place.around, claim.place.around) };
    card.claims.push({ index, text: claim.text, mark: m.mark, missing: claim.place.missing });
    cards.set(key, card);
  });
  const all = [...cards.values()];
  const sources = all.filter((c) => c.kind !== "red").sort((a, b) => a.no! - b.no!);
  return {
    reds: all.filter((c) => c.kind === "red"),
    sources,
    without,
    pages: new Set(sources.map((c) => `${c.place.wiki}\n${c.place.relPath}`)).size,
    past: marks.length > MAX_CHECKED_CLAIMS,
    skipped: marks.slice(0, MAX_CHECKED_CLAIMS).filter((m) => m.mark === "unchecked").length,
  };
}

/** What is said of the claims that were not checked; "" when all were. */
export function uncheckedLine(t: PanelTexts, { past, skipped }: Pick<PanelAnswer, "past" | "skipped">): string {
  if (past) return t.unchecked(MAX_CHECKED_CLAIMS, skipped);
  return skipped ? t.skipped(skipped) : "";
}

/** The card a claim's mark opens. */
export const cardOfClaim = (answer: PanelAnswer, index: number): SourceCard | undefined =>
  [...answer.reds, ...answer.sources].find((card) => card.claims.some((c) => c.index === index));

/** The name of a mark's button; "" when the claim gets no mark. */
export function markName(t: PanelTexts, mark: ShownMark, claim: ShownClaim | undefined): string {
  if (mark.mark === "none") return t.noneName;
  const place = claim?.place;
  if (!place) return "";
  const where = t.where(place.title, headingOf(place));
  if (mark.mark === "red") return t.redName(where);
  if (mark.mark === "full") return t.numbered(mark.no!, where);
  return mark.mark === "half" ? `${t.numbered(mark.no!, where)}, ${t.halfName}` : "";
}

/** The reader's address of a page: in the frame, or in a tab of its own. */
export function pageUrl(place: Pick<ShownPlace, "wiki" | "relPath">, panel: boolean): string {
  return `/wiki?wiki=${encodeURIComponent(place.wiki)}&relPath=${encodeURIComponent(place.relPath)}${panel ? "&panel=1" : ""}`;
}

/**
 * Whether these headers keep a page of `own` out of a frame on `own`. A list of
 * addresses that may name us counts as one that does.
 */
export function forbidsFrame(headers: Headers, own: URL): boolean {
  const lists = (headers.get("content-security-policy") ?? "").toLowerCase().split(/[;,]/).map((d) => d.trim().split(/\s+/)).filter(([name]) => name === "frame-ancestors");
  const lets = (source: string): boolean => {
    if (source === "'self'" || source === "*" || source === own.protocol) return true;
    const host = source.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[:/].*$/, "");
    return host.startsWith("*.") ? own.hostname.endsWith(host.slice(1)) : host === own.hostname;
  };
  // With such a list the browser does not read the older header.
  if (lists.length) return lists.some(([, ...sources]) => !sources.some(lets));
  return (headers.get("x-frame-options") ?? "").split(",").some((v) => v.trim().toLowerCase() === "deny");
}
