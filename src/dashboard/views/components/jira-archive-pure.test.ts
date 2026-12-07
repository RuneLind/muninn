/**
 * The `/jira` ARCHIVE's pure half.
 *
 * Three groups matter here, and the first two are carried over from the deleted
 * `jira-composer-pure.test.ts` because the logic moved rather than changed:
 *
 *   1. `jiraCoverageNotice` — the PAIR rule. `retrieval_coverage` is historical
 *      data on rows this page renders and `toView` casts the stored string
 *      unchecked, so all FOUR readings have to render, and a derived `no_hits`
 *      has to be told apart from a reader who switched every source off.
 *   2. the key/flag chips, whose three states are the point of the verification.
 *   3. the archive's own markup: which rows link where, what the saved/all
 *      toggle does, and the four things a thread draft renders differently.
 *
 * Every key and every sentence here is SYNTHETIC (`MELOSYS-1`, `ARK-2`) — muninn
 * is a public repo.
 */

import { describe, expect, test } from "bun:test";
import {
  JA_COPY_ID,
  JA_COPY_LABEL,
  JA_PREVIEW_ID,
  JA_RAW_ID,
  JA_FAILED_HEADING,
  JA_UNTITLED,
  deriveDraftHeading,
  jiraDraftHasControls,
  depthLabel,
  formatArchiveTime,
  jiraArchiveListHtml,
  jiraArchiveMissingHtml,
  jiraArchiveRowHtml,
  jiraBackLinkHtml,
  jiraChatUrl,
  jiraCoverageNotice,
  jiraDraftViewHtml,
  keyVerdictChip,
  markdownFlagLine,
  parseArchiveAll,
  safeExternalHref,
  threadDraftLabel,
} from "./jira-archive-pure.ts";
import {
  JIRA_ALL_EXCLUDED_MESSAGE,
  JIRA_LOW_CONFIDENCE_MESSAGE,
  JIRA_NO_HITS_MESSAGE,
  JIRA_UNREACHABLE_MESSAGE,
  jiraArchiveUrl,
  jiraDraftUrl,
  type JiraDraftListRow,
  type JiraDraftView,
} from "../../../jira/wire.ts";

function row(over: Partial<JiraDraftListRow> = {}): JiraDraftListRow {
  return {
    draftId: "11111111-1111-4111-8111-111111111111",
    bot: "melosys",
    source: "notes",
    template: "bug",
    depth: "skisse",
    status: "ready",
    title: "Feil i beregning av avgift",
    retrievalCoverage: "answer",
    coverage: "answer",
    threadId: null,
    threadName: null,
    savedAt: 1_700_000_000_000,
    createdAt: 1_699_999_000_000,
    ...over,
  };
}

function draft(over: Partial<JiraDraftView> = {}): JiraDraftView {
  return {
    draftId: "22222222-2222-4222-8222-222222222222",
    bot: "melosys",
    status: "ready",
    template: "bug",
    depth: "full",
    notes: "råmateriale fra et møte",
    extra: "",
    markdown: "# Feil i beregning\n\nNoe er galt.\n\n## Referanser\n\n[MELOSYS-1](https://example.test/browse/MELOSYS-1)",
    citations: [],
    excludeDocIds: [],
    keyVerdicts: [],
    markdownFlags: [],
    retrievalCoverage: "answer",
    coverage: "answer",
    retrievalQuestion: "hva er galt",
    error: null,
    source: "notes",
    threadId: null,
    threadName: null,
    threadUserId: null,
    messageId: null,
    savedAt: null,
    createdAt: 1_699_999_000_000,
    updatedAt: 1_699_999_500_000,
    ...over,
  };
}

