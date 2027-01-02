import { expect, test } from "bun:test";
import { notifySummaryDocumentStored, onSummaryDocumentStored } from "./document-stored.ts";

test("a throwing listener neither stops the others nor reaches the save, and none left is fine", () => {
  const heard: string[] = [];
  const offs = [
    onSummaryDocumentStored(() => {
      throw new Error("boom");
    }),
    onSummaryDocumentStored((e) => void heard.push(`${e.collection}/${e.id}`)),
  ];
  const tell = () => notifySummaryDocumentStored({ collection: "x-articles", id: "ai/a.md" });
  try {
    expect(tell).not.toThrow();
  } finally {
    for (const off of offs) off();
  }
  expect(tell).not.toThrow();
  expect(heard).toEqual(["x-articles/ai/a.md"]);
});
