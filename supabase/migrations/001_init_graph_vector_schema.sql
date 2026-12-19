-- Context Layer Graph + Vector + Full-Text Search Schema (Supabase Postgres + pgvector)
-- Applied to project: context-layer (kywhcdvqpbtuyjjjgutr)

create extension if not exists vector with schema extensions;

create table if not exists public.knowledge_notes (
  id text primary key,
  repo text not null,
  file_path text not null unique,
  title text not null,
  note_type text not null default 'concept',
  summary text not null default '',
  content text not null,
  tags text[] not null default '{}',
  source_commits text[] not null default '{}',
  source_prs text[] not null default '{}',
  source_files text[] not null default '{}',
  content_hash text not null,
  confidence real not null default 1.0,
  fts tsvector generated always as (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(repo, '') || ' ' || coalesce(summary, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(content, '')), 'C')
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.knowledge_chunks (
  id uuid primary key default gen_random_uuid(),
  note_id text not null references public.knowledge_notes(id) on delete cascade,
  chunk_index integer not null,
  heading text not null default '',
  content text not null,
  embedding extensions.vector(768),
  created_at timestamptz not null default now(),
  unique (note_id, chunk_index)
);

create table if not exists public.kg_nodes (
  id text primary key,
  node_type text not null,
  label text not null,
  repo text,
  note_id text references public.knowledge_notes(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.kg_edges (
  id uuid primary key default gen_random_uuid(),
  source_id text not null references public.kg_nodes(id) on delete cascade,
  target_id text not null references public.kg_nodes(id) on delete cascade,
  relation text not null,
  weight real not null default 1.0,
  note_id text references public.knowledge_notes(id) on delete cascade,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (source_id, target_id, relation, note_id)
);

create table if not exists public.github_events (
  delivery_id text primary key,
  event_type text not null,
  repo text not null,
  ref text,
  commit_sha text,
  pr_number integer,
  status text not null default 'received',
  knowledge_pr_url text,
  error_message text,
  payload_summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);

create table if not exists public.reconciliation_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  status text not null default 'running',
  repos_checked integer not null default 0,
  notes_checked integer not null default 0,
  discrepancies_found integer not null default 0,
  discrepancies_fixed integer not null default 0,
  report jsonb not null default '{}'::jsonb
);
