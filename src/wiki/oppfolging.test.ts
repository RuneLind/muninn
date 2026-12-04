/**
 * The reader's «Oppfølging» block (wiki-reader-lenses PR 3, D13–D16, D30–D32):
 * role-named lanes, the compact `<details>` markup, the count line and peek,
 * and the `<Question>` cards a waiting lane holds. Chat keeps the grid.
 */
import { describe, expect, test } from "bun:test";
import { formatWebHtml } from "../web/web-format.ts";
import { renderWikiHtml, questionRenderOptionsFor } from "./render.ts";
import { countedNextMovesLanes, laneFromAttrs, parseBlocks } from "../format/markdown-ast.ts";
import { parseRoleKeys, normalizeRoleKey, laneSumPhrase } from "../format/lane-roles.ts";
import { viewerGroupKeys } from "../format/question.ts";

const PAGE = [
  "<NextMoves>",
  "",
  '<Lane kind="you" role="utvikler">',
  "",
  "1. **Send melding 3 til fag.** Den retter en feil.",
  "2. **Opprett oppgave 2.**",
  "",
  "</Lane>",
  "",
  '<Lane kind="blocked" role="utvikler">',
  "",
  "- Person 1404 venter på oppgave 3.",
  "",
  "</Lane>",
  "",
  '<Lane kind="waiting" role="fag" since="07.10.2026">',
  "",
  "- **S1** — alternativ A eller B for brevet?",
  "- **S6** — hvilket brev gjelder det egentlig nå?",
  "",
  "</Lane>",
  "",
  '<Lane kind="waiting" who="Venter på jus">',
  "",
  "- Ingen svar ennå.",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
  '<Question id="S1" choices="A|B" to="fag">',
  "Alternativ A eller B?",
  "</Question>",
  "",
  '<Question id="S6" to="fag">',
  "Hvilket brev?",
  "</Question>",
  "",
  "<DecisionLog>",
  "",
  "- **S1** — åpent.",
  "- **S6** — åpent.",
  "",
  "</DecisionLog>",
].join("\n");

const reader = (md: string, language: "no" | "en" = "no") =>
  renderWikiHtml(md, () => undefined, {
    question: questionRenderOptionsFor(md, { language } as never, true, "Eier (X111111)"),
    language,
  });

describe("lane labels (D15, D16)", () => {
  const lane = (attrs: Record<string, string>, lang?: "no" | "en") => laneFromAttrs(attrs, [], lang).label;
  test("a role lane's label comes from kind, role and language", () => {
    expect(lane({ kind: "waiting", role: "fag" }, "no")).toBe("Venter på fag");
    expect(lane({ kind: "you", role: "utvikler" }, "no")).toBe("Utvikler");
    expect(lane({ kind: "blocked", role: "fag" }, "no")).toBe("Blokkert");
    expect(lane({ kind: "waiting", role: "Fag" }, "en")).toBe("Waiting on fag");
    // A surface that knows no wiki (Slack, Telegram, email, chat) reads English.
    expect(lane({ kind: "you", role: "utvikler" })).toBe("Utvikler");
    expect(lane({ kind: "waiting", role: "fag" })).toBe("Waiting on fag");
  });
  test("role beats who; no role keeps who; neither keeps the default", () => {
    expect(lane({ kind: "waiting", role: "fag", who: "Venter på Kari" }, "no")).toBe("Venter på fag");
    expect(lane({ kind: "waiting", who: "Venter på fag" }, "no")).toBe("Venter på fag");
    // Neither: the reader words the default in the wiki's language; elsewhere English.
    expect(lane({ kind: "you" }, "no")).toBe("Du");
    expect(lane({ kind: "you" }, "en")).toBe("You");
    expect(lane({ kind: "you" })).toBe("You");
    // A role= that is no key is ignored: the lane keeps its who.
    expect(laneFromAttrs({ kind: "you", role: "z990001", who: "Du" }, []).role).toBeNull();
    expect(lane({ kind: "you", role: "two words", who: "Du" })).toBe("Du");
  });
  test("roleKeys parse: keys lower-cased and deduplicated, a bad entry dropped with a warning", () => {
    expect(parseRoleKeys(["fag", "Utvikler", "fag"])).toEqual({ keys: ["fag", "utvikler"], warnings: [] });
    const bad = parseRoleKeys(["fag", "X111111", 7, "two words"]);
    expect(bad.keys).toEqual(["fag"]);
    expect(bad.warnings).toHaveLength(3);
    expect(parseRoleKeys("fag").keys).toEqual([]);
    expect(normalizeRoleKey(" Fag ")).toBe("fag");
  });
  test("the count line's phrases (D14)", () => {
    expect(laneSumPhrase({ kind: "waiting", role: "fag", label: "", counts: [{ n: 4, unit: "question" }] }, "no")).toBe("4 spørsmål til fag");
    expect(laneSumPhrase({ kind: "you", role: "utvikler", label: "", counts: [{ n: 5, unit: "task" }] }, "no")).toBe("5 oppgaver for utvikler");
    expect(laneSumPhrase({ kind: "blocked", role: null, label: "", counts: [{ n: 2, unit: "task" }] }, "no")).toBe("2 blokkert");
    expect(laneSumPhrase({ kind: "you", role: null, label: "Du", counts: [{ n: 1, unit: "task" }] }, "no")).toBe("Du: 1 oppgave");
  });
});

describe("the viewer's roles per auth mode (D30)", () => {
  const groups = new Map([
    ["fag", new Set(["X111111"])],
    ["utvikler", new Set(["X222222", "X111111"])],
  ]);
  test("a session: the groups holding its NAV ident", () => {
    expect(viewerGroupKeys("entra", { navIdent: "x222222" }, "Eier (X111111)", groups)).toEqual(["utvikler"]);
    // Authenticating with no session: nobody's roles, never the owner's.
    expect(viewerGroupKeys("entra", null, "Eier (X111111)", groups)).toEqual([]);
  });
  test("auth off: the groups holding the owner's ident, only when written Name (IDENT)", () => {
    expect(viewerGroupKeys("off", null, "Eier (X111111)", groups)).toEqual(["fag", "utvikler"]);
    expect(viewerGroupKeys("off", null, "Eier", groups)).toEqual([]);
    expect(viewerGroupKeys("off", null, null, groups)).toEqual([]);
  });
  test("local: a session with no ident has no role", () => {
    expect(viewerGroupKeys("local", { navIdent: null }, "Eier (X111111)", groups)).toEqual([]);
  });
});

