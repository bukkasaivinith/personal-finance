BEGIN;

DO $migration$
DECLARE
  ipo_schema text := CASE WHEN to_regclass('investment.ipo_applications') IS NOT NULL
    THEN 'investment' ELSE 'public' END;
  finance_schema text := CASE WHEN to_regclass('personal_finance.audit_events') IS NOT NULL
    THEN 'personal_finance' ELSE 'public' END;
BEGIN
  -- Keep the cutoff on result writes, including calls from older app versions.
  EXECUTE replace($definition$
CREATE FUNCTION app_security.enforce_ipo_result_edit_deadline()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  listing_date date;
BEGIN
  IF (OLD.not_allotted OR OLD.realized_profit_loss IS NOT NULL OR OLD.present_total_value IS NOT NULL)
    AND (OLD.not_allotted, OLD.realized_profit_loss, OLD.present_total_value, OLD.invested_amount)
      IS DISTINCT FROM (NEW.not_allotted, NEW.realized_profit_loss, NEW.present_total_value, NEW.invested_amount)
  THEN
    SELECT coalesce(nullif(c.dates->>'actual_listing', ''), nullif(c.dates->>'expected_listing', ''))::date
    INTO listing_date
    FROM ipo_data.ipo_companies c
    WHERE c.id = OLD.company_id AND c.user_id = OLD.user_id;

    IF listing_date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
      RAISE EXCEPTION 'IPO results can only be edited through the listing date.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
  $definition$, 'ipo_data.', ipo_schema || '.');

  EXECUTE format(
    'CREATE TRIGGER enforce_ipo_result_edit_deadline
      BEFORE UPDATE OF not_allotted, realized_profit_loss, present_total_value, invested_amount
      ON %I.ipo_applications FOR EACH ROW EXECUTE FUNCTION app_security.enforce_ipo_result_edit_deadline()',
    ipo_schema
  );

  EXECUTE replace(replace($definition$
CREATE OR REPLACE FUNCTION public.save_ipo_portfolio_result(
  p_application_id uuid, p_profit_loss numeric, p_present_total_value numeric, p_not_allotted boolean
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  owner_id uuid := public.ipo_require_owner();
  application ipo_data.ipo_applications%ROWTYPE;
  company_name text;
  result_event_id uuid;
BEGIN
  IF NOT public.is_finance_workspace_owner() THEN
    RAISE EXCEPTION 'The IPO portfolio is available only to the workspace owner.';
  END IF;
  IF p_not_allotted IS NULL OR (p_not_allotted AND (p_profit_loss IS NOT NULL OR p_present_total_value IS NOT NULL)) THEN
    RAISE EXCEPTION 'A not-allotted application cannot have a profit, loss or present value.';
  END IF;
  IF p_profit_loss IS NOT NULL AND (
    p_profit_loss NOT BETWEEN -999999999999.99 AND 999999999999.99 OR p_profit_loss <> round(p_profit_loss, 2)
  ) THEN
    RAISE EXCEPTION 'Enter a valid result with up to two decimal places.';
  END IF;
  IF p_present_total_value IS NOT NULL AND (
    p_present_total_value NOT BETWEEN 0 AND 999999999999.99 OR p_present_total_value <> round(p_present_total_value, 2)
  ) THEN
    RAISE EXCEPTION 'Enter a present total value of zero or more with up to two decimal places.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('ipo:' || owner_id::text, 0));
  SELECT * INTO application FROM ipo_data.ipo_applications WHERE id = p_application_id AND user_id = owner_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This IPO application is unavailable.';
  END IF;
  -- A friend's completed repayment is an actual cash movement. Correct only the
  -- reported result on these applications and keep the original receipt intact.
  IF NOT public.ipo_application_can_change(application) AND NOT (
    application.funding_method = 'friend'
    AND application.status = 'applied'
    AND application.blocked = 0 AND application.prepaid = 0 AND application.refund_due = 0
    AND EXISTS (
      SELECT 1 FROM ipo_data.ipo_events e
      WHERE e.user_id = owner_id AND e.application_id = application.id
        AND e.command = 'friend_repayment' AND NOT e.reversed
    )
    AND NOT EXISTS (
      SELECT 1 FROM ipo_data.ipo_events e
      WHERE e.user_id = owner_id AND e.application_id = application.id
        AND (e.command = 'delete_application' OR (NOT e.memo AND e.command <> 'friend_repayment'))
    )
    AND NOT EXISTS (
      SELECT 1 FROM ipo_data.ipo_allotments a
      WHERE a.user_id = owner_id AND a.application_id = application.id AND NOT a.voided
    )
  ) THEN
    RAISE EXCEPTION 'This IPO application is unavailable or has linked activity.';
  END IF;
  SELECT name INTO company_name FROM ipo_data.ipo_companies
  WHERE id = application.company_id AND user_id = owner_id AND NOT archived;
  IF NOT FOUND THEN RAISE EXCEPTION 'This IPO company is unavailable.'; END IF;

  IF (application.realized_profit_loss, application.present_total_value, application.not_allotted)
     IS DISTINCT FROM (p_profit_loss, p_present_total_value, p_not_allotted) THEN
    UPDATE ipo_data.ipo_applications
    SET realized_profit_loss = p_profit_loss, present_total_value = p_present_total_value, not_allotted = p_not_allotted
    WHERE id = application.id AND user_id = owner_id;

    INSERT INTO ipo_data.ipo_events (user_id, request_id, command, payload, application_id, company_id, event_date)
    VALUES (owner_id, gen_random_uuid(), 'record_result',
      jsonb_build_object('profit_loss', p_profit_loss, 'present_total_value', p_present_total_value, 'not_allotted', p_not_allotted),
      application.id, application.company_id, (now() AT TIME ZONE 'Asia/Kolkata')::date)
    RETURNING id INTO result_event_id;

    INSERT INTO finance_data.audit_events (user_id, entity_table, entity_id, entity_name, action, details)
    VALUES (owner_id, 'ipo_events', result_event_id, company_name || ' · IPO result', 'updated',
      jsonb_build_object('previous', jsonb_build_object('Profit / loss (INR)', application.realized_profit_loss,
        'Present total value (INR)', application.present_total_value, 'Not allotted', application.not_allotted),
        'current', jsonb_build_object('Profit / loss (INR)', p_profit_loss,
          'Present total value (INR)', p_present_total_value, 'Not allotted', p_not_allotted)));
  END IF;

  RETURN jsonb_build_object('realized_profit_loss', p_profit_loss, 'present_total_value', p_present_total_value,
    'not_allotted', p_not_allotted, 'invested_amount', CASE WHEN NOT p_not_allotted THEN application.invested_amount END);
END;
$$;
  $definition$, 'ipo_data.', ipo_schema || '.'), 'finance_data.', finance_schema || '.');
END;
$migration$;

REVOKE ALL ON FUNCTION app_security.enforce_ipo_result_edit_deadline() FROM PUBLIC, anon, authenticated, service_role;
NOTIFY pgrst, 'reload schema';

COMMIT;
