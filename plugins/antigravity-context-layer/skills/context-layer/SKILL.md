---
name: context-layer
description: Query the user's personal GitHub Context Layer Knowledge Server (hybrid Graph+Vector store of atomic notes across all their repositories). Use when the user asks about their past projects, cross-repo patterns, architecture decisions, recent commits/PRs, or wants context from another repository they own.
---

# Personal GitHub Context Layer

You have access to the user's **Context Layer Knowledge Server** via the `context-layer-knowledge` MCP server. It continuously watches all repositories in the user's GitHub account, authors atomic Markdown knowledge notes into `knowledge-repo`, and indexes them into a Hybrid Graph + Vector database (Supabase `pgvector` + Property Graph + Full-Text Search).

## Available MCP Tools

1. `search_knowledge(query, repo?, type?, limit?)` — Hybrid semantic + keyword search (RRF) with 1-hop graph neighbors. Start here for most questions.
2. `get_note(note_id)` — Read the full atomic note (YAML frontmatter, source commits/PRs, body) and its connected graph nodes.
3. `explore_graph(query, hops?)` — Multi-hop traversal (1–3 hops) across `BELONGS_TO`, `LINKS_TO`, `DEPENDS_ON`, `IMPLEMENTS`, `USES`, and `RELATES_TO` edges.
4. `get_repo_context(repo)` — Full overview of a specific repository: all atomic notes, graph links, and recent GitHub events.
5. `get_recent_activity(repo?, limit?)` — Recent commits, PRs, and nightly reconciliation runs.
6. `ask_context(question, repo?)` — Grounded GraphRAG synthesis with citations to atomic notes.

## Best Practices

- When the user asks "how did I build X before?" or "what's in my other repo?", call `search_knowledge` first, then `get_note` on the top 1–2 hits for full detail.
- When exploring cross-repo dependencies or shared technologies, call `explore_graph` with `hops: 2`.
- Always cite the atomic note ID (`repo/slug`) and source repository when answering from the context layer.
