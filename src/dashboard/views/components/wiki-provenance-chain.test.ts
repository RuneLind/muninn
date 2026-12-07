/**
 * The chain: the one line under a page title and what it opens into.
 *
 * Three pure layers, each tested where it decides something:
 *
 *  - `chainEvents` — the ORDER. Sessions and merges are one spine sorted by
 *    date, and a dateless event has exactly one defined position (last, in the
 *    page's own `sessions:` order) rather than wherever a comparator happened to
 *    leave it.
 *  - `provLineHtml` — the collapsed line: one sentence (the eight-state family
 *    `costLine` already owns) plus one mark per event, rings before squares.
 *  - `chainHtml` — the rows. A merge row is rendered from the merge's `url`
 *    because the ledger's `repo` is a CHECKOUT PATH, and a row whose repo
 *    `repoUrls` does not name renders unlinked rather than guessing a
 *    coordinate.
 *
 * Times are formatted in an EXPLICIT zone here. The renderer's runtime default
 * is the viewer's own zone, which would make every assertion on an hour a
 * function of the machine the suite runs on — green in Oslo, red on a UTC CI
 * runner.
 */

import { describe, expect, test } from "bun:test";
import {
  CHAIN_ID,
  chainEvents,
  chainHtml,
  fmtChainStamp,
  MARKS_MAX,
  MERGE_UNCONFIRMED_COPY,
  MERGES_PARTIAL_NOTE,
  MERGES_UNREACHABLE_NOTE,
  mergesCutNote,
  provLineHtml,
  provStripHtml,
  railListHtml,
} from "./wiki-provenance-view.ts";
import { LINKS_NOT_ASKED } from "../../../wiki/provenance.ts";
import type {
  ProvenanceMerge,
  ProvenancePayload,
  ProvenanceSessionChip,
} from "../../../wiki/provenance.ts";

const UTC = { timeZone: "UTC" } as const;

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

function merge(over: Partial<ProvenanceMerge> = {}): ProvenanceMerge {
  return {
    sessionId: "abc",
    repo: "/Users/rune/source/private/muninn",
    prNumber: 553,
    url: "https://github.com/RuneLind/muninn/pull/553",
    subject: null,
    mergedAt: "2026-09-16T10:30:00.000Z",
    mergeOk: true,
    gate: null,
    preStandardization: false,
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
    ledger: { asked: true, reachable: true, partial: false, configured: true },
    mergesLedger: { asked: true, reachable: true, partial: false, truncated: false },
    ...over,
  };
}

/** A priced session, a bare one and two merges — the mixed dated/dateless
 *  fixture every ordering assertion below reads. */
function mixed(): ProvenancePayload {
  return payload({
    sessions: [
      // Dated, and the LATER of the two — so a comparator that kept input order
      // renders it first and fails.
      chip({ id: "second", first: "2026-09-15T20:22:00.000Z", last: "2026-09-16T07:12:00.000Z", cost: 35.7 }),
      // Dateless: the shape fixture's `missing` chip, and the damaged-ref
      // spec's `invalid` one, both land here.
      chip({ id: "bare-a", missing: true }),
      chip({ id: "first", first: "2026-09-15T18:10:00.000Z", cost: 50.95 }),
      chip({ id: "bare-b", invalid: true }),
    ],
    merges: [
      merge({ sessionId: "second", prNumber: 553, mergedAt: "2026-09-16T06:00:00.000Z" }),
      merge({ sessionId: "second", prNumber: 552, mergedAt: "2026-09-15T20:55:00.000Z" }),
    ],
    // What `costOfSessions` would have summed over the two priced chips.
    totalCost: 86.65,
    costedSessions: 2,
  });
}

/**
 * The chain's rows in order, each named the way the reader sees it: a session by
 * the id in its `<code>`, a merge by the text of its PR element.
 *
 * Split on the row class rather than matched with one pattern, so a row that
 * renders NEITHER (the shape a missing final `else` used to produce) shows up as
 * an empty string instead of vanishing from the list.
 */
function rowLabels(html: string): string[] {
  return html
    .split(`<div class="wiki-chain-row`)
    .slice(1)
    .map((row) => {
      const id = /<code class="wiki-chain-id">([^<]*)<\/code>/.exec(row);
      if (id) return id[1]!;
      const pr = /<(?:a|span) class="wiki-chain-pr"[^>]*>([^<]*)</.exec(row);
      return pr ? pr[1]! : "";
    });
}

describe("chainHtml", () => {

  test("every ledger-supplied string is escaped", () => {
    const html = chainHtml(
      payload({
        sessions: [chip({ id: "a", title: `<img src=x onerror=1>`, host: `<b>`, cost: 1 })],
        merges: [merge({ url: `https://x/"><img src=y>`, repo: `<svg>` })],
      }),
      UTC,
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<svg>");
    expect(html).not.toContain("<b>");
  });
});

describe("row cosmetics", () => {

  test("a url that is not a github pull request is never turned into a link", () => {
    // A REGRESSION GUARD, green before this round: `mergeCoordinate` matched
    // github.com only, and nothing proved it — mutating the pattern to accept
    // any url left the file green.
    const html = chainHtml(
      payload({ merges: [merge({ url: "https://gitlab.com/acme/widget/-/merge_requests/9" })] }),
      UTC,
    );
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("gitlab.com");
    expect(html).toContain("#553");
  });
});
