// Connector selector functions — exported as a JS string for browser injection
// via connectorSelectorScript(). Injected INSIDE the CHAT_SCRIPT IIFE so it has
// access to IIFE-scoped variables (selectedBot, bots, threads, connectors,
// selectedUserId, activeThreadId, renderThreadList, updateInspector, escapeHtml,
// getBotInfo, keepPlace, READ_LIMIT_MS, findThread, isWikiThread and
// readOneThread from thread-manager.ts, etc.).

/** Returns all connector selector functions as a browser-compatible JS string. */
export function connectorSelectorScript(): string {
  return `
  // ── Connector dropdown ──────────────────────────────────────────────────

  var connectorDropdown = document.getElementById('connectorDropdown');
  var connectorSelector = document.getElementById('connectorSelector');
  // The remembered model, '' = bot default. It changes only when a pick was accepted.
  var selectedConnectorId = '';
  var openPick = null;           // the pick whose answer is out: one at a time
  var acceptedPick = null;       // the pick accepted last: it is remembered once
  var readingPreference = null;  // from a bot or user switch until its remembered model is read: that switch's own object

  // What the page knows of a thread's model beside its row in \`threads\`, by
  // thread id ('' for none open):
  //   notice             { text, pick }, the sentence and the pick it is about
  //   unstamped          the remembered model is not sent for it
  //   connectorId, connectorName, at   what a write or a settling read said last, and when
  //   out, started       its writes: how many are out, how many there have been
  //   unsettled, picks   what the row holds must be read once no write is out;
  //                      the picks since it was last certain
  var threadModels = {};
  var modelSeq = 0;
  function modelOf(threadId) {
    var key = threadId || '';
    return threadModels[key] || (threadModels[key] = { out: 0, started: 0, unsettled: false, picks: [] });
  }

  var PICK_REFUSED = 'The model was not changed: the server did not accept the choice.';
  var PICK_SENT_MEANWHILE = ' The message you sent meanwhile was answered with the bot\u2019s default.';
  var PICK_UNKNOWN = 'The model may not have been changed: the server gave no clear answer. Reload the page to see which one it is.';
  var PICK_OVERTAKEN = 'This thread did not keep the model you chose: another one reached the server after it. Choose again to change it.';
  var STAMP_REFUSED = 'The server did not accept the remembered model, so this thread answers with the bot\u2019s default.';
  var STAMP_UNKNOWN = 'The server gave no clear answer about the remembered model, so this thread may answer with the bot\u2019s default. The next message tries it again.';

  /** \`outcome\` is 'ok' or 'refused' when the route itself says so; else
   *  'unknown': the server may have done it all the same. */
  async function writeConnector(method, url, body) {
    try {
      var res = await authedFetch(url, {
        method: method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(READ_LIMIT_MS),
      });
      var answer = await res.json();
      if (res.ok) return { outcome: answer.ok === true ? 'ok' : 'unknown', connectorId: answer.connectorId };
      return { outcome: [400, 403, 404, 409].includes(res.status) ? 'refused' : 'unknown', gone: res.status === 404 };
    } catch { return { outcome: 'unknown' }; }
  }

  // Sync preferred connector to DB so extensions (Jira plugin) and page reloads get the same selection
  async function syncPreferredConnector(userId, botName, connectorId) {
    if (!userId || !botName) return { outcome: 'ok' };  // nobody to remember it for
    return writeConnector('PUT', '/chat/preferences/' + encodeURIComponent(userId) + '/' + encodeURIComponent(botName) + '/connector', { connectorId: connectorId || null });
  }

  // Every write of a thread's model. Two at the same time can reach the server
  // in either order, and one without an answer may have been done: then the
  // thread is read once none is out. Nothing here waits for that read.
  async function writeThreadModel(threadId, body) {
    var m = modelOf(threadId);
    m.started++;
    if (m.out++) m.unsettled = true;
    var answer = await writeConnector('PATCH', '/chat/threads/' + encodeURIComponent(threadId) + '/connector', body);
    m.out--;
    if (answer.outcome === 'ok' && answer.connectorId === undefined) answer.outcome = 'unknown';
    if (answer.outcome === 'unknown') m.unsettled = true;
    if (answer.outcome === 'ok') learnModel(threadId, answer.connectorId);
    if (m.out) return answer;
    if (m.unsettled) settleModel(threadId);
    else m.picks = [];
    return answer;
  }

  async function settleModel(threadId) {
    var m = modelOf(threadId);
    var started = m.started;
    var row = await readOneThread(threadId);
    if (m.started !== started) return;  // the write since then settles it
    var picks = m.picks;
    var last = picks.filter(function(p) { return p.threadId; }).pop();
    if (!row) {
      if (last && last.outcome === 'ok') sayPick(last, PICK_UNKNOWN);
    } else {
      m.unsettled = false;
      m.picks = [];
      if (row !== 'gone') {
        learnModel(threadId, row.connectorId, row.connectorName);
        var stands = picks.filter(function(p) { return p.connectorId === ownModel(threadId); }).pop();
        if (stands) acceptPick(stands);
        if (last && last !== stands) sayPick(last);
      }
    }
    showConnector();
  }

  /** The server has said which model the thread has. */
  function learnModel(threadId, connectorId, name) {
    var m = modelOf(threadId);
    var connector = connectors.find(function(c) { return c.id === connectorId; });
    m.connectorId = connectorId || null;
    m.connectorName = connector ? connector.name : name || null;
    m.at = ++modelSeq;
    var thread = findThread(threadId);
    if (thread) {
      labelThread(thread, m);
      renderThreadList();
    }
    checkModelNotice(threadId);
  }

  function labelThread(thread, model) {
    thread.connectorId = model.connectorId;
    thread.connectorName = model.connectorName;
  }

  /** A list of threads read since \`since\`: what was learned meanwhile is newer. */
  function keepNewerModels(list, since) {
    list.forEach(function(t) { if (modelOf(t.id).at > since) labelThread(t, modelOf(t.id)); });
    return list;
  }

  function ownModel(threadId) {
    return (findThread(threadId) || modelOf(threadId)).connectorId || '';
  }

  // Drops the thread's notice when what the thread has makes it untrue.
  function checkModelNotice(threadId) {
    var m = modelOf(threadId);
    if (!m.notice) return;
    var pick = m.notice.pick;
    if (!pick && ownModel(threadId)) delete m.notice;
    else if (pick && pick.threadId && m.notice.text === PICK_UNKNOWN && pick.connectorId === ownModel(threadId)) acceptPick(pick);
  }

  function isHere(pick) { return pick.botName === selectedBot && pick.userId === selectedUserId; }

  /** The pick that is out, if a message in this thread is to carry it. */
  function pickFor(threadId) {
    if (!openPick || !isHere(openPick)) return null;
    return openPick.threadId === threadId || (!openPick.threadId && !modelOf(threadId).unstamped) ? openPick : null;
  }

  // The pick stands: it is remembered, for the bot and user it was made for.
  // Every path that learns so comes here, and it counts once.
  function acceptPick(pick) {
    [pick.threadId, pick.saidIn, ''].forEach(function(id) { delete modelOf(id).notice; });
    if (!pick.threadId) modelOf('').picks = [];
    if (acceptedPick === pick) return;
    acceptedPick = pick;
    if (isHere(pick)) selectedConnectorId = pick.connectorId;
    try { localStorage.setItem(connectorStorageKey(pick.botName), pick.connectorId); } catch {}
    if (!pick.threadId && pick.outcome === 'ok') return;  // that was the write of it
    pick.saving = true;
    syncPreferredConnector(pick.userId, pick.botName, pick.connectorId).then(function() { pick.saving = false; });
  }

  // The pick does not stand, or may not. One made with no thread open is told
  // of in the thread it was sent for, else in the one that is open now.
  function sayPick(pick, text) {
    if (!pick.threadId && !pick.sentIn && !isHere(pick)) return;
    var id = pick.threadId || pick.sentIn || (isWikiThread(activeThreadId) ? '' : activeThreadId);
    // An earlier one may still have changed it.
    var unknown = pick.outcome === 'unknown' || modelOf(pick.threadId).picks.some(function(p) { return p !== pick && p.outcome === 'unknown'; });
    pick.saidIn = id;
    modelOf(id).notice = { pick: pick, text: text || (unknown ? PICK_UNKNOWN
      : pick.outcome === 'ok' ? PICK_OVERTAKEN
      : PICK_REFUSED + (pick.sentIn ? PICK_SENT_MEANWHILE : '')) };
  }

  function connectorStorageKey(botName) {
    return 'muninn-connector-' + (botName || 'default');
  }

  async function populateConnectorDropdown() {
    // Only another switch takes over from this read; a pick accepted since the
    // read was sent, or whose own write was still out then, is newer than it.
    var mine = readingPreference;
    var before = acceptedPick && !acceptedPick.saving ? acceptedPick : null;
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
    if (mine !== readingPreference) return;
    if (acceptedPick && acceptedPick !== before && isHere(acceptedPick)) preferred = acceptedPick.connectorId;
    // Fall back to localStorage if DB has no preference yet, and migrate to DB
    else if (!preferred) {
      try { preferred = localStorage.getItem(connectorStorageKey(selectedBot)) || ''; } catch {}
      if (!isKnown(preferred)) preferred = '';
      if (preferred && answered) syncPreferredConnector(selectedUserId, selectedBot, preferred);
    }
    selectedConnectorId = isKnown(preferred) ? preferred : '';
    readingPreference = null;
    showConnector();
  }

  function isKnown(connectorId) {
    return connectors.some(function(c) { return c.id === connectorId; });
  }

  // Suppress the sidebar preference from filling a DELIBERATELY empty connector
  // slot, PER THREAD. Registered by a deep link that says the thread's connector
  // was already decided elsewhere (\`&src=wiki\`: the wiki reader's escalation
  // popover, where "(bot default)" is a real choice and is expressed as NO
  // connector on the thread). A thread that already HAS a connector keeps it, but
  // that cannot protect one that is empty on purpose, so a connector-less thread got stamped
  // with whatever the sidebar remembered, silently changing which model answered.
  //
  // It lives HERE rather than at a call site because two senders stamp: a waiting
  // message (sendPendingMessage) and every one the reader types (sendMessage),
  // each once per message. Gating only the first leaves the reader's own stamped.
  //
  // It is kept by THREAD (\`unstamped\` in threadModels) and never released. A
  // single boolean released after the seeded turn protected exactly one message:
  // the reader's SECOND message in the same connector-less thread went through
  // sendMessage's stamp and picked up the sidebar preference after all — the
  // same silent model swap, one turn later.
  // KNOWN LIMITATION (accepted): it is page-session memory, so opening that
  // thread in a fresh tab — without the \`src=wiki\` deep link — is not protected. Fixing that needs a durable "this thread means bot default" fact,
  // which the threads table cannot currently express (no connector IS the value).
  //
  // A thread whose remembered model the server refused is marked too, or every
  // message would try it again. Both run on the bot's default, and the dropdown
  // says so.
  //
  // A wiki page's Discuss thread (\`kind = 'wiki'\`, Discuss v2; isWikiThread
  // in thread-manager.ts) always runs on the wiki's own bot and connector: the
  // server ignores a connector on it and refuses a stamp, so the selector is
  // hidden on one and never stamps it.
  function suppressConnectorStamp(threadId) {
    if (threadId) modelOf(threadId).unstamped = true;
    showConnector();
  }

  // Before a send: a thread with no model of its own gets the one the dropdown
  // shows, an open pick before the remembered one. A thread that has one keeps
  // it (the Jira plugin's chosen connector is already on the thread), also when
  // the page does not know of it: the server fills an empty one only.
  async function stampConnectorBeforeSend(threadId) {
    if (!threadId || isWikiThread(threadId)) return;
    var m = modelOf(threadId);
    // The other sentences still say what the thread runs on.
    if (m.notice && m.notice.pick && m.notice.text !== PICK_UNKNOWN) {
      delete m.notice;
      syncConnectorDropdown();
    }
    var pick = pickFor(threadId);
    var connectorId = pick ? pick.connectorId : m.unstamped ? '' : selectedConnectorId;
    if (!connectorId || ownModel(threadId)) return;
    if (pick && !pick.threadId) m.picks.push(pick);
    var notice = m.notice;
    var answer = await writeThreadModel(threadId, { connectorId: connectorId, onlyIfEmpty: true });
    if (answer.outcome === 'ok') {
      if (m.notice === notice) delete m.notice;
      if (pick && pick.connectorId === answer.connectorId) acceptPick(pick);
    } else if (answer.gone) {
      return;  // no thread, so nothing to say of its model
    } else if (pick && pick.outcome !== 'ok' && answer.outcome === 'refused') {
      pick.sentIn = threadId;
      if (pick.outcome === 'refused') sayPick(pick);
    } else if (!(pick && pick.threadId) && !ownModel(threadId)) {  // else the pick's own answer tells
      if (answer.outcome === 'refused') m.unstamped = true;
      if (!m.notice || m.notice.text !== PICK_UNKNOWN) m.notice = { text: m.unstamped ? STAMP_REFUSED : STAMP_UNKNOWN };
    }
    showConnector();
  }

  // The thread decides whether a pick is accepted, and only then is it
  // remembered. With no thread open the write of the remembered one decides.
  connectorDropdown.addEventListener('change', async function() {
    var pick = openPick = { threadId: activeThreadId, connectorId: connectorDropdown.value, botName: selectedBot, userId: selectedUserId };
    var m = modelOf(pick.threadId);
    m.picks.push(pick);
    delete m.notice;
    showConnector();
    pick.outcome = (await (pick.threadId
      ? writeThreadModel(pick.threadId, { connectorId: pick.connectorId || null })
      : syncPreferredConnector(pick.userId, pick.botName, pick.connectorId))).outcome;
    if (openPick === pick) openPick = null;
    // The write of a message sent meanwhile can have been accepted with it.
    if (pick.outcome === 'ok' || acceptedPick === pick) acceptPick(pick);
    else sayPick(pick);
    showConnector();
  });

  function showConnector() {
    syncConnectorDropdown();
    updateInspector();  // it names the dropdown's model
  }

  // The one place that says which model the open thread has: the dropdown's
  // value, whether it can be used, and the thread's notice.
  var focusLostIn = '';  // the view whose dropdown was disabled with the focus on it
  function syncConnectorDropdown() {
    var el = document.getElementById('chatModelNotice');
    var said = modelOf(activeThreadId).notice;
    // With no remembered model there is none to speak of, and none to try again.
    var text = said && (said.pick || selectedConnectorId) ? said.text : '';
    if (el.textContent !== text) keepPlace(function() {
      el.textContent = text;
      el.hidden = !text;
    });

    var busy = !!readingPreference || !!(openPick && isHere(openPick));
    // Disabling it drops the keyboard focus, so it gets it back.
    var view = JSON.stringify([selectedBot, selectedUserId, activeThreadId]);
    if (busy && !connectorDropdown.disabled) focusLostIn = document.activeElement === connectorDropdown ? view : '';
    connectorDropdown.disabled = busy;
    if (!busy) {
      if (focusLostIn === view && document.activeElement === document.body) connectorDropdown.focus();
      focusLostIn = '';
    }

    var wiki = isWikiThread(activeThreadId);
    connectorSelector.style.display = connectors.length > 0 && !wiki ? '' : 'none';
    if (!connectors.length || wiki) return;

    var pick = pickFor(activeThreadId);
    connectorDropdown.value = pick && pick.threadId === activeThreadId ? pick.connectorId
      : ownModel(activeThreadId) || (pick ? pick.connectorId : modelOf(activeThreadId).unstamped ? '' : selectedConnectorId);
  }
  `;
}
