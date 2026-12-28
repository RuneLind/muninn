/**
 * The copilot-sdk half of the declared tool surface, driven from the top layer
 * (`runCaptureOneShot` → `tracedOneShot` → `executeOneShot`) down to the
 * session options the connector hands `createSession`. `"none"` and `"bot"`
 * work as before; `{ read }`, `{ web }` and `{ readSearch }` never reach a
 * session; `{ mcpTools }` builds an allow-listed session and reads its tool
 * list back before the prompt is sent.
 *
 * Its own `bun test` link: it calls `mock.module` on the Copilot SDK, which
 * invalidates that module for the whole process (root `CLAUDE.md`, Testing).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { classifyFailure } from "../failure.ts";
import { ShownText } from "../../core/shown-text.ts";
import { loggedOn } from "../../test/logged.ts";

const sessions: Array<Record<string, unknown>> = [];
const deleted: string[] = [];
const sent: string[] = [];
const abortedSessions: string[] = [];
/** Called at that step of a call that a signal can stop. */
let at: { list?: () => void; create?: () => void; send?: () => void } = {};
/** What the runtime never answers, by step, and what it was asked then. */
let stuck: { step: string; answer: Promise<never> } | undefined;
const asked: string[] = [];
async function step(name: string): Promise<void> {
  asked.push(name);
  if (stuck?.step === name) await stuck.answer;
}
/** A `session.error` the runtime reports, then throws the message of, as the SDK does. */
let sessionError: { message: string; errorType: string; statusCode?: number } | undefined;
/** What the fake runtime reports as the session's tools; by default, what `availableTools` allowed. */
let reportTools: ((opts: Record<string, unknown>) => Array<{ name: string }> | null) | undefined;

mock.module("@github/copilot-sdk", () => ({
  approveAll: () => ({ kind: "approved" }),
  CopilotClient: class {
    async start() {}
    async stop() {}
    async listModels() { at.list?.(); await step("list"); return []; }
    async deleteSession(id: string) { deleted.push(id); await step("delete"); if (stuck?.step === "disconnect") throw new Error("not deleted"); }
    async createSession(opts: Record<string, unknown>) {
      sessions.push(opts);
      at.create?.();
      await step(opts.streaming ? "create" : "create-helper");
      const id = `s${sessions.length}`;
      const allowed = ((opts.availableTools as string[] | undefined) ?? []).map((t) => ({ name: t.replace(/^mcp:/, "") }));
      const handlers: ((e: unknown) => void)[] = [];
      return {
        sessionId: id,
        on: (handler: (e: unknown) => void) => { handlers.push(handler); return () => {}; },
        sendAndWait: async () => {
          sent.push(id);
          if (at.send) {
            at.send();
            return new Promise(() => {}); // the runtime never says that it stopped
          }
          if (sessionError) {
            const events = [
              { type: "assistant.message_delta", data: { deltaContent: "First." } },
              { type: "tool.execution_start", data: { toolName: "view", toolCallId: "t", arguments: {} } },
              { type: "assistant.message_delta", data: { deltaContent: "Sec" } },
              { type: "tool.execution_start", agentId: "sub", data: { toolName: "view", toolCallId: "u", arguments: {} } },
              { type: "assistant.message_delta", agentId: "sub", data: { deltaContent: "Subagent notes" } },
              { type: "assistant.message_delta", data: { deltaContent: "ond" } },
              { type: "subagent.failed", data: { toolCallId: "u", agentDisplayName: "Helper", error: sessionError.message } },
              { type: "session.error", data: sessionError },
            ];
            for (const e of events) for (const h of handlers) h(e);
            throw new Error(sessionError.message);
          }
          return { data: { content: "ok" } };
        },
        abort: async () => { abortedSessions.push(id); await step("abort"); },
        disconnect: () => step("disconnect"),
        rpc: { tools: {
          initializeAndValidate: async () => ({}),
          getCurrentMetadata: async () => ({ tools: reportTools ? reportTools(opts) : allowed }),
        } },
      };
    }
  },
}));

