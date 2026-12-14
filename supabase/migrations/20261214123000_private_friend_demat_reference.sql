BEGIN;

-- Reference details are separate from IPO events, snapshots and portfolio reads.
CREATE TABLE app_security.ipo_demat_reference (
  demat_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ciphertext bytea NOT NULL
);
CREATE INDEX ipo_demat_reference_owner_idx ON app_security.ipo_demat_reference(user_id);
ALTER TABLE app_security.ipo_demat_reference ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_security.ipo_demat_reference FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION app_security.ipo_demat_reference_key(p_initialize boolean)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  key_name constant text := 'ipo_demat_reference_key_v1';
  encryption_key text;
BEGIN
  IF to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE EXCEPTION 'Secure demat details require Supabase Vault.' USING ERRCODE = '55000';
  END IF;
  IF has_schema_privilege('anon', 'vault', 'USAGE') OR has_schema_privilege('authenticated', 'vault', 'USAGE') THEN
    RAISE EXCEPTION 'Secure demat details require a private Vault schema.' USING ERRCODE = '55000';
  END IF;
  SELECT v.decrypted_secret INTO encryption_key FROM vault.decrypted_secrets v WHERE v.name = key_name;
  IF encryption_key IS NULL AND p_initialize THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(key_name, 0));
    SELECT v.decrypted_secret INTO encryption_key FROM vault.decrypted_secrets v WHERE v.name = key_name;
    IF encryption_key IS NULL AND NOT EXISTS (SELECT FROM app_security.ipo_demat_reference) THEN
      encryption_key := encode(extensions.gen_random_bytes(32), 'hex');
      PERFORM vault.create_secret(encryption_key, key_name, 'Private demat reference encryption key');
    END IF;
  END IF;
  IF encryption_key IS NULL OR length(encryption_key) <> 64 THEN
    RAISE EXCEPTION 'The demat reference encryption key is unavailable.' USING ERRCODE = '55000';
  END IF;
  RETURN encryption_key;
END;
$$;

CREATE FUNCTION app_security.erase_unavailable_demat_reference()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM app_security.ipo_demat_reference WHERE demat_id = NEW.id AND user_id = NEW.user_id;
  RETURN NULL;
END;
$$;

CREATE FUNCTION app_security.erase_deleted_user_demat_reference()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM app_security.ipo_demat_reference WHERE user_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER erase_deleted_user_demat_reference AFTER UPDATE OF deleted_at ON public.profiles
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app_security.erase_deleted_user_demat_reference();

DO $migration$
DECLARE
  s text := CASE WHEN to_regclass('investment.ipo_applicant_accounts') IS NOT NULL THEN 'investment' ELSE 'public' END;
