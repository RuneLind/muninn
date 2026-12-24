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
  var selectedConnectorId = '';  // '' = bot default
  var savedConnectorId = '';     // the last one no thread refused, which a refused pick goes back to
  var connectorPicks = 0;

  function setConnectorNotice(text) {
    var el = document.getElementById('connectorNotice');
    if (!el) return;
    el.textContent = text;
    el.hidden = !text;
  }

  // Sync preferred connector to DB so extensions (Jira plugin) and page reloads get the same selection
  function syncPreferredConnector(userId, botName, connectorId) {
    if (!userId || !botName) return;
    authedFetch('/chat/preferences/' + encodeURIComponent(userId) + '/' + encodeURIComponent(botName) + '/connector', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectorId: connectorId || null }),
    }).catch(function() {});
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
        syncPreferredConnector(selectedUserId, selectedBot, selectedConnectorId);
      }
    }
    connectorDropdown.value = selectedConnectorId;
    if (connectorDropdown.value !== selectedConnectorId) {
      selectedConnectorId = '';
      connectorDropdown.value = '';
    }
    savedConnectorId = selectedConnectorId;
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
  // in thread-manager.ts) always runs on the wiki's own bot and connector: the
  // server ignores a connector on it and refuses a stamp, but
  // stampConnectorOnThread below updates the thread's label before it knows, so
  // the selector is hidden on one and never stamps it.
  function suppressConnectorStamp(threadId) {
    if (threadId) connectorStampSuppressedThreads[threadId] = true;
  }

  // Stamp a connector on a thread (connectorId '' or null clears it → bot default).
  // When onlyIfEmpty=true, never overwrites an existing connector — used by the
  // deep-link and send-message paths so the Jira plugin's chosen connector
  // (already stamped on the thread) survives the sidebar's preferred-connector
  // default. The dropdown-change path passes onlyIfEmpty=false to allow the
  // user's explicit pick to override.
  // False when the server refused it or did not answer; the thread is then as it was.
  async function stampConnectorOnThread(threadId, connectorId, onlyIfEmpty) {
    if (!threadId || isWikiThread(threadId)) return true;
    // Suppression applies to the preference-stamping paths only (both pass
    // onlyIfEmpty) and only to the threads that registered it. An explicit
    // dropdown pick still wins — that is the user deliberately changing this
    // thread's model, not a remembered default — and other threads are untouched.
    if (onlyIfEmpty && connectorStampSuppressedThreads[threadId]) return true;
    var effectiveId = connectorId || null;
    for (var i = 0; i < threads.length; i++) {
      if (threads[i].id === threadId) {
        var current = threads[i].connectorId || null;
        if (current === effectiveId) return true;
        if (onlyIfEmpty && current) return true;
        break;
      }
    }
    try {
      var res = await authedFetch('/chat/threads/' + encodeURIComponent(threadId) + '/connector', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectorId: effectiveId }),
      });
      if (!res.ok) {
        if (onlyIfEmpty) setConnectorNotice('The model could not be set on this thread: it answers with the bot default.');
        return false;
      }
      // Update local thread data
      for (var j = 0; j < threads.length; j++) {
        if (threads[j].id === threadId) {
          threads[j].connectorId = effectiveId;
          threads[j].connectorName = null;
          if (effectiveId) {
            for (var k = 0; k < connectors.length; k++) {
              if (connectors[k].id === effectiveId) { threads[j].connectorName = connectors[k].name; break; }
            }
          }
          break;
        }
      }
      renderThreadList();
      return true;
    } catch { return false; }
  }

  connectorDropdown.addEventListener('change', async function() {
    var picked = connectorDropdown.value;
    var pick = ++connectorPicks;
    var userId = selectedUserId;
    var botName = selectedBot;
    var storageKey = connectorStorageKey();
    selectedConnectorId = picked;
    setConnectorNotice('');
    updateInspector();
    // Stamp the new connector on the active thread (or clear it if "Bot default").
    // Remembered as the preference only once the thread has it.
    var stamped = !activeThreadId || await stampConnectorOnThread(activeThreadId, picked);
    var here = pick === connectorPicks && selectedUserId === userId && selectedBot === botName;
    if (stamped) {
      if (here) savedConnectorId = picked;
      try { localStorage.setItem(storageKey, picked); } catch {}
      syncPreferredConnector(userId, botName, picked);
    } else if (here) {
      selectedConnectorId = savedConnectorId;
      syncConnectorDropdown();
      setConnectorNotice('The model was not changed: the server did not accept it.');
      updateInspector();
    }
  });

  function syncConnectorDropdown() {
    setConnectorNotice('');
    var wiki = isWikiThread(activeThreadId);
    connectorSelector.style.display = connectors.length > 0 && !wiki ? '' : 'none';
    if (!connectors.length || wiki) return;

    // If active thread has its own connector, show that; otherwise show the sidebar selection
    var threadConnId = '';
    if (activeThreadId) {
      for (var i = 0; i < threads.length; i++) {
        if (threads[i].id === activeThreadId && threads[i].connectorId) {
          threadConnId = threads[i].connectorId;
          break;
        }
      }
    }

    if (threadConnId) {
      connectorDropdown.value = threadConnId;
    } else {
      connectorDropdown.value = selectedConnectorId;
    }
  }
  `;
}
