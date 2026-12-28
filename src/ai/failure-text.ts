/**
 * What a user reads when a turn fails: one sentence per kind, and nothing from
 * the provider. `describeFailure` (`failure.ts`) picks the kind from an error.
 */
import { resolveServingProfile, type MuninnProfile } from "../config.ts";

/** Ends every sentence about a used-up limit, with or without its reset time. */
const LIMIT_END = {
  nb: "Det hjelper ikke å prøve igjen før den nullstilles eller heves.",
  en: "Trying again before it resets or is raised will not help.",
};

export const FAILURE_SENTENCES = {
  limit: {
    nb: `Bruksgrensen for modelltjenesten er nådd. ${LIMIT_END.nb}`,
    en: `The usage limit for the model service has been reached. ${LIMIT_END.en}`,
  },
  busy: {
    nb: "Modelltjenesten har for mye å gjøre akkurat nå. Vent et minutt og prøv igjen.",
    en: "The model service is busy right now. Wait a minute and try again.",
  },
  down: {
    nb: "Modelltjenesten svarer ikke akkurat nå. Prøv igjen om litt.",
    en: "The model service is not responding right now. Try again in a little while.",
  },
  login: {
    nb: "Innloggingen mot modelltjenesten feilet. Prøv igjen om litt, og si fra til dem som drifter tjenesten hvis det fortsetter.",
    en: "The login to the model service failed. Try again in a little while, and tell whoever runs this service if it keeps happening.",
  },
  timeout: {
    nb: "Svaret tok for lang tid og ble stoppet. Prøv igjen, gjerne med et mindre spørsmål.",
    en: "The answer took too long and was stopped. Try again, perhaps with a smaller question.",
  },
  too_long: {
    nb: "Samtalen er for lang for modellen. Start en ny samtale, eller send en kortere melding.",
    en: "The conversation is too long for the model. Start a new thread, or send a shorter message.",
  },
  interrupted: {
    nb: "Svaret ble avbrutt før det var ferdig. Prøv igjen for å få hele svaret.",
    en: "The answer was cut off before it was finished. Try again to get the whole answer.",
  },
  other: {
    nb: "Noe gikk galt. Prøv igjen.",
    en: "Something went wrong. Try again.",
  },
} as const;

export type FailureKind = keyof typeof FAILURE_SENTENCES;

/** When a used-up limit resets, on the clock of the machine that said it, or in UTC. */
export interface ResetTime {
  year?: number;
  /** 0-11. Set together with `day`. */
  month?: number;
  day?: number;
  hour: number;
  minute: number;
  utc: boolean;
}

export interface Failure {
  kind: FailureKind;
  /** Only for `limit`, when the service said it. */
  resets?: ResetTime;
  /** The service answered HTTP 200 with something else than a message. For the
   *  self-check; the user's sentence is the kind's. */
  noMessage?: true;
}

const MONTH_NAMES = {
  nb: ["januar", "februar", "mars", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "desember"],
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
};

function resetSentence(t: ResetTime, lang: "nb" | "en"): string {
  const month = t.month === undefined ? undefined : MONTH_NAMES[lang][t.month];
  const utc = t.utc ? " UTC" : "";
  const minute = String(t.minute).padStart(2, "0");
  if (lang === "nb") {
    const date = month ? `${t.day}. ${month} ${t.year ? `${t.year} ` : ""}` : "";
    return `Den nullstilles ${date}kl. ${String(t.hour).padStart(2, "0")}.${minute}${utc}.`;
  }
  const date = month ? `${month} ${t.day}${t.year ? `, ${t.year}` : ""} ` : "";
  return `It resets ${date}at ${t.hour % 12 || 12}${t.minute ? `:${minute}` : ""}${t.hour < 12 ? "am" : "pm"}${utc}.`;
}

/** Bokmål on the shared (`nais`) instance, English elsewhere. */
export function failureSentence(failure: FailureKind | Failure, profile: MuninnProfile = resolveServingProfile()): string {
  const { kind, resets } = typeof failure === "string" ? { kind: failure, resets: undefined } : failure;
  const lang = profile === "nais" ? "nb" : "en";
  const sentence = FAILURE_SENTENCES[kind][lang];
  return resets ? sentence.replace(LIMIT_END[lang], `${resetSentence(resets, lang)} ${LIMIT_END[lang]}`) : sentence;
}

/** The status line while a turn waits before it asks the model service again. */
export function waitingText(profile: MuninnProfile = resolveServingProfile()): string {
  return profile === "nais" ? "Venter på modelltjenesten..." : "Waiting for the model service...";
}

const STATUS = {
  thinking: { nb: "Tenker ...", en: "Thinking..." },
  writing: { nb: "Skriver svaret ...", en: "Writing response..." },
};

/** The status line of a turn that thinks, or writes its answer. */
export const turnStatus = (state: keyof typeof STATUS, profile: MuninnProfile = resolveServingProfile()): string =>
  STATUS[state][profile === "nais" ? "nb" : "en"];

/** Said before a sentence was changed: they still stand in what a platform keeps. */
const RETIRED = ["Samtalen er for lang for modellen. Start en ny tråd, eller send en kortere melding."];
const ALL_SENTENCES: readonly string[] = [...[...Object.values(FAILURE_SENTENCES), LIMIT_END].flatMap((s) => [s.nb, s.en]), ...RETIRED];

/** Does this message end with a failure sentence? For history read back from a
 *  platform (a Slack thread), where no stored mark follows the text. */
export function endsWithFailureSentence(text: string): boolean {
  const t = text.trimEnd();
  return ALL_SENTENCES.some((s) => t.endsWith(s));
}
