// A wiki thread's page bar in /chat (Discuss v3 P4) — a browser JS string for
// injection INSIDE the CHAT_SCRIPT IIFE, after threadManagerScript().
//
// What the reader pane's Discuss tab had, so /chat reads the whole thread now
// that the tab is gone (P6): the page named (title · wiki · «↩ Back to the
// page»), «Start over» (closes through the reader's route; /chat cannot open the
// next thread, D14), «Earlier discussions» (the page's closed threads, from the
// thread read's list-only form), an Explain question drawn as a chip from its
// ledger row, and «⌘ Continue in Claude Code» under the last answer.
//
// Relies on IIFE-scoped names declared elsewhere:
//   State:   threads, activeThreadId, activeConvId
//   DOM:     chatMessages, chatInput, chatSend
//   Helpers: escapeHtml, escapeAttr, authedFetch
//   Funcs:   findThread, isWikiThread, isClosedWikiThread, lookUpLinkedThread,
//            selectThread, renderThreadList
// Every DOM lookup is inside a function, so a harness can load the script with
// no page around it.

import { EXPLAIN_QUESTION } from "../../../wiki/discuss-bounds.ts";

/** The routes the bar calls; the Discuss routes' own paths. */
export const CHAT_WIKI_THREAD_PATH = "/api/wiki/discuss/thread";
export const CHAT_WIKI_CLOSE_PATH = "/api/wiki/discuss/thread/close";
export const CHAT_WIKI_CONTINUE_PATH = "/api/wiki/discuss/continue";

/** What a closed wiki thread's box and bar say once a read has named its wiki writable (D14). */
export const CHAT_WIKI_CLOSED_TEXT = "Closed with Start over: the page's next question starts a new discussion.";
/** The note on a closed thread whose wiki is read-only here: its page starts
 *  no new discussion, so D14's note would be false. */
export const CHAT_WIKI_CLOSED_READONLY_TEXT = "Closed. This wiki is read-only here: nothing on it is sent to a model.";
/** The read-only note on a wiki also in `WIKI_MODEL_ROOTS`, where the bot may
 *  send its pages to a model. */
export const CHAT_WIKI_CLOSED_MODEL_TEXT = "Closed. This wiki is read-only here; only the bot may send its pages to the model, to search them and to check its own answers.";
/** The note before any read has said which (the switch's first draw, a failed read). */
export const CHAT_WIKI_CLOSED_NEUTRAL_TEXT = "Closed: this discussion is read-only.";

