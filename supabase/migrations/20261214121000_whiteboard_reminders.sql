
BEGIN;

CREATE TABLE public.whiteboard_push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE CHECK (char_length(endpoint) <= 2000 AND endpoint ~
    '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.push\.apple\.com|web\.push\.apple\.com)/[A-Za-z0-9_./%+?=&~:-]+$'),
  p256dh text NOT NULL CHECK (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth_secret text NOT NULL CHECK (auth_secret ~ '^[A-Za-z0-9_-]{22}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX whiteboard_push_devices_owner ON public.whiteboard_push_devices(user_id);
ALTER TABLE public.whiteboard_push_devices ENABLE ROW LEVEL SECURITY;
CREATE POLICY whiteboard_push_device_owner ON public.whiteboard_push_devices FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
REVOKE ALL ON public.whiteboard_push_devices FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whiteboard_push_devices TO authenticated;
GRANT SELECT (id) ON public.whiteboard_push_devices TO service_role;
GRANT DELETE ON public.whiteboard_push_devices TO service_role;

CREATE TABLE public.whiteboard_push_delivery (
  note_id uuid NOT NULL REFERENCES public.whiteboard_notes ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.whiteboard_push_devices ON DELETE CASCADE,
  due_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 1,
  try_after timestamptz NOT NULL DEFAULT now() + interval '3 minutes',
  finished boolean NOT NULL DEFAULT false,
  PRIMARY KEY (note_id, device_id, due_at)
);
ALTER TABLE public.whiteboard_push_delivery ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whiteboard_push_delivery FROM PUBLIC, anon, authenticated;
GRANT UPDATE ON public.whiteboard_push_delivery TO service_role;
GRANT SELECT (note_id, device_id, due_at) ON public.whiteboard_push_delivery TO service_role;

CREATE FUNCTION public.claim_whiteboard_reminders()
RETURNS TABLE(note_id uuid, device_id uuid, due_at timestamptz, endpoint text, p256dh text, auth_secret text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH due AS (
    SELECT n.id AS note, s.id AS device, n.reminder_at AS reminder
      FROM public.whiteboard_notes n
      JOIN public.whiteboards b ON b.id = n.board_id AND b.user_id = n.user_id
      JOIN public.whiteboard_push_devices s ON s.user_id = n.user_id
      LEFT JOIN public.whiteboard_push_delivery d
        ON d.note_id = n.id AND d.device_id = s.id AND d.due_at = n.reminder_at
      WHERE n.trashed_at IS NULL AND b.trashed_at IS NULL AND n.reminder_at <= now()
        AND n.reminder_at > now() - interval '1 day'
        AND s.created_at <= n.reminder_at
        AND (n.kind <> 'checklist' OR n.checklist = '[]'::jsonb
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(n.checklist) AS task WHERE task->'done' IS DISTINCT FROM 'true'::jsonb))
        AND (d.note_id IS NULL OR (NOT d.finished AND d.attempts < 4 AND d.try_after <= now()))
      ORDER BY n.reminder_at, n.id, s.id
      LIMIT 25
  ), claimed AS (
    INSERT INTO public.whiteboard_push_delivery AS delivery (note_id, device_id, due_at)
      SELECT note, device, reminder FROM due
    ON CONFLICT ON CONSTRAINT whiteboard_push_delivery_pkey DO UPDATE
      SET attempts = delivery.attempts + 1, try_after = now() + interval '3 minutes'
      WHERE NOT delivery.finished AND delivery.attempts < 4 AND delivery.try_after <= now()
    RETURNING delivery.note_id, delivery.device_id, delivery.due_at
  )
  SELECT c.note_id, c.device_id, c.due_at, s.endpoint, s.p256dh, s.auth_secret
  FROM claimed c JOIN public.whiteboard_push_devices s ON s.id = c.device_id;
$$;

REVOKE ALL ON FUNCTION public.claim_whiteboard_reminders() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_whiteboard_reminders() TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
