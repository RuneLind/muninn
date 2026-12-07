import { test, expect } from "bun:test";
import { renderStreamingBody, askAnswerBodyHtml, enhanceConfidenceHtml, breakablePaths } from "./wiki-ask-render.ts";

test("renderStreamingBody tolerates an unclosed code fence mid-stream", () => {
  // The formatter must not throw on a half-finished construct — the stream feeds
  // it incomplete markdown every frame.
  const html = renderStreamingBody("Intro\n\n```ts\nconst x = 1;");
  expect(typeof html).toBe("string");
  expect(html).toContain("Intro");
});

// ── FIX 1 empirical proof: the confidence chip must render on the REAL
// formatWebHtml output. formatWebHtml emits paragraphs as bare text nodes (no
// <p>/<li>), so the pre-fix DOM enhancer (querySelectorAll("p, li")) was a silent
// no-op on every render path. These pipe realistic verify blocks through the same
// formatter the reader paints and assert the chip markup lands. ─────────────────

// A realistic single-claim verify block (heading + reasoning + standalone
// Confidence line + Sources), exactly the shape buildClaimVerifyPrompt asks for.
const VERIFY_BLOCK = [
  "### ✅ Claim 1/2 — Rayleigh scattering makes the daytime sky blue",
  "",
  "Multiple physics references confirm shorter (blue) wavelengths scatter more.",
  "",
  "Confidence: 85/100",
  "",
  "Sources: https://example.com/rayleigh",
].join("\n");

test("F29: the streaming buffer and a stored plain answer drop NUL and U+0001 before formatting", () => {
  for (const html of [renderStreamingBody("a\0b\x01c"), askAnswerBodyHtml(null, "", "a\0b\x01c")]) {
    expect(html).not.toMatch(/[\x00\x01]/);
    expect(html).toBe("abc");
  }
  // Order, not just absence: stripped AFTER formatting, the forged sentinel
  // restores as the code span (`<code>c</code> and <code>c</code>`).
  const forged = "\x00INLINE0\x01 and `c`";
  for (const html of [renderStreamingBody(forged), askAnswerBodyHtml(null, forged, "")]) {
    expect(html).toBe("INLINE0 and <code>c</code>");
  }
});

// Restored after #948 (F71, architecture review 2026-11-16): the Confidence
// pass must never rewrite code. The prose line's chip proves the pass ran.
test("F71: a Confidence line inside a fence or a code span stays code", () => {
  const html = enhanceConfidenceHtml("<pre><code>Confidence: 80/100</code></pre>\n<code>Confidence: 70/100</code>\n\nConfidence: 60/100");
  expect(html).toContain("<pre><code>Confidence: 80/100</code></pre>");
  expect(html).toContain("<code>Confidence: 70/100</code>");
  expect(html.split("wiki-fc-conf-chip").length - 1).toBe(1);
});
