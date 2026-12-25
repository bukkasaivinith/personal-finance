BEGIN;

CREATE TABLE public.split_friends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  phone text CHECK (phone IS NULL OR char_length(btrim(phone)) BETWEEN 1 AND 32),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX split_friends_user_active_name_idx ON public.split_friends(user_id, lower(name)) WHERE archived_at IS NULL;
ALTER TABLE public.split_friends ENABLE ROW LEVEL SECURITY;
CREATE POLICY split_friends_read ON public.split_friends FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND public.is_current_single_device_session());
REVOKE ALL ON public.split_friends FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.split_friends TO authenticated;

ALTER TABLE public.split_bills
  ADD COLUMN payer_friend_id uuid REFERENCES public.split_friends(id) ON DELETE SET NULL;
ALTER TABLE public.split_participants
  ADD COLUMN friend_id uuid REFERENCES public.split_friends(id) ON DELETE SET NULL;
CREATE INDEX split_participants_friend_idx ON public.split_participants(user_id, friend_id) WHERE friend_id IS NOT NULL;
CREATE INDEX split_bills_payer_friend_idx ON public.split_bills(user_id, payer_friend_id) WHERE payer_friend_id IS NOT NULL;

CREATE FUNCTION public.create_split_friend(p_name text, p_phone text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE owner uuid := auth.uid(); new_id uuid;
BEGIN
  PERFORM public.require_current_single_device_session();
  IF owner IS NULL THEN RAISE EXCEPTION 'Sign in to save a friend.'; END IF;
  IF p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 80
    OR (NULLIF(btrim(p_phone), '') IS NOT NULL AND char_length(btrim(p_phone)) > 32) THEN
    RAISE EXCEPTION 'Enter a valid name and phone number.';
  END IF;
  INSERT INTO public.split_friends(user_id, name, phone)
    VALUES (owner, btrim(p_name), NULLIF(btrim(p_phone), '')) RETURNING id INTO new_id;
  RETURN new_id;
END;
$$;

CREATE FUNCTION public.update_split_friend(p_friend_id uuid, p_name text, p_phone text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE owner uuid := auth.uid();
BEGIN
  PERFORM public.require_current_single_device_session();
  IF owner IS NULL THEN RAISE EXCEPTION 'Sign in to update a friend.'; END IF;
  IF p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 80
    OR (NULLIF(btrim(p_phone), '') IS NOT NULL AND char_length(btrim(p_phone)) > 32) THEN
    RAISE EXCEPTION 'Enter a valid name and phone number.';
  END IF;
  UPDATE public.split_friends SET name = btrim(p_name), phone = NULLIF(btrim(p_phone), ''), updated_at = now()
    WHERE id = p_friend_id AND user_id = owner;
  IF NOT FOUND THEN RAISE EXCEPTION 'That friend is unavailable.'; END IF;
  UPDATE public.split_participants SET name = btrim(p_name) WHERE user_id = owner AND friend_id = p_friend_id;
  UPDATE public.split_bills SET payer_name = btrim(p_name) WHERE user_id = owner AND payer_friend_id = p_friend_id;
END;
$$;

CREATE FUNCTION public.archive_split_friend(p_friend_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE owner uuid := auth.uid();
BEGIN
  PERFORM public.require_current_single_device_session();
  IF owner IS NULL THEN RAISE EXCEPTION 'Sign in to remove a friend.'; END IF;
  UPDATE public.split_friends SET archived_at = COALESCE(archived_at, now()), updated_at = now()
    WHERE id = p_friend_id AND user_id = owner AND archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'That active friend is unavailable.'; END IF;
END;
$$;

CREATE FUNCTION public.get_unlinked_split_people()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE owner uuid := auth.uid();
BEGIN
  PERFORM public.require_current_single_device_session();
  IF owner IS NULL THEN RAISE EXCEPTION 'Sign in to view split history.'; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'billId', people.bill_id, 'participantId', people.participant_id, 'name', people.name,
      'billName', people.bill_name, 'billDate', people.bill_date
    ) ORDER BY people.bill_date DESC, people.bill_name, people.name)
    FROM (
      SELECT b.id AS bill_id, p.id AS participant_id, p.name, b.name AS bill_name, b.bill_date
      FROM public.split_bills b JOIN public.split_participants p ON p.bill_id = b.id AND p.user_id = b.user_id
      WHERE b.user_id = owner AND p.user_id = owner AND p.friend_id IS NULL
      UNION ALL
      SELECT b.id, NULL::uuid, b.payer_name, b.name, b.bill_date
      FROM public.split_bills b
      WHERE b.user_id = owner AND b.payer = 'friend' AND b.payer_friend_id IS NULL
    ) people
  ), '[]'::jsonb);
