// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — the canonical pagination wire contract (shared core).
 *
 * Every FY-scoped list/read response of the Go API carries the resolved
 * financial-year echo (`{ items, page, fy }`). These shapes are the ONE
 * definition shared by every application target; the web features/ modules
 * and the mobile application import them from here — never re-declare them.
 *
 * Moved verbatim from web/src/features/financial-year/api.ts (unified
 * application milestone 2): FYContext is the financialyear.FYContext wire
 * shape, PageInfo is the keyset.PageInfo wire shape, and
 * PaginatedResponse is the unified paginated list envelope every
 * redesigned list endpoint returns.
 */

/** The backend's resolved-FY echo (financialyear.FYContext wire shape).
 *  Every FY-scoped list/ read response carries this so the page can label
 *  what it is showing (and derive read-only mode) without a prior FY fetch. */
export interface FYContext {
  id: string
  start_date: string
  end_date: string
  status: string
  readOnly: boolean
  /** True when this was the user's deliberate historical selection. */
  explicit?: boolean
  /** Human label e.g. "FY 2025–26". */
  label?: string
}

/** The backend's keyset pagination envelope (keyset.PageInfo wire shape). */
export interface PageInfo {
  next_cursor: string | null
  has_more: boolean
}

/** The unified paginated list response shape: `{ items, page, fy }`.
 *  Every redesigned list endpoint returns this. */
export interface PaginatedResponse<TItem> {
  items: TItem[]
  page: PageInfo
  fy: FYContext
}
