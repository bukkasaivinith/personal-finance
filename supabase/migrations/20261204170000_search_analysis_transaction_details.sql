BEGIN;

CREATE OR REPLACE FUNCTION app_security.finance_filtered_rows(
  p_owner uuid, p_filters jsonb, p_savings boolean, p_history_search boolean
)
RETURNS SETOF app_security.finance_statement LANGUAGE sql STABLE AS $$
  WITH search AS (
    SELECT COALESCE(lower(btrim(p_filters->>'search')), '') AS term
  ), terms AS (
    SELECT term, translate(term, '₹, ', '') AS amount_text,
      regexp_replace(term, '\msept\M', 'sep', 'g') AS date_text
    FROM search
  )
  SELECT r.* FROM app_security.finance_statement r
  CROSS JOIN terms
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
      term = '' OR strpos(lower(r.name), term) > 0
      OR strpos(lower(r.category_name), term) > 0
      OR strpos(CASE r.kind WHEN 'transfer' THEN 'transfer between accounts' WHEN 'savings' THEN NULL ELSE r.kind END, term) > 0
      OR (NOT p_history_search AND (
        strpos(lower(r.account_name), term) > 0
        OR strpos(lower(r.to_account_name), term) > 0
        OR strpos(CASE r.source WHEN 'investment' THEN 'investments' ELSE r.source END, term) > 0
        OR (nullif(r.category_name, '') IS NULL AND strpos('uncategorised', term) > 0)
        OR r.amount = CASE WHEN amount_text ~ '^[0-9]{1,14}([.][0-9]{1,2})?$' THEN amount_text::numeric END
        OR strpos(to_char(r.date, 'YYYY-MM-DD'), term) > 0
        OR strpos(lower(to_char(r.date, 'DD Mon YYYY')), date_text) > 0
      ))
    );
$$;

COMMIT;
