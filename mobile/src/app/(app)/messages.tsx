// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /messages — the Messages destination of the AppHeader control (§40): the
 * user-facing view over the durable message system. The mobile messaging
 * workspace is deliberate functional-parity work of its batch; this screen
 * is the honest placeholder until then. NO unread-count badge exists
 * anywhere yet (§40: "Do not invent unread message counts") — the header's
 * Messages control renders without a badge until a genuine count query
 * lands with that batch.
 */
import { StyleSheet, View } from 'react-native'
import { MessageCircle } from 'lucide-react-native'

import { ScreenHeader } from '@/components/ScreenHeader'
import { EmptyState } from '@/ui/EmptyState'
import { SPACE, SURFACE_BACKGROUND } from '@/theme/tokens'

export default function MessagesScreen() {
  return (
    <View style={styles.screen}>
      <ScreenHeader title="Messages" fallbackHref="/home" />
      <View style={styles.body}>
        <EmptyState
          icon={MessageCircle}
          title="Messages"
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
