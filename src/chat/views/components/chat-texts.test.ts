/** The chat page as a colleague gets it on the shared instance: no English word of its own is left. */
import { afterEach, describe, expect, test } from "bun:test";
import ts from "typescript";
import { renderChatPage } from "../page.ts";
import { EARLIER_EDIT_NOTE, STORED_EDIT_MARKERS } from "../../../wiki/discuss-bounds.ts";
import { timeAgo } from "../../../dashboard/views/components/helpers.ts";
import { CHAT_TEXTS } from "./chat-texts.ts";
import { researchCardScript } from "./research-card.ts";
import { PANEL_TEXTS } from "./source-panel-texts.ts";
import { wikiThreadBarScript } from "./wiki-thread-bar.ts";

const PROFILE_ENV = "MUNINN_PROFILE";
const profileBefore = process.env[PROFILE_ENV];
afterEach(() => {
  if (profileBefore === undefined) delete process.env[PROFILE_ENV];
  else process.env[PROFILE_ENV] = profileBefore;
});

async function pageOn(profile: string, role: "user" | "admin" | null): Promise<string> {
  process.env[PROFILE_ENV] = profile;
  return renderChatPage({ role, authProvider: role ? "entra" : null });
}

/** The page's own script: from the first line of its own to the end, without the library and the bundles before it. */
function ownScript(html: string): string {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
  const page = scripts.find((s) => s.includes("function loadThreadMessages"))!;
  return page.slice(0, page.indexOf("(() => {")) + page.slice(page.indexOf("var SOURCE_CHECK_TEXT"));
}

/** Every string a script holds, a template's parts too, but for comments and what is only code. */
function stringsOf(script: string): string[] {
  const out: string[] = [];
  const walk = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) out.push(node.text);
    ts.forEachChild(node, walk);
  };
  walk(ts.createSourceFile("page.js", script, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS));
  return out;
}

/** Text a reader or a screen reader meets in markup. */
const markupOf = (html: string): string => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, "").replace(/<!--[\s\S]*?-->/g, "");
const textsOf = (markup: string): string[] => [
  ...markup.split(/<[^>]*>/),
  ...[...markup.matchAll(/\b(?:title|aria-label|placeholder|alt)="([^"]*)"/g)].map((m) => m[1]!),
];

/** What the tables say in Norwegian; `\0` stands for a value. */
const NORWEGIAN = [...Object.values(CHAT_TEXTS).map((t) => t.nb), ...JSON.stringify(PANEL_TEXTS.nb).split(/"[:,]?"?/)].map((t) => t.replace(/\{\d\}/g, "\0"));
const LETTER = /[a-zæøå]/i;
/** Stands in one of them whole, or as whole words of it. */
const isNorwegian = (text: string): boolean => NORWEGIAN.some((t) => {
  const at = t.indexOf(text);
  return at >= 0 && !(LETTER.test(t[at - 1] ?? "") && LETTER.test(text[0]!)) && !(LETTER.test(t[at + text.length] ?? "") && LETTER.test(text.at(-1)!));
});

/** What is in no table, and why. */
const STAYS = new Set([
  // The site's common header (site-nav.ts, theme.ts), on every page.
  "Press ⇧M (Shift+M) to hide or show the header", "Main", "Wiki", "Chat", "Theme (t to cycle)", "Theme",
  "System", "Light", "Dark", "Reading mode", "Light reading mode", "Theme lab…",
  // A wiki page's Discuss threads and a peer's threads: a shared instance has neither.
  "Discuss threads of wiki pages: each runs on its wiki agent", ...STORED_EDIT_MARKERS, EARLIER_EDIT_NOTE,
  "Click to", "autorespond for this peer thread", "Failed to update:", "Failed to update auto-respond", "Auto-respond:", "Paused:",
  // The research flow.
  "Run e2e (verify)", "Investigate Code", "Deep Analysis", "Generate Test Spec", "Generate Spec", "Re-send handoff", "Fact check",
  // Names.
  "Telegram", "Slack DM",
  // Norwegian: the Jira draft's own and the example questions'.
  "Kunne ikke hente maler (HTTP", "Kunne ikke hente maler:", "Markdown kopiert.",
  "Kunne ikke kopiere automatisk — merk teksten i utkastet og kopier den selv.", "Prøv:",
  // Never shown: thrown and caught, compared with, sent as a header, written to the console.
  "Failed to delete", "thread read", "Conversation not found", "Content-Type", "Failed to parse WS message:",
  "TimeoutError", "Enter", "Escape", "#chatStartNotice button", ";box-shadow:0 0 0 1px rgba(255,255,255,0.08),inset 0 1px 0 rgba(255,255,255,0.15)",
]);

