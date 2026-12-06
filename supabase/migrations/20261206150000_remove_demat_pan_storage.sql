BEGIN;

-- Remove the public entry points first. Existing demat account RPCs use no PAN data.
DROP FUNCTION IF EXISTS public.save_ipo_demat_with_pan(uuid, text, text, text, text, text, boolean);
DROP FUNCTION IF EXISTS public.get_ipo_demat_pan_status(uuid);
DROP FUNCTION IF EXISTS public.reveal_ipo_demat_pan(uuid);

DO $migration$
DECLARE
  ipo_schema text := CASE WHEN to_regclass('investment.ipo_applicant_accounts') IS NOT NULL
    THEN 'investment' ELSE 'public' END;
BEGIN
  IF to_regclass(format('%I.ipo_applicant_accounts', ipo_schema)) IS NOT NULL THEN
    EXECUTE format('DROP TRIGGER IF EXISTS erase_archived_demat_pan ON %I.ipo_applicant_accounts', ipo_schema);
    EXECUTE format('DROP TRIGGER IF EXISTS erase_archived_holder_pans ON %I.ipo_applicants', ipo_schema);
  END IF;
  IF to_regclass('vault.secrets') IS NOT NULL THEN
    DELETE FROM vault.secrets WHERE name = 'ipo_demat_pan_encryption_key_v1';
  END IF;
END;
$migration$;

DROP TRIGGER IF EXISTS erase_deleted_user_pans ON public.profiles;
DROP FUNCTION IF EXISTS app_security.erase_archived_demat_pan();
DROP FUNCTION IF EXISTS app_security.erase_archived_holder_pans();
DROP FUNCTION IF EXISTS app_security.erase_deleted_user_pans();
DROP FUNCTION IF EXISTS app_security.require_active_pan_demat(uuid);
DROP FUNCTION IF EXISTS app_security.ipo_pan_key(boolean);
DROP TABLE IF EXISTS app_security.ipo_demat_pans;

NOTIFY pgrst, 'reload schema';
COMMIT;
