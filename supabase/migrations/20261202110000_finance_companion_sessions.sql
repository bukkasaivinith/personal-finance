BEGIN;

-- Separate slots keep the existing website session gate intact until a phone is paired.
CREATE TABLE app_security.finance_phone (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  device_hash text NOT NULL,
  recovery_hash text NOT NULL,
  session_hash text NOT NULL,
  session_started_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE TABLE app_security.finance_access_code (
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  purpose text CHECK (purpose IN ('phone', 'browser')),
  code_hash text NOT NULL,
  issuer_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, purpose)
);
CREATE TABLE app_security.finance_phone_preferences (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  layout text NOT NULL CHECK (layout IN ('list', 'cards')),
  accounts uuid[]
);
ALTER TABLE app_security.finance_phone ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_security.finance_access_code ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_security.finance_phone_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_security.finance_phone, app_security.finance_access_code,
  app_security.finance_phone_preferences FROM PUBLIC, anon, authenticated;

CREATE FUNCTION app_security.finance_access_hash(p_secret text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog
AS $$ SELECT encode(extensions.digest(p_secret, 'sha256'), 'hex') $$;

CREATE FUNCTION app_security.finance_auth_session()
RETURNS TABLE (session_hash text, started_at timestamptz, expires_at timestamptz)
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT public.current_single_device_session_hash(), s.created_at,
    least(coalesce(s.not_after, s.created_at + interval '30 days'), s.created_at + interval '30 days')
  FROM auth.sessions s
  WHERE s.id = public.current_single_device_session_id() AND s.user_id = auth.uid()
    AND (s.not_after IS NULL OR s.not_after > now())
    AND s.created_at + interval '30 days' > now()
    AND public.can_open_finance_workspace()
$$;

CREATE FUNCTION app_security.finance_active_browser(p_owner uuid, p_hash text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.active_user_sessions w WHERE w.user_id = p_owner
      AND w.session_id_hash = p_hash AND w.revoked_at IS NULL AND w.expires_at > now()
  )
$$;

CREATE FUNCTION app_security.finance_active_phone(p_owner uuid, p_hash text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM app_security.finance_phone m WHERE m.user_id = p_owner AND m.session_hash = p_hash
      AND m.revoked_at IS NULL AND m.expires_at > now()
  )
$$;

CREATE FUNCTION app_security.finance_auth_hash_is_live(p_owner uuid, p_hash text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.sessions s WHERE s.user_id = p_owner
      AND (s.not_after IS NULL OR s.not_after > now())
      AND app_security.finance_access_hash(s.id::text) = p_hash
  )
$$;

CREATE OR REPLACE FUNCTION public.is_current_single_device_session()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM app_security.finance_auth_session() s
    WHERE app_security.finance_active_browser(auth.uid(), s.session_hash)
      OR app_security.finance_active_phone(auth.uid(), s.session_hash)
  )
$$;

CREATE OR REPLACE FUNCTION public.activate_current_single_device_session()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE caller uuid := auth.uid(); s record;
BEGIN
  SELECT * INTO s FROM app_security.finance_auth_session();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A valid signed-in session is required.' USING ERRCODE = '28000';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(caller::text, 2146));
  IF EXISTS (SELECT 1 FROM app_security.finance_phone WHERE user_id = caller) THEN
    IF NOT app_security.finance_active_browser(caller, s.session_hash) THEN
      RAISE EXCEPTION 'Approve this browser from your phone.' USING ERRCODE = 'PT428';
    END IF;
    RETURN;
  END IF;
  PERFORM public.activate_finance_session_internal();
END;
$$;

CREATE OR REPLACE FUNCTION public.end_current_single_device_session()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE caller uuid := auth.uid(); session_key text := public.current_single_device_session_hash();
BEGIN
  IF caller IS NULL OR session_key IS NULL THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(caller::text, 2146));
  UPDATE public.active_user_sessions
    SET revoked_at = now(), last_activity_at = now(), updated_at = now()
    WHERE user_id = caller AND session_id_hash = session_key AND revoked_at IS NULL;
  UPDATE app_security.finance_phone SET revoked_at = now()
    WHERE user_id = caller AND session_hash = session_key AND revoked_at IS NULL;
  DELETE FROM app_security.finance_access_code WHERE user_id = caller AND issuer_hash = session_key;
END;
$$;

