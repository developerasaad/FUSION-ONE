// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Deployment tool: set the login password of a database role (TEST only).
 *
 * Credentials never live in the repository; the password comes from the
 * FUSIONONE_ROLE_PASSWORD environment variable (or a prompt when absent).
 * Usage:
 *   ROLE=fusion_app FUSIONONE_ROLE_PASSWORD='…' bun run set-role-password.ts
 */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const raw = readFileSync(join(HERE, '.env'), 'utf8')
const env = Object.fromEntries(
  raw.split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => {
    const i = l.indexOf('=')
    return [l.slice(0, i).trim(), l.slice(i + 1).trim()]
  }),
)

const DB_URL = process.env.FUSIONONE_ADMIN_DB_URL || env.TEST_SUPABASE_DB_URL
const ROLE = process.env.ROLE || 'fusion_app'
const PASSWORD = process.env.FUSIONONE_ROLE_PASSWORD
if (!DB_URL) throw new Error('Set FUSIONONE_ADMIN_DB_URL (or TEST_SUPABASE_DB_URL in database/tools/.env)')
if (!PASSWORD) throw new Error('Set FUSIONONE_ROLE_PASSWORD (never commit it)')

const sql = postgres(DB_URL, { max: 1, prepare: false, idle_timeout: 5 })

const exists = await sql`SELECT 1 FROM pg_roles WHERE rolname = ${ROLE}`
if (exists.length === 0) throw new Error(`Role ${ROLE} does not exist — apply the migrations first`)
if (!/^[A-Za-z0-9/_+.-]{16,128}$/.test(PASSWORD)) throw new Error('Password must be 16-128 URL-safe characters')

const quoted = PASSWORD.replace(/'/g, "''")
await sql.unsafe(`ALTER ROLE ${ROLE} PASSWORD '${quoted}'`)
console.log(`Password set for role ${ROLE} (TEST target).`)
await sql.end()
