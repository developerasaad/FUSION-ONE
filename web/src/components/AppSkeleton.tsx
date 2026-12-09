// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * AppSkeleton — the stable, non-sensitive application-shell geometry rendered
 * during the brief window between browser load and the live session resolution.
 *
 * Why this exists (the backend-authoritative data architecture): the route
 * guards previously returned `null` while the single session check was in
 * flight, producing a blank authenticated-app frame on every hard reload. The
 * mandate requires a safe shell FIRST: the locked viewport geometry (Header
 * bar + Sidebar rail + the main region) renders immediately, with NO
 * business data, NO identity, NO cached protected content. The moment the
 * session resolves, the guards swap this skeleton for the real route.
 *
 * Constraints (mandate §23):
 *  - render only the chrome geometry, never protected/cached data;
 *  - never expose a previous identity's data;
 *  - preserve the AppShell scroll architecture (this skeleton is NOT a scroll
 *    owner — it only fills the viewport while the real shell mounts).
 *
 * The dimensions deliberately match `AppShell` exactly (h-14 header, w-14 md:w-48
 * sidebar, h-[100dvh] root) so the skeleton → shell transition is visually
 * seamless (no layout shift).
 */
export function AppSkeleton() {
  return (
    <div className="flex flex-col h-[100dvh] bg-slate-50 overflow-hidden font-sans">
      {/* Header bar — same h-14 + bg-white + border-b as the real Header. */}
      <div className="h-14 shrink-0 bg-white border-b border-slate-200 flex items-center px-4 sm:px-6">
        <div className="h-4 w-24 rounded bg-slate-200" aria-hidden="true" />
      </div>
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Sidebar rail — same w-14 md:w-48 + bg-white + border-r as Sidebar. */}
        <div
          className="w-14 md:w-48 shrink-0 bg-white border-r border-slate-200 hidden sm:block"
          aria-hidden="true"
        />
        {/* Main region — empty (no data); the real shell mounts here next. */}
        <main className="flex-1" aria-busy="true" aria-label="Loading" />
      </div>
    </div>
  )
}

export default AppSkeleton
