// Connector selector functions — exported as a JS string for browser injection
// via connectorSelectorScript(). Injected INSIDE the CHAT_SCRIPT IIFE so it has
// access to IIFE-scoped variables (selectedBot, bots, threads, connectors,
// selectedUserId, activeThreadId, renderThreadList, updateInspector, escapeHtml,
// getBotInfo, keepPlace, findThread, isWikiThread and readOneThread from
// thread-manager.ts, etc.).

/** Returns all connector selector functions as a browser-compatible JS string. */
export function connectorSelectorScript(): string {
  return `
  // ── Connector dropdown ──────────────────────────────────────────────────

  var connectorDropdown = document.getElementById('connectorDropdown');
  var connectorSelector = document.getElementById('connectorSelector');
  var selectedConnectorId = '';  // '' = bot default

  var PICK_REFUSED = 'The model was not changed: the server did not accept the choice.';
  var PICK_UNKNOWN = 'The model may not have been changed: the server gave no clear answer.';
  var STAMP_REFUSED = 'The server did not accept the remembered model, so this thread answers with the bot\u2019s default.';
  var modelNotice = null;             // { threadId (null: none open), text, connectorId it speaks of }: one at a time
  var lastPick = null;                // the newest pick, in any thread or none
  var threadPicks = {};               // thread id -> its newest pick, until that fails: it answers for an earlier one

  function setModelNotice(threadId, text, connectorId) {
    if (text) modelNotice = { threadId: threadId || null, text: text, connectorId: connectorId };
    else if (modelNotice && modelNotice.threadId === (threadId || null)) modelNotice = null;
    showModelNotice();
  }

  function showModelNotice() {
    var thread = modelNotice && findThread(modelNotice.threadId);
    // Dropped for good once untrue: the thread has that model by now, or any
    // model where the bot's default was to answer. One said with no thread
    // open goes when one is.
    if (thread ? (thread.connectorId || null) === modelNotice.connectorId || (thread.connectorId && modelNotice.text === STAMP_REFUSED)
      : modelNotice && !modelNotice.threadId && activeThreadId) modelNotice = null;
    var el = document.getElementById('chatModelNotice');
    var text = modelNotice && modelNotice.threadId === (activeThreadId || null) ? modelNotice.text : '';
    if (el.textContent !== text) keepPlace(function() {
      el.textContent = text;
      el.hidden = !text;
    });
  }

  /** The route's own answer: 200, or 400, 403, 404 or 409 for a refusal. Status
   *  0 for anything else: the server may have done it all the same. */
  async function writeModel(method, url, body) {
    try {
      var res = await authedFetch(url, {
        method: method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      var answer = await res.json();
      if (res.ok ? answer.ok === true : [400, 403, 404, 409].includes(res.status) && !!answer.error) return { status: res.status, connectorId: answer.connectorId };
    } catch {}
    return { status: 0 };
  }

  // Sync preferred connector to DB so extensions (Jira plugin) and page reloads get the same selection.
  // True when the server refused it.
  async function syncPreferredConnector(userId, botName, connectorId) {
    if (!userId || !botName) return false;
    var answer = await writeModel('PUT', '/chat/preferences/' + encodeURIComponent(userId) + '/' + encodeURIComponent(botName) + '/connector', { connectorId: connectorId || null });
    if (answer.status >= 400) forgetModel(userId, botName, connectorId);
    return answer.status >= 400;
  }

  /** The stored preference, '' for none; null when it could not be read. */
  async function readPreferredConnector(userId, botName) {
    try {
      var res = await authedFetch('/chat/preferences/' + encodeURIComponent(userId) + '/' + encodeURIComponent(botName));
      return res.ok ? (await res.json()).connectorId || '' : null;
    } catch { return null; }
  }

  // The server refused this remembered model: the stored one takes its place,
  // unless another has been picked, before or during the read.
  async function forgetModel(userId, botName, connectorId) {
    try { if (localStorage.getItem(connectorStorageKey(botName)) === connectorId) localStorage.removeItem(connectorStorageKey(botName)); } catch {}
    var stored = await readPreferredConnector(userId, botName);
    if (selectedUserId !== userId || selectedBot !== botName || selectedConnectorId !== connectorId) return;
    selectedConnectorId = connectors.some(function(c) { return c.id === stored; }) ? stored : '';
    syncConnectorDropdown();
    updateInspector();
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
    var preferred = selectedUserId && selectedBot ? await readPreferredConnector(selectedUserId, selectedBot) : '';
    if (gen !== threadPickGen) return;  // another bot or user by now: its own call fills this in
    selectedConnectorId = preferred || '';
    // Fall back to localStorage if DB has no preference yet, and migrate to DB
    // (not over one that could not be read)
    if (!selectedConnectorId) {
      try { selectedConnectorId = localStorage.getItem(connectorStorageKey(selectedBot)) || ''; } catch {}
      if (selectedConnectorId && preferred !== null) {
        syncPreferredConnector(selectedUserId, selectedBot, selectedConnectorId);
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
  // stamping paths (sendPendingMessage for the seed, sendMessage before each send);
  // gating only the first leaves the reader's own messages stamped.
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
  // server ignores a connector on it and refuses a stamp, so
  // the selector is hidden on one and never stamps it.
  function suppressConnectorStamp(threadId) {
    if (threadId) connectorStampSuppressedThreads[threadId] = true;
  }

  // Stamp a connector on a thread (connectorId '' or null clears it → bot default).
  // When onlyIfEmpty=true, never overwrites a listed thread's connector — used by the
  // deep-link and send-message paths so the Jira plugin's chosen connector
  // (already stamped on the thread) survives the sidebar's preferred-connector
  // default. The dropdown-change path passes onlyIfEmpty=false to allow the
  // user's explicit pick to override.
  async function stampConnectorOnThread(threadId, connectorId, onlyIfEmpty, preferenceRefused) {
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
    var userId = selectedUserId, botName = selectedBot, pick = threadPicks[threadId];
    // A pick made in this thread since then is the one to tell of.
    function overtaken() { return !!threadPicks[threadId] && threadPicks[threadId] !== pick; }
    function label() { return (findThread(threadId) || {}).connectorId; }
    // A thread the page does not list (\`slack:\`) takes the page's model: the
    // page could not show one the server kept.
    var listed = !!findThread(threadId);
    var body = { connectorId: effectiveId };
    if (onlyIfEmpty && listed) body.onlyIfEmpty = true;
    var answer = await writeModel('PATCH', '/chat/threads/' + encodeURIComponent(threadId) + '/connector', body);
    if (answer.status === 200 && answer.connectorId === undefined) answer.status = 0;
    if (answer.status === 400) forgetModel(userId, botName, connectorId || '');

    if (answer.status === 200) {
      labelThread(threadId, answer.connectorId);
      setModelNotice(threadId, '');
    } else if (onlyIfEmpty) {
      if (answer.status === 400 && !overtaken()) setModelNotice(threadId, listed ? STAMP_REFUSED : PICK_REFUSED, effectiveId);
      return;  // not known: the next message tries again
    } else {
      var before = label();
      var row = answer.status ? null : await readOneThread(threadId);
      // Older than the label when a later pick was accepted during the read.
      if (row && row !== 'gone' && (!overtaken() || label() === before)) labelThread(threadId, row.connectorId, row.connectorName);
      // A thread with no model runs on the remembered one: a choice kept there
      // stands. Not after a 400: that model is gone (forgetModel).
      var stands = answer.status > 400 && !before && !(await preferenceRefused) && !label();
      if (overtaken()) return;
      if (!row || (row.connectorId || null) !== effectiveId) {
        delete threadPicks[threadId];
        if (!stands) setModelNotice(threadId, answer.status ? PICK_REFUSED : PICK_UNKNOWN, effectiveId);
      }
    }
    if (threadId !== activeThreadId || overtaken()) return;
    syncConnectorDropdown();
    updateInspector();
  }

  /** What the server has said the thread has. */
  function labelThread(threadId, connectorId, name) {
    var thread = findThread(threadId);
    if (!thread) return;
    var connector = connectors.find(function(c) { return c.id === connectorId; });
    thread.connectorId = connectorId || null;
    thread.connectorName = connector ? connector.name : name || null;
    renderThreadList();
  }

  connectorDropdown.addEventListener('change', function() {
    var userId = selectedUserId, botName = selectedBot;
    var pick = lastPick = { threadId: activeThreadId };
    threadPicks[activeThreadId] = pick;
    setModelNotice(activeThreadId, '');
    selectedConnectorId = connectorDropdown.value;
    try { localStorage.setItem(connectorStorageKey(selectedBot), selectedConnectorId); } catch {}
    var connectorId = selectedConnectorId;
    var preferenceRefused = syncPreferredConnector(userId, botName, connectorId);
    preferenceRefused.then(function(refused) {
      // With no thread to write, only this tells of it. The bot's default is ''
      // here, which no thread «has»: the refusal stands where the thread is empty.
      if (!refused || pick.threadId || lastPick !== pick || selectedUserId !== userId || selectedBot !== botName) return;
      setModelNotice(isWikiThread(activeThreadId) ? null : activeThreadId, PICK_REFUSED, connectorId);
    });
    // Stamp the new connector on the active thread (or clear it if "Bot default")
    if (activeThreadId) {
      stampConnectorOnThread(activeThreadId, connectorId, false, preferenceRefused);
    }
    updateInspector();
  });

  function syncConnectorDropdown() {
    showModelNotice();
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
