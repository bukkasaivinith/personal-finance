BEGIN;

DO $migration$
DECLARE
  ipo_schema text := CASE WHEN to_regclass('investment.ipo_applications') IS NOT NULL
    THEN 'investment' ELSE 'public' END;
BEGIN
  EXECUTE replace($definition$
CREATE OR REPLACE FUNCTION public.get_ipo_friend_balances()
RETURNS TABLE (
  friend_id uuid, holder text, awaiting_result numeric, awaiting_repayment numeric, total_outstanding numeric
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner_id uuid := public.ipo_require_owner();
BEGIN
  IF NOT public.is_finance_workspace_owner() THEN
    RAISE EXCEPTION 'The IPO portfolio is available only to the workspace owner.';
  END IF;

  RETURN QUERY
  SELECT applicant.id, applicant.name,
    coalesce(sum(application.amount) FILTER (WHERE repayment.application_id IS NULL), 0),
    coalesce(sum(repayment.expected_amount), 0),
    sum(coalesce(repayment.expected_amount, application.amount))
  FROM ipo_data.ipo_applications application
  JOIN ipo_data.ipo_companies listing ON listing.id = application.company_id AND listing.user_id = application.user_id AND NOT listing.archived
  JOIN ipo_data.ipo_applicant_accounts demat ON demat.id = application.applicant_account_id AND demat.user_id = application.user_id
  JOIN ipo_data.ipo_applicants applicant ON applicant.id = demat.applicant_id AND applicant.user_id = application.user_id
  LEFT JOIN app_security.ipo_friend_repayments repayment ON repayment.application_id = application.id
    AND repayment.user_id = application.user_id
  WHERE application.user_id = owner_id AND application.funding_method = 'friend'
    AND repayment.received_on IS NULL AND public.ipo_application_can_change(application)
    AND EXISTS (
      SELECT 1 FROM ipo_data.ipo_events original
      WHERE original.user_id = application.user_id AND original.application_id = application.id
        AND original.command = 'application' AND original.payload ? 'portfolio_draft' AND NOT original.reversed
    )
  GROUP BY applicant.id, applicant.name
  HAVING sum(coalesce(repayment.expected_amount, application.amount)) > 0
  ORDER BY 5 DESC, applicant.name, applicant.id;
END;
$$;
$definition$, 'ipo_data.', ipo_schema || '.');
END;
$migration$;

REVOKE ALL ON FUNCTION public.get_ipo_friend_balances() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ipo_friend_balances() TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
