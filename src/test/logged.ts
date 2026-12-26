import { configure, reset } from "@logtape/logtape";
import type { MuninnProfile } from "../config.ts";

/** Everything muninn logs while `run` runs on `profile`, from `info` up as in production:
 *  each line with its properties, which the log file holds too. `run` is given the lines so far, to wait for one. */
export async function loggedOn(profile: MuninnProfile, run: (lines: readonly string[]) => unknown): Promise<string> {
  const lines: string[] = [];
  const before = process.env.MUNINN_PROFILE;
  process.env.MUNINN_PROFILE = profile;
  await configure({
    sinks: { memory: (r) => void lines.push(`${r.message.map(String).join("")} ${Bun.inspect(r.properties, { depth: 10 })}`) },
    loggers: [{ category: "muninn", sinks: ["memory"], lowestLevel: "info" }, { category: ["logtape", "meta"], sinks: [] }],
    reset: true,
  });
  try {
    await run(lines);
  } finally {
    await reset();
    if (before === undefined) delete process.env.MUNINN_PROFILE;
    else process.env.MUNINN_PROFILE = before;
  }
  return lines.join("\n");
}
