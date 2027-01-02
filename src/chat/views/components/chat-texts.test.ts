/** The chat page as a colleague gets it on the shared instance: no English word of its own is left. */
import { afterEach, describe, expect, test } from "bun:test";
import ts from "typescript";
import { renderChatPage } from "../page.ts";
import { EARLIER_EDIT_NOTE, STORED_EDIT_MARKERS } from "../../../wiki/discuss-bounds.ts";
import { timeAgo } from "../../../dashboard/views/components/helpers.ts";
import { CHAT_TEXTS } from "./chat-texts.ts";
import { jiraEntryVisible } from "./jira-entry-pure.ts";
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
  walk(ts.createSourceFile("page.ts", script, ts.ScriptTarget.Latest, false));
  return out;
}

const SHOWN_ATTRIBUTE = /^(title|aria-label|placeholder|alt|data-tip)$/;
const SHOWN_PROPERTY = /^(textContent|innerText|innerHTML|title|placeholder|alt|ariaLabel|tip)$/;
const SHOWN_CALL = /^(alert|confirm|createTextNode|append|prepend|replaceChildren|setLinkNotice|setStartNotice|showRefusal|showChatTransientError)$/;
/** What a script puts on the screen: there one word is a text too, where elsewhere it is most often a name in the code. */
function shownIn(script: string): string[] {
  const out: string[] = [];
  const shown = (node: ts.Node | undefined): void => {
    if (!node) return;
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) out.push(node.text);
    // What is compared or looked up is not shown.
    else if (ts.isConditionalExpression(node)) [node.whenTrue, node.whenFalse].forEach(shown);
    else if (ts.isBinaryExpression(node) && !/^(\+|\|\||\?\?)$/.test(node.operatorToken.getText())) return;
    else if (!ts.isCallExpression(node) && !ts.isElementAccessExpression(node)) ts.forEachChild(node, shown);
  };
  const walk = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && node.operatorToken.getText().endsWith("=") && ts.isPropertyAccessExpression(node.left) && SHOWN_PROPERTY.test(node.left.name.text)) shown(node.right);
    if (ts.isCallExpression(node)) {
      const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText();
      const [first, second, third] = node.arguments;
      if (name === "setAttribute" && first && ts.isStringLiteralLike(first) && SHOWN_ATTRIBUTE.test(first.text)) shown(second);
      if (name === "el") shown(third);
      if (SHOWN_CALL.test(name)) node.arguments.forEach(shown);
    }
    ts.forEachChild(node, walk);
  };
  walk(ts.createSourceFile("page.ts", script, ts.ScriptTarget.Latest, true));
  return [...out, ...stringsOf(script).filter((t) => /<\/?[a-z]/.test(t))].flatMap(textsOf);
}

/** Text a reader or a screen reader meets in markup. */
const markupOf = (html: string): string => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, "").replace(/<!--[\s\S]*?-->/g, "");
const textsOf = (markup: string): string[] => [
  ...markup.split(/<[^>]*>/),
  ...[...markup.matchAll(/\b(?:title|aria-label|placeholder|alt|data-tip)="([^"]*)"/g)].map((m) => m[1]!),
];

/** A table's texts by name, `2` for a value. */
const said = (texts: object): [string, string][] => Object.entries(texts).flatMap(([key, t]) =>
  typeof t === "object" ? said(t) : [[key, typeof t === "function" ? String(t(2, 2)) : t as string] as [string, string]]);
/** What the tables say in Norwegian; `\0` stands for a value. */
const NORWEGIAN = [...Object.values(CHAT_TEXTS).map((t) => t.nb), ...said(PANEL_TEXTS.nb).map(([, t]) => t)].map((t) => t.replace(/\{\d\}/g, "\0"));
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
  "System", "Light", "Dark", "Reading mode", "Light reading mode", "Theme lab…", "uninn",
  // A wiki page's Discuss threads and a peer's threads: a shared instance has neither.
  "Discuss threads of wiki pages: each runs on its wiki agent", ...STORED_EDIT_MARKERS, EARLIER_EDIT_NOTE,
  "Click to", "autorespond for this peer thread", "Failed to update:", "Failed to update auto-respond", "Auto-respond:", "Paused:", "resume", "pause", "peer",
  // The side column's name for an admin, whose page has more in it than the sources.
  "Details",
  // The research flow.
  "Run e2e (verify)", "Investigate Code", "Deep Analysis", "Generate Test Spec", "Generate Spec", "Re-send handoff", "Fact check",
  // Names.
  "Telegram", "Slack DM",
  // Norwegian: the Jira draft's own and the example questions'.
  "Kunne ikke hente maler (HTTP", "Kunne ikke hente maler:", "Markdown kopiert.",
  "Kunne ikke kopiere automatisk — merk teksten i utkastet og kopier den selv.", "Prøv:",
  // Never shown: thrown and caught, compared with, sent as a header, written to the console.
  "Failed to delete", "thread read", "Conversation not found", "Content-Type", "Failed to parse WS message:",
  "TimeoutError", "Enter", "Escape", "Tab", "disabled", 'style="display:none"', "#chatStartNotice button", ";box-shadow:0 0 0 1px rgba(255,255,255,0.08),inset 0 1px 0 rgba(255,255,255,0.15)",
]);

/** Reads as words for a person: it starts with a capital letter, or has a space, and is no list of CSS classes. */
const isProse = (text: string): boolean =>
  (/^[^a-z]*[A-Z][a-z]/.test(text) || /[a-z]{2,} [a-z]{2,}/i.test(text)) && !/^[a-z]+( [a-z]+)*( [a-z]+(-[a-z]+)+)|^[a-z]+(-[a-z]+)+/.test(text);