/** Reads as words for a person: it starts with a capital letter, or has a space, and is no list of CSS classes. */
const isProse = (text: string): boolean =>
  (/^[^a-z]*[A-Z][a-z]/.test(text) || /[a-z]{2,} [a-z]{2,}/i.test(text)) && !/^[a-z]+( [a-z]+)*( [a-z]+(-[a-z]+)+)|^[a-z]+(-[a-z]+)+/.test(text);
const unknown = (texts: string[]): string[] => [
  ...new Set(
    texts
      .flatMap((t) => (STAYS.has(t) ? [] : t.split(/<[^>]*(?:>|$)|^[^<>]*">/)))
      .map((t) => t.trim())
      .filter((t) => !STAYS.has(t) && isProse(t) && !isNorwegian(t)),
  ),
];

const DEVELOPER_PARTS = [
  'id="requestProgress"', 'id="inspectorTabs"', 'id="inspectorDetailsTab"', 'id="inspectorAgents"', 'id="agentStatus"',
  "'/chat/events?viewer='", "'/chat/tool-usage/'", "'/chat/context-usage/'", "'/chat/mcp-status/'",
  "'/api/memories/user/'", "'/api/goals/'", "'/api/scheduled-tasks/'",
];

/** Written down from the page before it had two languages, so a changed English text turns red. */
const ENGLISH_BEFORE = [
  "Muninn Chat", "User", "Model", "Threads", "+ New Thread", "Select a bot", "Select a thread", "Select a thread from the sidebar",
  "Try again", "Type a message...", "Send", "New Thread", "Name *", "Thread name", "Description", "Optional description", "Connector",
  "Bot default", "Cancel", "Create", "All Bots", "Idle",
  "you are not signed in", "the server did not say who you are", ", and ", "The chat could not start: ", "the list of bots could not be read",
  "The list of users could not be read. Click the bot to try again.", "The default user could not be read, so the chat opened as ",
  "The message was not sent.", "The message was not sent: ", "the server did not answer", "its thread is closed",
  "the server restarted, and the conversation could not be opened again", "The turn could not run.", "Failed to load messages",
  "Messages may be missing here: many came while the connection was down.",
  "What came while the connection was down could not be read. Select the thread again to see it.",
  "Conversation from ", " — replies sent via web", "Slack Channel", "Slack Assistant", "Web", "You", "user",
  "Thread name is required", "Failed to create thread", "Failed to create thread: ", "The threads could not be read.", "No threads", "Loading…",
  "The linked conversation is not yours or no longer exists. This is one of your own.",
  "The linked conversation belongs to a bot that is not here. This is one of your own.",
  "The list of threads could not be read, so some may be missing.", " msgs", "Delete thread", "Delete thread ", 'Delete thread "',
  '" and all its messages?', "Could not delete thread", " (closed)", "just now", "m ago", "h ago", "d ago",
  "Working...", "Used ", "Using ", "...", "Good response", "Bad response", "Index", "Open source", "Loading document...", "Failed to load: ",
  "Live updates are unavailable — the chat connection was refused. Your session is still valid; reload the page to try again.",
  "Your session expired — reload the page to sign in again.",
];

describe("the chat page's own words", () => {
  test("no Norwegian text is the English one, but for the word they share", () => {
    expect(Object.entries(CHAT_TEXTS).filter(([, t]) => (t.en as string) === t.nb).map(([key]) => key)).toEqual(["send"]);
  });

  test("role user on the shared instance reads no English", async () => {
    const html = await pageOn("nais", "user");
    expect(html).toContain('<html lang="nb">');
    let script = ownScript(html);
    // Not on a colleague's way: the research flow, and a wiki page's thread, whose routes the pod has not.
    for (const part of [researchCardScript(), wikiThreadBarScript()]) {
      expect(script).toContain(part);
      script = script.replace(part, "");
    }
    expect(stringsOf(script).length).toBeGreaterThan(500);
    expect(unknown(["Could not open the thread", '<b title="Upload">Model</b>', "<b>Modell</b>"])).toHaveLength(2);
    expect(unknown([...textsOf(markupOf(html)), ...stringsOf(script)])).toEqual([]);
  });

  test("role user reads above the box, before the first question, that administrators can read the conversation", async () => {
    const note = async (profile: string) => /id="chatPrivacyNote">([^<]*)</.exec(await pageOn(profile, "user"))?.[1];
    expect(await note("nais")).toBe("Ikke lim inn fødselsnummer eller andre personopplysninger. Administratorer kan lese samtalene.");
    expect(await note("default")).toBe("Do not paste national identity numbers or other personal data. Administrators can read the conversations.");
    for (const role of ["user", "admin"] as const) expect(ownScript(await pageOn("nais", role))).not.toMatch(/msg-feedback-note|Administratorer/);
  });

  test("how long ago a thread was used reads as Norwegian, one of a kind too", async () => {
    const age = /function threadAge\(ts\) \{([\s\S]*?)\n  \}/;
    const said = async (profile: string) => {
      const threadAge = new Function("timeAgo", "ts", age.exec(ownScript(await pageOn(profile, "user")))![1]!);
      return [0.5, 1, 5, 60, 180, 24 * 60, 9 * 24 * 60].map((min) => threadAge(timeAgo, Date.now() - min * 60_000 - 500));
    };
    expect(await said("nais")).toEqual(["nå", "1 min siden", "5 min siden", "1 time siden", "3 timer siden", "1 dag siden", "9 dager siden"]);
    expect(await said("default")).toEqual(["just now", "1m ago", "5m ago", "1h ago", "3h ago", "1d ago", "9d ago"]);
  });

  test("the unclear Norwegian of the first version is gone, and a bot's own model has one name", async () => {
    const texts = Object.values(CHAT_TEXTS).map((t) => t.nb).join("\n");
    expect(texts).not.toMatch(/om du vil|vanlige|fikk ikke vite|fram av seg selv|Fikk ikke svart|sendes på nett|Gjorde|Vis her/);
    expect(CHAT_TEXTS.botModelRefused.nb).toStartWith(`${CHAT_TEXTS.botDefault.nb}en `);
  });

  test("role user's page has no developer panel, and nothing that asks for its data", async () => {
    for (const profile of ["nais", "default"]) {
      const plain = await pageOn(profile, "user");
      const full = await pageOn(profile, "admin");
      for (const part of DEVELOPER_PARTS) {
        expect([part, full.includes(part)]).toEqual([part, true]);
        expect([part, plain.includes(part)]).toEqual([part, false]);
      }
      expect(await pageOn(profile, null)).toContain('id="inspectorDetailsTab"');
    }
  });

  test("with nobody logging in, the English page says what it said", async () => {
    const html = await pageOn("default", null);
    expect(html).toContain('<html lang="en">');
    const texts = new Set([...textsOf(markupOf(html)).map((t) => t.trim()), ...stringsOf(ownScript(html))]);
    for (const said of ENGLISH_BEFORE) expect([said, texts.has(said)]).toEqual([said, true]);
  });
});
