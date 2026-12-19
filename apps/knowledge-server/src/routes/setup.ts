import { Hono } from "hono";
import type { Env } from "../types";

export const setupRouter = new Hono<{ Bindings: Env }>();

setupRouter.get("/", (c) => {
  const origin = new URL(c.req.url).origin;
  const manifest = {
    name: `Context Layer (${c.env.GITHUB_OWNER})`,
    url: origin,
    hook_attributes: {
      url: `${origin}/webhooks/github`,
      active: true,
    },
    redirect_url: `${origin}/setup/callback`,
    public: false,
    default_permissions: {
      contents: "write",
      pull_requests: "write",
      metadata: "read",
    },
    default_events: ["push", "pull_request", "repository", "release"],
  };

  const manifestJson = JSON.stringify(manifest).replace(/"/g, "&quot;");

  return c.html(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Context Layer — Knowledge Server</title>
  <style>
    :root { color-scheme: dark; }
    body {
      font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
      background: #0b0f17; color: #e5e7eb; max-width: 820px;
      margin: 48px auto; padding: 0 20px; line-height: 1.6;
    }
    .card {
      background: #111827; border: 1px solid #1f2937; border-radius: 12px;
      padding: 24px; margin: 20px 0;
    }
    h1 { margin-top: 0; font-size: 1.75rem; color: #f9fafb; }
    h2 { font-size: 1.15rem; color: #93c5fd; margin-top: 0; }
    code, pre {
      background: #030712; border: 1px solid #1f2937; border-radius: 6px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.88rem;
    }
    code { padding: 2px 6px; }
    pre { padding: 14px; overflow-x: auto; }
    button {
      background: #2563eb; color: #fff; border: none; border-radius: 8px;
      padding: 12px 20px; font-size: 1rem; font-weight: 600; cursor: pointer;
    }
    button:hover { background: #1d4ed8; }
    .badge {
      display: inline-block; padding: 2px 10px; border-radius: 999px;
      font-size: 0.78rem; background: #064e3b; color: #6ee7b7; font-weight: 600;
    }
  </style>
</head>
<body>
  <span class="badge">LIVE • CLOUDFLARE WORKERS + SUPABASE GRAPHRAG</span>
  <h1>Context Layer Knowledge Server</h1>
  <p>Automated personal GitHub context layer watching <strong>${c.env.GITHUB_OWNER}</strong> and authoring atomic knowledge notes into <code>${c.env.KNOWLEDGE_REPO}</code>.</p>

  <div class="card">
    <h2>0. Visual Knowledge Management Canvas</h2>
    <p>Explore your interactive Knowledge Graph, inspect atomic notes &amp; <code>[[wikilinks]]</code>, simulate the GitHub-to-Graph pipeline, and manage notes visually.</p>
    <a href="${origin}/canvas" style="display:inline-block;background:#10b981;color:#fff;text-decoration:none;border-radius:8px;padding:10px 18px;font-weight:600;">Open Visual Knowledge Canvas →</a>
  </div>

  <div class="card">
    <h2>1. Connect ALL GitHub Repositories (1-Click GitHub App)</h2>
    <p>Install a private GitHub App on your account to automatically receive webhooks for <strong>every current and future repository</strong> (commits, PRs, new repos, releases).</p>
    <form action="https://github.com/settings/apps/new" method="post">
      <input type="hidden" name="manifest" value="${manifestJson}" />
      <button type="submit">Create GitHub App for All Repos →</button>
    </form>
  </div>

  <div class="card">
    <h2>2. Endpoints</h2>
    <ul>
      <li><code>GET ${origin}/health</code> — Server &amp; Supabase status</li>
      <li><code>POST ${origin}/webhooks/github</code> — GitHub Webhook listener (HMAC-SHA256 verified)</li>
      <li><code>POST ${origin}/mcp</code> — Streamable HTTP MCP endpoint (Antigravity, VS Code, Claude Code, Cursor, Codex)</li>
      <li><code>POST ${origin}/api/search</code> — Hybrid Vector + FTS + Graph search</li>
      <li><code>GET ${origin}/api/graph?q=...</code> — Multi-hop Knowledge Graph traversal</li>
      <li><code>POST ${origin}/api/ask</code> — Grounded GraphRAG Q&amp;A</li>
    </ul>
  </div>
</body>
</html>`);
});

setupRouter.get("/setup/callback", async (c) => {
  const code = c.req.query("code");
  if (!code) return c.text("Missing ?code parameter from GitHub App Manifest callback.", 400);

  const res = await fetch(`https://api.github.com/app-manifests/${code}/conversions`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "context-layer-knowledge-server",
    },
  });

  if (!res.ok) {
    return c.text(`GitHub manifest conversion failed: ${await res.text()}`, 400);
  }

  const data = (await res.json()) as {
    id: number;
    slug: string;
    webhook_secret: string;
    pem: string;
    html_url: string;
  };

  return c.html(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>GitHub App Created</title>
<style>body{font-family:system-ui;background:#0b0f17;color:#e5e7eb;max-width:780px;margin:40px auto;padding:0 20px}pre{background:#030712;padding:14px;border-radius:8px;overflow:auto;border:1px solid #1f2937}a{color:#60a5fa}</style></head>
<body>
  <h1>GitHub App Created!</h1>
  <p>1. Install the app on <strong>All repositories</strong> here: <a href="${data.html_url}/installations/new" target="_blank">${data.html_url}/installations/new</a></p>
  <p>2. Copy the <strong>Installation ID</strong> from the URL after installing, then store these secrets in Cloudflare Workers:</p>
  <pre>npx wrangler secret put GITHUB_APP_ID          # ${data.id}
npx wrangler secret put GITHUB_WEBHOOK_SECRET  # ${data.webhook_secret}
npx wrangler secret put GITHUB_APP_INSTALLATION_ID
npx wrangler secret put GITHUB_APP_PRIVATE_KEY # Paste PEM below</pre>
  <h3>Private Key (PEM — shown once, save securely):</h3>
  <pre>${data.pem}</pre>
</body></html>`);
});
