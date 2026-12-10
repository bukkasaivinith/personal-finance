BEGIN;

CREATE FUNCTION public.manage_savings_movement(
  p_movement_id uuid, p_action text, p_amount numeric DEFAULT NULL,
  p_note text DEFAULT NULL, p_finance_account_id uuid DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner_id uuid := auth.uid();
  original public.savings_movements%ROWTYPE;
  savings public.savings_accounts%ROWTYPE;
  linked_name text;
  running_balance numeric;
BEGIN
  IF owner_id IS NULL OR public.is_finance_user_active(owner_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign in again to update your savings.';
  END IF;
  IF p_action NOT IN ('edit', 'delete') THEN RAISE EXCEPTION 'Choose an action.'; END IF;

  SELECT * INTO original FROM public.savings_movements
  WHERE id = p_movement_id AND user_id = owner_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'This savings transaction is no longer available.'; END IF;
  PERFORM 1 FROM public.savings_entries
  WHERE id = original.savings_entry_id AND user_id = owner_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This savings account is no longer available.'; END IF;
  SELECT * INTO original FROM public.savings_movements
  WHERE id = p_movement_id AND user_id = owner_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This savings transaction is no longer available.'; END IF;

  IF p_action = 'delete' THEN
    DELETE FROM public.savings_movements WHERE id = original.id AND user_id = owner_id;
  ELSE
    IF p_amount IS NULL OR p_amount NOT BETWEEN 0.01 AND 999999999999.99
      OR p_amount <> round(p_amount, 2) THEN
      RAISE EXCEPTION 'Enter a positive amount with up to two decimal places.';
    END IF;
    IF length(btrim(COALESCE(p_note, ''))) > 140 THEN
      RAISE EXCEPTION 'Keep the note to 140 characters or fewer.';
    END IF;
    IF p_finance_account_id IS NOT NULL THEN
      SELECT account.name INTO linked_name FROM public.accounts account
      WHERE account.id = p_finance_account_id AND account.user_id = owner_id
        AND account.is_active AND account.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.ipo_cash_accounts custody WHERE custody.account_id = account.id)
      FOR SHARE OF account;
      IF NOT FOUND THEN RAISE EXCEPTION 'That account is no longer available.'; END IF;
    END IF;
    UPDATE public.savings_movements SET amount = p_amount, note = btrim(COALESCE(p_note, '')),
      finance_account_id = p_finance_account_id, finance_account_name = linked_name
    WHERE id = original.id AND user_id = owner_id;
  END IF;

  SELECT amount INTO running_balance FROM public.savings_entries
  WHERE id = original.savings_entry_id AND user_id = owner_id;
  IF EXISTS (
    SELECT 1 FROM (
      SELECT running_balance + sum(CASE direction WHEN 'deposit' THEN amount ELSE -amount END)
        OVER (ORDER BY recorded_at, id ROWS UNBOUNDED PRECEDING) AS balance
      FROM public.savings_movements
      WHERE savings_entry_id = original.savings_entry_id AND user_id = owner_id
    ) history WHERE history.balance < 0
  ) THEN RAISE EXCEPTION 'This change would make a past savings balance negative.'; END IF;

  SELECT * INTO STRICT savings FROM public.savings_accounts
  WHERE id = original.savings_entry_id AND user_id = owner_id;
  RETURN jsonb_build_object('account', to_jsonb(savings) - 'user_id');
END;
$$;

REVOKE ALL ON FUNCTION public.manage_savings_movement(uuid,text,numeric,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.manage_savings_movement(uuid,text,numeric,text,uuid) TO authenticated;

COMMIT;
