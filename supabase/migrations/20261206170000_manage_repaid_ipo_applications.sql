BEGIN;

DO $migration$
DECLARE
  ipo_schema text := CASE WHEN to_regclass('investment.ipo_applications') IS NOT NULL
    THEN 'investment' ELSE 'public' END;
  definition text;
  change_guard constant text := 'IF NOT public.ipo_application_can_change(app) THEN';
BEGIN
  -- Keep the original guard for commitments and other ledger-dependent operations.
  EXECUTE replace($function$
CREATE FUNCTION app_security.ipo_portfolio_application_can_manage(p_application ipo_data.ipo_applications)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT public.ipo_application_can_change(p_application) OR (
    p_application.funding_method = 'friend'
    AND p_application.status = 'applied'
    AND p_application.blocked = 0 AND p_application.prepaid = 0 AND p_application.refund_due = 0
    AND EXISTS (
      SELECT 1 FROM ipo_data.ipo_events e
      WHERE e.user_id = p_application.user_id AND e.application_id = p_application.id
        AND e.command = 'friend_repayment' AND NOT e.reversed
    )
    AND NOT EXISTS (
      SELECT 1 FROM ipo_data.ipo_events e
      WHERE e.user_id = p_application.user_id AND e.application_id = p_application.id
        AND (e.command = 'delete_application' OR (NOT e.memo AND e.command <> 'friend_repayment'))
    )
    AND NOT EXISTS (
      SELECT 1 FROM ipo_data.ipo_allotments a
      WHERE a.user_id = p_application.user_id AND a.application_id = p_application.id AND NOT a.voided
    )
  );
$$;
$function$, 'ipo_data.', ipo_schema || '.');

  EXECUTE format(
    'REVOKE ALL ON FUNCTION app_security.ipo_portfolio_application_can_manage(%I.ipo_applications)
       FROM PUBLIC, anon, authenticated, service_role',
    ipo_schema
  );

  -- Called under the existing owner-scoped IPO lock by the edit and archive RPCs.
  EXECUTE replace($function$
CREATE FUNCTION app_security.reconcile_portfolio_friend_repayment(
  p_application_id uuid, p_archive boolean, p_company_name text
)
RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  owner_id uuid := public.ipo_require_owner();
  receipt ipo_data.ipo_events%ROWTYPE;
  application ipo_data.ipo_applications%ROWTYPE;
  old_custody uuid;
  new_custody uuid;
  holder_id uuid;
  difference numeric;
BEGIN
  SELECT * INTO receipt FROM ipo_data.ipo_events e
  WHERE e.user_id = owner_id AND e.application_id = p_application_id
    AND e.command = 'friend_repayment' AND NOT e.reversed
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT cash.account_id INTO STRICT old_custody FROM ipo_data.ipo_cash_accounts cash
  WHERE cash.user_id = owner_id AND cash.purpose = 'friend' AND cash.applicant_id = receipt.applicant_id;

  IF NOT p_archive THEN
    SELECT a.* INTO STRICT application FROM ipo_data.ipo_applications a
    WHERE a.id = p_application_id AND a.user_id = owner_id;
    IF application.funding_method <> 'friend' THEN
      RAISE EXCEPTION 'Choose a friend''s demat account for an application with a recorded repayment.';
    END IF;
    SELECT d.applicant_id INTO STRICT holder_id FROM ipo_data.ipo_applicant_accounts d
    WHERE d.id = application.applicant_account_id AND d.user_id = owner_id;
  END IF;

  INSERT INTO ipo_data.ipo_write_context (transaction_id, user_id) VALUES (txid_current(), owner_id);
  DELETE FROM public.transactions t WHERE t.user_id = owner_id AND t.ipo_event_id = receipt.id;

  IF p_archive THEN
    UPDATE ipo_data.ipo_events SET reversed = true WHERE id = receipt.id AND user_id = owner_id;
  ELSE
    new_custody := public.ipo_cash_account('friend', holder_id);
    PERFORM public.ipo_post(receipt.id, 'transfer', application.amount, application.application_date,
      application.funding_account_id, new_custody, NULL, 'IPO funds sent: ' || p_company_name);
    difference := receipt.amount - application.amount;
    IF difference <> 0 THEN
      PERFORM public.ipo_post(receipt.id, CASE WHEN difference > 0 THEN 'income' ELSE 'expense' END,
        abs(difference), receipt.event_date, new_custody, NULL, NULL, 'IPO repayment difference: ' || p_company_name);
    END IF;
    PERFORM public.ipo_post(receipt.id, 'transfer', receipt.amount, receipt.event_date,
      new_custody, receipt.account_id, NULL, 'IPO repayment: ' || p_company_name);
    UPDATE ipo_data.ipo_events
    SET applicant_id = holder_id, payload = payload || jsonb_build_object('sent_amount', application.amount)
    WHERE id = receipt.id AND user_id = owner_id;
  END IF;

  -- ipo_post checks the destination custody account. A move or removal may also
  -- affect older, independent activity in the original custody account.
  IF old_custody IS DISTINCT FROM new_custody AND EXISTS (
    SELECT 1 FROM (
      SELECT sum(sum(CASE WHEN t.transaction_kind = 'income' OR t.to_account_id = old_custody
        THEN t.amount ELSE -t.amount END)) OVER (ORDER BY t.transaction_date) AS balance
      FROM public.transactions t
      WHERE t.user_id = owner_id AND (t.account_id = old_custody OR t.to_account_id = old_custody)
      GROUP BY t.transaction_date
    ) running WHERE balance < 0
  ) THEN
    RAISE EXCEPTION 'This change would leave linked IPO activity with a negative custody balance.';
  END IF;

  DELETE FROM ipo_data.ipo_write_context WHERE transaction_id = txid_current() AND user_id = owner_id;
END;
$$;
$function$, 'ipo_data.', ipo_schema || '.');

  -- Extend the installed RPCs in place so normal input checks, audit records,
  -- function grants and retry behavior remain the same on both schema layouts.
  definition := pg_get_functiondef('public.update_ipo_portfolio_application(uuid,uuid,jsonb)'::regprocedure);
  IF strpos(definition, change_guard) = 0 OR strpos(definition, 'RETURNING * INTO edited;') = 0 THEN
    RAISE EXCEPTION 'The IPO application edit function needs its previous migration.';
  END IF;
  EXECUTE replace(replace(definition, change_guard,
    'IF NOT app_security.ipo_portfolio_application_can_manage(app) THEN'),
    'RETURNING * INTO edited;', $edit$
RETURNING * INTO edited;
  IF (app.application_date, app.amount, app.applicant_account_id, app.funding_account_id)
       IS DISTINCT FROM (edited.application_date, edited.amount, edited.applicant_account_id, edited.funding_account_id) THEN
    PERFORM app_security.reconcile_portfolio_friend_repayment(app.id, false, new_name);
  END IF;
$edit$);

  definition := pg_get_functiondef('public.archive_ipo_portfolio_application(uuid)'::regprocedure);
  IF strpos(definition, change_guard) = 0 OR strpos(definition, 'RETURNING id INTO event_id;') = 0 THEN
    RAISE EXCEPTION 'The IPO application archive function needs its previous migration.';
  END IF;
  EXECUTE replace(replace(definition, change_guard,
    'IF NOT app_security.ipo_portfolio_application_can_manage(app) THEN'),
    'RETURNING id INTO event_id;', $archive$
RETURNING id INTO event_id;
  PERFORM app_security.reconcile_portfolio_friend_repayment(app.id, true, company_name);
$archive$);

  definition := pg_get_functiondef('public.get_ipo_portfolio()'::regprocedure);
  IF strpos(definition, $json$'can_change', public.ipo_application_can_change(a),$json$) = 0 THEN
    RAISE EXCEPTION 'The IPO portfolio function needs its previous migration.';
  END IF;
  EXECUTE replace(definition, $json$'can_change', public.ipo_application_can_change(a),$json$,
    $json$'can_change', public.ipo_application_can_change(a),
    'can_manage_application', app_security.ipo_portfolio_application_can_manage(a),$json$);
END;
$migration$;

REVOKE ALL ON FUNCTION app_security.reconcile_portfolio_friend_repayment(uuid, boolean, text)
  FROM PUBLIC, anon, authenticated, service_role;
NOTIFY pgrst, 'reload schema';

COMMIT;
