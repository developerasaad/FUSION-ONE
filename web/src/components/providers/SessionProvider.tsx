// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * THE single authoritative session + application-access provider for the
 * web target — the React/transport binding over the canonical
 * session-lifecycle seam in @fusion-one/core (auth/session.ts).
 *
 * The Go server owns the session (opaque cookie, server-side, live
 * validation on every request): the provider resolves it once on mount
 * through GET /api/auth/session, re-resolves on focus/refetch triggers,
 * and re-resolves IMMEDIATELY when any API call answers 401 (the
 * session-expired event) — the cookie-session equivalent of the old
 * token-refresh failure path. Every classification decision (the
 * principal derivation, the access-state machine, the profile gate, the
 * 401-recheck coalescing policy) DELEGATES to the shared core; this module
 * keeps only the web bindings: the TanStack query, the window-event
 * mechanics and the navigation.
 *
 * Unified application milestone 2 (batch 5a): the wire types, the state
 * machine, the derivations and the recheck gate live in
 * @fusion-one/core so the Expo application of milestone 3 reuses the
 * SAME semantics. The re-exports below keep every existing consumer
 * import path stable during the staged migration.
 *
 * Whenever the signed-in IDENTITY changes, the whole user-scoped cache
 * (queries + invoice PDFs) is cleared so a new session can never be served
 * the previous user's data.
 */
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch, ApiError, SESSION_EXPIRED_EVENT } from '@/platform/api/client'
import { clearQueryCache } from '@/features/invalidate'
import { setInvoicePdfScope } from '@/features/invoice/download'
import {
  LOGOUT_ALL_PATH,
  SESSION_PATH,
  SESSION_QUERY_KEY,
  STORE_CURRENT_KEY,
  createSessionRecheckGate,
  profileCompleteFromPrincipal,
  resolveAccessState,
  sessionFromBody,
  validateEstablishedPrincipal,
  type AccessState,
  type AppUser,
  type ResolvedSession,
  type SessionPrincipal,
  type SessionRecheckGate,
  type SessionResponse,
  type SessionUser,
} from '@fusion-one/core'

// Stable re-exports (canonical definitions live in @fusion-one/core) —
// every type this module exported before the extraction:
export type { AccessState, AppUser, AppUserType, SessionUser } from '@fusion-one/core'

interface SessionContextType {
  /** Raw auth identity (kept for existing consumers). */
  user: SessionUser | null
  /** Resolved application user (owner/user) — null unless authorized. */
  appUser: AppUser | null
  state: AccessState
  /** True while the access state is being resolved. */
  isLoading: boolean
  /** True only for the application owner (real authorization state). */
  isOwner: boolean
  /**
   * Whether the authorized user has completed their personal profile
   * (display_name present and non-blank). Derived from the same session
   * principal the access state uses — never a stored flag, never a
   * second request. A profile-incomplete user is still a fully
   * authorized user; the profile-completion gate is a POST-AUTH concern,
   * not an auth state.
   */
  profileComplete: boolean
  signOut: () => Promise<void>
  /** Re-run access resolution (e.g. after the profile save). */
  refreshAccess: () => Promise<void>
}

const SessionContext = createContext<SessionContextType | null>(null)

/** Published by the login page after a successful POST /api/auth/login. */
export const SESSION_ESTABLISHED_EVENT = 'fusionone:session-established'

