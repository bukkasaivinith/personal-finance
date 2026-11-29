BEGIN;
CREATE SCHEMA habit_tracker;
REVOKE ALL ON SCHEMA habit_tracker FROM PUBLIC,anon,authenticated;
GRANT USAGE ON SCHEMA habit_tracker TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA habit_tracker REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA habit_tracker REVOKE ALL ON TABLES FROM PUBLIC,anon,authenticated;

CREATE TABLE habit_tracker.habits (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 100),
  description text NOT NULL DEFAULT '' CHECK(length(description) <= 1000),
  emoji text NOT NULL DEFAULT '✓' CHECK(length(emoji) BETWEEN 1 AND 16),
  color text NOT NULL DEFAULT '#244c3b' CHECK(color ~ '^#[0-9a-fA-F]{6}$'),
  priority text NOT NULL CHECK(priority IN ('low','normal','high')),
  starts_on date NOT NULL CHECK(isfinite(starts_on)),
  ends_on date CHECK(isfinite(ends_on) AND ends_on >= starts_on),
  archived_on date,
  archive_periods jsonb NOT NULL DEFAULT '[]',
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id,user_id)
);
CREATE TABLE habit_tracker.habit_revisions (
  habit_id uuid NOT NULL REFERENCES habit_tracker.habits(id) ON DELETE CASCADE,
  effective_on date NOT NULL,
  config jsonb NOT NULL,
  PRIMARY KEY(habit_id,effective_on)
);
CREATE TABLE habit_tracker.habit_updates (
  habit_id uuid NOT NULL,
  user_id uuid NOT NULL,
  day date NOT NULL CHECK(isfinite(day) AND day <= (now() AT TIME ZONE 'Asia/Kolkata')::date),
  data jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(habit_id,day),
  FOREIGN KEY(habit_id,user_id) REFERENCES habit_tracker.habits(id,user_id) ON DELETE CASCADE
);
CREATE TABLE habit_tracker.habit_files (
  id uuid PRIMARY KEY,
  habit_id uuid NOT NULL,
  user_id uuid NOT NULL,
  day date NOT NULL CHECK(isfinite(day) AND day <= (now() AT TIME ZONE 'Asia/Kolkata')::date),
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 150),
  mime text NOT NULL CHECK(mime IN ('image/png','image/jpeg','image/webp','application/pdf','text/plain')),
  content text NOT NULL CHECK(length(content) BETWEEN 1 AND 2796204),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(habit_id,user_id) REFERENCES habit_tracker.habits(id,user_id) ON DELETE CASCADE
);
CREATE INDEX habit_owner_idx ON habit_tracker.habits(user_id,created_at);
CREATE INDEX habit_updates_owner_idx ON habit_tracker.habit_updates(user_id,day);
CREATE INDEX habit_files_owner_idx ON habit_tracker.habit_files(user_id,habit_id,day);

ALTER TABLE habit_tracker.habits ENABLE ROW LEVEL SECURITY;
ALTER TABLE habit_tracker.habit_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE habit_tracker.habit_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE habit_tracker.habit_files ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON habit_tracker.habits,habit_tracker.habit_revisions,habit_tracker.habit_updates,habit_tracker.habit_files FROM PUBLIC,anon,authenticated;
GRANT SELECT ON habit_tracker.habits,habit_tracker.habit_revisions,habit_tracker.habit_updates,habit_tracker.habit_files TO authenticated;
CREATE POLICY habits_owner ON habit_tracker.habits FOR SELECT TO authenticated USING(user_id=auth.uid() AND public.is_finance_user_active(user_id) AND public.is_current_single_device_session() AND NOT public.is_platform_admin());
CREATE POLICY habit_revisions_owner ON habit_tracker.habit_revisions FOR SELECT TO authenticated USING(EXISTS(SELECT 1 FROM habit_tracker.habits h WHERE h.id=habit_id));
CREATE POLICY habit_updates_owner ON habit_tracker.habit_updates FOR SELECT TO authenticated USING(user_id=auth.uid() AND public.is_finance_user_active(user_id) AND public.is_current_single_device_session() AND NOT public.is_platform_admin());
CREATE POLICY habit_files_owner ON habit_tracker.habit_files FOR SELECT TO authenticated USING(user_id=auth.uid() AND public.is_finance_user_active(user_id) AND public.is_current_single_device_session() AND NOT public.is_platform_admin());

