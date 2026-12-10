// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /sales — the Sales tab (§37). The sales register and the sale editor are
 * deliberate functional-parity work of the sales batch; this screen renders
 * the honest placeholder surface inside the shell until then.
 */
import { StyleSheet, View } from 'react-native'
import { ShoppingCart } from 'lucide-react-native'

import { useShellContentInsets } from '@/components/shell'
import { EmptyState } from '@/ui/EmptyState'
import { SPACE, SURFACE_BACKGROUND } from '@/theme/tokens'

export default function SalesScreen() {
  const contentInsets = useShellContentInsets()

  return (
    <View
      style={[
        styles.screen,
        { paddingTop: contentInsets.top, paddingBottom: contentInsets.bottom },
      ]}
    >
      <EmptyState
        icon={ShoppingCart}
        title="Sales"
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
