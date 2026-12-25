/**
 * The check of an answer against the wiki, as the chat page shows it: a mark in
 * the slot after each claim, and a line under the answer that says how the
 * check went. What a mark opens: `source-panel-browser.ts`. States and marks:
 * `src/answer-sources/shown.ts`.
 */
import { SOURCE_CHECK_LIMIT_MS } from "../../../answer-sources/limits.ts";
import { resolveServingProfile, type MuninnProfile } from "../../../config.ts";
import { sourceSignStyles } from "./source-panel-styles.ts";
import { panelLanguage } from "./source-panel-texts.ts";

const TEXTS = {
  nb: {
    running: "Sjekker svaret mot wikien …",
    done: "Sjekket mot wikien.",
    partly: "Sjekket mot wikien. Setninger uten merke er ikke sjekket.",
    empty: "Svaret har ingen påstander å sjekke mot wikien.",
    failed: "Fikk ikke sjekket svaret mot wikien.",
    other_source: "Ikke sjekket mot wikien: svaret bruker også andre kilder.",
    no_wiki_text: "Ikke sjekket mot wikien: boten hentet ingen wikiside til svaret.",
    none: "Ikke sjekket mot wikien.",
  },
  en: {
    running: "Checking the answer against the wiki …",
    done: "Checked against the wiki.",
    partly: "Checked against the wiki. Sentences without a mark are not checked.",
    empty: "The answer has no claims to check against the wiki.",
    failed: "Could not check the answer against the wiki.",
    other_source: "Not checked against the wiki: the answer also uses other sources.",
    no_wiki_text: "Not checked against the wiki: the bot fetched no wiki page for it.",
    none: "Not checked against the wiki.",
  },
};

/** Bokmål on the shared (`nais`) instance, English elsewhere, as `failureSentence`. */
export function sourceCheckTexts(profile: MuninnProfile = resolveServingProfile()): (typeof TEXTS)["nb"] {
  return profile === "nais" ? TEXTS.nb : TEXTS.en;
}

/** Goes before the page's own script, which is made once for every profile. */
export const sourceCheckTextScript = (): string => 
  `var SOURCE_CHECK_TEXT = ${JSON.stringify(sourceCheckTexts())}; var SOURCE_LANGUAGE = ${JSON.stringify(panelLanguage(resolveServingProfile()))};`;

/** The page gives up this long after the check has to: its result is stored and sent first. */
const RESULT_ON_ITS_WAY_MS = 5_000;

