import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LIBRARY_FOLDERS, LIBRARY_PAGES, LIBRARY_QUESTIONS } from "../test/start-wiki.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { renderWikiHtml } from "./render.ts";
import { __resetStartSearchForTest, startIndexFor, startSearch } from "./start-search-service.ts";
import { buildStartIndex, markWords, type StartIndex } from "./start-search.ts";
import { getWikiIndex, type WikiIndex } from "./store.ts";

const pageOf = (relPath: string, raw: string, names?: string[]) => {
  const title = relPath.split("/").pop()!.replace(/\.md$/, "");
  return { relPath, title, names: names ?? [title], read: async () => raw };
};
const libraryPages = () =>
  Object.entries(LIBRARY_PAGES)
    .filter(([rel]) => LIBRARY_FOLDERS.some((f) => rel.startsWith(`${f}/`)))
    .map(([rel, raw]) => pageOf(rel, raw, rel.includes("Loan period") ? ["Loan period", "Lånetid", "Due date"] : undefined));

describe("the search", () => {
  test("ten questions each find their page first", async () => {
    const ix = await buildStartIndex(libraryPages());
    expect(LIBRARY_QUESTIONS.map(([q]) => [q, ix.search(q)[0]?.relPath ?? "none"])).toEqual(LIBRARY_QUESTIONS);
  });

  test("a hit shows its heading and its lines, a page asked for by name its first lines", async () => {
    const ix = await buildStartIndex(libraryPages());
    expect(ix.search("how long does a reserved book wait")[0]).toMatchObject({ relPath: "concepts/Reservation.md", heading: "Pick-up shelf" });
    expect(ix.search("reservation")[0]).toMatchObject({ heading: "", html: expect.stringContaining("A borrower can") });
  });

  test("at most four pages, and none for words no page has or for small words", async () => {
    const ix = await buildStartIndex(libraryPages());
    expect(ix.search("book").length).toBe(4);
    for (const q of ["zeppelin", "how is the", "", "?!"]) expect(ix.search(q)).toEqual([]);
  });

  test("a chapter for developers is left out, and code blocks", async () => {
    const ix = await buildStartIndex([pageOf("concepts/A.md", "# A\n\nThe lead of it.\n\n## For developers\n\nThe zeppelin job runs here.\n\n## More\n\n```\nzeppelin code in a fence\n```\n")]);
    expect(ix.search("zeppelin")).toEqual([]);
  });

  test("the reader's own fact-check marker lines are neither found nor shown; a comment it prints as written is", async () => {
    const block = "<!-- factcheck:start -->\nThe zeppelin was checked in May.\n<!-- factcheck:end -->";
    const raw = `# Airship\n\n${block}\n\nA hidden <!-- balloon --> note.\n\n\`<!-- factcheck:start -->\` is a marker in code.\n`;
    const shown = renderWikiHtml(raw, () => undefined);
    expect(shown.match(/factcheck:start/g)).toHaveLength(1);
    expect(shown).toContain("&lt;!-- balloon --&gt;");

    const ix = await buildStartIndex([pageOf("concepts/Airship.md", raw, ["Airship"])]);
    // The page's first lines, and the passage around a word next to the marker.
    expect(ix.search("airship")[0]!.html).toBe("The zeppelin was checked in May.");
    expect(ix.search("zeppelin checked")[0]!.html).toBe("The <mark>zeppelin</mark> was <mark>checked</mark> in May.");
    expect(ix.search("factcheck start")[0]!.html).toContain("is a marker in code");
    expect(ix.search("balloon")[0]!.html).toContain("&lt;!-- <mark>balloon</mark> --&gt;");
  });

  test("only the page's first # heading is its title: any other heading is shown, and can leave its chapter out", async () => {
    const lines = "The zeppelin lands at nine.";
    const dev = "The balloon job runs here.";
    const ix = await buildStartIndex([
      pageOf("concepts/None.md", `## Opening hours\n\n${lines}\n\n## For developers\n\n${dev}\n`),
      pageOf("concepts/Sections.md", `# Sections\n\nThe lead of it.\n\n# Opening hours\n\n${lines}\n\n# For developers\n\n${dev}\n`),
      pageOf("concepts/Late.md", `## Opening hours\n\n${lines}\n\n# Late\n\n## For developers\n\n${dev}\n`),
    ]);
    const shown = ix.search("zeppelin nine").map((p) => [p.relPath, p.heading]);
    expect(shown.sort()).toEqual([["concepts/Late.md", "Opening hours"], ["concepts/None.md", "Opening hours"], ["concepts/Sections.md", "Opening hours"]]);
    expect(ix.search("balloon")).toEqual([]);
  });

  const underHeading = async (heading: string) =>
    (await buildStartIndex([pageOf("concepts/A.md", `# A\n\nThe lead of it.\n\n## ${heading}\n\nThe zeppelin was built here.\n`)])).search("zeppelin").length;
  test.each(["History", "HISTORY:", "Change log", "Changelog", "Implementation", "Code", "Sources", "Related pages", "For developers", "Historikk", "Implementasjon", "Kilder i koden", "For utviklere", "Se også"])(
    "a chapter with only a known heading is left out: %s", async (heading) => expect(await underHeading(heading)).toBe(0),
  );
  test.each(["History of the hall", "Implementation of the agreement", "Code of conduct", "Related families", "Sources of income", "Historikk for hallen", "Andre kilder", "Kodeord ved skranken"])(
    "a chapter whose heading says more is searched: %s", async (heading) => expect(await underHeading(heading)).toBe(1),
  );

  const found = (ix: StartIndex, q: string) => ix.search(q).map((p) => p.relPath);
  const IT = pageOf("entities/IT.md", "# IT\n\nThe desk mends a broken screen.\n");
  test("a page named by a small word is found by it, and is not in the way of other questions", async () => {
    const without = await buildStartIndex(libraryPages());
    const ix = await buildStartIndex([...libraryPages(), IT]);
    for (const q of ["IT", "it", "what is IT", "what is it"]) expect([q, found(ix, q)]).toEqual([q, ["entities/IT.md"]]);
    const written = await buildStartIndex([pageOf("entities/It.md", "# It\n\nThe desk mends a broken screen.\n", ["It"])]);
    expect(found(written, "it")).toEqual(["entities/It.md"]);
    expect(found(ix, "can IT mend my screen")[0]).toBe("entities/IT.md");
    for (const q of ["what is it when a book is lost", "WHAT IS IT WHEN A BOOK IS LOST"]) {
      expect(found(without, q)).toContain("concepts/Lost book.md");
      expect([q, found(ix, q)]).toEqual([q, found(without, q)]);
    }
  });

  test("a small word in capitals finds the text that writes it so, and never hides a page", async () => {
    const many = pageOf("concepts/Many.md", `# Many\n\n${"Somebody asks if it is open.\n\n".repeat(80)}`);
    const ix = await buildStartIndex([many, ...libraryPages(), pageOf("concepts/Screens.md", "# Screens\n\nAsk the IT people. Do NOT mend it alone.\n")]);
    expect(ix.search("IT").map((p) => [p.relPath, p.html])).toEqual([["concepts/Screens.md", "Ask the <mark>IT</mark> people. Do NOT mend it alone."]]);
    expect(found(ix, "THE")).toEqual([]);
    for (const q of ["is a loan NOT renewed", "NOT renewed"]) expect([q, found(ix, q)[0]]).toEqual([q, "concepts/Loan period.md"]);
    // Asked for by name, so its first lines, also with a word in capitals beside the name.
    const named = await buildStartIndex([pageOf("concepts/Airship.md", "# Airship\n\nIt flies slowly over the town.\n\nThe airship lands at nine.\n")]);
    expect(named.search("THE airship")[0]!.html).toBe("It flies slowly over the town.");
    // Two pages alike but for the capitals stay in the order they came in.
    const [loud, calm] = ["Do NOT land, it IS the zeppelin.", "Do not land, it is the zeppelin."];
    expect(found(await buildStartIndex([pageOf("concepts/Loud.md", loud), pageOf("concepts/Calm.md", calm)]), "zeppelin")).toEqual(["concepts/Loud.md", "concepts/Calm.md"]);
    expect(found(ix, "is THE loan renewed")).toEqual(found(ix, "is the loan renewed"));
  });

  const HALL = [
    pageOf("concepts/Fornyelse.md", "# Fornyelse\n\nEt lån på en bok kan fornyes to ganger når ingen andre venter på den.\n"),
    pageOf("concepts/Gebyr.md", "# Gebyr\n\nGebyret begynner dagen etter fristen. Barn må ikke betale det.\n"),
    pageOf("concepts/Tapt bok.md", "# Tapt bok\n\nHvis du ikke finner boken, må du betale for en ny. Dere trenger ikke å gjøre noe mer.\n"),
    pageOf("concepts/Lesesal.md", "# Lesesal\n\nDet er mulig å ønske seg en plass. Hva skjer når noen vil ha den samme? Da får dere vite det.\n"),
    pageOf("entities/Bokbuss.md", "# Bokbuss\n\nBussen har vært i bygda hver tirsdag. Vi kunne ikke komme hvis veien var stengt.\n"),
  ];
  const ASKED_IN_NORWEGIAN = [
    "kan jeg …", "kan vi …", "kunne jeg …", "kunne noen …", "hadde dere …", "har dere noen …", "skulle jeg …", "burde vi …", "bør man …", "får jeg …", "fikk hun …",
    "må jeg …", "måtte han …", "hva skjer hvis jeg …", "hva skjer hvis jeg trenger å …", "hva gjør jeg dersom de …", "hva om jeg ikke …", "jeg trenger å …", "jeg vil gjerne vite om jeg kan …",
    "jeg ønsker å …", "jeg lurer på om vi …", "vet dere om man …", "vet du hvordan jeg …", "er det mulig å …", "er det noen måte å … på", "finnes det noe om …", "på hvilken måte …", "hvilket …",
    "hvordan blir …", "hvordan skal vi kunne …", "hvorfor ble min …", "hvem er det som …", "når har hun …", "hvor er deres …", "hva betyr …", "hva er det dette med … er", "jeg har fått …, og hva nå",
    "mens jeg selv …", "fordi vi …", "enten eller … eller begge", "noen av våre …", "alt om …", "hennes …", "seg selv …", "kan dere si meg om …", "vennligst …",
    "korleis kan eg …", "kva skjer viss eg …", "kven …",
  ];
  const ASKED_IN_ENGLISH = [
    "may I …", "can I …", "could you …", "could I please …", "might we …", "shall we …", "must I …", "is there any way to …", "are there some ways to …",
    "what if I …", "what happens if I …", "what happens if they don't …", "I need to …", "I want to …", "I would like to …", "I'd like to know …", "I'll …", "I've …", "you're …", "we aren't …", "couldn't I …",
    "do you know if I can …", "please tell me how to …", "is it possible to …", "so how do we …", "but why …", "because of all …", "how does one …", "whose …", "for whom …", "she …", "for him and her …",
    "everyone …", "does anybody …", "has anything been …", "these and those …", "am I …", "were you being …", "why can't he …", "what does … mean", "neither … nor", "both …", "ours, not theirs …", "ought I …", "no …",
  ];
  test("the words people ask with change nothing: the pages are those of the words between them", async () => {
    const no = await buildStartIndex([...HALL, ...libraryPages()], undefined, "no");
    const en = await buildStartIndex([...HALL, ...libraryPages()], undefined, "en");
    const other: string[] = [];
    const ask = (ix: StartIndex, ways: string[], words: string, page: string) => {
      const alone = found(ix, words);
      expect([words, alone[0]]).toEqual([words, page]);
      for (const way of ways) {
        const q = way.replace("…", words);
        if (String(found(ix, q)) !== String(alone)) other.push(q);
      }
    };
    for (const [words, page] of [["fornye lån bok", "concepts/Fornyelse.md"], ["barn betale gebyr", "concepts/Gebyr.md"]] as const) ask(no, ASKED_IN_NORWEGIAN, words, page);
    for (const [words, page] of [["renew loan twice", "concepts/Loan period.md"], ["adults late fee", "concepts/Late fee.md"]] as const) ask(en, ASKED_IN_ENGLISH, words, page);
    expect(found(en, "as an adult, must I renew loan twice")[0]).toBe("concepts/Loan period.md");
    // One word alone: every small word beside it would weigh more.
    ask(no, ASKED_IN_NORWEGIAN, "fornye", "concepts/Fornyelse.md");
    ask(en, ASKED_IN_ENGLISH, "renew", "concepts/Loan period.md");
    expect(other).toEqual([]);
  });

  test("a page that repeats the small words of a question is not put before one that says the rest as well", async () => {
    const ix = await buildStartIndex([
      ...libraryPages(),
      pageOf("concepts/Skranken.md", "# Skranken\n\nDere kan fornye en bok ved skranken.\n"),
      pageOf("concepts/Hjelp.md", "# Hjelp\n\nNoen trenger hjelp, og dere trenger kanskje å vite hvis noen skulle fornye en bok.\n"),
    ], undefined, "no");
    expect(found(ix, "fornye bok")).toEqual(["concepts/Skranken.md", "concepts/Hjelp.md"]);
    expect(found(ix, "trenger dere å vite hvis noen skulle fornye en bok")).toEqual(["concepts/Skranken.md", "concepts/Hjelp.md"]);
  });

  test("a word that is small in one language counts in the other", async () => {
    const pages = [
      ...libraryPages(), ...HALL,
      pageOf("concepts/Garden.md", "# Garden\n\nVi møtes i haven ved siden av.\n"),
      pageOf("concepts/Rules.md", "# Rules\n\nDet er like regler for barn.\n"),
      pageOf("concepts/Kitchen.md", "# Kitchen\n\nThey dine on ham and fins.\n"),
      pageOf("concepts/Pets.md", "# Pets\n\nA vet comes on Mondays.\n"),
    ];
    const no = await buildStartIndex(pages, undefined, "no");
    const en = await buildStartIndex(pages, undefined, "en");
    const first = (ix: StartIndex, words: string[]) => words.map((w) => found(ix, w)[0] ?? "none");
    expect(first(no, ["haven", "like"])).toEqual(["concepts/Garden.md", "concepts/Rules.md"]);
    expect(first(en, ["haven", "like"])).toEqual(["none", "none"]);
    expect(first(en, ["ham", "dine", "fins", "vet"])).toEqual(["concepts/Kitchen.md", "concepts/Kitchen.md", "concepts/Kitchen.md", "concepts/Pets.md"]);
    expect(first(no, ["ham", "dine", "fins", "vet"])).toEqual(["none", "none", "none", "none"]);
  });

  /** The classes a language adds no word to, and the few words people ask with, by class. Written from the grammar. */
  const LEFT_OUT: Record<string, Record<string, string>> = {
    English: {
      "articles and what denies": "a an the no not none nor only just",
      personal: "i me you he him she her it we us they them",
      possessive: "my mine your yours his hers its our ours their theirs own",
      reflexive: "myself yourself yourselves himself herself itself oneself ourselves themselves themself",
      demonstrative: "this that these those such same",
      "relative and interrogative": "what which who whom whose when where why how whether whatever whichever whoever whomever whenever wherever however",
      indefinite: "one ones some any every each all both either neither other others another else someone somebody something somewhere anyone anybody anything anywhere everyone everybody everything everywhere nobody nothing nowhere many much",
      "be, become": "am is are was were be been being become becomes became becoming",
      "do, have, get": "do does did doing done have has had having get gets got gotten getting",
      modal: "can cannot could may might must shall should will would ought able",
      contracted: "ll ve re don doesn didn isn aren wasn weren hasn haven hadn couldn shouldn wouldn mustn mightn needn oughtn shan won ain",
      "contracted, no apostrophe": "dont doesnt didnt isnt arent wasnt werent hasnt havent hadnt cant couldnt shouldnt wouldnt mustnt neednt wont mightnt oughtnt shant aint",
      "a pronoun or verb and its ending, no apostrophe": "im hes shes heres whos youre theyre youll theyll itll wholl youd theyd itd hed whod youve weve theyve whove wouldve couldve shouldve mightve mustve",
      "a word that points or asks and its ending, no apostrophe": "thats thatre thatll thatd theres therere therell thered whats whatre whatll whatd wheres wherere wherell whered whens whenre whenll whend whys whyre whyll whyd hows howre howll howd",
      "conjunctions and subjunctions": "and or but so yet if as because than while whereas though although",
      pointing: "here there now then thus hence therefore also too",
      prepositions: "of with from into about in at to on by for",
      asking: "need needs needed want wants wanted wish wishes wished like know knows knew known tell tells told wonder wonders wondered wondering please happen happens happened happening mean means meant possible way ways long often times",
    },
    bokmål: {
      "articles and what denies": "en ei et den det de ikke ingen ingenting bare",
      personal: "jeg meg du deg han ham hun henne vi oss dere dem man seg",
      possessive: "min mi mitt mine din di ditt dine sin si sitt sine hans hennes dens dets vår vårt våre deres egen eget egne ens noens alles begges",
      "reflexive and reciprocal": "selv selve hverandre hverandres",
      demonstrative: "denne dette disse slik slikt slike sånn sånt sånne samme visse øvrig øvrige",
      "relative and interrogative": "som hva hvem hvor hvilken hvilket hvilke hvordan hvorledes hvorfor hvorvidt slags",
      indefinite: "noen noe all alt alle hver hvert enhver ethvert annenhver annethvert begge mye mange",
      "være, bli": "er var være vært blir ble blei bli blitt",
      "gjøre, ha, få": "gjør gjøre gjorde gjort gjøres har ha hadde hatt får få fikk fått",
      modal: "kan kunne kunnet skal skulle skullet vil ville villet må måtte måttet bør burde burdet tør turde torde turt",
      "conjunctions and subjunctions": "og eller men for så samt både enten verken hverken at om hvis dersom ifall såfremt fordi ettersom når da mens idet enn skjønt",
      pointing: "her der hit dit nå også derfor dernest altså likevel",
      "pointing, with a preposition": "derfra dermed derav dertil derved deri derpå derom derover derunder deretter derimot derifra herfra hermed herav hertil herved heri herpå herom herover herunder heretter herimot herifra hvorfra hvormed hvorav hvortil hvorved hvori hvorpå hvorom hvorover hvorunder hvoretter hvorimot hvorifra",
      prepositions: "i på av til med fra ved",
      asking: "trenger trenge trengte trengt trengs behøver behøve behøvde ønsker ønske ønsket gjerne vet vite visste visst lurer lure lurte fortell forteller fortelle fortalte fortalt sier sa sagt vennligst skjer skje skjedde skjedd betyr bety betydde mener mene mente ment mulig mulige måte måter måten gjelder gjelde finnes fins fantes kaller lenge lang ofte",
    },
    nynorsk: {
      "articles and what denies": "ein ei eit den det dei ikkje inkje ingen inga ingenting berre",
      personal: "eg meg du deg han honom ho henne vi me oss de dykk seg",
      possessive: "min mi mitt mine din di ditt dine sin si sitt sine hans hennar vår vårt våre dykkar deira eigen eiga eige eigne",
      "reflexive and reciprocal": "sjølv sjølve kvarandre kvarandres",
      demonstrative: "denne dette desse slik slikt slike visse",
      "relative and interrogative": "som kva kven kvar kor korleis kvifor korfor korvidt slags",
      indefinite: "nokon noko nokre noka nokor all alt alle kvar kvart einkvar eitkvart einannan begge båe mykje mange",
      "vere, bli, verte": "er var vere vera vore vert verte vart vorte blir bli blei blitt",
      "gjere, ha, få": "gjer gjere gjera gjorde gjort har hev ha hadde hatt får få fekk fått",
      modal: "kan kunne kunna skal skulle skulla vil ville vilja må måtte måtta bør burde tør torde",
      "conjunctions and subjunctions": "og eller men for så samt både anten korkje at om viss dersom såframt fordi ettersom når då medan enn",
      pointing: "her der hit dit no også òg difor altså likevel derfrå herfrå dermed kvarfrå kvarav kvarmed kvarpå kvarom",
      prepositions: "i på av til med frå ved",
      asking: "treng trenge trengst ønskjer ønskje ynskjer ynskje gjerne veit vite visste lurer fortel fortelje seier seie sa sagt venlegst skjer skje betyr bety tyder meiner meine mogleg moglege måte måtar finst lenge lang ofte",
    },
  };
  /** Near those, and still what a question asks about. */
  const COUNTS: Record<string, Record<string, string>> = {
    English: {
      "says when, where or on what condition": "without before after between against under over until since unless within during through outside except once",
      "says how much": "more most less least few several enough",
      "says that a thing goes on or comes back": "still already again always never",
      "names a thing in rules": "allowed kind used let lets",
      "is a word of its own without its apostrophe": "ill id well wed hell shell shed whore",
      "a surname, and a man's name": "ive andres",
      "a verb of its own": "dare dares dared daren darent",
      "the past of tear": "tore",
    },
    bokmål: {
      "says when, where or on what condition": "uten før etter mellom mot imot under over inntil siden innen innenfor utenfor gjennom hos blant unntatt",
      "a paragraph's second part": "annen annet andre andres",
      "says how much": "mer mest mindre flere færre nok",
      "says that a thing goes on or comes back": "fortsatt allerede igjen alltid aldri",
      "names a thing in rules (gjeld is a debt)": "lov gjeld",
      "has been read; an English conjunction": "lest",
      "hoarse, bad, identity, and thunder or a man's name": "hes ill id tore",
      "to raise, and an insult («tort og svie»)": "heve tort",
      "English: a surname, and a verb of its own": "ive dare dares dared daren darent",
    },
    nynorsk: {
      "says when, where or on what condition": "utan før etter mellom mot imot under over inntil sidan innan innanfor utanfor gjennom hos blant",
      "a paragraph's second part": "annan anna andre andres",
      "says how much": "meir mest mindre fleire færre nok",
      "a Sami, and debt": "same gjeld",
      "a thin layer, hoarse, and thunder": "im hes tore",
      "a quarter of a set of numbers": "kvartil",
    },
  };
  /** Small in its own language only: the other one has a word written the same. */
  const COUNTS_IN_THE_OTHER = ["to or on by if haven like same hes im", "bare den hit inn lure man men sin alt dine fins ham mens oss vet ens"].map((words) => words.split(" "));
  const wordsOf = (table: Record<string, Record<string, string>>) =>
    Object.entries(table).flatMap(([tongue, classes]) => Object.values(classes).flatMap((words) => words.split(" ").map((word) => ({ tongue, word }))));
  /** Its page alone says «zeppelin»; the others say nothing a question here asks. */
  const AIRFIELD = [pageOf("c/Fee.md", "# Fee\n\nTwelve kroner daily.\n"), pageOf("c/Airfield.md", "# Airfield\n\nZeppelin landings daily.\n"), pageOf("c/Mooring.md", "# Mooring\n\nZeppelin landings, zeppelin repairs, zeppelin hangars.\n")];
  const both = async (pages: Parameters<typeof buildStartIndex>[0]) => ({ en: await buildStartIndex(pages, undefined, "en"), no: await buildStartIndex(pages, undefined, "no") });

  test("a word that only asks changes nothing beside one word of substance", async () => {
    const ix = await both(AIRFIELD);
    const alone = found(ix.no, "zeppelin");
    expect(alone).toHaveLength(2);
    expect(found(ix.en, "zeppelin")).toEqual(alone);
    const changed: string[] = [];
    for (const { tongue, word } of wordsOf(LEFT_OUT)) {
      const english = tongue === "English";
      const languages = COUNTS_IN_THE_OTHER[english ? 0 : 1]!.includes(word) ? [english ? "en" : "no"] as const : ["en", "no"] as const;
      // One letter never counts beside others, so such a word is in the list for the page that has it as a name.
      const named = word.length === 1 ? await both([...AIRFIELD, pageOf(`c/${word}.md`, "Twelve daily.\n", [word])]) : null;
      for (const l of languages) {
        const same = String(found(ix[l], `${word} zeppelin`)) === String(alone) && found(ix[l], word).length === 0;
        if (!same || (named && found(named[l], word)[0] !== `c/${word}.md`)) changed.push(`${tongue} ${word} (${l})`);
      }
    }
    expect(changed).toEqual([]);
  });

  test("a word that says what is asked about finds the text that has it", async () => {
    const missed: string[] = [];
    const look = async (word: string, l: "en" | "no") => {
      const ix = await buildStartIndex([...AIRFIELD, pageOf("c/With.md", `# With\n\nZeppelin landings ${word} noon, twelve kroner daily at the desk.\n`)], undefined, l);
      if (String(found(ix, `zeppelin ${word}`)) !== "c/With.md") missed.push(`${word} (${l})`);
    };
    for (const { tongue, word } of wordsOf(COUNTS)) await look(word, tongue === "English" ? "en" : "no");
    for (const word of COUNTS_IN_THE_OTHER[0]!) await look(word, "no");
    for (const word of COUNTS_IN_THE_OTHER[1]!) await look(word, "en");
    // The same, asked alone and behind more passages than the search reads closely.
    const many = pageOf("c/Many.md", `# Many\n\n${"Twelve kroner daily.\n\n".repeat(80)}`);
    const en = await buildStartIndex([many, ...COUNTS_IN_THE_OTHER[1]!.map((word) => pageOf(`c/P${word}.md`, `Twelve ${word} daily.\n`, ["Twelve"]))], undefined, "en");
    for (const word of COUNTS_IN_THE_OTHER[1]!) if (found(en, word)[0] !== `c/P${word}.md`) missed.push(`${word} alone (en)`);
    expect(missed).toEqual([]);
  });

  test("a question with its letters in two parts gives the same pages", async () => {
    const ix = await buildStartIndex([
      pageOf("concepts/Many.md", `# Many\n\n${"Somebody asks if it is open.\n\n".repeat(80)}`),
      pageOf("concepts/Harbour.md", "# Harbour\n\nEn båt koster mye.\n"),
    ]);
    const q = "båt";
    expect(q.normalize("NFD")).not.toBe(q);
    expect(found(ix, q)).toEqual(["concepts/Harbour.md"]);
    expect(ix.search(q.normalize("NFD"))).toEqual(ix.search(q));
  });

  test("a page's text is escaped before the words are marked in it", async () => {
    const ix = await buildStartIndex([pageOf("concepts/Trap.md", '# Trap\n\nA zeppelin & its "crew" < 3 people, 5 > 4 <img src=x onerror=alert(1)> on board.\n')]);
    const html = ix.search("zeppelin crew people")[0]!.html;
    expect(html).toBe("A <mark>zeppelin</mark> &amp; its &quot;<mark>crew</mark>&quot; &lt; 3 <mark>people</mark>, 5 &gt; 4 on board.");
    expect(markWords("<b>amp</b> & amp", ["amp"])).toBe("&lt;b&gt;<mark>amp</mark>&lt;/b&gt; &amp; <mark>amp</mark>");
  });

  // Said by the old patterns and by the walk alike: what a half-written link becomes.
  test.each([
    ["see [[Late fee]] and [[Late fee#Amounts|the amounts]]", "see Late fee and the amounts"],
    ["see ![[Map|the map]] and [[Late fee#Amounts]]", "see the map and Amounts"],
    ["one [[open [[Fee|the fee]] end", "one the fee end"],
    ["one [[|x]] and [[x|]] and [[]] and [[a]b]] end", "one |x and x| and [[]] and [[a]b]] end"],
    ["[[[Fee|fee]]] here", "fee] here"],
    ["a [desk](https://x.example/a_(b)) and [door](x(y)z) end", "a desk and door end"],
    ["a [desk](x and [door](y) end", "a [desk](x and door end"],
    ["a [desk](x(y) and [door](z) end", "a [desk](x(y) and door end"],
    ["a [desk](x(y and [door](z(w) end", "a [desk](x(y and [door](z(w) end"],
    ["a [] [b] (c) [d]() end", "a [] [b] (c) d end"],
    ["1 < 2 <b>bold</b> <i 3 > 2 <u end", "1 < 2 bold 2 <u end"],
  ])("a link or tag, whole or half: %s", async (md, shown) => {
    const ix = await buildStartIndex([pageOf("concepts/A.md", `# A\n\nZebra ${md}\n`)]);
    const text = ix.search("zebra")[0]!.html.replace(/<\/?mark>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
    expect(text).toBe(`Zebra ${shown}`);
  });

  const HUNDRED_KB = 100_000;
  const filled = (unit: string) => unit.repeat(Math.floor(HUNDRED_KB / Buffer.byteLength(unit)));
  const START = "<!-- factcheck:start -->";
  const END = "<!-- factcheck:end -->";
  test.each([
    ["[", filled("[")],
    ["[[", filled("[[")],
    ["[ with one ] at the end", `${filled("[")}]`],
    ["[[a ", filled("[[a ")],
    ["[[a|", filled("[[a|")],
    ["![[a", filled("![[a")],
    ["<a ", filled("<a ")],
    ["[x](", filled("[x](")],
    ["[](()", filled("[](()")],
    ["[[a in a table row", `| h |\n|---|\n|${filled("[[a")}|`],
    ["[[a|b in a table row", `| h |\n|---|\n|${filled("[[a|b ")}|`],
    ["a heading of spaces with a line separator", `# ${" ".repeat(HUNDRED_KB)}x\u2028`],
    ["marks over and under one letter", `a${filled("\u0301\u0323")}`],
    ["fact-check blocks", filled(`${START}\n${END}\n`)],
    ["fact-check blocks and code fences", filled(`${START}\n\`\`\`\n${END}\n`)],
    ["fact-check blocks and empty lines", filled(`${START}\n${END}\n\n\n\n\n\n\n\n\n`)],
  ])("a page of 100 KB does not hold the server: %s", async (_, raw) => {
    const held: number[] = [];
    // The shorter of two: a pause of the machine is not the code's.
    for (let i = 0; i < 2; i++) held.push((await buildStartIndex([pageOf("concepts/Odd.md", raw)])).longestStepMs);
    expect(Math.min(...held)).toBeLessThan(200);
  }, 60_000);

  test("the build pauses when it has worked for a while", async () => {
    let now = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => (now += 25));
    try {
      let pauses = 0;
      const ix = await buildStartIndex(libraryPages(), async () => void pauses++);
      expect(pauses).toBeGreaterThan(2);
      expect(ix.longestStepMs).toBeLessThan(200);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("one index per wiki", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await __resetStartSearchForTest();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const put = (root: string, rel: string, raw: string, mtime?: number) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), raw);
    if (mtime) utimesSync(join(root, rel), mtime, mtime);
  };
  const library = async () => {
    const root = testTempDirSync(join(tmpdir(), "start-search-"));
    dirs.push(root);
    for (const [rel, raw] of Object.entries(LIBRARY_PAGES)) put(root, rel, raw, 1_700_000_000);
    return { root, index: (await getWikiIndex({ root, refresh: true }))! };
  };
  const ready = async (index: WikiIndex): Promise<StartIndex> => {
    for (let i = 0; i < 400; i++) {
      const ix = startIndexFor(index, LIBRARY_FOLDERS);
      if (ix && ix !== "failed") return ix;
      await Bun.sleep(5);
    }
    throw new Error("never built");
  };

  test("the first search says building, and the pages come from the block's folders only", async () => {
    const { index } = await library();
    expect(startSearch(index, LIBRARY_FOLDERS, "late fee")).toEqual({ state: "building" });
    expect((await ready(index)).pages).toBe(8);
    const answer = startSearch(index, LIBRARY_FOLDERS, "late fee");
    expect(answer.state === "ready" && answer.pages.map((p) => p.relPath)).toContain("concepts/Late fee.md");
    expect(JSON.stringify(answer)).not.toContain("notes/");
  });

  test("the small words are those of the wiki's language, also when it is changed", async () => {
    const { root } = await library();
    put(root, "concepts/Copies.md", "# Copies\n\nLever to kopier til skranken.\n\nThe man at the door helps.\n");
    put(root, "concepts/Paper.md", "# Paper\n\nAlle kopier er gratis.\n");
    let last: StartIndex | null = null;
    const inLanguage = async (language?: string) => {
      put(root, ".wiki-reader.json", JSON.stringify({ language }));
      const index = (await getWikiIndex({ root, refresh: true }))!;
      await until("built for the language", () => ![last, null].includes(startIndexFor(index, LIBRARY_FOLDERS) as StartIndex | null));
      last = await ready(index);
      return (q: string) => found(index, q);
    };
    const english = (en: (q: string) => string | string[]) => {
      for (const q of ["how to renew", "to renew or not", "renew by when", "if renew"]) expect([q, en(q)[0]]).toEqual([q, "concepts/Loan period.md"]);
      expect(en("on books")).toEqual(en("books"));
      expect(en("to kopier")).toHaveLength(2);
      expect(en("man")).toEqual(["concepts/Copies.md"]);
    };
    english(await inLanguage());
    const no = await inLanguage("no");
    expect(no("to kopier")).toEqual(["concepts/Copies.md"]);
    expect(no("man")).toEqual([]);
    english(await inLanguage("en"));
  });

  test("built again only when a page changed, and the old one answers meanwhile", async () => {
    const { root, index } = await library();
    const first = await ready(index);
    const same = (await getWikiIndex({ root, refresh: true }))!;
    expect(same).not.toBe(index);
    expect(startIndexFor(same, LIBRARY_FOLDERS)).toBe(first);
    await Bun.sleep(30);
    expect(startIndexFor(same, LIBRARY_FOLDERS)).toBe(first);

    put(root, "concepts/Lost book.md", "# Lost book\n\nA zeppelin took the book away.\n", 1_700_000_500);
    const changed = (await getWikiIndex({ root, refresh: true }))!;
    expect(startIndexFor(changed, LIBRARY_FOLDERS)).toBe(first);
    let next: ReturnType<typeof startIndexFor> = first;
    for (let i = 0; i < 400 && next === first; i++) {
      await Bun.sleep(5);
      next = startIndexFor(changed, LIBRARY_FOLDERS);
    }
    expect((next as StartIndex).search("zeppelin").map((p) => p.relPath)).toEqual(["concepts/Lost book.md"]);
  });

  const stop: (() => void)[] = [];
  afterEach(() => stop.splice(0).forEach((f) => f()));
  /** A clock the test moves. */
  const clock = () => {
    let now = 1_800_000_000_000;
    const spy = spyOn(Date, "now").mockImplementation(() => now);
    stop.push(() => spy.mockRestore());
    return (ms: number) => void (now += ms);
  };
  /** How many files were opened so far. */
  const reads = () => {
    const spy = spyOn(Bun, "file");
    stop.push(() => spy.mockRestore());
    return () => spy.mock.calls.length;
  };
  const found = (index: WikiIndex, q: string) => {
    const answer = startSearch(index, LIBRARY_FOLDERS, q);
    return answer.state === "ready" ? answer.pages.map((p) => p.relPath) : answer.state;
  };
  /** Asks until the answer is there; the build it may start is awaited. */
  const until = async (what: string, ok: () => boolean) => {
    for (let i = 0; i < 400; i++) {
      if (ok()) return;
      await Bun.sleep(5);
    }
    throw new Error(`never happened: ${what}`);
  };
  const LATE = "concepts/Late fee.md";
  const move = (root: string, from: string, to: string) => renameSync(join(root, from), join(root, to));

  test("a page away during the build does not stop the others, and is found 30 s later with no page changed", async () => {
    const { root, index } = await library();
    const pass = clock();
    move(root, LATE, "away");
    const opened = reads();
    await until("the others answer", () => found(index, "reservation").includes("concepts/Reservation.md"));
    expect(found(index, "late fee")).not.toContain(LATE);

    move(root, "away", LATE);
    const first = opened();
    expect(first).toBe(8);
    pass(29_999);
    for (let i = 0; i < 5; i++) {
      expect(found(index, "late fee")).not.toContain(LATE);
      await Bun.sleep(5);
    }
    expect(opened()).toBe(first);
    pass(1);
    await until("it is found", () => found(index, "late fee")[0] === LATE);

    // Whole now, so never again.
    const whole = opened();
    pass(60_000);
    found(index, "late fee");
    await Bun.sleep(30);
    expect(opened()).toBe(whole);
  });

  test("the whole index answers on while a page is away", async () => {
    const { root, index } = await library();
    const pass = clock();
    const old = await ready(index);
    put(root, "concepts/Lost book.md", "# Lost book\n\nA zeppelin took the book away.\n", 1_700_000_500);
    const changed = (await getWikiIndex({ root, refresh: true }))!;
    move(root, LATE, "away");
    const opened = reads();
    await until("the new build read every page", () => (found(changed, "fee"), opened() === 8));
    await Bun.sleep(30);
    expect(startIndexFor(changed, LIBRARY_FOLDERS)).toBe(old);
    move(root, "away", LATE);
    pass(30_000);
    await until("the new one answers", () => found(changed, "zeppelin")[0] === "concepts/Lost book.md");
    expect(found(changed, "late fee")[0]).toBe(LATE);
  });

  test("a build that got no page at all has failed: it is not a search that finds nothing", async () => {
    const { root, index } = await library();
    const pass = clock();
    for (const dir of LIBRARY_FOLDERS) move(root, dir, `away-${dir}`);
    await until("the build is over", () => found(index, "late fee") !== "building");
    expect(found(index, "late fee")).toBe("failed");
    for (const dir of LIBRARY_FOLDERS) move(root, `away-${dir}`, dir);
    pass(30_000);
    await until("it is found", () => found(index, "late fee")[0] === LATE);
  });

  test("a deleted page leaves the wiki's list, so the build is whole without it and does not run for ever", async () => {
    const { root, index } = await library();
    const pass = clock();
    rmSync(join(root, LATE));
    await until("the others answer", () => Array.isArray(found(index, "fee")));
    const listed = (await getWikiIndex({ root, refresh: true }))!;
    pass(30_000);
    const opened = reads();
    await until("built from the new list", () => (found(listed, "fee"), opened() === 7));
    for (let i = 0; i < 3; i++) {
      await Bun.sleep(20);
      pass(60_000);
      found(listed, "fee");
    }
    expect(opened()).toBe(7);
    expect((startIndexFor(listed, LIBRARY_FOLDERS) as StartIndex).pages).toBe(7);
  });

  test("a build that failed is tried again after 30 s, not before", async () => {
    const { root, index } = await library();
    const pass = clock();
    rmSync(join(root, LATE));
    mkdirSync(join(root, LATE));
    await until("it failed", () => found(index, "fee") === "failed");
    rmSync(join(root, LATE), { recursive: true });
    put(root, LATE, LIBRARY_PAGES[LATE]!, 1_700_000_000);
    pass(29_999);
    expect(found(index, "fee")).toBe("failed");
    pass(1);
    await until("it is found", () => found(index, "late fee")[0] === LATE);
  });

  test("a page that cannot be read fails the build, and nothing tries again at once", async () => {
    const { root, index } = await library();
    rmSync(join(root, "concepts/Late fee.md"));
    mkdirSync(join(root, "concepts/Late fee.md"));
    let state = startSearch(index, LIBRARY_FOLDERS, "fee").state;
    for (let i = 0; i < 400 && state === "building"; i++) {
      await Bun.sleep(5);
      state = startSearch(index, LIBRARY_FOLDERS, "fee").state;
    }
    expect(state).toBe("failed");
  });
});
