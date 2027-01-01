/** Asking the server, which may still be reading the wiki just after it started. No DOM. */

/** How long after each answer it is asked again while the wiki is read, and for how long in all. The server itself waits 20 seconds before it says so. */
export const AGAIN_MS = 2_000, GIVE_UP_MS = 60_000;
/** How long one question waits for its answer, and that for its end. More than the server's 20 seconds. */
export const NO_ANSWER_MS = 30_000;

/** What the page says when no answer came, or one that cannot be read: never the browser's own words. */
export const NOT_COME = "The map did not come.";

const says = async (res: Response) => (await res.json().catch(() => null)) as { error?: string; loading?: boolean } | null;

/** The same answer, or a throw when it takes longer. */
export async function within<T>(answer: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const end = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error(NOT_COME)), ms)));
  return Promise.race([answer, end]).finally(() => clearTimeout(timer));
}

export interface Asking {
  /** Told at each wait. */
  reading?(): void;
  /** Aborted: ask no more. */
  stop?: AbortSignal;
  noAnswerMs?: number;
  wait?(ms: number): Promise<unknown>;
  now?(): number;
}

/**
 * The first answer that is no «still reading» (503 with `loading`). `first` is
 * on its way already, and `again` asks anew. Throws what the server said, also when
 * it still reads after `GIVE_UP_MS`, or `NOT_COME`.
 */
export async function askWhileReading<T>(first: Promise<Response>, again: () => Promise<Response>, { reading, stop, noAnswerMs = NO_ANSWER_MS, wait = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => performance.now() }: Asking = {}): Promise<T> {
  const lost = () => {
    throw new Error(NOT_COME);
  };
  const from = now();
  let res = await within(first, noAnswerMs).catch(lost);
  while (!res.ok) {
    const said = await within(says(res), noAnswerMs).catch(lost);
    if (res.status !== 503 || said?.loading !== true || now() - from >= GIVE_UP_MS) throw new Error(said?.error || NOT_COME);
    reading?.();
    await wait(AGAIN_MS);
    if (stop?.aborted) return lost();
    res = await within(again(), noAnswerMs).catch(lost);
  }
  return (await within(res.json(), noAnswerMs).catch(lost)) as T;
}