END;
$$;

CREATE FUNCTION public.link_split_person(p_bill_id uuid, p_participant_id uuid, p_friend_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE owner uuid := auth.uid(); friend public.split_friends%ROWTYPE;
BEGIN
  PERFORM public.require_current_single_device_session();
  IF owner IS NULL THEN RAISE EXCEPTION 'Sign in to link split history.'; END IF;
  SELECT * INTO friend FROM public.split_friends
    WHERE id = p_friend_id AND user_id = owner AND archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose an active saved friend.'; END IF;
  IF p_participant_id IS NULL THEN
    PERFORM 1 FROM public.split_bills WHERE id = p_bill_id AND user_id = owner AND payer = 'friend' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'That friend-paid bill is unavailable.'; END IF;
    IF EXISTS (SELECT 1 FROM public.split_participants WHERE bill_id = p_bill_id AND user_id = owner AND friend_id = p_friend_id) THEN
      RAISE EXCEPTION 'This friend is already linked on that bill.';
    END IF;
    UPDATE public.split_bills SET payer_friend_id = p_friend_id, payer_name = friend.name
      WHERE id = p_bill_id AND user_id = owner;
  ELSE
    PERFORM 1 FROM public.split_participants WHERE id = p_participant_id AND bill_id = p_bill_id AND user_id = owner FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'That split participant is unavailable.'; END IF;
    IF EXISTS (SELECT 1 FROM public.split_participants WHERE bill_id = p_bill_id AND user_id = owner
      AND friend_id = p_friend_id AND id <> p_participant_id)
      OR EXISTS (SELECT 1 FROM public.split_bills WHERE id = p_bill_id AND user_id = owner AND payer_friend_id = p_friend_id) THEN
      RAISE EXCEPTION 'This friend is already linked on that bill.';
    END IF;
    UPDATE public.split_participants SET friend_id = p_friend_id, name = friend.name
      WHERE id = p_participant_id AND bill_id = p_bill_id AND user_id = owner;
  END IF;
END;
$$;

CREATE FUNCTION public.create_split_bill_with_friends(
  p_id uuid, p_name text, p_bill_date date, p_payer text, p_payer_name text,
  p_total numeric, p_my_share numeric, p_category_id uuid, p_account_id uuid,
  p_participants jsonb, p_bill_time time, p_payer_friend_id uuid DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner uuid := auth.uid(); expense_type uuid; part jsonb; part_sum numeric := 0;
  part_count integer := 0; part_category uuid; own_transaction uuid;
  part_friend uuid; selected_friends uuid[] := ARRAY[]::uuid[];
BEGIN
  PERFORM public.require_current_single_device_session();
  IF owner IS NULL THEN RAISE EXCEPTION 'Sign in to save a split bill.'; END IF;
  IF p_id IS NULL OR p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 60
    OR p_bill_date IS NULL OR p_bill_time IS NULL OR p_bill_time >= time '24:00'
    OR p_payer NOT IN ('me','friend') OR p_total IS NULL OR p_my_share IS NULL
    OR p_total <= 0 OR p_my_share <= 0 OR p_my_share > p_total
    OR p_total <> round(p_total,2) OR p_my_share <> round(p_my_share,2)
    OR p_participants IS NULL OR jsonb_typeof(p_participants) <> 'array' OR jsonb_array_length(p_participants) > 50 THEN
    RAISE EXCEPTION 'Check the bill details, date, time and amounts.';
  END IF;
  IF (p_payer = 'me' AND (p_account_id IS NULL OR NULLIF(btrim(p_payer_name),'') IS NOT NULL OR p_payer_friend_id IS NOT NULL))
    OR (p_payer = 'friend' AND (p_account_id IS NOT NULL OR char_length(btrim(COALESCE(p_payer_name,''))) NOT BETWEEN 1 AND 80)) THEN
    RAISE EXCEPTION 'Choose who paid the bill.';
  END IF;
  IF p_payer_friend_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.split_friends WHERE id = p_payer_friend_id AND user_id = owner AND archived_at IS NULL) THEN
      RAISE EXCEPTION 'Choose an active saved friend who paid.';
    END IF;
    selected_friends := array_append(selected_friends, p_payer_friend_id);
  END IF;
  IF EXISTS (SELECT 1 FROM public.split_bills WHERE id = p_id AND user_id = owner) THEN
    IF NOT EXISTS (SELECT 1 FROM public.split_bills b WHERE b.id = p_id AND b.user_id = owner
      AND b.name = btrim(p_name) AND b.bill_date = p_bill_date AND b.bill_time = p_bill_time AND b.payer = p_payer
      AND b.payer_name IS NOT DISTINCT FROM NULLIF(btrim(p_payer_name),'')
      AND b.payer_friend_id IS NOT DISTINCT FROM p_payer_friend_id AND b.total_amount = p_total
      AND b.my_share = p_my_share AND b.category_id = p_category_id AND b.account_id IS NOT DISTINCT FROM p_account_id) THEN
      RAISE EXCEPTION 'This bill was already saved with different details. Reload the Split page.';
    END IF;
    IF (SELECT jsonb_agg(v ORDER BY v) FROM (SELECT jsonb_build_array(p.name,p.note,p.category_id,p.share,p.friend_id) v
      FROM public.split_participants p WHERE p.bill_id = p_id AND p.user_id = owner) saved) IS DISTINCT FROM
      (SELECT jsonb_agg(v ORDER BY v) FROM (SELECT jsonb_build_array(btrim(p->>'name'),btrim(COALESCE(p->>'note','')),
        NULLIF(p->>'categoryId','')::uuid,(p->>'share')::numeric,NULLIF(p->>'friendId','')::uuid) v
        FROM jsonb_array_elements(p_participants) p) submitted) THEN
      RAISE EXCEPTION 'This bill was already saved with different shares. Reload the Split page.';
    END IF;
    RETURN p_id;
  END IF;
  SELECT id INTO expense_type FROM public.transaction_types
    WHERE user_id = owner AND kind = 'expense' AND is_standard AND is_active AND deleted_at IS NULL LIMIT 1;
  IF expense_type IS NULL OR NOT EXISTS (SELECT 1 FROM public.categories c JOIN public.category_transaction_types l
      ON l.category_id = c.id AND l.transaction_type_id = expense_type
    WHERE c.id = p_category_id AND c.user_id = owner AND c.is_active AND c.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'Choose an active expense category.';
  END IF;
  IF p_payer = 'me' AND NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = p_account_id AND user_id = owner
    AND is_active AND deleted_at IS NULL AND opening_balance_date <= p_bill_date) THEN
    RAISE EXCEPTION 'Choose an active account available on the bill date.';
  END IF;
  FOR part IN SELECT value FROM jsonb_array_elements(p_participants) LOOP
    part_count := part_count + 1;
    IF char_length(btrim(COALESCE(part->>'name',''))) NOT BETWEEN 1 AND 80 OR char_length(COALESCE(part->>'note','')) > 200
      OR part->>'share' IS NULL OR (part->>'share')::numeric <= 0 OR (part->>'share')::numeric <> round((part->>'share')::numeric,2) THEN
      RAISE EXCEPTION 'Each person needs a name and a valid share.';
    END IF;
    part_friend := NULLIF(part->>'friendId','')::uuid;
    IF part_friend IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.split_friends WHERE id = part_friend AND user_id = owner AND archived_at IS NULL)
        OR part_friend = ANY(selected_friends) THEN RAISE EXCEPTION 'Each saved friend can only appear once on a bill.'; END IF;
      selected_friends := array_append(selected_friends, part_friend);
    END IF;
    part_category := NULLIF(part->>'categoryId','')::uuid;
    IF part_category IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.categories WHERE id = part_category AND user_id = owner) THEN
      RAISE EXCEPTION 'A split category is unavailable.';
    END IF;
    part_sum := part_sum + (part->>'share')::numeric;
  END LOOP;
  IF part_count < 1 OR part_sum <> p_total - p_my_share THEN RAISE EXCEPTION 'The shares must add up to the full bill.'; END IF;
  IF p_payer = 'me' THEN
    INSERT INTO public.transactions(user_id,name,transaction_type_id,category_id,amount,transaction_date,transaction_time,account_id)
    VALUES (owner,btrim(p_name),expense_type,p_category_id,p_my_share,p_bill_date,p_bill_time,p_account_id) RETURNING id INTO own_transaction;
  END IF;
  INSERT INTO public.split_bills(id,user_id,name,bill_date,bill_time,payer,payer_name,payer_friend_id,
    total_amount,my_share,category_id,account_id,my_transaction_id)
  VALUES (p_id,owner,btrim(p_name),p_bill_date,p_bill_time,p_payer,NULLIF(btrim(p_payer_name),''),p_payer_friend_id,
    p_total,p_my_share,p_category_id,p_account_id,own_transaction);
  FOR part IN SELECT value FROM jsonb_array_elements(p_participants) LOOP
    INSERT INTO public.split_participants(bill_id,user_id,name,note,category_id,share,friend_id)
    VALUES (p_id,owner,btrim(part->>'name'),COALESCE(part->>'note',''),NULLIF(part->>'categoryId','')::uuid,
      (part->>'share')::numeric,NULLIF(part->>'friendId','')::uuid);
  END LOOP;
  RETURN p_id;
