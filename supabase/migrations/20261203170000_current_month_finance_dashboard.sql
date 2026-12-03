BEGIN;

CREATE OR REPLACE FUNCTION public.get_finance_dashboard(p_month date, p_through date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner uuid := auth.uid();
  result jsonb;
BEGIN
  -- Reuse the authorised account summary, including savings movements and IPO commitments.
  result := public.get_finance_scope('ledger');
  IF p_month IS NULL OR p_through IS NULL OR p_month <> date_trunc('month', p_month::timestamp)::date
    OR p_through < p_month OR p_through >= (p_month + interval '1 month')::date THEN
    RAISE EXCEPTION 'Choose a valid dashboard month and end date.';
  END IF;

  RETURN result || jsonb_build_object('dashboard', (
    WITH flows AS (
      SELECT date_trunc('month', t.transaction_date::timestamp)::date AS month,
        COALESCE(sum(t.amount) FILTER (WHERE t.transaction_kind = 'income'), 0) AS income,
        COALESCE(sum(t.amount) FILTER (WHERE t.transaction_kind = 'expense'), 0) AS expense
      FROM public.transactions t
      WHERE t.user_id = owner AND t.transaction_date BETWEEN (p_month - interval '5 months')::date AND p_through
      GROUP BY 1
    ), categories AS (
      SELECT COALESCE(NULLIF(category_name, ''), 'Uncategorised') AS name, sum(amount) AS total
      FROM app_security.finance_ledger
      WHERE user_id = owner AND kind = 'expense' AND date BETWEEN p_month AND p_through
      GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 5
    ), recent AS (
      SELECT * FROM app_security.finance_ledger WHERE user_id = owner
      ORDER BY date DESC, time DESC NULLS LAST, id LIMIT 4
    )
    SELECT jsonb_build_object(
      'income', COALESCE((SELECT income FROM flows WHERE month = p_month), 0),
      'expense', COALESCE((SELECT expense FROM flows WHERE month = p_month), 0),
      'flows', COALESCE((SELECT jsonb_agg(to_jsonb(f) ORDER BY f.month) FROM flows f), '[]'::jsonb),
      'categories', COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.total DESC, c.name) FROM categories c), '[]'::jsonb),
      'recent', COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.date DESC, r.time DESC NULLS LAST, r.id) FROM recent r), '[]'::jsonb)
    )
  ));
END;
$$;

REVOKE ALL ON FUNCTION public.get_finance_dashboard(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_finance_dashboard(date, date) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
