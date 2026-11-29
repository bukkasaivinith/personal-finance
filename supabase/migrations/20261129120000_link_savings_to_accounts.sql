BEGIN;

ALTER TABLE public.savings_movements
  ADD COLUMN finance_account_id uuid REFERENCES public.accounts(id) ON DELETE SET NULL,
  ADD COLUMN finance_account_name text;

CREATE INDEX savings_movements_finance_account_idx
  ON public.savings_movements(user_id, finance_account_id) WHERE finance_account_id IS NOT NULL;

CREATE FUNCTION public.record_savings_movement(
  p_savings_entry_id uuid, p_request_id uuid, p_direction text, p_amount numeric, p_note text, p_finance_account_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  caller uuid := auth.uid();
  account public.savings_accounts%ROWTYPE;
  movement public.savings_movements%ROWTYPE;
  clean_note text := btrim(COALESCE(p_note, ''));
  finance_account_name text;
BEGIN
  IF caller IS NULL OR public.is_finance_user_active(caller) IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign in again to update your savings.';
  END IF;
  IF p_request_id IS NULL OR p_direction IS NULL OR p_direction NOT IN ('deposit', 'withdrawal') THEN
    RAISE EXCEPTION 'Choose whether to add or withdraw savings.';
  END IF;
  IF p_amount IS NULL OR p_amount NOT BETWEEN 0.01 AND 999999999999.99 OR p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'Enter a positive amount with up to two decimal places.';
  END IF;
  IF length(clean_note) > 140 THEN RAISE EXCEPTION 'Keep the note to 140 characters or fewer.'; END IF;

  -- Serialize savings withdrawals and retries for this savings account.
  PERFORM 1 FROM public.savings_entries WHERE id = p_savings_entry_id AND user_id = caller FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This savings account is no longer available.'; END IF;
  SELECT * INTO STRICT account FROM public.savings_accounts WHERE id = p_savings_entry_id AND user_id = caller;

  SELECT * INTO movement FROM public.savings_movements WHERE id = p_request_id AND user_id = caller;
  IF FOUND THEN
    IF movement.savings_entry_id <> p_savings_entry_id OR movement.direction <> p_direction
       OR movement.amount <> p_amount OR movement.note <> clean_note
       OR movement.finance_account_id IS DISTINCT FROM p_finance_account_id THEN
      RAISE EXCEPTION 'This request was already used for a different savings entry.';
    END IF;
  ELSE
    IF p_direction = 'withdrawal' AND p_amount > account.balance THEN
      RAISE EXCEPTION 'The withdrawal exceeds the available savings balance.';
    END IF;
    IF p_finance_account_id IS NOT NULL THEN
      SELECT source_account.name INTO finance_account_name
      FROM public.accounts AS source_account
      WHERE source_account.id = p_finance_account_id AND source_account.user_id = caller
        AND source_account.is_active AND source_account.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.ipo_cash_accounts AS custody WHERE custody.account_id = source_account.id)
      FOR SHARE OF source_account;
      IF NOT FOUND THEN RAISE EXCEPTION 'That account is no longer available.'; END IF;
    END IF;
    -- Both balances derive from this record, including when a request is retried.
    INSERT INTO public.savings_movements (id, savings_entry_id, user_id, direction, amount, note, recorded_at,
      finance_account_id, finance_account_name)
    VALUES (p_request_id, p_savings_entry_id, caller, p_direction, p_amount, clean_note,
      GREATEST(clock_timestamp(), account.last_activity_at + interval '1 microsecond'),
      p_finance_account_id, finance_account_name)
    RETURNING * INTO movement;
    SELECT * INTO STRICT account FROM public.savings_accounts WHERE id = p_savings_entry_id AND user_id = caller;
  END IF;

  RETURN jsonb_build_object('account', to_jsonb(account) - 'user_id', 'movement', to_jsonb(movement) - 'user_id');
END;
$$;

CREATE OR REPLACE FUNCTION public.record_savings_movement(
  p_savings_entry_id uuid, p_request_id uuid, p_direction text, p_amount numeric, p_note text
)
RETURNS jsonb
LANGUAGE sql SET search_path = pg_catalog
AS $$
  SELECT public.record_savings_movement(p_savings_entry_id, p_request_id, p_direction, p_amount, p_note, NULL::uuid);
$$;

CREATE FUNCTION public.get_finance_savings_summary()
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
    'balance', COALESCE(sum(savings_account.balance), 0),
    'account_count', count(*),
    'account_changes', COALESCE((
      SELECT jsonb_object_agg(finance_account_id, change)
      FROM (
        SELECT movement.finance_account_id,
          sum(CASE movement.direction WHEN 'deposit' THEN -movement.amount ELSE movement.amount END) AS change
        FROM public.savings_movements AS movement
        WHERE movement.user_id = auth.uid() AND movement.finance_account_id IS NOT NULL
        GROUP BY movement.finance_account_id
      ) AS adjustments
    ), '{}'::jsonb)
  )
  FROM public.savings_accounts AS savings_account
  WHERE savings_account.user_id = auth.uid();
$$;

REVOKE ALL ON FUNCTION public.record_savings_movement(uuid, uuid, text, numeric, text, uuid),
  public.get_finance_savings_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_savings_movement(uuid, uuid, text, numeric, text, uuid),
  public.get_finance_savings_summary() TO authenticated;

COMMIT;
