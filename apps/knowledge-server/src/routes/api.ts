import { Hono } from "hono";
import { runAuthoringAgent } from "../agents/authoring";
import { ingestRawKnowledgeNote, runIngestionAgentForPaths } from "../agents/ingestion";
import { runReconciliationAgent } from "../agents/reconciliation";
import { requireApiAuth } from "../config";
import { GeminiClient } from "../services/gemini";
import { SupabaseStore } from "../services/supabase";
import type { Env } from "../types";

export const apiRouter = new Hono<{ Bindings: Env }>();

apiRouter.use("/*", requireApiAuth);

// Hybrid Vector + Full-Text + Graph search
apiRouter.post("/search", async (c) => {
  const body = (await c.req.json()) as {
    query: string;
    repo?: string;
    type?: string;
    limit?: number;
  };
  if (!body.query?.trim()) {
    return c.json({ error: "query is required" }, 400);
  }

  const store = new SupabaseStore(c.env);
  const gemini = new GeminiClient(c.env);

  let queryEmbedding: number[] | null = null;
  try {
    queryEmbedding = await gemini.embedText(body.query, "RETRIEVAL_QUERY");
  } catch {
    // Graceful degradation to FTS-only if embedding fails
    queryEmbedding = null;
  }

  const results = await store.hybridGraphSearch({
    queryText: body.query,
    queryEmbedding,
    repo: body.repo,
    type: body.type,
    matchCount: Math.min(body.limit ?? 8, 25),
  });

  return c.json({ query: body.query, count: results.length, results });
});

// List atomic knowledge notes
apiRouter.get("/notes", async (c) => {
  const store = new SupabaseStore(c.env);
  const repo = c.req.query("repo") || undefined;
  const type = c.req.query("type") || undefined;
  const limit = Math.min(Number(c.req.query("limit") || 50), 200);
  const notes = await store.listNotes({ repo, type, limit });
  return c.json({ count: notes.length, notes });
});

