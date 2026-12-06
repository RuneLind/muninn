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

// ── Fix round 1 (#669 review) ───────────────────────────────────────────────

const nm = (lanes: string[][]) => ["<NextMoves>", "", ...lanes.flatMap((l) => [...l, ""]), "</NextMoves>"];
const lane = (attrs: string, items: string[], inner: string[] = []) => [`<Lane ${attrs}>`, "", ...items, "", ...inner, ...(inner.length ? [""] : []), "</Lane>"];
const question = (id: string) => [`<Question id="${id}" to="fag">`, "", `Spørsmål ${id}?`, "", "</Question>"];

// ── Fix round 2 (#669 verify) ───────────────────────────────────────────────

const peeksOf = (html: string) => [...html.matchAll(/<span class="nm-peek" data-reader-only>([^<]*)<\/span>/g)].map((m) => m[1]);
const countsOf = (html: string) => [...html.matchAll(/<span class="nm-count" data-reader-only>([^<]*)<\/span>/g)].map((m) => m[1]);
