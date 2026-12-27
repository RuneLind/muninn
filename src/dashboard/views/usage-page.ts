import { SHARED_STYLES, renderNav } from "./shared-styles.ts";
import { markdownContentStyles } from "./components/doc-panel.ts";
import { pageHeaderHtml, pageHeaderStyles } from "./components/page-header.ts";
import { escHtml } from "./components/escape.ts";
import { componentBlockCss } from "../../format/component-styles.ts";
import { formatAnswerHtml } from "../../web/answer-html.ts";
import { USAGE_TIME_ZONE, type ConversationSender, type RatedConversation, type UsageBucket } from "../../db/usage-report.ts";
import type { AuthRole } from "../../auth/role.ts";
import type { UsageReport } from "../usage-report.ts";

/** `/usage` and the conversation a thumbs-down links to: server-rendered, no
 *  script of their own. A period with no rows kept reads «no data», never 0. */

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

const NO_DATA = `<span class="us-none">no data</span>`;
const UNREAD = `<p class="us-empty us-err">This part could not be read. The error is in the log.</p>`;

/** Noon on a `YYYY-MM-DD`, which is that day in any zone near Oslo's. */
const noon = (day: string) => Date.parse(`${day}T12:00:00Z`);

/** A bucket's number, or «no data» when every row it could rest on is older than what is kept.
 *  `from` is a day only: its time is when one person wrote. */
function cell(n: number, b: UsageBucket, from: string | null, flag = ""): string {
  if (from === null || noon(from) >= b.endsAt) return NO_DATA;
  const partial = noon(from) > b.startsAt ? ` <span class="us-note">since ${escHtml(shortDay(noon(from)))}</span>` : "";
  return `<span class="us-num${flag}">${num(n)}</span>${partial}`;
}

const soFar = (b: UsageBucket, nowMs: number) => (b.endsAt > nowMs ? ` <span class="us-note">so far</span>` : "");

/** A part of the page; `note` and `body` are HTML. Its table is named by its heading. */
function section(id: string, title: string, note: string, body: string): string {
  return `<section class="us-sec" id="${id}"><h2 id="${id}-h">${title}</h2><p class="us-sub">${note}</p>${body}</section>`;
}

