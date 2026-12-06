-- ============================================================
-- FUSIONONE — 0030 Payment offer token column
-- ============================================================
-- The Pay Now interaction contract needs the RAW opaque token at
-- composition time (method button ids embed it: pm:<token>:q|u|b, and old
-- buttons must keep resolving to the same offer). The token is
-- customer-visible BY DESIGN (it travels in button payloads), so storing
-- it alongside the digest adds no new exposure; the SHA-256 digest column
-- stays as the enumeration-resistant lookup key.

ALTER TABLE public.payment_offers
  ADD COLUMN token TEXT;

-- Backfill: derive is impossible by design; existing rows (test data only)
-- are closed as unusable for structured interactions.
UPDATE public.payment_offers SET token = 'legacy-' || encode(gen_random_bytes(16), 'hex'), state = 'closed',
       closed_at = now(), closed_reason = 'pre-token-column legacy offer (no raw token retained)'
 WHERE token IS NULL;

ALTER TABLE public.payment_offers
  ALTER COLUMN token SET NOT NULL;

CREATE UNIQUE INDEX uq_payment_offers_token ON public.payment_offers (token);

COMMENT ON COLUMN public.payment_offers.token IS
  'The raw opaque offer token — customer-visible by design (it travels inside structured button payloads pm:<token>:q|u|b). The digest column remains the enumeration-resistant lookup key.';
