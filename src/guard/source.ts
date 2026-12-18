/**
 * Source preparation for Guard rules.
 *
 * Rules match against `code`: a copy of the file with comments blanked and
 * string contents blanked (quotes kept), at identical offsets so line numbers
 * and slices of `raw` stay valid. Interpolated expressions inside template
 * literals and Python f-strings stay visible, because that is exactly where
 * injection bugs live. No parser dependency: this has to run on any machine
 * with Node alone.
 */

export type GuardLanguage = "python" | "js";

export type StringSpan = {
  /** Start of the literal, including any Python prefix such as f or rb. */
  start: number;
  /** Index just past the closing quote. */
  end: number;
  contentStart: number;
  contentEnd: number;
  prefix: string;
  /** Template literal with ${} or f-string with {}. */
  interpolated: boolean;
};

export type SourceFile = {
  file: string;
  language: GuardLanguage;
  raw: string;
  code: string;
  strings: StringSpan[];
  lineStarts: number[];
};

export type CallArg = {
  start: number;
  end: number;
  /** Masked code of the argument, trimmed. */
  code: string;
  /** Original text of the argument, trimmed. */
  raw: string;
  /** Keyword name for `name=value` (Python) arguments. */
  keyword?: string;
};

export type CallInfo = { open: number; close: number; args: CallArg[] };

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "typeof",
  "case",
  "do",
  "else",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "yield",
  "await",
  "instanceof"
]);

function lineStartsOf(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

class Masker {
  readonly out: string[];
  readonly strings: StringSpan[] = [];
  constructor(readonly raw: string) {
    this.out = raw.split("");
  }
  blank(from: number, to: number): void {
    for (let i = from; i < to && i < this.raw.length; i += 1) {
      const ch = this.raw[i];
      if (ch !== "\n" && ch !== "\r") this.out[i] = " ";
    }
  }
}

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[\w$]/.test(ch);
}

function regexAllowedAt(out: string[], index: number): boolean {
  let j = index - 1;
  while (j >= 0 && /\s/.test(out[j])) j -= 1;
  if (j < 0) return true;
  const prev = out[j];
  if (isIdentChar(prev)) {
    let k = j;
    while (k >= 0 && isIdentChar(out[k])) k -= 1;
    return REGEX_PRECEDING_KEYWORDS.has(out.slice(k + 1, j + 1).join(""));
  }
  return "(,=:[!&|?{};+-*%<>~^".includes(prev);
}

/** Returns the index just past a JS regex literal starting at `start`, or undefined if it is not one. */
function scanRegexLiteral(raw: string, start: number): number | undefined {
  let inClass = false;
  for (let j = start + 1; j < raw.length; j += 1) {
    const ch = raw[j];
    if (ch === "\n") return undefined;
    if (ch === "\\") {
      j += 1;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) {
      let end = j + 1;
      while (end < raw.length && /[a-z]/i.test(raw[end])) end += 1;
      return end;
    }
  }
  return undefined;
}

