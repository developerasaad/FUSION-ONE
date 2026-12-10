// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SaleDetailScreen — the sale detail surface of the mobile application
 * (the pushed route /sales/[id]; the behavioral reference is the web
 * target's SaleDetailPage — the mobile-appropriate presentation of the
 * same core contracts): the full detail over GET /api/sales/{id} (the
 * normalized SaleDetail — items, trade-ins, the document version presence,
 * the sale row's authoritative totals) plus the invoice's payment history
 * (GET /api/sales/{id}/payments).
 *
 * RECEIVING A PAYMENT is the one full payment action this batch mirrors
 * from the web detail's sidebar: the Receive Payment control opens the
 * native ReceivePaymentSheet — the SAME core payment submission the web
 * PaymentDialog performs (the action-scoped payment-context fetch + the
 * sale payments endpoint + the centralized semantic invalidation).
 *
 * THE DOCUMENT PIPELINE (milestone 5, mandate §68–§72): the Document card
 * renders the canonical document actions — Preview · Save PDF · Share ·
 * Print operating on the ONE backend-rendered artifact (the acquisition
 * ladder in features/documents), plus the backend-owned WhatsApp send;
 * per-payment Send Receipt + the whole-history Send Payment Statement
 * mirror the web detail's PaymentsDialog. The remaining invoice writes
 * (edit, cancel, delete, reminders) render as clearly-disabled "Next
 * batch" rows — never fake buttons; every state says exactly what it is.
 * The card structure stays mounted through loading (placeholder skeletons
 * in the permanent regions) and a first-request failure renders the local
 * Retry over the intact structure.
 */
import { useState } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { Ban, BellRing, Pencil, RefreshCw, Wallet } from 'lucide-react-native'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import type { LucideIcon } from 'lucide-react-native'

import type { SaleDetail } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { MoneyText } from '@/ui/MoneyText'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Skeleton } from '@/ui/Skeleton'
import { StatusBadge, type BadgeTone } from '@/ui/StatusBadge'
import { SectionHeading } from '@/ui/SectionHeading'
import { formatMoney } from '@fusion-one/core'
import { ReceivePaymentSheet } from '@/features/payments/ReceivePaymentSheet'
import { useInvoicePayments } from '@/features/payments/api'
import { ReceiptSendButton, useReceiptSend, useStatementSend } from '@/features/payments/receipt-send'
import { DocumentActionsSection } from '@/features/documents/DocumentActionsSection'
import { salesKeys, useSaleDetail } from './api'
import { INVOICE_STATUS_PRESENTATION, deriveInvoiceStatus } from './invoice-status'

// ── The permanent-region row vocabulary ─────────────────────────────────────

/** One label + value row of the summary region (placeholder-safe: the value
 *  region renders the skeleton, the em-dash or the authoritative text). */
function DetailRow({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <View style={styles.detailValue}>{children}</View>
    </View>
  )
}

/** One clearly-disabled next-batch row — a real indication of future
 *  functionality, never a fake button: no press behavior, the muted
 *  "Next batch" badge beside the honest label. */
function NextBatchRow({ label, icon: Icon }: { label: string; icon: LucideIcon }) {
  return (
    <View style={styles.nextBatchRow} accessibilityLabel={`${label} — arrives in the next implementation batch`}>
      <Icon size={18} color={TEXT_DISABLED} />
      <Text numberOfLines={1} style={styles.nextBatchLabel}>
        {label}
      </Text>
      <StatusBadge tone="neutral">Next batch</StatusBadge>
    </View>
  )
}

// ── The screen ───────────────────────────────────────────────────────────────

