import { logJson, slugify } from "../config";
import { GeminiClient } from "../services/gemini";
import { GitHubClient } from "../services/github";
import { chunkMarkdownNote, parseKnowledgeNote } from "../services/markdown";
import { SupabaseStore } from "../services/supabase";
import type { Env } from "../types";

export interface IngestResult {
  filePath: string;
  noteId?: string;
  status: "ingested" | "unchanged" | "deleted" | "skipped";
  chunksCount?: number;
  nodesCount?: number;
  edgesCount?: number;
}

/**
 * Ingests a single Markdown knowledge note (by raw content) into Supabase:
 * 1. Parses YAML frontmatter, body, and [[wikilinks]]
 * 2. Skips if content_hash matches stored hash (unless force=true)
 * 3. Upserts `knowledge_notes`
 * 4. Chunks markdown and generates 768-dim Gemini embeddings -> `knowledge_chunks`
 * 5. Upserts graph nodes (`kg_nodes`) and typed directed edges (`kg_edges`)
 */
export async function ingestRawKnowledgeNote(
  env: Env,
  filePath: string,
  rawContent: string,
  options: { force?: boolean } = {}
): Promise<IngestResult> {
  if (!filePath.endsWith(".md") || !filePath.startsWith("notes/")) {
    return { filePath, status: "skipped" };
  }

  const store = new SupabaseStore(env);
  const gemini = new GeminiClient(env);
  const parsed = await parseKnowledgeNote(filePath, rawContent);
  const { frontmatter: fm, body, wikilinks, contentHash } = parsed;

  if (!options.force) {
    const existing = await store.getNoteById(fm.id);
    if (existing && existing.content_hash === contentHash) {
      return { filePath, noteId: fm.id, status: "unchanged" };
    }
  }

  // 1. Upsert note record
  await store.upsertNote({
    id: fm.id,
    repo: fm.repo,
    file_path: filePath,
    title: fm.title,
    note_type: fm.type,
    summary: fm.summary,
    content: body,
    tags: fm.tags,
    source_commits: fm.source_commits,
    source_prs: fm.source_prs,
    source_files: fm.source_files,
    content_hash: contentHash,
    confidence: fm.confidence,
    updated_at: fm.updated_at || new Date().toISOString(),
  });

  // 2. Chunk & embed with Gemini
  const chunks = chunkMarkdownNote(fm.title, fm.repo, fm.summary, body);
  const embeddedChunks: Array<{
    chunk_index: number;
    heading: string;
    content: string;
    embedding: number[];
  }> = [];

  for (const chunk of chunks) {
    const embedding = await gemini.embedText(chunk.content, "RETRIEVAL_DOCUMENT");
    embeddedChunks.push({
      chunk_index: chunk.chunkIndex,
      heading: chunk.heading,
      content: chunk.content,
      embedding,
    });
  }
  await store.replaceChunks(fm.id, embeddedChunks);

  // 3. Build Knowledge Graph nodes & edges
  const repoNodeId = `repo:${fm.repo}`;
  const noteNodeId = `note:${fm.id}`;

  const nodes: Array<{
    id: string;
    node_type: string;
    label: string;
    repo?: string | null;
    note_id?: string | null;
    metadata?: Record<string, unknown>;
  }> = [
    {
      id: repoNodeId,
      node_type: "repo",
      label: fm.repo,
      repo: fm.repo,
      note_id: null,
      metadata: {},
    },
    {
      id: noteNodeId,
      node_type: "note",
      label: fm.title,
      repo: fm.repo,
      note_id: fm.id,
      metadata: { type: fm.type, tags: fm.tags, file_path: filePath },
    },
  ];

  const edges: Array<{
    source_id: string;
    target_id: string;
    relation: string;
    weight?: number;
  }> = [
    {
      source_id: noteNodeId,
      target_id: repoNodeId,
      relation: "BELONGS_TO",
      weight: 1.0,
    },
  ];

  // Add entities from frontmatter
  for (const ent of fm.entities) {
    const entNodeId = `entity:${slugify(ent.id || ent.label)}`;
    nodes.push({
      id: entNodeId,
      node_type: ent.type || "concept",
      label: ent.label,
      repo: fm.repo,
      note_id: null,
      metadata: {},
    });
    edges.push({
      source_id: noteNodeId,
      target_id: entNodeId,
      relation: "USES",
      weight: 0.9,
    });
  }

  // Add explicit frontmatter relations
  for (const rel of fm.relations) {
    const targetId = rel.target.includes(":") ? rel.target : `note:${rel.target}`;
    const targetType = targetId.startsWith("entity:")
      ? "concept"
      : targetId.startsWith("repo:")
      ? "repo"
      : "note";
    const targetLabel = targetId.split(":").slice(1).join(":") || targetId;
    nodes.push({
      id: targetId,
      node_type: targetType,
      label: targetLabel,
      repo: targetType === "repo" ? targetLabel : fm.repo,
      note_id: targetType === "note" ? targetLabel : null,
      metadata: {},
    });
    edges.push({
      source_id: noteNodeId,
      target_id: targetId,
      relation: rel.relation || "RELATES_TO",
      weight: 1.0,
    });
  }

  // Add [[wikilinks]] as LINKS_TO edges
  for (const link of wikilinks) {
    const cleanTarget = link.replace(/^notes\//, "").replace(/\.md$/i, "");
    const targetNodeId = `note:${cleanTarget}`;
    nodes.push({
      id: targetNodeId,
      node_type: "note",
      label: cleanTarget,
      repo: null,
      note_id: null,
      metadata: { placeholder: true },
    });
    edges.push({
      source_id: noteNodeId,
      target_id: targetNodeId,
      relation: "LINKS_TO",
      weight: 0.85,
    });
  }

  await store.upsertGraphNodes(nodes);
  await store.replaceNoteEdges(fm.id, edges);

  logJson("info", "ingestion.note_ingested", {
    noteId: fm.id,
    filePath,
    chunksCount: embeddedChunks.length,
    nodesCount: nodes.length,
    edgesCount: edges.length,
  });

  return {
    filePath,
    noteId: fm.id,
    status: "ingested",
    chunksCount: embeddedChunks.length,
    nodesCount: nodes.length,
    edgesCount: edges.length,
  };
}

/**
 * Fetches changed/added/removed files from knowledge-repo and ingests them into Supabase.
 */
export async function runIngestionAgentForPaths(
  env: Env,
  params: {
    addedOrModified: string[];
    removed?: string[];
    ref?: string;
    force?: boolean;
  }
): Promise<IngestResult[]> {
  const github = new GitHubClient(env);
  const store = new SupabaseStore(env);
  const results: IngestResult[] = [];

  for (const filePath of params.removed ?? []) {
    if (filePath.startsWith("notes/") && filePath.endsWith(".md")) {
      await store.deleteNoteByPath(filePath);
      results.push({ filePath, status: "deleted" });
    }
  }

  const uniquePaths = [...new Set(params.addedOrModified)].filter(
    (p) => p.startsWith("notes/") && p.endsWith(".md")
  );

  for (const filePath of uniquePaths) {
    const file = await github.getFileContent(env.KNOWLEDGE_REPO, filePath, params.ref);
    if (!file) {
      results.push({ filePath, status: "skipped" });
      continue;
    }
    const res = await ingestRawKnowledgeNote(env, filePath, file.content, {
      force: params.force,
    });
    results.push(res);
  }

  return results;
}
