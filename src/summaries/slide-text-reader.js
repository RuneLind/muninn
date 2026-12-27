// Reads the text on pictures with macOS's own text reader (Vision).
//   osascript -l JavaScript slide-text-reader.js <picture>...
// Prints one JSON line per picture, in the order given: null when the picture
// could not be read, else its lines as {t: text, c: confidence, b: [left, top,
// width, height]}, the box from 0 to 1 with the origin at the top left.
// Started only by `readWithMac` in slide-text.ts.
ObjC.import("Vision");

function readPicture(path) {
  const request = $.VNRecognizeTextRequest.alloc.init;
  request.recognitionLevel = 0; // accurate
  request.usesLanguageCorrection = true;
  const handler = $.VNImageRequestHandler.alloc.initWithURLOptions($.NSURL.fileURLWithPath(path), $());
  if (!handler.performRequestsError($([request]), Ref())) return null;
  const found = request.results;
  const lines = [];
  for (let i = 0; i < (found.isNil() ? 0 : found.count); i++) {
    const observation = found.objectAtIndex(i);
    const candidates = observation.topCandidates(1);
    if (candidates.count === 0) continue;
    const best = candidates.objectAtIndex(0);
    const { origin, size } = observation.boundingBox;
    lines.push({
      t: ObjC.unwrap(best.string),
      c: best.confidence,
      b: [origin.x, 1 - origin.y - size.height, size.width, size.height],
    });
  }
  return lines;
}

function run(paths) {
  return paths
    .map((path) => {
      try {
        return JSON.stringify(readPicture(path));
      } catch (e) {
        return "null";
      }
    })
    .join("\n");
}
