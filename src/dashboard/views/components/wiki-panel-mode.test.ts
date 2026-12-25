import { expect, test } from "bun:test";
import { renderWikiPage } from "../wiki-page.ts";
import { WIKI_PANEL_CLASS, wikiPanelScript, wikiPanelStyles } from "./wiki-panel-mode.ts";
import { WIKI_READ_SLICE_HIDDEN_SELECTOR } from "./wiki-read-slice.ts";

test("only a panel has the switch that stops the writes, and it stands before every other script", async () => {
  const [plain, panel] = await Promise.all([renderWikiPage({ selected: "library" }), renderWikiPage({ selected: "library", panel: true })]);
  expect(plain).not.toContain(wikiPanelScript());
  expect(plain).not.toContain(WIKI_PANEL_CLASS);
  expect(panel).toContain(`<body class="${WIKI_PANEL_CLASS}">`);
  expect(panel.indexOf("<script")).toBe(panel.indexOf(`<script>${wikiPanelScript()}`));
});

test("every control that writes, asks a model or starts a chat is hidden in a panel", () => {
  const hidden = wikiPanelStyles().split("}").filter((r) => r.includes("display: none !important")).flatMap((r) => r.split("{")[0]!.split(",").map((s) => s.trim()));
  const shown = [...WIKI_READ_SLICE_HIDDEN_SELECTOR.split(","), "[data-key-trace]"].filter((s) => !hidden.includes(`body.${WIKI_PANEL_CLASS} ${s.trim()}`));
  expect(shown).toEqual([]);
});
