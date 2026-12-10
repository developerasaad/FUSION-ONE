// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /alerts — the Alerts destination of the AppHeader control (§40): the
 * grouped, server-prepared operational alert surface (overdue receivables,
 * aging stock, failed messages … — the backend owns persistence and
 * counts; the shell badge only displays the summary). The mobile alerts
 * workspace is deliberate functional-parity work of its batch; this screen
 * is the honest placeholder until then.
 */
import { StyleSheet, View } from 'react-native'
import { Bell } from 'lucide-react-native'

import { ScreenHeader } from '@/components/ScreenHeader'
import { EmptyState } from '@/ui/EmptyState'
import { SPACE, SURFACE_BACKGROUND } from '@/theme/tokens'

export default function AlertsScreen() {
  return (
    <View style={styles.screen}>
      <ScreenHeader title="Alerts" fallbackHref="/home" />
      <View style={styles.body}>
        <EmptyState
          icon={Bell}
          title="Alerts"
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
