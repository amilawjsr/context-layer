import { Hono } from "hono";
import { cors } from "hono/cors";
import { runReconciliationAgent } from "./agents/reconciliation";
import { logJson } from "./config";
import { apiRouter } from "./routes/api";
import { canvasRouter } from "./routes/canvas";
import { mcpRouter } from "./routes/mcp";
import { publicRouter } from "./routes/public";
import { setupRouter } from "./routes/setup";
import { webhooksRouter } from "./routes/webhooks";
import { SupabaseStore } from "./services/supabase";
import type { Env } from "./types";

const app = new Hono<{ Bindings: Env }>();

app.use(
  "/*",
  cors({
    origin: "*",
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "x-api-key", "Mcp-Session-Id"],
  })
);

// Async Request & Telemetry Logging Middleware (logs webhooks, MCP, API & search calls)
app.use("/*", async (c, next) => {
  const start = Date.now();
  await next();
  const path = c.req.path;
  // Skip high-frequency polling & static assets to keep logs crisp and high-signal
  if (
    path === "/health" ||
    path === "/api/public/canvas" ||
    path === "/api/public/logs" ||
    c.req.method === "OPTIONS"
  ) {
    return;
  }
  if (!c.env.SUPABASE_URL || !c.env.SUPABASE_SERVICE_ROLE_KEY) return;

  const durationMs = Date.now() - start;
  const source = path.startsWith("/webhooks")
    ? "webhook"
    : path.startsWith("/mcp")
    ? "mcp"
    : path.startsWith("/api/public")
    ? "public"
    : path.startsWith("/api")
    ? "api"
    : "web";

  const ua = (c.req.header("user-agent") || "unknown").slice(0, 80);
  const ghEvent = c.req.header("x-github-event");
  const summary = ghEvent
    ? `GitHub webhook: ${ghEvent}`
    : `${c.req.method} ${path} (${c.res.status})`;

  const store = new SupabaseStore(c.env);
  try {
    c.executionCtx.waitUntil(
      store
        .recordRequestLog({
          method: c.req.method,
          path,
          status: c.res.status,
          duration_ms: durationMs,
          source,
          client_agent: ua,
          summary,
        })
        .catch(() => {})
    );
  } catch {
    // Ignore when executed in unit tests without ExecutionContext
  }
});

app.get("/health", async (c) => {
  try {
    const store = new SupabaseStore(c.env);
    const db = await store.healthCheck();
    return c.json({
      ok: true,
      service: "context-layer-knowledge-server",
      owner: c.env.GITHUB_OWNER,
      knowledgeRepo: c.env.KNOWLEDGE_REPO,
      database: db,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      },
      500
    );
  }
});

app.route("/", setupRouter);
app.route("/canvas", canvasRouter);
app.route("/webhooks", webhooksRouter);
app.route("/api/public", publicRouter);
app.route("/api", apiRouter);
app.route("/mcp", mcpRouter);

app.onError((err, c) => {
  logJson("error", "http.unhandled_error", {
    path: c.req.path,
    method: c.req.method,
    error: err.message,
  });
  return c.json({ error: err.message || "Internal server error" }, 500);
});

export default {
  fetch: app.fetch,

  // Nightly Validation & Reconciliation Agent (Cloudflare Cron Trigger: 02:00 UTC daily)
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    ctx.waitUntil(
      runReconciliationAgent(env, { maxNewRepoPrs: 2 }).catch((err) => {
        logJson("error", "cron.reconciliation_failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      })
    );
  },
};
