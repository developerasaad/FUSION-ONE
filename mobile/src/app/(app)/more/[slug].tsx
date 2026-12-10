// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /more/[slug] — the pushed placeholder surface of the More workspace rows
 * (§41). The real workspaces (settings, profile) are deliberate
 * functional-parity work of their business batches; until then each
 * renders the honest placeholder — never fabricated functionality.
 *
 * The workspaces whose business batches landed (purchases, parties,
 * payments, exchange, accounts, proforma, analytics, financial year) have
 * REAL surface routes; stale deep links to their old /more/<slug>
 * addresses redirect there instead of rendering a duplicate placeholder.
 * The slug registry below is the ONE map of the placeholder slugs that
 * remain.
 */
import { useEffect } from 'react'
import { StyleSheet, View } from 'react-native'
import { useLocalSearchParams, useRouter } from 'expo-router'

import { ScreenHeader } from '@/components/ScreenHeader'
import { EmptyState } from '@/ui/EmptyState'
import { SPACE, SURFACE_BACKGROUND } from '@/theme/tokens'

/** The workspace slugs that still route to their honest placeholder. */
const WORKSPACE_TITLES: Record<string, string> = {
  settings: 'Settings',
  profile: 'Profile',
}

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
}

const UNKNOWN_TITLE = 'Workspace'

export default function MoreWorkspaceScreen() {
  const params = useLocalSearchParams<{ slug: string }>()
  const router = useRouter()
  const slug = typeof params.slug === 'string' ? params.slug : ''
  const title = WORKSPACE_TITLES[slug] ?? UNKNOWN_TITLE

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
      <ScreenHeader title={title} fallbackHref="/more" />
      <View style={styles.body}>
        <EmptyState
          title={title}
          description="This workspace opens in the next implementation batch."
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
