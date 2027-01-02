/** The front page for a day (`/`), drawn on the server from what `src/today/day.ts` put together. */
import type { CameToday, Day, DayMail, DayNews, DaySave, DayShelf, DayStory } from "../../today/day.ts";
import { escAttr, escHtml, escJsonScript } from "../../utils/escape-html.ts";
import { crossWikiHref } from "../../wiki/cross-wiki.ts";
import { formatDuration } from "../../youtube/discover.ts";
import { DASHBOARD_SECTIONS } from "./components/section-tabs.ts";
import { effortUrl } from "./components/wiki-effort-page.ts";
import { MODAL_SELECTOR, modalOpen, navMenuOpen, readerKeyEventOf, readerKeyRefused } from "./components/wiki-panes.ts";
import { renderNav, SHARED_STYLES } from "./shared-styles.ts";

/** Lines of news before the rest goes in a fold. */
const MAX_LINES = 10;
const MAX_DRAFTS = 8;

export interface DayPlace {
  /** The wiki's name in the reader. */
  wiki: string;
  /** The bot whose day it is. */
  owner: string;
  /** The bot asked for with `?bot=`, kept in the links to other days. */
  bot?: string;
}

/**
 * The page in two pieces, so that nothing waits for the shelf but what stands below it. On a day without
 * a lead the shelf leads the page, and only the heading goes before it.
 */
