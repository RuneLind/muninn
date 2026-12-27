import type { ConsoleMessage } from "@playwright/test";
import { MERMAID_CDN_URL } from "../src/dashboard/views/components/wiki-mermaid.ts";

/**
 * Says that the script which draws diagrams did not load. It comes from a host outside, so its
 * outage is not the page's error. What the script itself writes, or a wrong `integrity`, is not one.
 */
export const isCdnOutage = (m: ConsoleMessage): boolean =>
  /^(Failed to load resource|Access to script at)/.test(m.text()) && `${m.text()} ${m.location().url}`.includes(MERMAID_CDN_URL);
