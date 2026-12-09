// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useEffect, useLayoutEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { matchPath, Outlet, useLocation, useNavigationType } from 'react-router'
import Sidebar from './Sidebar'
import Header from './Header'
import { HistoricalFYBanner } from './HistoricalFYBanner'
import { warmInvoicePdfViewer } from './invoice/InvoicePdfViewer'

/**
 * AppShell wraps all authenticated application pages with the full layout.
 *
 * Access gating lives in the ROUTER GUARD (RequireAppAccess — the resolved
 * application access state), not here: by the time this shell mounts, the
 * visitor is a verified, provisioned FUSION ONE user (owner or user, both
 * sharing the one store). Only the app-specific providers remain here,
 * above the locked-viewport layout (Header + Sidebar + the route viewport).
 *
 * ── Viewport / scroll ownership (the ONE architecture) ──────────────────
 *
 *   Browser viewport
 *   ┌───────────────────────────────────────────────────────┐
 *   │ Header — non-scrollable (h-14, shrink-0)               │
 *   ├────────────────┬──────────────────────────────────────┤
 *   │ Sidebar        │ MainRouteViewport (<main>)            │
 *   │ non-scrollable │ ONLY THIS REGION SCROLLS for normal   │
 *   │ (nav scrolls   │ pages. Document/list pages receive a │
 *   │  internally    │ full-bleed non-scrolling <main> and   │
 *   │  on tiny       │ own their single scroll container.   │
 *   │  heights)      │                                      │
 *   └────────────────┴──────────────────────────────────────┘
 *
 * The root shell is height: 100dvh + overflow: hidden — the browser
 * document/body NEVER scrolls during normal authenticated use. 100dvh
 * (not the legacy 100vh) keeps the layout correct on mobile browsers
 * whose dynamic toolbar would otherwise cause a layout resize on scroll.
 *
 * ── Route-navigation scroll reset ──────────────────────────────────────
 *
 * <main> is a persistent DOM element across route swaps (React Router
 * replaces its <Outlet> children, not <main> itself), so a navigated-to
 * page would inherit the leaving page's scroll position without an
 * explicit reset. useMainScrollReset zeroes <main>.scrollTop to 0 on
 * every PUSH navigation (a genuinely new page). It does NOT reset on POP
 * (browser back/forward) — useMainScrollRestoration restores the
 * remembered position for that case. It also does NOT reset when only
 * the query/filter/state changed on the SAME pathname (a re-render is
 * not a navigation).
 *
 * ── Page width ─────────────────────────────────────────────────────────
 *
 * The shell provides the scroll container + the page padding; each page
 * owns its horizontal content measure through <PageContainer> (standard
 * / wide / full). No hardcoded max-width lives here.
 */
/**
 * Invoice detail routes render a DOCUMENT view (the invoice PDF workspace).
 *
 * These routes need a scroll-free application shell: the global header, the
 * invoice header and the action sidebar must stay stationary while ONLY the
 * PDF viewport scrolls. The shell therefore swaps its normal scrollable
 * <main> (page-level scrolling, padded) for a full-bleed non-scrolling
 * <main> whose content owns the whole remaining viewport — the page then
 * establishes the single PDF scroll container itself.
 *
 * Every other route keeps the exact original scrollable shell.
 */
function useIsInvoiceDocumentView(): boolean {
  const { pathname } = useLocation()
  return ['/sales/:id', '/purchases/:id', '/proformas/:id'].some((pattern) => {
    // '/sales/new' (and friends) also match ':id' — they are form pages,
    // not document views, so they keep the normal scrolling shell.
    const match = matchPath(pattern, pathname)
    return !!match && match.params.id !== 'new'
  })
}

/**
 * List pages render the FIXED-PAGE layout (ListPage + DataTable fill).
 *
 * These routes need the same scroll-free shell as document views, but for
 * the list architecture: the page header, search/filter toolbar and table
 * header must stay stationary while ONLY the rows viewport scrolls. The
 * shell provides the full-bleed non-scrolling <main>; the page (ListPage)
 * re-establishes the standard padded max-width column and locks its own
 * vertical flow, with the rows viewport as the single scroll container.
 *
 * Bounded, non-list pages (dashboard, forms, financial years, settings,
 * profile) keep the normal scrolling shell.
 */
