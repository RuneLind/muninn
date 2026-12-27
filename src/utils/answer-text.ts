/**
 * What a model answer says once the wrapping nobody sees is gone: empty for a blank
 * answer. The one reading of «blank» for the X and Anthropic digests and a captured summary.
 */

const INVISIBLE = /[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/u;

/** Like `trim`, also for control and zero-width characters. A regex for the end would be quadratic. */
function trimInvisible(text: string): string {
  const chars = [...text];
  const visible = (c: string) => !INVISIBLE.test(c);
  return chars.slice(chars.findIndex(visible), chars.findLastIndex(visible) + 1).join("");
}

/** The fence that opens `text`: its marks, what follows them, and whether `text` ends on a fence that closes it. */
function openFence(text: string): { marks: string; body: string; closed: boolean } | null {
  const marks = /^(?:`{3,}|~{3,})/.exec(text)?.[0];
  if (!marks) return null;
  let end = text.length;
  while (end > marks.length && text[end - 1] === marks[0]) end--;
  const closed = text.length - end >= marks.length; // a closing fence may be longer than the opening one
  return { marks, body: text.slice(marks.length, closed ? end : undefined), closed };
}

/**
 * `answer` without invisible characters at its ends and without the one code fence around all of it.
 * What stands on the opening line is the fence's info string, which nobody sees, but in a fence that
 * opens and closes on one line it is the text. An empty fence need not be closed.
 */
export function answerText(answer: string): string {
  const text = trimInvisible(answer);
  const fence = openFence(text);
  if (!fence) return text;
  const { marks, body, closed } = fence;
  const lineEnd = body.search(/[\r\n]/);
  const info = lineEnd < 0 ? body : body.slice(0, lineEnd);
  // Marks inside the opening line: inline code at the start of a sentence, no fence around the answer.
  if (info.includes(marks[0] === "`" ? "`" : marks)) return text;
  const inside = trimInvisible(lineEnd >= 0 ? body.slice(lineEnd) : closed ? body : "");
  return closed || !inside ? inside : text;
}

/**
 * The inside of a fence around all of `answer` whose text starts on the opening line, after one
 * language word (`json [`), or null. For a reader that knows the text from an info string by its shape.
 */
export function fencedAfterWord(answer: string): string | null {
  const fence = openFence(trimInvisible(answer));
  return fence?.closed ? trimInvisible(fence.body.replace(/^[^\S\n]*\w*/, "")) : null;
}