/** `rows` hold their cells as HTML, the first one naming the row. The box scrolls sideways, so it takes focus. */
const table = (id: string, head: string[], rows: string[][]) =>
  `<div class="us-scroll" role="region" tabindex="0" aria-labelledby="${id}-h"><table class="us-table" aria-labelledby="${id}-h">` +
  `<thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead>` +
  `<tbody>${rows.map(([first, ...rest]) => `<tr><th scope="row">${first}</th>${rest.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;

/** How far back the messages reach, as a sentence. */
function messagesKept(r: UsageReport, from: string | null): string {
  const window = r.messageDays === null ? "Messages are kept until somebody deletes them" : `Messages are deleted after ${count(r.messageDays, "day")}`;
  return from === null ? `${window}.` : `${window}; the oldest one here is from ${escHtml(fullDay(noon(from)))}.`;
}

function usersSection(r: UsageReport): string {
  const u = r.users;
  const note = "Users who wrote at least one chat message or wiki question that week. Monday to Sunday, Oslo time. A person who writes from two places, such as the web and Telegram, can have two user ids and then counts as two." +
    (u ? ` ${messagesKept(r, u.from)} Messages in a thread its owner deleted are not counted.` : "");
  const body = !u ? UNREAD
    : u.from === null ? `<p class="us-empty">No messages are kept, so there is nothing to count yet.</p>`
    : table("users", ["Week", "Active users"], [...u.weeks].reverse().map((w) =>
      [`${escHtml(`${shortDay(w.startsAt)} – ${shortDay(w.endsAt - 1)}`)}${soFar(w, r.generatedAt)}`, cell(w.users, w, u.from)]));
  return section("users", "Active users per week", note, body);
}

function turnsSection(r: UsageReport): string {
  const t = r.turns;
  const since = !t || t.failedFrom === t.from ? ""
    : t.failedFrom === null ? " It is not known since when this instance stores failed turns, so none are shown."
    : ` Failed turns are known from ${escHtml(fullDay(noon(t.failedFrom)))}.`;
  const note = "Chat questions, and the turns that ended in an error instead of an answer. An answer that was made but not delivered is no failed turn. Questions on a wiki page are in neither." +
    (t ? ` ${messagesKept(r, t.from)}${since} Turns in a thread its owner deleted are not counted.` : "");
  const body = !t ? UNREAD
    : t.from === null ? `<p class="us-empty">No messages are kept, so there is nothing to count yet.</p>`
    : table("turns", ["Day", "Turns", "Failed"], [...t.days].reverse().map((d) =>
      [`${escHtml(weekday(d.startsAt))}${soFar(d, r.generatedAt)}`, cell(d.turns, d, t.from), cell(d.failed, d, t.failedFrom, d.failed > 0 ? " us-bad" : "")]));
  return section("turns", "Turns per day", note, body);
}

function thumbsSection(r: UsageReport, logged: boolean): string {
  const v = r.thumbsDown;
  const more = v && v.total > v.answers.length ? ` The newest ${num(v.answers.length)} of ${num(v.total)} are shown.` : "";
  const note = `The newest vote first. Only the vote of the person who asked counts. A vote is deleted with its message.${more} The link opens what is kept of the conversation, at that answer.` +
    (logged ? " A visit to this page is logged, and so is opening another person's conversation; visits within five minutes count as one." : "");
  const body = !v ? UNREAD
    : v.answers.length === 0 ? `<p class="us-empty">No thumbs-down on any message that is still kept.</p>`
    : table("thumbs-down", ["Voted", "Bot", "Conversation"], v.answers.map((a) => {
      const day = escHtml(shortDay(noon(a.votedOn)));
      return [day, escHtml(a.botName), a.conversation === null
        ? `<span class="us-none">not in a conversation</span>`
        : `<a href="${escHtml(a.conversation)}" aria-label="Open the conversation with ${escHtml(a.botName)}, voted ${day}">Open</a>`];
    }));
  return section("thumbs-down", "Answers with a thumbs-down", note, body);
}

function toolsSection(r: UsageReport): string {
  const t = r.tools;
  const reach = t?.from ? ` The oldest call here is from ${escHtml(shortDay(noon(t.from)))}.` : "";
  const more = t && t.total > t.tools.length ? ` The ${num(t.tools.length)} rows with most failed or empty calls are shown, of ${num(t.total)}.` : "";
  const note = `The last ${count(Math.min(7, r.traceDays), "day")}, in chat and in background jobs. A chat turn that failed stores no tool calls, so the calls made in it are missing here. A tool that says only in words that it failed or found nothing counts as answered, unless they are the words of a tool this page knows. A tool is named only if the bot had it or it has answered, because the model can call a tool by any name.${reach}${more}`;
  const n = (value: number, cls = "") => `<span class="us-num${value > 0 ? cls : ""}">${num(value)}</span>`;
  const body = !t ? UNREAD
    : t.tools.length === 0 ? `<p class="us-empty">No tool calls are stored for this period.</p>`
    : table("tools", ["Tool", "Bot", "Calls", "Failed", "Returned nothing", "Result not stored"], t.tools.map((x) => {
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
    ${pageHeaderHtml({ title: "Usage", metaHtml: `as of ${escHtml(when(r.generatedAt))}` })}
    <div class="us-pair">${usersSection(r)}${turnsSection(r)}</div>
    ${thumbsSection(r, logged)}
    ${toolsSection(r)}`);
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

/** What the page does not show: messages older than the oldest one kept, and where on other pages the votes are. */
function conversationNotes(t: RatedConversation, answer: string | undefined, href: (page?: number) => string): string {
  const pageLink = (n: number, to = href(n)) => `<a href="${to}">page ${n}</a>`;
  const [started, oldest] = [whenFull(t.startedAt), whenFull(t.oldestAt)];
  const notes = [
    answer !== undefined && t.answerPage === null ? "<strong>The answer you opened is not here any more: it is deleted, or its thumbs-down is taken back.</strong> Another answer in this conversation has one." : "",
    started === oldest ? "" : `${t.startedAt < t.oldestAt ? `The conversation was started ${escHtml(started)}. ` : ""}The oldest message kept is from ${escHtml(oldest)}; anything written before it is deleted.`,
    t.pages === 1 ? "" : (t.answerPage === null ? "" : `The answer you opened is on ${pageLink(t.answerPage, `${href()}#answer`)}. `) +
      `Answers with a thumbs-down are on ${t.votedPages.map((n) => pageLink(n)).join(" and ")}.`,
  ];
  return notes.filter(Boolean).map((n) => `<p class="us-sub">${n}</p>`).join("");
}

/** One conversation, read-only; `answer` is the one the link is for. Only the bot's own text is formatted; `formatAnswerHtml` escapes what is in it. */
export function renderConversationPage(t: RatedConversation, role: AuthRole | null, answer?: string): string {
  const href = (page?: number) => "?" + [answer === undefined ? "" : `answer=${encodeURIComponent(answer)}`, page === undefined ? "" : `page=${page}`].filter(Boolean).join("&amp;");
  const pager = t.pages === 1 ? "" : `<nav class="us-pager" aria-label="Pages of the conversation">` +
    `${t.page > 1 ? `<a href="${href(t.page - 1)}">← Older messages</a>` : ""}<span>Page ${t.page} of ${t.pages}</span>` +
    `${t.page < t.pages ? `<a href="${href(t.page + 1)}">Newer messages →</a>` : ""}</nav>`;
  const rows = t.messages.map((m) => {
    const byBot = m.sender === "bot" || m.sender === "proactive";
    const body = byBot ? `<div class="us-md">${withOwnIds(formatAnswerHtml(m.content), `m${m.position}-`)}</div>` : `<p class="us-plain">${escHtml(m.content)}</p>`;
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
    .us { max-width: 1180px; margin: 0 auto; padding: 22px clamp(14px, 3vw, 28px) 56px; color: var(--text-secondary); }
    .us > p a, .us-table a, .us-pager a { color: var(--accent-light); text-decoration: underline; text-underline-offset: 2px; }
    .us-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr)); gap: 0 28px; align-items: start; }
    .us-sec { margin-top: 22px; min-width: 0; }
    .us-sec h2 { font-size: 15px; font-weight: 600; color: var(--text-primary); margin: 0; }
    .us-sub { font-size: 12.5px; line-height: 1.5; color: var(--text-muted); margin: 5px 0 10px; max-width: 90ch; }
    .us-scroll { overflow-x: auto; background: var(--bg-panel); border: 1px solid var(--border-primary); border-radius: 10px; }
    .us-scroll:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; }
    .us-table { width: 100%; border-collapse: collapse; font-size: 13px; }
    .us-table thead th {
      text-align: left; padding: 8px 14px; font-size: 11px; font-weight: 600; color: var(--text-muted);
      border-bottom: 1px solid var(--border-primary);
    }
    .us-table tbody th, .us-table td { padding: 7px 14px; border-bottom: 1px solid var(--border-subtle); vertical-align: top; text-align: left; font-weight: 400; }
    .us-table tr:last-child > * { border-bottom: none; }
    .us-num { font-variant-numeric: tabular-nums; color: var(--text-primary); }
    .us-num.us-bad { color: var(--tone-err); font-weight: 600; }
    .us-num.us-warn { color: var(--tone-warn); font-weight: 600; }
    .us-note, .us-none { font-size: 12px; color: var(--text-muted); }
    .us-none { font-style: italic; }
    #tools tbody th { overflow-wrap: anywhere; min-width: 14ch; }
    .us-empty { font-size: 13px; color: var(--text-muted); border: 1px dashed var(--border-secondary); border-radius: 10px; padding: 14px 16px; }
    .us-err { color: var(--tone-err); }
    .us-back { font-size: 12.5px; margin-bottom: 10px; }
    .us-pager { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 12.5px; color: var(--text-muted); margin: 12px 0; }
    .us-msg { border: 1px solid var(--border-primary); border-radius: 10px; padding: 10px 14px; margin-top: 10px; background: var(--bg-panel); scroll-margin-top: 80px; }
    .us-msg-user { background: var(--bg-surface); }
    .us-voted { border-color: var(--status-error); }
    .us-voted#answer { box-shadow: 0 0 0 1px var(--status-error); }
    .us-msg .us-msg-head { font-size: 11.5px; font-weight: 400; color: var(--text-muted); margin: 0 0 6px; }
    .us-vote { color: var(--tone-err); font-weight: 600; }
    .us-md { font-size: 14px; line-height: 1.55; overflow-wrap: anywhere; white-space: pre-wrap; }
    .us-md table { display: block; overflow-x: auto; overflow-wrap: break-word; }
    .us-plain { font-size: 14px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; }
`;
