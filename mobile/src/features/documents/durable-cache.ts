// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * durable-cache — the durable document-artifact tier of the mobile
 * application (NATIVE VARIANT).
 *
 * The acquisition DISCIPLINE is the web pipeline's (memory → in-flight
 * dedupe → durable cache → network + ETag revalidation), but on a native
 * device the durable cache is the app-private FILE store (expo-file-system
 * writes under the app's sandboxed documents directory) — NOT IndexedDB,
 * which does not exist on the platform. NO file-system module is in this
 * build's dependency set (mobile/package.json), and NO new dependency may
 * join it — so the native variant honestly reports unavailability
 * (DOCUMENT_DURABLE_CACHE_AVAILABLE === false): every operation is a
 * fail-open miss/no-op and the acquisition ladder runs one tier shorter
 * (memory → network). NOTHING is faked and nothing breaks — the artifact
 * re-fetches over the network each session exactly as the ladder's
 * correctness model permits.
 *
 * THE NEXT-BUILD REQUIREMENT (the exact native-library contract): add
 * `expo-file-system` and implement this module over its app-private
 * document directory — one blob file per (scope, kind, id, version) plus a
 * small JSON index for the metadata (byte size, cachedAt, lastAccessedAt,
 * billNumber), with the same bound (entry count + total bytes) and
 * LRU-by-lastAccessedAt eviction the web variant keeps. The interface stays
 * exactly this file's exports (durable-cache.web.ts keeps the same
 * interface with the real IndexedDB store for the Expo web verification
 * target).
 */
import type { DocumentDurableRecord } from './durable-cache-types'

export type { DocumentDurableRecord }

/** False on native — the acquisition ladder runs memory → network only. */
export const DOCUMENT_DURABLE_CACHE_AVAILABLE = false

/** Exact-version lookup — ALWAYS a miss on native this build. */
export async function durableCacheGet(
  _scope: string,
  _kind: string,
  _id: string,
  _version: string,
): Promise<DocumentDurableRecord | null> {
  return null
}

/** The newest cached artifact for a document — ALWAYS null on native. */
export async function durableCacheLatestFor(
  _scope: string,
  _kind: string,
  _id: string,
): Promise<DocumentDurableRecord | null> {
  return null
}

/** Store one artifact — a no-op on native (fail-open by contract). */
export async function durableCachePut(_record: DocumentDurableRecord): Promise<void> {}

/** Delete every OTHER version of one document — a no-op on native. */
export async function durableCacheDeleteObsolete(
  _scope: string,
  _kind: string,
  _id: string,
  _keepVersion: string,
): Promise<void> {}

/** Bounded-store LRU hygiene — a no-op on native. */
export async function durableCacheSweep(): Promise<void> {}

/** Touch the access clock — a no-op on native. */
export async function durableCacheTouch(_record: DocumentDurableRecord): Promise<void> {}

/** Clear the whole durable store — a no-op on native (nothing is stored). */
export async function durableCacheClear(): Promise<void> {}
