# Context Layer — Antigravity Plugin

Connects Google Antigravity directly to your deployed **Context Layer Knowledge Server** via Streamable HTTP MCP + a dedicated skill.

## Installation

1. Copy this folder to `~/.gemini/config/plugins/context-layer/` (or run `extensions/universal-mcp/install.sh`).
2. Replace `${CONTEXT_LAYER_URL}` and `${CONTEXT_LAYER_API_KEY}` in `mcp_config.json` with your deployed Cloudflare Worker URL and API key.
3. Enable **Context Layer** in Antigravity Customizations / Plugins.
