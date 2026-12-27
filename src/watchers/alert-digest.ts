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

/** X posts that tell one story. */
export interface DigestStory {
  /** The one that speaks for it first. */
  posts: readonly DigestAlert[];
  /** A line of an earlier digest told it. */
  told: boolean;
}

export interface DigestInput {
  rows: readonly DigestAlert[];
  /** What {@link rows} holds of X posts with a headline, by story. Absent: each post stands alone.
   *  Their `told` has to count {@link listedUrls} already. */
  stories?: readonly DigestStory[];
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
  /** Stories left out because the owner has had them. */
  toldBefore: number;
}

/** What one line stands for. */
interface Entry {
  /** The rows the line tells; without a line, each counts in "+N more". */
  rows: readonly DigestAlert[];
  line: () => string;
}

/** A null type takes every type no other group names. */
const GROUPS: readonly { type: string | null; heading: string; cap: number; scored: boolean }[] = [
  { type: "email", heading: "\u{1F4E8} **Mail**", cap: 8, scored: false },
  { type: "x", heading: "\u{1D54F} **X**", cap: 5, scored: true },
  { type: "anthropic", heading: "\u{1F9E0} **Anthropic**", cap: 4, scored: true },
  { type: null, heading: "\u{1F514} **Other**", cap: 4, scored: false },
];

/** The heading a watcher type's alerts get in a digest. */
export const digestHeading = (watcherType: string) => (GROUPS.find((g) => g.type === watcherType) ?? GROUPS.at(-1)!).heading;

export function buildAlertDigest({ rows, stories = [], listedUrls, slotAt, timeZone }: DigestInput): AlertDigest {
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const seen = new Set([...listedUrls].map(linkKey));
  const [left, fresh] = [stories.filter((s) => s.told), stories.filter((s) => !s.told)];
  /** The post that speaks for a new story; the others are repeats of it. */
  const postsOf = new Map(fresh.map((s) => [s.posts[0]!, countPosts(s.posts)]));
  /** It stands where the story's best post would. */
  const bestOf = new Map(fresh.map((s) => [s.posts[0]!, bestPost(s)]));
  const inStory = new Set(stories.flatMap((s) => s.posts));
  /** The first copy of a link in group and line order, a group's stories first; every later one is a repeat. */
  const isNew = ({ url }: DigestAlert) => !url || (!seen.has(linkKey(url)) && !!seen.add(linkKey(url)));
  const groups = GROUPS.map((g) => {
    const sorted = sortGroup(g, rows, bestOf);
    const told = new Set(sorted.filter((r) => postsOf.has(r) && isNew(r)));
    // The owner has now had each story, so a link of any of its posts tells nothing new.
    for (const r of sorted) if (r.url && inStory.has(r)) seen.add(linkKey(r.url));
    const kept = sorted.filter((r) => (inStory.has(r) ? told.has(r) : isNew(r)));
    const alone = (r: DigestAlert): Entry => ({ rows: [r], line: () => alertLine(r, clock, postsOf.get(r)) });
    const runs = new Map(kept.map((r) => [r, failedTestRun(r)] as const).filter((e): e is [DigestAlert, FailedRun] => e[1] !== null));
    const entries = kept.filter((r) => !runs.has(r)).map(alone);
    // Last among the lines, but never past the cap.
    if (runs.size > 0) entries.splice(g.cap - 1, 0, { rows: [...runs.keys()], line: () => failedRunsLine(runs) });
    return { ...g, entries, lines: [] as string[] };
  }).filter((g) => g.entries.length > 0);
  const compose = () =>
    [
      `**Alerts ${clock.format(slotAt)}**`,
      ...groups.map((g) => {
        const more = g.entries.slice(g.lines.length).reduce((n, e) => n + e.rows.length, 0);
        return [g.heading, ...g.lines, ...(more > 0 ? [`+${more} more`] : [])].join("\n");
      }),
      ...(left.length > 0 ? [`Left out: ${left.length} ${left.length === 1 ? "story" : "stories"} you have had before`] : []),
    ].join("\n\n");

  // Every group starts as its heading and "+N more", so a line is only ever added to a digest that counts every row.
  for (const g of groups) {
    for (const entry of g.entries.slice(0, g.cap)) {
      g.lines.push(entry.line());
      if (formatTelegramHtmlChunks(compose()).length === 1) continue;
      g.lines.pop();
      break;
    }
  }

  const listed = new Set(groups.flatMap((g) => g.entries.slice(0, g.lines.length).flatMap((e) => e.rows)));
  const kept = new Set(groups.flatMap((g) => g.entries.flatMap((e) => e.rows)));
  const placement = (r: DigestAlert): AlertPlacement => (listed.has(r) ? "line" : kept.has(r) ? "more" : "repeat");
  return {
    markdown: groups.length > 0 ? compose() : null,
    placed: rows.map((r) => ({ id: r.id, claimedAt: r.claimedAt, placement: placement(r) })),
    toldBefore: left.length,
  };
}

