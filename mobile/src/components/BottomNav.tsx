// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * BottomNav — the bottom navigation of the application shell (§37):
 * Home | Sales | [FAB slot] | Inventory | More.
 *
 * The middle slot is a RESERVED SPACE, not a destination: the CreateFab
 * overlay (rendered by the (app) layout above the bar's top edge) is
 * centered over it, and the slot itself is non-interactive (pointer-events
 * none) — the FAB can never be selected and the current tab's active state
 * is preserved when the Create sheet opens or closes (the sheet is a Modal
 * overlay; the navigation state is never touched).
 *
 * The bar respects the safe-area bottom inset (§76) and the design
 * language: the active tab is indigo (icon + caption label), inactive tabs
 * render the secondary text color; labels are ≤ 11 characters at
 * FONT.caption; every slot keeps the 44dp minimum target and carries a
 * tab accessibility role with its selected state.
 *
 * Tab switching uses router.navigate (the expo-router Tabs composition —
 * see components/shell.ts): the navigator focuses the tab route, its
 * history backBehavior makes hardware back return through the visited
 * routes exactly once, and a repeated press on the focused tab is a
 * no-op (guarded below).
 */
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { usePathname, useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { FAB_SIZE, NAV_ROW_HEIGHT, ICON_SIZE, navBarBottomPad } from '@/theme/layout'
import { BORDER, FONT, INDIGO, SPACE, SURFACE_CARD, TEXT_SECONDARY } from '@/theme/tokens'
import { SHELL_TABS, tabForPathname } from './shell'

export function BottomNav() {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const pathname = usePathname()
  const activeTab = tabForPathname(pathname)

  const pressTab = (path: string) => {
    if (path === activeTab?.path) return // repeated press: no duplicate history
    router.navigate(path)
  }

  return (
    <View
      accessibilityRole="tablist"
      style={[styles.bar, { paddingBottom: navBarBottomPad(insets.bottom) }]}
    >
      <View style={styles.row}>
        {/* Home | Sales — the left pair. */}
        <NavSlot
          tab={SHELL_TABS[0]}
          active={activeTab?.path === SHELL_TABS[0].path}
          onPress={pressTab}
        />
        <NavSlot
          tab={SHELL_TABS[1]}
          active={activeTab?.path === SHELL_TABS[1].path}
          onPress={pressTab}
        />

        {/* The FAB slot — reserved space only (never a destination). */}
        <View pointerEvents="none" style={styles.fabSlot} />

        {/* Inventory | More — the right pair. */}
        <NavSlot
          tab={SHELL_TABS[2]}
          active={activeTab?.path === SHELL_TABS[2].path}
          onPress={pressTab}
        />
        <NavSlot
          tab={SHELL_TABS[3]}
          active={activeTab?.path === SHELL_TABS[3].path}
          onPress={pressTab}
        />
      </View>
    </View>
  )
}

interface NavSlotProps {
  tab: (typeof SHELL_TABS)[number]
  active: boolean
  onPress: (path: string) => void
}

/** One tab slot: icon above a caption label, indigo when selected. */
function NavSlot({ tab, active, onPress }: NavSlotProps) {
  const color = active ? INDIGO : TEXT_SECONDARY
  const Icon = tab.icon
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={`${tab.label} tab`}
      accessibilityState={{ selected: active }}
      onPress={() => onPress(tab.path)}
      style={styles.slot}
    >
      <Icon size={ICON_SIZE.md} color={color} />
      <Text style={[styles.label, { color }]} numberOfLines={1}>
        {tab.label}
      </Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  bar: {
    alignSelf: 'stretch',
    backgroundColor: SURFACE_CARD,
    borderTopWidth: 1,
    borderTopColor: BORDER,
  },
  row: {
    height: NAV_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SPACE.xs,
  },
  slot: {
    flex: 1,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.xs,
  },
  fabSlot: {
    // The FAB plus breathing room, so its circle never crowds the
    // neighboring labels (the FAB itself overlays this slot from above).
    width: FAB_SIZE + SPACE.md * 2,
  },
  label: {
    fontSize: FONT.caption,
    fontWeight: '500',
  },
})
