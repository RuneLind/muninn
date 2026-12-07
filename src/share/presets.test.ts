import { test, expect, describe } from "bun:test";
import {
  resolveSharePresets,
  findSharePreset,
  DEFAULT_SHARE_PRESET_ID,
  DEFAULT_SHARE_PRESET_LABEL,
  DEFAULT_SHARE_PROMPT,
  SHIPPED_SHARE_PRESETS,
  SLACK_DEV_SECURITY_PROMPT,
} from "./presets.ts";
import { DEFAULT_VARIANT_ID, DEFAULT_VARIANT_LABEL, type BotPrompts } from "../bots/config.ts";
import {
  DEFAULT_VARIANT_ID as LEAF_VARIANT_ID,
  DEFAULT_VARIANT_LABEL as LEAF_VARIANT_LABEL,
} from "../bots/prompt-defaults.ts";
import { SLACK_PASTE_MAX } from "./wire.ts";

const variant = (id: string, label: string, content: string) => ({ id, label, content });

describe("resolveSharePresets", () => {
  test("a bot with NO prompt files still gets the full shipped set", () => {
    // The reason the defaults are TS constants rather than per-bot files: jarvis
    // has no prompts/ dir, and capra/melosys live in other repos.
    const presets = resolveSharePresets(undefined);
    expect(presets.length).toBe(1 + SHIPPED_SHARE_PRESETS.length);
    expect(presets[0]!.id).toBe(DEFAULT_SHARE_PRESET_ID);
    expect(presets[0]!.content).toBe(DEFAULT_SHARE_PROMPT);
    expect(presets.map((p) => p.id)).toContain("slack-dev-security");
  });

  test("the resolved set is never empty, whatever the bot supplies", () => {
    for (const prompts of [undefined, {}, { shareVariants: [] }] as (BotPrompts | undefined)[]) {
      expect(resolveSharePresets(prompts).length).toBeGreaterThan(0);
    }
  });

  test("a bare share.md REPLACES the shipped default and nothing else", () => {
    const presets = resolveSharePresets({ share: "My own default" });
    expect(presets[0]).toEqual({ id: DEFAULT_SHARE_PRESET_ID, label: "Standard", content: "My own default" });
    // The shipped non-default presets survive alongside it.
    expect(presets.find((p) => p.id === "slack-dev-security")!.content).toBe(SLACK_DEV_SECURITY_PROMPT);
    expect(presets.length).toBe(1 + SHIPPED_SHARE_PRESETS.length);
  });

  test("a per-bot share.<id>.md with a COLLIDING id overrides in place, never duplicates", () => {
    const presets = resolveSharePresets({
      shareVariants: [variant("slack-dev-security", "Slack · our way", "Bot body")],
    });
    const matches = presets.filter((p) => p.id === "slack-dev-security");
    expect(matches.length).toBe(1);
    expect(matches[0]).toEqual({ id: "slack-dev-security", label: "Slack · our way", content: "Bot body" });
    // Same total count — an override is a replacement, not an addition.
    expect(presets.length).toBe(1 + SHIPPED_SHARE_PRESETS.length);
    // …and it keeps the shipped position, so the picker order doesn't shuffle.
    const shippedIdx = SHIPPED_SHARE_PRESETS.findIndex((p) => p.id === "slack-dev-security");
    expect(presets[1 + shippedIdx]!.id).toBe("slack-dev-security");
  });

  // Round-2 review: the loader drops a blank `share.md`, but `?? DEFAULT` only
  // catches `undefined` — so any OTHER producer of a `BotPrompts` (a test, a
  // future DB-backed or API-supplied prompt source) handing over `""` replaced
  // the shipped default with an instruction-free prompt, and the share flow would
  // have sent whatever the model made of a bare document. The guard belongs on
  // the contract, not on one caller.
  describe("a BLANK prompt is treated as ABSENT here too, not just in the loader", () => {
    for (const [label, share] of [
      ["empty string", ""],
      ["whitespace only", "  \n "],
      ["tabs and newlines", "\t\n\n"],
    ] as const) {
      test(`share: ${label} → the shipped default content`, () => {
        const presets = resolveSharePresets({ share });
        expect(presets[0]!.content).toBe(DEFAULT_SHARE_PROMPT);
        expect(presets[0]!.id).toBe(DEFAULT_SHARE_PRESET_ID);
      });
    }

    test("a present, non-blank share.md still replaces the default", () => {
      expect(resolveSharePresets({ share: "Mine" })[0]!.content).toBe("Mine");
    });

    test("a blank VARIANT is dropped, so the shipped preset it collides with survives", () => {
      const presets = resolveSharePresets({
        shareVariants: [variant("slack-dev-security", "Blank override", "   \n ")],
      });
      expect(presets.find((p) => p.id === "slack-dev-security")!.content).toBe(SLACK_DEV_SECURITY_PROMPT);
      expect(presets.length).toBe(1 + SHIPPED_SHARE_PRESETS.length);
    });

    test("a blank NEW-id variant is dropped entirely, never appended empty", () => {
      const presets = resolveSharePresets({ shareVariants: [variant("kunde", "Kundebrev", " ")] });
      expect(presets.find((p) => p.id === "kunde")).toBeUndefined();
      expect(presets.length).toBe(1 + SHIPPED_SHARE_PRESETS.length);
    });

    test("no resolved preset is ever blank, whatever the bot supplies", () => {
      const junk: BotPrompts = {
        share: "",
        shareVariants: [variant("a", "A", ""), variant("b", "B", "  "), variant("email", "E", "\n")],
      };
      for (const p of resolveSharePresets(junk)) expect(p.content.trim()).not.toBe("");
    });
  });

  test("a NEW id appends after the shipped set", () => {
    const presets = resolveSharePresets({ shareVariants: [variant("kunde", "Kundebrev", "Body")] });
    expect(presets.length).toBe(2 + SHIPPED_SHARE_PRESETS.length);
    expect(presets[presets.length - 1]).toEqual({ id: "kunde", label: "Kundebrev", content: "Body" });
  });

  test("override + append together keep both effects", () => {
    const presets = resolveSharePresets({
      share: "Own default",
      shareVariants: [variant("email", "E-post", "Own email"), variant("kunde", "Kundebrev", "Body")],
    });
    expect(presets[0]!.content).toBe("Own default");
    expect(presets.find((p) => p.id === "email")!.content).toBe("Own email");
    expect(presets.find((p) => p.id === "kunde")!.label).toBe("Kundebrev");
    expect(presets.length).toBe(2 + SHIPPED_SHARE_PRESETS.length);
  });
});

describe("findSharePreset", () => {
  const presets = resolveSharePresets(undefined);

  test("an absent or blank id falls back to the default entry", () => {
    expect(findSharePreset(presets, undefined)?.id).toBe(DEFAULT_SHARE_PRESET_ID);
    expect(findSharePreset(presets, "  ")?.id).toBe(DEFAULT_SHARE_PRESET_ID);
  });

  test("an UNKNOWN id resolves to nothing — never quietly to the default", () => {
    // The silent fallback generated with the wrong prompt and returned it as
    // though the picked preset had run. The route 400s on the undefined.
    expect(findSharePreset(presets, "nope")).toBeUndefined();
  });
});
