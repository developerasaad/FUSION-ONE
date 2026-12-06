# M2-c — Database Object Inventory & Migration Classification (Frozen Discovery)

> Generated 2026-10-30 by read-only subagent over `/reference/database/**` (migrations 0001–0039).
> Behavioral oracle for the Go reimplementation. `/database/production/**` was never read.
> Snapshot basis: HEAD `7aad2d18dfb47990f5f70adc3e907b73de5bc75f`.

Reading note: the chain is cumulative; the true final schema is the state after 0039. The 35 public tables = 34 business tables + public.schema_migrations (runner bookkeeping).

## 1. Table Inventory (34 business tables, final state after 0039)

### Core reference / configuration

**financial_years** (0002, modified 0021/0024)
- id UUID PK; start_date DATE NOT NULL; end_date DATE NOT NULL; status TEXT NOT NULL CHECK (status IN ('upcoming','open','closed')); sale_counter INTEGER NOT NULL DEFAULT 0; purchase_counter INTEGER NOT NULL DEFAULT 0; proforma_counter INTEGER NOT NULL DEFAULT 0; created_at TIMESTAMPTZ DEFAULT now(); closed_at TIMESTAMPTZ; closed_by UUID REFERENCES public.users(id) ON DELETE SET NULL.
- CHECKs: fy_date_check (start_date < end_date); fy_no_overlap EXCLUDE USING gist (daterange(start_date, end_date, '[]') WITH &&) — requires btree_gist. Partial unique one_open_financial_year ON ((1)) WHERE status='open' (0024).
- FK target of: store.active_financial_year_id, inventory_items, sales, purchases, payments_in/out, account_transactions, account_fund_entries, account_transfers, proforma_invoices, closing_inventory_items.acquisition_fy_id.
- RLS: SELECT for app users, INSERT/UPDATE owner-only, no DELETE (0021).

**store** (0002) — singleton: id, name NOT NULL, address, phone NOT NULL (soft-canonicalized by trigger), email, website, gstin, logo_url, signature_url, onboarding_complete BOOLEAN DEFAULT false, active_financial_year_id UUID → financial_years(id), created_at, singleton SMALLINT NOT NULL DEFAULT 1 CHECK (singleton = 1) + unique index store_singleton.

**bank_accounts** (0002) — id, name NOT NULL, is_cash BOOLEAN NOT NULL DEFAULT false, created_at.

**payment_modes** (0002) — id, bank_account_id UUID NOT NULL → bank_accounts(id) ON DELETE CASCADE, name NOT NULL.

**parties** (0002, hardened 0012/0039) — id, name NOT NULL, number TEXT (canonical +91XXXXXXXXXX or NULL, trigger-enforced), address, created_at; generated columns (0012, STORED): name_n, tokens_n, search_n; partial unique uq_parties_number ON (number) WHERE number IS NOT NULL (0039).

**users** (0002) — id UUID PK REFERENCES auth.users(id) ON DELETE CASCADE; user_type TEXT CHECK (user_type IN ('owner','user')) (NULL = unprovisioned, fail-closed); created_at TIMESTAMPTZ NOT NULL DEFAULT now(); status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked')); display_name TEXT.
- CHECKs: users_owner_never_blocked (user_type IS DISTINCT FROM 'owner' OR status='active'); users_display_name_check (NULL or trimmed length 1..80).
- users_single_owner partial unique existed only 0002→0005, then dropped (multiple owners allowed); replaced by never-zero-owners triggers (0005).

### Inventory & trade-in domain

**inventory_items** (0002, redesigned 0010/0012/0022) — id, brand NOT NULL, model NOT NULL, imei NOT NULL (strict 15 digits, trigger), ram_rom TEXT (N/M numeric, trigger), color, purchase_price NUMERIC(12,2) NOT NULL, base_selling_price NUMERIC(12,2) NOT NULL, status TEXT NOT NULL CHECK (status IN ('in_stock','sold')), source TEXT NOT NULL CHECK (source IN ('purchase','trade_in')), financial_year_id UUID NOT NULL → financial_years(id) (acquisition year since 0022), created_at; generated columns (0012): brand_n, model_n, tokens_n, search_n. Dropped 0022: origin_inventory_item_id, opening_entry_type.
- Partial unique idx_unique_imei_in_stock ON (imei) WHERE status='in_stock' — GLOBAL since 0022. Sold history row + new in-stock row with the same IMEI (buyback) is legal.
- Indexes: idx_inventory_status, idx_inventory_fy, idx_inventory_fy_status, trigram GINs (§7).

**trade_ins** (0002, redesigned 0010/0018) — id, sale_id UUID NOT NULL → sales(id) ON DELETE CASCADE, inventory_item_id UUID NOT NULL → inventory_items(id), credit_value NUMERIC(12,2) NOT NULL, mrp NUMERIC(12,2). Dropped: identity columns (0010), document_url (0017), document_id (0018).

**purchase_items** (0002 + item_cost NUMERIC(12,2) NOT NULL since 0020) — id, purchase_id NOT NULL → purchases(id) ON DELETE CASCADE, inventory_item_id NOT NULL → inventory_items(id), item_cost.

**sale_items** (0002) — id, sale_id NOT NULL → sales(id) ON DELETE CASCADE, inventory_item_id NOT NULL → inventory_items(id), sold_price NUMERIC(12,2) NOT NULL.

### Sales / purchases / payments

**sales** (0002 + proforma_id UUID → proforma_invoices(id) since 0010) — id, bill_number TEXT NOT NULL, party_id NOT NULL → parties(id), total, discount DEFAULT 0, trade_in_credit DEFAULT 0, final_total, paid DEFAULT 0, due DEFAULT 0 (all NUMERIC(12,2) NOT NULL), bank_account_id NOT NULL → bank_accounts, payment_mode_id → payment_modes, date DATE NOT NULL, financial_year_id NOT NULL, status TEXT NOT NULL CHECK (status IN ('active','cancelled')), created_at.
- Partial unique idx_sales_proforma_unique ON (proforma_id) WHERE proforma_id IS NOT NULL (0010).

**purchases** (0002) — same shape as sales minus discount/trade_in_credit/proforma_id. Hidden acquisition bills use PUR-TRD-… bill numbers.

