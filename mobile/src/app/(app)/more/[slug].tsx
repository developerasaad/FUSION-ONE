// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /more/[slug] — the pushed placeholder surface of every More workspace row
 * (§41). The real workspaces (purchases, parties, payments, exchange,
 * accounts, proforma, analytics, financial year, settings, profile) are
 * deliberate functional-parity work of their business batches; until then
 * each renders the honest placeholder — never fabricated functionality.
 * The slug registry below is the ONE map of the workspace slugs the
 * More tab navigates to (unknown slugs get the same honest placeholder
 * under a neutral title).
 */
import { StyleSheet, View } from 'react-native'
import { useLocalSearchParams } from 'expo-router'

import { ScreenHeader } from '@/components/ScreenHeader'
import { EmptyState } from '@/ui/EmptyState'
import { SPACE, SURFACE_BACKGROUND } from '@/theme/tokens'

/** The workspace slugs of the More tab (mirrors the rows of /more). */
const WORKSPACE_TITLES: Record<string, string> = {
  purchases: 'Purchases',
  parties: 'Parties',
  payments: 'Payments',
  exchange: 'Exchange',
  accounts: 'Accounts',
  proforma: 'Proforma',
  analytics: 'Analytics',
  'financial-year': 'Financial Year',
  settings: 'Settings',
  profile: 'Profile',
}

const UNKNOWN_TITLE = 'Workspace'

export default function MoreWorkspaceScreen() {
  const params = useLocalSearchParams<{ slug: string }>()
  const slug = typeof params.slug === 'string' ? params.slug : ''
  const title = WORKSPACE_TITLES[slug] ?? UNKNOWN_TITLE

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
