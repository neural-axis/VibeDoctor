import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { normalizeFilePath } from "../core/finding";
import type { Confidence, EvidenceGrade, Severity } from "../core/finding";
import type { ToolAdapter } from "./shared";
import { currentPolicy } from "../core/executionPolicy";

type GitleaksFinding = {
  RuleID?: string;
  Description?: string;
  File?: string;
  StartLine?: number;
  EndLine?: number;
  StartColumn?: number;
  EndColumn?: number;
  Match?: string;
  Secret?: string;
};

function parseGitleaks(stdout: string): GitleaksFinding[] {
  const trimmed = stdout.trim();
  return trimmed ? (JSON.parse(trimmed) as GitleaksFinding[]) : [];
}

/**
 * What a matched value looks like, judged from its shape alone. Content digests and commit ids
 * (40/64/128 hex, optionally sha-/sha256: prefixed) and single-case words ("certifications"
 * after "linkedin:") match secret rules by their surroundings but are rarely credentials.
 * 32 hex characters are ambiguous: MD5 digests and many real API keys share that shape.
 */
export function secretShape(candidate: string): "digest" | "hex32" | "word" | null {
  const value = candidate.replace(/^['"`]+|['"`,;]+$/g, "");
  if (/^(?:sha(?:1|256|512)?[-:])?(?:[a-f0-9]{40}|[a-f0-9]{64}|[a-f0-9]{128})$/i.test(value)) return "digest";
  if (/^sha-[a-f0-9]{7,39}$/i.test(value)) return "digest";
  if (/^[a-f0-9]{32}$/i.test(value)) return "hex32";
  if (/^[a-z]{6,}$/.test(value) || /^[A-Z]{6,}$/.test(value)) return "word";
  return null;
}

/**
 * The last token of the reported match span, read from the file because --redact removes the
 * value from gitleaks' report. It is classified in memory and never stored.
 */
function matchedToken(root: string, item: GitleaksFinding): string | null {
  if (!item.File || !item.StartLine || !item.StartColumn || !item.EndColumn) return null;
  try {
    const file = path.resolve(root, item.File);
    const relative = path.relative(path.resolve(root), file);
    if (relative.startsWith("..") || path.isAbsolute(relative) || statSync(file).size > 5_000_000) return null;
    const line = readFileSync(file, "utf8").split(/\r?\n/)[item.StartLine - 1] ?? "";
    const span = line.slice(Math.max(0, item.StartColumn - 1), item.EndColumn);
    return span.match(/[A-Za-z0-9_+/=.-]{6,}/g)?.at(-1) ?? null;
  } catch {
    return null;
  }
}

const SHAPED: Record<"digest" | "hex32" | "word", { severity: Severity; confidence: Confidence; note: string }> = {
  digest: {
    severity: "low",
    confidence: "low",
    note: "The matched value has the shape of a content digest or commit id; confirm it is not a credential."
  },
  hex32: {
    severity: "high",
    confidence: "medium",
    note: "The matched value is 32 hexadecimal characters: an MD5-style digest or an API key. Confirm which."
  },
  word: {
    severity: "low",
    confidence: "low",
    note: "The matched value is a plain word, which secret rules match by surrounding text; confirm it is not a credential."
  }
};

export const gitleaksAdapter: ToolAdapter = {
  id: "gitleaks",
  category: "security",
  async detect() {
    return true;
  },
  buildScanCommand(ctx) {
    return {
      tool: "gitleaks",
      cmd: "gitleaks",
      // The static profile scans files only (--no-git), so the target's git configuration is
      // never consulted by gitleaks' internal `git log -p`.
      args: [
        "detect",
        ...(currentPolicy().profile === "static" ? ["--no-git"] : []),
        "--no-banner",
        "--redact",
        "--report-format",
        "json",
        "--report-path",
        "-"
      ],
      cwd: ctx.root,
      timeoutMs: 60_000,
      runtime: ctx.toolRuntime
    };
  },
  parseResult(result, ctx) {
    return parseGitleaks(result.stdout).map((item, index) => {
      const token = matchedToken(ctx.root, item);
      const shape = token ? secretShape(token) : null;
      const shaped = shape ? SHAPED[shape] : null;
      return {
      id: `gitleaks:${item.File}:${item.StartLine}:${item.RuleID ?? index}`,
      source: "gitleaks",
      category: "security",
      severity: shaped?.severity ?? "critical",
      confidence: shaped?.confidence ?? "high",
      ...(shaped ? { evidenceGrade: "heuristic" as EvidenceGrade } : {}),
      title: item.RuleID ?? "Secret-like token",
      message: [item.Description ?? "Potential secret detected.", shaped?.note].filter(Boolean).join(" "),
      file: normalizeFilePath(item.File, ctx.root),
      startLine: item.StartLine,
      endLine: item.EndLine,
      isNew: true,
      isAutofixable: false,
      safeToAutofix: false,
      agentInstruction: "Remove the secret from source, rotate the credential, and replace it with environment-based configuration.",
      tags: ["security", "secret"],
      evidence: {
        snippet: item.Match ?? item.Secret
      },
      scoreImpact: 0
    };
    });
  },
  installHint: "VibeDoctor provisions a pinned Gitleaks into ~/.cache/vibedoctor when needed. To use a project-local copy, put gitleaks on PATH."
};
