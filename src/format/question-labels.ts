/**
 * The words an answer card shows, in the wiki's language (`.wiki-reader.json`
 * `language`: `en` or `no`, default `en`). Dependency-free and browser-safe:
 * the server renders the read-only card from it, and the reader's client
 * (answer cards PR 3) imports the same table for the composer and the export
 * button, so the two cannot spell one state two ways.
 */

export const QUESTION_LANGUAGES = ["en", "no"] as const;
export type QuestionLanguage = (typeof QUESTION_LANGUAGES)[number];
export const DEFAULT_QUESTION_LANGUAGE: QuestionLanguage = "en";

export interface QuestionLabels {
  /** The card's lead word. */
  question: string;
  /** Card states (the plan's state table). */
  open: string;
  answered: string;
  copied: string;
  /** `Decided → D99`: the state word; the arrow and the id follow it. */
  decided: string;
  closed: string;
  /** Lead of the line naming who the question is for. */
  for: string;
  /** An answer from a person the page asked, or from someone else (D2). */
  asked: string;
  notAsked: string;
  /** Read by assistive tech before an author's group chip (`fag`). */
  group: string;
  /** The fixed extra choice every card with `choices` offers. */
  notSure: string;
  copyNew: (n: number) => string;
  copyAgain: string;
  /** The button that copies the wiki's orphaned answers (O4). */
  copyOrphans: (n: number) => string;
  /** The export button's status line (answer cards PR 4). */
  exportStatus: {
    /** The answers changed since the block was fetched: a fresh one is loading. */
    stale: string;
    copied: (n: number) => string;
    copiedAgain: (n: number) => string;
    copyFailed: string;
    /** The clipboard write worked, the confirm did not: nothing is marked. */
    confirmFailed: string;
    loadFailed: string;
    /** «Copy new answers» hid under the focus: nothing new is left to copy. */
    noneNew: string;
    /** Copied orphaned answers: answers in this wiki whose page or question is gone (O4). */
    copiedOrphans: (n: number) => string;
    /** The orphan button's tooltip. */
    orphansTitle: string;
  };
  edited: (n: number) => string;
  /** On an answer saved before the question's wording or choices changed. */
  earlierWording: string;
  /** After a chosen value the question no longer offers. */
  choiceGone: string;
  /** Badge on a closed card holding answers not yet copied. */
  newBadge: (n: number) => string;
  /** A `<Question>` with no `id`. */
  noId: string;
  /** A `<Question>` whose id another `<Question>` on the page also uses. */
  duplicate: string;
  /** The composer (answer cards PR 3). */
  composer: {
    choices: string;
    answer: string;
    placeholder: string;
    /** In place of the form, in the chat's source panel. */
    elsewhere: string;
    save: string;
    saveEdit: string;
    saving: string;
    edit: string;
    cancel: string;
    /** A 409 version_conflict: someone saved a newer version first. The
     *  reader's text stays in the editor, now based on that newer version. */
    conflict: string;
    /** The answer being edited is gone (deleted by the retention sweep): the
     *  reader's text is kept in the composer as a new answer. */
    editGone: string;
    /** A 409 already_answered: the reader already has an answer to this
     *  question, so the draft became an edit of it. */
    alreadyAnswered: string;
    /** A 409 answer_redacted: an admin redacted the answer being edited. The
     *  editor closes and the draft goes: it is the text the admin removed. */
    editRedacted: string;
    /** A 409 question_closed: the question closed while the reader wrote. */
    questionClosed: string;
    /** A 409 question_changed: the page's wording moved since this tab rendered it. */
    questionChanged: string;
    /** A 422 version_cap: the answer holds the most versions a role user may save. */
    versionCap: string;
    /** A 429 rate_limited: too many saves in the window; the draft stays. */
    rateLimited: string;
    /** Any other failed save: its status (0: no answer) and the reason, if any.
     *  English names the reason in its text, Norwegian leaves it to `why`, the hover. */
    failed: (status: number, reason: string) => { text: string; why?: string };
    loadFailed: string;
    /** The POST succeeded, the reload of the answers did not. */
    savedReloadFailed: string;
    /** Button that loads the answers again. */
    retry: string;
    /** Button that clears the picked choice. */
    clearChoice: string;
    /** Why Save is disabled: the body is `n` characters over the cap. */
    overCap: (n: number) => string;
    /** The answer scanner refused the text; its reasons follow. */
    scannerRefused: string;
    /** The scanner refused the text and gave no reason. */
    scannerRefusedNone: string;
    /** After the reasons shown: how many more the server left out. */
    moreReasons: (n: number) => string;
    /** No answer scanner could run, and this server needs one. */
    scannerUnavailable: string;
  };
  /** An admin's Redact control on each answer, with its inline confirm (PR 5). */
  redact: {
    open: string;
    prompt: string;
    confirm: string;
    cancel: string;
    working: string;
    failed: string;
    /** Why a redact failed: a role refusal (403), the origin guard (403),
     *  no such answer (404), no answer at all. */
    forbidden: string;
    origin: string;
    gone: string;
    network: string;
    /** Any other status. */
    http: (status: number) => string;
    /** The redact landed; the reload after it did not. */
    reloadFailed: string;
  };
  /** The picture of a card's answers side by side (`question-table-view.ts`). */
  compare: {
    title: string;
    /** The toggle between the boxes and the table as written. */
    view: string;
    boxes: string;
    table: string;
    recommended: string;
    /** On a cell that differs from the column «Before». */
    changed: string;
    /** The box picked in the form, and the box of the saved answer. */
    yourChoice: string;
    yourAnswer: string;
    /** Under the boxes while a click on one does something. */
    hint: string;
  };
  /** The picture of a table with ticks and prices: rows to tick (`question-package.ts`).
   *  `recommended`, `view` and `table` are {@link QuestionLabels.compare}'s. */
  package: {
    title: string;
    /** The toggle's name for the picture. */
    picture: string;
    /** The list of rows, for a screen reader. */
    rows: string;
    /** What the box says about the ticks. */
    yourAnswer: (answer: string) => string;
    yourMix: (n: number, all: number) => string;
    recommendedTicked: string;
    count: (n: string, all: string, what: string) => string;
    leftOut: string;
    nothingLeftOut: string;
    hint: string;
    /** The same on the Your work board, where a press on the row itself does nothing. */
    boardHint: string;
    /** An own mix as the first line of the answer's text: `mixLead`, a colon and
     *  the ticked rows' names, or `mixNothing`. Saved answers hold these words
     *  in both languages, so a new wording must keep reading the old one. */
    mixLead: string;
    mixNothing: string;
    /** The ticked rows that need one that is not, and the button that ticks it. */
    needs: (rows: readonly string[], need: string) => string;
    tickToo: string;
  };
  /** One visit under the package (`question-visit-view.ts`). */
  visit: {
    title: string;
    /** The two looks of a step, and the word on a changed one. */
    asToday: string;
    byTicked: string;
    changed: string;
    /** Before the ticked rows that change a step, in the list of changes. */
    changedBy: string;
    /** The two lists: the heading, how many of all, and an empty list. */
    changes: string;
    stays: string;
    of: (n: number, all: number) => string;
    none: string;
    /** Before the reason why the table is shown as written; a full stop follows it. */
    notDrawn: string;
  };
  redacted: string;
  /** The log fold: an answer's earlier versions. */
  earlier: (n: number) => string;
  version: (n: number) => string;
}

