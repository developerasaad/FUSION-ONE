-- ─────────────────────────────────────────────────────────────────────────────
-- 0044 — Parties domain for the Go server (M6).
--
-- Grants the fusion_app runtime role the parties surface: the parties
-- table (shared data — every active app user reads and manages parties,
-- matching the current product's can_access_app policies), the
-- party_documents rows, and the phone-canonicalization trigger.
--
-- Storage moves from Cloudflare R2 to Supabase Storage (mandate §43/§44,
-- PLAN.md §9): a PRIVATE party-documents bucket is created here; the Go
-- server is the only client (SUPABASE_URL + SUPABASE_SECRET_KEY,
-- server-side only). Objects are application-level AES-256-GCM encrypted
-- before upload — the bucket is an opaque ciphertext store. No public
-- access, no browser policies, no signed URLs.
--
-- Permissions added: parties.read, parties.create, parties.update
-- (owner + user — the shared-business-data model of the current product).
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. Permission catalog ═══════════════════════════════════════════════════

INSERT INTO public.permissions (key, description) VALUES
  ('parties.read',   'Read the party directory and search'),
  ('parties.create', 'Create parties'),
  ('parties.update', 'Update parties and manage party documents');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'owner', key
  FROM public.permissions
 WHERE key IN ('parties.read', 'parties.create', 'parties.update');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'user', key
  FROM public.permissions
 WHERE key IN ('parties.read', 'parties.create', 'parties.update');

-- ═══ 2. fusion_app RLS policies ═════════════════════════════════════════════

-- parties: shared read; writes permission-gated (Go first challenge,
-- private.require_app_permission second challenge, these policies the
-- hard backstop for direct database writers). The
-- trg_parties_phone_canonical trigger keeps the number strictly
-- canonical and enforces the one-phone-one-party invariant (0039).
-- Guarded: the policy may already exist from the other migration (identical
-- definition) — fresh replays (e.g. new Supabase projects) must stay idempotent.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'parties'
       AND policyname = 'parties_app_read'
  ) THEN
CREATE POLICY parties_app_read ON public.parties
  FOR SELECT TO fusion_app USING (true);
  END IF;
END
$$;
CREATE POLICY parties_app_insert ON public.parties
  FOR INSERT TO fusion_app WITH CHECK (private.has_app_permission('parties.create'));
CREATE POLICY parties_app_update ON public.parties
  FOR UPDATE TO fusion_app
  USING (private.has_app_permission('parties.update'))
  WITH CHECK (private.has_app_permission('parties.update'));

-- party_documents: shared read (metadata); writes (upload inserts, the
-- archive update) gated by parties.update. Nothing is ever deleted
-- through the API (no DELETE policy).
CREATE POLICY party_documents_app_read ON public.party_documents
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY party_documents_app_insert ON public.party_documents
  FOR INSERT TO fusion_app WITH CHECK (private.has_app_permission('parties.update'));
CREATE POLICY party_documents_app_update ON public.party_documents
  FOR UPDATE TO fusion_app
  USING (private.has_app_permission('parties.update'))
  WITH CHECK (private.has_app_permission('parties.update'));

-- ═══ 3. Table privileges ═════════════════════════════════════════════════════

GRANT SELECT ON TABLE public.parties TO fusion_app;
GRANT INSERT, UPDATE ON TABLE public.parties TO fusion_app;
GRANT SELECT ON TABLE public.party_documents TO fusion_app;
GRANT INSERT, UPDATE ON TABLE public.party_documents TO fusion_app;

-- ═══ 4. Trigger function EXECUTE ═════════════════════════════════════════════
-- trg_parties_phone_canonical fires on fusion_app writes to parties.

GRANT EXECUTE ON FUNCTION private.parties_phone_canonical() TO fusion_app;

-- ═══ 5. Private party-documents bucket (Supabase Storage) ═══════════════════
-- PRIVATE: no public access. The Go server accesses it with the
-- server-side secret key (service role bypasses storage RLS); the browser
-- never receives storage credentials. Objects are ciphertext
-- (application-level AES-256-GCM envelope) — the bucket carries no
-- readable business data even if object access were somehow misrouted.

INSERT INTO storage.buckets (id, name, public)
VALUES ('party-documents', 'party-documents', false)
ON CONFLICT (id) DO NOTHING;
