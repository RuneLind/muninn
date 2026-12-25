/**
 * An invented parcel service's wiki, and answers whose claims rest on every
 * shape of place a page has: a sentence in a long paragraph, a table row, one
 * row under two headings, a sentence that stands twice, a bullet, a quote, a
 * `<Story>` row, a closed fold, a long table, and two chapters with the same
 * subheading, sentence and row.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AnswerRule, ClaimRule } from "./fake-source-model.ts";
import { LIBRARY } from "./library-wiki.ts";

/** The check takes the pages an answer links to. */
const link = (page: string, ext = "md") => `[${page}](/wiki?wiki=${LIBRARY}&relPath=concepts%2F${page}.${ext})`;

const FILLER = "The driver drives the same road each day and knows where every house is.";

export const PARCEL_PAGES: Record<string, string> = {
  // «children» stands about 300 characters after the first sentence, «pensioners» about 500.
  "concepts/Prices.md": `# Prices

A small parcel costs 40 kr to send to every town in the country. ${FILLER} ${FILLER} ${FILLER} The price is lower for children who send a gift. ${FILLER} ${FILLER} The desk also has another list for pensioners.

## Late parcels

| When | Rate |
|---|---|
| One week late | 10 |
| Two weeks late | 25 |

You pay when you fetch it.

> A wet parcel is never paid for.
`,
  "concepts/Desks.md": `---
title: Where the desks are
---
Every desk has a red door.

## In town

| Day | Open |
|---|---|
| Saturday | 10 to 14 |
| Sunday | closed |

Bring your **own** pen, and the [[concepts/Prices|price list]].

## In the country

| Day | Open |
|---|---|
| Saturday | 10 to 14 |
| Monday | 8 to 12 |

- A bus stops outside.
- Bring your **own** pen, and the [[concepts/Prices|price list]].
- See [the days in town](#in-town), and the [map](https://map.example.invalid/).
`,
  "concepts/Journey.mdx": `# Journey

A parcel goes through three hands on its way.

<Story title="A parcel">

| Step | Who | What happens |
|---|---|---|
| Hand in | You | You give the parcel to the desk. |
| Sort | The hall | A machine reads the address on it. |
| Bring | The driver | The driver rings the bell twice. |

| Case | Path | In short |
|---|---|---|
| At home | Hand in → Sort → Bring | You get it at the door. |

</Story>

Nobody opens a parcel on the way.
`,
  "concepts/Rules.mdx": `# Rules

\`\`\`mermaid
flowchart LR
  A[Desk] --> B[Hall]
\`\`\`

A parcel weighs at most 20 kilos.

<Fold title="What you may not send">

You may not send live animals or fireworks.

- Glass needs a box of wood.

</Fold>

\`\`\`text
name, street, town
\`\`\`

Write the address with large letters.

## Towns

| Town | Days |
|---|---|
${Array.from({ length: 60 }, (_, i) => `| Town ${i + 1} | ${i + 2} days |`).join("\n")}

The list is made new every spring.
`,
  "concepts/Changes.md": "# Changes\n\nThe blue van drives on Fridays.\n\nThe green van is out of use.\n",
  "concepts/Bikes.md": `# Bikes

A bike is lent for a day.

## Red bikes

You fetch it at the desk.

## Blue bikes

You fetch it at the desk.

## Old bikes

You fetch it at the desk.

## Lights

The desk lends out lights as well.
`,
  "concepts/Vans.md": `# Vans

You may borrow a van for a day.

## Small vans

### Rules

You wait 13 days for a van.

You wait 1–3 days for a van.

| When | Price |
|---|---|
| Weekend<br>or holiday | 300 kr |

Bring the key back<br>before noon.

## Large vans

### Rules

You wait 1–3 days for a van.

| When | Price |
|---|---|
| Weekend<br>or holiday | 300 kr |

## Vans

You may borrow a van for a day.
`,
};

const claim = (words: string, piece: string | undefined, fit: ClaimRule["fit"], more: Partial<ClaimRule> = {}): ClaimRule => ({ claim: words, ...(piece ? { piece } : {}), fit, ...more });

