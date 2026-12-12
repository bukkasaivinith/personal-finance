BEGIN;

-- Replace the signature while allowing older clients to omit the new time argument.
DROP FUNCTION public.record_split_payment(uuid,uuid,uuid,uuid,numeric,date);

CREATE FUNCTION public.record_split_payment(
  p_id uuid, p_bill_id uuid, p_participant_id uuid, p_account_id uuid, p_amount numeric, p_paid_on date, p_paid_time time DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner uuid := auth.uid();
  bill public.split_bills%ROWTYPE;
  owed numeric;
  paid numeric;
  expense_type uuid;
  payment_transaction uuid;
  payment_time time := COALESCE(p_paid_time, (now() AT TIME ZONE 'Asia/Kolkata')::time);
BEGIN
  PERFORM public.require_current_single_device_session();
  IF owner IS NULL THEN RAISE EXCEPTION 'Sign in to record a payment.'; END IF;
  SELECT * INTO bill FROM public.split_bills WHERE id = p_bill_id AND user_id = owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That split bill is unavailable.'; END IF;
  IF EXISTS (SELECT 1 FROM public.split_payments WHERE id = p_id AND user_id = owner) THEN
    IF NOT EXISTS (SELECT 1 FROM public.split_payments p WHERE p.id = p_id AND p.user_id = owner AND p.settlement_kind = 'payment'
      AND p.bill_id = p_bill_id AND p.participant_id IS NOT DISTINCT FROM p_participant_id
      AND p.account_id = p_account_id AND p.amount = p_amount AND p.paid_on = p_paid_on
      AND (p_paid_time IS NULL OR p.paid_time = p_paid_time)) THEN
      RAISE EXCEPTION 'This payment was already saved with different details. Reload the Split page.';
    END IF;
    RETURN p_id;
  END IF;
  IF p_id IS NULL OR p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount, 2)
    OR p_paid_on IS NULL OR p_paid_on < bill.bill_date OR payment_time >= time '24:00' THEN
    RAISE EXCEPTION 'Enter a valid payment amount, date and time.';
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
      transaction_date, transaction_time, account_id)
    VALUES (owner, bill.name, expense_type, bill.category_id, p_amount, p_paid_on, payment_time, p_account_id)
    RETURNING id INTO payment_transaction;
  END IF;
  INSERT INTO public.split_payments(id, bill_id, user_id, participant_id, account_id, amount, paid_on, paid_time, transaction_id)
  VALUES (p_id, bill.id, owner, p_participant_id, p_account_id, p_amount, p_paid_on, payment_time, payment_transaction);
  RETURN p_id;
END;
$$;


REVOKE ALL ON FUNCTION public.record_split_payment(uuid,uuid,uuid,uuid,numeric,date,time) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_split_payment(uuid,uuid,uuid,uuid,numeric,date,time) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
