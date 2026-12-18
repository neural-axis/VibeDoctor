/**
 * Classifies identifiers that hold credentials or high-risk personal
 * identifiers. Works on identifier parts, so `accessToken`, `ACCESS_TOKEN`
 * and `access_token` agree, while `max_tokens` or `tokenizer` (everywhere in
 * LLM apps) do not match.
 */

export function identifierParts(name: string): string[] {
  return (name.match(/[A-Z]?[a-z0-9]+|[A-Z]+(?![a-z])/g) ?? []).map((part) => part.toLowerCase());
}

const ALWAYS = new Set(["password", "passwd", "passphrase", "secret", "aadhaar", "aadhar", "cvv", "otp", "ssn", "jwt"]);
const TOKEN_QUALIFIERS = new Set(["access", "refresh", "auth", "id", "bearer", "session", "reset", "verification", "api"]);
/** Parts that mean the value is metadata about a secret rather than the secret. */
const NEUTRAL = new Set([
  "count",
  "len",
  "length",
  "limit",
  "max",
  "min",
  "usage",
  "used",
  "total",
  "num",
  "is",
  "has",
  "valid",
  "validate",
  "hash",
  "hashed",
  "digest",
  "masked",
  "mask",
  "redacted",
  "redact",
  "policy",
  "strength",
  "field",
  "label",
  "placeholder",
  "input",
  "type",
  "error",
  "errors",
  "required",
  "regex",
  "pattern",
  "expiry",
  "expires",
  "exp",
  "ttl",
  "name",
  "names",
  "url",
  "path",
  "header",
  "prompt",
  "show",
  "visible",
  "confirm",
  "changed",
  "env",
  "provider",
  "manager",
  "store"
]);

export function isSensitiveIdentifier(name: string): boolean {
  const parts = identifierParts(name);
  if (parts.length === 0 || parts.some((part) => NEUTRAL.has(part))) return false;
  if (parts.some((part) => ALWAYS.has(part))) return true;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const prev = parts[i - 1];
    const next = parts[i + 1];
    if (part === "token" && (parts.length === 1 || (prev !== undefined && TOKEN_QUALIFIERS.has(prev)))) return true;
    if (part === "apikey" || part === "privatekey" || part === "secretkey") return true;
    if (part === "key" && prev !== undefined && ["api", "private", "secret", "signing", "encryption"].includes(prev)) return true;
    if (part === "pan" && (parts.length === 1 || next === "number" || next === "no" || next === "card")) return true;
    if (part === "card" && (next === "number" || next === "no")) return true;
  }
  return false;
}

export function isPasswordIdentifier(name: string): boolean {
  const parts = identifierParts(name);
  return parts.some((part) => part === "password" || part === "passwd" || part === "passphrase" || part === "pwd");
}

/** Variables that should come from a CSPRNG. */
export function isSecretValueIdentifier(name: string): boolean {
  const parts = identifierParts(name);
  if (parts.some((part) => NEUTRAL.has(part))) return false;
  return parts.some((part) =>
    ["token", "secret", "password", "passwd", "otp", "nonce", "salt", "session", "sessionid", "apikey", "csrf", "reset", "verification", "invite"].includes(part)
  );
}

/** Sensitive identifiers in a masked-code fragment, excluding object keys and keyword names. */
export function sensitiveIdentifiersIn(code: string): string[] {
  const found = new Set<string>();
  const re = /[A-Za-z_$][\w$]*/g;
  for (let match = re.exec(code); match; match = re.exec(code)) {
    const after = code.slice(match.index + match[0].length).trimStart();
    const before = code.slice(0, match.index);
    // `{ password: ... }` keys and `password=...` keywords name a slot, not the value.
    if (/^:(?!:)/.test(after) || /^=(?!=)/.test(after)) continue;
    // Only a property of the value is used: len(password), password.length, mask(token).
    if (/^\.\s*(?:length|size)\b/.test(after)) continue;
    if (/\b(?:len|bool|type|hash|isinstance|typeof|mask\w*|redact\w*|hash\w*|Boolean)\s*\(\s*$|\btypeof\s+$/i.test(before)) continue;
    if (isSensitiveIdentifier(match[0])) found.add(match[0]);
  }
  return [...found];
}
