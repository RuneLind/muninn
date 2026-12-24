// Connector selector functions — exported as a JS string for browser injection
// via connectorSelectorScript(). Injected INSIDE the CHAT_SCRIPT IIFE so it has
// access to IIFE-scoped variables (selectedBot, bots, threads, connectors,
// selectedUserId, activeThreadId, renderThreadList, updateInspector, escapeHtml,
// getBotInfo, isWikiThread from thread-manager.ts, etc.).

/** Returns all connector selector functions as a browser-compatible JS string. */
export function connectorSelectorScript(): string {
  return `
  // ── Connector dropdown ──────────────────────────────────────────────────

  var connectorDropdown = document.getElementById('connectorDropdown');
  var connectorSelector = document.getElementById('connectorSelector');
  var selectedConnectorId = '';  // the remembered model; '' = bot default

  // Every request that reads or writes a model waits for the one before it, so
  // the server's last word is the last thing asked for, and a send goes out
  // under the pick made before it.
  var connectorQueue = Promise.resolve();
  function inConnectorQueue(step) {
    var done = connectorQueue.then(step);
    connectorQueue = done.catch(function() {});
    return done;
  }
  var CONNECTOR_LIMIT_MS = 10000;  // one that hangs must not hold the sends behind it
  function connectorRequest(url, method, connectorId) {
    return authedFetch(url, {
      method: method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectorId: connectorId || null }),
      signal: AbortSignal.timeout(CONNECTOR_LIMIT_MS),
    });
  }

  var connectorPicks = [];         // the dropdown's picks still in the queue
  var connectorNotices = {};       // thread id ('' for none) → what went wrong with its model
  var connectorUnstamped = {};     // threads the remembered model could not be set on

  function newestPick(threadId) {
    return connectorPicks.filter(function(p) { return p.threadId === threadId; }).pop();
  }

  // Sync preferred connector to DB so extensions (Jira plugin) and page reloads get the same selection
  function syncPreferredConnector(userId, botName, connectorId) {
    if (!userId || !botName) return Promise.resolve();
    return connectorRequest('/chat/preferences/' + encodeURIComponent(userId) + '/' + encodeURIComponent(botName) + '/connector', 'PUT', connectorId)
      .catch(function() {});
  }

  function connectorStorageKey() {
    return 'muninn-connector-' + (selectedBot || 'default');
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
    await connectorQueue;  // a pick on its way is the newer preference
    selectedConnectorId = '';
    var preferred = '';
    if (selectedUserId && selectedBot) {
      try {
        var prefRes = await authedFetch('/chat/preferences/' + encodeURIComponent(selectedUserId) + '/' + encodeURIComponent(selectedBot));
        if (prefRes.ok) {
          var prefData = await prefRes.json();
          if (prefData.connectorId) preferred = prefData.connectorId;
        }
      } catch {}
    }
    if (gen !== threadPickGen) return;  // another bot or user by now: its own call fills this in
    selectedConnectorId = preferred;
    // Fall back to localStorage if DB has no preference yet, and migrate to DB
    if (!selectedConnectorId) {
      try { selectedConnectorId = localStorage.getItem(connectorStorageKey()) || ''; } catch {}
      if (selectedConnectorId) {
        inConnectorQueue(syncPreferredConnector.bind(null, selectedUserId, selectedBot, selectedConnectorId));
      }
    }
    connectorDropdown.value = selectedConnectorId;
    if (connectorDropdown.value !== selectedConnectorId) {
      selectedConnectorId = '';
      connectorDropdown.value = '';
    }
  }

  // Suppress the sidebar preference from filling a DELIBERATELY empty connector
  // slot, PER THREAD. Registered by a deep link that says the thread's connector
  // was already decided elsewhere (\`&src=wiki\`: the wiki reader's escalation
  // popover, where "(bot default)" is a real choice and is expressed as NO
  // connector on the thread). onlyIfEmpty can't protect that case — it only guards
  // threads that already HAVE a connector — so a connector-less thread got stamped
  // with whatever the sidebar remembered, silently changing which model answered.
  //
  // The registry lives HERE rather than at a call site because there are TWO
  // stamping paths (handleDeepLink, then sendMessage right before each send);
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
  var connectorStampSuppressedThreads = {};

  // A wiki page's Discuss thread (\`kind = 'wiki'\`, Discuss v2; isWikiThread
  // in thread-manager.ts) always runs on the wiki's own bot and connector, and
  // the server refuses a stamp: the selector is hidden on one.
  function suppressConnectorStamp(threadId) {
    if (threadId) connectorStampSuppressedThreads[threadId] = true;
  }

  // Stamp a connector on a thread (connectorId '' or null clears it → bot default).
  // When onlyIfEmpty=true, never overwrites an existing connector — used by the
  // deep-link and send-message paths so the Jira plugin's chosen connector
  // (already stamped on the thread) survives the sidebar's preferred-connector
  // default. The dropdown-change path passes onlyIfEmpty=false to allow the
  // user's explicit pick to override.
  // Resolves to '' when the thread has it, 'refused' or 'unknown'.
  function stampConnectorOnThread(threadId, connectorId, onlyIfEmpty) {
    return inConnectorQueue(async function() {
      // A pick that was ahead in the queue can have changed what is remembered.
      if (onlyIfEmpty) connectorId = selectedConnectorId;
      if (onlyIfEmpty && !connectorId) return '';
      var fault = await writeThreadConnector(threadId, connectorId, onlyIfEmpty);
      if (onlyIfEmpty && threadId) {
        if (fault) {
          connectorUnstamped[threadId] = true;
          connectorNotices[threadId] = fault === 'refused'
            ? 'The model could not be set on this thread: it answers with the bot default.'
            : 'The server did not confirm the model of this thread: it may answer with the bot default.';
        } else if (connectorUnstamped[threadId]) {
          delete connectorUnstamped[threadId];
          delete connectorNotices[threadId];
        }
        if (activeThreadId === threadId) { syncConnectorDropdown(); updateInspector(); }
      }
      return fault;
    });
  }

  async function writeThreadConnector(threadId, connectorId, onlyIfEmpty) {
    if (!threadId || isWikiThread(threadId)) return '';
    // Suppression applies to the preference-stamping paths only (both pass
    // onlyIfEmpty) and only to the threads that registered it. An explicit
    // dropdown pick still wins — that is the user deliberately changing this
    // thread's model, not a remembered default — and other threads are untouched.
    if (onlyIfEmpty && connectorStampSuppressedThreads[threadId]) return '';
    var effectiveId = connectorId || null;
    for (var i = 0; i < threads.length; i++) {
      if (threads[i].id === threadId) {
        var current = threads[i].connectorId || null;
        if (current === effectiveId) return '';
        if (onlyIfEmpty && current) return '';
        break;
      }
    }
    var url = '/chat/threads/' + encodeURIComponent(threadId);
    try {
      var res = await connectorRequest(url + '/connector', 'PATCH', effectiveId);
      if (res.ok) { setThreadConnector(threadId, effectiveId); return ''; }
      if (res.status < 500) return 'refused';
    } catch {}
    // No answer: the server can have done it all the same, so it is asked.
    try {
      var now = await authedFetch(url, { signal: AbortSignal.timeout(CONNECTOR_LIMIT_MS) });
      if (now.ok) {
        var has = (await now.json()).thread.connectorId || null;
        setThreadConnector(threadId, has);
        return has === effectiveId ? '' : 'refused';
      }
    } catch {}
    return 'unknown';
  }

  function setThreadConnector(threadId, connectorId) {
    connectorWrites++;
    var t = findThread(threadId);
    if (!t) return;
    var known = connectors.find(function(c) { return c.id === connectorId; });
    t.connectorId = connectorId;
    t.connectorName = known ? known.name : null;
    renderThreadList();
  }

  // Remembered as the preference only once the thread has it.
  connectorDropdown.addEventListener('change', function() {
    var pick = { threadId: activeThreadId || '', connectorId: connectorDropdown.value };
    var userId = selectedUserId;
    var botName = selectedBot;
    var storageKey = connectorStorageKey();
    connectorPicks.push(pick);
    delete connectorNotices[pick.threadId];
    var stamp = stampConnectorOnThread(pick.threadId, pick.connectorId);
    inConnectorQueue(async function() {
      var fault = await stamp;
      connectorPicks.splice(connectorPicks.indexOf(pick), 1);
      if (!fault) {
        delete connectorUnstamped[pick.threadId];
        try { localStorage.setItem(storageKey, pick.connectorId); } catch {}
        selectedConnectorId = pick.connectorId;  // another bot or user reads its own once the queue is empty
      } else if (!newestPick(pick.threadId)) {
        connectorNotices[pick.threadId] = fault === 'refused'
          ? 'The model was not changed: the server did not accept it.'
          : 'The server did not answer: the model may not have changed.';
      }
      syncConnectorDropdown();
      updateInspector();
      if (!fault) await syncPreferredConnector(userId, botName, pick.connectorId);
    });
    syncConnectorDropdown();
    updateInspector();
  });

  // What the open thread has: the pick on its way, its own model, or the one a send gives it.
  function syncConnectorDropdown() {
    var key = activeThreadId || '';
    var picked = newestPick(key);
    var notice = document.getElementById('connectorNotice');
    if (notice) {
      notice.textContent = (!picked && connectorNotices[key]) || '';
      notice.hidden = !notice.textContent;
    }
    var wiki = isWikiThread(activeThreadId);
    connectorSelector.style.display = connectors.length > 0 && !wiki ? '' : 'none';
    if (!connectors.length || wiki) return;
    var thread = findThread(activeThreadId);
    var unset = connectorUnstamped[key] || connectorStampSuppressedThreads[key];
    connectorDropdown.value = picked ? picked.connectorId : (thread && thread.connectorId) || (unset ? '' : selectedConnectorId);
  }
  `;
}
