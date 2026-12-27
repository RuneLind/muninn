import { describe, expect, test } from "bun:test";
import { renderWikiHtml } from "../wiki/render.ts";
import { checkPageText } from "../wiki/lint.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatEmailHtml } from "./email-format.ts";
import { PEEK_STRIP_SELECTOR } from "../dashboard/views/components/wiki-ref-links.ts";
import { readCaseBoardView } from "./component-spec.ts";

import { READER_ONLY_ATTR } from "./reader-lens.ts";
import type { PageFileResult } from "./query-block.ts";

// Invented cases only: a lending library.

const YAML = [
  "- {id: LIB-101, status: hold, kort: Waits for a Renewal}",
  "- {id: LIB-102, status: ok, note: 'Returned · **back on the shelf**'}",
  "- {id: LIB-103, status: hold}",
  "- {id: LIB-104, status: lost}",
  "- {id: LIB-105, status: none}",
  "",
].join("\n");

const files = (text = YAML) => new Map<string, PageFileResult>([["cases.yaml", { ok: true, text }]]);
const reader = (md: string, text?: string) => renderWikiHtml(md, () => undefined, { views: true, files: files(text) });
const dotsOf = (html: string) => [...html.matchAll(/<button type="button" class="cb-dot cb-dot-(\w+)"[^>]*aria-label="([^"]*)"[^>]*data-cb-say="([^"]*)"/g)].map((m) => [m[1], m[2], m[3]]);
const DOTS = '<CaseBoard src="cases.yaml" view="dots" />';

describe("view=", () => {
  test.each([
    ["dots", "dots", false],
    ["rows", "rows", false],
    [undefined, "rows", false],
    ["Dots", "rows", true],
    ["squares", "rows", true],
  ])("%s reads as %s", (raw, value, fellBack) => {
    const r = readCaseBoardView(raw);
    expect(r.value).toBe(value as "rows" | "dots");
    expect(r.fellBack === true).toBe(fellBack);
  });

  test("lint names a view it does not read", () => {
    const findings = checkPageText({ relPath: "plans/c.mdx" }, '<CaseBoard src="cases.yaml" view="Dots" />\n', []).filter((f) => f.check === "component-value");
    expect(findings.map((f) => [f.line, f.message])).toEqual([[1, 'CaseBoard view="Dots" renders as rows, not dots']]);
  });
});

describe("the squares", () => {
  const html = reader(DOTS);

  test("a kort is escaped text", () => {
    const html = reader(DOTS, '- {id: LIB-1, status: wait, kort: "a < b & \\"c\\""}\n');
    expect(dotsOf(html)).toEqual([["wait", "LIB-1: wait", 'LIB-1 — wait: a &lt; b &amp; &quot;c&quot;']]);
  });
});

describe("a label's links and signs", () => {
  const labelled = (label: string) => dotsOf(reader(`<CaseBoard src="cases.yaml" view="dots" labels="hold:${label}" />`))[1];

  test("a name, a title and the spoken line hold their words", () => {
    const html = reader('<CaseBoard src="cases.yaml" view="dots" labels="hold:**on hold** &amp; `kept` by [[Renewals|the rules]],ok:see [[Returns]]" />');
    expect(dotsOf(html)).toEqual([
      ["hold", "LIB-101: on hold &amp; kept by the rules", "LIB-101 — on hold &amp; kept by the rules: Waits for a Renewal"],
      ["hold", "LIB-103: on hold &amp; kept by the rules", "LIB-103 — on hold &amp; kept by the rules"],
      ["none", "LIB-105: none", "LIB-105 — none"],
      ["ok", "LIB-102: see Returns", "LIB-102 — see Returns: back on the shelf"],
      ["unknown", "LIB-104: unknown", "LIB-104 — unknown"],
    ]);
    expect([...html.matchAll(/title="(LIB-101[^"]*)"/g)].map((m) => m[1])).toEqual(["LIB-101: on hold &amp; kept by the rules"]);
  });
  test.each(["held  back", "2*3 or user_id", "<14 and >3", "R & D", "50% (max.)", "D7 – «på vent»", "ventet > 14 dager", "a/b.ts", "#4"])("a label without them stands as written: %s", (label) => {
    const said = label.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    expect(labelled(label)).toEqual(["hold", `LIB-103: ${said}`, `LIB-103 — ${said}`]);
  });
});

describe("edge cases", () => {
  test("an empty board, a missing src and a broken file draw no squares", () => {
    expect(reader(DOTS, "[]\n")).not.toContain("cb-dots");
    expect(reader('<CaseBoard view="dots" />')).not.toContain("cb-dots");
    expect(reader(DOTS, "- id: a\n  status: [\n")).not.toContain("cb-dots");
  });

  test("inside a Fold, and a fenced fake draws nothing", () => {
    expect(reader(`<Fold title="Cases">\n\n${DOTS}\n\n</Fold>\n`)).toContain('class="cb-dots"');
    expect(reader("```\n" + DOTS + "\n```\n")).not.toContain('class="cb-dots"');
  });
});

describe("off the reader a dots board is its rows", () => {
  const rows = '<CaseBoard src="cases.yaml" />';
  const surfaces: [string, (s: string) => string][] = [
    ["web chat", (s) => formatWebHtml(s, { files: files() })],
    ["web with views and no renderer", (s) => formatWebHtml(s, { views: true, files: files() })],
    ["the reader without views", (s) => renderWikiHtml(s, () => undefined, { files: files() })],
    ["telegram", formatTelegramHtml],
    ["slack", formatSlackMrkdwn],
    ["email", formatEmailHtml],
  ];
  for (const [name, fmt] of surfaces) {
    test(`${name} is byte for byte the rows`, () => {
      expect(fmt(DOTS)).toBe(fmt(rows));
    });
  }
});
