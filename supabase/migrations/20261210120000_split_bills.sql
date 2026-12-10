BEGIN;

CREATE TABLE public.split_bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  bill_date date NOT NULL,
  payer text NOT NULL CHECK (payer IN ('me', 'friend')),
  payer_name text CHECK (payer_name IS NULL OR char_length(btrim(payer_name)) BETWEEN 1 AND 80),
  total_amount numeric(14,2) NOT NULL CHECK (total_amount > 0),
  my_share numeric(14,2) NOT NULL CHECK (my_share > 0 AND my_share <= total_amount),
  category_id uuid NOT NULL,
  account_id uuid,
  my_transaction_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((payer = 'me' AND account_id IS NOT NULL AND my_transaction_id IS NOT NULL AND payer_name IS NULL)
    OR (payer = 'friend' AND account_id IS NULL AND my_transaction_id IS NULL AND payer_name IS NOT NULL))
);
CREATE INDEX split_bills_owner_date_idx ON public.split_bills(user_id, bill_date DESC, id);

CREATE TABLE public.split_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id uuid NOT NULL REFERENCES public.split_bills(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  category_id uuid,
  share numeric(14,2) NOT NULL CHECK (share > 0)
);
CREATE INDEX split_participants_bill_idx ON public.split_participants(bill_id);

CREATE TABLE public.split_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id uuid NOT NULL REFERENCES public.split_bills(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  participant_id uuid REFERENCES public.split_participants(id) ON DELETE CASCADE,
  account_id uuid NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  paid_on date NOT NULL,
  transaction_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX split_payments_bill_idx ON public.split_payments(bill_id);
CREATE INDEX split_payments_account_date_idx ON public.split_payments(user_id, account_id, paid_on);

DO $$
DECLARE
  accounts regclass := COALESCE(to_regclass('personal_finance.accounts'), 'public.accounts'::regclass);
  categories regclass := COALESCE(to_regclass('personal_finance.categories'), 'public.categories'::regclass);
  ledger regclass := COALESCE(to_regclass('personal_finance.transactions'), 'public.transactions'::regclass);
BEGIN
  EXECUTE format('ALTER TABLE public.split_bills ADD FOREIGN KEY (account_id) REFERENCES %s(id)', accounts);
  EXECUTE format('ALTER TABLE public.split_bills ADD FOREIGN KEY (category_id) REFERENCES %s(id)', categories);
  EXECUTE format('ALTER TABLE public.split_bills ADD FOREIGN KEY (my_transaction_id) REFERENCES %s(id)', ledger);
  EXECUTE format('ALTER TABLE public.split_participants ADD FOREIGN KEY (category_id) REFERENCES %s(id)', categories);
  EXECUTE format('ALTER TABLE public.split_payments ADD FOREIGN KEY (account_id) REFERENCES %s(id)', accounts);
  EXECUTE format('ALTER TABLE public.split_payments ADD FOREIGN KEY (transaction_id) REFERENCES %s(id)', ledger);
END;
$$;

ALTER TABLE public.split_bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.split_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.split_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY split_bills_read ON public.split_bills FOR SELECT TO authenticated USING (user_id = auth.uid() AND public.is_current_single_device_session());
CREATE POLICY split_participants_read ON public.split_participants FOR SELECT TO authenticated USING (user_id = auth.uid() AND public.is_current_single_device_session());
CREATE POLICY split_payments_read ON public.split_payments FOR SELECT TO authenticated USING (user_id = auth.uid() AND public.is_current_single_device_session());
REVOKE ALL ON public.split_bills, public.split_participants, public.split_payments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.split_bills, public.split_participants, public.split_payments TO authenticated;

-- A split's expense row is managed together with its bill. Ordinary transaction editing
-- would otherwise change the expense without changing the cash and repayment ledger.
CREATE FUNCTION app_security.guard_split_transaction() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF current_setting('app.split_write', true) = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'UPDATE' AND
    (to_jsonb(NEW) - ARRAY['account_name','to_account_name','transaction_type_name','category_name']) =
    (to_jsonb(OLD) - ARRAY['account_name','to_account_name','transaction_type_name','category_name']) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.split_bills WHERE my_transaction_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.split_payments WHERE transaction_id = OLD.id) THEN
    RAISE EXCEPTION 'This entry belongs to a split bill. Manage it on the Split page.';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
