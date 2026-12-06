-- 0041 — Go authentication schema (FUSION ONE reimplementation, M4)
--
-- The Go server replaces Supabase Auth with email+password authentication
-- backed by opaque server-side sessions (mandate §23–27). This migration is
-- ADDITIVE during the migration phase: the legacy Supabase browser flows
-- keep working untouched; every new object lives beside them.
--
-- Design decisions (see reimplementation/PLAN.md):
--   * public.users keeps its UUIDs and stays THE user table. user_type
--     ('owner' | 'user' | NULL) remains the single role reference — it now
--     carries a foreign key to the new roles table, so the legacy app and
--     the Go server share one source of truth with no sync trigger.
--   * email is copied from auth.users (canonical lower-trimmed) and becomes
--     NOT NULL + UNIQUE with a canonical-form CHECK. The provisioning
--     trigger is updated so future Supabase-created users also carry email.
--   * Password hashes are stored in PHC string format (argon2id$…); NULL
--     until the user activates — existing users transition through the
--     activation/set-password flow (Supabase hashes are NOT migrated).
--   * Sessions and single-use activation/reset tokens store only SHA-256
--     digests of cryptographically random values; the raw token exists only
--     in the browser cookie / email link.
--   * private.require_app_permission(p_permission) is the PostgreSQL second
--     challenge for privileged operations: it resolves the transaction-local
--     app.user_id → user_type → role_permissions → permission and fails
--     closed with SQLSTATE 42501.
--   * audit_events is the compact append-only trail for genuinely sensitive
--     operations (role changes, user disable, administrative password reset,
--     …; mandate §28). Business domains append their events as they migrate.
--
-- Least-privilege runtime role (fusion_app, 0040) receives exactly the
-- grants this milestone needs: column-scoped UPDATE on users, full DML on
-- the session/token/audit tables, read on the role catalog.

-- ═══ 1. Role / permission catalog ═══════════════════════════════════════════

