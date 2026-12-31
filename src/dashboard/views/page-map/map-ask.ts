/** Asking the server, which may still be reading the wiki just after it started. No DOM. */

/** How long after each answer it is asked again while the wiki is read, and for how long in all. The server itself waits 20 seconds before it says so. */
export const AGAIN_MS = 2_000, GIVE_UP_MS = 60_000;

/** What the page says when no answer came, or one that cannot be read: never the browser's own words. */
export const NOT_COME = "The map did not come.";

const says = async (res: Response) => (await res.json().catch(() => null)) as { error?: string; loading?: boolean } | null;

/**
 * The first answer that is no «still reading» (503 with `loading`). `first` is
 * on its way already, `again` asks anew, and `reading` is told at each wait.
 * Throws what the server said, also when it still reads after `GIVE_UP_MS`, or
 * `NOT_COME`.
 */
export async function askWhileReading<T>(first: Promise<Response>, again: () => Promise<Response>, reading: () => void = () => {}, wait: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms)), now: () => number = () => performance.now()): Promise<T> {
  const lost = () => {
    throw new Error(NOT_COME);
  };
  const from = now();
  let res = await first.catch(lost);
  while (!res.ok) {
    const said = await says(res);
    if (res.status !== 503 || said?.loading !== true || now() - from >= GIVE_UP_MS) throw new Error(said?.error || NOT_COME);
    reading();
    await wait(AGAIN_MS);
    res = await again().catch(lost);
  }
  return (await res.json().catch(lost)) as T;
}
