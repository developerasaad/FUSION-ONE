// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * receipt-send — the payment receipt + statement delivery actions of the
 * mobile application (the mirror of the web target's two payment-success
 * surfaces: the PaymentsPage register rows and the invoice/bill detail's
 * PaymentsDialog).
 *
 * THE RECEIPT TRUTH (the documents-pipeline discipline, mandate §68–§72):
 * the payment receipt is a BACKEND-RENDERED canonical document that the
 * web application never downloads client-side either — its download.ts
 * pipeline has NO receipt kind; the receipt reaches the customer ONLY
 * through the backend-owned WhatsApp delivery (data, message, PDF and
 * transport are all server-side, referenced by payment id). The mobile
 * mirror is therefore exactly this action: a durable 202 send intent
 * observed by the existing messaging surface to its truthful terminal
 * outcome. The payment statement follows the identical contract.
 *
 * No PDF is ever generated, cached or attached client-side here — invoking
 * the backend send is the entire client-side action.
 */
import { useCallback, useState } from 'react'
import { Pressable, StyleSheet, Text } from 'react-native'
import { Receipt as ReceiptIcon } from 'lucide-react-native'

import { alertDialog } from '@/platform/confirm'
import { BORDER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, TEXT_PRIMARY, TOUCH_TARGET_MIN } from '@/theme/tokens'
import { withAlpha } from '@/ui/color'
import { useManualMessageSend, friendlySendFailure } from '@/features/messaging/use-manual-send'
import {
  sendPaymentInReceipt,
  sendPaymentOutReceipt,
  sendPurchaseStatement,
  sendSaleStatement,
} from '@/features/messaging/api'

/**
 * One payment-receipt send controller for a payments surface (the
 * direction fixes the endpoint family: 'in' → payment-in receipts,
 * 'out' → payment-out receipts). One in-flight send at a time — the
 * backend's one-job-per-payment guard makes duplicates harmless, and a
 * single busy state keeps the row feedback honest (the web register's
 * exact pattern).
 */
export function useReceiptSend(direction: 'in' | 'out') {
  const receiptSend = useManualMessageSend('Payment receipt')
  const [sendingId, setSendingId] = useState<string | null>(null)

  const sendReceipt = useCallback(
    async (paymentId: string) => {
      if (sendingId != null) return
      setSendingId(paymentId)
      try {
        // Durable send intent — 202 + jobId; the observation reports only
        // the truthful terminal outcome (never a queue-time success claim).
        await receiptSend.send(
          () =>
            direction === 'in' ? sendPaymentInReceipt(paymentId) : sendPaymentOutReceipt(paymentId),
          { target: { refType: direction === 'in' ? 'payment_in' : 'payment_out', refId: paymentId } },
        )
      } catch (cause) {
        alertDialog({
          title: 'Receipt failed',
          message: friendlySendFailure(cause, 'Unable to send the receipt.'),
        })
      } finally {
        setSendingId(null)
      }
    },
    [direction, receiptSend, sendingId],
  )

  return { sendingId, sendReceipt }
}

/**
 * The payment-statement send for one invoice/bill (the whole payment
 * history as one backend-rendered statement — the same durable WhatsApp
 * intent; the mobile mirror of the web PaymentsDialog's footer action).
 */
export function useStatementSend(invoiceId: string, invoiceType: 'sale' | 'purchase') {
  const statementSend = useManualMessageSend('Payment statement')
  const [isSending, setIsSending] = useState(false)

  const sendStatement = useCallback(async () => {
    if (isSending) return
    setIsSending(true)
    try {
      await statementSend.send(
        () =>
          invoiceType === 'sale' ? sendSaleStatement(invoiceId) : sendPurchaseStatement(invoiceId),
        { target: { refType: invoiceType, refId: invoiceId } },
      )
    } catch (cause) {
      alertDialog({
        title: 'Statement failed',
        message: friendlySendFailure(cause, 'Unable to send the payment statement.'),
      })
    } finally {
      setIsSending(false)
    }
  }, [invoiceId, invoiceType, statementSend, isSending])

  return { isSending, sendStatement }
}

/**
 * The compact per-row receipt action (the mobile rendering of the web
 * register row's Send Receipt button) — the full touch target on an
 * honest small footprint.
 */
export function ReceiptSendButton({
  busy,
  disabled,
  onPress,
}: {
  busy: boolean
  disabled: boolean
  onPress: () => void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Send this payment's receipt on WhatsApp"
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.receiptButton,
        pressed && { backgroundColor: withAlpha(TEXT_PRIMARY, 0.04) },
      ]}
    >
      {busy ? (
        <Text style={styles.receiptLabel}>Sending…</Text>
      ) : (
        <>
          <ReceiptIcon size={14} color={TEXT_PRIMARY} />
          <Text style={styles.receiptLabel}>Send Receipt</Text>
        </>
      )}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  receiptButton: {
    minHeight: TOUCH_TARGET_MIN,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.sm,
    backgroundColor: SURFACE_BACKGROUND,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    alignSelf: 'flex-end',
  },
  receiptLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
})
