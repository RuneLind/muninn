/**
 * What was sent and has no outcome yet, in this tab's `sessionStorage`: a page that is loaded again before
 * that (the login ran out, or the reader did it) puts the text back in the box of its thread, once.
 *
 * It is a person's text: kept for its own user, bot and thread, for an hour at most, and never sent from here.
 * A text the page itself has put back is not kept, unless the login ran out: then a reload is what comes next.
 */
import { say } from "./chat-texts.ts";

export const KEPT_SENDS_KEY = "muninn.chatUnsent.v1";
const KEEP_MS = 60 * 60_000;

/** Calls the page's `conversations`, `sessionUser`, `selectedUserId`, `selectedBot`, `sendSeq` and `returnUnsent`. */
export function keptSendsScript(): string {
  return `
  function readKeptSends() {
    try {
      return JSON.parse(sessionStorage.getItem(${JSON.stringify(KEPT_SENDS_KEY)})).filter(function(k) { return Date.now() - k.at < ${KEEP_MS}; });
    } catch { return []; }
  }
  function writeKeptSends(list) {
    try {
      if (list.length) sessionStorage.setItem(${JSON.stringify(KEPT_SENDS_KEY)}, JSON.stringify(list));
      else sessionStorage.removeItem(${JSON.stringify(KEPT_SENDS_KEY)});
    } catch {}
  }
  function dropKeptSends(ids) {
    writeKeptSends(readKeptSends().filter(function(k) { return !ids.includes(k.messageId); }));
  }
  function keepSend(send, refused) {
    var conv = conversations[send.convId];
    if (!conv) return;
    dropKeptSends([send.messageId]);
    writeKeptSends(readKeptSends().concat({ messageId: send.messageId, userId: conv.userId, bot: conv.botName, threadId: send.threadId, text: send.text, refused: refused, at: Date.now() }));
  }

  // Those of the page that was here before: this page's own are still under way.
  var keptBefore = readKeptSends().map(function(k) { return k.messageId; });
  writeKeptSends(readKeptSends());

  function returnKeptSends(threadId) {
    if (sessionUser) writeKeptSends(readKeptSends().filter(function(k) { return k.userId === sessionUser.userId; }));
    var mine = readKeptSends().filter(function(k) {
      return keptBefore.includes(k.messageId) && k.userId === selectedUserId && k.bot === selectedBot && k.threadId === threadId;
    });
    dropKeptSends(mine.map(function(k) { return k.messageId; }));
    mine.forEach(function(k) {
      returnUnsent({ messageId: k.messageId, threadId: threadId, text: k.text, caret: k.text.length, seq: ++sendSeq,
        error: k.refused ? ${say("notSent")} : ${say("perhapsNotSent")}, errorLang: document.documentElement.lang });
    });
  }
`;
}