const LIST_PAGE_ROUTES = [
  '/sales',
  '/purchases',
  '/proformas',
  '/payments',
  '/parties',
  '/parties/:id',
  '/accounts',
  '/exchange',
  '/inventory',
] as const

function useIsListPageView(): boolean {
  const { pathname } = useLocation()
  return LIST_PAGE_ROUTES.some((pattern) => !!matchPath(pattern, pathname))
}

/**
 * Route-navigation scroll reset for the shell's <main> scroller.
 *
 * On a PUSH navigation (a genuinely new page — clicking a link, entering a
 * URL), the main route viewport starts at the top. This is the fix for the
 * "scroll Sales to 700, navigate to Purchases, Purchases inherits 700" bug.
 *
 * It runs as a useLayoutEffect (before paint) so the user never sees the
 * old position flicker. It does NOT reset on POP — useMainScrollRestoration
 * handles back/forward — and it does NOT reset when the pathname is
 * unchanged (a query refetch, a filter change, a dialog open is a re-
 * render, not a navigation). The reset targets <main> directly (the
 * application's scroll owner); window is never scrolled.
 */
function useMainScrollReset(mainRef: RefObject<HTMLElement | null>) {
  const location = useLocation()
  const navigationType = useNavigationType()
  const lastPathRef = useRef(location.pathname)

  useLayoutEffect(() => {
    if (lastPathRef.current === location.pathname) {
      // Same pathname — a re-render, not a navigation. Never reset.
      return
    }
    lastPathRef.current = location.pathname
    // POP (browser back/forward) is handled by useMainScrollRestoration,
    // which restores the remembered position. Every other navigation type
    // (PUSH, REPLACE of a different page) starts at the top.
    if (navigationType !== 'POP') {
      const main = mainRef.current
      if (main) main.scrollTop = 0
    }
  }, [location.pathname, navigationType, mainRef])
}

/**
 * Minimal scroll restoration for the shell's <main> scroller.
 *
 * Normal pages scroll inside <main> (the window never scrolls), so
 * browser-native window scroll restoration cannot apply. This remembers
 * each visited page's <main> scroll offset and restores it when the user
 * returns to that page with browser Back (POP) — covering the
 * list → detail → Back flow. Forward navigations start at the top
 * (useMainScrollReset). (List pages own their rows viewport and restore
 * it themselves — useViewportScrollRestore; for those pages <main> never
 * scrolls and this restoration is a harmless no-op.)
 *
 * Deliberately tiny and shell-scoped: an in-memory per-pathname map (no
 * persistence, no URL state), consumed on the return navigation only.
 */
function useMainScrollRestoration(mainRef: RefObject<HTMLElement | null>) {
  const location = useLocation()
  const navigationType = useNavigationType()

  const lastScrollRef = useRef(0)
  const memoryRef = useRef(new Map<string, number>())
  const lastPathRef = useRef(location.pathname)

  // Track the scroller continuously (passive) — this value is the only
  // reliable copy of the leaving page's position, because the DOM swap on
  // navigation would clamp <main> before it could be read back.
  useEffect(() => {
    const main = mainRef.current
    if (!main) return
    const onScroll = () => {
      lastScrollRef.current = main.scrollTop
    }
    main.addEventListener('scroll', onScroll, { passive: true })
    return () => main.removeEventListener('scroll', onScroll)
  }, [mainRef])

  useLayoutEffect(() => {
    const memory = memoryRef.current
    if (lastPathRef.current === location.pathname) {
      // Same page (e.g. a ?tab= switch) — nothing to restore, nothing to save.
      return
    }

    // Leaving a page — remember where it was scrolled.
    memory.set(lastPathRef.current, lastScrollRef.current)
    if (memory.size > 60) {
      const oldest = memory.keys().next().value
      if (typeof oldest === 'string') memory.delete(oldest)
    }
    lastPathRef.current = location.pathname
    lastScrollRef.current = mainRef.current?.scrollTop ?? 0

    // Returning to a page (browser Back) — restore its remembered position
    // once the new content has rendered (cached queries render
    // synchronously, so the page height is already final in that rAF).
    if (navigationType === 'POP') {
      const restoreTo = memory.get(location.pathname)
      memory.delete(location.pathname)
      if (restoreTo != null && restoreTo > 0) {
        requestAnimationFrame(() => {
          const main = mainRef.current
          if (!main) return
          const maxScroll = main.scrollHeight - main.clientHeight
          // Only restore into a page tall enough to hold the position — a
          // still-loading (short) page simply starts at the top.
          if (restoreTo <= maxScroll) main.scrollTop = restoreTo
        })
      }
    }
  }, [location.pathname, navigationType, mainRef])
}

