BEGIN;

ALTER TABLE public.split_payments
  ADD COLUMN settlement_kind text NOT NULL DEFAULT 'payment'
    CHECK (settlement_kind IN ('payment', 'waiver')),
  ADD COLUMN paid_time time without time zone;
ALTER TABLE public.split_payments ALTER COLUMN account_id DROP NOT NULL;
ALTER TABLE public.split_payments ADD CONSTRAINT split_payment_account_required
  CHECK (settlement_kind = 'waiver' OR account_id IS NOT NULL);

-- Waivers settle a share without moving cash. A receivable waived by the user
-- becomes an expense; a payable waived by a friend only clears the debt.
CREATE FUNCTION public.record_split_waiver(
  p_id uuid, p_bill_id uuid, p_participant_id uuid, p_amount numeric,
  p_waived_on date, p_waived_time time without time zone, p_category_id uuid DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner uuid := auth.uid();
  bill public.split_bills%ROWTYPE;
  part public.split_participants%ROWTYPE;
  previous public.split_payments%ROWTYPE;
  owed numeric;
  settled numeric;
  expense_type uuid;
  expense_category uuid;
  expense_transaction uuid;
  expense_account uuid;
BEGIN
  PERFORM public.require_current_single_device_session();
  IF owner IS NULL THEN RAISE EXCEPTION 'Sign in to waive an amount.'; END IF;
  SELECT * INTO bill FROM public.split_bills WHERE id = p_bill_id AND user_id = owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That split bill is unavailable.'; END IF;
  IF p_id IS NULL OR p_amount IS NULL OR p_amount <= 0 OR p_amount > 999999999999.99
    OR p_amount <> round(p_amount, 2) OR p_waived_on IS NULL OR p_waived_on < bill.bill_date
    OR p_waived_time IS NULL OR p_waived_time >= time '24:00' THEN
    RAISE EXCEPTION 'Enter a valid waiver amount, date and time.';
  END IF;
  IF bill.payer = 'me' THEN
    SELECT * INTO part FROM public.split_participants
      WHERE id = p_participant_id AND bill_id = bill.id AND user_id = owner;
    IF NOT FOUND THEN RAISE EXCEPTION 'Choose a person on this bill.'; END IF;
    owed := part.share;
    expense_category := COALESCE(p_category_id, part.category_id, bill.category_id);
    expense_account := bill.account_id;
  ELSE
    IF p_participant_id IS NOT NULL OR p_category_id IS NOT NULL THEN
      RAISE EXCEPTION 'This waiver clears your own share without an expense.';
    END IF;
    owed := bill.my_share;
  END IF;

  -- The bill lock serializes waivers and repayments. Retries must match the
  -- original request, including its category and exact date and time.
  SELECT * INTO previous FROM public.split_payments WHERE id = p_id AND user_id = owner;
  IF FOUND THEN
    IF previous.settlement_kind <> 'waiver' OR previous.bill_id <> bill.id
      OR previous.participant_id IS DISTINCT FROM p_participant_id
      OR previous.amount <> p_amount OR previous.paid_on <> p_waived_on
      OR previous.paid_time IS DISTINCT FROM p_waived_time
      OR previous.account_id IS DISTINCT FROM expense_account
      OR (bill.payer = 'me' AND NOT EXISTS (
        SELECT 1 FROM public.transactions WHERE id = previous.transaction_id
          AND user_id = owner AND category_id = expense_category)) THEN
      RAISE EXCEPTION 'This waiver was already saved with different details. Reload the Split page.';
    END IF;
    RETURN p_id;
  END IF;
  SELECT COALESCE(sum(amount), 0) INTO settled FROM public.split_payments
    WHERE bill_id = bill.id AND user_id = owner
      AND (bill.payer = 'friend' OR participant_id = p_participant_id);
  IF settled + p_amount > owed THEN
    RAISE EXCEPTION 'This waiver exceeds the amount still owed.';
  END IF;

  IF bill.payer = 'me' THEN
    IF NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = expense_account AND user_id = owner
      AND is_active AND deleted_at IS NULL AND opening_balance_date <= p_waived_on) THEN
      RAISE EXCEPTION 'The original bill account must be active to record this expense.';
    END IF;
    SELECT id INTO expense_type FROM public.transaction_types
      WHERE user_id = owner AND kind = 'expense' AND is_standard AND is_active AND deleted_at IS NULL LIMIT 1;
    IF expense_type IS NULL THEN RAISE EXCEPTION 'The expense transaction type is unavailable.'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.categories c JOIN public.category_transaction_types l ON l.category_id = c.id
      WHERE c.id = expense_category AND c.user_id = owner AND c.is_active AND c.deleted_at IS NULL
        AND l.user_id = owner AND l.transaction_type_id = expense_type) THEN
      RAISE EXCEPTION 'Choose an active expense category for the waived amount.';
    END IF;
    INSERT INTO public.transactions(user_id, name, transaction_type_id, category_id, amount,
      transaction_date, transaction_time, account_id)
    VALUES (owner, left('Split waived: ' || bill.name || ' / ' || part.name, 60), expense_type,
      expense_category, p_amount, p_waived_on, p_waived_time, expense_account)
    RETURNING id INTO expense_transaction;
  END IF;
  INSERT INTO public.split_payments(id, bill_id, user_id, participant_id, account_id, amount,
    paid_on, paid_time, transaction_id, settlement_kind)
  VALUES (p_id, bill.id, owner, p_participant_id, expense_account, p_amount,
    p_waived_on, p_waived_time, expense_transaction, 'waiver');
  RETURN p_id;
