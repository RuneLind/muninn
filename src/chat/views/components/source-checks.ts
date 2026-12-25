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
    done: "Sjekket mot wikien. Det som ikke har merke, er ikke sjekket.",
    failed: "Fikk ikke sjekket svaret mot wikien.",
    other_source: "Ikke sjekket mot wikien: svaret bruker også andre kilder.",
    no_wiki_text: "Ikke sjekket mot wikien: fant ingen wikitekst å sjekke mot.",
    none: "Ikke sjekket mot wikien.",
    source: "kilde",
    half: "sier bare en del av dette",
    red: "passer ikke med siden",
    noSource: "ingen kilde",
  },
  en: {
    running: "Checking the answer against the wiki …",
    done: "Checked against the wiki. What has no mark is not checked.",
    failed: "Could not check the answer against the wiki.",
    other_source: "Not checked against the wiki: the answer also uses other sources.",
    no_wiki_text: "Not checked against the wiki: found no wiki text to check against.",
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

/** The page gives up this long after the check has to: its result is stored and sent first. */
const RESULT_ON_ITS_WAY_MS = 5_000;
/** Then it asks once more, and says «checking» at most this long while it waits. */
const LAST_WORD_MS = 10_000;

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
  function writtenAnswerHtml(raw, writing) {
    return formatAnswerHtml(raw, { writing: writing, sourceSlots: botChecksAnswers() && !isWikiThread(activeThreadId) });
  }

  // \`sentSeq\` is liveSeq from when the read was sent, and absent for a live event.
  function noteSourceCheck(id, check, sentSeq) {
    var known = sourceChecks.get(id);
    var ended = SOURCE_CHECK_ENDED.indexOf(check.state) !== -1;
    if (known && !ended) {
      if (SOURCE_CHECK_ENDED.indexOf(known.state) !== -1) return drawSourceCheck(id);
      // The read is older than what an event said. A check that a newer read does
      // not know was cut off, as by a restart.
      if (sentSeq !== undefined && known.at > sentSeq) return drawSourceCheck(id);
      // An event that a sleeping tab gets late: the read that told of the check is newer.
      if (sentSeq === undefined && check.state === 'running' && known.state === 'running') return drawSourceCheck(id);
    }
    if (known) clearTimeout(known.timer);
    var now = { state: check.state, reason: check.reason, marks: check.marks, at: ++liveSeq };
    if (check.state === 'running') {
      // «failed» on the word of a read, and for good; a result that comes later is still drawn.
      var left = ${SOURCE_CHECK_LIMIT_MS + RESULT_ON_ITS_WAY_MS} - (check.elapsedMs || 0);
      now.late = left <= 0 || !!(known && (known.late || known.timeUp));
      if (!now.late) now.timer = setTimeout(function() {
        // The end can have been lost, so the thread is read once more. A read sent
        // before this does not decide. A thread that is not open is read when it is.
        now.timeUp = true;
        now.at = ++liveSeq;
        if (threadReadOut || messageNode(id)) catchUpThread();
        // Whatever becomes of that read: who tells of the check stops this clock.
        now.timer = setTimeout(function() {
          now.untold = true;
          keepPlace(function() { drawSourceCheck(id); }, true);
        }, ${LAST_WORD_MS});
      }, left);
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

  // Also on an answer that is on the screen only until a thread read lands (data-stale).
  function drawSourceCheck(id) {
    if (!sourceChecks.has(id)) return;
    Array.from(chatMessages.children).forEach(function(n) { if (n.dataset.msgId === id) drawSourceCheckOn(n, id); });
  }

  function drawSourceCheckOn(node, id) {
    var check = sourceChecks.get(id);
    if (!node.classList.contains('msg-bot') || node.dataset.failure) return;
    var slots = Array.from(node.querySelectorAll('.msg-body .src-slot'));
    var state = check.late ? 'failed' : check.state;
    var marks = state === 'done' ? check.marks || [] : [];
    // Marks for other claims than the answer has would stand at the wrong ones.
    if (state === 'done' && marks.length !== slots.length) { state = 'none'; marks = []; }
    slots.forEach(function(slot, i) { drawSourceMark(slot, marks[i]); });

    var t = SOURCE_CHECK_TEXT;
    var note = node.querySelector('.msg-source-note');
    if (check.untold) { if (note) note.remove(); return; }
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
    var text = state === 'left-out' ? (t[check.reason] || t.none) : t[state];
    // Written again, the same text could be read out again.
    if (note.firstChild.textContent !== text) note.firstChild.textContent = text;
  }
`;
}

export function sourceCheckStyles(): string {
  return `
    /* The room is the same empty and drawn, so no line moves when the marks come. It is
       plain inline text, as a box could go to a line of its own, and the mark lies in its
       padding. */
    .src-slot {
      padding: 0 10px; margin: 0 1px 0 4px; border-radius: 9px; vertical-align: middle; position: relative; top: -1px;
      font: 600 11px/1 -apple-system, BlinkMacSystemFont, sans-serif; white-space: nowrap; user-select: none;
    }
    /* Chromium lets a span with no text out of the column. The zero width non-joiner counts as
       a part of the letter before it, so a word too wide for the column breaks inside, never
       between its end and the room. It leaves that letter the shape it has at a word's end,
       where the joiner would draw an Arabic word as if it went on. */
    .src-slot::before { content: "\\200C" / ""; }
    /* WebKit (the font) and Firefox keep a span with no text beside its word, and break before
       one with text, Firefox after Thai and Khmer. */
    @supports (font: -apple-system-body) or (-moz-appearance: none) { .src-slot::before { content: none; } }
    /* Every browser breaks after a button, so a <Fact>'s takes in the room behind it. */
    .msg-body .fc-chip:has(+ .src-slot) { margin-right: 25px; }
    .fc-chip + .src-slot { margin-left: -21px; }
    .src-slot[data-sign]::after {
      content: attr(data-sign); position: absolute; left: 0; top: calc(50% - 9px); box-sizing: border-box;
      display: flex; align-items: center; justify-content: center;
      width: 20px; height: 18px; border: 1px solid transparent; border-radius: 9px;
    }
    .src-slot.src-full::after { background: var(--accent-hover, var(--accent)); border-color: var(--accent-hover, var(--accent)); color: var(--on-accent, #fff); }
    .src-slot.src-half::after {
      background: linear-gradient(90deg, color-mix(in srgb, var(--accent) 34%, var(--bg-panel)) 50%, var(--bg-panel) 50%);
      border: 1.5px solid var(--accent-light); color: var(--accent-light); font-weight: 700;
    }
    .src-slot.src-red::after { background: var(--status-error); border-color: var(--status-error); color: var(--bg-page); font-weight: 800; }
    .src-slot.src-none::after { border: 1px dashed var(--text-muted); color: var(--text-muted); }
    .msg-source-note { display: grid; margin-top: 8px; font-size: 12px; line-height: 1.4; color: var(--text-muted); }
    .msg-source-note > * { grid-area: 1 / 1; }
    .msg-source-note > [data-room] { visibility: hidden; }
    .msg-source-note > [data-room]::before { content: attr(data-room); }
`;
}
