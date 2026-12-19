# Context Layer — Personal GitHub Knowledge Server

A 100% free-tier, event-driven **Context Layer** that continuously watches **every repository** in your GitHub account, automatically distills commits, PRs, releases, and new repos into concise atomic Markdown knowledge notes (`<= 200` lines, YAML frontmatter, `[[wikilinks]]`), indexes them into a **Hybrid Graph + Vector Database**, and serves them to **Antigravity**, **VS Code / GitHub Copilot**, **Claude Code**, **Cursor**, and **OpenAI Codex** via **Streamable HTTP MCP** & REST API.

## Architecture

```text
All GitHub Repos (push, PR, new repo, release)
        │  GitHub App Webhooks (HMAC-SHA256)
        ▼
┌────────────────────────────────────────────────────────┐
│  Cloudflare Worker: Knowledge Server                   │
│  ├─ POST /webhooks/github (async via waitUntil)        │
│  ├─ Authoring Agent (Gemini 2.5 Flash) ──► Opens PR ───┼──► amilawjsr/knowledge-repo
│  ├─ Ingestion Agent (gemini-embedding-001, 768-dim) ◄──┼──  (on PR merge / push)
│  ├─ Nightly Reconciliation Agent (Cron: 02:00 UTC)     │
│  ├─ POST /mcp (Streamable HTTP MCP JSON-RPC 2.0)       │
│  └─ /api/search, /api/graph, /api/notes, /api/ask      │
└───────────────────────────┬────────────────────────────┘
                            │ Hybrid GraphRAG (RRF + Recursive CTE)
                            ▼
┌────────────────────────────────────────────────────────┐
│  Supabase Postgres (Free Tier)                         │
│  ├─ knowledge_notes (YAML metadata + GIN tsvector FTS) │
│  ├─ knowledge_chunks (pgvector HNSW 768-dim cosine)    │
│  └─ kg_nodes + kg_edges (Property Graph + multi-hop)   │
└────────────────────────────────────────────────────────┘
```

## Monorepo Layout

- `apps/knowledge-server/` — Cloudflare Worker (Hono, MCP Server, Webhooks, Authoring/Ingestion/Reconciliation agents)
- `supabase/migrations/` — Reproducible Postgres `pgvector` + Graph + RRF RPC schema
- `plugins/antigravity-context-layer/` — Native Google Antigravity Plugin (`plugin.json`, `mcp_config.json`, `SKILL.md`)
- `extensions/vscode-context-layer/` — VS Code + GitHub Copilot extension (`@context` Chat Participant, LM Tool, Sidebar TreeView)
- `extensions/universal-mcp/` — One-command installer (`install.sh`) for Antigravity, Claude Code, Cursor, and Codex CLI
- `templates/knowledge-repo/` — Starter template for `amilawjsr/knowledge-repo`

## Quick Start

1. Visit your deployed Worker's `/` page and click **"Create GitHub App for All Repos"** to automatically watch all current and future repositories.
2. Run `extensions/universal-mcp/install.sh <WORKER_URL> <KNOWLEDGE_API_KEY>` to wire Antigravity, Claude Code, Cursor, and Codex CLI.
3. For VS Code + GitHub Copilot, compile `extensions/vscode-context-layer` (`npm run compile`) and configure `contextLayer.serverUrl` and `contextLayer.apiKey`.
