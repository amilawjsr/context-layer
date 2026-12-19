import { Hono } from "hono";
import { requireApiAuth } from "../config";
import { GeminiClient } from "../services/gemini";
import { SupabaseStore } from "../services/supabase";
import type { Env } from "../types";

export const mcpRouter = new Hono<{ Bindings: Env }>();

mcpRouter.use("/*", requireApiAuth);

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, any>;
}

const MCP_TOOLS = [
  {
    name: "search_knowledge",
    description:
      "Hybrid Graph+Vector semantic search across all atomic knowledge notes from the user's GitHub repositories. Combines dense embeddings, full-text search (RRF), and 1-hop knowledge graph neighbors.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Natural language or keyword search query" },
        repo: { type: "string", description: "Optional filter by repository (e.g. 'amilawjsr/my-repo')" },
        type: {
          type: "string",
          description: "Optional filter by note type (architecture, feature, bugfix, decision, pattern, repo_overview, api, concept)",
        },
        limit: { type: "number", description: "Max results to return (default 8, max 20)" },
      },
      required: ["query"],
    },
  },
  {
    name: "get_note",
    description:
      "Retrieve the full Markdown content, frontmatter metadata, source commits/PRs, and connected graph neighbors of a specific atomic knowledge note.",
    inputSchema: {
      type: "object",
      properties: {
        note_id: { type: "string", description: "Note ID (e.g. 'my-repo/auth-jwt-flow')" },
      },
      required: ["note_id"],
    },
  },
  {
    name: "explore_graph",
    description:
      "Traverse the Knowledge Graph multi-hop around a concept, entity, repository, or note to discover cross-repo relationships, dependencies, and related decisions.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Entity name, repo name, or node ID (e.g. 'repo:amilawjsr/my-app' or 'supabase')" },
        hops: { type: "number", description: "Traversal depth 1-3 (default 2)" },
      },
      required: ["query"],
    },
  },
  {
    name: "get_repo_context",
    description:
      "Get a complete architectural overview of a specific GitHub repository: all its atomic knowledge notes, tags, and recent GitHub activity.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "Repository full name (e.g. 'amilawjsr/my-repo')" },
      },
      required: ["repo"],
    },
  },
  {
    name: "get_recent_activity",
    description:
      "Inspect recent GitHub events (commits, PRs, new repos) processed by the Context Layer and recent nightly reconciliation reports.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "Optional repository filter" },
        limit: { type: "number", description: "Max events to return (default 15)" },
      },
    },
  },
  {
    name: "ask_context",
    description:
      "Ask a synthesized natural-language question across all of the user's repositories and get an answer grounded in atomic knowledge notes with citations.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "Question about the user's codebases, architecture, or past work" },
        repo: { type: "string", description: "Optional repository scope" },
      },
      required: ["question"],
    },
  },
];

