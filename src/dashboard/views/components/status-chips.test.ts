import { expect, test } from "bun:test";
import type { Platform } from "../../../types.ts";
import { SHARED_STYLES } from "../shared-styles.ts";
import { JOB_KINDS, statusChipsScript } from "./status-chips.ts";

/** The functions as a page gets them. */
const page = {} as Record<"kindChip" | "jobName" | "platformName", (stored?: string) => string>;
new Function("window", statusChipsScript())(page);
const { kindChip } = page;
const word = (kind?: string) => />([^<]*)</.exec(kindChip(kind))![1];

/** These stay in the grey of the mark: no rule may give them a ground. */
const GREY = ["chat", "research", "factcheck", "profile"];

test("every kind of job has a name of its own and a colour, but for four that are grey on purpose", () => {
  const names = Object.values(JOB_KINDS).map((k) => k.name);
  expect(new Set(names).size).toBe(names.length);
  for (const [kind, { name, cls }] of Object.entries(JOB_KINDS)) {
    expect(kindChip(kind)).toBe(`<span class="kind-chip ${cls}">${name}</span>`);
    expect(name).toMatch(/^[A-Z][a-z]+( [a-z]+)?$/);
    expect(new RegExp(`\\.${cls}[,\\s][^}]*\\{ background: `).test(SHARED_STYLES), kind).toBe(!GREY.includes(kind));
  }
});

test("a kind nobody has named here is written as a word, with no colour", () => {
  expect(kindChip("night_watch")).toBe('<span class="kind-chip ">Night watch</span>');
  expect(word("constructor")).toBe("Constructor");
  expect(word("<b>")).toBe("&lt;b&gt;");
  expect([word(), word("")]).toEqual(["Chat", "Chat"]);
});

test("a job with no name of its own is called by its kind, never «Run»", () => {
  const longer: Record<string, string> = { digest: "Wiki digest", decision_triage: "Decision triage", summary_compare: "Summary compare" };
  for (const [kind, { name }] of Object.entries(JOB_KINDS)) expect(page.jobName(kind)).toBe(longer[kind] ?? name);
  expect([page.jobName(), page.jobName("night_watch")]).toEqual(["Chat", "Night watch"]);
});

test("where someone writes from is a word, also for a name that is no longer stored", () => {
  const words: Record<Platform, string> = {
    telegram: "Telegram", web: "Web", slack_dm: "Slack DM", slack_channel: "Slack channel",
    slack_assistant: "Slack assistant", slack_unknown: "Slack", entra: "Entra",
  };
  for (const [stored, name] of Object.entries({ ...words, slack_channel_listen: "Slack channel listen", constructor: "Constructor" })) expect(page.platformName(stored)).toBe(name);
});
