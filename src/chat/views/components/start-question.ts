/**
 * The question somebody typed on a wiki's first page (`wiki-start-box.ts`),
 * sent once in a new conversation, and the example questions of an empty chat.
 *
 * It travels in session storage and never in the address, so a link cannot
 * make the page send anything. The script part is built from the functions
 * here, as `ws-retry.ts` does.
 */
import { START_QUESTION_KEY, type StartQuestion } from "../../../bots/start-page.ts";
import { resolveServingProfile } from "../../../config.ts";

const MAX_AGE_MS = 60_000;

type Lang = "nb" | "en";

const TEXTS = {
  nb: {
    examples: "Prøv:",
    noBot: "Spørsmålet ditt ble ikke sendt: boten det skulle til, er ikke her.",
    noBots: "Spørsmålet ditt ble ikke sendt: siden fant ingen bot å sende det til.",
    linked: "Spørsmålet ditt ble ikke sendt, fordi siden ble åpnet fra en lenke til en annen samtale.",
    close: "Lukk",
    notSent: "Spørsmålet ditt ble ikke sendt, fordi det ikke gikk å starte en ny samtale.",
  },
  en: {
    examples: "Try:",
    noBot: "Your question was not sent: the bot it was for is not here.",
    noBots: "Your question was not sent: the page found no bot to send it to.",
    linked: "Your question was not sent, because the page was opened from a link to another conversation.",
    close: "Close",
    notSent: "Your question was not sent, because a new conversation could not be started.",
  },
};

/** Reads the question and removes it in the same step, so a reload finds none. Null when there is none to send. */
export function takeStartQuestion(storage: Pick<Storage, "getItem" | "removeItem">, key: string, now: number, maxAgeMs: number): StartQuestion | null {
  try {
    const raw = storage.getItem(key);
    if (raw === null) return null;
    storage.removeItem(key);
    const v = JSON.parse(raw);
    const age = now - v.at;
    return typeof v.bot === "string" && typeof v.q === "string" && v.q.trim() && age >= 0 && age < maxAgeMs ? { bot: v.bot, q: v.q, at: v.at } : null;
  } catch {
    return null;
  }
}

/**
 * The new conversation's name: when it was asked, and five letters by chance.
 * `createThread` opens the old conversation on a name it knows, and the 90-day
 * delete leaves names, so it is unique and holds no word of the question.
 */
export function startThreadName(at: Date, lang: Lang, random: Uint8Array): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const months = lang === "nb" ? "jan feb mar apr mai jun jul aug sep okt nov des" : "jan feb mar apr may jun jul aug sep oct nov dec";
  const month = months.split(" ")[at.getMonth()];
  const when =
    lang === "nb"
      ? `fra wikien ${at.getDate()}. ${month} ${two(at.getHours())}.${two(at.getMinutes())}`
      : `from the wiki ${at.getDate()} ${month} ${two(at.getHours())}:${two(at.getMinutes())}`;
  return `${when} ${Array.from(random, (n) => "bcdfghjkmnpqrstvwxz"[n % 19]).join("")}`;
}

/** Runs inside the chat page's script, where `selectBot`, `postMessage` and the rest are. */
export function startQuestionScript(lang: Lang = resolveServingProfile() === "nais" ? "nb" : "en"): string {
  return `
  ${takeStartQuestion.toString()}
  ${startThreadName.toString()}
  var START_TEXTS = ${JSON.stringify(TEXTS[lang])};
  var startQuestion = (function() {
    // Reading the property throws where the browser blocks storage.
    try { return takeStartQuestion(sessionStorage, ${JSON.stringify(START_QUESTION_KEY)}, Date.now(), ${MAX_AGE_MS}); } catch { return null; }
  })();

  /** Opens the bot the question is for and sends it. False when there is no question.
   *  The fallback is empty when the page has no bot at all. */
  function askStartQuestion(botNames, fallbackBot) {
    var start = startQuestion;
    startQuestion = null;
    if (!start) return false;
    if (botNames.indexOf(start.bot) !== -1) sendStartQuestion(start);
    else if (!fallbackBot) showUnsentQuestion(start, START_TEXTS.noBots);
    else selectBot(fallbackBot).then(function() { keepStartQuestion(start, START_TEXTS.noBot); });
    return true;
  }

  /** The page was opened from a link, which wins. */
  function skipStartQuestion() {
    if (startQuestion) showUnsentQuestion(startQuestion, START_TEXTS.linked);
    startQuestion = null;
  }

  async function sendStartQuestion(start) {
    await selectBot(start.bot);
    var gen = threadPickGen, convId = activeConvId, thread = null;
    if (selectedBot === start.bot && convId && selectedUserId) {
      try {
        var res = await authedFetch('/chat/threads', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userId: selectedUserId,
            botName: start.bot,
            name: startThreadName(new Date(), ${JSON.stringify(lang)}, crypto.getRandomValues(new Uint8Array(5))),
            connectorId: selectedConnectorId || undefined,
          }),
        });
        thread = (await res.json()).thread;
      } catch {}
    }
    if (!thread) { keepStartQuestion(start, START_TEXTS.notSent); return; }
    if (activeConvId === convId) {
      threads = [thread].concat(threads);
      // Another thread picked meanwhile stays open; the question goes to its own.
      if (gen === threadPickGen) selectThread(thread.id);
      else renderThreadList();
    }
    var send = { text: start.q, convId: convId, threadId: thread.id, wiki: false, pending: true, seq: ++sendSeq };
    await postMessage(send);
    // Refused while another conversation is open: it would wait, unseen, for its own to be opened.
    if (unsentMessages.indexOf(send) === -1) return;
    unsentMessages = unsentMessages.filter(function(s) { return s !== send; });
    showUnsentQuestion(start, send.error);
  }

  /** What could not be sent goes in the message box, or in the notice when the box is closed or in use. */
  function keepStartQuestion(start, why) {
    if (chatInput.disabled || chatInput.value) { showUnsentQuestion(start, why); return; }
    setLinkNotice(why);
    fillChatInput(start.q);
  }

  /** The question itself in a notice of its own: the link notice is emptied by every thread switch. */
  function showUnsentQuestion(start, why) {
    var el = document.getElementById('chatStartNotice');
    el.textContent = why;
    var question = document.createElement('div');
    question.className = 'chat-start-question';
    question.textContent = start.q;
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'chat-wiki-btn';
    close.textContent = START_TEXTS.close;
    close.onclick = function() { el.hidden = true; };
    el.append(question, close);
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
