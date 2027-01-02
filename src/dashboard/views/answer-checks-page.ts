import type { FailedReason, LeftOutReason } from "../../answer-sources/check.ts";
import { MAX_CHECKED_CLAIMS } from "../../answer-sources/limits.ts";
import { auditingEnabled } from "../../auth/audit.ts";
import { authMode } from "../../auth/policy.ts";
import { resolveServingProfile, type MuninnProfile } from "../../config.ts";
import { escJsonScript } from "../../utils/escape-html.ts";
import { answerChecksLabel } from "./components/site-nav.ts";
import { summaryTilesScript } from "./components/summary-tiles.ts";
import { PAGE_TITLE, SECTION_TITLE, SHARED_STYLES, renderNav } from "./shared-styles.ts";

export const ANSWER_CHECK_DAYS = [7, 14, 30] as const;

/** `queue`: no place in the queue. `done`: made, so it has no reason. */
type Reasons = Record<FailedReason | LeftOutReason | "queue" | "done", string>;

const MARK_NAMES = {
  nb: { full: "Siden sier alt", half: "Siden sier en del", red: "Passer ikke med siden", none: "Fant ingen kilde", opens: "Åpner bare en liste", unchecked: "Ikke sjekket" },
  en: { full: "The page says all of it", half: "The page says a part", red: "Does not match the page", none: "Found no source", opens: "Only opens a list", unchecked: "Not checked" },
};

/** The text under the marks. In a pair, the first is for the number 1; what stands between `**` is bold. */
type Second = { how: string } & Record<"without" | "mark" | "all" | "older", [one: string, more: string]>;

const TEXTS = {
  nb: {
    intro: "Svarene i chatten blir sjekket mot wikien etter at de er vist. Her ser du hvordan det går.",
    off: "Sjekken er av nå: ingen bot sjekker svarene sine mot wikien.",
    wasOn: "Tallene under er fra da den var på.",
    noText: "«Ingen wikitekst å sjekke mot» betyr som regel at svaret ikke lenker til noen side boten har lest, men det kan også være at lenken mangler relPath, at siden ikke er Markdown eller ikke kan sendes til modellen, eller at boten ikke fikk noen hel linje fra siden, for eksempel fordi den er svært lang.",
    period: "Periode",
    days: "dager",
    checks: "Sjekker",
    failed: "Feilet",
    leftOut: "Utelatt",
    time: "Median tid hos modellen",
    slowest: "tregeste",
    withRed: "Svar med rødt merke",
    long: `Svar med over ${MAX_CHECKED_CLAIMS} påstander`,
    longSub: "resten er ikke sjekket",
    second: {
      how: "Sjekken leser to ganger: først finner den stedet, så sammenligner den ordene i påstanden med det.",
      without: ["For **{n} av {of}** påstand ble ordene ikke sammenlignet.", "For **{n} av {of}** påstander ble ordene ikke sammenlignet."],
      mark: [`Den står som «${MARK_NAMES.nb.half}», også når siden kan si alt.`, `De står som «${MARK_NAMES.nb.half}», også når siden kan si alt.`],
      all: ["Ordene ble sammenlignet for **{n}** påstand.", "Ordene ble sammenlignet for alle **{n}** påstandene."],
      older: ["{n} eldre påstand er ikke talt med.", "{n} eldre påstander er ikke talt med."],
    } satisfies Second,
    outcomes: "Hvordan det gikk",
    marks: "Merker",
    reasons: {
      done: "Sjekket",
      queue: "Feilet: køen var full",
      first_call: "Feilet: modellen svarte ikke brukbart",
      time_up: "Feilet: tiden gikk ut",
      internal: "Feilet: en feil hos oss",
      other_source: "Utelatt: svaret brukte en annen kilde",
      no_wiki_text: "Utelatt: ingen wikitekst å sjekke mot",
    } satisfies Reasons,
    markNames: MARK_NAMES.nb,
    reds: "Røde merker",
    redsNone: "Ingen røde merker i perioden.",
    newest: "Viser de nyeste",
    of: "av",
    claim: "Svaret sier",
    sentence: "Siden sier",
    open: "Vis spørsmål og svar",
    close: "Skjul",
    earlier: "Spørsmålet før",
    question: "Spørsmålet",
    answer: "Hele svaret",
    gone: "Denne meldingen er slettet.",
    answerGone: "Svaret er slettet.",
    failedRead: "Kunne ikke hente tallene.",
    failedOne: "Kunne ikke hente svaret.",
    loading: "Henter …",
  },
  en: {
    intro: "Chat answers are checked against the wiki after they are shown. This page says how that goes.",
    off: "The check is off now: no bot checks its answers against the wiki.",
    wasOn: "The numbers below are from when it was on.",
    noText: "“No wiki text to check against” usually means that the answer links to no page the bot read, but it can also be that the link has no relPath, that the page is not Markdown or may not be sent to the model, or that the bot got no whole line of the page, for example because it is very long.",
    period: "Period",
    days: "days",
    checks: "Checks",
    failed: "Failed",
    leftOut: "Left out",
    time: "Time at the model, median",
    slowest: "slowest",
    withRed: "Answers with a red mark",
    long: `Answers with over ${MAX_CHECKED_CLAIMS} claims`,
    longSub: "the rest is not checked",
    second: {
      how: "The check reads twice: first it finds the place, then it compares the words of the claim with it.",
      without: ["For **{n} of {of}** claim the words were not compared.", "For **{n} of {of}** claims the words were not compared."],
      mark: [`It counts as “${MARK_NAMES.en.half}”, also when the page may say all of it.`, `They count as “${MARK_NAMES.en.half}”, also when the page may say all of it.`],
      all: ["The words were compared for **{n}** claim.", "The words were compared for all **{n}** claims."],
      older: ["{n} older claim is not counted.", "{n} older claims are not counted."],
    } satisfies Second,
    outcomes: "How it went",
    marks: "Marks",
    reasons: {
      done: "Checked",
      queue: "Failed: the queue was full",
      first_call: "Failed: no usable reply from the model",
      time_up: "Failed: the time ran out",
      internal: "Failed: a fault of our own",
      other_source: "Left out: the answer used another source",
      no_wiki_text: "Left out: no wiki text to check against",
    } satisfies Reasons,
    markNames: MARK_NAMES.en,
    reds: "Red marks",
    redsNone: "No red marks in this period.",
    newest: "Showing the newest",
    of: "of",
    claim: "The answer says",
    sentence: "The page says",
    open: "Show question and answer",
    close: "Hide",
    earlier: "The question before",
    question: "The question",
    answer: "The whole answer",
    gone: "This message was deleted.",
    answerGone: "The answer was deleted.",
    failedRead: "The numbers could not be read.",
    failedOne: "The answer could not be read.",
    loading: "Loading …",
  },
};