CREATE TABLE public.roles (
  key        TEXT PRIMARY KEY,             -- 'owner' | 'user' (mirrors users.user_type)
  name       TEXT NOT NULL,                -- human-readable
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.permissions (
  key         TEXT PRIMARY KEY,            -- e.g. 'users.read'
  description TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.role_permissions (
  role_key       TEXT NOT NULL REFERENCES public.roles(key) ON DELETE CASCADE,
  permission_key TEXT NOT NULL REFERENCES public.permissions(key) ON DELETE CASCADE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (role_key, permission_key)
);

INSERT INTO public.roles (key, name) VALUES
  ('owner', 'Owner'),
  ('user',  'User');

-- Permissions grow domain-by-domain as those domains migrate. This
-- milestone seeds the user-management set (mandate §26 examples).
INSERT INTO public.permissions (key, description) VALUES
  ('users.read',        'List users and their status'),
  ('users.create',      'Invite new users'),
  ('users.update',      'Resend invitations and trigger password resets'),
  ('users.disable',     'Block and unblock user accounts'),
  ('users.remove',      'Remove user accounts'),
  ('users.assign_role', 'Change user roles');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'owner', key FROM public.permissions;

-- ═══ 2. users: email + password columns ════════════════════════════════════

-- Precondition: canonical emails must be unique across all mirrored users
-- (auth.users is itself unique on email, but case differences would collide
-- after canonicalization — fail clearly instead of silently merging).
DO $$
DECLARE
  duplicates TEXT;
BEGIN
  SELECT string_agg(lower(btrim(a.email)), ', ' ORDER BY lower(btrim(a.email)))
    INTO duplicates
  FROM auth.users a
  JOIN public.users u ON u.id = a.id
  GROUP BY lower(btrim(a.email))
  HAVING count(*) > 1;
  IF duplicates IS NOT NULL THEN
    RAISE EXCEPTION 'DUPLICATE_CANONICAL_EMAILS: %', duplicates
      USING HINT = 'Resolve duplicate user emails before applying 0041.';
  END IF;
END
$$;

ALTER TABLE public.users ADD COLUMN email TEXT;
ALTER TABLE public.users ADD COLUMN password_hash TEXT;
ALTER TABLE public.users ADD COLUMN password_algo TEXT;
ALTER TABLE public.users ADD COLUMN password_updated_at TIMESTAMPTZ;

UPDATE public.users u
   SET email = lower(btrim(a.email))
  FROM auth.users a
 WHERE a.id = u.id;

ALTER TABLE public.users ALTER COLUMN email SET NOT NULL;

CREATE UNIQUE INDEX uq_users_email ON public.users (email);

ALTER TABLE public.users
  ADD CONSTRAINT users_email_canonical CHECK (email = lower(btrim(email))),
  ADD CONSTRAINT users_password_shape CHECK (
    password_hash IS NULL
    OR (password_hash LIKE 'argon2id$%' AND password_algo = 'argon2id' AND password_updated_at IS NOT NULL)
  ),
  ADD CONSTRAINT users_password_columns_paired CHECK (
    (password_hash IS NULL) = (password_algo IS NULL)
  );

-- user_type is now a real reference into the role catalog (NULL stays
-- allowed: NULL = unprovisioned = fail-closed, unchanged).
ALTER TABLE public.users
  ADD CONSTRAINT users_role_fkey FOREIGN KEY (user_type) REFERENCES public.roles (key);

-- Provisioning trigger: future Supabase-created users carry their email.
CREATE OR REPLACE FUNCTION private.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.users (id, email, user_type)
  VALUES (NEW.id, lower(btrim(NEW.email)), NULL)
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.handle_new_auth_user() FROM PUBLIC, anon, authenticated;

-- ═══ 3. Sessions ═══════════════════════════════════════════════════════════

CREATE TABLE public.app_sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_digest  TEXT NOT NULL UNIQUE,      -- hex SHA-256 of the raw session token
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,
  revoked_at    TIMESTAMPTZ,
  revoked_reason TEXT,
  created_by_ip TEXT,
  user_agent    TEXT,
  CONSTRAINT app_sessions_expiry_future CHECK (expires_at > created_at)
);

CREATE INDEX idx_app_sessions_user   ON public.app_sessions (user_id);
CREATE INDEX idx_app_sessions_expiry ON public.app_sessions (expires_at);

-- ═══ 4. Activation / password-reset tokens (single use, hashed, expiring) ══

CREATE TABLE public.auth_tokens (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  purpose      TEXT NOT NULL CHECK (purpose IN ('activation', 'password_reset')),
  token_digest TEXT NOT NULL UNIQUE,      -- hex SHA-256 of the raw token
  expires_at   TIMESTAMPTZ NOT NULL,
  used_at      TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT auth_tokens_expiry_future CHECK (expires_at > created_at)
);

CREATE INDEX idx_auth_tokens_user ON public.auth_tokens (user_id, purpose);

-- ═══ 5. Compact append-only audit trail ════════════════════════════════════

CREATE TABLE public.audit_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  action        TEXT NOT NULL,            -- e.g. 'user.disabled'
  target_type   TEXT,                     -- e.g. 'user'
  target_id     TEXT,
  details       JSONB NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_events_created ON public.audit_events (created_at DESC);
CREATE INDEX idx_audit_events_actor   ON public.audit_events (actor_user_id);

-- ═══ 6. PostgreSQL second challenge: permission guard ══════════════════════

-- Resolves the transaction-local authenticated user (app.user_id, set by the
-- Go server via set_config(..., true)) → role → permission. Fails closed
-- with SQLSTATE 42501 when the context is missing, the user is not active,
-- or the permission is not granted to the user's role.
CREATE FUNCTION private.require_app_permission(p_permission text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_allowed boolean;
BEGIN
  BEGIN
    v_user := nullif(current_setting('app.user_id', true), '')::uuid;
  EXCEPTION WHEN others THEN
    v_user := NULL;
  END;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'APP_AUTH_CONTEXT_MISSING'
      USING ERRCODE = '42501',
            HINT = 'The server must establish app.user_id before protected operations.';
  END IF;
  SELECT EXISTS (
    SELECT 1
      FROM public.users u
      JOIN public.role_permissions rp ON rp.role_key = u.user_type
      JOIN public.permissions p ON p.key = rp.permission_key
     WHERE u.id = v_user
       AND u.status = 'active'
       AND p.key = p_permission
  ) INTO v_allowed;
  IF NOT v_allowed THEN
    RAISE EXCEPTION 'APP_PERMISSION_DENIED: %', p_permission
      USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.require_app_permission(text) FROM PUBLIC, anon, authenticated;

-- ═══ 7. RLS on the new tables ══════════════════════════════════════════════

ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;

-- The runtime role is not BYPASSRLS (0040): every table it touches needs an
-- explicit policy scoped TO fusion_app. Legacy browser policies on the
-- pre-existing tables remain untouched.
CREATE POLICY roles_app_access ON public.roles
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY permissions_app_access ON public.permissions
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY role_permissions_app_access ON public.role_permissions
  FOR SELECT TO fusion_app USING (true);

CREATE POLICY app_sessions_app_access ON public.app_sessions
  FOR ALL TO fusion_app USING (true) WITH CHECK (true);
CREATE POLICY auth_tokens_app_access ON public.auth_tokens
  FOR ALL TO fusion_app USING (true) WITH CHECK (true);
CREATE POLICY audit_events_app_insert ON public.audit_events
  FOR INSERT TO fusion_app WITH CHECK (true);
CREATE POLICY audit_events_app_read ON public.audit_events
  FOR SELECT TO fusion_app USING (true);

CREATE POLICY users_app_read ON public.users
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY users_app_update ON public.users
  FOR UPDATE TO fusion_app USING (true) WITH CHECK (true);

-- ═══ 8. Grants for the runtime role ════════════════════════════════════════

GRANT USAGE ON SCHEMA private TO fusion_app;

GRANT SELECT ON TABLE
  public.roles,
  public.permissions,
  public.role_permissions
TO fusion_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.app_sessions,
  public.auth_tokens
TO fusion_app;

GRANT INSERT, SELECT ON TABLE public.audit_events TO fusion_app;

-- Column-scoped UPDATE on users: exactly what the authentication and
-- user-management flows may change. Role/status writes additionally pass
-- private.require_app_permission inside the same transaction (Go-owned).
GRANT SELECT ON TABLE public.users TO fusion_app;
GRANT UPDATE (
  email,
  password_hash,
  password_algo,
  password_updated_at,
  display_name,
  status,
  user_type
) ON TABLE public.users TO fusion_app;

GRANT EXECUTE ON FUNCTION private.require_app_permission(text) TO fusion_app;