export function wikiThreadBarScript(): string {
  return `
  var WIKI_EXPLAIN_QUESTION = ${JSON.stringify(EXPLAIN_QUESTION)};
  var WIKI_CLOSED_TEXT = ${JSON.stringify(CHAT_WIKI_CLOSED_TEXT)};
  var WIKI_CLOSED_READONLY_TEXT = ${JSON.stringify(CHAT_WIKI_CLOSED_READONLY_TEXT)};
  var WIKI_CLOSED_NEUTRAL_TEXT = ${JSON.stringify(CHAT_WIKI_CLOSED_NEUTRAL_TEXT)};
  var WIKI_CLOSED_MODEL_TEXT = ${JSON.stringify(CHAT_WIKI_CLOSED_MODEL_TEXT)};
  // The page the active wiki thread's read named ({threadId, wiki, relPath,
  // traceKey, title}), and the newest answer the read ties to a turn
  // ({turnId, messageId}: Continue sits under that answer and names that turn).
  var activeWikiPage = null;
  var wikiContinueAnswer = null;
  // Per wiki thread: a turn of its own is in flight. Set from the read's
  // \`turnRunning\` (the engine's busy rule), then by the live messages: its user
  // message starts a turn, its answer (every turn ends in one, «(unfinished)»
  // on a failure) ends it. Never the conversation's \`status\`, which a wiki
  // turn does not set and a chat turn on another thread does.
  var wikiTurnLive = {};
  // Per wiki thread: the read's \`readOnly\` (the reader's root rule). Start
  // over is drawn only once a read has said false; Continue never when true.
  var wikiReadOnly = {};
  // Per wiki thread: the read's \`modelAllowed\` (WIKI_MODEL_ROOTS), which only
  // picks the read-only closed note.
  var wikiModelAllowed = {};
  // Per wiki thread: how many live messages have moved \`wikiTurnLive\`. A read
  // stamped before a live message seeds nothing: the live message is newer.
  var wikiLiveSeq = {};

  function noteWikiLiveMessage(threadId, sender) {
    if (!threadId || !isWikiThread(threadId)) return;
    if (sender !== 'user' && sender !== 'bot') return;
    wikiTurnLive[threadId] = sender === 'user';
    wikiLiveSeq[threadId] = (wikiLiveSeq[threadId] || 0) + 1;
  }

  function wikiLiveStamp(threadId) {
    return wikiLiveSeq[threadId] || 0;
  }

  // A read's \`wikiPage\` (the thread read's, or the re-read after a live
  // answer): \`readOnly\` always, \`turnRunning\` only when no live message has
  // arrived since the read was sent (\`stamp\`; none given: always).
  function seedWikiTurnState(threadId, page, stamp) {
    if (!threadId || !page) return;
    wikiReadOnly[threadId] = page.readOnly === true;
    wikiModelAllowed[threadId] = page.readOnly === true && page.modelAllowed === true;
    if (stamp === undefined || stamp === wikiLiveStamp(threadId)) wikiTurnLive[threadId] = !!page.turnRunning;
  }

  // A closed wiki thread's note, box and bar alike: D14's only once a read
  // has named the wiki writable, the read-only one once it named it read-only.
  function wikiClosedNote(threadId) {
    var ro = wikiReadOnly[threadId];
    if (ro === true) return wikiModelAllowed[threadId] === true ? WIKI_CLOSED_MODEL_TEXT : WIKI_CLOSED_READONLY_TEXT;
    return ro === false ? WIKI_CLOSED_TEXT : WIKI_CLOSED_NEUTRAL_TEXT;
  }

  // A thread closed anywhere is read-only here: header, box and bar (D14).
  function wikiThreadClosedHere(threadId, closedAt) {
    var t = findThread(threadId);
    if (!t) return;
    if (!t.closedAt) t.closedAt = closedAt || Date.now();
    if (activeThreadId === threadId) selectThread(threadId);
    else renderThreadList();
  }

  // The message read names the thread closed while this tab still has it
  // live (closed in another tab or in the reader): true once it is marked, and
  // the caller selects the thread again to draw it read-only.
  function wikiReadSaysClosed(threadId, page) {
    var t = findThread(threadId);
    if (!t || t.kind !== 'wiki' || t.closedAt || !page || !page.closedAt) return false;
    t.closedAt = page.closedAt;
    return true;
  }

  function wikiPageHref(wiki, relPath, turnId) {
    return '/wiki?wiki=' + encodeURIComponent(wiki || '') + '&relPath=' + encodeURIComponent(relPath || '')
      + (turnId ? '&turn=' + encodeURIComponent(turnId) : '');
  }

  // An Explain turn's user message as a chip linking to the page at its card
  // (\`&turn=\`, which the reader resolves once P5 lands; until then it opens
  // the page). From the joined ledger fields only: the stored text is never parsed.
  function wikiTurnChip(msg) {
    if (!msg || msg.sender !== 'user' || !msg.turn || msg.turn.question !== WIKI_EXPLAIN_QUESTION) return null;
    var page = activeWikiPage;
    if (!page || !page.relPath || (msg.threadId && msg.threadId !== page.threadId)) return null;
    var a = document.createElement('a');
    a.className = 'chat-explain-chip';
    a.href = wikiPageHref(page.wiki, page.relPath, msg.turn.id);
    a.dataset.explainTurn = msg.turn.id;
    var passage = typeof msg.turn.passage === 'string' ? msg.turn.passage.replace(/\\s+/g, ' ').trim() : '';
    a.textContent = '\\u2728 Explain' + (passage ? ' \\u00b7 \\u00ab' + passage + '\\u00bb' : '');
    if (passage) a.title = passage;
    return a;
  }

  // Called on every thread switch (page null until the read answers) and again
  // once the message read answers (fromRead: its \`wikiPage\`, or null when it
  // named none; stamp: wikiLiveStamp when it was sent). Hidden on any other thread.
  function renderWikiBar(threadId, page, fromRead, stamp) {
    var bar = document.getElementById('chatWikiBar');
    if (!bar) return;
    var t = findThread(threadId);
    if (!t || t.kind !== 'wiki') {
      bar.hidden = true;
      bar.innerHTML = '';
      activeWikiPage = null;
      wikiContinueAnswer = null;
      return;
    }
    if (fromRead && page) seedWikiTurnState(threadId, page, stamp);
    var writable = wikiReadOnly[threadId] === false;
    var p = page || { wiki: t.wiki || '', relPath: t.relPath || null, traceKey: t.traceKey || null, title: null };
    activeWikiPage = { threadId: threadId, wiki: p.wiki, relPath: p.relPath, traceKey: p.traceKey, title: p.title };
    var closed = isClosedWikiThread(threadId);
    var name = p.relPath ? (p.title || p.relPath) : ('trace: ' + (p.traceKey || ''));
    var html = '<div class="chat-wiki-bar-row">'
      + '<span class="chat-wiki-page" data-wiki-page-title>' + escapeHtml(name) + '</span>'
      + '<span class="chat-wiki-name">' + escapeHtml(p.wiki || '') + '</span>'
      + (p.relPath ? '<a class="chat-wiki-back" data-wiki-back href="' + escapeAttr(wikiPageHref(p.wiki, p.relPath)) + '">\\u21a9 Back to the page</a>' : '')
      + (p.relPath && !closed && writable ? '<button type="button" class="chat-wiki-btn" data-wiki-start-over>Start over</button>' : '')
      + '<span class="chat-wiki-earlier-slot" data-wiki-earlier-slot></span>'
      + '</div>'
      + (closed ? '<div class="chat-wiki-closed" data-wiki-closed>' + escapeHtml(wikiClosedNote(threadId)) + '</div>' : '')
      + '<div class="chat-wiki-error" data-wiki-bar-error hidden></div>';
    bar.innerHTML = html;
    bar.hidden = false;
    if (closed && activeThreadId === threadId) chatInput.placeholder = wikiClosedNote(threadId);
    var so = bar.querySelector('[data-wiki-start-over]');
    if (so) so.onclick = function() { wikiStartOver(threadId); };
    // Once per switch: on the read's render, not the switch's first one.
    if (p.relPath && fromRead) loadWikiEarlier(threadId, t);
  }

  function wikiBarError(text) {
    var el = document.querySelector('#chatWikiBar [data-wiki-bar-error]');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }

  // «Earlier discussions»: the page's closed threads for the thread's own user,
  // from the thread read's list-only form; each opens here, read-only.
  async function loadWikiEarlier(threadId, t) {
    var url = ${JSON.stringify(CHAT_WIKI_THREAD_PATH)} + '?closed=1&wiki=' + encodeURIComponent(t.wiki || '')
      + '&relPath=' + encodeURIComponent(t.relPath || '') + (t.userId ? '&userId=' + encodeURIComponent(t.userId) : '');
    var data = null;
    try {
      var res = await authedFetch(url);
      if (res.ok) data = await res.json();
    } catch {}
    if (activeThreadId !== threadId) return;
    var slot = document.querySelector('#chatWikiBar [data-wiki-earlier-slot]');
    if (!slot || !data || !Array.isArray(data.closed) || data.closed.length === 0) return;
    var total = typeof data.closedTotal === 'number' ? data.closedTotal : data.closed.length;
    var items = data.closed.map(function(c) {
      var when = c.closedAt ? new Date(c.closedAt).toLocaleString() : '';
      var current = c.id === threadId;
      return '<li><button type="button" class="chat-wiki-earlier-item' + (current ? ' current' : '') + '" data-wiki-earlier="' + escapeAttr(c.id) + '"'
        + (current ? ' aria-current="true"' : '') + '>' + escapeHtml((current ? 'This discussion' : 'Closed') + (when ? ' ' + when : '')) + '</button></li>';
    }).join('');
    var more = total > data.closed.length ? '<li class="chat-wiki-earlier-more">' + escapeHtml((total - data.closed.length) + ' older not shown') + '</li>' : '';
    slot.innerHTML = '<details class="chat-wiki-earlier" data-wiki-earlier-list><summary>Earlier discussions (' + total + ')</summary><ul>' + items + more + '</ul></details>';
    installWikiEarlierDismiss();
    slot.querySelectorAll('[data-wiki-earlier]').forEach(function(btn) {
      btn.onclick = async function() {
        var id = btn.getAttribute('data-wiki-earlier');
        if (!id || id === activeThreadId) return;
        // Selected only while this click is the newest pick: a later thread
        // pick or Earlier click (\`threadPickGen\`, thread-manager.ts), or a
        // user switch, while the look-up runs wins (F11, fix round 1).
        var pickGen = ++threadPickGen;
        var fromConv = activeConvId;
        await lookUpLinkedThread(id);
        if (pickGen !== threadPickGen || activeConvId !== fromConv) return;
        if (findThread(id)) selectThread(id);
      };
    });
  }

  // The opened list is a popover (chat-styles.ts): Escape or a click outside
  // it closes it. Installed once, on the first list drawn.
  var wikiEarlierDismissInstalled = false;
  function installWikiEarlierDismiss() {
    if (wikiEarlierDismissInstalled) return;
    wikiEarlierDismissInstalled = true;
    function openList() { return document.querySelector('#chatWikiBar [data-wiki-earlier-list][open]'); }
    document.addEventListener('keydown', function(e) {
      var d = e.key === 'Escape' ? openList() : null;
      if (d) d.open = false;
    });
    document.addEventListener('click', function(e) {
      var d = openList();
      if (d && !d.contains(e.target)) d.open = false;
    });
  }

  // «Start over»: the tab's close route. The thread stays readable here, read-only;
  // the page's next Explain or question opens the new one (D14).
  // Refused while this thread's own turn runs; the close route refuses it too
  // (409 \`busy\`), and its words are shown when this tab did not know.
  async function wikiStartOver(threadId) {
    if (wikiTurnLive[threadId]) { wikiBarError('A turn is still running on this discussion; start over once it has ended.'); return; }
    var btn = document.querySelector('#chatWikiBar [data-wiki-start-over]');
    if (btn) btn.disabled = true;
    var error = '';
    try {
      var res = await authedFetch(${JSON.stringify(CHAT_WIKI_CLOSE_PATH)}, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ threadId: threadId }),
      });
      if (!res.ok) {
        var body = null;
        try { body = await res.json(); } catch {}
        error = body && typeof body.error === 'string' ? body.error : 'status ' + res.status;
      }
    } catch {
      error = 'the server did not answer';
    }
    // A thread closed elsewhere is just as closed here.
    if (error && !/no live wiki thread/.test(error)) {
      if (btn) btn.disabled = false;
      // The bar shown is another thread's once the reader moved on (F12).
      if (activeThreadId === threadId) wikiBarError('Start over failed: ' + error + '.');
      return;
    }
    wikiThreadClosedHere(threadId, null);
  }

  // The read's turns: Continue's is the one the newest answer answers (the
  // turn of the user message before it), so a newer turn with no answer yet,
  // running or failed with none stored, is never named. A live user bubble
  // that the read now knows as an Explain turn becomes its chip.
  function applyWikiTurns(threadId, msgs) {
    if (activeThreadId !== threadId) return;
    wikiContinueAnswer = null;
    var askedTurn = null;
    for (var i = 0; i < msgs.length; i++) {
      var m = msgs[i];
      if (!m) continue;
      if (m.sender === 'bot') {
        wikiContinueAnswer = askedTurn && m.id ? { turnId: askedTurn, messageId: m.id } : null;
        continue;
      }
      if (m.sender === 'user') askedTurn = m.turn ? m.turn.id : null;
      if (!m.turn) continue;
      var bubble = chatMessages.querySelector('.msg-user[data-user-message-id="' + escapeAttr(m.id) + '"]');
      if (bubble && !bubble.querySelector('.chat-explain-chip')) {
        var chip = wikiTurnChip(m);
        var body = bubble.querySelector('.msg-body');
        if (chip && body) { body.textContent = ''; body.appendChild(chip); }
      }
    }
    placeWikiContinue();
  }

  // «⌘ Continue in Claude Code» under the newest answer (D4), naming its turn.
  function placeWikiContinue() {
    var old = chatMessages.querySelector('.chat-wiki-continue');
    // Under the same answer it stays, with a prompt it may be showing.
    if (old && wikiContinueAnswer && old.dataset.answer === wikiContinueAnswer.messageId && wikiReadOnly[activeThreadId] !== true) return;
    if (old) old.remove();
    if (!wikiContinueAnswer || !isWikiThread(activeThreadId) || wikiReadOnly[activeThreadId] === true) return;
    var last = chatMessages.querySelector('.msg-bot[data-client-id="' + escapeAttr(wikiContinueAnswer.messageId) + '"]');
    if (!last) return;
    var box = document.createElement('div');
    box.className = 'chat-wiki-continue';
    box.dataset.answer = wikiContinueAnswer.messageId;
    box.innerHTML = '<button type="button" class="chat-wiki-btn" data-chat-continue>\\u2318 Continue in Claude Code</button>'
      + '<span class="chat-wiki-cont-status" data-chat-continue-status></span>';
    var turnId = wikiContinueAnswer.turnId;
    box.querySelector('[data-chat-continue]').onclick = function() { wikiContinue(box, turnId); };
    last.parentNode.insertBefore(box, last.nextSibling);
  }

  async function wikiCopyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; }
    } catch {}
    return false;
  }

  async function wikiContinue(box, turnId) {
    var btn = box.querySelector('[data-chat-continue]');
    var status = box.querySelector('[data-chat-continue-status]');
    if (btn.disabled) return;
    btn.disabled = true;
    status.textContent = 'Building the prompt\\u2026';
    var prompt = null;
    try {
      var res = await authedFetch(${JSON.stringify(CHAT_WIKI_CONTINUE_PATH)}, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ turnId: turnId }),
      });
      var data = null;
      try { data = await res.json(); } catch {}
      if (res.ok && data && typeof data.prompt === 'string') prompt = data.prompt;
      else status.textContent = data && typeof data.error === 'string' ? data.error + ' (' + res.status + ')' : 'The prompt could not be built (' + res.status + ').';
    } catch {
      status.textContent = 'The prompt could not be built: the server did not answer.';
    }
    btn.disabled = false;
    if (prompt === null) return;
    if (await wikiCopyText(prompt)) {
      status.textContent = 'Copied, ' + prompt.length + ' characters. Paste it into Claude Code.';
      return;
    }
    status.textContent = 'Copy failed. The prompt is below: copy it by hand.';
    var out = box.querySelector('textarea') || document.createElement('textarea');
    out.className = 'chat-wiki-cont-out';
    out.readOnly = true;
    out.value = prompt;
    box.appendChild(out);
    out.focus();
    out.select();
  }

  // A live answer on the active wiki thread: read the turns again for
  // Continue's turn and any new chip (live messages carry no turn), and the
  // turn state again: a thread read that landed after the answer may have
  // seeded a turn the answer had already ended. It acts only as the newest
  // re-read, with no thread read started since (\`threadReadGen\`, page.ts) and
  // the thread still shown: an older one never redraws over newer data.
  var wikiRefreshSeq = 0;
  async function refreshWikiTurns(threadId) {
    if (!activeConvId || !threadId) return;
    var stamp = wikiLiveStamp(threadId);
    var seq = ++wikiRefreshSeq;
    var readGen = threadReadGen;
    var convId = activeConvId;
    try {
      var res = await authedFetch('/chat/conversations/' + convId + '/messages?thread=' + encodeURIComponent(threadId));
      if (!res.ok) return;
      var data = await res.json();
      if (seq !== wikiRefreshSeq || readGen !== threadReadGen || activeThreadId !== threadId || activeConvId !== convId) return;
      seedWikiTurnState(threadId, data.wikiPage, stamp);
      applyWikiTurns(threadId, data.messages || []);
    } catch {}
  }
  `;
}
