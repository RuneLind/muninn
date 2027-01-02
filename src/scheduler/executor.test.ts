import { test, expect, describe, mock } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testTempDirSync } from "../test/temp-dir.ts";

// Mock DB to prevent real SQL calls. `dbThrows` makes `getDb()` throw the way
// the real one does when the pool was never opened — see the trackUsage case.
let dbThrows = false;
mock.module("../db/client.ts", () => ({
  getDb: () => {
    if (dbThrows) throw new Error("Database not initialized — call initDb() first");
    const sql = (_strings: TemplateStringsArray, ..._values: any[]) =>
      Promise.resolve([]);
    return sql;
  },
}));

// Capture span writes so we can assert tool child spans land under the
// watcher:<type> root span (attachToolSpans → Tracer → saveSpan).
const saveSpanCalls: Array<Record<string, unknown>> = [];
mock.module("../db/traces.ts", () => ({
  saveSpan: async (params: Record<string, unknown>) => { saveSpanCalls.push(params); },
  updateSpan: async () => {},
}));
// Spread the REAL module: `mock.module` swaps the whole registry entry, so a
// one-key stub deletes every other export for this process — and `spawnHaiku`
// now reaches `resolveServingProfile` through the CLI-refusal guard.
const realConfig = await import("../config.ts");
mock.module("../config.ts", () => ({
  ...realConfig,
  loadConfig: () => ({ tracingEnabled: true, tracingCaptureToolOutputs: true }),
}));

const { spawnHaiku, trackUsage, HAIKU_TIMEOUT_MS, parseHaikuJson, parseLegacyHaikuOutput, readAndParseHaikuStream, buildHaikuArgs, claudeResultToHaiku, _resetSpawnWarningsForTests } =
  await import("./executor.ts");
const { attachToolSpans } = await import("../core/tool-spans.ts");
const { endedCut } = await import("../ai/answer-stop.ts");
const { resolveAgentCwd } = await import("../ai/agent-cwd.ts");
const REPO_ROOT = join(import.meta.dir, "..", "..");
const { Tracer } = await import("../tracing/index.ts");

/** Build a ReadableStream from NDJSON lines (mimics `claude` stream-json stdout). */
function ndjsonStream(lines: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const body = lines.join("\n") + "\n";
  return new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode(body));
      controller.close();
    },
  });
}

/**
 * Any cwd-less `spawnHaiku` call resolves its cwd via
 * `resolveAgentCwd` and CREATES it — in the developer's real
 * `~/.muninn/agent-cwd` unless redirected. Every test in this file that reaches a
 * real spawn goes through here so the suite leaves nothing in `$HOME`.
 */
