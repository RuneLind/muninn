/**
 * What a user reads when a turn fails: one sentence per kind, and nothing from
 * the provider. `classifyFailure` (`failure.ts`) picks the kind from an error.
 */
import { resolveServingProfile, type MuninnProfile } from "../config.ts";

export const FAILURE_SENTENCES = {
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
    nb: "Samtalen er for lang for modellen. Start en ny tråd, eller send en kortere melding.",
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

/** Bokmål on the shared (`nais`) instance, English elsewhere. */
export function failureSentence(kind: FailureKind, profile: MuninnProfile = resolveServingProfile()): string {
  return FAILURE_SENTENCES[kind][profile === "nais" ? "nb" : "en"];
}

const ALL_SENTENCES: readonly string[] = Object.values(FAILURE_SENTENCES).flatMap((s) => [s.nb, s.en]);

/** Does this message end with a failure sentence? For history read back from a
 *  platform (a Slack thread), where no stored mark follows the text. */
export function endsWithFailureSentence(text: string): boolean {
  const t = text.trimEnd();
  return ALL_SENTENCES.some((s) => t.endsWith(s));
}
