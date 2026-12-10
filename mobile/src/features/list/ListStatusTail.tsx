// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The mobile list-status tail — the shared bottom-of-content status region
 * every FlatList register renders as its ListFooterComponent (the mobile
 * mirror of the web target's list-page/ListStatusTail: the register UX
 * reference for "Load more" behavior).
 *
 * ONE fixed-height status row that clearly separates the states:
 *
 *   still loading     → the quiet "Loading more…" band (rows above never
 *                       move — the fallback for when the user outruns the
 *                       onEndReached prefetch);
 *   failed            → "Couldn't load more." + Try again (loaded rows
 *                       preserved, cursor untouched);
 *   exhausted         → nothing at all (the data source has no more
 *                       records — the list simply ends, with no terminal
 *                       message);
 *   idle, pages left  → nothing (onEndReached works quietly).
 *
 * The fixed height keeps state changes from shifting any layout, and the
 * states never overlap: a pending request is never reported as the end.
 */
import { RotateCw } from 'lucide-react-native'
import { StyleSheet, Text, View } from 'react-native'

import { Button } from '@/ui/Button'
import { withAlpha } from '@/ui/color'
import { BORDER, DANGER, FONT, SPACE, SURFACE_CARD, TEXT_SECONDARY } from '@/theme/tokens'
import type { ListPagination } from './use-list-pagination'

export interface ListStatusTailProps {
  pagination: ListPagination
  /** Rows are on screen (the tail never renders for an empty list). */
  hasRows: boolean
}

export function ListStatusTail({ pagination, hasRows }: ListStatusTailProps) {
  // The first load (and its failure) is owned by the empty/skeleton states,
  // never by the pagination tail.
  if (!hasRows || pagination.isLoadingFirst || pagination.initialFailed) return null

  if (pagination.loadFailed) {
    return (
      <View style={styles.band}>
        <Text style={styles.failed}>Couldn&apos;t load more.</Text>
        <Button title="Try again" variant="outline" onPress={pagination.retry} />
      </View>
    )
  }

  if (pagination.isFetchingNext) {
    return (
      <View style={styles.band}>
        <Text style={styles.loading}>Loading more…</Text>
      </View>
    )
  }

  // Exhausted — the natural end; no terminal footer message.
  return null
}

export interface ListFirstLoadErrorProps {
  onRetry: () => void
  message: string
}

/** The shared initial-load failure block (distinct from an empty list). */
export function ListFirstLoadError({ onRetry, message }: ListFirstLoadErrorProps) {
  return (
    <View style={styles.errorBlock}>
      <RotateCw size={20} color={withAlpha(DANGER, 0.6)} />
      <Text style={styles.errorTitle}>{message}</Text>
      <Text style={styles.errorBody}>Something went wrong. Please try again.</Text>
      <Button title="Retry" variant="outline" onPress={onRetry} />
    </View>
  )
}

const styles = StyleSheet.create({
  band: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    backgroundColor: withAlpha(SURFACE_CARD, 0.6),
    paddingHorizontal: SPACE.lg,
  },
  loading: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
  },
  failed: {
    flexShrink: 1,
    fontSize: FONT.body,
    color: DANGER,
  },
  errorBlock: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.sm,
    padding: SPACE.xl,
  },
  errorTitle: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
  errorBody: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
})
