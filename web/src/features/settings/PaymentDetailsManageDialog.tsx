// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PaymentDetailsManageDialog — the ONE UPI payment destination configuration
 * (owner only): Enabled toggle, UPI ID, and the QR image.
 *
 * One coherent save: a single "Save changes" footer action persists the UPI
 * ID and the enabled flag together (the backend accepts a partial patch).
 * The QR upload stays a SEPARATE operation (the mandate explicitly allows
 * this — it is a multipart upload that genuinely requires its own endpoint:
 * POST /api/message/payment-details/qr), with its own inline busy state next
 * to the preview.
 *
 * Loading-state contract (the coordinated skeleton mandate):
 *   - while the details read pends, the dialog renders its REAL structure —
 *     the title, description, the enable switch (disabled, off), the UPI ID
     input (disabled, empty), the QR preview as a single skeleton bar, and
 *     a disabled footer — never a whole-card skeleton replacement;
 *   - the real controls render disabled (never skeleton-shaped) while the
 *     data pends; only the QR image placeholder is a skeleton (an image is
 *     a meaningful content region).
 *
 * Backend behavior is unchanged: the same UPI ID validation, the same QR
 * replacement flow (upload → verify → switch the configured asset
 * atomically, with superseded-object cleanup), the same enabled gating
 * (the backend re-validates that a UPI ID and a QR are configured before
 * enabling).
 */
import { useEffect, useRef, useState } from 'react'
import { Lock, QrCode, UploadCloud } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { useSession } from '@/components/providers/SessionProvider'
import { useToast } from '@/components/ui/Toast'
import { Skeleton } from '@/components/ui/Skeleton'
import { Switch } from '@/components/ui/Switch'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Field } from '@/components/ui/form'
import { apiUpload } from '@/platform/api/client'
import {
  PAYMENT_DETAILS_QR_UPLOAD_PATH,
  PAYMENT_QR_MAX_BYTES,
  isAcceptedPaymentQrMime,
  type PaymentDetailsQrUploadResponse,
} from '@fusion-one/core'
import {
  messagingKeys,
  usePaymentDetails,
  useUpdatePaymentDetails,
} from '@/features/messaging/queries'
import type { PaymentDetails, PaymentDetailsPatch } from '@/platform/messaging/types'

const UPI_ID_PATTERN = /^[\w.\-]{2,64}@[a-zA-Z]{2,32}$/

function upiProblem(upiId: string): string | null {
  const trimmed = upiId.trim()
  if (!trimmed) return null // empty is allowed (clears the destination)
  if (!UPI_ID_PATTERN.test(trimmed)) {
    return 'The UPI ID format is invalid (expected something like fusiongadget@upi).'
  }
  return null
}

const DEFAULTS: PaymentDetails = {
  enabled: false,
  upiId: null,
  qrConfigured: false,
  qrPreviewUrl: null,
  updatedAt: null,
}

export interface PaymentDetailsManageDialogProps {
  isOpen: boolean
  onClose: () => void
}

