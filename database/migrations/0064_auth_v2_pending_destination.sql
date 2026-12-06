-- ─────────────────────────────────────────────────────────────────────────────
-- 0064 — Auth V2 addendum: pending destination for contact-change
-- transactions
--
-- Email/phone changes prove the NEW contact before persisting it. The
-- pending destination (the address/number awaiting proof) must survive
-- between the change start and the OTP verification — it belongs on the
-- auth transaction (never on the user row: the trusted verified contact
-- is never overwritten before the replacement is proven).
--
-- Additive: one nullable column.

ALTER TABLE public.auth_transactions
    ADD COLUMN IF NOT EXISTS pending_destination text;
