// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /home — the Home tab (§37). The dashboard workspace (the five
 * independently loaded sections of the web target) is deliberate
 * functional-parity work of the dashboard batch; this screen renders the
 * honest placeholder surface inside the shell until then — no fabricated
 * metrics, no fake cards.
 */
import { StyleSheet, View } from 'react-native'
import { Home } from 'lucide-react-native'

import { useShellContentInsets } from '@/components/shell'
import { EmptyState } from '@/ui/EmptyState'
import { SPACE, SURFACE_BACKGROUND } from '@/theme/tokens'

export default function HomeScreen() {
  const contentInsets = useShellContentInsets()

  return (
    <View
      style={[
        styles.screen,
        { paddingTop: contentInsets.top, paddingBottom: contentInsets.bottom },
      ]}
    >
      <EmptyState
        icon={Home}
        title="Home"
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
