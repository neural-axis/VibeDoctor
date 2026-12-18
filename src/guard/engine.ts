import path from "node:path";
import { readTextIfExists } from "../core/paths";
import type { Finding } from "../core/finding";
import { JAVASCRIPT_RULES } from "./rules/javascript";
import { PYTHON_RULES } from "./rules/python";
import { lineAt, lineText, prepareSource, readCall, type CallInfo, type GuardLanguage, type SourceFile } from "./source";
import type { GuardRule } from "./types";

export const GUARD_RULES: GuardRule[] = [...PYTHON_RULES, ...JAVASCRIPT_RULES];

const MAX_FILE_BYTES = 1_000_000;
const READ_CONCURRENCY = 16;

export function guardLanguageOf(file: string): GuardLanguage | undefined {
  const lower = file.toLowerCase();
  if (lower.endsWith(".d.ts") || /\.min\.[cm]?js$/.test(lower)) return undefined;
  if (lower.endsWith(".py")) return "python";
  if (/\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/.test(lower)) return "js";
  return undefined;
}

/** Bundled or minified output: one huge line, nothing a person wrote. */
function looksGenerated(raw: string): boolean {
  if (raw.length < 5_000) return false;
  const lines = raw.split("\n").length;
  return raw.length / lines > 400;
}

function snippetFor(src: SourceFile, rule: GuardRule, line: number): string {
  // Never repeat a hard-coded secret into reports: show the line with string contents blanked.
  const text = rule.cwe === "CWE-798" ? lineText(src, line, "code").replace(/(["'`])\s+\1/g, "$1***$1") : lineText(src, line);
  const trimmed = text.trim();
  return trimmed.length > 200 ? `${trimmed.slice(0, 197)}...` : trimmed;
}

function toFinding(src: SourceFile, rule: GuardRule, line: number, endLine: number | undefined, detail?: string): Finding {
  return {
    id: `guard:${src.file}:${line}:${rule.id}`,
    source: "guard",
    category: rule.category,
    severity: rule.severity,
    confidence: rule.confidence,
    title: rule.title,
    message: detail ? `${rule.message} ${detail}` : rule.message,
    file: src.file,
    startLine: line,
    endLine: endLine && endLine > line ? endLine : undefined,
    isNew: true,
    isAutofixable: false,
    safeToAutofix: false,
    agentInstruction: rule.fix,
    tags: ["guard", rule.category, src.language, rule.cwe, ...(rule.tags ?? [])],
    evidence: {
      toolRawId: rule.id,
      detector: "guard",
      snippet: snippetFor(src, rule, line),
      ...(detail ? { reasons: [detail] } : {})
    },
    remediation: { kind: "code", steps: [rule.fix] },
    scoreImpact: 0
  };
}

/**
 * A JS method definition (`exec(cmd) {`) or type signature (`exec(sql: string): void`)
 * has the shape of a call but runs nothing.
 */
function isJsDeclaration(src: SourceFile, call: CallInfo): boolean {
  const after = src.code.slice(call.close + 1, call.close + 40).trimStart();
  if (after.startsWith("{")) return true;
  if (!after.startsWith(":") || after.startsWith("::")) return false;
  return call.args.length === 0 || call.args.every((arg) => /^(?:\.\.\.)?[A-Za-z_$][\w$]*\??\s*:/.test(arg.code));
}

export function scanSource(src: SourceFile, rules: GuardRule[] = GUARD_RULES): Finding[] {
  const findings = new Map<string, Finding>();
  for (const rule of rules) {
    if (rule.language !== src.language) continue;
    if (rule.fileRequires && !rule.fileRequires.test(src.raw)) continue;
    const pattern = new RegExp(rule.pattern.source, rule.pattern.flags.includes("g") ? rule.pattern.flags : `${rule.pattern.flags}g`);
    for (let match = pattern.exec(src.code); match; match = pattern.exec(src.code)) {
      if (match[0].length === 0) {
        pattern.lastIndex += 1;
        continue;
      }
      const index = match.index;
      const line = lineAt(src, index);
      const call = match[0].endsWith("(") ? readCall(src, index + match[0].length - 1) : undefined;
      if (call && src.language === "js" && isJsDeclaration(src, call)) continue;
      const verdict = rule.check ? rule.check({ src, match, index, line, call }) : true;
      if (verdict === false) continue;
      const finding = toFinding(src, rule, line, call ? lineAt(src, call.close) : undefined, typeof verdict === "string" ? verdict : undefined);
      if (!findings.has(finding.id)) findings.set(finding.id, finding);
    }
  }
  return [...findings.values()];
}

export function scanText(file: string, raw: string, rules: GuardRule[] = GUARD_RULES): Finding[] {
  const language = guardLanguageOf(file);
  if (!language || raw.length > MAX_FILE_BYTES || looksGenerated(raw)) return [];
  return scanSource(prepareSource(file, language, raw), rules);
}

/** Runs every Guard rule over the given repository-relative files. */
export async function runGuard(root: string, files: string[], rules: GuardRule[] = GUARD_RULES): Promise<Finding[]> {
  const targets = files.filter((file) => guardLanguageOf(file));
  const findings: Finding[] = [];
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const file = targets[next];
      next += 1;
      const raw = await readTextIfExists(path.join(root, file));
      if (raw) findings.push(...scanText(file.replaceAll("\\", "/"), raw, rules));
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, targets.length) }, worker));
  return findings.sort((a, b) => (a.file ?? "").localeCompare(b.file ?? "") || (a.startLine ?? 0) - (b.startLine ?? 0));
}
