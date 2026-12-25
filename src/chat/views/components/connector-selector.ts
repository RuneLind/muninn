// Connector selector functions — exported as a JS string for browser injection
// via connectorSelectorScript(). Injected INSIDE the CHAT_SCRIPT IIFE so it has
// access to IIFE-scoped variables (selectedBot, bots, threads, connectors,
// selectedUserId, activeThreadId, renderThreadList, updateInspector, escapeHtml,
// getBotInfo, READ_LIMIT_MS, findThread and isWikiThread from
// thread-manager.ts, etc.).

/** Returns all connector selector functions as a browser-compatible JS string. */
export function connectorSelectorScript(): string {
  return `
  // ── Connector dropdown ──────────────────────────────────────────────────

  var connectorDropdown = document.getElementById('connectorDropdown');
  var connectorSelector = document.getElementById('connectorSelector');
  // The remembered model, '' = bot default. It changes only when a pick was accepted.
  var selectedConnectorId = '';
  var openPick = null;            // the pick whose answer is out: one at a time
  var readingPreference = false;  // from a bot or user switch until its remembered model is read
  var modelNotices = {};          // thread id ('' for none open) to a sentence

  var PICK_REFUSED = 'The model was not changed: the server did not accept the choice.';
  var PICK_UNKNOWN = 'The model may not have been changed: the server gave no clear answer. Reload the page to see which one it is.';
  var STAMP_REFUSED = 'The server did not accept the remembered model, so this thread answers with the bot\u2019s default.';
  var STAMP_UNKNOWN = 'The server gave no clear answer about the remembered model, so this thread may answer with the bot\u2019s default. The next message tries it again.';

  /** 'ok' or 'refused' when the route itself says so; else 'unknown': the
   *  server may have done it all the same. */
  async function writeConnector(method, url, connectorId) {
    try {
      var res = await authedFetch(url, {
        method: method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectorId: connectorId || null }),
        signal: AbortSignal.timeout(READ_LIMIT_MS),
      });
      var body = await res.json();
      if (res.ok) return body.ok === true ? 'ok' : 'unknown';
      return [400, 403, 404, 409].includes(res.status) ? 'refused' : 'unknown';
    } catch { return 'unknown'; }
  }

  // Sync preferred connector to DB so extensions (Jira plugin) and page reloads get the same selection
  async function syncPreferredConnector(userId, botName, connectorId) {
    if (!userId || !botName) return 'ok';  // nobody to remember it for
    return writeConnector('PUT', '/chat/preferences/' + encodeURIComponent(userId) + '/' + encodeURIComponent(botName) + '/connector', connectorId);
  }

  function writeThreadConnector(threadId, connectorId) {
    return writeConnector('PATCH', '/chat/threads/' + encodeURIComponent(threadId) + '/connector', connectorId);
  }

  function connectorStorageKey(botName) {
    return 'muninn-connector-' + (botName || 'default');
  }

  async function populateConnectorDropdown() {
    var gen = threadPickGen;
    var bot = getBotInfo();
    var defaultLabel = 'Bot default';
    if (bot) {
      var dl = bot.connector || 'claude-cli';
      if (bot.model) dl += ' \\u00b7 ' + bot.model;
      defaultLabel = dl;
    }
    connectorDropdown.innerHTML = '<option value="">' + escapeHtml(defaultLabel) + '</option>';
    connectors.forEach(function(c) {
      var opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.name;
      connectorDropdown.appendChild(opt);
    });
    connectorSelector.style.display = connectors.length > 0 ? '' : 'none';

    // Restore from DB (single source of truth), fall back to localStorage for migration
    selectedConnectorId = '';
    var preferred = '';
    var answered = false;
    if (selectedUserId && selectedBot) {
      try {
        var prefRes = await authedFetch('/chat/preferences/' + encodeURIComponent(selectedUserId) + '/' + encodeURIComponent(selectedBot), { signal: AbortSignal.timeout(READ_LIMIT_MS) });
        if (prefRes.ok) {
          var prefData = await prefRes.json();
          answered = true;
          if (prefData.connectorId) preferred = prefData.connectorId;
        }
      } catch {}
    }
    if (gen !== threadPickGen) return;  // another bot or user by now: its own call fills this in
    selectedConnectorId = preferred;
    // Fall back to localStorage if DB has no preference yet, and migrate to DB
    if (!selectedConnectorId) {
      try { selectedConnectorId = localStorage.getItem(connectorStorageKey(selectedBot)) || ''; } catch {}
      if (selectedConnectorId && answered) {
        syncPreferredConnector(selectedUserId, selectedBot, selectedConnectorId);
      }
    }
    if (!connectors.some(function(c) { return c.id === selectedConnectorId; })) selectedConnectorId = '';
    readingPreference = false;
    showConnector();
  }

  // Suppress the sidebar preference from filling a DELIBERATELY empty connector
  // slot, PER THREAD. Registered by a deep link that says the thread's connector
  // was already decided elsewhere (\`&src=wiki\`: the wiki reader's escalation
  // popover, where "(bot default)" is a real choice and is expressed as NO
  // connector on the thread). A thread that already HAS a connector keeps it, but
  // that cannot protect one that is empty on purpose, so a connector-less thread got stamped
  // with whatever the sidebar remembered, silently changing which model answered.
  //
  // The registry lives HERE rather than at a call site because there are TWO
  // stamping paths (sendPendingMessage, then sendMessage right before each send);
  // gating only the first leaves the seeded turn stamped anyway.
  //
  // It is keyed by THREAD and never released. A single boolean released after the
  // seeded turn protected exactly one message: the reader's SECOND message in the
  // same connector-less thread went through sendMessage's stamp and picked up the
  // sidebar preference after all — the same silent model swap, one turn later.
  // KNOWN LIMITATION (accepted): the registry is page-session memory, so opening
  // that thread in a fresh tab — without the \`src=wiki\` deep link — is not
  // protected. Fixing that needs a durable "this thread means bot default" fact,
  // which the threads table cannot currently express (no connector IS the value).
  //
  // A thread whose remembered model the server refused joins it too, or every
  // message would try it again. Both run on the bot's default, and the dropdown
  // says so.
  var connectorStampSuppressedThreads = {};

  // A wiki page's Discuss thread (\`kind = 'wiki'\`, Discuss v2; isWikiThread
  // in thread-manager.ts) always runs on the wiki's own bot and connector: the
  // server ignores a connector on it and refuses a stamp, so the selector is
  // hidden on one and never stamps it.
  function suppressConnectorStamp(threadId) {
    if (threadId) connectorStampSuppressedThreads[threadId] = true;
    showConnector();
  }

  function labelThread(threadId, connectorId) {
    var thread = findThread(threadId);
    if (!thread) return;
    var connector = connectors.find(function(c) { return c.id === connectorId; });
    thread.connectorId = connectorId || null;
    thread.connectorName = connector ? connector.name : null;
    renderThreadList();
  }

  // Before a send: a thread with no model of its own gets the one the dropdown
  // shows, an open pick for it before the remembered one. A thread that has one
  // keeps it (the Jira plugin's chosen connector is already on the thread).
  async function stampConnectorBeforeSend(threadId) {
    if (!threadId || isWikiThread(threadId)) return;
    // The other sentences still say what the thread runs on.
    if (modelNotices[threadId] === PICK_REFUSED) {
      delete modelNotices[threadId];
      syncConnectorDropdown();
    }
    function hasOwn() { return !!(findThread(threadId) || {}).connectorId; }
    var pick = openPick && openPick.threadId === threadId ? openPick : null;
    if (hasOwn() || (!pick && connectorStampSuppressedThreads[threadId])) return;
    var connectorId = pick ? pick.connectorId : selectedConnectorId;
    if (!connectorId) return;
    var outcome = await writeThreadConnector(threadId, connectorId);
    // A pick was accepted while this was out: that one stands.
    if (hasOwn()) return;
    if (outcome === 'ok') {
      labelThread(threadId, connectorId);
      delete modelNotices[threadId];
    } else {
      if (pick) return;  // its own answer tells
      if (outcome === 'refused') connectorStampSuppressedThreads[threadId] = true;
      modelNotices[threadId] = connectorStampSuppressedThreads[threadId] ? STAMP_REFUSED : STAMP_UNKNOWN;
    }
    showConnector();
  }

  // The thread decides whether a pick is accepted, and only then is it
  // remembered, for the bot and user it was made for. With no thread open the
  // write of the remembered one decides.
  connectorDropdown.addEventListener('change', async function() {
    var pick = openPick = { threadId: activeThreadId, connectorId: connectorDropdown.value, botName: selectedBot, userId: selectedUserId };
    delete modelNotices[pick.threadId || ''];
    showConnector();
    var outcome = await (pick.threadId
      ? writeThreadConnector(pick.threadId, pick.connectorId)
      : syncPreferredConnector(pick.userId, pick.botName, pick.connectorId));
    // The stamp of a message sent meanwhile can have been accepted with it.
    var thread = findThread(pick.threadId);
    if (outcome === 'unknown' && thread && (thread.connectorId || '') === pick.connectorId) outcome = 'ok';

    if (openPick === pick) openPick = null;
    var here = selectedBot === pick.botName && selectedUserId === pick.userId;
    if (outcome === 'ok') {
      labelThread(pick.threadId, pick.connectorId);
      delete modelNotices[pick.threadId];
      if (here) selectedConnectorId = pick.connectorId;
      try { localStorage.setItem(connectorStorageKey(pick.botName), pick.connectorId); } catch {}
      if (pick.threadId) syncPreferredConnector(pick.userId, pick.botName, pick.connectorId);
    } else if (pick.threadId || here) {
      modelNotices[pick.threadId || activeThreadId || ''] = outcome === 'refused' ? PICK_REFUSED : PICK_UNKNOWN;
    }
    showConnector();
  });

  function showConnector() {
    syncConnectorDropdown();
    updateInspector();  // it names the dropdown's model
  }

  // The one place that says which model the open thread has: the dropdown's
  // value, whether it can be used, and the thread's notice.
  var dropdownHadFocus = false;
  function syncConnectorDropdown() {
    var notice = document.getElementById('chatModelNotice');
    notice.textContent = modelNotices[activeThreadId || ''] || '';
    notice.hidden = !notice.textContent;

    var pick = openPick && openPick.botName === selectedBot && openPick.userId === selectedUserId ? openPick : null;
    var busy = !!pick || readingPreference;
    // Disabling it drops the keyboard focus, so it gets it back.
    if (busy && !connectorDropdown.disabled) dropdownHadFocus = document.activeElement === connectorDropdown;
    connectorDropdown.disabled = busy;
    if (!busy && dropdownHadFocus) {
      dropdownHadFocus = false;
      if (document.activeElement === document.body) connectorDropdown.focus();
    }

    var wiki = isWikiThread(activeThreadId);
    connectorSelector.style.display = connectors.length > 0 && !wiki ? '' : 'none';
    if (!connectors.length || wiki) return;

    var own = (findThread(activeThreadId) || {}).connectorId;
    connectorDropdown.value = pick && pick.threadId === activeThreadId ? pick.connectorId
      : own || (connectorStampSuppressedThreads[activeThreadId] ? '' : selectedConnectorId);
  }
  `;
}
