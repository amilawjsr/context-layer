export interface KnowledgeServerConfig {
  serverUrl: string;
  apiKey: string;
}

export interface SearchHit {
  note_id: string;
  repo: string;
  file_path: string;
  title: string;
  note_type: string;
  summary: string;
  matched_snippet: string;
  rrf_score: number;
  related_nodes: Array<{ id: string; label: string; relation: string; direction: string }>;
}

export interface NoteSummary {
  id: string;
  repo: string;
  title: string;
  note_type: string;
  summary: string;
  updated_at: string;
}

export class KnowledgeClient {
  constructor(private readonly getConfig: () => KnowledgeServerConfig) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const { serverUrl, apiKey } = this.getConfig();
    if (!serverUrl || !apiKey) {
      throw new Error(
        "Configure `contextLayer.serverUrl` and `contextLayer.apiKey` in VS Code Settings first."
      );
    }
    const base = serverUrl.replace(/\/+$/, "");
    const res = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (!res.ok) {
      throw new Error(`Knowledge Server error (${res.status}): ${await res.text()}`);
    }
    return (await res.json()) as T;
  }

  search(query: string, repo?: string, limit = 8): Promise<{ results: SearchHit[] }> {
    return this.request("/api/search", {
      method: "POST",
      body: JSON.stringify({ query, repo, limit }),
    });
  }

  ask(question: string, repo?: string): Promise<{ answer: string; sources: Array<{ note_id: string; repo: string; title: string }> }> {
    return this.request("/api/ask", {
      method: "POST",
      body: JSON.stringify({ question, repo }),
    });
  }

  listNotes(limit = 50): Promise<{ notes: NoteSummary[] }> {
    return this.request(`/api/notes?limit=${limit}`);
  }

  getNote(noteId: string): Promise<{ note: { id: string; title: string; repo: string; content: string; updated_at: string }; graph: { nodes: unknown[]; edges: unknown[] } }> {
    return this.request(`/api/notes/${encodeURIComponent(noteId)}`);
  }

  exploreGraph(query: string, hops = 2): Promise<{ nodes: Array<{ id: string; label: string; node_type: string; depth: number }>; edges: Array<{ source_id: string; target_id: string; relation: string }> }> {
    return this.request(`/api/graph?q=${encodeURIComponent(query)}&hops=${hops}`);
  }

  activity(limit = 15): Promise<{ events: Array<{ event_type: string; repo: string; status: string; knowledge_pr_url?: string; created_at: string }> }> {
    return this.request(`/api/activity?limit=${limit}`);
  }

  reconcile(): Promise<{ ok: boolean; report: Record<string, unknown> }> {
    return this.request("/api/reconcile", { method: "POST", body: JSON.stringify({}) });
  }
}
