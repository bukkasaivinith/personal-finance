BEGIN;

-- Portfolio applications reserve funds without creating a posted transaction.
-- Both schema layouts have the same IPO tables and application guard.
DO $setup$
DECLARE
  applications regclass := COALESCE(to_regclass('investment.ipo_applications'), to_regclass('public.ipo_applications'));
  companies regclass := COALESCE(to_regclass('investment.ipo_companies'), to_regclass('public.ipo_companies'));
  events regclass := COALESCE(to_regclass('investment.ipo_events'), to_regclass('public.ipo_events'));
BEGIN
  EXECUTE format('CREATE INDEX IF NOT EXISTS ipo_events_owner_application_idx ON %s (user_id, application_id)', events);
  EXECUTE format($statement$
    CREATE OR REPLACE VIEW app_security.finance_ipo_commitments AS
    SELECT application.user_id, application.funding_account_id AS account_id,
      sum(COALESCE(application.invested_amount, application.amount)) AS amount
    FROM %s application
    JOIN %s company ON company.id = application.company_id AND company.user_id = application.user_id
    JOIN public.accounts account ON account.id = application.funding_account_id AND account.user_id = application.user_id
    WHERE NOT company.archived AND NOT account.is_liability AND NOT application.not_allotted
      AND application.application_date >= account.opening_balance_date
      AND application.application_date <= (now() AT TIME ZONE 'Asia/Kolkata')::date
      -- The guard excludes applications already handled by posted IPO cash events.
      AND public.ipo_application_can_change(application)
      AND EXISTS (
        SELECT 1 FROM %s event
        WHERE event.user_id = application.user_id AND event.application_id = application.id
          AND event.command = 'application' AND event.payload ? 'portfolio_draft' AND NOT event.reversed
      )
    GROUP BY application.user_id, application.funding_account_id
  $statement$, applications, companies, events);
END
$setup$;

REVOKE ALL ON app_security.finance_ipo_commitments FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_finance_scope(p_scope text, p_month date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner uuid := auth.uid();
  result jsonb := jsonb_build_object('version', 1);
BEGIN
  PERFORM public.require_current_single_device_session();
  IF p_scope IN ('dashboard', 'ledger') THEN
    result := result || jsonb_build_object('accounts', COALESCE((
      SELECT jsonb_object_agg(ledger.account_id,
        jsonb_build_object('balance', ledger.balance, 'usage', ledger.usage) ||
        CASE WHEN ipo.amount IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('ipo_committed', ipo.amount) END)
      FROM app_security.finance_balances(owner, NULL) ledger
      LEFT JOIN app_security.finance_ipo_commitments ipo ON ipo.user_id = owner AND ipo.account_id = ledger.account_id
    ), '{}'::jsonb));
  END IF;
  IF p_scope = 'dashboard' THEN
    result := result || jsonb_build_object('dashboard', (
      WITH flows AS (
        SELECT date_trunc('month', transaction_date::timestamp)::date AS month,
          COALESCE(sum(amount) FILTER (WHERE transaction_kind = 'income'), 0) AS income,
          COALESCE(sum(amount) FILTER (WHERE transaction_kind = 'expense'), 0) AS expense
        FROM public.transactions WHERE user_id = owner
          AND transaction_date >= (p_month - interval '5 months')::date
          AND transaction_date < (p_month + interval '1 month')::date
        GROUP BY 1
      ), categories AS (
        SELECT COALESCE(NULLIF(category_name, ''), 'Uncategorised') AS name, sum(amount) AS total
        FROM app_security.finance_ledger WHERE user_id = owner AND kind = 'expense'
          AND date >= p_month AND date < (p_month + interval '1 month')::date
        GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 5
      ), recent AS (
        SELECT * FROM app_security.finance_ledger WHERE user_id = owner
        ORDER BY date DESC, time DESC NULLS LAST, id LIMIT 4
      )
      SELECT jsonb_build_object(
        'income', COALESCE(sum(amount) FILTER (WHERE transaction_kind = 'income'), 0),
        'expense', COALESCE(sum(amount) FILTER (WHERE transaction_kind = 'expense'), 0),
        'flows', COALESCE((SELECT jsonb_agg(to_jsonb(f)) FROM flows f), '[]'::jsonb),
        'categories', COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.total DESC, c.name) FROM categories c), '[]'::jsonb),
        'recent', COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.date DESC, r.time DESC NULLS LAST, r.id) FROM recent r), '[]'::jsonb)
      ) FROM public.transactions WHERE user_id = owner
    ));
  ELSIF p_scope = 'recurring' THEN
    result := result || jsonb_build_object('lastProcessed', COALESCE((
      SELECT jsonb_object_agg(recurring_entry_id, latest)
      FROM (SELECT recurring_entry_id, max(transaction_date) AS latest FROM public.transactions
        WHERE user_id = owner AND transaction_source = 'scheduled' AND recurring_entry_id IS NOT NULL
        GROUP BY recurring_entry_id) entries
    ), '{}'::jsonb));
  END IF;
  RETURN result;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
