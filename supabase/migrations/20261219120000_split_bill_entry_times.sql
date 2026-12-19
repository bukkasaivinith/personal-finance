BEGIN;

-- Keep the split bill's entry time available when the bill is edited, and use
-- it for the linked personal expense transaction just like a normal entry.
ALTER TABLE public.split_bills ADD COLUMN bill_time time without time zone;
UPDATE public.split_bills b
SET bill_time = t.transaction_time
FROM public.transactions t
WHERE b.my_transaction_id = t.id AND b.bill_time IS NULL AND t.transaction_time IS NOT NULL;

CREATE FUNCTION public.create_split_bill_with_time(
  p_id uuid, p_name text, p_bill_date date, p_payer text, p_payer_name text,
  p_total numeric, p_my_share numeric, p_category_id uuid, p_account_id uuid,
  p_participants jsonb, p_bill_time time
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
      AND b.name = btrim(p_name) AND b.bill_date = p_bill_date AND b.bill_time = p_bill_time AND b.payer = p_payer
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
    OR p_bill_date IS NULL OR p_bill_time IS NULL OR p_bill_time >= time '24:00'
    OR p_payer NOT IN ('me', 'friend') OR p_total IS NULL OR p_my_share IS NULL OR p_total <= 0
    OR p_my_share <= 0 OR p_my_share > p_total OR p_total <> round(p_total, 2)
    OR p_my_share <> round(p_my_share, 2) OR p_participants IS NULL
    OR jsonb_typeof(p_participants) <> 'array' OR jsonb_array_length(p_participants) > 50 THEN
    RAISE EXCEPTION 'Check the bill details, date, time and amounts.';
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
      OR char_length(COALESCE(part->>'note', '')) > 200 OR part->>'share' IS NULL
      OR (part->>'share')::numeric <= 0 OR (part->>'share')::numeric <> round((part->>'share')::numeric, 2) THEN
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
      transaction_date, transaction_time, account_id)
    VALUES (owner, btrim(p_name), expense_type, p_category_id, p_my_share,
      p_bill_date, p_bill_time, p_account_id)
    RETURNING id INTO own_transaction;
  END IF;
  INSERT INTO public.split_bills(id, user_id, name, bill_date, bill_time, payer, payer_name,
    total_amount, my_share, category_id, account_id, my_transaction_id)
  VALUES (p_id, owner, btrim(p_name), p_bill_date, p_bill_time, p_payer,
    NULLIF(btrim(p_payer_name), ''), p_total, p_my_share, p_category_id, p_account_id, own_transaction);
  FOR part IN SELECT value FROM jsonb_array_elements(p_participants) LOOP
    INSERT INTO public.split_participants(bill_id, user_id, name, note, category_id, share)
    VALUES (p_id, owner, btrim(part->>'name'), COALESCE(part->>'note', ''),
      NULLIF(part->>'categoryId', '')::uuid, (part->>'share')::numeric);
  END LOOP;
  RETURN p_id;
END;
$$;

CREATE FUNCTION public.update_split_bill_with_time(
  p_bill_id uuid, p_name text, p_bill_date date, p_payer_name text,
  p_total numeric, p_my_share numeric, p_category_id uuid, p_account_id uuid,
  p_participants jsonb, p_bill_time time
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
  IF p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 60 OR p_bill_date IS NULL
    OR p_bill_time IS NULL OR p_bill_time >= time '24:00' OR p_total IS NULL OR p_my_share IS NULL
    OR p_total <= 0 OR p_my_share <= 0 OR p_my_share > p_total OR p_total <> round(p_total, 2)
    OR p_my_share <> round(p_my_share, 2) OR p_participants IS NULL
    OR jsonb_typeof(p_participants) <> 'array' OR jsonb_array_length(p_participants) > 50 THEN
    RAISE EXCEPTION 'Check the bill details, date, time and amounts.';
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
      OR char_length(COALESCE(part->>'note', '')) > 200 OR part->>'share' IS NULL
      OR (part->>'share')::numeric <= 0 OR (part->>'share')::numeric <> round((part->>'share')::numeric, 2) THEN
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
      transaction_date = p_bill_date, transaction_time = p_bill_time,
      category_id = p_category_id, account_id = p_account_id
      WHERE id = bill.my_transaction_id AND user_id = owner;
    IF NOT FOUND THEN RAISE EXCEPTION 'The linked expense is unavailable.'; END IF;
  END IF;
  UPDATE public.split_bills SET name = btrim(p_name), bill_date = p_bill_date, bill_time = p_bill_time,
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

REVOKE ALL ON FUNCTION public.create_split_bill_with_time(uuid,text,date,text,text,numeric,numeric,uuid,uuid,jsonb,time)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_split_bill_with_time(uuid,text,date,text,text,numeric,numeric,uuid,uuid,jsonb,time)
  TO authenticated;
REVOKE ALL ON FUNCTION public.update_split_bill_with_time(uuid,text,date,text,numeric,numeric,uuid,uuid,jsonb,time)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_split_bill_with_time(uuid,text,date,text,numeric,numeric,uuid,uuid,jsonb,time)
  TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
