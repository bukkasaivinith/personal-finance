BEGIN;

CREATE TABLE public.whiteboards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  style text NOT NULL CHECK (style IN ('whiteboard', 'softboard')),
  sections text[] NOT NULL DEFAULT ARRAY['Today', 'To do', 'Important', 'Personal notes']
    CHECK (cardinality(sections) <= 40 AND char_length(array_to_string(sections, ',')) <= 1600),
  trashed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, user_id)
);
CREATE INDEX whiteboards_owner ON public.whiteboards (user_id);

CREATE TABLE public.whiteboard_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  board_id uuid NOT NULL,
  title text NOT NULL DEFAULT '' CHECK (char_length(title) <= 150),
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 30000),
  kind text NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'checklist')),
  paper text NOT NULL DEFAULT 'sticky' CHECK (paper IN ('sticky', 'plain')),
  color text NOT NULL DEFAULT 'yellow-1'
    CHECK (color ~ '^(yellow|green|blue|pink|purple|grey)-[123]$'),
  checklist jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(checklist) = 'array' AND octet_length(checklist::text) <= 50000),
  priority smallint NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 3),
  section text NOT NULL DEFAULT '' CHECK (char_length(section) <= 40),
  pinned boolean NOT NULL DEFAULT false,
  due_date date,
  due_time time CHECK (due_time < time '24:00'),
  reminder_at timestamptz,
  x integer NOT NULL DEFAULT 30 CHECK (x BETWEEN 0 AND 1000000),
  y integer NOT NULL DEFAULT 30 CHECK (y BETWEEN 0 AND 1000000),
  width integer NOT NULL DEFAULT 300 CHECK (width BETWEEN 200 AND 1100),
  height integer NOT NULL DEFAULT 230 CHECK (height BETWEEN 150 AND 1600),
  trashed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  UNIQUE (id, user_id),
  FOREIGN KEY (board_id, user_id) REFERENCES public.whiteboards (id, user_id) ON DELETE CASCADE
);
CREATE INDEX whiteboard_notes_board ON public.whiteboard_notes (user_id, board_id, id);
CREATE INDEX whiteboard_due_reminders ON public.whiteboard_notes (reminder_at) WHERE trashed_at IS NULL AND reminder_at IS NOT NULL;

CREATE TABLE public.whiteboard_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  note_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  mime text NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp','image/gif','application/pdf',
    'application/octet-stream','audio/webm','audio/ogg','audio/mp4','audio/mpeg','audio/wav')),
  content_base64 text NOT NULL CHECK (octet_length(content_base64) BETWEEN 4 AND 8000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  trashed_at timestamptz,
  FOREIGN KEY (note_id, user_id) REFERENCES public.whiteboard_notes (id, user_id) ON DELETE CASCADE
);
CREATE INDEX whiteboard_files_note ON public.whiteboard_files (user_id, note_id, id);

ALTER TABLE public.whiteboards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whiteboard_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whiteboard_files ENABLE ROW LEVEL SECURITY;

CREATE POLICY whiteboards_owner ON public.whiteboards FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY whiteboard_notes_owner ON public.whiteboard_notes FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY whiteboard_files_owner ON public.whiteboard_files FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));

REVOKE ALL ON public.whiteboards, public.whiteboard_notes, public.whiteboard_files FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.whiteboards, public.whiteboard_notes, public.whiteboard_files TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