export default function AppShell({ children }: { children?: ReactNode }) {
  const isDocumentView = useIsInvoiceDocumentView()
  const isListPage = useIsListPageView()
  // Document views AND list pages own their scroll: the shell hands them a
  // full-bleed non-scrolling <main> (the PDF viewport / the list rows
  // viewport is the single scroll container). Every other page keeps the
  // shell's own scrolling <main>.
  const pageOwnsScroll = isDocumentView || isListPage
  const mainRef = useRef<HTMLElement | null>(null)
  useMainScrollReset(mainRef)
  useMainScrollRestoration(mainRef)

  /**
   * Lock the document while the shell is mounted.
   *
   * The shell box is 100dvh + overflow-hidden, but the DOCUMENT is a separate
   * scrolling context: anything that escapes the box (body-portalled modals,
   * toasts, dropdown menus) makes <html> scrollable by a few pixels. The
   * symptom is that scrolling to the end of a page drags the whole layout —
   * header and sidebar included — and it snaps/stitches back when released.
   *
   * Class is toggled on <html> rather than baked into base CSS so the auth
   * pages (which render outside this shell) keep normal document scrolling.
   */
  useEffect(() => {
    const root = document.documentElement
    root.classList.add('app-shell-locked')
    return () => root.classList.remove('app-shell-locked')
  }, [])

  // Prewarm the invoice viewer's pdf.js module + worker once the app is
  // idle: the FIRST invoice open of a session then skips the measured
  // ~200ms module/worker startup. Best-effort only — the viewer loads
  // pdf.js on demand exactly as before if this never ran, and pdf.js stays
  // out of the initial bundle.
  useEffect(() => {
    const warm = () => warmInvoicePdfViewer()
    let cancel: () => void
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(warm, { timeout: 4000 })
      cancel = () => window.cancelIdleCallback(handle)
    } else {
      const handle = window.setTimeout(warm, 2500)
      cancel = () => window.clearTimeout(handle)
    }
    return cancel
  }, [])

  return (
    <>
      {/* The locked-viewport shell: 100dvh (mobile-safe) + overflow-hidden
          so the browser document never scrolls. Header and Sidebar are
          non-scrolling shell parts; only <main> scrolls (normal pages) or
          hands scroll to the page (document/list views). */}
      <div className="flex flex-col h-[100dvh] bg-slate-50 overflow-hidden font-sans">
        <Header />
        {/* Historical mode banner — the persistent, clear indicator when the
            user deliberately browses a closed FY via `?fy=` (FY-scoped routes
            only; pure presentation, never a data prerequisite). */}
        <HistoricalFYBanner />
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <Sidebar />
          {pageOwnsScroll ? (
            // Document/list view: nothing scrolls at shell level — the
            // page fills this box and owns its single scroll container.
            // The page re-establishes the standard padding + its own
            // <PageContainer> width inside.
            <main ref={mainRef} className="flex-1 overflow-hidden overscroll-contain">{children ?? <Outlet />}</main>
          ) : (
            // Normal pages: the shell's <main> is the ONE page scroller.
            // No max-width here — each page wraps its content in
            // <PageContainer variant="standard|wide|full"> to own its
            // horizontal measure (consistent scale across viewports).
            <main ref={mainRef} className="flex-1 overflow-y-auto overflow-x-hidden overscroll-contain p-4 sm:p-6 md:p-8">
              {children ?? <Outlet />}
            </main>
          )}
        </div>
      </div>
    </>
  )
}
