import { describe, expect, test } from "bun:test";
import {
  JE_BTN_ATTR,
  JE_CANCEL_BUSY_TITLE,
  JE_DEFAULT_DEPTH,
  JE_DRAFTING_ATTR,
  JE_DRAFTING_MESSAGE,
  initialJiraEntryState,
  jiraEntryButtonHtml,
  jiraEntryCanSubmit,
  jiraEntryDraftBody,
  jiraEntryDraftingHtml,
  jiraEntryFallbackMessage,
  jiraEntryOutcome,
  jiraEntryPanelHtml,
  jiraEntryVisible,
} from "./jira-entry-pure.ts";
import { JIRA_EXTRA_MAX } from "../../../jira/wire.ts";

const THREAD = "8f2b2f2e-0000-4000-8000-000000000001";

describe("markup", () => {
  test("the button stamps its thread and escapes it", () => {
    const html = jiraEntryButtonHtml('x"><script>');
    expect(html).toContain("Lag Jira-sak");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&quot;");
  });

  test("the reader's steer is escaped back into the field", () => {
    const html = jiraEntryPanelHtml({
      ...initialJiraEntryState(),
      loading: false,
      template: "bug",
      extra: '"><img onerror=x>',
    });
    expect(html).not.toContain("<img");
    expect(html).toContain("&quot;&gt;&lt;img");
  });
});

describe("jiraEntryOutcome", () => {
  for (const [what, status, error, message] of [
    ["a deleted thread is told in the panel's own words", 404, "ukjent samtale", "Samtalen finnes ikke lenger."],
    ["another refusal keeps the server's words", 400, 'ukjent mal "x"', 'ukjent mal "x"'],
  ] as const) {
    test(what, () => expect(jiraEntryOutcome(status, { error })).toEqual({ ok: false, message }));
  }
});

/**
 * The placeholder that stands between the 200 and the card.
 *
 * Keyed on the DRAFT id because the card lands under a different bubble — the
 * new turn's — so `attachJiraCard` cannot remove it by position.
 */
describe("jiraEntryDraftingHtml", () => {

  test("escapes the id — it is echoed into an attribute", () => {
    expect(jiraEntryDraftingHtml('"><img onerror=x>')).not.toContain("<img");
  });
});
