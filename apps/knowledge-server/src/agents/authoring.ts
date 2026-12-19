import { logJson, slugify } from "../config";
import { GeminiClient } from "../services/gemini";
import { GitHubClient } from "../services/github";
import { serializeKnowledgeNote } from "../services/markdown";
import { SupabaseStore } from "../services/supabase";
import type { EdgeRelation, Env, GitHubEventContext, NoteFrontmatter, NoteType } from "../types";

interface AuthoredNoteDraft {
  slug: string;
  title: string;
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
  source_files: string[];
  confidence: number;
  body_markdown: string;
}

interface AuthoringPlanResponse {
  skip: boolean;
  skip_reason?: string;
  pr_title: string;
  pr_summary: string;
  notes: AuthoredNoteDraft[];
}

const AUTHORING_SYSTEM_PROMPT = `You are the Authoring Agent for a developer's personal GitHub Context Layer.
Your job is to distill GitHub activity (commits, pull requests, new repositories, releases) into concise, high-signal ATOMIC KNOWLEDGE NOTES stored in a personal knowledge repository.

Rules:
1. ATOMICITY: Each note must cover ONE clear concept, architecture decision, feature, bugfix, pattern, API contract, or repository overview. Create 1 to 3 notes max per event.
2. CONCISENESS: Each note's markdown body MUST be succinct and stay well under 160 lines (so frontmatter + body is strictly <= 200 lines). Use crisp headings, bullet points, and short code/interface snippets only when essential.
3. NO DUPLICATION: You are given existing notes for this repo. If the change updates an existing topic, reuse that exact slug so we update the existing atomic note rather than creating duplicates.
4. GRAPH CONNECTIVITY:
   - Extract key technical entities (services, modules, concepts, technologies, decisions).
   - Link to related notes using Obsidian-style [[repo-short/note-slug]] wikilinks inside the markdown body AND structured relations in JSON.
5. SIGNAL FILTER: If the event is purely trivial noise (e.g., typo fix, formatting-only change, lockfile bump with no architectural impact), set "skip": true and explain why.
6. Return strictly valid JSON matching the schema:
{
  "skip": boolean,
  "skip_reason": string,
  "pr_title": string,
  "pr_summary": string,
  "notes": [
    {
      "slug": "kebab-case-slug-without-repo-prefix",
      "title": "Clear human title",
      "type": "architecture|feature|bugfix|decision|pattern|repo_overview|api|concept",
      "summary": "1-2 sentence high-density summary for retrieval",
      "tags": ["tag1", "tag2"],
      "entities": [{"id": "kebab-id", "label": "Display Name", "type": "concept|module|service|technology|decision"}],
      "relations": [{"target": "note:repo-short/other-slug OR entity:kebab-id", "relation": "DEPENDS_ON|IMPLEMENTS|MODIFIES|RELATES_TO|SUPERSEDES|USES"}],
      "source_files": ["path/to/file.ts"],
      "confidence": 0.92,
      "body_markdown": "# Title\\n\\n## Context\\n...\\n## Key Details\\n...\\n## Related\\n- [[repo-short/other-note]]"
    }
  ]
}`;

