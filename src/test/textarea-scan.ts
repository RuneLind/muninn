/**
 * The scan behind `src/test/textarea-guard.test.ts`: the text a template writes
 * between `<textarea …>` and `</textarea>` is one call of `escTextarea`.
 *
 * It parses with the TypeScript compiler, so a comment is never read as code, and
 * reads a template, or strings joined with `+`, as one text with its expressions
 * as holes: a field split over lines is one field. A page script inside a template
 * writes its fields in quotes of its own (`'<textarea>' + escTextarea(x) + '</textarea>'`),
 * so that text is parsed once more. A field built in several statements is refused.
 */
import * as ts from "typescript";

const HOLE = "\u0001";
/** The start tag, whose attributes can hold `>` in quotes, and what follows it up to the end tag. */
const FIELD = /<textarea\b(?:"[^"]*"|'[^']*'|[^>"'])*>([\s\S]*?)<\/textarea/g;

const parse = (source: string) => ts.createSourceFile("x.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

function isEscaped(e: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "escTextarea";
}

/** The text of a string expression with one {@link HOLE} per expression in it, which go to `holes`. */
function flatten(e: ts.Expression, holes: ts.Expression[]): string {
  if (ts.isParenthesizedExpression(e)) return flatten(e.expression, holes);
  if (ts.isStringLiteralLike(e)) return e.text;
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) return flatten(e.left, holes) + flatten(e.right, holes);
  if (ts.isTemplateExpression(e)) return e.head.text + e.templateSpans.map((s) => flatten(s.expression, holes) + s.literal.text).join("");
  holes.push(e);
  return HOLE;
}

/** What a page script's own quotes hold between the tags: `' + expr + '` or `${expr}`. */
function innerEscaped(content: string): boolean {
  const code = /^(['"`])\s*\+([\s\S]*)\+\s*\1$/.exec(content)?.[2] ?? /^\$\{([\s\S]*)\}$/.exec(content)?.[1];
  if (code === undefined) return false;
  const [only, ...rest] = parse(code).statements;
  return !!only && !rest.length && ts.isExpressionStatement(only) && isEscaped(only.expression);
}

function badField(text: string, holes: ts.Expression[]): boolean {
  const fields = [...text.matchAll(FIELD)];
  // A start with no end here: the field is written in more than one statement.
  if ((text.match(/<textarea(?=[\s>])/g) ?? []).length !== fields.length) return true;
  return fields.some((m) => {
    const content = m[1]!;
    if (content === HOLE) {
      const at = m.index + m[0].lastIndexOf(HOLE);
      return !isEscaped(holes[text.slice(0, at).split(HOLE).length - 1]!);
    }
    return /^[\r\n]|[\u0001'"`]|\$\{/.test(content) && !innerEscaped(content);
  });
}

/** `path:line` of each template in one file that writes a textarea's text any other way. */
export function unsafeTextareas(path: string, source: string): string[] {
  if (!source.includes("textarea")) return [];
  const file = parse(source);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    const joined = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
    const isText = joined || ts.isStringLiteralLike(node) || ts.isTemplateExpression(node);
    if (isText) {
      const holes: ts.Expression[] = [];
      if (badField(flatten(node as ts.Expression, holes), holes)) out.push(`${path}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`);
      // What a hole holds is a text of its own.
      for (const h of holes) visit(h);
      return;
    }
    ts.forEachChild(node, (c) => visit(c));
  };
  visit(file);
  return out;
}