const READS_LOGGED = { nb: "Å lese andres svar blir logget.", en: "Reading another person's answer is logged." };

/**
 * The page is a shell; its script fills it, with text only, never HTML from a row
 * (`tileHtml` escapes what stands in the strip).
 * `checked`: some bot's answers are checked now.
 */
export function renderAnswerChecksPage(checked: boolean, profile: MuninnProfile = resolveServingProfile()): string {
  const lang = profile === "nais" ? "nb" : "en";
  const t = TEXTS[lang];
  const title = answerChecksLabel(profile);
  const intro = checked ? `${t.intro} ${t.noText}` : `${t.off}<span id="acWasOn" hidden> ${t.wasOn} ${t.noText}</span>`;
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <title>Muninn - ${title}</title>
  <style>
    ${SHARED_STYLES}
    .ac-page { max-width: 1100px; margin: 0 auto; padding: 24px var(--phone-side, 20px) 60px; }
    .ac-page h2 { ${PAGE_TITLE} margin: 0 0 4px; }
    .ac-page h3 { ${SECTION_TITLE} margin: 0 0 10px; }
    .ac-intro { font-size: 13px; line-height: 1.5; color: var(--text-muted); margin: 0 0 14px; max-width: 70ch; }
    .ac-period { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text-muted); }
    .ac-period button, .ac-red button {
      font: inherit; font-size: 12.5px; color: var(--text-primary); background: var(--bg-panel);
      border: 1px solid var(--border-secondary); border-radius: 6px; padding: 4px 11px; cursor: pointer;
    }
    .ac-period button[aria-pressed="true"] { background: var(--accent-hover); border-color: var(--accent-hover); color: var(--on-accent); }
    .ac-page button:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; }
    .ac-tables { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr)); gap: 16px; margin-bottom: 28px; }
    .ac-tables section { background: var(--bg-panel); border: 1px solid var(--border-primary); border-radius: 10px; padding: 14px 16px; }
    .ac-tables table { width: 100%; border-collapse: collapse; font-size: 13px; }
    .ac-tables th, .ac-tables td { text-align: left; padding: 5px 0; border-top: 1px solid var(--border-primary); color: var(--text-secondary); font-weight: 400; }
    .ac-tables td { text-align: right; font-variant-numeric: tabular-nums; color: var(--text-primary); }
    .ac-second { font-size: 13px; line-height: 1.5; color: var(--text-muted); margin-top: 16px; }
    .ac-second b { color: var(--text-primary); white-space: nowrap; }
    .ac-red { background: var(--bg-panel); border: 1px solid var(--border-primary); border-left: 3px solid var(--status-error); border-radius: 8px; padding: 12px 14px; margin-bottom: 12px; }
    .ac-meta { font-size: 12px; color: var(--text-muted); margin-bottom: 8px; overflow-wrap: anywhere; }
    .ac-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 8px 20px; margin-bottom: 10px; }
    .ac-label { font-size: 12px; font-weight: 600; color: var(--text-muted); margin-bottom: 2px; }
    .ac-text { font-size: 13.5px; line-height: 1.5; color: var(--text-primary); white-space: pre-wrap; overflow-wrap: anywhere; }
    .ac-open { margin-top: 12px; display: grid; gap: 10px; }
    .ac-open .ac-gone, .ac-note { font-size: 13px; color: var(--text-muted); }
    .ac-open .ac-gone { font-style: italic; }
  </style>
