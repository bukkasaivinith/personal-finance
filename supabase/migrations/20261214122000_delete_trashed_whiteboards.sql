BEGIN;

-- The existing owner policy still applies. This restriction also protects live boards.
CREATE POLICY whiteboards_delete_only_from_trash ON public.whiteboards
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (trashed_at IS NOT NULL);

GRANT DELETE ON public.whiteboards TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
