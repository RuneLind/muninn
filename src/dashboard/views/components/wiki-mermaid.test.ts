import { test, expect } from "bun:test";
import {
  MERMAID_CDN_URL,
  MERMAID_SRI,
  mermaidThemeFor,
  hasMermaid,
} from "./wiki-mermaid.ts";

test("MERMAID_SRI is a well-formed sha384 subresource-integrity value", () => {
  // `sha384-` prefix + base64 of a 48-byte (384-bit) digest. Base64 of 48
  // bytes is 64 chars ending in a single `=`-free group (48 % 3 === 0).
  expect(MERMAID_SRI).toMatch(/^sha384-[A-Za-z0-9+/]{64}$/);
  // Verified against what jsdelivr serves for MERMAID_CDN_URL:
  //   curl -s <url> | openssl dgst -sha384 -binary | openssl base64 -A
  expect(MERMAID_SRI).toBe(
    "sha384-T/0lMUdJpd2S1ZHtRiofG3htU3xPCrFVeAQ1UUE2TJwlEJSV5NUwn30kP28n238E",
  );
});
