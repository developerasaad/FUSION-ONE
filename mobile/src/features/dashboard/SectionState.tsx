// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SectionState — the shared per-section state presentations of the mobile
 * dashboard (the counterpart of the web target's features/dashboard/
 * SectionState.tsx): the inline error + Retry, the refresh indication and
 * the refresh-failed indication.
 *
 * STATUS-SLOT OWNERSHIP (the geometry contract): the status slot reserves
 * NO permanent vertical space — a region that is quiet renders NOTHING (no
 * blank band, no reserved strip whose only content is absence), and a
 * state indication that appears EXPANDS the card naturally within its
 * existing content flow. Permanent interface geometry means the chart,
 * the meter, the header and the data regions keep their allocated
 * geometry — it never means permanently allocating a large empty area
 * for hypothetical messages. The consuming cards render the slot only
 * while a state indication exists (the quiet states contribute no node at
 * all), so a notice appearing or disappearing is the card's own honest
 * content change — never a pre-reserved blank that pretends to be
 * structure.
 */
import { StyleSheet, Text, View } from 'react-native'

import { Button } from '@/ui/Button'
import { DANGER, FONT, SPACE, TEXT_DISABLED, TEXT_SECONDARY } from '@/theme/tokens'

// The ONE section-state derivation (deferred / loading / refreshing /
// refreshFailed / error) is the core's — re-exported beside the
// presentations so the section components import the shared vocabulary from
// their feature module.
export { sectionStates, type SectionStates } from '@fusion-one/core'

/** The status region a card renders ONLY while a state indication exists
 * (a quiet section renders no node at all — see the ownership contract
 * above; the region takes exactly the height its message needs). */
export function SectionStatusSlot({ children }: { children: React.ReactNode }) {
  return <View style={styles.slot}>{children}</View>
}

/** The one shared per-section error presentation with an individual Retry
 *  (rendered inside an EXISTING content region — the region keeps its
 *  allocated geometry). */
export function SectionError({ onRetry, message }: { onRetry: () => void; message: string }) {
  return (
    <View style={styles.errorBlock}>
      <Text style={styles.errorText}>{message}</Text>
      <Button title="Retry" variant="outline" onPress={onRetry} />
    </View>
  )
}

/** The compact one-line error + Retry for a card's reserved status slot. */
export function SectionErrorInline({ onRetry, message }: { onRetry: () => void; message: string }) {
  return (
    <View style={styles.inlineRow} accessibilityRole="alert">
      <Text style={styles.errorText}>{message}</Text>
      <Button title="Retry" variant="outline" onPress={onRetry} />
    </View>
  )
}

/** The quiet refresh indication (never blocks interaction). */
export function SectionRefreshing({ active }: { active: boolean }) {
  if (!active) return null
  return (
    <Text style={styles.refreshing} accessibilityLabel="Updating">
      Updating…
    </Text>
  )
}

/** The refresh-failure indication: the cached data stays presented; the
 *  Retry re-runs the section's request. */
export function SectionRefreshFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <Text
      accessibilityRole="button"
      accessibilityLabel="Update failed. Retry"
      onPress={onRetry}
      style={styles.refreshFailed}
    >
      Update failed · Retry
    </Text>
  )
}

/** The quiet "Loading…" indication for a section's plot region. */
export function SectionLoadingNotice() {
  return (
    <View style={styles.errorBlock}>
      <Text style={styles.loadingText}>Loading…</Text>
    </View>
  )
}

export function SectionUnavailableNote({ children }: { children: string }) {
  return (
    <Text style={styles.note} accessibilityLabel={children}>
      {children}
    </Text>
  )
}

const styles = StyleSheet.create({
  slot: {
    alignItems: 'center',
    alignSelf: 'stretch',
  },
  inlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.md,
    flexWrap: 'wrap',
  },
  errorBlock: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.sm,
    paddingVertical: SPACE.lg,
  },
  errorText: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
    textAlign: 'center',
    flexShrink: 1,
  },
  loadingText: {
    fontSize: FONT.body,
    color: TEXT_DISABLED,
  },
  refreshing: {
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_DISABLED,
  },
  refreshFailed: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: DANGER,
  },
  note: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    textAlign: 'center',
  },
})
