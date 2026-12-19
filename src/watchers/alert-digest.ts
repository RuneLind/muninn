/**
 * Claimed alerts → one digest message. Pure: no database, no model. Telegram and the web
 * chat both render it and neither has an escape syntax, so {@link plain} asks them what
 * they would read as formatting.
 */
import { formatTelegramHtml, formatTelegramHtmlChunks, stripHtml } from "../bot/telegram-format.ts";
import type { AlertClaim, AlertPlacement, ClaimedAlert } from "../db/held-alerts.ts";
import { scanInlineComponents } from "../format/markdown-ast.ts";
import { normalizeDestinationUrl } from "../summaries/destination-url.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { truncateUnits } from "../wiki/ask-chat.ts";
import { trimUrl, URL_RE } from "../youtube/description-links.ts";

/** Visible characters in one line, its mark included. */
const MAX_LINE = 240;

/** How much of one text is read: its addresses shrink to host names, so more than a line. */
const MAX_RAW = 2000;

/** How much of it is cleaned, once they have: that is quadratic on crafted text, and one process
 *  serves every bot. */
const MAX_CLEANED = 600;

export type DigestAlert = AlertClaim &
  Pick<
    ClaimedAlert,
    "watcherType" | "watcherName" | "sender" | "subject" | "headline" | "url" | "score" | "urgency" | "body" | "queuedAt"
  >;

export interface DigestInput {
  rows: readonly DigestAlert[];
  /** Links that were a line in an earlier digest today. */
  listedUrls: ReadonlySet<string>;
  slotAt: number; // epoch ms
  timeZone: string;
}

export interface AlertDigest {
  /** Null when there is nothing to send: no rows, or only repeats. */
  markdown: string | null;
  /** Every input row in input order, as `markHeldAlertsSent` takes them. */
  placed: (AlertClaim & { placement: AlertPlacement })[];
}

/** A null type takes every type no other group names. */
const GROUPS: readonly { type: string | null; heading: string; cap: number; byScore: boolean }[] = [
  { type: "email", heading: "\u{1F4E8} **Mail**", cap: 8, byScore: false },
  { type: "x", heading: "\u{1D54F} **X**", cap: 5, byScore: true },
  { type: "anthropic", heading: "\u{1F9E0} **Anthropic**", cap: 4, byScore: true },
  { type: null, heading: "\u{1F514} **Other**", cap: 4, byScore: false },
];

/** The heading a watcher type's alerts get in a digest. */
export const digestHeading = (watcherType: string) => (GROUPS.find((g) => g.type === watcherType) ?? GROUPS.at(-1)!).heading;

export function buildAlertDigest({ rows, listedUrls, slotAt, timeZone }: DigestInput): AlertDigest {
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const seen = new Set([...listedUrls].map(linkKey));
  /** The first copy of a link in group and line order; every later one is a repeat. */
  const isNew = ({ url }: DigestAlert) => !url || (!seen.has(linkKey(url)) && !!seen.add(linkKey(url)));
  const groups = GROUPS.map((g) => ({ ...g, rows: sortGroup(g, rows).filter(isNew), lines: [] as string[] })).filter((g) => g.rows.length > 0);
  const compose = () =>
    [
      `**Alerts ${clock.format(slotAt)}**`,
      ...groups.map((g) => {
        const more = g.rows.length - g.lines.length;
        return [g.heading, ...g.lines, ...(more > 0 ? [`+${more} more`] : [])].join("\n");
      }),
    ].join("\n\n");

  // Every group starts as its heading and "+N more", so a line is only ever added to a digest that counts every row.
  for (const g of groups) {
    for (const row of g.rows.slice(0, g.cap)) {
      g.lines.push(alertLine(row, clock));
      if (formatTelegramHtmlChunks(compose()).length === 1) continue;
      g.lines.pop();
      break;
    }
  }

  const listed = new Set(groups.flatMap((g) => g.rows.slice(0, g.lines.length)));
  const kept = new Set(groups.flatMap((g) => g.rows));
  const placement = (r: DigestAlert): AlertPlacement => (listed.has(r) ? "line" : kept.has(r) ? "more" : "repeat");
  return {
    markdown: groups.length > 0 ? compose() : null,
    placed: rows.map((r) => ({ id: r.id, claimedAt: r.claimedAt, placement: placement(r) })),
  };
}

/** No score sorts last; finite, so two of them differ by 0 and not NaN. */
const scoreOf = (r: DigestAlert) => r.score ?? -Number.MAX_VALUE;

const linkKey = (url: string) => normalizeDestinationUrl(url) ?? url;

function sortGroup(g: (typeof GROUPS)[number], rows: readonly DigestAlert[]): DigestAlert[] {
  const named = (type: string) => GROUPS.some((o) => o.type === type);
  return rows
    .filter((r) => (g.type === null ? !named(r.watcherType) : r.watcherType === g.type))
    .sort((a, b) => (g.byScore ? scoreOf(b) - scoreOf(a) : a.queuedAt - b.queuedAt));
}