const { driveBot, driveCapture, driveConfig } = await import("../../test/one-shot-drive.ts");
const { copilotNamedToolsSession, executePrompt } = await import("./copilot-sdk.ts");
const { executeOneShot } = await import("../one-shot.ts");
const { callHaikuViaCopilot } = await import("../haiku-direct.ts");
const { __resetSelfCheckForTest, selfCheck } = await import("../../dashboard/self-check.ts");

let botDir: string;
let agentRoot: string;
const savedAgentCwd = process.env.MUNINN_AGENT_CWD;

beforeAll(() => {
  botDir = testTempDirSync(join(tmpdir(), "copilot-surface-"));
  agentRoot = join(botDir, "agent-home");
  process.env.MUNINN_AGENT_CWD = agentRoot;
  writeFileSync(join(botDir, ".mcp.json"), JSON.stringify({ mcpServers: {
    stub: { command: "true", args: [] },
    yggdrasil: { type: "http", url: "http://127.0.0.1:1/mcp" },
    hivemind: { type: "http", url: "http://127.0.0.1:2/mcp" },
  } }));
});

afterAll(() => {
  rmSync(botDir, { recursive: true, force: true });
  if (savedAgentCwd === undefined) delete process.env.MUNINN_AGENT_CWD;
  else process.env.MUNINN_AGENT_CWD = savedAgentCwd;
});

beforeEach(() => {
  sessions.length = 0;
  deleted.length = 0;
  sent.length = 0;
  abortedSessions.length = 0;
  at = {};
  stuck = undefined;
  asked.length = 0;
  reportTools = undefined;
  sessionError = undefined;
});

const copilotBot = () => driveBot(botDir, { connector: "copilot-sdk", model: "claude-sonnet-4.5" });

describe("copilot-sdk session options, driven from runCaptureOneShot", () => {
  test('"bot": the bot\'s MCP servers, nothing excluded', async () => {
    await driveCapture(copilotBot(), "bot");
    expect(Object.keys(sessions[0]!.mcpServers as object)).toEqual(["stub", "yggdrasil", "hivemind"]);
    expect(sessions[0]!.workingDirectory).toBe(botDir);
    expect("availableTools" in sessions[0]!).toBe(false);
    expect("excludedTools" in sessions[0]!).toBe(false);
  });

  test('"none": every tool source excluded, no MCP servers', async () => {
    await driveCapture(copilotBot(), "none");
    expect("mcpServers" in sessions[0]!).toBe(false);
    expect(sessions[0]!.excludedTools).toEqual(["builtin:*", "mcp:*", "custom:*"]);
  });

  test("{ read }, { web } and { readSearch } are refused before a session exists", async () => {
    await expect(driveCapture(copilotBot(), { read: ["/tmp/frames"] })).rejects.toThrow(/cannot run a \{ read \}/);
    await expect(driveCapture(copilotBot(), { web: true })).rejects.toThrow(/cannot run a \{ web \}/);
    await expect(driveCapture(copilotBot(), { readSearch: ["/tmp/snap"] })).rejects.toThrow(/cannot run a \{ readSearch \}/);
    expect(sessions).toHaveLength(0);
  });

  test("the connector refuses a fenced surface on its own, for a caller that skips executeOneShot", async () => {
    await expect(
      executePrompt("p", driveConfig, { ...copilotBot(), toolSurface: { web: true } }),
    ).rejects.toThrow(/copilot-sdk: the \{ web \} tool surface is not supported/);
    expect(sessions).toHaveLength(0);
  });
});

test.each([
  ["limit", { errorType: "quota" }],
  ["login", { errorType: "authentication" }],
  ["busy", { errorType: "query", statusCode: 429 }],
  ["too_long", { errorType: "context_limit", statusCode: 400 }],
] as const)("a session error keeps the runtime's type and status: %s", async (kind, data) => {
  sessionError = { message: "Execution failed", ...data };
  const shown = new ShownText();
  const error = await executePrompt("p", driveConfig, copilotBot(), undefined, shown.follow(() => {})).catch((e) => e);
  expect(shown.text()).toBe("First.\n\nSecond");
  expect((error as Error).message).toBe("Execution failed");
  expect(classifyFailure(error)).toBe(kind);
});

