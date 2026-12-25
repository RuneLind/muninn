import { afterEach, expect, test } from "bun:test";
import { agentStatusScript } from "./agent-status-ui.ts";

const before = process.env.MUNINN_PROFILE;
afterEach(() => {
  if (before === undefined) delete process.env.MUNINN_PROFILE;
  else process.env.MUNINN_PROFILE = before;
});

test.each([
  ["", "Sending the answer"],
  ["nais", "Sender svaret"],
])("an answer in the web chat names no other service (profile %j)", (profile, label) => {
  process.env.MUNINN_PROFILE = profile;
  const texts: string[] = [];
  const run = new Function("document", `${agentStatusScript()}; return updateAgentStatus;`) as (d: unknown) => (s: { phase: string }) => void;
  const el = { classList: { add() {}, remove() {} }, set textContent(t: string) { if (t) texts.push(t); } };
  run({ getElementById: () => el })({ phase: "sending_web" });
  expect(texts).toEqual([label]);
});