function maskJs(raw: string): Masker {
  const m = new Masker(raw);
  const n = raw.length;
  // Each entry is an open template literal waiting at a `${`, holding the brace
  // depth of the expression and the literal's span record.
  const templates: Array<{ depth: number; span: StringSpan }> = [];
  let i = 0;

  const scanTemplate = (from: number, span: StringSpan): number => {
    let j = from;
    while (j < n) {
      const ch = raw[j];
      if (ch === "\\") {
        j += 2;
        continue;
      }
      if (ch === "`") {
        m.blank(from, j);
        span.end = j + 1;
        span.contentEnd = j;
        return j + 1;
      }
      if (ch === "$" && raw[j + 1] === "{") {
        m.blank(from, j);
        span.interpolated = true;
        templates.push({ depth: 0, span });
        return j + 2;
      }
      j += 1;
    }
    m.blank(from, n);
    span.end = n;
    span.contentEnd = n;
    return n;
  };

  while (i < n) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (ch === "/" && next === "/") {
      const end = raw.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      m.blank(i, stop);
      i = stop;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = raw.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      m.blank(i, stop);
      i = stop;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < n && raw[j] !== ch && raw[j] !== "\n") j += raw[j] === "\\" ? 2 : 1;
      const closed = j < n && raw[j] === ch;
      m.blank(i + 1, Math.min(j, n));
      const end = closed ? j + 1 : Math.min(j, n);
      m.strings.push({ start: i, end, contentStart: i + 1, contentEnd: Math.min(j, n), prefix: "", interpolated: false });
      i = end;
      continue;
    }
    if (ch === "`") {
      const span: StringSpan = { start: i, end: n, contentStart: i + 1, contentEnd: n, prefix: "", interpolated: false };
      m.strings.push(span);
      i = scanTemplate(i + 1, span);
      continue;
    }
    if (templates.length > 0) {
      const top = templates[templates.length - 1];
      if (ch === "{") top.depth += 1;
      else if (ch === "}") {
        if (top.depth === 0) {
          templates.pop();
          i = scanTemplate(i + 1, top.span);
          continue;
        }
        top.depth -= 1;
      }
    }
    // `/>` and `</` are JSX tag punctuation, not the start of a regex literal.
    if (ch === "/" && next !== ">" && raw[i - 1] !== "<" && regexAllowedAt(m.out, i)) {
      const end = scanRegexLiteral(raw, i);
      if (end !== undefined) {
        m.blank(i + 1, end);
        i = end;
        continue;
      }
    }
    i += 1;
  }
  return m;
}

function maskPython(raw: string): Masker {
  const m = new Masker(raw);
  const n = raw.length;
  let i = 0;

  while (i < n) {
    const ch = raw[i];
    if (ch === "#") {
      const end = raw.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      m.blank(i, stop);
      i = stop;
      continue;
    }

    let prefix = "";
    let quoteAt = i;
    if (/[A-Za-z_]/.test(ch) && !isIdentChar(raw[i - 1])) {
      const word = /^[A-Za-z_]\w*/.exec(raw.slice(i, i + 64))?.[0] ?? ch;
      const after = raw[i + word.length];
      if (/^[rRbBuUfF]{1,2}$/.test(word) && (after === '"' || after === "'")) {
        prefix = word;
        quoteAt = i + word.length;
      } else {
        i += word.length;
        continue;
      }
    }

    const q = raw[quoteAt];
    if (q !== '"' && q !== "'") {
      i += 1;
      continue;
    }

    const triple = raw.startsWith(q.repeat(3), quoteAt);
    const delim = triple ? q.repeat(3) : q;
    const contentStart = quoteAt + delim.length;
    const isF = /f/i.test(prefix);
    let j = contentStart;
    let interpolated = false;
    let segmentStart = contentStart;
    let closedAt = -1;

    while (j < n) {
      const c = raw[j];
      if (c === "\\") {
        j += 2;
        continue;
      }
      if (!triple && c === "\n") break;
      if (raw.startsWith(delim, j)) {
        closedAt = j;
        break;
      }
      if (isF && c === "{") {
        if (raw[j + 1] === "{") {
          j += 2;
          continue;
        }
        // Keep the interpolated expression visible to rules.
        m.blank(segmentStart, j);
        interpolated = true;
        let depth = 0;
        let k = j + 1;
        while (k < n) {
          const e = raw[k];
          if (e === "\n" && !triple) break;
          if (e === "{" || e === "(" || e === "[") depth += 1;
          else if (e === ")" || e === "]") depth -= 1;
          else if (e === "}") {
            if (depth === 0) break;
            depth -= 1;
          }
          k += 1;
        }
        j = k + 1;
        segmentStart = j;
        continue;
      }
      j += 1;
    }

    const contentEnd = closedAt === -1 ? Math.min(j, n) : closedAt;
    m.blank(segmentStart, contentEnd);
    const end = closedAt === -1 ? contentEnd : closedAt + delim.length;
    m.strings.push({ start: i, end, contentStart, contentEnd, prefix, interpolated });
    i = end;
  }
  return m;
}

