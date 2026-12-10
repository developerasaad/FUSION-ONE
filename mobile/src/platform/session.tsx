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
  ACCOUNT_HISTORY_KEY,
  ACCOUNTS_PAGE_KEY,
  ALERTS_KEY,
  ANALYTICS_KEY,
  BANK_ACCOUNTS_KEY,
  EXCHANGE_PAGE_KEY,
  INVENTORY_PAGE_KEY,
  INVENTORY_SEARCH_KEY,
  INVOICE_PAYMENTS_KEY,
  CLOSING_KEY,
  FINANCIAL_YEARS_KEY,
  OUTSTANDING_KEY,
  PARTIES_KEY,
  PARTIES_LEDGER_KEY,
  PARTY_DETAIL_KEY,
  PARTY_DOCUMENTS_KEY,
  PARTY_PURCHASES_KEY,
  PARTY_SALES_KEY,
  PAYMENT_CONTEXT_KEY,
  PAYMENT_MODES_KEY,
  PAYMENTS_PAGE_KEY,
  PROFORMA_DETAIL_KEY,
  PROFORMAS_PAGE_KEY,
  PURCHASES_PAGE_KEY,
  PURCHASE_DETAIL_KEY,
  PURCHASE_ELIGIBLE_KEY,
  SALES_PAGE_KEY,
  SALE_DETAIL_KEY,
  SESSION_PATH,
  SESSION_QUERY_KEY,
  STORE_CURRENT_KEY,
  USERS_KEY,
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
import { setDocumentArtifactScope } from '@/features/documents/artifact'

export type { AccessState, AppUser, AppUserType, SessionUser }

// ── The one mobile cache-clearing contract (sign-out / identity change) ─────

/**
 * The user-scoped cache-clearing registry for the mobile target. Every
 * protected query family registered here is dropped when the signed-in
 * IDENTITY changes (sign-in as someone else, sign-out) — the mobile
 * equivalent of the web provider's clearQueryCache (which clears ALL cached
 * queries on sign-out; the mobile target enumerates the families because
 * its QueryClient also carries non-user-scoped UI state).
 *
 * Every business read of the application is user-scoped: the store row, the
 * dashboard's ['analytics'] sections, alerts, the registers (sales,
 * purchases, inventory, parties), the route-ID details (sale, purchase,
 * party), the party-scoped lists (ledger, sales, purchases, documents), the
 * money reads (invoice payment histories, the action-scoped payment
 * contexts, the banking pickers) and the centralized-invalidation families
 * the semantic map keeps fresh (payments, accounts, outstanding). Without
 * this registry the next user to sign in within the staleTime window would
 * be served the PREVIOUS user's cached business data.
 */
const PROTECTED_QUERY_PREFIXES: (readonly unknown[])[] = [
  // The store row (settings/onboarding state).
  STORE_CURRENT_KEY,
  // The dashboard's bounded section reads + the analytics folds.
  ANALYTICS_KEY,
  OUTSTANDING_KEY,
  ALERTS_KEY,
  // The stock register + the ranked search + the purchase-eligible set.
  INVENTORY_PAGE_KEY,
  INVENTORY_SEARCH_KEY,
  PURCHASE_ELIGIBLE_KEY,
  // The sales surface.
  SALES_PAGE_KEY,
  SALE_DETAIL_KEY,
  // The editor's editable representation (GET /api/sales/{id}/edit) — the
  // same user-scoped discipline as the detail it mirrors.
  ['sale-edit'] as const,
  // The purchases surface.
  PURCHASES_PAGE_KEY,
  PURCHASE_DETAIL_KEY,
  // The parties surface (the ['parties'] prefix covers the directory page,
  // the ranked search and the combobox options reads).
  PARTIES_KEY,
  PARTY_DETAIL_KEY,
  PARTIES_LEDGER_KEY,
  PARTY_SALES_KEY,
  PARTY_PURCHASES_KEY,
  PARTY_DOCUMENTS_KEY,
  // The money reads.
  INVOICE_PAYMENTS_KEY,
  PAYMENT_CONTEXT_KEY,
  PAYMENTS_PAGE_KEY,
  ACCOUNTS_PAGE_KEY,
  ACCOUNT_HISTORY_KEY,
  // The shared banking pickers.
  BANK_ACCOUNTS_KEY,
  PAYMENT_MODES_KEY,
  // The exchange register (the trade-in register over the received
  // devices — user-scoped with the sales/inventory state it reads).
  EXCHANGE_PAGE_KEY,
  // The proformas surface (the register, the route-ID detail and the
  // editor's editable representation — the same wire shape as the detail,
  // a separate cache key per the web binding's contract).
  PROFORMAS_PAGE_KEY,
  PROFORMA_DETAIL_KEY,
  ['proforma-edit'] as const,
  // The financial-year management families: the FY list (the lifecycle
  // surface + the historical-mode context) and the closing-readiness
  // reviews (['closing'] — the shared pre-close preview / closing-record
  // viewer). User-scoped like every other business read.
  FINANCIAL_YEARS_KEY,
  CLOSING_KEY,
  // The messaging families (['messaging'] — overview/settings/jobs/
  // payment-details/reminder/job-detail; ['message'] — the per-object
  // jobs-ref rows). User-scoped: the read families answer per caller.
  ['messaging'] as const,
  ['message'] as const,
  // The owner's managed-user list.
  USERS_KEY,
  // The caller's own contact state + active sessions (the Profile
  // surfaces' reads — user-scoped by definition).
  ['auth', 'contacts'] as const,
  ['auth', 'sessions'] as const,
]

// (The cache-clearing itself is the identity-change effect below — the
// PROTECTED_QUERY_PREFIXES registry drives it; there is deliberately no
// separate exported helper.)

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
  /**
   * The session probe's TRANSPORT failure (null unless the probe itself
   * errored on the network path — DNS/connect/timeout/5xx). A 401 is NOT
   * an error here (it is the expected unauthenticated outcome, resolved
   * to a null session); the root startup gate renders the recoverable
   * error surface from this value so an unreachable backend can never
   * strand the application on a dead startup screen.
   */
  probeError: string | null
  /** True while a session probe fetch is IN FLIGHT (the retry indicator on
   *  the startup failure surface — true during refreshAccess retries even
   *  when the state stays UNAUTHENTICATED from the previous failure). */
  isProbing: boolean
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
    // The document-artifact cache scope follows the SAME identity contract
    // as the web provider's setInvoicePdfScope: the exact call on every
    // resolved-user change, with the transition semantics (the initial
    // '' → user resolution preserves that user's durable artifacts; an
    // OBSERVED transition drops every cached artifact) owned by the
    // acquisition layer itself.
    setDocumentArtifactScope(currentUserId)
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

  // The session probe's transport failure, classified canonically (a 401
  // never reaches here — it resolves to the unauthenticated state above).
  // The gate renders the recoverable error surface from this value.
  const probeError =
    sessionQuery.error == null
      ? null
      : sessionQuery.error instanceof ApiError
        ? sessionQuery.error.message
        : 'The FUSION ONE server could not be reached. Check your connection and try again.'

  // The in-flight probe indicator (independent of the LOADING state — a
  // retry from the failure surface keeps state UNAUTHENTICATED while the
  // refetch runs, so the spinner needs the fetch status, not isLoading).
  const isProbing = sessionQuery.fetchStatus === 'fetching'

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
      probeError,
      isProbing,
      signOut,
      refreshAccess,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessionUser, appUser, state, profileComplete, probeError, isProbing, queryClient],
  )

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export { publishSessionEstablished }
