/**
 * For interrupt.test.ts: a process holding a SIGINT listener of its own, as
 * `getCopilotClient` adds one, so SIGINT alone no longer ends it. With
 * `armed`, the runner's `exitOnInterrupt` is installed first.
 */
import { exitOnInterrupt } from "../interrupt.ts";

if (process.argv[2] === "armed") exitOnInterrupt();
process.on("SIGINT", () => {});
console.log("ready");
await Bun.sleep(30_000);
