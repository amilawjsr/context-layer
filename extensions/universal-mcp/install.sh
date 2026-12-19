#!/usr/bin/env bash
set -euo pipefail

# Universal Context Layer Installer for:
# - Google Antigravity Plugin (~/.gemini/config/plugins/context-layer)
# - Claude Code (claude mcp add)
# - Cursor (~/.cursor/mcp.json)
# - OpenAI Codex CLI (~/.codex/config.toml)
# - VS Code workspace MCP (.vscode/mcp.json)

SERVER_URL="${1:-${CONTEXT_LAYER_URL:-}}"
API_KEY="${2:-${CONTEXT_LAYER_API_KEY:-}}"

if [[ -z "$SERVER_URL" || -z "$API_KEY" ]]; then
  echo "Usage: ./install.sh <KNOWLEDGE_SERVER_URL> <KNOWLEDGE_API_KEY>"
  echo "Example: ./install.sh https://context-layer-knowledge-server.your-account.workers.dev your-secret-key"
  exit 1
fi

SERVER_URL="${SERVER_URL%/}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

echo "==> Installing Context Layer for Server: $SERVER_URL"

# 1. Antigravity Plugin
AGY_PLUGIN_DIR="$HOME/.gemini/config/plugins/context-layer"
mkdir -p "$AGY_PLUGIN_DIR/skills/context-layer" "$AGY_PLUGIN_DIR/assets"
cp "$REPO_ROOT/plugins/antigravity-context-layer/plugin.json" "$AGY_PLUGIN_DIR/plugin.json"
cp "$REPO_ROOT/plugins/antigravity-context-layer/README.md" "$AGY_PLUGIN_DIR/README.md"
cp "$REPO_ROOT/plugins/antigravity-context-layer/assets/logo.svg" "$AGY_PLUGIN_DIR/assets/logo.svg"
cp "$REPO_ROOT/plugins/antigravity-context-layer/skills/context-layer/SKILL.md" "$AGY_PLUGIN_DIR/skills/context-layer/SKILL.md"

cat > "$AGY_PLUGIN_DIR/mcp_config.json" <<EOF
{
  "mcpServers": {
    "context-layer-knowledge": {
      "serverUrl": "${SERVER_URL}/mcp",
      "headers": {
        "Authorization": "Bearer ${API_KEY}"
      }
    }
  }
}
EOF
echo "✓ Installed Antigravity plugin at $AGY_PLUGIN_DIR"

# 2. Claude Code (if installed)
if command -v claude >/dev/null 2>&1; then
  claude mcp add --transport http context-layer "${SERVER_URL}/mcp" \
    --header "Authorization: Bearer ${API_KEY}" || true
  echo "✓ Configured Claude Code MCP"
else
  echo "• Claude Code CLI not found (skipping). To add later:"
  echo "  claude mcp add --transport http context-layer ${SERVER_URL}/mcp --header \"Authorization: Bearer ${API_KEY}\""
fi

# 3. OpenAI Codex CLI (~/.codex/config.toml)
mkdir -p "$HOME/.codex"
CODEX_CFG="$HOME/.codex/config.toml"
if ! grep -q '\[mcp_servers.context_layer\]' "$CODEX_CFG" 2>/dev/null; then
  cat >> "$CODEX_CFG" <<EOF

[mcp_servers.context_layer]
url = "${SERVER_URL}/mcp"
bearer_token_env_var = "CONTEXT_LAYER_API_KEY"
EOF
  echo "✓ Added [mcp_servers.context_layer] to $CODEX_CFG (export CONTEXT_LAYER_API_KEY in your shell)"
else
  echo "• Codex config already has context_layer entry"
fi

# 4. Cursor (~/.cursor/mcp.json)
mkdir -p "$HOME/.cursor"
CURSOR_CFG="$HOME/.cursor/mcp.json"
if [[ ! -f "$CURSOR_CFG" ]]; then
  cat > "$CURSOR_CFG" <<EOF
{
  "mcpServers": {
    "context-layer": {
      "url": "${SERVER_URL}/mcp",
      "headers": {
        "Authorization": "Bearer ${API_KEY}"
      }
    }
  }
}
EOF
  echo "✓ Created Cursor MCP config at $CURSOR_CFG"
else
  echo "• $CURSOR_CFG already exists — add 'context-layer' pointing to ${SERVER_URL}/mcp"
fi

echo ""
echo "Done! All detected IDEs/agents are now wired to your Context Layer Knowledge Server."
