BEGIN;

DO $migration$
DECLARE
  ipo_schema text := CASE WHEN to_regclass('investment.ipo_applications') IS NOT NULL
    THEN 'investment' ELSE 'public' END;
  finance_schema text := CASE WHEN to_regclass('personal_finance.audit_events') IS NOT NULL
    THEN 'personal_finance' ELSE 'public' END;
BEGIN
  EXECUTE format($index$
    CREATE UNIQUE INDEX IF NOT EXISTS ipo_one_friend_repayment
    ON %I.ipo_events (user_id, application_id)
    WHERE command = 'friend_repayment' AND NOT reversed
  $index$, ipo_schema);

  EXECUTE replace($views$
CREATE OR REPLACE VIEW app_security.ipo_friend_repayments AS
SELECT a.user_id, a.id AS application_id,
  greatest(a.amount + coalesce(a.realized_profit_loss, 0), 0) AS expected_amount,
  receipt.amount AS received_amount, receipt.event_date AS received_on,
  receipt.account_id AS receiving_account_id, account.name AS account_name
FROM ipo_data.ipo_applications a
JOIN ipo_data.ipo_companies c ON c.id = a.company_id AND c.user_id = a.user_id AND NOT c.archived
LEFT JOIN ipo_data.ipo_events receipt ON receipt.user_id = a.user_id AND receipt.application_id = a.id
  AND receipt.command = 'friend_repayment' AND NOT receipt.reversed
LEFT JOIN public.accounts account ON account.id = receipt.account_id AND account.user_id = a.user_id
WHERE a.funding_method = 'friend'
  AND (receipt.id IS NOT NULL OR (
    (a.not_allotted OR a.realized_profit_loss IS NOT NULL OR a.present_total_value IS NOT NULL)
    AND public.ipo_application_can_change(a)
    AND EXISTS (
      SELECT 1 FROM ipo_data.ipo_events original
      WHERE original.user_id = a.user_id AND original.application_id = a.id
        AND original.command = 'application' AND original.payload ? 'portfolio_draft' AND NOT original.reversed
    )
  ));

-- A friend's refund stays reserved in the funding account until repayment is recorded.
CREATE OR REPLACE VIEW app_security.finance_ipo_commitments AS
SELECT application.user_id, application.funding_account_id AS account_id,
  sum(CASE WHEN application.funding_method = 'friend' THEN application.amount
           ELSE coalesce(application.invested_amount, application.amount) END) AS amount
FROM ipo_data.ipo_applications application
JOIN ipo_data.ipo_companies company ON company.id = application.company_id AND company.user_id = application.user_id
JOIN public.accounts account ON account.id = application.funding_account_id AND account.user_id = application.user_id
WHERE NOT company.archived AND NOT account.is_liability
  AND (application.funding_method = 'friend' OR NOT application.not_allotted)
  AND application.application_date >= account.opening_balance_date
  AND application.application_date <= (now() AT TIME ZONE 'Asia/Kolkata')::date
  AND public.ipo_application_can_change(application)
  AND EXISTS (
    SELECT 1 FROM ipo_data.ipo_events event
    WHERE event.user_id = application.user_id AND event.application_id = application.id
      AND event.command = 'application' AND event.payload ? 'portfolio_draft' AND NOT event.reversed
  )
GROUP BY application.user_id, application.funding_account_id;
$views$, 'ipo_data.', ipo_schema || '.');

  EXECUTE replace($definition$
CREATE OR REPLACE FUNCTION public.get_ipo_portfolio()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  owner_id uuid := public.ipo_require_owner();
  applications jsonb;
  demat_accounts jsonb;
BEGIN
  IF NOT public.is_finance_workspace_owner() THEN
    RAISE EXCEPTION 'The IPO portfolio is available only to the workspace owner.';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', a.id, 'company_id', c.id, 'company', c.name, 'demat_account_id', d.id,
    'application_date', a.application_date, 'classification', c.classification,
    'company_issue_price', c.issue_price, 'company_lot_size', c.lot_size,
    'funding_account_id', a.funding_account_id, 'funding_account_name', bank.name, 'adjustment', a.adjustment,
    'allotment_date', COALESCE(NULLIF(c.dates->>'actual_allotment', ''), NULLIF(c.dates->>'expected_allotment', '')),
    'listing_date', COALESCE(NULLIF(c.dates->>'actual_listing', ''), NULLIF(c.dates->>'expected_listing', '')),
    'not_allotted', a.not_allotted OR COALESCE(allotment.result = 'none', false),
    'realized_profit_loss', CASE WHEN NOT a.not_allotted AND allotment.result IS DISTINCT FROM 'none' THEN COALESCE(sales.profit, a.realized_profit_loss) END,
    'invested_amount', CASE WHEN NOT a.not_allotted AND allotment.result IS DISTINCT FROM 'none' THEN COALESCE(allotment.cost, a.invested_amount) END,
    'present_total_value', CASE WHEN allotment.result IS DISTINCT FROM 'none' THEN a.present_total_value END,
    'holder', p.name, 'demat', d.nickname, 'broker', d.broker, 'amount', a.amount, 'issue_price', a.issue_price,
    'lot_size', a.lot_size, 'lots', a.lots, 'can_change', public.ipo_application_can_change(a),
    'friend_repayment', CASE WHEN repayment.application_id IS NOT NULL THEN jsonb_build_object(
      'expected_amount', repayment.expected_amount, 'received_amount', repayment.received_amount,
      'received_on', repayment.received_on, 'account_name', repayment.account_name
    ) END
  ) ORDER BY a.application_date DESC, a.created_at DESC, a.id), '[]'::jsonb)
  INTO applications
  FROM ipo_data.ipo_applications a
  JOIN ipo_data.ipo_companies c ON c.id = a.company_id
  JOIN ipo_data.ipo_applicant_accounts d ON d.id = a.applicant_account_id
  JOIN ipo_data.ipo_applicants p ON p.id = d.applicant_id
  JOIN public.accounts bank ON bank.id = a.funding_account_id AND bank.user_id = a.user_id
  LEFT JOIN ipo_data.ipo_allotments allotment
    ON allotment.application_id = a.id AND allotment.user_id = a.user_id AND NOT allotment.voided
  LEFT JOIN LATERAL (
    SELECT sum(s.profit) AS profit FROM ipo_data.ipo_sales s
    WHERE s.application_id = a.id AND s.user_id = a.user_id AND NOT s.voided
  ) sales ON true
  LEFT JOIN app_security.ipo_friend_repayments repayment ON repayment.application_id = a.id AND repayment.user_id = a.user_id
  WHERE a.user_id = owner_id AND NOT c.archived
    AND NOT EXISTS (
      SELECT 1 FROM ipo_data.ipo_events e
      WHERE e.user_id = owner_id AND e.application_id = a.id AND e.command = 'delete_application'
    );

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', d.id, 'holder', p.name, 'demat', d.nickname, 'designation', p.designation, 'broker', d.broker
  ) ORDER BY p.name, d.nickname, d.broker, d.id), '[]'::jsonb)
  INTO demat_accounts
  FROM ipo_data.ipo_applicant_accounts d
  JOIN ipo_data.ipo_applicants p ON p.id = d.applicant_id
  WHERE d.user_id = owner_id AND NOT d.archived AND NOT p.archived;

  RETURN jsonb_build_object('applications', applications, 'demat_accounts', demat_accounts, 'allotment_date_supported', true,
    'add_application_supported', true);
