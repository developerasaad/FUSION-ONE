-- ============================================================
-- FUSIONONE — 0038 Payment details final architecture
-- ============================================================
-- Replaces the interactive payment-method chooser (QR / UPI ID / Bank
-- selection round trip) with ONE reusable capability: payment_details.
--
--   Pay Now quick reply  ─┐
--   inbound "qr"/"upi"   ├─► requestPaymentDetails() ─► message_jobs
--   manual owner action  ─┘        (24h dedupe)          (payment_details)
--
-- The static machine action payload of the payable-template Quick Reply
-- button is 'payment_details' (send-time button component; no business
-- state in the payload — the CURRENT sender identity is resolved at
-- execution time).
--
-- Payment configuration is the message_settings singleton extended with
-- the UPI destination (enabled / upi_id / qr_storage_path). The QR asset
-- lives ONCE in the private Supabase Storage bucket 'payment-qr'
-- (versioned object names); messaging only resolves a short-lived signed
-- URL from the stored path — never an upload per message.
--
-- Removes: payment_methods, payment_offers, payment_sessions,
-- touch_payment_session(), the payment_response job type and its
-- columns (payment_offer_id / response_kind / sender_wa_id).
--
-- TEST-only migration. Production is intentionally untouched (it runs its
-- own older generation until a separately authorized coordinated cutover;
-- the Production canonical schema never contained these objects).

-- ─── 1. message_jobs: replace payment_response with payment_details ───────

-- Retire any still-active obsolete payment_response jobs cleanly (test
-- data only; the interactive chooser architecture is gone).
UPDATE public.message_jobs
   SET status = 'cancelled',
       completed_at = now(),
       updated_at = now(),
       last_error_category = 'business_data',
       last_error_code = 'ARCHITECTURE_REMOVED',
       last_error_message = 'payment_response jobs were removed by the payment_details architecture (migration 0038)'
 WHERE job_type = 'payment_response'
   AND status IN ('pending', 'processing', 'awaiting_delivery');

ALTER TABLE public.message_jobs DROP CONSTRAINT message_jobs_job_type_check;
ALTER TABLE public.message_jobs ADD CONSTRAINT message_jobs_job_type_check CHECK (
  job_type IN ('invoice_send', 'reminder', 'receipt', 'statement', 'payment_details')
);

-- Drop the reference shape BEFORE the column drop: payment_offer_id is
-- part of the constraint expression, so dropping the column would silently
-- auto-drop the constraint (making a later explicit DROP fail).
ALTER TABLE public.message_jobs DROP CONSTRAINT message_jobs_ref_shape;

-- Drop the payment_response-specific columns and their constraints.
ALTER TABLE public.message_jobs DROP CONSTRAINT message_jobs_response_kind_shape;
ALTER TABLE public.message_jobs DROP CONSTRAINT message_jobs_sender_shape;
ALTER TABLE public.message_jobs DROP CONSTRAINT message_jobs_payment_offer_fk;
DROP INDEX IF EXISTS public.idx_message_jobs_payment_offer;
ALTER TABLE public.message_jobs
  DROP COLUMN payment_offer_id,
  DROP COLUMN response_kind,
  DROP COLUMN sender_wa_id;

-- The normalized WhatsApp recipient of a payment_details job (plain
-- E.164 digits, 91XXXXXXXXXX). The job represents intent only —
-- "send current payment details to this recipient" — and execution
-- resolves CURRENT party/dues/settings state.
ALTER TABLE public.message_jobs ADD COLUMN recipient_wa_id TEXT;

ALTER TABLE public.message_jobs ADD CONSTRAINT message_jobs_recipient_shape CHECK (
  (job_type = 'payment_details'
    AND recipient_wa_id IS NOT NULL
    AND sale_id IS NULL AND purchase_id IS NULL AND proforma_id IS NULL
    AND payment_in_id IS NULL AND payment_out_id IS NULL)
  OR (job_type <> 'payment_details' AND recipient_wa_id IS NULL)
);