async function executeMcpTool(
  env: Env,
  name: string,
  args: Record<string, any>
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  const store = new SupabaseStore(env);
  const gemini = new GeminiClient(env);

  switch (name) {
    case "search_knowledge": {
      const query = String(args.query ?? "").trim();
      if (!query) {
        return { isError: true, content: [{ type: "text", text: "Missing required argument: query" }] };
      }
      let embedding: number[] | null = null;
      try {
        embedding = await gemini.embedText(query, "RETRIEVAL_QUERY");
      } catch {
        embedding = null;
      }
      const results = await store.hybridGraphSearch({
        queryText: query,
        queryEmbedding: embedding,
        repo: args.repo ? String(args.repo) : undefined,
        type: args.type ? String(args.type) : undefined,
        matchCount: Math.min(Number(args.limit || 8), 20),
      });
      return { content: [{ type: "text", text: JSON.stringify({ query, count: results.length, results }, null, 2) }] };
    }

    case "get_note": {
      const noteId = String(args.note_id ?? "").trim();
      const note = await store.getNoteById(noteId);
      if (!note) {
        return { isError: true, content: [{ type: "text", text: `Note not found: ${noteId}` }] };
      }
      const graph = await store.getNoteNeighbors(noteId);
      return { content: [{ type: "text", text: JSON.stringify({ note, graph }, null, 2) }] };
    }

    case "explore_graph": {
      const q = String(args.query ?? "").trim();
      const hops = Math.min(Math.max(Number(args.hops || 2), 1), 3);
      const subgraph = await store.traverseGraph(q, hops, 35);
      return { content: [{ type: "text", text: JSON.stringify(subgraph, null, 2) }] };
    }

    case "get_repo_context": {
      const repo = String(args.repo ?? "").trim();
      const [notes, events, graph] = await Promise.all([
        store.listNotes({ repo, limit: 30 }),
        store.listRecentEvents({ repo, limit: 10 }),
        store.traverseGraph(`repo:${repo}`, 1, 30),
      ]);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ repo, notesCount: notes.length, notes, recentEvents: events, graph }, null, 2),
          },
        ],
      };
    }

    case "get_recent_activity": {
      const [events, reconciliations] = await Promise.all([
        store.listRecentEvents({
          repo: args.repo ? String(args.repo) : undefined,
          limit: Math.min(Number(args.limit || 15), 50),
        }),
        store.listReconciliationRuns(3),
      ]);
      return { content: [{ type: "text", text: JSON.stringify({ events, reconciliations }, null, 2) }] };
    }

    case "ask_context": {
      const question = String(args.question ?? "").trim();
      let embedding: number[] | null = null;
      try {
        embedding = await gemini.embedText(question, "RETRIEVAL_QUERY");
      } catch {
        embedding = null;
      }
      const hits = await store.hybridGraphSearch({
        queryText: question,
        queryEmbedding: embedding,
        repo: args.repo ? String(args.repo) : undefined,
        matchCount: 6,
      });
      if (hits.length === 0) {
        return { content: [{ type: "text", text: "No matching knowledge notes found for that question." }] };
      }
      const ctx = hits
        .map(
          (h, i) =>
            `[${i + 1}] ${h.note_id} (${h.repo}) — ${h.title}\nSummary: ${h.summary}\nSnippet: ${h.matched_snippet}`
        )
        .join("\n\n");
      const answer = await gemini.generateText(
        "Answer the developer's question concisely using only the provided knowledge notes. Always cite note IDs in brackets like `[repo/slug]`.",
        `Question: ${question}\n\nContext:\n${ctx}`,
        { temperature: 0.2 }
      );
      return { content: [{ type: "text", text: answer }] };
    }

    default:
      return { isError: true, content: [{ type: "text", text: `Unknown MCP tool: ${name}` }] };
  }
}

// Streamable HTTP MCP Endpoint (POST /mcp)
mcpRouter.post("/", async (c) => {
  let req: JsonRpcRequest;
  try {
    req = (await c.req.json()) as JsonRpcRequest;
  } catch {
    return c.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      400
    );
  }

  const id = req.id ?? null;

  // Notifications require 202 Accepted with empty body
  if (req.method === "notifications/initialized" || (req.id === undefined && req.method.startsWith("notifications/"))) {
    return c.body(null, 202);
  }

  try {
    switch (req.method) {
      case "initialize":
        return c.json({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
            },
            serverInfo: {
              name: "context-layer-knowledge-server",
              version: "1.0.0",
            },
          },
        });

      case "ping":
        return c.json({ jsonrpc: "2.0", id, result: {} });

      case "tools/list":
        return c.json({ jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } });

      case "tools/call": {
        const toolName = String(req.params?.name ?? "");
        const toolArgs = (req.params?.arguments ?? {}) as Record<string, any>;
        const result = await executeMcpTool(c.env, toolName, toolArgs);
        return c.json({ jsonrpc: "2.0", id, result });
      }

      case "resources/list": {
        const store = new SupabaseStore(c.env);
        const notes = await store.listNotes({ limit: 50 });
        return c.json({
          jsonrpc: "2.0",
          id,
          result: {
            resources: notes.map((n) => ({
              uri: `knowledge://note/${n.id}`,
              name: `${n.repo}: ${n.title}`,
              description: n.summary,
              mimeType: "text/markdown",
            })),
          },
        });
      }

      case "resources/read": {
        const uri = String(req.params?.uri ?? "");
        const noteId = uri.replace(/^knowledge:\/\/note\//, "");
        const store = new SupabaseStore(c.env);
        const note = await store.getNoteById(noteId);
        if (!note) {
          return c.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32002, message: `Resource not found: ${uri}` },
          });
        }
        return c.json({
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: "text/markdown",
                text: note.content,
              },
            ],
          },
        });
      }

      default:
        return c.json({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${req.method}` },
        });
    }
  } catch (err) {
    return c.json({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32603,
        message: err instanceof Error ? err.message : String(err),
      },
    });
  }
});
