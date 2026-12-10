// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /purchases/new — the purchase editor route (the Create sheet's "Create
 * Purchase" destination, §39). The mobile purchase editor is deliberate
 * functional-parity work of the purchases batch; this screen is the honest
 * placeholder until then — a full-bleed focused surface (no shell chrome).
 */
import { StyleSheet, View } from 'react-native'
import { Package } from 'lucide-react-native'

import { ScreenHeader } from '@/components/ScreenHeader'
import { EmptyState } from '@/ui/EmptyState'
import { SPACE, SURFACE_BACKGROUND } from '@/theme/tokens'

export default function PurchasesNewScreen() {
  return (
    <View style={styles.screen}>
      <ScreenHeader title="Create Purchase" fallbackHref="/more/purchases" />
      <View style={styles.body}>
        <EmptyState
          icon={Package}
          title="Create Purchase"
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
