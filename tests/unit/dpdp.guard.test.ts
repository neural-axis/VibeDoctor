import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ToolAdapterContext } from "../../src/adapters/shared";
import { defaultConfig } from "../../src/core/config";
import { collectGuardSignals } from "../../src/dpdp/collectors/guard";
import { hasSupportingCoverage } from "../../src/dpdp/scoring";
import { runGuard } from "../../src/guard/engine";
import type { DpdpCapabilityStatus } from "../../src/dpdp/types";

function context(root: string, sharedToolResults?: ToolAdapterContext["sharedToolResults"]): ToolAdapterContext {
  return {
    root,
    config: structuredClone(defaultConfig),
    scanMode: "full",
    project: {
      root,
      languages: ["typescript", "python"],
      packageManagers: [],
      hasGit: false,
      changedFiles: [],
      configFiles: [],
      lockfiles: [],
      testCommands: [],
      toolsAvailable: {},
      frameworkHints: [],
      entryFiles: [],
      projectFiles: []
    },
    sharedToolResults
  };
}

async function project(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "vd-dpdp-guard-"));
  for (const [file, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), content);
  }
  return root;
}

const FILES = {
  "api/kyc.py": 'import logging\nlogger = logging.getLogger()\ndef verify(user, aadhaar_number, password):\n    logger.info("kyc %s", aadhaar_number)\n    print(password)\n',
  "api/client.ts": 'import https from "node:https";\nexport const agent = new https.Agent({ rejectUnauthorized: false }); // posts customer email\n',
  "tools/build.ts": 'import https from "node:https";\nexport const agent = new https.Agent({ rejectUnauthorized: false });\n'
};

describe("Guard evidence for DPDP", () => {
  it("maps credential logging and disabled TLS to the DPDP controls they evidence", async () => {
    const root = await project(FILES);
    const { signals, capability } = await collectGuardSignals(context(root), Object.keys(FILES));

    const logs = signals.filter((signal) => signal.tags.includes("pii-in-logs"));
    expect(logs.map((signal) => [signal.file, signal.line, signal.category])).toEqual([
      ["api/kyc.py", 4, "aadhaar"],
      ["api/kyc.py", 5, "credentials_auth"]
    ]);
    expect(logs.every((signal) => signal.provenance === "guard" && signal.relatedControls?.includes("DPDP-SEC-001"))).toBe(true);

    // Disabled TLS only counts where the file touches personal data.
    const transport = signals.filter((signal) => signal.tags.includes("insecure-http"));
    expect(transport.map((signal) => signal.file)).toEqual(["api/client.ts"]);
    expect(transport[0].relatedControls).toEqual(["DPDP-SEC-005"]);

    expect(capability).toMatchObject({ id: "guard", status: "available" });
    expect(capability.message).toContain("3 mapped to DPDP evidence");
  });

  it("reuses the main scan's Guard results, limited to DPDP candidates", async () => {
    const root = await project(FILES);
    const findings = await runGuard(root, Object.keys(FILES));
    // The files are gone: reuse must not rescan or re-read them for log evidence.
    await fs.rm(path.join(root, "api/kyc.py"));
    const { signals, capability } = await collectGuardSignals(context(root, { guard: { findings } }), ["api/kyc.py"]);
    expect(signals.map((signal) => signal.line)).toEqual([4, 5]);
    expect(capability.message).toContain("reused from the main scan");
  });

  it("credits Guard's coverage only for the controls it actually checks", () => {
    const capabilities: DpdpCapabilityStatus[] = [
      { id: "presidio", status: "skipped", cause: "not_installed" },
      { id: "semgrep", status: "skipped", cause: "not_installed" },
      { id: "guard", status: "available" }
    ];
    expect(hasSupportingCoverage(capabilities, "DPDP-SEC-001")).toBe(true);
    expect(hasSupportingCoverage(capabilities, "DPDP-SEC-005")).toBe(true);
    expect(hasSupportingCoverage(capabilities, "DPDP-SEC-007")).toBe(false);
    expect(hasSupportingCoverage(capabilities)).toBe(false);
    expect(hasSupportingCoverage(capabilities.filter((capability) => capability.id !== "guard"), "DPDP-SEC-001")).toBe(false);
  });
});