END;
$$;

CREATE FUNCTION public.update_split_bill_with_friends(
  p_bill_id uuid, p_name text, p_bill_date date, p_payer_name text,
  p_total numeric, p_my_share numeric, p_category_id uuid, p_account_id uuid,
  p_participants jsonb, p_bill_time time, p_payer_friend_id uuid DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE owner uuid := auth.uid(); bill public.split_bills%ROWTYPE; part jsonb;
  part_sum numeric := 0; part_count integer := 0; part_category uuid; part_friend uuid;
  selected_friends uuid[] := ARRAY[]::uuid[];
BEGIN
  PERFORM public.require_current_single_device_session();
  SELECT * INTO bill FROM public.split_bills WHERE id = p_bill_id AND user_id = owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That split bill is unavailable.'; END IF;
  IF EXISTS (SELECT 1 FROM public.split_payments WHERE bill_id = bill.id) THEN
    RAISE EXCEPTION 'Remove the recorded repayments before changing this bill.';
  END IF;
  IF p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 60 OR p_bill_date IS NULL
    OR p_bill_time IS NULL OR p_bill_time >= time '24:00' OR p_total IS NULL OR p_my_share IS NULL
    OR p_total <= 0 OR p_my_share <= 0 OR p_my_share > p_total OR p_total <> round(p_total,2)
    OR p_my_share <> round(p_my_share,2) OR p_participants IS NULL OR jsonb_typeof(p_participants) <> 'array'
    OR jsonb_array_length(p_participants) > 50 THEN RAISE EXCEPTION 'Check the bill details, date, time and amounts.'; END IF;
  IF (bill.payer = 'me' AND (p_account_id IS NULL OR NULLIF(btrim(p_payer_name),'') IS NOT NULL OR p_payer_friend_id IS NOT NULL))
    OR (bill.payer = 'friend' AND (p_account_id IS NOT NULL OR char_length(btrim(COALESCE(p_payer_name,''))) NOT BETWEEN 1 AND 80)) THEN
    RAISE EXCEPTION 'Choose who paid the bill.';
  END IF;
  IF p_payer_friend_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.split_friends f WHERE f.id = p_payer_friend_id AND f.user_id = owner
      AND (f.archived_at IS NULL OR p_payer_friend_id = bill.payer_friend_id)) THEN RAISE EXCEPTION 'Choose an active saved friend.'; END IF;
    selected_friends := array_append(selected_friends,p_payer_friend_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.categories c JOIN public.category_transaction_types l ON l.category_id = c.id
      JOIN public.transaction_types t ON t.id = l.transaction_type_id
    WHERE c.id = p_category_id AND c.user_id = owner AND c.is_active AND c.deleted_at IS NULL
      AND t.user_id = owner AND t.kind = 'expense' AND t.is_standard AND t.is_active AND t.deleted_at IS NULL)
    OR (bill.payer = 'me' AND NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = p_account_id AND user_id = owner
      AND is_active AND deleted_at IS NULL AND opening_balance_date <= p_bill_date)) THEN RAISE EXCEPTION 'Choose an active category and account.'; END IF;
  FOR part IN SELECT value FROM jsonb_array_elements(p_participants) LOOP
    part_count := part_count + 1;
    IF char_length(btrim(COALESCE(part->>'name',''))) NOT BETWEEN 1 AND 80 OR char_length(COALESCE(part->>'note','')) > 200
      OR part->>'share' IS NULL OR (part->>'share')::numeric <= 0 OR (part->>'share')::numeric <> round((part->>'share')::numeric,2) THEN
      RAISE EXCEPTION 'Each person needs a name and a valid share.';
    END IF;
    part_friend := NULLIF(part->>'friendId','')::uuid;
    IF part_friend IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.split_friends f WHERE f.id = part_friend AND f.user_id = owner AND
        (f.archived_at IS NULL OR EXISTS (SELECT 1 FROM public.split_participants old
          WHERE old.bill_id = bill.id AND old.user_id = owner AND old.friend_id = part_friend)))
        OR part_friend = ANY(selected_friends) THEN RAISE EXCEPTION 'Each saved friend can only appear once on a bill.'; END IF;
      selected_friends := array_append(selected_friends,part_friend);
    END IF;
    part_category := NULLIF(part->>'categoryId','')::uuid;
    IF part_category IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.categories WHERE id = part_category AND user_id = owner) THEN
      RAISE EXCEPTION 'A split category is unavailable.';
    END IF;
    part_sum := part_sum + (part->>'share')::numeric;
  END LOOP;
  IF part_count < 1 OR part_sum <> p_total-p_my_share THEN RAISE EXCEPTION 'The shares must add up to the full bill.'; END IF;
  IF bill.payer = 'friend' AND p_payer_friend_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.split_friends WHERE id = p_payer_friend_id AND user_id = owner AND archived_at IS NULL)
    AND p_payer_friend_id IS DISTINCT FROM bill.payer_friend_id THEN RAISE EXCEPTION 'Choose an active saved friend.'; END IF;
  IF bill.payer = 'me' THEN
    PERFORM set_config('app.split_write','on',true);
    UPDATE public.transactions SET name = btrim(p_name), amount = p_my_share, transaction_date = p_bill_date,
      transaction_time = p_bill_time, category_id = p_category_id, account_id = p_account_id
      WHERE id = bill.my_transaction_id AND user_id = owner;
    IF NOT FOUND THEN RAISE EXCEPTION 'The linked expense is unavailable.'; END IF;
  END IF;
  UPDATE public.split_bills SET name = btrim(p_name), bill_date = p_bill_date, bill_time = p_bill_time,
    payer_name = NULLIF(btrim(p_payer_name),''), payer_friend_id = p_payer_friend_id,
    total_amount = p_total, my_share = p_my_share, category_id = p_category_id, account_id = p_account_id
    WHERE id = bill.id AND user_id = owner;
  DELETE FROM public.split_participants WHERE bill_id = bill.id AND user_id = owner;
  FOR part IN SELECT value FROM jsonb_array_elements(p_participants) LOOP
    INSERT INTO public.split_participants(bill_id,user_id,name,note,category_id,share,friend_id)
    VALUES (bill.id,owner,btrim(part->>'name'),COALESCE(part->>'note',''),NULLIF(part->>'categoryId','')::uuid,
      (part->>'share')::numeric,NULLIF(part->>'friendId','')::uuid);
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.create_split_friend(text,text), public.update_split_friend(uuid,text,text),
  public.archive_split_friend(uuid), public.get_unlinked_split_people(), public.link_split_person(uuid,uuid,uuid),
  public.create_split_bill_with_friends(uuid,text,date,text,text,numeric,numeric,uuid,uuid,jsonb,time,uuid),
  public.update_split_bill_with_friends(uuid,text,date,text,numeric,numeric,uuid,uuid,jsonb,time,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_split_friend(text,text), public.update_split_friend(uuid,text,text),
  public.archive_split_friend(uuid), public.get_unlinked_split_people(), public.link_split_person(uuid,uuid,uuid),
  public.create_split_bill_with_friends(uuid,text,date,text,text,numeric,numeric,uuid,uuid,jsonb,time,uuid),
  public.update_split_bill_with_friends(uuid,text,date,text,numeric,numeric,uuid,uuid,jsonb,time,uuid)
  TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
