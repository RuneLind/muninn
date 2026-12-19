/**
 * Claimed alerts → one digest message. Pure: no database, no model. The renderer has
 * no escape syntax, so text loses its markdown characters and only URLs keep theirs.
 */
import { formatTelegramHtmlChunks } from "../bot/telegram-format.ts";
import type { AlertClaim, AlertPlacement, ClaimedAlert } from "../db/held-alerts.ts";

/** Visible characters in one line, its mark included. */
const MAX_LINE = 240;

export type DigestAlert = AlertClaim &
  Pick<
    ClaimedAlert,
    "watcherType" | "watcherName" | "sender" | "subject" | "headline" | "url" | "score" | "urgency" | "body" | "queuedAt"
  >;

export interface DigestInput {
  rows: readonly DigestAlert[];
  /** Links an earlier digest today already listed. */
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

interface Group {
  type: string | null; // null takes every type no other group names
  heading: string;
  cap: number;
  byScore: boolean;
}

const GROUPS: readonly Group[] = [
  { type: "email", heading: "\u{1F4E8} **Mail**", cap: 8, byScore: false },
  { type: "x", heading: "\u{1D54F} **X**", cap: 5, byScore: true },
  { type: "anthropic", heading: "\u{1F9E0} **Anthropic**", cap: 4, byScore: true },
  { type: null, heading: "\u{1F514} **Other**", cap: 4, byScore: false },
];

export function buildAlertDigest({ rows, listedUrls, slotAt, timeZone }: DigestInput): AlertDigest {
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const shown = dropRepeats(rows, listedUrls);
  const groups = GROUPS.map((g) => ({ ...g, rows: sortGroup(g, shown), lines: [] as string[] })).filter((g) => g.rows.length > 0);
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
  const kept = new Set(shown);
  const placement = (r: DigestAlert): AlertPlacement => (listed.has(r) ? "line" : kept.has(r) ? "more" : "repeat");
  return {
    markdown: groups.length > 0 ? compose() : null,
    placed: rows.map((r) => ({ id: r.id, claimedAt: r.claimedAt, placement: placement(r) })),
  };
}

const scoreOf = (r: DigestAlert) => r.score ?? Number.NEGATIVE_INFINITY;

/** Descending; two rows without a score are equal (their difference would be NaN). */
const byScoreDesc = (a: DigestAlert, b: DigestAlert) => (scoreOf(a) === scoreOf(b) ? 0 : scoreOf(b) - scoreOf(a));

/** The rows whose link no earlier digest listed, with the best-scored copy of each link. */
function dropRepeats(rows: readonly DigestAlert[], listedUrls: ReadonlySet<string>): DigestAlert[] {
  const best = new Map<string, DigestAlert>();
  for (const r of rows) {
    const cur = r.url ? best.get(r.url) : undefined;
    if (r.url && (!cur || byScoreDesc(r, cur) < 0)) best.set(r.url, r);
  }
  return rows.filter((r) => !r.url || (!listedUrls.has(r.url) && best.get(r.url) === r));
}

function sortGroup(g: Group, rows: readonly DigestAlert[]): DigestAlert[] {
  const named = (type: string) => GROUPS.some((o) => o.type === type);
  return rows
    .filter((r) => (g.type === null ? !named(r.watcherType) : r.watcherType === g.type))
    .sort(g.byScore ? byScoreDesc : (a, b) => a.queuedAt - b.queuedAt);
}

/** One row as one line. The mark also keeps the block parser from reading the text as a heading or a list. */
function alertLine(row: DigestAlert, clock: Intl.DateTimeFormat): string {
  const mark = row.urgency === "high" ? "\u{1F534} " : row.urgency === "medium" ? "\u{1F7E1} " : "• ";
  const room = MAX_LINE - mark.length;
  if (row.headline && row.url) return mark + link(cut(plain(row.headline) || plain(row.url), room), row.url);
  // X or Anthropic without both: one block of text about many posts, so its first line says little.
  const isBlock = row.watcherType === "x" || row.watcherType === "anthropic";
  const text = isBlock ? "" : row.watcherType === "email" ? row.body.replace(/^\s*(?:\*\*)?(?:Fra|From)(?:\*\*)?:(?:\*\*)?/i, "") : row.body;
  const own = `${row.watcherName}, queued ${clock.format(row.queuedAt)}`;
  return mark + (inline(text, room) || inline(own, room));
}

type Part = { text: string; url: boolean };

/** Text on one line, split into cleaned prose and bare URLs, which stay as they are. */
function parts(raw: string): Part[] {
  const text = raw.replace(/[\s\x00-\x1f\x7f\x85]+/g, " ").trim();
  const out: Part[] = [];
  const prose = (s: string) => {
    const cleaned = s.replace(/\[/g, "(").replace(/\]/g, ")").replace(/[*_~<`]/g, "").replace(/ {2,}/g, " ");
    if (cleaned) out.push({ text: cleaned, url: false });
  };
  let at = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s<>"`]+/gi)) {
    if (m.index < at) continue;
    const url = bareUrl(m[0]);
    prose(text.slice(at, m.index));
    out.push({ text: url, url: true });
    at = m.index + url.length;
  }
  prose(text.slice(at));
  return out;
}

/** The URL without the prose around it: it ends at a bracket it did not open, and drops closing punctuation. */
function bareUrl(run: string): string {
  const open: string[] = [];
  let end = 0;
  for (; end < run.length; end++) {
    const c = run[end]!;
    if (c === "(" || c === "[") open.push(c);
    else if ((c === ")" || c === "]") && open.pop() !== (c === ")" ? "(" : "[")) break;
  }
  return run.slice(0, end).replace(/[.,;:!?'*~]+$/, "");
}

const plain = (raw: string) => parts(raw).map((p) => p.text).join("").trim();

/** The first `max` characters of a text that goes on, never half a surrogate pair. */
const head = (text: string, max: number) => `${text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…`;

const cut = (text: string, max: number) => (text.length <= max ? text : head(text, max - 1));

/** Prose with each URL as a link to itself: the renderer reads `_` and `*` in a bare URL as
 *  emphasis. A URL the cut falls in keeps its whole target behind a shorter label. */
function inline(raw: string, max: number): string {
  const all = parts(raw);
  const fits = all.reduce((n, p) => n + p.text.length, 0) <= max;
  let room = fits ? max : max - 1;
  let out = "";
  for (const p of all) {
    const whole = p.text.length <= room;
    const text = whole ? p.text : head(p.text, room);
    out += p.url ? link(text, p.text) : text;
    if (!whole) break;
    room -= p.text.length;
  }
  return out.trim();
}

/** A link's label ends at the first `]` and its target at the first `)`, so those are percent-encoded. */
function link(label: string, url: string): string {
  const target = url.replace(/[\s()<>`]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  return `[${label.replace(/\]/g, "%5D")}](${target})`;
}
