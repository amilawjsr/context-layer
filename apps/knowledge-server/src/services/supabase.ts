import type { Env, GraphSubgraph, HybridSearchResult, KnowledgeNoteRecord } from "../types";

export class SupabaseStore {
  private readonly baseUrl: string;
  private readonly serviceKey: string;

  constructor(env: Env) {
    this.baseUrl = env.SUPABASE_URL.replace(/\/+$/, "");
    this.serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      apikey: this.serviceKey,
      Authorization: `Bearer ${this.serviceKey}`,
      "Content-Type": "application/json",
      ...extra,
    };
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${this.baseUrl}/rest/v1${path}`, {
      ...init,
      headers: {
        ...this.headers(),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Supabase ${init.method ?? "GET"} ${path} failed (${res.status}): ${text}`);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return text ? (JSON.parse(text) as T) : (undefined as T);
  }

  async healthCheck(): Promise<{ ok: boolean; notesCount: number }> {
    const res = await fetch(`${this.baseUrl}/rest/v1/knowledge_notes?select=id`, {
      method: "HEAD",
      headers: this.headers({ Prefer: "count=exact" }),
    });
    if (!res.ok) {
      throw new Error(`Supabase health check failed: ${res.status}`);
    }
    const contentRange = res.headers.get("content-range") ?? "0/0";
    const total = Number(contentRange.split("/")[1] ?? 0);
    return { ok: true, notesCount: Number.isFinite(total) ? total : 0 };
  }

  async getNoteById(noteId: string): Promise<KnowledgeNoteRecord | null> {
    const rows = await this.request<KnowledgeNoteRecord[]>(
      `/knowledge_notes?id=eq.${encodeURIComponent(noteId)}&limit=1`
    );
    return rows[0] ?? null;
  }

  async getNoteByPath(filePath: string): Promise<KnowledgeNoteRecord | null> {
    const rows = await this.request<KnowledgeNoteRecord[]>(
      `/knowledge_notes?file_path=eq.${encodeURIComponent(filePath)}&limit=1`
    );
    return rows[0] ?? null;
  }

  async listNotes(options: { repo?: string; type?: string; limit?: number } = {}): Promise<KnowledgeNoteRecord[]> {
    const params = new URLSearchParams();
    params.set("select", "id,repo,file_path,title,note_type,summary,tags,source_commits,source_prs,source_files,content_hash,confidence,created_at,updated_at");
    params.set("order", "updated_at.desc");
    params.set("limit", String(options.limit ?? 50));
    if (options.repo) params.set("repo", `eq.${options.repo}`);
    if (options.type) params.set("note_type", `eq.${options.type}`);
    return this.request<KnowledgeNoteRecord[]>(`/knowledge_notes?${params.toString()}`);
  }

  async listAllNoteHashes(): Promise<Array<{ id: string; file_path: string; content_hash: string; repo: string }>> {
    return this.request(`/knowledge_notes?select=id,file_path,content_hash,repo&limit=2000`);
  }

  async upsertNote(note: {
    id: string;
    repo: string;
    file_path: string;
    title: string;
    note_type: string;
    summary: string;
    content: string;
    tags: string[];
    source_commits: string[];
    source_prs: string[];
    source_files: string[];
    content_hash: string;
    confidence: number;
    updated_at: string;
  }): Promise<void> {
    await this.request("/knowledge_notes?on_conflict=id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(note),
    });
  }

  async deleteNoteByPath(filePath: string): Promise<void> {
    await this.request(`/knowledge_notes?file_path=eq.${encodeURIComponent(filePath)}`, {
      method: "DELETE",
    });
  }

  async replaceChunks(
    noteId: string,
    chunks: Array<{ chunk_index: number; heading: string; content: string; embedding: number[] }>
  ): Promise<void> {
    await this.request(`/knowledge_chunks?note_id=eq.${encodeURIComponent(noteId)}`, {
      method: "DELETE",
    });
    if (chunks.length === 0) return;

    const rows = chunks.map((c) => ({
      note_id: noteId,
      chunk_index: c.chunk_index,
      heading: c.heading,
      content: c.content,
      embedding: `[${c.embedding.join(",")}]`,
    }));

    await this.request("/knowledge_chunks", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify(rows),
    });
  }

  async upsertGraphNodes(
    nodes: Array<{
      id: string;
      node_type: string;
      label: string;
      repo?: string | null;
      note_id?: string | null;
      metadata?: Record<string, unknown>;
    }>
  ): Promise<void> {
    if (nodes.length === 0) return;
    // Deduplicate by id
    const dedup = new Map<string, typeof nodes[number]>();
    for (const n of nodes) dedup.set(n.id, n);

    await this.request("/kg_nodes?on_conflict=id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(
        [...dedup.values()].map((n) => ({
          ...n,
          updated_at: new Date().toISOString(),
        }))
      ),
    });
  }

  async replaceNoteEdges(
    noteId: string,
    edges: Array<{
      source_id: string;
      target_id: string;
      relation: string;
      weight?: number;
      metadata?: Record<string, unknown>;
    }>
  ): Promise<void> {
    await this.request(`/kg_edges?note_id=eq.${encodeURIComponent(noteId)}`, {
      method: "DELETE",
    });
    if (edges.length === 0) return;

    const dedup = new Map<string, typeof edges[number]>();
    for (const e of edges) {
      dedup.set(`${e.source_id}|${e.target_id}|${e.relation}`, e);
    }

    await this.request("/kg_edges?on_conflict=source_id,target_id,relation,note_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(
        [...dedup.values()].map((e) => ({
          source_id: e.source_id,
          target_id: e.target_id,
          relation: e.relation,
          weight: e.weight ?? 1.0,
          note_id: noteId,
          metadata: e.metadata ?? {},
        }))
      ),
    });
  }

  async hybridGraphSearch(params: {
    queryText: string;
    queryEmbedding: number[] | null;
    repo?: string;
    type?: string;
    matchCount?: number;
  }): Promise<HybridSearchResult[]> {
    return this.request<HybridSearchResult[]>("/rpc/hybrid_graph_search", {
      method: "POST",
      body: JSON.stringify({
        query_text: params.queryText,
        query_embedding: params.queryEmbedding ? `[${params.queryEmbedding.join(",")}]` : null,
        filter_repo: params.repo ?? null,
        filter_type: params.type ?? null,
        match_count: params.matchCount ?? 8,
        rrf_k: 60,
      }),
    });
  }

  async traverseGraph(startQuery: string, maxHops = 2, maxNodes = 30): Promise<GraphSubgraph> {
    return this.request<GraphSubgraph>("/rpc/traverse_knowledge_graph", {
      method: "POST",
      body: JSON.stringify({
        start_query: startQuery,
        max_hops: maxHops,
        max_nodes: maxNodes,
      }),
    });
  }

  async getNoteNeighbors(noteId: string): Promise<GraphSubgraph> {
    return this.traverseGraph(`note:${noteId}`, 1, 25);
  }

  async recordGitHubEvent(event: {
    delivery_id: string;
    event_type: string;
    repo: string;
    ref?: string;
    commit_sha?: string;
    pr_number?: number;
    status: string;
    knowledge_pr_url?: string;
    error_message?: string;
    payload_summary?: Record<string, unknown>;
    processed_at?: string;
  }): Promise<void> {
    await this.request("/github_events?on_conflict=delivery_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(event),
    });
  }

  async listRecentEvents(options: { repo?: string; limit?: number } = {}): Promise<Array<Record<string, unknown>>> {
    const params = new URLSearchParams();
    params.set("order", "created_at.desc");
    params.set("limit", String(options.limit ?? 30));
    if (options.repo) params.set("repo", `eq.${options.repo}`);
    return this.request(`/github_events?${params.toString()}`);
  }

  async recordReconciliationRun(run: {
    status: string;
    completed_at?: string;
    repos_checked: number;
    notes_checked: number;
    discrepancies_found: number;
    discrepancies_fixed: number;
    report: Record<string, unknown>;
  }): Promise<void> {
    await this.request("/reconciliation_runs", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify(run),
    });
  }

  async listReconciliationRuns(limit = 10): Promise<Array<Record<string, unknown>>> {
    return this.request(`/reconciliation_runs?order=started_at.desc&limit=${limit}`);
  }

  async recordRequestLog(entry: {
    method: string;
    path: string;
    status: number;
    duration_ms: number;
    source: string;
    client_agent?: string;
    summary?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    await this.request("/request_logs", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify(entry),
    });
  }

  async listRequestLogs(limit = 40): Promise<Array<Record<string, unknown>>> {
    return this.request(`/request_logs?order=created_at.desc&limit=${limit}`);
  }

  async getCanvasSnapshot(): Promise<{
    nodes: Array<Record<string, unknown>>;
    edges: Array<Record<string, unknown>>;
    notes: KnowledgeNoteRecord[];
    events: Array<Record<string, unknown>>;
    reconciliations: Array<Record<string, unknown>>;
    requestLogs: Array<Record<string, unknown>>;
  }> {
    const [nodes, edges, notes, events, reconciliations, requestLogs] = await Promise.all([
      this.request<Array<Record<string, unknown>>>("/kg_nodes?order=updated_at.desc&limit=300"),
      this.request<Array<Record<string, unknown>>>("/kg_edges?limit=600"),
      this.request<KnowledgeNoteRecord[]>("/knowledge_notes?order=updated_at.desc&limit=150"),
      this.listRecentEvents({ limit: 30 }),
      this.listReconciliationRuns(5),
      this.listRequestLogs(40),
    ]);
    return { nodes, edges, notes, events, reconciliations, requestLogs };
  }
}
