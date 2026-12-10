// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /financial-year — the financial-year lifecycle management surface (the
 * pushed route reached from More → Financial Year): the three-state FY list
 * (upcoming / open / closed), create-upcoming, the closing-readiness
 * review + close, the open-year transition, the persisted closing-record
 * viewer, and the historical-browsing entry point. The screen composition
 * lives in features/financial-year.
 */
import { FinancialYearScreen } from '@/features/financial-year/FinancialYearScreen'

export default function FinancialYearRoute() {
  return <FinancialYearScreen />
}
