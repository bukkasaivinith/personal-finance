BEGIN;

CREATE FUNCTION public.get_pending_people(p_direction text DEFAULT 'all', p_search text DEFAULT '',
  p_offset integer DEFAULT 0, p_include_settled boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE owner_id uuid := auth.uid(); result jsonb;
BEGIN
  PERFORM public.require_current_single_device_session();
  WITH split_paid AS (
    SELECT bill_id, participant_id, sum(amount) amount
    FROM public.split_payments WHERE user_id = owner_id GROUP BY bill_id, participant_id
  ), manual_paid AS (
    SELECT pending_id, sum(amount) amount FROM public.pending_transaction_payments
    WHERE user_id = owner_id GROUP BY pending_id
  ), entries AS (
    SELECT 'manual:' || m.id AS id, m.id AS source_id, 'manual'::text AS source, m.direction,
      NULL::uuid AS friend_id, m.person, m.description, m.amount AS original_amount,
      m.amount - COALESCE(p.amount, 0) AS outstanding, m.recorded_on, m.due_on,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', payment.id, 'amount', payment.amount,
        'paid_on', payment.paid_on, 'transaction_id', payment.transaction_id)
        ORDER BY payment.paid_on, payment.created_at)
        FROM public.pending_transaction_payments payment
        WHERE payment.pending_id = m.id AND payment.user_id = owner_id), '[]'::jsonb) AS payments
    FROM public.pending_transactions m LEFT JOIN manual_paid p ON p.pending_id = m.id
    WHERE m.user_id = owner_id
    UNION ALL
    SELECT 'split:' || s.id, b.id, 'split', 'receive', s.friend_id, s.name, b.name,
      s.share, s.share - COALESCE(p.amount, 0), b.bill_date, NULL::date, '[]'::jsonb
    FROM public.split_bills b JOIN public.split_participants s ON s.bill_id = b.id AND s.user_id = b.user_id
    LEFT JOIN split_paid p ON p.bill_id = b.id AND p.participant_id = s.id
    WHERE b.user_id = owner_id AND b.payer = 'me'
    UNION ALL
    SELECT 'split:' || b.id, b.id, 'split', 'pay', b.payer_friend_id, b.payer_name, b.name,
      b.my_share, b.my_share - COALESCE(p.amount, 0), b.bill_date, NULL::date, '[]'::jsonb
    FROM public.split_bills b LEFT JOIN split_paid p ON p.bill_id = b.id AND p.participant_id IS NULL
    WHERE b.user_id = owner_id AND b.payer = 'friend'
    UNION ALL
    SELECT 'ipo:' || i.application_id, i.application_id, 'ipo', 'receive', NULL::uuid,
      i.holder, i.company, i.amount_due, i.amount_due, i.result_recorded_on, NULL::date, '[]'::jsonb
    FROM public.get_pending_ipo_repayments() i
  ), matching AS MATERIALIZED (
    SELECT * FROM entries
    WHERE (outstanding > 0 OR (p_include_settled AND source = 'manual'))
      AND (p_direction = 'all' OR direction = p_direction)
      AND (COALESCE(btrim(p_search), '') = '' OR
        strpos(lower(person || ' ' || description || ' ' || source), lower(btrim(p_search))) > 0)
  ), grouped AS MATERIALIZED (
    SELECT COALESCE(friend_id::text || ':' || direction, id) AS group_key, min(friend_id::text) AS friend_id,
      min(person) AS person, min(direction) AS direction, sum(outstanding) AS outstanding,
      count(*) AS entry_count, min(due_on) AS due_on, min(recorded_on) AS recorded_on,
      jsonb_agg(to_jsonb(m) ORDER BY m.recorded_on ASC NULLS LAST, m.id) AS entries
    FROM matching m GROUP BY COALESCE(friend_id::text || ':' || direction, id)
  ), page AS (
    SELECT * FROM grouped ORDER BY due_on ASC NULLS LAST, recorded_on ASC NULLS LAST, person, group_key
    OFFSET greatest(0, p_offset) LIMIT 50
  )
  SELECT jsonb_build_object(
    'total', count(*),
    'receive', COALESCE(sum(outstanding) FILTER (WHERE direction = 'receive'), 0),
    'pay', COALESCE(sum(outstanding) FILTER (WHERE direction = 'pay'), 0),
    'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'id', group_key, 'friend_id', friend_id, 'person', person, 'direction', direction,
      'outstanding', outstanding, 'entry_count', entry_count, 'entries', entries)
      ORDER BY due_on ASC NULLS LAST, recorded_on ASC NULLS LAST, person, group_key) FROM page), '[]'::jsonb)
  ) INTO result FROM grouped;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_pending_people(text, text, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_pending_people(text, text, integer, boolean) TO authenticated;

CREATE FUNCTION public.record_pending_person_payment(p_allocations jsonb, p_paid_on date,
  p_account_id uuid, p_category_id uuid, p_paid_time time)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE allocation jsonb; entry_source text; source_id uuid; participant_id uuid; amount numeric;
BEGIN
  PERFORM public.require_current_single_device_session();
  IF jsonb_typeof(p_allocations) IS DISTINCT FROM 'array' OR jsonb_array_length(p_allocations) = 0
    OR p_paid_on IS NULL OR p_account_id IS NULL OR p_category_id IS NULL
    OR p_paid_time IS NULL OR p_paid_time >= time '24:00' THEN
    RAISE EXCEPTION 'Choose an account, category, date and pending amounts.';
  END IF;
  FOR allocation IN SELECT value FROM jsonb_array_elements(p_allocations) LOOP
    entry_source := allocation->>'source';
    source_id := NULLIF(allocation->>'source_id', '')::uuid;
    participant_id := NULLIF(allocation->>'participant_id', '')::uuid;
    amount := (allocation->>'amount')::numeric;
    IF source_id IS NULL OR amount IS NULL OR amount <= 0 OR amount <> round(amount, 2) THEN
      RAISE EXCEPTION 'One of the pending amounts is invalid.';
    ELSIF entry_source = 'manual' THEN
      PERFORM public.record_pending_payment(gen_random_uuid(), source_id, amount, p_paid_on, p_account_id, p_category_id);
    ELSIF entry_source = 'split' THEN
      PERFORM public.record_split_payment(gen_random_uuid(), source_id, participant_id, p_account_id, amount, p_paid_on, p_paid_time);
    ELSE
      RAISE EXCEPTION 'This entry must be settled from its own page.';
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.record_pending_person_payment(jsonb, date, uuid, uuid, time) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_pending_person_payment(jsonb, date, uuid, uuid, time) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
