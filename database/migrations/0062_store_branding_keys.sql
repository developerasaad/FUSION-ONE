-- ─────────────────────────────────────────────────────────────────────────────
-- 0062 — Store branding object keys (V2: Cloudflare R2 storage migration)
--
-- Adds the durable, provider-neutral branding object key columns to the
-- store singleton. Every branding upload now lands under a fresh
-- IMMUTABLE object key in the public bucket's responsibility-oriented
-- namespace:
--
--     store/branding/logo/<immutable-id>.<ext>
--     store/branding/signature/<immutable-id>.<ext>
--
-- The legacy logo_url / signature_url columns keep their values during the
-- storage transition: reads resolve the URL from the key when present and
-- fall back to the legacy URL column otherwise, so a deployment whose
-- objects still live in Supabase Storage serves exactly as before. The
-- one-time storage-migration tool rewrites existing rows (URL → key) as
-- part of copying the objects; no data change happens here.
--
-- The canonical document snapshot embeds the key columns, so a branding
-- upload changes the canonical version digest (the server PDF cache and
-- the browser IndexedDB artifact cache re-key automatically — the same
-- invalidation property the URL columns provided, now provider-neutral).
--
-- Additive only: two nullable columns, no data migration, no policy
-- change (store RLS is row-level: store_app_read / store_app_insert /
-- store_app_update from 0042 cover the new columns with the same
-- store.write authority).

-- 1. The durable branding object keys.
ALTER TABLE public.store
    ADD COLUMN IF NOT EXISTS logo_key text,
    ADD COLUMN IF NOT EXISTS signature_key text;

-- 2. Shape guards: a non-null key must address the branding namespace
--    (store/branding/<logo|signature>/<id>.<ext>). Defense in depth on top
--    of the Go-side upload contract; existing NULL rows are unaffected.
ALTER TABLE public.store
    DROP CONSTRAINT IF EXISTS store_branding_key_shape;
ALTER TABLE public.store
    ADD CONSTRAINT store_branding_key_shape CHECK (
        (logo_key IS NULL OR logo_key ~ '^store/branding/(logo|signature)/[A-Za-z0-9._-]+$')
        AND
        (signature_key IS NULL OR signature_key ~ '^store/branding/(logo|signature)/[A-Za-z0-9._-]+$')
    );