export function PaymentDetailsManageDialog({ isOpen, onClose }: PaymentDetailsManageDialogProps) {
  const { isOwner } = useSession()
  const { success, error } = useToast()
  const queryClient = useQueryClient()
  const detailsQuery = usePaymentDetails()
  const updateMutation = useUpdatePaymentDetails()

  const details = detailsQuery.data?.paymentDetails ?? DEFAULTS
  const [upiDraft, setUpiDraft] = useState(details.upiId ?? '')
  const [enabledDraft, setEnabledDraft] = useState(details.enabled)
  const [uploadingQr, setUploadingQr] = useState(false)
  const [saving, setSaving] = useState(false)
  const loadedRef = useRef(detailsQuery.isSuccess)
  useEffect(() => {
    if (loadedRef.current || !detailsQuery.data) return
    loadedRef.current = true
    setUpiDraft(detailsQuery.data.paymentDetails.upiId ?? '')
    setEnabledDraft(detailsQuery.data.paymentDetails.enabled)
  }, [detailsQuery.data])

  const fileInputRef = useRef<HTMLInputElement>(null)
  const pending = detailsQuery.isLoading

  const upiDirty = upiDraft.trim() !== (details.upiId ?? '')
  const enabledDirty = enabledDraft !== details.enabled
  const dirty = upiDirty || enabledDirty

  const configured = (upiId: string, qrConfigured: boolean) =>
    upiId.trim().length > 0 && qrConfigured

  const saveChanges = () => {
    if (!isOwner || saving || !dirty) return
    const trimmed = upiDraft.trim()
    const problem = upiProblem(trimmed)
    if (problem) {
      error('Invalid UPI ID', problem)
      return
    }
    // Enforce the enable-completeness gate client-side (the backend
    // re-validates): enabling requires a valid UPI ID and a configured QR.
    if (enabledDraft && !configured(trimmed || (details.upiId ?? ''), details.qrConfigured)) {
      error(
        'Incomplete configuration',
        'Set a valid UPI ID and upload a QR image before enabling payment details.',
      )
      return
    }
    const patch: PaymentDetailsPatch = {}
    if (upiDirty) patch.upiId = trimmed || null
    if (enabledDirty) patch.enabled = enabledDraft
    setSaving(true)
    updateMutation.mutate(patch, {
      onSuccess: () => {
        success('Payment details saved', 'The UPI payment destination was updated.')
        // Clear the local dirty flags so the footer's Save Changes settles
        // back to disabled (the server-authoritative state arrives via the
        // query invalidation below).
        setSaving(false)
      },
      onError: (cause) => {
        setSaving(false)
        error('Save failed', cause instanceof Error ? cause.message : 'Unable to save payment details.')
      },
    })
  }

  const replaceQr = async (file: File) => {
    if (!isOwner) return
    if (!isAcceptedPaymentQrMime(file.type)) {
      error('Unsupported image', 'The QR image must be a PNG or JPEG file.')
      return
    }
    if (file.size > PAYMENT_QR_MAX_BYTES) {
      error('Image too large', 'The QR image must be under 2 MB.')
      return
    }
    setUploadingQr(true)
    try {
      const { paymentDetails } = await apiUpload<PaymentDetailsQrUploadResponse>(
        PAYMENT_DETAILS_QR_UPLOAD_PATH,
        file,
      )
      queryClient.setQueryData(messagingKeys.paymentDetails, { paymentDetails })
      void queryClient.invalidateQueries({ queryKey: messagingKeys.paymentDetails })
      void queryClient.invalidateQueries({ queryKey: messagingKeys.overview })
      success('QR updated', 'The new payment QR is now used for payment details messages.')
    } catch (cause) {
      error(
        'QR update failed',
        cause instanceof Error ? cause.message : 'The QR image could not be updated.',
      )
    } finally {
      setUploadingQr(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Payment details"
      description="The UPI payment destination customers receive when they tap Pay now or ask for payment details."
      className="max-w-xl"
      hideClose
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-slate-400">
            {dirty ? 'Unsaved changes' : ''}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 text-xs"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-8 bg-indigo-600 text-xs hover:bg-indigo-700"
              onClick={saveChanges}
              disabled={!isOwner || saving || pending || !dirty}
              isLoading={saving}
            >
              Save changes
            </Button>
          </div>
        </div>
      }
    >
      {!isOwner && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-[11px] text-slate-500">
          <Lock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          Read-only — only the owner can change payment details.
        </div>
      )}

      <div
        role={pending ? 'status' : undefined}
        aria-live={pending ? 'polite' : undefined}
        aria-busy={pending || undefined}
      >
        {pending && <span className="sr-only">Loading payment details…</span>}

        {/* Enable Pay now */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-1 py-3.5">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-900">Enable Pay now</p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-400">
              Offers the Pay now button on payable invoices and replies to payment requests.
              Requires a UPI ID and a QR image.
            </p>
          </div>
          <Switch
            checked={pending ? false : enabledDraft}
            onCheckedChange={(next) => setEnabledDraft(next)}
            disabled={!isOwner || pending}
            aria-label="Payment details enabled"
          />
        </div>

        {/* UPI ID */}
        <div className="border-b border-slate-100 px-1 py-3.5">
          <Field
            label="UPI ID"
            htmlFor="payment-upi-id"
            hint="The destination every payment is sent to, e.g. fusiongadget@upi. Leave blank to clear."
          >
            <Input
              id="payment-upi-id"
              value={upiDraft}
              onChange={(event) => setUpiDraft(event.target.value)}
              placeholder="fusiongadget@upi"
              disabled={!isOwner || saving || pending}
              autoComplete="off"
              inputMode="email"
              className="max-w-xs font-mono"
            />
          </Field>
        </div>

        {/* QR image */}
        <div className="flex items-start justify-between gap-4 px-1 py-3.5">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-900">QR code</p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-400">
              The UPI QR image sent with payment details. Scanning it and using the UPI ID pay the
              same destination.
            </p>
            <div className="mt-2.5 flex items-center gap-3">
              {pending ? (
                <Skeleton className="h-20 w-20 shrink-0 rounded-lg" />
              ) : details.qrPreviewUrl ? (
                <img
                  src={details.qrPreviewUrl}
                  alt="Payment QR code preview"
                  className="h-20 w-20 rounded-lg border border-slate-200 bg-white object-contain p-1"
                />
              ) : (
                <div
                  role="img"
                  aria-label="No QR image configured"
                  className="flex h-20 w-20 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 text-[10px] text-slate-400"
                >
                  No QR yet
                </div>
              )}
              <div className="space-y-1">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg"
                  className="hidden"
                  disabled={pending}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    if (file) void replaceQr(file)
                  }}
                  aria-label="Choose a replacement QR image"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!isOwner || uploadingQr || pending}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <UploadCloud className="h-3.5 w-3.5" />
                  {uploadingQr ? 'Uploading…' : details.qrConfigured ? 'Replace QR' : 'Upload QR'}
                </Button>
                <p className="text-[10px] text-slate-400">PNG or JPEG, up to 2 MB.</p>
              </div>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 border-t border-slate-100 pt-3 text-[11px] leading-relaxed text-slate-400">
          <QrCode className="h-3.5 w-3.5 text-indigo-600" />
          Customers who tap <span className="font-medium text-slate-500">Pay now</span> — or send
          &ldquo;qr&rdquo;, &ldquo;upi&rdquo; or &ldquo;payment details&rdquo; — receive one
          message with this QR, the UPI ID and their current outstanding invoices.
        </div>
      </div>
    </Modal>
  )
}

/** The payment-details summary for the Settings summary card (UPI ID +
 *  QR configured + enabled). Returns null while the read is unresolved. */
export function usePaymentDetailsSummary(): PaymentDetails | null {
  const detailsQuery = usePaymentDetails()
  return detailsQuery.data?.paymentDetails ?? null
}
