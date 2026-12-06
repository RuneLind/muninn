import { test, expect, describe } from "bun:test";
import { renderSlackMrkdwn } from "./slack-mrkdwn.ts";

describe("renderSlackMrkdwn", () => {

  test("escapes HTML in text", () => {
    const result = renderSlackMrkdwn("<script>alert(1)</script>");
    expect(result).not.toContain("<script>");
    expect(result).toContain("&lt;script&gt;");
  });

  test("escapes HTML in link URLs and labels", () => {
    const result = renderSlackMrkdwn('<https://example.com/a&b|A & "B">');
    expect(result).toContain("A &amp; &quot;B&quot;");
  });
});
