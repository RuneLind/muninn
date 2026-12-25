/** The strip with a running answer's steps, on /chat: between the messages and the message
 *  field. The dashboard draws the same strip (request-progress-ui.ts) without these rules.
 *  Injected INSIDE the CHAT_SCRIPT IIFE. */
export function progressStripScript(): string {
  return `
  var strip = document.getElementById('requestProgress');
  var stripRun = null;       // the run last heard of
  var stripWritten = null;   // the run that began to write, and the tools it had then
  var stripOver = new Set(); // the questions whose turn is over, and the runs closed with ×
  var roomAt = 0;            // where the list stands while fitRoom's room is under it

  // A restarted server numbers its runs from 1 again.
  function runKey(run) { return run.requestId + '@' + run.startedAt; }

  // The empty room under the last message with which the list can stand at \`at\`. Two pixels
  // more (the browser rounds), so that a reader who goes on down is heard: they are at the end (listAtEnd).
  function fitRoom(at) {
    var room = parseFloat(chatMessages.style.paddingBottom) || 0;
    var short = at - Math.max(0, chatMessages.scrollHeight - room - chatMessages.clientHeight);
    roomAt = at;
    chatMessages.style.paddingBottom = short > 0 ? Math.ceil(short) + 2 + 'px' : '';
  }

  // What a reader scrolls out of sight of the room is gone, so its end is soon the last message.
  chatMessages.addEventListener('scroll', function() {
    if (chatMessages.style.paddingBottom) fitRoom(Math.min(chatMessages.scrollTop, roomAt));
  });

  // The list gives the strip and the page's header their room: a reader at the end stays there,
  // one who has scrolled up keeps their line, if need be over some empty room at the end.
  function moveStrip(change) {
    var at = chatMessages.scrollTop, atEnd = listAtEnd();
    var height = strip.getBoundingClientRect().height, listHeight = chatMessages.clientHeight;
    var stripAt = strip.scrollTop;
    var newest = strip.scrollHeight - stripAt - strip.clientHeight < 8;
    change();
    strip.scrollTop = newest ? strip.scrollHeight : stripAt;
    if (strip.getBoundingClientRect().height === height && chatMessages.clientHeight === listHeight) return;
    if (atEnd) { scrollToBottom(); return; }
    fitRoom(at);
    chatMessages.scrollTop = at;
  }

  var closeSharedStrip = dismissRequestProgress;
  function closeStrip() { if (strip.classList.contains('visible')) moveStrip(closeSharedStrip); }

  // A question's turn is over: its run has the strip no more, in no late frame either. Called before
  // its answer is drawn, so none of the answer's lines moves. A run of no question here (Telegram, Slack,
  // another agent's message) ends with its own last frame.
  function endStrip(turnId) {
    if (!turnId) return;
    stripOver.add(turnId);
    if (stripRun && stripRun.turnId === turnId) closeStrip();
  }

  // The answer's text is coming: the strip is back with the run's next tool, not with its next frame.
  function closeStripForText(turnId) {
    if (!stripRun || !turnId || stripRun.turnId !== turnId) return;
    stripWritten = { run: runKey(stripRun), tools: stripRun.tools.length };
    closeStrip();
  }

  // The strip's own button closes it for the whole run.
  dismissRequestProgress = function() {
    if (stripRun) stripOver.add(runKey(stripRun));
    closeStrip();
  };

  window.showRunProgress = function(run) {
    stripRun = run;
    var writing = run && stripWritten && stripWritten.run === runKey(run) && run.tools.length <= stripWritten.tools;
    var closed = run && (run.completed || writing || stripOver.has(run.turnId) || stripOver.has(runKey(run)));
    moveStrip(function() {
      if (!closed) { updateRequestProgress(run); return; }
      closeSharedStrip();
      updateAgentStatusFromProgress(run);
    });
  };

  // The phase in the page's header can take a row more or less there.
  window.showRunPhase = function(status) { moveStrip(function() { updateAgentStatus(status); }); };
`;
}