export function renderDayPage(day: Day, place: DayPlace): { first: string; rest: (shelf: DayShelf | null) => string } {
  const title = nameOf(day.day, day.now, "long") + (day.today ? ", so far" : "");
  const top = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <script>${oldBookmarkScript}</script>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <title>${escHtml(title)} · Muninn</title>
  <style>
    ${SHARED_STYLES}
    ${STYLES}
  </style>
</head>
<body>
  ${renderNav("today")}
  <main class="day">
    ${heading(day, title, place)}
    <script>${keyScript}${doneScript(place)}</script>`;
  const untilShelf = (quiet: DayShelf | null) => `
    <div class="day-main">
    ${savesHtml(day, place, quiet)}
    ${newsHtml(day)}
    </div>
    <aside class="day-beside">
    ${waitsHtml(day, place)}
    ${followsHtml(day, place)}`;
  const fromShelf = (shelf: DayShelf | null) => `
    ${shelfHtml(shelf, day, place)}
    ${needsHtml(day, place)}
    ${muninnHtml(day)}
    </aside>
  </main>
</body>
</html>`;
  return day.quiet
    ? { first: top, rest: (shelf) => untilShelf(shelf) + fromShelf(null) }
    : { first: top + untilShelf(null), rest: fromShelf };
}

/** The browser never sends the part after `#`, so an old bookmark such as `/#schedules-watchers` is sent on from here. */
const oldBookmarkScript = `
    (function () {
      var sections = ${escJsonScript(DASHBOARD_SECTIONS)};
      function sendOn() { if (sections.indexOf(location.hash.slice(1)) >= 0) location.replace('/status' + location.hash); }
      sendOn();
      addEventListener('hashchange', sendOn);
    })();
  `;

/** Stands above all that waits: it needs only the links in the heading, and looks for a menu or a dialog at each key. */
const keyScript = `
    (function () {
      var MODAL_SELECTOR = ${JSON.stringify(MODAL_SELECTOR)};
      var modalOpen = ${modalOpen.toString()};
      var navMenuOpen = ${navMenuOpen.toString()};
      var readerKeyRefused = ${readerKeyRefused.toString()};
      var readerKeyEventOf = ${readerKeyEventOf.toString()};
      document.addEventListener('keydown', function (e) {
        if (e.defaultPrevented || e.shiftKey || navMenuOpen(document) || readerKeyRefused(readerKeyEventOf(e))) return;
        var rel = e.key === 'ArrowLeft' ? 'prev' : e.key === 'ArrowRight' ? 'next' : null;
        var link = rel && document.querySelector('.day-links a[rel="' + rel + '"]');
        if (link) link.click();
      });
    })();
  `;

/**
 * «Done» sends the mark and leaves «Undo» in its place; the row is gone at the next load. A row that is marked gets
 * lower, so the second click of a double click can land on «Undo» or on the next mail: one at the same place within half
 * a second is left out. A click by keyboard has no place, so there it is the same button that counts. A page the browser kept in memory is loaded anew, because a mail on it can be marked by now.
 */
const doneScript = ({ owner }: DayPlace) => `
    (function () {
      var bot = ${escJsonScript(owner)}, last = null;
      addEventListener('pageshow', function (e) { if (e.persisted) location.reload(); });
      document.addEventListener('click', function (e) {
        var button = e.target.closest && e.target.closest('.day-done');
        if (!button || button.dataset.busy) return;
        if (last && Date.now() - last.at < 500 && (e.detail === 0 ? button === last.button : Math.hypot(e.clientX - last.x, e.clientY - last.y) < 24)) return;
        var row = button.closest('li'), said = row.querySelector('[role="status"]'), done = !row.classList.contains('day-gone');
        button.dataset.busy = 'yes';
        said.textContent = done ? '' : 'Marked as done.';
        fetch('/api/day/done', { method: 'POST', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bot: bot, ref: button.dataset.ref, done: done }) })
          .then(function (res) {
            if (!res.ok) {
              said.textContent = done ? 'That could not be saved. Try again.' : 'Still marked as done: that could not be undone. Try again.';
              return;
            }
            row.classList.toggle('day-gone', done);
            button.textContent = done ? 'Undo' : 'Done';
            said.textContent = done ? 'Marked as done.' : '';
            last = { at: Date.now(), button: button, x: e.clientX, y: e.clientY };
          })
          .catch(function () { said.textContent = 'No answer, so this may or may not be saved. Try again.'; })
          .then(function () { delete button.dataset.busy; });
      });
    })();
  `;

// ── Words ──

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const word = (n: number) => WORDS[n] ?? String(n);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** For one behind a name: no line ends between the number and its word. */
const unbroken = (n: number, one: string) => plural(n, one).replace(" ", "\u00a0");

/** "Thursday 25 December", with the year when it is another one than the owner's today. */
function nameOf(day: string, now: string, weekday: "long" | undefined): string {
  const year = day.slice(0, 4) === now.slice(0, 4) ? undefined : "numeric";
  return new Intl.DateTimeFormat("en-GB", { weekday, day: "numeric", month: "long", year, timeZone: "UTC" }).format(Date.parse(day)).replace(",", "");
}

function sentence({ saves, news, drafts }: Day): string {
  const saved = saves ? saves.also.length + (saves.lead ? 1 : 0) : 0;
  const [fresh, told, waiting] = [news?.fresh.length ?? 0, news?.told.length ?? 0, (drafts ?? []).reduce((n, d) => n + d.drafts, 0)];
  const stories = [...(fresh ? [plural(fresh, "new story", "new stories")] : []), ...(told ? [`${fresh ? told : plural(told, "story", "stories")} from earlier days`] : [])];
  return [
    saved && `You saved ${word(saved)} ${saved === 1 ? "thing" : "things"}.`,
    stories.length > 0 && `X gave ${stories.join(" and ")}.`,
    waiting && `${capital(word(waiting))} ${waiting === 1 ? "draft waits" : "drafts wait"} for you.`,
  ].filter(Boolean).join(" ");
}

// ── Parts ──

const dayHref = (day: string, { bot }: DayPlace) => `/?day=${day}${bot === undefined ? "" : `&bot=${encodeURIComponent(bot)}`}`;

function heading(day: Day, title: string, place: DayPlace): string {
  const href = (to: string) => escAttr(dayHref(to, place));
  const said = sentence(day);
  return `<div class="day-top">
      <div>
        <h1>${escHtml(title)}</h1>
        ${said && `<p class="day-sum">${escHtml(said)}</p>`}
      </div>
      <nav class="day-links" aria-label="Other days">
        <a rel="prev" href="${href(day.previous)}">← ${escHtml(nameOf(day.previous, day.now, "long"))}</a>
        ${day.next ? `<a rel="next" href="${href(day.next.day)}">${escHtml(day.next.today ? "Today so far" : nameOf(day.next.day, day.now, "long"))} →</a>` : ""}
      </nav>
    </div>`;
}

/** Text from outside: a right-to-left one in it turns no words around it. */
const apart = (text: string) => `<bdi>${escHtml(text)}</bdi>`;

const note = (text: string) => `<p class="day-note">${escHtml(text)}</p>`;

const link = (href: string | null, text: string, label?: string) => linkHtml(href, escHtml(text), label);

function linkHtml(href: string | null, html: string, label?: string): string {
  return href ? `<a href="${escAttr(href)}"${label ? ` aria-label="${escAttr(label)}"` : ""}>${html}</a>` : html;
}

function savesHtml(day: Day, place: DayPlace, quiet: DayShelf | null): string {
  const { saves } = day;
  if (!saves) return note("What was saved on this day could not be read.");
  if (!saves.lead && saves.also.length === 0 && !quiet) return note("Nothing was saved on this day.");
  const rest = saves.also.length === 0 ? "" : `<section>
      <h2>${saves.lead ? "Also saved" : "Saved"}</h2>
      <div class="day-cards">${saves.also.map((s) => card(s, place)).join("")}</div>
    </section>`;
  return (saves.lead ? leadHtml(saves.lead, day, place) : quiet ? quietHtml(quiet, day, place) : "") + rest;
}

const savedOn = ({ saved }: DayShelf, { now }: Day) => nameOf(saved, now, undefined);

function quietHtml(shelf: DayShelf, day: Day, { wiki }: DayPlace): string {
  const why = day.saves?.also.length ? "One from the shelf" : "A quiet day, so one from the shelf";
  return `<section class="day-lead${shelf.slide ? "" : " day-lead-bare"}">
      ${slideHtml(shelf, true)}
      <div>
        <p class="day-kick"><b>${why}</b> · saved ${savedOn(shelf, day)}</p>
        <h2>${link(crossWikiHref(wiki, shelf.relPath), shelf.title)}</h2>
        <p>${escHtml(shelf.text)}</p>
        ${shelf.because === null ? "" : `<p class="day-meta">Picked because of ${day.today ? "today's" : "this day's"} news: ${apart(shelf.because)}</p>`}
      </div>
    </section>`;
}

function shelfHtml(shelf: DayShelf | null, day: Day, { wiki }: DayPlace): string {
  return !shelf ? "" : `<section>
      <h2>From the shelf</h2>
      <p class="day-meta">Saved ${savedOn(shelf, day)}. An older page close to the one at the top.</p>
      ${slideHtml(shelf, false)}
      <h3>${link(crossWikiHref(wiki, shelf.relPath), shelf.title)}</h3>
      <p>${escHtml(shelf.text)}</p>
    </section>`;
}

function followsHtml({ follows, now }: Day, { wiki }: DayPlace): string {
  if (!follows) return "";
  const most = Math.max(1, ...follows.themes.map((t) => Math.max(t.week, t.normal)));
  const percent = (n: number) => `${((n / most) * 100).toFixed(1)}%`;
  return `<section>
      <h2>What you follow</h2>
      <p class="day-meta">New pages in the 7 days up to ${nameOf(follows.upTo, now, undefined)}. The mark is a normal week for that theme.</p>
      <ul class="day-follows">${follows.themes.map(({ id, name, week, normal, isNew }) => `<li>
        <span>${link(effortUrl(wiki, id), name)}${isNew ? " (new)" : ""}</span> <b>${week}</b>
        <div class="day-bar" role="img" aria-label="${normal === 0 ? "There is no normal week to compare with." : `A normal week has ${plural(+normal.toFixed(1), "new page")}.`}"><i style="width: ${percent(week)}"></i>${normal === 0 ? "" : `<u style="left: ${percent(normal)}"></u>`}</div>
      </li>`).join("")}</ul>
    </section>`;
}

function needsHtml({ needs }: Day, { wiki }: DayPlace): string {
  return needs.length === 0 ? "" : `<section>
      <h2>Where the wiki needs you</h2>
      <ul>${needs.map(({ title, to, sources }) => `<li>${link("theme" in to ? effortUrl(wiki, to.theme) : crossWikiHref(wiki, to.relPath), title)}${sources === 0 ? "" : ` · ${unbroken(sources, "source")}`}</li>`).join("")}</ul>
    </section>`;
}

const titleHref = ({ relPath, url }: DaySave, { wiki }: DayPlace) => (relPath === null ? url : crossWikiHref(wiki, relPath));

function leadHtml(save: DaySave, { timeZone }: Day, place: DayPlace): string {
  const from = siteOf(save.url);
  const at = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(save.savedAt);
  return `<section class="day-lead${save.slide ? "" : " day-lead-bare"}">
      ${slideHtml(save, true)}
      <div>
        <h2>${link(titleHref(save, place), save.title)}</h2>
        ${save.text && `<p>${escHtml(save.text)}</p>`}
        <p class="day-meta">${from ? `${escHtml(from)} · ` : ""}saved ${at}${save.url ? ` · ${link(save.url, "Source", `Source on ${from}`)}` : ""}</p>
      </div>
    </section>`;
}

const NO_PAGE = { waiting: "no wiki page yet", gone: "its wiki page cannot be read here" };

function card(save: DaySave, place: DayPlace): string {
  return `<article>
        ${slideHtml(save, false)}
        <h3>${link(titleHref(save, place), save.title)}</h3>
        ${save.text && `<p>${escHtml(save.text)}</p>`}
        ${save.noPage ? `<p class="day-meta">${NO_PAGE[save.noPage]}</p>` : ""}
      </article>`;
}

function slideHtml({ slide, title }: Pick<DaySave, "slide" | "title">, lead: boolean): string {
  if (!slide) return "";
  const at = `Slide at ${formatDuration(slide.second)}`;
  const img = `<img src="${escAttr(slide.picture)}" alt="${escAttr(`${at} from ${title}`)}"${lead ? "" : ' loading="lazy"'}>`;
  return `<a class="day-slide" href="${escAttr(slide.watch)}"${lead ? "" : ` title="${at}"`}>${img}${lead ? `<span>${at}</span>` : ""}</a>`;
}

const SITES: Record<string, string> = { "youtube.com": "YouTube", "youtu.be": "YouTube", "vimeo.com": "Vimeo", "tiktok.com": "TikTok", "x.com": "X" };

function siteOf(url: string | null): string {
  const host = url ? new URL(url).hostname.replace(/^(?:www|m)\./, "") : "";
  return SITES[host] ?? host;
}

function newsHtml({ news, newsKeptDays, alerts }: Day): string {
  const { unlisted, sentUnread } = alerts;
  const more = (news?.fresh.length ?? 0) + (news?.told.length ?? 0) + (news?.anthropic.length ?? 0) > 0 ? "more " : "";
  return [
    news ? storiesHtml(news) + anthropicHtml(news) : note("The news of this day could not be read."),
    newsKeptDays === null ? "" : note(`News is kept for ${plural(newsKeptDays, "day")}.`),
    sentUnread ? news && note("Other alerts of this day could not be read.")
      : unlisted > 0 && note(`${plural(unlisted, `${more}alert`)} went out on this day and ${unlisted === 1 ? "is" : "are"} not listed here.`),
  ].filter(Boolean).join("");
}

const list = (items: readonly string[]) => `<ul class="day-list">${items.join("")}</ul>`;
const fold = (name: string, items: readonly string[]) => (items.length === 0 ? "" : `<details><summary>${name}</summary>${list(items)}</details>`);
/** The first ten, and the rest in a fold. */
const tenOf = (items: readonly string[], more: (n: number) => string) =>
  (items.length === 0 ? "" : list(items.slice(0, MAX_LINES))) + fold(more(items.length - MAX_LINES), items.slice(MAX_LINES));

function storiesHtml({ fresh, told, compared }: DayNews): string {
  if (fresh.length + told.length === 0) return "";
  return `<section>
      <h2>From X</h2>
      ${compared ? "" : `<p class="day-meta">The headlines were not compared, so a story can stand twice here, or stand as new though it is not.</p>`}
      ${tenOf(fresh.map(story), (n) => plural(n, "more new story", "more new stories"))}
      ${fold(`${plural(told.length, "story", "stories")} from earlier days`, told.map(story))}
    </section>`;
}

function anthropicHtml({ anthropic }: DayNews): string {
  if (anthropic.length === 0) return "";
  return `<section>
      <h2>From Anthropic</h2>
      ${tenOf(anthropic.map((a) => `<li>${linkHtml(a.url, docsName(a.headline, a.url))}</li>`), (n) => `${n} more from Anthropic`)}
    </section>`;
}

function story({ headline, url, posts, accounts }: DayStory): string {
  const under = [...(posts > 1 ? [`${posts} posts`] : []), ...(accounts.length > 0 ? [accounts.map((a) => `@${a}`).join(", ")] : [])].join(" · ");
  return `<li>${link(url, headline)}${under && `<small>${escHtml(under)}</small>`}</li>`;
}

/** As HTML. A page of the docs is often called just «Overview», so its place in the docs goes with it. */
function docsName(headline: string, url: string | null): string {
  const path = /^https?:\/\/[^/?#]+\/docs\/([^?#]+)/i.exec(url ?? "")?.[1];
  if (!path || headline.split(/\s+/).length > 2) return apart(headline);
  const parts = path.split("/").map((p) => p.replace(/\.(?:mdx?|html?)$/i, "")).filter(Boolean);
  if (/^[a-z]{2}(?:-[a-z]{2})?$/i.test(parts[0] ?? "")) parts.shift();
  if (parts.at(-1)?.toLowerCase() === "index") parts.pop();
  return parts.length > 0 ? `Docs page «${apart(headline)}», ${apart(parts.slice(-2).map(decoded).join("/"))}` : apart(headline);
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

function waitsHtml({ drafts, alerts, cameToday, now }: Day, place: DayPlace): string {
  const { urgent, mails, others, failedRuns, heldUnread, sentUnread, doneUnread } = alerts;
  const mail = ({ sender, text, ref }: DayMail, before = "") => ({
    html: `<span id="${ref}">${before}${sender && `<b>${apart(sender)}.</b> `}${apart(text)}</span>
        <button type="button" class="day-done" data-ref="${ref}" aria-describedby="${ref}">Done</button><small role="status"></small>`,
  });
  const line = cameToday ? cameHtml(cameToday, dayHref(now, place)) : "";
  const mailsUnread = heldUnread || sentUnread;
  const faults = [
    ...(mailsUnread ? [`${heldUnread && sentUnread ? "The" : "Some of the"} mails of ${cameToday ? "yesterday and today" : "this day"} could not be read.`] : []),
    ...(doneUnread && (line || urgent.length + mails.length + others.length > 0) ? ["What you have marked as done could not be read, so it stands here too."] : []),
  ];
  const urgentOnes = urgent.map((m) => mail(m, `<b class="day-urgent">Urgent.</b> `));
  const waiting = !drafts ? ["The drafts that wait could not be read."] : drafts.length === 0 ? [] : [draftsHtml(drafts, place.owner)];
  const rest = [
    ...mails.map((m) => mail(m)),
    ...others.map(({ from, text, ref }) => mail({ sender: from, text, ref })),
    ...(failedRuns === 0 ? [] : [`${plural(failedRuns, "mail")} about failed test runs.`]),
  ];
  // Where something is said of today, the rows of yesterday stand apart from it, or they are taken for today's.
  const [first, ofYesterday] = cameToday && (line || mailsUnread)
    ? [[...(line ? [line] : []), ...faults, ...waiting], [...urgentOnes, ...rest]]
    : [[...faults, ...urgentOnes, ...waiting, ...rest], []];
  const points = (items: typeof rest) => `<ul class="day-waits">${items.map((i) => (typeof i === "string" ? `<li>${i}</li>` : `<li class="day-mail">${i.html}</li>`)).join("")}</ul>`;
  return first.length === 0 ? "" : `<section class="day-first">
      <h2>Waits for you</h2>
      ${points(first)}${ofYesterday.length === 0 ? "" : `
      <h3 class="day-from">From yesterday</h3>
      ${points(ofYesterday)}`}
    </section>`;
}

/** What waits from today, or "" when nothing does: «2 urgent mails, 2 other mails and 1 alert from today.» The link
 *  holds all of it: on a phone it is a block of its own, and a word after it would stand beside that block. */
function cameHtml({ urgent, mails, others }: CameToday, href: string): string {
  const counts = [
    ...(urgent === 0 ? [] : [`<b class="day-urgent">${plural(urgent, "urgent mail")}</b>`]),
    ...(mails === 0 ? [] : [plural(mails, urgent === 0 ? "mail" : "other mail")]),
    ...(others === 0 ? [] : [plural(others, "alert")]),
  ];
  return counts.length === 0 ? "" : linkHtml(href, `${[counts.slice(0, -1).join(", "), counts.at(-1)].filter(Boolean).join(" and ")} from today.`);
}

function draftsHtml(drafts: NonNullable<Day["drafts"]>, owner: string): string {
  const all = drafts.reduce((n, d) => n + d.drafts, 0);
  const names = drafts.slice(0, MAX_DRAFTS).map((d) => `«${apart(d.name)}»${d.drafts > 1 ? ` (${unbroken(d.drafts, "draft")})` : ""}`).join(", ");
  const more = drafts.length > MAX_DRAFTS ? ` and ${plural(drafts.length - MAX_DRAFTS, "other page")}` : "";
  return `<b>${plural(all, "wiki draft")} to say yes or no to.</b> ${names}${more}.<br><a href="${escAttr(`/wiki/gardener?bot=${encodeURIComponent(owner)}`)}">Open the drafts</a>`;
}

function muninnHtml({ failedRuns, lateWatchers }: Day): string {
  const runs = failedRuns === null ? "The failed runs could not be counted." : `${failedRuns === 0 ? "No run" : plural(failedRuns, "run")} failed in the last 24 hours.`;
  const late = lateWatchers === null ? "Whether a watcher is late could not be read."
    : lateWatchers > 0 && `${capital(word(lateWatchers))} ${lateWatchers === 1 ? "watcher is" : "watchers are"} late. <a href="/status#schedules-watchers">Open the watchers</a>`;
  return `<section>
      <h2>muninn itself</h2>
      <p class="day-muninn">${runs} <a href="/traces">Open the traces</a></p>
      ${late ? `<p class="day-muninn">${late}</p>` : ""}
    </section>`;
}

const STYLES = `
    .day { --serif: ui-serif, "New York", Georgia, "Times New Roman", serif; max-width: 1240px; margin: 0 auto; padding: 22px 24px 96px; font-size: 15px; line-height: 1.5; color: var(--text-secondary); overflow-wrap: anywhere; }
    .day a { color: var(--accent-light); }
    .day a:focus-visible, .day summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
    .day-top { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px 24px; flex-wrap: wrap; padding-bottom: 14px; margin-bottom: 24px; border-bottom: 2px solid var(--text-primary); }
    .day h1 { font: 600 32px/1.1 var(--serif); letter-spacing: -.01em; color: var(--text-primary); }
    .day-sum { margin-top: 6px; color: var(--text-muted); }
    .day-links { display: flex; flex-wrap: wrap; gap: 4px 20px; font-size: 14px; }
    .day-links a { text-decoration: none; }
    .day-links a:hover, .day h3 a:hover, .day-lead h2 a:hover, .day-list a:hover { text-decoration: underline; text-underline-offset: 3px; }
    .day-beside { border-top: 1px solid var(--border-secondary); margin-top: 30px; padding-top: 12px; }
    .day section:not(:first-of-type) { margin-top: 30px; padding-top: 12px; border-top: 1px solid var(--border-secondary); }
    .day h2 { font: 600 18px/1.3 var(--serif); color: var(--text-primary); }
    .day-lead { display: grid; grid-template-columns: minmax(0, 1.42fr) minmax(0, 1fr); gap: 26px; align-items: start; }
    .day-lead-bare { grid-template-columns: minmax(0, 640px); }
    .day .day-lead h2 { font-size: 24px; line-height: 1.2; letter-spacing: -.01em; margin-bottom: 10px; }
    .day h2 a, .day h3 a { color: inherit; text-decoration: none; }
    .day .day-kick { font-size: 12px; color: var(--text-muted); margin-bottom: 6px; }
    .day-kick b { font-weight: 600; color: var(--accent-light); }
    .day-lead p { font-size: 16px; line-height: 1.55; }
    .day p.day-meta { font-size: 13px; line-height: 1.5; color: var(--text-muted); margin-top: 8px; }
    .day-slide { display: block; text-decoration: none; }
    .day-slide img { display: block; width: 100%; aspect-ratio: 16 / 9; object-fit: contain; border-radius: 8px; background: var(--bg-surface); outline: 1px solid var(--border-primary); outline-offset: -1px; font-size: 13px; color: var(--text-muted); }
    .day-slide span { display: block; margin-top: 5px; font-size: 12px; color: var(--text-muted); }
    /* As many in a row as leaves each 244 px: beside the column that is three from 1180 px. */
    .day-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(244px, 1fr)); gap: 24px 22px; margin-top: 14px; }
    .day h3 { font: 600 16px/1.3 var(--serif); color: var(--text-primary); margin: 8px 0 5px; }
    .day-cards p { font-size: 14px; }
    .day ul { list-style: none; margin-top: 6px; }
    .day-list { columns: 2; column-gap: 32px; }
    .day-list li { break-inside: avoid; padding: 10px 0; border-bottom: 1px solid var(--border-primary); font-size: 14px; line-height: 1.45; }
    .day .day-list a { color: var(--text-secondary); text-decoration: none; }
    .day-list small { display: block; margin-top: 3px; font-size: 12px; color: var(--text-muted); }
    .day summary { padding: 11px 0; cursor: pointer; font-size: 14px; color: var(--accent-light); }
    .day-beside { font-size: 14px; }
    .day-beside li { padding: 8px 0; }
    .day-beside ul:not(.day-follows) li + li { border-top: 1px solid var(--border-primary); }
    .day-beside .day-slide { margin-top: 10px; }
    .day .day-follows li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 5px 10px; line-height: 1.35; }
    .day-follows b { font-weight: 600; font-variant-numeric: tabular-nums; color: var(--text-primary); }
    .day-bar { grid-column: 1 / -1; position: relative; height: 8px; border-radius: 4px; background: var(--border-primary); }
    .day-bar i { position: absolute; inset: 0 auto 0 0; border-radius: 4px; background: var(--accent); }
    .day-bar u { position: absolute; top: -3px; bottom: -3px; width: 2px; margin-left: -1px; background: var(--text-primary); }
    .day-waits b { color: var(--text-primary); font-weight: 600; }
    .day-waits .day-urgent { color: var(--ink-error); }
    .day .day-from { font: inherit; font-size: 13px; color: var(--text-muted); margin: 14px 0 0; }
    .day-mail { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0 12px; align-items: start; }
    .day-done { font: inherit; font-size: 12px; line-height: 19px; padding: 0 8px; border: 1px solid var(--border-secondary); border-radius: 6px; background: none; color: var(--text-muted); cursor: pointer; }
    .day-done:hover { color: var(--text-primary); border-color: var(--text-muted); }
    .day-done:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
    .day-mail small { grid-column: 1; font-size: 13px; color: var(--text-muted); }
    .day-gone > span { display: none; }
    .day-gone small { grid-row: 1; }
    .day-muninn { margin-top: 6px; }
    .day-note { margin: 24px 0; color: var(--text-muted); }
    @media (min-width: 1000px) {
      .day { display: grid; grid-template-columns: minmax(0, 1fr) 312px; gap: 0 44px; align-items: start; }
      .day-top { grid-column: 1 / -1; }
      .day-beside { border-top: 0; margin-top: 0; padding-top: 0; }
    }
    @media (max-width: 720px) {
      .day { display: flex; flex-direction: column; padding: 16px 16px 72px; }
      /* What waits stands right after the lead, not below the news. */
      .day-main, .day-beside { display: contents; }
      .day-main > *, .day-beside > * { order: 2; }
      .day-main > :is(.day-lead, .day-note:first-child) { order: 0; }
      .day-beside > .day-first { order: 1; }
      .day section:not(.day-lead) { margin-top: 30px; padding-top: 12px; border-top: 1px solid var(--border-secondary); }
      .day h1 { font-size: 26px; }
      .day .day-lead, .day-cards { grid-template-columns: minmax(0, 1fr); }
      .day .day-lead { gap: 12px; }
      .day-list { columns: auto; }
      .day a:not(.day-slide) { display: inline-block; align-content: center; min-height: 44px; }
      .day summary, .day-done { min-height: 44px; }
      .day-done { padding: 0 14px; }
      .day-mail { align-items: center; }
      .day .day-follows li { align-items: center; }
    }
`;
