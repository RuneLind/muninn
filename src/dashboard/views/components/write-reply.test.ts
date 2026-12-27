import { expect, test } from "bun:test";
import { readWriteReply } from "./write-reply.ts";

test("only muninn's own JSON says what became of a write", () => {
  expect(readWriteReply(200, {})).toEqual({ kind: "ok" });
  expect(readWriteReply(201, { id: 1 })).toEqual({ kind: "ok" });
  for (const status of [400, 403, 409, 500, 502, 503]) expect(readWriteReply(status, { error: "no" })).toEqual({ kind: "refused", error: "no" });
  // A proxy's page or JSON, an empty body, a dropped connection.
  for (const [status, data] of [[502, null], [502, { message: "Bad gateway" }], [502, { error: "" }], [502, { error: { code: 1 } }], [200, null], [200, "saved"], [200, []], [0, null]] as const) {
    expect([status, data, readWriteReply(status, data).kind]).toEqual([status, data, "unknown"]);
  }
});
