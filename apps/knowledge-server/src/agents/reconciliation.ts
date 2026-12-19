import { logJson, sha256Hex } from "../config";
import { GitHubClient } from "../services/github";
import { SupabaseStore } from "../services/supabase";
import type { Env } from "../types";
import { runAuthoringAgent } from "./authoring";
import { ingestRawKnowledgeNote } from "./ingestion";

export interface ReconciliationReport {
  reposChecked: number;
  notesChecked: number;
  discrepanciesFound: number;
  discrepanciesFixed: number;
  reingestedNotes: string[];
  deletedOrphanNotes: string[];
  reposNeedingOverview: string[];
  openedOverviewPrs: string[];
  errors: string[];
}

/**
 * Nightly Validation / Reconciliation Agent:
 * 1. Syncs knowledge-repo <-> Supabase Graph+Vector DB (re-ingests missing/drifted notes, deletes orphans).
 * 2. Scans all repos in GITHUB_OWNER to detect new repos missing an overview note and opens Authoring PRs (capped per run).
 * 3. Keeps Supabase free-tier active daily & writes an audit row to `reconciliation_runs`.
 */
export async function runReconciliationAgent(
  env: Env,
  options: { maxNewRepoPrs?: number; dryRun?: boolean } = {}
): Promise<ReconciliationReport> {
  const github = new GitHubClient(env);
  const store = new SupabaseStore(env);
  const maxNewRepoPrs = options.maxNewRepoPrs ?? 2;
  const dryRun = options.dryRun ?? false;

  const report: ReconciliationReport = {
    reposChecked: 0,
    notesChecked: 0,
    discrepanciesFound: 0,
    discrepanciesFixed: 0,
    reingestedNotes: [],
    deletedOrphanNotes: [],
    reposNeedingOverview: [],
    openedOverviewPrs: [],
    errors: [],
  };

  try {
    // Phase 1: Reconcile knowledge-repo <-> Supabase
    const defaultBranch = await github.getDefaultBranch(env.KNOWLEDGE_REPO);
    const repoFiles = await github.listMarkdownFilesInRepo(env.KNOWLEDGE_REPO, defaultBranch);
    const dbNotes = await store.listAllNoteHashes();
    const dbByPath = new Map(dbNotes.map((n) => [n.file_path, n]));
    const repoPathSet = new Set(repoFiles.map((f) => f.path));

    report.notesChecked = repoFiles.length;

    // 1a. Detect missing or modified notes in knowledge-repo
    for (const file of repoFiles) {
      try {
        const fetched = await github.getFileContent(env.KNOWLEDGE_REPO, file.path, defaultBranch);
        if (!fetched) continue;
        const hash = await sha256Hex(fetched.content);
        const existing = dbByPath.get(file.path);
        if (!existing || existing.content_hash !== hash) {
          report.discrepanciesFound++;
          if (!dryRun) {
            await ingestRawKnowledgeNote(env, file.path, fetched.content, { force: true });
            report.discrepanciesFixed++;
            report.reingestedNotes.push(file.path);
          }
        }
      } catch (err) {
        report.errors.push(`Ingest ${file.path}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 1b. Detect orphan DB records whose file no longer exists in knowledge-repo
    for (const dbNote of dbNotes) {
      if (!repoPathSet.has(dbNote.file_path)) {
        report.discrepanciesFound++;
        if (!dryRun) {
          await store.deleteNoteByPath(dbNote.file_path);
          report.discrepanciesFixed++;
          report.deletedOrphanNotes.push(dbNote.file_path);
        }
      }
    }

    // Phase 2: Reconcile user's GitHub repos <-> knowledge-repo coverage
    const userRepos = await github.listUserRepos(env.GITHUB_OWNER);
    const coveredRepos = new Set(dbNotes.map((n) => n.repo.toLowerCase()));
    let prsOpened = 0;

    for (const repo of userRepos) {
      if (repo.full_name.toLowerCase() === env.KNOWLEDGE_REPO.toLowerCase()) continue;
      report.reposChecked++;

      if (!coveredRepos.has(repo.full_name.toLowerCase())) {
        report.discrepanciesFound++;
        report.reposNeedingOverview.push(repo.full_name);

        if (!dryRun && prsOpened < maxNewRepoPrs) {
          try {
            const res = await runAuthoringAgent(env, {
              deliveryId: `reconcile-${Date.now()}-${prsOpened}`,
              eventType: "manual_sync",
              repo: repo.full_name,
              ref: repo.default_branch,
              title: `Initial repository overview: ${repo.full_name}`,
              description: repo.description ?? `Automated discovery of repository ${repo.full_name} (${repo.language ?? "unknown language"}).`,
            });
            if (res.status === "pr_opened" && res.prUrl) {
              report.openedOverviewPrs.push(res.prUrl);
              report.discrepanciesFixed++;
              prsOpened++;
            }
          } catch (err) {
            report.errors.push(`Author ${repo.full_name}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
    }

    await store.recordReconciliationRun({
      status: report.errors.length > 0 ? "completed_with_warnings" : "completed",
      completed_at: new Date().toISOString(),
      repos_checked: report.reposChecked,
      notes_checked: report.notesChecked,
      discrepancies_found: report.discrepanciesFound,
      discrepancies_fixed: report.discrepanciesFixed,
      report: report as unknown as Record<string, unknown>,
    });

    logJson("info", "reconciliation.completed", {
      reposChecked: report.reposChecked,
      notesChecked: report.notesChecked,
      discrepanciesFound: report.discrepanciesFound,
      discrepanciesFixed: report.discrepanciesFixed,
    });

    return report;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    report.errors.push(message);
    await store.recordReconciliationRun({
      status: "failed",
      completed_at: new Date().toISOString(),
      repos_checked: report.reposChecked,
      notes_checked: report.notesChecked,
      discrepancies_found: report.discrepanciesFound,
      discrepancies_fixed: report.discrepanciesFixed,
      report: report as unknown as Record<string, unknown>,
    });
    logJson("error", "reconciliation.failed", { error: message });
    throw err;
  }
}