CREATE FUNCTION public.create_finance_access_code(p_purpose text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE caller uuid := auth.uid(); s record; code text;
BEGIN
  SELECT * INTO s FROM app_security.finance_auth_session();
  IF NOT FOUND THEN RAISE EXCEPTION 'A valid signed-in session is required.' USING ERRCODE = '28000'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(caller::text, 2146));
  IF p_purpose = 'phone' AND app_security.finance_active_browser(caller, s.session_hash) THEN
    IF EXISTS (SELECT 1 FROM app_security.finance_phone WHERE user_id = caller) THEN
      RAISE EXCEPTION 'This account already has a paired phone. Use your recovery code if you need to replace it.';
    END IF;
  ELSIF p_purpose = 'browser' AND app_security.finance_active_phone(caller, s.session_hash) THEN
    NULL;
  ELSE
    RAISE EXCEPTION 'This device cannot create that code.' USING ERRCODE = '42501';
  END IF;
  code := upper(encode(extensions.gen_random_bytes(6), 'hex'));
  INSERT INTO app_security.finance_access_code AS c VALUES
    (caller, p_purpose, app_security.finance_access_hash(code), s.session_hash, now() + interval '5 minutes')
  ON CONFLICT (user_id, purpose) DO UPDATE
    SET code_hash = excluded.code_hash, issuer_hash = excluded.issuer_hash, expires_at = excluded.expires_at;
  RETURN code;
END;
$$;