describe("jiraCoverageNotice — the pair, not the derived verdict", () => {
  test("a grounded draft says nothing", () => {
    expect(jiraCoverageNotice("answer", "answer")).toBeNull();
  });

  test("retrieval found nothing ⇒ the corpus sentence", () => {
    expect(jiraCoverageNotice("no_hits", "no_hits")).toEqual({
      tone: "bad",
      text: JIRA_NO_HITS_MESSAGE,
    });
  });

  test("retrieval found hits the reader switched all off ⇒ the all-excluded sentence", () => {
    // The whole reason both halves ride the payload: this row's derived verdict
    // is `no_hits`, and saying jira-issues covered nothing would be a lie about
    // the corpus.
    expect(jiraCoverageNotice("answer", "no_hits")).toEqual({
      tone: "bad",
      text: JIRA_ALL_EXCLUDED_MESSAGE,
    });
  });

  test("weakly grounded ⇒ the low-confidence sentence, warn not bad", () => {
    expect(jiraCoverageNotice("low_confidence", "low_confidence")).toEqual({
      tone: "warn",
      text: JIRA_LOW_CONFIDENCE_MESSAGE,
    });
  });

  test("unreachable wins over everything, from either half", () => {
    expect(jiraCoverageNotice("unreachable", "unreachable")?.text).toBe(JIRA_UNREACHABLE_MESSAGE);
    // The stored half alone is enough: `effectiveCoverage` passes it through, but
    // a hand-edited or partially-migrated row must not degrade to `no_hits`.
    expect(jiraCoverageNotice("unreachable", "no_hits")?.text).toBe(JIRA_UNREACHABLE_MESSAGE);
  });

  test("a null verdict (retrieval never landed) renders nothing", () => {
    expect(jiraCoverageNotice(null, null)).toBeNull();
  });

  test("a THREAD draft suppresses the corpus sentence and nothing else", () => {
    // The corpus sentence names the three collections a `?q=` search covered —
    // a statement only the notes path can make.
    expect(jiraCoverageNotice("no_hits", "no_hits", "thread")).toBeNull();
    expect(jiraCoverageNotice("answer", "no_hits", "thread")?.text).toBe(JIRA_ALL_EXCLUDED_MESSAGE);
    expect(jiraCoverageNotice("unreachable", "unreachable", "thread")?.text).toBe(
      JIRA_UNREACHABLE_MESSAGE,
    );
    expect(jiraCoverageNotice("low_confidence", "low_confidence", "thread")?.text).toBe(
      JIRA_LOW_CONFIDENCE_MESSAGE,
    );
  });
});

describe("urls", () => {

  test("only http(s) survives as an external href", () => {
    expect(safeExternalHref("https://example.test/x")).toBe("https://example.test/x");
    expect(safeExternalHref("javascript:alert(1)")).toBeUndefined();
    expect(safeExternalHref(undefined)).toBeUndefined();
  });
});

describe("a failed draft never offers text it will not show", () => {
  test("stored markdown does not resurrect the preview, the switch or the copy", () => {
    // `failJiraDraft` leaves `markdown` alone, so a failed REGENERATE carries the
    // previous turn's text. Rendering it under a "Genereringen feilet" banner
    // offers a draft the run did not produce — and Kopier would copy it.
    const html = jiraDraftViewHtml(
      draft({ status: "failed", markdown: "# Forrige forsøk\n\ntekst", error: "modellen svarte ikke" }),
      "<h2>Forrige forsøk</h2>",
    );
    expect(html).toContain("Genereringen feilet");
    expect(html).not.toContain(`id="${JA_COPY_ID}"`);
    expect(html).not.toContain(`id="${JA_PREVIEW_ID}"`);
    expect(html).not.toContain(`id="${JA_RAW_ID}"`);
    expect(html).not.toContain("<h2>Forrige forsøk</h2>");
    expect(html).not.toContain("Forhåndsvisning");
  });

  test("nor does it NAME the draft after the text it refuses to show", () => {
    // The heading is derived from the same retained markdown the body branch
    // just refused, so the page printed the previous turn's first sentence as an
    // `<h1>` directly above the line saying that text "vises ikke her".
    const failed = draft({
      status: "failed",
      markdown: "## Symptom\nSyntetisk forrige tekst",
      error: "modellen svarte ikke",
    });
    expect(deriveDraftHeading(failed)).toBe(JA_FAILED_HEADING);
    const html = jiraDraftViewHtml(failed, "");
    expect(html).not.toContain("Syntetisk forrige tekst");
    expect(html).toContain(`<h1 class="ja-title">${JA_FAILED_HEADING}</h1>`);
  });

  test("a failed draft carries no interactive target, so the page needs no bundle", () => {
    // One predicate, two consumers: the body branch below and the page that
    // decides whether to build and inline the switch/copy bundle at all.
    expect(jiraDraftHasControls(draft({ status: "failed", markdown: "# noe" }))).toBe(false);
    expect(jiraDraftHasControls(draft({ status: "generating", markdown: null }))).toBe(false);
    expect(jiraDraftHasControls(draft())).toBe(true);
  });
});

describe("an unparseable timestamp", () => {
  test("empties the stamp instead of taking the whole list down", () => {
    // `new Date(NaN).toISOString()` throws a RangeError, and the row is rendered
    // inside the page's try — one bad `created_at` took the archive to the
    // fallback.
    expect(() => jiraArchiveRowHtml(row({ createdAt: Number.NaN }))).not.toThrow();
    expect(jiraArchiveRowHtml(row({ createdAt: Number.NaN }))).not.toContain("datetime=");
    expect(() =>
      jiraDraftViewHtml(draft({ createdAt: Number.NaN, savedAt: Number.NaN }), ""),
    ).not.toThrow();
  });
});
