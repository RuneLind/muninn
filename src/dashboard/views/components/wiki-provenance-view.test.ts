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
