/**
 * A slide a wiki page quotes, `![name](/api/frames/<source>/<id>/<second>.jpg)`,
 * as the reader shows it: the picture where it is kept on this machine and the
 * reader may fetch it, else its name. `GET /api/wiki/page` hands the result to
 * `renderWikiHtml`; no other address is ever fetched.
 */
import { escapeHtml } from "../format/markdown-core.ts";
import { FRAME_SOURCES, frameAddressRegExp, frameUrlPath, isFrameId, parseFrameAddress } from "./frames.ts";
import { keptSlides } from "./slide-video.ts";

/** The picture's tag, `alt` escaped for HTML; "" for a slide this reader is not shown; null for any other address. */
export type SlidePicture = (alt: string, address: string) => string | null;

function slideAt(address: string) {
  for (const source of FRAME_SOURCES) {
    const at = parseFrameAddress(address, source);
    if (at && isFrameId(source, at.id)) return { source, ...at };
  }
  return null;
}

/** `root` is null for a reader who may not fetch the pictures. */
export async function slidePictures(markdown: string, root: string | null): Promise<SlidePicture> {
  const kept = new Set<string>();
  if (root !== null) {
    const videos = new Map<string, NonNullable<ReturnType<typeof slideAt>>>();
    for (const source of FRAME_SOURCES)
      for (const m of markdown.matchAll(frameAddressRegExp(source))) {
        const at = slideAt(m[2]!);
        if (at) videos.set(`${at.source.name}/${at.id}`, at);
      }
    await Promise.all([...videos.values()].map(async ({ source, id }) => {
      for (const second of await keptSlides(source, id, root)) kept.add(frameUrlPath(source, id, second));
    }));
  }
  return (alt, address) => {
    const at = slideAt(address);
    if (!at) return null;
    const src = frameUrlPath(at.source, at.id, at.sec);
    return kept.has(src) ? `<img class="page-slide" src="${escapeHtml(src)}" alt="${alt}" loading="lazy" decoding="async">` : "";
  };
}