export function SaleDetailScreen() {
  const queryClient = useQueryClient()
  const params = useLocalSearchParams<{ id: string }>()
  const id = typeof params.id === 'string' ? params.id : ''

  const detailQuery = useSaleDetail(id)
  const detail: SaleDetail | undefined = detailQuery.data
  const sale = detail?.sale ?? null
  // Compact-view contract (sales.SaleView): the aggregate COUNTS and the
  // authoritative ACTIONS travel on the compact detail; the item and
  // trade-in ARRAYS live only on the edit view. The mobile summary presents
  // the counts honestly — never a false empty list.
  const counts = detail?.counts
  const actions = detail?.actions ?? null
  const itemCount = counts?.items ?? 0
  const tradeInCount = counts?.trade_ins ?? 0
  const document = detail?.document ?? null

  const paymentsQuery = useInvoicePayments('sale', id, !!sale)
  const payments = paymentsQuery.data ?? []

  const unresolved = !sale && !detailQuery.isError
  const cancelled = sale?.status === 'cancelled'
  const statusPresentation = sale
    ? INVOICE_STATUS_PRESENTATION[
        deriveInvoiceStatus(sale.status, Number(sale.paid), Number(sale.due))
      ]
    : null
  const due = sale != null ? Number(sale.due) : null
  // The AUTHORITATIVE capability surface gates the action (the server
  // computes eligibility from resource/FY/payment state; the client never
  // second-guesses).
  const canReceivePayment = !!sale && !cancelled && (actions?.receive_payment ?? false)

  const [paySheetOpen, setPaySheetOpen] = useState(false)
  const openReceivePayment = () => {
    if (!sale) return
    setPaySheetOpen(true)
  }
  const handleRecorded = () => {
    void queryClient.invalidateQueries({ queryKey: salesKeys.detail(id) })
  }

  // The per-payment receipt sends + the whole-history payment statement
  // (the backend-owned WhatsApp deliveries — the mobile mirror of the web
  // detail's PaymentsDialog rows and footer action).
  const receiptSend = useReceiptSend('in')
  const statementSend = useStatementSend(id, 'sale')

  if (detailQuery.isError) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Invoice" fallbackHref="/sales" />
        <View style={styles.errorBlock}>
          <RefreshCw size={24} color={TEXT_DISABLED} />
          <Text style={styles.errorTitle}>The invoice could not be loaded.</Text>
          <Text style={styles.errorNote}>Please try again.</Text>
          <Button title="Retry" variant="outline" onPress={() => void detailQuery.refetch()} />
        </View>
      </View>
    )
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader title={sale?.bill_number ?? 'Invoice'} fallbackHref="/sales" />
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
              <Text style={styles.cancelledTitle}>This invoice has been cancelled</Text>
              <Text style={styles.cancelledBody}>
                All sold items returned to stock. Cash payments reversed in ledger.
              </Text>
            </View>
          </View>
        ) : null}

        {/* The summary card — the bill, the party, the date, the derived
            status and the authoritative totals. The regions stay mounted
            through the unresolved state (placeholder values only). */}
        <View style={styles.card}>
          <View style={styles.summaryHead}>
            <View style={styles.summaryHeadText}>
              {unresolved ? (
                <Skeleton width={120} height={20} />
              ) : (
                <Text numberOfLines={1} style={styles.billNumber}>
                  {sale?.bill_number ?? '—'}
                </Text>
              )}
              <Text numberOfLines={1} style={styles.partyLine}>
                {sale?.parties?.name != null ? `Tax invoice · ${sale.parties.name}` : 'Tax invoice'}
              </Text>
              <Text numberOfLines={1} style={styles.dateLine}>
                {sale?.date ?? ''}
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
                <MoneyText value={Number(sale?.final_total ?? 0)} />
              )}
            </DetailRow>
            <DetailRow label="Received">
              {unresolved ? (
                <Skeleton width={96} height={18} />
              ) : (
                <MoneyText value={Number(sale?.paid ?? 0)} tone={Number(sale?.paid ?? 0) > 0 ? 'success' : 'muted'} />
              )}
            </DetailRow>
            <DetailRow label="Due">
              {unresolved ? (
                <Skeleton width={96} height={18} />
              ) : (
                <MoneyText value={Number(sale?.due ?? 0)} tone={(due ?? 0) > 0 ? 'danger' : 'muted'} />
              )}
            </DetailRow>
          </View>
        </View>

        {/* The payment action — the full core payment submission this batch
            mirrors from the web detail's sidebar. */}
        {canReceivePayment ? (
          <Button
            title="Receive Payment"
            onPress={openReceivePayment}
            icon={Wallet}
            accessibilityHint="Opens the record-payment sheet"
          />
        ) : null}

        {/* The items card — the sold-device count from the compact view's
            aggregate counts. The full line-item list is on the invoice PDF
            (the canonical document); a count of zero is the only honest
            zero — never a fabricated empty list beside a non-zero total. */}
        <View style={styles.card}>
          <SectionHeading title={`Items${itemCount > 0 ? ` · ${itemCount}` : ''}`} />
          {unresolved ? (
            <View style={styles.itemRowsSkeleton}>
              <Skeleton width="100%" height={40} />
              <Skeleton width="80%" height={40} />
            </View>
          ) : (
            <Text style={styles.emptyNote}>
              {itemCount > 0
                ? `${itemCount} device${itemCount > 1 ? 's' : ''} on this invoice — see the invoice PDF for the full list.`
                : 'No devices on this invoice.'}
            </Text>
          )}
        </View>

        {/* The trade-in summary (only when the sale has any). */}
        {tradeInCount > 0 ? (
          <View style={styles.card}>
            <SectionHeading title={`Trade-ins · ${tradeInCount}`} />
            <Text style={styles.emptyNote}>
              {tradeInCount} trade-in device${tradeInCount > 1 ? 's' : ''} received on this invoice.
            </Text>
          </View>
        ) : null}

        {/* The payments card — the invoice's payment history (every payment
            recorded against it, oldest first). */}
        <View style={styles.card}>
          <SectionHeading title="Payments" description="Every payment recorded against this invoice" />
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
                    <MoneyText value={payment.amount} size="sm" tone="success" />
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
                ? `Invoice PDF available (version ${document.version})`
                : unresolved
                  ? ''
                  : 'The invoice PDF is not currently renderable.'
            }
          />
          <DocumentActionsSection
            invoiceId={id}
            invoiceType="sale"
            version={document?.version}
            renderable={document != null}
            noun="Invoice"
            billNumber={sale?.bill_number ?? null}
          />
        </View>

        {/* The remaining invoice actions of the web sidebar — honest
            next-batch rows (the edit/cancel/delete + reminders flows are
            later batches' work). */}
        <View style={styles.card}>
          <SectionHeading title="Invoice actions" />
          <NextBatchRow label="Edit invoice" icon={Pencil} />
          <NextBatchRow label="Cancel invoice" icon={Ban} />
          <NextBatchRow label="Payment reminders" icon={BellRing} />
        </View>
      </ScrollView>

      {/* Receive Payment — the native sheet over the same core payment
          submission the web PaymentDialog performs. */}
      {sale != null ? (
        <ReceivePaymentSheet
          visible={paySheetOpen}
          onClose={() => setPaySheetOpen(false)}
          onRecorded={handleRecorded}
          invoice={{
            id: sale.id,
            billNumber: sale.bill_number,
            partyName: sale.parties?.name ?? null,
            total: Number(sale.final_total),
            paid: Number(sale.paid),
            due: Number(sale.due),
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
  itemMoneyBlock: {
    alignItems: 'flex-end',
    gap: 2,
  },
  creditText: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  creditCaption: {
    fontSize: 10,
    color: TEXT_DISABLED,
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
  nextBatchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    minHeight: 44,
    opacity: 0.6,
  },
  nextBatchLabel: {
    flexShrink: 1,
    fontSize: FONT.body,
    color: TEXT_DISABLED,
  },
})
