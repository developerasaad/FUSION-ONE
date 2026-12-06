-- ─────────────────────────────────────────────────────────────────────────────
-- 0039 — Party messaging-phone uniqueness (the ONE canonical WhatsApp identity).
--
-- FUSION ONE treats the party's authoritative normalized phone as the
-- WhatsApp identity. Hard invariant:
--
--     one canonical normalized messaging phone
--               ↕
--     at most one active/messaging-eligible party
--
-- The database is the race-safe authority:
--
--   1. UNIQUE partial index on public.parties (number) WHERE number IS NOT
--      NULL. The column already stores the CANONICAL form (+91XXXXXXXXXX)
--      enforced by trg_parties_phone_canonical / private.try_normalize_phone_in
--      — the same canonical family the messaging resolver uses — so
--      equivalent raw representations (8795103722, +91 87951 03722,
--      918795103722, +918795103722) collide on ONE canonical value and are
--      held to ONE party. NULL numbers stay repeatable (a party without a
--      phone is legitimate; parties have no soft-delete/inactive lifecycle —
--      every row is messaging-eligible, so the partial predicate IS the
--      lifecycle rule).
--
--   2. The same trigger that canonicalizes the number now also REJECTS a
--      duplicate with a user-safe semantic error instead of a raw
--      unique-violation message:
--         ERRCODE 23505, DETAIL 'PARTY_PHONE_ALREADY_IN_USE',
--         'This phone number is already assigned to another party.'
--      This is the one centralized rule for EVERY mutation path that can
--      change the authoritative party phone (browser create/update, any
--      future import/bulk flow). The trigger check is deterministic for the
--      normal path; the unique index below remains the race-safe backstop
--      for concurrent transactions (both surface errcode 23505, which the
--      app layer maps to the same domain error).
--
-- Pre-migration data verification (TEST): 7 parties, every number already
-- canonical, ZERO duplicate normalized numbers — the index applies cleanly.
--
-- TEST-only migration. Production is intentionally untouched (it runs its
-- own older generation until a separately authorized coordinated cutover).
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── 1. The canonicalization trigger becomes the ONE centralized rule ──────
-- (canonicalize → reject duplicates with the semantic domain error)
CREATE OR REPLACE FUNCTION private.parties_phone_canonical() RETURNS trigger
    LANGUAGE plpgsql
    AS $function$
DECLARE
  canon text;
BEGIN
  IF NEW.number IS NULL OR btrim(NEW.number) = '' THEN
    NEW.number := NULL;   -- canonical empty is NULL, never ''
  ELSE
    canon := private.try_normalize_phone_in(NEW.number);
    IF canon IS NULL THEN
      RAISE EXCEPTION 'Invalid phone number "%": expected an Indian mobile number (10 digits, 91-prefixed, or +91-prefixed)', NEW.number
        USING ERRCODE = '23514';
    END IF;
    NEW.number := canon;
  END IF;

  -- Messaging identity invariant: one canonical phone ↔ at most one party.
  IF NEW.number IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.parties p
     WHERE p.number = NEW.number
       AND p.id <> NEW.id
  ) THEN
    RAISE EXCEPTION 'This phone number is already assigned to another party.'
      USING ERRCODE = '23505',
            DETAIL = 'PARTY_PHONE_ALREADY_IN_USE';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.parties_phone_canonical() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.parties_phone_canonical() TO authenticated, service_role;

-- ─── 2. Race-safe authority: unique partial index on the canonical phone ──
CREATE UNIQUE INDEX IF NOT EXISTS uq_parties_number
    ON public.parties (number)
    WHERE number IS NOT NULL;
