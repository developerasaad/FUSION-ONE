// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PaymentDetailsSheet — the ONE UPI payment destination configuration of
 * the mobile application (owner only; the mobile counterpart of the web
 * PaymentDetailsManageDialog): Enabled toggle, UPI ID, and the QR image.
 *
 * One coherent save persists the UPI ID and the enabled flag together (the
 * backend accepts a partial patch); the QR upload stays a SEPARATE
 * operation (POST /api/message/payment-details/qr — a multipart upload that
 * genuinely requires its own endpoint), with the core acceptance gate
 * (PNG/JPEG, at most 2 MB) enforced before any request. The QR picker rides
 * the platform pick-file adapter (working on the Expo web target; the
 * honest next-batch note on native).
 */
import { useEffect, useRef, useState } from 'react'
import { Image, ScrollView, StyleSheet, Switch, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import { useSession } from '@/platform/session'
import { alertDialog } from '@/platform/confirm'
import { DOCUMENT_PICKER_AVAILABLE } from '@/features/party-documents/pick-file'
import { Field, ModalSheet, Skeleton } from '@/ui'
import { BORDER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import type { PaymentDetails } from '@fusion-one/core'

import { replacePaymentQr, repairPaymentDetailsCaches, upiProblem, usePaymentDetailsSummary, useSavePaymentDetails } from './payment-details'

const DEFAULTS: PaymentDetails = {
  enabled: false,
  upiId: null,
  qrConfigured: false,
  qrPreviewUrl: null,
  updatedAt: null,
}

export interface PaymentDetailsSheetProps {
  visible: boolean
  onClose: () => void
}

export function PaymentDetailsSheet({ visible, onClose }: PaymentDetailsSheetProps) {
  const { isOwner } = useSession()
  const queryClient = useQueryClient()
  const summary = usePaymentDetailsSummary()
  const details = summary ?? DEFAULTS
  // While the owner-scoped read pends the summary resolves null — the same
  // honest pending signal the web dialog derives from its own query.
  const pending = summary == null
  const savePaymentDetails = useSavePaymentDetails()

  const [upiDraft, setUpiDraft] = useState(details.upiId ?? '')
  const [enabledDraft, setEnabledDraft] = useState(details.enabled)
  const [uploadingQr, setUploadingQr] = useState(false)
  const loadedRef = useRef(false)
  useEffect(() => {
    if (loadedRef.current || pending) return
    loadedRef.current = true
    setUpiDraft(details.upiId ?? '')
    setEnabledDraft(details.enabled)
  }, [details, pending])

  const upiDirty = upiDraft.trim() !== (details.upiId ?? '')
  const enabledDirty = enabledDraft !== details.enabled
  const dirty = upiDirty || enabledDirty

  const configured = (upiId: string, qrConfigured: boolean) =>
    upiId.trim().length > 0 && qrConfigured

  const saveChanges = async () => {
    if (!isOwner || savePaymentDetails.isPending || !dirty) return
    const trimmed = upiDraft.trim()
    const problem = upiProblem(trimmed)
    if (problem != null) {
      alertDialog({ title: 'Invalid UPI ID', message: problem })
      return
    }
    // Enforce the enable-completeness gate client-side (the backend
    // re-validates): enabling requires a valid UPI ID and a configured QR.
    if (enabledDraft && !configured(trimmed || (details.upiId ?? ''), details.qrConfigured)) {
      alertDialog({
        title: 'Incomplete configuration',
        message: 'Set a valid UPI ID and upload a QR image before enabling payment details.',
      })
      return
    }
    const patch: { upiId?: string | null; enabled?: boolean } = {}
    if (upiDirty) patch.upiId = trimmed || null
    if (enabledDirty) patch.enabled = enabledDraft
    const result = await savePaymentDetails.save(patch)
    if (!result.ok) {
      alertDialog({ title: 'Save failed', message: result.message })
      return
    }
    alertDialog({
      title: 'Payment details saved',
      message: 'The UPI payment destination was updated.',
    })
  }

  const handleReplaceQr = async () => {
    if (!isOwner || uploadingQr) return
    setUploadingQr(true)
    try {
      const result = await replacePaymentQr()
      if (result.unavailable === true) {
        // Native this batch: no picker dependency — the honest note.
        alertDialog({
          title: 'QR upload',
          message: 'The QR image picker opens with the native picker batch.',
        })
        return
      }
      if (!result.ok) {
        alertDialog({ title: 'QR update failed', message: result.message ?? 'The QR image could not be updated.' })
        return
      }
      if (result.paymentDetails != null) {
        repairPaymentDetailsCaches(queryClient, result.paymentDetails)
        alertDialog({
          title: 'QR updated',
          message: 'The new payment QR is now used for payment details messages.',
        })
      }
    } finally {
      setUploadingQr(false)
    }
  }

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.title}>
        Payment details
      </Text>
      <Text style={styles.subtitle}>
        The UPI payment destination customers receive when they tap Pay now or ask for payment
        details.
      </Text>
      {!isOwner ? (
        <View style={styles.notice}>
          <Text style={styles.noticeText}>
            Read-only — only the owner can change payment details.
          </Text>
        </View>
      ) : null}

      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        {/* Enable Pay now */}
        <View style={styles.toggleRow}>
          <View style={styles.toggleText}>
            <Text style={styles.toggleTitle}>Enable Pay now</Text>
            <Text style={styles.toggleBody}>
              Offers the Pay now button on payable invoices and replies to payment requests.
              Requires a UPI ID and a QR image.
            </Text>
          </View>
          <Switch
            accessibilityLabel="Payment details enabled"
            value={pending ? false : enabledDraft}
            onValueChange={(next) => setEnabledDraft(next)}
            disabled={!isOwner || pending}
          />
        </View>

        {/* UPI ID */}
        <Field
          label="UPI ID"
          value={upiDraft}
          onChangeText={setUpiDraft}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          editable={isOwner && !savePaymentDetails.isPending && !pending}
          hint="The destination every payment is sent to, e.g. fusiongadget@upi. Leave blank to clear."
        />

        {/* QR image */}
        <View style={styles.qrRow}>
          <View style={styles.qrText}>
            <Text style={styles.toggleTitle}>QR code</Text>
            <Text style={styles.toggleBody}>
              The UPI QR image sent with payment details. Scanning it and using the UPI ID pay the
              same destination.
            </Text>
          </View>
        </View>
        <View style={styles.qrPreviewRow}>
          {pending ? (
            <Skeleton width={80} height={80} style={styles.qrSkeleton} />
          ) : details.qrPreviewUrl != null ? (
            <Image
              source={{ uri: details.qrPreviewUrl }}
              style={styles.qrImage}
              resizeMode="contain"
              accessibilityLabel="Payment QR code preview"
            />
          ) : (
            <View style={styles.qrEmpty}>
              <Text style={styles.qrEmptyLabel}>No QR yet</Text>
            </View>
          )}
          <View style={styles.qrActions}>
            <Text
              accessibilityRole="button"
              accessibilityLabel={
                uploadingQr
                  ? 'Uploading QR'
                  : details.qrConfigured
                    ? 'Replace QR image'
                    : 'Upload QR image'
              }
              onPress={() => void handleReplaceQr()}
              style={styles.qrActionLabel}
            >
              {uploadingQr ? 'Uploading…' : details.qrConfigured ? 'Replace QR' : 'Upload QR'}
            </Text>
            <Text style={styles.qrHint}>
              PNG or JPEG, up to 2 MB.
              {DOCUMENT_PICKER_AVAILABLE ? '' : ' The native picker opens with the next batch.'}
            </Text>
          </View>
        </View>

        <View style={styles.footerNote}>
          <Text style={styles.footerText}>
            Customers who tap Pay now — or send &quot;qr&quot;, &quot;upi&quot; or &quot;payment
            details&quot; — receive one message with this QR, the UPI ID and their current
            outstanding invoices.
          </Text>
        </View>
      </ScrollView>

      <View style={styles.actions}>
        <Text style={styles.dirtyLabel}>{dirty ? 'Unsaved changes' : ''}</Text>
        <View style={styles.actionsRow}>
          <Text accessibilityRole="button" onPress={onClose} style={styles.cancelLabel}>
            Cancel
          </Text>
          {isOwner ? (
            <Text
              accessibilityRole="button"
              accessibilityLabel="Save changes"
              accessibilityState={{ disabled: pending || !dirty || savePaymentDetails.isPending }}
              onPress={() => void saveChanges()}
              style={[
                styles.saveLabel,
                (pending || !dirty || savePaymentDetails.isPending) && styles.saveDisabled,
              ]}
            >
              Save changes
            </Text>
          ) : null}
        </View>
      </View>
    </ModalSheet>
  )
}

