import { isPlainString, keywordArg, positional, stringContent, stringsWithin } from "../source";
import { isPasswordIdentifier, isSecretValueIdentifier, sensitiveIdentifiersIn } from "../sensitive";
import type { GuardRule } from "../types";
import { assignedName, builtSqlArgument } from "./common";

const SAFE_YAML_LOADER = /\b(?:C?SafeLoader|BaseLoader)\b/;

export const PYTHON_RULES: GuardRule[] = [
  {
    id: "py.yaml-unsafe-load",
    language: "python",
    title: "Unsafe YAML load",
    message: "yaml.load without a safe loader can construct arbitrary Python objects from the input.",
    fix: "Use yaml.safe_load(...) or pass Loader=yaml.SafeLoader.",
    severity: "high",
    confidence: "high",
    category: "security",
    cwe: "CWE-502",
    pattern: /\byaml\s*\.\s*(load|load_all|unsafe_load|unsafe_load_all)\s*\(/,
    // PyYAML only: ruamel's `yaml = YAML()` object has a safe `load`.
    fileRequires: /^[ \t]*(?:import[ \t]+yaml\b(?!\.)|from[ \t]+yaml[ \t]+import\b)/m,
    check({ match, call, src }) {
      if (/\byaml\s*=\s*(?:[\w.]+\.)?YAML\s*\(/.test(src.code)) return false;
      if (match[1].startsWith("unsafe")) return true;
      if (!call) return false;
      const loader = keywordArg(call, "Loader") ?? positional(call, 1);
      if (!loader) return true;
      const value = loader.code.replace(/^Loader\s*=\s*/, "");
      if (SAFE_YAML_LOADER.test(value)) return false;
      // `from yaml import CSafeLoader as Loader` then `Loader=Loader`.
      const name = value.replace(/^.*\./, "");
      return !(/^\w+$/.test(name) && new RegExp(`\\bC?SafeLoader\\s+as\\s+${name}\\b`).test(src.code));
    }
  },
  {
    id: "py.tls-verification-disabled",
    language: "python",
    title: "TLS certificate verification disabled",
    message: "Certificate checks are turned off, so this connection accepts any server, including an attacker in the middle.",
    fix: "Remove verify=False / CERT_NONE. If a private CA is involved, pass its bundle path to verify= instead.",
    severity: "high",
    confidence: "high",
    category: "security",
    cwe: "CWE-295",
    pattern: /\bverify\s*=\s*False\b|\bssl\s*\.\s*_create_unverified_context\b|\bcheck_hostname\s*=\s*False\b|\bCERT_NONE\b/
  },
  {
    id: "py.command-injection",
    language: "python",
    title: "Shell command built from values",
    message: "A shell runs a command line assembled at run time; a crafted value can run extra commands.",
    fix: "Pass a list of arguments without shell=True (subprocess.run([\"cmd\", arg])), or quote values with shlex.quote.",
    severity: "high",
    confidence: "medium",
    category: "security",
    cwe: "CWE-78",
    pattern:
      /\b(?:subprocess\s*\.\s*(run|call|Popen|check_output|check_call|getoutput|getstatusoutput)|os\s*\.\s*(system|popen))\s*\(/,
    check({ match, call, src }) {
      if (!call) return false;
      const command = positional(call, 0) ?? keywordArg(call, "args");
      if (!command || isPlainString(src, command.start, command.end) || command.code.startsWith("[")) return false;
      const alwaysShell = Boolean(match[2]) || match[1] === "getoutput" || match[1] === "getstatusoutput";
      const shell = keywordArg(call, "shell");
      return alwaysShell || Boolean(shell && /^True$/.test(shell.code.replace(/^shell\s*=\s*/, "")));
    }
  },
  {
    id: "py.dynamic-eval",
    language: "python",
    title: "eval/exec on a dynamic value",
    message: "eval or exec runs a value as Python code; if any part of it comes from a user, they can run anything.",
    fix: "Use ast.literal_eval for data, json.loads for JSON, or an explicit mapping of allowed operations.",
    severity: "high",
    confidence: "medium",
    category: "security",
    cwe: "CWE-95",
    pattern: /(?<![\w.])(?<!\bdef\s+)(?:eval|exec)\s*\(/,
    check({ call, src }) {
      const first = call && positional(call, 0);
      return Boolean(first && !isPlainString(src, first.start, first.end));
    }
  },
  {
    id: "py.unsafe-deserialization",
    language: "python",
    title: "Unsafe deserialization",
    message: "pickle-style loading runs code embedded in the data. Never load it from a user, a request, or shared storage.",
    fix: "Use JSON (or another data-only format) for anything that crosses a trust boundary.",
    severity: "medium",
    confidence: "medium",
    category: "security",
    cwe: "CWE-502",
    pattern: /\b(?:pickle|cPickle|_pickle|dill|cloudpickle)\s*\.\s*loads?\s*\(|\bjsonpickle\s*\.\s*decode\s*\(/
  },
  {
    id: "py.sql-injection",
    language: "python",
    title: "SQL built from values",
    message: "The SQL text is assembled with f-strings, % or + from values instead of query parameters.",
    fix: "Use placeholders and pass values separately: cursor.execute(\"... WHERE id = %s\", (user_id,)).",
    severity: "high",
    confidence: "high",
    category: "security",
    cwe: "CWE-89",
    pattern: /\.\s*(?:execute|executemany|executescript|raw)\s*\(|\b(?:sqlalchemy\s*\.\s*|sa\s*\.\s*)?text\s*\(/,
    fileRequires: /\b(?:execute|executemany|executescript|raw|text)\s*\(/,
    check(m) {
      if (/\btext\s*\($/.test(m.match[0]) && !/\bfrom\s+sqlalchemy\b|\bimport\s+sqlalchemy\b/.test(m.src.code)) return false;
      return builtSqlArgument(m);
    }
  },
  {
    id: "py.flask-debug-enabled",
    language: "python",
    title: "Flask debug mode enabled",
    message: "debug=True exposes the Werkzeug debugger, which lets anyone who can reach the app run Python code.",
    fix: "Read debug from configuration (off by default) and never enable it where the app is reachable.",
    severity: "medium",
    confidence: "high",
    category: "security",
    cwe: "CWE-489",
    pattern: /\.\s*run\s*\(/,
    fileRequires: /\bflask\b/i,
    check({ call }) {
      return Boolean(call && /^True$/.test(keywordArg(call, "debug")?.code.replace(/^debug\s*=\s*/, "") ?? ""));
    }
  },
  {
    id: "py.weak-password-hash",
    language: "python",
    title: "Password hashed with a fast hash",
    message: "md5/sha-family hashes are built for speed, so stolen password hashes can be brute-forced quickly.",
    fix: "Use a password hasher: argon2-cffi, bcrypt, or passlib / Django's make_password.",
    severity: "medium",
    confidence: "medium",
    category: "security",
    cwe: "CWE-916",
    pattern: /\bhashlib\s*\.\s*(?:md5|sha1|sha224|sha256|sha384|sha512|new)\s*\(/,
    check({ call }) {
      return Boolean(call?.args.some((arg) => (arg.code.match(/[A-Za-z_]\w*/g) ?? []).some(isPasswordIdentifier)));
    }
  },
  {
    id: "py.jwt-verification-disabled",
    language: "python",
    title: "JWT signature not verified",
    message: "The token is decoded without checking its signature (or allows alg 'none'), so anyone can forge one.",
    fix: "Verify the signature: jwt.decode(token, key, algorithms=[\"HS256\"]) and never set verify_signature to False.",
    severity: "high",
    confidence: "high",
    category: "security",
    cwe: "CWE-347",
    pattern: /\bjwt\s*\.\s*decode\s*\(/,
    check({ call }) {
      if (!call) return false;
      const raw = call.args.map((arg) => arg.raw).join(",");
      return /["']verify_signature["']\s*:\s*False/.test(raw) || /algorithms\s*=\s*\[[^\]]*["']none["']/i.test(raw);
    }
  },
  {
    id: "py.hardcoded-jwt-secret",
    language: "python",
    title: "Hard-coded JWT signing key",
    message: "The signing key is written in the source, so anyone with the code can mint valid tokens.",
    fix: "Load the key from the environment or a secret manager, and rotate the one in the code.",
    severity: "high",
    confidence: "high",
    category: "security",
    cwe: "CWE-798",
    pattern: /\bjwt\s*\.\s*(?:encode|decode)\s*\(/,
    check({ call, src }) {
      const key = call && (keywordArg(call, "key") ?? positional(call, 1));
      if (!key) return false;
      const value = key.keyword ? key.raw.replace(/^key\s*=\s*/, "") : key.raw;
      const offset = key.start + (key.raw.length - value.length);
      return isPlainString(src, offset, key.end);
    }
  },
  {
    id: "py.hardcoded-secret-key",
    language: "python",
    title: "Hard-coded framework secret key",
    message: "SECRET_KEY signs sessions and tokens; written in the source it lets anyone forge them.",
    fix: "Read it from the environment (os.environ[\"SECRET_KEY\"]) and rotate the committed value.",
    severity: "high",
    confidence: "medium",
    category: "security",
    cwe: "CWE-798",
    pattern: /(?:\b(?:SECRET_KEY|secret_key|JWT_SECRET(?:_KEY)?)|\[\s*["']\s*["']\s*\])\s*=(?!=)\s*["']/,
    check({ match, index, src }) {
      if (match[0].startsWith("[")) {
        const keySpan = stringsWithin(src, index, index + match[0].length)[0];
        if (!keySpan || !/^(?:SECRET_KEY|JWT_SECRET(?:_KEY)?)$/.test(stringContent(src, keySpan))) return false;
      }
      const valueSpan = src.strings.find((span) => span.start === index + match[0].length - 1);
      return Boolean(valueSpan && !valueSpan.interpolated && valueSpan.contentEnd > valueSpan.contentStart);
    }
  },
  {
    id: "py.insecure-random-secret",
    language: "python",
    title: "Secret generated with predictable randomness",
    message: "The random module is predictable; tokens, OTPs and passwords made with it can be guessed.",
    fix: "Use the secrets module: secrets.token_urlsafe(), secrets.randbelow(), secrets.choice().",
    severity: "medium",
    confidence: "medium",
    category: "security",
    cwe: "CWE-338",
    pattern: /\brandom\s*\.\s*(?:random|randint|randrange|choice|choices|sample|getrandbits)\s*\(/,
    check({ index, src }) {
      const name = assignedName(src, index);
      return Boolean(name && isSecretValueIdentifier(name));
    }
  },
  {
    id: "py.secret-logged",
    language: "python",
    title: "Credential written to logs",
    message: "A credential or high-risk identifier is passed to a log or print call; logs are widely readable and kept for a long time.",
    fix: "Log an identifier or a masked form instead (e.g. the last 4 characters), never the value itself.",
    severity: "medium",
    confidence: "medium",
    category: "privacy",
    cwe: "CWE-532",
    tags: ["pii-in-logs", "dpdp"],
    pattern:
      /(?:\b(?:logging|logger|log|_logger|LOGGER|_log)\s*\.\s*(?:debug|info|warning|warn|error|exception|critical|log)|(?<![\w.])print)\s*\(/,
    check({ call }) {
      if (!call) return false;
      const names = sensitiveIdentifiersIn(call.args.map((arg) => arg.code).join(" , "));
      return names.length > 0 ? `Logged value: ${names.join(", ")}.` : false;
    }
  }
];
