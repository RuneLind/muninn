// Thread manager functions — exported as a browser-compatible JS string
// for injection INSIDE the CHAT_SCRIPT IIFE via ${threadManagerScript()}.
//
// Manages thread sidebar (load, render, select, delete) and the
// new-thread modal (open, close, submit).
//
// Relies on IIFE-scoped variables declared elsewhere:
//   State:   threads, activeThreadId, selectedBot, selectedUserId,
//            sessionUser, selectedUsername, selectedConnectorId, connectors, activeConvId,
//            noticedSends
//   DOM:     threadList, chatInput, chatSend, chatHeader, chatMessages
//   Helpers: escapeHtml, escapeAttr, timeAgo
//   Funcs:   loadThreadMessages, updateInspector, syncConnectorDropdown,
//            clearChat, scrollToBottom, setChatStatusText, isInputRefusal,
//            returnToBox, clearInputRefusal, sourcePanel.shutDrawers,
//            sourcePanel.focusThreads, jiraEntryVisible (with jiraBotName)
//
// Defines for the other scripts (threadKindScript): findThread, isWikiThread,
// isClosedWikiThread, wikiAnswerForThread. Uses wiki-thread-bar.ts's
// renderWikiBar and wikiClosedNote (a closed wiki thread's placeholder).

import { chatLanguage, say } from "./chat-texts.ts";
import { EARLIER_EDIT_NOTE, STORED_EDIT_MARKERS } from "../../../wiki/discuss-bounds.ts";

/**
 * What /chat knows of a thread's kind, over the IIFE's `threads`: a wiki
 * page's Discuss thread (`kind = 'wiki'`, Discuss v2) runs on the Discuss
 * engine only, so the connector selector, the stamp and «Lag Jira-sak» stay out
 * of it, and a closed one is read-only. Its own export so a harness can load it
 * without the rest of the thread manager.
 */
export function threadKindScript(): string {
  return `
  // Who owns the page. A bot or user switch, a thread-list load, a pick that
  // changes the thread and an «Earlier discussions» click each take the next
  // one; a step after an await acts only while its own is still the newest.
  var threadPickGen = 0;
  function findThread(threadId) {
    if (!threadId) return null;
    for (var i = 0; i < threads.length; i++) {
      if (threads[i].id === threadId) return threads[i];
    }
    return null;
  }
  function isWikiThread(threadId) {
    var t = findThread(threadId);
    return !!t && t.kind === 'wiki';
  }
  function isClosedWikiThread(threadId) {
    var t = findThread(threadId);
    return !!t && t.kind === 'wiki' && !!t.closedAt;
  }
  // A stored wiki answer carries an edit marker in place of its edit block,
  // pointing to the edit's card on the page. A closed thread has no Apply
  // there, so its answers say the earlier discussion cannot apply it; an open
  // thread's answer stored with an older marker (one that named the retired
  // Discuss tab) shows the current one. Every known marker matches
  // (STORED_EDIT_MARKERS). With html set, the text is formatAnswerHtml output
  // (a web conversation's assistant row), where a marker's own HTML is
  // formatWebHtml's; else markdown.
  var WIKI_STORED_EDIT_MARKERS = ${JSON.stringify(STORED_EDIT_MARKERS)};
  var WIKI_EARLIER_EDIT_NOTE = ${JSON.stringify(EARLIER_EDIT_NOTE)};
  function wikiAnswerForThread(threadId, text, html) {
    if (typeof text !== 'string' || !isWikiThread(threadId)) return text;
    var closed = isClosedWikiThread(threadId);
    var note = closed ? WIKI_EARLIER_EDIT_NOTE : WIKI_STORED_EDIT_MARKERS[0];
    var noteText = html ? formatWebHtml(note) : note;
    for (var i = closed ? 0 : 1; i < WIKI_STORED_EDIT_MARKERS.length; i++) {
      var marker = html ? formatWebHtml(WIKI_STORED_EDIT_MARKERS[i]) : WIKI_STORED_EDIT_MARKERS[i];
      if (text.indexOf(marker) !== -1) text = text.split(marker).join(noteText);
    }
    return text;
  }
  `;
}

