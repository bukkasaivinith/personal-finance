BEGIN;

-- Only the removed lookup dialog used the PAN reveal API.
DROP FUNCTION IF EXISTS public.reveal_ipo_demat_pan(uuid);

NOTIFY pgrst, 'reload schema';
COMMIT;
