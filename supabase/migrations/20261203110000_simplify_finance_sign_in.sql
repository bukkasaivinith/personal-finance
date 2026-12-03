BEGIN;

-- Authorize each Supabase session independently. Existing owner policies keep
-- using this function, including policies on private feature schemas.
CREATE TABLE app_security.finance_revoked_sessions (
  session_id uuid PRIMARY KEY REFERENCES auth.sessions(id) ON DELETE CASCADE
);
ALTER TABLE app_security.finance_revoked_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_security.finance_revoked_sessions FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.is_current_single_device_session()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT public.can_open_finance_workspace() AND EXISTS (
    SELECT 1 FROM auth.sessions s
    WHERE s.id = public.current_single_device_session_id()
      AND s.user_id = auth.uid()
      AND (s.not_after IS NULL OR s.not_after > now())
      AND NOT EXISTS (
        SELECT 1 FROM app_security.finance_revoked_sessions revoked WHERE revoked.session_id = s.id
      )
  )
$$;

-- Previously installed builds can continue to sign in during the deployment.
CREATE OR REPLACE FUNCTION public.activate_current_single_device_session()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT public.require_current_single_device_session()
$$;

CREATE OR REPLACE FUNCTION public.activate_finance_phone(p_device_key text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT public.is_current_single_device_session()
$$;

CREATE OR REPLACE FUNCTION public.validate_current_single_device_session()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT public.is_current_single_device_session()
$$;

CREATE OR REPLACE FUNCTION public.end_current_single_device_session()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  INSERT INTO app_security.finance_revoked_sessions (session_id)
  SELECT id FROM auth.sessions
  WHERE id = public.current_single_device_session_id() AND user_id = auth.uid()
  ON CONFLICT DO NOTHING
$$;

REVOKE ALL ON FUNCTION public.create_finance_access_code(text), public.pair_finance_phone(text, text),
  public.approve_finance_browser(text, boolean) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.record_auth_activity(p_action text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  caller uuid := auth.uid();
  email_label text := coalesce(auth.jwt() ->> 'email', 'Signed-in user');
  audit_table regclass := coalesce(to_regclass('personal_finance.audit_events'), to_regclass('public.audit_events'));
BEGIN
  IF caller IS NULL OR p_action IS NULL OR p_action NOT IN ('signed_in', 'signed_out') THEN RETURN; END IF;
  PERFORM public.require_current_single_device_session();
  EXECUTE format('INSERT INTO %s (user_id, entity_table, entity_id, entity_name, action, details)
    VALUES ($1, ''authentication'', $1, $2, $3, jsonb_build_object(''Email'', $2))', audit_table)
    USING caller, email_label, p_action;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_terminate_user_session(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  target_email text;
  terminated_count integer;
  audit_table regclass := coalesce(to_regclass('personal_finance.audit_events'), to_regclass('public.audit_events'));
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Administrator access is required.' USING ERRCODE = '42501'; END IF;
  SELECT email INTO target_email FROM public.profiles WHERE id = p_user_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'That user is unavailable.'; END IF;
  INSERT INTO app_security.finance_revoked_sessions (session_id)
  SELECT id FROM auth.sessions WHERE user_id = p_user_id AND (not_after IS NULL OR not_after > now())
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS terminated_count = ROW_COUNT;
  IF terminated_count > 0 THEN
    EXECUTE format('INSERT INTO %s (user_id, actor_id, entity_table, entity_id, entity_name, action, details)
      VALUES ($1, $2, ''authentication'', $1, $3, ''signed_out'',
        jsonb_build_object(''Reason'', ''Session terminated by administrator''))', audit_table)
      USING p_user_id, auth.uid(), target_email;
    INSERT INTO public.platform_admin_activity_log (actor_id, target_user_id, target_email, action, details)
    VALUES (auth.uid(), p_user_id, target_email, 'session_terminated', jsonb_build_object('Terminated sessions', terminated_count));
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.list_platform_user_counts()
RETURNS TABLE(user_id uuid, transaction_count bigint, category_count bigint, last_login_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Administrator access is required.' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT p.id,
    (SELECT count(*) FROM public.transactions t WHERE t.user_id = p.id),
    (SELECT count(*) FROM public.categories c WHERE c.user_id = p.id AND c.deleted_at IS NULL),
    greatest(account.last_sign_in_at, browser.session_started_at, phone.session_started_at)
  FROM public.profiles p
  JOIN auth.users account ON account.id = p.id
  LEFT JOIN public.active_user_sessions browser ON browser.user_id = p.id
  LEFT JOIN app_security.finance_phone phone ON phone.user_id = p.id
  WHERE p.deleted_at IS NULL;
END;
$$;

ALTER TABLE app_security.finance_phone_preferences
  ADD COLUMN filter_enabled boolean NOT NULL DEFAULT false;

UPDATE app_security.finance_phone_preferences
SET filter_enabled = true
WHERE accounts IS NOT NULL;

DROP FUNCTION public.finance_phone_balance_preferences(text, uuid[]);

CREATE FUNCTION public.finance_phone_balance_preferences(
  p_layout text DEFAULT NULL,
  p_accounts uuid[] DEFAULT NULL,
  p_filter_enabled boolean DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE caller uuid := auth.uid(); result jsonb;
BEGIN
  PERFORM public.require_current_single_device_session();
  IF p_layout IS NOT NULL THEN
    IF p_layout NOT IN ('list', 'cards') OR coalesce(cardinality(p_accounts), 0) > 1000
      OR (p_filter_enabled IS TRUE AND p_accounts IS NULL) THEN
      RAISE EXCEPTION 'Invalid balance preferences.';
    END IF;
    INSERT INTO app_security.finance_phone_preferences AS preferences (user_id, layout, accounts, filter_enabled)
    VALUES (caller, p_layout, p_accounts, coalesce(p_filter_enabled, p_accounts IS NOT NULL))
    ON CONFLICT (user_id) DO UPDATE SET
      layout = excluded.layout,
      accounts = coalesce(excluded.accounts, preferences.accounts),
      filter_enabled = excluded.filter_enabled;
  END IF;
  SELECT jsonb_build_object(
    'layout', layout,
    'accounts', CASE WHEN filter_enabled THEN accounts END,
    'selected_accounts', accounts,
    'filter_enabled', filter_enabled
  ) INTO result
  FROM app_security.finance_phone_preferences WHERE user_id = caller;
  RETURN coalesce(result, '{"layout":"list","accounts":null,"selected_accounts":null,"filter_enabled":false}'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.finance_phone_balance_preferences(text, uuid[], boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finance_phone_balance_preferences(text, uuid[], boolean) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
