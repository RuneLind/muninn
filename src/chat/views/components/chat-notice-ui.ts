// Lines about a schedule a turn stored (`src/scheduler/schedule-notice.ts`), as a browser JS string injected
// inside the CHAT_SCRIPT IIFE (uses chatMessages, activeConvId, activeThreadId, sanitizeHtml, messageNode, keepPlace).

export function chatNoticeScript(): string {
  return `
  // A notice is no bot message: it can arrive while the next answer streams, so it touches neither
  // the streaming bubble, the tool activity, the status nor the message count.
  // Kept for this page load only, since the server stores none.
  var chatNotices = [];

  function receiveNotice(event) {
    var notice = { event: event, el: null };
    chatNotices.push(notice);
    keepPlace(function() { drawNotices(notice); }, true);
  }

  // Puts each notice of the open thread below the message it is about (event.after). One whose
  // message is not on screen is not drawn, except the \`arrived\` one: it goes last until a
  // thread read brings its message.
  function drawNotices(arrived) {
    chatNotices.forEach(function(n) {
      if (n.event.conversationId !== activeConvId || (activeThreadId && n.event.threadId !== activeThreadId)) return;
      var shown = !!n.el && n.el.isConnected;
      var at = messageNode(n.event.after);
      if (!at && (shown || n !== arrived)) return;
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
