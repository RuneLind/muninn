// Connector selector functions — exported as a JS string for browser injection
// via connectorSelectorScript(). Injected INSIDE the CHAT_SCRIPT IIFE so it has
// access to IIFE-scoped variables (selectedBot, bots, threads, connectors,
// selectedUserId, activeThreadId, renderThreadList, updateInspector, escapeHtml,
// getBotInfo, isWikiThread from thread-manager.ts, etc.).

import { say } from "./chat-texts.ts";

/** Returns all connector selector functions as a browser-compatible JS string. */
export function connectorSelectorScript(): string {
  return `
  // ── Connector dropdown ──────────────────────────────────────────────────

  var connectorDropdown = document.getElementById('connectorDropdown');
  var connectorSelector = document.getElementById('connectorSelector');
  var selectedConnectorId = '';  // '' = bot default
  var connectorsUnread = false;  // the server could not read the list: \`connectors\` says nothing then

  function botModelOff() { return !!(getBotInfo() || {}).connectorOff; }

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

  function addConnectorOption(id, name) {
    var opt = document.createElement('option');
    opt.value = id;
    opt.textContent = name;
    connectorDropdown.appendChild(opt);
    return opt;
  }

  async function populateConnectorDropdown() {
    var gen = threadPickGen;
    var bot = getBotInfo();
    var defaultLabel = ${say("botDefault")};
    if (bot && bot.connector) {  // role \`user\` is not told it
      var dl = bot.connector;
      if (bot.model) dl += ' \\u00b7 ' + bot.model;
      defaultLabel = dl;
    }
    if (botModelOff()) defaultLabel = ${say("connectorOff", "defaultLabel")};
    connectorDropdown.innerHTML = '<option value=""' + (botModelOff() ? ' disabled' : '') + '>' + escapeHtml(defaultLabel) + '</option>';
    connectors.forEach(function(c) { addConnectorOption(c.id, c.name); });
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
      var kept = '';
      try { kept = localStorage.getItem(connectorStorageKey()) || ''; } catch {}
      if (connectors.some(function(c) { return c.id === kept; })) {
        selectedConnectorId = kept;
        syncPreferredConnector(selectedUserId, selectedBot, kept);
      } else if (kept && !connectorsUnread) {  // it cannot run here, or is gone
        try { localStorage.removeItem(connectorStorageKey()); } catch {}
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
  // The registry lives HERE rather than at a call site because there are THREE
  // stamping paths (handleDeepLink, sendMessage right before each send, and a
  // Jira draft); gating only the first leaves the seeded turn stamped anyway.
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
  async function stampConnectorOnThread(threadId, connectorId, onlyIfEmpty) {
    if (!threadId || isWikiThread(threadId)) return;
    // Suppression applies to the preference-stamping paths only (both pass
    // onlyIfEmpty) and only to the threads that registered it. An explicit
    // dropdown pick still wins — that is the user deliberately changing this
    // thread's model, not a remembered default — and other threads are untouched.
    if (onlyIfEmpty && connectorStampSuppressedThreads[threadId]) return;
    var effectiveId = connectorId || null;
    for (var i = 0; i < threads.length; i++) {
      if (threads[i].id === threadId) {
        var current = threads[i].connectorId || null;
        if (current === effectiveId) return;
        if (onlyIfEmpty && current) return;
        break;
      }
    }
    try {
      var res = await authedFetch('/chat/threads/' + encodeURIComponent(threadId) + '/connector', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectorId: effectiveId }),
      });
      if (res.status === 400) {  // the thread keeps what it has, and the menu says so
        var why = await res.json();
        syncConnectorDropdown();
        if (why.code === 'connector_unavailable' && !onlyIfEmpty) setLinkNotice(why.error);
        return;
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
    } catch {}
  }

  connectorDropdown.addEventListener('change', function() {
    selectedConnectorId = connectorDropdown.value;
    try { localStorage.setItem(connectorStorageKey(), selectedConnectorId); } catch {}
    syncPreferredConnector(selectedUserId, selectedBot, selectedConnectorId);
    // Stamp the new connector on the active thread (or clear it if "Bot default")
    if (activeThreadId) {
      stampConnectorOnThread(activeThreadId, selectedConnectorId);
    }
    updateInspector();
  });

  function syncConnectorDropdown() {
    connectorSelector.style.display = 'none';
    if (isWikiThread(activeThreadId)) return;

    // What the thread runs on: its own connector, else the sidebar selection a send will stamp on it,
    // or the bot's own where nothing is stamped.
    connectorDropdown.querySelectorAll('option[data-thread]').forEach(function(o) { o.remove(); });
    var threadConnId = '';
    var unlisted = false;
    if (activeThreadId) {
      for (var i = 0; i < threads.length; i++) {
        if (threads[i].id === activeThreadId && threads[i].connectorId) {
          threadConnId = threads[i].connectorId;
          // One the instance cannot run is not in the menu (/chat/bots), and a thread can still have it.
          unlisted = !connectors.some(function(c) { return c.id === threadConnId; });
          if (unlisted) {
            var name = threads[i].connectorName || '?';
            var opt = addConnectorOption(threadConnId, connectorsUnread ? name : ${say("connectorOff", "name")});
            opt.disabled = !connectorsUnread;
            opt.setAttribute('data-thread', '');
          }
          break;
        }
      }
    }

    // There while something else can be chosen: with none listed, the bot's own is the way out.
    if (connectors.length || (unlisted && !botModelOff())) connectorSelector.style.display = '';
    if (threadConnId) {
      connectorDropdown.value = threadConnId;
    } else {
      connectorDropdown.value = connectorStampSuppressedThreads[activeThreadId] ? '' : selectedConnectorId;
    }
  }
  `;
}
