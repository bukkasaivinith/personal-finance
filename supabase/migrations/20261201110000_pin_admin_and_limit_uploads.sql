BEGIN;

-- Legacy rows may have been created from an email address without proof of ownership.
ALTER TABLE public.platform_administrators ADD COLUMN approved_at timestamptz;
REVOKE ALL ON public.platform_administrators FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT public.is_finance_user_active(auth.uid())
    AND public.is_current_single_device_session()
    AND EXISTS (
      SELECT 1
      FROM public.platform_administrators AS approval
      JOIN auth.users AS account ON account.id = approval.user_id
      WHERE approval.user_id = auth.uid()
        AND approval.approved_at IS NOT NULL
        AND lower(account.email) = 'bukkasaivinith2@gmail.com'
        AND account.email_confirmed_at IS NOT NULL
    );
$$;

CREATE SCHEMA app_security;
REVOKE ALL ON SCHEMA app_security FROM PUBLIC, anon, authenticated;

CREATE TABLE app_security.attachment_upload_limits (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  minute_start timestamptz NOT NULL,
  uploads integer NOT NULL CHECK (uploads BETWEEN 1 AND 60)
);
ALTER TABLE app_security.attachment_upload_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_security.attachment_upload_limits FROM PUBLIC, anon, authenticated;

CREATE FUNCTION app_security.count_attachment_upload()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  caller uuid := auth.uid();
BEGIN
  -- Trusted SQL maintenance does not run with an end-user JWT.
  IF caller IS NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO app_security.attachment_upload_limits AS limits (user_id, minute_start, uploads)
  VALUES (caller, date_trunc('minute', statement_timestamp()), 1)
  ON CONFLICT (user_id) DO UPDATE
  SET minute_start = greatest(limits.minute_start, EXCLUDED.minute_start),
      uploads = CASE WHEN limits.minute_start < EXCLUDED.minute_start THEN 1 ELSE limits.uploads + 1 END
  WHERE limits.minute_start < EXCLUDED.minute_start OR limits.uploads < 60;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Too many uploads. Wait a minute and try again.' USING ERRCODE = 'PT429';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app_security.count_attachment_upload() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER limit_habit_attachments
AFTER INSERT ON habit_tracker.habit_files
FOR EACH ROW EXECUTE FUNCTION app_security.count_attachment_upload();

CREATE TRIGGER limit_athlete_attachments
AFTER INSERT ON athlete.activity_media
FOR EACH ROW EXECUTE FUNCTION app_security.count_attachment_upload();

COMMIT;
