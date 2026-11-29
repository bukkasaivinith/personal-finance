BEGIN;

-- Pin the role to the existing account ID. Email changes and new signups cannot claim it.
DO $$
DECLARE admin_id uuid;
BEGIN
  SELECT id INTO admin_id FROM auth.users
  WHERE lower(email) = 'bukkasaivinith2@gmail.com' AND email_confirmed_at IS NOT NULL;
  IF admin_id IS NULL THEN RAISE EXCEPTION 'Create and verify the designated administrator account first.'; END IF;
  INSERT INTO public.platform_administrators(user_id) VALUES(admin_id) ON CONFLICT DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT public.is_finance_user_active(auth.uid())
    AND public.is_current_single_device_session()
    AND EXISTS (SELECT 1 FROM public.platform_administrators a JOIN auth.users u ON u.id = a.user_id
      WHERE a.user_id = auth.uid() AND lower(u.email) = 'bukkasaivinith2@gmail.com');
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