/** One row as one line. The mark also keeps the block parser from reading the text as a heading or a list. */
function alertLine(row: DigestAlert, clock: Intl.DateTimeFormat): string {
  const mark = row.urgency === "high" ? "\u{1F534} " : row.urgency === "medium" ? "\u{1F7E1} " : "• ";
  // An X or Anthropic body can be one block about many posts, so it is never the line.
  const isBlock = row.watcherType === "x" || row.watcherType === "anthropic";
  const texts =
    row.watcherType === "email"
      ? [row.body.replace(/^\s*(?:\*\*(?:Fra|From)(?::\*\*|\*\*:)|(?:Fra|From):)/i, ""), [row.sender, row.subject].filter((s) => s?.trim()).join(" — ")]
      : [row.headline ?? "", isBlock ? "" : row.body];
  let text = "";
  for (const raw of [...texts, `${row.watcherName}, queued ${clock.format(row.queuedAt)}`]) {
    text = lineText(raw, MAX_LINE - mark.length);
    if (/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text)) break;
  }
  return mark + (row.url ? `[${text}](${linkTarget(row.url)})` : text);
}

/** A model's or a sender's text as at most `max` characters of one line that renders as written. */
function lineText(raw: string, max: number): string {
  const short = hostsOnly(truncateUnits(raw.trim(), MAX_RAW).replace(/[\s\x00-\x1f\x7f-\x9f\uE000\uE001]+/g, " "));
  const text = plain(truncateUnits(short, MAX_CLEANED)
    .replace(/&(?:amp;)+/g, "&") // else each pass of `plain` takes one off
    .replace(/<([^<>\s@]+@[^<>\s@]+)>/g, "($1)")
    .replace(/[[\]]/g, (c) => (c === "[" ? "(" : ")")));
  if (text.length <= max && short.length <= MAX_CLEANED && raw.trim().length <= MAX_RAW) return text;
  // Read again: `*a*b` is no emphasis, but cut after the second star it is.
  return plain(`${truncateUnits(text, max - 1).trimEnd()}…`);
}

/** Each web address as its host name. */
function hostsOnly(text: string): string {
  const address = new RegExp(URL_RE.source, "gi");
  let out = "";
  let at = 0;
  for (let m = address.exec(text); m; m = address.exec(text)) {
    let url = trimUrl(ownPart(m[0]));
    // A sign joined to the host is not part of it: the parser would make a host name of both.
    const host = /^https?:\/\/[\p{L}\p{M}\p{N}._~:@%[\]-]*/iu.exec(url)?.[0] ?? "";
    if (!/^(?:[/?#]|$)/.test(url.slice(host.length))) url = trimUrl(host);
    // In `_see https://a/b_` the last `_` closes the first one.
    if (/(?<!\w)[_~]/.test(text.slice(at, m.index))) url = trimUrl(url.replace(/[_~]+$/, ""));
    if (!URL.canParse(url)) continue;
    out += text.slice(at, m.index) + new URL(url).hostname;
    at = address.lastIndex = m.index + url.length;
  }
  return out + text.slice(at);
}

/** The address at the start of a run: two that touch, as in `[https://a/b](https://a/b)`,
 *  match as one. It ends at a bracket it did not open, a `|`, a dash, dots or arrow that joins it
 *  to a word, or a comma before the next one. */
function ownPart(run: string): string {
  const open: string[] = [];
  for (const { 0: c, index } of run.matchAll(/[()[\]|—…→]|[,;](?=https?:)/gi)) {
    if (c === "(" || c === "[") open.push(c);
    else if (!")]".includes(c) || open.pop() !== (c === ")" ? "(" : "[")) return run.slice(0, index);
  }
  return run;
}

/** The text without what a renderer would take as formatting, and nothing else: rendered
 *  as the line will be and read back, until neither renderer changes it. */
function plain(text: string): string {
  // An inline component is taken apart first: a renderer puts text of its own around its label.
  const labels = (t: string): string => {
    const parts = scanInlineComponents(t);
    return parts.some((p) => p.kind === "component") ? labels(parts.map((p) => p.text).join("")) : t;
  };
  for (;;) {
    let next = [formatWebHtml, formatTelegramHtml].reduce((t, render) => stripHtml(render(`• ${labels(t)}`)).slice(2), text);
    // A close tag with no open on its line would pair with one in another row.
    if (next === text) next = text.replace(/<\/(?:b|i|u|s|a|code|pre|tg-spoiler|tg-emoji|blockquote)\s*>/gi, "");
    if (next === text) return text.trim();
    text = next;
  }
}

/** A link target with everything percent-encoded that would end it or is not valid in one. */
function linkTarget(url: string): string {
  const encode = (c: string) => (c === "(" ? "%28" : c === ")" ? "%29" : encodeURIComponent(c));
  return url.replace(/[\s\x00-\x1f\x7f-\x9f()<>"`\uE000\uE001]/g, encode);
}
