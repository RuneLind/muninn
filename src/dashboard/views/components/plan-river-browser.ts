/// <reference lib="dom" />
/** Browser ENTRYPOINT for `/plans/river`: the page is a shell, and this fetches and draws. */
import { startRiver } from "./plan-river.ts";

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => void startRiver());
else void startRiver();
