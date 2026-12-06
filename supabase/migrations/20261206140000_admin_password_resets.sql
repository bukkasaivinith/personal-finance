BEGIN;

CREATE TABLE app_security.password_reset_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE app_security.temporary_passwords (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  completed_at timestamptz
);

ALTER TABLE app_security.password_reset_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_security.temporary_passwords ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_security.password_reset_requests, app_security.temporary_passwords
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.request_finance_password_reset(p_email text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF p_email IS NULL OR length(p_email) > 254 THEN RETURN; END IF;
  INSERT INTO app_security.password_reset_requests (user_id)
  SELECT account.id
  FROM auth.users account
  JOIN public.profiles profile ON profile.id = account.id
  WHERE account.email = lower(btrim(p_email))
    AND account.email_confirmed_at IS NOT NULL
    AND profile.deleted_at IS NULL AND NOT profile.is_suspended
    AND NOT EXISTS (SELECT 1 FROM public.platform_administrators a
      WHERE a.user_id = account.id AND a.approved_at IS NOT NULL)
  ON CONFLICT (user_id) DO NOTHING;
END;
$$;

CREATE FUNCTION public.list_finance_password_reset_requests(p_request_id uuid DEFAULT NULL)
RETURNS TABLE(id uuid, user_id uuid, email text, requested_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Administrator access is required.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT request.id, account.id, account.email::text, request.requested_at
  FROM app_security.password_reset_requests request
  JOIN auth.users account ON account.id = request.user_id
  JOIN public.profiles profile ON profile.id = account.id
  WHERE (p_request_id IS NULL OR request.id = p_request_id)
    AND account.email_confirmed_at IS NOT NULL
    AND profile.deleted_at IS NULL AND NOT profile.is_suspended
    AND NOT EXISTS (SELECT 1 FROM public.platform_administrators a
      WHERE a.user_id = account.id AND a.approved_at IS NOT NULL)
  ORDER BY request.requested_at
  LIMIT 100;
END;
$$;

CREATE FUNCTION public.get_finance_temporary_password()
RETURNS TABLE(request_id uuid, expired boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT reset.request_id, reset.expires_at <= now()
  FROM app_security.temporary_passwords reset
  JOIN public.profiles profile ON profile.id = reset.user_id
  JOIN auth.sessions session ON session.user_id = reset.user_id
  WHERE reset.user_id = auth.uid() AND reset.completed_at IS NULL
    AND profile.deleted_at IS NULL AND NOT profile.is_suspended
    AND session.id = public.current_single_device_session_id()
    AND session.created_at >= reset.issued_at
    AND (session.not_after IS NULL OR session.not_after > now())
    AND NOT EXISTS (
      SELECT 1 FROM app_security.finance_revoked_sessions revoked WHERE revoked.session_id = session.id
    );
$$;

CREATE OR REPLACE FUNCTION public.can_open_finance_workspace()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1
    FROM auth.users account
    JOIN public.profiles profile ON profile.id = account.id
    WHERE account.id = auth.uid()
      AND NULLIF(btrim(account.email), '') IS NOT NULL
      AND account.email_confirmed_at IS NOT NULL
      AND profile.deleted_at IS NULL AND NOT profile.is_suspended
      AND NOT EXISTS (
        SELECT 1 FROM app_security.temporary_passwords reset
        WHERE reset.user_id = account.id AND (
          reset.completed_at IS NULL OR NOT EXISTS (
            SELECT 1 FROM auth.sessions session
            WHERE session.id = public.current_single_device_session_id()
              AND session.user_id = account.id AND session.created_at > reset.completed_at
          )
        )
      )
  );
$$;

-- Supabase Auth updates the password and applies this server-only metadata
-- command in one transaction. An invalid or already-used command aborts both.
CREATE FUNCTION app_security.apply_finance_password_reset()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  command jsonb := NEW.raw_app_meta_data -> 'finance_password_reset_command';
  reset_id uuid;
  changed_at timestamptz := clock_timestamp();
BEGIN
  IF command IS NULL THEN RETURN NEW; END IF;
  NEW.raw_app_meta_data := NEW.raw_app_meta_data - 'finance_password_reset_command';
  reset_id := (command ->> 'request_id')::uuid;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = NEW.id AND deleted_at IS NULL AND NOT is_suspended)
    OR NEW.email_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'Account unavailable for password reset.';
  END IF;

  IF command ->> 'action' = 'issue' THEN
    IF EXISTS (SELECT 1 FROM public.platform_administrators
      WHERE user_id = NEW.id AND approved_at IS NOT NULL) THEN
      RAISE EXCEPTION 'Administrator recovery uses the configured account recovery method.';
    END IF;
    DELETE FROM app_security.password_reset_requests WHERE id = reset_id AND user_id = NEW.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Password reset request unavailable.'; END IF;

    INSERT INTO app_security.temporary_passwords (user_id, request_id, issued_at, expires_at)
    VALUES (NEW.id, reset_id, changed_at, changed_at + interval '24 hours')
    ON CONFLICT (user_id) DO UPDATE SET request_id = excluded.request_id,
      issued_at = excluded.issued_at, expires_at = excluded.expires_at, completed_at = NULL;
  ELSIF command ->> 'action' = 'complete' THEN
    UPDATE app_security.temporary_passwords SET completed_at = changed_at
    WHERE user_id = NEW.id AND request_id = reset_id AND completed_at IS NULL AND expires_at > changed_at;
    IF NOT FOUND THEN RAISE EXCEPTION 'Temporary password reset unavailable.'; END IF;
    DELETE FROM app_security.password_reset_requests WHERE user_id = NEW.id;
  ELSE
    RAISE EXCEPTION 'Invalid password reset command.';
  END IF;

  INSERT INTO app_security.finance_revoked_sessions (session_id)
  SELECT id FROM auth.sessions WHERE user_id = NEW.id
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_security.apply_finance_password_reset(),
  public.request_finance_password_reset(text), public.list_finance_password_reset_requests(uuid),
  public.get_finance_temporary_password() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_finance_password_reset(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_finance_password_reset_requests(uuid),
  public.get_finance_temporary_password() TO authenticated;

CREATE TRIGGER apply_finance_password_reset
BEFORE UPDATE OF raw_app_meta_data ON auth.users
FOR EACH ROW EXECUTE FUNCTION app_security.apply_finance_password_reset();

NOTIFY pgrst, 'reload schema';
COMMIT;
