-- ─────────────────────────────────────────────────────────────────────────────
-- 0050 — Payments + accounts domain for the Go server (M10).
--
-- Grants the fusion_app runtime role the payments surface (receive_payment
-- — pay_purchase was ported in M8) and the accounts surface (bank accounts
-- + payment modes CRUD, add_funds / transfer_funds, ledger reads).
--
-- Permissions model: the reference product's browser RLS gave every active
-- app user full access to these tables (0004's app_user_access FOR ALL +
-- the add_funds/transfer_funds RPCs granted to authenticated) — payments
-- and account management carry NO role distinction. The Go permissions
-- mirror that: payments.read/create and accounts.read/write go to owner
-- AND user.
--
-- Policies added (permissive OR-combine with the existing 0042/0047/0049
-- families):
--   sales: UPDATE under payments.create — receive_payment's paid/due
--     maintenance (the 0024 closed-year trigger family allows exactly
--     paid/due movement on closed-FY bills through payment flows).
--   payments_in: INSERT under payments.create (0049's policy covers the
--     creation-time payment under sales.create).
--   account_transactions: INSERT under payments.create OR accounts.write
--     (receive_payment ledger rows; add_funds/transfer_funds pairs).
--   account_fund_entries / account_transfers: INSERT under accounts.write.
--   bank_accounts: INSERT under accounts.write (OR with 0042's
--     store.write) + UPDATE(name) under accounts.write (the rename — the
--     product's only bank-account mutation; is_cash is immutable through
--     the API and DELETE does not exist by design).
--   payment_modes: INSERT under accounts.write (OR store.write) + DELETE
--     under accounts.write (the FK from account_transactions/payments is
--     the real referential guard — a mode in use cannot be deleted).
--
-- The serialization primitives already exist: private.lock_fy_covering_date
-- (0047, the payment-date FY lock) and private.lock_financial_year (0049,
-- the named-FY lock for add_funds/transfer_funds) + private.business_date
-- and public.money_text (0049 grants) + private.create_auto_receipt_job
-- (0047 grant). Nothing new is needed.
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. Permission catalog ═══════════════════════════════════════════════════

INSERT INTO public.permissions (key, description) VALUES
  ('payments.read',   'Read payment registers and invoice payment history'),
  ('payments.create', 'Record payments received against sales invoices'),
  ('accounts.read',   'Read bank accounts, payment modes, and the account ledger'),
  ('accounts.write',  'Manage bank accounts and payment modes; add and transfer funds');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'owner', key
  FROM public.permissions
 WHERE key IN ('payments.read', 'payments.create', 'accounts.read', 'accounts.write');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'user', key
  FROM public.permissions
 WHERE key IN ('payments.read', 'payments.create', 'accounts.read', 'accounts.write');

-- ═══ 2. fusion_app RLS policies ══════════════════════════════════════════════

-- receive_payment's current-outstanding maintenance on the sale header.
CREATE POLICY sales_app_payment_update ON public.sales
  FOR UPDATE TO fusion_app
  USING (private.has_app_permission('payments.create'))
  WITH CHECK (private.has_app_permission('payments.create'));

-- Subsequent payments (the receive_payment flow).
CREATE POLICY payments_in_app_payment_insert ON public.payments_in
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('payments.create'));

-- Ledger rows: payment receipts + the funds/transfer pairs.
CREATE POLICY account_transactions_app_payment_insert ON public.account_transactions
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('payments.create')
              OR private.has_app_permission('accounts.write'));

CREATE POLICY account_fund_entries_app_insert ON public.account_fund_entries
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('accounts.write'));

CREATE POLICY account_transfers_app_insert ON public.account_transfers
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('accounts.write'));

-- Bank accounts: creation + the rename (column-scoped UPDATE(name)).
CREATE POLICY bank_accounts_app_accounts_insert ON public.bank_accounts
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('accounts.write'));

CREATE POLICY bank_accounts_app_rename ON public.bank_accounts
  FOR UPDATE TO fusion_app
  USING (private.has_app_permission('accounts.write'))
  WITH CHECK (private.has_app_permission('accounts.write'));

-- Payment modes: creation + deletion (referential safety is the FKs').
CREATE POLICY payment_modes_app_accounts_insert ON public.payment_modes
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('accounts.write'));

CREATE POLICY payment_modes_app_delete ON public.payment_modes
  FOR DELETE TO fusion_app
  USING (private.has_app_permission('accounts.write'));

-- ═══ 3. Table privileges ═════════════════════════════════════════════════════
-- (INSERT on bank_accounts/payment_modes: 0042; INSERT on payments_in: 0049;
--  INSERT on account_transactions: 0047. Column grants cannot be narrowed
--  retroactively, so only the NEW surfaces are granted here.)

GRANT UPDATE (name) ON TABLE public.bank_accounts TO fusion_app;
GRANT DELETE ON TABLE public.payment_modes TO fusion_app;
GRANT INSERT ON TABLE
  public.account_fund_entries,
  public.account_transfers
TO fusion_app;
