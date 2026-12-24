/**
 * What a model answer says once the wrapping nobody sees is gone: empty for a blank
 * answer. The one reading of «blank» for a watcher digest and a captured summary.
 */

const INVISIBLE = /[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/u;

/** Like `trim`, also for control and zero-width characters. A regex for the end would be quadratic. */
function trimInvisible(text: string): string {
  const chars = [...text];
  const visible = (c: string) => !INVISIBLE.test(c);
  return chars.slice(chars.findIndex(visible), chars.findLastIndex(visible) + 1).join("");
}

/** Without the one code fence around all of `text`, and its language. An empty fence need not be closed. */
function unfence(text: string): string {
  const open = /^(`{3,}|~{3,})[^\S\n]*\w*/.exec(text);
  if (!open) return text;
  const marks = open[1]!;
  const rest = text.slice(open[0].length);
  const closed = rest.endsWith(marks);
  const inside = trimInvisible(closed ? rest.slice(0, -marks.length) : rest);
  return closed || !inside ? inside : text;
}

/** `answer` without invisible characters at its ends and without a code fence around all of it. */
export const answerText = (answer: string): string => unfence(trimInvisible(answer));