DO $$
DECLARE ledger regclass := COALESCE(to_regclass('personal_finance.transactions'), 'public.transactions'::regclass);
BEGIN
  EXECUTE format('CREATE TRIGGER guard_split_transaction BEFORE UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION app_security.guard_split_transaction()', ledger);
END;
$$;
REVOKE ALL ON FUNCTION app_security.guard_split_transaction() FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.create_split_bill(
  p_id uuid, p_name text, p_bill_date date, p_payer text, p_payer_name text,
  p_total numeric, p_my_share numeric, p_category_id uuid, p_account_id uuid,
  p_participants jsonb
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner uuid := auth.uid();
  expense_type uuid;
  part jsonb;
  part_sum numeric := 0;
  part_count integer := 0;
  part_category uuid;
  own_transaction uuid;
BEGIN
  PERFORM public.require_current_single_device_session();
  IF owner IS NULL THEN RAISE EXCEPTION 'Sign in to save a split bill.'; END IF;
  IF EXISTS (SELECT 1 FROM public.split_bills WHERE id = p_id AND user_id = owner) THEN
    IF NOT EXISTS (SELECT 1 FROM public.split_bills b WHERE b.id = p_id AND b.user_id = owner
      AND b.name = btrim(p_name) AND b.bill_date = p_bill_date AND b.payer = p_payer
      AND b.payer_name IS NOT DISTINCT FROM NULLIF(btrim(p_payer_name), '')
      AND b.total_amount = p_total AND b.my_share = p_my_share AND b.category_id = p_category_id
      AND b.account_id IS NOT DISTINCT FROM p_account_id) THEN
      RAISE EXCEPTION 'This bill was already saved with different details. Reload the Split page.';
    END IF;
    IF (SELECT jsonb_agg(v ORDER BY v) FROM (
        SELECT jsonb_build_array(p.name, p.note, p.category_id, p.share) AS v
        FROM public.split_participants p WHERE p.bill_id = p_id AND p.user_id = owner
      ) saved) IS DISTINCT FROM
      (SELECT jsonb_agg(v ORDER BY v) FROM (
        SELECT jsonb_build_array(btrim(p->>'name'), btrim(COALESCE(p->>'note', '')),
          NULLIF(p->>'categoryId', '')::uuid, (p->>'share')::numeric) AS v
        FROM jsonb_array_elements(p_participants) p
      ) submitted) THEN
      RAISE EXCEPTION 'This bill was already saved with different shares. Reload the Split page.';
    END IF;
    RETURN p_id;
  END IF;
  IF p_id IS NULL OR p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 60
    OR p_bill_date IS NULL OR p_payer NOT IN ('me', 'friend')
    OR p_total IS NULL OR p_my_share IS NULL OR p_total <= 0 OR p_my_share <= 0
    OR p_my_share > p_total OR p_total <> round(p_total, 2) OR p_my_share <> round(p_my_share, 2)
    OR p_participants IS NULL OR jsonb_typeof(p_participants) <> 'array' OR jsonb_array_length(p_participants) > 50 THEN
    RAISE EXCEPTION 'Check the bill details and amounts.';
  END IF;
  IF (p_payer = 'me' AND (p_account_id IS NULL OR NULLIF(btrim(p_payer_name), '') IS NOT NULL))
    OR (p_payer = 'friend' AND (p_account_id IS NOT NULL OR char_length(btrim(COALESCE(p_payer_name, ''))) NOT BETWEEN 1 AND 80)) THEN
    RAISE EXCEPTION 'Choose who paid the bill.';
  END IF;
  SELECT id INTO expense_type FROM public.transaction_types
    WHERE user_id = owner AND kind = 'expense' AND is_standard AND is_active AND deleted_at IS NULL LIMIT 1;
  IF expense_type IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.categories c JOIN public.category_transaction_types link
      ON link.category_id = c.id AND link.transaction_type_id = expense_type
    WHERE c.id = p_category_id AND c.user_id = owner AND c.is_active AND c.deleted_at IS NULL
  ) THEN RAISE EXCEPTION 'Choose an active expense category.'; END IF;
  IF p_payer = 'me' AND NOT EXISTS (
    SELECT 1 FROM public.accounts WHERE id = p_account_id AND user_id = owner
      AND is_active AND deleted_at IS NULL AND opening_balance_date <= p_bill_date
  ) THEN RAISE EXCEPTION 'Choose an active account available on the bill date.'; END IF;
  FOR part IN SELECT value FROM jsonb_array_elements(p_participants) LOOP
    part_count := part_count + 1;
    IF char_length(btrim(COALESCE(part->>'name', ''))) NOT BETWEEN 1 AND 80
      OR char_length(COALESCE(part->>'note', '')) > 200
      OR part->>'share' IS NULL OR (part->>'share')::numeric <= 0
      OR (part->>'share')::numeric <> round((part->>'share')::numeric, 2) THEN
      RAISE EXCEPTION 'Each person needs a name and a valid share.';
    END IF;
    part_category := NULLIF(part->>'categoryId', '')::uuid;
    IF part_category IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.categories WHERE id = part_category AND user_id = owner
    ) THEN RAISE EXCEPTION 'A split category is unavailable.'; END IF;
    part_sum := part_sum + (part->>'share')::numeric;
  END LOOP;
  IF part_count < 1 OR part_sum <> p_total - p_my_share THEN
    RAISE EXCEPTION 'The shares must add up to the full bill.';
  END IF;
  IF p_payer = 'me' THEN
    INSERT INTO public.transactions(user_id, name, transaction_type_id, category_id, amount,
      transaction_date, account_id)
    VALUES (owner, btrim(p_name), expense_type, p_category_id, p_my_share, p_bill_date, p_account_id)
    RETURNING id INTO own_transaction;
  END IF;
  INSERT INTO public.split_bills(id, user_id, name, bill_date, payer, payer_name,
    total_amount, my_share, category_id, account_id, my_transaction_id)
  VALUES (p_id, owner, btrim(p_name), p_bill_date, p_payer, NULLIF(btrim(p_payer_name), ''),
    p_total, p_my_share, p_category_id, p_account_id, own_transaction);
  FOR part IN SELECT value FROM jsonb_array_elements(p_participants) LOOP
    INSERT INTO public.split_participants(bill_id, user_id, name, note, category_id, share)
    VALUES (p_id, owner, btrim(part->>'name'), COALESCE(part->>'note', ''),
      NULLIF(part->>'categoryId', '')::uuid, (part->>'share')::numeric);
  END LOOP;
  RETURN p_id;
