// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — one-time live R2 capability verification (final-cleanup
 * mandate §9).
 *
 * Proves the actual credentials and endpoint behavior end-to-end with
 * SAFE TEST OBJECTS ONLY (fresh random keys under verify-test/ prefixes —
 * nothing existing is read, overwritten, or deleted):
 *
 *   private bucket:  Put → Get (byte-exact) → Head (size) → PresignGet →
 *                    HTTP FETCH of the presigned URL → Delete → Head 404
 *   public bucket:   Put → HTTP FETCH through the public base URL
 *                    (custom domain / r2.dev) → Delete
 *
 * Exit code 0 = every capability verified. Any failure exits 1 with the
 * failing step. This tool is operator tooling: never part of the runtime
 * request path.
 *
 * Usage (from database/tools):
 *   bun run r2-verify.ts
 *
 * Environment (server/.env or the process environment):
 *   R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY
 *   R2_PUBLIC_BUCKET / R2_PRIVATE_BUCKET (defaults fusionone-assets /
 *   fusionone-private), R2_PUBLIC_BASE_URL (the public asset base),
 *   R2_ENDPOINT (optional override)
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

function loadEnvFile(path: string): Record<string, string> {
  const values: Record<string, string> = {}
  try {
    const text = readFileSync(path, 'utf8')
    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#')) continue
      const eq = line.indexOf('=')
      if (eq <= 0) continue
      const key = line.slice(0, eq).trim()
      let value = line.slice(eq + 1).trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      }
      values[key] = value
    }
  } catch {
    // absent file is fine
  }
  return values
}

const fileEnv = loadEnvFile(join(HERE, '.env'))
const serverEnv = loadEnvFile(join(HERE, '..', '..', 'server', '.env'))
function env(name: string): string {
  return (process.env[name] ?? fileEnv[name] ?? serverEnv[name] ?? '').trim()
}

const R2_ACCOUNT_ID = env('R2_ACCOUNT_ID')
const R2_ACCESS_KEY_ID = env('R2_ACCESS_KEY_ID')
const R2_SECRET_ACCESS_KEY = env('R2_SECRET_ACCESS_KEY')
const R2_ENDPOINT = env('R2_ENDPOINT') || (R2_ACCOUNT_ID ? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : '')
const R2_PUBLIC_BUCKET = env('R2_PUBLIC_BUCKET') || 'fusionone-assets'
const R2_PRIVATE_BUCKET = env('R2_PRIVATE_BUCKET') || 'fusionone-private'
const R2_PUBLIC_BASE_URL = env('R2_PUBLIC_BASE_URL').replace(/\/+$/, '')

// ─── S3 SigV4 (the same canonical pipeline the Go client implements) ────────

