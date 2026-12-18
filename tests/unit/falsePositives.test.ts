import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gitleaksAdapter, secretShape } from "../../src/adapters/gitleaks";
import { isPlausibleCardNumber, passesLuhn } from "../../src/adapters/privacyDetector";
import { collectLifecycleSignals } from "../../src/dpdp/collectors/lifecycle";
import { collectSafeguardSignals } from "../../src/dpdp/collectors/safeguards";
import { proseLines } from "../../src/dpdp/collectors/shared";
import type { ToolAdapterContext } from "../../src/adapters/shared";
import type { ToolResult } from "../../src/core/toolRunner";
import type { TechnicalSignalBag } from "../../src/dpdp/types";

// Cases taken from a real scan in which each of these was reported as critical or high.

// Stripe's public documentation example, assembled at runtime so secret scanners on push don't flag the test.
const stripeShaped = ["sk", "live", "4eC39HqLyjWDarjtT1zdp7dc"].join("_");

describe("secret matches are graded by the shape of the matched value", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "vibedoctor-fp-"));
  const digest = "b9c" + "4".repeat(61);
  writeFileSync(
    path.join(root, "report.json"),
    [
      "{",
      `  "apps/api/src/main.py": "${digest}",`,
      `  "image": "ghcr.io/acme/api:sha-${"a".repeat(40)}",`,
      `  "id": "linkedin:certifications",`,
      `  "token": "${stripeShaped}"`,
      "}"
    ].join("\n")
  );
  const ctx = { root, project: { root } } as unknown as ToolAdapterContext;
  const result = (items: object[]) =>
    ({ tool: "gitleaks", exitCode: 1, stdout: JSON.stringify(items), stderr: "", durationMs: 1 }) as unknown as ToolResult;
  const at = (line: number, text: string, rule = "generic-api-key") => {
    const source = [
      "{",
      `  "apps/api/src/main.py": "${digest}",`,
      `  "image": "ghcr.io/acme/api:sha-${"a".repeat(40)}",`,
      `  "id": "linkedin:certifications",`,
      `  "token": "${stripeShaped}"`
    ][line - 1];
    const start = source.indexOf(text) + 1;
    return { RuleID: rule, File: "report.json", StartLine: line, StartColumn: start, EndColumn: start + text.length - 1, Match: "REDACTED" };
  };

  it("classifies digests, commit-tagged images and plain words", () => {
    expect(secretShape(digest)).toBe("digest");
    expect(secretShape(`sha-${"a".repeat(40)}`)).toBe("digest");
    expect(secretShape("certifications")).toBe("word");
    expect(secretShape("c5f0".repeat(8))).toBe("hex32");
    expect(secretShape(stripeShaped)).toBeNull();
  });

  it("downgrades shaped values, keeps them visible and leaves real-looking tokens critical", () => {
    const findings = gitleaksAdapter.parseResult!(
      result([
        at(2, `main.py": "${digest}"`),
        at(3, `api:sha-${"a".repeat(40)}`),
        at(4, "linkedin:certifications", "linkedin-client-id"),
        at(5, `token": "${stripeShaped}"`)
      ]),
      ctx
    );
    expect(findings.map((f) => [f.severity, f.confidence])).toEqual([
      ["low", "low"],
      ["low", "low"],
      ["low", "low"],
      ["critical", "high"]
    ]);
    expect(findings[0].evidenceGrade).toBe("heuristic");
    expect(findings[0].message).toMatch(/content digest/);
    expect(JSON.stringify(findings)).not.toContain(digest);
  });
});

describe("payment cards need an issuer prefix and real digits", () => {
  it("rejects the nil UUID and repeated digits that pass Luhn", () => {
    const line = "after_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'";
    expect(passesLuhn("0000000000000000")).toBe(true);
    expect(isPlausibleCardNumber("0000000000000000", line, line.indexOf("0000"))).toBe(false);
    expect(isPlausibleCardNumber("5555555555555555", "x", 0)).toBe(false);
    expect(isPlausibleCardNumber("4111111111111111", "card = 4111 1111 1111 1111", 7)).toBe(true);
  });
});

const signals = (collect: (bag: TechnicalSignalBag[], lines: string[]) => void, text: string) => {
  const bag: TechnicalSignalBag[] = [];
  collect(bag, text.split("\n"));
  return bag.flatMap((signal) => signal.tags ?? []);
};
const lifecycle = (text: string) => signals((bag, lines) => collectLifecycleSignals(bag, "a.py", lines), text);
const safeguards = (text: string) =>
  signals((bag, lines) => collectSafeguardSignals(bag, "a.py", lines.join("\n"), lines), text);

describe("children's data signals are age comparisons about people", () => {
  it("ignores elapsed time and cache max-age", () => {
    expect(lifecycle("    age = now - last_seen_at")).not.toContain("childrens-data");
    expect(lifecycle("    if age <= timedelta(days=7):")).not.toContain("childrens-data");
    expect(lifecycle('res.setHeader("Cache-Control", "max-age=600")')).not.toContain("childrens-data");
    expect(lifecycle("    if age < 18: require_guardian()")).toContain("childrens-data");
    expect(lifecycle("is_child = profile.dob > cutoff")).toContain("childrens-data");
  });
});

describe("cleartext HTTP signals come from code that sends data", () => {
  const docstring = [
    '"""Normalise LinkedIn profile URLs.',
    "",
    "The same person pasted as `http://www.linkedin.com/in/x/` and",
    "`linkedin.com/in/x` must collapse to one stored profile with the user email.",
    '"""'
  ].join("\n");
  it("skips docstrings, comments, loopback and schema URLs", () => {
    expect(proseLines(docstring.split("\n"))).toEqual([true, true, true, true, true]);
    expect(safeguards(docstring)).not.toContain("insecure-http");
    expect(safeguards("# post the user email to http://crm.acme.io/users")).not.toContain("insecure-http");
    expect(safeguards('requests.post("http://localhost:8000/users", json={"email": email})')).not.toContain(
      "insecure-http"
    );
    expect(safeguards('requests.post("http://crm.acme.io/users", json={"email": email})')).toContain("insecure-http");
  });
});
