import { makeBundledClientScript } from "../../../dashboard/views/components/bundle-browser-iife.ts";

export const sourcePanelClientScript = makeBundledClientScript(
  "source-panel-browser.ts",
  import.meta.dir,
);
