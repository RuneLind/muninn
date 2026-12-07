import { test, expect, describe, afterAll } from "bun:test";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildInlineMcpConfig, buildInlineSettings, loadRawMcpServers, resolveBotCwd, unreadableBotConfigs } from "./mcp-config-utils.ts";
import { testTempDirSync } from "../test/temp-dir.ts";

/**
 * A throwaway `<tmp>/bots/jarvis` holding one `.mcp.json`. Every root is recorded
 * so cleanup removes exactly the mkdtemp dirs this file created — never a path
 * derived by walking upward from a bot dir (which is how a cleanup ends up
 * pointed at `$TMPDIR` itself).
 */
const scratchRoots: string[] = [];
function scratchBot(mcpJson?: unknown): string {
  const root = testTempDirSync(join(tmpdir(), "muninn-mcp-cfg-"));
  scratchRoots.push(root);
  const botDir = join(root, "bots", "jarvis");
  mkdirSync(botDir, { recursive: true });
  if (mcpJson !== undefined) {
    writeFileSync(join(botDir, ".mcp.json"), JSON.stringify(mcpJson));
  }
  return botDir;
}

afterAll(() => {
  for (const root of scratchRoots) rmSync(root, { recursive: true, force: true });
  scratchRoots.length = 0;
});

describe("buildInlineMcpConfig", () => {
  test("resolves relative arg paths and cwd against the bot dir", () => {
    // jarvis's real shape: `uv --directory ../../../huginn run adapter.py`, which
    // only resolves while the CLI itself runs in the bot folder.
    const botDir = scratchBot({
      mcpServers: {
        knowledge: {
          type: "stdio",
          command: "uv",
          args: ["--directory", "../../../huginn", "run", "adapter.py"],
          env: { KNOWLEDGE_API_URL: "http://localhost:8321" },
        },
      },
    });
    const entry = JSON.parse(buildInlineMcpConfig(botDir)!).mcpServers.knowledge;

    expect(entry.args[1]).toBe(join(botDir, "../../../huginn"));
    expect(entry.args[1].startsWith("/")).toBe(true);
    // Non-path tokens survive verbatim — only ./ and ../ tokens are rewritten.
    expect(entry.args[0]).toBe("--directory");
    expect(entry.args[2]).toBe("run");
    expect(entry.args[3]).toBe("adapter.py");
    // env is read literally by convention (root CLAUDE.md, "Config Sync") —
    // rewriting it would change meaning, not preserve it.
    expect(entry.env).toEqual({ KNOWLEDGE_API_URL: "http://localhost:8321" });
    // An absent cwd defaults to the bot dir, so a consumer that DOES honour cwd
    // keeps behaving as it did under the old bot-dir spawn cwd.
    expect(entry.cwd).toBe(botDir);
  });

  test("returns null for a missing, unparseable, key-less or empty config", () => {
    const missing = scratchBot();
    const empty = scratchBot({ mcpServers: {} });
    const noKey = scratchBot({ somethingElse: true });
    const broken = scratchBot();
    writeFileSync(join(broken, ".mcp.json"), "{ not json");

    // All four must be indistinguishable from "caller passed no botDir", so the
    // spawn falls through to --strict-mcp-config rather than handing the CLI an
    // empty server set.
    expect(buildInlineMcpConfig(missing)).toBeNull();
    expect(buildInlineMcpConfig(empty)).toBeNull();
    expect(buildInlineMcpConfig(noKey)).toBeNull();
    expect(buildInlineMcpConfig(broken)).toBeNull();
  });

  test("emits a single-line JSON document (it is passed as one argv element)", () => {
    const botDir = scratchBot({ mcpServers: { a: { type: "stdio", command: "x" } } });
    const out = buildInlineMcpConfig(botDir)!;

    expect(out).not.toContain("\n");
    expect(JSON.parse(out).mcpServers.a.command).toBe("x");
  });

  test("relocates a relative `command`, not just relative args", () => {
    // `"command": "./scripts/mcp.sh"` resolved against the bot dir under the old
    // spawn cwd; left alone it now resolves against the agent home and the server
    // simply fails to start — which reads downstream as "the tool wasn't there".
    const botDir = scratchBot({
      mcpServers: { local: { type: "stdio", command: "./scripts/mcp.sh", args: ["--flag"] } },
    });
    const entry = JSON.parse(buildInlineMcpConfig(botDir)!).mcpServers.local;

    expect(entry.command).toBe(join(botDir, "scripts/mcp.sh"));
    expect(entry.args).toEqual(["--flag"]); // a plain flag is not a path
  });
});

