BEGIN;

DROP FUNCTION public.list_platform_user_counts();
CREATE FUNCTION public.list_platform_user_counts()
RETURNS TABLE(user_id uuid, transaction_count bigint, category_count bigint,
  last_login_at timestamptz, last_active_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Administrator access is required.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT p.id,
    (SELECT count(*) FROM public.transactions t WHERE t.user_id = p.id),
    (SELECT count(*) FROM public.categories c WHERE c.user_id = p.id AND c.deleted_at IS NULL),
    session.session_started_at, session.last_activity_at
  FROM public.profiles p
  LEFT JOIN public.active_user_sessions session ON session.user_id = p.id
  WHERE p.deleted_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.list_platform_user_counts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_platform_user_counts() TO authenticated;

COMMIT;
