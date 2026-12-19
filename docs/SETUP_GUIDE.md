# Cloud Setup & Deployment Guide

## 1. Prerequisites (100% Free Tier)
- **Cloudflare Workers** account (free tier: 100k requests/day + Cron Triggers)
- **Supabase** project (`context-layer`, Postgres + `pgvector` free tier)
- **Google Gemini API** key (free tier from https://aistudio.google.com/apikey)
- **GitHub** account (`amilawjsr`)

## 2. Deploy the Knowledge Server & Public Canvas

```bash
cd apps/knowledge-server
npx wrangler login
npx wrangler deploy
```

Configure production secrets:

```bash
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put KNOWLEDGE_API_KEY
```

## 3. Connect ALL GitHub Repositories (1-Click GitHub App)
1. Open `https://context-layer-knowledge-server.amilawjsr.workers.dev/`
2. Click **"Create GitHub App for All Repos →"**
3. Install the created private GitHub App on **All repositories**
4. Save the 4 returned secrets (`GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`) via `npx wrangler secret put`.

## 4. Public Web Access & Security Model
- **Public Read-Only Exploration:** `/canvas`, `/api/public/canvas`, `/api/public/logs`, `/api/public/search`, and `/health` are publicly accessible so anyone can explore the live Knowledge Graph, commit feed, and telemetry logs.
- **Authenticated Write & MCP Access:** `/mcp`, `/api/ingest`, `/api/author`, `/api/reconcile`, and `/api/ask` require `Authorization: Bearer <KNOWLEDGE_API_KEY>`.
- **Webhook Security:** `/webhooks/github` verifies `X-Hub-Signature-256` with constant-time HMAC-SHA256 comparison.
