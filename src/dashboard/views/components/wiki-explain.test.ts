import { test, expect, describe } from "bun:test";
import {
  buildExplainUrl,
  explainLabel,
  explainSelectionFromLabel,
  factcheckLabel,
  buildFactcheckUrl,
  applyToolLogEvent,
  toolLogRowLabel,
  type ToolLogRow,
  EXPLAIN_LABEL_CHARS,
  EXPLAIN_SEL_MAX,
} from "./wiki-explain.ts";

test("explainSelectionFromLabel takes the label back apart", () => {
  // The label is the ONLY form of an Explain turn's question the client keeps (the
  // real question is built server-side from `sel`), so anything escalating such a
  // turn into chat has to unwrap it — see `composeDeclineQuestion`.
  expect(explainSelectionFromLabel(explainLabel("coverage gate"))).toBe("coverage gate");
  // The truncating ellipsis is KEPT: it is honest about the passage being a slice.
  const long = explainLabel("x".repeat(EXPLAIN_LABEL_CHARS + 20));
  expect(explainSelectionFromLabel(long)).toBe("x".repeat(EXPLAIN_LABEL_CHARS) + "\u2026");
});

test("explainSelectionFromLabel returns null for anything that isn't one", () => {
  expect(explainSelectionFromLabel("How does the gardener cluster?")).toBeNull();
  expect(explainSelectionFromLabel(factcheckLabel("", "Some Page"))).toBeNull();
  expect(explainSelectionFromLabel('Explain: "')).toBeNull(); // not even a closed label
  expect(explainSelectionFromLabel(explainLabel("   "))).toBeNull(); // empty selection
  expect(explainSelectionFromLabel("")).toBeNull();
});

test("buildExplainUrl includes sel + page, omits empty optional params", () => {
  const url = buildExplainUrl({ sel: "hello world", page: "concepts/foo" });
  expect(url).toBe(
    "/api/wiki/explain?sel=hello%20world&page=concepts%2Ffoo",
  );
});

test("buildExplainUrl appends wiki/ctx/history when present", () => {
  const url = buildExplainUrl({
    sel: "a b",
    page: "p",
    wiki: "mimir",
    ctx: "Some Heading",
    history: '[{"q":"x"}]',
  });
  expect(url).toContain("sel=a%20b");
  expect(url).toContain("&page=p");
  expect(url).toContain("&wiki=mimir");
  expect(url).toContain("&ctx=Some%20Heading");
  expect(url).toContain("&history=%5B%7B%22q%22%3A%22x%22%7D%5D");
});

test("buildExplainUrl never bisects a surrogate pair at the cap boundary", () => {
  // An emoji straddling the UTF-16 cap must not leave a lone surrogate
  // (encodeURIComponent throws on one).
  const sel = "y".repeat(EXPLAIN_SEL_MAX - 1) + "😀" + "z".repeat(200);
  const url = buildExplainUrl({ sel, page: "p" });
  const encoded = url.slice("/api/wiki/explain?sel=".length, url.indexOf("&page="));
  const decoded = decodeURIComponent(encoded);
  expect(decoded.startsWith("y".repeat(EXPLAIN_SEL_MAX - 1))).toBe(true);
  expect(decoded).not.toContain("�");
});

test("buildFactcheckUrl sel mode includes page/mode/sel/ctx, article mode omits sel", () => {
  const sel = buildFactcheckUrl({ mode: "sel", page: "concepts/foo", sel: "a b", wiki: "mimir", ctx: "H" });
  expect(sel).toContain("page=concepts%2Ffoo");
  expect(sel).toContain("&mode=sel");
  expect(sel).toContain("&sel=a%20b");
  expect(sel).toContain("&ctx=H");
  expect(sel).toContain("&wiki=mimir");

  const article = buildFactcheckUrl({ mode: "article", page: "p", wiki: "mimir" });
  expect(article).toContain("&mode=article");
  expect(article).not.toContain("sel=");
  expect(article).not.toContain("ctx=");
  expect(article).toContain("&wiki=mimir");
});

describe("relPath rides every page-scoped URL", () => {
  // The measured bug: on mimir, open `projects/yggdrasil/architecture.md`, press
  // fact-check → ➕, and the callout is WRITTEN into
  // `projects/claude-hivemind/architecture.md` — `index.resolve("architecture")`
  // is first-registration-wins on the stem. Every one of these URLs feeds a route
  // that resolves a page; the relPath is the only key that names one.
  test("buildExplainUrl carries relPath beside the name", () => {
    const url = buildExplainUrl({
      sel: "some passage",
      page: "architecture",
      relPath: "projects/yggdrasil/architecture.md",
      wiki: "mimir",
    });
    expect(url).toContain("relPath=projects%2Fyggdrasil%2Farchitecture.md");
    expect(url).toContain("page=architecture"); // the name stays, as the fallback
  });

  test("buildFactcheckUrl carries it in BOTH modes", () => {
    const article = buildFactcheckUrl({
      mode: "article",
      page: "architecture",
      relPath: "projects/yggdrasil/architecture.md",
      wiki: "mimir",
    });
    expect(article).toContain("relPath=projects%2Fyggdrasil%2Farchitecture.md");
    const sel = buildFactcheckUrl({
      mode: "sel",
      page: "architecture",
      relPath: "projects/yggdrasil/architecture.md",
      sel: "ships 4M",
    });
    expect(sel).toContain("relPath=projects%2Fyggdrasil%2Farchitecture.md");
  });
});
