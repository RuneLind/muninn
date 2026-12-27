/** A log line never throws, whatever it is given: elsewhere it holds the value, on the shared
 *  instance no word of it. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { MUNINN_PROFILES, type MuninnProfile } from "../config.ts";
import { loggedError, loggedFacts, loggedPath, loggedText, loggedThrow, loggedTitle, markServing } from "./logged-error.ts";

const WORDS = "Kari Zeppelin";
const bad = { note: WORDS, toString() { throw new Error(WORDS); } };
/** Each value with what `String` makes of it, or nothing where `String` throws. */
const ODD: [string, unknown, string | undefined][] = [
  ["a number", 42, "42"], ["zero", 0, "0"], ["null", null, "null"], ["undefined", undefined, "undefined"], ["a boolean", true, "true"],
  ["an object", { note: WORDS }, "[object Object]"], ["an array", [WORDS], WORDS], ["an empty array", [], ""],
  ["one whose toString throws", bad, undefined], ["one with no toString", Object.create(null), undefined], ["a symbol", Symbol(WORDS), `Symbol(${WORDS})`],
];

const before = process.env.MUNINN_PROFILE;
beforeAll(markServing);
afterAll(() => {
  if (before === undefined) delete process.env.MUNINN_PROFILE;
  else process.env.MUNINN_PROFILE = before;
});
const on = <T>(profile: MuninnProfile, say: () => T): T => {
  process.env.MUNINN_PROFILE = profile;
  return say();
};
const asAny = (value: unknown) => value as string;

test.each(ODD)("a text or a title that is %s", (_, value) => {
  const kind = `(no text: ${typeof value})`;
  for (const profile of MUNINN_PROFILES) {
    const shared = profile === "nais";
    expect(on(profile, () => loggedText(value))).toBe(shared ? kind : value);
    expect(on(profile, () => loggedText(value, 80, "..."))).toBe(shared ? kind : value);
    expect(on(profile, () => loggedTitle(value, "id-1"))).toBe(shared ? `id-1 ${kind}` : value);
    expect(on(profile, () => loggedTitle("Kari", asAny(value)))).toBe(shared ? `${kind} (4 characters)` : "Kari");
    expect(on(profile, () => loggedPath(asAny(value)))).toBe(asAny(shared ? kind : value));
  }
});

test.each(ODD)("a thrown value that is %s", (_, value, text) => {
  const kind = `a thrown ${typeof value}`;
  for (const profile of MUNINN_PROFILES) {
    for (const say of [() => loggedError(value), () => loggedThrow(value)]) expect(on(profile, say)).toBe(profile === "nais" ? kind : text ?? kind);
  }
});

test("the facts of an error are the same on every instance, and no text gets in by another field", () => {
  const fields = (over: object) => Object.assign(new Error(WORDS), over);
  for (const profile of MUNINN_PROFILES) {
    const facts = (error: unknown) => on(profile, () => loggedFacts(error)).replace(/ ?src\/[^\s,]+/g, "");
    expect(facts(fields({ code: "EACCES", path: WORDS, detail: WORDS, upstreamDetail: WORDS }))).toBe("Error EACCES");
    expect(facts(fields({ statusCode: 502, upstreamStatus: 500, code: "late" }))).toBe("Error 502 500 late");
    expect(facts(fields({ name: WORDS, code: WORDS, status: WORDS, statusCode: WORDS, upstreamStatus: WORDS }))).toBe("");
    expect(facts(fields({ cause: Object.assign(new TypeError(WORDS), { code: 7 }) }))).toBe("Error, caused by TypeError 7");
    for (const odd of [undefined, null, WORDS, { message: WORDS, name: WORDS }]) expect(facts(odd)).toBe(`a thrown ${typeof odd}`);
  }
  expect(on("default", () => loggedFacts(new Error(WORDS)))).toMatch(/^Error src\/observability\/logged-error\.test\.ts:\d+$/);
});

test("a text is cut, and marked only where it was cut", () => {
  expect(on("default", () => [loggedText("abcd"), loggedText("abcd", 3), loggedText("abcd", 3, "..."), loggedText("abcd", 4, "...")])).toEqual(["abcd", "abc", "abc...", "abcd"]);
  expect(on("nais", () => loggedText("abcd", 3, "..."))).toBe("(4 characters)");
});

test("an error with a part that cannot be read", () => {
  const broken = Object.defineProperty(new Error(WORDS), "message", { get() { throw new Error(WORDS); } });
  const bare = Object.assign(new Error(WORDS), { constructor: undefined });
  for (const error of [broken, bare]) for (const profile of MUNINN_PROFILES) {
    expect(on(profile, () => loggedError(error))).toBe(profile !== "nais" && error === bare ? WORDS : "a thrown object");
    expect(on(profile, () => loggedFacts(error))).toBe("a thrown object");
  }
});

test("an error nothing caught says why, also when its stack was made without the message", () => {
  const at = "\n    at start (/app/src/index.ts:1:1)";
  const made = (message: string, stack: string | undefined) => Object.assign(new TypeError(message), { stack });
  const whole = new Error("no such mode");
  expect(on("default", () => [whole, made("no such mode", `TypeError${at}`), made("start", `TypeError${at}`), made("no such mode", undefined)].map(loggedThrow)))
    .toEqual([whole.stack!, `TypeError: no such mode\nTypeError${at}`, `TypeError: start\nTypeError${at}`, "TypeError: no such mode"]);
  const quoting = new Error(`failed: Error: inner${at}`);
  expect(on("default", () => [quoting, made("Type", `TypeError${at}`), made("r", `TypeError${at}`), made("start", at.slice(1)), new Error("Error"), new Error("")].map(loggedThrow)))
    .toEqual([quoting.stack!, `TypeError: Type\nTypeError${at}`, `TypeError: r\nTypeError${at}`, `TypeError: start${at}`, expect.stringMatching(/^Error: Error\n +at /), expect.stringMatching(/^Error\n +at /)]);
  const broken = Object.defineProperty(made("", `TypeError${at}`), "message", { get() { throw new Error(WORDS); } });
  expect(on("default", () => loggedThrow(broken))).toBe(`a thrown object\nTypeError${at}`);
});
