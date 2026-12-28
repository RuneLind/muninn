import { SECTION_TITLE, SHARED_STYLES, renderNav } from "./shared-styles.ts";
import { markdownContentStyles } from "./components/doc-panel.ts";
import { pageHeaderHtml, pageHeaderScript, pageHeaderStyles } from "./components/page-header.ts";
import { escHtml } from "./components/escape.ts";
import { componentBlockCss } from "../../format/component-styles.ts";
import { formatAnswerHtml } from "../../web/answer-html.ts";
import { USAGE_TIME_ZONE, type ConversationSender, type RatedConversation, type UsageBucket } from "../../db/usage-report.ts";
import type { AuthRole } from "../../auth/role.ts";
import type { UsageReport } from "../usage-report.ts";

/** `/usage` and the conversation a thumbs-down links to: server-rendered; the
 *  only script is the header's «?». A period with no rows kept reads «no data», never 0. */

/** Joined here from the parts: ICU versions put different commas and words between them. */
const fmt = (opts: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: USAGE_TIME_ZONE, ...opts });
  return (at: number) => {
    const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
    const date = [p.weekday, p.day, p.month, p.year].filter(Boolean).join(" ");
    return p.hour ? `${date} ${p.hour}:${p.minute}` : date;
  };
};
const shortDay = fmt({ day: "numeric", month: "short" });
const weekday = fmt({ weekday: "short", day: "numeric", month: "short" });
const fullDay = fmt({ day: "numeric", month: "short", year: "numeric" });
const when = fmt({ day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const whenFull = fmt({ day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const num = (n: number) => n.toLocaleString("en-GB");
const count = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

const DAY_MS = 86_400_000;
const NO_DATA = `<span class="us-none">no data</span>`;
const UNREAD = `<p class="us-empty us-err">This part could not be read. The error is in the log.</p>`;

/** Noon on a `YYYY-MM-DD`, which is that day in any zone near Oslo's. */
const noon = (day: string) => Date.parse(`${day}T12:00:00Z`);

/** A bucket's number, or «no data» when every row it could rest on is older than what is kept.
 *  A failure stored on a day before `from` shows that a part of that day is known.
 *  `from` is a day only: its time is when one person wrote. `deletedTo` is how far the deletion has come. */
function cell(n: number, b: UsageBucket, from: string | null, deletedTo: number, flag = ""): string {
  const before = from === null || noon(from) >= b.endsAt;
  if (before && n === 0) return NO_DATA;
  const partial = before ? "partly known" : noon(from) - b.startsAt > DAY_MS ? `since ${escHtml(shortDay(noon(from)))}` : deletedTo > b.startsAt ? "partly deleted" : "";
  return `<span class="us-num${flag}">${num(n)}</span>${partial && ` <span class="us-note">${partial}</span>`}`;
}
const deletedTo = (r: UsageReport) => (r.messageDays === null ? 0 : r.generatedAt - r.messageDays * DAY_MS);

const soFar = (b: UsageBucket, nowMs: number) => (b.endsAt > nowMs ? ` <span class="us-note">so far</span>` : "");

/** A part of the page; `note` and `body` are HTML. Its table is named by its heading. */
function section(id: string, title: string, note: string, body: string): string {
  return `<section class="us-sec" id="${id}"><h2 id="${id}-h">${title}</h2><p class="us-sub">${note}</p>${body}</section>`;
}

/** `rows` hold their cells as HTML, the first one naming the row. The box scrolls sideways, so it takes focus.
 *  The roles keep it a table where the phone's layout changes `display`. */
const table = (id: string, head: string[], rows: string[][]) =>
  `<div class="us-scroll" role="region" tabindex="0" aria-labelledby="${id}-h"><table class="us-table" aria-labelledby="${id}-h" role="table">` +
  `<thead role="rowgroup"><tr role="row">${head.map((h) => `<th scope="col" role="columnheader">${h}</th>`).join("")}</tr></thead>` +
  `<tbody role="rowgroup">${rows.map(([first, ...rest]) => `<tr role="row"><th scope="row" role="rowheader">${first}</th>${rest.map((c) => `<td role="cell">${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;

/** What the numbers leave out, once for the page, behind the header's «?». */
function help(r: UsageReport, logged: boolean): string {
  const from = (r.users ?? r.turns)?.from;
  const kept = (r.messageDays === null ? "Messages are kept until somebody deletes them" : `Messages are deleted after ${count(r.messageDays, "day")}`) +
    (from ? `; the oldest one here is from ${escHtml(fullDay(noon(from)))}` : "");
  const items: [string, string][] = [
    ["How far back.", `${kept}. A time with nothing kept reads «no data», not 0. Messages in a thread its owner deleted are not counted. Weeks run from Monday to Sunday, and days are Oslo's.`],
    ["Users.", "A person who writes from two places, such as the web and Telegram, can have two user ids and then counts as two. A question on a wiki page counts here, but not as a turn."],
    ["Turns that are not seen as failed.", "A turn that ended with nothing stored: muninn was restarted in the middle of it, or a voice message could not be turned into text (not counted at all). An answer that was made but not delivered did not fail."],
    ["Turns, day by day.", `A question just before midnight and its failure after it are on different days. On days older than the ${count(r.traceDays, "day")} a trace is kept, who started a failed turn is worked out from the messages alone, which can miss one or count one too many. If muninn was started on the version that stores failed turns a day or more after its database was updated, a 0 from the days between can be false. A message sent on to another agent is no turn. In a thread with another agent a question counts only once the bot has answered it or failed, and of several sent before that only the last one does.`],
    ["Thumbs-down.", "Only the vote of the person who asked counts, and only their newest vote on an answer. A vote is deleted with its message."],
    ["Tools.", "Calls from chat and from background jobs. A chat turn that failed stores no tool calls, so the calls made in it are missing. A result counts as nothing when it is blank or only an empty list, or has a known tool's words for finding nothing, and as failed when it has a known tool's words for that; every other result without an error counts as answered, also one that found nothing and says so in another way. A tool is named only if the bot had it or it has answered, because the model can call a tool by any name."],
  ];
  if (logged) items.push(["Your visits.", "A visit to this page is logged, and so is opening another person's conversation. Visits within five minutes count as one."]);
  return `<ul>${items.map(([what, text]) => `<li><strong>${what}</strong> ${text}</li>`).join("")}</ul>`;
}

const NOTHING_KEPT = `<p class="us-empty">No messages are kept, so there is nothing to count yet.</p>`;

function usersSection(r: UsageReport): string {
  const u = r.users;
  const body = !u ? UNREAD : u.from === null ? NOTHING_KEPT
    : table("users", ["Week", "Active users"], [...u.weeks].reverse().map((w) =>
      [`${escHtml(`${shortDay(w.startsAt)} – ${shortDay(w.endsAt - 1)}`)}${soFar(w, r.generatedAt)}`, cell(w.users, w, u.from, deletedTo(r))]));
  return section("users", "Active users per week", "Users who wrote at least one chat message or wiki question that week.", body);
}

function turnsSection(r: UsageReport): string {
  const t = r.turns;
  const since = !t || t.failedFrom === t.from ? ""
    : t.failedFrom === null ? " It is not known since when this instance stores failed turns, so none are shown."
    : ` Failed turns are known from ${escHtml(fullDay(noon(t.failedFrom)))}.`;
  const body = !t ? UNREAD : t.from === null ? NOTHING_KEPT
    : table("turns", ["Day", "Turns", "Failed"], [...t.days].reverse().map((d) =>
      [`${escHtml(weekday(d.startsAt))}${soFar(d, r.generatedAt)}`, cell(d.turns, d, t.from, deletedTo(r)), cell(d.failed, d, t.failedFrom, deletedTo(r), d.failed > 0 ? " us-bad" : "")]));
  return section("turns", "Turns per day", `Chat questions, and those that ended in an error.${since}`, body);
}

function thumbsSection(r: UsageReport): string {
  const v = r.thumbsDown;
  const more = v && v.total > v.answers.length ? ` The newest ${num(v.answers.length)} of ${num(v.total)} are shown.` : "";
  const onDay = (list: { votedOn: string }[], day: string) => list.filter((a) => a.votedOn === day).length;
  const body = !v ? UNREAD
    : v.answers.length === 0 ? `<p class="us-empty">No thumbs-down on any message that is still kept.</p>`
    : table("thumbs-down", ["Voted", "Bot", "Conversation"], v.answers.map((a, i) => {
      const day = escHtml(shortDay(noon(a.votedOn)));
      // From the day's first vote shown: a new vote renumbers none until the list is full and drops the oldest.
      const n = onDay(v.answers, a.votedOn) > 1 ? ` ${onDay(v.answers.slice(i), a.votedOn)}` : "";
      return [day, escHtml(a.botName), a.conversation === null
        ? `<span class="us-none">not in a conversation</span>`
        : `<a href="${escHtml(a.conversation)}" aria-label="Open${n && `${n},`} the conversation with ${escHtml(a.botName)}, voted ${day}">Open${n}</a>`];
    }));
  return section("thumbs-down", "Answers with a thumbs-down", `The newest vote first.${more} The link opens what is kept of the conversation, at that answer.`, body);
}

function toolsSection(r: UsageReport): string {
  const t = r.tools;
  const shown = t?.tools.filter((x) => x.failed + x.empty > 0) ?? [];
  const n = (value: number, cls = "") => `<span class="us-num${value > 0 ? cls : ""}">${num(value)}</span>`;
  let note = `The last ${count(Math.min(7, r.traceDays), "day")}${t?.from ? `, since ${escHtml(shortDay(noon(t.from)))}` : ""}.`;
  if (t) {
    const bad = t.total - t.clean - t.undecided;
    if (bad > shown.length) note += ` The ${num(shown.length)} with the most are shown, of ${num(bad)}.`;
    if (t.clean > 0) note += ` ${count(t.clean, "other tool")} had none.`;
    if (t.undecided > 0) note += ` For ${num(t.undecided)} more it is not known.`;
  }
  const body = !t ? UNREAD
    : t.total === 0 ? `<p class="us-empty">No tool calls are stored for this period.</p>`
    : shown.length === 0 ? `<p class="us-empty">No tool call is known to have failed or returned nothing.</p>`
    : table("tools", ["Tool", "Bot", "Calls", "Failed", "Returned nothing", "Result not stored"], shown.map((x) => {
      const answered = x.calls - x.failed;
      return [
        x.tool === null ? `<span class="us-none">a name that may be no tool</span>` : escHtml(x.tool),
        x.botName === null ? `<span class="us-none">none</span>` : escHtml(x.botName),
        n(x.calls), x.unjudged < x.calls ? n(x.failed, " us-bad") : NO_DATA, answered > 0 && x.unknown === answered ? NO_DATA : n(x.empty, " us-warn"), n(x.unknown),
      ];
    }));
  return section("tools", "Tool calls that failed or returned nothing", note, body);
}

/** `logged`: a visit leaves an audit row on this instance, so the page says so. */
export function renderUsagePage(r: UsageReport, { role, logged }: { role: AuthRole | null; logged: boolean }): string {
  return shell("Usage", role, `
    ${pageHeaderHtml({ title: "Usage", metaHtml: `as of ${escHtml(when(r.generatedAt))}${logged ? " · visits are logged" : ""}`, helpHtml: help(r, logged) })}
    <div class="us-pair">${usersSection(r)}${turnsSection(r)}</div>
    ${thumbsSection(r)}
    ${toolsSection(r)}
    <script>${pageHeaderScript("usage")}</script>`);
}

const SENDER: Record<ConversationSender, string> = {
  user: "Question", bot: "Answer", peer: "Another agent", failure: "The turn failed", proactive: "Sent by the bot on its own",
};
const BACK = `<p class="us-back"><a href="/usage#thumbs-down">← Usage</a></p>`;

/** Text a bot wrote can bring ids (a fold, a decision), each once per text; a `prefix` per
 *  message keeps them apart from the page's own and from other messages', and its links follow. */
function withOwnIds(html: string, prefix: string): string {
  return new HTMLRewriter()
    .on("[id]", { element: (el) => void el.setAttribute("id", prefix + el.getAttribute("id")) })
    .on('a[href^="#"]', { element: (el) => void el.setAttribute("href", `#${prefix}${el.getAttribute("href")!.slice(1)}`) })
    .transform(html);
}

/** A component's box is followed by two line breaks where a list or a table has one, and `.us-md` shows both. */
const oneLineAfterBox = (html: string) => html.replace(/(<\/(?:div|details|figure|section)>)\n\n/g, "$1\n");

/** What the page does not show: earlier messages, and where on other pages the votes are. Whether
 *  there were earlier ones is not known: `/chat` also shows rows without a thread in `main`. */
function conversationNotes(t: RatedConversation, answer: string | undefined, href: (page?: number) => string): string {
  const pageLink = (n: number, to = href(n)) => `<a href="${to}">page ${n}</a>`;
  const notes = [
    answer !== undefined && t.answerPage === null ? "<strong>The answer you opened is not here any more: it is deleted, or its thumbs-down is taken back.</strong> Another answer in this conversation has one." : "",
    t.page > 1 ? "" : `The oldest message shown is from ${escHtml(whenFull(t.messages[0]!.createdAt))}. Earlier messages, if there were any, are not shown here.`,
    t.pages === 1 ? "" : (t.answerPage === null ? "" : `The answer you opened is on ${pageLink(t.answerPage, `${href()}#answer`)}. `) +
      `Answers with a thumbs-down are on ${t.votedPages.map((n) => pageLink(n)).join(" and ")}.`,
  ];
  return notes.filter(Boolean).map((n) => `<p class="us-sub">${n}</p>`).join("");
}

/** One conversation, read-only; `answer` is the one the link is for. Only the bot's own text is formatted; `formatAnswerHtml` escapes what is in it. */
export function renderConversationPage(t: RatedConversation, role: AuthRole | null, answer?: string): string {
  const href = (page?: number) => "?" + [answer === undefined ? "" : `answer=${answer}`, page === undefined ? "" : `page=${page}`].filter(Boolean).join("&amp;");
  const pager = t.pages === 1 ? "" : `<nav class="us-pager" aria-label="Pages of the conversation">` +
    `${t.page > 1 ? `<a href="${href(t.page - 1)}">← Older messages</a>` : ""}<span>Page ${t.page} of ${t.pages}</span>` +
    `${t.page < t.pages ? `<a href="${href(t.page + 1)}">Newer messages →</a>` : ""}</nav>`;
  const rows = t.messages.map((m) => {
    const byBot = m.sender === "bot" || m.sender === "proactive";
    const body = byBot ? `<div class="us-md">${withOwnIds(oneLineAfterBox(formatAnswerHtml(m.content)), `m${m.position}-`)}</div>` : `<p class="us-plain">${escHtml(m.content)}</p>`;
    return `<article class="us-msg${m.sender === "user" ? " us-msg-user" : ""}${m.thumbsDown ? " us-voted" : ""}"${m.linked ? ` id="answer"` : ""}>
      <h2 class="us-msg-head">${SENDER[m.sender]} · ${escHtml(whenFull(m.createdAt))}${m.thumbsDown ? ` · <span class="us-vote">👎 thumbs-down</span>` : ""}${m.linked ? " · the answer you opened" : ""}</h2>${body}</article>`;
  });
  return shell("Conversation", role, `
    ${BACK}
    ${pageHeaderHtml({ title: "Conversation with a thumbs-down", metaHtml: `${escHtml(t.botName)} · read-only · Oslo time` })}
    ${conversationNotes(t, answer, href)}
    ${pager}${rows.join("\n")}${pager}`);
}

/** One page for every refusal: an unknown id, a conversation with no thumbs-down, one the reader may not open. */
export function renderConversationMissing(role: AuthRole | null, failed = false): string {
  return shell("Conversation", role, `
    ${BACK}
    ${pageHeaderHtml({ title: failed ? "The conversation could not be read" : "Nothing here" })}
    <p class="us-sub">${failed ? "The error is in the log." : "The conversation or the answer is deleted, the vote is taken back, or the link is wrong."}</p>`);
}

function shell(title: string, role: AuthRole | null, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <title>Muninn - ${title}</title>
  <style>
    ${SHARED_STYLES}
    ${pageHeaderStyles()}
    ${markdownContentStyles(".us-md")}
    ${componentBlockCss(".us-md")}
    ${STYLES}
  </style>
</head>
<body>
  ${renderNav("usage", { role })}
  <main class="us">${body}</main>
</body>
</html>`;
}

const STYLES = `
    .us { max-width: 1180px; margin: 0 auto; padding: 22px var(--phone-side, clamp(14px, 3vw, 28px)) 56px; color: var(--text-secondary); }
    .us > p a, .us-table a, .us-pager a { color: var(--accent-light); text-decoration: underline; text-underline-offset: 2px; }
    .us .pghdr-help ul { margin: 0; padding-left: 18px; }
    .us .pghdr-help li + li { margin-top: 6px; }
    .us-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr)); gap: 0 28px; align-items: start; }
    .us-sec { margin-top: 22px; min-width: 0; }
    .us-sec h2 { ${SECTION_TITLE} margin: 0; }
    .us-sub { font-size: 12.5px; line-height: 1.5; color: var(--text-muted); margin: 5px 0 10px; max-width: 90ch; }
    .us-scroll { overflow-x: auto; background: var(--bg-panel); border: 1px solid var(--border-primary); border-radius: 10px; }
    .us-scroll:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; }
    .us-table { width: 100%; border-collapse: collapse; font-size: 13px; }
    .us-table thead th {
      text-align: left; padding: 8px 14px; font-size: 12px; font-weight: 600; color: var(--text-muted);
      border-bottom: 1px solid var(--border-primary);
    }
    .us-table tbody th, .us-table td { padding: 7px 14px; border-bottom: 1px solid var(--border-subtle); vertical-align: top; text-align: left; font-weight: 400; }
    .us-table tbody tr:last-child > * { border-bottom: none; }
    .us-num { font-variant-numeric: tabular-nums; color: var(--text-primary); }
    .us-num.us-bad { color: var(--tone-err); font-weight: 600; }
    .us-num.us-warn { color: var(--tone-warn); font-weight: 600; }
    .us-note, .us-none { font-size: 12px; color: var(--text-muted); }
    .us-none { font-style: italic; }
    #tools tbody th { overflow-wrap: anywhere; min-width: 14ch; }
    /* The tool and the bot on a line each, the four numbers under them and under their headings. */
    @media (max-width: 700px) {
      #tools :is(table, thead, tbody) { display: block; }
      #tools tr { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 3px 10px; padding: 8px 14px; border-bottom: 1px solid var(--border-subtle); }
      #tools thead tr { border-bottom-color: var(--border-primary); }
      #tools tbody tr:last-child { border-bottom: none; }
      #tools :is(th, td) { padding: 0; border: none; min-width: 0; }
      #tools :is(th, td):nth-child(-n + 2) { grid-column: 1 / -1; }
    }
    .us-empty { font-size: 13px; color: var(--text-muted); border: 1px dashed var(--border-secondary); border-radius: 10px; padding: 14px 16px; }
    .us-err { color: var(--tone-err); }
    .us-back { font-size: 12.5px; margin-bottom: 10px; }
    .us-pager { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 12.5px; color: var(--text-muted); margin: 12px 0; }
    .us-msg { border: 1px solid var(--border-primary); border-radius: 10px; padding: 10px 14px; margin-top: 10px; background: var(--bg-panel); scroll-margin-top: 80px; }
    .us-msg-user { background: var(--bg-surface); }
    .us-voted { border-color: var(--status-error); }
    .us-voted#answer { box-shadow: 0 0 0 1px var(--status-error); }
    .us-msg .us-msg-head { font-size: 12px; font-weight: 400; color: var(--text-muted); margin: 0 0 6px; }
    .us-vote { color: var(--tone-err); font-weight: 600; }
    .us-md { font-size: 14px; line-height: 1.55; overflow-wrap: anywhere; white-space: pre-wrap; }
    /* As in the chat (chat-styles.ts, .web-content): the line breaks around a block are shown
       (pre-wrap), so a margin of its own would double the space. A heading has no line break beside it. */
    .us-md.us-md > :not(h2, h3, h4, h5, h6), .us-md :is(p, ul, ol, pre, blockquote, table, hr) { margin-top: 0; margin-bottom: 0; }
    .us-md :is(h2, h3, h4, h5, h6) { margin: 14px 0 2px; }
    .us-md { --box-heading-space: 14px; --box-body-display: flow-root; }
    .us-md li { margin: 0; }
    .us-md li + li { margin-top: 4px; }
    .us-md li > :is(p, blockquote) { margin-top: 0.35em; }
    .us-md table { display: block; overflow-x: auto; overflow-wrap: break-word; }
    .us-plain { font-size: 14px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; }
`;
