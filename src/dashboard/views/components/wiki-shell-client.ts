import { installSlideViewer } from "./slide-viewer.ts";
import { boot } from "./wiki-browser.ts";
// First: the reader must not hear of the steps the viewer takes in the history.
installSlideViewer();
boot();
