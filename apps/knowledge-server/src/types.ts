export interface Env {
  // Public config vars (wrangler.jsonc)
  GITHUB_OWNER: string;
  KNOWLEDGE_REPO: string;
  GEMINI_MODEL: string;
  GEMINI_EMBEDDING_MODEL: string;
  MAX_NOTE_LINES: string;
  AUTO_MERGE_KNOWLEDGE_PRS: string;

  // Secrets (set via `wrangler secret put`)
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  GEMINI_API_KEY: string;
  KNOWLEDGE_API_KEY: string;
  GITHUB_WEBHOOK_SECRET?: string;

  // GitHub auth: either PAT (`GITHUB_TOKEN`) or GitHub App credentials
  GITHUB_TOKEN?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_APP_INSTALLATION_ID?: string;
}

export type NoteType =
  | "architecture"
  | "feature"
  | "bugfix"
  | "decision"
  | "pattern"
  | "repo_overview"
  | "api"
  | "concept";

export type EdgeRelation =
  | "BELONGS_TO"
  | "LINKS_TO"
  | "DEPENDS_ON"
  | "IMPLEMENTS"
  | "MODIFIES"
  | "RELATES_TO"
  | "SUPERSEDES"
  | "USES";

export interface NoteFrontmatter {
  id: string;
  title: string;
  repo: string;
  type: NoteType;
  summary: string;
  tags: string[];
  entities: Array<{
    id: string;
    label: string;
    type: "concept" | "module" | "service" | "technology" | "decision";
  }>;
  relations: Array<{
    target: string;
    relation: EdgeRelation;
  }>;
  source_commits: string[];
  source_prs: string[];
  source_files: string[];
  confidence: number;
  updated_at: string;
}

export interface ParsedKnowledgeNote {
  frontmatter: NoteFrontmatter;
  body: string;
  rawContent: string;
  filePath: string;
  wikilinks: string[];
  contentHash: string;
}

export interface KnowledgeNoteRecord {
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
  created_at: string;
  updated_at: string;
}

export interface HybridSearchResult {
  note_id: string;
  repo: string;
  file_path: string;
  title: string;
  note_type: string;
  summary: string;
  tags: string[];
  matched_snippet: string;
  rrf_score: number;
  vector_similarity: number;
  updated_at: string;
  related_nodes: Array<{
    id: string;
    label: string;
    node_type: string;
    relation: string;
    direction: "incoming" | "outgoing";
  }>;
}

export interface GraphSubgraph {
  nodes: Array<{
    id: string;
    node_type: string;
    label: string;
    repo: string | null;
    note_id: string | null;
    depth: number;
    metadata: Record<string, unknown>;
  }>;
  edges: Array<{
    source_id: string;
    target_id: string;
    relation: string;
    weight: number;
    note_id: string | null;
  }>;
}

export interface GitHubEventContext {
  deliveryId: string;
  eventType: "push" | "pull_request" | "repository" | "release" | "manual_sync";
  repo: string;
  ref?: string;
  commitSha?: string;
  prNumber?: number;
  title?: string;
  description?: string;
  author?: string;
  commits?: Array<{
    sha: string;
    message: string;
    added: string[];
    modified: string[];
    removed: string[];
  }>;
}
