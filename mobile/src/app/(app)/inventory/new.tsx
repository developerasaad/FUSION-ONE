// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /inventory/new — the inventory creation form route. The Create sheet's
 * "Add Item" navigates DIRECTLY here (§39: the creation form, not the
 * list). The mobile inventory editor is deliberate functional-parity work
 * of the inventory batch; this screen is the honest placeholder until
 * then — a full-bleed focused surface (no shell chrome; the
 * shell-visibility contract in components/shell.ts).
 */
import { StyleSheet, View } from 'react-native'
import { PlusCircle } from 'lucide-react-native'

import { ScreenHeader } from '@/components/ScreenHeader'
import { EmptyState } from '@/ui/EmptyState'
import { SPACE, SURFACE_BACKGROUND } from '@/theme/tokens'

export default function InventoryNewScreen() {
  return (
    <View style={styles.screen}>
      <ScreenHeader title="Add Item" fallbackHref="/inventory" />
      <View style={styles.body}>
        <EmptyState
          icon={PlusCircle}
          title="Add Item"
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
