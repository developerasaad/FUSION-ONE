// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PurchaseDetailScreen — the purchase detail surface of the mobile
 * application (the pushed route /purchases/[id]; the behavioral reference is
 * the web target's PurchaseDetailPage — the mobile-appropriate presentation
 * of the same core contracts): the full detail over GET /api/purchases/{id}
 * (the bill with its party embed, the line items with their purchased-device
 * inventory embeds, the document version presence, the bill row's
 * authoritative totals) plus the bill's payment history (GET
 * /api/purchases/{id}/payments).
 *
 * PAYING THE SUPPLIER is the one full payment action this batch mirrors
 * from the web detail's sidebar: the Pay Party control opens the native
 * PayPartySheet — the SAME core payment submission the web PaymentDialog
 * performs (the action-scoped payment-context fetch + the purchase payments
 * endpoint + the centralized semantic invalidation). The same rule as the
 * web sidebar's action: not cancelled, due > 0 (the backend authorizes the
 * actual payment through the context contract).
 *
 * THE DOCUMENT PIPELINE (milestone 5, mandate §68–§72): the Document card
 * renders the canonical document actions — Preview · Save PDF · Share ·
 * Print operating on the ONE backend-rendered artifact (the acquisition
 * ladder in features/documents), plus the backend-owned WhatsApp send;
 * per-payment Send Receipt + the whole-history Send Payment Statement
 * mirror the web detail's PaymentsDialog. The remaining bill write
 * (cancel) renders as a clearly-disabled "Next batch" row — never a fake
 * button. The card structure stays mounted through loading (placeholder
 * skeletons in the permanent regions) and a first-request failure renders
 * the local Retry over the intact structure.
 */
import { useState } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { Ban, RefreshCw, Wallet } from 'lucide-react-native'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import type { PurchaseDetail } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { MoneyText } from '@/ui/MoneyText'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Skeleton } from '@/ui/Skeleton'
import { StatusBadge } from '@/ui/StatusBadge'
import { SectionHeading } from '@/ui/SectionHeading'
import { PayPartySheet } from '@/features/payments/PayPartySheet'
import { useInvoicePayments } from '@/features/payments/api'
import { ReceiptSendButton, useReceiptSend, useStatementSend } from '@/features/payments/receipt-send'
import { DocumentActionsSection } from '@/features/documents/DocumentActionsSection'
import { purchasesKeys, usePurchaseDetail } from './api'
import { INVOICE_STATUS_PRESENTATION, deriveInvoiceStatus } from '@/features/sales/invoice-status'

// ── The permanent-region row vocabulary ─────────────────────────────────────

/** One label + value row of the summary region (placeholder-safe: the value
 *  region renders the skeleton, the em-dash or the authoritative text). */
function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <View style={styles.detailValue}>{children}</View>
    </View>
  )
}

// ── The screen ───────────────────────────────────────────────────────────────

