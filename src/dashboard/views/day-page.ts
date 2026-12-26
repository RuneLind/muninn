/** The front page for a day (`/`), drawn on the server from what `src/today/day.ts` put together. */
import { hasNoNews, type Day, type DayNews, type DaySave, type DayStory } from "../../today/day.ts";
import { escAttr, escHtml, escJsonScript } from "../../utils/escape-html.ts";
import { formatDuration } from "../../youtube/discover.ts";
import { DASHBOARD_SECTIONS } from "./components/section-tabs.ts";
import { renderNav, SHARED_STYLES } from "./shared-styles.ts";

const MAX_STORIES = 10;
const MAX_DRAFTS = 8;

export interface DayPlace {
  /** The wiki's name in the reader. */
  wiki: string;
  /** The bot asked for with `?bot=`, kept in the links to other days. */
  bot?: string;
}

export function renderDayPage(day: Day, place: DayPlace): string {
  const title = nameOf(day.day, day.today);
  return `<!DOCTYPE html>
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
  ${renderNav("today", { day: true })}
  <main class="day">
    ${heading(day, title, place)}
    ${savesHtml(day, place)}
    ${newsHtml(day)}
    ${waitsHtml(day)}
    ${muninnHtml(day)}
  </main>
  <script>${keyScript}</script>
</body>
</html>`;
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

const keyScript = `
    document.addEventListener('keydown', function (e) {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable], [role="menu"]')) return;
      var rel = e.key === 'ArrowLeft' ? 'prev' : e.key === 'ArrowRight' ? 'next' : null;
      var link = rel && document.querySelector('.day-links a[rel="' + rel + '"]');
      if (link) link.click();
    });
  `;

// ── Words ──

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const word = (n: number) => WORDS[n] ?? String(n);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Thursday 25 December", with the year when it is another one than now. */
function nameOf(day: string, soFar = false): string {
  const year = day.slice(0, 4) === String(new Date().getFullYear()) ? undefined : "numeric";
  const name = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year, timeZone: "UTC" }).format(Date.parse(day)).replace(",", "");
  return soFar ? `${name}, so far` : name;
}

function sentence({ saves, news, drafts }: Day): string {
  const saved = saves ? saves.also.length + (saves.lead ? 1 : 0) : 0;
  const [fresh, told, waiting] = [news?.fresh.length ?? 0, news?.told.length ?? 0, drafts?.length ?? 0];
  const stories = [...(fresh ? [count(fresh, "new story", "new stories")] : []), ...(told ? [`${fresh ? told : count(told, "story", "stories")} from earlier days`] : [])];
  return [
    saved && `You saved ${word(saved)} ${saved === 1 ? "thing" : "things"}.`,
    stories.length > 0 && `X gave ${stories.join(" and ")}.`,
    waiting && `${capital(word(waiting))} ${waiting === 1 ? "draft waits" : "drafts wait"} for you.`,
  ].filter(Boolean).join(" ");
}

// ── Parts ──

function heading(day: Day, title: string, { bot }: DayPlace): string {
  const href = (to: string) => escAttr(`/?day=${to}${bot === undefined ? "" : `&bot=${encodeURIComponent(bot)}`}`);
  const said = sentence(day);
  return `<div class="day-top">
      <div>
        <h1>${escHtml(title)}</h1>
        ${said && `<p class="day-sum">${escHtml(said)}</p>`}
      </div>
      <nav class="day-links" aria-label="Other days">
        <a rel="prev" href="${href(day.previous)}">← ${escHtml(nameOf(day.previous))}</a>
        ${day.next ? `<a rel="next" href="${href(day.next.day)}">${escHtml(day.next.today ? "Today so far" : nameOf(day.next.day))} →</a>` : ""}
      </nav>
    </div>`;
}

const note = (text: string) => `<p class="day-note">${escHtml(text)}</p>`;

function link(href: string | null, text: string, label?: string): string {
  return href ? `<a href="${escAttr(href)}"${label ? ` aria-label="${escAttr(label)}"` : ""}>${escHtml(text)}</a>` : escHtml(text);
}

function savesHtml(day: Day, place: DayPlace): string {
  const { saves, news, newsKeptDays } = day;
  if (!saves) return note("What was saved on this day could not be read.");
  if (!saves.lead && saves.also.length === 0) {
    if (!news || !hasNoNews(news)) return "";
    return note(newsKeptDays === null ? "Nothing was saved or sent on this day." : "Nothing was saved on this day.");
  }
  const rest = saves.also.length === 0 ? "" : `<section>
      <h2>${saves.lead ? "Also saved" : "Saved"}</h2>
      <div class="day-cards">${saves.also.map((s) => card(s, place)).join("")}</div>
    </section>`;
  return (saves.lead ? leadHtml(saves.lead, day, place) : "") + rest;
}

