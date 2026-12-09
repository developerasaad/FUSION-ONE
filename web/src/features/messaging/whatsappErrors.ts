// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * whatsappErrors — the friendly presentation of messaging outcomes
 * (P10 / Phase 5, mandate §35) (WEB BINDING + RE-EXPORT).
 *
 * The BACKEND owns provider error interpretation: every failure surfaces
 * with a stable product-level code plus safe text (the job view's
 * `product_error` and the SSE terminal event's `productCode` /
 * `productMessage`). The product-code fallback vocabulary
 * (friendlyWhatsAppMessage) lives in @fusion-one/core
 * (domains/messaging/contracts.ts) and is re-exported here for path
 * stability — no Meta error-code taxonomy lives in React, and raw provider
 * codes/subcodes/fbtrace ids never reach business UI. Technical detail
 * stays in server logs and Message History.
 *
 * friendlySendFailure deliberately stays HERE: it is the WEB ApiError fold
 * — it reads the HTTP client's rejection shape (ApiError.code) that a
 * manual send throws and folds it into the safe text. The core keeps only
 * the platform-neutral code→text classification.
 */
import { friendlyWhatsAppMessage } from '@fusion-one/core'

export { friendlyWhatsAppMessage }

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
