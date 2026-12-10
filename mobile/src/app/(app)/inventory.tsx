// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /inventory — the Inventory tab (§37). The inventory register, search and
 * the device creation form are deliberate functional-parity work of the
 * inventory batch; this screen renders the honest placeholder surface
 * inside the shell until then. (The Create sheet's "Add Item" already
 * navigates directly to the creation form route /inventory/new.)
 */
import { StyleSheet, View } from 'react-native'
import { Package } from 'lucide-react-native'

import { useShellContentInsets } from '@/components/shell'
import { EmptyState } from '@/ui/EmptyState'
import { SPACE, SURFACE_BACKGROUND } from '@/theme/tokens'

export default function InventoryScreen() {
  const contentInsets = useShellContentInsets()

  return (
    <View
      style={[
        styles.screen,
        { paddingTop: contentInsets.top, paddingBottom: contentInsets.bottom },
      ]}
    >
      <EmptyState
        icon={Package}
        title="Inventory"
        description="This workspace opens in the next implementation batch."
      />
    </View>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
    paddingHorizontal: SPACE.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