ALTER TABLE public.message_jobs ADD CONSTRAINT message_jobs_ref_shape CHECK (
  (
    job_type = 'invoice_send'
    AND (sale_id IS NOT NULL)::int + (purchase_id IS NOT NULL)::int
      + (proforma_id IS NOT NULL)::int + (payment_in_id IS NOT NULL)::int
      + (payment_out_id IS NOT NULL)::int = 1
  )
  OR (job_type = 'reminder' AND sale_id IS NOT NULL
      AND (purchase_id IS NULL) AND (proforma_id IS NULL)
      AND (payment_in_id IS NULL) AND (payment_out_id IS NULL))
  OR (job_type = 'receipt'
      AND (payment_in_id IS NOT NULL)::int + (payment_out_id IS NOT NULL)::int = 1
      AND sale_id IS NULL AND purchase_id IS NULL AND proforma_id IS NULL)
  OR (job_type = 'statement'
      AND (sale_id IS NOT NULL)::int + (purchase_id IS NOT NULL)::int = 1
      AND proforma_id IS NULL AND payment_in_id IS NULL AND payment_out_id IS NULL)
  OR (job_type = 'payment_details' AND recipient_wa_id IS NOT NULL
      AND sale_id IS NULL AND purchase_id IS NULL AND proforma_id IS NULL
      AND payment_in_id IS NULL AND payment_out_id IS NULL)
);

COMMENT ON COLUMN public.message_jobs.recipient_wa_id IS
  'Normalized WhatsApp recipient (E.164 digits) of a payment_details job. The job carries intent only; execution composes from CURRENT payment settings, party resolution and outstanding dues.';

-- Bounded lookup path for the 24-hour duplicate rule: the most recent
-- payment_details activity per normalized recipient. No unique index —
-- dedupe is status-and-time based and enforced inside the per-recipient
-- serialization boundary (advisory lock) in requestPaymentDetails().
CREATE INDEX idx_message_jobs_payment_details_recipient
  ON public.message_jobs (recipient_wa_id, created_at DESC)
  WHERE job_type = 'payment_details';

-- ─── 2. Payment settings on the message_settings singleton ────────────────

ALTER TABLE public.message_settings
  ADD COLUMN payment_details_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN payment_upi_id TEXT,
  ADD COLUMN payment_qr_storage_path TEXT;

-- enabled ⇒ complete (UPI ID + QR storage path present). UPI ID syntax
-- and QR object existence are validated by the backend save path; this
-- constraint is the DB-side second line of defense.
ALTER TABLE public.message_settings
  ADD CONSTRAINT message_settings_payment_shape CHECK (
    NOT payment_details_enabled
    OR (
      NULLIF(payment_upi_id, '') IS NOT NULL
      AND NULLIF(payment_qr_storage_path, '') IS NOT NULL
    )
  );

COMMENT ON COLUMN public.message_settings.payment_details_enabled IS
  'Whether the payment_details capability (Pay Now / inbound qr+upi requests) is enabled.';
COMMENT ON COLUMN public.message_settings.payment_upi_id IS
  'The single UPI payment destination ID (e.g. fusiongadget@upi). QR and UPI ID are two ways to use the SAME destination.';
COMMENT ON COLUMN public.message_settings.payment_qr_storage_path IS
  'Supabase Storage object path of the UPI QR image in the private payment-qr bucket (versioned name; never a signed URL — signed URLs are resolved transiently at send time).';

-- ─── 3. Private payment-qr storage bucket (owner-only object access) ──────

INSERT INTO storage.buckets (id, name, public)
VALUES ('payment-qr', 'payment-qr', false)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "payment_qr_read" ON storage.objects;
DROP POLICY IF EXISTS "payment_qr_insert" ON storage.objects;
DROP POLICY IF EXISTS "payment_qr_delete" ON storage.objects;

CREATE POLICY "payment_qr_read" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'payment-qr' AND private.is_owner());

CREATE POLICY "payment_qr_insert" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'payment-qr' AND private.is_owner());

CREATE POLICY "payment_qr_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'payment-qr' AND private.is_owner());

-- The backend (service role / admin client) resolves short-lived signed
-- URLs for Meta image-by-link sends; the browser only uploads/replaces
-- the QR through the owner-only policies above. Objects are immutable by
-- version: a replacement uploads a NEW object and the settings switch to
-- the new path before the old object is removed (backend save path).

-- ─── 4. Remove the obsolete interactive-payment objects ───────────────────

DROP FUNCTION IF EXISTS public.touch_payment_session(text, uuid);
DROP TABLE IF EXISTS public.payment_sessions;
DROP TABLE IF EXISTS public.payment_offers;
DROP TABLE IF EXISTS public.payment_methods;