describe("buildInlineSettings", () => {
  const write = (botDir: string, name: string, json: unknown) => {
    mkdirSync(join(botDir, ".claude"), { recursive: true });
    writeFileSync(join(botDir, ".claude", name), JSON.stringify(json));
  };

  test("merges settings.local.json over settings.json, UNIONING the permission lists", () => {
    // `--settings` is not repeatable, and settings.local.json is the file Claude
    // Code writes when a permission is approved in place — passing only the shared
    // file denies an interactively-granted tool on the next watcher run.
    const botDir = scratchBot();
    write(botDir, "settings.json", {
      permissions: { allow: ["mcp__gmail__search_emails"], deny: ["Bash"] },
      enableAllProjectMcpServers: true,
    });
    write(botDir, "settings.local.json", {
      permissions: { allow: ["mcp__jetbrains__execute_terminal_command"] },
    });

    const merged = JSON.parse(buildInlineSettings(botDir)!);
    // A local file granting ONE extra tool must not revoke what the shared file granted.
    expect(merged.permissions.allow).toEqual([
      "mcp__gmail__search_emails",
      "mcp__jetbrains__execute_terminal_command",
    ]);
    expect(merged.permissions.deny).toEqual(["Bash"]);
    expect(merged.enableAllProjectMcpServers).toBe(true);
  });

  test("a non-object `permissions` value is dropped, not spread into garbage", () => {
    // `{"permissions": "all"}` spread character-by-character yields
    // {"0":"a","1":"l","2":"l"} — which the CLI would silently accept.
    const botDir = scratchBot();
    write(botDir, "settings.json", { permissions: "all", enableAllProjectMcpServers: true });

    const merged = JSON.parse(buildInlineSettings(botDir)!);
    expect(merged.permissions).toEqual({});
    expect(merged.enableAllProjectMcpServers).toBe(true);
  });
});

describe("unreadableBotConfigs", () => {
  const write = (botDir: string, rel: string, body: string) => {
    mkdirSync(join(botDir, rel.includes("/") ? rel.split("/")[0]! : "."), { recursive: true });
    writeFileSync(join(botDir, rel), body);
  };

  test("reports a file that exists but does not parse, and stays quiet about absence", () => {
    // Absence can be intentional (a tool-less bot has no .mcp.json); a trailing
    // comma never is. The two must not share one signal.
    const botDir = scratchBot();
    write(botDir, ".mcp.json", '{"mcpServers":{},}');
    write(botDir, ".claude/settings.json", JSON.stringify({ permissions: { allow: ["A"] } }));

    const broken = unreadableBotConfigs(botDir);
    expect(broken).toEqual([join(botDir, ".mcp.json")]);
  });

  test("catches the corrupt-shared/healthy-local pair the settings merge cannot", () => {
    const botDir = scratchBot();
    write(botDir, ".claude/settings.json", '{"permissions":{"allow":["A"],}}');
    write(botDir, ".claude/settings.local.json", JSON.stringify({ permissions: { allow: ["B"] } }));

    // The merge succeeds off the healthy file, so absence-checking sees nothing wrong.
    expect(buildInlineSettings(botDir)).not.toBeNull();
    expect(unreadableBotConfigs(botDir)).toEqual([join(botDir, ".claude", "settings.json")]);
  });
});
