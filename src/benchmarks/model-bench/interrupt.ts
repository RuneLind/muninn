/**
 * Ctrl-C ends a round at once. `getCopilotClient` adds a SIGINT listener that
 * only stops the client, and once any listener exists the process no longer
 * dies on SIGINT: the call in flight then waits out its 300 s timeout and the
 * round goes on to every remaining arm, still spending (measured on the PR's
 * first head). `runs.jsonl` keeps every run finished before the signal.
 */
import { getLog } from "../../logging.ts";

const log = getLog("benchmarks", "model-bench");

export function exitOnInterrupt(): void {
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
    process.prependListener(signal, () => {
      log.warn("{signal}: stopping the round; runs.jsonl holds the runs finished so far", { botName: "benchmarks", signal });
      process.exit(code);
    });
  }
}
