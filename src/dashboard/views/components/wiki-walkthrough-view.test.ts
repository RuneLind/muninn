import { describe, test, expect } from "bun:test";
import {
  chooseAnswer,
  errorKindOf,
  headingIdentities,
  initialPanelState,
  parseDonePayload,
  walkthroughPanelHtml,
} from "./wiki-walkthrough-view.ts";

const DONE = {
  heading: "Setup",
  steps: [{ title: "Install", text: "Explains <b>it</b>.", quote: "Run bun install." }],
  quiz: [{ question: "Which tool?", choices: ["npm", "bun"], answer: 1, quote: "Run bun install." }],
  dropped: [{ kind: "step", reason: "quote_not_in_section" }],
};

describe("the panel state", () => {

  test("ready renders the steps escaped, with the quote and the dropped note", () => {
    const s = initialPanelState("a.md", { heading: "Setup", ordinal: 0, count: 1 });
    s.phase = "ready";
    s.result = parseDonePayload(DONE)!;
    const html = walkthroughPanelHtml(s);
    expect(html).toContain("Explains &lt;b&gt;it&lt;/b&gt;.");
    expect(html).toContain('<blockquote class="wiki-wt-quote">Run bun install.</blockquote>');
    expect(html).toContain("1 item was left out");
    expect(html).toContain("Check yourself");
  });
});
