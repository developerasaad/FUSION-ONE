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

import { SessionProvider } from '@/platform/session'
import { FyContextProvider } from '@/features/fy/fy-context'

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
