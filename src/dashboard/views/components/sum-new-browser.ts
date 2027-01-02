/// <reference lib="dom" />
/** Browser ENTRYPOINT for what is new in a summary on `/summaries`: a bundle of its own, as `sum-factcheck-browser.ts` is. */
import { sumNewLoadShares, sumNewOnClose, sumNewOnOpen, sumNewOrder, sumNewShareHtml, sumNewToggleFirst, sumNewWire } from "./sum-new-client.ts";

Object.assign(globalThis, { sumNewLoadShares, sumNewOnClose, sumNewOnOpen, sumNewOrder, sumNewShareHtml });

document.getElementById("shelfNewFirst")?.addEventListener("click", sumNewToggleFirst);
const panel = document.getElementById("docPanelBody");
if (panel) sumNewWire(panel);
