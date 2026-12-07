/**
 * The provenance view's copy family, enumerated.
 *
 * The eight cost lines are a TABLE rather than eight spot checks because the
 * defect this module exists to prevent is two states collapsing into one
 * sentence — "claude-usage unreachable" on a host that was never pointed at one,
 * or on a page whose only problem is a damaged frontmatter line. A table makes
 * the states visible beside each other; a spot check per state does not.
 */

import { describe, expect, test } from "bun:test";
import {
  BARE_CHIP_COPY,
  chainHtml,
  chipView,
  clipTitle,
  costLine,
  headCostText,
  jiraChipView,
  money,
  providerGlyph,
  provStripHtml,
  railListHtml,
  stripChipViews,
} from "./wiki-provenance-view.ts";
import { LINKS_NOT_ASKED } from "../../../wiki/provenance.ts";
import type { ProvenancePayload, ProvenanceSessionChip } from "../../../wiki/provenance.ts";

function chip(over: Partial<ProvenanceSessionChip> = {}): ProvenanceSessionChip {
  return {
    ref: "claude-code:abc",
    provider: "claude-code",
    id: "abc",
    title: null,
    host: null,
    first: null,
    last: null,
    cost: null,
    messages: null,
    model: null,
    delegatedCost: null,
    missing: false,
    unresolved: false,
    invalid: false,
    ...over,
  };
}

function payload(over: Partial<ProvenancePayload> = {}): ProvenancePayload {
  return {
    sessions: [],
    ghosts: [],
    handoffs: [],
    stampable: false,
    links: LINKS_NOT_ASKED,
    jira: [],
    prs: [],
    merges: [],
    totalCost: 0,
    costedSessions: 0,
    ledger: { asked: false, reachable: false, partial: false, configured: false },
    mergesLedger: { asked: false, reachable: false, partial: false, truncated: false },
    ...over,
  };
}

describe("provStripHtml", () => {
  const priced = payload({
    sessions: [chip({ cost: 1 })],
    jira: [{ key: "MELOSYS-8045", url: "https://nav.atlassian.net/browse/MELOSYS-8045", huginnKnown: true }],
    prs: [{ ref: "navikt/melosys-api#1234", url: "https://github.com/navikt/melosys-api/pull/1234" }],
    totalCost: 1,
    costedSessions: 1,
    ledger: { asked: true, reachable: true, partial: false, configured: true },
  });

  const known = { "MELOSYS-8045": 1 };

  test("user-controlled values are escaped", () => {
    const evil = `A-1"><img src=x>`;
    // Both branches: the key is a sink in the button AND in the inert `title=`.
    expect(
      provStripHtml(payload({ jira: [{ key: evil, url: `https://x/"><img src=x>` }] }), {
        [evil]: 1,
      }),
    ).not.toContain("<img");
    expect(
      provStripHtml(payload({ jira: [{ key: evil, url: `https://x/"><img src=x>` }] }), {}),
    ).not.toContain("<img");
  });
});

// The effort line's cost (D2 in mimir `plans/muninn-wiki-effort-line-and-page-chain`):
// one row per `costLine` state, in both languages, so a state that starts
// carrying a figure (or loses one) shows up beside the other eight.
describe("headCostText: costLine's nine states", () => {
  const asked = { asked: true, reachable: true, partial: false, configured: true };
  const two = [chip({ cost: 1 }), chip({ ref: "claude-code:def", id: "def", cost: 2 })];
  const ghost = chip({ ref: "claude-code:ggg", id: "ggg", cost: 5, ghost: { via: "pr", through: "#553" } } as Partial<ProvenanceSessionChip>);
  const rows: [state: string, p: ProvenancePayload, en: string | null, no: string | null][] = [
    ["priced, complete", payload({ sessions: two, totalCost: 3, costedSessions: 2, ledger: asked }), "$3.00 · the 2 sessions that wrote this page", "$3.00 · 2 økter skrev siden"],
    ["priced over M of N", payload({ sessions: [...two, chip({ ref: "claude-code:x", id: "x" })], totalCost: 3, costedSessions: 2, ledger: asked }), "$3.00 · 2 of 3 sessions priced", "$3.00 · 2 av 3 økter priset"],
    ["partial", payload({ sessions: two, totalCost: 1, costedSessions: 1, ledger: { ...asked, partial: true } }), "≥ $1.00 · 1 of 2 sessions", "≥ $1.00 · 1 av 2 økter"],
    ["PR ghost only", payload({ ghosts: [ghost], ledger: asked }), null, null],
    ["nothing priced", payload({ sessions: two, totalCost: 0, costedSessions: 0, ledger: asked }), null, null],
    ["unreachable", payload({ sessions: two, ledger: { ...asked, reachable: false } }), null, null],
    ["unconfigured", payload({ sessions: two }), null, null],
    ["all ids damaged", payload({ sessions: [chip({ invalid: true })], ledger: { asked: false, reachable: false, partial: false, configured: true } }), null, null],
    ["no sessions", payload({ jira: [{ key: "ABC-1", url: "https://x/ABC-1" }] }), null, null],
  ];
  test.each(rows)("%s", (_state, p, en, no) => {
    expect(headCostText(p, "en")?.text ?? null).toBe(en);
    expect(headCostText(p, "no")?.text ?? null).toBe(no);
    // A figure carries the whole cost line as its title, in the same language.
    if (no) expect(headCostText(p, "no")!.title).toBe(costLine(p, "no")!);
  });

  test("costLine speaks Norwegian in each of its forms", () => {
    expect(rows.map(([, p]) => costLine(p, "no"))).toEqual([
      "de 2 øktene som skrev siden kostet $3.00 til sammen",
      "de 3 øktene som skrev siden kostet $3.00 til sammen for 2 av 3",
      "de 2 øktene som skrev siden kostet minst $1.00 — ledgeren svarte for 1 av 2",
      "ledgeren knytter 1 økt til siden via #553 — $5.00",
      "2 økter skrev siden — ledgeren har ingen av dem",
      "2 økter skrev siden — claude-usage svarer ikke, kostnaden er ukjent",
      "2 økter skrev siden — ingen claude-usage på denne maskinen",
      "1 øktreferanse — ingen kunne slås opp",
      null,
    ]);
    // English is the default and unchanged.
    expect(costLine(rows[0]![1])).toBe("the 2 sessions that wrote this page cost $3.00 in total");
    expect(costLine(rows[3]![1])).toBe("the ledger links 1 session through #553 — $5.00");
  });
});
