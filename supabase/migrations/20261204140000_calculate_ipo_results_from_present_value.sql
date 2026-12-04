BEGIN;

CREATE OR REPLACE FUNCTION public.save_ipo_allotment_result(
  p_application_id uuid, p_allotted boolean, p_present_total_value numeric
)
RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF p_allotted IS NULL THEN
    RAISE EXCEPTION 'Choose an IPO result.';
  END IF;
  IF p_allotted AND p_present_total_value IS NULL THEN
    RAISE EXCEPTION 'Enter the present total value for an allotted IPO.';
  END IF;

  RETURN public.save_ipo_portfolio_result(p_application_id, NULL::numeric, p_present_total_value, NOT p_allotted);
END;
$$;

REVOKE ALL ON FUNCTION public.save_ipo_allotment_result(uuid, boolean, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_ipo_allotment_result(uuid, boolean, numeric) TO authenticated;

DO $migration$
DECLARE
  ipo_schema text := CASE WHEN to_regclass('investment.ipo_applications') IS NOT NULL
    THEN 'investment' ELSE 'public' END;
BEGIN
  EXECUTE replace($view$
CREATE OR REPLACE VIEW app_security.ipo_friend_repayments AS
SELECT a.user_id, a.id AS application_id,
  CASE WHEN a.not_allotted THEN a.amount
    ELSE greatest(a.amount + coalesce(
      a.present_total_value - coalesce(a.invested_amount, a.amount),
      a.realized_profit_loss, 0
    ), 0)
  END AS expected_amount,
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
  $view$, 'ipo_data.', ipo_schema || '.');
END;
$migration$;

NOTIFY pgrst, 'reload schema';

COMMIT;