export const PARCEL_ANSWERS: AnswerRule[] = [
  {
    question: "What does a parcel cost?",
    read: ["concepts/Prices.md"],
    answer: `This is what you pay, says ${link("Prices")}.

A small parcel costs 40 kr for children and pensioners.

Sending a small parcel to any town costs 40 kr.

| Late | Extra |
|---|---|
| A week | 10 % |

- After one week you pay 10 % more.
- After two weeks you pay 50 % more.
- You can pay with a card.

> You do not pay for a wet parcel.`,
    claims: [
      claim("what you pay", undefined, "opens"),
      claim("children and pensioners", "costs 40 kr", "part", { not: ["children", "pensioners"] }),
      claim("to any town costs", "costs 40 kr", "same"),
      claim("After one week", "One week late", "same", { not: ["10 %"] }),
      claim("After two weeks", "Two weeks late", "other"),
      claim("pay with a card", undefined, "none"),
      claim("for a wet parcel", "wet parcel", "same"),
    ],
  },
  {
    question: "When are the desks open?",
    read: ["concepts/Desks.md"],
    answer: `In town a desk is open from 10 to 14 on Saturdays, and in the country it is the same:

1. A desk in the country is open from 10 to 14 on Saturdays.
2. It opens at 8 on Mondays.
   - The country desk has a bus stop outside.

You find a desk by its red door, says ${link("Desks")}.

In town you bring your own pen.

In the country you also bring your own pen.`,
    claims: [
      claim("In town a desk is open", "10 to 14", "same"),
      claim("A desk in the country", "10 to 14", "same", { nth: 1 }),
      claim("opens at 8", "8 to 12", "same"),
      claim("bus stop outside", "A bus stops", "same"),
      claim("by its red door", "red door", "same"),
      claim("In town you bring", "own", "same"),
      claim("also bring your own", "own", "same", { nth: 1 }),
    ],
  },
  {
    question: "How does a parcel travel?",
    read: ["concepts/Journey.mdx"],
    answer: `Three people hold your parcel on its way.

A machine in the hall reads its address.

The driver rings three times.

You get the parcel at your door.

Your parcel stays closed on the way, says ${link("Journey", "mdx")}.`,
    claims: [
      claim("Three people hold", "three hands", "same"),
      claim("machine in the hall", "A machine reads", "same"),
      claim("rings three times", "rings the bell", "other"),
      claim("at your door", "at the door", "same"),
      claim("stays closed", "Nobody opens", "same"),
    ],
  },
  {
    question: "What may I send?",
    read: ["concepts/Rules.mdx"],
    answer: `Your parcel may weigh up to 20 kilos.

**Not allowed:** live animals and fireworks.

- Glass must lie in a box of wood.
- Write the address in capitals, says ${link("Rules", "mdx")}.
- A parcel to Town 48 takes 49 days.

The list of towns is new each spring and autumn.`,
    claims: [
      claim("up to 20 kilos", "20 kilos", "same"),
      claim("animals and fireworks", "live animals", "same"),
      claim("Glass must lie", "Glass needs", "same"),
      claim("in capitals", "large letters", "same"),
      claim("to Town 48", "Town 48", "same"),
      claim("each spring and autumn", "every spring", "part", { not: ["autumn"] }),
    ],
  },
  {
    question: "Which vans drive?",
    read: ["concepts/Changes.md"],
    answer: `The blue one drives on Fridays, says ${link("Changes")}.\n\nThe green one is not used any more.`,
    claims: [claim("The blue one", "blue van", "same"), claim("The green one", "green van", "same")],
  },
  {
    question: "Is there a desk near me, and what does it cost?",
    read: ["concepts/Desks.md", "concepts/Prices.md"],
    answer: `Look for a red door, and pay 40 kr for a small one: ${link("Desks")} and ${link("Prices")}.

The town desk is closed on Sundays.

> Two weeks too late costs 25 % more.

You pay at the desk when you come.`,
    claims: [
      claim("Look for a red door", "red door", "part", { not: ["40 kr"] }),
      claim("closed on Sundays", "Sunday", "same"),
      claim("Two weeks too late", "Two weeks late", "same"),
      claim("when you come", "when you fetch", "same"),
    ],
  },
  {
    question: "How do I borrow a van?",
    read: ["concepts/Vans.md"],
    answer: `The wait for a small van is from one to three days.

The wait for a large van is from one to three days.

- A small van in the weekend: 300 kr.
- A large van in the weekend: 300 kr.
- The key must be back before noon.

You can have a van for one day, says ${link("Vans")}.

The last part says one day as well.`,
    claims: [
      claim("wait for a small van", "1–3 days", "same"),
      claim("wait for a large van", "1–3 days", "same", { nth: 1 }),
      claim("small van in the weekend", "Weekend", "same"),
      claim("large van in the weekend", "Weekend", "same", { nth: 1 }),
      claim("before noon", "before noon", "same"),
      claim("have a van for one day", "for a day", "same"),
      claim("says one day as well", "for a day", "same", { nth: 1 }),
    ],
  },
  {
    question: "May I borrow a bike?",
    read: ["concepts/Bikes.md"],
    answer: `An old bike is fetched at the desk.

You can borrow lights too, says ${link("Bikes")}.

A blue bike waits at the desk.`,
    claims: [
      claim("old bike is fetched", "You fetch it", "same", { nth: 2 }),
      claim("borrow lights", "lends out lights", "same"),
      claim("blue bike waits", "You fetch it", "same", { nth: 1 }),
    ],
  },
];

/** Writes the pages beside the library's own, in the wiki of `writeLibrary`. */
export function writeParcels(wiki: string): void {
  mkdirSync(path.join(wiki, "concepts"), { recursive: true });
  for (const [relPath, text] of Object.entries(PARCEL_PAGES)) writeFileSync(path.join(wiki, relPath), text);
}
