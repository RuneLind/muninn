// Knowledge links helper functions — exported as TypeScript (for testing)
// AND as a JS string (for browser injection via knowledgeLinksScript()).

import { say } from "./chat-texts.ts";

// ── Pure functions ─────────────────────────────────────────────────────

/** Normalize a URL for comparison: strip www, trailing slash, handle YouTube variants. */
export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    let normalized = u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/$/, '');
    if (u.hostname.includes('youtube.com') && u.searchParams.has('v')) {
      normalized += '?v=' + u.searchParams.get('v');
    }
    if (u.hostname.includes('youtu.be')) {
      normalized = 'youtube.com/watch?v=' + u.pathname.slice(1);
    }
    return normalized;
  } catch { return url; }
}

// ── Browser-injectable JS string ───────────────────────────────────────

/** Returns all knowledge-link functions as a browser-compatible JS string.
 *  Injected INSIDE the CHAT_SCRIPT IIFE — has access to IIFE-scoped variables
 *  (openDocPanel from docPanelScript, etc.). */
export function knowledgeLinksScript(): string {
  return `
  // --- Knowledge Index Links ---
  var knowledgeUrlMap = {};

  function normalizeUrl(url) {
    try {
      var u = new URL(url);
      var normalized = u.hostname.replace(/^www\\./, '') + u.pathname.replace(/\\/$/, '');
      if (u.hostname.includes('youtube.com') && u.searchParams.has('v')) {
        normalized += '?v=' + u.searchParams.get('v');
      }
      if (u.hostname.includes('youtu.be')) {
        normalized = 'youtube.com/watch?v=' + u.pathname.slice(1);
      }
      return normalized;
    } catch { return url; }
  }

  async function loadKnowledgeUrlMaps() {
    try {
      var res = await authedFetch('/chat/knowledge-config');
      if (!res.ok) return;
      var cfg = await res.json();
      var cols = cfg.viewableCollections || [];
      await Promise.all(cols.map(function(col) {
        return authedFetch('/api/search/collection/' + encodeURIComponent(col) + '/documents')
          .then(function(r) { return r.ok ? r.json() : null; })
          .then(function(data) {
            if (!data) return;
            var docs = data.documents || [];
            for (var j = 0; j < docs.length; j++) {
              if (docs[j].url) {
                knowledgeUrlMap[normalizeUrl(docs[j].url)] = { collection: col, docId: docs[j].id };
              }
            }
          })
          .catch(function() {});
      }));
      // Re-augment any messages already rendered before the map was ready
      var msgs = document.querySelectorAll('.msg-bot');
      for (var k = 0; k < msgs.length; k++) augmentIndexLinks(msgs[k]);
    } catch {}
  }

  function augmentIndexLinks(container) {
    if (Object.keys(knowledgeUrlMap).length === 0) return;
    var links = container.querySelectorAll('a[href]');
    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      if (a.nextElementSibling && a.nextElementSibling.classList.contains('index-link-inline')) continue;
      var match = knowledgeUrlMap[normalizeUrl(a.href)];
      if (match) {
        var btn = document.createElement('a');
        btn.className = 'index-link-inline';
        btn.href = '#';
        btn.textContent = ${say("index")};
        btn.dataset.collection = match.collection;
        btn.dataset.docid = match.docId;
        btn.dataset.url = a.href;
        btn.onclick = function(e) {
          e.preventDefault();
          openDocPanel(this.dataset.collection, this.dataset.docid, this.dataset.url);
        };
        a.parentNode.insertBefore(btn, a.nextSibling);
      }
    }
  }

  // --- Jira issue-key links ---
  // Turns "MELOSYS-7971" (and similar PROJECT-1234 keys) in bot messages into
  // clickable links to the Jira browse URL. Generic — runs on every bot message,
  // not just research cards. The \\d{3,} floor avoids false positives like
  // "COVID-19" / "UTF-8" / "GPT-4". Base URL matches the Jira Chrome extension.
  var JIRA_BASE = 'https://nav.atlassian.net/browse/';
  var ISSUE_TEST = /[A-Z][A-Z]+-\\d{3,}/;
  var ISSUE_RE = /\\b[A-Z][A-Z]+-\\d{3,}\\b/g;

  function augmentIssueLinks(container) {
    if (!container) return;
    var walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode: function(node) {
        // Cheap regex gate first — most nodes have no issue key, so skip the
        // ancestor walk entirely for them.
        if (!ISSUE_TEST.test(node.nodeValue)) return NodeFilter.FILTER_REJECT;
        // Then skip candidates that sit inside a link or code block.
        var p = node.parentNode;
        while (p && p !== container) {
          var tag = p.nodeName;
          if (tag === 'A' || tag === 'CODE' || tag === 'PRE') return NodeFilter.FILTER_REJECT;
          p = p.parentNode;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var targets = [];
    var n;
    while ((n = walker.nextNode())) targets.push(n);
    for (var i = 0; i < targets.length; i++) {
      var textNode = targets[i];
      var text = textNode.nodeValue;
      var frag = document.createDocumentFragment();
      var lastIdx = 0;
      var m;
      ISSUE_RE.lastIndex = 0;
      while ((m = ISSUE_RE.exec(text))) {
        if (m.index > lastIdx) frag.appendChild(document.createTextNode(text.slice(lastIdx, m.index)));
        var a = document.createElement('a');
        a.className = 'issue-link';
        a.href = JIRA_BASE + m[0];
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = m[0];
        frag.appendChild(a);
        lastIdx = m.index + m[0].length;
      }
      if (lastIdx < text.length) frag.appendChild(document.createTextNode(text.slice(lastIdx)));
      textNode.parentNode.replaceChild(frag, textNode);
    }
  }
  `;
}
