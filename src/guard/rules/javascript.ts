import { isPlainString, positional, stringContent } from "../source";
import { isSecretValueIdentifier, sensitiveIdentifiersIn } from "../sensitive";
import type { GuardRule } from "../types";
import { assignedName, builtSqlArgument, valueAfter } from "./common";

const CHILD_PROCESS = `["'](?:node:)?child_process["']`;
const SANITIZED = /sanitiz|purif|escape|xss|encodeHTML|textContent/i;

/** Env names that must stay server-side, even though the prefix ships them to the browser. */
const SERVER_ONLY_ENV = new RegExp(
  [
    "(?:^|_)(?:SECRET|SERVICE_ROLE|SERVICE_KEY|PRIVATE_KEY|PASSWORD|ADMIN_KEY)(?:_|$)",
    "(?:^|_)(?:OPENAI|ANTHROPIC|CLAUDE|GEMINI|GROQ|MISTRAL|COHERE|REPLICATE|ELEVENLABS|DEEPSEEK|PERPLEXITY|RESEND|SENDGRID|TWILIO)(?:_[A-Z0-9]+)*_(?:KEY|TOKEN)$",
    "(?:^|_)(?:DATABASE|DB)_URL$"
  ].join("|")
);

function isChildProcessBinding(raw: string, object: string | undefined, fn: string): boolean {
  if (object) {
    if (object === "child_process") return true;
    return (
      new RegExp(`\\b(?:const|let|var)\\s+${object}\\s*=\\s*require\\(\\s*${CHILD_PROCESS}\\s*\\)`).test(raw) ||
      new RegExp(`\\bimport\\s+(?:\\*\\s+as\\s+)?${object}\\s+from\\s+${CHILD_PROCESS}`).test(raw)
    );
  }
  return (
    new RegExp(`\\bimport\\s*\\{[^}]*\\b${fn}\\b[^}]*\\}\\s*from\\s*${CHILD_PROCESS}`).test(raw) ||
    new RegExp(`\\{[^}]*\\b${fn}\\b[^}]*\\}\\s*=\\s*require\\(\\s*${CHILD_PROCESS}\\s*\\)`).test(raw)
  );
}

