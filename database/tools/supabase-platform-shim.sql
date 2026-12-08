-- Copyright (c) 2026 developerasaad
-- All rights reserved.

-- ─────────────────────────────────────────────────────────────────────────────
-- supabase-platform-shim.sql — the minimal Supabase PLATFORM emulation for an
-- isolated local PostgreSQL database.
--
-- Scope: local/isolated integration testing ONLY. On a real Supabase project
-- these objects exist out-of-band (managed platform); the canonical migration
-- chain (database/migrations/) assumes them but never creates them. This shim
-- provides exactly the platform surface the chain touches:
--
--   * roles: anon, authenticated, service_role, supabase_auth_admin
--   * auth schema: auth.users (id, email, email_confirmed_at,
--     raw_user_meta_data), auth.uid(), auth.jwt()
--   * storage schema: storage.buckets (id, name, public),
--     storage.objects (id, bucket_id, name, owner, metadata)
--   * extensions schema: pgcrypto (gen_random_bytes), pg_trgm
--     (similarity, gin_trgm_ops) — the schema the migration runner's
--     search_path expects on Supabase
--
-- The shim is NOT a migration: it is applied OUTSIDE schema_migrations and
-- must run BEFORE the chain (see database/tools/apply.ts usage). It is
-- idempotent and safe to re-run.
--
-- Usage against a dedicated disposable local cluster:
--   psql -h <host> -p <port> -U postgres -f database/tools/supabase-platform-shim.sql
--   printf 'SUPABASE_DB_URL=postgresql://postgres:<pw>@<host>:<port>/postgres\n' \
--     > /tmp/migration.env && chmod 600 /tmp/migration.env
--   bun database/tools/apply.ts --env /tmp/migration.env
--   rm /tmp/migration.env        # remove the environment file afterwards
-- ─────────────────────────────────────────────────────────────────────────────

-- ── Roles (the Supabase platform roles referenced by the chain) ──────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    CREATE ROLE supabase_auth_admin NOLOGIN;
  END IF;
END $$;

-- ── The extensions schema (Supabase installs contrib extensions there) ───────
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA extensions;

-- Supabase grants extensions usage to PUBLIC (every role — including the
-- later-created fusion_app runtime role — may call the contrib functions).
GRANT USAGE ON SCHEMA extensions TO PUBLIC;

-- ── The auth schema (Supabase Auth: goTrue) ──────────────────────────────────
CREATE SCHEMA IF NOT EXISTS auth;

CREATE TABLE IF NOT EXISTS auth.users (
  id                uuid PRIMARY KEY,
  email             text,
  email_confirmed_at timestamptz,
  raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
  created_at        timestamptz DEFAULT now(),
  updated_at        timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_key ON auth.users (email);

CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT coalesce(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb,
                  '{}'::jsonb)
$$;

GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT SELECT ON auth.users TO anon, authenticated, service_role;

-- ── The storage schema (Supabase Storage) ────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS storage;

CREATE TABLE IF NOT EXISTS storage.buckets (
  id         text PRIMARY KEY,
  name       text NOT NULL,
  public     boolean NOT NULL DEFAULT false,
  owner      uuid,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS storage.objects (
  id         uuid PRIMARY KEY,
  bucket_id  text REFERENCES storage.buckets (id),
  name       text,
  owner      uuid,
  metadata   jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;

-- ── The public schema baseline the runner expects ─────────────────────────────
-- (0001+ creates everything else; schema_migrations itself is created by
-- apply.ts before the chain runs.)
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- ── The Supabase platform session defaults ───────────────────────────────────
-- Supabase databases ship with a session search_path in which unqualified
-- contrib-function calls (similarity, gen_random_bytes, …) resolve from
-- the extensions schema; application queries rely on that platform
-- default. The literal '"$user", …' form interacts badly with the
-- postgres.js/pooler layer (it arrives double-quoted), so the shim sets
-- the equivalent effective order directly.
ALTER DATABASE postgres SET search_path TO public, extensions;
