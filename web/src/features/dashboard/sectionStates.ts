// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * sectionStates.ts — the section-state model's WEB PLATFORM BINDING.
 *
 * The deferred/loading/refreshing/refreshFailed/error vocabulary every
 * independently loaded dashboard section uses is the ONE canonical pure
 * derivation in @fusion-one/core (domains/dashboard/section-states.ts) —
 * it reads only the structural slice (data, fetchStatus, isFetching,
 * isError) of a query result, and TanStack's UseQueryResult satisfies
 * that slice structurally. This module re-exports it so existing web
 * consumer paths ('@/features/dashboard/sectionStates' and './SectionState')
 * stay stable during the staged migration.
 */
export { sectionStates } from '@fusion-one/core'
export type { SectionStates } from '@fusion-one/core'
