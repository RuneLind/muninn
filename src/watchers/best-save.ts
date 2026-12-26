/**
 * The best save since the digest before, sent as a silent photo just before a digest
 * (`alertDigest.bestSave`). It never throws and never takes longer than {@link BEST_SAVE_LIMIT_MS},
 * because the digest waits for it. What is a save and which is best: `src/today/`.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { GrammyError, HttpError, type Api } from "grammy";
import { sendTelegramPhoto } from "../bot/telegram-send.ts";
import type { BotConfig } from "../bots/config.ts";
import { BEST_SAVE_SOURCE, lastMessageAt, listMessagesSince } from "../db/messages.ts";
import { getLog } from "../logging.ts";
import { loggedError } from "../observability/logged-error.ts";
import { frameDirFor } from "../summaries/frames.ts";
import { NEVER_SENT } from "../summaries/summarizer-shared.ts";
import { captionVideoKey, saveCaption } from "../today/caption.ts";
import { loadSaves, pickBestSave, videoKey } from "../today/saves.ts";
import { saveProactive } from "./proactive-row.ts";

const log = getLog("watchers", "best-save");

/** Comparing headlines may take 5 s after this, and a shutdown waits 10 s for all of it. */
export const BEST_SAVE_LIMIT_MS = 3_000;
const HOUR_MS = 3_600_000;
const FIRST_WINDOW_MS = 24 * HOUR_MS;
const MAX_WINDOW_MS = 3 * 24 * HOUR_MS;
const TOLD_MS = 14 * 24 * HOUR_MS;

interface Told {
  video: string | null;
  at: number;
}

/** By bot and owner, what this process has sent, or may have: a row can fail, and a photo whose
 *  answer is missing can have arrived. */
const sentHere = new Map<string, Told[]>();
/** Overlapping ticks share one step, so there is one photo and it stays before the digest. */
const running = new Map<string, Promise<boolean>>();

type PhotoApi = Pick<Api, "sendPhoto">;

interface Step {
  signal: AbortSignal;
  /** "unknown" from the call to Telegram until its answer, and after a failure that tells nothing. */
  photo: "not arrived" | "unknown" | "arrived";
}

/** True when Telegram took a photo; for a call that shares another's step false, so it counts once.
 *  `slotOf` gives the latest slot at a time, for this owner. `framesRoot` is only given by tests. */
export async function sendBestSave(api: PhotoApi, botConfig: BotConfig, userId: string, slotOf: (at: number) => number, now: number, framesRoot?: string): Promise<boolean> {
  const owner = `${botConfig.name} ${userId}`;
  const shared = running.get(owner);
  if (shared) return shared.then(() => false);
  const step = withinLimit(botConfig.name, userId, (s) => findAndSend(api, botConfig, userId, slotOf, now, s, framesRoot)).finally(() => running.delete(owner));
  running.set(owner, step);
  return step;
}

async function withinLimit(botName: string, userId: string, work: (step: Step) => Promise<void>): Promise<boolean> {
  const giveUp = new AbortController();
  const step: Step = { signal: giveUp.signal, photo: "not arrived" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`not done in ${BEST_SAVE_LIMIT_MS / 1000} s`));
      giveUp.abort();
    }, BEST_SAVE_LIMIT_MS);
  });
  try {
    await Promise.race([work(step), limit]);
  } catch (err) {
    const details = { botName, userId, error: withoutPath(err) };
    if (step.photo === "arrived") log.warn("The best save sent to {userId} is not stored yet: {error}", details);
    else if (step.photo === "unknown") log.warn("The best save for {userId} may have arrived: {error}", details);
    else log.warn("The best save for {userId} is left out: {error}", details);
  } finally {
    clearTimeout(timer);
  }
  return step.photo === "arrived";
}

async function findAndSend(api: PhotoApi, { name: botName, wikiDir }: BotConfig, userId: string, slotOf: (at: number) => number, now: number, step: Step, framesRoot?: string): Promise<void> {
  if (!wikiDir) return;
  const owner = `${botName} ${userId}`;
  const slotAt = slotOf(now);
  const lastDigestAt = await lastMessageAt(userId, botName, "watcher:digest");
  const rows = await listMessagesSince(userId, botName, BEST_SAVE_SOURCE, now - TOLD_MS);
  const here = (sentHere.get(owner) ?? []).filter((t) => t.at >= now - TOLD_MS);
  const told: Told[] = [...rows.map((r) => ({ video: captionVideoKey(r.content), at: r.timestamp })), ...here];
  // One a slot: a refused digest is tried again every minute, and each try would send the next best.
  if ((lastDigestAt ?? 0) >= slotAt || told.some((t) => t.at >= slotAt)) return;

  // From the slot, not the digest: a page added while a digest was refused has not been looked at.
  const from = lastDigestAt === null ? now - FIRST_WINDOW_MS : Math.max(slotOf(lastDigestAt), now - MAX_WINDOW_MS);
  const saves = await loadSaves(botName, wikiDir, from, now, framesRoot);
  const pick = pickBestSave(saves.filter((s) => !told.some((t) => t.video === videoKey(s.video))));
  if (!pick) return log.debug("No save to send to {userId}", { botName, userId });
  const { video } = pick.save;
  const caption = saveCaption(pick.save, pick.second);
  const name = `${pick.second}.jpg`;
  const bytes = await readFile(join(frameDirFor(video.source, video.id, framesRoot), name));
  if (step.signal.aborted) return;

  sentHere.set(owner, [...here, { video: videoKey(video), at: now }]);
  step.photo = "unknown";
  let messageId: number;
  try {
    messageId = await sendTelegramPhoto(api, userId, { name, bytes }, caption, { botName, name: "best save" }, { silent: true, signal: step.signal });
  } catch (err) {
    if (didNotArrive(err)) {
      sentHere.set(owner, here);
      step.photo = "not arrived";
    }
    throw err;
  }
  step.photo = "arrived";
  log.info("Best save sent to {userId}", { botName, userId });
  try {
    await saveProactive(botName, userId, caption, BEST_SAVE_SOURCE, messageId);
  } catch (err) {
    log.warn("The best save sent to {userId} could not be stored: {error}", { botName, userId, error: withoutPath(err) });
  }
}

/** Whether the photo may be tried again. An answer that is lost, unreadable or given up tells nothing.
 *  On a reused connection {@link NEVER_SENT} can be wrong, which gives one photo too many. */
function didNotArrive(err: unknown): boolean {
  if (err instanceof GrammyError) return err.error_code < 500;
  return err instanceof HttpError && NEVER_SENT.has(String((err.error as { code?: unknown } | null)?.code));
}

/** A file error's text holds its path, and that names the video. */
function withoutPath(err: unknown): string {
  const { code, path } = (err ?? {}) as NodeJS.ErrnoException;
  return path === undefined ? loggedError(err) : `${code ?? "error"} on a file`;
}
