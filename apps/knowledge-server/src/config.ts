import type { Context, Next } from "hono";
import type { Env } from "./types";

export function logJson(
  level: "info" | "warn" | "error",
  event: string,
  data: Record<string, unknown> = {}
): void {
  const payload = {
    ts: new Date().toISOString(),
    level,
    event,
    ...data,
  };
  if (level === "error") {
    console.error(JSON.stringify(payload));
  } else if (level === "warn") {
    console.warn(JSON.stringify(payload));
  } else {
    console.log(JSON.stringify(payload));
  }
}

export async function verifyGitHubSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string | undefined
): Promise<boolean> {
  if (!secret) {
    // Allow unsigned webhooks only when secret is not configured (dev/bootstrap)
    return true;
  }
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) {
    return false;
  }
  const expectedHex = signatureHeader.slice("sha256=".length);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuffer = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(rawBody)
  );
  const computedHex = [...new Uint8Array(sigBuffer)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  if (computedHex.length !== expectedHex.length) {
    return false;
  }
  // Constant-time comparison
  let diff = 0;
  for (let i = 0; i < computedHex.length; i++) {
    diff |= computedHex.charCodeAt(i) ^ expectedHex.charCodeAt(i);
  }
  return diff === 0;
}

export async function requireApiAuth(
  c: Context<{ Bindings: Env }>,
  next: Next
): Promise<Response | void> {
  const configuredKey = c.env.KNOWLEDGE_API_KEY;
  if (!configuredKey) {
    return c.json({ error: "Server misconfigured: KNOWLEDGE_API_KEY missing" }, 500);
  }

  const authHeader = c.req.header("Authorization") ?? "";
  const apiKeyHeader = c.req.header("x-api-key") ?? "";
  const queryKey = c.req.query("api_key") ?? "";

  let token = "";
  if (authHeader.startsWith("Bearer ")) {
    token = authHeader.slice(7).trim();
  } else if (apiKeyHeader) {
    token = apiKeyHeader.trim();
  } else if (queryKey) {
    token = queryKey.trim();
  }

  if (!token || token !== configuredKey) {
    return c.json({ error: "Unauthorized: valid Bearer token or x-api-key required" }, 401);
  }

  await next();
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9/_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-/]+|[-/]+$/g, "");
}

export async function sha256Hex(content: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(content)
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
