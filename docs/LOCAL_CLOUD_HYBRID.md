# Local-to-Cloud Hybrid Usage Guide

Want to run the Visual Knowledge Canvas or IDE plugins **locally on your machine** while connecting to the **hosted Cloud Knowledge Server**? Download the pre-packaged release bundle from GitHub Releases!

## 1. Download a Release Archive

From [GitHub Releases](https://github.com/amilawjsr/context-layer/releases):
- **macOS / Linux:** `context-layer-local-v1.0.0.tar.gz`
- **Windows / Cross-Platform:** `context-layer-local-v1.0.0.zip`

Extract it:
```bash
tar -xzf context-layer-local-v1.0.0.tar.gz
cd context-layer-local-v1.0.0
```

## 2. Run the Visual Knowledge Canvas Locally (Connected to Cloud)

```bash
./start-canvas.sh
# Opens at http://localhost:8788/
```

Click **`⚙ Connect`** in the top-right bar and enter your Cloud Knowledge Server URL (`https://context-layer-knowledge-server.amilawjsr.workers.dev`) and optional Bearer API key (for write operations like `+ Atomic Note` and `↻ Run Nightly Reconcile`).

## 3. Connect Your IDEs & AI Agents to the Cloud Server

```bash
./extensions/universal-mcp/install.sh \
  "https://context-layer-knowledge-server.amilawjsr.workers.dev" \
  "<YOUR_KNOWLEDGE_API_KEY>"
```

This automatically wires:
- **Google Antigravity** (`~/.gemini/config/plugins/context-layer/`)
- **Claude Code** (`claude mcp add --transport http context-layer ...`)
- **OpenAI Codex CLI** (`~/.codex/config.toml`)
- **Cursor** (`~/.cursor/mcp.json`)

For **VS Code + GitHub Copilot**, open `extensions/vscode-context-layer` in VS Code or package it with `npx @vscode/vsce package` and configure `contextLayer.serverUrl` and `contextLayer.apiKey` in Settings.
