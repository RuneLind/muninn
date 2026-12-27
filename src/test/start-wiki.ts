/** An invented wiki about a town library, for the search box of a wiki's first page. Data only: the browser tests read it under Node. */

export const LIBRARY_PAGES: Record<string, string> = {
  "concepts/Loan period.md": `---
type: concept
aliases: [Lånetid, Due date]
---
# Loan period

A book is lent for four weeks. The borrower sees the due date on the receipt.

## Longer loans

A loan is renewed twice when nobody waits for the book. Each renewal gives 14 days more.

## Children

Picture books are lent for six weeks to children's cards.

## See also

- [[Late fee]]
`,
  "concepts/Late fee.md": `---
type: concept
---
# Late fee

The fee starts the day after the due date and grows until the book is back.

## Amounts

| Group | Fee | Ceiling |
|---|---|---|
| Adults | 25 a week | 1 200 a year |
| Children | none | none |

## Exceptions

> [!note] Illness
> The desk removes the fee when the borrower was in hospital & could not come <in time>.

## For developers

The late fee job runs in \`FeeRunner\`.
`,
  "concepts/Reservation.md": `---
type: concept
aliases: [Hold queue]
---
# Reservation

A borrower can reserve a book that is lent out. The queue is first come, first served.

## Pick-up shelf

A reserved book waits on the shelf by the door for seven days. After that the next person in the queue gets it.
`,
  "concepts/Lost book.md": `---
type: concept
---
# Lost book

A book counts as lost when it is 90 days late. The borrower pays what a new copy costs.
`,
  "concepts/Interlibrary loan.md": `---
type: concept
---
# Interlibrary loan

A title the town does not own is borrowed from another library. The van brings it on Thursdays.
`,
  "entities/Reading room.md": `---
type: entity
---
# Reading room

The quiet room on the second floor. It is open until ten in the evening.

## Seats

There are 48 seats. Six of them have a lamp for maps.
`,
  "entities/Book van.md": `---
type: entity
---
# Book van

The van drives to the villages every second Tuesday with 900 books.
`,
  "entities/Library card.md": `---
type: entity
aliases: [Bibliotekkort]
---
# Library card

The card is free. A lost card is replaced at the desk, and the old number is blocked.
`,
  "notes/Fee meeting.md": `# Fee meeting

The board talked about the late fee and the loan period.
`,
};

export const LIBRARY_FOLDERS = ["concepts", "entities"];

/** Ten questions, and the page that answers each. */
export const LIBRARY_QUESTIONS: [question: string, page: string][] = [
  ["How many times can a loan be renewed?", "concepts/Loan period.md"],
  ["due date", "concepts/Loan period.md"],
  ["hvor lang er lånetiden", "concepts/Loan period.md"],
  ["What is the late fee for adults?", "concepts/Late fee.md"],
  ["does illness remove the fee", "concepts/Late fee.md"],
  ["How long does a reserved book wait on the shelf?", "concepts/Reservation.md"],
  ["when is a book lost", "concepts/Lost book.md"],
  ["borrowed from another library", "concepts/Interlibrary loan.md"],
  ["how many seats in the reading room", "entities/Reading room.md"],
  ["villages tuesday", "entities/Book van.md"],
];
