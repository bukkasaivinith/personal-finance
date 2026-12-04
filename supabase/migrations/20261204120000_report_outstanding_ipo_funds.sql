BEGIN;

-- Expose the original principal awaiting repayment, even before an IPO result is recorded.
DO $migration$
DECLARE
  ipo_schema text := CASE WHEN to_regclass('investment.ipo_companies') IS NOT NULL
    THEN 'investment' ELSE 'public' END;
BEGIN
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
    'friend_funds_outstanding', CASE WHEN a.funding_method = 'friend'
      AND public.ipo_application_can_change(a)
      AND EXISTS (
        SELECT 1 FROM ipo_data.ipo_events funding
        WHERE funding.user_id = a.user_id AND funding.application_id = a.id
          AND funding.command = 'application' AND funding.payload ? 'portfolio_draft' AND NOT funding.reversed
      ) THEN a.amount END,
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
END;
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