test("a failed subagent's error is logged, on nais without its text", async () => {
  sessionError = { message: "Cannot handle Ola Nordmann", errorType: "query" };
  const ask = () => executePrompt("p", driveConfig, copilotBot()).catch(() => {});
  expect(await loggedOn("default", ask)).toContain("Subagent failed: Helper — Cannot handle Ola Nordmann");
  const log = await loggedOn("nais", ask);
  expect(log).toContain("Subagent failed: Helper — (26 characters)");
  expect(log).not.toContain("Nordmann");
});

describe("a call with a signal, the chat connector's and the helper's", () => {
  const calls = {
    chat: (signal: AbortSignal) => executeOneShot("p", driveConfig, copilotBot(), { toolSurface: "none", signal }),
    helper: (signal: AbortSignal) => callHaikuViaCopilot("p", { source: "t", model: "m", signal }),
  };
  for (const [name, call] of Object.entries(calls)) {
    test(`${name}: aborted before, while its session is made, and while it waits`, async () => {
      const stopped = new Error("stopped");
      await expect(call(AbortSignal.abort(stopped))).rejects.toBe(stopped);
      const early = new AbortController();
      at = { list: () => early.abort(stopped) };
      await expect(call(early.signal)).rejects.toBe(stopped);
      expect(sessions).toHaveLength(0);
      for (const step of ["create", "send"] as const) {
        const stop = new AbortController();
        at = { [step]: () => stop.abort(stopped) };
        await expect(call(stop.signal)).rejects.toBe(stopped);
      }
      expect(sent).toEqual(["s2"]);
      expect(abortedSessions).toContain("s2");
      expect(deleted).toEqual(["s1", "s2"]);
    });
  }

  test("openai-compat refuses one, since it would not end the turn", async () => {
    await expect(executeOneShot("p", driveConfig, driveBot(botDir, { connector: "openai-compat" }), { toolSurface: "none", signal: new AbortController().signal })).rejects.toThrow("takes no signal");
  });
});

