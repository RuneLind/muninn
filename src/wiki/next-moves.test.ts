import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractNextMoves, leadSentence, MOVES_STEP_CHARS, MOVES_STEPS_MAX, waitOwnerFrom, waitsOnOwner } from "./next-moves.ts";
import { __setWikiIndexAnswerConfigForTest, buildWikiIndex, parseFrontmatter } from "./store.ts";
import { laneFromAttrs, normalizeLaneKind, parseBlocks, parseLaneSince } from "../format/markdown-ast.ts";
import { renderWikiHtml } from "./render.ts";
import { testTempDir } from "../test/temp-dir.ts";

const BLOCK = [
  "<NextMoves>",
  "",
  '<Lane kind="you" who="Du">',
  "",
  "1. **Send Slack-utkastet fra runde 4.** Blokkerer Å3 og Å4.",
  "   - a nested note that is not a step",
  "2. **Opprett oppgave 3 i Jira.**",
  "",
  "</Lane>",
  "",
  '<Lane kind="waiting" who="Venter på fag" since="2026-09-30">',
  "",
  "- Å1 — henlegge? (sendt 30.09)",
  "",
  "</Lane>",
  "",
  '<Lane kind="draft" since="2026-09-30">',
  "",
  "- Å3 — MEL-368918",
  "- 826477",
  "",
  "</Lane>",
  "",
  '<Lane kind="blocked">',
  "",
  "- Person 1404",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
].join("\n");

// ── What waits on the owner (plan muninn-wiki-your-work-board, P1) ──────
const OWNER = "Kari Testdal (A123456)";
const GROUPS = new Map([
  ["utvikler", new Set(["A123456"])],
  ["fag", new Set(["B999999"])],
]);
const who = waitOwnerFrom({ owner: OWNER, groups: GROUPS })!;

function q(id: string, to?: string): string {
  return `<Question id="${id}"${to ? ` to="${to}"` : ""}>\n\nWhich one?\n\n</Question>`;
}
function lane(items: string[], attrs = 'since="2026-09-30"'): string {
  return `<Lane kind="waiting" ${attrs}>\n\n${items.map((i) => `- ${i}`).join("\n")}\n\n</Lane>`;
}
function page(lanes: string[], rest: string[], fm = ""): string {
  return `---\ntitle: Fixture\n${fm}---\n\n<NextMoves>\n\n${lanes.join("\n\n")}\n\n</NextMoves>\n\n${rest.join("\n\n")}\n`;
}
function waits(content: string, owner = who) {
  const moves = extractNextMoves(content)!;
  return waitsOnOwner(moves, parseFrontmatter(content).questions_to, owner);
}

describe("waitsOnOwner: only the owner's lane holds a counted item", () => {
  const outside = waitOwnerFrom({ owner: "Ola Testdal (C000000)", groups: GROUPS })!;
  const onLane = (attrs: string, question = q("O1"), owner = who) => waits(page([lane(["O1"], attrs)], [question]), owner).ids;

  test('a role="fag" lane the owner is not in holds nothing, whatever the question says', () => {
    expect(onLane('role="fag"')).toEqual([]);
    expect(onLane('role="fag"', q("O1", "utvikler"))).toEqual([]);
    expect(onLane('role="fag"', q("O1", OWNER))).toEqual([]);
  });

  test("a role lane counts for its member, by ident, and not for someone outside it", () => {
    expect(onLane('role="utvikler"')).toEqual(["O1"]);
    expect(onLane('role="Utvikler"', q("O1", "utvikler"))).toEqual(["O1"]);
    expect(onLane('role="utvikler"', q("O1", "Ola Testdal (C000000)"), outside)).toEqual([]);
    const nameOnly = waitOwnerFrom({ owner: "Kari Testdal", groups: GROUPS })!;
    expect(onLane('role="utvikler"', q("O1"), nameOnly)).toEqual([]);
  });

  test("the question's rule still applies inside the owner's lane", () => {
    expect(onLane('role="utvikler"', q("O1", "fag"))).toEqual([]);
    expect(onLane('who="Waiting on Kari"', q("O1", "fag"))).toEqual([]);
  });

  test("a who naming nobody the owner is holds nothing", () => {
    for (const text of ["Waiting on the calendar", "Venter på prioritering", "Claude", "Next", "Whoever next touches it", "Venter på fag"]) {
      expect(`${text}: ${onLane(`who="${text}"`)}`).toBe(`${text}: `);
    }
  });
});