**payments_in** (0002) — id, sale_id UUID → sales(id), party_id NOT NULL, amount NUMERIC(12,2) NOT NULL, bank_account_id NOT NULL, payment_mode_id, date NOT NULL, financial_year_id NOT NULL (since 0023 the FY of the payment date, not the sale's), created_at.

**payments_out** (0002) — symmetric to purchases.

### Ledger

**account_transactions** (0002) — id, bank_account_id NOT NULL, payment_mode_id, type TEXT NOT NULL CHECK (type IN ('credit','debit')), amount NUMERIC(12,2) NOT NULL, date NOT NULL, reference_type TEXT NOT NULL CHECK (reference_type IN ('sale','purchase','payment_in','payment_out','add_funds','transfer','opening_balance','sale_cancelled')), reference_id UUID NOT NULL (polymorphic, no FK), financial_year_id NOT NULL, notes, transfer_group_id UUID, created_at.

**account_fund_entries** (0002) — id, bank_account_id NOT NULL, amount NUMERIC(12,2) NOT NULL CHECK (amount > 0), date, notes, financial_year_id, created_at.

**account_transfers** (0002) — id, from_bank_account_id NOT NULL, to_bank_account_id NOT NULL, amount CHECK (amount > 0), date, notes, financial_year_id, created_at, CHECK transfer_different_accounts (from ≠ to).

### Proforma domain

**proforma_invoices** (0002) — id, bill_number, party_id NOT NULL, total, discount DEFAULT 0, trade_in_credit DEFAULT 0, final_total, date, financial_year_id, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','converted','void')), created_at.

**proforma_invoice_items** (0002, redesigned 0010) — id, proforma_invoice_id NOT NULL ON DELETE CASCADE, description TEXT (NULL allowed), qty INTEGER NOT NULL DEFAULT 1, rate NUMERIC(12,2) NOT NULL, discount DEFAULT 0, value NOT NULL, inventory_item_id UUID → inventory_items(id). CHECK proforma_item_source_check: (inventory_item_id IS NOT NULL AND description IS NULL) OR (inventory_item_id IS NULL AND description IS NOT NULL).

**proforma_trade_ins** (0002) — id, proforma_invoice_id (nullable) ON DELETE CASCADE, description TEXT NOT NULL, qty INTEGER, rate NOT NULL, value NOT NULL, created_at.

### Party documents

**party_documents** (0016) — id, party_id NOT NULL → parties(id) ON DELETE CASCADE, file_name NOT NULL, mime_type NOT NULL (sniffed), file_size BIGINT NOT NULL, checksum_sha256 NOT NULL (plaintext), storage_key NOT NULL UNIQUE, encryption_alg TEXT NOT NULL DEFAULT 'AES-256-GCM', key_version INTEGER NOT NULL DEFAULT 1, encrypted_dek NOT NULL, dek_iv NOT NULL, dek_tag NOT NULL, file_iv NOT NULL, file_tag NOT NULL, status NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')), created_at NOT NULL, archived_at TIMESTAMPTZ. Index idx_party_documents_party. Archive never deletes.

### Financial-year closing snapshot (0021)

- **financial_year_closings** — id, financial_year_id NOT NULL UNIQUE → financial_years(id), closed_at TIMESTAMPTZ NOT NULL DEFAULT now(), closed_by UUID → users(id) ON DELETE SET NULL, total_receivables, total_payables, closing_inventory_count, closing_inventory_value (NOT NULL DEFAULT 0), blocking_error_count, warning_count, info_count (NOT NULL DEFAULT 0), sale_counter, purchase_counter, proforma_counter (NOT NULL, frozen), synthesized BOOLEAN NOT NULL DEFAULT false, created_at.
- **closing_account_balances** — closing_id NOT NULL → closings CASCADE, bank_account_id NOT NULL, balance NUMERIC(12,2) NOT NULL (signed credit−debit for the closed FY).
- **closing_receivables** — closing_id CASCADE, sale_id NOT NULL, party_id NOT NULL, bill_number NOT NULL, sale_date DATE NOT NULL, amount NUMERIC(12,2) NOT NULL CHECK (amount > 0).
- **closing_payables** — symmetric on purchases.
- **closing_inventory_items** — closing_id, inventory_item_id NOT NULL, brand/model/imei NOT NULL, ram_rom, color, purchase_price NOT NULL, snapshot_value NOT NULL, source NOT NULL, status NOT NULL, acquisition_fy_id UUID → financial_years(id). Since 0022 the snapshot scope is the whole current in-stock set.
- **closing_validation_results** — closing_id CASCADE, severity CHECK (blocking|warning|info), code NOT NULL, message NOT NULL, detail JSONB.

### Messaging domain (0028 + 0029/0035/0037/0038 final state)

**message_settings** (0028) — singleton: id, auto_send_sale, auto_send_purchase, auto_send_proforma, auto_send_receipt_in, auto_send_receipt_out (BOOLEAN NOT NULL DEFAULT false), created_at/updated_at, singleton + unique index. 0038 adds: payment_details_enabled BOOLEAN NOT NULL DEFAULT false, payment_upi_id TEXT, payment_qr_storage_path TEXT, CHECK message_settings_payment_shape (enabled ⇒ UPI ID + QR path present).

**message_jobs** (dropped & rebuilt 0028) — id, job_type CHECK (invoice_send|reminder|receipt|statement|payment_details), trigger_source DEFAULT 'automatic' CHECK (manual|automatic|system), typed FK refs (exactly one shape per job_type): sale_id, purchase_id, proforma_id, payment_in_id, payment_out_id (all ON DELETE CASCADE), recipient_wa_id TEXT (payment_details only), status DEFAULT 'pending' CHECK (pending|processing|awaiting_delivery|succeeded|failed|cancelled|ambiguous), run_at TIMESTAMPTZ NOT NULL DEFAULT now(), attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0), max_attempts INT NOT NULL DEFAULT 5 CHECK (BETWEEN 1 AND 20), claimed_by TEXT, claimed_at, claim_expires_at, last_error_category/code/message, created/started/submitted/completed/updated_at.
- CHECK message_jobs_ref_shape (0038): invoice_send = exactly one of sale/purchase/proforma/payment refs; reminder = sale only; receipt = exactly one of payment_in/payment_out; statement = exactly one of sale/purchase; payment_details = recipient_wa_id only. CHECK message_jobs_recipient_shape (payment_details ⇔ recipient_wa_id NOT NULL).
- 8 partial-unique idempotency indexes (WHERE status IN ('pending','processing','awaiting_delivery')): uq_message_jobs_invoice_send_{sale,purchase,proforma}, uq_message_jobs_reminder_sale, uq_message_jobs_receipt_{in,out}, uq_message_jobs_statement_{sale,purchase}. payment_details deliberately not unique (24h dedupe in app logic under advisory lock).

**message_deliveries** (0028) — id, job_id NOT NULL → message_jobs(id) ON DELETE CASCADE, attempt_number INT NOT NULL CHECK (>= 1), local_correlation_id TEXT NOT NULL UNIQUE, recipient TEXT NOT NULL, phone_number_id, logical_template_key, meta_template_name, meta_media_id, document_filename, wamid TEXT UNIQUE, status DEFAULT 'preparing' CHECK (preparing|submitting|accepted|sent|delivered|read|failed|ambiguous), meta_error_code/type/message, submitted_at/sent_at/delivered_at/read_at/failed_at, created/updated, UNIQUE (job_id, attempt_number).

**message_templates** (0028) — logical_key TEXT PK CHECK (IN the 10 logical keys), meta_template_id, meta_template_name, version INT NOT NULL DEFAULT 1, language NOT NULL DEFAULT 'en_US', requested_category CHECK (UTILITY|MARKETING|AUTHENTICATION), actual_category, status CHECK (missing|pending|approved|rejected|paused|disabled), has_document_header BOOLEAN DEFAULT true, has_pay_button BOOLEAN DEFAULT false, desired_spec_hash TEXT NOT NULL DEFAULT '', last_synced_at, last_error, timestamps.

**message_webhook_events** (0028 + 0035 lease + 0037 CHECK) — id, dedupe_key TEXT NOT NULL UNIQUE, event_type CHECK (status|inbound_button|inbound_interactive|inbound_text|echo|account_update|coexistence|unhandled), phone_number_id, wamid, sender_wa_id, normalized_payload JSONB NOT NULL, status CHECK (received|processing|processed|failed), attempts INT DEFAULT 0, received_at NOT NULL DEFAULT now(), processed_at, last_error, claimed_by/claimed_at/claim_expires_at.

**message_integration** (0028, simplified 0036) — telemetry singleton: id, singleton=1 + unique, waba_id, phone_number_id, display_phone, is_on_biz_app, platform_type, account_status, last_health_check_at, last_webhook_at, last_successful_send_at, timestamps.

**reminder_settings** (0006) — id, sale_id UUID NOT NULL UNIQUE → sales(id) ON DELETE CASCADE, enabled BOOLEAN NOT NULL DEFAULT true, frequency_days INT NOT NULL CHECK (BETWEEN 1 AND 365), max_reminders INT NOT NULL CHECK (BETWEEN 1 AND 50), reminders_sent INT NOT NULL DEFAULT 0 CHECK (>= 0) (counts DELIVERED only), last_reminder_at, created_at/updated_at.

### Private schema & auth integration
- Schema private (0003): non-PostgREST-exposed helpers/triggers. USAGE granted to authenticated (0004) and service_role (0033).
- auth.users integration: public.users.id FK CASCADE; on_auth_user_created trigger (0003); supabase_auth_admin DELETE grant + RLS policy (0027). Email verification read live from auth.users.email_confirmed_at.
- Storage buckets: store_assets (public-read CDN, owner-only writes), documents (inert since 0017), payment-qr (private, 0038, owner-only).

