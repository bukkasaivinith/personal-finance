BEGIN;

DO $migration$
DECLARE
  ipo_schema text := CASE WHEN to_regclass('investment.ipo_applications') IS NOT NULL
    THEN 'investment' ELSE 'public' END;
BEGIN
  EXECUTE replace($definition$
CREATE OR REPLACE FUNCTION public.get_pending_ipo_repayments()
RETURNS TABLE (
  application_id uuid, holder text, company text, amount_due numeric,
  result_recorded_on date, days_waiting integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner_id uuid := public.ipo_require_owner();
BEGIN
  IF NOT public.is_finance_workspace_owner() THEN
    RAISE EXCEPTION 'The IPO portfolio is available only to the workspace owner.';
  END IF;

  RETURN QUERY
  SELECT application.id, applicant.name, listing.name, repayment.expected_amount,
    result.saved_on, (now() AT TIME ZONE 'Asia/Kolkata')::date - result.saved_on
  FROM app_security.ipo_friend_repayments repayment
  JOIN ipo_data.ipo_applications application ON application.id = repayment.application_id
    AND application.user_id = repayment.user_id
  JOIN ipo_data.ipo_companies listing ON listing.id = application.company_id AND listing.user_id = application.user_id
  JOIN ipo_data.ipo_applicant_accounts demat ON demat.id = application.applicant_account_id AND demat.user_id = application.user_id
  JOIN ipo_data.ipo_applicants applicant ON applicant.id = demat.applicant_id AND applicant.user_id = application.user_id
  LEFT JOIN LATERAL (
    SELECT max(event.event_date) AS saved_on
    FROM ipo_data.ipo_events event
    WHERE event.user_id = application.user_id AND event.application_id = application.id
      AND event.command = 'record_result' AND NOT event.reversed
  ) result ON true
  WHERE repayment.user_id = owner_id AND repayment.received_on IS NULL AND repayment.expected_amount > 0
  ORDER BY result.saved_on ASC NULLS LAST, listing.name, applicant.name, application.id;
END;
$$;
$definition$, 'ipo_data.', ipo_schema || '.');
END;
$migration$;

REVOKE ALL ON FUNCTION public.get_pending_ipo_repayments() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_pending_ipo_repayments() TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