async function withScratchAgentCwd(body: () => Promise<void>): Promise<void> {
  const previous = process.env.MUNINN_AGENT_CWD;
  const scratch = testTempDirSync(join(tmpdir(), "muninn-executor-test-"));
  process.env.MUNINN_AGENT_CWD = scratch;
  try {
    await body();
  } finally {
    if (previous === undefined) delete process.env.MUNINN_AGENT_CWD;
    else process.env.MUNINN_AGENT_CWD = previous;
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Put a HANGING `claude` on PATH for the duration of `body`.
 *
 * `spawnHaiku` shells out to the real `claude` binary, and the timeout test used
 * to rely on "it won't be found or it will hang — either way it exceeds 100ms".
 * Those two are not the same outcome: a missing binary makes `Bun.spawn` throw
 * `Executable not found in $PATH` immediately, which is neither of the messages
 * the assertion accepts. CI has no `claude`, so it failed there and nowhere else.
 *
 * Installing a stub is better than widening the assertion to accept "not found":
 * a widened assertion would pass on CI while exercising NONE of the timeout path
 * it exists for. With the stub, the same real kill runs on every host.
 */
async function withStubClaude(body: () => Promise<void>): Promise<void> {
  const bin = testTempDirSync(join(tmpdir(), "muninn-stub-bin-"));
  // Longer than any timeout a test here passes, so the kill is always ours.
  writeFileSync(join(bin, "claude"), "#!/bin/sh\nsleep 30\n", { mode: 0o755 });
  const previous = process.env.PATH;
  process.env.PATH = `${bin}:${previous ?? ""}`;
  try {
    await body();
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
    rmSync(bin, { recursive: true, force: true });
  }
}

describe("spawnHaiku timeout", () => {
  test("HAIKU_TIMEOUT_MS defaults to 60s", () => {
    expect(HAIKU_TIMEOUT_MS).toBe(60_000);
  });

  test("kills hanging process after timeout", async () => {
    // A stub `claude` that sleeps 30s, so the 100ms budget is what ends this and
    // the outcome does not depend on whether the host has the CLI installed.
    await withStubClaude(async () => {
      await withScratchAgentCwd(async () => {
        // The message reports ELAPSED, then the budget in parens — elapsed is a real
        // measurement (103ms here) and must not be asserted exactly. The budget is
        // the deterministic half. Elapsed is what distinguishes a genuine timeout
        // from a laptop-sleep artifact, where a 60s timer fires ~17 min after arming.
        await expect(
          spawnHaiku("test", { source: "timeout-test", entrypoint: "test", botName: "test-bot", timeoutMs: 100 }),
        ).rejects.toThrow(/timed out after \d+ms \(budget 100ms\)/);
      });
    });
  });

  test("clearTimeout runs in finally block even on success", async () => {
    // Verify the try/finally pattern: timer is cleared on normal exit
    const proc = Bun.spawn(["echo", "done"], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });

    let timerCleared = false;
    let timeoutTimer: ReturnType<typeof setTimeout>;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutTimer = setTimeout(() => {
        reject(new Error("should not fire"));
      }, 5000);
    });

    try {
      await Promise.race([proc.exited, timeoutPromise]);
    } finally {
      clearTimeout(timeoutTimer!);
      timerCleared = true;
    }

    expect(timerCleared).toBe(true);
  });
});

describe("parseLegacyHaikuOutput (fallback parse)", () => {
  test("recovers result + tokens + turns + cost from a legacy single-JSON blob", () => {
    const blob = JSON.stringify({
      type: "result",
      result: "hello world",
      num_turns: 3,
      total_cost_usd: 0.0042,
      usage: {
        input_tokens: 10,
        cache_creation_input_tokens: 5,
        cache_read_input_tokens: 2,
        output_tokens: 7,
      },
      modelUsage: { "claude-haiku-4-5-20251001": { costUSD: 0.0042 } },
    });
    const r = parseLegacyHaikuOutput(blob, "fallback-model");
    expect(r.result).toBe("hello world");
    expect(r.inputTokens).toBe(17); // 10 + 5 + 2
    expect(r.outputTokens).toBe(7);
    expect(r.model).toBe("claude-haiku-4-5-20251001");
    expect(r.numTurns).toBe(3);
    expect(r.costUsd).toBe(0.0042);
    expect(r.toolCalls).toBeUndefined();
  });

  test("normalizes CLI-2.x result-as-object and falls back to effectiveModel", () => {
    const blob = JSON.stringify({
      result: { content: [{ type: "text", text: "boxed answer" }] },
    });
    const r = parseLegacyHaikuOutput(blob, "eff-model");
    expect(r.result).toBe("boxed answer");
    expect(r.model).toBe("eff-model");
    expect(r.inputTokens).toBe(0);
  });
});

