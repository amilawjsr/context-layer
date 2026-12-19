import assert from "node:assert/strict";
import test from "node:test";
import worker from "../dist/worker.js";

const mockEnv = {
  GITHUB_OWNER: "amilawjsr",
  KNOWLEDGE_REPO: "amilawjsr/knowledge-repo",
  GEMINI_MODEL: "gemini-2.5-flash",
  GEMINI_EMBEDDING_MODEL: "gemini-embedding-001",
  MAX_NOTE_LINES: "200",
  AUTO_MERGE_KNOWLEDGE_PRS: "false",
  SUPABASE_URL: "https://kywhcdvqpbtuyjjjgutr.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "test-key",
  GEMINI_API_KEY: "test-gemini-key",
  KNOWLEDGE_API_KEY: "test-api-key",
  GITHUB_WEBHOOK_SECRET: "test-webhook-secret",
};

test("GET / renders 1-click GitHub App Manifest setup page", async () => {
  const res = await worker.fetch(new Request("https://example.workers.dev/"), mockEnv);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Create GitHub App for All Repos/);
  assert.match(html, /amilawjsr\/knowledge-repo/);
});

test("GET /canvas serves the interactive Visual Knowledge Canvas", async () => {
  const res = await worker.fetch(new Request("https://example.workers.dev/canvas"), mockEnv);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Context Layer Canvas/);
  assert.match(html, /Simulate Commit Flow/);
});

test("POST /mcp rejects unauthorized requests", async () => {
  const res = await worker.fetch(
    new Request("https://example.workers.dev/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    }),
    mockEnv
  );
  assert.equal(res.status, 401);
});

test("POST /mcp handles initialize and tools/list over Streamable HTTP MCP", async () => {
  const initRes = await worker.fetch(
    new Request("https://example.workers.dev/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-api-key",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    }),
    mockEnv
  );
  assert.equal(initRes.status, 200);
  const initJson = await initRes.json();
  assert.equal(initJson.result.serverInfo.name, "context-layer-knowledge-server");

  const listRes = await worker.fetch(
    new Request("https://example.workers.dev/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-api-key",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    }),
    mockEnv
  );
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  const names = listJson.result.tools.map((t) => t.name);
  assert.deepEqual(names, [
    "search_knowledge",
    "get_note",
    "explore_graph",
    "get_repo_context",
    "get_recent_activity",
    "ask_context",
  ]);
});

test("POST /webhooks/github rejects invalid HMAC signature and accepts valid ping", async () => {
  const badRes = await worker.fetch(
    new Request("https://example.workers.dev/webhooks/github", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Event": "ping",
        "X-Hub-Signature-256": "sha256=deadbeef",
      },
      body: JSON.stringify({ zen: "Keep it logically awesome." }),
    }),
    mockEnv
  );
  assert.equal(badRes.status, 401);

  const payload = JSON.stringify({ zen: "Keep it logically awesome." });
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(mockEnv.GITHUB_WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  const sigHex = [...new Uint8Array(sigBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");

  const okRes = await worker.fetch(
    new Request("https://example.workers.dev/webhooks/github", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Event": "ping",
        "X-Hub-Signature-256": `sha256=${sigHex}`,
      },
      body: payload,
    }),
    mockEnv
  );
  assert.equal(okRes.status, 200);
  const json = await okRes.json();
  assert.equal(json.message, "pong");
});