const titleHref = ({ relPath, url }: DaySave, { wiki }: DayPlace) =>
  relPath === null ? url : `/wiki?wiki=${encodeURIComponent(wiki)}&relPath=${encodeURIComponent(relPath)}`;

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

function slideHtml({ slide, title }: DaySave, lead: boolean): string {
  if (!slide) return "";
  const at = `Slide at ${formatDuration(slide.second)}`;
  const alt = slide.headline ? `Slide: ${slide.headline}` : `Slide from ${title}`;
  const img = `<img src="${escAttr(slide.picture)}" alt="${escAttr(alt)}"${lead ? "" : ' loading="lazy"'}>`;
  return `<a class="day-slide" href="${escAttr(slide.watch)}"${lead ? "" : ` title="${at}"`}>${img}${lead ? `<span>${at}</span>` : ""}</a>`;
}

const SITES: Record<string, string> = { "youtube.com": "YouTube", "youtu.be": "YouTube", "vimeo.com": "Vimeo", "tiktok.com": "TikTok", "x.com": "X" };

function siteOf(url: string | null): string {
  const host = url ? new URL(url).hostname.replace(/^(?:www|m)\./, "") : "";
  return SITES[host] ?? host;
}

function newsHtml({ news, newsKeptDays }: Day): string {
  if (!news) return note("The news and the mails of this day could not be read.");
  if (newsKeptDays !== null) return note(`News is kept for ${count(newsKeptDays, "day")}.`);
  return storiesHtml(news) + (news.anthropic.length === 0 ? "" : `<section>
      <h2>From Anthropic</h2>
      <ul class="day-list">${news.anthropic.map((a) => `<li>${link(a.url, docsName(a.headline, a.url))}</li>`).join("")}</ul>
    </section>`);
}

function storiesHtml({ fresh, told }: DayNews): string {
  if (fresh.length + told.length === 0) return "";
  const list = (stories: readonly DayStory[]) => `<ul class="day-list">${stories.map(story).join("")}</ul>`;
  const fold = (name: string, stories: readonly DayStory[]) => (stories.length === 0 ? "" : `<details><summary>${name}</summary>${list(stories)}</details>`);
  const more = fresh.slice(MAX_STORIES);
  return `<section>
      <h2>From X</h2>
      ${fresh.length > 0 ? list(fresh.slice(0, MAX_STORIES)) : ""}
      ${fold(count(more.length, "more new story", "more new stories"), more)}
      ${fold(`${count(told.length, "story", "stories")} from earlier days`, told)}
    </section>`;
}

function story({ headline, url, posts, accounts }: DayStory): string {
  const under = [...(posts > 1 ? [`${posts} posts`] : []), ...(accounts.length > 0 ? [accounts.map((a) => `@${a}`).join(", ")] : [])].join(" · ");
  return `<li>${link(url, headline)}${under && `<small>${escHtml(under)}</small>`}</li>`;
}