export const JAVASCRIPT_RULES: GuardRule[] = [
  {
    id: "js.dynamic-eval",
    language: "js",
    title: "eval / new Function on a dynamic value",
    message: "A value is run as JavaScript; if any part of it comes from a user, they can run arbitrary code.",
    fix: "Parse data with JSON.parse, or map allowed operations explicitly instead of evaluating code.",
    severity: "high",
    confidence: "medium",
    category: "security",
    cwe: "CWE-95",
    pattern: /(?<![\w$.])eval\s*\(|\bnew\s+Function\s*\(/,
    check({ call, src }) {
      return Boolean(call && call.args.length > 0 && call.args.some((arg) => !isPlainString(src, arg.start, arg.end)));
    }
  },
  {
    id: "js.tls-verification-disabled",
    language: "js",
    title: "TLS certificate verification disabled",
    message: "Certificate checks are turned off, so this connection accepts any server, including an attacker in the middle.",
    fix: "Remove rejectUnauthorized: false / NODE_TLS_REJECT_UNAUTHORIZED=0. For a private CA, pass it with the `ca` option.",
    severity: "high",
    confidence: "high",
    category: "security",
    cwe: "CWE-295",
    pattern: /\brejectUnauthorized\s*:\s*false\b|\bstrictSSL\s*:\s*false\b|\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*["'`]/,
    check({ match, index, src }) {
      if (!match[0].startsWith("NODE_TLS")) return true;
      const span = src.strings.find((s) => s.start === index + match[0].length - 1);
      return Boolean(span && stringContent(src, span).trim() === "0");
    }
  },
  {
    id: "js.command-injection",
    language: "js",
    title: "Shell command built from values",
    message: "A shell runs a command line assembled at run time; a crafted value can run extra commands.",
    fix: "Use execFile/spawn with an argument array and no shell option, or validate the value against an allowlist.",
    severity: "high",
    confidence: "medium",
    category: "security",
    cwe: "CWE-78",
    pattern: /(?<![\w$.])(?:([A-Za-z_$][\w$]*)\s*\.\s*)?(exec|execSync|spawn|spawnSync)\s*\(/,
    fileRequires: /child_process/,
    check({ match, call, src }) {
      if (!call || !isChildProcessBinding(src.raw, match[1], match[2])) return false;
      const command = positional(call, 0);
      if (!command || isPlainString(src, command.start, command.end) || command.code.startsWith("[")) return false;
      if (match[2].startsWith("spawn")) return call.args.some((arg) => /\bshell\s*:\s*true\b/.test(arg.code));
      return true;
    }
  },
  {
    id: "js.sql-injection",
    language: "js",
    title: "SQL built from values",
    message: "The SQL text is assembled with a template literal or + from values instead of query parameters.",
    fix: "Use placeholders ($1 / ?) and pass values as parameters, or a tagged template such as sql`...` / prisma.$queryRaw`...`.",
    severity: "high",
    confidence: "high",
    category: "security",
    cwe: "CWE-89",
    pattern:
      /\.\s*(?:query|execute|raw|\$queryRawUnsafe|\$executeRawUnsafe|unsafe|whereRaw|orderByRaw|havingRaw|joinRaw|selectRaw)\s*\(/,
    check: (m) => builtSqlArgument(m)
  },
  {
    id: "js.xss-raw-html",
    language: "js",
    title: "Unsanitized HTML injected into the page",
    message: "A dynamic value is inserted as HTML; if it can contain user content, it can run script in the page.",
    fix: "Render text instead (textContent / JSX children), or pass the HTML through DOMPurify.sanitize first.",
    severity: "medium",
    confidence: "medium",
    category: "security",
    cwe: "CWE-79",
    pattern:
      /\bdangerouslySetInnerHTML\s*=\s*\{\s*\{\s*__html\s*:|\.\s*(?:innerHTML|outerHTML)\s*\+?=(?!=)|\bdocument\s*\.\s*write(?:ln)?\s*\(|\.\s*insertAdjacentHTML\s*\(/,
    check({ match, index, call, src }) {
      const range = call
        ? call.args[call.args.length - 1]
        : valueAfter(src, index + match[0].length);
      if (!range || range.end <= range.start) return false;
      const raw = src.raw.slice(range.start, range.end);
      if (isPlainString(src, range.start, range.end) || /^["'`]{2}$|^\d+$|^null$|^undefined$/.test(raw.trim())) return false;
      return !SANITIZED.test(raw);
    }
  },
  {
    id: "js.cors-credentials-any-origin",
    language: "js",
    title: "CORS allows credentials from any origin",
    message: "Any website can make logged-in requests to this API and read the responses.",
    fix: "List the exact origins allowed to send credentials: cors({ origin: [\"https://app.example.com\"], credentials: true }).",
    severity: "high",
    confidence: "high",
    category: "security",
    cwe: "CWE-942",
    pattern: /\bcors\s*\(/,
    check({ call }) {
      const options = call && positional(call, 0);
      if (!options || !/\bcredentials\s*:\s*true\b/.test(options.code)) return false;
      return /\borigin\s*:\s*true\b/.test(options.code) || /\borigin\s*:\s*["'`]\*["'`]/.test(options.raw);
    }
  },
  {
    id: "js.hardcoded-jwt-secret",
    language: "js",
    title: "Hard-coded JWT signing key",
    message: "The signing key is written in the source, so anyone with the code can mint valid tokens.",
    fix: "Load the key from the environment or a secret manager, and rotate the one in the code.",
    severity: "high",
    confidence: "high",
    category: "security",
    cwe: "CWE-798",
    pattern: /\bjwt\s*\.\s*(?:sign|verify)\s*\(/,
    check({ call, src }) {
      const key = call && positional(call, 1);
      return Boolean(key && isPlainString(src, key.start, key.end));
    }
  },
  {
    id: "js.jwt-none-algorithm",
    language: "js",
    title: "JWT verification accepts alg 'none'",
    message: "Allowing the 'none' algorithm accepts unsigned tokens, so anyone can forge one.",
    fix: "Pass only the algorithm you sign with: jwt.verify(token, key, { algorithms: [\"HS256\"] }).",
    severity: "high",
    confidence: "high",
    category: "security",
    cwe: "CWE-347",
    pattern: /\bjwt\s*\.\s*verify\s*\(/,
    check({ call }) {
      return Boolean(call?.args.some((arg) => /algorithms\s*:\s*\[[^\]]*["'`]none["'`]/i.test(arg.raw)));
    }
  },
  {
    id: "js.server-secret-in-client-env",
    language: "js",
    title: "Server secret exposed through a public env variable",
    message: "Variables with this prefix are bundled into browser code, so this secret is visible to every visitor.",
    fix: "Drop the public prefix, read the value only in server code (API route, server action, edge function), and rotate it.",
    severity: "high",
    confidence: "high",
    category: "security",
    cwe: "CWE-200",
    pattern:
      /\b(?:process\s*\.\s*env\s*\.\s*(?:NEXT_PUBLIC|REACT_APP|EXPO_PUBLIC|GATSBY|NUXT_PUBLIC)_|import\s*\.\s*meta\s*\.\s*env\s*\.\s*(?:VITE|PUBLIC)_)(\w+)/,
    check({ match }) {
      return SERVER_ONLY_ENV.test(match[1]) ? `Variable: ${match[0].replace(/\s+/g, "")}.` : false;
    }
  },
  {
    id: "js.insecure-random-secret",
    language: "js",
    title: "Secret generated with Math.random",
    message: "Math.random is predictable; tokens, OTPs and passwords made with it can be guessed.",
    fix: "Use crypto.randomBytes / crypto.randomInt (Node) or crypto.getRandomValues / crypto.randomUUID (browser).",
    severity: "medium",
    confidence: "medium",
    category: "security",
    cwe: "CWE-338",
    pattern: /\bMath\s*\.\s*random\s*\(/,
    check({ index, src }) {
      const name = assignedName(src, index);
      return Boolean(name && isSecretValueIdentifier(name));
    }
  },
  {
    id: "js.secret-logged",
    language: "js",
    title: "Credential written to logs",
    message: "A credential or high-risk identifier is passed to a log call; logs are widely readable and kept for a long time.",
    fix: "Log an identifier or a masked form instead (e.g. the last 4 characters), never the value itself.",
    severity: "medium",
    confidence: "medium",
    category: "privacy",
    cwe: "CWE-532",
    tags: ["pii-in-logs", "dpdp"],
    pattern: /\bconsole\s*\.\s*(?:log|info|debug|warn|error|trace)\s*\(|\b(?:logger|log|_logger)\s*\.\s*(?:debug|info|warn|error|trace|fatal)\s*\(/,
    check({ call }) {
      if (!call) return false;
      const names = sensitiveIdentifiersIn(call.args.map((arg) => arg.code).join(" , "));
      return names.length > 0 ? `Logged value: ${names.join(", ")}.` : false;
    }
  }
];
