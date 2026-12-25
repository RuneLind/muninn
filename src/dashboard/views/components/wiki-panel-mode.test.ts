import { expect, test } from "bun:test";
import { renderWikiPage } from "../wiki-page.ts";
import { WIKI_PANEL_CLASS, wikiPanelScript } from "./wiki-panel-mode.ts";

test("only a panel has the switch that stops the writes, and it stands before every other script", async () => {
  const [plain, panel] = await Promise.all([renderWikiPage({ selected: "library" }), renderWikiPage({ selected: "library", panel: true })]);
  expect(plain).not.toContain(wikiPanelScript());
  expect(plain).not.toContain(WIKI_PANEL_CLASS);
  expect(panel).toContain(`<body class="${WIKI_PANEL_CLASS}">`);
  expect(panel.indexOf("<script")).toBe(panel.indexOf(`<script>${wikiPanelScript()}`));
});