BEGIN
  EXECUTE format('ALTER TABLE app_security.ipo_demat_reference ADD FOREIGN KEY (demat_id, user_id) REFERENCES %I.ipo_applicant_accounts(id, user_id) ON DELETE CASCADE', s);
  EXECUTE format('CREATE TRIGGER erase_unavailable_demat_reference AFTER UPDATE OF archived ON %I.ipo_applicant_accounts
    FOR EACH ROW WHEN (NEW.archived AND NOT OLD.archived) EXECUTE FUNCTION app_security.erase_unavailable_demat_reference()', s);

  EXECUTE format($definition$
    CREATE FUNCTION app_security.erase_unavailable_holder_demat_reference()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
    BEGIN
      DELETE FROM app_security.ipo_demat_reference secret USING %I.ipo_applicant_accounts demat
        WHERE demat.applicant_id = NEW.id AND demat.user_id = NEW.user_id
          AND secret.demat_id = demat.id AND secret.user_id = demat.user_id;
      RETURN NULL;
    END;
    $$;
  $definition$, s);
  EXECUTE format('CREATE TRIGGER erase_unavailable_holder_demat_reference AFTER UPDATE OF archived, designation ON %I.ipo_applicants
    FOR EACH ROW WHEN ((NEW.archived AND NOT OLD.archived) OR (OLD.designation = ''friend'' AND NEW.designation <> ''friend''))
    EXECUTE FUNCTION app_security.erase_unavailable_holder_demat_reference()', s);

  EXECUTE format($definition$
    CREATE FUNCTION app_security.require_friend_demat(p_demat_id uuid, p_owner_id uuid)
    RETURNS void LANGUAGE plpgsql STABLE SET search_path = pg_catalog AS $$
    BEGIN
      IF NOT EXISTS (
        SELECT FROM %1$I.ipo_applicant_accounts d
        JOIN %1$I.ipo_applicants h ON h.id = d.applicant_id AND h.user_id = d.user_id
        WHERE d.id = p_demat_id AND d.user_id = p_owner_id AND NOT d.archived AND NOT h.archived
          AND h.designation = 'friend'
      ) THEN
        RAISE EXCEPTION 'Demat account unavailable.' USING ERRCODE = '42501';
      END IF;
    END;
    $$;
  $definition$, s);
END;
$migration$;

CREATE FUNCTION public.save_ipo_demat_with_reference(
  p_demat_id uuid, p_holder_name text, p_nickname text, p_designation text, p_broker text,
  p_upi_id text, p_pan text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner_id uuid := public.ipo_require_owner();
  account_id uuid := p_demat_id;
  upi_id text := NULLIF(btrim(p_upi_id), '');
  pan text := NULLIF(upper(btrim(p_pan) COLLATE "C"), '');
BEGIN
  IF NOT public.is_finance_workspace_owner() THEN
    RAISE EXCEPTION 'Demat account unavailable.' USING ERRCODE = '42501';
  END IF;
  IF p_designation IS DISTINCT FROM 'friend' THEN
    RAISE EXCEPTION 'Private reference details are available for friends’ accounts.';
  END IF;
  IF upi_id IS NOT NULL AND (length(upi_id) > 120 OR upi_id COLLATE "C" !~ '^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$') THEN
    RAISE EXCEPTION 'Enter a UPI ID in the format name@bank.';
  END IF;
  IF pan IS NOT NULL AND (length(pan) <> 10 OR pan COLLATE "C" !~ '^[A-Z]{5}[0-9]{4}[A-Z]$') THEN
    RAISE EXCEPTION 'Enter a valid 10-character PAN.';
  END IF;
  IF account_id IS NULL THEN
    account_id := public.save_ipo_demat_account(p_holder_name, p_nickname, p_designation, p_broker);
  ELSE
    PERFORM public.update_ipo_demat_account(account_id, p_holder_name, p_nickname, p_designation, p_broker);
  END IF;
  PERFORM app_security.require_friend_demat(account_id, owner_id);

  IF upi_id IS NULL AND pan IS NULL THEN
    IF p_demat_id IS NOT NULL THEN
      DELETE FROM app_security.ipo_demat_reference WHERE demat_id = account_id AND user_id = owner_id;
    END IF;
  ELSE
    INSERT INTO app_security.ipo_demat_reference AS stored (demat_id, user_id, ciphertext)
    VALUES (account_id, owner_id, extensions.pgp_sym_encrypt(
      jsonb_build_object('upiId', upi_id, 'pan', pan)::text, app_security.ipo_demat_reference_key(true), 'cipher-algo=aes256'))
    ON CONFLICT (demat_id) DO UPDATE SET ciphertext = EXCLUDED.ciphertext
      WHERE stored.user_id = EXCLUDED.user_id AND p_demat_id IS NOT NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'This account already has reference details. Edit the existing account to change them.';
    END IF;
  END IF;
  RETURN account_id;
END;
$$;

CREATE FUNCTION public.get_ipo_demat_reference(p_demat_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  owner_id uuid := public.ipo_require_owner();
  encrypted bytea;
BEGIN
  IF NOT public.is_finance_workspace_owner() THEN
    RAISE EXCEPTION 'Demat account unavailable.' USING ERRCODE = '42501';
  END IF;
  PERFORM app_security.require_friend_demat(p_demat_id, owner_id);
  PERFORM set_config('response.headers', '[{"Cache-Control":"private, no-store"}]', true);
  SELECT ciphertext INTO encrypted FROM app_security.ipo_demat_reference WHERE demat_id = p_demat_id AND user_id = owner_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN extensions.pgp_sym_decrypt(encrypted, app_security.ipo_demat_reference_key(false))::jsonb;
END;
$$;

REVOKE ALL ON FUNCTION app_security.ipo_demat_reference_key(boolean), app_security.require_friend_demat(uuid,uuid),
  app_security.erase_unavailable_demat_reference(), app_security.erase_unavailable_holder_demat_reference(),
  app_security.erase_deleted_user_demat_reference(), public.save_ipo_demat_with_reference(uuid,text,text,text,text,text,text),
  public.get_ipo_demat_reference(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_ipo_demat_with_reference(uuid,text,text,text,text,text,text),
  public.get_ipo_demat_reference(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
