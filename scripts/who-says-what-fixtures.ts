/** What the two test files of `who-says-what.ts` share: one made-up talk, a claim from it, and a reader who finds it fair. */
import type { Claim, HuginnDoc } from "./who-says-what-rules.ts";

export const TALK = `A made-up summary.

## Transcript

### [00:00:00]
Welcome to the show. My guest today is Nora Quill, who builds kites.

### [00:02:00]
Kites will fly over “Mars” by 2041. I think a kite could cross the sea within
### [00:04:00]
twenty-five years, if the wind holds. >> And who pays for it? >> Nobody pays for a kite of that size today.
- Then we will have to wait for the money.
`;
export const doc = (text = TALK, meta: Record<string, unknown> = {}, url = "https://www.youtube.com/watch?v=abcdefghijk"): HuginnDoc => ({ url, text, chunks: [{ metadata: { title: "A talk on kites", author: "Kite Channel", upload_date: "2026-03-04", date: "2026-05-06", ...meta } }] });
export const claim = (over: Partial<Claim> = {}): Claim => ({
  quote: "Kites will fly over Mars by 2041.", speaker: "Nora Quill", shownBy: { in: "transcript", words: "My guest today is Nora Quill" }, short: "says that kites will fly over Mars by 2041", ...over,
});

export const yes = { answer: "", proof: "will fly over Mars", fits: true };
export const allYes = { who: { ...yes, proof: "My guest today is Nora Quill" }, sure: yes, says: yes, when: yes };
export const listed = (...claims: Claim[]) => JSON.stringify({ claims: claims.map((c) => ({ quote: c.quote, speaker: c.speaker, shown_by: c.shownBy, short: c.short })) });