END;
$$;

CREATE FUNCTION public.update_split_bill(
  p_bill_id uuid, p_name text, p_bill_date date, p_payer_name text,
  p_total numeric, p_my_share numeric, p_category_id uuid, p_account_id uuid,
  p_participants jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner uuid := auth.uid();
  bill public.split_bills%ROWTYPE;
  part jsonb;
  part_sum numeric := 0;
  part_count integer := 0;
  part_category uuid;
BEGIN
  PERFORM public.require_current_single_device_session();
  SELECT * INTO bill FROM public.split_bills WHERE id = p_bill_id AND user_id = owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That split bill is unavailable.'; END IF;
  IF EXISTS (SELECT 1 FROM public.split_payments WHERE bill_id = bill.id) THEN
    RAISE EXCEPTION 'Remove the recorded repayments before changing this bill.';
  END IF;
  IF p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 60
    OR p_bill_date IS NULL OR p_total IS NULL OR p_my_share IS NULL OR p_total <= 0
    OR p_my_share <= 0 OR p_my_share > p_total OR p_total <> round(p_total, 2)
    OR p_my_share <> round(p_my_share, 2) OR p_participants IS NULL OR jsonb_typeof(p_participants) <> 'array'
    OR jsonb_array_length(p_participants) > 50 THEN
    RAISE EXCEPTION 'Check the bill details and amounts.';
  END IF;
  IF (bill.payer = 'me' AND (p_account_id IS NULL OR NULLIF(btrim(p_payer_name), '') IS NOT NULL))
    OR (bill.payer = 'friend' AND (p_account_id IS NOT NULL OR char_length(btrim(COALESCE(p_payer_name, ''))) NOT BETWEEN 1 AND 80)) THEN
    RAISE EXCEPTION 'Choose who paid the bill.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.categories c JOIN public.category_transaction_types link
      ON link.category_id = c.id JOIN public.transaction_types tt ON tt.id = link.transaction_type_id
    WHERE c.id = p_category_id AND c.user_id = owner AND c.is_active AND c.deleted_at IS NULL
      AND tt.user_id = owner AND tt.kind = 'expense' AND tt.is_standard AND tt.is_active AND tt.deleted_at IS NULL)
    OR (bill.payer = 'me' AND NOT EXISTS (
      SELECT 1 FROM public.accounts WHERE id = p_account_id AND user_id = owner
        AND is_active AND deleted_at IS NULL AND opening_balance_date <= p_bill_date)) THEN
    RAISE EXCEPTION 'Choose an active category and account.';
  END IF;
  FOR part IN SELECT value FROM jsonb_array_elements(p_participants) LOOP
    part_count := part_count + 1;
    IF char_length(btrim(COALESCE(part->>'name', ''))) NOT BETWEEN 1 AND 80
      OR char_length(COALESCE(part->>'note', '')) > 200
      OR part->>'share' IS NULL OR (part->>'share')::numeric <= 0
      OR (part->>'share')::numeric <> round((part->>'share')::numeric, 2) THEN
      RAISE EXCEPTION 'Each person needs a name and a valid share.';
    END IF;
    part_category := NULLIF(part->>'categoryId', '')::uuid;
    IF part_category IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.categories WHERE id = part_category AND user_id = owner
    ) THEN RAISE EXCEPTION 'A split category is unavailable.'; END IF;
    part_sum := part_sum + (part->>'share')::numeric;
  END LOOP;
  IF part_count < 1 OR part_sum <> p_total - p_my_share THEN
    RAISE EXCEPTION 'The shares must add up to the full bill.';
  END IF;
  IF bill.payer = 'me' THEN
    PERFORM set_config('app.split_write', 'on', true);
    UPDATE public.transactions SET name = btrim(p_name), amount = p_my_share,
      transaction_date = p_bill_date, category_id = p_category_id, account_id = p_account_id
      WHERE id = bill.my_transaction_id AND user_id = owner;
    IF NOT FOUND THEN RAISE EXCEPTION 'The linked expense is unavailable.'; END IF;
  END IF;
  UPDATE public.split_bills SET name = btrim(p_name), bill_date = p_bill_date,
    payer_name = NULLIF(btrim(p_payer_name), ''), total_amount = p_total,
    my_share = p_my_share, category_id = p_category_id, account_id = p_account_id
    WHERE id = bill.id AND user_id = owner;
  DELETE FROM public.split_participants WHERE bill_id = bill.id AND user_id = owner;
  FOR part IN SELECT value FROM jsonb_array_elements(p_participants) LOOP
    INSERT INTO public.split_participants(bill_id, user_id, name, note, category_id, share)
    VALUES (bill.id, owner, btrim(part->>'name'), COALESCE(part->>'note', ''),
      NULLIF(part->>'categoryId', '')::uuid, (part->>'share')::numeric);
  END LOOP;
