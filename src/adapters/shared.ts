import type { VibeDoctorConfig } from "../core/config";
import type { Finding, FindingCategory } from "../core/finding";
import type { ProjectContext } from "../core/projectDetector";
import { filterPaths } from "../core/paths";
import type { ScanContext } from "../core/scanContext";
import type { ToolRuntime } from "../core/toolRuntime";
import type { CommandSpec, ToolResult } from "../core/toolRunner";

export type ToolAdapterContext = {
  root: string;
  project: ProjectContext;
  config: VibeDoctorConfig;
  scanMode: "default" | "changed" | "quick" | "full";
  toolRuntime?: ToolRuntime;
  scanContext?: ScanContext;
  /** Results already produced by the scan engine, available to dependent adapters for reuse. */
  sharedToolResults?: Record<string, SharedToolExecution>;
};

export type SharedToolExecution = {
  findings: Finding[];
  status?: ToolResult;
};

export type ToolAdapter = {
  id: string;
  category: FindingCategory;
  detect(ctx: ProjectContext, config: VibeDoctorConfig): Promise<boolean>;
  buildScanCommand?(ctx: ToolAdapterContext): CommandSpec;
  parseResult?(result: ToolResult, ctx: ToolAdapterContext): Finding[];
  /** Interprets findings and coverage when both are encoded in the tool's output. */
  parseScanResult?(result: ToolResult, ctx: ToolAdapterContext): Required<SharedToolExecution>;
  buildFixCommand?(ctx: ToolAdapterContext): CommandSpec;
  runStandalone?(ctx: ToolAdapterContext): Promise<{ findings: Finding[]; status?: ToolResult }>;
  installHint: string;
};

export function readScanResult(adapter: ToolAdapter, result: ToolResult, ctx: ToolAdapterContext): Required<SharedToolExecution> {
  return adapter.parseScanResult?.(result, ctx) ?? { findings: adapter.parseResult?.(result, ctx) ?? [], status: result };
}

const MAX_TARGET_ARGS_LENGTH = 6_000;

function getTopLevelTargets(targets: string[]): string[] {
  const topLevels = new Set<string>();
  for (const target of targets) {
    const parts = target.split("/");
    if (parts.length > 0 && parts[0]) {
      topLevels.add(parts[0]);
    }
  }
  const result = Array.from(topLevels).sort();
  return result.length > 0 ? result : ["."];
}

export function adapterTargets(ctx: ToolAdapterContext, extensionPattern: RegExp): string[] {
  const targets = filterPaths(ctx.project.projectFiles, ctx.config.paths.include, ctx.config.paths.exclude).filter((file) =>
    extensionPattern.test(file)
  );
  if (targets.length === 0) {
    return ["."];
  }
  const totalLength = targets.reduce((sum, target) => sum + target.length + 1, 0);
  return totalLength > MAX_TARGET_ARGS_LENGTH ? getTopLevelTargets(targets) : targets;
}
