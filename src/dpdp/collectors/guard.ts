import type { ToolAdapterContext } from "../../adapters/shared";
import type { Finding } from "../../core/finding";
import { runGuard } from "../../guard/engine";
import { redactLikelyPii } from "../evidence";
import type { DataCategory, DpdpCapabilityStatus, TechnicalSignalBag } from "../types";
import { PII_KEYWORD, pushSignal, readFileSafe } from "./shared";

/**
 * DPDP controls Guard has real evidence for. Guard's silence only counts as
 * coverage for these: it reads code structure, not personal-data values, so
 * it is no substitute for Presidio on the rest of the catalogue.
 */
export const GUARD_DPDP_CONTROLS: ReadonlySet<string> = new Set(["DPDP-SEC-001", "DPDP-SEC-005"]);

const LOGGING_RULES = new Set(["py.secret-logged", "js.secret-logged"]);
const TRANSPORT_RULES = new Set(["py.tls-verification-disabled", "js.tls-verification-disabled"]);

function normalize(file: string): string {
  return file.replaceAll("\\", "/");
}

/** Which kind of personal data a credential-logging finding exposes, from the identifiers Guard named. */
function loggedCategory(finding: Finding): DataCategory {
  const names = (finding.evidence?.reasons ?? []).join(" ");
  if (/aadha+r/i.test(names)) return "aadhaar";
  if (/(?:^|[^a-z])pan(?:[^a-z]|$)|pan_?(?:number|no|card)|pan(?:Number|No|Card)/i.test(names)) return "pan";
  if (/card|cvv/i.test(names)) return "financial_payment";
  return "credentials_auth";
}

/**
 * Maps Guard findings onto DPDP evidence. Reuses the main scan's Guard run
 * when there is one; otherwise runs Guard over the DPDP candidates, which is
 * offline and takes well under a second, so DPDP never depends on an
 * installed scanner for these signals.
 */
export async function collectGuardSignals(
  ctx: ToolAdapterContext,
  candidates: string[]
): Promise<{ signals: TechnicalSignalBag[]; capability: DpdpCapabilityStatus }> {
  const signals: TechnicalSignalBag[] = [];
  const candidateSet = new Set(candidates.map(normalize));
  const shared = ctx.sharedToolResults?.guard;
  const findings = shared
    ? shared.findings.filter((finding) => finding.file && candidateSet.has(normalize(finding.file)))
    : await runGuard(ctx.root, candidates);

  const personalDataFiles = new Map<string, boolean>();
  const touchesPersonalData = async (file: string): Promise<boolean> => {
    if (!personalDataFiles.has(file)) {
      const content = await readFileSafe(ctx.root, file, ctx.config.checks.privacy.maxFileBytes);
      personalDataFiles.set(file, Boolean(content && PII_KEYWORD.test(content)));
    }
    return personalDataFiles.get(file) ?? false;
  };

  let mapped = 0;
  for (const finding of findings) {
    const rule = finding.evidence?.toolRawId ?? "";
    if (!finding.file) continue;
    const snippet = finding.evidence?.snippet ? redactLikelyPii(finding.evidence.snippet) : undefined;

    if (LOGGING_RULES.has(rule)) {
      mapped += 1;
      pushSignal(signals, {
        kind: "safeguard_gap",
        file: finding.file,
        line: finding.startLine,
        category: loggedCategory(finding),
        summary: `Credential or regulated identifier written to logs (Guard: ${finding.evidence?.reasons?.[0] ?? rule})`,
        snippet,
        confidence: finding.confidence,
        tags: ["pii-in-logs", "credentials-in-logs", "guard"],
        detectionMethod: `guard:${rule}`,
        provenance: "guard",
        certainty: "inferred",
        relatedControls: ["DPDP-SEC-001"]
      });
    } else if (TRANSPORT_RULES.has(rule) && (await touchesPersonalData(finding.file))) {
      mapped += 1;
      pushSignal(signals, {
        kind: "safeguard_gap",
        file: finding.file,
        line: finding.startLine,
        summary: "TLS certificate verification disabled in a file handling personal data (Guard)",
        snippet,
        confidence: finding.confidence,
        tags: ["insecure-http", "tls-verification-disabled", "guard"],
        detectionMethod: `guard:${rule}`,
        provenance: "guard",
        certainty: "confirmed",
        relatedControls: ["DPDP-SEC-005"]
      });
    }
  }

  return {
    signals,
    capability: {
      id: "guard",
      status: "available",
      message: `Built-in Guard rules ran${shared ? " (reused from the main scan)" : ""}: ${findings.length} finding(s) in scope, ${mapped} mapped to DPDP evidence.`
    }
  };
}
