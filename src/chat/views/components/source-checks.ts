/**
 * The check of an answer against the wiki, as the chat page shows it: a mark in
 * the slot after each claim, and a line under the answer that says how the
 * check went. States and marks: `src/answer-sources/shown.ts`.
 */
import { SOURCE_CHECK_LIMIT_MS } from "../../../answer-sources/limits.ts";
import { resolveServingProfile, type MuninnProfile } from "../../../config.ts";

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
    source: "kilde",
    half: "sier bare en del av dette",
    red: "passer ikke med siden",
    noSource: "ingen kilde",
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
    source: "source",
    half: "says only a part of this",
    red: "does not match the page",
    noSource: "no source",
  },
};

/** Bokmål on the shared (`nais`) instance, English elsewhere, as `failureSentence`. */
export function sourceCheckTexts(profile: MuninnProfile = resolveServingProfile()): (typeof TEXTS)["nb"] {
  return profile === "nais" ? TEXTS.nb : TEXTS.en;
}

/** Goes before the page's own script, which is made once for every profile. */
export const sourceCheckTextScript = (): string => `var SOURCE_CHECK_TEXT = ${JSON.stringify(sourceCheckTexts())};`;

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
    var now = { state: check.state, reason: check.reason, marks: check.marks, at: ++liveSeq };
    if (check.state === 'running') {
      // The page stops waiting; a result that comes later is still drawn.
      now.timer = setTimeout(function() {
        now.late = true;
        keepPlace(function() { drawSourceCheck(id); }, true);
      }, Math.max(0, ${SOURCE_CHECK_LIMIT_MS} - (check.elapsedMs || 0)));
    }
    sourceChecks.set(id, now);
    drawSourceCheck(id);
  }

  function sourceMarkLabel(m) {
    var t = SOURCE_CHECK_TEXT;
    if (m.mark === 'full') return t.source + ' ' + m.no;
    if (m.mark === 'half') return t.source + ' ' + m.no + ', ' + t.half;
    return m.mark === 'red' ? t.red : m.mark === 'none' ? t.noSource : '';
  }

  // The sign is drawn by the stylesheet from data-sign: as text it would come
  // along when the answer is copied.
  function drawSourceMark(slot, m) {
    var label = m ? sourceMarkLabel(m) : '';
    slot.className = 'src-slot' + (label ? ' src-' + m.mark : '');
    ['role', 'aria-label', 'title', 'data-sign'].forEach(function(name) { slot.removeAttribute(name); });
    if (!label) return;
    slot.setAttribute('role', 'img');
    slot.setAttribute('aria-label', label);
    slot.title = label;
    slot.dataset.sign = m.no || (m.mark === 'red' ? '!' : '?');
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
    slots.forEach(function(slot, i) { drawSourceMark(slot, marks[i]); });

    var note = node.querySelector('.msg-source-note');
    if (!note) {
      note = document.createElement('div');
      note.className = 'msg-source-note';
      node.insertBefore(note, node.querySelector('.msg-body').nextSibling);
    }
    // Only a check that ran under the reader's eyes is read out when it ends.
    if (state === 'running') note.setAttribute('role', 'status');
    note.dataset.state = state;
    var t = SOURCE_CHECK_TEXT;
    note.textContent = state === 'done'
      ? (!marks.length ? t.empty : marks.some(function(m) { return m.mark === 'unchecked'; }) ? t.partly : t.done)
      : state === 'left-out' ? (t[check.reason] || t.none) : t[state];
  }
`;
}

export function sourceCheckStyles(): string {
  return `
    /* Its box is the same empty and drawn, so no line moves when the marks come.
       Placed by its middle: a baseline would move with the sign in it. */
    .src-slot {
      display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box;
      width: 20px; height: 18px; margin: 0 1px 0 4px; border: 1px solid transparent; border-radius: 9px;
      vertical-align: middle; position: relative; top: -1px;
      font: 600 11px/1 -apple-system, BlinkMacSystemFont, sans-serif; white-space: nowrap; user-select: none;
    }
    .src-slot[data-sign]::before { content: attr(data-sign); }
    .src-slot.src-full { background: var(--accent-hover, var(--accent)); border-color: var(--accent-hover, var(--accent)); color: var(--on-accent, #fff); }
    .src-slot.src-half {
      background: linear-gradient(90deg, color-mix(in srgb, var(--accent) 34%, var(--bg-panel)) 50%, var(--bg-panel) 50%);
      border: 1.5px solid var(--accent-light); color: var(--accent-light); font-weight: 700;
    }
    .src-slot.src-red { background: var(--status-error); border-color: var(--status-error); color: var(--bg-page); font-weight: 800; }
    .src-slot.src-none { border: 1px dashed var(--text-muted); color: var(--text-muted); }
    .msg-source-note { margin-top: 8px; font-size: 12px; line-height: 1.4; color: var(--text-muted); }
`;
}
