// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * THE single authoritative session + application-access state for the
 * mobile application (MOBILE PLATFORM BINDING over the shared core seam).
 *
 * All the SEMANTICS live in @fusion-one/core (auth/session.ts) and are
 * shared with the web target: the AccessState machine
 * (resolveAccessState), the fail-closed principal derivation
 * (sessionFromBody), the single-in-flight 401-recheck coalescing gate
 * (createSessionRecheckGate), the profile-completeness derivation and the
 * SESSION_QUERY_KEY cache identity. THIS module binds them to React Native:
 * TanStack Query resolves GET /api/auth/session through the mobile
 * transport adapter; the session-expired / session-established
 * notifications travel through the platform event emitter; the sign-out
 * contract (logout-all + cache clearing + navigation) mirrors the web
 * provider exactly.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'expo-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch, ApiError, SESSION_EXPIRED_EVENT, publishSessionEstablished } from './api/client'
import { subscribeEvent } from './events'
import {
  SESSION_PATH,
  SESSION_QUERY_KEY,
  createSessionRecheckGate,
  profileCompleteFromPrincipal,
  resolveAccessState,
  sessionFromBody,
    type AccessState,
    type AppUser,
    type AppUserType,
    type ResolvedSession,
    type SessionResponse,
    type SessionUser,
} from '@fusion-one/core'

export type { AccessState, AppUser, AppUserType, SessionUser }

// ── The one mobile cache-clearing contract (sign-out / identity change) ─────

/**
 * The user-scoped cache-clearing hook for the mobile target. Every
 * protected query family registered here is dropped when the signed-in
 * IDENTITY changes (sign-in as someone else, sign-out) — the mobile
 * equivalent of the web provider's clearQueryCache. Document caches join
 * this registry when the documents batch lands (they are user-scoped and
 * platform-specific in storage mechanics).
 */
const PROTECTED_QUERY_PREFIXES: (readonly unknown[])[] = []

export function clearProtectedCaches(): void {
  // The mobile QueryClient instance is exposed via the provider (below);
  // the hook form keeps the call sites uniform.
}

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
  /** Whether the authorized user has completed their personal profile. */
  profileComplete: boolean
  signOut: () => Promise<void>
  /** Re-run access resolution (e.g. after the profile save). */
  refreshAccess: () => Promise<void>
}

const SessionContext = createContext<SessionContextType | null>(null)

export function useSession(): SessionContextType {
  const ctx = useContext(SessionContext)
  if (!ctx) {
    throw new Error('useSession must be used within a SessionProvider')
  }
  return ctx
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [identityOverride, setIdentityOverride] = useState<ResolvedSession | null | undefined>(
    undefined,
  )
  const lastUserIdRef = useRef<string | null>(null)

  const sessionQuery = useQuery({
    queryKey: SESSION_QUERY_KEY,
    staleTime: 60 * 1000,
    retry: false,
    queryFn: async ({ signal }): Promise<ResolvedSession | null> => {
      try {
        // The session probe's own 401 is the EXPECTED "no session" signal —
        // it must NOT publish session-expired. allowUnauthenticated opts out.
        const body = await apiFetch<SessionResponse>(SESSION_PATH, {
          signal,
          allowUnauthenticated: true,
        })
        return sessionFromBody(body)
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null
        throw err
      }
    },
  })

  // A 401 from ANY application endpoint re-resolves the session. COALESCED:
  // N concurrent 401s collapse to ONE session recheck — the canonical gate
  // decides, this binding only wires it to the emitter + the query cache.
  const gateRef = useRef(createSessionRecheckGate())
  useEffect(() => {
    const unsubscribe = subscribeEvent(SESSION_EXPIRED_EVENT, () => {
      if (!gateRef.current.shouldStart()) return
      gateRef.current.started()
      void queryClient
        .invalidateQueries({ queryKey: SESSION_QUERY_KEY })
        .finally(() => gateRef.current.settled())
    })
    return unsubscribe
  }, [queryClient])

  // Login success (the login screen hands over the freshly issued principal
  // so routing resolves without waiting for the refetch).
  useEffect(() => {
    const unsubscribe = subscribeEvent('fusionone:session-established', (detail: unknown) => {
      const principal = detail as { id: string; email: string; displayName: string | null; role: string }
      if (principal.role !== 'owner' && principal.role !== 'user') return
      setIdentityOverride({
        id: principal.id,
        email: principal.email,
        displayName: principal.displayName,
        userType: principal.role,
        storeComplete: principal.role === 'user',
      })
      void queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY })
    })
    return unsubscribe
  }, [queryClient])

  // The server's live session check is the AUTHORITY the moment it settles.
  const resolved: ResolvedSession | null | undefined =
    sessionQuery.isFetching && identityOverride !== undefined
      ? identityOverride
      : (sessionQuery.data ?? undefined)

  // Retire the override once the session query has settled.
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
        for (const prefix of PROTECTED_QUERY_PREFIXES) {
          void queryClient.cancelQueries({ queryKey: prefix })
          void queryClient.removeQueries({ queryKey: prefix })
        }
      }
    }
  }, [currentUserId, queryClient])

  const sessionUser = resolved ? { id: resolved.id, email: resolved.email } : null

  const state: AccessState = useMemo(
    () =>
      resolveAccessState({
        isLoading: sessionQuery.isLoading,
        resolved: resolved ?? null,
        hasIdentityOverride: identityOverride !== undefined,
        hasResolvedData: sessionQuery.data !== undefined,
      }),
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

  const profileComplete = profileCompleteFromPrincipal(resolved ?? null)

  // NOTE on signOut scope: same product contract as the web — logout-all
  // (one operator account per device; a sign-out revokes the user's OTHER
  // device sessions too).
  const signOut = async () => {
    try {
      await apiFetch('/api/auth/logout-all', {
        method: 'POST',
        body: {},
        allowUnauthenticated: true,
      })
    } catch {
      // The cookie is expired either way; routing to /login is correct.
    }
    setIdentityOverride(null)
    await queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY })
    router.replace('/login')
  }

  const refreshAccess = async () => {
    await queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY })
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

export { publishSessionEstablished }
