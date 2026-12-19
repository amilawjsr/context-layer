import { Hono } from "hono";
import { GeminiClient } from "../services/gemini";
import { SupabaseStore } from "../services/supabase";
import type { Env } from "../types";

/**
 * Public Read-Only Exploration & Live Telemetry API.
 * Allows anyone visiting the public Visual Knowledge Canvas to explore the live
 * Knowledge Graph, atomic notes, GitHub webhook activity, and request logs
 * without exposing write/admin endpoints.
 */
export const publicRouter = new Hono<{ Bindings: Env }>();

publicRouter.get("/canvas", async (c) => {
  const store = new SupabaseStore(c.env);
  const snapshot = await store.getCanvasSnapshot();
  return c.json({
    ok: true,
    owner: c.env.GITHUB_OWNER,
    knowledgeRepo: c.env.KNOWLEDGE_REPO,
    syncedAt: new Date().toISOString(),
    ...snapshot,
  });
});

publicRouter.get("/logs", async (c) => {
  const store = new SupabaseStore(c.env);
  const limit = Math.min(Number(c.req.query("limit") || 40), 100);
  const [requestLogs, events] = await Promise.all([
    store.listRequestLogs(limit),
    store.listRecentEvents({ limit: 30 }),
  ]);
  return c.json({ ok: true, requestLogs, events, syncedAt: new Date().toISOString() });
});

publicRouter.post("/search", async (c) => {
  const body = (await c.req.json()) as { query?: string; repo?: string; limit?: number };
  const query = body.query?.trim() ?? "";
  if (!query) return c.json({ error: "query is required" }, 400);

  const store = new SupabaseStore(c.env);
  const gemini = new GeminiClient(c.env);
  let queryEmbedding: number[] | null = null;
  try {
    queryEmbedding = await gemini.embedText(query, "RETRIEVAL_QUERY");
  } catch {
    queryEmbedding = null;
  }

  const results = await store.hybridGraphSearch({
    queryText: query,
    queryEmbedding,
    repo: body.repo,
    matchCount: Math.min(body.limit ?? 8, 20),
  });

  return c.json({ ok: true, query, count: results.length, results });
});