/** No score sorts last; finite, so two of them differ by 0 and not NaN. */
const scoreOf = (r: DigestAlert) => r.score ?? -Number.MAX_VALUE;

/** The best score first. */
export const byScore = (a: DigestAlert, b: DigestAlert) => scoreOf(b) - scoreOf(a);

export const bestPost = (s: DigestStory) => s.posts.toSorted(byScore)[0]!;

/** How many posts a story has: two watchers often find the same one, so rows with one link are one post. */
export const countPosts = (posts: readonly DigestAlert[]) => new Set(posts.map((p) => (p.url ? linkKey(p.url) : p))).size;

/** What a link points at: two links with one key are one. */
export const linkKey = (url: string) => normalizeDestinationUrl(url) ?? url;

function sortGroup(g: (typeof GROUPS)[number], rows: readonly DigestAlert[], bestOf: ReadonlyMap<DigestAlert, DigestAlert>): DigestAlert[] {
  const named = (type: string) => GROUPS.some((o) => o.type === type);
  return rows
    .filter((r) => (g.type === null ? !named(r.watcherType) : r.watcherType === g.type))
    .sort(g.scored ? (a, b) => byScore(bestOf.get(a) ?? a, bestOf.get(b) ?? b) : (a, b) => a.queuedAt - b.queuedAt);
}

/** What the text of a mail alert begins with, before the sender's name. */
export const MAIL_FROM = /^\s*(?:\*\*(?:Fra|From)(?::\*\*|\*\*:)|(?:Fra|From):)/i;

/** One row as one line. The mark also keeps the block parser from reading the text as a heading or a list. */
function alertLine(row: DigestAlert, clock: Intl.DateTimeFormat, posts = 1): string {
  const mark = markOf([row]);
  const tail = posts > 1 ? ` (${posts} posts)` : "";
  // An X or Anthropic body can be one block about many posts, so it is never the line.
  const isBlock = row.watcherType === "x" || row.watcherType === "anthropic";
  const texts =
    row.watcherType === "email"
      ? [row.body.replace(MAIL_FROM, ""), [row.sender, row.subject].filter((s) => s?.trim()).join(" — ")]
      : [row.headline ?? "", isBlock ? "" : row.body];
  let text = "";
  for (const raw of [...texts, `${row.watcherName}, queued ${clock.format(row.queuedAt)}`]) {
    text = lineText(raw, MAX_LINE - mark.length - tail.length);
    if (/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text)) break;
  }
  return mark + (row.url ? `[${text}](${linkTarget(row.url)})` : text) + tail;
}

/** The highest urgency among the rows. */
const markOf = (rows: readonly DigestAlert[]) =>
  rows.some((r) => r.urgency === "high") ? "\u{1F534} " : rows.some((r) => r.urgency === "medium") ? "\u{1F7E1} " : "• ";

interface FailedRun {
  repo: string; // owner/name
  title: string;
  /** A run on a branch, not on a pull request. */
  branch: boolean;
}

/** GitHub's mail about a failed test run, or null. The title is the sender's text and can hold
 *  ` - ` and brackets, so the workflow ends at the first ` - ` and the commit is the last bracket. */
