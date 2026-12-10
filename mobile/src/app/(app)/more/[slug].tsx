// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /more/[slug] — the pushed fallback surface of the More workspace rows
 * (§41). Every real workspace (purchases, parties, payments, exchange,
 * accounts, proforma, analytics, financial year, settings, profile) has its
 * REAL surface route; stale deep links to their old /more/<slug> addresses
 * redirect there instead of rendering a duplicate placeholder. An unknown
 * slug renders the honest not-found notice — never fabricated
 * functionality.
 */
import { useEffect } from 'react'
import { StyleSheet, View } from 'react-native'
import { useLocalSearchParams, useRouter } from 'expo-router'

import { ScreenHeader } from '@/components/ScreenHeader'
import { EmptyState } from '@/ui/EmptyState'
import { SPACE, SURFACE_BACKGROUND } from '@/theme/tokens'

/** The workspaces whose real surface routes landed — stale deep links
 *  redirect there. */
const REAL_SURFACE_ROUTES: Record<string, string> = {
  purchases: '/purchases',
  parties: '/parties',
  payments: '/payments',
  exchange: '/exchange',
  accounts: '/accounts',
  proforma: '/proformas',
  analytics: '/analytics',
  'financial-year': '/financial-year',
  settings: '/settings',
  profile: '/profile',
}

const UNKNOWN_TITLE = 'Workspace'

export default function MoreWorkspaceScreen() {
  const params = useLocalSearchParams<{ slug: string }>()
  const router = useRouter()
  const slug = typeof params.slug === 'string' ? params.slug : ''

  const realRoute = REAL_SURFACE_ROUTES[slug]

  useEffect(() => {
    // A stale /more/<landed-slug> deep link lands on the REAL surface
    // (replace — the placeholder never enters the history).
    if (realRoute != null) router.replace(realRoute)
  }, [realRoute, router])

  if (realRoute != null) {
    // The redirect frame renders nothing (the replace takes effect on the
    // next tick; no placeholder content flashes for the real surface).
    return <View style={styles.screen} />
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader title={UNKNOWN_TITLE} fallbackHref="/more" />
      <View style={styles.body}>
        <EmptyState
          title={UNKNOWN_TITLE}
          description="This workspace does not exist. Use Back to return."
        />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  body: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: SPACE.lg,
  },
})
