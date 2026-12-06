import { test, expect, describe } from "bun:test";
import {
  canGenerate,
  copyPayloadFor,
  promptIsEdited,
  shareBlockingError,
  shareCapError,
  shareConflictCopy,
  shareCopyOf,
  shareNavigationKey,
  shareDialogHtml,
  sharePromptError,
  shareRequestBody,
  shareResultHtml,
  shouldCloseShareDialog,
  slackLengthWarning,
  shareLangChipId,
  shareTabId,
  shareTargetOf,
  summaryShareTarget,
  summaryShareTargetScript,
  wikiShareTarget,
  SUMMARY_SHARE_COPY,
  WIKI_SHARE_COPY,
  SHARE_PRESET_RETRY_ID,
  SHARE_PROMPT_TOGGLE_ID,
  SHARE_TABS,
  type ShareDialogState,
  type SharePresetOption,
} from "./wiki-share-dialog.ts";
import { escJsonScript } from "./escape.ts";
import {
  SHARE_LANGS,
  SLACK_PASTE_MAX,
  SHARE_EXTRA_MAX,
  SHARE_PROMPT_OVERRIDE_MAX,
} from "../../../share/wire.ts";

const PRESETS: SharePresetOption[] = [
  { id: "default", label: "Default", content: "Summarize the source." },
  { id: "slack-dev-security", label: "Slack · dev + security", content: "Slack post prompt." },
];

function state(over: Partial<ShareDialogState> = {}): ShareDialogState {
  return {
    wiki: "mimir",
    page: "Wiki gardener",
    title: "Wiki gardener",
    presets: PRESETS,
    presetId: "default",
    lang: "en",
    prompt: "Summarize the source.",
    extra: "",
    promptOpen: false,
    running: false,
    streamed: "",
    result: null,
    tab: "slack",
    ...over,
  };
}

const RESULT = { markdown: "# Post\n\nBody.", slack: "*Post*\n\nBody.", mailHtml: "<h2>Post</h2>" };

/** `shareDialogHtml` takes `now` as a parameter — the pure half never reads the
 *  clock (the `wiki-filter.ts` rule). Fixed here so the 409 countdown is stable. */
const NOW = 1_000_000;
const html = (s: ShareDialogState, slackHtml = ""): string => shareDialogHtml(s, slackHtml, NOW);

describe("an EMPTIED prompt is refused, never a silent fall back to the preset", () => {
  // Blanking the textarea makes `promptIsEdited` true, so the POST carries
  // `promptOverride: ""` — which the route used to read as "no override" and run
  // the preset instruction while the screen showed an empty box.
  const blank = state({ prompt: "   " });

  test("it blocks Generate and says so", () => {
    expect(sharePromptError(blank)).toContain("empty");
    expect(shareBlockingError(blank)).toBe(sharePromptError(blank));
    expect(canGenerate(blank)).toBe(false);
    expect(html(blank)).toContain("The prompt is empty");
  });

  test("a cap error still wins the status line", () => {
    const both = state({ prompt: "", extra: "x".repeat(SHARE_EXTRA_MAX + 1) });
    expect(shareBlockingError(both)).toBe(shareCapError(both));
  });

  test("no preset resolved yet has its OWN copy, not this one", () => {
    expect(sharePromptError(state({ presetId: "gone", prompt: "" }))).toBeNull();
  });

  test("the result pane's Regenerate is disabled by the SAME derivation", () => {
    // `generate()` early-returns on `!canGenerate`, so gating this button on
    // `running` alone made an over-cap or emptied prompt a silent no-op click.
    const ok = shareResultHtml(state({ result: RESULT }), "");
    expect(/id="wikiShareGen"(?![^>]*disabled)/.test(ok)).toBe(true);
    for (const bad of [
      state({ result: RESULT, prompt: "" }),
      state({ result: RESULT, extra: "x".repeat(SHARE_EXTRA_MAX + 1) }),
      state({ result: RESULT, running: true }),
    ]) {
      expect(/id="wikiShareGen"[^>]*disabled/.test(shareResultHtml(bad, ""))).toBe(true);
    }
  });
});

describe("the dialog markup", () => {

  test("markup escapes the title, the prompt and the markdown pane", () => {
    const out = html(
      state({
        title: '<img src=x onerror="boom">',
        prompt: "<script>alert(1)</script>",
        result: { ...RESULT, markdown: "<script>alert(2)</script>" },
        tab: "markdown",
      }),
    );
    expect(out).not.toContain("<img src=x");
    expect(out).not.toContain("<script>");
  });
});

describe("summaryShareTargetScript", () => {

  test("substitution is ONE pass — an argument spelling a sentinel is not re-substituted", () => {
    // Two sequential split/joins re-scanned the text the first pass inserted, so
    // an argument containing the OTHER slot's sentinel got rewritten by the
    // second — silently swapping the two identity values.
    const js = summaryShareTargetScript('"__share_doc_id_slot__"', "_d");
    const evaluated = new Function("_d", "return " + js)("real-doc") as {
      fields: { source: string; docId: string };
    };
    expect(evaluated.fields.source).toBe("__share_doc_id_slot__");
    expect(evaluated.fields.docId).toBe("real-doc");
  });

  test("escJsonScript neutralizes `</script>` and round-trips byte-for-byte", () => {
    // The builder's escape, tested where it can FAIL: the day a copy string
    // carries a `<`, this is what stops `</script>` ending the block the target
    // is emitted into — while the value the page evaluates must stay identical
    // to the one that was serialized.
    const target = {
      ...summaryShareTarget("youtube", "ai/Some Title.md"),
      copy: {
        ...SUMMARY_SHARE_COPY,
        conflictLead: 'A share is running </script><script>alert("x")</script>',
      },
    };
    const js = escJsonScript(target);
    expect(js).not.toContain("<");
    expect(js).toContain("\\u003c/script>");
    expect(new Function("return " + js)()).toEqual(target);
  });
});

describe("share identity is the relPath where there is one", () => {
  test("wikiShareTarget puts relPath in the POST body beside the name", () => {
    // `POST /api/wiki/share` resolves relPath first: without it, sharing
    // `projects/yggdrasil/architecture.md` generated a post FROM
    // `projects/claude-hivemind/architecture.md` and labelled it with the open
    // page's title.
    const t = wikiShareTarget("mimir", "architecture", "projects/yggdrasil/architecture.md");
    expect(t.fields).toEqual({
      wiki: "mimir",
      page: "architecture",
      relPath: "projects/yggdrasil/architecture.md",
    });
    // No relPath ⇒ byte-identical to what shipped before (the /summaries and
    // pre-relPath call sites).
    expect(wikiShareTarget("mimir", "architecture").fields).toEqual({
      wiki: "mimir",
      page: "architecture",
    });
  });
});