CREATE FUNCTION public.pair_finance_phone(p_code text, p_device_key text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE caller uuid := auth.uid(); s record; recovery text; code_issuer text;
BEGIN
  SELECT * INTO s FROM app_security.finance_auth_session();
  IF NOT FOUND OR s.started_at < now() - interval '15 minutes' THEN
    RAISE EXCEPTION 'Sign in again before pairing.' USING ERRCODE = '28000';
  END IF;
  IF coalesce(p_device_key, '') !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid device key.'; END IF;
  IF coalesce(trim(p_code), '') !~* '^[a-f0-9]{12}$' THEN RAISE EXCEPTION 'Enter the pairing code shown on the website.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(caller::text, 2146));
  SELECT issuer_hash INTO code_issuer FROM app_security.finance_access_code
    WHERE user_id = caller AND purpose = 'phone' AND expires_at > now()
      AND code_hash = app_security.finance_access_hash(upper(trim(p_code)));
  IF code_issuer IS NULL OR code_issuer = s.session_hash
    OR NOT app_security.finance_active_browser(caller, code_issuer)
    OR NOT app_security.finance_auth_hash_is_live(caller, code_issuer)
    OR EXISTS (SELECT 1 FROM app_security.finance_phone WHERE user_id = caller) THEN
    RAISE EXCEPTION 'This pairing code is invalid or has expired.';
  END IF;
  recovery := upper(encode(extensions.gen_random_bytes(16), 'hex'));
  INSERT INTO app_security.finance_phone VALUES (caller,
    app_security.finance_access_hash(p_device_key), app_security.finance_access_hash(recovery),
    s.session_hash, s.started_at, s.expires_at, NULL);
  DELETE FROM app_security.finance_access_code WHERE user_id = caller AND purpose = 'phone';
  RETURN recovery;
END;
$$;

CREATE FUNCTION public.activate_finance_phone(p_device_key text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE caller uuid := auth.uid(); s record; m app_security.finance_phone%ROWTYPE;
BEGIN
  SELECT * INTO s FROM app_security.finance_auth_session();
  IF NOT FOUND THEN RAISE EXCEPTION 'A valid signed-in session is required.' USING ERRCODE = '28000'; END IF;
  IF coalesce(p_device_key, '') !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(caller::text, 2146));
  SELECT * INTO m FROM app_security.finance_phone WHERE user_id = caller
    AND device_hash = app_security.finance_access_hash(p_device_key);
  IF NOT FOUND THEN RETURN false; END IF;
  IF app_security.finance_active_browser(caller, s.session_hash) THEN RETURN false; END IF;
  IF app_security.finance_active_phone(caller, s.session_hash) THEN RETURN true; END IF;
  IF m.session_started_at >= s.started_at THEN RETURN false; END IF;
  UPDATE app_security.finance_phone SET session_hash = s.session_hash,
    session_started_at = s.started_at, expires_at = s.expires_at, revoked_at = NULL
    WHERE user_id = caller;
  DELETE FROM app_security.finance_access_code WHERE user_id = caller AND purpose = 'browser';
  RETURN true;
END;
$$;

CREATE FUNCTION public.approve_finance_browser(p_code text, p_recover boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE caller uuid := auth.uid(); s record; code_issuer text; device_code text;
BEGIN
  SELECT * INTO s FROM app_security.finance_auth_session();
  IF NOT FOUND OR s.started_at < now() - interval '15 minutes' THEN
    RAISE EXCEPTION 'Sign in again before approving this browser.' USING ERRCODE = '28000';
  END IF;
  IF coalesce(trim(p_code), '') !~* (CASE WHEN p_recover THEN '^[a-f0-9]{32}$' ELSE '^[a-f0-9]{12}$' END) THEN
    RAISE EXCEPTION 'Enter the full access code.';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(caller::text, 2146));
  IF app_security.finance_active_phone(caller, s.session_hash) THEN
    RAISE EXCEPTION 'Use a separate browser session to open the website.';
  END IF;
  device_code := app_security.finance_access_hash(upper(trim(p_code)));
  IF p_recover THEN
    DELETE FROM app_security.finance_phone WHERE user_id = caller AND recovery_hash = device_code;
    IF NOT FOUND THEN RAISE EXCEPTION 'This recovery code is invalid.'; END IF;
    DELETE FROM app_security.finance_access_code WHERE user_id = caller;
  ELSE
    SELECT issuer_hash INTO code_issuer FROM app_security.finance_access_code
      WHERE user_id = caller AND purpose = 'browser' AND expires_at > now() AND code_hash = device_code;
    IF code_issuer IS NULL OR NOT app_security.finance_active_phone(caller, code_issuer)
      OR NOT app_security.finance_auth_hash_is_live(caller, code_issuer) THEN
      RAISE EXCEPTION 'This browser code is invalid or has expired.';
    END IF;
    DELETE FROM app_security.finance_access_code WHERE user_id = caller AND purpose = 'browser';
  END IF;
  INSERT INTO public.active_user_sessions
    (user_id, session_id_hash, session_started_at, last_activity_at, expires_at, revoked_at, updated_at)
    VALUES (caller, s.session_hash, s.started_at, now(), s.expires_at, NULL, now())
  ON CONFLICT (user_id) DO UPDATE SET session_id_hash = excluded.session_id_hash,
    session_started_at = excluded.session_started_at, last_activity_at = now(),
    expires_at = excluded.expires_at, revoked_at = NULL, updated_at = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_terminate_user_session(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE target_email text; browser_count integer; phone_count integer;
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Administrator access is required.'; END IF;
  SELECT email INTO target_email FROM public.profiles WHERE id = p_user_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'That user is unavailable.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 2146));
  UPDATE public.active_user_sessions SET revoked_at = now(), last_activity_at = now(), updated_at = now()
    WHERE user_id = p_user_id AND revoked_at IS NULL;
  GET DIAGNOSTICS browser_count = ROW_COUNT;
  UPDATE app_security.finance_phone SET revoked_at = now() WHERE user_id = p_user_id AND revoked_at IS NULL;
  GET DIAGNOSTICS phone_count = ROW_COUNT;
  DELETE FROM app_security.finance_access_code WHERE user_id = p_user_id;
  IF browser_count + phone_count > 0 THEN
    INSERT INTO public.audit_events (user_id, actor_id, entity_table, entity_id, entity_name, action, details)
    VALUES (p_user_id, auth.uid(), 'authentication', p_user_id, target_email, 'signed_out',
      jsonb_build_object('Reason', 'Session terminated by administrator'));
    INSERT INTO public.platform_admin_activity_log (actor_id, target_user_id, target_email, action, details)
    VALUES (auth.uid(), p_user_id, target_email, 'session_terminated',
      jsonb_build_object('Terminated sessions', browser_count + phone_count));
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.list_platform_user_counts()
RETURNS TABLE(user_id uuid, transaction_count bigint, category_count bigint, last_login_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Administrator access is required.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT p.id,
    (SELECT count(*) FROM public.transactions t WHERE t.user_id = p.id),
    (SELECT count(*) FROM public.categories c WHERE c.user_id = p.id AND c.deleted_at IS NULL),
    greatest(browser.session_started_at, phone.session_started_at)
  FROM public.profiles p
  LEFT JOIN public.active_user_sessions browser ON browser.user_id = p.id
  LEFT JOIN app_security.finance_phone phone ON phone.user_id = p.id
  WHERE p.deleted_at IS NULL;
END;
$$;

CREATE FUNCTION public.finance_phone_balance_preferences(p_layout text DEFAULT NULL, p_accounts uuid[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE caller uuid := auth.uid(); result jsonb;
BEGIN
  PERFORM public.require_current_single_device_session();
  IF p_layout IS NOT NULL THEN
    IF p_layout NOT IN ('list', 'cards') OR coalesce(cardinality(p_accounts), 0) > 1000 THEN
      RAISE EXCEPTION 'Invalid balance preferences.';
    END IF;
    INSERT INTO app_security.finance_phone_preferences VALUES (caller, p_layout, p_accounts)
    ON CONFLICT (user_id) DO UPDATE SET layout = excluded.layout, accounts = excluded.accounts;
  END IF;
  SELECT jsonb_build_object('layout', layout, 'accounts', accounts) INTO result
    FROM app_security.finance_phone_preferences WHERE user_id = caller;
  RETURN coalesce(result, '{"layout":"list","accounts":null}'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION app_security.finance_access_hash(text), app_security.finance_auth_session(),
  app_security.finance_active_browser(uuid, text), app_security.finance_active_phone(uuid, text),
  app_security.finance_auth_hash_is_live(uuid, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_finance_access_code(text), public.pair_finance_phone(text, text),
  public.activate_finance_phone(text), public.approve_finance_browser(text, boolean),
  public.finance_phone_balance_preferences(text, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_finance_access_code(text), public.pair_finance_phone(text, text),
  public.activate_finance_phone(text), public.approve_finance_browser(text, boolean),
  public.finance_phone_balance_preferences(text, uuid[]) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
