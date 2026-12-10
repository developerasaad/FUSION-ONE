// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * invoice-status — the invoice display-status derivation of the mobile
 * application (the mobile mirror of the web target's
 * components/invoice/invoiceStatus: the SAME derivation that turns a row's
 * raw status + payment fields into the one display status, plus the badge
 * tone + label vocabulary the register rows and the sale detail render).
 *
 * Payment states only apply where the record carries paid/due amounts
 * (sales & purchases); the sale vocabulary of this batch: cancelled /
 * paid / partial / unpaid / active.
 */
import type { BadgeTone } from '@/ui/StatusBadge'

export type InvoiceStatusKey = 'cancelled' | 'paid' | 'partial' | 'unpaid' | 'active'

/**
 * Derive the display status from the invoice row (the web derivation,
 * mirrored exactly):
 *   cancelled       — the lifecycle status wins;
 *   partial         — due > 0 and paid > 0;
 *   unpaid          — due > 0, nothing paid;
 *   paid            — due settled with payments recorded;
 *   active          — the neutral remainder (a zero-value invoice).
 */
export function deriveInvoiceStatus(
  status: string | null | undefined,
  paid: number,
  due: number,
): InvoiceStatusKey {
  if (status === 'cancelled') return 'cancelled'
  if (due > 0 && paid > 0) return 'partial'
  if (due > 0 && paid <= 0) return 'unpaid'
  if (due <= 0 && paid > 0) return 'paid'
  return 'active'
}

/** The status badge tone + label of each display status. */
export const INVOICE_STATUS_PRESENTATION: Record<
  InvoiceStatusKey,
  { tone: BadgeTone; label: string }
> = {
  cancelled: { tone: 'bad', label: 'Cancelled' },
  paid: { tone: 'ok', label: 'Paid' },
  partial: { tone: 'warn', label: 'Partial' },
  unpaid: { tone: 'bad', label: 'Unpaid' },
  active: { tone: 'neutral', label: 'Active' },
}
