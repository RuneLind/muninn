import { SHARED_STYLES, renderNav } from "./shared-styles.ts";
import { pageHeaderHtml, pageHeaderStyles } from "./components/page-header.ts";
import { escHtml } from "./components/escape.ts";
import { USAGE_TIME_ZONE, type NoQuestion, type UsageBucket } from "../../db/usage-report.ts";
import type { AuthRole } from "../../auth/role.ts";
import { firstLine, type UsageReport } from "../usage-report.ts";

/** `/usage`: server-rendered tables and no script of its own. A period with no
 *  rows kept reads «no data», never 0; nobody is named or listed. */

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
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

const NO_DATA = `<span class="us-none">no data</span>`;
const UNREAD = `<p class="us-empty us-err">This part could not be read. The error is in the log.</p>`;

/** Noon on a `YYYY-MM-DD`, which is that day in any zone near Oslo's. */
const noon = (day: string) => Date.parse(`${day}T12:00:00Z`);

/** A bucket's number, or «no data» when every row it could rest on is older than what is kept.
 *  `from` is a day only: its time is when one person wrote. */
function cell(n: number, b: UsageBucket, from: string | null, flag = ""): string {
  if (from === null || noon(from) >= b.endsAt) return NO_DATA;
  const partial = noon(from) > b.startsAt ? ` <span class="us-note">since ${escHtml(shortDay(noon(from)))}</span>` : "";
  return `<span class="us-num${flag}">${n.toLocaleString("en-GB")}</span>${partial}`;
}

const soFar = (b: UsageBucket, nowMs: number) => (b.endsAt > nowMs ? ` <span class="us-note">so far</span>` : "");

function section(id: string, title: string, note: string, body: string): string {
  return `<section class="us-sec" id="${id}"><h2>${title}</h2><p class="us-sub">${note}</p>${body}</section>`;
}

const table = (head: string[], rows: string[]) =>
  `<div class="us-scroll"><table class="us-table"><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;

/** How far back the messages reach, as a sentence. */
function messagesKept(r: UsageReport, from: string | null): string {
  const window = r.messageDays === null ? "Messages are kept until somebody deletes them" : `Messages are deleted after ${count(r.messageDays, "day")}`;
  return from === null ? `${window}.` : `${window}; the oldest one here is from ${escHtml(fullDay(noon(from)))}.`;
}

function usersSection(r: UsageReport): string {
  const u = r.users;
  const note = "Users who wrote at least one chat message or wiki question that week. Monday to Sunday, Oslo time." +
    (u ? ` ${messagesKept(r, u.from)} Messages in a thread its owner deleted are not counted.` : "");
  const body = !u ? UNREAD
    : u.from === null ? `<p class="us-empty">No messages are kept, so there is nothing to count yet.</p>`
    : table(["Week", "Active users"], [...u.weeks].reverse().map((w) =>
      `<tr><td>${escHtml(`${shortDay(w.startsAt)} – ${shortDay(w.endsAt - 1)}`)}${soFar(w, r.generatedAt)}</td><td>${cell(w.users, w, u.from)}</td></tr>`));
  return section("users", "Active users per week", note, body);
}

function turnsSection(r: UsageReport): string {
  const t = r.turns;
  const note = "Chat questions, and the turns that ended in an error instead of an answer. Wiki Discuss is in neither." +
    (t ? ` ${messagesKept(r, t.from)} A failed turn stays counted when its messages are gone, so that column can reach further back.` : "");
  const body = !t ? UNREAD
    : t.from === null && t.days.every((d) => d.failed === 0) ? `<p class="us-empty">No messages are kept, so there is nothing to count yet.</p>`
    : table(["Day", "Turns", "Failed"], [...t.days].reverse().map((d) =>
      `<tr><td>${escHtml(weekday(d.startsAt))}${soFar(d, r.generatedAt)}</td><td>${cell(d.turns, d, t.from)}</td><td>${cell(d.failed, d, t.failedFrom, d.failed > 0 ? " us-bad" : "")}</td></tr>`));
  return section("turns", "Turns per day", note, body);
}

const NO_QUESTION: Record<NoQuestion, string> = {
  proactive: "The bot wrote first; there was no question.",
  peer: "Another agent asked; its text is not shown.",
  composed: "The product wrote this text; it is not shown.",
  unknown: "The question is deleted, or cannot be told with certainty.",
};

/** The first line, with the whole text behind «show all» when there is more. */
function cutText(text: string): string {
  const line = firstLine(text);
  if (line === text.replace(/^#+\s+/, "")) return escHtml(line);
  return `<details><summary><span class="us-cut">${escHtml(line)}</span></summary><div class="us-full">${escHtml(text)}</div></details>`;
}

function thumbsSection(r: UsageReport): string {
  const v = r.thumbsDown;
  const more = v && v.total > v.answers.length ? ` The newest ${v.answers.length} of ${v.total.toLocaleString("en-GB")} are shown.` : "";
  const note = `The newest vote first. A vote is deleted with its message.${more} An admin sees the question a person typed and the answer they rated, not who asked and not the rest of the conversation. Where users sign in, a visit to this page is logged.`;
  const body = !v ? UNREAD
    : v.answers.length === 0 ? `<p class="us-empty">No thumbs-down on any message that is still kept.</p>`
    : table(["Voted", "Bot", "Question and answer"], v.answers.map((a) => {
      const question = a.question === null ? `<span class="us-none">${NO_QUESTION[a.noQuestion ?? "unknown"]}</span>` : cutText(a.question);
      return `<tr><td class="us-when">${escHtml(shortDay(noon(a.votedOn)))}</td><td>${escHtml(a.botName)}</td>` +
        `<td class="us-qa"><div class="us-q">${question}</div><div class="us-a">${cutText(a.answer)}</div></td></tr>`;
    }));
  return section("thumbs-down", "Answers with a thumbs-down", note, body);
}

function toolsSection(r: UsageReport): string {
  const t = r.tools;
  const reach = t?.from ? ` The oldest call here is from ${escHtml(shortDay(noon(t.from)))}.` : "";
  const more = t && t.total > t.tools.length ? ` The ${t.tools.length} tools with most failed or empty calls are shown, of ${t.total}.` : "";
  const note = `The last ${count(Math.min(7, r.traceDays), "day")}, in chat and in background jobs. Judged by the stored result: a tool that reports an error in plain words counts as answered.${reach}${more}`;
  const num = (n: number, cls = "") => `<td><span class="us-num${n > 0 ? cls : ""}">${n.toLocaleString("en-GB")}</span></td>`;
  const body = !t ? UNREAD
    : t.tools.length === 0 ? `<p class="us-empty">No tool calls are stored for this period.</p>`
    : table(["Tool", "Calls", "Failed", "Returned nothing", "Result not stored"], t.tools.map((x) => {
      // With no result stored at all, neither number is known.
      const known = x.unknown < x.calls;
      const judged = (n: number, cls: string) => (known ? num(n, cls) : `<td>${NO_DATA}</td>`);
      return `<tr><td class="us-tool">${escHtml(x.tool)}</td>${num(x.calls)}${judged(x.failed, " us-bad")}${judged(x.empty, " us-warn")}${num(x.unknown)}</tr>`;
    }));
  return section("tools", "Tool calls that failed or returned nothing", note, body);
}

export function renderUsagePage(r: UsageReport, role: AuthRole | null): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <title>Muninn - Usage</title>
  <style>
    ${SHARED_STYLES}
    ${pageHeaderStyles()}
    ${STYLES}
  </style>
</head>
<body>
  ${renderNav("usage", { role })}
  <main class="us">
    ${pageHeaderHtml({ title: "Usage", metaHtml: `as of ${escHtml(when(r.generatedAt))}` })}
    <div class="us-pair">${usersSection(r)}${turnsSection(r)}</div>
    ${thumbsSection(r)}
    ${toolsSection(r)}
  </main>
</body>
</html>`;
}

