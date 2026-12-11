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
import { useLocalSearchParams, useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { AlertTriangle, Ban, BellRing, Pencil, RefreshCw, Trash2, Wallet, X } from 'lucide-react-native'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import type { LucideIcon } from 'lucide-react-native'

import type { ResoldTradeIn, SaleDetail } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { MoneyText } from '@/ui/MoneyText'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Skeleton } from '@/ui/Skeleton'
import { StatusBadge, type BadgeTone } from '@/ui/StatusBadge'
import { SectionHeading } from '@/ui/SectionHeading'
import { formatMoney } from '@fusion-one/core'
import { alertDialog, confirmDialog } from '@/platform/confirm'
import { ApiError } from '@/platform/api/client'
import { useFyReadOnly } from '@/features/fy-read-only'
import {
  invalidateInventory,
  invalidatePurchases,
  invalidateSales,
} from '@/features/invalidate'
import { ReceivePaymentSheet } from '@/features/payments/ReceivePaymentSheet'
import { useInvoicePayments } from '@/features/payments/api'
import { ReceiptSendButton, useReceiptSend, useStatementSend } from '@/features/payments/receipt-send'
import { DocumentActionsSection } from '@/features/documents/DocumentActionsSection'
import { salesKeys, useSaleDetail } from './api'
import { cancelSale, createTradeInPurchaseBill, deleteSale } from './mutations'
import { ReminderSheet } from './ReminderSheet'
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

/** One invoice action row — the §23 stable-geometry pressable row: the
 *  icon + label + the full-row hit target, never a bare text link. */
function ActionRow({
  label,
  icon: Icon,
  onPress,
  disabled = false,
  destructive = false,
  accessibilityHint,
}: {
  label: string
  icon: LucideIcon
  onPress: () => void
  disabled?: boolean
  destructive?: boolean
  accessibilityHint?: string
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.nextBatchRow, pressed && { opacity: 0.6 }]}
    >
      <Icon size={18} color={destructive ? DANGER : TEXT_PRIMARY} />
      <Text
        numberOfLines={1}
        style={[styles.nextBatchLabel, destructive && { color: DANGER }]}
      >
        {label}
      </Text>
    </Pressable>
  )
}

// ── The screen ───────────────────────────────────────────────────────────────