</head>
<body>
  ${renderNav("answer-checks", { profile })}
  <main class="ac-page">
    <h2>${title}</h2>
    <p class="ac-intro">${intro}${auditingEnabled(authMode()) ? ` ${READS_LOGGED[lang]}` : ""}</p>
    <div class="ac-period" role="group" aria-label="${t.period}">
      ${ANSWER_CHECK_DAYS.map((d, i) => `<button type="button" data-days="${d}" aria-pressed="${i === 0}">${d} ${t.days}</button>`).join("\n      ")}
    </div>
    <div id="acBody" aria-live="polite"></div>
  </main>
  <script type="application/json" id="acTexts">${escJsonScript(t)}</script>
  <script>${summaryTilesScript()}
${CLIENT}</script>
</body>
</html>`;
}

const CLIENT = `(function() {
  var t = JSON.parse(document.getElementById('acTexts').textContent);
  var body = document.getElementById('acBody');
  // Only when no bot is checked: what it says is true only over numbers.
  var wasOn = document.getElementById('acWasOn');
  var newest = 0;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function under(parent) {
    for (var i = 1; i < arguments.length; i++) parent.appendChild(arguments[i]);
    return parent;
  }
  function read(url) {
    return fetch(url).then(function(r) { return r.json().then(function(data) { return { ok: r.ok, status: r.status, data: data }; }); });
  }
  var seconds = function(ms) { return ms === null ? '–' : (ms / 1000).toLocaleString(document.documentElement.lang, { maximumFractionDigits: 1 }) + ' s'; };

  function table(title, rows) {
    var tb = el('tbody');
    rows.forEach(function(r) {
      var th = el('th', '', r[0]);
      th.scope = 'row';
      under(tb, under(el('tr'), th, el('td', '', String(r[1]))));
    });
    return under(el('section'), el('h3', '', title), under(el('table'), tb));
  }
  function part(label, text, goneText) {
    var n = under(el('div'), el('div', 'ac-label', label));
    n.appendChild(text === null ? el('div', 'ac-gone', goneText) : el('div', 'ac-text', text));
    return n;
  }

  /** What came of the second reading. Null when no row says: one from before it was stored is never counted as read. */
  function secondReading(d) {
    var s = d.secondReading, w = t.second;
    if (!s || !s.known) return null;
    var one = function(pair, count) { return pair[count === 1 ? 0 : 1]; };
    var says = [w.how].concat(
      s.without
        ? [one(w.without, s.known).replace('{n}', s.without).replace('{of}', s.known), one(w.mark, s.without)]
        : [one(w.all, s.known).replace('{n}', s.known)],
      s.unknown ? [one(w.older, s.unknown).replace('{n}', s.unknown)] : []);
    var p = el('p', 'ac-second');
    says.join(' ').split('**').forEach(function(text, i) { p.appendChild(i % 2 ? el('b', '', text) : document.createTextNode(text)); });
    return p;
  }

  function redMark(r) {
    var card = el('article', 'ac-red');
    var where = [new Date(r.createdAt).toLocaleString(document.documentElement.lang), r.botName, [r.title, r.heading].filter(Boolean).join(' › ')].filter(Boolean).join(' · ');
    var button = el('button', '', t.open);
    button.type = 'button';
    button.setAttribute('aria-expanded', 'false');
    var opened = null;
    button.onclick = function() {
      if (opened) {
        opened.remove();
        opened = null;
        button.textContent = t.open;
        button.setAttribute('aria-expanded', 'false');
        return;
      }
      var mine = opened = under(el('div', 'ac-open'), el('div', 'ac-note', t.loading));
      card.appendChild(mine);
      button.textContent = t.close;
      button.setAttribute('aria-expanded', 'true');
      read('/api/answer-checks/' + encodeURIComponent(r.messageId)).then(function(res) {
        mine.textContent = '';
        if (!res.ok) return under(mine, el('div', 'ac-gone', res.status === 404 ? t.answerGone : t.failedOne));
        if ('earlier' in res.data) mine.appendChild(part(t.earlier, res.data.earlier, t.gone));
        under(mine, part(t.question, res.data.question, t.gone), part(t.answer, res.data.answer, t.gone));
      }).catch(function() {
        mine.textContent = '';
        mine.appendChild(el('div', 'ac-gone', t.failedOne));
      });
    };
    return under(card, el('div', 'ac-meta', where), under(el('div', 'ac-pair'), part(t.claim, r.claim), part(t.sentence, r.sentence)), button);
  }

  function draw(d) {
    if (wasOn) wasOn.hidden = !d.outcomes.length;
    var of = function(state) { return d.outcomes.filter(function(o) { return o.state === state; }).reduce(function(n, o) { return n + o.count; }, 0); };
    var done = of('done'), failed = of('failed'), leftOut = of('left_out');
    var tiles = el('div', 'summary-tiles');
    tiles.innerHTML = [
      { label: t.checks, value: done + failed + leftOut },
      { label: t.failed, value: failed, tone: failed ? 'warning' : '' },
      { label: t.leftOut, value: leftOut },
      { label: t.time, value: seconds(d.medianMs), sub: t.slowest + ' ' + seconds(d.slowestMs) },
      { label: t.withRed, value: done ? Math.round(100 * d.answersWithRed / done) + ' %' : '–', sub: d.answersWithRed + ' ' + t.of + ' ' + done, tone: d.answersWithRed ? 'error' : '' },
      { label: t.long, value: d.longAnswers, sub: t.longSub }
    ].map(window.tileHtml).join('');
    var marks = table(t.marks, Object.keys(t.markNames).map(function(m) { return [t.markNames[m], d.marks[m] || 0]; }));
    var second = secondReading(d);
    if (second) marks.appendChild(second);
    var reds = under(el('section'), el('h3', '', t.reds + ' (' + d.redCount + ')'));
    if (!d.redCount) reds.appendChild(el('p', 'ac-note', t.redsNone));
    if (d.redCount > d.reds.length) reds.appendChild(el('p', 'ac-note', t.newest + ' ' + d.reds.length + ' ' + t.of + ' ' + d.redCount + '.'));
    d.reds.forEach(function(r) { reds.appendChild(redMark(r)); });
    body.textContent = '';
    under(body, tiles, under(el('div', 'ac-tables'),
      table(t.outcomes, d.outcomes.map(function(o) { var key = o.reason || o.state; return [t.reasons[key] || key, o.count]; })),
      marks), reds);
  }

  function load(days) {
    var mine = ++newest;
    document.querySelectorAll('.ac-period button').forEach(function(b) { b.setAttribute('aria-pressed', String(b.dataset.days === days)); });
    read('/api/answer-checks?days=' + days).then(function(res) {
      if (mine !== newest) return;
      if (!res.ok) throw new Error();
      draw(res.data);
    }).catch(function() {
      if (mine !== newest) return;
      if (wasOn) wasOn.hidden = true;
      body.textContent = '';
      body.appendChild(el('p', 'ac-note', t.failedRead));
    });
  }
  document.querySelectorAll('.ac-period button').forEach(function(b) { b.onclick = function() { load(b.dataset.days); }; });
  load('${ANSWER_CHECK_DAYS[0]}');
})();`;
