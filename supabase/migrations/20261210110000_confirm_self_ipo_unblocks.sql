BEGIN;

CREATE TABLE app_security.ipo_self_unblocks (
  application_id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  confirmed_on date NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Kolkata')::date
);
REVOKE ALL ON app_security.ipo_self_unblocks FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.get_self_ipo_unblocks()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT COALESCE(jsonb_agg(application_id), '[]'::jsonb)
  FROM app_security.ipo_self_unblocks WHERE user_id = auth.uid()
    AND public.is_finance_workspace_owner();
$$;

DO $setup$
DECLARE
  applications regclass := COALESCE(to_regclass('investment.ipo_applications'), to_regclass('public.ipo_applications'));
  demats regclass := COALESCE(to_regclass('investment.ipo_applicant_accounts'), to_regclass('public.ipo_applicant_accounts'));
  applicants regclass := COALESCE(to_regclass('investment.ipo_applicants'), to_regclass('public.ipo_applicants'));
  companies regclass := COALESCE(to_regclass('investment.ipo_companies'), to_regclass('public.ipo_companies'));
  events regclass := COALESCE(to_regclass('investment.ipo_events'), to_regclass('public.ipo_events'));
BEGIN
  EXECUTE format($statement$
    CREATE FUNCTION public.confirm_self_ipo_unblock(p_application_id uuid)
    RETURNS date LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $body$
    DECLARE owner_id uuid := auth.uid(); saved_date date;
    BEGIN
      IF owner_id IS NULL OR NOT public.is_finance_workspace_owner() THEN
        RAISE EXCEPTION 'The IPO portfolio is available only to the workspace owner.';
      END IF;
      PERFORM 1 FROM %s application
      JOIN %s demat ON demat.id = application.applicant_account_id AND demat.user_id = application.user_id
      JOIN %s holder ON holder.id = demat.applicant_id AND holder.user_id = application.user_id
      JOIN %s company ON company.id = application.company_id AND company.user_id = application.user_id
      WHERE application.id = p_application_id AND application.user_id = owner_id
        AND application.funding_method = 'direct' AND application.not_allotted
        AND application.funding_account_id IS NOT NULL AND holder.designation = 'self'
        AND NOT company.archived
      FOR UPDATE OF application;
      IF NOT FOUND THEN RAISE EXCEPTION 'Record your own not-allotted result before confirming the unblock.'; END IF;
      INSERT INTO app_security.ipo_self_unblocks (application_id, user_id)
      VALUES (p_application_id, owner_id)
      ON CONFLICT (application_id) DO UPDATE SET user_id = EXCLUDED.user_id
        WHERE app_security.ipo_self_unblocks.user_id = EXCLUDED.user_id
      RETURNING confirmed_on INTO saved_date;
      IF saved_date IS NULL THEN RAISE EXCEPTION 'This application is unavailable.'; END IF;
      RETURN saved_date;
    END;
    $body$;
  $statement$, applications, demats, applicants, companies);

  EXECUTE format($statement$
    CREATE OR REPLACE VIEW app_security.finance_ipo_commitments AS
    SELECT application.user_id, application.funding_account_id AS account_id,
      sum(CASE WHEN application.funding_method = 'friend' THEN application.amount
        ELSE COALESCE(application.invested_amount, application.amount) END) AS amount
    FROM %s application
    JOIN %s company ON company.id = application.company_id AND company.user_id = application.user_id
    JOIN %s demat ON demat.id = application.applicant_account_id AND demat.user_id = application.user_id
    JOIN %s holder ON holder.id = demat.applicant_id AND holder.user_id = application.user_id
    JOIN public.accounts account ON account.id = application.funding_account_id AND account.user_id = application.user_id
    LEFT JOIN app_security.ipo_self_unblocks released ON released.application_id = application.id
      AND released.user_id = application.user_id
    WHERE NOT company.archived AND NOT account.is_liability
      AND (application.funding_method = 'friend' OR NOT application.not_allotted
        OR (holder.designation = 'self' AND application.funding_method = 'direct'
          AND released.application_id IS NULL))
      AND application.application_date >= account.opening_balance_date
      AND application.application_date <= (now() AT TIME ZONE 'Asia/Kolkata')::date
      AND (public.ipo_application_can_change(application) OR
        (application.not_allotted AND holder.designation = 'self' AND application.funding_method = 'direct'
          AND released.application_id IS NULL))
      AND EXISTS (SELECT 1 FROM %s event WHERE event.user_id = application.user_id
        AND event.application_id = application.id AND event.command = 'application'
        AND event.payload ? 'portfolio_draft' AND NOT event.reversed)
    GROUP BY application.user_id, application.funding_account_id
  $statement$, applications, companies, demats, applicants, events);
END
$setup$;

REVOKE ALL ON FUNCTION public.get_self_ipo_unblocks(), public.confirm_self_ipo_unblock(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_self_ipo_unblocks(), public.confirm_self_ipo_unblock(uuid)
  TO authenticated;
REVOKE ALL ON app_security.finance_ipo_commitments FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
