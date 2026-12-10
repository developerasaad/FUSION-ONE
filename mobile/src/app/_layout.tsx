// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The mobile application's ROOT LAYOUT: the provider stack every screen
 * mounts under — SafeArea (edge-to-edge insets), TanStack Query (the
 * application's ONE cache instance), the session provider (the shared
 * access-state seam) and the historical-FY context (the explicit closed-
 * year browsing scope the FY-scoped surfaces + creation gates read), then
 * the Expo Router stack.
 */
import { Stack } from 'expo-router'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StatusBar } from 'expo-status-bar'
import * as SplashScreen from 'expo-splash-screen'

import { SessionProvider } from '@/platform/session'
import { FyContextProvider } from '@/features/fy/fy-context'

// DETERMINISTIC SPLASH CONTROL (the native startup-defect correction): the
// OS-owned splash stays visible until the application has rendered its
// first REAL frame — the root gate (app/index.tsx) dismisses it exactly
// when it mounts a startup surface. No auto-hide race, no dead window, no
// arbitrary timeout: dismissal is a deterministic consequence of the
// application actually starting. (No-op on the web target.)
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
