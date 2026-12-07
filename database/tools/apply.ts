// Copyright (c) 2026 developerasaad
// All rights reserved.

import postgres from 'postgres'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * FUSIONONE database migration runner.
 *
 * Applies database/migrations/*.sql in filename order, tracking applied
 * migrations in the public.schema_migrations table. NEVER part of app
 * runtime — this is a DB-admin tool for baselining/maintaining Supabase
 * projects.
 *
 * Usage:
 *   FUSIONONE_ADMIN_DB_URL='postgresql://postgres.<ref>:<pw>@<pooler-host>:5432/postgres' \
 *     bun run apply.ts            # apply pending migrations to the target
 *   bun run apply.ts --fresh      # drop public schema first (DANGEROUS — empty/test projects only)
 *   bun run apply.ts --to=<filename>   # stop after applying <filename> (bounded apply)
 *   bun run apply.ts --production      # refuse the TEST_SUPABASE_DB_URL fallback (required for production targets)
 *
 * The DB URL comes from the FUSIONONE_ADMIN_DB_URL environment variable, or
 * TEST_SUPABASE_DB_URL in database/tools/.env as a fallback (only when
 * --production is NOT set). NEVER commit credentials.
 *
 * --to=<filename> stops the chain after applying that file; --production
 * relaxes the guard that refuses a non-empty schema_migrations on an already-
 * migrated database (for re-running a chain over an existing baseline). Both
 * flags are generic runner options.
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function loadEnv(): Record<string, string> {
  // --production runs (re-running a chain over an existing baseline) require
  // FUSIONONE_ADMIN_DB_URL to be set explicitly and never uses the .env
  // fallback. We tolerate a missing .env file so the migration scripts can
  // run on an operator shell that has no database/tools/.env present.
  const envPath = join(HERE, '.env')
  if (!existsSync(envPath)) return {}
  const raw = readFileSync(envPath, 'utf8')
  return Object.fromEntries(
    raw
      .split('\n')
      .filter((l) => l.includes('=') && !l.startsWith('#'))
      .map((l) => {
        const i = l.indexOf('=')
        return [l.slice(0, i).trim(), l.slice(i + 1).trim()]
      }),
  )
}

const env = loadEnv()
const PRODUCTION = process.argv.includes('--production')
const TO_FLAG = process.argv.find((a) => a.startsWith('--to='))
const TO = TO_FLAG ? TO_FLAG.slice('--to='.length) : null

if (PRODUCTION && !process.env.FUSIONONE_ADMIN_DB_URL) {
  throw new Error('--production requires FUSIONONE_ADMIN_DB_URL to be set explicitly; the TEST_SUPABASE_DB_URL .env fallback is disabled for production targets.')
}
const DB_URL = process.env.FUSIONONE_ADMIN_DB_URL || env.TEST_SUPABASE_DB_URL
if (!DB_URL) throw new Error('Set FUSIONONE_ADMIN_DB_URL (or TEST_SUPABASE_DB_URL in database/tools/.env)')

const sql = postgres(DB_URL, { max: 1, prepare: false, idle_timeout: 5 })

const FRESH = process.argv.includes('--fresh')

if (TO) {
  // Validate the --to target exists in the migration directory; refuse
  // typos that would silently apply nothing or apply too far.
  const allFiles = readdirSync(join(HERE, '..', 'migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort()
  if (!allFiles.includes(TO)) {
    throw new Error(`--to=${TO} does not match any migration file. Valid: ${allFiles.join(', ')}`)
  }
}

async function main() {
  if (FRESH) {
    console.log('[fresh] Dropping existing public-schema objects...')
    // Drop everything the app owns in public (tables, functions, policies)
    // plus the storage policies we created. Buckets are recreated by 0005.
    await sql.unsafe(`
      DROP SCHEMA public CASCADE;
      DROP SCHEMA IF EXISTS private CASCADE;
      DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
      CREATE SCHEMA public;
      GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;
      GRANT ALL ON SCHEMA public TO postgres, anon, authenticated, service_role;
      COMMENT ON SCHEMA public IS 'FUSIONONE test database (rebuilt from actual application requirements)';
      DROP POLICY IF EXISTS "store_assets_read" ON storage.objects;
      DROP POLICY IF EXISTS "store_assets_write" ON storage.objects;
      DROP POLICY IF EXISTS "store_assets_update" ON storage.objects;
      DROP POLICY IF EXISTS "store_assets_delete" ON storage.objects;
      DROP POLICY IF EXISTS "documents_read" ON storage.objects;
      DROP POLICY IF EXISTS "documents_write" ON storage.objects;
      DROP POLICY IF EXISTS "documents_update" ON storage.objects;
      DROP POLICY IF EXISTS "documents_delete" ON storage.objects;
    `)
    console.log('[fresh] public schema reset.')
  }

  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `)

  const applied = new Set(
    (await sql`SELECT version FROM public.schema_migrations`).map((r) => r.version),
  )

  const files = readdirSync(join(HERE, '..', 'migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort()

  for (const file of files) {
    if (applied.has(file)) {
      console.log(`= skip ${file} (already applied)`)
      if (TO && file === TO) {
        console.log(`--to=${TO} already applied; stopping.`)
        break
      }
      continue
    }
    console.log(`→ applying ${file} ...`)
    const content = readFileSync(join(HERE, '..', 'migrations', file), 'utf8')
    // Supabase's pooler (PgBouncer txn mode) overrides the role/database
    // search_path at connection setup, leaving the session search_path
    // empty. Several migrations call functions that live in the
    // `extensions` schema (pgcrypto's gen_random_bytes, pg_trgm helpers,
    // etc.) without schema-qualifying them; an empty search_path breaks
    // those calls. Prepend a SET search_path so every migration runs with
    // the FUSION ONE expected resolution order. This does NOT modify the
    // migration files (per mandate §10 — no editing historical migrations);
    // the SET is injected by the runner only at execution time.
    const wrapped = `SET search_path TO public, private, extensions;\n${content}`
    try {
      await sql.unsafe(wrapped)
      await sql`INSERT INTO public.schema_migrations (version) VALUES (${file})`
      console.log(`✓ ${file}`)
    } catch (err) {
      console.error(`✗ ${file} FAILED:`)
      console.error(String(err))
      process.exit(1)
    }
    if (TO && file === TO) {
      console.log(`--to=${TO} reached; stopping.`)
      break
    }
  }

  const tables = await sql`
    SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name <> 'schema_migrations'
     ORDER BY table_name`
  console.log(`\nPublic tables (${tables.length}): ${tables.map((t) => t.table_name).join(', ')}`)
  const funcs = await sql`
    SELECT proname FROM pg_proc
     WHERE pronamespace = 'public'::regnamespace AND prokind = 'f'
     ORDER BY proname`
  console.log(`Public functions (${funcs.length}): ${funcs.map((f) => f.proname).join(', ')}`)
  await sql.end()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