export function failedTestRun({ watcherType, sender, subject }: Pick<DigestAlert, "watcherType" | "sender" | "subject">): FailedRun | null {
  if (watcherType !== "email" || !subject || !sender) return null;
  if ((/<([^<>]*)>\s*$/.exec(sender)?.[1] ?? sender).trim().toLowerCase() !== "notifications@github.com") return null;
  const [start, repo, pr] = /^\[([\w.-]+\/[\w.-]+)\] (PR r|R)un failed: /.exec(subject) ?? [];
  const end = / \([0-9a-f]{7,40}\)$/.exec(subject)?.index;
  if (!start || !repo || end === undefined) return null;
  const run = subject.slice(start.length, end);
  const split = run.indexOf(" - ");
  const workflow = run.slice(0, Math.max(split, 0)).replace(/, Attempt #\d+$/, "");
  const title = run.slice(split + 3).trim();
  if (!title || !/^ci$|(?<![\p{L}\p{N}])tests?(?![\p{L}\p{N}])/iu.test(workflow)) return null;
  if (/(?<![\p{L}\p{N}])deploy/iu.test(workflow)) return null; // "Test and deploy": what failed can be the deploy
  return { repo, title, branch: pr === "R" };
}

/** Room for a name on the failed-run line: of three or more, of two, and the least two are cut to. */
const [RUN_NAME, RUN_NAME_OF_TWO, RUN_NAME_LEAST] = [60, 90, 20];

/** All of a digest's failed test runs as one line. */
function failedRunsLine(runs: ReadonlyMap<DigestAlert, FailedRun>): string {
  const line = runsLine(runs, (text) => text);
  if (plain(line) === line) return line;
  // Marks in two names pair, as in `*a` and `b*`. Then no name keeps any, except a `_` inside a word.
  return runsLine(runs, (text) => text.replace(/[*~`<>]+|(?<!\w)_+|_+(?!\w)/g, " ").replace(/ +/g, " ").trim());
}

/** The line with each name through `clean` before it is cut and counted: branches first, then by how often. */
function runsLine(runs: ReadonlyMap<DigestAlert, FailedRun>, clean: (text: string) => string): string {
  const name = (raw: string, max: number) => clean(lineText(raw, max)) || "untitled";
  const all = [...runs.values()].map((r) => ({ ...r, repo: r.repo.split("/").map((s) => name(s, 100)).join("/"), title: name(r.title, MAX_LINE) }));
  const repos = [...new Set(all.map((r) => r.repo))];
  const short = (repo: string) => repo.split("/")[1]!;
  // Two owners can each have a repository of one name.
  const repoName = new Set(repos.map(short)).size === repos.length ? short : (repo: string) => repo;
  /** The names with a title of at most `most`, and their runs: counted by the text on the line. */
  const names = (most: number) =>
    [...Map.groupBy(all, ({ repo, title, branch }) => {
      const name = title.length > most ? `${truncateUnits(title, most - 1).trimEnd()}…` : title;
      return (repos.length > 1 ? `${repoName(repo)} ` : "") + (branch ? name : `«${name}»`);
    })].sort(([, [a, ...as]], [, [b, ...bs]]) => Number(b!.branch) - Number(a!.branch) || bs.length - as.length)
      .map(([name, { length: n }]) => [n > 1 ? `${name} (${n})` : name, n] as const);

  const failed = `${markOf([...runs.keys()])}Tests failed ${all.length === 1 ? "once" : `${all.length} times`}`;
  const start = `${failed}${repos.length === 1 ? ` in ${short(repos[0]!)}` : ""}: `;
  const titles = names(MAX_LINE).length;
  for (let most = titles === 1 ? MAX_LINE : RUN_NAME_OF_TWO; titles < 3 && most >= RUN_NAME_LEAST; most--) {
    const line = start + names(most).map(([name]) => name).join(", ");
    if (line.length <= MAX_LINE) return line;
  }
  let [line, rest] = ["", all.length];
  const more = (n: number) => (n > 0 ? ` and ${n} more` : "");
  for (const [name, n] of names(RUN_NAME)) {
    const longer = (line ? `${line}, ` : start) + name;
    if ((longer + more(rest - n)).length <= MAX_LINE) [line, rest] = [longer, rest - n];
  }
  return line ? line + more(rest) : `${failed} in ${repos.length} repositories`;
}

/** A model's or a sender's text as at most `max` characters of one line that renders as written. */
export function lineText(raw: string, max: number): string {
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