// Fetch a single atomic note + its 1-hop graph neighbors (supports slashed IDs)
apiRouter.get("/notes/*", async (c) => {
  const fullPath = c.req.path;
  const noteId = decodeURIComponent(fullPath.replace(/^\/api\/notes\//, ""));
  if (!noteId) return c.json({ error: "noteId required" }, 400);

  const store = new SupabaseStore(c.env);
  const note = await store.getNoteById(noteId);
  if (!note) return c.json({ error: `Note not found: ${noteId}` }, 404);

  const neighbors = await store.getNoteNeighbors(noteId);
  return c.json({ note, graph: neighbors });
});

// Multi-hop Knowledge Graph traversal
apiRouter.get("/graph", async (c) => {
  const q = c.req.query("q") ?? "";
  if (!q.trim()) return c.json({ error: "q query parameter required" }, 400);
  const hops = Math.min(Math.max(Number(c.req.query("hops") || 2), 1), 3);
  const maxNodes = Math.min(Number(c.req.query("max_nodes") || 30), 80);

  const store = new SupabaseStore(c.env);
  const subgraph = await store.traverseGraph(q, hops, maxNodes);
  return c.json({ query: q, hops, ...subgraph });
});

// Full graph + notes + activity snapshot for the Visual Knowledge Canvas
apiRouter.get("/canvas", async (c) => {
  const store = new SupabaseStore(c.env);
  const snapshot = await store.getCanvasSnapshot();
  return c.json({
    owner: c.env.GITHUB_OWNER,
    knowledgeRepo: c.env.KNOWLEDGE_REPO,
    ...snapshot,
  });
});

// Recent GitHub activity & reconciliation runs
apiRouter.get("/activity", async (c) => {
  const store = new SupabaseStore(c.env);
  const repo = c.req.query("repo") || undefined;
  const limit = Math.min(Number(c.req.query("limit") || 25), 100);
  const [events, reconciliations] = await Promise.all([
    store.listRecentEvents({ repo, limit }),
    store.listReconciliationRuns(5),
  ]);
  return c.json({ events, reconciliations });
});

// Synthesized GraphRAG Q&A over the developer's context layer
apiRouter.post("/ask", async (c) => {
  const body = (await c.req.json()) as { question: string; repo?: string };
  if (!body.question?.trim()) {
    return c.json({ error: "question is required" }, 400);
  }

  const store = new SupabaseStore(c.env);
  const gemini = new GeminiClient(c.env);

  let embedding: number[] | null = null;
  try {
    embedding = await gemini.embedText(body.question, "RETRIEVAL_QUERY");
  } catch {
    embedding = null;
  }

  const hits = await store.hybridGraphSearch({
    queryText: body.question,
    queryEmbedding: embedding,
    repo: body.repo,
    matchCount: 6,
  });

  if (hits.length === 0) {
    return c.json({
      answer: "No matching knowledge notes were found in your context layer yet.",
      sources: [],
    });
  }

  const contextBlock = hits
    .map(
      (h, i) =>
        `[${i + 1}] Note ID: ${h.note_id} | Repo: ${h.repo} | Title: ${h.title} (${h.note_type})\nSummary: ${h.summary}\nSnippet: ${h.matched_snippet}\nConnected Nodes: ${JSON.stringify(h.related_nodes)}`
    )
    .join("\n\n");

  const answer = await gemini.generateText(
    "You are a concise, precise personal engineering context assistant. Answer using ONLY the provided knowledge notes and graph connections. Cite note IDs like `[repo/note-slug]`.",
    `Question: ${body.question}\n\nRetrieved Context:\n${contextBlock}`,
    { temperature: 0.2, maxOutputTokens: 1500 }
  );

  return c.json({
    question: body.question,
    answer,
    sources: hits.map((h) => ({
      note_id: h.note_id,
      repo: h.repo,
      title: h.title,
      file_path: h.file_path,
      rrf_score: h.rrf_score,
    })),
  });
});

// Trigger Ingestion Agent (either by paths in knowledge-repo or direct raw note upload)
apiRouter.post("/ingest", async (c) => {
  const body = (await c.req.json()) as {
    paths?: string[];
    removed?: string[];
    ref?: string;
    force?: boolean;
    rawNote?: { filePath: string; content: string };
  };

  if (body.rawNote) {
    const result = await ingestRawKnowledgeNote(
      c.env,
      body.rawNote.filePath,
      body.rawNote.content,
      { force: body.force }
    );
    return c.json({ ok: true, results: [result] });
  }

  if (!body.paths?.length && !body.removed?.length) {
    return c.json({ error: "Provide paths, removed, or rawNote" }, 400);
  }

  const results = await runIngestionAgentForPaths(c.env, {
    addedOrModified: body.paths ?? [],
    removed: body.removed ?? [],
    ref: body.ref,
    force: body.force,
  });

  return c.json({ ok: true, count: results.length, results });
});

// Manually trigger Authoring Agent for any repo/commit/PR
apiRouter.post("/author", async (c) => {
  const body = (await c.req.json()) as {
    repo: string;
    commitSha?: string;
    prNumber?: number;
    title?: string;
    description?: string;
  };
  if (!body.repo) return c.json({ error: "repo is required (owner/name)" }, 400);

  const result = await runAuthoringAgent(c.env, {
    deliveryId: `manual-${Date.now()}`,
    eventType: body.prNumber ? "pull_request" : body.commitSha ? "push" : "manual_sync",
    repo: body.repo,
    commitSha: body.commitSha,
    prNumber: body.prNumber,
    title: body.title ?? `Manual sync for ${body.repo}`,
    description: body.description,
  });

  return c.json({ ok: true, ...result });
});

// Manually trigger Nightly Validation / Reconciliation Agent
apiRouter.post("/reconcile", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    maxNewRepoPrs?: number;
    dryRun?: boolean;
  };
  const report = await runReconciliationAgent(c.env, {
    maxNewRepoPrs: body.maxNewRepoPrs ?? 2,
    dryRun: body.dryRun ?? false,
  });
  return c.json({ ok: true, report });
});
