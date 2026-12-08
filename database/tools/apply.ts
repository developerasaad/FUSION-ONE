#!/usr/bin/env bun

// Copyright (c) 2026 developerasaad
// All rights reserved.

import postgres from 'postgres'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * FUSIONONE database migration runner.
 *
 * Applies database/migrations/*.sql in filename order and tracks
 * applied migrations in public.schema_migrations.
 *
 * This is a database administration tool, never part of app runtime.
 *
 * The database connection is loaded exclusively from SUPABASE_DB_URL
 * in the explicitly supplied environment file.
 *
 * Never use the restricted application runtime database credential
 * for database administration or migrations.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const MIGRATIONS_DIR = join(HERE, '..', 'migrations')

function fail(message: string): never {
  console.error(`ERROR: ${message}`)
  process.exit(1)
}

function printHelp(): void {
  console.log(`
FUSIONONE database migration runner

Usage:
  bun database/tools/apply.ts --env PATH [options]

Required:
  --env PATH           Environment file containing SUPABASE_DB_URL

Options:
  --production         Explicit production migration mode
  --to=FILENAME        Apply migrations through the specified file
  --fresh              Reset database schemas (DESTRUCTIVE: local loopback
                       test databases only, and only with the explicit
                       FUSIONONE_ALLOW_FRESH_RESET=yes authorization in the
                       supplied environment file)
  --help, -h           Display this help

Examples:
  bun database/tools/apply.ts --env /path/to/database.env

  bun database/tools/apply.ts --env /path/to/database.env --production

  bun database/tools/apply.ts --env /path/to/database.env \\
    --production --to=0074_link_free_alert_outbox.sql

  bun database/tools/apply.ts --env /path/to/test.env --fresh

The environment file must contain a privileged migration database
credential under SUPABASE_DB_URL.

Credentials are never printed.
`)
}

type Options = {
  envPath: string
  production: boolean
  fresh: boolean
  to: string | null
}

function parseArgs(args: string[]): Options {
  const options: Options = {
    envPath: '',
    production: false,
    fresh: false,
    to: null,
  }

  const seen = new Set<string>()

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]

    if (arg === '--help' || arg === '-h') {
      printHelp()
      process.exit(0)
    }

    const name = arg.startsWith('--to=')
      ? '--to'
      : arg.startsWith('--env=')
        ? '--env'
        : arg

    if (seen.has(name)) {
      fail(`Duplicate argument: ${name}`)
    }

    seen.add(name)

    if (arg === '--env') {
      const value = args[++i]

      if (!value || value.startsWith('--')) {
        fail('--env requires a file path')
      }

      options.envPath = resolve(value)
    } else if (arg.startsWith('--env=')) {
      const value = arg.slice('--env='.length)

      if (!value) {
        fail('--env requires a file path')
      }

      options.envPath = resolve(value)
    } else if (arg === '--production') {
      options.production = true
    } else if (arg === '--fresh') {
      options.fresh = true
    } else if (arg.startsWith('--to=')) {
      options.to = arg.slice('--to='.length)

      if (!options.to) {
        fail('--to requires a migration filename')
      }
    } else {
      fail(`Unknown argument: ${arg}`)
    }
  }

  if (!options.envPath) {
    fail('--env PATH is required. Use --help for usage.')
  }

  if (options.production && options.fresh) {
    fail('--fresh cannot be used with --production')
  }

  return options
}

function loadEnv(envPath: string): Record<string, string> {
  if (!existsSync(envPath)) {
    fail('Supplied environment file does not exist')
  }

  if (!statSync(envPath).isFile()) {
    fail('Supplied environment path is not a regular file')
  }

  let raw: string

  try {
    raw = readFileSync(envPath, 'utf8')
  } catch {
    fail('Unable to read the supplied environment file')
  }

  const env: Record<string, string> = Object.create(null)

  for (const [index, rawLine] of raw.split(/\r?\n/).entries()) {
    const line = rawLine.trim()

    if (!line || line.startsWith('#')) {
      continue
    }

    const separator = line.indexOf('=')

    if (separator < 1) {
      fail(`Invalid environment assignment at line ${index + 1}`)
    }

    const key = line.slice(0, separator).trim()
    let value = line.slice(separator + 1).trim()

    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      fail(`Invalid environment variable name at line ${index + 1}`)
    }

    if (Object.hasOwn(env, key)) {
      fail(`Duplicate environment variable: ${key}`)
    }

    if (
      value.length >= 2 &&
      (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      )
    ) {
      value = value.slice(1, -1)
    } else if (
      value.startsWith('"') ||
      value.startsWith("'")
    ) {
      fail(`Invalid quoted value at line ${index + 1}`)
    }

    env[key] = value
  }

  return env
}

const options = parseArgs(process.argv.slice(2))

const env = loadEnv(options.envPath)

const DB_URL = env.SUPABASE_DB_URL

if (!DB_URL) {
  fail('SUPABASE_DB_URL is missing or empty in the supplied environment file')
}

let parsedURL: URL

try {
  parsedURL = new URL(DB_URL)
} catch {
  fail('SUPABASE_DB_URL is not a valid database URL')
}

if (
  parsedURL.protocol !== 'postgresql:' &&
  parsedURL.protocol !== 'postgres:'
) {
  fail('SUPABASE_DB_URL must use the PostgreSQL protocol')
}

if (!parsedURL.hostname || !parsedURL.username || !parsedURL.password) {
  fail('SUPABASE_DB_URL is missing required connection credentials')
}

if (options.production) {
  const sslmode = parsedURL.searchParams.get('sslmode')

  if (!['require', 'verify-ca', 'verify-full'].includes(sslmode ?? '')) {
    fail('Production database connections require TLS')
  }

  let username: string

  try {
    username = decodeURIComponent(parsedURL.username)
  } catch {
    fail('SUPABASE_DB_URL contains an invalidly encoded username')
  }

  if (/^fusion_app(?:\.|$)/i.test(username)) {
    fail('Production migrations must not use the application runtime role')
  }
}

const files = readdirSync(MIGRATIONS_DIR)
  .filter((file) => file.endsWith('.sql'))
  .sort()

if (!files.length) {
  fail('No database migration files found')
}

if (options.to && !files.includes(options.to)) {
  fail('The requested --to migration filename does not exist')
}

if (options.fresh) {
  const confirmation = env.FUSIONONE_ALLOW_FRESH_RESET

  if (confirmation !== 'yes') {
    fail(
      '--fresh requires FUSIONONE_ALLOW_FRESH_RESET=yes ' +
      'in the explicitly supplied test environment file',
    )
  }

  // The confirmation flag alone is not proof that the target is a
  // disposable test database: verify the connection target actually is
  // LOCAL (a loopback host — an operator-owned disposable cluster).
  // Hosted / non-local databases can never be --fresh targets, so a
  // mistyped or malicious environment file cannot drop a hosted schema.
  const targetHost = parsedURL.hostname.toLowerCase()
  const isLoopback =
    targetHost === 'localhost' ||
    targetHost === '127.0.0.1' ||
    targetHost === '::1' ||
    targetHost === '[::1]'

  if (!isLoopback) {
    fail(
      '--fresh may only target a verified disposable local test ' +
      `database (a loopback host), not ${targetHost}`,
    )
  }
}

const sql = postgres(DB_URL, {
  max: 1,
  prepare: false,
  idle_timeout: 5,
  connect_timeout: 15,
})

async function main(): Promise<void> {
  console.log('FUSIONONE database migration runner')
  console.log(`Mode: ${options.production ? 'production' : 'non-production'}`)
  console.log('Database credential: loaded (value hidden)')

  if (options.to) {
    console.log(`Migration target: ${options.to}`)
  }

  await sql`SELECT 1`

  console.log('Database connection established.')

  if (options.fresh) {
    console.log('[fresh] Dropping existing public-schema objects...')

    await sql.unsafe(`
      DROP SCHEMA public CASCADE;
      DROP SCHEMA IF EXISTS private CASCADE;
      DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
      CREATE SCHEMA public;

      GRANT USAGE ON SCHEMA public
        TO postgres, anon, authenticated, service_role;

      GRANT ALL ON SCHEMA public
        TO postgres, anon, authenticated, service_role;

      COMMENT ON SCHEMA public IS
        'FUSIONONE test database (rebuilt from actual application requirements)';

      DROP POLICY IF EXISTS "store_assets_read" ON storage.objects;
      DROP POLICY IF EXISTS "store_assets_write" ON storage.objects;
      DROP POLICY IF EXISTS "store_assets_update" ON storage.objects;
      DROP POLICY IF EXISTS "store_assets_delete" ON storage.objects;

      DROP POLICY IF EXISTS "documents_read" ON storage.objects;
      DROP POLICY IF EXISTS "documents_write" ON storage.objects;
      DROP POLICY IF EXISTS "documents_update" ON storage.objects;
      DROP POLICY IF EXISTS "documents_delete" ON storage.objects;
    `)

    console.log('[fresh] Public schema reset.')
  }

  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `)

  const applied = new Set<string>(
    (await sql`
      SELECT version
      FROM public.schema_migrations
    `).map((row) => row.version),
  )

  let appliedCount = 0
  let skippedCount = 0

  for (const file of files) {
    if (applied.has(file)) {
      console.log(`= skip ${file} (already applied)`)
      skippedCount++

      if (options.to === file) {
        console.log(`--to=${file} already applied; stopping.`)
        break
      }

      continue
    }

    console.log(`→ applying ${file} ...`)

    const content = readFileSync(
      join(MIGRATIONS_DIR, file),
      'utf8',
    )

    // Preserve the expected search path, including Supabase extensions.
    // Historical migration files remain unchanged.
    const wrapped =
      `SET search_path TO public, private, extensions;\n${content}`

    try {
      await sql.unsafe(wrapped)

      await sql`
        INSERT INTO public.schema_migrations (version)
        VALUES (${file})
      `

      appliedCount++
      console.log(`✓ ${file}`)
    } catch (error) {
      // Do not print complete database errors, connection strings,
      // SQL parameters or credential-bearing objects.
      const code =
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        typeof error.code === 'string' &&
        /^[A-Z0-9]{5}$/.test(error.code)
          ? error.code
          : 'UNKNOWN'

      throw new Error(
        `Migration ${file} failed (database error code: ${code}). ` +
        'Inspect the database state before retrying.',
      )
    }

    if (options.to === file) {
      console.log(`--to=${file} reached; stopping.`)
      break
    }
  }

  const latest = await sql`
    SELECT version
    FROM public.schema_migrations
    ORDER BY version DESC
    LIMIT 1
  `

  const tables = await sql`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name <> 'schema_migrations'
    ORDER BY table_name
  `

  const funcs = await sql`
    SELECT proname
    FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace
      AND prokind = 'f'
    ORDER BY proname
  `

  console.log('\nMigration summary')
  console.log(`Applied: ${appliedCount}`)
  console.log(`Skipped: ${skippedCount}`)
  console.log(`Latest schema: ${latest[0]?.version ?? 'none'}`)
  console.log(`Public tables: ${tables.length}`)
  console.log(`Public functions: ${funcs.length}`)
  console.log('Migration operation completed successfully.')
}

try {
  await main()
} catch (error) {
  // Only print our own controlled migration failure messages.
  if (
    error instanceof Error &&
    /^Migration [A-Za-z0-9_.-]+ failed \(database error code: [A-Z0-9]+\)\./
      .test(error.message)
  ) {
    console.error(error.message)
  } else {
    console.error(
      'Database operation failed. Check connectivity, credentials, ' +
      'permissions and database state locally.',
    )
  }

  process.exitCode = 1
} finally {
  await sql.end({ timeout: 5 })
}
