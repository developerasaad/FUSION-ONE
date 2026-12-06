-- ─────────────────────────────────────────────────────────────────────────────
-- 0068 — Alerts one-time backfill (A1 Stage 6).
--
-- Establishes the current eligible alert occurrences from the EXISTING
-- business records, plus future visibility for not-yet-aged records —
-- through the SAME maintain helpers the live writers use (one code
-- path, idempotent by construction: re-running reconciles).
--
-- Email baseline policy: backfilled incidents NEVER enqueue email (the
-- maintain helpers are called with mail disabled; message-job backfill
-- goes through maintain_message_job_alert_by_id(.., false)). Only new
-- or genuinely reopened qualifying incidents after cutover email —
-- enforced by construction (emails are enqueued on TRANSITIONS, and no
-- transition fires here).
--
-- Not backfilled (honest absence — no authoritative record exists to
-- derive them from, and fabricating history is forbidden):
--   * fy_closing_blocked — only a failed close ATTEMPT can open it;
--   * owner_role_granted / auth_failures — security events have no
--     current persistent condition (audit history is not a live state);
--   * integration incidents — no outage evidence exists at rest.
--
-- Batched by keyset (id > last) so the procedure is bounded and
-- resumable; executed ONCE by this migration (the cutover), callable
-- afterwards by the operator reconciliation tool (as the DB admin
-- role; intentionally NOT granted to fusion_app).
--
-- NO PRODUCTION STEP: TEST only (canonical runner; production runs it
-- through the same chain during its deployment window).
-- ─────────────────────────────────────────────────────────────────────────────

CREATE FUNCTION private.backfill_alerts(p_batch integer DEFAULT 500)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ids    uuid[];
  v_last   uuid := '00000000-0000-0000-0000-000000000000'::uuid;
  v_sales      integer := 0;
  v_purchases  integer := 0;
  v_inventory  integer := 0;
  v_proformas  integer := 0;
  v_fys        integer := 0;
  v_users      integer := 0;
  v_jobs       integer := 0;
  v_id      uuid;