export function PurchaseDetailScreen() {
  const queryClient = useQueryClient()
  const params = useLocalSearchParams<{ id: string }>()
  const id = typeof params.id === 'string' ? params.id : ''

  const detailQuery = usePurchaseDetail(id)
  const detail: PurchaseDetail | undefined = detailQuery.data
  const purchase = detail?.purchase ?? null
  const document = detail?.document ?? null

  const paymentsQuery = useInvoicePayments('purchase', id, !!purchase)
  const payments = paymentsQuery.data ?? []

  const unresolved = !purchase && !detailQuery.isError
  const cancelled = purchase?.status === 'cancelled'
  const statusPresentation = purchase
    ? INVOICE_STATUS_PRESENTATION[
        deriveInvoiceStatus(purchase.status, Number(purchase.paid), Number(purchase.due))
      ]
    : null
  const due = purchase != null ? Number(purchase.due) : null
  // The same availability rule as the web detail's sidebar action: not
  // cancelled, due > 0 (no historical browse context exists on mobile —
  // the payment-context contract stays the authoritative gate inside the
  // sheet; the backend authorizes the actual payment).
  const canPay = !!purchase && !cancelled && (due ?? 0) > 0

  const [paySheetOpen, setPaySheetOpen] = useState(false)
  const openPayParty = () => {
    if (!purchase) return
    setPaySheetOpen(true)
  }
  const handleRecorded = () => {
    void queryClient.invalidateQueries({ queryKey: purchasesKeys.detail(id) })
  }

  // The per-payment receipt sends + the whole-history payment statement
  // (the backend-owned WhatsApp deliveries — the mobile mirror of the web
  // detail's PaymentsDialog rows and footer action; purchase payments are
  // the payment-out direction).
  const receiptSend = useReceiptSend('out')
  const statementSend = useStatementSend(id, 'purchase')

  if (detailQuery.isError) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Bill" fallbackHref="/purchases" />
        <View style={styles.errorBlock}>
          <RefreshCw size={24} color={TEXT_DISABLED} />
          <Text style={styles.errorTitle}>The bill could not be loaded.</Text>
          <Text style={styles.errorNote}>Please try again.</Text>
          <Button title="Retry" variant="outline" onPress={() => void detailQuery.refetch()} />
        </View>
      </View>
    )
  }

  const items = detail?.items ?? []

  return (
    <View style={styles.screen}>
      <ScreenHeader title={purchase?.bill_number ?? 'Bill'} fallbackHref="/purchases" />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, { paddingBottom: SPACE.xl }]}
        keyboardShouldPersistTaps="handled"
      >
        {/* The cancelled banner — a stable banner above the workspace. */}
        {cancelled ? (
          <View style={styles.cancelledBanner}>
            <Ban size={18} color={DANGER} />
            <View style={styles.cancelledTextBlock}>
              <Text style={styles.cancelledTitle}>This bill has been cancelled</Text>
              <Text style={styles.cancelledBody}>
                The recorded purchase and its payments are no longer part of the business totals.
              </Text>
            </View>
          </View>
        ) : null}

        {/* The summary card — the bill, the supplier, the date, the derived
            status and the authoritative totals. The regions stay mounted
            through the unresolved state (placeholder values only). */}
        <View style={styles.card}>
          <View style={styles.summaryHead}>
            <View style={styles.summaryHeadText}>
              {unresolved ? (
                <Skeleton width={120} height={20} />
              ) : (
                <Text numberOfLines={1} style={styles.billNumber}>
                  {purchase?.bill_number ?? '—'}
                </Text>
              )}
              <Text numberOfLines={1} style={styles.partyLine}>
                {purchase?.parties?.name != null ? `Purchase bill · ${purchase.parties.name}` : 'Purchase bill'}
              </Text>
              <Text numberOfLines={1} style={styles.dateLine}>
                {purchase?.date ?? ''}
              </Text>
            </View>
            {statusPresentation != null ? (
              <StatusBadge tone={statusPresentation.tone}>{statusPresentation.label}</StatusBadge>
            ) : null}
          </View>
          <View style={styles.totalsBlock}>
            <DetailRow label="Total">
              {unresolved ? (
                <Skeleton width={96} height={18} />
              ) : (
                <MoneyText value={Number(purchase?.total ?? 0)} />
              )}
            </DetailRow>
            <DetailRow label="Paid">
              {unresolved ? (
                <Skeleton width={96} height={18} />
              ) : (
                <MoneyText value={Number(purchase?.paid ?? 0)} tone={Number(purchase?.paid ?? 0) > 0 ? 'success' : 'muted'} />
              )}
            </DetailRow>
            <DetailRow label="Due">
              {unresolved ? (
                <Skeleton width={96} height={18} />
              ) : (
                <MoneyText value={Number(purchase?.due ?? 0)} tone={(due ?? 0) > 0 ? 'danger' : 'muted'} />
              )}
            </DetailRow>
          </View>
        </View>

        {/* The payment action — the full core payment submission this batch
            mirrors from the web detail's supplier-settlement sidebar. */}
        {canPay ? (
          <Button
            title="Pay Party"
            onPress={openPayParty}
            icon={Wallet}
            accessibilityHint="Opens the record-payment sheet"
          />
        ) : null}

        {/* The items card — the bill's recorded lines with their
            purchased-device inventory embeds (identity + the bill's own
            recorded line cost). */}
        <View style={styles.card}>
          <SectionHeading title={`Items${items.length > 0 ? ` · ${items.length}` : ''}`} />
          {unresolved ? (
            <View style={styles.itemRowsSkeleton}>
              <Skeleton width="100%" height={44} />
              <Skeleton width="80%" height={44} />
            </View>
          ) : items.length === 0 ? (
            <Text style={styles.emptyNote}>No devices recorded on this bill.</Text>
          ) : (
            <View style={styles.itemList}>
              {items.map((item) => {
                const device = item.inventory_items ?? null
                const identity =
                  device != null
                    ? [device.brand, device.model].filter(Boolean).join(' ') || device.imei
                    : 'Device'
                const spec = device != null
                  ? [
                      device.ram_rom,
                      device.color,
                      device.status === 'in_stock' ? 'In stock' : device.status === 'sold' ? 'Sold' : null,
                    ]
                      .filter((v): v is string => v != null && v.length > 0)
                      .join(' · ')
                  : ''
                // The bill's recorded line cost (the migration-0020
                // snapshot) — the recorded inventory cost only as the honest
                // pre-bill fallback, rendered verbatim otherwise.
                const lineCost = item.item_cost ?? device?.purchase_price ?? null
                return (
                  <View key={item.id} style={styles.itemRow}>
                    <View style={styles.itemTextBlock}>
                      <Text numberOfLines={1} style={styles.itemTitle}>
                        {identity}
                      </Text>
                      {device?.imei != null ? (
                        <Text numberOfLines={1} style={styles.itemSpec}>
                          {device.imei}
                        </Text>
                      ) : null}
                      {spec !== '' ? (
                        <Text numberOfLines={1} style={styles.itemSpec}>
                          {spec}
                        </Text>
                      ) : null}
                    </View>
                    <MoneyText value={lineCost} size="sm" tone="muted" />
                  </View>
                )
              })}
            </View>
          )}
        </View>

        {/* The payments card — the bill's payment history (every payment
            recorded against it, oldest first). */}
        <View style={styles.card}>
          <SectionHeading title="Payments" description="Every payment recorded against this bill" />
          {paymentsQuery.isLoading ? (
            <View style={styles.itemRowsSkeleton}>
              <Skeleton width="100%" height={36} />
              <Skeleton width="70%" height={36} />
            </View>
          ) : paymentsQuery.isError ? (
            <View style={styles.inlineState}>
              <Text style={styles.emptyNote}>Couldn&apos;t load the payments.</Text>
              <Button
                title="Retry"
                variant="outline"
                onPress={() => void paymentsQuery.refetch()}
              />
            </View>
          ) : payments.length === 0 ? (
            <Text style={styles.emptyNote}>No payments recorded yet.</Text>
          ) : (
            <View style={styles.itemList}>
              {payments.map((payment) => (
                <View key={payment.id} style={styles.itemRow}>
                  <View style={styles.itemTextBlock}>
                    <Text numberOfLines={1} style={styles.itemTitle}>
                      {payment.date}
                    </Text>
                    <Text numberOfLines={1} style={styles.itemSpec}>
                      {[payment.payment_modes?.name ?? null, payment.bank_accounts?.name ?? null]
                        .filter((v): v is string => v != null)
                        .join(' · ') || '—'}
                    </Text>
                  </View>
                  <View style={styles.itemMoneyBlock}>
                    <MoneyText value={payment.amount} size="sm" tone="danger" />
                    <ReceiptSendButton
                      busy={receiptSend.sendingId === payment.id}
                      disabled={receiptSend.sendingId !== null && receiptSend.sendingId !== payment.id}
                      onPress={() => void receiptSend.sendReceipt(payment.id)}
                    />
                  </View>
                </View>
              ))}
              {/* The whole-history payment statement — the backend-owned
                  delivery (the web PaymentsDialog's footer action). */}
              <Button
                title={statementSend.isSending ? 'Sending statement…' : 'Send Payment Statement'}
                variant="outline"
                onPress={() => void statementSend.sendStatement()}
                loading={statementSend.isSending}
                disabled={receiptSend.sendingId !== null}
                fullWidth
              />
            </View>
          )}
        </View>

        {/* The document card — the version presence + the canonical
            document actions (Preview · Save · Share · Print over the ONE
            backend-rendered artifact, + the backend-owned WhatsApp send).
            On the native target the artifact actions render as the honest
            capability note — never fake buttons. */}
        <View style={styles.card}>
          <SectionHeading
            title="Document"
            description={
              document != null
                ? `Bill PDF available (version ${document.version})`
                : unresolved
                  ? ''
                  : 'The bill PDF is not currently renderable.'
            }
          />
          <DocumentActionsSection
            invoiceId={id}
            invoiceType="purchase"
            version={document?.version}
            renderable={document != null}
            noun="Bill"
            billNumber={purchase?.bill_number ?? null}
          />
        </View>
      </ScrollView>

      {/* Pay Party — the native sheet over the same core payment submission
          the web PaymentDialog performs (purchases side). */}
      {purchase != null ? (
        <PayPartySheet
          visible={paySheetOpen}
          onClose={() => setPaySheetOpen(false)}
          onRecorded={handleRecorded}
          bill={{
            id: purchase.id,
            billNumber: purchase.bill_number,
            partyName: purchase.parties?.name ?? null,
            total: Number(purchase.total),
            paid: Number(purchase.paid),
            due: Number(purchase.due),
          }}
        />
      ) : null}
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
  },
  errorBlock: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.sm,
    padding: SPACE.xl,
  },
  errorTitle: {
    fontSize: FONT.bodyLarge,
    fontWeight: '600',
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
  errorNote: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
  },
  cancelledBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACE.md,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    backgroundColor: SURFACE_CARD,
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.md,
  },
  cancelledTextBlock: {
    flexShrink: 1,
    gap: 2,
  },
  cancelledTitle: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: DANGER,
  },
  cancelledBody: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  card: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.lg,
    gap: SPACE.md,
  },
  summaryHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  summaryHeadText: {
    flexShrink: 1,
    gap: 2,
  },
  billNumber: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  partyLine: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  dateLine: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  totalsBlock: {
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
    gap: SPACE.sm,
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  detailLabel: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
  },
  detailValue: {
    alignItems: 'flex-end',
  },
  itemList: {
    gap: SPACE.md,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  itemTextBlock: {
    flexShrink: 1,
    gap: 2,
  },
  itemMoneyBlock: {
    alignItems: 'flex-end',
    gap: SPACE.sm,
  },
  itemTitle: {
    fontSize: FONT.body,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  itemSpec: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  itemRowsSkeleton: {
    gap: SPACE.sm,
  },
  emptyNote: {
    fontSize: FONT.body,
    color: TEXT_DISABLED,
  },
  inlineState: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
})
