import { afterEach, expect, test } from "bun:test";
import { renderChatPage } from "../../../chat/views/page.ts";
import { renderAgentsPage } from "../agents-page.ts";
import { renderDashboardPage } from "../page.ts";

const before = process.env.MUNINN_PROFILE;
afterEach(() => {
  if (before === undefined) delete process.env.MUNINN_PROFILE;
  else process.env.MUNINN_PROFILE = before;
});

// The chat speaks the instance's language, as its error sentences do; the dashboard is in English.
test.each([
  ["chat", "", "Sending the answer"],
  ["chat", "nais", "Sender svaret"],
  ["dashboard", "", "Sending the answer"],
  ["dashboard", "nais", "Sending the answer"],
])("an answer in the web chat names no other service, on the %s page (profile %j)", async (name, profile, label) => {
  process.env.MUNINN_PROFILE = profile;
  const html = await (name === "chat" ? renderChatPage() : renderDashboardPage());
  const script = html.slice(html.indexOf("const phaseLabels = {"), html.indexOf("function updateAgentStatusFromProgress"));
  const texts: string[] = [];
  const run = new Function("document", `${script}; return updateAgentStatus;`) as (d: unknown) => (s: { phase: string }) => void;
  const el = { classList: { add() {}, remove() {} }, set textContent(t: string) { if (t) texts.push(t); } };
  run({ getElementById: () => el })({ phase: "sending_web" });
  expect(texts).toEqual([label]);
});

test("an answer in the web chat has a label on /agents, the one of the other services", async () => {
  const html = await renderAgentsPage();
  const map = /var phaseLabels = (\{[\s\S]*?\n    \});/.exec(html)![1]!;
  const labels = new Function(`return ${map}`)() as Record<string, string>;
  expect([labels.sending_web, labels.sending_slack, labels.sending_telegram]).toEqual(["Sending", "Sending", "Sending"]);
});