const styles = StyleSheet.create({
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  subtitle: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    lineHeight: 18,
  },
  notice: {
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_BACKGROUND,
    padding: SPACE.md,
  },
  noticeText: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  scroll: {
    maxHeight: 420,
  },
  content: {
    gap: SPACE.md,
    paddingBottom: SPACE.sm,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACE.md,
    borderBottomWidth: 1,
    borderBottomColor: SURFACE_BACKGROUND,
    paddingBottom: SPACE.md,
  },
  toggleText: {
    flexShrink: 1,
    gap: SPACE.xs,
  },
  toggleTitle: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  toggleBody: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    lineHeight: 17,
  },
  qrRow: {
    gap: SPACE.xs,
  },
  qrText: {
    gap: SPACE.xs,
  },
  qrPreviewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
  },
  qrSkeleton: {
    borderRadius: RADIUS.sm,
  },
  qrImage: {
    width: 80,
    height: 80,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    padding: 2,
    backgroundColor: SURFACE_CARD,
  },
  qrEmpty: {
    width: 80,
    height: 80,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_BACKGROUND,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrEmptyLabel: {
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  qrActions: {
    flexShrink: 1,
    gap: SPACE.xs,
  },
  qrActionLabel: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  qrHint: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  footerNote: {
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
  },
  footerText: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    lineHeight: 17,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    paddingBottom: SPACE.xs,
  },
  dirtyLabel: {
    flexShrink: 1,
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.lg,
  },
  cancelLabel: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
    paddingVertical: SPACE.sm,
  },
  saveLabel: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: TEXT_PRIMARY,
    paddingVertical: SPACE.sm,
  },
  saveDisabled: {
    color: TEXT_DISABLED,
  },
})
