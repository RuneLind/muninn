/** The strip with a running answer's steps, on /chat: between the messages and the message
 *  field. The dashboard draws the same strip (request-progress-ui.ts) without these rules.
 *  Injected INSIDE the CHAT_SCRIPT IIFE. */
export function progressStripScript(): string {
  return `
  var strip = document.getElementById('requestProgress');
  var stripRun = null;     // the run last heard of
  var stripWritten = null; // the run that began to write, and the tools it had then
  var stripHiddenTo = 0;   // a run that started at or before this stays hidden (server time)

  // The list gives the strip its room: a reader at the end stays there, one who
  // has scrolled up keeps their line, if need be over some empty room at the end.
  function moveStrip(change) {
    var at = chatMessages.scrollTop, atEnd = listAtEnd();
    var height = strip.getBoundingClientRect().height;
    var stripAt = strip.scrollTop;
    var newest = strip.scrollHeight - stripAt - strip.clientHeight < 8;
    change();
    strip.scrollTop = newest ? strip.scrollHeight : stripAt;
    if (strip.getBoundingClientRect().height === height) return;
    if (atEnd) { scrollToBottom(); return; }
    chatMessages.style.paddingBottom = '';
    var short = at - (chatMessages.scrollHeight - chatMessages.clientHeight);
    if (short > 0) chatMessages.style.paddingBottom = Math.ceil(short) + 'px';
    chatMessages.scrollTop = at;
  }

  var closeSharedStrip = dismissRequestProgress;
  function closeStrip() { if (strip.classList.contains('visible')) moveStrip(closeSharedStrip); }

  // An answer comes on the screen: no run that began before it has the strip any more, so none of
  // the answer's lines moves. Called before it is drawn, whether its run has ended here or not.
  function endStrip(answeredAt) {
    stripHiddenTo = Math.max(stripHiddenTo, answeredAt);
    if (stripRun && stripRun.startedAt <= stripHiddenTo) closeStrip();
  }

  // The answer's text is coming: the strip is back with the run's next tool, not with its next frame.
  function closeStripForText() {
    if (stripRun) stripWritten = { startedAt: stripRun.startedAt, tools: stripRun.tools.length };
    closeStrip();
  }

  // The strip's own button closes it for the whole run.
  dismissRequestProgress = function() { endStrip(stripRun ? stripRun.startedAt : 0); };

  window.showRunProgress = function(run) {
    stripRun = run;
    var writing = run && stripWritten && stripWritten.startedAt === run.startedAt && run.tools.length <= stripWritten.tools;
    if (run && (run.completed || run.startedAt <= stripHiddenTo || writing)) {
      closeStrip();
      updateAgentStatusFromProgress(run);
    } else moveStrip(function() { updateRequestProgress(run); });
  };
`;
}