END;
$$;

CREATE FUNCTION public.record_split_payment(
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
  IF EXISTS (SELECT 1 FROM public.split_payments WHERE id = p_id AND user_id = owner) THEN
    IF NOT EXISTS (SELECT 1 FROM public.split_payments p WHERE p.id = p_id AND p.user_id = owner
      AND p.bill_id = p_bill_id AND p.participant_id IS NOT DISTINCT FROM p_participant_id
      AND p.account_id = p_account_id AND p.amount = p_amount AND p.paid_on = p_paid_on) THEN
      RAISE EXCEPTION 'This payment was already saved with different details. Reload the Split page.';
    END IF;
    RETURN p_id;
  END IF;
  SELECT * INTO bill FROM public.split_bills WHERE id = p_bill_id AND user_id = owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That split bill is unavailable.'; END IF;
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

CREATE FUNCTION public.delete_split_payment(p_payment_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE linked_transaction uuid;
BEGIN
  PERFORM public.require_current_single_device_session();
  SELECT transaction_id INTO linked_transaction FROM public.split_payments
    WHERE id = p_payment_id AND user_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That split payment is unavailable.'; END IF;
  PERFORM set_config('app.split_write', 'on', true);
  DELETE FROM public.split_payments WHERE id = p_payment_id AND user_id = auth.uid();
  IF linked_transaction IS NOT NULL THEN
    DELETE FROM public.transactions WHERE id = linked_transaction AND user_id = auth.uid();
  END IF;
END;
$$;

CREATE FUNCTION public.delete_split_bill(p_bill_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  bill public.split_bills%ROWTYPE;
  linked_transaction uuid;
  payment_transactions uuid[];
BEGIN
  PERFORM public.require_current_single_device_session();
  SELECT * INTO bill FROM public.split_bills WHERE id = p_bill_id AND user_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That split bill is unavailable.'; END IF;
  PERFORM set_config('app.split_write', 'on', true);
  SELECT array_agg(transaction_id) INTO payment_transactions FROM public.split_payments
    WHERE bill_id = bill.id AND transaction_id IS NOT NULL;
  DELETE FROM public.split_payments WHERE bill_id = bill.id AND user_id = auth.uid();
  FOREACH linked_transaction IN ARRAY COALESCE(payment_transactions, ARRAY[]::uuid[]) LOOP
    DELETE FROM public.transactions WHERE id = linked_transaction AND user_id = auth.uid();
  END LOOP;
  DELETE FROM public.split_bills WHERE id = bill.id AND user_id = auth.uid();
  IF bill.my_transaction_id IS NOT NULL THEN
    DELETE FROM public.transactions WHERE id = bill.my_transaction_id AND user_id = auth.uid();
  END IF;
END;
$$;

CREATE FUNCTION public.get_split_bills(p_offset integer DEFAULT 0, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM public.require_current_single_device_session();
  RETURN (SELECT COALESCE(jsonb_agg(
    to_jsonb(b) || jsonb_build_object(
      'participants', COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.name, p.id)
        FROM public.split_participants p WHERE p.bill_id = b.id AND p.user_id = auth.uid()), '[]'::jsonb),
      'payments', COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.paid_on, s.created_at, s.id)
        FROM public.split_payments s WHERE s.bill_id = b.id AND s.user_id = auth.uid()), '[]'::jsonb)
    ) ORDER BY b.bill_date DESC, b.id DESC), '[]'::jsonb)
  FROM (SELECT * FROM public.split_bills WHERE user_id = auth.uid()
    ORDER BY bill_date DESC, id DESC OFFSET greatest(0, p_offset)
    LIMIT least(greatest(p_limit, 1), 100)) b);