describe("readAndParseHaikuStream", () => {
  const assistantWithTool = JSON.stringify({
    type: "assistant",
    message: {
      model: "claude-haiku-4-5-20251001",
      content: [{ type: "tool_use", id: "toolu_01", name: "mcp__gmail__search_emails", input: { query: "is:unread" } }],
      usage: { input_tokens: 100, output_tokens: 5 },
    },
  });
  const toolResult = JSON.stringify({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "toolu_01", content: "2 emails", is_error: false }] },
  });
  const assistantText = JSON.stringify({
    type: "assistant",
    message: { model: "claude-haiku-4-5-20251001", content: [{ type: "text", text: "[]" }], usage: { input_tokens: 120, output_tokens: 3 } },
  });
  const resultEvent = JSON.stringify({
    type: "result", result: "[]", num_turns: 2, total_cost_usd: 0.001,
    usage: { input_tokens: 120, output_tokens: 8 },
  });

  test("complete stream yields a result with parsed tool calls", async () => {
    const { result, rawLines } = await readAndParseHaikuStream(
      ndjsonStream([assistantWithTool, toolResult, assistantText, resultEvent]),
      performance.now(), undefined, "test-bot",
    );
    expect(result).not.toBeNull();
    expect(result!.result).toBe("[]");
    expect(result!.toolCalls).toHaveLength(1);
    expect(result!.toolCalls![0]!.name).toBe("mcp__gmail__search_emails");
    expect(result!.toolCalls![0]!.output).toBe("2 emails");
    expect(rawLines.length).toBe(4);
  });

  test("stream missing the result event returns null (drops to legacy fallback)", async () => {
    // The known CLI bug: the CLI degrades to a single legacy JSON blob with no
    // stream `result` event. readAndParseHaikuStream returns null, and the raw
    // blob feeds parseLegacyHaikuOutput — exactly spawnHaiku's fallback path.
    const legacyBlob = JSON.stringify({ result: "recovered", usage: { input_tokens: 4, output_tokens: 2 } });
    const { result, rawLines } = await readAndParseHaikuStream(
      ndjsonStream([legacyBlob]), performance.now(), undefined, "test-bot",
    );
    expect(result).toBeNull();
    const recovered = parseLegacyHaikuOutput(rawLines.join("\n"), "eff");
    expect(recovered.result).toBe("recovered");
    expect(recovered.inputTokens).toBe(4);
    expect(recovered.outputTokens).toBe(2);
  });
});

/**
 * The flag policy is the whole point of the bot-dir → agent-home move: what a
 * spawn used to absorb implicitly from its cwd (persona, MCP) it must now ask for
 * by name. Each of these is silent when wrong — a persona-less reminder still
 * reads fine, a fenced-off Gmail watcher still returns `[]`.
 */
