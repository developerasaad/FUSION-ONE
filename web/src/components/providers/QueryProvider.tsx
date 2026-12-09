// Copyright (c) 2026 developerasaad
// All rights reserved.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { setQueryClient } from '@/features/invalidate'
import { ApiError } from '@/platform/api/client'

export default function QueryProvider({ children }: { children: ReactNode }) {
  // Pure initializer (no side effects): React StrictMode double-invokes
  // useState initializers in dev and KEEPS ONLY ONE of the two results —
  // registering the module-scope client here used to bind the semantic
  // invalidation helpers to the DISCARDED duplicate, so every invalidate*()
  // call targeted an orphaned QueryClient and no list ever refreshed after a
  // mutation. Registration now happens in the committed effect below, which
  // runs exactly once per real mounted provider (StrictMode remount effects
  // fire with the same stable client instance, so it is idempotent).
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            gcTime: 30 * 60 * 1000,
            // refetchOnMount defaults to true — refetches ONLY if data is stale.
            // This is critical: invalidated queries (stale) refetch when their
            // component mounts. Non-stale queries within staleTime are served
            // from cache instantly without a network request.
            refetchOnReconnect: false,
            refetchOnWindowFocus: false,
            // Deterministic authorization failures (401, 403) are NEVER
            // retried — a second attempt against the same dead/forbidden
            // session cannot succeed and only amplifies a session-expired
            // cascade (each retry publishes session-expired, invalidating the
            // session query and re-rendering the tree). Transient failures
            // (network, 5xx) keep the existing single-retry policy.
            retry: (failureCount, error) => {
              if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
                return false
              }
              return failureCount < 1
            },
            staleTime: 5 * 60 * 1000,
          },
        },
      }),
  )

  // Expose the REAL mounted client to the semantic-invalidation helpers.
  useEffect(() => {
    setQueryClient(queryClient)
  }, [queryClient])

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
}
