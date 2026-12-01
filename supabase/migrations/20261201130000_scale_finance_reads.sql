BEGIN;

DO $$
DECLARE
  ledger regclass := COALESCE(to_regclass('personal_finance.transactions'), 'public.transactions'::regclass);
BEGIN
  EXECUTE format('CREATE INDEX IF NOT EXISTS finance_history_order_idx ON %s
    (user_id, transaction_date DESC, transaction_time DESC NULLS LAST, id)', ledger);
END;
$$;

-- Private, shared projections keep names and archived flags consistent on every page.
CREATE VIEW app_security.finance_ledger AS
SELECT t.user_id, t.id, t.name, t.transaction_kind AS kind, COALESCE(t.transaction_source, 'manual') AS source,
  t.category_id, CASE WHEN t.category_id IS NOT NULL THEN COALESCE(c.name, t.category_name) END AS category_name,
  c.emoji AS category_emoji,
  t.category_id IS NOT NULL AND NOT COALESCE(c.is_active AND c.deleted_at IS NULL, false) AS category_archived,
  t.amount, t.transaction_date AS date, t.transaction_time AS time, t.account_id,
  COALESCE(a.name, t.account_name) AS account_name,
  NOT COALESCE(a.is_active AND a.deleted_at IS NULL, false) AS account_archived,
  t.to_account_id, CASE WHEN t.to_account_id IS NOT NULL THEN COALESCE(dest.name, t.to_account_name) END AS to_account_name,
  t.to_account_id IS NOT NULL AND NOT COALESCE(dest.is_active AND dest.deleted_at IS NULL, false) AS to_account_archived,
  t.recurring_entry_id, t.investment_id
FROM public.transactions t
LEFT JOIN public.categories c ON c.id = t.category_id AND c.user_id = t.user_id
LEFT JOIN public.accounts a ON a.id = t.account_id AND a.user_id = t.user_id
LEFT JOIN public.accounts dest ON dest.id = t.to_account_id AND dest.user_id = t.user_id;

CREATE VIEW app_security.finance_statement AS
SELECT user_id, id AS ledger_id, id::text, name, kind, source, NULL::text AS savings_activity,
  category_id::text, category_name, category_emoji, category_archived, amount, date, time,
  account_id::text, account_name, account_archived, to_account_id::text, to_account_name,
  to_account_archived, recurring_entry_id, investment_id
FROM app_security.finance_ledger
UNION ALL
SELECT s.user_id, NULL::uuid, 'savings-opening:' || s.id,
  'Savings opening balance', 'savings', 'savings', 'opening',
  'savings', 'Savings', NULL, false, s.amount, s.saved_on, NULL::time,
  'savings:' || s.id, s.name || ' (Savings)', false, NULL, NULL, false, NULL, NULL
FROM public.savings_entries s
UNION ALL
SELECT m.user_id, NULL::uuid, 'savings-' || m.direction || ':' || m.id,
  (CASE WHEN m.direction = 'deposit' THEN 'Savings deposit' ELSE 'Savings withdrawal' END)
    || CASE WHEN m.note IS NOT NULL AND m.note <> '' THEN ' · ' || m.note ELSE '' END,
  'savings', 'savings', m.direction, 'savings', 'Savings', NULL, false, m.amount,
  (m.recorded_at AT TIME ZONE 'Asia/Kolkata')::date,
  date_trunc('second', m.recorded_at AT TIME ZONE 'Asia/Kolkata')::time,
  'savings:' || s.id, s.name || ' (Savings)', false, m.finance_account_id::text,
  m.finance_account_name, false, NULL, NULL
FROM public.savings_movements m
JOIN public.savings_entries s ON s.id = m.savings_entry_id AND s.user_id = m.user_id;

CREATE FUNCTION app_security.finance_balances(p_owner uuid, p_cutoff date)
RETURNS TABLE (account_id uuid, balance numeric, usage bigint)
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  WITH owned_accounts AS (
    SELECT id, opening_balance, opening_balance_date, is_liability
    FROM public.accounts WHERE user_id = p_owner
      AND (p_cutoff IS NULL OR opening_balance_date <= p_cutoff)
  ), entries AS (
    SELECT t.account_id AS id, t.transaction_date AS date,
      CASE WHEN t.transaction_kind = 'income' THEN t.amount ELSE -t.amount END AS delta
    FROM public.transactions t WHERE t.user_id = p_owner AND (p_cutoff IS NULL OR t.transaction_date <= p_cutoff)
    UNION ALL
    SELECT t.to_account_id, t.transaction_date,
      CASE WHEN t.transaction_kind = 'transfer' THEN t.amount ELSE 0 END
    FROM public.transactions t WHERE t.user_id = p_owner AND t.to_account_id IS NOT NULL
      AND (p_cutoff IS NULL OR t.transaction_date <= p_cutoff)
  ), totals AS (
    SELECT e.id, sum(e.delta) FILTER (WHERE e.date >= a.opening_balance_date) AS delta, count(*) AS usage
    FROM entries e JOIN owned_accounts a ON a.id = e.id GROUP BY e.id
  ), savings AS (
    SELECT m.finance_account_id, sum(CASE WHEN m.direction = 'deposit' THEN -m.amount ELSE m.amount END) AS delta
    FROM public.savings_movements m WHERE m.user_id = p_owner AND m.finance_account_id IS NOT NULL
      AND (p_cutoff IS NULL OR (m.recorded_at AT TIME ZONE 'Asia/Kolkata')::date <= p_cutoff)
    GROUP BY m.finance_account_id
  )
  SELECT a.id,
    (CASE WHEN a.is_liability THEN -a.opening_balance ELSE a.opening_balance END)
      + COALESCE(t.delta, 0) + COALESCE(s.delta, 0), COALESCE(t.usage, 0)
  FROM owned_accounts a LEFT JOIN totals t ON t.id = a.id LEFT JOIN savings s ON s.finance_account_id = a.id;
$$;

CREATE FUNCTION public.get_finance_scope(p_scope text, p_month date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner uuid := auth.uid();
  result jsonb := jsonb_build_object('version', 1);
BEGIN
  PERFORM public.require_current_single_device_session();
  IF p_scope IN ('dashboard', 'ledger') THEN
    result := result || jsonb_build_object('accounts', COALESCE((
      SELECT jsonb_object_agg(account_id, jsonb_build_object('balance', balance, 'usage', usage))
      FROM app_security.finance_balances(owner, NULL)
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

CREATE FUNCTION app_security.finance_filtered_rows(
  p_owner uuid, p_filters jsonb, p_savings boolean, p_history_search boolean
)
RETURNS SETOF app_security.finance_statement LANGUAGE sql STABLE AS $$
  SELECT r.* FROM app_security.finance_statement r
  CROSS JOIN LATERAL (SELECT COALESCE(lower(btrim(p_filters->>'search')), '') AS term) search
  WHERE r.user_id = p_owner AND (p_savings OR r.ledger_id IS NOT NULL)
    AND (NULLIF(p_filters->>'from', '') IS NULL OR r.date >= NULLIF(p_filters->>'from', '')::date)
    AND (NULLIF(p_filters->>'to', '') IS NULL OR r.date <= NULLIF(p_filters->>'to', '')::date)
    AND (COALESCE(p_filters->>'kind', 'all') = 'all' OR r.kind = p_filters->>'kind')
    AND (COALESCE(p_filters->>'source', 'all') = 'all' OR r.source = p_filters->>'source')
    AND (NULLIF(p_filters->>'category', '') IS NULL OR COALESCE(r.category_id, 'uncategorised') = p_filters->>'category')
    AND (NULLIF(p_filters->>'account', '') IS NULL OR p_filters->>'account' IN (r.account_id, r.to_account_id))
    AND (NULLIF(p_filters->>'minAmount', '') IS NULL OR r.amount >= NULLIF(p_filters->>'minAmount', '')::numeric)
    AND (NULLIF(p_filters->>'maxAmount', '') IS NULL OR r.amount <= NULLIF(p_filters->>'maxAmount', '')::numeric)
    AND (
      search.term = '' OR strpos(lower(r.name), search.term) > 0
      OR strpos(lower(r.category_name), search.term) > 0
      OR strpos(CASE r.kind WHEN 'transfer' THEN 'transfer between accounts' WHEN 'savings' THEN NULL ELSE r.kind END, search.term) > 0
      OR (NOT p_history_search AND (strpos(lower(r.account_name), search.term) > 0
        OR strpos(lower(r.to_account_name), search.term) > 0))
    );
$$;

CREATE FUNCTION public.get_finance_rows(
  p_filters jsonb DEFAULT '{}', p_savings boolean DEFAULT false, p_history_search boolean DEFAULT false,
  p_offset integer DEFAULT 0, p_limit integer DEFAULT 25, p_totals boolean DEFAULT true
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner uuid := auth.uid();
  rows jsonb;
  totals jsonb := '{}'::jsonb;
  unfiltered_ledger boolean := NOT p_savings AND (p_filters - 'kind' - 'search') = '{}'::jsonb
    AND COALESCE(p_filters->>'kind', 'all') = 'all'
    AND COALESCE(btrim(p_filters->>'search'), '') = '';
BEGIN
  PERFORM public.require_current_single_device_session();
  IF unfiltered_ledger THEN
    IF p_totals THEN
      SELECT jsonb_build_object('total', count(*),
        'income', COALESCE(sum(amount) FILTER (WHERE transaction_kind = 'income'), 0),
        'expense', COALESCE(sum(amount) FILTER (WHERE transaction_kind = 'expense'), 0),
        'hasAny', count(*) > 0)
      INTO totals FROM public.transactions WHERE user_id = owner;
    END IF;
    WITH page_ids AS MATERIALIZED (
      SELECT id FROM public.transactions WHERE user_id = owner
      ORDER BY transaction_date DESC, transaction_time DESC NULLS LAST, id
      OFFSET greatest(0, p_offset) LIMIT least(greatest(p_limit, 1), 1000)
    )
    SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.date DESC, r.time DESC NULLS LAST, r.id), '[]'::jsonb)
    INTO rows FROM page_ids p JOIN app_security.finance_ledger r ON r.id = p.id AND r.user_id = owner;
    RETURN totals || jsonb_build_object('rows', rows);
  END IF;
  IF p_totals THEN
    SELECT jsonb_build_object('total', count(*),
      'income', COALESCE(sum(amount) FILTER (WHERE kind = 'income'), 0),
      'expense', COALESCE(sum(amount) FILTER (WHERE kind = 'expense'), 0),
      'hasAny', EXISTS (SELECT 1 FROM public.transactions WHERE user_id = owner))
    INTO totals FROM app_security.finance_filtered_rows(owner, p_filters, p_savings, p_history_search);
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.date DESC, r.time DESC NULLS LAST, r.ledger_id, r.id), '[]'::jsonb)
  INTO rows FROM (
    SELECT * FROM app_security.finance_filtered_rows(owner, p_filters, p_savings, p_history_search)
    ORDER BY date DESC, time DESC NULLS LAST, ledger_id, id OFFSET greatest(0, p_offset)
    LIMIT least(greatest(p_limit, 1), 1000)
  ) r;
  RETURN totals || jsonb_build_object('rows', rows);
END;
$$;

CREATE FUNCTION public.get_finance_facets(p_from date DEFAULT NULL, p_to date DEFAULT NULL, p_savings boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner uuid := auth.uid();
BEGIN
  PERFORM public.require_current_single_device_session();
  RETURN (
    WITH period AS MATERIALIZED (
      SELECT date, account_id, account_name, to_account_id, to_account_name, category_id, category_name, kind, source
      FROM app_security.finance_statement WHERE user_id = owner AND (p_savings OR ledger_id IS NOT NULL)
        AND (p_from IS NULL OR date >= p_from) AND (p_to IS NULL OR date <= p_to)
    ), facets AS (
      SELECT DISTINCT account_id, account_name, to_account_id, to_account_name, category_id, category_name, kind, source
      FROM period
    )
    SELECT jsonb_build_object('from', min(date), 'to', max(date),
      'facets', COALESCE((SELECT jsonb_agg(to_jsonb(f)) FROM facets f), '[]'::jsonb))
    FROM period
  );
END;
$$;

CREATE FUNCTION public.get_finance_analysis(
  p_filters jsonb, p_cutoff date, p_grain text, p_previous jsonb DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner uuid := auth.uid();
  grain text := CASE WHEN p_grain IN ('day', 'month', 'year') THEN p_grain ELSE 'month' END;
BEGIN
  PERFORM public.require_current_single_device_session();
  RETURN (
    WITH matching AS MATERIALIZED (
      SELECT * FROM app_security.finance_filtered_rows(owner, p_filters, true, false)
    ), groups AS (
      SELECT 'categories' AS bucket, COALESCE(category_id, 'uncategorised') AS id,
        COALESCE(min(category_name), 'Uncategorised') AS name, sum(amount) AS total
      FROM matching WHERE kind = 'expense' GROUP BY 2
      UNION ALL
      SELECT 'types', kind, kind, sum(amount) FROM matching WHERE kind <> 'savings' GROUP BY kind
      UNION ALL
      SELECT 'accounts', account_id, min(account_name), sum(CASE WHEN kind = 'income' THEN amount ELSE -amount END)
      FROM matching WHERE kind IN ('income', 'expense') GROUP BY account_id
      UNION ALL
      SELECT 'savings', account_id, min(account_name), sum(CASE WHEN savings_activity = 'withdrawal' THEN -amount ELSE amount END)
      FROM matching WHERE kind = 'savings' GROUP BY account_id
    ), trend AS (
      SELECT date_trunc(grain, date::timestamp)::date AS date, kind, savings_activity, sum(amount) AS amount
      FROM matching GROUP BY 1, 2, 3
    ), first_page AS (
      SELECT * FROM matching ORDER BY date DESC, time DESC NULLS LAST, ledger_id, id LIMIT 25
    )
    SELECT jsonb_build_object(
      'income', COALESCE(sum(amount) FILTER (WHERE kind = 'income'), 0),
      'expense', COALESCE(sum(amount) FILTER (WHERE kind = 'expense'), 0),
      'total', count(*),
      'savingsDeposits', COALESCE(sum(amount) FILTER (WHERE savings_activity = 'deposit' AND (to_account_id IS NOT NULL OR NULLIF(to_account_name, '') IS NOT NULL)), 0),
      'largestExpense', (SELECT jsonb_build_object('name', name, 'amount', amount) FROM matching WHERE kind = 'expense' ORDER BY amount DESC, ledger_id LIMIT 1),
      'largestIncome', (SELECT jsonb_build_object('name', name, 'amount', amount) FROM matching WHERE kind = 'income' ORDER BY amount DESC, ledger_id LIMIT 1),
      'groups', COALESCE((SELECT jsonb_agg(to_jsonb(g)) FROM groups g), '[]'::jsonb),
      'trend', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM trend t), '[]'::jsonb),
      'rows', COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.date DESC, p.time DESC NULLS LAST, p.ledger_id, p.id) FROM first_page p), '[]'::jsonb),
      'balances', COALESCE((SELECT jsonb_object_agg(account_id, balance) FROM app_security.finance_balances(owner, p_cutoff)), '{}'::jsonb),
      'previous', CASE WHEN p_previous IS NOT NULL THEN (SELECT jsonb_build_object(
        'income', COALESCE(sum(amount) FILTER (WHERE kind = 'income'), 0),
        'expense', COALESCE(sum(amount) FILTER (WHERE kind = 'expense'), 0))
        FROM app_security.finance_filtered_rows(owner, p_filters || p_previous, true, false)) END
    ) FROM matching
  );
END;
$$;

REVOKE ALL ON app_security.finance_ledger, app_security.finance_statement FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_security.finance_balances(uuid, date),
  app_security.finance_filtered_rows(uuid, jsonb, boolean, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_finance_scope(text, date),
  public.get_finance_rows(jsonb, boolean, boolean, integer, integer, boolean),
  public.get_finance_facets(date, date, boolean), public.get_finance_analysis(jsonb, date, text, jsonb)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_finance_scope(text, date),
  public.get_finance_rows(jsonb, boolean, boolean, integer, integer, boolean),
  public.get_finance_facets(date, date, boolean), public.get_finance_analysis(jsonb, date, text, jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
