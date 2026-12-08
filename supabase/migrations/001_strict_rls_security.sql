-- LOT AI — Strict Supabase PostgreSQL + pgvector Security Migration
-- Run once in Supabase Dashboard -> SQL Editor.
-- Compatible with supabase/schema.sql and supabase/schema_chat_sync.sql.
-- Safe & idempotent: adds strict FORCE RLS, WITH CHECK isolation, and revokes anon access.

CREATE EXTENSION IF NOT EXISTS vector;

-- 1. Ensure Core Tables Exist With Strict Ownership & Constraints
CREATE TABLE IF NOT EXISTS public.lot_chat_sessions (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'New Chat',
  messages JSONB NOT NULL DEFAULT '[]'::jsonb,
  rolling_summary TEXT NOT NULL DEFAULT '',
  updated_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM now()) * 1000)::bigint
);

CREATE TABLE IF NOT EXISTS public.threads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'New Chat',
  mode TEXT NOT NULL DEFAULT 'everyday',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id UUID NOT NULL REFERENCES public.threads(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.vector_documents (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  embedding VECTOR(1024) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT,
  email TEXT,
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.conversations (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'New Chat',
  model_id TEXT NOT NULL DEFAULT '',
  messages JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.projects (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  color TEXT DEFAULT '#ffffff',
  custom_instructions TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.scheduled_tasks (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  cron_expression TEXT NOT NULL,
  enabled BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Enable & Force RLS Everywhere and Revoke Anonymous Public Access
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'lot_chat_sessions',
    'threads',
    'messages',
    'vector_documents',
    'profiles',
    'conversations',
    'projects',
    'scheduled_tasks'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated, service_role', tbl);
  END LOOP;
END $$;

GRANT USAGE, SELECT ON SEQUENCE public.vector_documents_id_seq TO authenticated, service_role;

-- 3. Strict USING + WITH CHECK Isolation Policies (auth.uid() = user_id)
DROP POLICY IF EXISTS "strict_lot_chat_sessions_own" ON public.lot_chat_sessions;
CREATE POLICY "strict_lot_chat_sessions_own"
  ON public.lot_chat_sessions FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "strict_threads_own" ON public.threads;
CREATE POLICY "strict_threads_own"
  ON public.threads FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "strict_messages_own" ON public.messages;
CREATE POLICY "strict_messages_own"
  ON public.messages FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "strict_vector_documents_own" ON public.vector_documents;
CREATE POLICY "strict_vector_documents_own"
  ON public.vector_documents FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage own profile" ON public.profiles;
DROP POLICY IF EXISTS "strict_profiles_own" ON public.profiles;
CREATE POLICY "strict_profiles_own"
  ON public.profiles FOR ALL TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "Users can manage own conversations" ON public.conversations;
DROP POLICY IF EXISTS "strict_conversations_own" ON public.conversations;
CREATE POLICY "strict_conversations_own"
  ON public.conversations FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage own projects" ON public.projects;
DROP POLICY IF EXISTS "strict_projects_own" ON public.projects;
CREATE POLICY "strict_projects_own"
  ON public.projects FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage own tasks" ON public.scheduled_tasks;
DROP POLICY IF EXISTS "strict_scheduled_tasks_own" ON public.scheduled_tasks;
CREATE POLICY "strict_scheduled_tasks_own"
  ON public.scheduled_tasks FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- 4. Hardened Vector Search RPC (SECURITY INVOKER + clamped limit + zero anon access)
DROP FUNCTION IF EXISTS public.match_vector_documents(VECTOR(1024), DOUBLE PRECISION, INTEGER, UUID);
CREATE OR REPLACE FUNCTION public.match_vector_documents(
  query_embedding VECTOR(1024),
  match_threshold DOUBLE PRECISION DEFAULT 0.25,
  match_count INTEGER DEFAULT 5,
  p_user_id UUID DEFAULT NULL
)
RETURNS TABLE (
  id BIGINT,
  title TEXT,
  content TEXT,
  metadata JSONB,
  similarity DOUBLE PRECISION,
  created_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    vd.id,
    vd.title,
    vd.content,
    vd.metadata,
    1 - (vd.embedding <=> query_embedding) AS similarity,
    vd.created_at
  FROM public.vector_documents vd
  WHERE vd.user_id = auth.uid()
    AND (p_user_id IS NULL OR vd.user_id = p_user_id)
    AND (1 - (vd.embedding <=> query_embedding)) >= match_threshold
  ORDER BY vd.embedding <=> query_embedding
  LIMIT LEAST(GREATEST(match_count, 1), 50);
$$;

REVOKE ALL ON FUNCTION public.match_vector_documents(VECTOR(1024), DOUBLE PRECISION, INTEGER, UUID) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_vector_documents(VECTOR(1024), DOUBLE PRECISION, INTEGER, UUID) TO authenticated, service_role;
