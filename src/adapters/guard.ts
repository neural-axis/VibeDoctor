import { filterPaths } from "../core/paths";
import { GUARD_RULES, guardLanguageOf, runGuard } from "../guard/engine";
import type { ToolAdapter } from "./shared";

/**
 * Guard: VibeDoctor's own security and credential-handling rules for Python
 * and JavaScript/TypeScript. Built in, offline and versioned with VibeDoctor,
 * so every machine gets the same results with nothing to install. Semgrep,
 * when present, adds depth on top; it is never required for these checks.
 */
export const guardAdapter: ToolAdapter = {
  id: "guard",
  category: "security",
  async detect(project) {
    return project.languages.length > 0;
  },
  async runStandalone(ctx) {
    const files = filterPaths(ctx.project.projectFiles, ctx.config.paths.include, ctx.config.paths.exclude).filter((file) =>
      Boolean(guardLanguageOf(file))
    );
    return { findings: await runGuard(ctx.root, files) };
  },
  installHint: `Built-in Guard rules (${GUARD_RULES.length}). No external install.`
};
