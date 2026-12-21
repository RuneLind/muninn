import { describe, expect, test } from "bun:test";
import { parseFellesStatus } from "./felles-status.ts";

const page = (over: Record<string, unknown> = {}) => ({
  relPath: "plans/a.mdx",
  tilstand: "endret",
  endredeFiler: ["plans/a.mdx", "plans/a.data.json"],
  avslag: [],
  advarsler: [],
  ...over,
});
const status = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ "bøtte": "melosys-felles", sider: [page()], "foreldreløse": [], "muligensForeldreløse": [], ...over });

describe("parseFellesStatus", () => {
  test("translates the script's shape and counts the changed pages", () => {
    const r = parseFellesStatus(
      status({
        sider: [
          page(),
          page({ relPath: "b.md", tilstand: "uendret", endredeFiler: [] }),
          page({ relPath: "[skjult sti: 1 funn]", tilstand: "avvist", endredeFiler: [], avslag: ["fnr"] }),
          page({ relPath: "c.md", tilstand: "mangler-lokalt", endredeFiler: [], advarsler: ["w"] }),
        ],
        "foreldreløse": ["old.md", "[skjult sti: x]"],
        "muligensForeldreløse": ["maybe.csv", "[skjult sti: y]"],
      }) + "\n",
    );
    expect(r).toEqual({
      ok: true,
      status: {
        bucket: "melosys-felles",
        changed: 1,
        pages: [
          { relPath: "plans/a.mdx", masked: false, state: "changed", changedFiles: ["plans/a.mdx", "plans/a.data.json"], refusals: [], warnings: [] },
          { relPath: "b.md", masked: false, state: "unchanged", changedFiles: [], refusals: [], warnings: [] },
          { relPath: "[skjult sti: 1 funn]", masked: true, state: "refused", changedFiles: [], refusals: ["fnr"], warnings: [] },
          { relPath: "c.md", masked: false, state: "missing-locally", changedFiles: [], refusals: [], warnings: ["w"] },
        ],
        orphans: [
          { path: "old.md", masked: false },
          { path: "[skjult sti: x]", masked: true },
        ],
        maybeOrphans: [
          { path: "maybe.csv", masked: false },
          { path: "[skjult sti: y]", masked: true },
        ],
      },
    });
  });

  test.each([
    ["not JSON", "OK plans/a.mdx"],
    ["empty", ""],
    ["an array", "[]"],
    ["two objects", status() + "\n" + status()],
    ["bøtte missing", JSON.stringify({ sider: [], "foreldreløse": [] })],
    ["sider not an array", status({ sider: {} })],
    ["foreldreløse with a number", status({ "foreldreløse": [1] })],
    ["unknown tilstand", status({ sider: [page({ tilstand: "changed" })] })],
    // Inherited keys of a plain object are not states.
    ["tilstand toString", status({ sider: [page({ tilstand: "toString" })] })],
    ["tilstand constructor", status({ sider: [page({ tilstand: "constructor" })] })],
    ["tilstand __proto__", status({ sider: [page({ tilstand: "__proto__" })] })],
    ["muligensForeldreløse missing", status({ "muligensForeldreløse": undefined })],
    ["muligensForeldreløse with a number", status({ "muligensForeldreløse": [1] })],
    ["empty relPath", status({ sider: [page({ relPath: "" })] })],
    ["endredeFiler not strings", status({ sider: [page({ endredeFiler: [null] })] })],
    ["avslag missing", status({ sider: [page({ avslag: undefined })] })],
    ["a page that is null", status({ sider: [null] })],
  ])("refuses %s", (_label, out) => {
    expect(parseFellesStatus(out).ok).toBe(false);
  });

  // Rail tabs slice 5: the publisher reports `.efforts.json` under a key of its
  // own, `innsatsfil`, not as a row in `sider`. The key is always there: null
  // when the bucket has no effort file, else `{ tilstand, ventendeNavn, grunn }`
  // (`InnsatsfilStatus` in navikt/melosys-muninn's publiser-felles-wiki.ts). The
  // status reads the pages as before, whatever the key holds.
  test.each([
    ["null (the bucket has no effort file)", null],
    ...(["uendret", "endret", "avvist", "mangler-lokalt", "ikke-lest"] as const).map((tilstand) => [
      `tilstand ${tilstand}`,
      {
        tilstand,
        ventendeNavn: tilstand === "endret" ? 2 : 0,
        grunn: tilstand === "avvist" || tilstand === "ikke-lest" ? "kopien i bøtta kan ikke leses som versjon 1" : null,
      },
    ]),
  ] as [string, unknown][])("a status with the effort file's key as %s reads its pages unchanged", (_label, innsatsfil) => {
    const plain = parseFellesStatus(status());
    const withKey = parseFellesStatus(status({ innsatsfil }));
    expect(withKey.ok).toBe(true);
    expect(withKey).toEqual(plain);
    expect(withKey.ok && withKey.status.pages.map((p) => p.relPath)).toEqual(["plans/a.mdx"]);
  });
});
