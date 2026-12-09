// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * whatsappErrors — the friendly presentation of messaging outcomes
 * (P10 / Phase 5, mandate §35).
 *
 * The BACKEND owns provider error interpretation: every failure surfaces
 * with a stable product-level code plus safe text (the job view's
 * `product_error` and the SSE terminal event's `productCode` /
 * `productMessage`). This module holds ONLY the presentation fallbacks for
 * those codes — no Meta error-code taxonomy lives in React, and raw
 * provider codes/subcodes/fbtrace ids never reach business UI. Technical
 * detail stays in server logs and Message History.
 */

/**
 * The friendly message for a product-level outcome code (the backend's own
 * safe text is preferred whenever present — this is the fallback vocabulary
 * and the single place that knows the product codes).
 */
export function friendlyWhatsAppMessage(code: string | null | undefined): string {
  switch (code) {
    case 'WHATSAPP_TEMPLATE_UNAVAILABLE':
      return 'WhatsApp sending is currently unavailable for this message.'
    case 'WHATSAPP_UNDELIVERABLE':
      return "This message couldn't be delivered to the recipient."
    case 'WHATSAPP_DELIVERY_UNCLEAR':
      return "We couldn't confirm whether the message was delivered. Check Message History before trying again."
    case 'WHATSAPP_SEND_FAILED':
      return "Couldn't send this message on WhatsApp. Please try again."
    case 'PARTY_PHONE_MISSING':
      return 'This party has no valid WhatsApp number.'
    case 'REMINDER_NOT_ELIGIBLE':
      return 'A reminder is not appropriate for this invoice right now.'
    default:
      return "Couldn't send this message on WhatsApp. Please try again."
  }
}

/**
 * One safe failure message for a manual-send HTTP rejection: prefer the
 * backend's product code (the ApiError carries it), fall back to the
 * generic friendly text. Never renders raw provider bodies.
 */
export function friendlySendFailure(cause: unknown, fallback?: string): string {
  const code = (cause as { code?: string } | null | undefined)?.code ?? null
  if (code) {
    // Known product codes get their specific text; anything else (an
    // unexpected server message) uses the generic wording — never raw.
    switch (code) {
      case 'WHATSAPP_TEMPLATE_MISSING':
      case 'WHATSAPP_TEMPLATE_UNAVAILABLE':
        return friendlyWhatsAppMessage('WHATSAPP_TEMPLATE_UNAVAILABLE')
      case 'PARTY_PHONE_MISSING':
        return friendlyWhatsAppMessage('PARTY_PHONE_MISSING')
      case 'REMINDER_NOT_ELIGIBLE':
        return friendlyWhatsAppMessage('REMINDER_NOT_ELIGIBLE')
      case 'MESSAGE_JOB_CONFLICT':
        return 'A message for this document is already being delivered.'
    }
  }
  return fallback ?? friendlyWhatsAppMessage('WHATSAPP_SEND_FAILED')
}