describe("copilot-sdk { mcpTools }: an allow list of tool names", () => {
  const surface = { mcpTools: { yggdrasil: ["search", "list_files"] } };

  test("only the named servers, each filtered to its tools; availableTools names exactly those; nothing discovered from disk", async () => {
    await driveCapture(copilotBot(), surface);
    const o = sessions[0]!;
    expect(Object.keys(o.mcpServers as object)).toEqual(["yggdrasil"]);
    expect((o.mcpServers as Record<string, { tools: string[] }>).yggdrasil!.tools).toEqual(["search", "list_files"]);
    expect(o.availableTools).toEqual(["mcp:yggdrasil-search", "mcp:yggdrasil-list_files"]);
    expect(o.excludedTools).toEqual(["builtin:*", "custom:*"]);
    expect(o.customAgents).toEqual([]);
    expect(o.skipCustomInstructions).toBe(true);
    expect(o.enableSkills).toBe(false);
    expect(o.skillDirectories).toEqual([]);
    expect(o.enableSessionStore).toBe(false);
    expect(o.memory).toEqual({ enabled: false });
    expect(o.pluginDirectories).toEqual([]);
    expect(o.instructionDirectories).toEqual([]);
    expect(o.enableConfigDiscovery).toBe(false);
    expect(o.enableOnDemandInstructionDiscovery).toBe(false);
    expect(o.enableFileHooks).toBe(false);
    // Its working directory is an empty agent home, not the bot folder with its CLAUDE.md.
    expect(o.workingDirectory).toBe(join(agentRoot, ".mcp-tools"));
    expect(sent).toEqual(["s1"]);
  });

  test("the permission handler approves a listed MCP tool and rejects everything else", async () => {
    await driveCapture(copilotBot(), surface);
    const handle = sessions[0]!.onPermissionRequest as (r: Record<string, unknown>, i: unknown) => { kind: string };
    const inv = { sessionId: "s1" };
    // The runtime names the tool by its wire name (measured): server + "-" + tool.
    expect(handle({ kind: "mcp", serverName: "yggdrasil", toolName: "yggdrasil-search", toolTitle: "search" }, inv).kind).toBe("approve-once");
    expect(handle({ kind: "mcp", serverName: "yggdrasil", toolName: "yggdrasil-read_source", toolTitle: "read_source" }, inv).kind).toBe("reject");
    expect(handle({ kind: "mcp", serverName: "hivemind", toolName: "hivemind-search", toolTitle: "search" }, inv).kind).toBe("reject");
    expect(handle({ kind: "mcp", serverName: "yggdrasil", toolName: "search", toolTitle: "search" }, inv).kind).toBe("reject");
    expect(handle({ kind: "shell", fullCommandText: "ls" }, inv).kind).toBe("reject");
    expect(handle({ kind: "read", path: "/etc/hosts" }, inv).kind).toBe("reject");
  });

  test("a session that reports a tool it was not given is deleted and refused before the prompt", async () => {
    reportTools = () => [{ name: "yggdrasil-search" }, { name: "bash" }];
    await expect(driveCapture(copilotBot(), surface)).rejects.toThrow(/holds tools it was not given \(bash\)/);
    expect(deleted).toEqual(["s1"]);
    expect(sent).toEqual([]);
  });

  test("a session holding no tools is deleted and refused, naming every missing tool", async () => {
    reportTools = () => [];
    await expect(driveCapture(copilotBot(), surface)).rejects.toThrow(
      /missing listed tools \(yggdrasil-search, yggdrasil-list_files\)/,
    );
    expect(deleted).toEqual(["s1"]);
    expect(sent).toEqual([]);
  });

  test("a session holding only some of the listed tools is deleted and refused, naming the missing one", async () => {
    reportTools = () => [{ name: "yggdrasil-search" }];
    await expect(driveCapture(copilotBot(), surface)).rejects.toThrow(/missing listed tools \(yggdrasil-list_files\)/);
    expect(deleted).toEqual(["s1"]);
    expect(sent).toEqual([]);
  });

  test("a listed tool the bot's config.json excludes is refused before a session exists, in each Copilot form and the plain Claude Code ones", () => {
    for (const pattern of ["yggdrasil-search", "mcp:yggdrasil-search", "mcp__yggdrasil__search", "mcp__yggdrasil", "yggdrasil-*", "mcp:*"]) {
      expect(() =>
        copilotNamedToolsSession({ ...copilotBot(), excludedTools: [pattern] }, { mcpTools: { yggdrasil: ["search"] } }),
      ).toThrow(/lists yggdrasil\/search, which .* config\.json excludes/);
    }
    expect(sessions).toHaveLength(0);
  });

  test.each(["mcp__yggdrasil__*", "mcp__yggdrasil__sea*", "mcp__ygg*"])(
    "a listed tool the Claude Code glob %s excludes is refused before a session exists",
    (pattern) => {
      expect(() =>
        copilotNamedToolsSession({ ...copilotBot(), excludedTools: [pattern] }, { mcpTools: { yggdrasil: ["search"] } }),
      ).toThrow(/lists yggdrasil\/search, which .* config\.json excludes/);
      expect(sessions).toHaveLength(0);
    },
  );

  test.each(["mcp__foo_bar__t", "mcp__foo_bar", "mcp__foo_bar__*"])(
    'a server "foo.bar" is matched by its Claude Code name in %s (non-name characters become "_")',
    (pattern) => {
      // Measured on CLI 2.1.327: a server "foo.bar baz@q" with a tool "t.x" is offered as mcp__foo_bar_baz_q__t_x.
      const dotted = testTempDirSync(join(tmpdir(), "copilot-dotted-"));
      try {
        writeFileSync(join(dotted, ".mcp.json"), JSON.stringify({ mcpServers: { "foo.bar": { type: "http", url: "http://127.0.0.1:3/mcp" } } }));
        const bot = driveBot(dotted, { connector: "copilot-sdk", model: "claude-sonnet-4.5" });
        expect(() => copilotNamedToolsSession({ ...bot, excludedTools: [pattern] }, { mcpTools: { "foo.bar": ["t"] } })).toThrow(
          /lists foo\.bar\/t, which .* config\.json excludes/,
        );
        expect(() => copilotNamedToolsSession({ ...bot, excludedTools: ["mcp__foo_baz__t"] }, { mcpTools: { "foo.bar": ["t"] } })).not.toThrow();
      } finally {
        rmSync(dotted, { recursive: true, force: true });
      }
    },
  );

  test("the bot's other exclusions are not carried into the session: the allow list already leaves those tools out", () => {
    const o = copilotNamedToolsSession(
      { ...copilotBot(), excludedTools: ["yggdrasil-impact", "hivemind-*"] },
      { mcpTools: { yggdrasil: ["search"] } },
    );
    expect(o.excludedTools).toEqual(["builtin:*", "custom:*"]);
  });

  test("a runtime that reports no tool list is refused (fails closed)", async () => {
    reportTools = () => null;
    await expect(driveCapture(copilotBot(), surface)).rejects.toThrow(/reported no tool list/);
    expect(sent).toEqual([]);
  });

  test("a server the bot's .mcp.json does not hold, or a never-listed tool, is refused before a session exists", async () => {
    await expect(driveCapture(copilotBot(), { mcpTools: { serena: ["find_symbol"] } })).rejects.toThrow(/names server "serena"/);
    await expect(driveCapture(copilotBot(), { mcpTools: { yggdrasil: ["read_source"] } })).rejects.toThrow(/may not list yggdrasil\/read_source/);
    expect(sessions).toHaveLength(0);
  });
});