/** Each waiting lane's peek chips (D38), in lane order. */
const chipsOf = (html: string) =>
  [...html.matchAll(/<span class="nm-peek nm-peek-q" data-reader-only>(.*?)<span class="nm-prog"/g)].map((m) =>
    [...m[1]!.matchAll(/<span class="nm-qid"(?: title="[^"]*")?>([^<]*)<\/span>/g)].map((c) => c[1]),
  );

describe("the compact «Oppfølging» block on the reader (D13, D14)", () => {
  const html = reader(PAGE);

  test("title, count line and one <details> per lane, blocked last", () => {
    expect(html).toContain('<section class="next-moves nm-compact" data-lang="no" data-nm-src="0">');
    expect(html).toContain('<div class="nm-title-row" data-reader-only><span class="nm-title" role="heading" aria-level="3">Oppfølging</span>');
    expect(html).toContain(
      '<span class="nm-sum">2 oppgaver for utvikler · 2 spørsmål til fag · Venter på jus: 1 oppgave · 1 blokkert</span>',
    );
    const kinds = [...html.matchAll(/<details class="nm-lane nm-(\w+)[^"]*" data-kind="\w+" data-count="(\d+)"/g)].map(
      (m) => `${m[1]}:${m[2]}`,
    );
    expect(kinds).toEqual(["you:2", "waiting:2", "waiting:1", "blocked:1"]);
  });

  test("data-role, data-who as the role label, count with its unit, and a peek", () => {
    expect(html).toContain('data-who="Utvikler" data-role="utvikler"');
    expect(html).toContain('data-since="2026-10-07" data-who="Venter på fag" data-role="fag"');
    // A who-only lane keeps its label and has no data-role (D16).
    expect(html).toMatch(/data-count="1" data-who="Venter på jus"><summary/);
    expect(html).toContain('<span class="nm-count" data-reader-only>2 spørsmål</span>');
    expect(html).toContain('<span class="nm-count" data-reader-only>2 oppgaver</span>');
    // D38: a waiting lane naming cards peeks with their ids and a progress slot.
    expect(html).toContain(
      '<span class="nm-peek nm-peek-q" data-reader-only><span class="nm-qids" title="S1, S6"><span class="nm-qid" title="S1: åpent.">S1</span> <span class="nm-qid" title="S6: åpent.">S6</span></span>' +
        '<span class="nm-prog"></span></span>',
    );
    expect(html).toContain('<span class="nm-peek" data-reader-only>Send melding 3 til fag.</span>');
  });

  test("a waiting lane holds the cards it names; cards right after the block leave no stub; one card per id", () => {
    for (const id of ["S1", "S6"]) {
      const cards = html.match(new RegExp(`<section class="question [^"]*" data-question-id="${id}"`, "g")) ?? [];
      expect(cards, id).toHaveLength(1);
      expect(html).toContain(`<div class="nm-qcard" id="nm-q-${id.toLowerCase()}"><section class="question q-open" data-question-id="${id}"`);
    }
    // D39: only moved cards and blank lines between the block and them.
    expect(html).not.toContain("q-moved");
    // The cards sit inside the fag lane's body.
    const fagLane = html.slice(html.indexOf('data-role="fag"'), html.indexOf("</details>", html.indexOf('data-role="fag"')));
    expect(fagLane).toContain('class="nm-qcards"');
    expect(fagLane.match(/data-wiki-answerable="true"/g)).toHaveLength(2);
  });

  test("no question option (a gardener preview): the cards stay where they are written", () => {
    const plain = renderWikiHtml(PAGE, () => undefined);
    expect(plain).toContain("nm-compact");
    expect(plain).not.toContain("nm-qcard");
    expect(plain).not.toContain("q-moved");
  });

  test("a duplicated id stays in place, and only the first naming lane takes a card", () => {
    const dup = reader(`${PAGE}\n\n<Question id="S6">\nAgain\n</Question>`);
    expect(dup).not.toContain('id="nm-q-s6"');
    expect(dup).toContain('id="nm-q-s1"');
    const twice = reader(PAGE.replace("- Ingen svar ennå.", "- **S1** igjen."));
    expect(twice.match(/data-question-id="S1"/g)).toHaveLength(1);
  });

  test("English wiki: Follow-up and the English units", () => {
    const en = reader(PAGE, "en");
    expect(en).toContain(">Follow-up</span>");
    expect(en).toContain("2 tasks for utvikler · 2 questions for fag");
    expect(en).toContain(">Waiting on fag</span>");
  });
});

describe("chat keeps today's grid", () => {
  test("formatWebHtml without the reader option renders the grid, no compact block, cards in place", () => {
    const chat = formatWebHtml(PAGE);
    expect(chat).toContain('<section class="next-moves">');
    expect(chat).toContain('class="nm-grid');
    expect(chat).not.toContain("nm-compact");
    expect(chat).not.toContain("q-moved");
    // The role label reaches the grid too, in English.
    expect(chat).toContain('<span class="nm-who">Waiting on fag</span>');
  });
  test("parseBlocks keeps role= on a Lane", () => {
    const b = parseBlocks('<NextMoves>\n\n<Lane kind="you" role="fag">\n\n- x\n\n</Lane>\n\n</NextMoves>')[0]!;
    expect(b.type === "component" && b.children.find((c) => c.type === "component")?.type).toBe("component");
    const lane = b.type === "component" ? b.children.find((c) => c.type === "component") : undefined;
    expect(lane && lane.type === "component" ? lane.attrs.role : undefined).toBe("fag");
  });
});

// ── Fix round 1 (#669 review) ───────────────────────────────────────────────

const nm = (lanes: string[][]) => ["<NextMoves>", "", ...lanes.flatMap((l) => [...l, ""]), "</NextMoves>"];
const lane = (attrs: string, items: string[], inner: string[] = []) => [`<Lane ${attrs}>`, "", ...items, "", ...inner, ...(inner.length ? [""] : []), "</Lane>"];
const question = (id: string) => [`<Question id="${id}" to="fag">`, "", `Spørsmål ${id}?`, "", "</Question>"];

describe("fix round 1: which lane holds a card", () => {
  for (const [name, open, close] of [
    ["Historic", '<Historic since="v1">', "</Historic>"],
    ["resolved Callout", '<Callout tone="info" title="Ferdig" resolved="2026-10-01">', "</Callout>"],
  ] as const) {
    test(`a lane inside a ${name} takes no card; the live lane does`, () => {
      const md = [
        open,
        "",
        ...nm([lane('kind="waiting" role="fag"', ["- **S1** gammelt"])]),
        "",
        close,
        "",
        ...nm([lane('kind="waiting" role="fag"', ["- **S1** nå"])]),
        "",
        ...question("S1"),
      ].join("\n");
      const html = reader(md);
      expect(html.match(/class="nm-qcard"/g)).toHaveLength(1);
      // The card sits in the second (live) block, after the settled one.
      const live = html.lastIndexOf('<section class="next-moves nm-compact"');
      expect(live).toBeGreaterThan(html.indexOf('<section class="next-moves nm-compact"'));
      expect(html.indexOf('class="nm-qcard"')).toBeGreaterThan(live);
    });
  }

  test("a card written inside the lane that names it stays there, even when a later lane names it too", () => {
    const md = nm([
      lane('kind="waiting" role="fag"', ["- **S1** her"], question("S1")),
      lane('kind="waiting" who="Venter på jus"', ["- **S1** også"]),
    ]).join("\n");
    const html = reader(md);
    expect(html).not.toContain("nm-qcard");
    expect(html).not.toContain("q-moved");
    expect(html.match(/data-question-id="S1"/g)).toHaveLength(1);
    const fag = html.slice(html.indexOf('data-role="fag"'), html.indexOf("</details>", html.indexOf('data-role="fag"')));
    expect(fag).toContain('data-question-id="S1"');
  });

  test("two ids whose anchors fold together get their own anchors, and each link points at its own card", () => {
    const md = [
      ...nm([lane('kind="waiting" role="fag"', ["- **Q.1** første", "- **Q-1** andre"])]),
      "",
      "Første tekst.",
      "",
      ...question("Q.1"),
      "",
      "Andre tekst.",
      "",
      ...question("Q-1"),
    ].join("\n");
    const html = reader(md);
    const ids = [...html.matchAll(/<div class="nm-qcard" id="([^"]+)"><section class="question [^"]*" data-question-id="([^"]+)"/g)].map((m) => `${m[2]}→${m[1]}`);
    expect(ids).toEqual(["Q.1→nm-q-q-1", "Q-1→nm-q-q-1-2"]);
    const links = [...html.matchAll(/<a class="q-moved-link" href="#([^"]+)">Spørsmål (\S+) står/g)].map((m) => `${m[2]}→${m[1]}`);
    expect(links).toEqual(["Q.1→nm-q-q-1", "Q-1→nm-q-q-1-2"]);
  });
});

describe("fix round 1: the peek", () => {
  const PAGE_META = { name: "Brevside", relPath: "concepts/Brevside.md" } as never;
  const linked = (md: string) =>
    renderWikiHtml(md, (t) => (t === "Brevside" ? PAGE_META : undefined), {
      question: questionRenderOptionsFor(md, { language: "no" } as never, true, "Eier (X111111)"),
      language: "no",
    });
  const peeks = (html: string) => [...html.matchAll(/<span class="nm-peek" data-reader-only>([^<]*)<\/span>/g)].map((m) => m[1]);

  test("a wikilink in a peek is its link text, never a link or a NUL", () => {
    const long = "x".repeat(150);
    const md = [
      ...nm([
        lane('kind="waiting" role="fag"', ["- **S1** — se [[Brevside]] for brevet?"]),
        lane('kind="you" role="utvikler"', ["- Les [[Brevside]] først."]),
        lane('kind="you" who="Du"', [`- ${long} [[Brevside]] og mer`]),
      ]),
      "",
      ...question("S1"),
    ].join("\n");
    const html = linked(md);
    expect(html).not.toContain("\x00");
    expect(html).not.toMatch(/<span class="nm-peek"[^>]*>[^<]*<a /);
    expect(chipsOf(html)).toEqual([["S1"]]);
    const p = peeks(html);
    expect(p[0]).toBe("Les Brevside først.");
    // Cut at the cap after the link text, not inside a sentinel.
    expect(p[1]).toBe(`${long} Brevside…`);
  });

  test("an id is named on its own boundary, and each id gets one chip", () => {
    const md = [
      ...nm([
        lane('kind="waiting" role="fag"', ["- **S10** — tiende? **S1** — første?", "- Sjekk PS2 og **S2** — hva gjelder?", "- **S3** og **S4** — begge?"]),
      ]),
      "",
      ...["S1", "S2", "S3", "S4", "S10"].flatMap((id) => [...question(id), ""]),
    ].join("\n");
    expect(chipsOf(reader(md))).toEqual([["S10", "S1", "S2", "S3", "S4"]]);
  });
});

describe("fix round 1: counts name their unit", () => {
  const md = [
    ...nm([lane('kind="waiting" role="fag"', ["- **S1** og **S2** — begge?", "- Purre fag på brevet."])]),
    "",
    ...question("S1"),
    "",
    ...question("S2"),
  ].join("\n");
  test("a mixed waiting lane counts questions and tasks apart", () => {
    const html = reader(md);
    expect(html).toContain('<span class="nm-count" data-reader-only>2 spørsmål og 1 oppgave</span>');
    expect(html).toContain('<span class="nm-sum">2 spørsmål og 1 oppgave til fag</span>');
    const en = reader(md, "en");
    expect(en).toContain('<span class="nm-count" data-reader-only>2 questions and 1 task</span>');
    expect(en).toContain('<span class="nm-sum">2 questions and 1 task for fag</span>');
  });
});

describe("fix round 1: a lane with no role and no who on a Norwegian wiki", () => {
  const md = nm([
    lane('kind="you"', ["- Gjør det."]),
    lane('kind="waiting" since="07.10.2026"', ["- Svar fra noen."]),
    lane('kind="blocked" since="2026-10-01"', ["- Står fast."]),
  ]).join("\n");
  test("the reader words the default label in the wiki's language, reader-only", () => {
    const html = reader(md);
    expect(html).toContain('<span class="nm-who" data-reader-only>Du</span>');
    expect(html).toContain('<span class="nm-who" data-reader-only>Venter</span>');
    expect(html).toContain('<span class="nm-sum">Du: 1 oppgave · Venter: 1 oppgave · 1 blokkert</span>');
    // The reader rewrites every dated lane's age, so neither form is source text.
    expect(html).toContain('<span class="nm-since" data-since="2026-10-07" data-reader-only>2026-10-07</span>');
    expect(html).toContain('<span class="nm-since" data-since="2026-10-01" data-reader-only>2026-10-01</span>');
    expect(reader(md, "en")).toContain('<span class="nm-who" data-reader-only>You</span>');
  });
  test("chat keeps the English default", () => {
    expect(formatWebHtml(md)).toContain('<span class="nm-who">You</span>');
  });
  test("a Lane outside NextMoves reads the wiki's language", () => {
    const html = reader(['<Lane kind="waiting" role="fag">', "", "- x", "", "</Lane>"].join("\n"));
    expect(html).toContain("<strong><span data-reader-only>Venter på fag</span></strong>");
  });
});

// ── Fix round 2 (#669 verify) ───────────────────────────────────────────────

const peeksOf = (html: string) => [...html.matchAll(/<span class="nm-peek" data-reader-only>([^<]*)<\/span>/g)].map((m) => m[1]);
const countsOf = (html: string) => [...html.matchAll(/<span class="nm-count" data-reader-only>([^<]*)<\/span>/g)].map((m) => m[1]);

describe("fix round 2: an id inside a wikilink names no question", () => {
  for (const [name, item, peek] of [
    ["target", "- se [[S1 notat]] først", "se S1 notat først"],
    ["label", "- se [[Brevside|om S1]] først", "se om S1 først"],
  ] as const) {
    test(`in a link's ${name}: the peek, the count and the cards agree`, () => {
      const html = reader([...nm([lane('kind="waiting" role="fag"', [item])]), "", ...question("S1")].join("\n"));
      expect(countsOf(html)).toEqual(["1 oppgave"]);
      expect(peeksOf(html)).toEqual([peek]);
      expect(html).not.toContain('class="nm-qcard"');
    });
  }
  test("an id named beside a link to it is named once", () => {
    const html = reader([...nm([lane('kind="waiting" role="fag"', ["- **S1** — se [[S1 notat]] først"])]), "", ...question("S1")].join("\n"));
    expect(countsOf(html)).toEqual(["1 spørsmål"]);
    expect(chipsOf(html)).toEqual([["S1"]]);
    expect(html).toContain('<div class="nm-qcard" id="nm-q-s1">');
  });
  test("an id after a link that holds it is one chip", () => {
    const html = reader([...nm([lane('kind="waiting" role="fag"', ["- se [[S1 notat]] om **S1** først"])]), "", ...question("S1")].join("\n"));
    expect(chipsOf(html)).toEqual([["S1"]]);
  });
});

describe("fix round 2: an id is not the head of a longer one", () => {
  const page = (ids: string[], item: string) =>
    [...nm([lane('kind="waiting" role="fag"', [item])]), "", ...ids.flatMap((id) => [...question(id), ""])].join("\n");
  test("S1 is not named by S1.1", () => {
    const html = reader(page(["S1", "S1.1"], "- **S1.1** hva nå?"));
    expect(countsOf(html)).toEqual(["1 spørsmål"]);
    expect(chipsOf(html)).toEqual([["S1.1"]]);
    expect(html.match(/class="nm-qcard"/g)).toHaveLength(1);
  });
  test("S1 is not named by S1-2, nor 1 by Q-1", () => {
    for (const [ids, item, chip] of [
      [["S1", "S1-2"], "- **S1-2** hva nå?", "S1-2"],
      [["Q-1", "1"], "- **Q-1** hva nå?", "Q-1"],
    ] as const) {
      const html = reader(page([...ids], item));
      expect(countsOf(html), item).toEqual(["1 spørsmål"]);
      expect(chipsOf(html), item).toEqual([[chip]]);
      expect(html.match(/class="nm-qcard"/g), item).toHaveLength(1);
    }
  });
  test("a sentence-final id still counts", () => {
    const html = reader(page(["S1"], "- spør S1."));
    expect(countsOf(html)).toEqual(["1 spørsmål"]);
    expect(html).toContain('<div class="nm-qcard" id="nm-q-s1">');
  });
});

describe("fix round 2: a Lane outside NextMoves on the reader", () => {
  test("a derived label and a normalised since are reader-only; who= text is not", () => {
    const html = reader(['<Lane kind="waiting" role="fag" since="07.10.2026">', "", "- x", "", "</Lane>"].join("\n"));
    expect(html).toContain('<p class="lane-plain-head"><strong><span data-reader-only>Venter på fag</span><span data-reader-only> — since 2026-10-07</span></strong></p>');
    expect(reader(['<Lane kind="you">', "", "- x", "", "</Lane>"].join("\n"))).toContain("<strong><span data-reader-only>Du</span></strong>");
    expect(reader(['<Lane kind="you" who="Kari" since="2026-10-01">', "", "- x", "", "</Lane>"].join("\n"))).toContain(
      "<strong>Kari — since 2026-10-01</strong>",
    );
  });
  test("chat keeps the plain label line", () => {
    expect(formatWebHtml(['<Lane kind="waiting" who="Kari" since="07.10.2026">', "", "- x", "", "</Lane>"].join("\n"))).toContain(
      "<p><strong>Kari — since 2026-10-07</strong></p>",
    );
  });
});

describe("fix round 2: a NUL in a lane item", () => {
  test("never reaches the peek", () => {
    const html = reader(nm([lane('kind="you" role="utvikler"', ["- Les a\x00b først."])]).join("\n"));
    expect(peeksOf(html)).toEqual(["Les ab først."]);
  });
});

describe("fix round 2: an id inside a link's URL", () => {
  test("still gets a chip, so the peek names what the count counts", () => {
    const html = reader([...nm([lane('kind="waiting" role="fag"', ["- se [notat](https://example.com/S1) først"])]), "", ...question("S1")].join("\n"));
    expect(countsOf(html)).toEqual(["1 spørsmål"]);
    expect(chipsOf(html)).toEqual([["S1"]]);
  });
});

// ── D39: what a moved card leaves at its authored place ────────────────────

describe("D39: moved-card stubs", () => {
  const fag = (ids: string[]) => nm([lane('kind="waiting" role="fag"', ids.map((id) => `- **${id}** — hva nå?`))]);
  const stubs = (html: string) => [...html.matchAll(/<p class="q-moved" data-reader-only><a class="q-moved-link" href="#([^"]+)">([^<]*)<\/a><\/p>/g)].map((m) => `${m[1]}|${m[2]}`);
  const cards = (ids: string[]) => ids.flatMap((id) => [...question(id), ""]);

  test("four cards right after the block leave no stub, and the page keeps one card per id", () => {
    const html = reader([...fag(["S1", "S2", "S3", "S4"]), "", ...cards(["S1", "S2", "S3", "S4"])].join("\n"));
    expect(stubs(html)).toEqual([]);
    for (const id of ["S1", "S2", "S3", "S4"]) expect(html.match(new RegExp(`data-question-id="${id}"`, "g"))).toHaveLength(1);
  });

  test("a run further down leaves one line naming them all, linking to the first card", () => {
    const html = reader([...fag(["S2", "S6", "S7"]), "", "Bakgrunn.", "", ...cards(["S2", "S6", "S7"])].join("\n"));
    expect(stubs(html)).toEqual(["nm-q-s2|Spørsmål S2, S6 og S7 står under Oppfølging ↑"]);
  });

  test("a single moved card leaves a single-id line", () => {
    const html = reader([...fag(["S2"]), "", "Bakgrunn.", "", ...cards(["S2"])].join("\n"));
    expect(stubs(html)).toEqual(["nm-q-s2|Spørsmål S2 står under Oppfølging ↑"]);
  });

  test("a run interrupted by prose leaves two lines", () => {
    const md = [...fag(["S1", "S2", "S3"]), "", "Bakgrunn.", "", ...cards(["S1", "S2"]), "Mer tekst.", "", ...cards(["S3"])].join("\n");
    expect(stubs(reader(md))).toEqual([
      "nm-q-s1|Spørsmål S1 og S2 står under Oppfølging ↑",
      "nm-q-s3|Spørsmål S3 står under Oppfølging ↑",
    ]);
  });

  test("cards right after the block are silent; one past prose still leaves its line", () => {
    const md = [...fag(["S1", "S2", "S3"]), "", ...cards(["S1", "S2"]), "Tekst.", "", ...cards(["S3"])].join("\n");
    expect(stubs(reader(md))).toEqual(["nm-q-s3|Spørsmål S3 står under Oppfølging ↑"]);
  });

  test("a card written above the block points down", () => {
    const md = [...cards(["S1"]), ...fag(["S1"])].join("\n");
    expect(stubs(reader(md))).toEqual(["nm-q-s1|Spørsmål S1 står under Oppfølging ↓"]);
  });

  test("English wiki: Question … is / Questions … are under Follow-up", () => {
    const one = reader([...fag(["S2"]), "", "Text.", "", ...cards(["S2"])].join("\n"), "en");
    expect(stubs(one)).toEqual(["nm-q-s2|Question S2 is under Follow-up ↑"]);
    const many = reader([...fag(["S2", "S6", "S7"]), "", "Text.", "", ...cards(["S2", "S6", "S7"])].join("\n"), "en");
    expect(stubs(many)).toEqual(["nm-q-s2|Questions S2, S6 and S7 are under Follow-up ↑"]);
  });
});

// ── D36–D38: the compact head ──────────────────────────────────────────────

describe("D36–D38: the compact lane head", () => {
  const html = reader(PAGE);
  test("each lane carries its icon, reader-only and hidden from assistive tech", () => {
    const icons = [...html.matchAll(/<span class="nm-ico" aria-hidden="true" data-reader-only>([^<]*)<\/span>/g)].map((m) => m[1]);
    expect(icons).toEqual(["✋", "⏳", "⏳", "⛔"]);
  });
  test("each head ends with its action and the hide text", () => {
    const actions = [...html.matchAll(/<span class="nm-cta-open">([^<]*)<\/span><span class="nm-cta-close">([^<]*)<\/span>/g)].map((m) => `${m[1]}/${m[2]}`);
    // The jus lane names no card: «Se alle ▸», not the questions action.
    expect(actions).toEqual(["Se alle ▸/Skjul ▴", "Se spørsmålene ▸/Skjul ▴", "Se alle ▸/Skjul ▴", "Se ▸/Skjul ▴"]);
    const en = reader(PAGE, "en");
    expect(en).toContain('<span class="nm-cta-open">See questions ▸</span><span class="nm-cta-close">Hide ▴</span>');
  });
  test("a waiting lane naming no card keeps its lead-sentence peek", () => {
    expect(html).toContain('<span class="nm-peek" data-reader-only>Ingen svar ennå.</span>');
  });
});

// ── Fix round 1 (#671 review) ───────────────────────────────────────────────

describe("fix round 1 (#671): moved-card stubs", () => {
  const stubs = (html: string) =>
    [...html.matchAll(/<p class="q-moved" data-reader-only><a class="q-moved-link" href="#([^"]+)">([^<]*)<\/a><\/p>/g)].map((m) => `${m[1]}|${m[2]}`);
  const fag = (ids: string[]) => nm([lane('kind="waiting" role="fag"', ids.map((id) => `- **${id}** — hva nå?`))]);

  test("a run of cards taken by two blocks splits into one line per block, each with its own arrow", () => {
    const md = [...fag(["S1"]), "", "Bakgrunn.", "", ...question("S1"), "", ...question("S2"), "", ...fag(["S2"])].join("\n");
    expect(stubs(reader(md))).toEqual([
      "nm-q-s1|Spørsmål S1 står under Oppfølging ↑",
      "nm-q-s2|Spørsmål S2 står under Oppfølging ↓",
    ]);
  });

  test("a card written inside the block that takes it points down: in the intro", () => {
    const md = [
      "<NextMoves>",
      "",
      ...question("S1"),
      "",
      ...lane('kind="waiting" role="fag"', ["- **S1** — hva nå?"]),
      "",
      "</NextMoves>",
    ].join("\n");
    expect(stubs(reader(md))).toEqual(["nm-q-s1|Spørsmål S1 står under Oppfølging ↓"]);
  });

  test("a card written inside the block that takes it points down: in a lane above the taking lane", () => {
    const md = nm([
      lane('kind="you" role="utvikler"', ["- Gjør noe."], question("S1")),
      lane('kind="waiting" role="fag"', ["- **S1** — hva nå?"]),
    ]).join("\n");
    expect(stubs(reader(md))).toEqual(["nm-q-s1|Spørsmål S1 står under Oppfølging ↓"]);
  });

  test("a card taken by block 1 written right after block 2 leaves a stub pointing up", () => {
    const md = [...fag(["S1"]), "", "Bakgrunn.", "", ...nm([lane('kind="you" role="utvikler"', ["- Gjør noe."])]), "", ...question("S1")].join("\n");
    expect(stubs(reader(md))).toEqual(["nm-q-s1|Spørsmål S1 står under Oppfølging ↑"]);
  });

  test("an HTML comment between the block and its cards is read as a blank line", () => {
    const md = [...fag(["S1", "S2"]), "", "<!-- kort notat -->", "", ...question("S1"), "", "<!--", "flere linjer", "-->", "", ...question("S2")].join("\n");
    expect(stubs(reader(md))).toEqual([]);
  });

  test("an HTML comment inside a run does not split it", () => {
    const md = [...fag(["S1", "S2"]), "", "Bakgrunn.", "", ...question("S1"), "", "<!-- notat -->", "", ...question("S2")].join("\n");
    expect(stubs(reader(md))).toEqual(["nm-q-s1|Spørsmål S1 og S2 står under Oppfølging ↑"]);
  });
});

describe("fix round 1 (#671): the compact head", () => {
  const actionsOf = (html: string) => [...html.matchAll(/<span class="nm-cta-open">([^<]*)<\/span>/g)].map((m) => m[1]);

  test("a waiting lane whose items name no card says «Se alle ▸»", () => {
    const md = [...nm([lane('kind="waiting" role="fag"', ["- Purre fag på brevet."])]), "", ...question("S9")].join("\n");
    expect(actionsOf(reader(md))).toEqual(["Se alle ▸"]);
    expect(actionsOf(reader(md, "en"))).toEqual(["See all ▸"]);
  });

  test("a since the client rewrites is reader-only, whatever form the source wrote it in", () => {
    const md = nm([lane('kind="you" role="utvikler" since="2026-10-07"', ["- Gjør noe."])]).join("\n");
    expect(reader(md)).toContain('<span class="nm-since" data-since="2026-10-07" data-reader-only>2026-10-07</span>');
  });

  test("the chip row carries every id in its title", () => {
    const ids = ["S2", "S6", "S7", "S8"];
    const md = [...nm([lane('kind="waiting" role="fag"', ids.map((id) => `- **${id}** — hva nå?`))]), "", ...ids.flatMap((id) => [...question(id), ""])].join("\n");
    expect(reader(md)).toContain('<span class="nm-qids" title="S2, S6, S7, S8">');
  });

  test("chips name only ids with one open card: a duplicated or closed id is left out", () => {
    const md = [
      ...nm([lane('kind="waiting" role="fag"', ["- **S1** — åpent?", "- **S2** — dobbelt?", "- **S3** — lukket?"])]),
      "",
      ...question("S1"),
      "",
      ...question("S2"),
      "",
      ...question("S2"),
      "",
      ...question("S3"),
      "",
      "<DecisionLog>",
      "",
      "- **D1** — vi gjør A.",
      "- **S1** — åpent.",
      "- **S3** — Lukket 2026-10-01 (D1).",
      "",
      "</DecisionLog>",
    ].join("\n");
    expect(chipsOf(reader(md))).toEqual([["S1"]]);
  });
});

// ── Fix round 2 (#671 review) ───────────────────────────────────────────────

describe("fix round 2 (#671): a stub inside the taking block points by render order", () => {
  const stubs = (html: string) =>
    [...html.matchAll(/<p class="q-moved" data-reader-only><a class="q-moved-link" href="#([^"]+)">([^<]*)<\/a><\/p>/g)].map((m) => `${m[1]}|${m[2]}`);

  test("a card in a lane rendered below the taking lane points up", () => {
    const md = nm([
      lane('kind="waiting" role="fag"', ["- **S1** — hva nå?"]),
      lane('kind="you" role="utvikler"', ["- Gjør noe."], question("S1")),
    ]).join("\n");
    expect(stubs(reader(md))).toEqual(["nm-q-s1|Spørsmål S1 står under Oppfølging ↑"]);
  });

  test("a card in a blocked lane authored above the taking lane points up: blocked renders last", () => {
    const md = nm([
      lane('kind="blocked" role="utvikler"', ["- Venter på noe."], question("S1")),
      lane('kind="waiting" role="fag"', ["- **S1** — hva nå?"]),
    ]).join("\n");
    expect(stubs(reader(md))).toEqual(["nm-q-s1|Spørsmål S1 står under Oppfølging ↑"]);
  });
});

describe("fix round 2 (#671): chips, M and the question count read one set", () => {
  const actionsOf = (html: string) => [...html.matchAll(/<span class="nm-cta-open">([^<]*)<\/span>/g)].map((m) => m[1]);
  const sumOf = (html: string) => /<span class="nm-sum">([^<]*)<\/span>/.exec(html)?.[1];
  const log = (items: string[]) => ["<DecisionLog>", "", "- **D1** — vi gjør A.", ...items, "", "</DecisionLog>"];

  test("a plainly closed card is not a chip", () => {
    const md = [
      ...nm([lane('kind="waiting" role="fag"', ["- **S1** — åpent?", "- **S3** — lukket?"])]),
      "",
      ...question("S1"),
      "",
      ...question("S3"),
      "",
      ...log(["- **S1** — åpent.", "- **S3** — Lukket 2026-10-01 (D9)."]),
    ].join("\n");
    expect(chipsOf(reader(md))).toEqual([["S1"]]);
  });

  test("open, duplicated, decided and open ids: two questions, and the steps naming no open card are tasks", () => {
    const md = [
      ...nm([lane('kind="waiting" role="fag"', ["- **S1** — åpent?", "- **S2** — dobbelt?", "- **S3** — avgjort?", "- **S4** — åpent?"])]),
      "",
      ...["S1", "S2", "S2", "S3", "S4"].flatMap((id) => [...question(id), ""]),
      ...log(["- **S1** — åpent.", "- **S3** — Lukket 2026-10-01 (D1).", "- **S4** — åpent."]),
    ].join("\n");
    const html = reader(md);
    expect(chipsOf(html)).toEqual([["S1", "S4"]]);
    // The decided S3 is in the «Avklart» lane (settled questions plan, D1).
    expect(countsOf(html)).toEqual(["2 spørsmål og 2 oppgaver", "1 spørsmål"]);
    expect(sumOf(html)).toBe("2 spørsmål og 2 oppgaver til fag · Avklart: 1");
  });

  test("a lane naming only a decided id counts one task, shows no chips and says «Se alle ▸»", () => {
    const md = [
      ...nm([lane('kind="waiting" role="fag"', ["- **S3** — avgjort?"])]),
      "",
      ...question("S3"),
      "",
      ...log(["- **S3** — Lukket 2026-10-01 (D1)."]),
    ].join("\n");
    const html = reader(md);
    expect(chipsOf(html)).toEqual([]);
    expect(countsOf(html)).toEqual(["1 oppgave", "1 spørsmål"]);
    expect(sumOf(html)).toBe("1 oppgave til fag · Avklart: 1");
    expect(actionsOf(html)).toEqual(["Se alle ▸", "Se ▸"]);
  });
});

// ── Settled questions lane (plan muninn-wiki-settled-questions-lane, PR 1) ──

describe("the «Avklart» lane: decided and closed cards (D1, D3–D7, D9, D10)", () => {
  const log = (items: string[]) => [
    "<DecisionLog>",
    "",
    "- **D7** — Brevet sendes som alternativ A. Begrunnelsen står i notatet.",
    "- **D8** — Vi venter med vedtaket.",
    ...items,
    "",
    "</DecisionLog>",
  ];
  const decided = (id: string, d: string) => `- **${id}** — Lukket 2026-10-01 (${d}).`;
  const closed = (id: string) => `- **${id}** — Lukket 2026-10-01 (D99).`;
  const card = (id: string, body: string) => [`<Question id="${id}" to="fag">`, "", body, "", "</Question>", ""];
  const settledLane = (html: string) => {
    const at = html.indexOf('<details class="nm-lane nm-settled"');
    return at === -1 ? "" : html.slice(at, html.indexOf("</div></details>", html.lastIndexOf("</section></div></details>")) + 16);
  };
  const laneKinds = (html: string) => [...html.matchAll(/<details class="nm-lane nm-\w+[^"]*" data-kind="(\w+)"/g)].map((m) => m[1]);
  const rows = (html: string) =>
    [...html.matchAll(/<details class="q-compact" id="([^"]+)"><summary class="q-row" data-reader-only>(.*?)<\/summary>/g)].map((m) => ({
      anchor: m[1],
      summary: m[2]!,
    }));
  const text = (html: string) => html.replace(/<[^>]+>/g, "");
  const stubs = (html: string) =>
    [...html.matchAll(/<p class="q-moved" data-reader-only><a class="q-moved-link" href="#([^"]+)">([^<]*)<\/a><\/p>/g)].map((m) => `${m[1]}|${m[2]}`);
  const sumOf = (html: string) => /<span class="nm-sum">([^<]*)<\/span>/.exec(html)?.[1];

  const PAGE_S = [
    ...nm([
      lane('kind="you" role="utvikler"', ["- Send brevet."]),
      lane('kind="blocked" role="utvikler"', ["- Venter på oppgave 3."]),
      lane('kind="waiting" role="fag"', ["- **S4** — frist fredag"]),
    ]),
    "",
    ...card("S1", "**Skal brevet sendes som A eller B?** Fag har svart."),
    ...card("S2", "Gjelder dette også gamle saker? Mer forklaring."),
    ...card("S4", "Åpent spørsmål?"),
    "**Hva.** Prosa.",
    "",
    ...log([decided("S1", "D7"), closed("S2"), "- **S4** — åpent."]),
  ].join("\n");

  test("decided and closed cards move into a closed lane after the waiting lanes and before the blocked one", () => {
    const html = reader(PAGE_S);
    expect(laneKinds(html)).toEqual(["you", "waiting", "settled", "blocked"]);
    // Closed by default, no attributes the pills, roles or progress read (D3).
    expect(html).toContain('<details class="nm-lane nm-settled" data-kind="settled"><summary class="nm-head">');
    const lane = settledLane(html);
    expect(lane).not.toMatch(/data-(count|role|since|who)=/);
    expect(lane).not.toContain("nm-prog");
    expect(lane).toContain('<span class="nm-ico" aria-hidden="true" data-reader-only>✓</span>');
    expect(lane).toContain('<span class="nm-who" data-reader-only>Avklart</span>');
    expect(lane).toContain('<span class="nm-count" data-reader-only>2 spørsmål</span>');
    expect(lane).toContain('<span class="nm-qids" title="S1→D7, S2"><span class="nm-qid">S1→D7</span> <span class="nm-qid">S2</span></span>');
    expect(lane).toContain('<span class="nm-cta-open">Se ▸</span><span class="nm-cta-close">Skjul ▴</span>');
    // One card per id, inside the lane.
    for (const id of ["S1", "S2"]) {
      expect(html.match(new RegExp(`data-question-id="${id}"`, "g")), id).toHaveLength(1);
      expect(lane).toContain(`data-question-id="${id}"`);
    }
    // Nothing between the block and the prose: adjacent cards leave no line.
    expect(stubs(html)).toEqual([]);
  });

  test("each row: id chip, state pill, question lead, the decision's first sentence; the card is its body", () => {
    const [s1, s2] = rows(reader(PAGE_S));
    expect(s1!.anchor).toBe("nm-q-s1");
    expect(text(s1!.summary)).toBe("S1Avgjort → D7Skal brevet sendes som A eller B?Se ▸Skjul ▴D7 Brevet sendes som alternativ A.");
    expect(s1!.summary).toContain('<span class="q-row-state q-row-decided">Avgjort → D7</span>');
    // A closed card: bare id, «Lukket», the lead sentence, no outcome line.
    expect(s2!.anchor).toBe("nm-q-s2");
    expect(text(s2!.summary)).toBe("S2LukketGjelder dette også gamle saker?Se ▸Skjul ▴");
    expect(s2!.summary).not.toContain("q-row-out");
    const html = reader(PAGE_S);
    expect(html).toContain('</summary><div class="q-row-body"><section class="question q-decided" data-question-id="S1"');
  });

  test("the lead is the body's first bold run, wherever it sits", () => {
    const md = [...nm([lane('kind="you"', ["- x"])]), "", ...card("S1", "Bakgrunn først. **Skal vi sende A?** Mer."), ...log([decided("S1", "D7")])].join("\n");
    expect(text(rows(reader(md))[0]!.summary)).toContain("Avgjort → D7Skal vi sende A?Se ▸");
  });

  // Fix round 1 (review of 4ba2a69e).
  const oneCard = (body: string, d7 = "- **D7** — Brevet sendes som alternativ A. Begrunnelsen står i notatet.") =>
    rows(
      reader(
        [...nm([lane('kind="you"', ["- x"])]), "", ...card("S1", body), "<DecisionLog>", "", d7, decided("S1", "D7"), "", "</DecisionLog>"].join("\n"),
      ),
    )[0]!.summary;

  test("fix round 1: a <Fact> mark in the D item is not in the outcome line", () => {
    const s = oneCard("Spm?", '- **D7** — Brevet sendes som <Fact n="1" v="ok">alternativ A</Fact>. Mer her.');
    expect(text(s)).toContain("D7 Brevet sendes som alternativ A.");
    expect(s).not.toContain("Fact");
  });

  test("fix round 1: <Fact> and <Pill> in the bold lead keep their text, not their tags", () => {
    const s = oneCard('**Skal vi sende <Pill tone="warn">A</Pill> eller <Fact n="2" v="wrong">B</Fact>?** Mer.');
    expect(text(s)).toContain("Avgjort → D7Skal vi sende A eller B?Se ▸");
    expect(s).not.toMatch(/Pill|Fact/);
  });

  test("fix round 1: a bold run inside a code span is not the lead", () => {
    expect(text(oneCard("Skriv `**ikke fet**` slik. **Det egentlige spørsmålet?**"))).toContain("Avgjort → D7Det egentlige spørsmålet?Se ▸");
  });

  test("fix round 1: a body with no prose renders no title", () => {
    const s = oneCard("```text\nkode\n```");
    expect(s).not.toContain("q-row-title");
    expect(text(s)).toContain("S1Avgjort → D7Se ▸");
  });

  test("fix round 1: the outcome line drops the D item's date tail", () => {
    // «Vi velger A.» is under FIRST_SENTENCE_MIN (15), so the split joins it
    // to the tail and only the tail cut separates them.
    expect(text(oneCard("Spm?", "- **D7** — Vi velger A. Rune, 11.10.2026 (runde 2)."))).toMatch(/D7 Vi velger A\.$/);
  });

  // Fix round 2: the row's text is rendered by the renderer's own seams.
  const rowHtml = (s: string, part: "title" | "out") =>
    part === "title"
      ? /<span class="q-row-title">(.*?)<\/span><span class="q-row-cta">/.exec(s)?.[1]
      : /<span class="q-row-out"><span class="q-row-did">D7<\/span> (.*)<\/span>$/.exec(s)?.[1];
  const logFirst = (d7: string) => {
    const md = [...nm([lane('kind="you"', ["- x"])]), "", ...card("S1", "Spm?"), "<DecisionLog>", "", d7, decided("S1", "D7"), "", "</DecisionLog>"].join("\n");
    const html = reader(md);
    const text = /<li[^>]*id="d7"[^>]*>.*?<span class="dl-text"[^>]*>(.*?)<\/span>(?:<span class="dl-when"|<\/li>)/.exec(html)![1]!;
    return { row: rowHtml(rows(html)[0]!.summary, "out"), text };
  };

  test("fix round 2: a code span in the bold lead renders as code, its tag kept", () => {
    expect(rowHtml(oneCard("**Skal vi bruke `<Pill>` her?**"), "title")).toBe("Skal vi bruke <code>&lt;Pill&gt;</code> her?");
  });

  test("fix round 2: a code span in the D item renders as code, its tag kept", () => {
    const { row, text } = logFirst('- **D7** — Skriv `<Fact n="1">` rundt passasjen.');
    expect(row).toBe("Skriv <code>&lt;Fact n=&quot;1&quot;&gt;</code> rundt passasjen.");
    expect(row).toBe(text);
  });

  test("fix round 2: no bold run outside code: the first sentence, code and strike rendered", () => {
    expect(rowHtml(oneCard("Skal vi `**x**` sende nå? Mer tekst her."), "title")).toBe("Skal vi <code>**x**</code> sende nå?");
    expect(rowHtml(oneCard("~~Gammelt spørsmål~~ Nytt spørsmål her? Mer."), "title")).toBe("<s>Gammelt spørsmål</s> Nytt spørsmål her?");
  });

  test("fix round 2: a date tail inside a code span or emphasis is not cut, as in the DecisionLog row", () => {
    const code = logFirst("- **D7** — Vi velger `A. Rune, 11.10.2026 → x`.");
    expect(code.row).toBe("Vi velger <code>A. Rune, 11.10.2026 → x</code>.");
    expect(code.row).toBe(code.text);
    const em = logFirst("- **D7** — _Vi velger A. Rune, 11.10.2026 → x_.");
    expect(em.row).toBe("<em>Vi velger A. Rune, 11.10.2026 → x</em>.");
    expect(em.row).toBe(em.text);
  });

  test("fix round 2: a struck lead renders struck, as in the DecisionLog row", () => {
    const { row, text } = logFirst("- **D7** — ~~Vi velger B.~~ Vi velger A.");
    expect(row).toBe("<s>Vi velger B.</s> Vi velger A.");
    expect(row).toBe(text);
  });

  test("fix round 2: no fact-check chip lands in a row", () => {
    const s = oneCard('**Skal vi sende <Fact n="2" v="wrong">B</Fact>?**', '- **D7** — Vi sender <Fact n="1" v="ok">alternativ A</Fact> nå.');
    expect(s).not.toContain("fc-");
    expect(rowHtml(s, "title")).toBe("Skal vi sende B?");
  });

  // Fix round 3: the row reads the RENDERED card body and log row.
  /** The inner HTML of the first element `open` matches, balanced on `tag`. */
  const innerOf = (html: string, open: string, tag: string): string | undefined => {
    const at = html.indexOf(open);
    if (at === -1) return undefined;
    const re = new RegExp(`<${tag}\\b[^>]*>|</${tag}>`, "g");
    re.lastIndex = at + open.length;
    let depth = 1;
    for (let m = re.exec(html); m; m = re.exec(html)) {
      depth += m[0] === `</${tag}>` ? -1 : 1;
      if (depth === 0) return html.slice(at + open.length, m.index);
    }
    return undefined;
  };
  const plain = (html: string) => html.replace(/<button[\s\S]*?<\/button>/g, "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  /** The log row's first sentence as text: `dl-first`, else `dl-text` without
   *  its rest and date tail. */
  const logRowFirst = (html: string) => {
    const li = innerOf(html, html.slice(html.search(/<li[^>]*id="d7"/), html.indexOf(">", html.search(/<li[^>]*id="d7"/)) + 1), "li")!;
    const first = innerOf(li, '<span class="dl-first">', "span");
    if (first !== undefined) return plain(first);
    const textOpen = li.slice(li.indexOf('<span class="dl-text"'), li.indexOf(">", li.indexOf('<span class="dl-text"')) + 1);
    let t = innerOf(li, textOpen, "span")!;
    for (const cls of ["dl-rest", "dl-tail"]) {
      const inner = innerOf(t, `<span class="${cls}">`, "span");
      if (inner !== undefined) t = t.replace(`<span class="${cls}">${inner}</span>`, "");
    }
    return plain(t);
  };
  const parity = (d7: string) => {
    const md = [...nm([lane('kind="you"', ["- x"])]), "", ...card("S1", "Spm?"), "<DecisionLog>", "", d7, decided("S1", "D7"), "", "</DecisionLog>"].join("\n");
    const html = reader(md);
    return { row: plain(rowHtml(rows(html)[0]!.summary, "out")!), log: logRowFirst(html) };
  };

  test("fix round 3: a bold run that opens with a code span is the lead", () => {
    expect(rowHtml(oneCard("**`impact` skal utelate testkall?** Mer tekst."), "title")).toBe("<code>impact</code> skal utelate testkall?");
  });

  test("fix round 3: the first <strong> in the rendered body wins, after a prose line too", () => {
    expect(rowHtml(oneCard("Bakgrunn for saken.\n\n**`<Pill>` eller `<Verdict>`?**"), "title")).toBe(
      "<code>&lt;Pill&gt;</code> eller <code>&lt;Verdict&gt;</code>?",
    );
  });

  test("fix round 3: a <strong> inside code (a FileRef) is not the lead", () => {
    expect(rowHtml(oneCard("<FileRef>**ikke denne** src/a.ts</FileRef>\n\n**Det egentlige spørsmålet?**"), "title")).toBe("Det egentlige spørsmålet?");
  });

  test("fix round 3: a mark after an inline ```x``` span leaves no chip or mark in the row", () => {
    for (const body of ['```x``` <Fact n="1" v="ok">tekst her</Fact> nå?', '**```x``` <Fact n="1" v="ok">tekst her</Fact> nå?**']) {
      const s = oneCard(body, '- **D7** — ```x``` <Fact n="2" v="bad">Vi gjør A for brevet</Fact> nå.');
      expect(s, body).not.toContain("fc-");
      expect(plain(rowHtml(s, "title")!), body).toBe("x tekst her nå?");
      expect(plain(rowHtml(s, "out")!), body).toBe("x Vi gjør A for brevet nå.");
    }
  });

  test("fix round 3: the outcome is the log row's first sentence, a mark across a sentence end or the tail included", () => {
    for (const d7 of [
      '- **D7** — <Fact n="1" v="ok">Brevet sendes som alternativ A. Begrunnelsen</Fact> står i notatet.',
      '- **D7** — Vi venter med vedtaket til neste år. <Fact n="2" v="ok">Rune, 11.10.2026</Fact>.',
      '- **D7** — <Fact n="3" v="bad">Vi venter med vedtaket. Rune, 11.10.2026 (runde 2).</Fact>',
      "- **D7** — Vi venter med vedtaket til neste år. Rune, 11.10.2026 (runde 2).",
    ]) {
      const { row, log } = parity(d7);
      expect(row, d7).toBe(log);
      expect(row, d7).not.toBe("");
    }
  });

  test("fix round 3: a struck lead of a full sentence leaves the next sentence as the outcome", () => {
    const { row, log } = parity("- **D7** — ~~Vi velger alternativ B for brevet.~~ Vi velger alternativ A for brevet.");
    expect(row).toBe("Vi velger alternativ A for brevet.");
    expect(row).toBe(log);
  });

  test("fix round 3: the fallback drops a leading [ ] marker", () => {
    expect(rowHtml(oneCard("[ ] Skal vi sende brevet nå? Mer tekst."), "title")).toBe("Skal vi sende brevet nå?");
  });

  test("an open card stays in the waiting lane that names it", () => {
    const html = reader(PAGE_S);
    expect(html).toContain('<div class="nm-qcard" id="nm-q-s4"><section class="question q-open" data-question-id="S4"');
    expect(settledLane(html)).not.toContain('data-question-id="S4"');
  });

  test("a settled card named by a waiting lane goes to «Avklart», not to that lane", () => {
    const md = [...nm([lane('kind="waiting" role="fag"', ["- **S1** — avgjort?", "- annet"])]), "", ...card("S1", "Spm?"), ...log([decided("S1", "D7")])].join("\n");
    const html = reader(md);
    expect(html).not.toContain('class="nm-qcard"');
    expect(rows(html).map((r) => r.anchor)).toEqual(["nm-q-s1"]);
  });

  test("a settled card inside a Lane, or inside a Historic, stays where it is written", () => {
    const md = [
      ...nm([lane('kind="you" role="utvikler"', ["- Gjør noe."], card("S1", "I lanen?"))]),
      "",
      '<Historic since="v1">',
      "",
      ...card("S2", "Historisk?"),
      "</Historic>",
      "",
      ...log([decided("S1", "D7"), closed("S2")]),
    ].join("\n");
    const html = reader(md);
    expect(html).not.toContain("nm-settled");
    expect(html).not.toContain("q-compact");
    expect(html.match(/data-question-id="S[12]"/g)).toHaveLength(2);
    expect(stubs(html)).toEqual([]);
  });

  test("no live NextMoves: the settled cards fold into one block, before the first card", () => {
    const none = reader(
      ["Før.", "", ...card("S1", "Spm 1?"), "Mellom.", "", ...card("S2", "Spm 2?"), "Etter.", "", ...log([decided("S1", "D7"), closed("S2")])].join("\n"),
    );
    expect(none.match(/<section class="next-moves/g)).toHaveLength(1);
    expect(none.match(/<details class="q-compact"/g)).toHaveLength(2);
    expect(sumOf(none)).toBe("Avklart: 2");
    expect(laneKinds(none)).toEqual(["settled"]);
    expect(none.indexOf("Før.")).toBeLessThan(none.indexOf("next-moves"));
    expect(none.indexOf("next-moves")).toBeLessThan(none.indexOf("Mellom."));
    // Each card is once on the page, inside its row, with no pointer line left behind.
    expect(none.match(/data-question-id="S1"/g)).toHaveLength(1);
    expect(none.match(/data-question-id="S2"/g)).toHaveLength(1);
    expect(none).toContain('id="nm-q-s1"');
    expect(none).toContain('id="nm-q-s2"');
    // S1 follows the block directly; S2 is away from it, so it leaves the line.
    expect(stubs(none)).toEqual(["nm-q-s2|Spørsmål S2 står under Oppfølging ↑"]);
  });

  test("no live NextMoves: an open card stays a card, in place, beside the block", () => {
    const html = reader([...card("S1", "Åpen?"), ...card("S2", "Avgjort?"), ...log(["- **S1** — Åpen.", decided("S2", "D7")])].join("\n"));
    expect(html).toContain('<section class="question q-open" data-question-id="S1"');
    expect(sumOf(html)).toBe("Avklart: 1");
    expect(html.indexOf('data-question-id="S1"')).toBeLessThan(html.indexOf("next-moves"));
  });

  test("no live NextMoves: a card in a settled section stays there", () => {
    const html = reader(['<Historic since="v1">', "", ...card("S1", "Spm?"), "</Historic>", "", ...log([decided("S1", "D7")])].join("\n"));
    expect(html).not.toContain("nm-settled");
    expect(html).toContain('<section class="question q-decided" data-question-id="S1"');
  });

  test("a NextMoves with no lane hosts nothing, so the page gets a block of its own", () => {
    const html = reader(["<NextMoves>", "", "Ingen baner.", "", "</NextMoves>", "", "Prosa.", "", ...card("S1", "Spm?"), ...log([decided("S1", "D7")])].join("\n"));
    expect(html.match(/nm-settled"/g)).toHaveLength(1);
    expect(html.indexOf("Prosa.")).toBeLessThan(html.indexOf("nm-settled"));
    expect(stubs(html)).toEqual([]);
  });

  test("no live NextMoves: a card in a Fold pulls no other card in, and the block stays outside it", () => {
    const html = reader(
      ['<Fold title="Dev" for="dev">', "", ...card("S1", "Spm 1?"), "</Fold>", "", "## Til fag", "", ...card("S2", "Spm 2?"), ...log([decided("S1", "D7"), decided("S2", "D8")])].join("\n"),
    );
    const block = html.indexOf('<section class="next-moves');
    expect(block).toBeGreaterThanOrEqual(0);
    expect(block).toBeLessThan(html.indexOf("fold-for-dev"));
    expect(stubs(html)).toEqual(["nm-q-s1|Spørsmål S1 står under Oppfølging ↑", "nm-q-s2|Spørsmål S2 står under Oppfølging ↑"]);
  });

  test("no live NextMoves: a card under its own heading leaves a line, so the heading is not empty", () => {
    const html = reader(["<StatusRows>", "", "- **Status:** x", "", "</StatusRows>", "", "Prosa.", "", "## S2 alene", "", ...card("S2", "Spm?"), ...log([decided("S2", "D7")])].join("\n"));
    expect(stubs(html)).toEqual(["nm-q-s2|Spørsmål S2 står under Oppfølging ↑"]);
    // The block sits where a written one goes: right after the status.
    expect(html.indexOf("next-moves")).toBeLessThan(html.indexOf("Prosa."));
  });

  test("no live NextMoves: the block follows the status and the page's picture", () => {
    const status = ["<StatusRows>", "", "- **Status:** x", "", "</StatusRows>", ""];
    const cards = ["Prosa.", "", ...card("S1", "Spm?"), ...log([decided("S1", "D7")])];
    const at = (html: string, needle: string) => {
      expect(html).toContain(needle);
      return html.indexOf(needle);
    };
    const pictures: [string[], string][] = [
      [['<Chart kind="bars" value="N">', "", "| A | N |", "|---|---:|", "| a | 1 |", "", "</Chart>", ""], "<table"],
      [["| A | B |", "|---|---|", "| a | b |", ""], "<table"],
      [["```mermaid", "flowchart LR", "  A --> B", "```", ""], "language-mermaid"],
    ];
    for (const [picture, needle] of pictures) {
      const html = reader([...status, ...picture, ...cards].join("\n"));
      expect(at(html, "status-rows")).toBeLessThan(at(html, needle));
      expect(at(html, needle)).toBeLessThan(at(html, "next-moves"));
      expect(at(html, "next-moves")).toBeLessThan(at(html, "Prosa."));
    }
    // With no picture it is right after the status.
    const plain = reader([...status, ...cards].join("\n"));
    expect(at(plain, "status-rows")).toBeLessThan(at(plain, "next-moves"));
    expect(at(plain, "next-moves")).toBeLessThan(at(plain, "Prosa."));
    // A table further down is no picture of the status: prose ends the walk.
    const later = reader([...status, "Prosa.", "", "| A | B |", "|---|---|", "| a | b |", "", ...card("S1", "Spm?"), ...log([decided("S1", "D7")])].join("\n"));
    expect(at(later, "next-moves")).toBeLessThan(at(later, "Prosa."));
  });

  test("no live NextMoves: the first of two status blocks places it, as the views read it", () => {
    const two = reader(["<StatusRows>", "", "- **Status:** x", "", "</StatusRows>", "", "Mellom.", "", "<StatusRows>", "", "- **Annet:** y", "", "</StatusRows>", "", ...card("S1", "Spm?"), ...log([decided("S1", "D7")])].join("\n"));
    expect(two).toContain("next-moves");
    expect(two.indexOf("next-moves")).toBeLessThan(two.indexOf("Mellom."));
  });

  test("no decided card, no block", () => {
    expect(reader([...card("S1", "Åpen?"), ...log(["- **S1** — Åpen."])].join("\n"))).not.toContain("next-moves");
  });

  test("no live NextMoves: a first card in a block that drops its children loses no other card", () => {
    const html = reader(['<Embed src="x.html">', "", ...card("S1", "Spm 1?"), "</Embed>", "", ...card("S2", "Spm 2?"), ...log([decided("S1", "D7"), decided("S2", "D8")])].join("\n"));
    expect(html.match(/<details class="q-compact"/g)).toHaveLength(2);
    expect(html).toContain('data-question-id="S2"');
  });

  test("the block a page gets adds no decision views to a page with no slot for them", () => {
    const md = [...card("S1", "Spm?"), ...log([decided("S1", "D7")]), "", "**PR ledger**", "", "| PR | State | Review |", "|---|---|---|", "| **1 — a** | merged [#1](https://example.test/pull/1) | D7 |", "| **2 — b** | merged [#2](https://example.test/pull/2) | D7 |", "| **3 — c** | merged [#3](https://example.test/pull/3) | D7 |", "| **4 — d** | merged [#4](https://example.test/pull/4) | D7 |"].join("\n");
    const page = renderWikiHtml(md, () => undefined, {
      question: questionRenderOptionsFor(md, { language: "no" } as never, true, "Eier (X111111)"),
      language: "no",
      views: true,
    });
    expect(page).toContain("nm-settled");
    expect(page).not.toContain("dc-view");
    // With a status block the same page has the slot, so the views do draw.
    const status = ["<StatusRows>", "", "- **Status:** x", "", "</StatusRows>", "", md].join("\n");
    const withSlot = renderWikiHtml(status, () => undefined, {
      question: questionRenderOptionsFor(status, { language: "no" } as never, true, "Eier (X111111)"),
      language: "no",
      views: true,
    });
    expect(withSlot.indexOf("next-moves")).toBeLessThan(withSlot.indexOf("dc-view"));
  });

  test("no live NextMoves: the block speaks the wiki's language", () => {
    const html = reader([...card("S1", "Q?"), ...log([decided("S1", "D7")])].join("\n"), "en");
    expect(sumOf(html)).toBe("Settled: 1");
    expect(html).toContain('<section class="next-moves nm-compact" data-lang="en">');
  });

  test("no live NextMoves, no question option: nothing moves", () => {
    const md = [...card("S1", "Spm?"), ...log([decided("S1", "D7")])].join("\n");
    expect(renderWikiHtml(md, () => undefined)).not.toContain("nm-settled");
    expect(formatWebHtml(md)).not.toContain("nm-settled");
  });

  test("a block inside a Historic is no host: its lanes stay history, and the cards fold outside it", () => {
    const hist = reader(
      ['<Historic since="v1">', "", ...nm([lane('kind="you"', ["- gammelt"])]), "", "</Historic>", "", ...card("S1", "Spm?"), ...log([decided("S1", "D7")])].join("\n"),
    );
    expect(hist.match(/nm-settled"/g)).toHaveLength(1);
    expect(hist.indexOf("</section>", hist.indexOf('class="historic'))).toBeLessThan(hist.indexOf("nm-settled"));
    expect(hist).not.toContain("q-moved");
  });

  test("without the question option (gardener preview, digest) nothing moves", () => {
    const plain = renderWikiHtml(PAGE_S, () => undefined);
    expect(plain).toContain("nm-compact");
    expect(plain).not.toContain("nm-settled");
    expect(plain).not.toContain("q-compact");
  });

  test("D39: a settled card away from the block leaves the pointer line; one above the block points down", () => {
    const below = [...nm([lane('kind="you"', ["- x"])]), "", "Prosa.", "", ...card("S1", "Spm?"), ...card("S2", "Spm?"), ...log([decided("S1", "D7"), closed("S2")])].join("\n");
    expect(stubs(reader(below))).toEqual(["nm-q-s1|Spørsmål S1 og S2 står under Oppfølging ↑"]);
    const fold = [...nm([lane('kind="you"', ["- x"])]), "", '<Fold title="Samtalen med fag">', "", ...card("S1", "Spm?"), "</Fold>", "", ...log([decided("S1", "D7")])].join("\n");
    expect(stubs(reader(fold))).toEqual(["nm-q-s1|Spørsmål S1 står under Oppfølging ↑"]);
    const above = [...card("S1", "Spm?"), ...nm([lane('kind="you"', ["- x"])]), "", ...log([decided("S1", "D7")])].join("\n");
    expect(stubs(reader(above))).toEqual(["nm-q-s1|Spørsmål S1 står under Oppfølging ↓"]);
  });

  test("a settled card in the block's intro points down to the lane", () => {
    const md = ["<NextMoves>", "", ...card("S1", "Spm?"), ...lane('kind="you"', ["- x"]), "", "</NextMoves>", "", ...log([decided("S1", "D7")])].join("\n");
    expect(stubs(reader(md))).toEqual(["nm-q-s1|Spørsmål S1 står under Oppfølging ↓"]);
  });

  test("open and settled cards share one anchor set", () => {
    const md = [
      ...nm([lane('kind="waiting" role="fag"', ["- **s1** åpent"])]),
      "",
      ...card("s1", "Åpent?"),
      ...card("S1", "Avgjort?"),
      ...log(["- **s1** — åpent.", decided("S1", "D7")]),
    ].join("\n");
    const html = reader(md);
    // `s1` and `S1` fold to one slug: the settled card gets the next anchor.
    expect(html).toContain('<div class="nm-qcard" id="nm-q-s1">');
    expect(rows(html).map((r) => r.anchor)).toEqual(["nm-q-s1-2"]);
  });

  test("the count line: «Avklart: N» after the waiting phrases, before blocked", () => {
    expect(sumOf(reader(PAGE_S))).toBe("1 oppgave for utvikler · 1 spørsmål til fag · Avklart: 2 · 1 blokkert");
  });

  test("only the first live block with a lane hosts the lane", () => {
    const md = [
      "<NextMoves>",
      "",
      "Bare tekst.",
      "",
      "</NextMoves>",
      "",
      ...nm([lane('kind="you"', ["- en"])]),
      "",
      ...nm([lane('kind="you"', ["- to"])]),
      "",
      ...card("S1", "Spm?"),
      ...log([decided("S1", "D7")]),
    ].join("\n");
    const html = reader(md);
    expect(html.match(/class="nm-lane nm-settled"/g)).toHaveLength(1);
    const blocks = html.split('<section class="next-moves nm-compact"');
    expect(blocks[1]).toContain("nm-settled");
    expect(blocks[2]).not.toContain("nm-settled");
  });

  test("the index walk never sees the lane (D3)", () => {
    const { lanes } = countedNextMovesLanes(parseBlocks(PAGE_S));
    expect(lanes.map((l) => l.kind)).toEqual(["you", "blocked", "waiting"]);
  });

  test("English wiki: Settled, the English units and pill", () => {
    const en = reader(PAGE_S, "en");
    expect(en).toContain('<span class="nm-who" data-reader-only>Settled</span>');
    expect(en).toContain('<span class="nm-count" data-reader-only>2 questions</span>');
    expect(sumOf(en)).toBe("1 task for utvikler · 1 question for fag · Settled: 2 · 1 blocked");
    expect(rows(en)[0]!.summary).toContain(">Decided → D7</span>");
    expect(rows(en)[1]!.summary).toContain(">Closed</span>");
    expect(rows(en)[0]!.summary).toContain('<span class="q-row-open">See ▸</span><span class="q-row-close">Hide ▴</span>');
  });
});

describe("D2: a waiting-lane item that only names its card", () => {
  const fagBody = (html: string) => {
    const at = html.indexOf('data-role="fag"');
    return html.slice(html.indexOf('<div class="nm-body">', at), html.indexOf('<div class="nm-qcards">', at));
  };
  const md = (items: string[]) =>
    [...nm([lane('kind="waiting" role="fag"', items)]), "", ...question("S4"), "", ...question("S5")].join("\n");

  test("an id-only item is not rendered; the count and the chips still read it", () => {
    const html = reader(md(["- **S4**", "- S5.", "- Ring fag."]));
    expect(fagBody(html)).toBe('<div class="nm-body"><ul><li>Ring fag.</li></ul>');
    expect(chipsOf(html)).toEqual([["S4", "S5"]]);
    expect(countsOf(html)).toEqual(["2 spørsmål og 1 oppgave"]);
  });

  test("fix round 2: marks and the joiner count as nothing: ✔️ and ☑️ are hidden", () => {
    for (const item of ["- **S4** ✔️", "- **S4** ☑️", "- **S4** 👍\u200D"]) {
      expect(fagBody(reader(md([item, "- Ring fag."]))), item).toBe('<div class="nm-body"><ul><li>Ring fag.</li></ul>');
    }
  });

  test("fix round 1: a symbol counts as nothing: `- **S4** ✅` is hidden", () => {
    const html = reader(md(["- **S4** ✅", "- Ring fag."]));
    expect(fagBody(html)).toBe('<div class="nm-body"><ul><li>Ring fag.</li></ul>');
  });

  test("an item with more than the id stays", () => {
    const html = reader(md(["- **S4** — frist fredag", "- S5"]));
    expect(fagBody(html)).toBe('<div class="nm-body"><ul><li><strong>S4</strong> — frist fredag</li></ul>');
  });

  test("an id-only item with something under it stays", () => {
    const html = reader(md(["- **S4**", "  - frist fredag", "- S5"]));
    expect(fagBody(html)).toContain("<li><strong>S4</strong>");
    expect(fagBody(html)).toContain("frist fredag");
    expect(fagBody(html)).not.toContain("S5");
  });

  test("a list left empty renders no <ul>", () => {
    const html = reader(md(["- **S4**", "- [ ] S5"]));
    expect(fagBody(html)).toBe('<div class="nm-body">');
    expect(countsOf(html)).toEqual(["2 spørsmål"]);
  });

  test("an ordered list keeps its numbers", () => {
    const html = reader(md(["1. **S4**", "2. Ring fag.", "3. Skriv notat."]));
    expect(fagBody(html)).toContain('<ol start="2">');
  });

  test("an id the lane did not take keeps its item", () => {
    // S5 is a card in no lane's hold here: a duplicated id stays in place.
    const html = reader([...nm([lane('kind="waiting" role="fag"', ["- **S4**", "- **S5**"])]), "", ...question("S4"), "", ...question("S5"), "", ...question("S5")].join("\n"));
    expect(fagBody(html)).toBe('<div class="nm-body"><ul><li><strong>S5</strong></li></ul>');
  });
});

describe("D23: «Oppfølging» under the summary box on the page render", () => {
  const tldr = ["<Tldr>", "", "Kort fortalt.", "", "</Tldr>", ""];
  const status = ["<StatusRows>", "", "- **Status:** pågår", "", "</StatusRows>", ""];
  const block = [...nm([lane('kind="waiting" role="fag"', ["- **S1** — frist fredag"])]), ""];
  const card = ["<Question id=\"S1\" to=\"fag\">", "", "Skal brevet sendes?", "", "</Question>", ""];
  const fold = ['<Fold title="Logg">', "", "Inni folden.", "", "</Fold>", ""];
  const md = [...tldr, "Prosa mellom.", "", "## Oppsummering", "", ...status, ...card, ...block, ...fold].join("\n");
  const opts = (m: string) => ({ question: questionRenderOptionsFor(m, { language: "no" } as never, true, "Eier (X111111)"), language: "no" as const });
  const page = (m: string) => renderWikiHtml(m, () => undefined, { ...opts(m), views: true });
  const at = (html: string, ...marks: string[]) => marks.map((m) => html.indexOf(m));
  const stubs = (html: string) => [...html.matchAll(/<a class="q-moved-link" href="#[^"]+">([^<]*)<\/a>/g)].map((m) => m[1]);

  test("the block follows the box, before the page's own prose, heading and status rows", () => {
    const html = page(md);
    const order = at(html, 'class="tldr', 'class="next-moves', "Prosa mellom.", "Oppsummering", 'class="status-rows', "Inni folden.");
    expect(order.every((x) => x >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // Nothing of the page's own sits between the box and the block.
    expect(html.slice(html.indexOf('class="tldr'), html.indexOf('class="next-moves'))).not.toMatch(/Prosa|Oppsummering|status-rows/);
  });

  test("a card written above the block's old place points up at it now, as drawn", () => {
    expect(stubs(page(md))).toEqual(["Spørsmål S1 står under Oppfølging ↑"]);
    // The reader's other renders keep the authored order, so there it points down.
    expect(stubs(renderWikiHtml(md, () => undefined, opts(md)))).toEqual(["Spørsmål S1 står under Oppfølging ↓"]);
  });

  test("chat and every render without the page flag keep the authored order", () => {
    for (const html of [formatWebHtml(md), renderWikiHtml(md, () => undefined, opts(md))]) {
      const order = at(html, "Prosa mellom.", 'class="status-rows', "next-moves");
      expect(order.every((x) => x >= 0)).toBe(true);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    }
  });

  test("the moved block is marked, and a comment holds its place in the source, glued to what follows", () => {
    const html = page(md);
    expect(html.match(/data-nm-moved/g)).toHaveLength(1);
    expect(html.match(/<!--nm-home-->/g)).toHaveLength(1);
    // After the card written above the block, before the fold written after it.
    const order = at(html, 'class="next-moves', "Skal brevet sendes?", "<!--nm-home-->", "Inni folden.");
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // No newline of its own: the spacing passes read the same bytes as without it.
    expect(html).not.toMatch(/\n<!--nm-home-->|<!--nm-home-->\n/);
    // Nothing moved, nothing marked.
    for (const other of [renderWikiHtml(md, () => undefined, opts(md)), page([...tldr, ...block, "Prosa etter."].join("\n"))]) {
      expect(other).not.toContain("nm-home");
      expect(other).not.toContain("data-nm-moved");
    }
  });

  test("the comment lands after a line written directly above the block, not before it (fix round 2)", () => {
    // No blank line between the prose and the block: the block before the
    // block's old place is that prose, so a mark one block early sits above it.
    const tight = [...tldr, "Prosa mellom.", "", "Rett over blokken.", ...block, "Prosa etter.", ""].join("\n");
    const html = page(tight);
    expect(html.match(/<!--nm-home-->/g)).toHaveLength(1);
    const order = at(html, 'class="next-moves', "Prosa mellom.", "Rett over blokken.", "<!--nm-home-->", "Prosa etter.");
    expect(order.every((x) => x >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test("a block after the first top-level Fold, one with no lane, or one above the box stays", () => {
    const afterFold = [...tldr, "Prosa mellom.", "", ...fold, ...block].join("\n");
    expect(page(afterFold).indexOf("next-moves")).toBeGreaterThan(page(afterFold).indexOf("Inni folden."));
    const noLane = [...tldr, "Prosa mellom.", "", "<NextMoves>", "", "- bare tekst", "", "</NextMoves>", ""].join("\n");
    expect(page(noLane).indexOf("bare tekst")).toBeGreaterThan(page(noLane).indexOf("Prosa mellom."));
    const above = [...block, "Prosa mellom.", "", ...tldr].join("\n");
    expect(page(above).indexOf("next-moves")).toBeLessThan(page(above).indexOf('class="tldr'));
    const noBox = ["Prosa mellom.", "", ...status, ...block].join("\n");
    expect(page(noBox).indexOf("next-moves")).toBeGreaterThan(page(noBox).indexOf("status-rows"));
  });
});
