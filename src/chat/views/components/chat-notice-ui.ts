// Lines about what a turn stored (`src/utils/chat-notice.ts`), as a browser JS string injected inside
// the CHAT_SCRIPT IIFE (uses chatMessages, activeConvId, activeThreadId, sanitizeHtml, messageNode, keepPlace).

export function chatNoticeScript(): string {
  return `
  // A notice is no bot message: it can arrive while the next answer streams, so it touches neither
  // the streaming bubble, the tool activity, the status, the review gates nor the message count.
  // Kept for this page load only, since the server stores none.
  var chatNotices = [];

  function receiveNotice(event) {
    chatNotices.push({ event: event, el: null });
    if (event.conversationId !== activeConvId) return;
    if (activeThreadId && event.threadId !== activeThreadId) return;
    keepPlace(function() { drawNotices(true); });
  }

  // Puts each notice of the open thread below the message it is about (event.after). One whose
  // message is not on screen: a live one goes last until a thread read brings the message, and a
  // thread opened without that message does not show it.
  function drawNotices(live) {
    chatNotices.forEach(function(n) {
      if (n.event.conversationId !== activeConvId || (activeThreadId && n.event.threadId !== activeThreadId)) return;
      var shown = !!n.el && n.el.isConnected && !n.el.dataset.stale;
      var at = messageNode(n.event.after);
      if (!at && (shown || !live)) return;
      if (!shown) {
        n.el = document.createElement('div');
        n.el.className = 'chat-notice web-content';
        n.el.setAttribute('role', 'status');
        n.el.dataset.after = n.event.after;
        n.el.innerHTML = sanitizeHtml(n.event.text, true);
      }
      if (!at) { chatMessages.appendChild(n.el); return; }
      // Below the earlier ones of the same message.
      while (at.nextElementSibling && at.nextElementSibling !== n.el && at.nextElementSibling.dataset.after === n.event.after) at = at.nextElementSibling;
      if (at.nextElementSibling !== n.el) chatMessages.insertBefore(n.el, at.nextElementSibling);
    });
  }
`;
}