END;
$$;
$definition$, 'ipo_data.', ipo_schema || '.');

  EXECUTE replace(replace($definition$
CREATE OR REPLACE FUNCTION public.record_ipo_friend_repayment(
  p_application_id uuid, p_account_id uuid, p_amount numeric
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner_id uuid := public.ipo_require_owner();
  received_on date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  repayment app_security.ipo_friend_repayments%ROWTYPE;
  application ipo_data.ipo_applications%ROWTYPE;
  holder_id uuid;
  company_name text;
  account_name text;
  cash_account uuid;
  event_id uuid;
  difference numeric;
BEGIN
  IF NOT public.is_finance_workspace_owner() THEN
    RAISE EXCEPTION 'The IPO portfolio is available only to the workspace owner.';
  END IF;
  IF p_amount IS NULL OR p_amount NOT BETWEEN 0 AND 999999999999.99 OR p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'Enter a valid repayment amount with up to two decimal places.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('ipo:' || owner_id::text, 0));
  SELECT * INTO repayment FROM app_security.ipo_friend_repayments
  WHERE user_id = owner_id AND application_id = p_application_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Record the result for this friend''s IPO application before confirming repayment.';
  END IF;
  IF repayment.received_on IS NOT NULL THEN
    IF repayment.receiving_account_id IS DISTINCT FROM p_account_id OR repayment.received_amount IS DISTINCT FROM p_amount THEN
      RAISE EXCEPTION 'This application already has a recorded repayment.';
    END IF;
    RETURN jsonb_build_object('expected_amount', repayment.expected_amount, 'received_amount', repayment.received_amount,
      'received_on', repayment.received_on, 'account_name', repayment.account_name);
  END IF;
  IF p_amount = 0 AND repayment.expected_amount > 0 THEN
    RAISE EXCEPTION 'Enter the amount your friend returned.';
  END IF;

  SELECT a.name INTO account_name FROM public.accounts a
  WHERE a.id = p_account_id AND a.user_id = owner_id AND a.is_active AND a.deleted_at IS NULL AND NOT a.is_liability
    AND a.opening_balance_date <= received_on
    AND NOT EXISTS (SELECT 1 FROM ipo_data.ipo_cash_accounts cash WHERE cash.account_id = a.id)
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Choose your own active bank or cash account to receive the repayment.';
  END IF;

  SELECT a.* INTO STRICT application FROM ipo_data.ipo_applications a
  WHERE a.id = p_application_id AND a.user_id = owner_id FOR UPDATE;
  SELECT d.applicant_id INTO STRICT holder_id FROM ipo_data.ipo_applicant_accounts d
  WHERE d.id = application.applicant_account_id AND d.user_id = owner_id;
  SELECT c.name INTO STRICT company_name FROM ipo_data.ipo_companies c
  WHERE c.id = application.company_id AND c.user_id = owner_id;

  INSERT INTO ipo_data.ipo_write_context (transaction_id, user_id) VALUES (txid_current(), owner_id);
  cash_account := public.ipo_cash_account('friend', holder_id);
  INSERT INTO ipo_data.ipo_events (user_id, request_id, command, payload, application_id, company_id,
    applicant_id, event_date, amount, memo, account_id)
  VALUES (owner_id, gen_random_uuid(), 'friend_repayment',
    jsonb_build_object('sent_amount', application.amount, 'received_amount', p_amount),
    application.id, application.company_id, holder_id, received_on, p_amount, false, p_account_id)
  RETURNING id INTO event_id;

  -- Replace the reservation with the original funding and the actual return.
  -- The principal moves between accounts and only the difference is income or expense.
  PERFORM public.ipo_post(event_id, 'transfer', application.amount, application.application_date,
    application.funding_account_id, cash_account, NULL, 'IPO funds sent: ' || company_name);
  difference := p_amount - application.amount;
  IF difference <> 0 THEN
    PERFORM public.ipo_post(event_id, CASE WHEN difference > 0 THEN 'income' ELSE 'expense' END,
      abs(difference), received_on, cash_account, NULL, NULL, 'IPO repayment difference: ' || company_name);
  END IF;
  PERFORM public.ipo_post(event_id, 'transfer', p_amount, received_on, cash_account, p_account_id, NULL,
    'IPO repayment: ' || company_name);

  INSERT INTO finance_data.audit_events (user_id, entity_table, entity_id, entity_name, action, details)
  VALUES (owner_id, 'ipo_events', event_id, company_name || ' · friend repayment', 'created',
    jsonb_build_object('application_id', application.id, 'Receiving account', account_name,
      'Sent (INR)', application.amount, 'Received (INR)', p_amount));
  DELETE FROM ipo_data.ipo_write_context WHERE transaction_id = txid_current() AND user_id = owner_id;

  RETURN jsonb_build_object('expected_amount', repayment.expected_amount, 'received_amount', p_amount,
    'received_on', received_on, 'account_name', account_name);
END;
$$;
$definition$, 'ipo_data.', ipo_schema || '.'), 'finance_data.', finance_schema || '.');
END;
$migration$;

REVOKE ALL ON app_security.ipo_friend_repayments FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_ipo_friend_repayment(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_ipo_friend_repayment(uuid, uuid, numeric) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
