BEGIN;

-- A private side table also keeps PANs out of snapshots, IPO event payloads and ordinary portfolio reads.
CREATE TABLE app_security.ipo_demat_pans (
  demat_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ciphertext bytea NOT NULL
);
CREATE INDEX ipo_demat_pans_owner_idx ON app_security.ipo_demat_pans(user_id);
ALTER TABLE app_security.ipo_demat_pans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_security.ipo_demat_pans FROM PUBLIC, anon, authenticated, service_role;

-- Use the project's Vault to protect a random encryption key. Never use an application setting,
-- browser key, or a plaintext fallback. A missing key with existing ciphertext requires recovery.
CREATE FUNCTION app_security.ipo_pan_key(p_initialize boolean)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  k text;
  key_name constant text := 'ipo_demat_pan_encryption_key_v1';
BEGIN
  IF to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE EXCEPTION 'Secure PAN storage requires Supabase Vault. Contact the site administrator.' USING ERRCODE = '55000';
  END IF;
  IF has_schema_privilege('anon', 'vault', 'USAGE') OR has_schema_privilege('authenticated', 'vault', 'USAGE') THEN
    RAISE EXCEPTION 'Secure PAN storage requires a private Vault schema.' USING ERRCODE = '55000';
  END IF;

  SELECT v.decrypted_secret INTO k FROM vault.decrypted_secrets v WHERE v.name = key_name;
  IF k IS NULL AND p_initialize THEN
    -- Two users may save their first PAN at once. Generate at most one key.
    PERFORM pg_advisory_xact_lock(hashtextextended(key_name, 0));
    SELECT v.decrypted_secret INTO k FROM vault.decrypted_secrets v WHERE v.name = key_name;
    IF k IS NULL AND NOT EXISTS (SELECT FROM app_security.ipo_demat_pans) THEN
      k := encode(extensions.gen_random_bytes(32), 'hex');
      PERFORM vault.create_secret(k, key_name, 'Private demat PAN encryption key');
    END IF;
  END IF;
  IF k IS NULL OR length(k) <> 64 THEN
    RAISE EXCEPTION 'The PAN encryption key is unavailable. Contact the site administrator.' USING ERRCODE = '55000';
  END IF;
  RETURN k;
END;
$$;

CREATE FUNCTION app_security.erase_archived_demat_pan()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM app_security.ipo_demat_pans WHERE demat_id = NEW.id AND user_id = NEW.user_id;
  RETURN NULL;
END;
$$;

CREATE FUNCTION app_security.erase_deleted_user_pans()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM app_security.ipo_demat_pans WHERE user_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER erase_deleted_user_pans AFTER UPDATE OF deleted_at ON public.profiles
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app_security.erase_deleted_user_pans();

DO $migration$
DECLARE
  s text := CASE WHEN to_regclass('investment.ipo_applicant_accounts') IS NOT NULL THEN 'investment' ELSE 'public' END;
