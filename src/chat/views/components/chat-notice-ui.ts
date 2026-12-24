// Lines about what a turn stored (`src/utils/chat-notice.ts`), as a browser JS string injected inside
// the CHAT_SCRIPT IIFE (uses chatMessages, activeConvId, activeThreadId, sanitizeHtml, scrollToBottom).

export function chatNoticeScript(): string {
  return `
  // A notice is no bot message: it can arrive while the next answer streams, so it touches neither
  // the streaming bubble, the tool activity, the status, the review gates nor the message count.
  // Kept for this page load only, since the server stores none.
  var chatNotices = [];

  function receiveNotice(event) {
    chatNotices.push(event);
    if (event.conversationId !== activeConvId) return;
    if (activeThreadId && event.threadId !== activeThreadId) return;
    drawNotice(event);
    scrollToBottom();
  }

  function drawNotice(notice) {
    var el = document.createElement('div');
    el.className = 'chat-notice web-content';
    el.setAttribute('role', 'status');
    el.innerHTML = sanitizeHtml(notice.text, true);
    chatMessages.appendChild(el);
  }

  // The thread's notices while it is replayed: draw(t) draws those older than t, draw() the rest.
  function noticeReplay(threadId) {
    var waiting = chatNotices.filter(function(n) { return n.conversationId === activeConvId && (!threadId || n.threadId === threadId); });
    return function(before) {
      while (waiting.length && (before === undefined || waiting[0].timestamp < before)) drawNotice(waiting.shift());
    };
  }
`;
}
