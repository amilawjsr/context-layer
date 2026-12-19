# Changelog

All notable changes to the **Context Layer** platform are documented here.

## [v1.0.0] — 2026-12-19

### Added
- **Supabase Hybrid Graph+Vector Store:** `pgvector` (768-dim HNSW), `tsvector` GIN FTS, property graph (`kg_nodes`, `kg_edges`), `hybrid_graph_search` RRF RPC, `traverse_knowledge_graph` recursive CTE RPC, `github_events`, `reconciliation_runs`, and `request_logs`.
- **Cloudflare Workers Knowledge Server:** Hono runtime with async HMAC-SHA256 GitHub webhook listener (`POST /webhooks/github`), Streamable HTTP MCP server (`POST /mcp`), REST API (`/api/*`), public read-only exploration & telemetry endpoints (`/api/public/*`), request logging middleware, 1-click GitHub App Manifest setup (`/`), and daily Cron Trigger (`02:00 UTC`).
- **Multi-Agent System:** Authoring Agent (`gemini-2.5-flash` -> automated PRs in `knowledge-repo`), Ingestion Agent (`gemini-embedding-001` 768-dim), and Nightly Reconciliation Agent.
- **Public Visual Knowledge Management Canvas (`/canvas`):** Infinite pan/zoom spatial graph, draggable pinned cards, live auto-sync polling, collapsible Live GitHub Events & Request/MCP Logs drawer, clickable `[[wikilinks]]` inspector, interactive commit-flow simulator, `+ Atomic Note` creator, and `✦ Ask GraphRAG`.
- **Universal IDE & Agent Plugins:** Native Antigravity plugin, VS Code + GitHub Copilot `@context` extension, and one-command installer for Claude Code, Cursor, and OpenAI Codex CLI.
- **GitFlow & Release Packaging:** `develop` / `testing` / `main` PR workflow, architecture docs, and downloadable `.tar.gz` & `.zip` local-to-cloud hybrid client bundles.
