/** The name of a conversation started from a wiki's first page, and the example questions of an empty chat. */
import { resolveServingProfile } from "../../../config.ts";

type Lang = "nb" | "en";

const servedLang = (): Lang => (resolveServingProfile() === "nais" ? "nb" : "en");

/**
 * The new conversation's name: when it was asked, and five letters by chance.
 * The time stands first, since the list of conversations cuts the end.
 * `createThread` opens the old conversation on a name it knows, and the 90-day
 * delete leaves names, so it is unique and holds no word of the question.
 */
export function startThreadName(at = new Date(), lang = servedLang(), random = crypto.getRandomValues(new Uint8Array(5))): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const months = lang === "nb" ? "jan feb mar apr mai jun jul aug sep okt nov des" : "jan feb mar apr may jun jul aug sep oct nov dec";
  const month = months.split(" ")[at.getMonth()];
  const when =
    lang === "nb"
      ? `${two(at.getHours())}.${two(at.getMinutes())}, ${at.getDate()}. ${month} · fra wikien`
      : `${two(at.getHours())}:${two(at.getMinutes())}, ${at.getDate()} ${month} · from the wiki`;
  return `${when} ${Array.from(random, (n) => "bcdfghjkmnpqrstvwxz"[n % 19]).join("")}`;
}

/** Runs inside the chat page's script, where `chatInput` is. */
export function startExamplesScript(lang = servedLang()): string {
  return `
  /** The bot's example questions under its welcome. A press fills the box and sends nothing. */
  function appendStartExamples(el, examples) {
    if (!examples.length) return;
    var row = document.createElement('div');
    row.className = 'chat-examples';
    var label = document.createElement('span');
    label.textContent = ${JSON.stringify(lang === "nb" ? "Prøv:" : "Try:")};
    row.appendChild(label);
    examples.forEach(function(q) {
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = q;
      button.onclick = function() {
        var text = chatInput.value.trim();
        // What somebody wrote themselves stays above the example.
        var own = text && examples.indexOf(text) === -1;
        if (own ? text.indexOf(q) === -1 : text !== q) {
          chatInput.value = own ? chatInput.value + String.fromCharCode(10) + q : q;
          chatInput.dispatchEvent(new Event('input'));
        }
        chatInput.focus();
      };
      row.appendChild(button);
    });
    el.appendChild(row);
  }
`;
}
