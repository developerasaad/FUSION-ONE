-- ============================================================
-- FUSIONONE — 0029 Payment-interaction job refinements
-- ============================================================
-- Narrows the payment_response job model: the interaction KIND (what the
-- customer asked for) and the inbound sender identity are stable execution
-- references — not business payload, not current state (both are reloaded
-- and revalidated at execution time).

ALTER TABLE public.message_jobs
  ADD COLUMN response_kind TEXT,
  ADD COLUMN sender_wa_id TEXT;

ALTER TABLE public.message_jobs
  ADD CONSTRAINT message_jobs_response_kind_shape CHECK (
    (payment_offer_id IS NULL AND response_kind IS NULL)
    OR (
      job_type = 'payment_response'
      AND payment_offer_id IS NOT NULL
      AND response_kind IN (
        'chooser', 'method_upi_qr', 'method_upi_id', 'method_bank',
        'already_paid', 'unavailable'
      )
    )
  );

ALTER TABLE public.message_jobs
  ADD CONSTRAINT message_jobs_sender_shape CHECK (
    (job_type <> 'payment_response' AND sender_wa_id IS NULL)
    OR (job_type = 'payment_response' AND sender_wa_id IS NOT NULL)
  );

COMMENT ON COLUMN public.message_jobs.response_kind IS
  'Payment-interaction response kind: chooser (Pay Now), method_upi_qr / method_upi_id / method_bank (method request), already_paid, unavailable. Only set for payment_response jobs.';
COMMENT ON COLUMN public.message_jobs.sender_wa_id IS
  'The WhatsApp sender identity that triggered a payment_response job. Validated at execution against the offer snapshot AND the CURRENT authoritative party phone.';
