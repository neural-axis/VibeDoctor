import {
  isBuiltString,
  lineAt,
  positional,
  stringContent,
  stringsWithin,
  type CallArg,
  type SourceFile
} from "../source";
import type { RuleMatch, RuleVerdict } from "../types";

const SQL_SHAPE =
  /\b(?:select\b[\s\S]*\bfrom|insert\s+into|update\b[\s\S]*\bset|delete\s+from|drop\s+(?:table|database)|alter\s+table|truncate\s+table)\b/i;

function looksLikeSql(src: SourceFile, start: number, end: number): boolean {
  const text = stringsWithin(src, start, end)
    .map((span) => stringContent(src, span))
    .join(" ");
  return SQL_SHAPE.test(text);
}

/** SQL text assembled at run time from strings and values. */
export function isBuiltSql(src: SourceFile, start: number, end: number): boolean {
  return isBuiltString(src, start, end) && looksLikeSql(src, start, end);
}

const TRACE_LINES = 25;

/**
 * Finds the right-hand side of the closest assignment to `name` above
 * `before`, within a few lines: enough for the common "build the query, then
 * run it" shape without pretending to do data-flow analysis.
 */
export function traceAssignment(src: SourceFile, name: string, before: number): { start: number; end: number } | undefined {
  const line = lineAt(src, before);
  const windowStart = src.lineStarts[Math.max(0, line - 1 - TRACE_LINES)] ?? 0;
  const region = src.code.slice(windowStart, before);
  const escaped = name.replace(/[$]/g, "\\$");
  const re = new RegExp(`(?:^|[^\\w$.])${escaped}\\s*(?::\\s*[\\w<>\\[\\]| ]+)?=(?!=)`, "g");
  let last: RegExpExecArray | undefined;
  for (let match = re.exec(region); match; match = re.exec(region)) last = match;
  if (!last) return undefined;

  let start = windowStart + last.index + last[0].length;
  while (start < before && /[ \t]/.test(src.raw[start])) start += 1;
  const span = src.strings.find((s) => s.start <= start + 2 && s.start >= start);
  const lineEnd = src.raw.indexOf("\n", start);
  let end = lineEnd === -1 ? src.raw.length : lineEnd;
  if (span && span.end > end) {
    // A multi-line literal: keep whatever follows it on its closing line (`""" ... """.format(x)`).
    const closingLineEnd = src.raw.indexOf("\n", span.end);
    end = closingLineEnd === -1 ? src.raw.length : closingLineEnd;
  }
  const semicolon = src.code.slice(start, end).search(/;\s*$/);
  if (semicolon !== -1) end = start + semicolon;
  return { start, end };
}

/** Shared check for "run this SQL" calls: the query must be built from values. */
export function builtSqlArgument(m: RuleMatch, arg: CallArg | undefined = m.call && positional(m.call, 0)): RuleVerdict {
  if (!arg) return false;
  if (isBuiltSql(m.src, arg.start, arg.end)) return true;
  if (/^[A-Za-z_$][\w$]*$/.test(arg.code)) {
    const rhs = traceAssignment(m.src, arg.code, arg.start);
    if (rhs && isBuiltSql(m.src, rhs.start, rhs.end)) {
      return `The query in \`${arg.code}\` is built from values on line ${lineAt(m.src, rhs.start)}.`;
    }
  }
  return false;
}

/** Text of the statement after a match, up to `;`, a newline at depth 0, or a closing bracket. */
export function valueAfter(src: SourceFile, from: number): { start: number; end: number } {
  let depth = 0;
  let i = from;
  while (i < src.code.length && /[ \t]/.test(src.code[i])) i += 1;
  const start = i;
  for (; i < src.code.length; i += 1) {
    const ch = src.code[i];
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0) break;
      depth -= 1;
    } else if (depth === 0 && (ch === ";" || ch === "\n" || ch === ",")) break;
  }
  return { start, end: i };
}

/** The variable (or property) a value is being assigned to, on the match's line. */
export function assignedName(src: SourceFile, index: number): string | undefined {
  const lineStart = src.lineStarts[lineAt(src, index) - 1] ?? 0;
  const before = src.code.slice(lineStart, index);
  return /([A-Za-z_$][\w$]*)\s*(?::\s*[\w<>[\]| ]+)?\s*[:=](?!=)[^=]*$/.exec(before)?.[1];
}