describe("the self-check beside a Copilot call that never answers", () => {
  const HELD = "Not checked again: a call from an earlier check has not ended.";
  const savedBots = process.env.MUNINN_BOTS_DIR;
  const savedBackend = process.env.HAIKU_BACKEND;
  beforeEach(() => {
    const bots = testTempDirSync(join(tmpdir(), "copilot-self-check-"));
    mkdirSync(join(bots, "alfa"));
    writeFileSync(join(bots, "alfa", "CLAUDE.md"), "# Bot\n");
    writeFileSync(join(bots, "alfa", "config.json"), JSON.stringify({ connector: "copilot-sdk", model: "m" }));
    process.env.MUNINN_BOTS_DIR = bots;
    process.env.HAIKU_BACKEND = "copilot";
    __resetSelfCheckForTest({ modelMs: 200, localMs: 50, reuseMs: 0 });
  });
  afterAll(() => {
    __resetSelfCheckForTest();
    for (const [name, value] of [["MUNINN_BOTS_DIR", savedBots], ["HAIKU_BACKEND", savedBackend]] as const) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  });
  const details = async () => {
    const { items } = await selfCheck(driveConfig);
    return ["chat-model", "helper-model"].map((kind) => items.find((i) => i.kind === kind)!.detail.replace(/ Not tested with .*/, ""));
  };
  const OK = "The model answered.";
  // By the step that hangs: what each of the two items says at the first check, and which are held back after it.
  const cases = {
    list: [[expect.stringMatching(/^No answer/), OK], [HELD, OK]],
    create: [[expect.stringMatching(/^No answer/), OK], [HELD, OK]],
    "create-helper": [[OK, "No answer before the time limit."], [OK, HELD]],
    delete: [[OK, OK], [HELD, HELD]],
    disconnect: [[OK, OK], [HELD, HELD]],
  } as const;
  for (const [name, [first, later]] of Object.entries(cases)) {
    test(`${name}: at most one such call is alive, and the item is checked again when it has ended`, async () => {
      const { promise, reject } = Promise.withResolvers<never>();
      promise.catch(() => {});
      stuck = { step: name, answer: promise };
      expect(await details()).toEqual([...first]);
      for (let i = 0; i < 4; i++) expect(await details()).toEqual([...later]);
      expect(asked.filter((s) => s === name)).toHaveLength(name.startsWith("d") ? 2 : 1);
      stuck = undefined;
      reject(new Error("gone"));
      await Bun.sleep(10);
      expect(await details()).toEqual([OK, OK]);
    });
  }

  test("abort: a session that is not ended holds back both", async () => {
    const { promise, reject } = Promise.withResolvers<never>();
    promise.catch(() => {});
    stuck = { step: "abort", answer: promise };
    at = { send: () => {} }; // hangs until it is aborted
    await details();
    for (let i = 0; i < 3; i++) expect(await details()).toEqual([HELD, HELD]);
    expect(abortedSessions.length).toBeLessThanOrEqual(3); // the chat session's own time limit and its item's both abort it
    reject(new Error("gone"));
  });
});
