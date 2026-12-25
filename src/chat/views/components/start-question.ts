/**
 * The question somebody typed on a wiki's first page (`wiki-start-box.ts`),
 * sent once in a new conversation, and the example questions of an empty chat.
 *
 * It travels in session storage and never in the address, so a link cannot
 * make the page send anything. It stays there until the server has it or it is
 * given up, so a reload finds it. The script part is built from the functions
 * here, as `ws-retry.ts` does.
 */
import { START_QUESTION_KEY, type StartQuestion } from "../../../bots/start-page.ts";
import { resolveServingProfile } from "../../../config.ts";

const MAX_AGE_MS = 60_000;
/** A request without an answer this long counts as not sent. */
const ANSWER_LIMIT_MS = 30_000;

type Lang = "nb" | "en";

const TEXTS = {
  nb: {
    examples: "Prøv:",
    onItsWay: "Spørsmålet ditt er på vei i en ny samtale:",
    noAnswer: "Spørsmålet ditt ble ikke sendt: serveren svarte ikke.",
    unsure: "Det er ikke sikkert at spørsmålet ditt ble sendt. Se etter det i samtalen før du sender det på nytt.",
    noBot: "Spørsmålet ditt ble ikke sendt: boten det skulle til, er ikke her.",
    noBots: "Spørsmålet ditt ble ikke sendt: siden fant ingen bot å sende det til.",
    linked: "Spørsmålet ditt ble ikke sendt, fordi siden ble åpnet fra en lenke til en annen samtale.",
    close: "Lukk",
    notSent: "Spørsmålet ditt ble ikke sendt, fordi det ikke gikk å starte en ny samtale.",
  },
  en: {
    examples: "Try:",
    onItsWay: "Your question is on its way, in a new conversation:",
    noAnswer: "Your question was not sent: the server did not answer.",
    unsure: "Your question may not have been sent. Look for it in the conversation before you send it again.",
    noBot: "Your question was not sent: the bot it was for is not here.",
    noBots: "Your question was not sent: the page found no bot to send it to.",
    linked: "Your question was not sent, because the page was opened from a link to another conversation.",
    close: "Close",
    notSent: "Your question was not sent, because a new conversation could not be started.",
  },
};

/** A question under way. `name` is the conversation's: `createThread` gives the same one back for it after a reload. */
type Asked = StartQuestion & { name?: string; /** It may have reached the server. */ sent?: boolean };

/** The question to send, or null. It stays in storage until `endStartQuestion`, so a reload finds it; one that is not to be sent is removed. */
export function readStartQuestion(storage: Pick<Storage, "getItem" | "removeItem">, key: string, now: number, maxAgeMs: number): Asked | null {
  try {
    const raw = storage.getItem(key);
    if (raw === null) return null;
    let v = null;
    try { v = JSON.parse(raw); } catch {}
    const age = now - v?.at;
    if (typeof v?.bot === "string" && typeof v.q === "string" && v.q.trim() && age >= 0 && age < maxAgeMs) {
      return { bot: v.bot, q: v.q, at: v.at, name: typeof v.name === "string" ? v.name : undefined, sent: v.sent === true };
    }
    storage.removeItem(key);
  } catch {}
  return null;
}

/**
 * The new conversation's name: when it was asked, and five letters by chance.
 * The time stands first, since the list of conversations cuts the end.
 * `createThread` opens the old conversation on a name it knows, and the 90-day
 * delete leaves names, so it is unique and holds no word of the question.
 */
export function startThreadName(at: Date, lang: Lang, random: Uint8Array): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const months = lang === "nb" ? "jan feb mar apr mai jun jul aug sep okt nov des" : "jan feb mar apr may jun jul aug sep oct nov dec";
  const month = months.split(" ")[at.getMonth()];
  const when =
    lang === "nb"
      ? `${two(at.getHours())}.${two(at.getMinutes())}, ${at.getDate()}. ${month} · fra wikien`
      : `${two(at.getHours())}:${two(at.getMinutes())}, ${at.getDate()} ${month} · from the wiki`;
  return `${when} ${Array.from(random, (n) => "bcdfghjkmnpqrstvwxz"[n % 19]).join("")}`;
}

