import * as vscode from "vscode";
import { KnowledgeClient, NoteSummary } from "./client";

class NotesTreeProvider implements vscode.TreeDataProvider<NoteTreeItem> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<NoteTreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly client: KnowledgeClient) {}

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(element: NoteTreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(): Promise<NoteTreeItem[]> {
    try {
      const { notes } = await this.client.listNotes(50);
      return notes.map((n) => new NoteTreeItem(n));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const item = new vscode.TreeItem(`Configure Context Layer (${msg.slice(0, 60)})`);
      item.command = {
        command: "workbench.action.openSettings",
        title: "Open Context Layer Settings",
        arguments: ["contextLayer"],
      };
      return [item as unknown as NoteTreeItem];
    }
  }
}

class NoteTreeItem extends vscode.TreeItem {
  constructor(public readonly note: NoteSummary) {
    super(note.title, vscode.TreeItemCollapsibleState.None);
    this.description = `${note.repo} • ${note.note_type}`;
    this.tooltip = `${note.id}\n${note.summary}`;
    this.command = {
      command: "contextLayer.openNote",
      title: "Open Knowledge Note",
      arguments: [note.id],
    };
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const client = new KnowledgeClient(() => {
    const cfg = vscode.workspace.getConfiguration("contextLayer");
    return {
      serverUrl: cfg.get<string>("serverUrl", ""),
      apiKey: cfg.get<string>("apiKey", ""),
    };
  });

  // 1. Sidebar TreeView
  const treeProvider = new NotesTreeProvider(client);
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider("contextLayerNotes", treeProvider)
  );

  // 2. Commands
  context.subscriptions.push(
    vscode.commands.registerCommand("contextLayer.refreshNotes", () => treeProvider.refresh()),

    vscode.commands.registerCommand("contextLayer.openNote", async (noteId?: string) => {
      try {
        const id =
          noteId ??
          (await vscode.window.showInputBox({
            prompt: "Enter Knowledge Note ID (e.g. my-repo/auth-flow)",
          }));
        if (!id) return;
        const { note } = await client.getNote(id);
        const doc = await vscode.workspace.openTextDocument({
          language: "markdown",
          content: `# ${note.title}\n\n> **Repo:** \`${note.repo}\` | **ID:** \`${note.id}\` | **Updated:** ${note.updated_at}\n\n${note.content}`,
        });
        await vscode.window.showTextDocument(doc, { preview: true });
      } catch (err) {
        vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
      }
    }),

    vscode.commands.registerCommand("contextLayer.search", async () => {
      const query = await vscode.window.showInputBox({
        prompt: "Search your personal GitHub Context Layer",
        placeHolder: "e.g. authentication flow, Cloudflare worker webhook, pgvector...",
      });
      if (!query) return;
      try {
        const { results } = await client.search(query);
        if (results.length === 0) {
          vscode.window.showInformationMessage("No matching knowledge notes found.");
          return;
        }
        const picked = await vscode.window.showQuickPick(
          results.map((r) => ({
            label: r.title,
            description: `${r.repo} (${r.note_type})`,
            detail: r.summary,
            noteId: r.note_id,
          })),
          { placeHolder: `Top ${results.length} Context Layer matches` }
        );
        if (picked) {
          await vscode.commands.executeCommand("contextLayer.openNote", picked.noteId);
        }
      } catch (err) {
        vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
      }
    }),

    vscode.commands.registerCommand("contextLayer.triggerReconcile", async () => {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "Running Context Layer Reconciliation..." },
        async () => {
          try {
            const res = await client.reconcile();
            vscode.window.showInformationMessage(
              `Reconciliation complete: ${JSON.stringify(res.report).slice(0, 180)}`
            );
            treeProvider.refresh();
          } catch (err) {
            vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
          }
        }
      );
    })
  );

  // 3. GitHub Copilot Chat Participant (@context)
  if (vscode.chat?.createChatParticipant) {
    const participant = vscode.chat.createChatParticipant(
      "context-layer.participant",
      async (request, _chatContext, stream) => {
        try {
          if (request.command === "graph") {
            const graph = await client.exploreGraph(request.prompt || "repo:", 2);
            stream.markdown(`### Knowledge Graph for \`${request.prompt}\`\n\n`);
            stream.markdown(`**Nodes (${graph.nodes.length}):**\n`);
            for (const n of graph.nodes.slice(0, 20)) {
              stream.markdown(`- \`${n.id}\` (${n.node_type}, hop ${n.depth}) — ${n.label}\n`);
            }
            stream.markdown(`\n**Edges (${graph.edges.length}):**\n`);
            for (const e of graph.edges.slice(0, 25)) {
              stream.markdown(`- \`${e.source_id}\` —**${e.relation}**→ \`${e.target_id}\`\n`);
            }
            return;
          }

          if (request.command === "activity") {
            const { events } = await client.activity(15);
            stream.markdown("### Recent GitHub Context Layer Activity\n\n");
            for (const ev of events) {
              const pr = ev.knowledge_pr_url ? ` — [Knowledge PR](${ev.knowledge_pr_url})` : "";
              stream.markdown(`- **${ev.repo}** (\`${ev.event_type}\`) → \`${ev.status}\`${pr}\n`);
            }
            return;
          }

          if (request.command === "search") {
            const { results } = await client.search(request.prompt);
            stream.markdown(`### Top Matches for "${request.prompt}"\n\n`);
            for (const r of results) {
              stream.markdown(`- **${r.title}** (\`${r.note_id}\` • ${r.repo})\n  ${r.summary}\n`);
            }
            return;
          }

          // Default: Grounded GraphRAG answer
          const res = await client.ask(request.prompt);
          stream.markdown(res.answer);
          if (res.sources.length > 0) {
            stream.markdown("\n\n---\n**Sources:**\n");
            for (const s of res.sources) {
              stream.markdown(`- \`${s.note_id}\` — ${s.title} (${s.repo})\n`);
            }
          }
        } catch (err) {
          stream.markdown(`**Context Layer Error:** ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    );
    context.subscriptions.push(participant);
  }

  // 4. Copilot Agent Mode Language Model Tool
  if (vscode.lm?.registerTool) {
    const tool = vscode.lm.registerTool<{ query: string; repo?: string }>("contextLayer_search", {
      async invoke(options) {
        const res = await client.search(options.input.query, options.input.repo, 8);
        return new vscode.LanguageModelToolResult([
          new vscode.LanguageModelTextPart(JSON.stringify(res.results, null, 2)),
        ]);
      },
    });
    context.subscriptions.push(tool);
  }
}

export function deactivate(): void {}