const unknown = (texts: string[], reads = isProse): string[] => [
  ...new Set(
    texts
      .flatMap((t) => (STAYS.has(t) ? [] : t.split(/<[^>]*(?:>|$)|^[^<>]*">/)))
      .map((t) => t.replace(/&\w+;/g, " ").trim())
      .filter((t) => !STAYS.has(t) && reads(t) && !isNorwegian(t)),
  ),
];
/** For what surely is on the screen: any word is one to read, in small letters too. */
const isWord = (text: string): boolean => /[a-zæøå]{2,}/i.test(text);

/** The source panel's scripts are bundled, so their sources are read. */
const panelSource = async (): Promise<string> =>
  (await Promise.all(["browser", "cards", "model", "page"].map((part) => Bun.file(`${import.meta.dir}/source-panel-${part}.ts`).text()))).join("\n");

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
  test("no text is the same in both languages, but for the word they share, and the Norwegian ones have no other word of the English", () => {
    const panel = said(PANEL_TEXTS.en);
    const pairs = [
      ...Object.entries(CHAT_TEXTS).map(([key, t]) => [key, t.en, t.nb]),
      ...said(PANEL_TEXTS.nb).map(([key, nb], i) => [key, panel[i]![1], nb]),
    ] as [string, string, string][];
    expect(pairs.length).toBeGreaterThan(120);
    expect(pairs.filter(([, en, nb]) => en === nb).map(([key]) => key)).toEqual(["send"]);
    const words = (texts: string[]) => new Set(texts.join(" ").toLowerCase().match(/[a-zæøå]{2,}/g));
    const english = words(pairs.map(([, en]) => en));
    expect([...words(pairs.map(([, , nb]) => nb))].filter((w) => english.has(w)).sort()).toEqual(["administrator", "at", "bot", "chat", "for", "jira", "muninn", "send", "slack", "start"]);
  });

  test("role user on the shared instance reads no English", async () => {
    const html = await pageOn("nais", "user");
    expect(html).toContain('<html lang="nb">');
    let script = ownScript(html);
    // Not on a colleague's way: the research flow, whose routes are an admin's, and a wiki page's thread, whose routes the pod has not.
    for (const part of [researchCardScript(), wikiThreadBarScript()]) {
      expect(script).toContain(part);
      script = script.replace(part, "");
    }
    expect(stringsOf(script).length).toBeGreaterThan(500);
    expect(unknown(["Could not open the thread", '<b title="Upload">Model</b>', "<b>Modell</b>"])).toHaveLength(2);
    expect(unknown([...textsOf(markupOf(html)), ...stringsOf(script)])).toEqual([]);
    expect(unknown([...textsOf(markupOf(html)), ...shownIn(script)], isWord)).toEqual([]);
  });

  test("the search for English finds a word in small letters, a tip, and a text of the panel's", async () => {
    const found = (script: string) => unknown(shownIn(script), isWord);
    expect(found("line.textContent = open ? 'deleted' : 'Lukk'; kind = 'thread'; if (kind === 'other') show();")).toEqual(["deleted"]);
    expect(found("node.setAttribute('data-tip', 'remove'); node.innerHTML = '<b data-tip=\"copied\">' + n + ' left</b>';")).toEqual(["remove", "copied", "left"]);
    expect(found('back.textContent = `← ${narrow ? t.back : "return"}`; top.append(el("p", "src-line", "unread"));')).toEqual(["return", "unread"]);
  });

  test("role user reads no English in the source panel", async () => {
    const source = await panelSource();
    expect(unknown(stringsOf(source))).toEqual([]);
    expect(unknown(shownIn(source), isWord)).toEqual([]);
  });

  test("role user reads above the box, before the first question, that administrators can read the conversation", async () => {
    const note = async (profile: string) => /id="chatPrivacyNote">([^<]*)</.exec(await pageOn(profile, "user"))?.[1];
    expect(await note("nais")).toBe("Ikke lim inn fødselsnummer eller andre personopplysninger. Administratorer kan lese samtalene.");
    expect(await note("default")).toBe("Do not paste national identity numbers or other personal data. Administrators can read the conversations.");
    for (const role of ["user", "admin"] as const) expect(ownScript(await pageOn("nais", role))).not.toMatch(/msg-feedback-note|Administratorer/);
    // Not on an administrator's own page, nor where nobody logs in.
    for (const role of ["admin", null]) expect(markupOf(await pageOn("nais", role as "admin" | null))).not.toMatch(/chatPrivacyNote|Administratorer/);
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

  test("the question before a delete names the unsaved Jira drafts for the bot that writes them, and for no other", async () => {
    const source = /function deleteThreadQuestion\(threadId, threadName\) \{[\s\S]*?\n  \}/;
    const asked = async (profile: string) => {
      const script = source.exec(ownScript(await pageOn(profile, "user")))![0];
      const ask = new Function("jiraEntryVisible", "jiraBotName", "selectedBot", `${script} return deleteThreadQuestion("t-1", "Ferry");`);
      return [["melosys", "melosys"], ["melosys", "other"], [null, "melosys"]].map(([jira, selected]) => ask(jiraEntryVisible, jira, selected));
    };
    const en = 'Delete thread "Ferry" and all its messages?', nb = "Vil du slette samtalen «Ferry» og alle meldingene i den?";
    expect(await asked("default")).toEqual(['Delete thread "Ferry", all its messages and the Jira drafts in it that are not saved?', en, en]);
    expect(await asked("nais")).toEqual(["Vil du slette samtalen «Ferry», alle meldingene i den og Jira-utkastene som ikke er lagret?", nb, nb]);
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
