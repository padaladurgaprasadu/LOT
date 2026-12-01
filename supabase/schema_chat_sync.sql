-- ============================================================================
-- LOT AI Cross-Device Cloud Sync Schema (Supabase Postgres + Realtime + RLS)
-- Recommended region: ap-south-1 (Mumbai) for lowest latency in India.
-- Run this in your Supabase SQL Editor.
-- ============================================================================

-- 1. Single-document session snapshots (used by Next.js local-first cloudSync)
create table if not exists public.lot_chat_sessions (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'New Chat',
  messages jsonb not null default '[]'::jsonb,
  rolling_summary text not null default '',
  updated_at bigint not null
);

create index if not exists idx_lot_chat_sessions_user_updated
  on public.lot_chat_sessions (user_id, updated_at desc);

alter table public.lot_chat_sessions enable row level security;

do $$ begin
  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'lot_chat_sessions' and policyname = 'Users manage own LOT chats'
  ) then
    create policy "Users manage own LOT chats"
      on public.lot_chat_sessions
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;
end $$;

-- 2. Normalized Threads & Messages tables (used by lotSyncClient.ts & Rust axum sqlx backend)
create table if not exists public.threads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'New Chat',
  mode text not null default 'everyday',
  updated_at timestamptz not null default now()
);

create index if not exists idx_threads_user_updated
  on public.threads (user_id, updated_at desc);

alter table public.threads enable row level security;

do $$ begin
  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'threads' and policyname = 'Users manage own threads'
  ) then
    create policy "Users manage own threads"
      on public.threads
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;
end $$;

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.threads(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null,
  content text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_messages_thread_created
  on public.messages (thread_id, created_at asc);

alter table public.messages enable row level security;

do $$ begin
  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'messages' and policyname = 'Users manage own messages'
  ) then
    create policy "Users manage own messages"
      on public.messages
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;
end $$;

-- 3. Enable Realtime WebSocket broadcast for live cross-device sync (Phone <-> Laptop)
do $$ begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'lot_chat_sessions'
  ) then
    alter publication supabase_realtime add table public.lot_chat_sessions;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'threads'
  ) then
    alter publication supabase_realtime add table public.threads;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages'
  ) then
    alter publication supabase_realtime add table public.messages;
  end if;
end $$;

-- 4. Grant table CRUD privileges to authenticated & service_role (RLS enforces auth.uid() = user_id)
grant select, insert, update, delete on table public.lot_chat_sessions to authenticated, service_role;
grant select, insert, update, delete on table public.threads to authenticated, service_role;
grant select, insert, update, delete on table public.messages to authenticated, service_role;

-- 5. Include full old rows in WAL so cross-device Realtime DELETE filters (`user_id=eq.<id>`) fire reliably
alter table public.lot_chat_sessions replica identity full;
alter table public.threads replica identity full;
alter table public.messages replica identity full;
