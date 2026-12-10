// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PartyDetailScreen — the party detail surface of the mobile application
 * (the pushed route /parties/[id]; the behavioral reference is the web
 * target's PartyDetailPage — the mobile-appropriate presentation of the
 * same core contracts):
 *
 *   - the party's profile (the narrow per-id read — a GLOBAL entity, no FY):
 *     the avatar initial, the name, the phone · address line;
 *   - the outstanding position — the FY-scoped per-party ledger row
 *     (usePartiesLedgerMap over /api/parties/ledger: period totals + the
 *     cross-FY dues) as the four summary tiles: Sales, Sales Due,
 *     Purchases, Purchase Due (the exact queries the web detail renders);
 *   - the transaction history tabs (Sales / Purchases / Documents): the
 *     two invoice lists are the canonical /api/sales + /api/purchases
 *     registers reused with the `party_id` filter — the SAME paginated
 *     contract the working registers use, as scroll-to-load-more lists
 *     (independent queries per tab; switching tabs never refetches the
 *     other list); the Documents tab is the party's document-attachment
 *     surface;
 *   - the create/edit party flow — the shared PartyFormSheet (the web
 *     PartyFormModal's exact field set + validation), opened from the
 *     party block's Edit row. Delete/lifecycle actions: the web exposes
 *     NONE for a party — so does the mobile surface.
 *
 * FY CONTEXT (the seam, wired): the ledger + the invoice tabs follow the
 * explicit historical FY context (features/fy/fy-context — null in normal
 * operation, a closed-fy id while the user deliberately browses history
 * from the Financial Year screen); the backend's resolved-FY echo (the
 * ledger response's first page) labels the tabs.
 */
import { useState } from 'react'
import { useLocalSearchParams, useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native'
import { Pencil, Users } from 'lucide-react-native'

import type { Party, PartyLedgerTotals, PartyPurchaseRow, PartySaleRow } from '@fusion-one/core'
import { formatMoney, formatPhoneDisplay } from '@fusion-one/core'
import { BORDER, DANGER, FONT, INDIGO, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { withAlpha } from '@/ui/color'
import { Button } from '@/ui/Button'
import { EmptyState } from '@/ui/EmptyState'
import { MoneyText } from '@/ui/MoneyText'
import { ScreenHeader } from '@/components/ScreenHeader'
import { HistoricalFYBanner } from '@/components/HistoricalFYBanner'
import { useHistoricalFY } from '@/features/fy/fy-context'
import { Skeleton } from '@/ui/Skeleton'
import { StatusBadge } from '@/ui/StatusBadge'
import { useInfiniteListPagination } from '@/features/list/use-list-pagination'
import { ListFirstLoadError, ListStatusTail } from '@/features/list/ListStatusTail'
import { PartyDocumentsSection } from './PartyDocumentsSection'
import { PartyFormSheet } from './PartyFormSheet'
import { usePartyDetail, usePartyInvoices, usePartiesLedgerMap } from './api'

type Tab = 'sales' | 'purchases' | 'documents'

const ZERO_SUMMARY = (partyId: string): PartyLedgerTotals => ({
  partyId,
  salesTotal: 0,
  salesDue: 0,
  purchasesTotal: 0,
  purchasesDue: 0,
})

/** One invoice-history row of the Sales/Purchases tabs (the web tab list's
 *  cell composition in the native list pattern). */
function InvoiceRow({ row, kind }: { row: PartySaleRow | PartyPurchaseRow; kind: 'sales' | 'purchases' }) {
  const router = useRouter()
  const cancelled = row.status === 'cancelled'
  const total = 'final_total' in row ? row.final_total : row.total
  const due = Number(row.due)

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${kind === 'sales' ? 'Invoice' : 'Bill'} ${row.bill_number}, ${formatMoney(total)} rupees${due > 0 ? `, ${formatMoney(due)} due` : ''}`}
      accessibilityHint="Open the record"
      onPress={() =>
        router.push(
          (kind === 'sales'
            ? { pathname: '/sales/[id]', params: { id: row.id } }
            : { pathname: '/purchases/[id]', params: { id: row.id } }) as Href,
        )
      }
      style={({ pressed }) => [styles.rowCard, pressed && styles.rowPressed, cancelled && styles.rowCancelled]}
    >
      <View style={styles.rowMain}>
        <Text numberOfLines={1} style={[styles.billNumber, cancelled && styles.cancelledText]}>
          {row.bill_number}
        </Text>
        {cancelled ? (
          <StatusBadge tone="bad">Cancelled</StatusBadge>
        ) : null}
        <Text numberOfLines={1} style={styles.dateText}>
          {row.date}
        </Text>
      </View>
      <View style={styles.rowRight}>
        <MoneyText value={total} size="sm" tone={cancelled ? 'muted' : 'default'} />
        <Text style={[styles.dueText, due > 0 ? styles.dueOwed : styles.dueClear]}>
          Due ₹{formatMoney(due)}
        </Text>
      </View>
    </Pressable>
  )
}

export function PartyDetailScreen() {
  const params = useLocalSearchParams<{ id: string }>()
  const id = typeof params.id === 'string' ? params.id : ''

  const partyQuery = usePartyDetail(id)
  // The FY-scoped paginated ledger — accumulated into the per-party keyed
  // view for the summary tiles. `fy` follows the explicit historical
  // context: null in normal operation (the backend resolves the open year
  // itself), a closed-fy id while the user browses history; the first
  // page's echo labels what is shown.
  const { fy } = useHistoricalFY()
  const { map: ledgerMap, isLoading: ledgerLoading, fyEcho } = usePartiesLedgerMap(fy)

  const [tab, setTab] = useState<Tab>('sales')
  const [editOpen, setEditOpen] = useState(false)

  const salesQuery = usePartyInvoices('sales', id, fy, tab === 'sales')
  const purchasesQuery = usePartyInvoices('purchases', id, fy, tab === 'purchases')
  // BOTH paginations resolve unconditionally (the hook order stays constant
  // across every render — the inactive tab's guards simply never fire).
  const salesPagination = useInfiniteListPagination(salesQuery)
  const purchasesPagination = useInfiniteListPagination(purchasesQuery)

  const party = partyQuery.data ?? null
  const partyPending = partyQuery.isLoading

  // FY ledger summary for this party — the per-party keyed view of the
  // FY-scoped paginated ledger (falls back to zero totals while the
  // party's row has not been loaded into the accumulated pages).
  const summary = ledgerMap.get(id) ?? ZERO_SUMMARY(id)
  const fyLabel = fyEcho?.label

  const handleEdited = (saved: Party) => {
    // invalidateParties() covered the detail cache already (the sheet calls
    // it); nothing further — the saved party refreshes in place.
    setEditOpen(false)
  }

  // ── Not-found / error (the party block) ──────────────────────────────────
  if (partyQuery.isError) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Party" fallbackHref="/parties" />
        <View style={styles.errorBlock}>
          <Text style={styles.errorTitle}>Failed to load party.</Text>
          <Button title="Retry" variant="outline" onPress={() => void partyQuery.refetch()} />
        </View>
      </View>
    )
  }
  // Not-found only once the query has actually settled — while it pends
  // the REAL page renders below (loading ≠ not-found). No FY gate.
  if (!party && !partyQuery.isLoading) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Party" fallbackHref="/parties" />
        <View style={styles.errorBlock}>
          <EmptyState icon={Users} title="Party not found." />
        </View>
      </View>
    )
  }

  /** The party block + the tabs strip (shared by both layouts below). */
  const headBlock = (
    <>
      <HistoricalFYBanner />
      <View style={styles.card}>
        <View style={styles.partyRow}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>
              {partyPending ? '—' : party!.name.charAt(0).toUpperCase()}
            </Text>
          </View>
          <View style={styles.partyTextBlock}>
            {partyPending ? (
              <>
                <Skeleton width={140} height={16} />
                <Skeleton width={180} height={12} />
              </>
            ) : (
              <>
                <Text numberOfLines={1} style={styles.partyName}>
                  {party!.name}
                </Text>
                <Text numberOfLines={1} style={styles.partyLine}>
                  {[
                    party!.number != null ? formatPhoneDisplay(party!.number) : null,
                    party!.address ?? null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || '—'}
                </Text>
              </>
            )}
          </View>
        </View>

        {/* The summary tiles — the FY ledger summary for this party (period
            totals + the CURRENT cross-FY outstanding position; falls back
            to zero totals while the ledger pages load in). */}
        <View style={styles.tileGrid}>
          {([
            ['Sales', summary.salesTotal, false],
            ['Sales Due', summary.salesDue, true],
            ['Purchases', summary.purchasesTotal, false],
            ['Purchase Due', summary.purchasesDue, true],
          ] as const).map(([label, value, isDue]) => (
            <View key={label} style={styles.tile}>
              <Text style={styles.tileLabel}>{label}</Text>
              {ledgerLoading ? (
                <Skeleton width={72} height={14} />
              ) : (
                <MoneyText
                  value={value}
                  size="sm"
                  tone={isDue && value > 0 ? 'danger' : 'muted'}
                />
              )}
            </View>
          ))}
        </View>

        {/* The edit action — the shared PartyFormSheet (the web PartyFormModal's
            exact field set + validation). No delete/lifecycle action exists
            for a party anywhere in the web target — none here either. */}
        {!partyPending ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Edit party"
            accessibilityHint="Opens the edit-party sheet"
            onPress={() => setEditOpen(true)}
            style={({ pressed }) => [styles.editRow, pressed && styles.editRowPressed]}
          >
            <Pencil size={16} color={TEXT_SECONDARY} />
            <Text style={styles.editRowLabel}>Edit Party</Text>
          </Pressable>
        ) : null}
      </View>

      {/* The tabs strip + the resolved-FY label (the ledger echo). */}
      <View style={styles.tabsRow}>
        <View style={styles.tabTrack}>
          {(['sales', 'purchases', 'documents'] as const).map((t) => (
            <Pressable
              key={t}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === t }}
              accessibilityLabel={`Show ${t}`}
              onPress={() => setTab(t)}
              style={[styles.tabSegment, tab === t && styles.tabSegmentActive]}
            >
              <Text style={[styles.tabLabel, tab === t && styles.tabLabelActive]}>
                {t === 'sales' ? 'Sales' : t === 'purchases' ? 'Purchases' : 'Documents'}
              </Text>
            </Pressable>
          ))}
        </View>
        {tab !== 'documents' && fyLabel != null ? (
          <Text numberOfLines={1} style={styles.fyLabel}>
            {fyLabel}
          </Text>
        ) : null}
      </View>
    </>
  )

  // ── The Documents tab: the block scrolls with the document surface (the
  //    document list renders as content — the same layout the web tab uses;
  //    no register-style virtualization for metadata rows). ─────────────────
  if (tab === 'documents') {
    return (
      <View style={styles.screen}>
        <ScreenHeader title={party?.name ?? 'Party'} fallbackHref="/parties" />
        <FlatList
          style={styles.scroll}
          contentContainerStyle={styles.content}
          data={[]}
          renderItem={() => null}
          ListHeaderComponent={
            <View>
              {headBlock}
              <PartyDocumentsSection partyId={id} />
            </View>
          }
          keyboardShouldPersistTaps="handled"
        />
        <PartyFormSheet
          visible={editOpen}
          onClose={() => setEditOpen(false)}
          onSuccess={handleEdited}
          initialData={party}
        />
      </View>
    )
  }

  // ── The Sales / Purchases tabs: the party block + tabs stay as the list
  //    header; the invoice rows own the scroll (the register's
  //    scroll-to-load contract). ────────────────────────────────────────────
  const query = tab === 'sales' ? salesQuery : purchasesQuery
  const pagination = tab === 'sales' ? salesPagination : purchasesPagination
  const rows = query.data?.pages.flatMap((p) => p.items) ?? []

  const listEmpty = () => {
    if (pagination.isLoadingFirst) {
      return (
        <View style={styles.skeletonBlock}>
          {Array.from({ length: 4 }, (_, i) => (
            <View key={i} style={styles.rowCard}>
              <Skeleton width={120} height={14} />
              <Skeleton width={180} height={12} />
            </View>
          ))}
        </View>
      )
    }
    if (pagination.initialFailed) {
      return (
        <ListFirstLoadError
          message={`Couldn't load the ${tab === 'sales' ? 'sales' : 'purchases'}.`}
          onRetry={pagination.retryInitial}
        />
      )
    }
    return (
      <EmptyState
        title={`No ${tab === 'sales' ? 'sales' : 'purchases'} found for this party in the selected financial year.`}
      />
    )
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader title={party?.name ?? 'Party'} fallbackHref="/parties" />
      <FlatList
        style={styles.scroll}
        contentContainerStyle={styles.content}
        data={rows}
        keyExtractor={(row) => row.id}
        renderItem={({ item }) => <InvoiceRow row={item} kind={tab} />}
        ListHeaderComponent={headBlock}
        ListEmptyComponent={listEmpty()}
        ListFooterComponent={<ListStatusTail pagination={pagination} hasRows={rows.length > 0} />}
        onEndReached={pagination.loadMore}
        onEndReachedThreshold={0.5}
        keyboardShouldPersistTaps="handled"
      />

      {/* Edit Party — the shared create/edit sheet (the detail's edit flow). */}
      <PartyFormSheet
        visible={editOpen}
        onClose={() => setEditOpen(false)}
        onSuccess={handleEdited}
        initialData={party}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  scroll: {
    flex: 1,
  },
  content: {
    padding: SPACE.lg,
    gap: SPACE.md,
    paddingBottom: SPACE.xl,
  },
  errorBlock: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.md,
    padding: SPACE.xl,
  },
  errorTitle: {
    fontSize: FONT.bodyLarge,
    fontWeight: '600',
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
  card: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.lg,
    gap: SPACE.md,
  },
  partyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: withAlpha(INDIGO, 0.08),
  },
  avatarText: {
    fontSize: FONT.bodyLarge,
    fontWeight: '700',
    color: INDIGO,
  },
  partyTextBlock: {
    flexShrink: 1,
    gap: 2,
  },
  partyName: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  partyLine: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  tileGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACE.sm,
  },
  tile: {
    flex: 1,
    flexGrow: 1,
    flexBasis: '44%',
    backgroundColor: SURFACE_BACKGROUND,
    borderRadius: RADIUS.sm,
    paddingVertical: SPACE.md,
    paddingHorizontal: SPACE.sm,
    alignItems: 'center',
    gap: SPACE.xs,
  },
  tileLabel: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  editRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
  },
  editRowPressed: {
    opacity: 0.6,
  },
  editRowLabel: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  tabsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  tabTrack: {
    flexDirection: 'row',
    backgroundColor: SURFACE_BACKGROUND,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    padding: 2,
  },
  tabSegment: {
    minHeight: 36,
    paddingHorizontal: SPACE.md,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: RADIUS.sm,
  },
  tabSegmentActive: {
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
  },
  tabLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
  tabLabelActive: {
    color: TEXT_PRIMARY,
  },
  fyLabel: {
    flexShrink: 1,
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  rowCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.md,
    minHeight: 64,
  },
  rowPressed: {
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.03),
  },
  rowCancelled: {
    opacity: 0.55,
  },
  rowMain: {
    flex: 1,
    gap: 2,
  },
  billNumber: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  cancelledText: {
    color: TEXT_DISABLED,
    textDecorationLine: 'line-through',
  },
  dateText: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  rowRight: {
    alignItems: 'flex-end',
    gap: 2,
  },
  dueText: {
    fontSize: FONT.caption,
    fontVariant: ['tabular-nums'],
  },
  dueOwed: {
    color: DANGER,
    fontWeight: '600',
  },
  dueClear: {
    color: TEXT_DISABLED,
  },
  skeletonBlock: {
    gap: SPACE.sm,
  },
})
