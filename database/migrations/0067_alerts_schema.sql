-- ─────────────────────────────────────────────────────────────────────────────
-- 0067 — The Alerts architecture: canonical persistence (A1).
--
-- Alerts are the persisted, transactionally-maintained operational
-- attention system. A business domain OWNS its alert eligibility and
-- maintains alert rows inside its own authoritative operations (same
-- transaction); the shared infrastructure below owns persistence,
-- lifecycle mechanics, grouping inputs, user state and durable
-- administrator email delivery.
--
-- Design contract (the mandate):
--   * One OPEN occurrence per condition (partial unique index) — an
--     existing open condition is UPDATED in place; a resolved condition
--     reopens as a NEW occurrence row (new id ⇒ no inherited user
--     acknowledgment, no inherited email suppression).
--   * Time-based conditions register FUTURE visibility (visible_at) and
--     escalation (escalate_at + escalated_severity) at the natural source
--     operation. Reads include rows when their date arrives — no
--     midnight writer, no periodic business-data scan.
--   * Effective severity is computed at read time (escalation is a
--     threshold crossing, not a write).
--   * Money is NUMERIC(12,2) exactly like the business tables.
--   * IST discipline: every calendar threshold is anchored at IST
--     midnight via explicit `AT TIME ZONE 'Asia/Kolkata'` — never the
--     session timezone.
--   * Display content is STRUCTURED (context JSONB); the read layer
--     composes human titles/messages from context so they never go
--     stale. Emails compose at enqueue time (point-in-time truth).
--   * Maintenance runs through SECURITY DEFINER helpers (private
--     schema) so it works inside business transactions, the messaging
--     runtime (no user context) and the DB trigger alike; READS are
--     RLS-gated (sensitive domains owner-only) and need app.user_id.
--
-- Permissions: alerts.read (owner+user, mirroring/migrating every
-- role that carried notices.read) and alerts.security.read (owner
-- only — the Users/Security + System/Integrations domains).
-- notices.read itself is retired later, by the notices-removal
-- migration, after the Go runtime stops referencing it.
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. Permission catalog ═══════════════════════════════════════════════════

INSERT INTO public.permissions (key, description) VALUES
  ('alerts.read',          'Read the operational alert feed and manage personal alert state'),
  ('alerts.security.read', 'Read security and integration alert incidents');

-- Migrate every role association that notices.read had (including any
-- custom role), then guarantee the canonical owner/user grants.
INSERT INTO public.role_permissions (role_key, permission_key)
SELECT rp.role_key, 'alerts.read'
  FROM public.role_permissions rp
 WHERE rp.permission_key = 'notices.read'
ON CONFLICT DO NOTHING;

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'owner', key FROM public.permissions
 WHERE key IN ('alerts.read', 'alerts.security.read')
ON CONFLICT DO NOTHING;

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'user', key FROM public.permissions
 WHERE key = 'alerts.read'
ON CONFLICT DO NOTHING;

-- ═══ 2. Tables ═══════════════════════════════════════════════════════════════

-- alerts — one row per OCCURRENCE of an attention-worthy condition.
CREATE TABLE public.alerts (
  id                 uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Deterministic condition identity, e.g. 'overdue_receivable:<sale-id>'.
  condition_key      text         NOT NULL,
  -- Which opening of the condition this row is (1 = first).
  occurrence         integer      NOT NULL CHECK (occurrence >= 1),
  domain             text         NOT NULL CHECK (domain IN
                         ('sales','purchases','inventory','financial_year',
                          'messaging','users','integrations')),
  alert_type         text         NOT NULL,
  group_key          text         NOT NULL,
  -- Polymorphic source reference (typed; no FK — enforced by domain ops).
  source_type        text         NOT NULL,
  source_id          text,
  financial_year_id  uuid,
  -- Base severity + optional time-based escalation (computed at read).
  severity           text         NOT NULL CHECK (severity IN ('critical','warning','info')),
  escalate_at        timestamptz,
  escalated_severity text         CHECK (escalated_severity IN ('critical','warning','info')),
  -- Money at stake (exact business semantics).
  amount             numeric(12,2),
  currency           text         NOT NULL DEFAULT 'INR',
  -- Structured display/aggregation context (bill_number, party_name,
  -- anchor dates, imei, job facts…). The read layer composes text from it.
  context            jsonb        NOT NULL DEFAULT '{}'::jsonb,
  -- Safe, typed source action (frontend maps action_type+action_id → route).
  action_type        text,
  action_id          text,
  -- Future visibility: the row exists before it is readable.
  visible_at         timestamptz  NOT NULL,
  status             text         NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  first_opened_at    timestamptz  NOT NULL DEFAULT now(),
  opened_at          timestamptz  NOT NULL DEFAULT now(),
  updated_at         timestamptz  NOT NULL DEFAULT now(),
  resolved_at        timestamptz,
  resolved_reason    text,
  rule_version       integer      NOT NULL DEFAULT 1,
  -- Lifecycle consistency: resolved rows carry a timestamp + reason;
  -- escalation fields are present or absent together.
  CONSTRAINT alerts_resolved_shape CHECK (
    (status = 'resolved' AND resolved_at IS NOT NULL)
    OR (status = 'open' AND resolved_at IS NULL)
  ),
  CONSTRAINT alerts_escalation_shape CHECK (
    (escalate_at IS NULL) = (escalated_severity IS NULL)
  )
);

-- One OPEN occurrence per condition — THE lifecycle invariant.
CREATE UNIQUE INDEX uq_alerts_open_condition
  ON public.alerts (condition_key) WHERE status = 'open';
-- One row per (condition, occurrence) — forever.
CREATE UNIQUE INDEX uq_alerts_condition_occurrence
  ON public.alerts (condition_key, occurrence);
-- Group aggregation + visibility (the dropdown/badge read path).
CREATE INDEX idx_alerts_group_open
  ON public.alerts (group_key, opened_at DESC) WHERE status = 'open';
