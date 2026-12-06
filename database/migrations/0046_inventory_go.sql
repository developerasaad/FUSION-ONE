-- ─────────────────────────────────────────────────────────────────────────────
-- 0046 — Inventory domain for the Go server (M7).
--
-- Grants the fusion_app runtime role the inventory write surface.
-- Reads were already granted by 0043 (inventory_items_app_read + SELECT);
-- this migration adds the permission-gated INSERT/UPDATE policies, the
-- table privileges, and EXECUTE on the three BEFORE triggers that fire on
-- fusion_app writes to inventory_items:
--   private.inventory_identity_validation (IMEI 15 digits, RAM/ROM N/M)
--   private.freeze_sold_item_identity     (sold-device identity freeze)
--   private.enforce_open_year_for_write   (open-year acquisition guard)
-- The generated columns (brand_n/model_n/tokens_n/search_n) evaluate
-- private.search_norm / private.search_tokens on every INSERT/UPDATE;
-- their EXECUTE grants were already added by 0045.
--
-- Permissions added: inventory.read, inventory.create, inventory.update
-- (owner + user — the shared-business-data model of the current product).
--
-- The ranked search (search_inventory) and the purchase-eligibility list
-- (list_purchase_eligible_items) are NOT granted as RPCs to fusion_app:
-- the Go server ports their SQL directly (the M6 pattern — explicit Go
-- queries over the granted tables, no runtime RPC dependency).
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. Permission catalog ═══════════════════════════════════════════════════

INSERT INTO public.permissions (key, description) VALUES
  ('inventory.read',   'Read the device registry and search inventory'),
  ('inventory.create', 'Add devices to stock (manual entry)'),
  ('inventory.update', 'Edit device identity and prices');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'owner', key
  FROM public.permissions
 WHERE key IN ('inventory.read', 'inventory.create', 'inventory.update');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'user', key
  FROM public.permissions
 WHERE key IN ('inventory.read', 'inventory.create', 'inventory.update');

-- ═══ 2. fusion_app RLS policies ═════════════════════════════════════════════
-- inventory_items: shared read (0043); writes permission-gated (Go first
-- challenge, private.require_app_permission second challenge inside the
-- transaction, these policies the hard backstop for direct writers).
-- No DELETE policy: devices never leave the registry through the API
-- (status transitions are sale-flow-owned; reversals are document-owned).

CREATE POLICY inventory_items_app_insert ON public.inventory_items
  FOR INSERT TO fusion_app WITH CHECK (private.has_app_permission('inventory.create'));
CREATE POLICY inventory_items_app_update ON public.inventory_items
  FOR UPDATE TO fusion_app
  USING (private.has_app_permission('inventory.update'))
  WITH CHECK (private.has_app_permission('inventory.update'));

-- ═══ 3. Table privileges ═════════════════════════════════════════════════════

GRANT INSERT, UPDATE ON TABLE public.inventory_items TO fusion_app;

-- ═══ 4. Trigger function EXECUTE (the guards fire on fusion_app writes) ═════

GRANT EXECUTE ON FUNCTION private.inventory_identity_validation() TO fusion_app;
GRANT EXECUTE ON FUNCTION private.freeze_sold_item_identity() TO fusion_app;
GRANT EXECUTE ON FUNCTION private.enforce_open_year_for_write() TO fusion_app;
