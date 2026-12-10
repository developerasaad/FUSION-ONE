// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The mobile application's ROOT LAYOUT: the provider stack every screen
 * mounts under — SafeArea (edge-to-edge insets), TanStack Query (the
 * application's ONE cache instance), the session provider (the shared
 * access-state seam) and the historical-FY context (the explicit closed-
 * year browsing scope the FY-scoped surfaces + creation gates read), then
 * the Expo Router stack.
 *
 * DETERMINISTIC SPLASH DISMISSAL LIVES HERE (the native startup-defect
 * correction): the module-scope preventAutoHideAsync holds the OS splash
 * and THIS layout dismisses it on its first commit — the layout mounts
 * for EVERY entry route (the index gate AND any fusionone:// deep link),
 * so a cold launch can never strand on the splash regardless of where
 * the router enters. (No-op on the web target.)
 */
import { useEffect } from 'react'
import { Stack } from 'expo-router'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StatusBar } from 'expo-status-bar'
import * as SplashScreen from 'expo-splash-screen'

import { SessionProvider } from '@/platform/session'
import { FyContextProvider } from '@/features/fy/fy-context'

// The OS-owned splash stays visible until the application has committed
// its first REAL frame. RootLayout (below) dismisses it on mount — the
// earliest moment any surface exists under it.
void SplashScreen.preventAutoHideAsync().catch(() => {
  // The web export target has no native splash; also harmless when the
  // splash was already prevented.
})

/** The ONE application query cache (per-device; never shared across
 *  devices — each running application owns its instance). */
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30 * 1000,
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
})

export default function RootLayout() {
  // Dismiss the native splash on the layout's FIRST COMMIT — the earliest
  // moment a real surface exists under it (the layout mounts for every
  // entry route, deep links included; the surfaces render immediately
  // beneath). Deterministic: no timeout, no auto-hide race.
  useEffect(() => {
    void SplashScreen.hideAsync().catch(() => {
      // Already hidden or the web target — fine.
    })
  }, [])

  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <FyContextProvider>
            <StatusBar style="dark" />
            <Stack
              screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: '#F1F5F9' },
              }}
            />
          </FyContextProvider>
        </SessionProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  )
}
