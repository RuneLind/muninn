import { test, expect, describe } from "bun:test";
import { resolveConnector } from "./connector.ts";
import type { BotConfig } from "../bots/config.ts";

const baseBotConfig: BotConfig = {
  name: "test",
  dir: "/tmp/test-bot",
  persona: "Test persona",
  telegramBotToken: "tok",
  telegramAllowedUserIds: [],
  slackAllowedUserIds: [],
};

describe("resolveConnector", () => {

  test("throws for unknown connector type", () => {
    expect(() => resolveConnector({ ...baseBotConfig, connector: "unknown" as any })).toThrow(
      "Unknown connector type: unknown",
    );
  });
});
