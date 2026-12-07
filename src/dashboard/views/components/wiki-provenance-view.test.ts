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
  provLineHtml,
  provPendingHtml,
  provStripHtml,
  provUnavailableHtml,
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

// D4: the rest of the provenance cost line follows the wiki's language too —
// the placeholder, the failure line, the backfill day and every mark's title.
// `en` is pinned to the bytes it rendered before.
describe("the cost line's other words (D4)", () => {
  const asked = { asked: true, reachable: true, partial: false, configured: true };
  const merge = (prNumber: number | null, url: string | null) =>
    ({ sessionId: "abc", repo: "/r", prNumber, url, subject: null, mergedAt: null, merged: true }) as unknown as NonNullable<ProvenancePayload["merges"]>[number];
  const many = payload({
    sessions: [
      chip({ cost: 1, title: "Build", first: "2026-11-30", last: "2026-12-02" }),
      ...Array.from({ length: 24 }, (_, i) => chip({ ref: `claude-code:s${i}`, id: `s${i}`, cost: 1 })),
      chip({ ref: "claude-code:m", id: "m", missing: true }),
    ],
    ghosts: [chip({ ref: "claude-code:g", id: "g", cost: 2, ghost: { via: "pr", through: "#5" } } as Partial<ProvenanceSessionChip>)],
    merges: [merge(553, "https://github.com/o/r/pull/553"), merge(null, null)],
    totalCost: 25,
    costedSessions: 25,
    ledger: asked,
  });
  const titles = (html: string) => [...html.matchAll(/data-mark="(\w+)" title="([^"]*)"/g)].map((m) => `${m[1]}: ${m[2]}`);

  test("the backfilled tail reads dd.mm on no, the day as written on en", () => {
    const p = payload({ sessions: [chip({ cost: 1 })], totalCost: 1, costedSessions: 1, ledger: asked, backfilled: "2026-10-14" });
    expect(costLine(p, "no")).toBe("økten som skrev siden kostet $1.00 til sammen · utledet fra historikken 14.10");
    expect(headCostText(p, "no")!.title).toBe("økten som skrev siden kostet $1.00 til sammen · utledet fra historikken 14.10");
    expect(costLine(p, "en")).toBe("the 1 session that wrote this page cost $1.00 in total · inferred from history 2026-10-14");
  });

  test("the placeholder and the failure line in Norwegian; en unchanged", () => {
    expect(provPendingHtml("no")).toContain("henter opphav…</span>");
    expect(provPendingHtml("no")).not.toContain("provenance");
    expect(provUnavailableHtml("no")).toContain("opphav ikke hentet · ");
    expect(provUnavailableHtml("no")).toContain(">prøv igjen</button>");
    expect(provPendingHtml()).toBe(
      `<div class="wiki-prov-strip wiki-prov-pending" aria-busy="true"><span class="wiki-prov-cost"><span class="wiki-prov-spinner" aria-hidden="true"></span>loading provenance…</span></div>`,
    );
    expect(provUnavailableHtml()).toBe(
      `<div class="wiki-prov-strip wiki-prov-unavailable"><span class="wiki-prov-cost">provenance not loaded · <button type="button" class="wiki-prov-retry" data-prov-retry>retry</button></span></div>`,
    );
  });

  test("every mark's title in the cost line speaks Norwegian on a no wiki, dates dd.mm", () => {
    const no = titles(provLineHtml(many, {}, "no"));
    expect(no[0]).toBe("session: ○ en agentøkt som skrev siden · 30.11 → 02.12 · Build — $1.00");
    expect(no).toContain("ghost: ○ stiplet: en økt ledgeren knytter til siden, ikke stemplet på den · g — $2.00");
    expect(no).toContain("merge: ▪ en flettet pull request · flettet o/r #553");
    expect(no).toContain("merge: ▪ en flettet pull request · flettet en fletting");
    expect(no.at(-1)).toBe("more: 5 hendelser til — åpne linjen for å se dem");
    const one = payload({ sessions: [chip({ id: "m", missing: true })], ledger: asked });
    expect(titles(provLineHtml(one, {}, "no"))).toEqual(["session: ○ en agentøkt som skrev siden · ikke i ledgeren — ryddet bort, eller fra en annen maskin"]);
    const unconfigured = payload({ sessions: [chip({ id: "u", unresolved: true })] });
    expect(titles(provLineHtml(unconfigured, {}, "no"))).toEqual(["session: ○ en agentøkt som skrev siden · ikke slått opp — ingen claude-usage på denne maskinen"]);
    expect(titles(provLineHtml(unconfigured, {}, "en"))).toEqual(["session: ○ an agent session that wrote this page · not looked up — no claude-usage on this host"]);
    expect(no.join("\n")).not.toMatch(/session that|dashed|merged pull|more event|a merge|not in the ledger/);
  });

  test("en mark titles are unchanged", () => {
    const en = titles(provLineHtml(many, {}, "en"));
    expect(en[0]).toBe("session: ○ an agent session that wrote this page · 11-30 → 12-02 · Build — $1.00");
    expect(en).toContain("ghost: ○ dashed: a session linked by the ledger, not stamped on this page · g — $2.00");
    expect(en).toContain("merge: ▪ a merged pull request · merged o/r #553");
    expect(en).toContain("merge: ▪ a merged pull request · merged a merge");
    expect(en.at(-1)).toBe("more: 5 more events — open the line to see them");
    const one = payload({ sessions: [chip({ id: "m", missing: true })], ledger: asked });
    expect(titles(provLineHtml(one, {}, "en"))).toEqual(["session: ○ an agent session that wrote this page · not in the ledger — reaped, or from another host"]);
  });
});
