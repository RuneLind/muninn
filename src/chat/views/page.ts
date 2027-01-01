import { SHARED_STYLES, renderNav } from "../../dashboard/views/shared-styles.ts";
import { agentStatusStyles, agentStatusHtml, agentStatusScript } from "../../dashboard/views/components/agent-status-ui.ts";
import { requestProgressStyles, requestProgressHtml, requestProgressScript } from "../../dashboard/views/components/request-progress-ui.ts";
import { botSelectorStyles, botSelectorHtml } from "../../dashboard/views/components/bot-selector.ts";
import { helpersClientScript } from "../../dashboard/views/components/helpers-client.ts";
import { docPanelStyles, docPanelHtml, docPanelScript } from "../../dashboard/views/components/doc-panel.ts";
import { MARKED_SCRIPT } from "../../dashboard/views/components/marked-script.ts";
import { chatStyles } from "./components/chat-styles.ts";
import { webFormatClientScript } from "./components/web-format-client.ts";
import { inspectorPanelScript, noInspectorScript } from "./components/inspector-panel.ts";
import { inspectorPanelClientScript } from "./components/inspector-panel-client.ts";
import { streamingUiScript } from "./components/streaming-ui.ts";
import { noProgressStripScript, progressStripScript } from "./components/progress-strip.ts";
import { chatNoticeScript } from "./components/chat-notice-ui.ts";
import { jiraEntryScript } from "./components/jira-entry.ts";
import { jiraEntryClientScript } from "./components/jira-entry-client.ts";
import { jiraCardScript } from "./components/jira-card.ts";
import { jiraCardClientScript } from "./components/jira-card-client.ts";
import { keptSendsScript } from "./components/kept-sends.ts";
import { connectorSelectorScript } from "./components/connector-selector.ts";
import { researchCardScript } from "./components/research-card.ts";
import { threadManagerScript } from "./components/thread-manager.ts";
import { wikiThreadBarScript } from "./components/wiki-thread-bar.ts";
import { knowledgeLinksScript } from "./components/knowledge-links.ts";
import { authedFetchScript, EXPIRED_BANNER_ID } from "./components/authed-fetch.ts";
import { sourcePanelClientScript } from "./components/source-panel-client.ts";
import { sourcePanelStyles } from "./components/source-panel-styles.ts";
import { sourceChecksScript, sourceCheckStyles, sourceCheckTextScript } from "./components/source-checks.ts";
import { threadReadMergeScript } from "./components/thread-read-merge.ts";
import { resolveServingProfile } from "../../config.ts";
import { droppedRouteGroups } from "../../dashboard/route-groups.ts";
import { decideZone, LOGIN_URL_HINT } from "../../auth/zones.ts";
import type { AuthRole } from "../../auth/role.ts";
import type { IdentityProvider } from "../../auth/introspect.ts";
import { startExamplesScript } from "./components/start-question.ts";
import { chatLanguage, chatText, say } from "./components/chat-texts.ts";
import { wsRetryScript, WS_STALLED_NOTICE_ID } from "./components/ws-retry.ts";

const TRACES_PAGE = "/traces";

export async function renderChatPage(opts?: { role?: AuthRole | null; authProvider?: IdentityProvider | null; quizHref?: string | null }): Promise<string> {
  const [webFormatScript, helpersScript, inspectorScript, jiraEntryBundle, jiraCardBundle, sourcePanelBundle] =
    await Promise.all([
      webFormatClientScript(),
      helpersClientScript(),
      inspectorPanelClientScript(),
      jiraEntryClientScript(),
      jiraCardClientScript(),
      sourcePanelClientScript(),
    ]);
  // Where the pod serves no such page there is none to open, whoever asks.
  const mayOpenTraces = !droppedRouteGroups(resolveServingProfile()).has("traces")
    && decideZone({ method: "GET", path: TRACES_PAGE, role: opts?.role }).allowed;
  // Role `user` gets the answers, their sources and their own threads. What tells a developer about the bot
  // (the Details and Agents panels, the steps of a run) is not on their page, and nothing asks for its data.
  const plain = opts?.role === "user";
  return `<!DOCTYPE html>
<html lang="${chatLanguage()}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <title>${chatText("title")}</title>
  <style>
    ${SHARED_STYLES}
    ${agentStatusStyles()}
    ${requestProgressStyles()}
    ${botSelectorStyles()}
    ${chatStyles()}
    ${sourceCheckStyles()}
    ${sourcePanelStyles()}
    ${docPanelStyles("docSlideIn")}
  </style>
</head>
<body>
  ${renderNav("chat", { headerLeftExtra: (plain ? "" : agentStatusHtml()) + botSelectorHtml(chatText("allBots")), role: opts?.role, quizHref: opts?.quizHref })}

  <div class="sim-layout${plain ? " sources-only" : ""}">
    <!-- Left: Threads sidebar -->
    <div class="sim-sidebar">
      <div class="sidebar-user-selector" id="userSelectorContainer" style="display:none">
        <label for="userSelector">${chatText("user")}</label>
        <select id="userSelector"></select>
      </div>
      <div class="sidebar-connector" id="connectorSelector" style="display:none">
        <label for="connectorDropdown">${chatText("model")}</label>
        <select id="connectorDropdown"></select>
      </div>
      <div class="sidebar-header">
        <h3>${chatText("threads")}</h3>
        <button class="new-thread-btn" id="newThreadBtn">${chatText("newThreadButton")}</button>
        <button type="button" class="drawer-shut">&times;</button>
      </div>
      <div class="thread-list" id="threadList">
        <div class="empty-state">${chatText("selectBot")}</div>
      </div>
    </div>

    <!-- Center: Chat view -->
    <div class="sim-chat">
      <div class="chat-header" id="chatHeader">
        <button type="button" class="drawer-btn" id="threadsBtn"></button>
        <div class="chat-header-left">
          <span class="chat-title">${chatText("selectThread")}</span>
          <div class="chat-description" id="chatDescription"></div>
        </div>
        <button class="chat-header-pill auto-respond-pill" id="autoRespondPill" hidden></button>
        <span class="chat-status" id="chatStatus"></span>
        <button type="button" class="drawer-btn" id="sideBtn"></button>
      </div>
      <div class="chat-wiki-bar" id="chatWikiBar" hidden></div>
      <div class="chat-link-notice" id="chatLinkNotice" role="status" hidden></div>
      <div class="chat-link-notice" id="chatStartNotice" role="alert" hidden><span></span> <button type="button" class="chat-wiki-btn">${chatText("tryAgain")}</button></div>
      <div class="chat-body">
        <div class="chat-messages" id="chatMessages">
          <div class="empty-state">${chatText("selectFromSidebar")}</div>
        </div>
        ${plain ? "" : requestProgressHtml()}
      </div>
      <div class="chat-refusal" id="chatRefusal" role="alert" hidden></div>
      ${plain ? `<div class="chat-privacy-note" id="chatPrivacyNote">${chatText("privacy")}</div>` : ""}
      <div class="chat-input">
        <textarea id="chatInput" placeholder="${chatText("placeholder")}" rows="1" disabled${plain ? ` aria-describedby="chatPrivacyNote"` : ""}></textarea>
        <button id="chatSend" disabled>${chatText("send")}</button>
      </div>
    </div>

    <!-- Right: Inspector (Details / Agents / Sources tabs) -->
    <div class="sim-inspector">
      ${plain ? "" : `<div class="ins-tabs" id="inspectorTabs"></div>`}
      <button type="button" class="drawer-shut">&times;</button>
      <div class="ins-body">
        ${plain ? "" : `<div id="inspectorDetailsTab">
          <div id="inspectorContent"${mayOpenTraces ? ` data-traces="${TRACES_PAGE}"` : ""}>
            <div class="empty-state">${chatText("selectThread")}</div>
          </div>
          <div id="inspectorMcpStatus"></div>
          <div id="inspectorToolUsage"></div>
          <div id="inspectorContext"></div>
        </div>
        <div id="inspectorAgents" style="display:none"></div>`}
        <div id="inspectorSources"${plain ? "" : ` style="display:none"`}></div>
      </div>
    </div>
  </div>

  <!-- Thread creation modal -->
  <div class="thread-modal-backdrop" id="threadModalBackdrop">
    <div class="thread-modal" onclick="event.stopPropagation()">
      <div class="thread-modal-header">
        <h3>${chatText("newThread")}</h3>
        <button class="thread-modal-close" id="threadModalClose">&times;</button>
      </div>
      <div class="thread-modal-body">
        <div class="thread-form-group">
          <label for="threadModalName">${chatText("name")}</label>
          <input type="text" id="threadModalName" placeholder="${chatText("namePlaceholder")}" maxlength="50">
        </div>
        <div class="thread-form-group">
          <label for="threadModalDesc">${chatText("description")}</label>
          <input type="text" id="threadModalDesc" placeholder="${chatText("descriptionPlaceholder")}">
        </div>
        <div class="thread-form-group">
          <label for="threadModalConnector">${chatText("connector")}</label>
          <select id="threadModalConnector">
            <option value="">${chatText("botDefault")}</option>
          </select>
          <div class="thread-form-hint" id="threadConnectorHint"></div>
        </div>
      </div>
      <div class="thread-modal-footer">
        <button class="thread-modal-cancel" id="threadModalCancel">${chatText("cancel")}</button>
        <button class="thread-modal-save" id="threadModalSave">${chatText("create")}</button>
      </div>
    </div>
  </div>

  ${docPanelHtml({ back: chatText("back") })}

  ${MARKED_SCRIPT}
  <script>
    ${/* FIRST, ahead of every other script constant: it installs
          window.authedFetch, which every CHAT-VIEW fetch goes through (three
          call sites reach this page from shared src/dashboard/views/ modules
          and are dispositioned in authed-fetch.test.ts instead). A call site
          evaluated before the definition would be a ReferenceError on the one
          path whose job is to degrade gracefully. */ ""}
    ${authedFetchScript(opts?.authProvider ?? null)}
    ${helpersScript}
    ${plain ? "" : agentStatusScript(chatLanguage() === "nb" ? "no" : "en") + requestProgressScript() + inspectorScript}
    ${webFormatScript}
    ${jiraEntryBundle}
    ${jiraCardBundle}
    ${sourcePanelBundle}
    ${plain ? "" : CHAT_SSE_SCRIPT}
    ${sourceCheckTextScript()}
    ${chatScript(plain)}
  </script>
</body>
</html>`;
}

