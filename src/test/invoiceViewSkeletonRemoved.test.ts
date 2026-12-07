// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * InvoiceViewSkeleton is fully removed.
 *
 * The hand-drawn whole-page duplicate of the InvoiceSidebar (drifting from
 * the real panel: no Origin section, two-tone bars) was deleted when the
 * loading-state refactor moved the invoice detail pages to the central
 * Skeleton system: the REAL page always renders and only the unresolved
 * VALUES are placeholder bars. These guards keep it deleted — the component
 * file must not come back and no source file may import or reference it.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

// Vitest runs with the project root as cwd (`cd <project> && vitest run`).
const srcRoot = join(process.cwd(), 'src')
const SELF = join(srcRoot, 'test', 'invoiceViewSkeletonRemoved.test.ts')

/** Recursively collect every file under `dir`. */
function collectFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      out.push(...collectFiles(full))
    } else {
      out.push(full)
    }
  }
  return out
}

describe('InvoiceViewSkeleton removal', () => {
  it('the component file no longer exists', () => {
    expect(existsSync(join(srcRoot, 'components/invoice/InvoiceViewSkeleton.tsx'))).toBe(false)
  })

  it('no source file under src/ references InvoiceViewSkeleton (zero remaining imports)', () => {
    const offenders = collectFiles(srcRoot)
      .filter((file) => file !== SELF) // this guard's own source names it
      .filter((file) => readFileSync(file, 'utf8').includes('InvoiceViewSkeleton'))
    expect(offenders).toEqual([])
  })
})
