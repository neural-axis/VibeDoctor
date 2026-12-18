// Guard rule fixture. Lines ending in "vd-expect: <rule-id>" must be reported;
// every other line must stay quiet. Values below are fake.
import { exec, execFile, spawn } from "node:child_process";
import cors from "cors";
import https from "node:https";
import jwt from "jsonwebtoken";

declare const db: { query(sql: string, params?: unknown[]): Promise<unknown>; exec(sql: string): void };
declare const prisma: { $queryRawUnsafe(sql: string): Promise<unknown>; $queryRaw(strings: TemplateStringsArray, ...v: unknown[]): Promise<unknown> };
declare const app: { use(handler: unknown): void };
declare const logger: { info(...args: unknown[]): void };

export async function handler(userId: string, filename: string, expr: string, token: string) {
  eval(expr); // vd-expect: js.dynamic-eval
  eval("2 + 2");
  const fn = new Function("a", expr); // vd-expect: js.dynamic-eval
  const pattern = /eval\(x\)/g;
  pattern.exec(expr);

  exec(`convert ${filename} out.png`); // vd-expect: js.command-injection
  exec("git status");
  execFile("convert", [filename, "out.png"]);
  spawn("sh", ["-c", "echo hi"]);
  spawn(`tar -xf ${filename}`, { shell: true }); // vd-expect: js.command-injection
  const listing = userId ? exec(`ls ${filename}`) : null; // vd-expect: js.command-injection
  db.exec(`DELETE FROM t WHERE id = ${userId}`); // not child_process: covered by SQL rules only when it is a query call

  await db.query(`SELECT * FROM users WHERE id = ${userId}`); // vd-expect: js.sql-injection
  await db.query("SELECT * FROM users WHERE name = '" + filename + "'"); // vd-expect: js.sql-injection
  await db.query("SELECT * FROM users WHERE id = $1", [userId]);
  await prisma.$queryRawUnsafe(`UPDATE users SET name = '${filename}' WHERE id = 1`); // vd-expect: js.sql-injection
  await prisma.$queryRaw`SELECT * FROM users WHERE id = ${userId}`;
  const sql = `DELETE FROM sessions WHERE user_id = ${userId}`;
  await db.query(sql); // vd-expect: js.sql-injection
  const label = `Fetching ${userId}`;
  await db.query(label);

  const agent = new https.Agent({ rejectUnauthorized: false }); // vd-expect: js.tls-verification-disabled
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"; // vd-expect: js.tls-verification-disabled
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "1";

  app.use(cors({ origin: true, credentials: true })); // vd-expect: js.cors-credentials-any-origin
  app.use(cors({ origin: "*" }));
  app.use(cors({ origin: ["https://app.example.com"], credentials: true }));

  const signed = jwt.sign({ sub: userId }, "my-hardcoded-secret"); // vd-expect: js.hardcoded-jwt-secret
  const verified = jwt.verify(token, process.env.JWT_SECRET as string, { algorithms: ["HS256", "none"] }); // vd-expect: js.jwt-none-algorithm
  jwt.verify(token, process.env.JWT_SECRET as string, { algorithms: ["HS256"] });

  const resetToken = Math.random().toString(36).slice(2); // vd-expect: js.insecure-random-secret
  const jitter = Math.random() * 100;

  console.log("issued", token); // vd-expect: js.secret-logged
  logger.info(`refresh ${token} for ${userId}`); // vd-expect: js.secret-logged
  logger.info(`signed ${signed.length} bytes`);
  console.log("token length", token.length);
  console.log({ max_tokens: 1024, completionTokens: 12, tokenizer: "cl100k" });
  console.error("Invalid password for", userId);

  const stripe = process.env.NEXT_PUBLIC_STRIPE_SECRET_KEY; // vd-expect: js.server-secret-in-client-env
  const openai = process.env.NEXT_PUBLIC_OPENAI_API_KEY; // vd-expect: js.server-secret-in-client-env
  const publishable = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
  const feedback = process.env.NEXT_PUBLIC_FEEDBACK_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  return { fn, agent, verified, resetToken, jitter, stripe, openai, publishable, feedback, anon };
}