export function useSession(): SessionContextType {
  const ctx = useContext(SessionContext)
  if (!ctx) {
    throw new Error('useSession must be used within a SessionProvider')
  }
  return ctx
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [identityOverride, setIdentityOverride] = useState<ResolvedSession | null | undefined>(undefined)
  const lastUserIdRef = useRef<string | null>(null)

  const sessionQuery = useQuery({
    queryKey: SESSION_QUERY_KEY,
    staleTime: 60 * 1000,
    retry: false,
    queryFn: async ({ signal }): Promise<ResolvedSession | null> => {
      try {
        // The session probe's own 401 is the EXPECTED "no session" signal —
        // it must NOT publish session-expired (that would self-invalidate
        // this query and recurse). allowUnauthenticated opts out.
        const body = await apiFetch<SessionResponse>(SESSION_PATH, {
          signal,
          allowUnauthenticated: true,
        })
        // The canonical fail-closed principal derivation lives in the core.
        return sessionFromBody(body)
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null
        throw err
      }
    },
  })

  // A 401 from ANY application endpoint re-resolves the session (the
  // server revoked it mid-flight — logout elsewhere, block, expiry). The
  // session endpoint itself never publishes the event (allowUnauthenticated).
  // COALESCED through the core's single-in-flight gate: N concurrent 401s
  // (a shell that fires several queries at once) collapse to ONE session
  // recheck — without this, every 401 would dispatch a separate event,
  // each invalidating the session query and re-rendering the tree. The
  // gate resets when the recheck settles so a later 401 (a genuinely new
  // expiry) can trigger a fresh recheck.
  const recheckGateRef = useRef<SessionRecheckGate>(createSessionRecheckGate())
  useEffect(() => {
    const onExpired = () => {
      const gate = recheckGateRef.current
      if (!gate.shouldStart()) return // a recheck is already pending
      gate.started()
      void queryClient
        .invalidateQueries({ queryKey: SESSION_QUERY_KEY })
        .finally(() => gate.settled())
    }
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired)
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired)
  }, [queryClient])

  // Login success (the login page hands over the freshly issued principal
  // so routing resolves without waiting for the refetch).
  useEffect(() => {
    const onLogin = (event: Event) => {
      const detail = (event as CustomEvent<ResolvedSession>).detail
      setIdentityOverride(detail)
      void queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY })
    }
    window.addEventListener(SESSION_ESTABLISHED_EVENT, onLogin)
    return () => window.removeEventListener(SESSION_ESTABLISHED_EVENT, onLogin)
  }, [queryClient])

  // The server's live session check is the AUTHORITY the moment it settles.
  // While it is still resolving (initial load, or a refetch triggered by a
  // session-expired event), a login-page handover (`identityOverride`) lets
  // routing proceed without a flash of the wrong page. The moment the check
  // settles — 200 (authenticated) or 401 (null, unauthenticated) — the server
  // is authoritative and the override is retired (the effect below clears
  // it). This is the fix for the 401 loop: previously the override was NEVER
  // cleared, so a dead session (cookie blocked / revoked) left `resolved`
  // non-null, kept auth-dependent queries enabled, and the app stayed
  // mounted in a READY state that 401-stormed.
  const resolved: ResolvedSession | null | undefined =
    sessionQuery.isFetching && identityOverride !== undefined
      ? identityOverride
      : (sessionQuery.data ?? undefined)

  // Retire the override once the session query has settled — the server is
  // now authoritative. (If the check is still fetching, keep the override so
  // the just-logged-in user does not flash back to /login while the refetch
  // confirms the new session.)
  useEffect(() => {
    if (!sessionQuery.isFetching && identityOverride !== undefined) {
      setIdentityOverride(undefined)
    }
  }, [sessionQuery.isFetching, identityOverride])

  // Cache transition safety: the user-scoped cache must never outlive its
  // identity. Clear on ANY identity change (sign-in as someone else,
  // sign-out) — not just explicit sign-outs.
  const currentUserId = resolved?.id ?? null
  useEffect(() => {
    if (lastUserIdRef.current !== currentUserId) {
      const hadUser = lastUserIdRef.current !== null
      lastUserIdRef.current = currentUserId
      if (hadUser || currentUserId === null) {
        clearQueryCache()
      }
      // The PDF artifact caches (memory + the IndexedDB blob store) are
      // user-scoped: an OBSERVED identity transition (account switch,
      // sign-out) drops every cached artifact — memory and persistent —
      // and re-keys the acquisition layer to the new scope. The initial
      // session resolution keeps that user's persisted artifacts (they
      // are scope-keyed; no other account can ever read them).
      setInvoicePdfScope(currentUserId)
    }
  }, [currentUserId])

  const sessionUser = resolved ? { id: resolved.id, email: resolved.email } : null

  // The owner's store-onboarding state is resolved BY the session response
  // (setup.storeComplete) — no separate /api/store startup probe. The store
  // endpoint remains independently fetchable by its real consumers (Sidebar,
  // Settings) via useStore; it is no longer a startup gate.

  const state: AccessState = useMemo(
    () =>
      // The canonical access-state machine lives in the core.
      resolveAccessState({
        isLoading: sessionQuery.isLoading,
        resolved,
        hasIdentityOverride: identityOverride !== undefined,
        hasResolvedData: sessionQuery.data !== undefined,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessionQuery.isLoading, sessionQuery.data, identityOverride, resolved],
  )

  const appUser: AppUser | null =
    state === 'READY' && resolved
      ? {
          id: resolved.id,
          email: resolved.email,
          userType: resolved.userType,
          displayName: resolved.displayName,
        }
      : null

  // Profile completeness is DERIVED from the already-resolved principal —
  // the display_name field itself is the single source of truth (there is
  // deliberately no profile_completed flag anywhere). Meaningful only for
  // an authorized user; every other access state routes to its own page
  // long before the profile gate applies.
  const profileComplete = profileCompleteFromPrincipal(resolved)

  // NOTE on signOut scope: this app's product contract is one operator
  // account per browser, and a sign-out revokes the user's OTHER device
  // sessions too (the reference's global scope) — hence logout-all.
  const signOut = async () => {
    try {
      // logout-all's own 401 (no session to revoke) is an expected outcome —
      // it must not publish session-expired (the cookie is expired either way;
      // routing to /login is correct).
      await apiFetch(LOGOUT_ALL_PATH, {
        method: 'POST',
        body: {},
        allowUnauthenticated: true,
      })
    } catch {
      // The cookie is expired either way; routing to /login is correct.
    }
    setIdentityOverride(null)
    await queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY })
    navigate('/login')
  }

  const refreshAccess = async () => {
    await queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY })
    // The store row (consumed by Sidebar/Settings via useStore) may have
    // changed alongside profile updates — refresh those consumers too.
    await queryClient.invalidateQueries({ queryKey: STORE_CURRENT_KEY })
  }

  const value = useMemo<SessionContextType>(
    () => ({
      user: sessionUser,
      appUser,
      state,
      isLoading: state === 'LOADING',
      isOwner: appUser?.userType === 'owner',
      profileComplete,
      signOut,
      refreshAccess,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessionUser, appUser, state, profileComplete, queryClient],
  )

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

/**
 * Broadcast a freshly issued principal (login-page helper). The pure
 * fail-closed guard and the handover shape live in the core; this binding
 * only publishes the window event.
 */
export function publishSessionEstablished(principal: SessionPrincipal): void {
  const established = validateEstablishedPrincipal(principal)
  if (!established) return
  window.dispatchEvent(
    new CustomEvent(SESSION_ESTABLISHED_EVENT, {
      detail: established,
    }),
  )
}
