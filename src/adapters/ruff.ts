import type { Finding } from "../core/finding";
import { normalizeFilePath } from "../core/finding";
import { adapterTargets, type ToolAdapter, type ToolAdapterContext } from "./shared";
import { currentPolicy } from "../core/executionPolicy";

type RuffItem = {
  filename: string;
  code: string;
  message: string;
  location: { row: number };
  end_location?: { row: number };
  fix?: { applicability?: string } | null;
};

function parseRuffOutput(stdout: string): RuffItem[] {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return [];
  }

  return JSON.parse(trimmed) as RuffItem[];
}

function mapSeverity(code: string): Finding["severity"] {
  if (/^F|^E9|^B/.test(code)) {
    return "medium";
  }
  if (/^S/.test(code)) {
    return "high";
  }
  return "low";
}

function ruffTargets(ctx: ToolAdapterContext): string[] {
  const excludes = ctx.config.paths.exclude;
  return [
    ...adapterTargets(ctx, /\.py$/i),
    // Preview rules and defaults change between Ruff releases; a project's
    // `preview = true` must not change what VibeDoctor reports.
    "--no-preview",
    "--force-exclude",
    ...(excludes.length > 0 ? ["--extend-exclude", excludes.join(",")] : [])
  ];
}

export const ruffAdapter: ToolAdapter = {
  id: "ruff",
  category: "correctness",
  async detect(project) {
    return project.languages.includes("python");
  },
  buildScanCommand(ctx) {
    return {
      tool: "ruff",
      cmd: "ruff",
      // Explicit profiles leave the scanned repository unchanged: no .ruff_cache is written.
      args: [
        "check",
        ...ruffTargets(ctx),
        "--no-fix",
        "--no-fix-only",
        "--output-format",
        "json",
        ...(currentPolicy().profile === "default" ? [] : ["--no-cache"])
      ],
      cwd: ctx.root,
      timeoutMs: 60_000,
      runtime: ctx.toolRuntime
    };
  },
  parseResult(result, ctx) {
    if (!result.stdout.trim()) {
      return [];
    }

    return parseRuffOutput(result.stdout).map((item) => ({
      id: `ruff:${item.filename}:${item.location.row}:${item.code}`,
      source: "ruff",
      category: "correctness",
      severity: mapSeverity(item.code),
      confidence: "high",
      title: item.code,
      message: item.message,
      file: normalizeFilePath(item.filename, ctx.root),
      startLine: item.location.row,
      endLine: item.end_location?.row,
      isNew: true,
      isAutofixable: item.fix?.applicability === "safe" || item.fix?.applicability === "unsafe",
      safeToAutofix: item.fix?.applicability === "safe",
      fixCommand: item.fix?.applicability === "safe" ? "vibedoctor fix --safe" : undefined,
      agentInstruction: "Apply the Ruff fix if safe, then rerun the affected Python tests.",
      tags: ["python", "lint"],
      evidence: {
        toolRawId: item.code
      },
      scoreImpact: 0
    }));
  },
  buildFixCommand(ctx) {
    return {
      tool: "ruff",
      cmd: "ruff",
      args: ["check", ...ruffTargets(ctx), "--fix", "--no-unsafe-fixes"],
      cwd: ctx.root,
      timeoutMs: 60_000,
      runtime: ctx.toolRuntime
    };
  },
  installHint: "VibeDoctor provisions a pinned Ruff into ~/.cache/vibedoctor when needed. To use a project-local copy, install it in the environment."
};