BEGIN
  EXECUTE format('ALTER TABLE app_security.ipo_demat_pans ADD FOREIGN KEY (demat_id, user_id) REFERENCES %I.ipo_applicant_accounts(id, user_id) ON DELETE CASCADE', s);
  EXECUTE format('CREATE TRIGGER erase_archived_demat_pan AFTER UPDATE OF archived ON %I.ipo_applicant_accounts
    FOR EACH ROW WHEN (NEW.archived AND NOT OLD.archived) EXECUTE FUNCTION app_security.erase_archived_demat_pan()', s);
  EXECUTE format($definition$
    CREATE FUNCTION app_security.erase_archived_holder_pans()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
    BEGIN
      DELETE FROM app_security.ipo_demat_pans secret USING %I.ipo_applicant_accounts demat
        WHERE demat.applicant_id = NEW.id AND demat.user_id = NEW.user_id
          AND secret.demat_id = demat.id AND secret.user_id = demat.user_id;
      RETURN NULL;
    END;
    $$;
  $definition$, s);
  EXECUTE format('CREATE TRIGGER erase_archived_holder_pans AFTER UPDATE OF archived ON %I.ipo_applicants
    FOR EACH ROW WHEN (NEW.archived AND NOT OLD.archived) EXECUTE FUNCTION app_security.erase_archived_holder_pans()', s);

  EXECUTE format($definition$
    CREATE FUNCTION app_security.require_active_pan_demat(p_demat_id uuid)
    RETURNS uuid LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
    DECLARE
      owner_id uuid := public.ipo_require_owner();
    BEGIN
      IF NOT public.is_finance_workspace_owner() OR NOT EXISTS (
        SELECT FROM %1$I.ipo_applicant_accounts d
        JOIN %1$I.ipo_applicants h ON h.id = d.applicant_id AND h.user_id = d.user_id
        WHERE d.id = p_demat_id AND d.user_id = owner_id AND NOT d.archived AND NOT h.archived
      ) THEN
        RAISE EXCEPTION 'Demat account unavailable.' USING ERRCODE = '42501';
      END IF;
      RETURN owner_id;
    END;
    $$;
  $definition$, s);
END;
$migration$;

-- The existing demat RPCs validate the holder and preserve history. Only ordinary fields
-- flow into them. Their changes and the PAN write either commit together or roll back.
CREATE FUNCTION public.save_ipo_demat_with_pan(
  p_demat_id uuid, p_holder_name text, p_nickname text, p_designation text,
  p_broker text, p_pan text, p_remove_pan boolean
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner_id uuid := public.ipo_require_owner();
  account_id uuid := p_demat_id;
  normalized text := upper(btrim(p_pan) COLLATE "C");
BEGIN
  IF NOT public.is_finance_workspace_owner() THEN
    RAISE EXCEPTION 'Demat account unavailable.' USING ERRCODE = '42501';
  END IF;
  IF p_remove_pan IS NULL OR (p_remove_pan AND (p_pan IS NOT NULL OR p_demat_id IS NULL)) THEN
    RAISE EXCEPTION 'Choose a valid PAN action.' USING ERRCODE = '22023';
  END IF;
  IF p_pan IS NOT NULL AND (length(normalized) <> 10 OR normalized COLLATE "C" !~ '^[A-Z]{5}[0-9]{4}[A-Z]$') THEN
    RAISE EXCEPTION 'Enter a valid 10-character PAN.' USING ERRCODE = '22023';
  END IF;
  IF account_id IS NULL THEN
    account_id := public.save_ipo_demat_account(p_holder_name, p_nickname, p_designation, p_broker);
  ELSE
    PERFORM public.update_ipo_demat_account(account_id, p_holder_name, p_nickname, p_designation, p_broker);
  END IF;
  owner_id := app_security.require_active_pan_demat(account_id);
  IF p_remove_pan THEN
    -- Removing an already absent PAN is explicitly idempotent.
    DELETE FROM app_security.ipo_demat_pans WHERE demat_id = account_id AND user_id = owner_id;
  ELSIF normalized IS NOT NULL THEN
    INSERT INTO app_security.ipo_demat_pans AS stored (demat_id, user_id, ciphertext)
    VALUES (account_id, owner_id, extensions.pgp_sym_encrypt(normalized, app_security.ipo_pan_key(true), 'cipher-algo=aes256'))
    ON CONFLICT (demat_id) DO UPDATE SET ciphertext = EXCLUDED.ciphertext
      WHERE stored.user_id = EXCLUDED.user_id AND p_demat_id IS NOT NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'This demat account already has a saved PAN. Edit the account to replace it.' USING ERRCODE = '22023'; END IF;
  END IF;
  RETURN account_id;
END;
$$;

CREATE FUNCTION public.get_ipo_demat_pan_status(p_demat_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE owner_id uuid := app_security.require_active_pan_demat(p_demat_id);
BEGIN
  RETURN EXISTS (SELECT FROM app_security.ipo_demat_pans WHERE demat_id = p_demat_id AND user_id = owner_id);
END;
$$;

-- POST only through PostgREST for explicit owner reveal. Avoid retaining the response.
CREATE FUNCTION public.reveal_ipo_demat_pan(p_demat_id uuid)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE owner_id uuid := app_security.require_active_pan_demat(p_demat_id);
  encrypted bytea;
BEGIN
  PERFORM set_config('response.headers', '[{"Cache-Control":"private, no-store"}]', true);
  SELECT ciphertext INTO encrypted FROM app_security.ipo_demat_pans WHERE demat_id = p_demat_id AND user_id = owner_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN extensions.pgp_sym_decrypt(encrypted, app_security.ipo_pan_key(false));
END;
$$;

REVOKE ALL ON FUNCTION app_security.ipo_pan_key(boolean), app_security.require_active_pan_demat(uuid),
  app_security.erase_archived_demat_pan(), app_security.erase_archived_holder_pans(), app_security.erase_deleted_user_pans(),
  public.save_ipo_demat_with_pan(uuid,text,text,text,text,text,boolean),
  public.get_ipo_demat_pan_status(uuid), public.reveal_ipo_demat_pan(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_ipo_demat_with_pan(uuid,text,text,text,text,text,boolean),
  public.get_ipo_demat_pan_status(uuid), public.reveal_ipo_demat_pan(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