/** «a», «b» and «c». */
const listed = (names: readonly string[], and: string): string =>
  names.map((n, i) => `${i === 0 ? "" : i === names.length - 1 ? ` ${and} ` : ", "}«${n}»`).join("");

export const QUESTION_LABELS: Record<QuestionLanguage, QuestionLabels> = {
  en: {
    question: "Question",
    open: "Open",
    answered: "Answered",
    copied: "Copied",
    decided: "Decided",
    closed: "Closed",
    for: "For",
    asked: "asked",
    notAsked: "not asked",
    group: "group",
    notSure: "Not sure yet",
    copyNew: (n) => `Copy new answers (${n})`,
    copyAgain: "Copy again",
    copyOrphans: (n) => `Copy orphaned answers (${n})`,
    exportStatus: {
      stale: "The answers changed. Loading the new ones; click again.",
      copied: (n) => `Copied ${n} ${n === 1 ? "answer" : "answers"}.`,
      copiedAgain: (n) => `Copied ${n} ${n === 1 ? "answer" : "answers"} again.`,
      copyFailed: "Could not copy to the clipboard. Nothing was marked as copied.",
      confirmFailed: "Copied, but the answers could not be marked as copied. Click again to retry.",
      loadFailed: "The answers to copy could not be loaded.",
      noneNew: "No new answers to copy.",
      copiedOrphans: (n) => `Copied ${n} orphaned ${n === 1 ? "answer" : "answers"}.`,
      orphansTitle: "Answers in this wiki, not copied yet, whose page or question is gone",
    },
    edited: (n) => `edited ${n}×`,
    earlierWording: "answered an earlier wording",
    choiceGone: "(no longer offered)",
    newBadge: (n) => `${n} new`,
    noId: "Question without id",
    duplicate: "Another question on this page uses this id.",
    composer: {
      choices: "Choice",
      answer: "Your answer",
      placeholder: "Your answer …",
      elsewhere: "Open the page in a new tab to answer.",
      save: "Save answer",
      saveEdit: "Save change",
      saving: "Saving …",
      edit: "Edit",
      cancel: "Cancel",
      conflict:
        "This answer changed somewhere else. The latest version is shown above; your text is still in the editor, and saving it replaces that version.",
      editGone: "The answer you were editing was removed. Your text is kept below; saving it adds it as a new answer.",
      alreadyAnswered:
        "You already answered this question. Your text is now an edit of that answer, shown above it; saving it replaces that answer.",
      editRedacted: "The answer you were editing was redacted. Your change was not saved.",
      questionClosed: "The answer was not saved: the question was closed while you were writing.",
      questionChanged: "The answer was not saved: the question was changed since this page loaded. Reload the page, read the new wording and answer again.",
      versionCap: "The answer was not saved: it already has the most versions an answer can hold.",
      rateLimited: "The answer was not saved: you have saved many times in the last few minutes. Wait a few minutes and save again; your text is kept.",
      failed: (status, reason) => {
        const said = status > 0 ? reason || `HTTP ${status}` : "";
        return { text: said ? `The answer was not saved: ${said}` : "The answer was not saved" };
      },
      loadFailed: "Answers could not be loaded.",
      savedReloadFailed: "The answer was saved, but the answers could not be loaded again.",
      retry: "Load again",
      clearChoice: "Clear choice",
      overCap: (n) => `Too long: remove ${n} ${n === 1 ? "character" : "characters"} to save.`,
      scannerRefused: "The answer was not saved. The scanner flagged:",
      scannerRefusedNone: "The answer was not saved: the scanner flagged it.",
      moreReasons: (n) => `(+${n} more)`,
      scannerUnavailable: "The answer was not saved: this server has no answer scanner available.",
    },
    redact: {
      open: "Redact…",
      prompt: "Empty this answer's text and choice in every version? This cannot be undone.",
      confirm: "Redact",
      cancel: "Cancel",
      working: "Redacting …",
      failed: "The answer was not redacted",
      forbidden: "The answer was not redacted: you may not redact answers.",
      origin: "The answer was not redacted: the server refused a request from this page's address.",
      gone: "The answer was not redacted: the answer no longer exists.",
      network: "The answer was not redacted: could not reach the server.",
      http: (status) => `The answer was not redacted (HTTP ${status}).`,
      reloadFailed: "The answer was redacted, but the answers could not be loaded again.",
    },
    compare: {
      title: "What each answer leads to",
      view: "View",
      boxes: "Side by side",
      table: "Table",
      recommended: "Recommended",
      changed: "changed",
      yourChoice: "Your choice",
      yourAnswer: "Your answer",
      hint: "Click a box to choose that answer. It counts when you press save further down.",
    },
    package: {
      title: "Choose a package",
      picture: "Package",
      rows: "What you can tick",
      yourAnswer: (answer) => `Your answer: ${answer}`,
      yourMix: (n, all) => `Your own mix: ${n} of ${all}`,
      recommendedTicked: "The recommended rows are ticked",
      count: (n, all, what) => `${n} of ${all} ${what}`,
      leftOut: "Left out",
      nothingLeftOut: "Nothing is left out",
      hint: "Click a row to tick it or leave it out, or click an answer. It counts when you press save further down.",
      boardHint: "Click the box in front of a row to tick it or leave it out, or click an answer's name. It counts when you press «Answer» further down.",
      mixLead: "My own mix",
      mixNothing: "nothing",
      needs: (rows, need) => `${listed(rows, "and")} ${rows.length > 1 ? "need" : "needs"} «${need}», which is not ticked.`,
      tickToo: "Tick it too",
    },
    visit: {
      title: "One visit, step by step",
      asToday: "as today",
      byTicked: "changed by a ticked row",
      changed: "changed",
      changedBy: "changed by",
      changes: "Changes",
      stays: "Stays as today",
      of: (n, all) => `${n} of ${all}`,
      none: "Nothing.",
      notDrawn: "Shown as a table and not as a picture:",
    },
    redacted: "redacted",
    earlier: (n) => `Earlier versions (${n})`,
    version: (n) => `version ${n}`,
  },
  no: {
    question: "Spørsmål",
    open: "Åpent",
    answered: "Besvart",
    copied: "Kopiert",
    decided: "Avgjort",
    closed: "Lukket",
    for: "Stilt til",
    asked: "spurt",
    notAsked: "ikke spurt",
    group: "gruppe",
    notSure: "Vet ikke ennå",
    copyNew: (n) => `Kopier nye svar (${n})`,
    copyAgain: "Kopier igjen",
    copyOrphans: (n) => `Kopier foreldreløse svar (${n})`,
    exportStatus: {
      stale: "Svarene er endret. Henter de nye; klikk igjen.",
      copied: (n) => `Kopierte ${n} svar.`,
      copiedAgain: (n) => `Kopierte ${n} svar på nytt.`,
      copyFailed: "Kunne ikke kopiere til utklippstavlen. Ingenting ble merket som kopiert.",
      confirmFailed: "Kopiert, men svarene kunne ikke merkes som kopiert. Klikk igjen for å prøve på nytt.",
      loadFailed: "Kunne ikke hente svarene som skal kopieres.",
      noneNew: "Ingen nye svar å kopiere.",
      copiedOrphans: (n) => `Kopierte ${n} foreldreløse svar.`,
      orphansTitle: "Svar i denne wikien, ikke kopiert ennå, der siden eller spørsmålet er borte",
    },
    edited: (n) => `endret ${n}×`,
    earlierWording: "svar på en tidligere formulering",
    choiceGone: "(ikke lenger et valg)",
    newBadge: (n) => `${n} nye`,
    noId: "Spørsmål uten id",
    duplicate: "Et annet spørsmål på siden bruker samme id.",
    composer: {
      choices: "Valg",
      answer: "Svaret ditt",
      placeholder: "Svaret ditt …",
      elsewhere: "Åpne siden i en ny fane for å svare.",
      save: "Lagre svar",
      saveEdit: "Lagre endring",
      saving: "Lagrer …",
      edit: "Endre",
      cancel: "Avbryt",
      conflict:
        "Svaret er endret et annet sted. Den nyeste versjonen vises over; teksten din står fortsatt i feltet, og lagrer du den, erstatter den den versjonen.",
      editGone: "Svaret du endret er fjernet. Teksten din er beholdt nedenfor; lagrer du den, blir den et nytt svar.",
      alreadyAnswered:
        "Du har allerede svart på dette spørsmålet. Teksten din er nå en endring av det svaret, som vises over; lagrer du den, erstatter den svaret.",
      editRedacted: "Svaret du endret er fjernet av en administrator. Endringen din ble ikke lagret.",
      questionClosed: "Svaret ble ikke lagret: spørsmålet ble lukket mens du skrev.",
      questionChanged: "Svaret ble ikke lagret: spørsmålet er endret siden siden ble lastet. Last siden på nytt, les den nye ordlyden og svar igjen.",
      versionCap: "Svaret ble ikke lagret: det har allerede så mange versjoner som et svar kan ha.",
      rateLimited: "Svaret ble ikke lagret: du har lagret mange ganger de siste minuttene. Vent noen minutter og lagre igjen; teksten din er beholdt.",
      failed: (status, reason) => ({
        // The draft is only in this tab, so a reload loses it.
        text: status === 401
          ? "Svaret ble ikke lagret fordi du er logget ut. Kopier teksten din før du laster siden på nytt for å logge inn."
          : "Svaret ble ikke lagret. Teksten din er beholdt. Prøv å lagre igjen om litt, eller si fra til den som drifter wikien.",
        why: [status > 0 ? `HTTP ${status}` : "", reason].filter(Boolean).join(": "),
      }),
      loadFailed: "Kunne ikke hente svarene.",
      savedReloadFailed: "Svaret ble lagret, men svarene kunne ikke hentes på nytt.",
      retry: "Hent på nytt",
      clearChoice: "Fjern valg",
      overCap: (n) => `For langt: fjern ${n} tegn for å lagre.`,
      scannerRefused: "Svaret ble ikke lagret. Skanneren fant:",
      scannerRefusedNone: "Svaret ble ikke lagret: skanneren stoppet det.",
      moreReasons: (n) => `(+${n} til)`,
      scannerUnavailable: "Svaret ble ikke lagret: serveren har ingen svarskanner tilgjengelig.",
    },
    redact: {
      open: "Fjern…",
      prompt: "Tømme teksten og valget i alle versjoner av dette svaret? Det kan ikke angres.",
      confirm: "Fjern",
      cancel: "Avbryt",
      working: "Fjerner …",
      failed: "Svaret ble ikke fjernet",
      forbidden: "Svaret ble ikke fjernet: du har ikke lov til å fjerne svar.",
      origin: "Svaret ble ikke fjernet: serveren avviste en forespørsel fra denne sidens adresse.",
      gone: "Svaret ble ikke fjernet: svaret finnes ikke lenger.",
      network: "Svaret ble ikke fjernet: fikk ikke kontakt med serveren.",
      http: (status) => `Svaret ble ikke fjernet (HTTP ${status}).`,
      reloadFailed: "Svaret ble fjernet, men svarene kunne ikke hentes på nytt.",
    },
    compare: {
      title: "Hva hvert svar fører til",
      view: "Visning",
      boxes: "Side ved side",
      table: "Tabell",
      recommended: "Anbefalt",
      changed: "endret",
      yourChoice: "Ditt valg",
      yourAnswer: "Svaret ditt",
      hint: "Klikk på en boks for å velge det svaret. Det teller når du lagrer lenger ned.",
    },
    package: {
      title: "Velg en pakke",
      picture: "Pakke",
      rows: "Dette kan du krysse av",
      yourAnswer: (answer) => `Svaret ditt: ${answer}`,
      yourMix: (n, all) => `Ditt eget utvalg: ${n} av ${all}`,
      recommendedTicked: "De anbefalte radene er krysset av",
      count: (n, all, what) => `${n} av ${all} ${what}`,
      leftOut: "Ikke med",
      nothingLeftOut: "Alt er med",
      hint: "Klikk på en rad for å ta den med eller la den være, eller klikk på et svar. Det teller når du lagrer lenger ned.",
      boardHint: "Klikk i ruten foran en rad for å ta den med eller la den være, eller klikk på navnet på et svar. Det teller når du trykker «Answer» lenger ned.",
      mixLead: "Mitt eget utvalg",
      mixNothing: "ingenting",
      needs: (rows, need) => `${listed(rows, "og")} trenger «${need}», som ikke er krysset av.`,
      tickToo: "Kryss av den også",
    },
    visit: {
      title: "Ett besøk, steg for steg",
      asToday: "som i dag",
      byTicked: "endret av en rad som er krysset av",
      changed: "endret",
      changedBy: "endret av",
      changes: "Endres",
      stays: "Blir som i dag",
      of: (n, all) => `${n} av ${all}`,
      none: "Ingenting.",
      notDrawn: "Vist som tabell og ikke som tegning:",
    },
    redacted: "fjernet",
    earlier: (n) => `Tidligere versjoner (${n})`,
    version: (n) => `versjon ${n}`,
  },
};

export function questionLabels(language: QuestionLanguage | undefined): QuestionLabels {
  return QUESTION_LABELS[language ?? DEFAULT_QUESTION_LANGUAGE];
}

/**
 * The `.wiki-reader.json` `language` key: `en` or `no`, trimmed and
 * case-folded. Absent ⇒ the default with no warning; anything else ⇒ the
 * default plus a warning naming the value, the reader-config convention.
 */
export function parseQuestionLanguage(raw: unknown): { language: QuestionLanguage; warning?: string } {
  if (raw === undefined) return { language: DEFAULT_QUESTION_LANGUAGE };
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if ((QUESTION_LANGUAGES as readonly string[]).includes(v)) return { language: v as QuestionLanguage };
  }
  return {
    language: DEFAULT_QUESTION_LANGUAGE,
    warning: `is not one of ${QUESTION_LANGUAGES.join(", ")} (got ${JSON.stringify(raw)}) — using ${DEFAULT_QUESTION_LANGUAGE}`,
  };
}