/** Runs inside the chat page's script, where `selectBot`, `postMessage` and the rest are. */
export function startQuestionScript(lang: Lang = resolveServingProfile() === "nais" ? "nb" : "en"): string {
  return `
  ${readStartQuestion.toString()}
  ${startThreadName.toString()}
  var START_TEXTS = ${JSON.stringify(TEXTS[lang])};
  var START_KEY = ${JSON.stringify(START_QUESTION_KEY)};
  // The question under way, from the page's start until it is sent or given up.
  var startQuestion = (function() {
    // Reading the property throws where the browser blocks storage.
    try { return readStartQuestion(sessionStorage, START_KEY, Date.now(), ${MAX_AGE_MS}); } catch { return null; }
  })();
  var startLimit = null;     // the time limit for making the conversation
  var startPosted = false;
  var START_LEAVE_MS = 1000;
  if (startQuestion && !new URLSearchParams(window.location.search).has('bot')) {
    startQuestion.name = startQuestion.name || startThreadName(new Date(), ${JSON.stringify(lang)}, crypto.getRandomValues(new Uint8Array(5)));
    keepStartInTab();
    showStartNotice(startQuestion, START_TEXTS.onItsWay);
    showNoThread();
    startLimit = AbortSignal.timeout(${ANSWER_LIMIT_MS});
    startLimit.addEventListener('abort', function() {
      if (startQuestion && !startPosted) keepStartQuestion(startQuestion, startQuestion.sent ? START_TEXTS.unsure : START_TEXTS.noAnswer);
    });
  }

  function keepStartInTab() {
    startQuestion.at = Date.now();
    try { sessionStorage.setItem(START_KEY, JSON.stringify(startQuestion)); } catch {}
  }

  function endStartQuestion() {
    startQuestion = null;
    try { sessionStorage.removeItem(START_KEY); } catch {}
  }

  /** Opens the bot the question is for and sends it. False when there is no question.
   *  The fallback is empty when the page has no bot at all. */
  function askStartQuestion(botNames, fallbackBot) {
    var start = startQuestion;
    if (!start) return false;
    if (botNames.indexOf(start.bot) !== -1) sendStartQuestion(start);
    else if (!fallbackBot) giveUpStart(start, START_TEXTS.noBots);
    else selectBot(fallbackBot, false).then(function() { giveUpStart(start, START_TEXTS.noBot); });
    return true;
  }

  /** The page was opened from a link, which wins. */
  function skipStartQuestion() {
    if (!startQuestion) return;
    showStartNotice(startQuestion, START_TEXTS.linked, true);
    endStartQuestion();
  }

  async function sendStartQuestion(start) {
    // No thread is opened: the last conversation would stand there as if it were this one.
    await selectBot(start.bot, false);
    if (startQuestion === start) await startAlreadySent(start);
    if (startQuestion !== start) {
      if (!activeThreadId && selectedBot === start.bot) openFirstThread();
      return;
    }
    var gen = threadPickGen, convId = activeConvId, thread = null;
    if (selectedBot === start.bot && convId && selectedUserId) {
      try {
        var res = await authedFetch('/chat/threads', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: startLimit,
          body: JSON.stringify({
            userId: selectedUserId,
            botName: start.bot,
            name: start.name,
            connectorId: selectedConnectorId || undefined,
          }),
        });
        thread = (await res.json()).thread;
      } catch {}
    }
    if (startQuestion !== start) return;
    if (!thread) { giveUpStart(start, START_TEXTS.notSent); return; }
    if (activeConvId === convId) {
      threads = [thread].concat(threads.filter(function(t) { return t.id !== thread.id; }));
      // Another thread picked meanwhile stays open; the question goes to its own.
      if (gen === threadPickGen) selectThread(thread.id);
      else renderThreadList();
    }
    // From here a reload cannot know whether the server has it, so it never sends by itself.
    startPosted = start.sent = true;
    keepStartInTab();
    var send = { text: start.q, convId: convId, threadId: thread.id, wiki: false, pending: true, seq: ++sendSeq, limit: AbortSignal.timeout(${ANSWER_LIMIT_MS}) };
    await postMessage(send);
    startQuestion = null;
    setTimeout(endStartQuestion, START_LEAVE_MS);
    hideStartNotice();
    // Refused while another conversation is open: it would wait, unseen, for its own to be opened.
    if (unsentMessages.indexOf(send) === -1) return;
    unsentMessages = unsentMessages.filter(function(s) { return s !== send; });
    showStartNotice(start, send.error, true, send.errorLang || 'nb');
  }

  /** After a reload: ends the question when its conversation has it, or when nobody can know. */
  async function startAlreadySent(start) {
    var gen = threadPickGen;
    function made() { return threads.find(function(t) { return t.name === start.name; }); }
    if (start.sent && !(made() || {}).messageCount) {
      // The server stores it a moment after it has taken it.
      await new Promise(function(r) { setTimeout(r, 2000); });
      var listed = selectedUserId && gen === threadPickGen ? await readThreads() : null;
      if (startQuestion !== start) return;
      if (listed && gen === threadPickGen) threads = listed;
    }
    var thread = made();
    if (thread && gen === threadPickGen && (start.sent || thread.messageCount)) selectThread(thread.id);
    if (thread && thread.messageCount) {
      endStartQuestion();
      hideStartNotice();
    } else if (start.sent) await giveUpStart(start, START_TEXTS.unsure);
  }

  /** The wait is for a page being left: its requests fail just before it is gone, and the next page is to find the question. */
  async function giveUpStart(start, why) {
    await new Promise(function(r) { setTimeout(r, START_LEAVE_MS); });
    keepStartQuestion(start, why);
  }

  /** What could not be sent goes in the message box, or in the notice when the box is closed or in use. */
  function keepStartQuestion(start, why) {
    if (startQuestion !== start) return;
    endStartQuestion();
    if (!activeThreadId) openFirstThread();
    if (!activeThreadId) showNoThread();
    if (chatInput.disabled || chatInput.value) { showStartNotice(start, why, true); return; }
    hideStartNotice();
    setLinkNotice(why);
    fillChatInput(start.q);
  }

  function hideStartNotice() { document.getElementById('chatStartNotice').hidden = true; }

  /** The question in a notice of its own: the link notice is emptied by every thread switch.
   *  \`textLang\` is set where the text is not in the page's own language. */
  function showStartNotice(start, text, closes, textLang) {
    var el = document.getElementById('chatStartNotice');
    el.lang = ${JSON.stringify(lang)};
    var line = document.createElement('div');
    if (textLang) line.lang = textLang;
    line.textContent = text;
    var question = document.createElement('div');
    question.className = 'chat-start-question';
    question.textContent = start.q;
    el.replaceChildren(line, question);
    if (closes) {
      var close = document.createElement('button');
      close.type = 'button';
      close.className = 'chat-wiki-btn';
      close.textContent = START_TEXTS.close;
      close.onclick = hideStartNotice;
      el.append(close);
    }
    el.hidden = false;
  }

  function fillChatInput(text) {
    chatInput.value = text;
    chatInput.dispatchEvent(new Event('input'));
    chatInput.focus();
  }

  /** The bot's example questions under its welcome. A press fills the box and sends nothing. */
  function appendStartExamples(el, examples) {
    if (!examples.length) return;
    var row = document.createElement('div');
    row.className = 'chat-examples';
    var label = document.createElement('span');
    label.textContent = START_TEXTS.examples;
    row.appendChild(label);
    examples.forEach(function(q) {
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = q;
      button.onclick = function() {
        if (chatInput.value.split(String.fromCharCode(10)).indexOf(q) !== -1) { chatInput.focus(); return; }
        // What somebody wrote themselves stays above the example.
        var own = chatInput.value.trim() && examples.indexOf(chatInput.value) === -1;
        fillChatInput(own ? chatInput.value + String.fromCharCode(10) + q : q);
      };
      row.appendChild(button);
    });
    el.appendChild(row);
  }
`;
}
