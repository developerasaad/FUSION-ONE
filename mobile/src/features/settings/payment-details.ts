// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Payment details — the MOBILE settings binding for the ONE UPI payment
 * destination (owner only): the read summary (the mobile mirror of the web
 * PaymentDetailsManageDialog's usePaymentDetailsSummary), the UPI-ID /
 * enabled patch save with the web's exact client gates, and the QR
 * replacement upload (POST /api/message/payment-details/qr — multipart,
 * the 2MB / PNG-JPEG acceptance enforced through the core gate
 * isAcceptedPaymentQrMime + PAYMENT_QR_MAX_BYTES before any request).
 */
import { apiUpload } from '@/platform/api/client'
import { pickDocumentFile } from '@/features/party-documents/pick-file'
import type { NativeFilePart } from '@/platform/api/client'
import {
  PAYMENT_DETAILS_QR_UPLOAD_PATH,
  PAYMENT_QR_MAX_BYTES,
  isAcceptedPaymentQrMime,
  type PaymentDetails,
  type PaymentDetailsQrUploadResponse,
} from '@fusion-one/core'

import { usePaymentDetails, useUpdatePaymentDetails } from '@/features/messaging/queries'
import { messagingKeys } from '@/features/messaging/keys'
import { useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'

const UPI_ID_PATTERN = /^[\w.\-]{2,64}@[a-zA-Z]{2,32}$/

/** The UPI ID format gate (the web dialog's exact rule). */
export function upiProblem(upiId: string): string | null {
  const trimmed = upiId.trim()
  if (!trimmed) return null // empty is allowed (clears the destination)
  if (!UPI_ID_PATTERN.test(trimmed)) {
    return 'The UPI ID format is invalid (expected something like fusiongadget@upi).'
  }
  return null
}

/** The payment-details summary for the settings card; null while pending. */
export function usePaymentDetailsSummary(): PaymentDetails | null {
  const detailsQuery = usePaymentDetails()
  return detailsQuery.data?.paymentDetails ?? null
}

/** The owner-only patch save (enabled / UPI ID together). */
export function useSavePaymentDetails() {
  const updateMutation = useUpdatePaymentDetails()
  return {
    save: async (
      patch: { upiId?: string | null; enabled?: boolean },
    ): Promise<{ ok: true } | { ok: false; message: string }> => {
      try {
        await updateMutation.mutateAsync(patch)
        return { ok: true }
      } catch (cause) {
        return {
          ok: false,
          message:
            cause instanceof Error ? cause.message : 'Unable to save payment details.',
        }
      }
    },
    isPending: updateMutation.isPending,
  }
}

export interface QrPickResult {
  ok: boolean
  /** The freshly uploaded destination on success. */
  paymentDetails?: PaymentDetails
  /** The friendly rejection message on failure. */
  message?: string
  /** True when the picker is unavailable on this platform (native). */
  unavailable?: boolean
}

/**
 * Pick + upload a replacement QR image through the platform picker adapter.
 * The core gate runs FIRST (PNG/JPEG, at most 2 MB — the client-side mirror
 * of the backend's upload validation), then the multipart upload posts and
 * the payment-details cache is repaired exactly like the web dialog does.
 */
export async function replacePaymentQr(): Promise<QrPickResult> {
  const picked = await pickDocumentFile('image/png,image/jpeg')
  if (picked == null) return { ok: false, unavailable: true }
  if (!isAcceptedPaymentQrMime(picked.type)) {
    return { ok: false, message: 'The QR image must be a PNG or JPEG file.' }
  }
  if (picked.size > PAYMENT_QR_MAX_BYTES) {
    return { ok: false, message: 'The QR image must be under 2 MB.' }
  }
  try {
    const { paymentDetails } = await apiUpload<PaymentDetailsQrUploadResponse>(
      PAYMENT_DETAILS_QR_UPLOAD_PATH,
      picked.part as NativeFilePart,
    )
    return { ok: true, paymentDetails }
  } catch (cause) {
    return {
      ok: false,
      message:
        cause instanceof Error ? cause.message : 'The QR image could not be updated.',
    }
  }
}

/** Repair the payment-details + overview caches after a QR replacement. */
export function repairPaymentDetailsCaches(
  queryClient: QueryClient,
  paymentDetails: import('@fusion-one/core').PaymentDetails,
): void {
  queryClient.setQueryData(messagingKeys.paymentDetails, { paymentDetails })
  void queryClient.invalidateQueries({ queryKey: messagingKeys.paymentDetails })
  void queryClient.invalidateQueries({ queryKey: messagingKeys.overview })
}
