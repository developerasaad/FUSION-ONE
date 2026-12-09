// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Invoice WhatsApp share action (the app's ONE share implementation).
 *
 * Creates a durable send intent — POST /api/message/send/{sale|purchase|
 * proforma}/:id — authenticated by the caller's session cookie. The server
 * re-resolves the session, authorizes the invoice under the caller's
 * identity, and owns everything else: invoice data, recipient
 * (party.number), template, PDF generation, and delivery. The HTTP request
 * returns as soon as the intent is queued (202); the outcome arrives as
 * asynchronous server feedback — the shared manual-send layer observes the
 * durable job over SSE and reports ONLY its terminal result (queue-time
 * success toasts are gone by design).
 *
 * The button itself reflects the ACTIVE HTTP submission state (the local
 * `isSending` flag, true only while the `await send(...)` call is in flight).
 * While active the WhatsApp icon is replaced by the spinner and the label
 * becomes "Sending…"; the button is disabled. When the submission
 * completes (the 202 is returned) the button returns to the idle label —
 * it does NOT keep the spinner running while waiting for later WhatsApp
 * delivery/read webhooks. No durable message status is rendered below the
 * button: existing toast feedback owns the user-facing terminal outcome and
 * Message History owns the durable delivery/history state.
 *
 * Renders only the action — the surrounding section card and label belong
 * to the InvoiceSidebar that hosts it.
 */
import { useState } from 'react';
import { MessageCircle } from 'lucide-react';
import type { InvoiceType } from '@/features/invoice/types';
import { useToast } from '@/components/ui/Toast';
import { Spinner } from '@/components/ui/Skeleton';
import {
  sendPurchaseInvoice,
  sendProformaInvoice,
  sendSaleInvoice,
} from '@/platform/messaging/http';
import { useManualMessageSend } from '@/features/messaging/useManualMessageSend';
import { friendlySendFailure } from '@/features/messaging/whatsappErrors';

export function InvoiceWhatsAppShare({
  invoiceId,
  invoiceType,
}: {
  invoiceId: string;
  invoiceType: InvoiceType;
  /** Kept in the prop contract for the host sidebar; the share action
   * itself no longer renders it (the outcome toasts name the invoice). */
  invoiceNumber?: string;
}) {
  const { error } = useToast();
  const { send } = useManualMessageSend('Invoice');
  const [isSending, setIsSending] = useState(false);

  const sendInvoice = async () => {
    setIsSending(true);
    try {
      const sendFn =
        invoiceType === 'sale'
          ? sendSaleInvoice
          : invoiceType === 'purchase'
            ? sendPurchaseInvoice
            : sendProformaInvoice;
      // 202 + jobId → neutral "Sending…" feedback now, the truthful
      // terminal outcome (success / failure / ambiguity) via the SSE
      // observation — never a success claim at queue time.
      await send(() => sendFn(invoiceId), {
        target: { refType: invoiceType, refId: invoiceId },
      });
    } catch (cause) {
      error('WhatsApp send failed', friendlySendFailure(cause, 'Unable to send invoice'));
    } finally {
      setIsSending(false);
    }
  };

  return (
    <button
      type="button"
      onClick={sendInvoice}
      disabled={isSending}
      className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50"
    >
      {isSending
        ? <Spinner size="xs" className="shrink-0 border-slate-500 border-t-transparent" />
        : <MessageCircle className="h-3.5 w-3.5 shrink-0" />}
      {isSending ? 'Sending…' : 'Send via WhatsApp'}
    </button>
  );
}
