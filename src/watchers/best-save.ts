/**
 * The best save since the digest before, sent as a silent photo just before a digest
 * (`alertDigest.bestSave`). It never throws and never takes longer than {@link BEST_SAVE_LIMIT_MS},
 * because the digest waits for it. What is a save and which is best: `src/today/`.
 */
import { join } from "node:path";
import type { Api } from "grammy";
import { sendTelegramPhoto } from "../bot/telegram-send.ts";
import type { BotConfig } from "../bots/config.ts";
import { lastMessageAt, listMessagesSince } from "../db/messages.ts";
import { getLog } from "../logging.ts";
import { loggedError } from "../observability/logged-error.ts";
import { frameDirFor } from "../summaries/frames.ts";
import { captionVideoKey, saveCaption } from "../today/caption.ts";
import { loadSaves, pickBestSave, videoKey } from "../today/saves.ts";
import { saveProactive } from "./proactive-row.ts";

const log = getLog("watchers", "best-save");

const SOURCE = "watcher:best-save";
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

/** By bot and owner, what this process has sent, or may have: a row can fail, and a photo that was given
 *  up can have arrived. */
const sentHere = new Map<string, Told[]>();
/** Overlapping ticks share one step, so there is one photo and it stays before the digest. */
const running = new Map<string, Promise<void>>();

type PhotoApi = Pick<Api, "sendPhoto">;

/** `framesRoot` is only given by tests. */
export function sendBestSave(api: PhotoApi, botConfig: BotConfig, userId: string, slotAt: number, now: number, framesRoot?: string): Promise<void> {
  const owner = `${botConfig.name} ${userId}`;
  const step = running.get(owner) ?? withinLimit(botConfig.name, userId, (signal) => findAndSend(api, botConfig, userId, slotAt, now, signal, framesRoot)).finally(() => running.delete(owner));
  running.set(owner, step);
  return step;
}

async function withinLimit(botName: string, userId: string, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const giveUp = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`not done in ${BEST_SAVE_LIMIT_MS / 1000} s`));
      giveUp.abort();
    }, BEST_SAVE_LIMIT_MS);
  });
  try {
    await Promise.race([work(giveUp.signal), limit]);
  } catch (err) {
    log.warn("The best save for {userId} is left out: {error}", { botName, userId, error: withoutPath(err) });
  } finally {
    clearTimeout(timer);
  }
}

async function findAndSend(api: PhotoApi, { name: botName, wikiDir }: BotConfig, userId: string, slotAt: number, now: number, signal: AbortSignal, framesRoot?: string): Promise<void> {
  if (!wikiDir) return;
  const owner = `${botName} ${userId}`;
  const lastDigestAt = await lastMessageAt(userId, botName, "watcher:digest");
  const rows = await listMessagesSince(userId, botName, SOURCE, now - TOLD_MS);
  const here = (sentHere.get(owner) ?? []).filter((t) => t.at >= now - TOLD_MS);
  const told: Told[] = [...rows.map((r) => ({ video: captionVideoKey(r.content), at: r.timestamp })), ...here];
  // One a slot: a refused digest is tried again every minute, and each try would send the next best.
  if ((lastDigestAt ?? 0) >= slotAt || told.some((t) => t.at >= slotAt)) return;

  const from = lastDigestAt === null ? now - FIRST_WINDOW_MS : Math.max(lastDigestAt, now - MAX_WINDOW_MS);
  const saves = await loadSaves(botName, wikiDir, from, now, framesRoot);
  const pick = pickBestSave(saves.filter((s) => !told.some((t) => t.video === videoKey(s.video))));
  if (!pick) return log.debug("No save to send to {userId}", { botName, userId });
  const { video } = pick.save;
  const caption = saveCaption(pick.save, pick.second);
  const photo = join(frameDirFor(video.source, video.id, framesRoot), `${pick.second}.jpg`);
  if (signal.aborted) return;

  sentHere.set(owner, [...here, { video: videoKey(video), at: now }]);
  let messageId: number;
  try {
    messageId = await sendTelegramPhoto(api, userId, photo, caption, { botName, name: "best save" }, { silent: true, signal });
  } catch (err) {
    // Refused, so it did not arrive and may be tried again. After the limit nobody knows.
    if (!signal.aborted) sentHere.set(owner, here);
    throw err;
  }
  log.info("Best save sent to {userId}", { botName, userId });
  try {
    await saveProactive(botName, userId, caption, SOURCE, messageId);
  } catch (err) {
    log.warn("The best save sent to {userId} could not be stored: {error}", { botName, userId, error: withoutPath(err) });
  }
}

/** A file error's text holds its path, and a page's path is its title. */
function withoutPath(err: unknown): string {
  const { code, path } = (err ?? {}) as NodeJS.ErrnoException;
  return path === undefined ? loggedError(err) : `${code ?? "error"} on a file`;
}
