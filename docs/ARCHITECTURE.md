# Context Layer — System Architecture

## 1. End-to-End Event-Driven Knowledge Pipeline

```mermaid
flowchart LR
  GH["All GitHub Repos\n(push, PR, new repo, release)"] -->|"HMAC-SHA256 Webhook"| WH["Cloudflare Worker\nPOST /webhooks/github\n(202 Accepted)"]
  WH -->|"ctx.waitUntil (async)"| AA["Authoring Agent\n(Gemini 2.5 Flash)"]
  AA -->|"Opens Atomic Note PR\n(<= 200 lines + YAML + [[links]])"| KR["amilawjsr/knowledge-repo\n(develop / testing / main)"]
  KR -->|"PR Merge Push"| IA["Ingestion Agent\n(gemini-embedding-001 768d)"]
  IA -->|"Upsert Notes, Chunks,\nkg_nodes & kg_edges"| SB[("Supabase Postgres\npgvector HNSW + FTS + Graph")]
  CRON["Nightly Reconciliation Agent\n(Cloudflare Cron 02:00 UTC)"] -->|"Drift Check + Auto-Heal"| SB
  CRON -->|"Uncovered Repo Discovery"| AA
  SB -->|"Hybrid GraphRAG\n(RRF + Recursive CTE)"| KS["Knowledge Server\n/mcp + /api/* + /canvas"]
  KS --> AGY["Antigravity Plugin"]
  KS --> VSC["VS Code Copilot (@context)"]
  KS --> CLI["Claude Code / Cursor / Codex"]
  KS --> WEB["Public Visual Knowledge Canvas\n(/canvas)"]
```

## 2. Hybrid GraphRAG Retrieval Engine

1. **Dense Vector Search:** Heading-aware Markdown chunks embedded at 768 dimensions (`gemini-embedding-001` Matryoshka) indexed with HNSW cosine distance in `public.knowledge_chunks`.
2. **Lexical Full-Text Search:** Weighted Postgres `tsvector` (`title` A, `repo + summary` B, `content` C) with GIN index on `public.knowledge_notes`.
3. **Reciprocal Rank Fusion (RRF):** Single SQL RPC (`public.hybrid_graph_search`) fuses vector rank + FTS rank via $\text{score} = \frac{1}{k + r_{\text{vec}}} + \frac{1}{k + r_{\text{fts}}}$ ($k = 60$).
4. **Multi-Hop Graph Expansion:** `public.traverse_knowledge_graph` uses a `WITH RECURSIVE` CTE over `kg_nodes` and `kg_edges` (`BELONGS_TO`, `LINKS_TO`, `DEPENDS_ON`, `IMPLEMENTS`, `USES`, `MODIFIES`, `RELATES_TO`, `SUPERSEDES`) up to 3 hops.

## 3. Telemetry & Observability

Every non-polling request to `/webhooks/github`, `/mcp`, `/api/*`, and `/api/public/search` is logged asynchronously to `public.request_logs` (method, path, source, HTTP status, duration in ms, client agent, summary) and streamed to the Visual Knowledge Canvas **Live Logs** drawer.

## 4. Branching & Release Promotion (GitFlow)

```mermaid
flowchart LR
  F["feat/* or fix/*"] -->|"Pull Request"| D["develop"]
  D -->|"Integration PR"| T["testing"]
  T -->|"Release PR + Checks"| M["main"]
  M -->|"Git Tag vX.Y.Z"| R["GitHub Release\n(.tar.gz + .zip) +\nCloudflare Deploy"]
```
