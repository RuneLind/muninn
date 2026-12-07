import { describe, expect, test } from "bun:test";
import {
  JCARD_ATTR,
  JCARD_COPY_ATTR,
  JCARD_GAVE_UP_MESSAGE,
  JCARD_NOTICE_ID,
  JCARD_PENDING_MESSAGE,
  JCARD_RETRY_HINT,
  JCARD_SAVE_ATTR,
  jiraCardArchiveUrl,
  jiraCardBadges,
  jiraCardHtml,
  jiraCardNoticeHtml,
  jiraCardPollExpired,
  jiraCardSaveFailedMessage,
  jiraCardShouldPoll,
  jiraCardSignature,
  type JiraCardView,
} from "./jira-card-pure.ts";
import { JIRA_POLL_MAX_MS } from "../../../jira/wire.ts";

/**
 * The card's decisions, without a browser.
 *
 * Synthetic keys throughout (`ABC-123`) — muninn is a public repo, so no fixture
 * here may carry real corpus text.
 */
const READY: JiraCardView = {
  draftId: "d-1",
  status: "ready",
  template: "bug",
  depth: "skisse",
  markdown: "## Problem\nNoe er galt.\n\n## Referanser\n- [ABC-123](https://example.test/browse/ABC-123)",
  keyVerdicts: [{ key: "ABC-123", state: "verified" }],
  markdownFlags: [],
  savedAt: null,
  error: null,
  messageId: "m-1",
};

describe("jiraCardShouldPoll — the LOOP is gated, the read is not", () => {
  test("a generating row keeps polling", () => {
    expect(jiraCardShouldPoll({ status: "generating", messageId: "m-1" })).toBe(true);
  });

  test("a settled row with a message is DONE", () => {
    expect(jiraCardShouldPoll({ status: "ready", messageId: "m-1" })).toBe(false);
    expect(jiraCardShouldPoll({ status: "failed", messageId: "m-1" })).toBe(false);
  });

  test("a READY row with no message keeps polling — the stamp lands just after the turn", () => {
    expect(jiraCardShouldPoll({ status: "ready", messageId: null })).toBe(true);
  });

  test("a FAILED row is done even with no message — nothing is running to stamp one", () => {
    // The row is terminal, so the loop had nothing to wait for: it re-read the
    // same answer every 2.5 s for thirteen minutes, and started over on every
    // thread load. The thread-level notice reports it on the first read.
    expect(jiraCardShouldPoll({ status: "failed", messageId: null })).toBe(false);
  });
});

describe("jiraCardPollExpired", () => {
  test("gives up at the server's own ceiling, not before", () => {
    const t0 = 1_000_000;
    expect(jiraCardPollExpired(t0, t0 + JIRA_POLL_MAX_MS - 1, JIRA_POLL_MAX_MS)).toBe(false);
    expect(jiraCardPollExpired(t0, t0 + JIRA_POLL_MAX_MS, JIRA_POLL_MAX_MS)).toBe(true);
  });
});

describe("jiraCardHtml — ready", () => {

  test("everything the server supplies is escaped", () => {
    const html = jiraCardHtml(
      { ...READY, draftId: '"><img onerror=x>', template: "<script>" },
      { message: "<b>x</b>" },
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>x</b>");
  });
});

describe("jiraCardNoticeHtml", () => {

  test("the id is escaped — it is echoed into an href and a label", () => {
    expect(jiraCardNoticeHtml([{ draftId: '"><img onerror=x>', reason: "unmapped" }])).not.toContain("<img");
  });
});