/** A page of the docs is often called just «Overview», so its place in the docs goes with it. */
function docsName(headline: string, url: string | null): string {
  const path = /^https?:\/\/[^/]*\/docs\/([^?#]+)/.exec(url ?? "")?.[1]?.replace(/^[a-z]{2}\//, "").split("/").slice(0, -1).slice(-2).join("/");
  return path && headline.split(/\s+/).length <= 2 ? `Docs page «${headline}», under ${path}` : headline;
}

function waitsHtml({ drafts, news }: Day): string {
  const items: string[] = [];
  if (!drafts) items.push("The drafts that wait could not be read.");
  else if (drafts.length > 0) {
    const names = drafts.slice(0, MAX_DRAFTS).map((d) => `«${escHtml(d)}»`).join(", ");
    const more = drafts.length > MAX_DRAFTS ? ` and ${drafts.length - MAX_DRAFTS} more` : "";
    items.push(`<b>${count(drafts.length, "wiki draft")} to say yes or no to.</b> ${names}${more}. <a href="/wiki/gardener">Open the drafts</a>`);
  }
  for (const { sender, subject } of news?.mails ?? []) items.push(`${sender && `<b>${escHtml(sender)}.</b> `}${escHtml(subject)}`);
  if (news?.failedRuns) items.push(`${count(news.failedRuns, "mail")} about failed test runs.`);
  return items.length === 0 ? "" : `<section>
      <h2>Waits for you</h2>
      <ul class="day-waits">${items.map((i) => `<li>${i}</li>`).join("")}</ul>
    </section>`;
}

function muninnHtml({ problems }: Day): string {
  const said = problems === null ? "The state of muninn could not be read." : problems === 0 ? "Everything ran in the last 24 hours." : `${count(problems, "thing")} ${problems === 1 ? "needs" : "need"} a look now.`;
  return `<section>
      <h2>muninn itself</h2>
      <p class="day-muninn">${said} <a href="/status">Open the status page</a></p>
    </section>`;
}

const STYLES = `
    .day { --serif: ui-serif, "New York", Georgia, "Times New Roman", serif; max-width: 1080px; margin: 0 auto; padding: 22px 24px 96px; font-size: 15px; line-height: 1.5; color: var(--text-secondary); }
    .day a { color: var(--accent-light); overflow-wrap: anywhere; }
    .day a:focus-visible, .day summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
    .day-top { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px 24px; flex-wrap: wrap; padding-bottom: 14px; margin-bottom: 24px; border-bottom: 2px solid var(--text-primary); }
    .day h1 { font: 600 32px/1.1 var(--serif); letter-spacing: -.01em; color: var(--text-primary); }
    .day-sum { margin-top: 6px; color: var(--text-muted); }
    .day-links { display: flex; flex-wrap: wrap; gap: 4px 20px; font-size: 14px; }
    .day-links a { text-decoration: none; }
    .day-links a:hover, .day h3 a:hover, .day-lead h2 a:hover, .day-list a:hover { text-decoration: underline; text-underline-offset: 3px; }
    .day section + section { margin-top: 30px; padding-top: 12px; border-top: 1px solid var(--border-secondary); }
    .day h2 { font: 600 18px/1.3 var(--serif); color: var(--text-primary); }
    .day-lead { display: grid; grid-template-columns: minmax(0, 1.42fr) minmax(0, 1fr); gap: 26px; align-items: start; }
    .day-lead-bare { grid-template-columns: minmax(0, 640px); }
    .day .day-lead h2 { font-size: 24px; line-height: 1.2; letter-spacing: -.01em; margin-bottom: 10px; }
    .day h2 a, .day h3 a { color: inherit; text-decoration: none; }
    .day-lead p { font-size: 16px; line-height: 1.55; }
    .day p.day-meta { font-size: 13px; line-height: 1.5; color: var(--text-muted); margin-top: 8px; }
    .day-slide { display: block; text-decoration: none; }
    .day-slide img { display: block; width: 100%; aspect-ratio: 16 / 9; object-fit: contain; border-radius: 8px; background: var(--bg-surface); outline: 1px solid var(--border-primary); outline-offset: -1px; font-size: 13px; color: var(--text-muted); }
    .day-slide span { display: block; margin-top: 5px; font-size: 12px; color: var(--text-muted); }
    .day-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px 22px; margin-top: 14px; }
    .day h3 { font: 600 16px/1.3 var(--serif); color: var(--text-primary); margin: 8px 0 5px; }
    .day-cards p { font-size: 14px; }
    .day ul { list-style: none; margin-top: 6px; }
    .day-list { columns: 2; column-gap: 32px; }
    .day-list li { break-inside: avoid; padding: 10px 0; border-bottom: 1px solid var(--border-primary); font-size: 14px; line-height: 1.45; }
    .day .day-list a { color: var(--text-secondary); text-decoration: none; }
    .day-list small { display: block; margin-top: 3px; font-size: 12px; color: var(--text-muted); }
    .day summary { padding: 11px 0; cursor: pointer; font-size: 14px; color: var(--accent-light); }
    .day-waits li { padding: 8px 0; overflow-wrap: anywhere; }
    .day-waits b { color: var(--text-primary); font-weight: 600; }
    .day-muninn { margin-top: 6px; }
    .day-note { margin: 24px 0; color: var(--text-muted); }
    @media (max-width: 720px) {
      header, .header-left { flex-wrap: wrap; gap: 8px; }
      header { padding: 10px 16px; }
      .day { padding: 16px 16px 72px; }
      .day h1 { font-size: 26px; }
      .day .day-lead, .day-cards { grid-template-columns: minmax(0, 1fr); }
      .day .day-lead { gap: 12px; }
      .day-list { columns: 1; }
      .day a:not(.day-slide) { display: inline-flex; align-items: center; min-height: 44px; }
      .day summary { min-height: 44px; }
    }
`;
