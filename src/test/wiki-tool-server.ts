/**
 * A stdio MCP server for a bot of a test: `library_read` gives a page of the
 * folder in argv, `code_search` is a source that is not the wiki.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { join } from "node:path";
import { z } from "zod";

const root = process.argv[2]!;
const server = new McpServer({ name: "library", version: "1.0.0" });
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
server.registerTool("library_read", { description: "Read a page", inputSchema: { relPath: z.string() } }, async ({ relPath }) => text(await Bun.file(join(root, relPath)).text()));
server.registerTool("code_search", { description: "Search code", inputSchema: { q: z.string() } }, async () => text("function lend() {}"));
await server.connect(new StdioServerTransport());