/** Minimal SSE connection — subscribes to agent_status + request_progress events */
const CHAT_SSE_SCRIPT = `
(function() {
  var conn = null;

  function connectSSE() {
    // PR D: this page consumes /chat/events, NOT /api/events.
    //
    // The operator stream carries two more channels — a 50-event "activity"
    // replay with the full message text of every turn, and "agent_runs" =
    // snapshotAll() — and EventSource delivers every event over the wire
    // whatever the page reads, so registering only two handlers was never a
    // fix. /chat/events serves exactly the two channels below, scoped to this
    // viewer, and /api/events is now denied to role "user" outright.
    //
    // The waterfall + phase pill are scoped SERVER-side to this viewer, and
    // this page NEVER opens the stream without one.
    //
    // Fail closed, deliberately: falling back to an unscoped stream would
    // render every user's phase and waterfall — the exact defect this scoping
    // exists to remove — and it would do so in the states least likely to be
    // noticed: the moment before the user selector resolves, a bot with no
    // users, or a single failed /api/users fetch. An empty panel is the honest
    // answer there. CHAT_SCRIPT calls reconnectChatSse() as soon as a user
    // resolves, and on every switch.
    var viewer = window.__muninnViewerId;
    if (!viewer) return;
    var url = '/chat/events?viewer=' + encodeURIComponent(viewer);
    // "mine" is per-connection on purpose: "conn" is shared so reconnectChatSse
    // can close the live one, and a STALE stream's onerror must not close (or
    // resurrect itself over) the stream that replaced it.
    // Shared across this origin's tabs (shared-sse.ts); the full URL is the
    // key, so two viewers never share a stream.
    var mine = sharedSseClient(url, {
      onopen: function() {
        // The stream is OPEN, which is the only evidence that a previous
        // refusal is over. Without this the latch below was released by
        // __muninnClearAuthReloadStamp alone — whose one caller is init — so a
        // single transient failure killed the stream for the life of the tab
        // and left a "session expired" banner over a session that was fine.
        // Measured on a local instance: permanent, where the pre-latch page
        // recovered in 3 s.
        if (conn !== mine) return;   // a superseded stream must speak for nothing
        window.__muninnAuthChannelRecovered('sse');
      },

      agent_status: function(e) {
        window.showRunPhase(JSON.parse(e.data));  // progress-strip.ts
      },

      request_progress: function(e) {
        window.showRunProgress(JSON.parse(e.data));  // progress-strip.ts
      },

      onerror: function() {
        // ORDER, and every step is load-bearing:
        //
        //   1. READ readyState first. close() SETS it to 2, so a state read
        //      after the close reports every transient reconnect as a permanent
        //      failure — measured, that alone turned an ordinary stub stream
        //      ending into a reload at page load.
        //   2. CLOSE this stream. It used to be possible to return from the
        //      refusal branch with the EventSource still open — a page that then
        //      reloaded left the old stream retrying underneath it.
        //   3. The STALENESS guard, before any verdict is acted on. A stream
        //      superseded by a viewer switch must not spend the page's one
        //      reload, and must not resurrect itself over its replacement.
        //   4. Only then, the refusal decision.
        var permanent = mine.readyState === 2;
        mine.close();
        if (conn !== mine) return;   // superseded by a viewer switch — stay dead

        // EventSource gets its OWN rule and cannot go through authedFetch: it
        // takes a URL and exposes neither status nor body on a non-200, so the
        // loginUrl predicate is structurally unreadable here. readyState 2
        // (CLOSED) is a PERMANENT failure - the browser has given up - which is
        // what an expired credential produces, and without this branch a
        // colleague's progress stream just dies at expiry with no banner and no
        // reload while the 3 s retry below spins against a 401 forever.
        //
        // Same mode-conditional decision as the socket, same cached provider,
        // and the SAME breaker: a persistent refusal must not have three
        // independent reload budgets. A permanent 403 lands here identically
        // and is indistinguishable from this side.
        if (permanent) {
          if (window.__muninnAuthRefusal('sse') === 'reload') return;
        }
        // A spent verdict is TERMINAL for this stream. Falling through to the
        // retry re-entered the rule every 3 s and re-armed the breaker every
        // 60 s: measured on a permanent 403 for /chat/events, that is a reload
        // a minute forever plus a banner about a session that never expired.
        //
        // Released three ways, and the last two exist because the first is not
        // enough: a successful /chat/me (init only), an explicit
        // reconnectChatSse() below, and the onopen handler above — a stream that
        // opens is the evidence that whatever refused it has stopped.
        if (window.__muninnAuthLatched('sse')) return;
        setTimeout(function() {
          if (conn !== mine) return;
          conn = null;
          connectSSE();
        }, 3000);
      },
    });
    conn = mine;
  }

  /** Re-open the stream against the currently selected viewer. Called by
   *  CHAT_SCRIPT whenever the selected user changes; a no-op if it has not. */
  var lastViewer;
  var viewerResolved = false;
  window.reconnectChatSse = function() {
    if (viewerResolved && window.__muninnViewerId === lastViewer) return;
    viewerResolved = true;
    lastViewer = window.__muninnViewerId;
    // A stale stream would keep pushing the previous viewer's frames.
    window.showRunProgress(null);
    updateAgentStatus({ phase: 'idle' });
    if (conn) { try { conn.close(); } catch {} }
    conn = null;
    // An explicit reconnect releases the latch — otherwise the new stream is
    // opened with the old one's verdict still spent, and its FIRST transient
    // error takes the terminal branch above instead of the 3 s retry. The
    // banner is deliberately left alone: asking for a reconnect is not evidence
    // that one succeeded, and onopen is what removes it.
    window.__muninnAuthReleaseLatch('sse');
    connectSSE();   // a no-op while no viewer is known — see connectSSE
  };

  // No initial connect: there is no viewer at load, and this page does not open
  // an unscoped stream. The first connect is CHAT_SCRIPT's setViewer().
})();
`;

