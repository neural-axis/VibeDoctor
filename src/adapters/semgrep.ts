import { normalizeFilePath, type Finding } from "../core/finding";
import { commandExistsOnWindowsPath, type ToolResult } from "../core/toolRunner";
import { semgrepInstallHint } from "../core/toolRegistry";
import type { ProjectContext } from "../core/projectDetector";
import { adapterTargets, type ToolAdapter } from "./shared";

/**
 * Named registry packs, not `--config auto`: auto refuses to run with
 * `--metrics=off` and picks different rules from one day to the next. Semgrep
 * is an optional extra on top of the built-in Guard rules, so when it cannot
 * fetch these (offline, proxy) the scan still has its core security checks.
 */
export function semgrepConfigs(project: Pick<ProjectContext, "languages">): string[] {
  const configs: string[] = [];
  if (project.languages.includes("python")) configs.push("p/python");
  // p/javascript already covers TypeScript (p/typescript is the same pack).
  if (project.languages.includes("javascript") || project.languages.includes("typescript")) configs.push("p/javascript");
  return configs;
}

type SemgrepOutput = {
  errors?: Array<{ path?: string; type?: string | [string, ...unknown[]]; message?: string }>;
  paths?: { scanned?: string[] };
  results: Array<{
    check_id: string;
    path: string;
    start: { line: number };
    end?: { line: number };
    extra?: {
      message?: string;
      severity?: "INFO" | "WARNING" | "ERROR";
      metadata?: {
        confidence?: "LOW" | "MEDIUM" | "HIGH";
        category?: string;
      };
      lines?: string;
    };
  }>;
};

function parseSemgrep(stdout: string): SemgrepOutput {
  const output = JSON.parse(stdout) as SemgrepOutput | null;
  if (!Array.isArray(output?.results) || (output.errors !== undefined && !Array.isArray(output.errors))) {
    throw new Error("Expected Semgrep results and scan diagnostics in JSON.");
  }
  return output;
}

function mapSeverity(level: string | undefined): Finding["severity"] {
  if (level === "ERROR") {
    return "high";
  }
  if (level === "WARNING") {
    return "medium";
  }
  return "low";
}

function mapConfidence(level: string | undefined): Finding["confidence"] {
  if (level === "HIGH") {
    return "high";
  }
  if (level === "MEDIUM") {
    return "medium";
  }
  return "low";
}

function semgrepStatus(result: ToolResult, output: SemgrepOutput): ToolResult {
  if (!output.errors?.length || result.status === "timeout") {
    return result;
  }

  const examples = output.errors.slice(0, 3).map((error) => {
    const type = Array.isArray(error.type) ? error.type[0] : error.type;
    const message = error.message?.replace(/\s+/g, " ").trim().slice(0, 200);
    return [error.path, type, message].filter(Boolean).join(": ");
  }).filter(Boolean);
  const detail = `Semgrep reported ${output.errors.length} scan error(s).${examples.length ? ` ${examples.join(" | ")}` : ""}`;
  const failed = result.status === "error" || output.paths?.scanned?.length === 0;
  return {
    ...result,
    status: failed ? "error" : "ok",
    coverage: { scope: failed ? "none" : "scoped", detail }
  };
}

export const semgrepAdapter: ToolAdapter = {
  id: "semgrep",
  category: "security",
  async detect(project) {
    return project.languages.length > 0;
  },
  buildScanCommand(ctx) {
    const targets = adapterTargets(ctx, /\.(?:js|jsx|ts|tsx|py)$/i);
    // The Semgrep Windows launcher expands wildcard arguments before handing
    // them to pysemgrep. Calling pysemgrep directly preserves exclude globs,
    // but fall back to the regular launcher when only "semgrep" is installed.
    const useDirectEntryPoint = process.platform === "win32" && commandExistsOnWindowsPath("pysemgrep", ctx.root);
    return {
      cmd: useDirectEntryPoint ? "pysemgrep" : "semgrep",
      args: [
        "scan",
        "--json",
        "--metrics=off",
        "--disable-version-check",
        "--no-git-ignore",
        ...semgrepConfigs(ctx.project).flatMap((config) => ["--config", config]),
        ...targets
      ],
      cwd: ctx.root,
      timeoutMs: 300_000
    };
  },
  parseScanResult(result, ctx) {
    if (!result.stdout.trim() && result.status !== "ok") {
      return { findings: [], status: result };
    }
    const output = parseSemgrep(result.stdout);
    const findings = output.results.map<Finding>((item) => ({
      id: `semgrep:${item.path}:${item.start.line}:${item.check_id}`,
      source: "semgrep",
      category: item.extra?.metadata?.category === "correctness" ? "correctness" : "security",
      severity: mapSeverity(item.extra?.severity),
      confidence: mapConfidence(item.extra?.metadata?.confidence),
      title: item.check_id,
      message: item.extra?.message ?? "Semgrep reported a potential issue.",
      file: normalizeFilePath(item.path, ctx.root),
      startLine: item.start.line,
      endLine: item.end?.line,
      isNew: true,
      isAutofixable: false,
      safeToAutofix: false,
      agentInstruction: "Review the data flow around this finding and make the smallest safe fix.",
      tags: ["security", "semgrep"],
      evidence: {
        snippet: item.extra?.lines
      },
      scoreImpact: 0
    }));
    return { findings, status: semgrepStatus(result, output) };
  },
  installHint: semgrepInstallHint
};