export function SaleDetailScreen() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const params = useLocalSearchParams<{ id: string }>()
  const id = typeof params.id === 'string' ? params.id : ''
  const fyReadOnly = useFyReadOnly()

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

  // Document writes stay gated on the working year (the web sidebar's
  // contract): the explicit historical-FY context hides the edit/cancel
  // writes, exactly like the web's isReadOnly. The server re-validates
  // every write authoritatively regardless.
  const canWrite = !!sale && !cancelled && !fyReadOnly
  // Delete's additional eligibility (the web's canDelete): unpaid, every
  // trade-in back in stock, and the server's own delete action allowance.
  const allInStock = tradeInCount === 0 || (counts?.trade_ins_in_stock ?? 0) === tradeInCount
  const canDelete = !!sale && Number(sale.paid) === 0 && allInStock && (actions?.delete ?? false)

  const [paySheetOpen, setPaySheetOpen] = useState(false)
  const openReceivePayment = () => {
    if (!sale) return
    setPaySheetOpen(true)
  }
  const handleRecorded = () => {
    void queryClient.invalidateQueries({ queryKey: salesKeys.detail(id) })
  }

  // ── Payment reminders (the per-invoice configuration sheet) ───────────
  const [reminderOpen, setReminderOpen] = useState(false)

  // ── Cancel invoice (one atomic RPC; the resold list drives the Action
  //    Required banner) ──────────────────────────────────────────────────
  const [resoldTradeIns, setResoldTradeIns] = useState<ResoldTradeIn[]>([])
  const [cancelling, setCancelling] = useState(false)
  const [creatingBillFor, setCreatingBillFor] = useState<string | null>(null)

  const openCancelInvoice = () => {
    if (!sale) return
    void confirmDialog({
      title: `Cancel Invoice ${sale.bill_number}?`,
      message:
        'This will mark the invoice as cancelled. The following will happen immediately:\n\n' +
        (itemCount > 0
          ? `• ${itemCount} phone${itemCount > 1 ? 's' : ''} returned to stock\n` : '') +
        (Number(sale.paid) > 0
          ? `• ${formatMoney(Number(sale.paid))} in received payments reversed in ledger\n`
          : '') +
        (tradeInCount > 0
          ? `• ${tradeInCount} trade-in device${tradeInCount > 1 ? 's' : ''} handled\n`
          : '') +
        `• Bill number ${sale.bill_number} preserved as cancellation record`,
      confirmLabel: 'Cancel Invoice',
      cancelLabel: 'Keep Invoice',
      destructive: true,
    }).then((confirmed) => {
      if (confirmed) void handleCancelInvoice()
    })
  }

  const handleCancelInvoice = async () => {
    if (!sale || cancelling) return
    setCancelling(true)
    try {
      // One atomic RPC (restock + payment reversal + trade-in handling),
      // returning the resold list for the Action Required banner.
      const result = await cancelSale(id)
      setResoldTradeIns(result.resold)
      await Promise.all([
        invalidateSales(queryClient, id),
        invalidateInventory(queryClient),
      ])
      alertDialog({
        title: 'Cancelled',
        message: `${sale.bill_number} has been cancelled.`,
      })
    } catch (err) {
      alertDialog({
        title: 'Could not cancel',
        message:
          err instanceof ApiError || err instanceof Error
            ? err.message
            : 'Failed to cancel the invoice. Please try again.',
      })
    } finally {
      setCancelling(false)
    }
  }

  // The resold recovery: create the proper purchase record for one
  // already-resold trade-in (the web's Create Purchase Bill action).
  const handleCreatePurchaseBill = async (tradeIn: ResoldTradeIn) => {
    if (creatingBillFor != null) return
    setCreatingBillFor(tradeIn.id)
    try {
      const billNumber = await createTradeInPurchaseBill(id, tradeIn.id)
      setResoldTradeIns((prev) => prev.filter((r) => r.id !== tradeIn.id))
      await invalidatePurchases(queryClient)
      alertDialog({
        title: 'Created',
        message: `Purchase bill ${billNumber} created.`,
      })
    } catch (err) {
      alertDialog({
        title: 'Could not create the bill',
        message:
          err instanceof ApiError || err instanceof Error
            ? err.message
            : 'Failed to create the purchase bill. Please try again.',
      })
    } finally {
      setCreatingBillFor(null)
    }
  }

  // ── Delete permanently (the guarded hard delete; the server's own
  //    eligibility travels on actions.delete) ────────────────────────────
  const [deleting, setDeleting] = useState(false)

  const openDeleteInvoice = () => {
    if (!sale || !canDelete) return
    void confirmDialog({
      title: `Delete Invoice ${sale.bill_number}?`,
      message:
        'This permanently removes the invoice and its payment records. This cannot be undone.',
      confirmLabel: 'Delete Permanently',
      cancelLabel: 'Keep Invoice',
      destructive: true,
    }).then((confirmed) => {
      if (confirmed) void handleDeleteInvoice()
    })
  }

  const handleDeleteInvoice = async () => {
    if (!sale || deleting) return
    setDeleting(true)
    try {
      await deleteSale(id)
      await Promise.all([
        invalidateSales(queryClient, id),
        invalidateInventory(queryClient),
      ])
      alertDialog({
        title: 'Deleted',
        message: `${sale.bill_number} has been permanently deleted.`,
      })
      // The invoice is gone — the register is the only destination.
      router.replace('/sales' as Href)
    } catch (err) {
      alertDialog({
        title: 'Could not delete',
        message:
          err instanceof ApiError || err instanceof Error
            ? err.message
            : 'Failed to delete the invoice. Please try again.',
      })
    } finally {
      setDeleting(false)
    }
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

        {/* Action Required — the cancel flow's resold trade-ins (the web
            banner): devices already resold whose auto-purchase bills were
            cancelled; each row offers the recovery purchase record. */}
        {resoldTradeIns.length > 0 ? (
          <View style={styles.resoldBanner}>
            <View style={styles.resoldHead}>
              <AlertTriangle size={16} color="#B45309" />
              <View style={styles.cancelledTextBlock}>
                <Text style={styles.resoldTitle}>
                  Action Required — Trade-In Device Already Sold
                </Text>
                <Text style={styles.resoldBody}>
                  These trade-in devices were already resold. Their auto-purchase bills have
                  been cancelled. Create proper purchase records.
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Dismiss resold warning"
                onPress={() => setResoldTradeIns([])}
                hitSlop={8}
              >
                <X size={16} color={TEXT_SECONDARY} />
              </Pressable>
            </View>
            {resoldTradeIns.map((ti) => (
              <View key={ti.id} style={styles.resoldRow}>
                <View style={styles.itemIdentityCol}>
                  <Text style={styles.resoldItemTitle}>
                    {ti.brand} {ti.model}
                  </Text>
                  <Text style={styles.itemNote}>
                    {ti.imei} · Credit: {formatMoney(ti.credit_value)}
                  </Text>
                </View>
                <Button
                  title="Create Purchase Bill"
                  onPress={() => void handleCreatePurchaseBill(ti)}
                  loading={creatingBillFor === ti.id}
                  disabled={creatingBillFor != null}
                  accessibilityHint="Creates the supplier bill documenting this device's acquisition"
                />
              </View>
            ))}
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
            The action surface stays structurally present through the
            metadata states (§9.2) — execution is disabled until the
            artifact in hand is the current version. */}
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

        {/* The remaining invoice actions — the web sidebar's real action
            set (reminders always reachable; edit/cancel/delete gated on the
            working year and the server's eligibility). */}
        <View style={styles.card}>
          <SectionHeading title="Invoice actions" />
          <ActionRow
            label="Payment reminders"
            icon={BellRing}
            onPress={() => setReminderOpen(true)}
            accessibilityHint="Configures the WhatsApp payment reminders for this invoice"
          />
          {canWrite ? (
            <>
              <ActionRow
                label="Edit invoice"
                icon={Pencil}
                onPress={() =>
                  router.push({ pathname: '/sales/[id]/edit', params: { id } } as Href)
                }
                disabled={unresolved}
                accessibilityHint="Edits the sold prices, the date and the discount"
              />
              <ActionRow
                label="Cancel invoice"
                icon={Ban}
                onPress={openCancelInvoice}
                disabled={unresolved || cancelling}
                accessibilityHint="Cancels the invoice and returns the devices to stock"
              />
              {canDelete ? (
                <ActionRow
                  label="Delete permanently"
                  icon={Trash2}
                  onPress={openDeleteInvoice}
                  disabled={unresolved || deleting}
                  destructive
                  accessibilityHint="Permanently removes the unpaid invoice"
                />
              ) : null}
            </>
          ) : null}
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

      {/* Payment reminders — the per-invoice configuration sheet (the
          web ReminderDialog's mobile mirror; the dialog handles a null
          sale itself, so it mounts with the route id alone). */}
      <ReminderSheet
        visible={reminderOpen}
        onClose={() => setReminderOpen(false)}
        saleId={id}
        billNumber={sale?.bill_number ?? null}
        sale={sale != null ? { status: sale.status, due: sale.due } : null}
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
  },
  nextBatchLabel: {
    flexShrink: 1,
    fontSize: FONT.body,
    color: TEXT_PRIMARY,
  },
  resoldBanner: {
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: RADIUS.md,
    backgroundColor: '#FFFBEB',
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.md,
    gap: SPACE.md,
  },
  resoldHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACE.md,
  },
  resoldTitle: {
    fontSize: FONT.caption,
    fontWeight: '700',
    color: '#92400E',
  },
  resoldBody: {
    fontSize: FONT.caption,
    color: '#B45309',
    marginTop: 2,
  },
  resoldRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  itemIdentityCol: {
    flexShrink: 1,
    gap: 2,
  },
  resoldItemTitle: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  itemNote: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
})
