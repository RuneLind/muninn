/** A captured title or author is one line of the system prompt, whatever its line breaks. */
import { expect, test } from "bun:test";
import { buildAnthropicSystemPrompt } from "../anthropic/prompt.ts";
import { buildArticleSystemPrompt } from "../article/prompt.ts";
import { buildShortVideoSystemPrompt, TIKTOK_PROMPT_SPEC } from "../video/short-video-prompt.ts";
import { buildVimeoSystemPrompt } from "../vimeo/prompt.ts";
import { buildXArticleSystemPrompt } from "../x-article/prompt.ts";
import { buildYouTubeSystemPrompt } from "../youtube/prompt.ts";
import { SHIPPED_CAPTURE_PRESETS } from "./presets.ts";

const url = "https://example.org/x";
const preset = SHIPPED_CAPTURE_PRESETS[0]!;
type Fields = { title: string; author: string };

const BUILDERS: Record<string, (f: Fields) => string> = {
  youtube: ({ title }) => buildYouTubeSystemPrompt(preset, { windowed: false, title, videoUrl: url }),
  "x-article": ({ title, author }) => buildXArticleSystemPrompt({ title, author, url }),
  article: ({ title, author }) => buildArticleSystemPrompt({ title, author, url }),
  anthropic: ({ title }) => buildAnthropicSystemPrompt({ framing: "anthropic", title, url }),
  vimeo: ({ title }) => buildVimeoSystemPrompt({ preset, title, url, captionKind: "manual", outputLang: "en" }),
  "short-video": ({ title, author }) => buildShortVideoSystemPrompt(TIKTOK_PROMPT_SPEC, { preset, title, author, url }),
};

test.each(Object.keys(BUILDERS))("%s", (name) => {
  const build = BUILDERS[name]!;
  const clean = build({ title: "One two three", author: "Kari Nordmann" });
  expect(clean).toContain("One two three");
  expect(build({ title: "One\n\ntwo\r\n  three\n", author: "Kari\n\u2028Nordmann" })).toBe(clean);
});
