import { emptyNames } from "./empty-names.ts";

/** For a page without the strip. */
export const noProgressStripScript = (): string => emptyNames(progressStripScript());

/** The strip with a running answer's steps, on /chat: between the messages and the message
 *  field. The dashboard draws the same strip (request-progress-ui.ts) without these rules.
 *  Injected INSIDE the CHAT_SCRIPT IIFE. */
export function progressStripScript(): string {
  return `
  var strip = document.getElementById('requestProgress');
  var stripRun = null;       // the run last heard of
  var stripOver = new Set(); // the questions whose turn is over, and the runs closed with ×

  // A restarted server numbers its runs from 1 again.
  function runKey(run) { return run.requestId + '@' + run.startedAt; }

  // The run has written something since its last tool, in whichever thread.
  function runWrites(run) {
    return Object.values(conversations).some(function(conv) {
      return Object.values(conv.turnText || {}).some(function(texts) { return texts[run.turnId]; });
    });
  }

  // The list gives the strip its room, and a reader at the end stays there.
  // One who has scrolled up keeps their line, as far as the list reaches.
  function moveStrip(change) {
    var atEnd = listAtEnd(), listHeight = chatMessages.clientHeight;
    var stripAt = strip.scrollTop;
    var newest = strip.scrollHeight - stripAt - strip.clientHeight < 8;
    change();
    strip.scrollTop = newest ? strip.scrollHeight : stripAt;
    if (atEnd && chatMessages.clientHeight !== listHeight) scrollToBottom();
  }

  var closeSharedStrip = dismissRequestProgress;
  function drawStrip() {
    var run = stripRun;
    var open = run && !window._suppressWaterfall && !run.completed && !runWrites(run) && !stripOver.has(run.turnId) && !stripOver.has(runKey(run));
    moveStrip(function() {
      if (open) updateRequestProgress(run);
      else closeSharedStrip();
      updateAgentStatusFromProgress(run);
    });
  }

  // The socket tells of a question's turn: it runs, or it is over and its run has the strip no more, in no
  // late frame either. Called before the answer is drawn, so none of its lines moves. A run of no question
  // here (Telegram, Slack, another agent's message) ends with its own last frame.
  function stripTurn(turnId, over) {
    if (!turnId) return;
    if (over) stripOver.add(turnId);
    else stripOver.delete(turnId);
    if (stripRun && stripRun.turnId === turnId) drawStrip();
  }

  // The strip's own button closes it for the whole run.
  dismissRequestProgress = function() {
    if (stripRun) stripOver.add(runKey(stripRun));
    drawStrip();
  };

  window.showRunProgress = function(run) {
    stripRun = run;
    drawStrip();
  };

  // The page's header keeps its height whatever the phase; the reader's line is kept here should that change.
  window.showRunPhase = function(status) { moveStrip(function() { updateAgentStatus(status); }); };
`;
}
