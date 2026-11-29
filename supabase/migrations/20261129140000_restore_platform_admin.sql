BEGIN;

-- Read the authenticated account email so this also works for future signups.
CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT public.is_finance_user_active(auth.uid())
    AND public.is_current_single_device_session()
    AND EXISTS (SELECT 1 FROM auth.users u
      WHERE u.id = auth.uid() AND lower(u.email) = 'bukkasaivinith2@gmail.com'
        AND u.email_confirmed_at IS NOT NULL);
$$;

DROP FUNCTION public.get_current_finance_profile();
CREATE FUNCTION public.get_current_finance_profile()
RETURNS TABLE(id uuid, email text, first_name text, last_name text, is_admin boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT p.id, p.email, p.first_name, p.last_name, public.is_platform_admin()
  FROM public.profiles p
  WHERE p.id = auth.uid() AND public.is_finance_user_active(p.id);
$$;

CREATE FUNCTION public.list_platform_user_counts()
RETURNS TABLE(user_id uuid, transaction_count bigint, category_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Administrator access is required.' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT p.id,
    (SELECT count(*) FROM public.transactions t WHERE t.user_id = p.id),
    (SELECT count(*) FROM public.categories c WHERE c.user_id = p.id AND c.deleted_at IS NULL)
  FROM public.profiles p WHERE p.deleted_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.get_current_finance_profile(), public.list_platform_user_counts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_current_finance_profile(), public.list_platform_user_counts(),
  public.list_platform_users(), public.set_platform_user_suspension(uuid,boolean), public.delete_platform_user(uuid)
TO authenticated;

COMMIT;
