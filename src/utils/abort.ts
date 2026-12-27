/** `work`, or `signal`'s reason as soon as it aborts. The work itself is not
 *  stopped by this, and what it comes to afterwards is nobody's. */
export async function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  work.catch(() => {});
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const onAbort = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([work, aborted.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

const running = new WeakMap<AbortSignal, Promise<unknown>[]>();

/** Notes work that can outlive the call which started it, under that call's signal. It must not reject. */
export function runsOn(signal: AbortSignal | undefined, work: Promise<unknown>): void {
  if (!signal) return;
  const noted = running.get(signal);
  if (noted) noted.push(work);
  else running.set(signal, [work]);
}

/** Resolves when all of that has ended, what it noted meanwhile included. */
export async function allEnded(signal: AbortSignal): Promise<void> {
  for (const work of running.get(signal) ?? []) await work;
}