/** Injected into the chat page's IIFE. */
export function sourceChecksScript(): string {
  return `
  // What is known of each answer's check, by message id: from its events and
  // from thread reads. Kept over a thread switch, like the events themselves.
  var sourceChecks = new Map();
  var SOURCE_CHECK_ENDED = ['done', 'failed', 'left-out'];

  /** Whether this bot's answers are checked, so its texts have room for marks. */
  function botChecksAnswers() {
    var bot = bots.find(function(b) { return b.name === selectedBot; });
    return !!(bot && bot.answerSources);
  }

  /** The HTML of an answer as it is written, with the same room as the finished one. */
  function writtenAnswerHtml(raw) {
    return formatAnswerHtml(raw, { sourceSlots: botChecksAnswers() && !isWikiThread(activeThreadId) });
  }

  // \`sentSeq\` is liveSeq from when the read was sent, and absent for a live event.
  function noteSourceCheck(id, check, sentSeq) {
    var known = sourceChecks.get(id);
    var ended = SOURCE_CHECK_ENDED.indexOf(check.state) !== -1;
    if (known && !ended) {
      if (SOURCE_CHECK_ENDED.indexOf(known.state) !== -1) return drawSourceCheck(id);
      // The read did not know yet that the check had begun. One it should have
      // known of was cut off, as by a restart.
      if (check.state === 'none' && sentSeq !== undefined && known.at > sentSeq) return drawSourceCheck(id);
    }
    if (known) clearTimeout(known.timer);
    var now = { state: check.state, reason: check.reason, marks: check.marks, claims: check.claims, at: ++liveSeq };
    if (check.state === 'running') {
      // The page stops waiting, for good; a result that comes later is still drawn.
      var left = ${SOURCE_CHECK_LIMIT_MS + RESULT_ON_ITS_WAY_MS} - (check.elapsedMs || 0);
      now.late = left <= 0 || !!(known && known.late);
      if (!now.late) now.timer = setTimeout(function() {
        now.late = true;
        keepPlace(function() { drawSourceCheck(id); }, 'still');
      }, left);
    }
    sourceChecks.set(id, now);
    drawSourceCheck(id);
  }

  function drawSourceCheck(id) {
    var node = messageNode(id);
    var check = sourceChecks.get(id);
    if (!check || !node || !node.classList.contains('msg-bot') || node.dataset.failure) return;
    var slots = Array.from(node.querySelectorAll('.msg-body .src-slot'));
    var state = check.late ? 'failed' : check.state;
    var marks = state === 'done' ? check.marks || [] : [];
    // Marks for other claims than the answer has would stand at the wrong ones.
    if (state === 'done' && marks.length !== slots.length) { state = 'none'; marks = []; }
    // The sign is drawn by the stylesheet from data-sign: as text it would come
    // along when the answer is copied.
    slots.forEach(function(slot, i) { sourcePanel.drawMark(slot, id, i, marks[i], (check.claims || [])[i]); });

    var t = SOURCE_CHECK_TEXT;
    var note = node.querySelector('.msg-source-note');
    if (!note) {
      note = document.createElement('div');
      note.className = 'msg-source-note';
      note.appendChild(document.createElement('span'));
      // Every text the line can get, unseen in the same place: it has the height of
      // the highest from the start, and the answer above it stands still.
      Object.values(t).forEach(function(text) {
        note.appendChild(document.createElement('span')).dataset.room = text;
      });
      node.insertBefore(note, node.querySelector('.msg-body').nextSibling);
    }
    // Only a check that ran under the reader's eyes is read out when it ends.
    if (state === 'running') note.setAttribute('role', 'status');
    note.dataset.state = state;
    var text = state === 'done'
      ? (!marks.length ? t.empty : marks.some(function(m) { return m.mark === 'unchecked'; }) ? t.partly : t.done)
      : state === 'left-out' ? (t[check.reason] || t.none) : t[state];
    // How many claims do not fit goes before how the check went. The button has a listener,
    // and the same text written again could be read out again, so only a change is drawn.
    var says = sourcePanel.misfitLine(id, marks) || document.createTextNode(text);
    if (note.firstChild.textContent !== says.textContent) note.firstChild.replaceChildren(says);
    check.shown = state;
    sourcePanel.drawn(id);
    renderInspectorTabs();
  }
`;
}

export function sourceCheckStyles(): string {
  return `
    /* The room is the same empty and drawn, so no line moves when the marks come. It is
       plain inline text that begins with a word joiner: a box could go to a line of its
       own, and this stays with the claim's last word. The mark lies in its padding. */
    .src-slot {
      padding: 0 10px; margin: 0 1px 0 4px; border-radius: 9px; vertical-align: middle; position: relative; top: -1px;
      font: 600 11px/1 -apple-system, BlinkMacSystemFont, sans-serif; white-space: nowrap; user-select: none;
    }
    .src-slot::before { content: "\\2060"; }
    .src-slot[data-sign]::after {
      content: attr(data-sign); position: absolute; left: 0; top: calc(50% - 9px); box-sizing: border-box;
      display: flex; align-items: center; justify-content: center;
      width: 20px; height: 18px; border: 1px solid transparent; border-radius: 9px;
    }
${sourceSignStyles()}    .msg-source-note { display: grid; margin-top: 8px; font-size: 12px; line-height: 1.4; color: var(--text-muted); }
    .msg-source-note > * { grid-area: 1 / 1; }
    .msg-source-note > [data-room] { visibility: hidden; }
    .msg-source-note > [data-room]::before { content: attr(data-room); }
`;
}
