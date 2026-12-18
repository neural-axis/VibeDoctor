import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GUARD_RULES, scanText } from "../../src/guard/engine";
import { isSensitiveIdentifier } from "../../src/guard/sensitive";
import { prepareSource } from "../../src/guard/source";

const FIXTURES = path.resolve(__dirname, "../../fixtures/guard");

async function fixtureFiles(dir = FIXTURES): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => (entry.isDirectory() ? fixtureFiles(path.join(dir, entry.name)) : [path.join(dir, entry.name)]))
  );
  return nested.flat();
}

function expectations(raw: string): string[] {
  return raw.split(/\r?\n/).flatMap((line, index) => {
    const ids = [...line.matchAll(/vd-expect:\s*([\w.-]+)/g)].map((match) => `${index + 1}:${match[1]}`);
    return ids;
  });
}

describe("guard rules", () => {
  it("report exactly the annotated lines in every fixture", async () => {
    const files = await fixtureFiles();
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const raw = await fs.readFile(file, "utf8");
      const relative = path.relative(FIXTURES, file).replaceAll("\\", "/");
      const reported = scanText(relative, raw).map((finding) => `${finding.startLine}:${finding.evidence?.toolRawId}`);
      expect({ file: relative, reported: reported.sort() }).toEqual({ file: relative, reported: expectations(raw).sort() });
    }
  });

  it("have a fixture case for every rule and unique ids", async () => {
    const files = await fixtureFiles();
    const expected = new Set<string>();
    for (const file of files) {
      for (const entry of expectations(await fs.readFile(file, "utf8"))) expected.add(entry.split(":")[1]);
    }
    const ids = GUARD_RULES.map((rule) => rule.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const rule of GUARD_RULES) {
      expect(rule.id.startsWith(rule.language === "python" ? "py." : "js.")).toBe(true);
      expect(expected.has(rule.id), `no fixture expects ${rule.id}`).toBe(true);
    }
  });

  it("never repeat a hard-coded secret in the finding snippet", () => {
    const [finding] = scanText("app.ts", 'const t = jwt.sign(payload, "hunter2-signing-key");\n');
    expect(finding.evidence?.toolRawId).toBe("js.hardcoded-jwt-secret");
    expect(finding.evidence?.snippet).not.toContain("hunter2");
    expect(finding.evidence?.snippet).toContain('"***"');
  });

  it("skip minified bundles", () => {
    const bundle = `eval(window.payload);${"var a=1;".repeat(2_000)}`;
    expect(scanText("dist/app.js", bundle)).toEqual([]);
    expect(scanText("vendor/lib.min.js", "eval(x)")).toEqual([]);
  });
});

describe("guard source masking", () => {
  it("blanks JS comments and string contents but keeps offsets and interpolations", () => {
    const raw = 'const a = "eval(x)"; // eval(y)\nconst b = `q ${eval(z)} r`; /* eval(w) */\nconst re = /eval\\(/;';
    const src = prepareSource("a.ts", "js", raw);
    expect(src.code.length).toBe(raw.length);
    expect(src.code.split("\n").length).toBe(3);
    expect(src.code).not.toMatch(/eval\(x\)|eval\(y\)|eval\(w\)/);
    expect(src.code).toContain("eval(z)");
    expect(src.code).not.toContain("eval\\(");
    expect(src.strings.find((span) => span.interpolated)).toBeTruthy();
  });

  it("handles Python prefixes, triple quotes and f-string expressions", () => {
    const raw = 'x = rb"eval(a)"\ny = """\neval(b)\n"""\nz = f"{eval(c)} and {{eval(d)}}"  # eval(e)\n';
    const src = prepareSource("a.py", "python", raw);
    expect(src.code.length).toBe(raw.length);
    expect(src.code).not.toMatch(/eval\(a\)|eval\(b\)|eval\(d\)|eval\(e\)/);
    expect(src.code).toContain("eval(c)");
  });

  it("does not let an unterminated quote swallow later lines", () => {
    const src = prepareSource("a.tsx", "js", "<p>Don't stop</p>\neval(x);\n");
    expect(src.code).toContain("eval(x)");
  });
});

describe("sensitive identifiers", () => {
  it.each(["password", "userPassword", "access_token", "refreshToken", "API_KEY", "aadhaarNumber", "pan", "otp", "cardNumber", "token"])(
    "flags %s",
    (name) => expect(isSensitiveIdentifier(name)).toBe(true)
  );
  it.each(["max_tokens", "tokenizer", "completionTokens", "passwordPolicy", "tokenCount", "panel", "keyboard", "secretName", "hashedPassword"])(
    "ignores %s",
    (name) => expect(isSensitiveIdentifier(name)).toBe(false)
  );
});
