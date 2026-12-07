import { test, expect, describe } from "bun:test";
import { convertToTelegramHtml } from "./topic-commands.ts";

describe("convertToTelegramHtml", () => {

  test("escapes HTML entities before formatting", () => {
    expect(convertToTelegramHtml("*<script>*")).toBe(
      "<b>&lt;script&gt;</b>",
    );
  });

  test("escapes & < > in plain text", () => {
    expect(convertToTelegramHtml("a & b < c > d")).toBe(
      "a &amp; b &lt; c &gt; d",
    );
  });
});
