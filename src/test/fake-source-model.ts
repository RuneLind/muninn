/**
 * A model service that knows its part: it answers a chat turn, after the tool
 * calls the test gave it, and both calls of the source check. Told apart by the
 * request, so two answers and their checks may run at once.
 *
 * On `node:http`, because Playwright runs in Node.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** What the check says of a claim that holds `claim`. */
export interface ClaimRule {
  claim: string;
  /** Words of the piece it rests on; absent for `none` and `opens`. */
  piece?: string;
  /** Which of the pieces that say it, from 0. */
  nth?: number;
  fit: "same" | "part" | "other" | "none" | "opens";
  /** Words that call 2 says the place lacks. */
  not?: string[];
}

export interface AnswerRule {
  /** The end of the prompt it answers. */
  question: string;
  answer: string;
  /** Pages it reads first. */
  read?: string[];
  /** Other tools it calls first. */
  tools?: string[];
  claims?: ClaimRule[];
}

export type RequestKind = "answer" | "places" | "words";
export interface ModelRequest {
  kind: RequestKind;
  model: string;
  /** The last user message. */
  prompt: string;
}

export interface SourceModel {
  baseUrl: string;
  requests: ModelRequest[];
  rules: AnswerRule[];
  /** Awaited before a request is answered. */
  gate: ((request: ModelRequest) => Promise<unknown> | void) | null;
  /** An HTTP status in place of an answer. */
  fail: ((request: ModelRequest) => number | undefined) | null;
  stop(): void;
}

interface Body {
  model: string;
  messages: { role: string; content: string | null }[];
  tools?: unknown[];
}

function answerTo(kind: RequestKind, prompt: string, rules: readonly AnswerRule[]): string {
  const claimRules = rules.flatMap((r) => r.claims ?? []);
  const ruleOf = (claim: string) => claimRules.find((r) => claim.includes(r.claim));
  if (kind === "words") {
    return JSON.stringify([...prompt.matchAll(/^(\d+)\. CLAIM: (.*)$/gm)].map((m) => ({ n: +m[1]!, not: ruleOf(m[2]!)?.not ?? [] })));
  }
  const [head, pages] = prompt.split("\n\nPAGES:\n") as [string, string];
  const pieces = [...pages.matchAll(/^\[(\d+-\d+)\] (.*)$/gm)];
  return JSON.stringify([...head.split("CLAIMS:\n")[1]!.matchAll(/^(\d+)\. (.*)$/gm)].map((m) => {
    const rule = ruleOf(m[2]!);
    const at = rule?.piece ? pieces.filter((p) => p[2]!.includes(rule.piece!))[rule.nth ?? 0]?.[1] ?? null : null;
    return { c: +m[1]!, at, fit: rule?.fit ?? "none" };
  }));
}

export async function startSourceModel(port = 0): Promise<SourceModel> {
  const self: Omit<SourceModel, "baseUrl"> = { requests: [], rules: [], gate: null, fail: null, stop: () => {} };
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", async () => {
      const body = JSON.parse(raw) as Body;
      const system = body.messages[0]?.content ?? "";
      const kind: RequestKind = system.startsWith("You check an answer") ? "places" : system.startsWith("You get claims from") ? "words" : "answer";
      const prompt = body.messages.findLast((m) => m.role === "user")!.content!;
      const request: ModelRequest = { kind, model: body.model, prompt };
      self.requests.push(request);
      await self.gate?.(request);
      const status = self.fail?.(request);
      if (status) return void res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "refused by the test" } }));

      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const send = (chunk: unknown) => res.write(`data: ${typeof chunk === "string" ? chunk : JSON.stringify(chunk)}\n\n`);
      const rule = self.rules.find((r) => prompt.endsWith(r.question));
      const calls = [...(rule?.tools ?? []).map((name) => ({ name, args: { q: "x" } as object })), ...(rule?.read ?? []).map((relPath) => ({ name: "library_read", args: { relPath } as object }))];
      const wantsTools = kind === "answer" && calls.length > 0 && !!body.tools?.length && !body.messages.some((m) => m.role === "tool");
      if (wantsTools) {
        send({ model: body.model, choices: [{ delta: { tool_calls: calls.map((c, index) => ({ index, id: `c${index}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) } }] });
        send({ choices: [{ delta: {}, finish_reason: "tool_calls" }] });
      } else {
        const text = kind === "answer" ? rule?.answer ?? "I do not know." : answerTo(kind, prompt, self.rules);
        send({ model: body.model, choices: [{ delta: { content: text } }] });
        send({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 3 } });
      }
      send("[DONE]");
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  return Object.assign(self, {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  });
}