END;
$$;
REVOKE ALL ON FUNCTION public.record_split_waiver(uuid,uuid,uuid,numeric,date,time,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_split_waiver(uuid,uuid,uuid,numeric,date,time,uuid) TO authenticated;

-- The waived receivable's expense is visible in reports, but its bank debit
-- was already included when the full bill was paid. Offset that debit exactly
-- once on the same date. Friend-waived payables have no expense or cash entry.
CREATE OR REPLACE FUNCTION app_security.finance_balances(p_owner uuid, p_cutoff date)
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
    UNION ALL
    SELECT b.account_id, b.bill_date, b.my_share - b.total_amount
    FROM public.split_bills b WHERE b.user_id = p_owner AND b.payer = 'me'
      AND (p_cutoff IS NULL OR b.bill_date <= p_cutoff)
    UNION ALL
    SELECT s.account_id, s.paid_on, s.amount
    FROM public.split_payments s JOIN public.split_bills b ON b.id = s.bill_id AND b.user_id = s.user_id
    WHERE s.user_id = p_owner AND ((s.settlement_kind = 'payment' AND b.payer = 'me')
      OR (s.settlement_kind = 'waiver' AND s.transaction_id IS NOT NULL))
      AND (p_cutoff IS NULL OR s.paid_on <= p_cutoff)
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

-- Repayments count waived amounts as settled and cannot reuse a waiver request ID.
CREATE OR REPLACE FUNCTION public.record_split_payment(
  p_id uuid, p_bill_id uuid, p_participant_id uuid, p_account_id uuid, p_amount numeric, p_paid_on date
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner uuid := auth.uid();
  bill public.split_bills%ROWTYPE;
  owed numeric;
  paid numeric;
  expense_type uuid;
  payment_transaction uuid;
BEGIN
  PERFORM public.require_current_single_device_session();
  IF owner IS NULL THEN RAISE EXCEPTION 'Sign in to record a payment.'; END IF;
  SELECT * INTO bill FROM public.split_bills WHERE id = p_bill_id AND user_id = owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That split bill is unavailable.'; END IF;
  IF EXISTS (SELECT 1 FROM public.split_payments WHERE id = p_id AND user_id = owner) THEN
    IF NOT EXISTS (SELECT 1 FROM public.split_payments p WHERE p.id = p_id AND p.user_id = owner AND p.settlement_kind = 'payment'
      AND p.bill_id = p_bill_id AND p.participant_id IS NOT DISTINCT FROM p_participant_id
      AND p.account_id = p_account_id AND p.amount = p_amount AND p.paid_on = p_paid_on) THEN
      RAISE EXCEPTION 'This payment was already saved with different details. Reload the Split page.';
    END IF;
    RETURN p_id;
  END IF;
  IF p_id IS NULL OR p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount, 2)
    OR p_paid_on IS NULL OR p_paid_on < bill.bill_date THEN
    RAISE EXCEPTION 'Enter a valid payment amount and date.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = p_account_id AND user_id = owner
      AND is_active AND deleted_at IS NULL AND opening_balance_date <= p_paid_on) THEN
    RAISE EXCEPTION 'Choose an active account available on the payment date.';
  END IF;
  IF bill.payer = 'me' THEN
    SELECT share INTO owed FROM public.split_participants
      WHERE id = p_participant_id AND bill_id = bill.id AND user_id = owner;
    IF owed IS NULL THEN RAISE EXCEPTION 'Choose a person on this bill.'; END IF;
    SELECT COALESCE(sum(amount), 0) INTO paid FROM public.split_payments
      WHERE bill_id = bill.id AND participant_id = p_participant_id;
  ELSE
    IF p_participant_id IS NOT NULL THEN RAISE EXCEPTION 'This payment is for your own share.'; END IF;
    owed := bill.my_share;
    SELECT COALESCE(sum(amount), 0) INTO paid FROM public.split_payments WHERE bill_id = bill.id;
    SELECT id INTO expense_type FROM public.transaction_types
      WHERE user_id = owner AND kind = 'expense' AND is_standard AND is_active AND deleted_at IS NULL LIMIT 1;
    IF expense_type IS NULL THEN RAISE EXCEPTION 'The expense transaction type is unavailable.'; END IF;
  END IF;
  IF paid + p_amount > owed THEN RAISE EXCEPTION 'This payment exceeds the amount still owed.'; END IF;
  IF bill.payer = 'friend' THEN
    INSERT INTO public.transactions(user_id, name, transaction_type_id, category_id, amount,
      transaction_date, account_id)
    VALUES (owner, bill.name, expense_type, bill.category_id, p_amount, p_paid_on, p_account_id)
    RETURNING id INTO payment_transaction;
  END IF;
  INSERT INTO public.split_payments(id, bill_id, user_id, participant_id, account_id, amount, paid_on, transaction_id)
  VALUES (p_id, bill.id, owner, p_participant_id, p_account_id, p_amount, p_paid_on, payment_transaction);
  RETURN p_id;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