import { createHmac } from 'node:crypto'

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest()
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function uriEncode(value: string, slashSafe: boolean): string {
  let out = ''
  for (const ch of value) {
    const code = ch.charCodeAt(0)
    const unreserved = (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || ch === '-' || ch === '.' || ch === '_' || ch === '~'
    if (unreserved || (slashSafe && ch === '/')) out += ch
    else {
      for (const byte of Buffer.from(ch, 'utf8')) out += '%' + byte.toString(16).toUpperCase().padStart(2, '0')
    }
  }
  return out
}

async function r2Request(method: string, bucket: string, key: string, body?: Buffer, extraHeaders: Record<string, string> = {}): Promise<{ status: number; body: Buffer; etag: string }> {
  const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const date = amzDate.slice(0, 8)
  const region = 'auto'
  const scope = `${date}/${region}/s3/aws4_request`
  const payloadHash = body ? sha256Hex(body) : sha256Hex('')
  const path = `/${uriEncode(bucket, true)}/${uriEncode(key, true)}`

  const headers: Record<string, string> = {
    host: new URL(R2_ENDPOINT).host,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    ...Object.fromEntries(Object.entries(extraHeaders).map(([k, v]) => [k.toLowerCase(), v])),
  }
  const names = Object.keys(headers).sort()
  const canonicalHeaders = names.map((n) => `${n}:${headers[n].trim().replace(/\s+/g, ' ')}\n`).join('')
  const signedHeaders = names.join(';')
  const canonicalRequest = [method, path, '', canonicalHeaders, signedHeaders, payloadHash].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${R2_SECRET_ACCESS_KEY}`, date), region), 's3'), 'aws4_request')
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex')

  const res = await fetch(`${R2_ENDPOINT}${path}`, {
    method,
    headers: {
      ...extraHeaders,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      Authorization: `AWS4-HMAC-SHA256 Credential=${R2_ACCESS_KEY_ID}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body: body ? new Uint8Array(body) : undefined,
  })
  const resBody = Buffer.from(await res.arrayBuffer())
  return { status: res.status, body: resBody, etag: (res.headers.get('etag') || '').replace(/"/g, '') }
}

/** Query-presigned GET URL (the same pipeline the Go PresignGet implements). */
function presignGetURL(bucket: string, key: string, ttlSeconds: number): string {
  const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const date = amzDate.slice(0, 8)
  const region = 'auto'
  const scope = `${date}/${region}/s3/aws4_request`
  const payloadHash = sha256Hex('')
  const host = new URL(R2_ENDPOINT).host
  const canonicalURI = `/${uriEncode(bucket, true)}/${uriEncode(key, true)}`
  const canonicalQuery = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${R2_ACCESS_KEY_ID}/${scope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(Math.floor(ttlSeconds))],
    ['X-Amz-SignedHeaders', 'host'],
  ]
    .map(([k, v]) => `${uriEncode(k, false)}=${uriEncode(v, false)}`)
    .sort()
    .join('&')
  const canonicalRequest = ['GET', canonicalURI, canonicalQuery, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${R2_SECRET_ACCESS_KEY}`, date), region), 's3'), 'aws4_request')
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex')
  return `${R2_ENDPOINT}${canonicalURI}?${canonicalQuery}&X-Amz-Signature=${signature}`
}

// ─── verification steps ──────────────────────────────────────────────────────

function fail(step: string, detail: string): never {
  console.error(`✗ ${step}: ${detail}`)
  process.exit(1)
}

async function main() {
  const missing: string[] = []
  if (!R2_ENDPOINT) missing.push('R2_ACCOUNT_ID (or R2_ENDPOINT)')
  if (!R2_ACCESS_KEY_ID) missing.push('R2_ACCESS_KEY_ID')
  if (!R2_SECRET_ACCESS_KEY) missing.push('R2_SECRET_ACCESS_KEY')
  if (!R2_PUBLIC_BASE_URL) missing.push('R2_PUBLIC_BASE_URL')
  if (missing.length > 0) {
    console.error(`Missing required environment: ${missing.join(', ')}`)
    process.exit(2)
  }
  console.log(`endpoint: ${R2_ENDPOINT}`)
  console.log(`buckets: private=${R2_PRIVATE_BUCKET} public=${R2_PUBLIC_BUCKET}`)
  console.log(`public base: ${R2_PUBLIC_BASE_URL}`)

  const testID = createHash('sha256').update(`${Date.now()}-${process.pid}`).digest('hex').slice(0, 16)
  const payload = Buffer.from(`fusionone-r2-verification ${testID}\n`, 'utf8')

  // ── private bucket: Put → Get → Head → PresignGet → fetch → Delete ──
  const privateKey = `verify-test/r2-verify-${testID}.txt`
  let res = await r2Request('PUT', R2_PRIVATE_BUCKET, privateKey, payload, { 'Content-Type': 'text/plain' })
  if (!(res.status >= 200 && res.status < 300)) fail('private Put', `HTTP ${res.status}: ${res.body.toString('utf8').slice(0, 200)}`)
  console.log(`✓ private Put ${R2_PRIVATE_BUCKET}/${privateKey} (${payload.length} bytes)`)

  res = await r2Request('GET', R2_PRIVATE_BUCKET, privateKey)
  if (res.status !== 200) fail('private Get', `HTTP ${res.status}`)
  if (!res.body.equals(payload)) fail('private Get', 'byte mismatch')
  console.log('✓ private Get (byte-exact read-back)')

  res = await r2Request('HEAD', R2_PRIVATE_BUCKET, privateKey)
  if (res.status !== 200) fail('private Head', `HTTP ${res.status}`)
  console.log('✓ private Head (object exists)')

  const presigned = presignGetURL(R2_PRIVATE_BUCKET, privateKey, 120)
  const presignedFetch = await fetch(presigned)
  if (presignedFetch.status !== 200) fail('PresignGet fetch', `HTTP ${presignedFetch.status}`)
  const presignedBody = Buffer.from(await presignedFetch.arrayBuffer())
  if (!presignedBody.equals(payload)) fail('PresignGet fetch', 'byte mismatch through the presigned URL')
  console.log('✓ PresignGet + HTTP fetch (signature valid, bytes match)')

  // A tampered signature must be rejected (proves the URL is actually signed).
  const tamperedFetch = await fetch(presigned.slice(0, -8) + 'deadbeef')
  if (tamperedFetch.status !== 403 && tamperedFetch.status !== 401) {
    fail('PresignGet tamper check', `expected 401/403 for a tampered signature, got HTTP ${tamperedFetch.status}`)
  }
  console.log('✓ PresignGet tamper check (invalid signature rejected)')

  res = await r2Request('DELETE', R2_PRIVATE_BUCKET, privateKey)
  if (!(res.status >= 200 && res.status < 300) && res.status !== 404) fail('private Delete', `HTTP ${res.status}`)
  res = await r2Request('HEAD', R2_PRIVATE_BUCKET, privateKey)
  if (res.status !== 404) fail('private Delete verification', `Head after delete = HTTP ${res.status}, want 404`)
  console.log('✓ private Delete (verified gone)')

  // ── public bucket: Put → public-URL fetch → Delete ──
  const publicKey = `verify-test/r2-verify-${testID}.txt`
  res = await r2Request('PUT', R2_PUBLIC_BUCKET, publicKey, payload, { 'Content-Type': 'text/plain' })
  if (!(res.status >= 200 && res.status < 300)) fail('public Put', `HTTP ${res.status}: ${res.body.toString('utf8').slice(0, 200)}`)
  console.log(`✓ public Put ${R2_PUBLIC_BUCKET}/${publicKey}`)

  const publicURL = `${R2_PUBLIC_BASE_URL}/${uriEncode(publicKey, true)}`
  const publicFetch = await fetch(publicURL, { redirect: 'follow' })
  if (publicFetch.status !== 200) fail('public URL fetch', `HTTP ${publicFetch.status} for ${publicURL}`)
  const publicBody = Buffer.from(await publicFetch.arrayBuffer())
  if (!publicBody.equals(payload)) fail('public URL fetch', 'byte mismatch through the public URL')
  console.log(`✓ public URL fetch (${publicURL})`)

  res = await r2Request('DELETE', R2_PUBLIC_BUCKET, publicKey)
  if (!(res.status >= 200 && res.status < 300) && res.status !== 404) fail('public Delete', `HTTP ${res.status}`)
  console.log('✓ public Delete (test object cleaned)')

  console.log('ALL R2 CAPABILITIES VERIFIED (Put/Get/Head/PresignGet/Delete + public URL) with real credentials.')
}

main().catch((err) => {
  console.error(`VERIFICATION FAILED: ${String(err)}`)
  process.exit(1)
})
