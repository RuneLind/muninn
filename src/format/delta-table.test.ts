import { test, expect, describe } from "bun:test";
import { parseBlocks, type Block } from "./markdown-ast.ts";
import { computeDelta, deltaGrid, parseDeltaAttrs, stripEmphasis } from "./delta-table.ts";
import { parseCellNumberParts, parseCellValue } from "./cell-number.ts";
import { QUERY_CSV_MAX_ROWS, type PageFileResult } from "./query-block.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatEmailHtml } from "./email-format.ts";

const files = (entries: Record<string, PageFileResult>) => new Map(Object.entries(entries));
const fromCsv = (csv: string, attrs = "") =>
  formatWebHtml(`<DeltaTable src="r/runs.csv"${attrs} />`, { files: files({ "r/runs.csv": { ok: true, text: csv } }) });

describe("DeltaTable on the web", () => {

  test("every file-derived string is escaped: headers, labels, cells, the delta header", () => {
    const html = fromCsv('"<h>",<a1>,"<b&2>"\n"<img src=x>",<1>,"2 <u>"\n7,<s>1</s>,"3"\n');
    expect(html).not.toMatch(/<h>|<a1>|<b&|<img|<1>|<u>|<s>/);
    expect(html).toContain('<th scope="col">&lt;h&gt;</th>');
    expect(html).toContain('<span class="dt-delta-runs">&lt;a1&gt; → &lt;b&amp;2&gt;</span>');
    expect(html).toContain('<th scope="row">&lt;img src=x&gt;</th><td class="dt-run">&lt;1&gt;</td><td class="dt-run">2 &lt;u&gt;</td>');
  });

  test("a pipe-table cell's raw HTML is escaped too", () => {
    const html = formatWebHtml('<DeltaTable>\n\n| <b>A</b> | x | y |\n|---|---|---|\n| <i>a</i> | 1 | 2 |\n\n</DeltaTable>');
    expect(html).not.toMatch(/<b>|<i>/);
    expect(html).toContain("&lt;i&gt;a&lt;/i&gt;");
  });
});

/** The delta cells of a rendered table, as `[class, text]` with tags dropped. */
const deltaCells = (html: string) =>
  [...html.matchAll(/<td class="(dt-delta[^"]*)"[^>]*>([\s\S]*?)<\/td>/g)].map((m) => [m[1]!, m[2]!.replace(/<[^>]+>/g, "")]);
const pipe = (rows: string[], attrs = "") =>
  formatWebHtml([`<DeltaTable${attrs}>`, "", ...rows, "", "</DeltaTable>"].join("\n"));

describe("fix round 1: counts and files", () => {

  test("a DeltaTable src must be a .csv", () => {
    const html = formatWebHtml('<DeltaTable src="cases.yaml" />', { files: files({ "cases.yaml": { ok: true, text: "- id: A\n" } }) });
    expect(html).toContain("File type not allowed: cases.yaml");
    expect(html).not.toContain("<table");
  });
});
