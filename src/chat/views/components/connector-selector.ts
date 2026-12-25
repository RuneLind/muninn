// Connector selector functions — exported as a JS string for browser injection
// via connectorSelectorScript(). Injected INSIDE the CHAT_SCRIPT IIFE so it has
// access to IIFE-scoped variables (selectedBot, bots, threads, connectors,
// selectedUserId, activeThreadId, renderThreadList, updateInspector, escapeHtml,
// getBotInfo, findThread and isWikiThread from thread-manager.ts, etc.).

/** Returns all connector selector functions as a browser-compatible JS string. */
export function connectorSelectorScript(): string {
  return `
  // ── Connector dropdown ──────────────────────────────────────────────────

  var connectorDropdown = document.getElementById('connectorDropdown');
  var connectorSelector = document.getElementById('connectorSelector');
  var selectedConnectorId = '';  // '' = bot default; a pick counts from the click
  var acceptedConnectorId = '';  // what it goes back to when the server does not take the pick
  var pickSeq = 0;
  var pendingPick = 0;           // the newest pick while its answer is out, else 0
  var acceptedPicks = {};        // per bot and user, the newest pick the server took

  /** 'ok', 'refused' (the server said no), or 'unknown': no answer in time or a
   *  5xx, where the server may have done it all the same. */
  async function writeConnector(method, url, connectorId) {
    try {
      var res = await authedFetch(url, {
        method: method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectorId: connectorId || null }),
        signal: AbortSignal.timeout(10000),
      });
      return res.ok ? 'ok' : res.status >= 400 && res.status < 500 ? 'refused' : 'unknown';
    } catch { return 'unknown'; }
  }

  // Sync preferred connector to DB so extensions (Jira plugin) and page reloads get the same selection
  async function syncPreferredConnector(userId, botName, connectorId) {
    if (!userId || !botName) return 'ok';  // nobody to remember it for
    return writeConnector('PUT', '/chat/preferences/' + encodeURIComponent(userId) + '/' + encodeURIComponent(botName) + '/connector', connectorId);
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
    selectedConnectorId = acceptedConnectorId = '';
    pendingPick = 0;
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
      try { selectedConnectorId = localStorage.getItem(connectorStorageKey(selectedBot)) || ''; } catch {}
      if (selectedConnectorId) {
        syncPreferredConnector(selectedUserId, selectedBot, selectedConnectorId);
      }
    }
    connectorDropdown.value = selectedConnectorId;
    if (connectorDropdown.value !== selectedConnectorId) {
      selectedConnectorId = '';
      connectorDropdown.value = '';
    }
    acceptedConnectorId = selectedConnectorId;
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
  //
  // A thread whose remembered model the server refused joins it too, so it is not
  // tried again before every message. Both run on the bot's default, and the
  // dropdown says so (syncConnectorDropdown).
  var connectorStampSuppressedThreads = {};

  // A wiki page's Discuss thread (\`kind = 'wiki'\`, Discuss v2; isWikiThread
  // in thread-manager.ts) always runs on the wiki's own bot and connector: the
  // server ignores a connector on it and refuses a stamp, so the selector is
  // hidden on one and never stamps it.
  function suppressConnectorStamp(threadId) {
    if (threadId) connectorStampSuppressedThreads[threadId] = true;
    showThreadConnector();
  }

  // The dropdown and the inspector say what the open thread has, unless a pick is still out.
  function showThreadConnector() {
    if (pendingPick) return;
    syncConnectorDropdown();
    updateInspector();
  }

  // Stamp a connector on a thread (connectorId '' or null clears it → bot default).
  // When onlyIfEmpty=true, never overwrites an existing connector — used by the
  // deep-link and send-message paths so the Jira plugin's chosen connector
  // (already stamped on the thread) survives the sidebar's preferred-connector
  // default. The dropdown-change path passes onlyIfEmpty=false to allow the
  // user's explicit pick to override.
  //
  // The thread's label changes only when the server took it, and never to an
  // older choice than the one it shows. Resolves writeConnector's answer.
  var stampSeq = 0;
  var threadStamps = {};  // per thread: the newest one sent, and the newest one taken
  async function stampConnectorOnThread(threadId, connectorId, onlyIfEmpty) {
    if (!threadId || isWikiThread(threadId)) return;
    // Suppression applies to the preference-stamping paths only (both pass
    // onlyIfEmpty) and only to the threads that registered it. An explicit
    // dropdown pick still wins — that is the user deliberately changing this
    // thread's model, not a remembered default — and other threads are untouched.
    if (onlyIfEmpty && connectorStampSuppressedThreads[threadId]) return;
    var effectiveId = connectorId || null;
    function current() { return (findThread(threadId) || {}).connectorId || null; }
    // An explicit pick is always sent: the label can be older than a pick still out.
    if (onlyIfEmpty && current()) return;
    var seq = ++stampSeq;
    var stamps = threadStamps[threadId] = threadStamps[threadId] || { sent: 0, taken: 0 };
    stamps.sent = seq;
    var outcome = await writeConnector('PATCH', '/chat/threads/' + encodeURIComponent(threadId) + '/connector', effectiveId);
    if (outcome === 'ok') {
      if (seq < stamps.taken) return outcome;
      stamps.taken = seq;
      // Update local thread data
      var thread = findThread(threadId);
      if (thread) {
        var connector = connectors.find(function(c) { return c.id === effectiveId; });
        thread.connectorId = effectiveId;
        thread.connectorName = connector ? connector.name : null;
      }
      renderThreadList();
      showThreadConnector();
    } else if (onlyIfEmpty && seq === stamps.sent && !current()) {
      if (outcome === 'refused') suppressConnectorStamp(threadId);
      if (activeThreadId === threadId) {
        showChatTransientError(outcome === 'refused'
          ? 'The server did not accept the remembered model, so this thread answers with the bot\u2019s default.'
          : 'The server gave no clear answer about the model, so this thread may answer with the bot\u2019s default.');
      }
    }
    return outcome;
  }

  // The thread decides whether a pick is taken, and only then is it remembered;
  // with no thread open, the write of the remembered one decides.
  connectorDropdown.addEventListener('change', async function() {
    var id = connectorDropdown.value;
    var threadId = activeThreadId, userId = selectedUserId, botName = selectedBot;
    var pick = pendingPick = ++pickSeq;
    selectedConnectorId = id;
    updateInspector();
    var outcome = await (threadId ? stampConnectorOnThread(threadId, id) : syncPreferredConnector(userId, botName, id));

    var newest = pick === pendingPick;
    if (newest) pendingPick = 0;
    var owner = botName + ' ' + userId;
    var taken = outcome === 'ok' && pick > (acceptedPicks[owner] || 0);
    if (taken) {
      acceptedPicks[owner] = pick;
      try { localStorage.setItem(connectorStorageKey(botName), id); } catch {}
      if (threadId) syncPreferredConnector(userId, botName, id);
    }
    if (selectedBot !== botName || selectedUserId !== userId) return;
    if (taken) acceptedConnectorId = id;
    if (pendingPick) return;
    selectedConnectorId = acceptedConnectorId;
    showThreadConnector();
    if (newest && outcome !== 'ok' && activeThreadId === threadId) {
      showChatTransientError(outcome === 'refused'
        ? 'The model was not changed: the server did not accept the choice.'
        : 'The model may not have been changed: the server gave no clear answer.');
    }
  });

  function syncConnectorDropdown() {
    var wiki = isWikiThread(activeThreadId);
    connectorSelector.style.display = connectors.length > 0 && !wiki ? '' : 'none';
    if (!connectors.length || wiki) return;

    // If active thread has its own connector, show that; otherwise the sidebar
    // selection its next message is stamped with, or the bot default when none is
    var own = (findThread(activeThreadId) || {}).connectorId;
    connectorDropdown.value = own || (connectorStampSuppressedThreads[activeThreadId] ? '' : selectedConnectorId);
  }
  `;
}
