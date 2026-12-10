// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /sales/new — the sale editor route (the Create sheet's "Create Sale"
 * destination, §39). The mobile sale editor is deliberate
 * functional-parity work of the sales batch; this screen is the honest
 * placeholder until then — a full-bleed focused surface (no shell chrome).
 */
import { StyleSheet, View } from 'react-native'
import { ShoppingCart } from 'lucide-react-native'

import { ScreenHeader } from '@/components/ScreenHeader'
import { EmptyState } from '@/ui/EmptyState'
import { SPACE, SURFACE_BACKGROUND } from '@/theme/tokens'

export default function SalesNewScreen() {
  return (
    <View style={styles.screen}>
      <ScreenHeader title="Create Sale" fallbackHref="/sales" />
      <View style={styles.body}>
        <EmptyState
          icon={ShoppingCart}
          title="Create Sale"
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
