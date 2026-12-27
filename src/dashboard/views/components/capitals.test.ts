/**
 * Labels, table heads and marks are written as words. `text-transform: uppercase`
 * and small capitals are left on the pages below, each with how often. The list
 * only gets shorter: a file with fewer needs its number lowered here, one with
 * more is refused.
 */
import { join } from "node:path";
import { expect, test } from "bun:test";

const LEFT: Record<string, number> = {
  "benchmark/shared.ts": 16,
  "components/discover-page.ts": 4,
  "components/factcheck-conf-chip-styles.ts": 1,
  "components/mcp-server-panel.ts": 1,
  "components/mcp-tool-detail.ts": 1,
  "components/mcp-tool-results.ts": 1,
  "components/sum-article-library.ts": 2,
  "components/sum-candidates.ts": 1,
  "components/sum-latest-rail.ts": 1,
  "components/sum-outcomes.ts": 2,
  "components/sum-shelf.ts": 1,
  "components/sum-stats.ts": 1,
  "components/theme-lab.ts": 1,
  "components/wiki-discuss-tab-view.ts": 2,
  "components/wiki-find-view.ts": 1,
  "components/wiki-key-sheet.ts": 1,
  "components/wiki-key-trace-model.ts": 1,
  "components/wiki-page-marks.ts": 1,
  "components/wiki-quiz.ts": 5,
  "components/wiki-selection-menu-model.ts": 1,
  "components/wiki-stale-tab.ts": 2,
  "graph-page.ts": 1,
  "jira-page.ts": 2,
  "research-page.ts": 2,
  "shared-styles.ts": 1,
  "summaries-prompts-page.ts": 3,
  "wiki-board-page.ts": 2,
  "wiki-page.ts": 28,
};

const VIEWS = join(import.meta.dir, "..");

test("no more capitals than there were", async () => {
  const found: Record<string, number> = {};
  for await (const file of new Bun.Glob("**/*.ts").scan(VIEWS)) {
    if (file.endsWith(".test.ts")) continue;
    const n = (await Bun.file(join(VIEWS, file)).text()).match(/text-transform\s*:\s*uppercase|font-variant(-caps)?\s*:[^;]*small-caps/g)?.length;
    if (n) found[file] = n;
  }
  expect(found).toEqual(LEFT);
});