/** Returns all thread manager functions as a browser-compatible JS string. */
export function threadManagerScript(): string {
  return `
  ${threadKindScript()}
  // ── Thread modal DOM refs ───────────────────────────────────────────────

  var threadModal = document.getElementById('threadModalBackdrop');
  var threadModalName = document.getElementById('threadModalName');
  var threadModalDesc = document.getElementById('threadModalDesc');
  var threadModalConnector = document.getElementById('threadModalConnector');
  var threadConnectorHint = document.getElementById('threadConnectorHint');
  var newThreadBtn = document.getElementById('newThreadBtn');

  // ── Thread modal functions ──────────────────────────────────────────────

  // Which opening of the window this is, and the one whose «Create» is on its way.
  var threadModalNo = 0;
  var threadModalSent = 0;

  function openThreadModal() {
    if (!selectedBot || !selectedUserId || !activeConvId) return;
    threadModalNo++;
    threadModalName.value = '';
    threadModalDesc.value = '';
    // Populate connector dropdown
    var ownOff = botModelOff();
    threadModalConnector.innerHTML = '<option value=""' + (ownOff ? ' disabled' : '') + '>' + (ownOff ? ${say("connectorOff", say("botDefault"))} : ${say("botDefault")}) + '</option>';
    connectors.forEach(function(c) {
      var label = c.name;
      if (c.model) label += ' (' + c.model + ')';
      var opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = label;
      threadModalConnector.appendChild(opt);
    });
    // Pre-fill from sidebar connector selection
    threadModalConnector.value = selectedConnectorId || (ownOff && connectors.length ? connectors[0].id : '');
    threadModalConnector.dispatchEvent(new Event('change'));
    threadModal.classList.add('visible');
    threadModalName.focus();
  }

  function closeThreadModal() {
    threadModal.classList.remove('visible');
  }

  // The focus goes back to what opened the window, unless something else has it.
  function leaveThreadModal() {
    if (!threadModal.classList.contains('visible')) return;
    var held = document.activeElement === document.body || threadModal.contains(document.activeElement);
    closeThreadModal();
    if (held) sourcePanel.focusThreads();
  }

  // Made: the reader writes next. The field gets the focus when the thread is open, for until then Enter
  // would send to the one before; not on a phone, whose keyboard would come up with it.
  function writeInMade(threadId) {
    if (activeThreadId !== threadId || document.activeElement !== document.body || threadModal.classList.contains('visible')) return;
    if (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) return;
    chatInput.focus({ preventScroll: true });
  }

  threadModalConnector.addEventListener('change', function() {
    var id = threadModalConnector.value;
    if (!id) { threadConnectorHint.textContent = ''; return; }
    var c = connectors.find(function(x) { return x.id === id; });
    if (c) {
      threadConnectorHint.textContent = [c.connectorType, c.model].filter(Boolean).join(' \\u00b7 ');
    }
  });

  function submitThreadModal() {
    var mine = threadModalNo;
    if (threadModalSent === mine) return;
    var name = threadModalName.value.trim();
    if (!name) { alert(${say("nameRequired")}); return; }
    var desc = threadModalDesc.value.trim() || undefined;
    var connId = threadModalConnector.value || undefined;
    var userId = selectedUserId;
    var botName = selectedBot;
    // The window it was sent from is still open. One that was given up says nothing more.
    var open = function() { return mine === threadModalNo && threadModal.classList.contains('visible'); };
    var refused = function(why) {
      if (threadModalSent === mine) threadModalSent = 0;
      if (open()) alert(why);
    };

    threadModalSent = mine;
    authedFetch('/chat/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: userId,
        botName: botName,
        name: name,
        description: desc,
        connectorId: connId,
      }),
    }).then(function(r) { return r.json(); }).then(function(data) {
      if (data.error) {
        refused(isInputRefusal(data) ? data.error : ${say("createFailedWhy", "data.error")});
        return;
      }
      // Given up: the page stays as it is, and the next read of the list brings the thread.
      if (!open()) return;
      leaveThreadModal();
      // Created for another bot or user than the page now shows: listed there.
      var here = data.thread && selectedUserId === userId && selectedBot === botName;
      if (here) {
        threads = [data.thread].concat(threads.filter(function(t) { return t.id !== data.thread.id; }));
        renderThreadList();
        // Made is chosen: the list it was made from closes, as when a thread in it is picked.
        sourcePanel.shutDrawers();
      }
      // The next Space would open the window again, and write a name into it.
      if (document.activeElement === newThreadBtn) newThreadBtn.blur();
      if (here) loadThreads(data.thread.id).then(function() { writeInMade(data.thread.id); });
    }).catch(function() { refused(${say("createFailed")}); });
  }

  newThreadBtn.onclick = openThreadModal;
  document.getElementById('threadModalClose').onclick = leaveThreadModal;
  document.getElementById('threadModalCancel').onclick = leaveThreadModal;
  document.getElementById('threadModalSave').onclick = submitThreadModal;
  threadModal.onclick = function(e) { if (e.target === threadModal) leaveThreadModal(); };
  threadModalName.addEventListener('keydown', function(e) { if (e.key === 'Enter' && !e.repeat) submitThreadModal(); });

  // ── Peer thread label helper ────────────────────────────────────────────

  // Strip the \`peer:\` prefix and, when the active bot has at most one
  // configured hivemind namespace, the leading \`<ns>/\` segment too.
  // Returns the raw name unchanged when it isn't a peer thread.
  function peerDisplayName(threadName, bot) {
    if (!threadName || threadName.indexOf('peer:') !== 0) return threadName;
    var label = threadName.slice('peer:'.length);
    if (bot && bot.hivemindNamespaceCount <= 1) {
      var slashIdx = label.indexOf('/');
      if (slashIdx >= 0) label = label.slice(slashIdx + 1);
    }
    return label;
  }

  // What the page made and named itself reads as one.
  function threadTitle(name) { return name === 'main' ? ${say("mainThread")} : name; }

  function threadAge(ts) {
    return timeAgo(ts, { now: ${say("agoNow")}, m: ${say("agoMinutes", "'#'")}, h1: ${say("agoOneHour")}, h: ${say("agoHours", "'#'")}, d1: ${say("agoOneDay")}, d: ${say("agoDays", "'#'")}, dates: ${JSON.stringify(chatLanguage() === "nb" ? "nb-NO" : undefined) ?? "undefined"} });
  }

  // ── Thread list ─────────────────────────────────────────────────────────

  // \`threads\` is what is known of the list: a read replaces it, a failed read
  // leaves it. threadListGen is the load that is reading it.
  var threadListGen = -1;
  var threadListFailed = false;
  var threadListLink = undefined;  // the linked thread a retry still has to open
  var deletedThreads = {};         // a read sent before the delete still lists it

  // A bot or user switch: nothing of the old pair stays to be picked or sent to.
  function leaveThreads() {
    threadListGen = ++threadPickGen;
    threadListFailed = false;
    threads = [];
    activeThreadId = null;
    activeConvId = null;
    clearChat();
    renderThreadList();
  }

  /** The server's list, or null when it could not be read. */
  async function readThreads() {
    try {
      var res = await authedFetch('/chat/threads/' + encodeURIComponent(selectedUserId) + '/' + encodeURIComponent(selectedBot));
      if (!res.ok) return null;
      var data = await res.json();
      return (data.threads || []).filter(function(t) { return !deletedThreads[t.id]; });
    } catch { return null; }
  }

  async function loadThreads(linkedThreadId) {
    if (!selectedUserId || !selectedBot) {
      threadListGen = -1;
      threadListLink = linkedThreadId;
      threadList.innerHTML = '<div class="empty-state">' + ${say("selectBot")} + '</div>';
      return;
    }
    var gen = threadListGen = ++threadPickGen;
    threadListFailed = false;
    if (threads.length === 0) renderThreadList();

    var listed = await readThreads();
    if (gen !== threadPickGen) return;
    // No conversation (its request failed): a thread could be opened but not read or sent to.
    if (!activeConvId) listed = null;
    if (listed) threads = listed;

    var linked = linkedThreadId && activeConvId ? await lookUpLinkedThread(linkedThreadId) : null;
    if (linked === 'gone') dropLinkFromUrl(linkedThreadId);
    if (gen !== threadPickGen) return;
    var linkNote = linked === 'gone' ? ${say("linkGone")} : '';
    if (linked && linked.botName && linked.botName !== selectedBot) {
      // A send stores under the selected bot, so the thread opens under its own.
      if (bots.some(function(b) { return b.name === linked.botName; })) {
        if (!sessionUser) { try { localStorage.setItem('muninn-chat-user-' + linked.botName, linked.userId); } catch {} }
        return selectBot(linked.botName, linkedThreadId);
      }
      if (linked.kind !== 'wiki') {
        linkNote = ${say("linkOtherBot")};
        dropLinkFromUrl(linkedThreadId);
      }
    }

    threadListGen = -1;
    threadListFailed = !listed;
    threadListLink = linkNote ? undefined : linkedThreadId;
    // DB sorts by COALESCE(last_activity, created_at) DESC — most recent
    // activity on top, new threads without messages sort by creation time.
    if (threadListLink && (linked || listed)) {
      if (threadListFailed && !findThread(threadListLink)) threads.push(linked);
      selectThread(threadListLink); // calls renderThreadList
    } else if (threads.length === 0) {
      renderThreadList();
      return;
    } else if (!activeThreadId) {
      // Select the most recently active thread (first in the list, already sorted by
      // activity), a chat thread before a wiki page's Discuss thread
      var firstChat = threads.find(function(t) { return t.kind !== 'wiki'; });
      selectThread((firstChat || threads[0]).id);
    } else {
      renderThreadList();
    }
    setLinkNotice([linkNote, threadListFailed ? ${say("threadsMissing")} : ''].filter(Boolean).join(' '));
  }

  // Also for a bot clicked again whose users could not be read: neither opened the link.
  async function retryThreadList() {
    var link = threadListLink;
    await selectBot(selectedBot, link);
    if (link) await sendPendingMessage(link);
  }

  function setLinkNotice(text) {
    var el = document.getElementById('chatLinkNotice');
    if (!el) return;
    el.textContent = text;
    el.hidden = !text;
  }

  // A link that opens nothing leaves the address, or every reload repeats the
  // fallback over what the reader has picked since.
  function dropLinkFromUrl(threadId) {
    var url = new URL(window.location.href);
    if (url.searchParams.get('thread') !== threadId) return;
    ['bot', 'thread', 'user', 'src'].forEach(function(k) { url.searchParams.delete(k); });
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }

  // A deep link can name a wiki thread the list leaves out (closed by «Start
  // over»). Looked up by id, it joins \`threads\` so isWikiThread knows it;
  // renderThreadList never lists a closed one. A chat thread the list leaves
  // out (\`slack:\`) stays unknown, as before.
  // Joins only the conversation it was asked for: after a user or bot switch
  // during the fetch, \`threads\` is (or is about to be) the new user's list.
  // Resolves the thread; 'gone' when the server answers 404 (no such thread,
  // or, for role user, another user's; an admin and auth off get any thread
  // that exists); null when the look-up failed in another way.
  async function lookUpLinkedThread(threadId) {
    var known = findThread(threadId);
    if (known) return known;
    var convId = activeConvId;
    try {
      var res = await authedFetch('/chat/threads/' + encodeURIComponent(threadId));
      if (!res.ok) return res.status === 404 ? 'gone' : null;
      var data = await res.json();
      if (!data || !data.thread || data.thread.id !== threadId) return null;
      if (data.thread.kind === 'wiki' && activeConvId === convId) threads.push(data.thread);
      return data.thread;
    } catch { return null; }
  }

  // The list is drawn anew at every change of it: what had the focus gets it back, also in another place.
  function renderThreadList() {
    var had = document.activeElement;
    var inList = threadList.contains(had);
    var rowsNow = function() { return Array.from(threadList.querySelectorAll('.thread-item')); };
    var row = inList && had.closest('.thread-item');
    var place = row ? rowsNow().indexOf(row) : 0;
    drawThreadList();
    if (!inList) return;
    var rows = rowsNow();
    var same = row && rows.find(function(n) { return n.dataset.id === row.dataset.id; });
    // A row that is gone: the one that stands there now.
    var at = same || rows[Math.min(place, rows.length - 1)];
    if (!at) return sourcePanel.focusThreads();
    var part = (same && had.matches('.thread-item-delete') && at.querySelector('.thread-item-delete')) || at.querySelector('.thread-item-name');
    part.focus({ preventScroll: !!same });
  }

  function drawThreadList() {
    if (threads.length === 0) {
      if (threadListGen === threadPickGen) {
        threadList.innerHTML = '<div class="empty-state">' + ${say("loading")} + '</div>';
      } else if (threadListFailed) {
        threadList.innerHTML = '<div class="empty-state" style="color:var(--text-primary)">' + ${say("threadsUnread")} + '<br><button type="button" class="chat-wiki-btn" id="threadListRetry">' + ${say("tryAgain")} + '</button></div>';
        document.getElementById('threadListRetry').onclick = retryThreadList;
      } else {
        threadList.innerHTML = '<div class="empty-state">' + ${say("noThreads")} + '</div>';
      }
      return;
    }

    var currentBot = bots.find(function(b) { return b.name === selectedBot; });

    // A wiki page's Discuss threads (Discuss v2) go under their own «Wiki»
    // heading after the chat threads; a closed one is never listed (the server
    // leaves it out, and this filter backs that up).
    var chatThreads = threads.filter(function(t) { return t.kind !== 'wiki'; });
    var wikiThreads = threads.filter(function(t) { return t.kind === 'wiki' && !t.closedAt; });

    function threadItemHtml(t) {
      var isActive = t.id && t.id === activeThreadId;
      var isPeer = t.name && t.name.indexOf('peer:') === 0;
      var isPaused = isPeer && t.autoRespondPaused === true;
      var displayName = isPeer ? peerDisplayName(t.name, currentBot) : threadTitle(t.name);

      var dotClass = 'thread-item-dot' + (isPeer ? ' peer' : '') + (isPaused ? ' paused' : '');

      var chips = '';
      if (t.connectorName) chips += '<span class="thread-chip">' + escapeHtml(t.connectorName) + '</span>';
      if (t.messageCount > 0) chips += '<span class="thread-chip count">' + (t.messageCount === 1 ? ${say("oneMessage")} : ${say("messages", "t.messageCount")}) + '</span>';

      var deleteBtn = t.name !== 'main'
        ? '<button type="button" class="thread-item-delete" data-delete-id="' + escapeAttr(t.id || '') + '" title="' + ${say("deleteThread")} + '" aria-label="' + escapeAttr(${say("deleteThreadNamed", "displayName")}) + '">&times;</button>'
        : '';

      var classes = 'thread-item'
        + (t.kind === 'wiki' ? ' wiki' : '')
        + (isActive ? ' active' : '')
        + (isPeer ? ' peer' : '')
        + (isPaused ? ' paused' : '');

      return '<div class="' + classes + '" data-id="' + escapeAttr(t.id || '') + '">'
        + '<div class="thread-item-top">'
          + '<span class="' + dotClass + '"></span>'
          + '<button type="button" class="thread-item-name" title="' + escapeAttr(displayName) + '"' + (isActive ? ' aria-current="true"' : '') + '>' + escapeHtml(displayName) + (isPeer ? ' <span class="thread-item-tag">peer</span>' : '') + '</button>'
          + (t.updatedAt ? '<span class="thread-item-time">' + escapeHtml(threadAge(t.updatedAt)) + '</span>' : '')
          + deleteBtn
        + '</div>'
        + (t.description ? '<div class="thread-item-desc">' + escapeHtml(t.description) + '</div>' : '')
        + (chips ? '<div class="thread-item-chips">' + chips + '</div>' : '')
        + '</div>';
    }

    threadList.innerHTML = chatThreads.map(threadItemHtml).join('')
      + (wikiThreads.length
        ? '<div class="thread-group-label" title="Discuss threads of wiki pages: each runs on its wiki agent">Wiki</div>'
          + wikiThreads.map(threadItemHtml).join('')
        : '');

    threadList.querySelectorAll('.thread-item').forEach(function(el) {
      el.onclick = function() {
        var tid = el.dataset.id;
        if (tid) selectThread(tid);
      };
    });

    threadList.querySelectorAll('.thread-item-delete').forEach(function(btn) {
      btn.onclick = function(e) {
        e.stopPropagation();
        var threadId = btn.dataset.deleteId;
        if (!threadId) return;
        var threadName = '';
        for (var i = 0; i < threads.length; i++) {
          if (threads[i].id === threadId) { threadName = threads[i].name; break; }
        }
        if (!confirm(deleteThreadQuestion(threadId, threadName))) return;
        authedFetch('/chat/threads/' + encodeURIComponent(threadId), { method: 'DELETE' })
          .then(function(res) {
            if (!res.ok) throw new Error('Failed to delete');
            deletedThreads[threadId] = true;
            threads = threads.filter(function(t) { return t.id !== threadId; });
            if (activeThreadId === threadId) {
              var mainThread = threads.find(function(t) { return t.name === 'main'; });
              if (mainThread) { selectThread(mainThread.id); }
              else {
                activeThreadId = null;
                clearChat();
                renderThreadList();
                // The server adds «main» to a signed-in user's own empty list (chat/routes.ts), unless that insert fails.
                if (sessionUser && sessionUser.userId === selectedUserId) loadThreads();
              }
            } else {
              renderThreadList();
            }
          })
          .catch(function() { alert(${say("deleteFailed")}); });
      };
    });
  }

  function deleteThreadQuestion(threadId, threadName) {
    return jiraEntryVisible({ selectedBot: selectedBot, jiraBot: jiraBotName, threadId: threadId })
      ? ${say("deleteThreadAskDrafts", "threadName")}
      : ${say("deleteThreadAsk", "threadName")};
  }

  function selectThread(threadId) {
    // Only a pick that changes the thread outdates a pending «Earlier
    // discussions» look-up: a redraw of the thread shown (wikiThreadClosedHere,
    // a read that finds it closed) is no pick (fix round 2, finding 3).
    if (threadId !== activeThreadId) { threadPickGen++; noticedSends = []; }
    // With no thread open (a bot switch under way) it landed since, with its text.
    if (activeThreadId && threadId !== activeThreadId) clearInputRefusal();
    activeThreadId = threadId;
    setLinkNotice('');

    // Update header
    var threadName = 'main';
    var threadDesc = '';
    var activeThread = null;
    for (var i = 0; i < threads.length; i++) {
      if (threads[i].id === threadId) {
        threadName = threads[i].name;
        threadDesc = threads[i].description || '';
        activeThread = threads[i];
        break;
      }
    }
    var headerThreadName = threadTitle(threadName);
    if (headerThreadName && headerThreadName.indexOf('peer:') === 0) {
      var hdrBot = bots.find(function(b) { return b.name === selectedBot; });
      headerThreadName = 'peer:' + peerDisplayName(headerThreadName, hdrBot);
    }
    var closedWiki = isClosedWikiThread(threadId);
    if (closedWiki) headerThreadName = ${say("closed", "headerThreadName")};
    chatHeader.querySelector('.chat-title').textContent =
      (selectedUsername || ${say("someUser")}) + ' \\u00b7 ' + selectedBot + ' \\u00b7 ' + headerThreadName;
    document.getElementById('chatDescription').textContent = threadDesc;
    syncConnectorDropdown();
    renderAutoRespondPill(activeThread);

    // Highlight in sidebar
    renderThreadList();

    // Enable input; a closed wiki thread is read-only, its note the bar's (D14's
    // only once a read has named the wiki writable)
    chatInput.disabled = closedWiki;
    chatSend.disabled = closedWiki;
    chatInput.placeholder = closedWiki ? wikiClosedNote(threadId) : ${say("placeholder")};
    // A wiki thread's page bar (wiki-thread-bar.ts); the message read fills in its title.
    renderWikiBar(threadId, null, false);

    // Load messages
    loadThreadMessages(threadId);

    // Update inspector
    updateInspector();

    var unsent = unsentMessages;
    unsentMessages = [];
    unsent.forEach(returnUnsent);
    returnKeptSends(threadId);
  }

  // A message its sender consumed but could not deliver goes back to the box of
  // its own thread: now if that thread is shown, else when it is next opened.
  var unsentMessages = [];
  function returnUnsent(send) {
    if (activeThreadId !== send.threadId) unsentMessages.push(send);
    else returnToBox(send);
  }

  // ── Auto-respond pill (peer threads only) ───────────────────────────────

  var autoRespondPill = document.getElementById('autoRespondPill');

  function renderAutoRespondPill(thread) {
    if (!thread || !thread.name || thread.name.indexOf('peer:') !== 0) {
      autoRespondPill.hidden = true;
      autoRespondPill.classList.remove('paused');
      return;
    }
    var paused = thread.autoRespondPaused === true;
    autoRespondPill.hidden = false;
    autoRespondPill.classList.toggle('paused', paused);
    var reason = paused && thread.pauseReason || '';
    var state = paused ? 'PAUSED' + (reason && ' \\u00b7 ' + reason) : 'ON';
    autoRespondPill.innerHTML = '<span><span class="pill-what">Auto-respond: </span>' + escapeHtml(state) + '</span>';
    // A narrow screen cuts what is seen (source-panel-styles.ts), never this.
    autoRespondPill.setAttribute('aria-label', 'Auto-respond: ' + state);
    autoRespondPill.title = (reason && 'Paused: ' + reason + '. ') + 'Click to ' + (paused ? 'resume' : 'pause') + ' autorespond for this peer thread';
  }

  autoRespondPill.onclick = function() {
    if (!activeThreadId) return;
    var current = null;
    for (var i = 0; i < threads.length; i++) {
      if (threads[i].id === activeThreadId) { current = threads[i]; break; }
    }
    if (!current) return;
    var nextPaused = current.autoRespondPaused !== true;
    autoRespondPill.disabled = true;
    authedFetch('/chat/threads/' + encodeURIComponent(activeThreadId) + '/auto-respond', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paused: nextPaused }),
    }).then(function(r) { return r.json(); }).then(function(data) {
      if (data.error) { alert('Failed to update: ' + data.error); return; }
      if (data.thread) {
        for (var i = 0; i < threads.length; i++) {
          if (threads[i].id === data.thread.id) { threads[i] = data.thread; break; }
        }
        renderAutoRespondPill(data.thread);
        renderThreadList();
      }
    }).catch(function() { alert('Failed to update auto-respond'); })
      .finally(function() { autoRespondPill.disabled = false; });
  };
  `;
}