## 2. Functions / RPC Inventory (final state)

SD = SECURITY DEFINER, SI = SECURITY INVOKER. Business RPCs are SI (run under caller's JWT + RLS).

### public schema

| # | Function | Security | What it does | Grants |
|---|---|---|---|---|
| 1 | create_sale(payload jsonb) → jsonb | SI | Canonical sale creation. Normal mode or proforma-conversion mode (locks proforma FOR UPDATE, loads party/discount/quoted lines, enforces one-to-one fulfillment at QUOTED price snapshot, no substitution of inventory-backed lines, qty must be 1). Validates: open FY, date within FY, party/bank/mode exist, discount ≥ 0, no duplicate device, all devices in stock, trade-in identity (brand/model/IMEI-15/RAM-ROM/color required, credit ≥ 0, MRP ≥ 0), no duplicate trade-in IMEI in payload, no trade-in IMEI already in stock. Computes total/trade_in_credit/final_total/due SERVER-SIDE (final = GREATEST(0, total − discount − credit); paid ≤ final). Allocates SAL-<fy>-<yy>-000N from the FY row under FOR UPDATE; sale + sale_items + inventory→sold + per-trade-in hidden PUR-TRD- purchase + inventory row (source trade_in) + purchase_items (item_cost = credit) + trade_ins row; payment-at-creation writes payments_in + sale-typed ledger credit; proforma marked converted atomically; fires create_auto_invoice_job('sale', …) | authenticated, service_role |
| 2 | cancel_sale(p_sale_id uuid) → jsonb | SI | Cancels an ACTIVE sale in an OPEN year. Marks cancelled; returns sold inventory to stock; writes one sale_cancelled debit ledger row per payments_in (dated business date CLAMPED into the sale's FY — GREATEST(start, LEAST(business_date, end))); for each trade-in: still in stock → full reversal (delete trade_in, hidden purchase + mapping, device); resold → cancel the hidden purchase and report in resold[] | authenticated, service_role |
| 3 | delete_sale(p_sale_id uuid) → void | SI | Guarded hard delete: only ACTIVE sale, OPEN FY, paid = 0 AND no payments_in rows, all trade-in devices still in stock. FK-safe deletion order; restocks devices; reverts the originating proforma to active | authenticated, service_role |
| 4 | update_sale(payload jsonb) → void | SI | Atomic sale edit (prices + date + discount only; item set must cover exactly the sale's items). Recomputes total/final/due server-side; rejects final < already-received paid; date within FY; open-year guard | authenticated, service_role |
| 5 | create_purchase(payload jsonb) → jsonb | SI | Mixed-line purchase bill: Type A {inventory_item_id, purchase_price} (documents an existing eligible device — locks each device FOR UPDATE after the FY lock, source must be 'purchase', must be undocumented) and Type B full new-device descriptions. Validates open FY, date in FY, per-item identity, prices ≥ 0, no duplicate device refs, no duplicate IMEIs (payload + resolved existing-device IMEIs), no in-stock IMEI collision (referenced devices exempt). Server-computed total = Σ purchase_price, due = total − paid. Allocates PUR-…; writes purchases + purchase_items with item_cost snapshot; Type A updates the device's purchase_price to the confirmed bill cost; payment-at-creation writes payments_out + purchase ledger debit; fires create_auto_invoice_job('purchase', …) | authenticated, service_role |
| 6 | pay_purchase(p_purchase_id, p_amount, p_date, p_bank_account_id, p_payment_mode_id) → void | SI | Subsequent purchase payment. Guards BEFORE any write: amount > 0, date required, bill exists/ACTIVE (FOR UPDATE), amount ≤ due, the FY covering the payment date exists and is OPEN (FOR UPDATE), date ≥ bill date, date ≤ business_date. Updates paid/due (may be a closed-year bill — cross-year collection), inserts payments_out + payment_out ledger debit in the payment-date FY, fires create_auto_receipt_job('out', …) | authenticated, service_role |
| 7 | receive_payment(…) → void | SI | payments_in twin of #6 (sale side, payment_in credit, auto-receipt 'in') | authenticated, service_role |
| 8 | create_trade_in_purchase_bill(p_sale_id, p_trade_in_id) → text | SI | Recovery bill for a resold trade-in: canonical PUR-<fullstart>-<yy>-000N (0015), date = business date clamped into the sale's FY (0019/0023), FY must be OPEN (0022), total = paid = credit value, due 0, one purchase_items line (item_cost = credit) | authenticated, service_role |
| 9 | create_proforma(payload jsonb) → jsonb | SI | Inventory-referenced quotation: quoted lines must be distinct REAL in-stock devices (whole current stock since 0023), non-negative rates; proposed trade-ins free-text (description required, rate ≥ 0, qty ≥ 1 if present); open FY + date-in-FY; server-computes total/credit/final; allocates PI-…; fires create_auto_invoice_job('proforma', …) | authenticated, service_role |
| 10 | update_proforma(payload jsonb) → void | SI | Edits an ACTIVE quotation (whole current stock, 3-state FY guard); replaces lines + proposed trade-ins wholesale; bill number and FY counter preserved; recomputes totals | authenticated, service_role |
| 11 | void_proforma(p_proforma_id uuid) → void | SI | Voids an ACTIVE quotation in an OPEN year (terminal void) | authenticated, service_role |
| 12 | add_funds(p_bank_account_id, p_amount, p_date, p_financial_year_id, p_notes) → uuid | SI | Owner funds injection: FY locked FOR UPDATE, exactly OPEN, date within FY, bank exists, notes trimmed; writes account_fund_entries + add_funds credit ledger row | authenticated, service_role |
| 13 | transfer_funds(p_from, p_to, p_amount, p_date, p_financial_year_id, p_notes) → uuid | SI | Account-to-account transfer: distinct accounts, FY locked FOR UPDATE + exactly OPEN, date in FY, source balance (Σ signed ledger in that FY) ≥ amount (TOCTOU-safe under the lock); writes account_transfers + paired transfer debit/credit ledger rows sharing transfer_group_id | authenticated, service_role |
| 14 | create_financial_year(p_start_date, p_end_date) → uuid | SI | Owner-only (explicit is_owner guard). Indian FY shape (1 April start, 31 March end, exactly one year); inserts as upcoming; maps exclusion_violation to friendly overlap error | authenticated, service_role |
| 15 | open_financial_year(p_fy_id uuid) → jsonb | SI | Owner-only: transaction-scoped advisory lock hashtext('fusionone:open_financial_year') + row lock + status precondition; idempotent for already-open; must be upcoming, start date arrived (business_date); predecessor (if any) must be CLOSED with a closing record; single-open recheck; sets open + switches store.active_financial_year_id atomically; applies idempotent opening balances from the predecessor's closing_account_balances | authenticated, service_role |
| 16 | close_financial_year(p_fy_id uuid) → jsonb | SI | Owner-only: year must be OPEN and ended (business_date > end_date); reruns the FULL validation transactionally (same rules as preview — closes the TOCTOU window); rejects on any blocking finding; persists the complete closing record via write_fy_closing_record; freezes the year (closed, closed_at/by = auth.uid()); prepares the next FY strictly as upcoming (find-or-create) | authenticated, service_role |
| 17 | get_closing_readiness(p_fy_id uuid) → jsonb | SI, STABLE | Read-only review: CLOSED year → the PERSISTED closing record + findings (viewer); OPEN year → live validate_fy_close + close eligibility | authenticated, service_role |
| 18 | complete_store_setup(payload jsonb) → jsonb | SI | Owner-only onboarding: wizard validations, refuses a second store; one transaction creates the singleton store, Cash + first bank account, payment modes, and the bootstrap FY created OPEN (0021), links store.active_financial_year_id, sets onboarding_complete | authenticated, service_role |
| 19 | fy_start_year_full(fy) → text | SI, IMMUTABLE | Full start year ('2026') for bill-number formatting | all API roles |
| 20 | fy_end_year_2(fy) → text | SI, IMMUTABLE | Last two digits of end year ('27') | all API roles |
| 21 | money_text(n numeric) → text | SI, IMMUTABLE | JS toFixed(2)-equivalent for error messages | all API roles |
| 22 | search_inventory(p_query, p_financial_year_id DEFAULT NULL, p_status DEFAULT 'in_stock', p_limit DEFAULT 20, p_offset DEFAULT 0, p_exclude_ids DEFAULT '{}') | SI, STABLE | The ONE ranked inventory search. NULL FY = global stock (0022). Deterministic tiered relevance: 1000 exact IMEI > 950 IMEI prefix (≥4 digits) > 900 exact normalized brand/model > 800 field prefix > 700 combined prefix > 600 every-token-prefix > 500 contiguous substring > 400 every-token-contained > 300 trigram ≥ 0.45 > 200 trigram ≥ 0.22 > excluded. Browse mode (empty query) = recent-first. Space-insensitive | authenticated, service_role |
| 23 | search_parties(p_query, p_limit DEFAULT 20, p_offset DEFAULT 0) | SI, STABLE | The ONE ranked party search (phone-canonical semantics): 1000 exact phone (any input form) > 900 exact name > 800 name prefix > 750 phone substring (≥4 digits) > 700 combined prefix > 600 token-prefix > 500 substring > 400 token-contained > 300/200 trigram. Returns total_count for combobox pagination | authenticated, service_role |
| 24 | list_purchase_eligible_items(p_financial_year_id DEFAULT NULL) | SI, STABLE | Eligible devices for purchase linkage: source = 'purchase' AND NOT lineage-documented (NULL = global) | authenticated, service_role |
| 25 | claim_due_message_jobs(p_worker, p_batch_size DEFAULT 5, p_lease_seconds DEFAULT 300, p_job_id DEFAULT NULL) → SETOF message_jobs | SI, SQL | Atomic due-job claim: FOR UPDATE SKIP LOCKED, sets processing + lease (min 30s), increments attempts, batch clamped 1..25. 0037: only claims jobs with attempts < max_attempts | service_role, fusion_executor |
| 26 | recover_expired_message_jobs() | SI, SQL | Expired processing leases (SKIP LOCKED) → ambiguous if any delivery attempt is in-flight beyond submitting, else terminal failed at max_attempts (retry_exhausted), else back to pending with exponential backoff (≤3600s, 60·2^(attempts−1)) | service_role, fusion_executor |
| 27 | complete_message_job(p_job_id, p_outcome, p_error_category, p_error_code, p_error_message) → jsonb | SI | Executor tail; refuses unless status = processing. Outcomes: submitted → awaiting_delivery; success → succeeded; retry → pending + backoff, terminal failed/RETRY_EXHAUSTED once attempts ≥ max_attempts; release (0037) → pending due-now with the claim's attempt increment rolled back; fail/cancel/ambiguous → terminal | service_role, fusion_executor |
| 28 | retry_message_job(p_job_id) → jsonb | SI | Owner-confirmed retry for failed/ambiguous/cancelled: resets pending, attempts = 0, clears error facts | service_role |
| 29 | cancel_message_job(p_job_id) → jsonb | SI | User cancellation of a PENDING job | service_role |
| 30 | advance_message_delivery(p_delivery_id, p_new_status, p_event_timestamp, p_wamid, p_error) → jsonb | SI | The ONE place provider webhooks mutate delivery/job state. Monotonic reducer: accepted(2) < sent(3) < delivered(4) < read(5), never regress; read implies delivered; failed is an alternate branch that never overwrites delivered/read; ambiguous superseded by stronger evidence. Resolves wamid once. Job coupling: delivery-or-read transition → job succeeded; provider failure → job failed. Reminder counting EXACTLY ONCE (row lock + old-status transition check): increments reminders_sent, and if still eligible (enabled, active sale, due > 0, sent < max) creates the next chain job at GREATEST(event time, now()) + frequency (0037 DB-time authority). Touches message_integration.last_successful_send_at on acceptance | service_role, fusion_executor |
| 31 | upsert_reminder_config(p_sale_id, p_enabled, p_frequency_days, p_max_reminders) → jsonb | SI | Validates 1..365 / 1..50; upserts per-sale config; when enabled + eligible creates the chain job at +frequency (first reminder never immediate); when disabled/ineligible cancels pending reminder jobs | service_role, fusion_executor |
| 32 | trigger_reminder_now(p_sale_id) → jsonb | SI | Eligible only (active, due > 0); pulls the existing pending/processing/awaiting reminder forward to now (LEAST(now, run_at), trigger_source 'manual') or creates the single correct intent | service_role, fusion_executor |
| 33 | poke_message_job(p_job_id, p_trigger) → message_jobs | SI (0034) | Pulls a PENDING job due-now using the DATABASE clock | service_role, fusion_executor |
| 34 | messages_overview() → jsonb | SI, STABLE, search_path = public | One-call Messages-page read model: counts pending/processing/awaitingDelivery/succeeded/failed/ambiguous, oldestPendingAgeSeconds, sentToday (IST-midnight bounded) | authenticated |

Dropped along the way: allocate_bill_numbers (0011), 4-arg complete_message_job (0028), record_webhook_event (0037), touch_payment_session (0038).

### private schema

| # | Function | Security | What it does |
|---|---|---|---|
| 35 | can_access_app() → boolean | SD, search_path = '', STABLE | Authorization predicate: provisioned (user_type IN (owner,user)) ∧ status='active' ∧ auth.users.email_confirmed_at NOT NULL ∧ JWT amr[0].method = 'password'. Fails closed |
| 36 | is_owner() → boolean | SD, search_path = '', STABLE | Same + user_type = 'owner' |
| 37 | handle_new_auth_user() → trigger | SD, search_path = '' | Auto-provisions public.users row with user_type = NULL (fail-closed), ON CONFLICT DO NOTHING |
| 38 | trim_users_display_name() → trigger | SD, search_path = '' | btrim()s display_name on every write of that column |
| 39 | users_owner_invariant() → trigger | SD, search_path = '' | Never-zero-active-owners: rejects UPDATE (demotion/blocking) or DELETE of an owner row when no OTHER active owner would remain |
| 40 | jsonb_array_len(v jsonb) → integer | SI, IMMUTABLE | jsonb array length treating missing/null/scalar as 0 |
| 41 | search_norm(v text) → text | SI, IMMUTABLE | lowercase + strip all non-alphanumerics (retrieval-only normalization for generated columns) |
| 42 | search_tokens(v text) → text | SI, IMMUTABLE | lowercase + collapse non-alphanumeric runs to single spaces |
| 43 | try_normalize_phone_in(v text) → text | SI, IMMUTABLE | Indian-mobile canonicalization: 9876543210 / 91… / +91… → +91XXXXXXXXXX; anything else → NULL |
| 44 | parties_phone_canonical() → trigger | SI (0039) | Parties.number boundary: empty → NULL; unrecognized → ERRCODE 23514; stores canonical form; 0039: also rejects duplicate canonical number with ERRCODE 23505 / DETAIL PARTY_PHONE_ALREADY_IN_USE |
| 45 | store_phone_canonical() → trigger | SI | Soft canonicalization of store.phone (recognized Indian-mobile forms; landlines kept verbatim, trimmed — never blocks) |
| 46 | inventory_identity_validation() → trigger | SI | STRICT identity validation: IMEI exactly 15 digits (no Luhn); RAM/ROM ^[0-9]+/[0-9]+$; trims; '' → NULL |
| 47 | freeze_sold_item_identity() → trigger | SD, search_path = '' (0010) | Once status='sold', brand/model/imei/ram_rom/color are frozen; prices remain editable; status transitions unaffected |
| 48 | inventory_lineage_ids(uuid[]) → uuid[] | SI, STABLE (0022) | Identity function on the input set (rollover chains gone) |
| 49 | inventory_lineage_documented(uuid[]) → boolean | SI, STABLE | TRUE when any device is source='trade_in' OR has ANY purchase_items row (active or cancelled). The ONE eligibility primitive |
| 50 | business_date() → date | SI, STABLE | fusionone.business_date session GUC override (deterministic tests) else (now() AT TIME ZONE 'Asia/Kolkata')::date |
| 51 | validate_fy_close(p_fy financial_years) → jsonb | SI, STABLE (0025 final) | The ONE shared closing validation (preview AND final close). Blocking: SALE_ARITHMETIC (Σ sold_price = total; final = GREATEST(0, total−discount−credit); paid+due = final), SALE_PAID_MISMATCH, PURCHASE_ARITHMETIC, PURCHASE_PAID_MISMATCH (PUR-TRD barter exempt; recovery-bills → warning RECOVERY_CREDIT_SETTLED), PAYMENT_LEDGER_PAIRING (each payment backed by exactly one payment-typed ledger row OR by the bill's creation row when it is the single creation payment, amount/account/date matching), PAYMENT_LEDGER_DOUBLE_CLAIM, PAYMENT_LEDGER_MISMATCH, DATE_OUT_OF_FY (8 tables), PAYMENT_BEFORE_BILL, COUNTER_DRIFT, SOLD_UNBACKED, TRADE_IN_CREDIT_UNBACKED. Warnings: CANCELLED_CREDIT_RETAINED, OPEN_PROFORMA, NEGATIVE_ACCOUNT_BALANCE. Info: receivables/payables/inventory summaries, BILL_NUMBER_GAP |
| 52 | write_fy_closing_record(p_fy, p_closed_by uuid, p_synthesized boolean) → jsonb | SI | Computes and WRITES the full normalized closing record (header with counts/frozen counters, per-account balances, receivables, payables, whole-stock inventory snapshot, every validation finding), then refreshes header totals from the persisted details |
| 53 | enforce_open_year_for_write() → trigger | SI (0026 final) | The closed-year write-guard family (20 tables): INSERT requires the row's (or parent document's) FY to be OPEN; UPDATE/DELETE on closed-year rows rejected; the ONE deliberate exception — closed-year sales/purchases may change ONLY paid/due (enforced by comparing to_jsonb(NEW)-'paid'-'due'); inventory follows acquisition-provenance semantics (enter stock only in an open year; current state stays live; delete guarded); closing records writable only while the year is open. Maintenance escape: SET fusionone.maintenance = 'on'. 0026 fix: a child row whose parent is already gone (ON DELETE CASCADE debris) is allowed |
| 54 | enforce_fy_lifecycle() → trigger | SI | financial_years guard: a CLOSED year is permanent (no reopen/modify/delete); no year may be deleted at all; a year becomes open only on/after its start date |
| 55 | create_auto_invoice_job(p_doc_type text, p_ref_id uuid) → void | SD, search_path = public, private (0028) | Transactional auto-send bridge called INSIDE create_sale/create_purchase/create_proforma: reads the singleton switch and, when enabled, inserts ONE invoice_send job (automatic) idempotently via the partial unique indexes | 
| 56 | create_auto_receipt_job(p_direction text, p_payment_id uuid) → void | SD, search_path = public, private | Same pattern for subsequent payments: receipt job per payments_in/payments_out row when the auto_send_receipt_in/out switch is ON |
| 57 | notify_message_job_ready() → trigger | SI, search_path = pg_catalog (0035) | AFTER trigger on message_jobs: pg_notify('message_job_ready', {id, jobType}) when a row BECOMES due-now pending |

## 3. Trigger Inventory (final state)

| Trigger | Table / event | Function | Enforces |
|---|---|---|---|
| on_auth_user_created | auth.users AFTER INSERT | private.handle_new_auth_user | Auth-user provisioning with user_type = NULL (fail-closed) |
| users_display_name_trim | public.users BEFORE INSERT OR UPDATE OF display_name | private.trim_users_display_name | display_name always trimmed |
| users_owner_invariant_update | public.users BEFORE UPDATE OF user_type, status (WHEN OLD is an active owner being demoted/blocked) | private.users_owner_invariant | Never-zero-active-owners |
| users_owner_invariant_delete | public.users BEFORE DELETE (WHEN OLD.user_type='owner') | same | Same for deletes |
| trg_parties_phone_canonical | public.parties BEFORE INSERT OR UPDATE OF number | private.parties_phone_canonical | Strict Indian-phone canonicalization + 0039 duplicate rejection (23505, PARTY_PHONE_ALREADY_IN_USE) |
| trg_store_phone_canonical | public.store BEFORE INSERT OR UPDATE OF phone | private.store_phone_canonical | Soft canonicalization (never rejects) |
| trg_inventory_identity_validation | public.inventory_items BEFORE INSERT OR UPDATE OF imei, ram_rom | private.inventory_identity_validation | Strict IMEI (15 digits) + RAM/ROM (N/M) validation + trim at the ONE boundary every write path crosses |
| trg_freeze_sold_item_identity | public.inventory_items BEFORE UPDATE | private.freeze_sold_item_identity | Identity freeze for sold devices |
| trg_open_year_write_guard (×20) | BEFORE INSERT OR UPDATE OR DELETE on: sales, purchases, payments_in, payments_out, account_transactions, account_fund_entries, account_transfers, proforma_invoices, inventory_items, sale_items, purchase_items, trade_ins, proforma_invoice_items, proforma_trade_ins, financial_year_closings, closing_account_balances, closing_receivables, closing_payables, closing_inventory_items, closing_validation_results | private.enforce_open_year_for_write | Closed-year write protection: nothing posts into a closed/upcoming year by ANY write path; closed-year history immutable except paid/due of bills; closing records immutable once finalized; fusionone.maintenance='on' audited escape; cascade debris allowed (0026) |
| trg_fy_lifecycle_guard | public.financial_years BEFORE INSERT OR UPDATE OR DELETE | private.enforce_fy_lifecycle | Closed year permanence; no FY deletion; opening only on/after start date |
| trg_message_job_ready | public.message_jobs AFTER INSERT OR UPDATE OF status, run_at | private.notify_message_job_ready | Transactional pg_notify wake-up when a job becomes due-now pending |

## 4. RLS + Grants

RLS enabled on every application table. anon has NO policies anywhere (deny-all). NO per-user business-data tenancy (owner + user share one dataset).

Policies by table (final state):
- store: store_read (SELECT, authenticated, can_access_app); store_insert/store_update (owner-only via is_owner). No DELETE.
- 17 shared business tables (bank_accounts, payment_modes, parties, inventory_items, purchases, purchase_items, sales, sale_items, trade_ins, payments_in, payments_out, account_transactions, account_fund_entries, account_transfers, proforma_invoices, proforma_invoice_items, proforma_trade_ins): app_user_access FOR ALL TO authenticated USING/WITH CHECK can_access_app() (generated per-table in 0004).
- financial_years (0021): financial_years_read (SELECT, can_access_app); financial_years_owner_insert/update (is_owner). No DELETE.
- users: users_self_read (id = auth.uid()); users_owner_read_all (is_owner); users_self_update_display_name (self + can_access_app, USING and WITH CHECK); users_auth_admin_cascade_delete (DELETE TO supabase_auth_admin USING(true), 0027). Deliberately NO INSERT/DELETE for authenticated.
- reminder_settings: reminder_settings_read (SELECT, can_access_app). Writes system-only.
- message_jobs, message_deliveries, message_templates, message_integration: *_read (SELECT, can_access_app). No write policies.
- message_settings: read shared; insert/update owner-only.
- message_webhook_events: no policies at all (deny-all for authenticated; service-role only).
- party_documents: app_user_access FOR ALL (can_access_app).
- financial_year_closings: closing_read (SELECT, can_access_app); closing_owner_insert; closing_owner_update (is_owner). No DELETE.
- 5 closing detail tables: closing_details_read (SELECT, can_access_app); closing_details_owner_insert (is_owner). No update/delete.

Table privileges:
- Base (0004): GRANT ALL ON ALL TABLES/SEQUENCES/FUNCTIONS IN public TO anon, authenticated, service_role.
- Narrowed: public.users — REVOKE ALL from anon+authenticated; GRANT SELECT + GRANT UPDATE (display_name) only (column-level); schema_migrations revoked from all API roles; reminder_settings + all messaging tables: REVOKE INSERT, UPDATE, DELETE, TRUNCATE FROM anon, authenticated (SELECT-only).
- Private schema: USAGE only to authenticated (0004) + service_role (0033). 0032 grants EXECUTE on every private trigger function to service_role.

Function grants (final): business/lifecycle/search/money RPCs — authenticated + service_role only (anon revoked; money RPCs lost anon in 0024). Messaging runtime RPCs — service_role only (+ fusion_executor). messages_overview — authenticated only. create_auto_receipt_job / create_auto_invoice_job (private bridges) — authenticated. fy_start_year_full / fy_end_year_2 / money_text keep default grants.

Storage: store_assets (public bucket): store_assets_read (can_access_app), insert/update/delete owner-only. documents (public bucket): policies dropped 0017 — inert. payment-qr (private, 0038): read/insert/delete owner-only.

## 5. Classification per the Reimplementation Mandate

### 5.1 Functions

| Function | Classification | Justification |
|---|---|---|
| create_sale / update_sale / cancel_sale / delete_sale | MOVE TO GO | The business workflows (validation, proforma conversion, trade-in graph, counters, accounting, auto-send intent) — Go SaleService transactions; keep DB-native guards (unique indexes, FY triggers) as backstops |
| create_purchase / pay_purchase / receive_payment | MOVE TO GO | Purchase/payment workflows incl. FY-of-payment-date attribution — Go |
| create_proforma / update_proforma / void_proforma | MOVE TO GO | Quotation workflows — Go |
| create_trade_in_purchase_bill | MOVE TO GO | Recovery-bill workflow — Go |
| add_funds / transfer_funds | MOVE TO GO | Ledger workflows (insufficient-balance check under lock is fine in Go inside a transaction) |
| close_financial_year / open_financial_year / create_financial_year / get_closing_readiness | MOVE TO GO | FY lifecycle & closing workflows; validation suite and snapshot composition are business logic. Keep: exclusion constraint, single-open index, lifecycle trigger |
| complete_store_setup | MOVE TO GO | Onboarding workflow — Go transaction |
| fy_start_year_full / fy_end_year_2 / money_text | MOVE TO GO (as Go helpers) | Pure formatting |
| search_inventory / search_parties | MOVE TO GO (keep pg_trgm indexes + generated columns) | Tiered ranking is product logic; a Go query can express the same CASE ladder |
| list_purchase_eligible_items | MOVE TO GO (trivial SELECT) | Becomes a plain Go query/view |
| messages_overview | REMOVE | Browser one-call read model for PostgREST; a Go endpoint computes the same aggregate |
| claim_due_message_jobs | KEEP (SKIP LOCKED primitive) | Atomic claim is exactly the DB-native concurrency primitive; Go workers call it as-is |
| recover_expired_message_jobs | KEEP (SKIP LOCKED primitive) | Lease-expiry recovery with ambiguous-detection join |
| complete_message_job | SIMPLIFY | Keep the guarded not-processing state UPDATE; the retry-budget/release semantics can live in Go within one transaction |
| retry_message_job / cancel_message_job / poke_message_job | MOVE TO GO | Thin service actions — trivial SQL from Go |
| advance_message_delivery | KEEP (with caveat) | Monotonic non-regressing reducer + exactly-once reminder counting under row locks is genuinely concurrency-sensitive DB-native state-machine guarding; the surrounding webhook workflow lives in Go. If Go prefers explicit SQL, MOVE TO GO — but the row-lock + old-status-check pattern must be preserved verbatim |
| upsert_reminder_config / trigger_reminder_now | MOVE TO GO | Config workflow + job reconciliation — Go |
| can_access_app / is_owner | REMOVE (→ Go auth middleware) | They exist because the browser hit PostgREST directly; in Go, middleware resolves user/status/verification once per request. Port semantics exactly (fail-closed) |
| handle_new_auth_user | KEEP (conditional) | Auth-schema integration glue — genuinely DB-native while Supabase Auth is retained; otherwise replaced by Go provisioning |
| trim_users_display_name | KEEP | Normalization of canonical stored form |
| users_owner_invariant | KEEP | Small race-safe cross-row guard (never-zero-owners) — not expressible as a constraint |
| jsonb_array_len | REMOVE | JSONB payload-shape helper; Go parses typed structs |
| search_norm / search_tokens | KEEP | Foundations of the generated search columns |
| try_normalize_phone_in | KEEP (or MOVE TO GO if triggers go) | Canonical phone normalization shared by trigger + search |
| parties_phone_canonical | SIMPLIFY | Keep the race-safe partial unique index (uq_parties_number) as the authority; move canonicalization to Go input handling; friendly duplicate error reproduced by mapping 23505 in Go |
| store_phone_canonical | SIMPLIFY | Soft display normalization — trivial in Go |
| inventory_identity_validation | KEEP (or REPLACE WITH CONSTRAINT: CHECK imei ~ '^[0-9]{15}$' + RAM/ROM CHECK after Go trims) | Strict canonical-form validation at the one write boundary |
| freeze_sold_item_identity | KEEP | Small guard protecting historical fact; not expressible as a plain CHECK (OLD/NEW comparison) |
| inventory_lineage_ids | REMOVE | Dead weight since 0022 (identity function) |
| inventory_lineage_documented | SIMPLIFY | Collapses to source='trade_in' OR EXISTS(purchase_items) — one Go query or a view |
| business_date | MOVE TO GO | Timezone/business-clock policy belongs in Go (a clock interface); the GUC override existed for deterministic SQL tests |
| validate_fy_close | MOVE TO GO | Large business validation suite — the closing service's core |
| write_fy_closing_record | MOVE TO GO | Snapshot composition workflow — Go transaction inserting into the kept closing tables |
| enforce_open_year_for_write | KEEP | Period-semantics guard family: the DB-native defense against ANY writer (including Go bugs) posting into closed years; "small guards" category; cheap insurance |
| enforce_fy_lifecycle | KEEP | Same — lifecycle guard |
| create_auto_invoice_job / create_auto_receipt_job | MOVE TO GO | They exist only because RLS blocked INVOKER RPCs from writing system-owned tables. In Go, the service writes the job row in the same transaction natively |
| notify_message_job_ready | KEEP (optional) | Transactional LISTEN/NOTIFY wake-up is genuinely DB-native; keep if the Go runtime LISTENs |

### 5.2 Triggers

| Trigger | Classification |
|---|---|
| on_auth_user_created | KEEP (if Supabase Auth retained) |
| users_display_name_trim | KEEP |
| users_owner_invariant_update/delete | KEEP |
| trg_parties_phone_canonical | SIMPLIFY (keep uq_parties_number index; normalization to Go) |
| trg_store_phone_canonical | SIMPLIFY (Go-side) |
| trg_inventory_identity_validation | KEEP (or REPLACE WITH CONSTRAINT after Go trims) |
| trg_freeze_sold_item_identity | KEEP |
| trg_open_year_write_guard (×20) | KEEP (backstop behind Go services) |
| trg_fy_lifecycle_guard | KEEP |
| trg_message_job_ready | KEEP (optional, if LISTEN used) |

### 5.3 Policies / RLS / grants

| Policy group | Classification |
|---|---|
| All app_user_access / *_read / *_insert / *_update policies TO authenticated | REMOVE (Go-only DB access) — at final cleanup, after the last direct-browser consumer is gone |
| users policies + column-level grants | REMOVE (→ Go endpoints) |
| users_auth_admin_cascade_delete (+ DELETE grant) | KEEP while Supabase Auth retained |
| anon deny-all posture | KEEP |
| service_role / fusion_executor grants | SIMPLIFY → one least-privileged Go runtime role (fusion_executor pattern is the template) |
| Storage policies (store_assets, payment-qr; documents inert) | REMOVE / MOVE TO GO (object storage access moves behind Go) |

## 6. Key Invariants (the contract the Go reimplementation must preserve)

1. Singletons: store, message_settings, message_integration — fixed singleton key 1 + CHECK + unique index.
2. Users role model: user_type ∈ {owner, user, NULL}; NULL = unprovisioned = zero access (fail-closed); multiple owners allowed since 0005; never-zero-active-owners (trigger); owner can never be blocked (CHECK); display_name the only self-writable column; roles change only via the trusted server path.
3. FY non-overlap: fy_no_overlap GiST exclusion on inclusive daterange (btree_gist); start < end; 3-state; one open year — partial unique index ((1)) WHERE status='open' (race-proof); closed years permanent; a year opens only on/after its start date; predecessor must be closed WITH a closing record before the next opens.
4. Bill numbering: one canonical format SAL-/PUR-/PI-<full start year>-<2-digit end year>-<0000-padded counter> per FY counters, allocated under SELECT … FOR UPDATE on the FY row; hidden trade-in acquisitions use PUR-TRD-… from the same purchase counter; recovery bills use the canonical PUR format (0015); counters never drift below the highest used number; failed transactions consume NO counters.
5. One sale per proforma: partial unique idx_sales_proforma_unique — two racing conversions physically cannot both insert.
6. In-stock IMEI uniqueness — GLOBAL (0022): one in-stock row per IMEI store-wide; sold history + later in-stock buyback with the same IMEI legal; one row per physical device.
7. Party phone uniqueness (0039): one canonical +91XXXXXXXXXX ↔ at most one party; partial unique index uq_parties_number WHERE number IS NOT NULL (race-safe authority) + trigger semantic error (23505 / PARTY_PHONE_ALREADY_IN_USE); NULL repeatable; canonicalization strict for parties, soft for store.
8. message_jobs idempotency: 8 partial uniques — ONE active (pending/processing/awaiting_delivery) intent per business object per job_type; terminal outcome frees the slot for a fresh intentional resend; payment_details jobs intentionally NOT unique (24h dedupe in app logic under advisory lock); ref-shape CHECK enforces exactly one typed reference per job_type; retries bounded by max_attempts (claim filter + complete-time terminal transition + recovery labeling; owner retry is the only budget reset).
9. job_type/FK shape rules: invoice_send (sale XOR purchase XOR proforma XOR payment), reminder (sale only), receipt (payment_in XOR payment_out), statement (sale XOR purchase), payment_details (recipient_wa_id only). All business refs CASCADE.
10. Closing snapshot semantics: one closing per FY (UNIQUE); receivables/payables frozen at close-time due (amount > 0); whole-stock inventory snapshot with per-device acquisition-FY provenance; closing records immutable once the year is closed; synthesized records explicitly marked.
11. Payment/FY attribution (0023): every payment (and its ledger row) belongs to the FY of the payment date; bills keep their own FY permanently; bill paid/due stays live across years (the only permitted write to closed-year bills); payment date ≥ bill date and ≤ business date; creation RPCs reject out-of-FY dates; cancel/recovery dates CLAMP into the sale's FY (GREATEST(start, LEAST(business_date, end))).
12. Ledger integrity: every payment backed by exactly one ledger effect (its own payment-typed row, or the bill's creation row for the single creation payment); transfers = paired debit/credit sharing a transfer_group_id; fund entries/transfers amount > 0; transfers between distinct accounts only.
13. Sold-device identity freeze + strict IMEI/RAM-ROM validation at the single write boundary; nothing grandfathered.
14. Auth integration: public.users mirrors auth.users via CASCADE; provisioning trigger creates NULL-role rows; email verification read live; amr password-context boundary in the helpers.

## 7. Indexes (notable)

- pg_trgm (0012): GIN gin_trgm_ops on inventory_items(brand_n), (model_n), (search_n); parties(name_n), (search_n).
- Generated normalized columns (STORED, 0012): inventory brand_n/model_n/tokens_n/search_n; parties name_n/tokens_n/search_n.
- idx_inventory_fy_status (financial_year_id, status); idx_inventory_status; idx_inventory_fy.
- Hot-path (0002): FK + list-filter indexes on sales/purchases (party, date, status, FY), payments_in(sale), payments_out(purchase), account_transactions (date; (reference_type, reference_id); (bank_account_id, financial_year_id)), proforma (status/date/FY), trade_ins(sale), purchase_items/sale_items(inventory_item_id).
- message_jobs: idx_message_jobs_due (run_at) WHERE status='pending'; idx_message_jobs_claim_expiry WHERE status='processing'; status; created_at DESC; per-ref partial indexes (0035); idx_message_jobs_awaiting_since (submitted_at) WHERE status='awaiting_delivery'; idx_message_jobs_payment_details_recipient (recipient_wa_id, created_at DESC) WHERE job_type='payment_details'.
- message_deliveries: job_id, wamid (partial UNIQUE), status, created_at DESC, UNIQUE(job_id, attempt_number).
- message_webhook_events: status, wamid (partial), received_at DESC, claim_expiry partial WHERE processing, processed/failed retention partials.
- Closing tables: closing_id FK indexes + party indexes + idx_fy_closings_fy.
- Party documents: party_id. Trade-ins: sale_id, inventory_item_id. Proforma items: inventory_item_id.

## 8. schema_migrations + Roles

apply.ts: reads FUSIONONE_DB_URL (or TEST_SUPABASE_DB_URL from tools/.env); --fresh drops public CASCADE + private + the auth trigger + the storage policies it created; creates public.schema_migrations (version TEXT PRIMARY KEY, applied_at) if absent; applies migrations/*.sql in filename order (each file = one batch), records the filename on success, exits non-zero on failure. schema_migrations revoked from anon/authenticated/service_role.

Roles: postgres (migration executor/owner); anon (deny-all); authenticated (browser JWT role; the RLS + EXECUTE boundary); service_role (trusted backend, RLS-bypass; sole executor of messaging runtime RPCs); supabase_auth_admin (DELETE on public.users + cascade policy 0027); fusion_executor (0035) — restricted messaging-runtime role: LOGIN BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT; RW on the 10 messaging tables; SELECT-only on 15 business tables; EXECUTE on the 12 messaging RPCs. THE MODEL for a least-privileged Go runtime role.

What a least-privileged Go runtime role needs: essentially the fusion_executor pattern generalized — one app role with DML on the business tables its services own, SELECT on reference tables, EXECUTE on the SKIP LOCKED claim/recover primitives, and no DDL.

## 9. Tools-Verified Behaviors (behavioral contracts, with the pinning tool)

**tradein-proforma-tests.ts**: baseline FY ladder (one OPEN 2026-04-01, one CLOSED 2025-26, one UPCOMING 2027-28; deterministic manifest 9 sales / 8 purchases / 12 payments_in / 5 payments_out / 24 ledger / 12 devices / 2 proformas / 1 closing — reproduced after teardown). create_sale: server-computed totals; SAL-2026-27-NNNN; one trade_ins row referencing inventory; hidden PUR-TRD-2026-27-NNNN acquisition (total=paid=credit, due 0) dated the sale date; counters advance exactly once; sold device + exactly one payments_in + one sale ledger row. Identity freeze: sold-device identity changes rejected; prices editable. Cancel: in-stock trade-in → empty resold[], trade_in + device + hidden purchase fully deleted, devices restocked, sale cancelled, one sale_cancelled debit per payment; resold case → resold[] entry with identity via inventory, hidden purchase cancelled; recovery bill PUR-2026-27-NNNN settles at credit (paid=total, due=0), active. Delete guards: paid>0 / payments exist / resold trade-in rejected. update_sale: recompute + new date persisted. Proforma: PI numbering; server totals with GREATEST clamp; quoted-price snapshot survives inventory price changes; item stays in stock; edit replaces lines wholesale, keeps bill number; void works; legacy free-text line preserved. Conversion: preserves party + quoted discount; sold at QUOTED values; device substitution rejected; qty≠1 rejected; conversion marks converted; counters advance; idx_sales_proforma_unique physically blocks a second sale for the same proforma; conversion failure leaves the proforma ACTIVE, zero partial state, zero counters consumed; two racing conversions → exactly one succeeds. Closed-year rules: close of a not-yet-ended year rejected; direct UPDATE of a closed-year bill rejected; line-item delete of a closed sale rejected; paid/due-only UPDATE the sole permitted write; closed-year trade-in history survives; cross-year collections exist. Execution posture: anon denied all money/lifecycle RPCs. Referential-integrity sweep: zero dangling references.

**validation-search-tests.ts**: party phone canonicalization 9876543210 → +919876543210; multiple input forms; blank → NULL; UPDATE canonicalizes. IMEI: valid 15-digit accepted, trimmed before validation/storage; RAM/ROM forms accepted, trimmed to canonical 8/128, NULL allowed. create_purchase: total SERVER-recomputed (3000, not client 9999), due derived, one payment + one ledger row when paid > 0, counter +1. search_inventory: "onep" returns only OnePlus at prefix tier ≥ 800 (never fuzzy); space-insensitivity ("one plus 12r"); multi-token "15 pro max" ranks iPhone 15 Pro Max first; token-prefix "galaxy s24"; exact IMEI rank 1000; IMEI prefix rank 950; "256" → only /256 devices; in_stock default scope excludes sold; sold scope; 'all' scope; exclude_ids; stable non-overlapping pagination; deterministic ranking. search_parties: exact phone rank 1000, partial phone substring, name token-prefix, address search, browse mode, total_count beyond page. Zero-product sale rejections leave ZERO partial state and consume NO counters; ₹0 final total ACCEPTED (100% discount or full trade-in credit); trade-in device enters inventory in_stock/source trade_in and does NOT masquerade as a sale item; conversion with products accepted at quoted values. Posture: anon cannot execute search RPCs or create_purchase.

**inventory-purchase-linkage-tests.ts**: eligibility (manual in-stock AND sold devices eligible; bill-backed and trade-in devices NOT eligible; baseline documented devices excluded). Mixed Type A/B bill: canonical PUR number; NO duplicate inventory rows for linked devices; exactly 3 purchase_items with correct item_cost; linked device purchase_price updated to confirmed bill cost (10000→9250, 11000→10500); statuses preserved; sold device's sale untouched; total = Σ line costs; payment + ledger rows correct; counter +1; linked devices disappear from the eligible list. Rejections leave NOTHING behind. Concurrency: one eligible device, two competing bills → exactly one succeeds, one linkage, one bill number. Buyback: sold IMEI permitted as a NEW in-stock row; buyback keeps its own linkage; the original row's acquisition can be documented separately later. Canonical cross-year model: closed-year devices sell in the open year (acquisition_fy ≠ sale_fy); device insert into closed year rejected; acquisition-year rewrite rejected; global vs scoped search/browse honored. item_cost snapshot: survives device price edits; bill header total unchanged; trade-in PUR-TRD line snapshots the credit value; every non-TRD bill satisfies total = Σ item_cost; zero NULL item_costs; no duplicate in-stock IMEI database-wide.

**fy-refactor-tests.ts**: lifecycle ladder; create_financial_year produces strictly UPCOMING (owner session). Cross-year payments: FY2025-26 unpaid invoice partially collected 2026-06-15 → payment row carries the OPEN year's FY; the closed year's receivable snapshot NOT rewritten; live outstanding updated; refused payments leave zero side effects; every payment carries the FY of its own date. Closing records: closed-year readiness serves the persisted record (synthesized=false, findings present); open-year readiness reports can_close=false with reasons; direct UPDATE/DELETE of finalized closing data rejected; the fusionone.maintenance escape works. Inventory: global in-stock IMEI uniqueness; cross-year device sale; closed-year INSERT/DELETE rejected while current-state UPDATE allowed. Future transition (business_date GUC = 2027-04-15): close of FY2026-27 succeeds (warnings only — open proforma); receivable frozen at due; FY2027-28 opens via the transition; opening balances derived from the closing record; the old invoice is then collected IN FY2027-28 (payment FY = 2027-28); snapshot still frozen.

**recovery-date-invariant-tests.ts**: hidden PUR-TRD bill dated the SALE date (inside FY); cancel reversal dated FY_END when the clock is past the year, FY_START when before it (clamp both directions, amount/type correct); recovery bill canonical PUR-2026-27-NNNN, clamped date, settles at credit value, references the trade-in device, item_cost = credit; zero rows dated outside their FY across all open-year tables; authoritative creation RPCs reject out-of-year dates; no FY transitions and no message_jobs created as side effects.

**party-documents-tests.ts**: party_documents fully functional (metadata, envelope-encryption columns, storage key party-documents/<party>/<doc>, unique storage key, archive lifecycle); trade_ins has NO document column of any kind; direct insert with a document column rejected; create_sale ignores/strips document data; cancel_sale resold[] carries no document data; cancellation never deletes or archives a party document; message_jobs untouched (0).

**message-tests.ts** (0006/0007/0009-era durable-message contract): receipt job claim (SKIP LOCKED) + completion; reminder config lifecycle: enable creates first job at +frequency; update while pending does NOT duplicate; disable cancels pending; re-enable resumes; concurrent claims never duplicate one job; abandoned processing job recovered to pending with backed-off run_at; reminder jobs carry business-object references ONLY (no frozen balance); partial payment continues the chain; full payment stops it; cancelled invoice stops/cannot start it; manual reminder on a fully-paid invoice rejected. Security: message RPCs service_role ONLY; message_jobs/reminder_settings SELECT-only for authenticated. Auto receipts: OFF by default; ON → exactly ONE pending due-now job per subsequent payment (initial payment NEVER triggers); unique index blocks a second pending receipt for the same payment; statement job inserts cleanly; duplicate PENDING statement blocked (double-click guard); new statement allowed after terminal outcome; ref-shape CHECK rejects a statement with both sale+purchase refs and with a payment ref.

**audit-payment-boundary.ts** — NULL/zero/negative/overpayment rejected with ZERO side effects; valid amount produces exactly one payment row + one ledger row + the paid/due mutation.

**seed-test-baseline.ts + reset-test.ts** — the deterministic baseline contract: reset wipes data (TRUNCATE business tables incl. closing records + party_documents; auth users via Admin API) while preserving schema/policies/buckets/migration history (ordering: business data before auth users, because closed_by ON DELETE SET NULL needs privileges); reseed exercises the REAL RPCs end-to-end (store setup → FY2025-26 history incl. resold trade-in + cancelled-with-recovery + open proforma → real close → real open with derived opening balances → FY2026-27 cross-year fixtures → FY2027-28 strictly upcoming).

**Reports/analytics reconciliation tools** (verify-reports-reconciliation.ts, verify-purchase-exports.ts, verify-analytics-reconciliation.ts, seed-reports-fixtures.ts, audit-analytics-baseline.ts) — pin the chain SQL truth == report dataset truth == Excel workbook truth for Business Summary, Sales Register, Money Register, Inventory Snapshot, Inventory Acquisitions, Purchase Register (incl. virtual-acquisition semantics and FY boundary windows), read-only against TEST.

## Next Actions Suggested

1. Model the Go schema on the final-state inventory in §1 (34 business tables; skip dropped intermediates).
2. Port §6's invariants as DB constraints/indexes first (they are the KEEP set), then implement the MOVE-TO-GO workflows as transactional Go services mirroring the verified contracts in §9 (the test tools double as acceptance-test specifications).
3. Decide early: (a) Supabase Auth retention timing (mandate: replaced by Go auth), (b) LISTEN/NOTIFY + SKIP LOCKED job claiming (KEEP primitives).
4. Adopt the fusion_executor pattern (0035) as the template for the Go runtime's DB role.