export function prepareSource(file: string, language: GuardLanguage, raw: string): SourceFile {
  const masked = language === "python" ? maskPython(raw) : maskJs(raw);
  return {
    file,
    language,
    raw,
    code: masked.out.join(""),
    strings: masked.strings,
    lineStarts: lineStartsOf(raw)
  };
}

export function lineAt(src: SourceFile, index: number): number {
  let lo = 0;
  let hi = src.lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (src.lineStarts[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

export function lineText(src: SourceFile, line: number, which: "raw" | "code" = "raw"): string {
  const start = src.lineStarts[line - 1] ?? 0;
  const end = src.lineStarts[line] ?? src.raw.length;
  return (which === "raw" ? src.raw : src.code).slice(start, end).replace(/\r?\n$/, "");
}

const OPENERS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

/** Parses the argument list of the call whose `(` is at `open` in masked code. */
export function readCall(src: SourceFile, open: number): CallInfo | undefined {
  const { code } = src;
  if (code[open] !== "(") return undefined;
  const stack: string[] = [];
  const args: CallArg[] = [];
  let argStart = open + 1;

  const pushArg = (end: number) => {
    const rawSlice = src.raw.slice(argStart, end);
    const lead = rawSlice.length - rawSlice.trimStart().length;
    const trimmed = rawSlice.trim();
    if (!trimmed) return;
    const start = argStart + lead;
    const stop = start + trimmed.length;
    const argCode = code.slice(start, stop);
    const keyword = src.language === "python" ? /^([A-Za-z_]\w*)\s*=(?!=)/.exec(argCode)?.[1] : undefined;
    args.push({ start, end: stop, code: argCode.trim(), raw: trimmed, keyword });
  };

  for (let i = open + 1; i < code.length; i += 1) {
    const ch = code[i];
    if (OPENERS[ch]) stack.push(OPENERS[ch]);
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (stack.length === 0) {
        if (ch !== ")") return undefined;
        pushArg(i);
        return { open, close: i, args };
      }
      stack.pop();
    } else if (ch === "," && stack.length === 0) {
      pushArg(i);
      argStart = i + 1;
    }
  }
  return undefined;
}

export function positional(call: CallInfo, index: number): CallArg | undefined {
  return call.args.filter((arg) => !arg.keyword)[index];
}

export function keywordArg(call: CallInfo, name: string): CallArg | undefined {
  return call.args.find((arg) => arg.keyword === name);
}

/** The string literal that exactly covers [start, end), if any. */
export function literalCovering(src: SourceFile, start: number, end: number): StringSpan | undefined {
  return src.strings.find((span) => span.start === start && span.end === end);
}

/** True when the text range is one plain (non-interpolated) string literal. */
export function isPlainString(src: SourceFile, start: number, end: number): boolean {
  const span = literalCovering(src, start, end);
  return Boolean(span && !span.interpolated);
}

export function stringsWithin(src: SourceFile, start: number, end: number): StringSpan[] {
  return src.strings.filter((span) => span.start >= start && span.end <= end);
}

export function stringContent(src: SourceFile, span: StringSpan): string {
  return src.raw.slice(span.contentStart, span.contentEnd);
}

/**
 * A value built from string pieces at run time: an interpolated literal, a
 * literal concatenated with something, or %/.format() formatting.
 */
export function isBuiltString(src: SourceFile, start: number, end: number): boolean {
  const inside = stringsWithin(src, start, end);
  if (inside.length === 0) return false;
  if (inside.some((span) => span.interpolated)) return true;
  const code = src.code.slice(start, end);
  return /["'`]\s*(?:\+|%)|\+\s*[A-Za-z_$(]|\.\s*format\s*\(|\bconcat\s*\(/.test(code);
}

export function identifiersIn(code: string): string[] {
  return code.match(/[A-Za-z_$][\w$]*/g) ?? [];
}
