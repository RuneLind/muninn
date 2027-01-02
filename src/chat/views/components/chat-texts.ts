/**
 * What the chat page itself says, in both languages, side by side: a missing one is a type error. The
 * language follows `panelLanguage`. `{0}` is the first value. The parts with a table of their own:
 * the source panel, the example questions, a failed turn (`src/ai/failure-text.ts`) and the Jira draft.
 */
import { resolveServingProfile } from "../../../config.ts";
import { panelLanguage, type PanelLanguage } from "./source-panel-texts.ts";

export const CHAT_TEXTS = {
  // The page and its fields.
  title: { en: "Muninn Chat", nb: "Muninn-chat" },
  user: { en: "User", nb: "Bruker" },
  model: { en: "Model", nb: "Modell" },
  threads: { en: "Threads", nb: "Samtaler" },
  newThreadButton: { en: "+ New Thread", nb: "+ Ny samtale" },
  allBots: { en: "All Bots", nb: "Alle boter" },
  selectBot: { en: "Select a bot", nb: "Velg en bot" },
  selectThread: { en: "Select a thread", nb: "Velg en samtale" },
  selectFromSidebar: { en: "Select a thread from the sidebar", nb: "Velg en samtale i listen" },
  tryAgain: { en: "Try again", nb: "Prøv igjen" },
  placeholder: { en: "Type a message...", nb: "Skriv en melding ..." },
  /** Above the field, for role `user`. An admin gets any conversation (requireOwnedResource). */
  privacy: {
    en: "Do not paste national identity numbers or other personal data. Administrators can read the conversations.",
    nb: "Ikke lim inn fødselsnummer eller andre personopplysninger. Administratorer kan lese samtalene.",
  },
  send: { en: "Send", nb: "Send" },

  // A new thread.
  newThread: { en: "New Thread", nb: "Ny samtale" },
  name: { en: "Name *", nb: "Navn *" },
  namePlaceholder: { en: "Thread name", nb: "Navn på samtalen" },
  description: { en: "Description", nb: "Beskrivelse" },
  descriptionPlaceholder: { en: "Optional description", nb: "Valgfri beskrivelse" },
  connector: { en: "Connector", nb: "Modell" },
  botDefault: { en: "Bot default", nb: "Standardmodell" },
  cancel: { en: "Cancel", nb: "Avbryt" },
  create: { en: "Create", nb: "Lag samtale" },
  nameRequired: { en: "Thread name is required", nb: "Samtalen må ha et navn" },
  createFailed: { en: "Failed to create thread", nb: "Fikk ikke laget samtalen. Prøv igjen." },
  createFailedWhy: { en: "Failed to create thread: {0}", nb: "Fikk ikke laget samtalen. Prøv igjen." },

  // The list of threads.
  loading: { en: "Loading…", nb: "Henter ..." },
  threadsUnread: { en: "The threads could not be read.", nb: "Fikk ikke hentet samtalene." },
  noThreads: { en: "No threads", nb: "Ingen samtaler" },
  mainThread: { en: "main", nb: "Hovedsamtale" },
  oneMessage: { en: "1 msgs", nb: "1 melding" },
  messages: { en: "{0} msgs", nb: "{0} meldinger" },
  deleteThread: { en: "Delete thread", nb: "Slett samtalen" },
  deleteThreadNamed: { en: "Delete thread {0}", nb: "Slett samtalen {0}" },
  deleteThreadAsk: { en: 'Delete thread "{0}" and all its messages?', nb: "Vil du slette samtalen «{0}» og alle meldingene i den?" },
  /** For the bot that writes Jira drafts (`deleteThreadQuestion`). */
  deleteThreadAskDrafts: {
    en: 'Delete thread "{0}", all its messages and the Jira drafts in it that are not saved?',
    nb: "Vil du slette samtalen «{0}», alle meldingene i den og Jira-utkastene som ikke er lagret?",
  },
  deleteFailed: { en: "Could not delete thread", nb: "Fikk ikke slettet samtalen. Prøv igjen." },
  closed: { en: "{0} (closed)", nb: "{0} (avsluttet)" },
  linkGone: {
    en: "The linked conversation is not yours or no longer exists. This is one of your own.",
    nb: "Samtalen i lenken er ikke din, eller den finnes ikke lenger. Dette er en av dine egne.",
  },
  linkOtherBot: {
    en: "The linked conversation belongs to a bot that is not here. This is one of your own.",
    nb: "Samtalen i lenken hører til en bot som ikke er her. Dette er en av dine egne.",
  },
  threadsMissing: {
    en: "The list of threads could not be read, so some may be missing.",
    nb: "Fikk ikke hentet alle samtalene, så noen kan mangle i listen.",
  },

  // How long ago. After a number, but for the first.
  agoNow: { en: "just now", nb: "nå" },
  agoMinutes: { en: "{0}m ago", nb: "{0} min siden" },
  agoOneHour: { en: "1h ago", nb: "1 time siden" },
  agoHours: { en: "{0}h ago", nb: "{0} timer siden" },
  agoOneDay: { en: "1d ago", nb: "1 dag siden" },
  agoDays: { en: "{0}d ago", nb: "{0} dager siden" },

  // The page could not start.
  notSignedIn: { en: "you are not signed in", nb: "du er ikke logget inn" },
  whoUnknown: { en: "the server did not say who you are", nb: "vi fant ikke ut hvem du er" },
  botsUnread: { en: "the list of bots could not be read", nb: "fikk ikke hentet listen over boter" },
  andAlso: { en: ", and ", nb: ", og " },
  startFailed: { en: "The chat could not start: {0}.", nb: "Chatten kunne ikke starte: {0}." },
  usersUnread: {
    en: "The list of users could not be read. Click the bot to try again.",
    nb: "Fikk ikke hentet listen over brukere. Trykk på boten for å prøve igjen.",
  },
  defaultUserUnread: {
    en: "The default user could not be read, so the chat opened as {0}.",
    nb: "Fikk ikke hentet standardbrukeren, så chatten ble åpnet som {0}.",
  },
  sessionExpired: {
    en: "Your session expired — reload the page to sign in again.",
    nb: "Du er logget ut. Last siden på nytt for å logge inn igjen.",
  },
  liveStopped: {
    en: "Live updates are unavailable — the chat connection was refused. Your session is still valid; reload the page to try again.",
    nb: "Nye svar vises ikke automatisk akkurat nå. Du er fortsatt logget inn. Last siden på nytt for å prøve igjen.",
  },

  /** While the page looks for a message whose answer was lost. */
  sending: { en: "Sending...", nb: "Sender ..." },

  // A message that was not sent, and a thread that was not read.
  notSent: { en: "The message was not sent.", nb: "Meldingen ble ikke sendt." },
  notSentWhy: { en: "The message was not sent: {0}.", nb: "Meldingen ble ikke sendt: {0}." },
  /** The reason is the server's own, in English. */
  notSentServer: { en: "The message was not sent: {0}.", nb: "Meldingen ble ikke sendt." },
  perhapsNotSent: {
    en: "The server did not answer, so the message may not have been sent. Look for it in the thread before you send it again.",
    nb: "Vi fikk ikke svar fra tjenesten, så meldingen er kanskje ikke sendt. Se etter den i samtalen før du sender den på nytt.",
  },
  whyNoAnswer: { en: "the server did not answer", nb: "fikk ikke kontakt med tjenesten" },
  whyClosed: { en: "its thread is closed", nb: "samtalen er avsluttet" },
  whyRestarted: {
    en: "the server restarted, and the conversation could not be opened again",
    nb: "tjenesten startet på nytt, og samtalen kunne ikke åpnes igjen",
  },
  turnFailed: { en: "The turn could not run.", nb: "Boten kunne ikke svare. Prøv igjen." },
  threadDeleted: {
    en: "This thread was deleted, so the message was not kept.",
    nb: "Samtalen er slettet, så meldingen ble ikke tatt vare på.",
  },
  messagesUnread: { en: "Failed to load messages", nb: "Fikk ikke hentet meldingene" },
  gap: {
    en: "Messages may be missing here: many came while the connection was down.",
    nb: "Her kan det mangle meldinger. Det kom mange mens forbindelsen var nede.",
  },
  catchUpFailed: {
    en: "What came while the connection was down could not be read. Select the thread again to see it.",
    nb: "Fikk ikke hentet det som kom mens forbindelsen var nede. Velg samtalen på nytt for å se det.",
  },
  connectorRefused: {
    en: "The model {0} cannot be used here. Choose another model at the top of the list of threads, or start a new thread.",
    nb: "Modellen {0} kan ikke brukes her. Velg en annen modell øverst i listen over samtaler, eller start en ny samtale.",
  },
  botModelRefused: {
    en: "The bot's own model cannot be used here. Choose another model in the chat, at the top of the list of threads, or start a new thread there.",
    nb: "Standardmodellen kan ikke brukes her. Velg en annen modell i chatten, øverst i listen over samtaler, eller start en ny samtale der.",
  },
  noModelRuns: {
    en: "None of the models can be used here. An administrator must fix it.",
    nb: "Ingen av modellene kan brukes her. En administrator må rette det.",
  },
  connectorOff: { en: "{0} (cannot be used here)", nb: "{0} (kan ikke brukes her)" },

  // The messages.
  you: { en: "You", nb: "Du" },
  someUser: { en: "user", nb: "bruker" },
  fromPlatform: { en: "Conversation from {0} — replies sent via web", nb: "Samtale fra {0}. Svar på det du skriver her, vises bare her i nettchatten." },
  slackChannel: { en: "Slack Channel", nb: "Slack-kanal" },
  slackAssistant: { en: "Slack Assistant", nb: "Slack-assistent" },
  web: { en: "Web", nb: "nett" },
  working: { en: "Working...", nb: "Jobber ..." },
  oneTool: { en: "1 tool", nb: "1 steg" },
  tools: { en: "{0} tools", nb: "{0} steg" },
  usedTools: { en: "Used {0}", nb: "Ferdig, {0}" },
  usingTools: { en: "Using {0}...", nb: "Jobber, {0} så langt ..." },
  good: { en: "Good response", nb: "Godt svar" },
  bad: { en: "Bad response", nb: "Dårlig svar" },

  // The window with a document.
  index: { en: "Index", nb: "Vis dokumentet her" },
  back: { en: "Back", nb: "Tilbake" },
  openSource: { en: "Open source", nb: "Åpne kilden" },
  docLoading: { en: "Loading document...", nb: "Henter dokumentet ..." },
  docFailed: { en: "Failed to load: {0}", nb: "Fikk ikke hentet dokumentet." },
} satisfies Record<string, Record<PanelLanguage, string>>;

export type ChatTextKey = keyof typeof CHAT_TEXTS;

export const chatLanguage = (): PanelLanguage => panelLanguage(resolveServingProfile());

const fill = (text: string, value: (n: number) => string) => text.replace(/\{(\d)\}/g, (_, n) => value(Number(n)));

/** The text, for the server. */
export const chatText = (key: ChatTextKey, ...values: string[]): string =>
  fill(CHAT_TEXTS[key][chatLanguage()], (n) => values[n] ?? "");

/** The same as an expression in the page's script. `values` are expressions too: `say("messages", "n")`. */
export function say(key: ChatTextKey, ...values: string[]): string {
  // `<`: the string stands inside a `<script>`.
  const quoted = JSON.stringify(CHAT_TEXTS[key][chatLanguage()]).replace(/</g, "\\u003c");
  return `(${fill(quoted, (n) => `" + (${values[n]}) + "`)})`;
}