-- Source maintenance lookups (maintain_* by source id).
CREATE INDEX idx_alerts_source
  ON public.alerts (source_type, source_id);
-- Due-work scan for delayed user-setup emails (worker's own state).
CREATE INDEX idx_alerts_type_visible
  ON public.alerts (alert_type, visible_at) WHERE status = 'open';

-- alert_user_states — per-user read/acknowledge/dismiss (never business
-- resolution; business resolution is global on the alert row itself).
CREATE TABLE public.alert_user_states (
  alert_id         uuid        NOT NULL REFERENCES public.alerts (id) ON DELETE CASCADE,
  user_id          uuid        NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  read_at          timestamptz,
  acknowledged_at  timestamptz,
  dismissed_at     timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (alert_id, user_id)
);

CREATE INDEX idx_alert_user_states_user
  ON public.alert_user_states (user_id);

-- alert_email_deliveries — the durable administrator-email outbox (one
-- row per deduplicated delivery; claimed with lease like message_jobs).
CREATE TABLE public.alert_email_deliveries (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The alert occurrence this delivery correlates to (NULL for
  -- consolidated multi-alert incident emails).
  alert_id            uuid        REFERENCES public.alerts (id) ON DELETE SET NULL,
  -- Stable idempotency key: per-occurrence ('alert:<id>'), consolidated
  -- windows ('msgfail:<category>:<bucket>') or recoveries
  -- ('recovery:<condition_key>:<occurrence>').
  dedupe_key          text        NOT NULL UNIQUE,
  recipient           text        NOT NULL,
  subject             text        NOT NULL,
  body                text        NOT NULL,
  status              text        NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending','delivering','delivered','failed')),
  attempts            integer     NOT NULL DEFAULT 0,
  max_attempts        integer     NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  run_at              timestamptz NOT NULL DEFAULT now(),
  claimed_by          text,
  claimed_at          timestamptz,
  claim_expires_at    timestamptz,
  provider_message_id text,
  last_error          text,
  delivered_at        timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT alert_email_claim_shape CHECK (
    (status = 'delivering' AND claimed_by IS NOT NULL AND claim_expires_at IS NOT NULL)
    OR (status <> 'delivering')
  )
);

CREATE INDEX idx_alert_email_due
  ON public.alert_email_deliveries (run_at) WHERE status = 'pending';
CREATE INDEX idx_alert_email_claim_expiry
  ON public.alert_email_deliveries (claim_expires_at) WHERE status = 'delivering';

-- ═══ 3. Private helpers — severity + visibility + recipient ═════════════════

-- Severity rank for ordering (critical first, like the legacy canon).
CREATE FUNCTION private.alert_severity_rank(p_severity text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE p_severity
           WHEN 'critical' THEN 0
           WHEN 'warning'  THEN 1
           WHEN 'info'     THEN 2
           ELSE 3
         END;
$$;

REVOKE EXECUTE ON FUNCTION private.alert_severity_rank(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.alert_severity_rank(text) TO fusion_app;

-- The effective severity of an alert at read time (escalation crossing).
CREATE FUNCTION private.effective_alert_severity(
  p_severity text, p_escalate_at timestamptz, p_escalated_severity text
)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE
           WHEN p_escalate_at IS NOT NULL
                AND p_escalated_severity IS NOT NULL
                AND now() >= p_escalate_at
                AND private.alert_severity_rank(p_escalated_severity)
                    < private.alert_severity_rank(p_severity)
             THEN p_escalated_severity
           ELSE p_severity
         END;
$$;

REVOKE EXECUTE ON FUNCTION private.effective_alert_severity(text, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.effective_alert_severity(text, timestamptz, text) TO fusion_app;

-- Whether the calling app user may see this alert domain (sensitive
-- domains are owner-gated through alerts.security.read).
CREATE FUNCTION private.alerts_domain_visible(p_domain text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_domain NOT IN ('users','integrations')
      OR private.has_app_permission('alerts.security.read');
$$;

REVOKE EXECUTE ON FUNCTION private.alerts_domain_visible(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.alerts_domain_visible(text) TO fusion_app;

-- The administrator alert recipient (deterministic policy): the first
-- active owner with a verified email, else the store email, else NULL
-- (no email is possible — callers skip enqueueing).
CREATE FUNCTION private.alert_recipient_email()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (
    SELECT u.email
      FROM public.users u
     WHERE u.user_type = 'owner'
       AND u.status = 'active'
       AND u.email_verified_at IS NOT NULL
     ORDER BY u.created_at ASC
     LIMIT 1
  )
  UNION ALL
  SELECT (
    SELECT s.email FROM public.store s WHERE s.email IS NOT NULL LIMIT 1
  )
  LIMIT 1;
$$;

REVOKE EXECUTE ON FUNCTION private.alert_recipient_email() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.alert_recipient_email() TO fusion_app;

-- ═══ 4. The lifecycle primitives (open-or-update / resolve) ═════════════════

-- upsert_open_alert — opens a condition occurrence or UPDATES the open
-- one in place (identity, context, amounts, thresholds). A resolved
-- condition reopens as a NEW occurrence (occurrence = max + 1, carrying
-- first_opened_at forward; new id ⇒ no inherited user state/emails).
-- SECURITY DEFINER: maintenance must work inside business transactions
-- and from the runtime/trigger paths without app.user_id.
CREATE FUNCTION private.upsert_open_alert(
  p_condition_key      text,
  p_domain             text,
  p_alert_type         text,
  p_group_key          text,
  p_source_type        text,
  p_source_id          text,
  p_financial_year_id  uuid,
  p_severity           text,
  p_escalate_at        timestamptz,
  p_escalated_severity text,
  p_visible_at         timestamptz,
  p_amount             numeric,
  p_context            jsonb,
  p_action_type        text,
  p_action_id          text,
  p_rule_version       integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id        uuid;
  v_first     timestamptz;
  v_occ       integer;
BEGIN
  -- Update the open occurrence in place.
  UPDATE public.alerts
     SET domain             = p_domain,
         alert_type         = p_alert_type,
         group_key          = p_group_key,
         source_type        = p_source_type,
         source_id          = p_source_id,
         financial_year_id  = p_financial_year_id,
         severity           = p_severity,
         escalate_at        = p_escalate_at,
         escalated_severity = p_escalated_severity,
         visible_at         = p_visible_at,
         amount             = p_amount,
         context            = p_context,
         action_type        = p_action_type,
         action_id          = p_action_id,
         rule_version       = p_rule_version,
         updated_at         = now()
   WHERE condition_key = p_condition_key
     AND status = 'open'
  RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  -- No open occurrence: open a new one (occurrence 1, or a reopen).
  SELECT COALESCE(MAX(occurrence), 0) + 1,
         COALESCE(MIN(first_opened_at), now())
    INTO v_occ, v_first
    FROM public.alerts
   WHERE condition_key = p_condition_key;

  BEGIN
    INSERT INTO public.alerts (
      condition_key, occurrence, domain, alert_type, group_key,
      source_type, source_id, financial_year_id,
      severity, escalate_at, escalated_severity,
      amount, context, action_type, action_id,
      visible_at, status, first_opened_at, rule_version
    ) VALUES (
      p_condition_key, v_occ, p_domain, p_alert_type, p_group_key,
      p_source_type, p_source_id, p_financial_year_id,
      p_severity, p_escalate_at, p_escalated_severity,
      p_amount, p_context, p_action_type, p_action_id,
      p_visible_at, 'open', v_first, p_rule_version
    )
    RETURNING id INTO v_id;
    RETURN v_id;
  EXCEPTION WHEN unique_violation THEN
    -- A concurrent transaction opened the same condition: fall back to
    -- the in-place update (one open occurrence is the invariant).
    UPDATE public.alerts
       SET domain             = p_domain,
           alert_type         = p_alert_type,
           group_key          = p_group_key,
           source_type        = p_source_type,
           source_id          = p_source_id,
           financial_year_id  = p_financial_year_id,
           severity           = p_severity,
           escalate_at        = p_escalate_at,
           escalated_severity = p_escalated_severity,
           visible_at         = p_visible_at,
           amount             = p_amount,
           context            = p_context,
           action_type        = p_action_type,
           action_id          = p_action_id,
           rule_version       = p_rule_version,
           updated_at         = now()
     WHERE condition_key = p_condition_key
       AND status = 'open'
    RETURNING id INTO v_id;
    RETURN v_id;
  END;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.upsert_open_alert(text, text, text, text, text, text, uuid, text, timestamptz, text, timestamptz, numeric, jsonb, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.upsert_open_alert(text, text, text, text, text, text, uuid, text, timestamptz, text, timestamptz, numeric, jsonb, text, text, integer) TO fusion_app;

-- resolve_alert — ends the OPEN occurrence of a condition (a no-op when
-- none is open). Resolution is global (business truth), reason recorded.
CREATE FUNCTION private.resolve_alert(
  p_condition_key text,
  p_reason        text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.alerts
     SET status = 'resolved',
         resolved_at = now(),
         resolved_reason = p_reason,
         updated_at = now()
   WHERE condition_key = p_condition_key
     AND status = 'open';
END;
$$;

REVOKE EXECUTE ON FUNCTION private.resolve_alert(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.resolve_alert(text, text) TO fusion_app;

-- ═══ 5. Domain-owned maintenance helpers (state-derived conditions) ═════════
-- Each reads the CURRENT authoritative row (inside the caller's
-- transaction — committed or in-flight state) and opens/updates/resolves
-- the matching alert. IST date anchors are explicit.

-- Sales: overdue receivable (30 days → warning, 90 days → critical).
CREATE FUNCTION private.maintain_sale_alert(p_sale_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status text;
  v_due    numeric(12,2);
  v_date   date;
  v_bill   text;
  v_fy     uuid;
  v_party  text;
BEGIN
  SELECT s.status, s.due, s.date, s.bill_number, s.financial_year_id, p.name
    INTO v_status, v_due, v_date, v_bill, v_fy, v_party
    FROM public.sales s
    LEFT JOIN public.parties p ON p.id = s.party_id
   WHERE s.id = p_sale_id;

  IF NOT FOUND THEN
    PERFORM private.resolve_alert('overdue_receivable:' || p_sale_id, 'source_deleted');
    RETURN;
  END IF;

  IF v_status = 'active' AND v_due > 0 THEN
    PERFORM private.upsert_open_alert(
      'overdue_receivable:' || p_sale_id,
      'sales', 'overdue_receivable', 'overdue-receivables',
      'sale', p_sale_id::text, v_fy,
      'warning',
      (v_date + 90)::timestamp AT TIME ZONE 'Asia/Kolkata', 'critical',
      (v_date + 30)::timestamp AT TIME ZONE 'Asia/Kolkata',
      v_due,
      jsonb_build_object(
        'bill_number', v_bill,
        'party_name',  v_party,
        'anchor_date', to_char(v_date, 'YYYY-MM-DD'),
        'overdue_days', 30,
        'critical_days', 90
      ),
      'sale', p_sale_id::text,
      1
    );
  ELSE
    PERFORM private.resolve_alert(
      'overdue_receivable:' || p_sale_id,
      CASE WHEN v_status <> 'active' THEN 'document_' || v_status ELSE 'settled' END
    );
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.maintain_sale_alert(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.maintain_sale_alert(uuid) TO fusion_app;

-- Purchases: overdue payable (30 days → warning, 90 days → critical).
-- Virtual PUR-TRD / recovery bills always carry due = 0, so the due > 0
-- rule excludes them by itself.
CREATE FUNCTION private.maintain_purchase_alert(p_purchase_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status text;
  v_due    numeric(12,2);
  v_date   date;
  v_bill   text;
  v_fy     uuid;
  v_party  text;
BEGIN
  SELECT pu.status, pu.due, pu.date, pu.bill_number, pu.financial_year_id, p.name
    INTO v_status, v_due, v_date, v_bill, v_fy, v_party
    FROM public.purchases pu
    LEFT JOIN public.parties p ON p.id = pu.party_id
   WHERE pu.id = p_purchase_id;

  IF NOT FOUND THEN
    PERFORM private.resolve_alert('overdue_payable:' || p_purchase_id, 'source_deleted');
    RETURN;
  END IF;

  IF v_status = 'active' AND v_due > 0 THEN
    PERFORM private.upsert_open_alert(
      'overdue_payable:' || p_purchase_id,
      'purchases', 'overdue_payable', 'overdue-payables',
      'purchase', p_purchase_id::text, v_fy,
      'warning',
      (v_date + 90)::timestamp AT TIME ZONE 'Asia/Kolkata', 'critical',
      (v_date + 30)::timestamp AT TIME ZONE 'Asia/Kolkata',
      v_due,
      jsonb_build_object(
        'bill_number', v_bill,
        'party_name',  v_party,
        'anchor_date', to_char(v_date, 'YYYY-MM-DD'),
        'overdue_days', 30,
        'critical_days', 90
      ),
      'purchase', p_purchase_id::text,
      1
    );
  ELSE
    PERFORM private.resolve_alert(
      'overdue_payable:' || p_purchase_id,
      CASE WHEN v_status <> 'active' THEN 'document_' || v_status ELSE 'settled' END
    );
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.maintain_purchase_alert(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.maintain_purchase_alert(uuid) TO fusion_app;

-- Proformas: old unconverted quotation (30 days → warning).
CREATE FUNCTION private.maintain_proforma_alert(p_proforma_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status text;
  v_date   date;
  v_bill   text;
  v_fy     uuid;
  v_party  text;
  v_total  numeric(12,2);
BEGIN
  SELECT pf.status, pf.date, pf.bill_number, pf.financial_year_id, p.name, pf.final_total
    INTO v_status, v_date, v_bill, v_fy, v_party, v_total
    FROM public.proforma_invoices pf
    LEFT JOIN public.parties p ON p.id = pf.party_id
   WHERE pf.id = p_proforma_id;

  IF NOT FOUND THEN
    PERFORM private.resolve_alert('old_proforma:' || p_proforma_id, 'source_deleted');
    RETURN;
  END IF;

  IF v_status = 'active' THEN
    PERFORM private.upsert_open_alert(
      'old_proforma:' || p_proforma_id,
      'sales', 'old_proforma', 'old-proformas',
      'proforma', p_proforma_id::text, v_fy,
      'warning',
      NULL, NULL,
      (v_date + 30)::timestamp AT TIME ZONE 'Asia/Kolkata',
      v_total,
      jsonb_build_object(
        'bill_number', v_bill,
        'party_name',  v_party,
        'anchor_date', to_char(v_date, 'YYYY-MM-DD'),
        'old_days', 30
      ),
      'proforma', p_proforma_id::text,
      1
    );
  ELSE
    PERFORM private.resolve_alert('old_proforma:' || p_proforma_id, 'proforma_' || v_status);
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.maintain_proforma_alert(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.maintain_proforma_alert(uuid) TO fusion_app;

-- Inventory: purchased aging (90 days) + trade-in aging (60 days), by
-- the IST calendar date of acquisition (created_at).
CREATE FUNCTION private.maintain_inventory_alerts(p_item_ids uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT i.id, i.status, i.source, i.created_at, i.brand, i.model, i.imei,
           i.purchase_price, i.financial_year_id
      FROM public.inventory_items i
     WHERE i.id = ANY(p_item_ids)
  LOOP
    IF r.status = 'in_stock' AND r.source = 'purchase' THEN
      PERFORM private.upsert_open_alert(
        'old_inventory:' || r.id,
        'inventory', 'old_inventory', 'old-inventory',
        'inventory_item', r.id::text, r.financial_year_id,
        'warning', NULL, NULL,
        (((r.created_at AT TIME ZONE 'Asia/Kolkata')::date + 90)::timestamp
           AT TIME ZONE 'Asia/Kolkata'),
        r.purchase_price,
        jsonb_build_object(
          'brand', r.brand, 'model', r.model, 'imei', r.imei,
          'anchor_date', to_char((r.created_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD'),
          'aging_days', 90
        ),
        'inventory', NULL,
        1
      );
    ELSE
      PERFORM private.resolve_alert('old_inventory:' || r.id, 'item_not_aging');
    END IF;

    IF r.status = 'in_stock' AND r.source = 'trade_in' THEN
      PERFORM private.upsert_open_alert(
        'aging_trade_in_stock:' || r.id,
        'inventory', 'aging_trade_in_stock', 'aging-trade-in-stock',
        'inventory_item', r.id::text, r.financial_year_id,
        'warning', NULL, NULL,
        (((r.created_at AT TIME ZONE 'Asia/Kolkata')::date + 60)::timestamp
           AT TIME ZONE 'Asia/Kolkata'),
        r.purchase_price,
        jsonb_build_object(
          'brand', r.brand, 'model', r.model, 'imei', r.imei,
          'anchor_date', to_char((r.created_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD'),
          'aging_days', 60
        ),
        'inventory', NULL,
        1
      );
    ELSE
      PERFORM private.resolve_alert('aging_trade_in_stock:' || r.id, 'item_not_aging');
    END IF;
  END LOOP;

  -- Items deleted entirely (trade-in graph teardown): resolve both.
  PERFORM private.resolve_alert('old_inventory:' || d.id::text, 'source_deleted')
    FROM (SELECT unnest(p_item_ids) AS id) d
   WHERE NOT EXISTS (SELECT 1 FROM public.inventory_items i WHERE i.id = d.id);
  PERFORM private.resolve_alert('aging_trade_in_stock:' || d.id::text, 'source_deleted')
    FROM (SELECT unnest(p_item_ids) AS id) d
   WHERE NOT EXISTS (SELECT 1 FROM public.inventory_items i WHERE i.id = d.id);
END;
$$;

REVOKE EXECUTE ON FUNCTION private.maintain_inventory_alerts(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.maintain_inventory_alerts(uuid[]) TO fusion_app;

-- Zero stock: actionable only when the shop HAS inventory history but
-- nothing sellable right now (a newly configured shop is not a stockout).
CREATE FUNCTION private.maintain_zero_stock_alert()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_in_stock integer;
  v_total    integer;
BEGIN
  SELECT count(*) FILTER (WHERE status = 'in_stock'),
         count(*)
    INTO v_in_stock, v_total
    FROM public.inventory_items;

  IF v_in_stock = 0 AND v_total > 0 THEN
    PERFORM private.upsert_open_alert(
      'zero_stock:all',
      'inventory', 'zero_stock', 'zero-stock',
      'store', NULL, NULL,
      'warning', NULL, NULL,
      now(),
      NULL,
      jsonb_build_object('total_items', v_total),
      'purchases_new', NULL,
      1
    );
  ELSE
    PERFORM private.resolve_alert('zero_stock:all', 'stock_available');
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.maintain_zero_stock_alert() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.maintain_zero_stock_alert() TO fusion_app;

-- Financial year ended but still open (visible from the day after end).
CREATE FUNCTION private.maintain_fy_ended_alert(p_fy_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status   text;
  v_start    date;
  v_end      date;
BEGIN
  SELECT status, start_date, end_date
    INTO v_status, v_start, v_end
    FROM public.financial_years
   WHERE id = p_fy_id;

  IF NOT FOUND THEN
    PERFORM private.resolve_alert('fy_ended:' || p_fy_id, 'source_deleted');
    RETURN;
  END IF;

  -- Only an OPEN year past its end date is the actionable condition
  -- (upcoming years have not started working life; closed is resolved).
  IF v_status = 'open' THEN
    PERFORM private.upsert_open_alert(
      'fy_ended:' || p_fy_id,
      'financial_year', 'fy_ended', 'fy-ended',
      'financial_year', p_fy_id::text, p_fy_id,
      'warning', NULL, NULL,
      (v_end + 1)::timestamp AT TIME ZONE 'Asia/Kolkata',
      NULL,
      jsonb_build_object(
        'start_date', to_char(v_start, 'YYYY-MM-DD'),
        'end_date',   to_char(v_end, 'YYYY-MM-DD')
      ),
      'financial_year', NULL,
      1
    );
  ELSE
    PERFORM private.resolve_alert('fy_ended:' || p_fy_id, 'fy_' || v_status);
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.maintain_fy_ended_alert(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.maintain_fy_ended_alert(uuid) TO fusion_app;

-- Users: setup-pending (provisioned, no password, past a meaningful
-- deadline — 7 days) + owner-role oversight. Also resolves cleanly when
-- the source user disappears.
CREATE FUNCTION private.maintain_user_alerts(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status  text;
  v_role    text;
  v_pw_set  boolean;
  v_created timestamptz;
  v_email   text;
  v_name    text;
BEGIN
  SELECT u.status, u.user_type, (u.password_hash IS NOT NULL),
         u.created_at, u.email, u.display_name
    INTO v_status, v_role, v_pw_set, v_created, v_email, v_name
    FROM public.users u
   WHERE u.id = p_user_id;

  IF NOT FOUND THEN
    PERFORM private.resolve_alert('user_setup_pending:' || p_user_id, 'source_deleted');
    PERFORM private.resolve_alert('owner_role_granted:' || p_user_id, 'source_deleted');
    RETURN;
  END IF;

  IF v_status = 'active' AND NOT v_pw_set THEN
    PERFORM private.upsert_open_alert(
      'user_setup_pending:' || p_user_id,
      'users', 'user_setup_pending', 'user-setup-pending',
      'user', p_user_id::text, NULL,
      'warning', NULL, NULL,
      (((v_created AT TIME ZONE 'Asia/Kolkata')::date + 7)::timestamp
         AT TIME ZONE 'Asia/Kolkata'),
      NULL,
      jsonb_build_object(
        'email', v_email,
        'display_name', v_name,
        'anchor_date', to_char((v_created AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD'),
        'deadline_days', 7
      ),
      'users_page', NULL,
      1
    );
  ELSE
    PERFORM private.resolve_alert(
      'user_setup_pending:' || p_user_id,
      CASE WHEN v_pw_set THEN 'setup_completed' ELSE 'user_' || v_status END
    );
  END IF;

  IF v_status = 'active' AND v_role = 'owner' THEN
    PERFORM private.upsert_open_alert(
      'owner_role_granted:' || p_user_id,
      'users', 'owner_role_granted', 'security-incidents',
      'user', p_user_id::text, NULL,
      'critical', NULL, NULL,
      now(),
      NULL,
      jsonb_build_object(
        'email', v_email,
        'display_name', v_name
      ),
      'users_page', NULL,
      1
    );
  ELSE
    PERFORM private.resolve_alert('owner_role_granted:' || p_user_id, 'owner_role_revoked');
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.maintain_user_alerts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.maintain_user_alerts(uuid) TO fusion_app;

-- ═══ 6. Messaging: per-job alert maintenance + consolidated emails ══════════
-- The message_jobs state machine lives in SQL RPCs (complete_message_job,
-- advance_message_delivery, retry_message_job, recover_expired…) driven
-- by the Go executor, webhook processor and recovery loop — a DB trigger
-- is the ONE integration point that covers every transition path in the
-- same transaction by construction.

CREATE FUNCTION private.maintain_message_job_alert_by_id(
  p_job_id       uuid,
  p_enqueue_mail boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_job     record;
  v_target  text;
  v_label   text;
  v_bucket  bigint;
  v_count   integer;
  v_samples text;
  v_dedupe  text;
  v_run_at  timestamptz;
BEGIN
  SELECT jm.* INTO v_job FROM public.message_jobs jm WHERE jm.id = p_job_id;
  IF NOT FOUND THEN
    PERFORM private.resolve_alert('message_job_failed:'    || p_job_id, 'source_deleted');
    PERFORM private.resolve_alert('message_job_ambiguous:' || p_job_id, 'source_deleted');
    RETURN;
  END IF;

  -- Display target: the first available bill number (sale/purchase/
  -- proforma directly, receipt jobs via their payment's document).
  SELECT COALESCE(
           (SELECT s.bill_number FROM public.sales s
             WHERE s.id = v_job.sale_id),
           (SELECT pu.bill_number FROM public.purchases pu
             WHERE pu.id = v_job.purchase_id),
           (SELECT pf.bill_number FROM public.proforma_invoices pf
             WHERE pf.id = v_job.proforma_id),
           (SELECT s.bill_number
              FROM public.payments_in pi
              JOIN public.sales s ON s.id = pi.sale_id
             WHERE pi.id = v_job.payment_in_id),
           (SELECT pu.bill_number
              FROM public.payments_out po
              JOIN public.purchases pu ON pu.id = po.purchase_id
             WHERE po.id = v_job.payment_out_id)
         )
    INTO v_target;

  v_label := CASE v_job.job_type
               WHEN 'invoice_send'    THEN 'Invoice'
               WHEN 'reminder'        THEN 'Payment Reminder'
               WHEN 'receipt'         THEN 'Payment Receipt'
               WHEN 'statement'       THEN 'Payment Statement'
               WHEN 'payment_details' THEN 'Payment details'
               ELSE 'Message'
             END;

  IF v_job.status = 'failed' THEN
    PERFORM private.upsert_open_alert(
      'message_job_failed:' || v_job.id,
      'messaging', 'message_job_failed', 'failed-message-jobs',
      'message_job', v_job.id::text, NULL,
      'warning', NULL, NULL,
      now(),
      NULL,
      jsonb_build_object(
        'job_type',   v_job.job_type,
        'label',      v_label,
        'target',     v_target,
        'category',   v_job.last_error_category,
        'error_code', v_job.last_error_code,
        'error',      left(coalesce(v_job.last_error_message, ''), 300),
        'run_at',     to_char(v_job.run_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'),
        'attempts',   v_job.attempts
      ),
      'messages_page', NULL,
      1
    );

    IF p_enqueue_mail THEN
      -- Consolidated incident email: one per (error category, 15-minute
      -- window), body refreshed as failures accumulate; the individual
      -- alerts stay individual.
      v_bucket := floor(extract(epoch FROM now()) / 900)::bigint;
      v_dedupe := 'msgfail:' || coalesce(v_job.last_error_category, 'unknown') || ':' || v_bucket;
      v_run_at := to_timestamp((v_bucket + 1) * 900) + interval '60 seconds';

      SELECT count(*),
             (SELECT string_agg(t.target, ', ')
                FROM (SELECT a.context->>'target' AS target
                        FROM public.alerts a
                       WHERE a.group_key = 'failed-message-jobs'
                         AND a.status = 'open'
                         AND a.opened_at >= to_timestamp(v_bucket * 900)
                       ORDER BY a.opened_at DESC
                       LIMIT 5) t)
        INTO v_count, v_samples
        FROM public.alerts a
       WHERE a.group_key = 'failed-message-jobs'
         AND a.status = 'open'
         AND a.opened_at >= to_timestamp(v_bucket * 900);

      PERFORM private.enqueue_alert_email(
        v_dedupe, NULL,
        'FUSION ONE alert: ' || v_count || ' customer message' ||
          CASE WHEN v_count = 1 THEN '' ELSE 's' END || ' failed delivery',
        v_count || ' customer message(s) failed WhatsApp delivery' ||
          CASE WHEN v_count = 1 THEN '' ELSE 's' END ||
          ' (category: ' || coalesce(v_job.last_error_category, 'unknown') || '). ' ||
          CASE WHEN v_samples IS NOT NULL AND v_samples <> ''
                 THEN 'Most recent: ' || v_samples || '. '
               ELSE '' END ||
          'Open FUSION ONE and go to Messages to review and retry.',
        v_run_at
      );
    END IF;

  ELSIF v_job.status = 'ambiguous' THEN
    PERFORM private.upsert_open_alert(
      'message_job_ambiguous:' || v_job.id,
      'messaging', 'message_job_ambiguous', 'ambiguous-message-jobs',
      'message_job', v_job.id::text, NULL,
      'warning', NULL, NULL,
      now(),
      NULL,
      jsonb_build_object(
        'job_type',   v_job.job_type,
        'label',      v_label,
        'target',     v_target,
        'category',   v_job.last_error_category,
        'error_code', v_job.last_error_code,
        'error',      left(coalesce(v_job.last_error_message, ''), 300),
        'run_at',     to_char(v_job.run_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')
      ),
      'messages_page', NULL,
      1
    );

    IF p_enqueue_mail THEN
      v_bucket := floor(extract(epoch FROM now()) / 900)::bigint;
      v_dedupe := 'msgambiguous:' || v_bucket;
      v_run_at := to_timestamp((v_bucket + 1) * 900) + interval '60 seconds';

      SELECT count(*),
             (SELECT string_agg(t.target, ', ')
                FROM (SELECT a.context->>'target' AS target
                        FROM public.alerts a
                       WHERE a.group_key = 'ambiguous-message-jobs'
                         AND a.status = 'open'
                         AND a.opened_at >= to_timestamp(v_bucket * 900)
                       ORDER BY a.opened_at DESC
                       LIMIT 5) t)
        INTO v_count, v_samples
        FROM public.alerts a
       WHERE a.group_key = 'ambiguous-message-jobs'
         AND a.status = 'open'
         AND a.opened_at >= to_timestamp(v_bucket * 900);

      PERFORM private.enqueue_alert_email(
        v_dedupe, NULL,
        'FUSION ONE alert: ' || v_count || ' message delivery outcome unclear',
        v_count || ' WhatsApp message delivery outcome is ambiguous' ||
          CASE WHEN v_count = 1 THEN '' ELSE 's' END ||
          ' (delivery unconfirmed — Meta accepted or timed out without proof). ' ||
          CASE WHEN v_samples IS NOT NULL AND v_samples <> ''
                 THEN 'Most recent: ' || v_samples || '. '
               ELSE '' END ||
          'Open FUSION ONE and go to Messages to verify before resending.',
        v_run_at
      );
    END IF;

  ELSE
    -- The job left the attention states: resolve whatever is open.
    PERFORM private.resolve_alert('message_job_failed:'    || v_job.id, 'job_left_failed');
    PERFORM private.resolve_alert('message_job_ambiguous:' || v_job.id, 'job_resolved');
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.maintain_message_job_alert_by_id(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.maintain_message_job_alert_by_id(uuid, boolean) TO fusion_app;

-- The trigger: fire on status transitions (and deletes) of message_jobs.
CREATE FUNCTION private.maintain_message_job_alerts()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM private.resolve_alert('message_job_failed:'    || OLD.id, 'source_deleted');
    PERFORM private.resolve_alert('message_job_ambiguous:' || OLD.id, 'source_deleted');
    RETURN NULL;
  END IF;

  -- Fast no-op: transitions that never touch the attention states.
  IF NEW.status NOT IN ('failed','ambiguous')
     AND (TG_OP = 'INSERT' OR OLD.status NOT IN ('failed','ambiguous')) THEN
    RETURN NULL;
  END IF;

  PERFORM private.maintain_message_job_alert_by_id(NEW.id, true);
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.maintain_message_job_alerts() FROM PUBLIC;

CREATE TRIGGER trg_alerts_message_jobs
AFTER INSERT OR UPDATE OF status OR DELETE ON public.message_jobs
FOR EACH ROW EXECUTE FUNCTION private.maintain_message_job_alerts();

-- ═══ 7. Durable email outbox primitives ═════════════════════════════════════

-- enqueue_alert_email — deduplicated outbox insert. The recipient is
-- resolved here (deterministic owner policy); NULL ⇒ email impossible,
-- skip. A pending row with the same dedupe key is refreshed (consolidated
-- bodies accumulate); delivered/delivering rows are never rewritten.
CREATE FUNCTION private.enqueue_alert_email(
  p_dedupe_key text,
  p_alert_id   uuid,
  p_subject    text,
  p_body       text,
  p_run_at     timestamptz DEFAULT now()
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_recipient text := private.alert_recipient_email();
BEGIN
  IF v_recipient IS NULL OR v_recipient = '' THEN
    RETURN; -- no administrator recipient resolvable — no email possible
  END IF;

  INSERT INTO public.alert_email_deliveries
    (alert_id, dedupe_key, recipient, subject, body, run_at)
  VALUES
    (p_alert_id, p_dedupe_key, v_recipient, p_subject, p_body,
     GREATEST(p_run_at, now()))
  ON CONFLICT (dedupe_key) DO UPDATE
     SET subject    = EXCLUDED.subject,
         body       = EXCLUDED.body,
         updated_at = now()
   WHERE public.alert_email_deliveries.status = 'pending';
END;
$$;

REVOKE EXECUTE ON FUNCTION private.enqueue_alert_email(text, uuid, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.enqueue_alert_email(text, uuid, text, text, timestamptz) TO fusion_app;

-- claim_due_alert_emails — the bounded SKIP LOCKED claim (the
-- message_jobs pattern): one worker owns a batch until the lease expires.
CREATE FUNCTION private.claim_due_alert_emails(
  p_worker        text,
  p_lease_seconds integer,
  p_batch         integer
)
RETURNS TABLE (id uuid, recipient text, subject text, body text, attempts integer, max_attempts integer)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH due AS (
    SELECT id
      FROM public.alert_email_deliveries
     WHERE status = 'pending'
       AND run_at <= now()
       AND attempts < max_attempts
     ORDER BY run_at
     LIMIT GREATEST(1, LEAST(p_batch, 25))
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.alert_email_deliveries d
     SET status = 'delivering',
         attempts = d.attempts + 1,
         claimed_by = p_worker,
         claimed_at = now(),
         claim_expires_at = now() + GREATEST(30, p_lease_seconds) * interval '1 second',
         updated_at = now()
    FROM due
   WHERE d.id = due.id
  RETURNING d.id, d.recipient, d.subject, d.body, d.attempts, d.max_attempts;
$$;

REVOKE EXECUTE ON FUNCTION private.claim_due_alert_emails(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.claim_due_alert_emails(text, integer, integer) TO fusion_app;

-- complete_alert_email — the delivery outcome:
--   'delivered' → terminal success (provider message id recorded);
--   'retry'     → transient failure: bounded exponential backoff
--                 (60s·2^attempts capped at 1h);
--   'fail'      → permanent provider rejection (4xx class) or retry
--                 exhaustion → terminal failure recorded.
CREATE FUNCTION private.complete_alert_email(
  p_id                  uuid,
  p_outcome             text,
  p_provider_message_id text,
  p_error               text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_outcome = 'delivered' THEN
    UPDATE public.alert_email_deliveries
       SET status = 'delivered',
           provider_message_id = p_provider_message_id,
           delivered_at = now(),
           claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL,
           last_error = NULL,
           updated_at = now()
     WHERE id = p_id AND status = 'delivering';
  ELSIF p_outcome = 'retry' THEN
    UPDATE public.alert_email_deliveries
       SET status = 'pending',
           run_at = now() + LEAST(3600, 60 * power(2, attempts)) * interval '1 second',
           last_error = left(coalesce(p_error, ''), 500),
           claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL,
           updated_at = now()
     WHERE id = p_id AND status = 'delivering';
  ELSIF p_outcome = 'fail' THEN
    UPDATE public.alert_email_deliveries
       SET status = 'failed',
           last_error = left(coalesce(p_error, ''), 500),
           claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL,
           updated_at = now()
     WHERE id = p_id AND status = 'delivering';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.complete_alert_email(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.complete_alert_email(uuid, text, text, text) TO fusion_app;

-- recover_expired_alert_emails — a crashed worker's claims return to
-- pending (or fail on exhaustion), like recover_expired_message_jobs.
CREATE FUNCTION private.recover_expired_alert_emails()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_recovered integer;
  v_failed   integer;
BEGIN
  UPDATE public.alert_email_deliveries
     SET status = 'pending',
         run_at = now(),
         claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL,
         updated_at = now()
   WHERE status = 'delivering'
     AND claim_expires_at < now()
     AND attempts < max_attempts;
  GET DIAGNOSTICS v_recovered = ROW_COUNT;

  UPDATE public.alert_email_deliveries
     SET status = 'failed',
         last_error = 'claim expired after the retry limit was reached',
         claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL,
         updated_at = now()
   WHERE status = 'delivering'
     AND claim_expires_at < now()
     AND attempts >= max_attempts;
  GET DIAGNOSTICS v_failed = ROW_COUNT;

  RETURN v_recovered + v_failed;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.recover_expired_alert_emails() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.recover_expired_alert_emails() TO fusion_app;

-- Enqueue delayed user-setup emails: the one due-work scan the outbox
-- owns (alerts is the alert system's OWN state — never business data).
-- One email per occurrence, sent once, when the setup alert is visible.
CREATE FUNCTION private.enqueue_due_user_setup_emails()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  WITH due AS MATERIALIZED (
    SELECT a.id, a.context
      FROM public.alerts a
     WHERE a.alert_type = 'user_setup_pending'
       AND a.status = 'open'
       AND a.visible_at <= now()
       AND NOT EXISTS (
             SELECT 1 FROM public.alert_email_deliveries e
              WHERE e.dedupe_key = 'alert:' || a.id
           )
     ORDER BY a.visible_at
     LIMIT 50
  ),
  sent AS MATERIALIZED (
    SELECT private.enqueue_alert_email(
             'alert:' || d.id, d.id,
             'FUSION ONE alert: invited user has not completed account setup',
             'The invited account ' || coalesce(d.context->>'email', '(unknown)') ||
               ' has not completed setup within 7 days of provisioning. ' ||
               'Open FUSION ONE and go to Profile, then Team & access, to resend the invitation or remove the account.',
             now()
           )
      FROM due d
  )
  SELECT count(*) INTO v_count FROM sent;

  RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.enqueue_due_user_setup_emails() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.enqueue_due_user_setup_emails() TO fusion_app;

-- Retention: resolved alerts (non-sensitive) archived after 180 days;
-- delivery records after 90 days. Sensitive-domain alerts (security /
-- integration incidents) are audit history and are retained.
CREATE FUNCTION private.cleanup_alert_retention()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_alerts integer;
  v_emails integer;
BEGIN
  DELETE FROM public.alerts
   WHERE status = 'resolved'
     AND resolved_at < now() - interval '180 days'
     AND domain NOT IN ('users','integrations')
     AND NOT EXISTS (
           SELECT 1 FROM public.alert_user_states s
            WHERE s.alert_id = public.alerts.id
              AND s.acknowledged_at IS NOT NULL
         );
  GET DIAGNOSTICS v_alerts = ROW_COUNT;

  DELETE FROM public.alert_email_deliveries
   WHERE status IN ('delivered','failed')
     AND GREATEST(coalesce(delivered_at, updated_at), updated_at)
         < now() - interval '90 days';
  GET DIAGNOSTICS v_emails = ROW_COUNT;

  RETURN v_alerts + v_emails;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.cleanup_alert_retention() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.cleanup_alert_retention() TO fusion_app;

-- ═══ 8. RLS + grants (the fusion_app trust boundary) ════════════════════════

ALTER TABLE public.alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alert_user_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alert_email_deliveries ENABLE ROW LEVEL SECURITY;

-- alerts: shared read for the operational domains; the sensitive
-- Users/Security + System/Integrations domains require
-- alerts.security.read (owner). Maintenance writes go through the
-- SECURITY DEFINER helpers above (no direct DML policy for fusion_app).
CREATE POLICY alerts_app_read ON public.alerts
  FOR SELECT TO fusion_app
  USING (private.alerts_domain_visible(domain));

-- alert_user_states: strictly the calling user's own rows (reads and
-- writes alike — the server sets user_id from the session, never the
-- request body).
CREATE POLICY alert_user_states_app_all ON public.alert_user_states
  FOR ALL TO fusion_app
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

-- alert_email_deliveries: operational records — owner-readable only;
-- the worker reads/writes through the SECURITY DEFINER helpers.
CREATE POLICY alert_email_deliveries_app_read ON public.alert_email_deliveries
  FOR SELECT TO fusion_app
  USING (private.has_app_permission('alerts.security.read'));

GRANT SELECT ON TABLE public.alerts TO fusion_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.alert_user_states TO fusion_app;
GRANT SELECT ON TABLE public.alert_email_deliveries TO fusion_app;