const STYLES = `
    .us { max-width: 1180px; margin: 0 auto; padding: 22px 28px 56px; color: var(--text-secondary); }
    .us-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr)); gap: 0 28px; align-items: start; }
    .us-sec { margin-top: 22px; min-width: 0; }
    .us-sec h2 { font-size: 15px; font-weight: 600; color: var(--text-primary); margin: 0; }
    .us-sub { font-size: 12.5px; line-height: 1.5; color: var(--text-muted); margin: 5px 0 10px; max-width: 90ch; }
    .us-scroll { overflow-x: auto; background: var(--bg-panel); border: 1px solid var(--border-primary); border-radius: 10px; }
    .us-table { width: 100%; border-collapse: collapse; font-size: 13px; }
    .us-table th {
      text-align: left; padding: 8px 14px; font-size: 11px; font-weight: 600; color: var(--text-muted);
      border-bottom: 1px solid var(--border-primary); white-space: nowrap;
    }
    .us-table td { padding: 7px 14px; border-bottom: 1px solid var(--border-subtle); vertical-align: top; }
    .us-table tr:last-child td { border-bottom: none; }
    .us-num { font-variant-numeric: tabular-nums; color: var(--text-primary); }
    .us-num.us-bad { color: var(--tone-err); font-weight: 600; }
    .us-num.us-warn { color: var(--tone-warn); font-weight: 600; }
    .us-note, .us-none { font-size: 12px; color: var(--text-muted); }
    .us-none { font-style: italic; }
    .us-when { white-space: nowrap; }
    .us-qa { width: 100%; }
    .us-q { color: var(--text-primary); overflow-wrap: anywhere; }
    .us-a { color: var(--text-muted); margin-top: 3px; overflow-wrap: anywhere; }
    .us-qa summary { cursor: pointer; list-style: none; }
    .us-qa summary::-webkit-details-marker { display: none; }
    .us-qa summary::after { content: " show all"; font-size: 12px; color: var(--accent-light); }
    .us-qa details[open] summary::after { content: "show less"; }
    .us-qa details[open] .us-cut { display: none; }
    .us-full { white-space: pre-wrap; }
    .us-tool { overflow-wrap: anywhere; }
    .us-empty { font-size: 13px; color: var(--text-muted); border: 1px dashed var(--border-secondary); border-radius: 10px; padding: 14px 16px; }
    .us-err { color: var(--tone-err); }
`;