CREATE FUNCTION habit_tracker.validate_habit_config(c jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE item jsonb;
BEGIN
  IF jsonb_typeof(c) IS DISTINCT FROM 'object' OR octet_length(c::text)>16000 OR c->>'kind' IS NULL OR c->>'kind' NOT IN ('boolean','numeric','limit')
    OR c->>'scheduleMode' IS NULL OR c->>'scheduleMode' NOT IN ('flexible','fixed')
    OR (c->>'frequency'='weekly' AND (c->>'quota')::integer>7)
    OR jsonb_array_length(c->'pauses')>100
    OR c->>'workoutKind' IS NULL OR c->>'workoutKind' NOT IN ('any','run','walk','cycle','treadmill','race')
    OR c->>'frequency' IS NULL OR c->>'frequency' NOT IN ('daily','weekdays','weekly','monthly')
    OR NOT (COALESCE((c->>'target')::numeric,0) > 0 AND (c->>'target')::numeric <= 1000000)
    OR length(COALESCE(c->>'unit','')) > 30
    OR jsonb_typeof(c->'days') IS DISTINCT FROM 'array'
    OR jsonb_typeof(c->'monthDays') IS DISTINCT FROM 'array'
    OR jsonb_typeof(c->'targets') IS DISTINCT FROM 'object'
    OR jsonb_typeof(c->'pauses') IS DISTINCT FROM 'array'
    OR COALESCE((c->>'quota')::integer,0) NOT BETWEEN 1 AND 31
    OR c->>'workoutMetric' IS NULL OR c->>'workoutMetric' NOT IN ('none','count','minutes','kilometres') THEN
    RAISE EXCEPTION 'Check the habit goal and schedule.';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(c->'days') LOOP
    IF (item::text)::integer NOT BETWEEN 0 AND 6 THEN RAISE EXCEPTION 'Choose valid weekdays.'; END IF;
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(c->'monthDays') LOOP
    IF (item::text)::integer NOT BETWEEN 1 AND 31 THEN RAISE EXCEPTION 'Choose valid month dates.'; END IF;
  END LOOP;
  IF c->>'frequency'='weekdays' AND jsonb_array_length(c->'days')=0 THEN RAISE EXCEPTION 'Choose at least one weekday.'; END IF;
  IF c->>'frequency'='weekly' AND c->>'scheduleMode'='fixed' AND jsonb_array_length(c->'days')=0 THEN RAISE EXCEPTION 'Choose weekdays.'; END IF;
  IF c->>'frequency'='monthly' AND c->>'scheduleMode'='fixed' AND jsonb_array_length(c->'monthDays')=0 THEN RAISE EXCEPTION 'Choose at least one monthly date.'; END IF;
  FOR item IN SELECT jsonb_build_object('key',key,'value',value) FROM jsonb_each(c->'targets') LOOP
    IF (item->>'key')::integer NOT BETWEEN 0 AND 6 OR NOT ((item->>'value')::numeric > 0 AND (item->>'value')::numeric <=1000000) THEN RAISE EXCEPTION 'Check the weekday targets.'; END IF;
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(c->'pauses') LOOP
    IF item->>'from' IS NULL OR item->>'to' IS NULL OR NOT isfinite((item->>'from')::date) OR NOT isfinite((item->>'to')::date)
      OR (item->>'from')::date > (item->>'to')::date THEN RAISE EXCEPTION 'Check the pause dates.'; END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION habit_tracker.validate_habit_config(jsonb) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION habit_tracker.save_habit(p_id uuid,p_details jsonb,p_config jsonb,p_version integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE h habit_tracker.habits; effective date; caller uuid:=auth.uid();
BEGIN
  PERFORM public.require_current_single_device_session();
  IF public.is_platform_admin() THEN RAISE EXCEPTION 'Use a personal account for habits.'; END IF;
  PERFORM habit_tracker.validate_habit_config(p_config);
  IF p_version=0 THEN
    INSERT INTO habit_tracker.habits(id,user_id,name,description,emoji,color,priority,starts_on,ends_on)
    VALUES(p_id,caller,btrim(p_details->>'name'),COALESCE(p_details->>'description',''),p_details->>'emoji',p_details->>'color',p_details->>'priority',(p_details->>'starts_on')::date,NULLIF(p_details->>'ends_on','')::date)
    RETURNING * INTO h;
    effective:=h.starts_on;
  ELSE
    SELECT * INTO h FROM habit_tracker.habits WHERE id=p_id AND user_id=caller FOR UPDATE;
    IF NOT FOUND OR h.archived_on IS NOT NULL THEN RAISE EXCEPTION 'This habit is unavailable.'; END IF;
    IF h.version IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'This habit changed in another tab. Refresh before editing.'; END IF;
    UPDATE habit_tracker.habits SET name=btrim(p_details->>'name'),description=COALESCE(p_details->>'description',''),emoji=p_details->>'emoji',color=p_details->>'color',priority=p_details->>'priority',version=version+1
    WHERE id=p_id RETURNING * INTO h;
    effective:=GREATEST(h.starts_on,(now() AT TIME ZONE 'Asia/Kolkata')::date);
  END IF;
  INSERT INTO habit_tracker.habit_revisions(habit_id,effective_on,config) VALUES(p_id,effective,p_config)
  ON CONFLICT(habit_id,effective_on) DO UPDATE SET config=EXCLUDED.config;
  RETURN to_jsonb(h);
END;
$$;

CREATE FUNCTION habit_tracker.save_habit_update(p_habit_id uuid,p_day date,p_data jsonb,p_version integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE h habit_tracker.habits; entry habit_tracker.habit_updates; current_version integer;
BEGIN
  PERFORM public.require_current_single_device_session();
  SELECT * INTO h FROM habit_tracker.habits WHERE id=p_habit_id AND user_id=auth.uid() AND archived_on IS NULL FOR UPDATE;
  IF NOT FOUND OR public.is_platform_admin() THEN RAISE EXCEPTION 'This habit is unavailable.'; END IF;
  IF p_day<h.starts_on OR (h.ends_on IS NOT NULL AND p_day>h.ends_on) THEN RAISE EXCEPTION 'Choose a date within this habit schedule.'; END IF;
  IF jsonb_typeof(p_data) IS DISTINCT FROM 'object' OR p_data->>'status' IS NULL OR p_data->>'status' NOT IN ('done','partial','progress','skipped','pending')
    OR octet_length(p_data::text)>12000
    OR NOT (COALESCE((p_data->>'value')::numeric,-1) BETWEEN 0 AND 1000000)
    OR NOT (COALESCE((p_data->>'partial')::numeric,-1) BETWEEN 0 AND 1)
    OR length(COALESCE(p_data->>'note',''))>2000
    OR COALESCE((p_data->>'mood')::integer,0) NOT BETWEEN 0 AND 5
    OR COALESCE((p_data->>'energy')::integer,0) NOT BETWEEN 0 AND 5
    OR COALESCE((p_data->>'difficulty')::integer,0) NOT BETWEEN 0 AND 5 THEN RAISE EXCEPTION 'Check the daily update.'; END IF;
  SELECT version INTO current_version FROM habit_tracker.habit_updates WHERE habit_id=p_habit_id AND day=p_day;
  IF COALESCE(current_version,0) IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'This update changed in another tab. Refresh to load it.'; END IF;
  INSERT INTO habit_tracker.habit_updates(habit_id,user_id,day,data) VALUES(p_habit_id,auth.uid(),p_day,p_data)
  ON CONFLICT(habit_id,day) DO UPDATE SET data=EXCLUDED.data,version=habit_tracker.habit_updates.version+1,updated_at=now() RETURNING * INTO entry;
  RETURN to_jsonb(entry);
END;
$$;

CREATE FUNCTION habit_tracker.manage_habit(p_id uuid,p_action text,p_version integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE h habit_tracker.habits;
BEGIN
  PERFORM public.require_current_single_device_session();
  SELECT * INTO h FROM habit_tracker.habits WHERE id=p_id AND user_id=auth.uid() FOR UPDATE;
  IF NOT FOUND OR public.is_platform_admin() THEN RAISE EXCEPTION 'This habit is unavailable.'; END IF;
  IF h.version IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'This habit changed. Refresh to load it.'; END IF;
  IF p_action='delete' THEN
    IF h.archived_on IS NULL THEN RAISE EXCEPTION 'Archive this habit before permanently deleting it.'; END IF;
    DELETE FROM habit_tracker.habits WHERE id=p_id;
  ELSIF p_action='archive' THEN
    UPDATE habit_tracker.habits SET archived_on=(now() AT TIME ZONE 'Asia/Kolkata')::date,version=version+1 WHERE id=p_id;
  ELSIF p_action='restore' THEN
    UPDATE habit_tracker.habits SET archive_periods=CASE WHEN h.archived_on IS NOT NULL AND h.archived_on<(now() AT TIME ZONE 'Asia/Kolkata')::date THEN archive_periods || jsonb_build_array(jsonb_build_object('from',h.archived_on,'to',(now() AT TIME ZONE 'Asia/Kolkata')::date-1)) ELSE archive_periods END,archived_on=NULL,version=version+1 WHERE id=p_id;
  ELSE RAISE EXCEPTION 'Choose a valid habit action.';
  END IF;
END;
$$;

CREATE FUNCTION habit_tracker.save_habit_file(p_id uuid,p_habit_id uuid,p_day date,p_name text,p_mime text,p_content text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE h habit_tracker.habits;
BEGIN
  PERFORM public.require_current_single_device_session();
  SELECT * INTO h FROM habit_tracker.habits WHERE id=p_habit_id AND user_id=auth.uid() AND archived_on IS NULL FOR UPDATE;
  IF NOT FOUND OR public.is_platform_admin() THEN RAISE EXCEPTION 'This habit is unavailable.'; END IF;
  IF p_day<h.starts_on OR (h.ends_on IS NOT NULL AND p_day>h.ends_on) THEN RAISE EXCEPTION 'Choose a scheduled date.'; END IF;
  IF p_content IS NULL OR length(p_content)>2796204 THEN RAISE EXCEPTION 'Choose files under 2 MB.'; END IF;
  IF octet_length(decode(p_content,'base64')) NOT BETWEEN 1 AND 2097152 THEN RAISE EXCEPTION 'Choose files under 2 MB.'; END IF;
  IF EXISTS(SELECT 1 FROM habit_tracker.habit_files WHERE id=p_id) THEN RAISE EXCEPTION 'This attachment already exists.'; END IF;
  IF (SELECT count(*) FROM habit_tracker.habit_files WHERE habit_id=p_habit_id AND day=p_day)>=8 THEN RAISE EXCEPTION 'Use up to eight attachments per habit per day.'; END IF;
  INSERT INTO habit_tracker.habit_files(id,habit_id,user_id,day,name,mime,content) VALUES(p_id,p_habit_id,auth.uid(),p_day,p_name,p_mime,p_content);
END;
$$;
CREATE FUNCTION habit_tracker.delete_habit_file(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM public.require_current_single_device_session();
  IF public.is_platform_admin() THEN RAISE EXCEPTION 'Use a personal account for habits.'; END IF;
  DELETE FROM habit_tracker.habit_files WHERE id=p_id AND user_id=auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'This attachment is unavailable.'; END IF;
END;
$$;

CREATE FUNCTION habit_tracker.habit_workout_activity() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM public.require_current_single_device_session();
  IF public.is_platform_admin() THEN RAISE EXCEPTION 'Use a personal account for habits.'; END IF;
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'day',activity_date,'kind',kind,'minutes',COALESCE(duration_seconds,0)/60.0,'kilometres',COALESCE(distance_meters,0)/1000.0)) FROM athlete.activities WHERE user_id=auth.uid()),'[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION habit_tracker.save_habit(uuid,jsonb,jsonb,integer),habit_tracker.save_habit_update(uuid,date,jsonb,integer),habit_tracker.manage_habit(uuid,text,integer),habit_tracker.save_habit_file(uuid,uuid,date,text,text,text),habit_tracker.delete_habit_file(uuid),habit_tracker.habit_workout_activity() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION habit_tracker.save_habit(uuid,jsonb,jsonb,integer),habit_tracker.save_habit_update(uuid,date,jsonb,integer),habit_tracker.manage_habit(uuid,text,integer),habit_tracker.save_habit_file(uuid,uuid,date,text,text,text),habit_tracker.delete_habit_file(uuid),habit_tracker.habit_workout_activity() TO authenticated;

CREATE FUNCTION habit_tracker.platform_habit_counts() RETURNS TABLE(user_id uuid,habit_count bigint) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Administrator access is required.' USING ERRCODE='42501'; END IF;
  RETURN QUERY SELECT p.id,(SELECT count(*) FROM habit_tracker.habits h WHERE h.user_id=p.id) FROM public.profiles p WHERE p.deleted_at IS NULL;
END;
$$;
REVOKE ALL ON FUNCTION habit_tracker.platform_habit_counts() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION habit_tracker.platform_habit_counts() TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
