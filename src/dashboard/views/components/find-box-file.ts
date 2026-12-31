/** The find box as it is served at `FIND_BOX_PATH`: built and packed at the first press, and kept. */
import { makeBundledClientScript } from "./bundle-browser-iife.ts";

interface FindBoxFile {
  body: Uint8Array<ArrayBuffer>;
  gzip: Uint8Array<ArrayBuffer>;
  etag: string;
}

const script = makeBundledClientScript("find-box-browser.ts", import.meta.dir, { minify: true });
let kept: { of: string; file: FindBoxFile } | null = null;

export async function findBoxFile(): Promise<FindBoxFile> {
  const js = await script();
  if (kept?.of !== js) {
    const body = new TextEncoder().encode(js);
    kept = { of: js, file: { body, gzip: Bun.gzipSync(body), etag: `"${Bun.hash(body).toString(36)}"` } };
  }
  return kept.file;
}