BEGIN
  IF p_batch IS NULL OR p_batch < 1 THEN
    p_batch := 500;
  END IF;

  -- Sales: active invoices with a remaining due (visible now or when
  -- their aging threshold arrives; the helper computes both).
  LOOP
    SELECT array_agg(t.id) INTO v_ids
      FROM (SELECT s.id
              FROM public.sales s
             WHERE s.status = 'active'
               AND s.due > 0
               AND s.id > v_last
             ORDER BY s.id
             LIMIT p_batch) t;
    EXIT WHEN v_ids IS NULL;
    FOREACH v_id IN ARRAY v_ids LOOP
      PERFORM private.maintain_sale_alert(v_id);
    END LOOP;
    v_sales := v_sales + array_length(v_ids, 1);
    v_last := v_ids[array_length(v_ids, 1)];
  END LOOP;

  -- Purchases: active supplier bills with a remaining due (virtual
  -- PUR-TRD / recovery bills carry due = 0 and are excluded by rule).
  v_last := '00000000-0000-0000-0000-000000000000'::uuid;
  LOOP
    SELECT array_agg(t.id) INTO v_ids
      FROM (SELECT pu.id
              FROM public.purchases pu
             WHERE pu.status = 'active'
               AND pu.due > 0
               AND pu.id > v_last
             ORDER BY pu.id
             LIMIT p_batch) t;
    EXIT WHEN v_ids IS NULL;
    FOREACH v_id IN ARRAY v_ids LOOP
      PERFORM private.maintain_purchase_alert(v_id);
    END LOOP;
    v_purchases := v_purchases + array_length(v_ids, 1);
    v_last := v_ids[array_length(v_ids, 1)];
  END LOOP;

  -- Inventory: every in-stock item (aging eligibility for both sources;
  -- the helper picks 90d purchased / 60d trade-in and future visibility).
  v_last := '00000000-0000-0000-0000-000000000000'::uuid;
  LOOP
    SELECT array_agg(t.id) INTO v_ids
      FROM (SELECT i.id
              FROM public.inventory_items i
             WHERE i.status = 'in_stock'
               AND i.id > v_last
             ORDER BY i.id
             LIMIT p_batch) t;
    EXIT WHEN v_ids IS NULL;
    PERFORM private.maintain_inventory_alerts(v_ids);
    v_inventory := v_inventory + array_length(v_ids, 1);
    v_last := v_ids[array_length(v_ids, 1)];
  END LOOP;

  -- Proformas: active quotations.
  v_last := '00000000-0000-0000-0000-000000000000'::uuid;
  LOOP
    SELECT array_agg(t.id) INTO v_ids
      FROM (SELECT pf.id
              FROM public.proforma_invoices pf
             WHERE pf.status = 'active'
               AND pf.id > v_last
             ORDER BY pf.id
             LIMIT p_batch) t;
    EXIT WHEN v_ids IS NULL;
    FOREACH v_id IN ARRAY v_ids LOOP
      PERFORM private.maintain_proforma_alert(v_id);
    END LOOP;
    v_proformas := v_proformas + array_length(v_ids, 1);
    v_last := v_ids[array_length(v_ids, 1)];
  END LOOP;

  -- Financial years: every open year (visible from the day after end).
  v_last := '00000000-0000-0000-0000-000000000000'::uuid;
  LOOP
    SELECT array_agg(t.id) INTO v_ids
      FROM (SELECT f.id
              FROM public.financial_years f
             WHERE f.status = 'open'
               AND f.id > v_last
             ORDER BY f.id
             LIMIT p_batch) t;
    EXIT WHEN v_ids IS NULL;
    FOREACH v_id IN ARRAY v_ids LOOP
      PERFORM private.maintain_fy_ended_alert(v_id);
    END LOOP;
    v_fys := v_fys + array_length(v_ids, 1);
    v_last := v_ids[array_length(v_ids, 1)];
  END LOOP;

  -- Users: anyone provisioned without a password (setup eligibility).
  v_last := '00000000-0000-0000-0000-000000000000'::uuid;
  LOOP
    SELECT array_agg(t.id) INTO v_ids
      FROM (SELECT u.id
              FROM public.users u
             WHERE u.password_hash IS NULL
               AND u.id > v_last
             ORDER BY u.id
             LIMIT p_batch) t;
    EXIT WHEN v_ids IS NULL;
    FOREACH v_id IN ARRAY v_ids LOOP
      PERFORM private.maintain_user_alerts(v_id);
    END LOOP;
    v_users := v_users + array_length(v_ids, 1);
    v_last := v_ids[array_length(v_ids, 1)];
  END LOOP;

  -- Message jobs: every terminally failed / ambiguous job — NO 50-row
  -- truncation, every job individually traceable, no backfill emails.
  v_last := '00000000-0000-0000-0000-000000000000'::uuid;
  LOOP
    SELECT array_agg(t.id) INTO v_ids
      FROM (SELECT j.id
              FROM public.message_jobs j
             WHERE j.status IN ('failed','ambiguous')
               AND j.id > v_last
             ORDER BY j.id
             LIMIT p_batch) t;
    EXIT WHEN v_ids IS NULL;
    FOREACH v_id IN ARRAY v_ids LOOP
      PERFORM private.maintain_message_job_alert_by_id(v_id, false);
    END LOOP;
    v_jobs := v_jobs + array_length(v_ids, 1);
    v_last := v_ids[array_length(v_ids, 1)];
  END LOOP;

  -- Store-wide zero-stock condition.
  PERFORM private.maintain_zero_stock_alert();

  RETURN jsonb_build_object(
    'sales',      v_sales,
    'purchases',  v_purchases,
    'inventory',  v_inventory,
    'proformas',  v_proformas,
    'financial_years', v_fys,
    'users',      v_users,
    'message_jobs', v_jobs
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION private.backfill_alerts(integer) FROM PUBLIC;

-- The cutover backfill (recorded in the migration run itself).
SELECT private.backfill_alerts();