export async function runAuthoringAgent(
  env: Env,
  event: GitHubEventContext
): Promise<{ status: "pr_opened" | "skipped"; prUrl?: string; notesCount: number; reason?: string }> {
  const github = new GitHubClient(env);
  const gemini = new GeminiClient(env);
  const store = new SupabaseStore(env);
  const maxLines = Math.min(Number(env.MAX_NOTE_LINES || 200), 200);
  const repoShort = event.repo.split("/")[1] || slugify(event.repo);

  await store.recordGitHubEvent({
    delivery_id: event.deliveryId,
    event_type: event.eventType,
    repo: event.repo,
    ref: event.ref,
    commit_sha: event.commitSha,
    pr_number: event.prNumber,
    status: "processing",
    payload_summary: {
      title: event.title,
      author: event.author,
      commitsCount: event.commits?.length ?? 0,
    },
  });

  try {
    // 1. Gather repository context & diffs
    const contextParts: string[] = [
      `Event Type: ${event.eventType}`,
      `Repository: ${event.repo}`,
      event.ref ? `Ref: ${event.ref}` : "",
      event.title ? `Title: ${event.title}` : "",
      event.description ? `Description:\n${event.description.slice(0, 2000)}` : "",
    ].filter(Boolean);

    const sourceCommits: string[] = [];
    const sourcePrs: string[] = [];
    if (event.commitSha) sourceCommits.push(event.commitSha.slice(0, 12));
    if (event.prNumber) sourcePrs.push(`#${event.prNumber}`);

    // Fetch diff details based on event type
    if (event.eventType === "pull_request" && event.prNumber) {
      const files = await github.getPullRequestFiles(event.repo, event.prNumber);
      const diffSummary = files
        .slice(0, 15)
        .map(
          (f) =>
            `### ${f.filename} (${f.status}, +${f.additions}/-${f.deletions})\n${(f.patch ?? "").slice(0, 1200)}`
        )
        .join("\n\n");
      contextParts.push(`Changed Files & Diffs:\n${diffSummary}`);
    } else if (event.commitSha) {
      const commit = await github.getCommitDetails(event.repo, event.commitSha);
      contextParts.push(`Commit Message: ${commit.commit.message}`);
      const diffSummary = (commit.files ?? [])
        .slice(0, 15)
        .map(
          (f) =>
            `### ${f.filename} (${f.status}, +${f.additions}/-${f.deletions})\n${(f.patch ?? "").slice(0, 1200)}`
        )
        .join("\n\n");
      contextParts.push(`Changed Files & Diffs:\n${diffSummary}`);
    }

    // Include README if new repository or manual sync
    if (event.eventType === "repository" || event.eventType === "manual_sync") {
      const readme = await github.getFileContent(event.repo, "README.md");
      if (readme?.content) {
        contextParts.push(`Repository README.md:\n${readme.content.slice(0, 4000)}`);
      }
    }

    // 2. Retrieve existing notes for this repo to avoid duplication and enable linking
    const existingNotes = await store.listNotes({ repo: event.repo, limit: 20 });
    const existingSummary =
      existingNotes.length > 0
        ? existingNotes
            .map((n) => `- id: ${n.id} | title: ${n.title} | type: ${n.note_type} | summary: ${n.summary}`)
            .join("\n")
        : "(No existing notes for this repository yet)";

    const userPrompt = `${contextParts.join("\n\n")}\n\n## Existing Knowledge Notes for ${event.repo}\n${existingSummary}\n\nGenerate atomic knowledge notes for this event.`;

    // 3. Call Gemini Authoring Agent
    const plan = await gemini.generateJson<AuthoringPlanResponse>(
      AUTHORING_SYSTEM_PROMPT,
      userPrompt
    );

    if (plan.skip || !plan.notes || plan.notes.length === 0) {
      await store.recordGitHubEvent({
        delivery_id: event.deliveryId,
        event_type: event.eventType,
        repo: event.repo,
        ref: event.ref,
        commit_sha: event.commitSha,
        pr_number: event.prNumber,
        status: "skipped",
        payload_summary: { skip_reason: plan.skip_reason ?? "No significant knowledge delta" },
        processed_at: new Date().toISOString(),
      });
      return { status: "skipped", notesCount: 0, reason: plan.skip_reason };
    }

    // 4. Format atomic notes with YAML frontmatter (<= 200 lines each)
    const nowIso = new Date().toISOString();
    const filesToCommit = plan.notes.slice(0, 3).map((draft) => {
      const cleanSlug = slugify(draft.slug || draft.title).replace(/^notes\//, "");
      const noteId = `${repoShort}/${cleanSlug}`;
      const filePath = `notes/${repoShort}/${cleanSlug}.md`;

      const fm: NoteFrontmatter = {
        id: noteId,
        title: draft.title,
        repo: event.repo,
        type: draft.type || "concept",
        summary: draft.summary,
        tags: (draft.tags || []).slice(0, 8),
        entities: (draft.entities || []).slice(0, 10).map((e) => ({
          id: slugify(e.id || e.label),
          label: e.label,
          type: e.type || "concept",
        })),
        relations: (draft.relations || []).slice(0, 12),
        source_commits: sourceCommits,
        source_prs: sourcePrs,
        source_files: (draft.source_files || []).slice(0, 12),
        confidence: typeof draft.confidence === "number" ? draft.confidence : 0.9,
        updated_at: nowIso,
      };

      const content = serializeKnowledgeNote(fm, draft.body_markdown, maxLines);
      return {
        path: filePath,
        content,
        message: `docs(${repoShort}): author atomic note ${cleanSlug}`,
      };
    });

    // 5. Open Pull Request in knowledge-repo
    const branchName = `author/${slugify(repoShort)}-${event.deliveryId.slice(0, 8)}-${Date.now().toString(36)}`;
    const prTitle = plan.pr_title || `Knowledge update: ${event.repo}`;
    const prBody = [
      `## Automated Knowledge Note PR`,
      "",
      plan.pr_summary || `Generated by the Authoring Agent from \`${event.eventType}\` on \`${event.repo}\`.`,
      "",
      "### Notes Included",
      ...filesToCommit.map((f) => `- \`${f.path}\``),
      "",
      "### Source Event",
      `- **Repo:** \`${event.repo}\``,
      `- **Event:** \`${event.eventType}\``,
      event.commitSha ? `- **Commit:** \`${event.commitSha}\`` : "",
      event.prNumber ? `- **PR:** #${event.prNumber}` : "",
      `- **Delivery ID:** \`${event.deliveryId}\``,
      "",
      "_Merging this PR automatically triggers the Ingestion Agent to update the Supabase Graph+Vector store._",
    ]
      .filter(Boolean)
      .join("\n");

    const prResult = await github.openKnowledgeNotePR({
      knowledgeRepo: env.KNOWLEDGE_REPO,
      branchName,
      prTitle,
      prBody,
      files: filesToCommit,
      autoMerge: env.AUTO_MERGE_KNOWLEDGE_PRS === "true",
    });

    await store.recordGitHubEvent({
      delivery_id: event.deliveryId,
      event_type: event.eventType,
      repo: event.repo,
      ref: event.ref,
      commit_sha: event.commitSha,
      pr_number: event.prNumber,
      status: "pr_opened",
      knowledge_pr_url: prResult.prUrl,
      payload_summary: {
        prNumber: prResult.prNumber,
        merged: prResult.merged,
        files: filesToCommit.map((f) => f.path),
      },
      processed_at: new Date().toISOString(),
    });

    logJson("info", "authoring.pr_opened", {
      repo: event.repo,
      prUrl: prResult.prUrl,
      notesCount: filesToCommit.length,
    });

    return {
      status: "pr_opened",
      prUrl: prResult.prUrl,
      notesCount: filesToCommit.length,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logJson("error", "authoring.failed", { repo: event.repo, deliveryId: event.deliveryId, error: message });
    await store.recordGitHubEvent({
      delivery_id: event.deliveryId,
      event_type: event.eventType,
      repo: event.repo,
      ref: event.ref,
      commit_sha: event.commitSha,
      pr_number: event.prNumber,
      status: "failed",
      error_message: message.slice(0, 1000),
      processed_at: new Date().toISOString(),
    });
    throw err;
  }
}