END;
$$;

CREATE FUNCTION public.get_split_bills_for_transactions(p_transaction_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM public.require_current_single_device_session();
  RETURN (SELECT COALESCE(jsonb_agg(
    to_jsonb(b) || jsonb_build_object(
      'participants', COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.name, p.id)
        FROM public.split_participants p WHERE p.bill_id = b.id AND p.user_id = auth.uid()), '[]'::jsonb),
      'payments', COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.paid_on, s.created_at, s.id)
        FROM public.split_payments s WHERE s.bill_id = b.id AND s.user_id = auth.uid()), '[]'::jsonb)
    ) ORDER BY b.bill_date DESC, b.id DESC), '[]'::jsonb)
  FROM public.split_bills b WHERE b.user_id = auth.uid() AND (
    b.my_transaction_id = ANY(COALESCE(p_transaction_ids, ARRAY[]::uuid[]))
    OR EXISTS (SELECT 1 FROM public.split_payments p WHERE p.bill_id = b.id
      AND p.transaction_id = ANY(COALESCE(p_transaction_ids, ARRAY[]::uuid[])))
  ));
END;
$$;

-- Reports keep using transaction.amount (the user's expense). The account ledger
-- additionally posts the other shares paid up front and repayments received.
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
    WHERE s.user_id = p_owner AND b.payer = 'me'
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

-- Only the visible transaction page receives split links. Full split details load
-- when the user opens an entry; large histories do not fetch every bill.
CREATE OR REPLACE FUNCTION public.get_finance_rows(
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
    SELECT COALESCE(jsonb_agg(to_jsonb(r) || jsonb_build_object('split_bill_id',
      COALESCE(b.id, sp.bill_id)) ORDER BY r.date DESC, r.time DESC NULLS LAST, r.id), '[]'::jsonb)
    INTO rows FROM page_ids p JOIN app_security.finance_ledger r ON r.id = p.id AND r.user_id = owner
      LEFT JOIN public.split_bills b ON b.my_transaction_id = r.id AND b.user_id = owner
      LEFT JOIN public.split_payments sp ON sp.transaction_id = r.id AND sp.user_id = owner;
    RETURN totals || jsonb_build_object('rows', rows);
  END IF;
  IF p_totals THEN
    SELECT jsonb_build_object('total', count(*),
      'income', COALESCE(sum(amount) FILTER (WHERE kind = 'income'), 0),
      'expense', COALESCE(sum(amount) FILTER (WHERE kind = 'expense'), 0),
      'hasAny', EXISTS (SELECT 1 FROM public.transactions WHERE user_id = owner))
    INTO totals FROM app_security.finance_filtered_rows(owner, p_filters, p_savings, p_history_search);
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(r) || jsonb_build_object('split_bill_id',
    COALESCE(b.id, sp.bill_id)) ORDER BY r.date DESC, r.time DESC NULLS LAST, r.ledger_id, r.id), '[]'::jsonb)
  INTO rows FROM (
    SELECT * FROM app_security.finance_filtered_rows(owner, p_filters, p_savings, p_history_search)
    ORDER BY date DESC, time DESC NULLS LAST, ledger_id, id OFFSET greatest(0, p_offset)
    LIMIT least(greatest(p_limit, 1), 1000)
  ) r LEFT JOIN public.split_bills b ON b.my_transaction_id = r.ledger_id AND b.user_id = owner
      LEFT JOIN public.split_payments sp ON sp.transaction_id = r.ledger_id AND sp.user_id = owner;
  RETURN totals || jsonb_build_object('rows', rows);
END;
$$;

REVOKE ALL ON FUNCTION public.create_split_bill(uuid,text,date,text,text,numeric,numeric,uuid,uuid,jsonb),
  public.update_split_bill(uuid,text,date,text,numeric,numeric,uuid,uuid,jsonb),
  public.record_split_payment(uuid,uuid,uuid,uuid,numeric,date), public.delete_split_payment(uuid),
  public.delete_split_bill(uuid), public.get_split_bills(integer,integer),
  public.get_split_bills_for_transactions(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_split_bill(uuid,text,date,text,text,numeric,numeric,uuid,uuid,jsonb),
  public.update_split_bill(uuid,text,date,text,numeric,numeric,uuid,uuid,jsonb),
  public.record_split_payment(uuid,uuid,uuid,uuid,numeric,date), public.delete_split_payment(uuid),
  public.delete_split_bill(uuid), public.get_split_bills(integer,integer),
  public.get_split_bills_for_transactions(uuid[]) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