describe("buildHaikuArgs", () => {
  const base = { prompt: "hi", model: "claude-haiku-4-5-20251001" };

  /** A bot dir shaped like jarvis's: three servers, an allow-list that grants writes too. */
  function jarvisLike(root: string): string {
    const botDir = join(root, "jarvis");
    mkdirSync(join(botDir, ".claude"), { recursive: true });
    writeFileSync(
      join(botDir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          knowledge: { type: "stdio", command: "uv", args: ["--directory", "../../../huginn", "run", "x.py"] },
          gmail: { type: "stdio", command: "npx", args: ["-y", "@gongrzhe/server-gmail-autoauth-mcp"] },
          "google-calendar": { type: "stdio", command: "bash", args: ["-c", "exec npx -y cal"] },
        },
      }),
    );
    writeFileSync(
      join(botDir, ".claude", "settings.json"),
      JSON.stringify({
        permissions: {
          allow: [
            "mcp__gmail__search_emails", "mcp__gmail__read_email", "mcp__gmail__send_email",
            "mcp__gmail__create_filter", "mcp__gmail__list_email_labels",
            "mcp__google-calendar__create-event", "WebFetch", "Read",
          ],
        },
        enableAllProjectMcpServers: true,
      }),
    );
    // The file Claude Code itself writes when a permission is approved in place.
    writeFileSync(
      join(botDir, ".claude", "settings.local.json"),
      JSON.stringify({ permissions: { allow: ["mcp__jetbrains__execute_terminal_command"] } }),
    );
    return botDir;
  }

  const flag = (args: string[], name: string) => {
    const i = args.indexOf(name);
    return i === -1 ? undefined : args[i + 1];
  };

  test("fails closed: no surface means no built-in tool and no MCP source", () => {
    const args = buildHaikuArgs(base);
    expect(flag(args, "--tools")).toBe("");
    expect(args).toContain("--strict-mcp-config");
    expect(args).not.toContain("--mcp-config");
    expect(args).not.toContain("--settings");
    expect(args).not.toContain("--permission-mode");
    expect(args).not.toContain("--system-prompt");
  });

  test("a botDir without the gmail-read opt-in is still tool-less", () => {
    const root = testTempDirSync(join(tmpdir(), "muninn-haiku-args-"));
    try {
      const args = buildHaikuArgs({ ...base, botDir: jarvisLike(root) });
      expect(flag(args, "--tools")).toBe("");
      expect(args).not.toContain("--mcp-config");
      expect(args).not.toContain("--settings");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("gmail-read: the Gmail server only, the three read tools, dontAsk, the writes removed", () => {
    const root = testTempDirSync(join(tmpdir(), "muninn-haiku-args-"));
    try {
      const args = buildHaikuArgs({ ...base, botDir: jarvisLike(root), toolSurface: "gmail-read" });

      // ToolSearch only: the Gmail tools are deferred and load through it, and
      // no Bash/Read/WebSearch exists for a user-scope pre-approval to reach.
      expect(flag(args, "--tools")).toBe("ToolSearch");
      expect(flag(args, "--permission-mode")).toBe("dontAsk");

      const mcp = JSON.parse(flag(args, "--mcp-config")!);
      expect(Object.keys(mcp.mcpServers)).toEqual(["gmail"]);
      expect(mcp.mcpServers.gmail.command).toBe("npx");
      // --mcp-config is variadic: last position means a bare positional can never
      // be swallowed as a second config.
      expect(args.indexOf("--mcp-config")).toBe(args.length - 2);
      expect(args).toContain("--strict-mcp-config");

      const settings = JSON.parse(flag(args, "--settings")!);
      // Only the bot's own grants that are reads; send/filter/calendar/local grants stay out.
      expect(settings).toEqual({
        permissions: {
          allow: ["ToolSearch", "mcp__gmail__search_emails", "mcp__gmail__read_email", "mcp__gmail__list_email_labels"],
          defaultMode: "dontAsk",
        },
      });

      const disallowed = flag(args, "--disallowedTools")!.split(",");
      expect(disallowed).toContain("mcp__gmail__send_email");
      expect(disallowed).toContain("mcp__gmail__create_filter");
      expect(disallowed).not.toContain("mcp__gmail__search_emails");
      expect(args).not.toContain("--allowedTools");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("gmail-read keeps a read the bot does not allow out of the allow list", () => {
    const root = testTempDirSync(join(tmpdir(), "muninn-haiku-args-"));
    try {
      const botDir = join(root, "b");
      mkdirSync(join(botDir, ".claude"), { recursive: true });
      writeFileSync(join(botDir, ".mcp.json"), JSON.stringify({ mcpServers: { "Gmail-Work": { command: "npx" } } }));
      writeFileSync(join(botDir, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: ["mcp__Gmail-Work__search_emails"] } }));
      let settings = JSON.parse(flag(buildHaikuArgs({ ...base, botDir, toolSurface: "gmail-read" }), "--settings")!);
      expect(settings.permissions.allow).toEqual(["ToolSearch", "mcp__Gmail-Work__search_emails"]);

      // A server-wide grant covers the three reads, and only them.
      writeFileSync(join(botDir, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: ["mcp__Gmail-Work"] } }));
      settings = JSON.parse(flag(buildHaikuArgs({ ...base, botDir, toolSurface: "gmail-read" }), "--settings")!);
      expect(settings.permissions.allow).toEqual([
        "ToolSearch", "mcp__Gmail-Work__search_emails", "mcp__Gmail-Work__read_email", "mcp__Gmail-Work__list_email_labels",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("gmail-read keeps the bot's deny: a denied read is not allowed, and the deny is carried", () => {
    const root = testTempDirSync(join(tmpdir(), "muninn-haiku-args-"));
    try {
      writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: { gmail: { command: "npx" } } }));
      mkdirSync(join(root, ".claude"), { recursive: true });
      writeFileSync(
        join(root, ".claude", "settings.json"),
        JSON.stringify({ permissions: { allow: ["mcp__gmail"], deny: ["mcp__gmail__read_email", "Bash"] } }),
      );
      let settings = JSON.parse(flag(buildHaikuArgs({ ...base, botDir: root, toolSurface: "gmail-read" }), "--settings")!);
      expect(settings).toEqual({
        permissions: {
          allow: ["ToolSearch", "mcp__gmail__search_emails", "mcp__gmail__list_email_labels"],
          // Only the Gmail rules travel; `Bash` names no tool on this surface.
          deny: ["mcp__gmail__read_email"],
          defaultMode: "dontAsk",
        },
      });

      // A server-wide deny in the LOCAL file beats the shared file's allow.
      writeFileSync(join(root, ".claude", "settings.local.json"), JSON.stringify({ permissions: { deny: ["mcp__gmail__*"] } }));
      settings = JSON.parse(flag(buildHaikuArgs({ ...base, botDir: root, toolSurface: "gmail-read" }), "--settings")!);
      expect(settings.permissions.allow).toEqual(["ToolSearch"]);
      expect(settings.permissions.deny).toEqual(["mcp__gmail__read_email", "mcp__gmail__*"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("gmail-read carries a bare server-wide deny (mcp__<key>)", () => {
    // Without the carry, a user-scope allow naming `mcp__gmail` re-grants the reads.
    const root = testTempDirSync(join(tmpdir(), "muninn-haiku-args-"));
    try {
      writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: { gmail: { command: "npx" } } }));
      mkdirSync(join(root, ".claude"), { recursive: true });
      writeFileSync(
        join(root, ".claude", "settings.json"),
        JSON.stringify({ permissions: { allow: ["mcp__gmail__*"], deny: ["mcp__gmail"] } }),
      );
      const settings = JSON.parse(flag(buildHaikuArgs({ ...base, botDir: root, toolSurface: "gmail-read" }), "--settings")!);
      expect(settings.permissions.allow).toEqual(["ToolSearch"]);
      expect(settings.permissions.deny).toEqual(["mcp__gmail"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("gmail-read on a bot with no Gmail server falls back to the tool-less spawn", () => {
    const root = testTempDirSync(join(tmpdir(), "muninn-haiku-args-"));
    try {
      writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: { knowledge: { command: "uv" } } }));
      const args = buildHaikuArgs({ ...base, botDir: root, toolSurface: "gmail-read" });
      expect(flag(args, "--tools")).toBe("");
      expect(args).not.toContain("--mcp-config");
      expect(args).not.toContain("--permission-mode");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("keeps the stream-json contract the parser depends on", () => {
    const args = buildHaikuArgs(base);
    expect(args.slice(0, 3)).toEqual(["claude", "-p", "hi"]);
    expect(args).toContain("--verbose");
    expect(args[args.indexOf("--output-format") + 1]).toBe("stream-json");
    expect(args[args.indexOf("--model") + 1]).toBe("claude-haiku-4-5-20251001");
  });
});

/**
 * The whole PR reduces to ONE production line — the `cwd:` on `Bun.spawn`. The
 * removed `spawnCwd` seam used to pin it; nothing did afterwards, and passing
 * `botDir` through to `cwd` by accident would silently restore every symptom
 * (repo CLAUDE.md reloaded, transcripts back in the developer's project folder)
 * while every other test stayed green.
 */
describe("spawnHaiku cwd", () => {
  test("always runs in the agent home, even when a botDir is supplied", async () => {
    const spawned: Array<{ cmd: string[]; cwd: string }> = [];
    const realSpawn = Bun.spawn;
    (Bun as any).spawn = (cmd: string[], o: any) => {
      spawned.push({ cmd, cwd: o.cwd });
      return {
        pid: 1,
        stdout: ndjsonStream([
          JSON.stringify({ type: "result", subtype: "success", result: "ok", usage: { input_tokens: 1, output_tokens: 1 } }),
        ]),
        stderr: new ReadableStream({ start: (c) => c.close() }),
        exited: Promise.resolve(0),
        kill: () => {},
      };
    };
    try {
      await spawnHaiku("hi", {
        source: "cwd-test",
        botName: "jarvis",
        botDir: join(REPO_ROOT, "bots", "jarvis"),
        toolSurface: "gmail-read",
      }).catch(() => {});
    } finally {
      (Bun as any).spawn = realSpawn;
    }

    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.cwd).toBe(resolveAgentCwd("jarvis"));
    expect(spawned[0]!.cwd).not.toContain(`${REPO_ROOT}/bots`);
    // The bot dir must reach the CLI as configuration, never as a working directory.
    expect(spawned[0]!.cmd).toContain("--mcp-config");
  });
});

/**
 * The CLI refusal on the `nais` profile — ONE door, and this is it.
 *
 * The image is built `WITH_CLI=false`, so the spawn below would be an ENOENT or
 * a credential-less `claude` hanging to `HAIKU_TIMEOUT_MS`. Asserted HERE and
 * not only through the Haiku router, because the router is not the only caller:
 * `src/watchers/{email,x,anthropic}.ts` reach `spawnHaiku` directly, and a
 * refusal written in the router would leave those spawning.
 */
describe("spawnHaiku on MUNINN_PROFILE=nais", () => {
  /** Stubs Bun.spawn so the assertion can be "it never got that far". */
  async function spawnAttempts(fn: () => Promise<unknown>): Promise<number> {
    let calls = 0;
    const realSpawn = Bun.spawn;
    (Bun as any).spawn = (cmd: string[], o: any) => {
      calls++;
      return {
        pid: 1,
        stdout: ndjsonStream([
          JSON.stringify({ type: "result", subtype: "success", result: "ok", usage: { input_tokens: 1, output_tokens: 1 } }),
        ]),
        stderr: new ReadableStream({ start: (c) => c.close() }),
        exited: Promise.resolve(0),
        kill: () => {},
      };
    };
    try { await fn().catch(() => {}); } finally { (Bun as any).spawn = realSpawn; }
    return calls;
  }

  test("refuses with a typed error and never reaches the spawn", async () => {
    process.env.MUNINN_PROFILE = "nais";
    try {
      let caught: unknown = null;
      const calls = await spawnAttempts(() =>
        spawnHaiku("hi", { source: "nais-test", botName: "melosys" }).catch((err) => { caught = err; }),
      );
      expect(calls).toBe(0);
      expect((caught as Error).name).toBe("HaikuCliUnavailableError");
      // The operator reads this once, in a pod log: it has to name the profile
      // and which bot's call died.
      expect(String(caught)).toContain("MUNINN_PROFILE=nais");
      expect(String(caught)).toContain("melosys");
    } finally {
      delete process.env.MUNINN_PROFILE;
    }
  });

});

describe("toolCalls: 'saw zero tools' vs 'could not see the run'", () => {
  // These two states are opposites, and both used to surface as `undefined`.
  // The email watcher's Gmail liveness predicate is built on telling them apart:
  // a complete observation of zero tools means the checker never reached Gmail
  // (throw); no observation at all means we cannot judge (stay inert). If this
  // collapses back, that predicate silently stops catching its primary case —
  // a broken Gmail MCP — while its own unit tests keep passing.

  test("a healthy stream run with NO tool calls yields [], not undefined", async () => {
    const stream = ndjsonStream([
      JSON.stringify({ type: "system", subtype: "init", model: "claude-haiku-4-5-20251001" }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "[]" }] } }),
      JSON.stringify({ type: "result", subtype: "success", result: "[]", usage: { input_tokens: 10, output_tokens: 2 } }),
    ]);
    const { result: streamed } = await readAndParseHaikuStream(stream, performance.now(), undefined, "jarvis");
    expect(streamed).not.toBeNull();

    // The parser itself still collapses zero tools to undefined...
    expect(streamed!.toolCalls).toBeUndefined();
    // ...and the HaikuResult mapping is what makes the observation definite.
    const haiku = claudeResultToHaiku(streamed!, "claude-haiku-4-5-20251001");
    expect(haiku.toolCalls).toEqual([]);
  });

  test("a stream run WITH tool calls reports them", async () => {
    const stream = ndjsonStream([
      JSON.stringify({ type: "system", subtype: "init", model: "claude-haiku-4-5-20251001" }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "mcp__gmail__search_emails", input: {} }] } }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "[]" }] } }),
      JSON.stringify({ type: "result", subtype: "success", result: "[]", usage: { input_tokens: 10, output_tokens: 2 } }),
    ]);
    const { result: streamed } = await readAndParseHaikuStream(stream, performance.now(), undefined, "jarvis");
    const haiku = claudeResultToHaiku(streamed!, "claude-haiku-4-5-20251001");
    expect(haiku.toolCalls?.map((t) => t.name)).toEqual(["mcp__gmail__search_emails"]);
  });

  test("the result event's stop_reason says whether the answer was cut, on the stream and on the legacy parse", async () => {
    const stops = async (stop_reason?: string) => {
      const line = JSON.stringify({ type: "result", subtype: "success", result: "[]", stop_reason });
      const { result } = await readAndParseHaikuStream(ndjsonStream([line]), performance.now(), undefined, "jarvis");
      return [claudeResultToHaiku(result!, "m").stop, parseLegacyHaikuOutput(line, "m").stop];
    };
    expect([await stops("end_turn"), await stops("max_tokens"), await stops()]).toEqual([["end", "end"], ["cut", "cut"], ["unknown", "unknown"]]);
  });

  // The events of CLI 2.1.358 against a made-up service whose answers stop at max_tokens.
  const said = (text: string, more = {}) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] }, ...more });
  const note = (text: string) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
  const resumed = note("Output token limit hit. Resume directly");

  test("an answer the CLI went on with by itself was cut: it ends well and holds only the last piece", async () => {
    const result = JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "piece 3", stop_reason: "end_turn", num_turns: 3 });
    const { result: streamed } = await readAndParseHaikuStream(ndjsonStream([said("piece 1"), resumed, said("piece 2"), resumed, said("piece 3"), result]), performance.now(), undefined, "jarvis");
    expect(claudeResultToHaiku(streamed!, "m")).toMatchObject({ result: "piece 3", stop: "cut", numTurns: 3 });
    expect(parseLegacyHaikuOutput(result, "m").stop).toBe("unknown");
  });

  // What 2.1.358 writes before a second turn that no cut answer led to. The last one is read from its program, not seen.
  for (const [what, line] of [
    ["a turn that said nothing", "[Your previous response had no visible output. Please continue and produce a user-visible response.]"],
    ["a Stop hook", "Stop hook feedback:\nOutput token limit hit."],
    ["a refusal", "Your response above was stopped by a safety classifier"],
    ["a limit hit before any text", "Output token limit hit while you were still reasoning, before this response produced any text or tool call."],
  ] as const) {
    test(`a second turn after ${what} holds the whole answer, and is no cut`, async () => {
      const { result: streamed } = await readAndParseHaikuStream(ndjsonStream([
        note(line), said("[]"),
        JSON.stringify({ type: "result", subtype: "success", result: "[]", stop_reason: "end_turn", num_turns: 2 }),
      ]), performance.now(), undefined, "jarvis");
      expect(claudeResultToHaiku(streamed!, "m")).toMatchObject({ result: "[]", stop: "end", numTurns: 2 });
    });
  }

  test("several turns with tools are no cut", async () => {
    const { result: streamed } = await readAndParseHaikuStream(ndjsonStream([
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "mcp__gmail__search_emails", input: {} }] } }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } }),
      said("[]"),
      JSON.stringify({ type: "result", subtype: "success", result: "[]", stop_reason: "end_turn", num_turns: 2 }),
    ]), performance.now(), undefined, "jarvis");
    expect(claudeResultToHaiku(streamed!, "m").stop).toBe("end");
  });

  test("an answer the CLI gave up still fails the call, with an error that says it was cut", async () => {
    const text = "API Error: Claude's response exceeded the 128000 output token maximum.";
    const failed = (error: string) => readAndParseHaikuStream(ndjsonStream([
      said("piece 1"), resumed, said(text, { error }),
      JSON.stringify({ type: "result", subtype: "success", is_error: true, result: text, stop_reason: "stop_sequence", num_turns: 4 }),
    ]), performance.now(), undefined, "jarvis").catch((err: unknown) => err);
    const err = await failed("max_output_tokens");
    expect((err as Error).message).toBe(`Claude error: ${text}`);
    expect(endedCut(err)).toBe(true);
    expect([endedCut(await failed("overloaded")), endedCut(Object.assign(new Error(text), { reason: "max_output_tokens" }))]).toEqual([false, false]);
  });
});

describe("trackUsage never takes down the call it is reporting on", () => {
  // `getDb()` throws SYNCHRONOUSLY when the pool was never opened, so the
  // query's own `.catch` covers only half the ways this can fail. The other
  // half throws out of `trackUsage` — from inside a backend that has already
  // made its model call — and discards a finished answer because a usage row
  // could not be written. Measured through `scripts/smoke-vertex.ts
  // --probe=haiku`, which drives the shipped router with no database: it
  // reported the ROUTER failing and falling back to the CLI for a request
  // Vertex had answered.
  test("a synchronous getDb() failure is swallowed, not thrown", () => {
    dbThrows = true;
    try {
      expect(() => trackUsage("test", "model", 10, 5, "bot", "trace-1")).not.toThrow();
    } finally {
      dbThrows = false;
    }
  });
});