const chatScript = (plain: boolean) => `
(function() {
  // Avatar color from name
  var _avatarPalette = [
    '#6c63ff', '#7c6cef', '#5b8def', '#4da8da', '#4ade80',
    '#34d399', '#f59e0b', '#f97316', '#ef4444', '#ec4899',
    '#a78bfa', '#8b5cf6', '#06b6d4', '#14b8a6', '#84cc16',
  ];
  function avatarColor(name) {
    var h = 0;
    for (var i = 0; i < name.length; i++) h = ((h << 5) - h + name.charCodeAt(i)) | 0;
    return _avatarPalette[Math.abs(h) % _avatarPalette.length];
  }
  function avatarStyle(name) {
    var c = avatarColor(name);
    return 'background:' + c + ';box-shadow:0 0 0 1px rgba(255,255,255,0.08),inset 0 1px 0 rgba(255,255,255,0.15)';
  }

  // State
  var conversations = {};       // Still needed for WS routing
  var activeConvId = null;      // 1:1 with selected user+bot binding
  var activeThreadId = null;    // Currently selected thread
  var isResearchThread = false; // True when active thread has a research card
  var researchIssueKey = null;  // Extracted issue key (e.g. "MELOSYS-7546")
  var reportExists = false;     // Whether a saved report file exists for current issue
  var devRun = null;            // Last-fetched dev_run state ({ run, handoffs }) — drives the live run card + phase affordances (replaces the positional reply counter)
  var devRunEvents = {};        // Phase C: per-run discovery notes, keyed by runId → [event] (deduped by id). KEPT SEPARATE from devRun — a dev_run roll-up replaces devRun with {run,handoffs} and would drop a merged events field.
  var inspectorTab = 'details'; // Active inspector tab: 'details' | 'agents' | 'sources'
  var inspectorUserPickedTab = false;    // True once the user clicks a tab, the View agents handle or an answer's number (suppresses auto-focus)
  var inspectorAgentsAutoFocused = false; // Latch: the Agents tab auto-focuses once, the first time it appears on a thread
  var inspectorUsed = false;             // True once anything in the side column has been pressed or had the focus (it no longer turns to the sources by itself)
  var inspectorAgentsHasNew = false;      // True when a note arrived while the Agents tab was inactive (drives the "new" dot)
  var pendingHandoffRoles = []; // Roles (['build'] or ['build','test']) awaiting the bot's agent recommendation after Start Building; empty = none pending
  var pendingOrchestrate = false; // True between Run-e2e (verify) click and the bot's reply (suppresses a duplicate orchestrate confirm)
  var awaitingSpecReview = false; // True between Generate Spec click and the bot's domain-spec reply (shows the review gate)
  var specGenerated = false;    // True once a domain spec has been generated this thread (enables Save Spec)
  var specApproved = false;     // True once the domain spec is approved (gates the build+test fan-out for spec-loop bots)
  var threads = [];             // Thread list for current user+bot
  var bots = [];
  // Suppress waterfall until we know the selected bot's config
  window._suppressWaterfall = true;
  var connectors = [];  // Available connectors from DB
  var ws = null;
  // The conversation copies the open socket gave: only those are sure to be the server's newest.
  var socketCopies = new Set();
  var deepLinkHandled = false;
  var inspectorContextKey = null;
  var lastResponseMeta = {};    // Per-conversationId last response_meta
  var liveSnapshot = {};        // Per turn: in-flight token + tool aggregation (cleared on its response_meta)

  // The turn heard of last stands last: the card shows that one.
  function liveSnapshotOf(turn) {
    var snap = liveSnapshot[turn || ''] || {};
    delete liveSnapshot[turn || ''];
    return liveSnapshot[turn || ''] = snap;
  }

  function renderLiveSnapshot(turn) {
    var snap = liveSnapshot[turn || ''];
    if (!snap) return;
    var meta = {
      inputTokens: snap.inputTokens,
      outputTokens: snap.outputTokens,
      model: snap.model,
    };
    // Build a real toolCalls array carrying structured displayNames so
    // renderLastResponseCard renders the per-tool breakdown live (same as
    // the post-response card, just without per-call durations yet).
    if (snap.tools && snap.tools.length > 0) {
      meta.toolCalls = snap.tools;
    }
    renderLastResponseCard(meta);
    // Until the panel is drawn again, no stored numbers over it (loadContextUsage).
    var card = document.getElementById('insLastResponse');
    if (card) card.dataset.live = '1';
  }
  var selectedBot = '';         // From bot pills (localStorage-synced)
  var firstBotName = '';  // the bot to open on when none is remembered
  var selectedUserId = null;    // Resolved from config for selected bot
  var selectedUsername = null;   // Display name

  /**
   * The server-derived identity, or null when MUNINN_AUTH is off.
   *
   * Non-null means the server decides who this page is, and the page must NOT
   * run loadUsersForBot() at all — not merely skip its /api/users fetch. That
   * function issues GET /api/users?bot= AND
   * GET /chat/bot-preferences/:botName/default-user side by side, both of
   * which §4 puts in the admin zone, and it is also what assigns
   * selectedUserId/selectedUsername that every later fetch depends on.
   */
  var sessionUser = null;
  // Set when /chat/me or /chat/bots could not be read, and only a reload ends
  // it. Distinct from "auth is off": a failed fetch used to land in the same
  // null branch as a valid mode:"local", so ONE flaky request made the page fall
  // back to the picker and issue both admin-zone fetches on an authenticating
  // instance - failing OPEN on the client. It fails closed: no picker, no admin
  // fetches, and a visible reason rather than a silently wrong user.
  var startFailed = false;
  var READ_LIMIT_MS = 10000;
  // Each start read answers '' when it was read, else what to tell the reader.
  var NOT_SIGNED_IN = ${say("notSignedIn")};
  async function loadSessionUser() {
    for (var attempt = 0; attempt < 2; attempt++) {
      try {
        var res = await authedFetch('/chat/me', { signal: AbortSignal.timeout(READ_LIMIT_MS) });
        var me = res.ok ? await res.json() : null;
        if (me && (me.mode === 'session' || me.mode === 'local')) {
          sessionUser = me.mode === 'session' ? me : null;
          // The provider is what the WebSocket and EventSource expiry rules key
          // on, since neither channel can read a body. The page render seeded it;
          // this answer replaces that, before anything opens either.
          window.__muninnSetAuthProvider(me.provider);
          // A working session is the evidence that a previous automatic reload
          // succeeded. Window-guarded inside — see authed-fetch.ts.
          window.__muninnClearAuthReloadStamp();
          return '';
        }
        if (res.status === 401) return NOT_SIGNED_IN;
      } catch (e) {
        if (e && e.name === 'TimeoutError') break;
      }
      // One retry: /chat/me is the same server that served this page, so a
      // failure is either a restart mid-load or a real outage.
      if (attempt === 0) await new Promise(function(r) { setTimeout(r, 300); });
    }
    return ${say("whoUnknown")};
  }

  /** Both start reads; what could not be read, or ''. */
  async function readStart() {
    var failures = (await Promise.all([loadSessionUser(), loadBotList()])).filter(Boolean);
    return failures.indexOf(NOT_SIGNED_IN) !== -1 ? NOT_SIGNED_IN : failures.join(${say("andAlso")});
  }

  // The page could not start, the list of users could not be read, or it opened
  // as a user nobody chose. Only the first has the button.
  function setStartNotice(text) {
    var el = document.getElementById('chatStartNotice');
    el.querySelector('span').textContent = text;
    el.querySelector('button').hidden = !startFailed;
    el.hidden = !text;
  }

  function showStartFailure(why) {
    startFailed = true;
    setViewer(null);
    setStartNotice(${say("startFailed", "why")});
  }

  // Loads the page again once both can be read, so one page never starts twice.
  document.querySelector('#chatStartNotice button').addEventListener('click', async function() {
    if (this.hasAttribute('aria-disabled')) return;
    this.setAttribute('aria-disabled', 'true');  // not \`disabled\`, which takes the focus away
    var why = await readStart();
    if (!why) { location.reload(); return; }
    showStartFailure(why);
    this.removeAttribute('aria-disabled');
  });

  /** Publish the selected user to the SSE script and re-scope its stream. The
   *  waterfall and phase pill are filtered server-side on this id, so a page
   *  that never calls this renders every user's run — the bug PR A closes. */
  function setViewer(userId) {
    window.__muninnViewerId = userId || null;
    if (window.reconnectChatSse) window.reconnectChatSse();
  }

  // Bot selector init (synced with dashboard/traces/logs via localStorage)
  try { selectedBot = localStorage.getItem('muninn-selected-bot') || ''; } catch {}

  var SKIP_EXTRACTIONS_KEY = 'muninn-skip-extractions';
  function getSkipExtractions() {
    try { return localStorage.getItem(SKIP_EXTRACTIONS_KEY) === '1'; } catch { return false; }
  }
  function setSkipExtractions(on) {
    try { localStorage.setItem(SKIP_EXTRACTIONS_KEY, on ? '1' : '0'); } catch {}
  }

  // DOM refs
  var threadList = document.getElementById('threadList');
  var chatMessages = document.getElementById('chatMessages');
  var chatInput = document.getElementById('chatInput');
  var chatSend = document.getElementById('chatSend');
  var chatHeader = document.getElementById('chatHeader');
  var chatStatus = document.getElementById('chatStatus');
  var inspectorToolUsage = document.getElementById('inspectorToolUsage');
  var inspectorContent = document.getElementById('inspectorContent');
  // Kept as a fact: what was used is often drawn anew, and then nothing there has the focus.
  ['click', 'focusin'].forEach(function(type) {
    document.querySelector('.sim-inspector').addEventListener(type, function() { inspectorUsed = true; });
  });
  var inspectorContext = document.getElementById('inspectorContext');
  var inspectorMcpStatus = document.getElementById('inspectorMcpStatus');
  var mcpStatusByBot = {};
  var mcpStatusFetchedAt = {}; // bot name → epoch ms of last fetch/WS update
  var mcpStatusRefreshing = false;
  var mcpExpandState = {}; // key: "<bot>::<server>" → boolean (user toggle); absent = use default

  // ── Inspector panel functions (from inspector-panel.ts) ──
  ${plain ? noInspectorScript() : inspectorPanelScript()}

  // ── Streaming UI functions (from streaming-ui.ts) ──
  ${streamingUiScript()}
  ${plain ? noProgressStripScript() : progressStripScript()}

  // ── Lines about a schedule a turn stored (from chat-notice-ui.ts) ──
  ${chatNoticeScript()}

  // ── «Lag Jira-sak» entry (from jira-entry.ts) ──
  ${jiraEntryScript()}

  // ── The Jira draft card (from jira-card.ts) ──
  ${jiraCardScript()}

  // ── Connector selector functions (from connector-selector.ts) ──
  ${connectorSelectorScript()}

  // ── Research card functions (from research-card.ts) ──
  ${researchCardScript()}

  async function loadBotList() {
    try {
      var answer = await authedFetch('/chat/bots', { signal: AbortSignal.timeout(READ_LIMIT_MS) });
      if (answer.status === 401) return NOT_SIGNED_IN;
      var res = await answer.json();
      if (!answer.ok || !Array.isArray(res.bots)) throw new Error('bots ' + answer.status);
      bots = res.bots;
      connectors = res.connectors || [];
      connectorsUnread = !!res.connectorsUnread;
      // The Jira composer's bot, resolved server-side. Null on an install where
      // JIRA_BOT names no discovered bot — the control then never renders.
      jiraBotName = typeof res.jiraBot === 'string' ? res.jiraBot : null;
      firstBotName = res.firstBot || '';
      return '';
    } catch { return ${say("botsUnread")}; }
  }

  function renderBotPills() {
    // No "All Bots" pill — a bot must always be selected
    document.getElementById('botSelector').innerHTML = bots.map(function(b) {
      var tip = [b.connector, b.model].filter(Boolean).join(' · ');
      return '<button class="bot-pill' + (selectedBot === b.name ? ' active' : '') + '" data-bot="' + escapeAttr(b.name) + '" title="' + escapeAttr(tip) + '">' + escapeHtml(b.name.charAt(0).toUpperCase() + b.name.slice(1)) + '</button>';
    }).join('');
  }

  async function selectBot(name, autoSelectThreadId) {
    // Fail CLOSED: guessing a user is wrong in both modes - on an authenticating
    // instance every later /chat/* call 403s, and either way the page would be
    // acting as somebody nobody chose.
    if (startFailed) return;
    setStartNotice('');
    if (name !== selectedBot) threadListLink = undefined;  // it is the other bot's
    selectedBot = name;
    leaveThreads();
    var gen = threadPickGen;
    try { localStorage.setItem('muninn-selected-bot', name); } catch {}

    // Set global waterfall suppression flag for this bot
    var bot = bots.find(function(b) { return b.name === name; });
    window._suppressWaterfall = bot && bot.showWaterfall === false;
    drawStrip();
    document.querySelectorAll('.bot-pill').forEach(function(p) {
      p.classList.toggle('active', p.dataset.bot === name);
    });

    // Load users for this bot and populate selector
    await loadUsersForBot(name);
    if (gen === threadPickGen) await openSelection(autoSelectThreadId);
  }

  /** The selected bot and user are set and leaveThreads() has run: their
   *  connector, conversation and threads, unless a later switch takes over. */
  async function openSelection(autoSelectThreadId) {
    var gen = threadPickGen;
    await populateConnectorDropdown();
    if (gen !== threadPickGen) return;
    await resolveConversation();
    if (gen !== threadPickGen) return;
    await loadThreads(autoSelectThreadId);
  }

  async function loadUsersForBot(botName) {
    var container = document.getElementById('userSelectorContainer');
    var selector = document.getElementById('userSelector');

    // Authenticated: the server owns the id, there is nothing to pick, and the
    // two admin-zone fetches below must not be issued at all.
    if (sessionUser) {
      container.style.display = 'none';
      selectedUserId = sessionUser.userId;
      selectedUsername = sessionUser.displayName || sessionUser.userId;
      setViewer(selectedUserId);
      return;
    }

    // Fetch users and default user from DB in parallel; null is one that could not be read
    var gen = threadPickGen;
    function read(url) {
      return authedFetch(url, { signal: AbortSignal.timeout(READ_LIMIT_MS) })
        .then(function(r) { return r.ok ? r.json() : null; }).catch(function() { return null; });
    }
    var results = await Promise.all([
      read('/api/users?bot=' + encodeURIComponent(botName)),
      read('/chat/bot-preferences/' + encodeURIComponent(botName) + '/default-user'),
    ]);
    if (gen !== threadPickGen) return;
    var listed = results[0] && Array.isArray(results[0].users) ? results[0].users : null;
    var merged = (listed || []).map(function(u) { return { id: u.userId, name: u.username || u.userId }; });

    if (merged.length === 0) {
      if (!listed) setStartNotice(${say("usersUnread")});
      container.style.display = 'none';
      selectedUserId = null;
      selectedUsername = null;
      setViewer(null);
      return;
    }

    container.style.display = 'flex';

    // Priority: URL deep-link user (set in localStorage by handleDeepLink) > DB default > first user,
    // each only when it is in the list
    var urlUserId = null;
    try { urlUserId = localStorage.getItem('muninn-chat-user-' + botName); } catch {}
    function inList(id) { return merged.find(function(u) { return u.id === id; }); }
    var active = inList(urlUserId);
    var defaultMissing = !active && !results[1];
    active = active || inList(results[1] && results[1].userId) || merged[0];

    selector.innerHTML = merged.map(function(u) {
      return '<option value="' + escapeAttr(u.id) + '">' + escapeHtml(u.name) + '</option>';
    }).join('');
    selector.value = active.id;
    selectedUserId = active.id;
    selectedUsername = active.name;
    setViewer(active.id);

    // A stand-in for a default that could not be read is not stored: it would stick as if it had been chosen.
    if (defaultMissing) {
      setStartNotice(${say("defaultUserUnread", "active.name")});
      return;
    }
    // Cache in localStorage for deep-link handoff within same page load
    try { localStorage.setItem('muninn-chat-user-' + botName, active.id); } catch {}
  }

  function syncDefaultUser(botName, userId) {
    // bot_default_user answers "which persona is the web-chat UI acting as",
    // which is meaningless once the server derives the id - and the route that
    // writes it is admin-zone under §4, so an authenticated client must not
    // call it at all.
    //
    // Hiding the picker retires this function's ONLY caller, and six
    // server-side readers degrade silently when the field is unset
    // (fetchSavedNotes returns [] with no log line, so the wiki reader's
    // saved-notes injection just vanishes; POST /api/wiki/remember refuses;
    // loadInterestProfileForBot loses the gardener drain's fallback). That is
    // answered SERVER-side instead - getBotDefaultUser falls back to the
    // pinned local identity - precisely so the client never touches an
    // admin-zone route to keep those readers working.
    if (sessionUser) return;
    if (!botName || !userId) return;
    authedFetch('/chat/bot-preferences/' + encodeURIComponent(botName) + '/default-user', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: userId }),
    }).catch(function() {});
  }


  async function resolveConversation() {
    if (!selectedBot || !selectedUserId) {
      activeConvId = null;
      return;
    }
    // Always use a 'web' type conversation so messages get web HTML formatting.
    // Other platform conversations (telegram_dm, slack_*) may exist from hydration
    // but should not be used for the web chat UI.
    var convs = Object.values(conversations);
    for (var i = 0; i < convs.length; i++) {
      if (convs[i].userId === selectedUserId && convs[i].botName === selectedBot && convs[i].type === 'web') {
        activeConvId = convs[i].id;
        return;
      }
    }
    // Create a web conversation if not found
    activeConvId = null;
    var forBot = selectedBot;
    var forUser = selectedUserId;
    var createdId = await createWebConversation(forBot, forUser, selectedUsername || 'user');
    // Not by threadPickGen: the WebSocket snapshot resolves too, while the reader picks threads.
    if (createdId && selectedBot === forBot && selectedUserId === forUser) activeConvId = createdId;
  }

  /** The new conversation's id, or null when the server did not make one. The
   *  answer can be older than what the socket has told since: it is kept only
   *  where the page has none, or still has the outdated copy it is to replace. */
  async function createWebConversation(botName, userId, username, outdated) {
    try {
      var res = await authedFetch('/chat/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'web', botName: botName, userId: userId, username: username }),
      });
      var data = await res.json();
      if (!data.conversation) return null;
      if (conversations[data.conversation.id] === outdated) conversations[data.conversation.id] = data.conversation;
      return data.conversation.id;
    } catch { return null; }
  }

  document.getElementById('botSelector').addEventListener('click', function(e) {
    var pill = e.target.closest('.bot-pill');
    if (!pill) return;
    if (pill.dataset.bot === selectedBot && !selectedUserId) retryThreadList();
    else selectBot(pill.dataset.bot);
  });

  // User selector change
  document.getElementById('userSelector').addEventListener('change', async function(e) {
    var userId = e.target.value;
    var opt = e.target.selectedOptions[0];
    setStartNotice('');
    leaveThreads();
    selectedUserId = userId;
    selectedUsername = opt ? opt.textContent : userId;
    setViewer(userId);
    try { localStorage.setItem('muninn-chat-user-' + selectedBot, userId); } catch {}
    syncDefaultUser(selectedBot, userId);
    await openSelection();
  });

  // ── Thread manager functions (from thread-manager.ts) ──
  ${threadManagerScript()}

  // ── What was sent and has no outcome yet (from kept-sends.ts) ──
  ${keptSendsScript()}

  // ── The example buttons of an empty chat (from start-question.ts) ──
  ${startExamplesScript()}

  // ── A wiki thread's page bar, chip and Continue (from wiki-thread-bar.ts) ──
  ${wikiThreadBarScript()}

  // No thread to send to: the field that clearChat left open to a writer closes when they leave it.
  // Another window is no leaving: the field is still the active element then.
  chatInput.addEventListener('blur', function() {
    if (!activeThreadId && document.activeElement !== chatInput) chatInput.disabled = true;
  });

  function clearChat() {
    var had = document.activeElement;
    chatMessages.innerHTML = '<div class="empty-state">' + ${say("selectFromSidebar")} + '</div>';
    sourcePanel.left();
    // Somebody who writes goes on, for the thread that is opened next: no key of theirs presses a button.
    chatInput.disabled = had !== chatInput;
    chatSend.disabled = true;
    // What had the focus went with the thread, or takes no key now.
    if (had !== document.body && !had.matches('input, textarea') && (document.activeElement === document.body || document.activeElement.disabled)) sourcePanel.focusThreads();
    chatHeader.querySelector('.chat-title').textContent = ${say("selectThread")};
    document.getElementById('chatDescription').textContent = '';
    renderWikiBar(null, null, false);
    var arPill = document.getElementById('autoRespondPill');
    if (arPill) { arPill.hidden = true; arPill.classList.remove('paused'); }
    connectorDropdown.value = selectedConnectorId;
    setChatStatusText('');
    setLinkNotice('');
    clearInputRefusal();
    // The message list is gone, so every draft card went with it. A bot or user
    // switch comes through HERE and not through loadThreadMessages, and without
    // this the records outlived their DOM and their timers kept polling.
    resetJiraCards();
    closeJiraEntry(); // same seam as loadThreadMessages: the picker's thread is gone too
  }

  // ── The pre-open retry rules (src/chat/views/components/ws-retry.ts) ──
  //
  // Emitted from that module's own functions, not hand-ported: the page used to
  // index the backoff array itself while the tested helper sat unused.
  ${wsRetryScript()}

  // ── The check of an answer against the wiki (from source-checks.ts) ──
  ${sourceChecksScript()}

  // ── The places an answer rests on (from source-panel-browser.ts) ──
  var sourcePanel = makeSourcePanel({
    language: SOURCE_LANGUAGE,
    alone: !!document.querySelector('.sources-only'),
    chat: chatMessages,
    checks: sourceChecks,
    checksAnswers: function() { return botChecksAnswers() && !isWikiThread(activeThreadId); },
    showTab: function() {
      if (inspectorTab !== 'sources') switchInspectorTab('sources');
      inspectorUserPickedTab = true;  // also when the column had turned to them by itself
    },
  });

  // ── A thread read merged with its live messages ──
  ${threadReadMergeScript()}

  /**
   * What does the server say about the session behind a socket that NEVER
   * OPENED? THREE answers, not two — see ws-retry.ts.
   *
   *   401  → dead. The mode-conditional expiry rule (reload, or banner).
   *   2xx  → alive, and the upgrade is still refused: a config fact. Ladder.
   *   else → unknown, and a transport failure lands here too. A restart, a
   *          laptop waking with no network, a 503 from an introspection outage:
   *          none of them says anything about this session and all of them
   *          self-heal, so the page keeps retrying and says nothing.
   */
  function chatSessionProbe() {
    return authedFetch('/chat/me').then(classifyChatSessionProbe, function() { return 'unknown'; });
  }

  // Both bars are fixed to the top of the viewport, and the expiry banner has
  // the higher z-index — so at top:0 the amber one was simply INVISIBLE whenever
  // both were up. The expiry banner still wins the top slot (it reports the more
  // serious fact); the amber bar stacks UNDER it rather than behind it.
  // authed-fetch.ts calls window.__muninnRestackNotices whenever the banner
  // appears or is removed, since the offset only exists while the banner does.
  function stalledNoticeTopPx() {
    var banner = document.getElementById(${JSON.stringify(EXPIRED_BANNER_ID)});
    if (!banner) return '0';
    // offsetHeight is 0 in a layout-less context (a stubbed DOM, a hidden tab);
    // one line of the banner's 13px/1.4 type plus its padding is ~34px.
    return (banner.offsetHeight || 34) + 'px';
  }

  window.__muninnRestackNotices = function() {
    var bar = document.getElementById(${JSON.stringify(WS_STALLED_NOTICE_ID)});
    if (bar) bar.style.top = stalledNoticeTopPx();
  };
  // The banner's height changes when its text re-wraps, so the cached offset
  // goes stale on a resize/rotate while both bars are up.
  window.addEventListener('resize', window.__muninnRestackNotices);

  function showWsStalledNotice() {
    if (document.getElementById(${JSON.stringify(WS_STALLED_NOTICE_ID)}) || !document.body) return;
    var bar = document.createElement('div');
    bar.id = ${JSON.stringify(WS_STALLED_NOTICE_ID)};
    bar.setAttribute('role', 'status');
    bar.style.cssText =
      'position:fixed;top:0;left:0;right:0;z-index:99998;padding:8px 14px;' +
      'background:#f59e0b;color:#1f2937;font:600 13px/1.4 ui-sans-serif,system-ui,sans-serif;' +
      'text-align:center;box-shadow:0 2px 8px rgba(0,0,0,0.3);';
    bar.textContent = ${say("liveStopped")};
    document.body.appendChild(bar);
    window.__muninnRestackNotices();
  }

  function hideWsStalledNotice() {
    var bar = document.getElementById(${JSON.stringify(WS_STALLED_NOTICE_ID)});
    if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
  }

  // The ladder itself, with the page's real effects bound to it.
  var wsPreOpenRetry = makePreOpenRetry({
    probe: chatSessionProbe,
    retry: function() { connectWs(); },
    // Beside authedFetch's own 401 handling of the same probe response. A login
    // hint reloads through either; an HTML 401 banners there and reloads here, once.
    expired: function() { window.__muninnAuthRefusal('ws'); },
    stall: showWsStalledNotice,
    clearStall: hideWsStalledNotice,
    schedule: function(fn, ms) { setTimeout(fn, ms); },
  });

  // WebSocket connection
  function connectWs() {
    var protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(protocol + '//' + location.host + '/chat/ws');
    // A REFUSED UPGRADE never fires an open event. The browser reports a 401/403 on a
    // handshake as an ordinary close — code 1006, no reason — so the code
    // carries no evidence at all and the old rule (act on 4401, else retry in
    // 2 s) reconnected forever in silence: measured on an entra instance, five
    // refused handshakes, zero reloads, no banner. This flag is the only thing
    // that distinguishes "the connection dropped" from "the server would not
    // let us in".
    var everOpened = false;
    ws.onopen = function() {
      everOpened = true;
      // The handshake was accepted, so the ladder starts over and anything it
      // put on screen comes off. Same "an open IS the evidence" rule the SSE
      // stream follows.
      wsPreOpenRetry.reset();
      window.__muninnAuthChannelRecovered('ws');
    };
    ws.onmessage = function(e) {
      try { handleWsEvent(JSON.parse(e.data)); }
      catch (err) { console.warn('Failed to parse WS message:', err); }
    };
    ws.onclose = function(e) {
      socketCopies.clear();
      // 4401 = the server closed this socket because the credential behind it
      // expired (WS_CLOSE_EXPIRED, src/chat/ws.ts). The upgrade authenticates
      // ONCE, so reconnecting can only 401 — and the ordinary 2 s retry would
      // then spin against it forever with nothing on screen to say why.
      //
      // The decision is MODE-CONDITIONAL, and a close event carries no body —
      // only a code — so the predicate is the cached provider:
      //
      //   entra → the sidecar signs the reader back in on the next navigation,
      //           so a reload is a transparent re-login (breaker-bounded).
      //   anything else → the historical static banner. In "local" mode there
      //           is no login page (AUTH_EXCLUDED_PATHS is the two health
      //           endpoints by design), so a reload would replace the chat with
      //           raw 401 JSON: strictly worse than a stalled page that
      //           explains itself.
      //
      // Both outcomes are terminal for this socket — see authed-fetch.ts.
      if (e && e.code === 4401) {
        window.__muninnAuthRefusal('ws');
        return;
      }
      if (everOpened) {
        // A connection that demonstrably WORKED once and then dropped is an
        // ordinary blip: unchanged, 2 s, forever.
        setTimeout(connectWs, 2000);
        return;
      }
      // Never opened: ASK, instead of assuming a dropped connection — and act
      // on WHICH of the three answers came back (ws-retry.ts). Only a 2xx is a
      // refusal worth counting; an outage keeps retrying and says nothing.
      wsPreOpenRetry.onClose();
    };
  }

  async function handleWsEvent(event) {
    if (event.type === 'snapshot') {
      // What happened between a thread read and this moment reached the page in
      // neither: after a gap, and also when the first socket opens late.
      var readBefore = threadReadGen > 0;
      for (var i = 0; i < event.conversations.length; i++) {
        var conv = event.conversations[i];
        conversations[conv.id] = conv;
        socketCopies.add(conv);
        Object.values(conv.threadStatus || {}).forEach(function(turns) {
          Object.keys(turns).forEach(function(turn) { stripTurn(turn, false); });
        });
      }
      // After snapshot, resolve conversation if bot is selected
      if (selectedBot) await resolveConversation();
      if (!deepLinkHandled) {
        deepLinkHandled = true;
        await handleDeepLink();
      }
      if (readBefore) catchUpThread();
      return;
    }

    if (event.type === 'conversation_created') {
      conversations[event.conversation.id] = event.conversation;
      socketCopies.add(event.conversation);
      // If this matches our current user+bot, set as active
      if (event.conversation.userId === selectedUserId && event.conversation.botName === selectedBot) {
        activeConvId = event.conversation.id;
      }
      return;
    }

    if (event.type === 'message') {
      var conv = conversations[event.conversationId];
      if (conv) {
        noteLiveMessage(conv, event.message);
        messagesArrived([event.message.id]);
        if (event.message.sender === 'bot') {
          setTurnText(conv, event.message.threadId, event.message.turnId, '');
          stripTurn(event.message.turnId, true);
        }
        // A thread read can have drawn it already.
        var fromRead = messageNode(event.message.id);
        if (fromRead && fromRead.dataset.live) fromRead = null;  // the next part of one stored message
        // A wiki thread's own turn starts with its user message and ends with its answer (wiki-thread-bar.ts).
        noteWikiLiveMessage(event.message.threadId || null, event.message.sender);
        if (event.conversationId === activeConvId) {
          // Only append if the message belongs to the active thread
          var msgThread = event.message.threadId || null;
          if (!activeThreadId || msgThread === activeThreadId) {
            if (event.message.sender === 'bot') {
              endTurnView(event.message.turnId || '');
            }
            if (!fromRead) appendMessage(event.message, conv.type, true);
            keepUnsentNotice();
            // A wiki answer: Continue's turn and any chip come from the read.
            if (event.message.sender === 'bot' && isWikiThread(activeThreadId)) refreshWikiTurns(activeThreadId);
          }
          updateInspector();
        }
        // Update in-memory thread message count so sidebar stays current
        var msgThreadId = event.message.threadId || null;
        var countTarget = msgThreadId;
        // Messages with null threadId belong to "main" thread
        if (!countTarget) {
          for (var mi = 0; mi < threads.length; mi++) {
            if (threads[mi].name === 'main') { countTarget = threads[mi].id; break; }
          }
        }
        if (countTarget && !(fromRead && fromRead.dataset.counted)) {
          for (var ti = 0; ti < threads.length; ti++) {
            if (threads[ti].id === countTarget) {
              threads[ti].messageCount = (threads[ti].messageCount || 0) + 1;
              break;
            }
          }
        }
        renderThreadList();
      }
      return;
    }

    if (event.type === 'notice') {
      receiveNotice(event);
      return;
    }

    if (event.type === 'text_delta') {
      var written = conversations[event.conversationId];
      if (written) setTurnText(written, event.threadId, event.turnId, (turnTexts(event.conversationId, event.threadId)[event.turnId || ''] || '') + event.delta);
      stripTurn(event.turnId, false);
      if (event.conversationId !== activeConvId) return;
      var deltaThread = event.threadId || null;
      if (activeThreadId && deltaThread !== activeThreadId) return;
      showStreamingText(turnTexts(activeConvId, deltaThread)[event.turnId || ''], event.turnId, true);
      return;
    }

    if (event.type === 'stream_clear') {
      if (conversations[event.conversationId]) setTurnText(conversations[event.conversationId], event.threadId, event.turnId, '');
      if (event.conversationId !== activeConvId) return;
      var clearThread = event.threadId || null;
      if (activeThreadId && clearThread !== activeThreadId) return;
      promoteStreamingBubble(event.turnId);
      return;
    }

    if (event.type === 'intent') {
      if (event.conversationId !== activeConvId) return;
      var intentThread = event.threadId || null;
      if (activeThreadId && intentThread !== activeThreadId) return;
      showIntentBubble(event.text, event.turnId);
      return;
    }

    if (event.type === 'tool_status') {
      if (event.conversationId !== activeConvId) return;
      var tsThread = event.threadId || null;
      if (activeThreadId && tsThread !== activeThreadId) return;
      appendToolStatus(event.text, event.turnId);
      // Append a structured tool call entry so the inspector aggregates live.
      // displayName is sent by the server (falls back to event.name or text).
      var displayName = event.displayName || event.name || event.text || 'tool';
      var name = event.name || displayName;
      var snap = liveSnapshotOf(event.turnId);
      snap.tools = snap.tools || [];
      snap.tools.push({ name: name, displayName: displayName, durationMs: 0 });
      renderLiveSnapshot(event.turnId);
      return;
    }

    if (event.type === 'tool_end') {
      if (event.conversationId !== activeConvId) return;
      var teThread = event.threadId || null;
      if (activeThreadId && teThread !== activeThreadId) return;
      // Match the most recent unfilled entry with this displayName and stamp
      // its tokensEstimate. Tool calls are sequential per turn so the latest
      // entry without a tokensEstimate is the right target.
      if (!liveSnapshot[event.turnId || '']) return;  // its start was missed
      var snapEnd = liveSnapshotOf(event.turnId);
      if (snapEnd.tools) {
        for (var ti = snapEnd.tools.length - 1; ti >= 0; ti--) {
          var entry = snapEnd.tools[ti];
          if (entry.displayName === event.displayName && entry.tokensEstimate == null) {
            entry.tokensEstimate = event.tokensEstimate;
            break;
          }
        }
        renderLiveSnapshot(event.turnId);
      }
      return;
    }

    if (event.type === 'usage_progress') {
      if (event.conversationId !== activeConvId) return;
      var upThread = event.threadId || null;
      if (activeThreadId && upThread !== activeThreadId) return;
      // Merge per-turn token usage into the live snapshot — tool count
      // is tracked separately as tool_status events fire.
      var snapUsage = liveSnapshotOf(event.turnId);
      snapUsage.inputTokens = event.inputTokens;
      snapUsage.outputTokens = event.outputTokens;
      snapUsage.model = event.model;
      renderLiveSnapshot(event.turnId);
      return;
    }

    if (event.type === 'response_meta') {
      if (event.conversationId !== activeConvId) return;
      var rmThread = event.threadId || null;
      if (activeThreadId && rmThread !== activeThreadId) return;
      // Final meta wins — drop the live snapshot so the next turn starts fresh
      delete liveSnapshot[event.turnId || ''];
      showResponseMeta(event);
      return;
    }

    if (event.type === 'source_check') {
      // Kept also for a thread that is not open, or whose read is on its way.
      // Its marks come into text that is being read: the answer stays where it is.
      keepPlace(function() { noteSourceCheck(event.messageId, event); }, event.state === 'running' || 'still');
      return;
    }

    if (event.type === 'transient_error') {
      if (event.conversationId !== activeConvId) return;
      var teThreadId = event.threadId || null;
      // A wiki thread refused as closed was closed elsewhere: read-only here with
      // the D14 note, not the reader pane's wording.
      if (event.reason === 'closed' && teThreadId && isWikiThread(teThreadId)) { wikiThreadClosedHere(teThreadId, null); return; }
      if (activeThreadId && teThreadId !== activeThreadId) return;
      showChatTransientError(event.message || ${say("turnFailed")});
      return;
    }

    if (event.type === 'mcp_status') {
      // Cache by bot name; only render if it matches the selected bot
      mcpStatusByBot[event.botName] = event.servers;
      mcpStatusFetchedAt[event.botName] = Date.now();
      if (event.botName === selectedBot) renderMcpStatus(event.servers, false);
      return;
    }

    if (event.type === 'dev_run') {
      // Phase 5: a background dev_run roll-up (handoff interpreter / stale sweep)
      // — update the live run card without a refresh. onDevRunEvent filters to the
      // active research thread + never spawns phase buttons mid-turn.
      onDevRunEvent(event);
      return;
    }

    if (event.type === 'dev_run_event') {
      // Phase C: a non-terminal progress note from a working peer. Append it to
      // the inspector Agents tab's live discoveries timeline. Strictly additive —
      // notes never recompute run status or touch the verified terminal/green
      // pipeline. onDevRunEventLine filters to the active research thread + run.
      onDevRunEventLine(event);
      return;
    }

    if (event.type === 'status') {
      var conv = conversations[event.conversationId];
      if (conv) {
        var statusThread = event.threadId || null;
        var question = event.questionUnstored && conv.messages.find(function(m) { return m.id === event.turnId; });
        if (question) question.unstored = true;
        setTurnStatus(conv, statusThread, event.turnId, event.status);
        if (!event.status) setTurnText(conv, statusThread, event.turnId, '');
        stripTurn(event.turnId, !event.status);
        if (event.conversationId === activeConvId && (!activeThreadId || statusThread === activeThreadId)) {
          if (!event.status) endTurnView(event.turnId || '');
          showThreadStatus(threadStatusOf(activeConvId, statusThread));
        }
      }
      return;
    }
  }

  // A conversation's running turns, as the server's snapshot holds them
  // (ChatConversation.threadStatus): thread id ('' for none) → turn → status.
  function setTurnStatus(conv, threadId, turn, status) {
    conv.threadStatus = conv.threadStatus || {};
    var turns = conv.threadStatus[threadId || ''] = conv.threadStatus[threadId || ''] || {};
    delete turns[turn || ''];
    if (status) turns[turn || ''] = status;
  }

  function runningTurns(convId, threadId) {
    var conv = conversations[convId];
    return (conv && conv.threadStatus && conv.threadStatus[threadId || '']) || {};
  }

  // The same for what each turn has written since its last tool call
  // (ChatConversation.turnText), whatever thread is on screen.
  function setTurnText(conv, threadId, turn, text) {
    conv.turnText = conv.turnText || {};
    var texts = conv.turnText[threadId || ''] = conv.turnText[threadId || ''] || {};
    if (text) texts[turn || ''] = text;
    else delete texts[turn || ''];
  }

  function turnTexts(convId, threadId) {
    var conv = conversations[convId];
    return (conv && conv.turnText && conv.turnText[threadId || '']) || {};
  }

  // The thread's running turns show the text the copy holds, and none it does not:
  // one still on screen without it was followed by a tool call that was missed.
  function showRunningText(threadId, running) {
    var texts = turnTexts(activeConvId, threadId);
    Object.keys(running).forEach(function(turn) {
      if (texts[turn]) showStreamingText(texts[turn], turn);
      else turnBlocks('.msg-streaming', turn).forEach(function(el) { el.remove(); });
    });
  }

  // The newest status of the thread's turns.
  function threadStatusOf(convId, threadId) {
    return Object.values(runningTurns(convId, threadId)).pop() || '';
  }

  // The open thread's status line, dots and inspector row; with no status no turn runs.
  // The status can make the header higher and the list lower.
  function showThreadStatus(status, noDots) {
    keepPlace(function() {
      setChatStatusText(status);
      if (!status) endTurnView();
      updateTypingIndicator(noDots ? '' : status);
    }, true);
    showInspectorStatus(status);
  }

  // The same after a read: dots while some running turn has no text of its own on screen.
  function showReadStatus(threadId) {
    var writing = turnBlocks('.msg-streaming').map(function(el) { return el.dataset.turn; });
    var dots = Object.keys(runningTurns(activeConvId, threadId)).some(function(turn) { return !writing.includes(turn); });
    showThreadStatus(threadStatusOf(activeConvId, threadId), !dots);
  }

  // Deep-link: /chat?bot=jarvis&thread=<id>&user=<userId>
  async function handleDeepLink() {
    var params = new URLSearchParams(window.location.search);
    var botName = params.get('bot');
    var threadParam = params.get('thread');
    var userParam = params.get('user');
    if (!botName) return;

    // If a user is specified in the URL, pre-set it before selectBot loads users.
    // Not when the server owns the id: loadUsersForBot never reads the pin then,
    // so the write is dead state that OUTLIVES the mode - flip MUNINN_AUTH back
    // to off and a stale pin silently becomes the preferred user.
    if (userParam && !sessionUser) {
      try { localStorage.setItem('muninn-chat-user-' + botName, userParam); } catch {}
    }

    // A thread deep-linked from the wiki reader had its connector decided in that
    // popover — including "(bot default)", which is expressed as NO connector on
    // the thread. Register THAT THREAD as off-limits to the sidebar's remembered
    // preference; the registration is per-thread and deliberately never released,
    // because the reader's follow-up messages in the same thread go through
    // sendMessage's stamp too (see connector-selector.ts for the accepted
    // fresh-tab limitation). Nothing global is set, so nothing can be stranded.
    // Before the thread is opened: the menu reads it.
    if (params.get('src') === 'wiki' && threadParam) suppressConnectorStamp(threadParam);

    await selectBot(botName, threadParam || undefined);

    if (threadParam) await sendPendingMessage(threadParam);
  }

  // A pending research message (e.g. from Chrome extension) goes to the linked
  // thread only, and only once that thread is open: loadThreads opens another
  // when the link names none. The server hands it out once, so from there on it
  // is sent to that thread wherever the reader has gone since.
  async function sendPendingMessage(threadId) {
    if (!activeConvId || activeThreadId !== threadId) return;
    var send = { convId: activeConvId, threadId: threadId, wiki: isWikiThread(threadId), pending: true, seq: ++sendSeq };
    // Stamp connector from sidebar selection only if the thread has none.
    // Threads created via the Jira plugin already carry the user's chosen
    // connector — overwriting here would silently swap the model.
    if (selectedConnectorId) {
      await stampConnectorOnThread(threadId, selectedConnectorId, true);
    }
    try {
      var pendingRes = await authedFetch('/chat/pending/' + encodeURIComponent(threadId));
      // As a text box gives line endings back, or the text never matches the box.
      send.text = (await pendingRes.json()).text.replace(/\\r\\n?/g, '\\n');
    } catch {}
    if (!send.text) return;
    if (isClosedWikiThread(threadId)) returnUnsent(send);
    else await postMessage(send);
  }

  // Send message (optional connector override for routing through a specific AI backend)
  var pendingConnector = null;
  async function sendMessage() {
    if (!activeConvId || !activeThreadId || !chatInput.value.trim()) return;
    // A closed wiki thread is read-only (selectThread disables the box): a
    // programmatic send leaves the text where it is.
    if (isClosedWikiThread(activeThreadId)) return;

    // Dismiss research action buttons when sending any message
    var researchActions = chatMessages.querySelector('.research-actions');
    if (researchActions) researchActions.remove();
    clearChatTransientError();
    noticedSends = [];

    // The message belongs to the thread it was written in, whatever is open
    // once the stamp below has answered.
    var send = { text: chatInput.value, caret: chatInput.selectionStart, seq: ++sendSeq, convId: activeConvId, threadId: activeThreadId, wiki: isWikiThread(activeThreadId) };
    dropKeptSends(refusedSends.map(function(r) { return r.messageId; }));
    refusedSends = [];
    showInputRefusal();
    chatInput.value = '';
    chatInput.style.height = 'auto';

    // Stamp connector from sidebar selection only if the thread has none.
    // The thread's own connector wins over the sidebar default — explicit
    // overrides go through the dropdown change handler instead.
    if (selectedConnectorId) {
      await stampConnectorOnThread(send.threadId, selectedConnectorId, true);
    }
    await postMessage(send);
  }

  async function postMessage(send) {
    send.messageId = newMessageId();
    keepSend(send);
    await deliver(send);
    // The page is loaded again now, or by the reader: the box alone does not hold the text.
    if (send.loginExpired) keepSend(send, true);
    else dropKeptSends([send.messageId]);
  }

  async function deliver(send) {
    var payload = { text: send.text.trim(), threadId: send.threadId, messageId: send.messageId };
    if (pendingConnector) {
      payload.connector = pendingConnector;
      pendingConnector = null;
    }
    if (getSkipExtractions()) {
      payload.skipExtractions = true;
    }
    var sendRes = await postTo(send.convId, payload);
    var errBody = await refusalOf(sendRes);
    // The server restarted before this conversation had a stored message, so it
    // no longer knows it: nothing was stored. Made again, and sent once more.
    if (sendRes && sendRes.status === 404 && errBody && errBody.error === 'Conversation not found') {
      send.forgotten = true;
      var remade = await remakeConversation(send.convId);
      if (remade) {
        sendRes = await postTo(remade, payload);
        errBody = await refusalOf(sendRes);
      } else errBody = { error: ${say("whyRestarted")}, ours: true };
    }
    send.loginExpired = !!sendRes && sendRes.status === 401 && !!errBody && errBody.loginUrl === ${JSON.stringify(LOGIN_URL_HINT)};
    // The scanner stopped the text (input-scan.ts), in any kind of thread:
    // nothing was stored, and the box is the only place the text still is.
    if (isInputRefusal(errBody)) {
      send.error = errBody.error;
      if (errBody.code === 'connector_unavailable') send.errorLang = document.documentElement.lang;
      if (send.pending || send.forgotten) returnUnsent(send);
      else returnToBox(send);
      return;
    }
    // An ordinary message: back in the box of its own thread, unless the server has it.
    if (!(send.wiki || send.pending || send.forgotten) && (!sendRes || !sendRes.ok)) {
      var refused = sendRes && (sendRes.status < 500 || (sendRes.status === 503 && errBody && errBody.error));
      var arrived = refused ? false : await hasArrived(send);
      if (arrived) {
        if (activeThreadId === send.threadId) catchUpThread();
        return;
      }
      var said = errBody && errBody.error && refused ? notSentBecause(errBody)
        : refused || (arrived === false && sendRes && sendRes.status === 500) ? ${say("notSent")} : ${say("perhapsNotSent")};
      if (activeThreadId === send.threadId) sayUnsent(send, said);
      else {
        send.error = said;
        send.errorLang = document.documentElement.lang;
      }
      returnUnsent(send);
      return;
    }
    // A wiki page's Discuss thread refuses a send it cannot run (a turn still
    // running, the thread closed, egress, a role): nothing was stored, so the
    // text comes back to the box and the refusal shows in the thread, or at the
    // box when the thread is not the one on screen. The server also publishes it
    // as a transient_error event, which lands in the thread's slot. A pending
    // message comes back too: it exists nowhere else. So does one to a
    // conversation the server had forgotten.
    if ((send.wiki || send.pending || send.forgotten) && (!sendRes || !sendRes.ok)) {
      var refusal = ${say("notSent")};
      var refusalReason = null;
      if (sendRes) {
        if (errBody && typeof errBody.error === 'string') refusal = send.forgotten ? notSentBecause(errBody) : errBody.error;
        if (errBody && typeof errBody.reason === 'string') refusalReason = errBody.reason;
      } else {
        refusal = ${say("notSentWhy", say("whyNoAnswer"))};
      }
      if (activeThreadId !== send.threadId) {
        send.error = refusalReason === 'closed' ? ${say("notSentWhy", say("whyClosed"))} : errBody && errBody.error ? notSentBecause(errBody) : refusal;
        send.errorLang = document.documentElement.lang;
      }
      if (send.pending || send.forgotten) returnUnsent(send);
      else returnToBox(send);
      // Closed elsewhere (409 \`closed\`): the view turns read-only with the D14
      // note in the bar and the box, in place of the reader pane's wording.
      if (refusalReason === 'closed') { wikiThreadClosedHere(send.threadId, null); return; }
      if (activeThreadId === send.threadId) sayUnsent(send, refusal);
    }
  }

  /** The reason is the page's own words, or the server's. */
  function notSentBecause(body) {
    return body.ours ? ${say("notSentWhy", "body.error")} : ${say("notSentServer", "body.error")};
  }

  /** A UUID. Not \`randomUUID\`: it is missing on plain http off loopback. */
  function newMessageId() {
    return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, function(c) {
      return (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16);
    });
  }

  /** Has the server the message, though its answer was lost? Null when the last look failed. Two
   *  looks: the row can come after the answer, and the server may still be at work on the request. */
  async function hasArrived(send) {
    function isIt(m) { return m.id === send.messageId; }
    function isHere() {
      var conv = conversations[send.convId];
      return !!messageNode(send.messageId) || (!!conv && conv.messages.some(isIt));
    }
    showSending(send, true);
    var arrived = null;
    for (var look = 0; look < 2 && !arrived; look++) {
      if (look) await new Promise(function(r) { setTimeout(r, 1500); });
      arrived = isHere() || null;
      if (!arrived) try {
        var res = await authedFetch('/chat/conversations/' + send.convId + '/messages?thread=' + encodeURIComponent(send.threadId),
          { signal: AbortSignal.timeout(5000) });
        if (res.ok) arrived = (await res.json()).messages.some(isIt);
      } catch {}
    }
    arrived = isHere() || arrived;  // it can have come live meanwhile
    showSending(send, false);
    return arrived;
  }

  /** The dots and the status of a turn, until the server's own status of it takes their place. */
  function showSending(send, on) {
    var conv = conversations[send.convId];
    if (!conv) return;
    var now = runningTurns(send.convId, send.threadId)[send.messageId];
    if (on ? now : now !== ${say("sending")}) return;
    setTurnStatus(conv, send.threadId, send.messageId, on ? ${say("sending")} : '');
    if (send.convId === activeConvId && send.threadId === activeThreadId) showThreadStatus(threadStatusOf(send.convId, send.threadId));
  }

  /** Messages the server has: one that was given back all the same is not to be sent again. */
  function messagesArrived(ids) {
    dropKeptSends(ids);
    function isHere(send) { return ids.includes(send.messageId); }
    unsentMessages = unsentMessages.filter(function(send) { return !isHere(send); });
    noticedSends = noticedSends.filter(function(send) { return !isHere(send); });
    var notice = document.getElementById('chatTransientError');
    if (notice && ids.includes(notice.dataset.message)) clearChatTransientError();
    if (!refusedSends.some(isHere)) return;
    if (chatInput.value === refusedBlock(refusedSends)) {
      refusedSends = refusedSends.filter(function(send) { return !isHere(send); });
      chatInput.value = refusedBlock(refusedSends);
      sizeChatInput();
    } else refusedSends.filter(isHere).forEach(function(send) { send.error = null; });
    showInputRefusal();
  }

  async function postTo(convId, payload) {
    try {
      return await authedFetch('/chat/conversations/' + convId + '/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch { return null; }
  }

  async function refusalOf(res) {
    if (!res || res.ok) return null;
    try { return await res.json(); } catch { return null; }
  }

  /** The same bot and user's conversation made again, or the one something else
   *  has made since; its id, which is the same one, or null. */
  function remakeConversation(convId) {
    var gone = conversations[convId];
    return createWebConversation(gone.botName, gone.userId, gone.username, socketCopies.has(gone) ? undefined : gone);
  }

  function isInputRefusal(body) {
    return !!body && ['scanner_refused', 'scanner_unavailable', 'text_too_long', 'connector_unavailable'].includes(body.code);
  }

  // The sends back in the box, in the order they were sent. Each \`error\` is
  // a line of the notice, until it has been cleared; one without has none.
  var sendSeq = 0;
  var refusedSends = [];
  var refusalOverTyping = false;  // the last one landed over text being typed
  var inputDescribedBy = chatInput.getAttribute('aria-describedby');

  function refusedBlock(sends) {
    return sends.map(function(r) { return r.text; }).join('\\n');
  }

  // In front of what was typed since, after what was sent before it. Texts
  // edited since they came back are one piece, which keeps its place.
  function returnToBox(send) {
    var value = chatInput.value;
    var start = chatInput.selectionStart;
    var block = refusedBlock(refusedSends);
    if (!value) refusedSends = [];
    else if (refusedSends.length && value !== block && value.indexOf(block + '\\n') !== 0) {
      refusedSends = [{ seq: refusedSends[refusedSends.length - 1].seq, text: value }];
    }
    var rest = !refusedSends.length ? (value && '\\n' + value) : value.slice(refusedBlock(refusedSends).length);
    var before = refusedSends.filter(function(r) { return r.seq < send.seq; });
    var at = refusedBlock(before).length;
    refusedSends = before.concat([send], refusedSends.slice(before.length));
    refusalOverTyping = !!rest;
    chatInput.value = refusedBlock(refusedSends) + rest;
    sizeChatInput();
    var focused = document.activeElement;
    if (focused === chatInput || (activeThreadId === send.threadId && (focused === document.body || focused === chatSend))) {
      chatInput.focus();
      var caret = start > at || !at ? start + chatInput.value.length - value.length : start;
      if (!value && !send.pending) caret = send.caret;
      chatInput.setSelectionRange(caret, caret);
    }
    showInputRefusal();
  }

  // At the composer, not in the message list: the text it speaks of is in the
  // box. A line number is the server's, of the trimmed text; here it is the box's.
  function showInputRefusal() {
    var el = document.getElementById('chatRefusal');
    var said = [];
    var above = 0;
    refusedSends.forEach(function(r) {
      if (r.error) {
        var skipped = above + r.text.slice(0, r.text.length - r.text.trimStart().length).split('\\n').length - 1;
        var line = r.error.replace(/(linje )([0-9]+)(?=:)/gi, function(_, word, n) { return word + (Number(n) + skipped); });
        if (!said.some(function(s) { return s.line === line; })) said.push({ line: line, lang: r.errorLang || 'nb' });
      }
      above += r.text.split('\\n').length;
    });
    el.textContent = '';
    said.forEach(function(s) {
      var p = el.appendChild(document.createElement('p'));
      p.lang = s.lang;
      p.textContent = s.line;
    });
    el.hidden = !said.length;
    var describedBy = [said.length ? 'chatRefusal' : '', inputDescribedBy].filter(Boolean).join(' ');
    if (describedBy) chatInput.setAttribute('aria-describedby', describedBy);
    else chatInput.removeAttribute('aria-describedby');
    if (said.length) chatInput.setAttribute('aria-invalid', 'true');
    else chatInput.removeAttribute('aria-invalid');
  }

  function clearInputRefusal() {
    refusedSends.forEach(function(r) { r.error = null; });
    showInputRefusal();
  }

  // The list gives the box its room, and all of it for a moment while it is measured.
  function sizeChatInput() {
    seeStrip();
    keepPlace(function() {
      chatInput.style.height = 'auto';
      chatInput.style.height = Math.min(chatInput.scrollHeight, 120) + 'px';
    }, true);
    keepStrip();
  }

  // The one notice a refused send (or a turn that failed) leaves in the active
  // thread: a transient_error event, or the send's own refusal. Never stored;
  // the next send or a thread switch clears it. When it goes for another reason,
  // the last of \`noticedSends\` takes the place.
  var catchUpErrorShown = false;  // it speaks of a failed catch-up, so the next good one removes it
  function showChatTransientError(message) {
    var el = document.getElementById('chatTransientError');
    if (!el) {
      el = document.createElement('div');
      el.id = 'chatTransientError';
      el.className = 'chat-transient-error';
      el.setAttribute('role', 'alert');
    } else {
      delete el.dataset.stale;  // a new notice: the read that is out leaves it
      delete el.dataset.message;
    }
    el.textContent = message;
    catchUpErrorShown = false;
    chatMessages.appendChild(el);
    scrollToBottom();
  }

  function clearChatTransientError() {
    var el = document.getElementById('chatTransientError');
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  // The messages given back in the open thread that have not shown up, each with what the notice says of it.
  var noticedSends = [];
  /**
   * A Discuss message, and a \`> …\` to a peer, is stored under another id than the page gave it: nothing tells
   * the page that such a one has come, so it is said once and not kept. Nor is a refusal kept there: a browser
   * can send a request twice by itself, and the second can be refused after the first was stored.
   */
  function sayUnsent(send, said) {
    var thread = findThread(send.threadId);
    var toPeer = thread && thread.name && thread.name.indexOf('peer:') === 0 && send.text.trim().charAt(0) === '>';
    if (send.wiki || toPeer) { showChatTransientError(said); return; }
    noticedSends.push({ messageId: send.messageId, threadId: send.threadId, said: said });
    showUnsentNotice();
  }

  function showUnsentNotice() {
    var last = noticedSends[noticedSends.length - 1];
    if (!last || last.threadId !== activeThreadId) return;
    showChatTransientError(last.said);
    document.getElementById('chatTransientError').dataset.message = last.messageId;
  }

  /** A notice can have gone: is a message still unsent, it says so again. */
  function keepUnsentNotice() {
    if (!document.getElementById('chatTransientError')) showUnsentNotice();
  }

  // Load messages filtered by thread from DB
  // Every thread read takes the next generation. Only the newest read may act
  // on the view, and only while its thread and conversation are still shown:
  // an older read of the same thread (clicked twice, or A→B→A) landing last
  // draws nothing, fails silently and seeds nothing (class check, round 3).
  var threadReadGen = 0;
  // The newest read while it is out, else 0. A connection that comes back
  // meanwhile owes one more read, sent when this one lands: a slow read is
  // neither thrown away nor stacked on by a connection that keeps dropping.
  var threadReadOut = 0;
  var catchUpOwed = false;
  var catchUpFailures = 0;
  var threadDrawn = false;  // the open thread's history is on screen
  var liveSeq = 0;
  // For mergeThreadRead: the server's order by message id, kept when the message
  // itself is not. The first number stays. A server that restarted can tell of
  // older messages than before; theirs are higher, but a new message's higher still.
  var places = new Map();
  function notePlaces(messages) {
    messages.forEach(function(m) {
      if (!places.has(m.id)) places.set(m.id, places.size + 1);
    });
  }

  // A conversation's messages are what a thread read is merged with: the
  // snapshot's, and each one that has come since, numbered. Kept is only what a
  // read can lack: while one is out all, else a running turn's question (its row
  // may not be stored yet) and what is never stored, of those the newest.
  function noteLiveMessage(conv, msg) {
    notePlaces(conv.messages.concat(msg));
    if (!threadReadOut) {
      conv.messages = conv.messages.filter(function(m) { return m.unstored || m.id in runningTurns(conv.id, m.threadId); }).slice(-200);
    }
    msg.seq = ++liveSeq;
    conv.messages.push(msg);
  }

  async function loadThreadMessages(threadId) {
    if (!activeConvId) return;
    activeThreadId = threadId || null;
    // The «Lag Jira-sak» picker belongs to ONE message in the thread being left,
    // and the message list below is about to be replaced wholesale — leaving the
    // panel's state standing pointed it at a thread the reader can no longer see.
    // (An in-flight POST is unaffected: its 200 hands the draft id to the card
    // poller and drops its note in a row captured as a local at submit time,
    // neither of which reads this state.)
    closeJiraEntry();
    // Every draft card and every poll timer belongs to the thread being left.
    // The nodes are about to be replaced wholesale, and a timer that outlived
    // the switch would be polling a conversation nobody is reading.
    resetJiraCards();
    // Reset research state when switching threads
    isResearchThread = false;
    researchIssueKey = null;
    reportExists = false;
    devRun = null;
    devRunEvents = {};
    inspectorTab = 'details';
    inspectorUserPickedTab = false;
    inspectorUsed = false;
    inspectorAgentsAutoFocused = false;
    inspectorAgentsHasNew = false;
    pendingHandoffRoles = [];
    pendingOrchestrate = false;
    awaitingSpecReview = false;
    specGenerated = false;
    specApproved = false;
    // What is on screen stays until the read lands; what arrives from here on
    // belongs to the new thread and stays after it.
    for (var n = chatMessages.firstElementChild; n; n = n.nextElementSibling) n.dataset.stale = '1';
    sourcePanel.left();
    chatMessages.querySelectorAll(TURN_BLOCKS + ', .typing-indicator').forEach(function(el) { el.remove(); });
    threadDrawn = false;
    setChatStatusText(threadStatusOf(activeConvId, activeThreadId));
    await readThread();
  }

  // Events were lost, so the open thread is read again and what is missing is drawn.
  function catchUpThread() {
    catchUpFailures = 0;
    if (threadReadOut) { catchUpOwed = true; return; }
    readThread();
  }

  // An owed or retried read is of the view that owes it: with no thread open,
  // or no conversation yet, there is none, and the next opened thread reads itself.
  async function readThread() {
    if (!activeConvId || !activeThreadId) return;
    var readGen = ++threadReadGen;
    var threadId = activeThreadId;
    var readConvId = activeConvId;
    threadReadOut = readGen;
    catchUpOwed = false;
    function readIsCurrent() {
      return readGen === threadReadGen && threadId === activeThreadId && readConvId === activeConvId;
    }
    function send() {
      // Bounded, or a request the lost connection took with it holds up every later catch-up.
      return authedFetch('/chat/conversations/' + readConvId + '/messages?thread=' + encodeURIComponent(threadId),
        { signal: AbortSignal.timeout(60000) });
    }
    try {
      var readStamp = wikiLiveStamp(threadId);
      var sentSeq = liveSeq;
      // A question whose turn runs now need not be in this read, also if the turn is over when it lands.
      var running = Object.assign({}, runningTurns(readConvId, threadId));
      var res = await send();
      if (res.status === 404 && readIsCurrent()) {
        var remade = await remakeConversation(readConvId);
        if (remade && threadId === activeThreadId) {
          readConvId = remade;
          res = await send();
        }
      }
      var data = await res.json();
      // Not the view's newest read: it draws nothing. A wiki thread it names
      // closed elsewhere is still marked closed (a close is final); the thread
      // still shown is selected again so a fresh read draws it read-only, and
      // the user is never switched back to a thread they left.
      if (!readIsCurrent()) {
        if (res.ok && data && isWikiThread(threadId) && wikiReadSaysClosed(threadId, data.wikiPage)) {
          if (readConvId === activeConvId && threadId === activeThreadId) selectThread(threadId);
          else renderThreadList();
        }
        return;
      }
      // A refusal (404 conversation gone, an auth error) is a failed read, not an empty thread.
      if (!res.ok || !data) throw new Error('thread read ' + res.status);
      // A wiki thread this tab still has live that the read names closed (Start
      // over in another tab or the reader): drawn again, read-only.
      if (isWikiThread(threadId) && wikiReadSaysClosed(threadId, data.wikiPage)) { selectThread(threadId); return; }
      drawThreadRead(threadId, data, readStamp, sentSeq, running);
    } catch {
      // A failed read (rejected, a body that is not JSON, a refusal) that is
      // not the view's newest says nothing over what the view now shows.
      if (readIsCurrent()) threadReadFailed(readGen);
    } finally {
      if (threadReadOut === readGen) {
        threadReadOut = 0;
        if (catchUpOwed) readThread();
      }
    }
  }

  // One draw for opening a thread and for catching up on it: the read and the
  // live messages it does not hold are one list, and a message on screen stays
  // where it is.
  function drawThreadRead(threadId, data, readStamp, sentSeq, running) {
    var opening = !threadDrawn;
    threadDrawn = true;
    var rows = data.messages || [];
    var conv = conversations[activeConvId];
    var convType = conv ? conv.type : 'web';
    var wiki = isWikiThread(threadId);
    var lives = conv ? conv.messages.filter(function(m) { return m.threadId === threadId; }) : [];
    if (conv) notePlaces(conv.messages);
    var msgs = mergeThreadRead(rows, lives, sentSeq, running, places);
    lives.forEach(function(l) {
      // A row does not say which turn it answers.
      var row = rows.find(function(r) { return r.id === l.id; });
      if (row) row.turnId = l.turnId;
    });
    var missed = [], turns = {};

    function draw() {
      dropStale();
      if (catchUpErrorShown) clearChatTransientError();
      // A wiki thread's page bar, before the replay: a chip reads the page it names.
      if (wiki && opening) renderWikiBar(threadId, data.wikiPage || null, true, readStamp);
      else if (wiki) seedWikiTurnState(threadId, data.wikiPage, readStamp);
      turns = endFinishedTurns(threadId, msgs);
      missed = drawMissing(msgs, convType);
      arrangeThread(msgs, !opening && rows.length >= THREAD_READ_LIMIT && missed.includes(rows[0]));
      drawNotices(null);
      if (!opening) missed.forEach(function(m) {
        messageNode(m.id).dataset.counted = '1';  // by followCatchUp, so its live event does not
        if (m.sender === 'bot' && isResearchThread) showAfterResearchReply(m);
      });
      // A live bubble whose response_meta was lost gets its model and controls from its row.
      rows.forEach(function(r) {
        var node = r.sender === 'bot' ? messageNode(r.id) : null;
        if (!node) return;
        stampModel(node, r.model);
        if (convType === 'web') attachFeedbackControls(node, r.id);
        // Without a state the server could not read it: what the page knows stands.
        if (r.sourceCheck) noteSourceCheck(r.id, r.sourceCheck, sentSeq);
        else drawSourceCheck(r.id);
      });
      // A live answer that the read was sent too early to hold.
      lives.forEach(function(l) { drawSourceCheck(l.id); });
      sourcePanel.renew();  // an answer without a state changes what it says too
      // Cross-platform banner for non-web conversations
      if (convType !== 'web' && !chatMessages.querySelector('.cross-platform-banner')) {
        var banner = document.createElement('div');
        banner.className = 'cross-platform-banner';
        banner.textContent = ${say("fromPlatform", "typePlatformLabel(convType)")};
        chatMessages.insertBefore(banner, chatMessages.firstChild);
      }
      showRunningText(threadId, turns);
      // A wiki turn sets no status: the read says whether one still runs.
      if (!wiki) showReadStatus(threadId);
      else {
        applyWikiTurns(threadId, rows);
        // A live message since the read was sent: its turn is not in these rows.
        if (readStamp !== wikiLiveStamp(threadId)) refreshWikiTurns(threadId);
      }
      keepUnsentNotice();
    }

    messagesArrived(msgs.map(function(m) { return m.id; }));
    if (!opening) {
      // A turn can have ended while the connection was down: a question in the read whose turn does not run.
      var now = runningTurns(activeConvId, threadId);
      msgs.forEach(function(m) { if (m.sender === 'user' && !(m.id in now)) stripTurn(m.id, true); });
      keepPlace(draw);
      followCatchUp(threadId, missed.length, turns);
      return;
    }
    draw();
    if (msgs.length === 0) showWelcome(threadId);
    // Phase 5: after replaying history, render the research affordance off
    // dev_run state (not a positional reply counter). Per-message rendering is
    // skipped during replay (isLive=false) so this single fetch+render decides
    // the final affordance — the live run card if handoffs exist, else the
    // phase-appropriate research actions.
    if (isResearchThread) {
      fetchDevRun(function() { renderRunAffordance(); });
    }
    // Jira draft cards, AFTER the replay: every bubble now carries the
    // data-message-id attachFeedbackControls stamps, which is what the card
    // binds to. This is the reload / second-tab / switch-back path — the
    // listing is the authority, not "this tab clicked".
    refreshJiraCards();
    // An empty thread holds at most the welcome text, read from its top.
    if (msgs.length === 0) chatMessages.scrollTop = 0;
    else scrollToBottom();
  }

  // A turn that is no longer running leaves the screen, whatever was missed of it.
  // Returns the running ones.
  function endFinishedTurns(threadId, msgs) {
    var running = runningTurns(activeConvId, threadId);
    if (isWikiThread(threadId)) {
      // No status there: one turn at a time, on the newest question.
      var asked = msgs.filter(function(m) { return m.sender === 'user'; }).pop();
      running = {};
      if (wikiTurnLive[threadId] && asked) running[asked.id] = true;
    }
    turnBlocks(TURN_BLOCKS).forEach(function(el) { if (!((el.dataset.turn || '') in running)) endTurnView(el.dataset.turn || ''); });
    return running;
  }

  // The sidebar's count and the inspector, after a gap: a running turn's tools and
  // tokens, else the last response.
  function followCatchUp(threadId, missed, running) {
    var t = findThread(threadId);
    if (t && missed) { t.messageCount = (t.messageCount || 0) + missed; renderThreadList(); }
    updateInspector();
    renderLiveSnapshot(Object.keys(liveSnapshot).filter(function(turn) { return turn in running; }).pop());
  }

  // Draws the messages that are not on screen, below the others, and returns them.
  function drawMissing(msgs, convType) {
    return msgs.filter(function(m) {
      if (messageNode(m.id)) return false;
      appendMessage(m, convType, false);
      return true;
    });
  }

  // Puts the thread in the order of the list. A message and what stands with it
  // move as one: what a turn shows goes with the turn's question, all else
  // (buttons, a card, a message the list lacks) with what is above it. A node
  // that stands right is not touched.
  function arrangeThread(msgs, readStartsLater) {
    var units = {}, top = [], unit = top;
    msgs.forEach(function(m) { units[m.id] = { own: [], under: [] }; });
    Array.from(chatMessages.children).forEach(function(el) {
      var own = units[el.dataset.msgId], asked = units[el.dataset.turn];
      if (own) { own.own.push(el); unit = own.under; }
      else (asked ? asked.under : unit).push(el);
    });
    if (readStartsLater) {
      var gap = document.createElement('div');
      gap.className = 'cross-platform-banner';
      gap.textContent = ${say("gap")};
      top.push(gap);
    }
    var focused = document.activeElement, sel = document.getSelection();
    var marked = sel && [sel.anchorNode, sel.anchorOffset, sel.focusNode, sel.focusOffset];
    var at = chatMessages.firstElementChild;
    msgs.reduce(function(all, m) { return all.concat(units[m.id].own, units[m.id].under); }, top).forEach(function(el) {
      if (el === at) at = at.nextElementSibling;
      else chatMessages.insertBefore(el, at);
    });
    if (document.activeElement !== focused) focused.focus({ preventScroll: true });
    if (marked && marked[0] && sel.anchorNode !== marked[0]) sel.setBaseAndExtent.apply(sel, marked);
  }

  function messageNode(id) {
    if (!id) return null;
    for (var n = chatMessages.lastElementChild; n; n = n.previousElementSibling) {
      if (n.dataset.msgId === id && !n.dataset.stale) return n;
    }
    return null;
  }

  function dropStale() {
    chatMessages.querySelectorAll('[data-stale]').forEach(function(el) { el.remove(); });
  }

  function threadReadFailed(readGen) {
    if (!threadDrawn) {
      dropStale();
      var note = document.createElement('div');
      note.className = 'empty-state';
      note.dataset.stale = '1';  // the next read replaces it
      note.textContent = ${say("messagesUnread")};
      chatMessages.insertBefore(note, chatMessages.firstChild);
      keepUnsentNotice();
      return;
    }
    // A catch-up: the thread stays as it is, with the server's status.
    if (!isWikiThread(activeThreadId)) keepPlace(function() {
      showRunningText(activeThreadId, runningTurns(activeConvId, activeThreadId));
      showReadStatus(activeThreadId);
    });
    if (++catchUpFailures < 4) {
      setTimeout(function() { if (readGen === threadReadGen) readThread(); }, 2000 * catchUpFailures);
      return;
    }
    keepPlace(function() {
      showChatTransientError(${say("catchUpFailed")});
      catchUpErrorShown = true;
    });
  }

  // The bot's welcome.md (src/bots/CLAUDE.md), in a chat thread with no message
  // yet; appendMessage takes it away. No file: the thread stays blank.
  function showWelcome(threadId) {
    var bot = bots.find(function(b) { return b.name === selectedBot; });
    var thread = findThread(threadId);
    if (!bot || (!bot.welcome && !bot.startExamples.length) || !thread || thread.kind === 'wiki' || thread.name.indexOf('peer:') === 0) return;
    var el = document.createElement('div');
    el.className = 'chat-welcome web-content';
    if (bot.welcome) el.innerHTML = sanitizeHtml(formatWebHtml(bot.welcome, { tightHeadings: true }), true);
    enhanceCodeTabs(el); enhanceCodeBlocks(el);
    appendStartExamples(el, bot.startExamples);
    chatMessages.appendChild(el);
  }

  function typePlatformLabel(type) {
    switch(type) {
      case 'telegram_dm': return 'Telegram';
      case 'slack_dm': return 'Slack DM';
      case 'slack_channel': return ${say("slackChannel")};
      case 'slack_assistant': return ${say("slackAssistant")};
      case 'web': return ${say("web")};
      default: return type;
    }
  }

  function peerLabelForMessage(msg) {
    if (msg.threadId) {
      var pBot = bots.find(function(b) { return b.name === selectedBot; });
      for (var i = 0; i < threads.length; i++) {
        if (threads[i].id === msg.threadId && threads[i].name && threads[i].name.indexOf('peer:') === 0) {
          return peerDisplayName(threads[i].name, pBot);
        }
      }
    }
    if (msg.fromPeerId) return msg.fromPeerId;
    return 'peer';
  }

  // Build a message header band: identity dot · name · model · time.
  // Uses the shared formatTime() (24h HH:MM:SS) from helpers-client.
  function buildMsgHead(opts) {
    var head = document.createElement('div');
    head.className = 'msg-head';
    var nameSpan = '<span class="msg-head-name">' + escapeHtml(opts.name) + '</span>';
    var timeSpan = '<span class="msg-head-time">' + escapeHtml(formatTime(opts.timestamp)) + '</span>';
    if (opts.isPeer) {
      head.innerHTML =
        '<span style="color:var(--accent-light)">\\u2726</span>'
        + nameSpan
        + '<span class="msg-peer-tag">peer</span>'
        + timeSpan;
    } else {
      var hasModel = !!opts.model;
      head.innerHTML =
        '<span class="msg-head-dot" style="background:' + escapeAttr(opts.dotColor) + '"></span>'
        + nameSpan
        + '<span class="msg-head-sep"' + (hasModel ? '' : ' style="display:none"') + '>\\u00b7</span>'
        + '<span class="msg-head-model">' + escapeHtml(opts.model || '') + '</span>'
        + timeSpan;
    }
    return head;
  }

  // Human-readable label for a research action prompt (\`<!-- prompt:<type> -->\`).
  // Mirrors the research-action button labels in research-card.ts.
  function promptLabel(type) {
    if (type === 'investigate') return 'Investigate Code';
    if (type === 'deepAnalysis') return 'Deep Analysis';
    if (type === 'specGeneration') return 'Generate Test Spec';
    if (type === 'specDomain') return 'Generate Spec';
    if (type === 'orchestrate') return 'Run e2e (verify)';
    if (type === 'resend') return 'Re-send handoff';
    var s = type.replace(/([a-z])([A-Z])/g, '$1 $2');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function appendMessage(msg, convType, isLive) {
    var existing = chatMessages.querySelector('.typing-indicator');
    if (existing && msg.sender === 'bot') existing.remove();
    var welcome = chatMessages.querySelector('.chat-welcome');
    if (welcome) welcome.remove();

    var isWeb = convType === 'web';
    var isTg = convType.startsWith('telegram');
    var platformClass = isWeb ? ' web web-content' : (isTg ? ' telegram' : ' slack');

    // Research card messages render as a standalone card (no header/body wrapper)
    var isResearchMsg = msg.sender === 'user' && msg.text.indexOf(RESEARCH_MARKER) === 0;
    if (isResearchMsg) {
      isResearchThread = true;
      devRun = null;
      pendingHandoffRoles = [];
      pendingOrchestrate = false;
      awaitingSpecReview = false;
      specGenerated = false;
      specApproved = false;
      var rdiv = document.createElement('div');
      rdiv.className = 'msg msg-research-card';
      var parsed = parseResearchContent(msg.text);
      rdiv.innerHTML = renderResearchCard(parsed);
      // The same pair every other web-rendered body gets (see the bot branch
      // below). Both are CLIENT enhancers — CodeTabs wiring and #494's header
      // bar + Copy button — so a render site that omits them ships bare fences
      // while looking identical in the reader. Called on the card element after
      // its innerHTML: they walk pre > code and no-op when there is none.
      enhanceCodeTabs(rdiv); enhanceCodeBlocks(rdiv);
      if (parsed.issueKey) {
        researchIssueKey = parsed.issueKey;
        checkReportExists(selectedBot, parsed.issueKey);
        checkSpecStatus(selectedBot, parsed.issueKey);
      }
      rdiv.dataset.msgId = msg.id || '';
      chatMessages.appendChild(rdiv);
      scrollToBottom();
      return;
    }

    // Research-action prompts (Investigate Code, Deep Analysis, …) render as a
    // labeled card matching the Jira Research card — body formatted as markdown,
    // not the old raw-text italic blob.
    var promptMatch = msg.sender === 'user' ? msg.text.match(/^<!-- prompt:(\\w+) -->/) : null;
    if (promptMatch) {
      var pBody = msg.text.replace(/^<!-- prompt:\\w+ -->/, '').trim();
      var pdiv = document.createElement('div');
      pdiv.className = 'msg msg-research-card msg-prompt-card';
      pdiv.innerHTML = '<div class="research-card-header">' +
        '<span class="research-card-label">' + escapeHtml(promptLabel(promptMatch[1])) + '</span>' +
        '</div>' +
        '<div class="research-card-body web-content">' + sanitizeHtml(formatWebHtml(pBody), true) + '</div>';
      enhanceCodeTabs(pdiv); enhanceCodeBlocks(pdiv);
      pdiv.dataset.msgId = msg.id || '';
      chatMessages.appendChild(pdiv);
      scrollToBottom();
      return;
    }

    var div = document.createElement('div');
    var body = document.createElement('div');
    var headName = '';
    var dotColor = '';
    var headModel = '';
    var isPeerMsg = msg.sender === 'peer';

    if (msg.sender === 'bot') {
      div.className = 'msg msg-bot';
      // The row's id, stamped so response_meta can resolve THIS node instead of
      // "the last .msg-bot" (a message that was never stored has a random one).
      if (msg.id) div.dataset.clientId = msg.id;
      if (msg.failure) div.dataset.failure = '1';
      body.className = 'msg-body' + platformClass;
      // A closed wiki thread's edit marker points to an Apply that is gone (threadKindScript).
      var botText = wikiAnswerForThread(msg.threadId || activeThreadId, msg.text, isWeb);
      if (isWeb || isTg) {
        body.innerHTML = sanitizeHtml(botText, isWeb);
        if (isWeb) { enhanceCodeTabs(body); enhanceCodeBlocks(body); }
        augmentIndexLinks(body);
        augmentIssueLinks(body);
      } else {
        body.innerHTML = renderSlackMrkdwn(botText);
      }
      headName = selectedBot;
      dotColor = avatarColor(selectedBot);
      headModel = msg.model || '';
    } else if (isPeerMsg) {
      div.className = 'msg msg-peer';
      // Peer (hivemind) text arrives as raw markdown — it's never the
      // assistant role, so the server's formatAnswerHtml pass skips it.
      // Format it here as rich HTML; its formulas stay as written.
      body.className = 'msg-body web-content';
      body.innerHTML = sanitizeHtml(formatWebHtml(msg.text, { tightHeadings: true }), true);
      enhanceCodeTabs(body); enhanceCodeBlocks(body);
      augmentIndexLinks(body);
      augmentIssueLinks(body);
      headName = peerLabelForMessage(msg);
    } else {
      div.className = 'msg msg-user';
      body.className = 'msg-body';
      // An Explain turn on a wiki thread reads as its chip (wiki-thread-bar.ts).
      var explainChip = wikiTurnChip(msg);
      if (explainChip) body.appendChild(explainChip);
      else body.textContent = msg.text;
      if (msg.id) div.dataset.userMessageId = msg.id;
      headName = selectedUsername || ${say("you")};
      dotColor = avatarColor(selectedUsername || 'user');
    }

    div.appendChild(buildMsgHead({ name: headName, dotColor: dotColor, model: headModel, isPeer: isPeerMsg, timestamp: msg.timestamp }));
    div.appendChild(body);

    div.dataset.msgId = msg.id || '';
    if (isLive) div.dataset.live = '1';
    chatMessages.appendChild(div);

    // Load tool calls from trace for bots with showWaterfall=false
    if (msg.sender === 'bot' && msg.traceId) {
      var bot = bots.find(function(b) { return b.name === selectedBot; });
      if (bot && bot.showWaterfall === false) {
        loadToolCallsFromTrace(div, msg.traceId, msg.turnId);
      }
    }

    // Replayed web history: attach the 👍/👎 feedback control using the DB message
    // id. Live turns get theirs from showResponseMeta instead.
    if (msg.sender === 'bot' && isWeb && !isLive && msg.id) {
      attachFeedbackControls(div, msg.id);
    }

    // Replayed history skips this: drawThreadRead does one fetch+render at the end.
    if (isResearchThread && msg.sender === 'bot' && isLive) showAfterResearchReply(msg);

    scrollToBottom();
  }

  // The action buttons after a new bot reply in a research thread, live or
  // caught up on.
  function showAfterResearchReply(msg) {
    // Two client-transient gates take precedence over run-state rendering:
    //  - a pending Start Building handoff: the reply is the agent recommendation,
    //    so show the role-aware Confirm Handoff row.
    //  - awaiting a domain-spec review: the reply is the spec, show the gate.
    // Otherwise re-fetch the dev_run and render off run state (live run card if
    // handoffs exist, else the phase-appropriate research actions).
    // A failed turn holds no recommendation and no spec, so neither gate opens.
    if (msg.failure) { pendingHandoffRoles = []; awaitingSpecReview = false; }
    if (pendingHandoffRoles.length) {
      var handoffRoles = pendingHandoffRoles;
      pendingHandoffRoles = [];
      showHandoffConfirm(handoffRoles);
    } else if (awaitingSpecReview) {
      awaitingSpecReview = false;
      specGenerated = true;
      showSpecReview();
    } else {
      // A fresh bot reply settles any in-flight orchestrate request, so the
      // verify gate re-shows if the run is still parked at ready_to_verify
      // (e.g. the delegate didn't land); a successful delegate moves it to
      // verifying and the gate stays hidden.
      pendingOrchestrate = false;
      fetchDevRun(function() { keepPlace(renderRunAffordance); });
    }
  }

  function scrollToBottom() {
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  function listAtEnd() {
    return chatMessages.scrollHeight - chatMessages.scrollTop - chatMessages.clientHeight < 40;
  }

  // Changes the message list under a reader who did not ask for it: one at the
  // end follows it, one who has scrolled up keeps what they read
  // (textAtTop, text-at-top.ts, which the source panel asks too).
  // \`calm\`: a change that alters neither the list's height nor its text's does not take the
  // reader the last bit down, and with 'still' none does.
  function keepPlace(change, calm) {
    var was = chatMessages.scrollTop;
    var height = chatMessages.scrollHeight, view = chatMessages.clientHeight;
    var atEnd = listAtEnd();
    var moved = textAtTop(chatMessages);
    change();
    var by = moved();
    if (atEnd && calm !== 'still' && !(calm && chatMessages.scrollHeight === height && chatMessages.clientHeight === view)) scrollToBottom();
    else if (by !== undefined) chatMessages.scrollTop += by;
    else chatMessages.scrollTop = was;
  }

  // ── Knowledge link functions (from knowledge-links.ts) ──
  ${knowledgeLinksScript()}

  ${docPanelScript({ open: say("openSource"), loading: say("docLoading"), failed: say("docFailed", "err.message") })}
  // The window's own markup calls it by name, and this script keeps its names to itself.
  window.closeDocPanel = closeDocPanel;

  // Event listeners
  chatSend.onclick = sendMessage;
  chatInput.onkeydown = function(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };
  chatInput.oninput = function() {
    sizeChatInput();
    if (!chatInput.value) refusedSends = [];
    // The next keystroke of a message being typed is no answer to the notice.
    if (!refusalOverTyping || chatInput.value.indexOf(refusedBlock(refusedSends) + '\\n') !== 0) clearInputRefusal();
  };

  // Init
  async function init() {
    // Before anything that could issue a user-scoped fetch: loadUsersForBot()
    // branches on who the user is, and a late answer would let the admin-zone
    // fetches fire once on load. So no bot can be picked before it either.
    var why = await readStart();
    if (why) showStartFailure(why);
    renderBotPills();
    if (why) return;
    var botNames = bots.map(function(b) { return b.name; });
    connectWs();
    loadKnowledgeUrlMaps();

    // Skip auto-select when deep link params are present — handleDeepLink()
    // will call selectBot() after the WS snapshot with the correct user pre-set.
    var hasDeepLink = new URLSearchParams(window.location.search).has('bot');
    if (!hasDeepLink) {
      // Auto-select: the stored bot if valid, else the one the server names first
      var initialBot = [selectedBot, firstBotName].find(function(n) { return n && botNames.indexOf(n) !== -1; }) || botNames[0] || '';
      if (initialBot) selectBot(initialBot);
    }
  }
  init();
})();
`;
