// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SendPaymentDetailsButton — the owner's manual "Send payment details"
 * action for one party (POST /api/message/payment-details/send).
 *
 * The backend is the sole authority: it resolves the party's CURRENT
 * phone, applies the 24-hour duplicate rule and the WhatsApp
 * customer-service-window policy. This button reports the truthful
 * outcome of the REQUEST: `created` only means the durable intent was
 * queued — neutral in-progress feedback, never a delivery claim — and
 * the terminal outcome (success / failure / ambiguity) arrives
 * asynchronously through the shared manual-send layer's SSE observation.
 * `suppressed` is an immediate informational answer: nothing was queued.
 */
import { useState } from 'react';
import { Send } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useSession } from '@/components/providers/SessionProvider';
import { useToast } from '@/components/ui/Toast';
import { useSendPaymentDetails } from '@/features/messaging/queries';
import { useManualMessageSend } from '@/features/messaging/useManualMessageSend';
import { friendlySendFailure } from '@/features/messaging/whatsappErrors';

export function SendPaymentDetailsButton({ partyId }: { partyId: string }) {
  const { isOwner } = useSession();
  const { error, toast } = useToast();
  const sendMutation = useSendPaymentDetails();
  const detailsSend = useManualMessageSend('Payment details');
  const [confirming, setConfirming] = useState(false);

  if (!isOwner) return null;

  const send = async () => {
    setConfirming(false);
    try {
      // created → jobId: neutral "Sending…" feedback now, the truthful
      // terminal outcome via the SSE observation; suppressed → nothing
      // was queued, answered immediately with the last-sent time.
      const result = await detailsSend.send(() => sendMutation.mutateAsync(partyId));
      if (result.outcome === 'suppressed') {
        toast({
          type: 'info',
          title: 'Already sent within 24 hours',
          message: result.lastSentAt
            ? `Payment details were last sent ${new Date(result.lastSentAt).toLocaleString()}.`
            : 'Payment details were already sent within the last 24 hours.',
        });
      }
    } catch (cause) {
      // Product-level feedback only (mandate §35): known messaging codes get
      // their friendly text; anything else uses the safe generic wording.
      error(
        'Payment details not sent',
        friendlySendFailure(cause, 'Unable to send payment details.'),
      );
    }
  };

  if (confirming) {
    return (
      <div className="flex items-center gap-2">
        <Button variant="primary" size="sm" disabled={sendMutation.isPending} onClick={send}>
          {sendMutation.isPending ? 'Sending…' : 'Confirm send'}
        </Button>
        <Button variant="ghost" size="sm" disabled={sendMutation.isPending} onClick={() => setConfirming(false)}>
          Cancel
        </Button>
      </div>
    );
  }

  return (
    <Button variant="secondary" size="sm" disabled={sendMutation.isPending} onClick={() => setConfirming(true)}>
      <Send className="h-3.5 w-3.5" />
      Send payment details
    </Button>
  );
}
