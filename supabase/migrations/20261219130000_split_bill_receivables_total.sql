BEGIN;

CREATE OR REPLACE FUNCTION public.get_split_bill_totals(
  p_from date DEFAULT NULL, p_to date DEFAULT NULL, p_search text DEFAULT ''
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE owner uuid := auth.uid();
BEGIN
  PERFORM public.require_current_single_device_session();
  IF owner IS NULL THEN RAISE EXCEPTION 'Sign in to view split bill totals.'; END IF;
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_to < p_from THEN
    RAISE EXCEPTION 'Choose an end date on or after the start date.';
  END IF;
  RETURN (
    SELECT jsonb_build_object(
      'received', COALESCE(sum(s.amount) FILTER (WHERE s.settlement_kind = 'payment' AND b.payer = 'me'), 0),
      'waived', COALESCE(sum(s.amount) FILTER (WHERE s.settlement_kind = 'waiver'), 0),
      'receivable', COALESCE((
        SELECT sum(
          COALESCE((SELECT sum(part.share) FROM public.split_participants part
            WHERE part.bill_id = b.id AND part.user_id = owner), 0)
          - COALESCE((SELECT sum(settlement.amount) FROM public.split_payments settlement
            WHERE settlement.bill_id = b.id AND settlement.user_id = owner), 0)
        )
        FROM public.split_bills b
        WHERE b.user_id = owner AND b.payer = 'me'
          AND (p_from IS NULL OR b.bill_date >= p_from)
          AND (p_to IS NULL OR b.bill_date <= p_to)
          AND (COALESCE(btrim(p_search), '') = '' OR strpos(lower(b.name), lower(btrim(p_search))) > 0)
      ), 0)
    )
    FROM public.split_payments s
    JOIN public.split_bills b ON b.id = s.bill_id AND b.user_id = s.user_id
    WHERE s.user_id = owner AND b.user_id = owner
      AND (p_from IS NULL OR s.paid_on >= p_from)
      AND (p_to IS NULL OR s.paid_on <= p_to)
      AND (COALESCE(btrim(p_search), '') = '' OR strpos(lower(b.name), lower(btrim(p_search))) > 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_split_bill_totals(date,date,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_split_bill_totals(date,date,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
