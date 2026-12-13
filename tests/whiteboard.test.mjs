
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

test('boards, notes and attachments are owner-scoped and only the reminder worker can claim due deliveries', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); GRANT USAGE ON SCHEMA auth TO authenticated; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.owner', true), '')::uuid $$");
  for (const file of ['20261214120000_whiteboard.sql', '20261214121000_whiteboard_reminders.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8'));
  }

  const owner = randomUUID(), other = randomUUID();
  await db.query('INSERT INTO auth.users VALUES ($1), ($2)', [owner, other]);
  const login = async (user) => {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('test.owner', $1, false)", [user]);
    await db.exec('SET ROLE authenticated');
  };
  await login(owner);
  const { rows: [board] } = await db.query("INSERT INTO public.whiteboards(name,style) VALUES('Planning','softboard') RETURNING id");
  const { rows: [note] } = await db.query("INSERT INTO public.whiteboard_notes(board_id,title) VALUES($1,'Private text') RETURNING id", [board.id]);
  const { rows: [file] } = await db.query("INSERT INTO public.whiteboard_files(note_id,name,mime,content_base64) VALUES($1,'private.pdf','application/pdf','dGVzdA==') RETURNING id", [note.id]);
  await db.query("INSERT INTO public.whiteboard_push_devices(endpoint,p256dh,auth_secret) VALUES('https://fcm.googleapis.com/fcm/send/test',repeat('A',87),repeat('B',22))");
  await assert.rejects(db.query("INSERT INTO public.whiteboard_push_devices(endpoint,p256dh,auth_secret) VALUES('https://localhost/reminder',repeat('A',87),repeat('B',22))"), /check constraint/);
  await assert.rejects(db.query('SELECT public.claim_whiteboard_reminders()'), /permission denied/);
  await db.query('UPDATE public.whiteboard_notes SET trashed_at = now() WHERE id = $1', [note.id]);
  await db.query('UPDATE public.whiteboard_notes SET trashed_at = NULL WHERE id = $1', [note.id]);

  await login(other);
  assert.deepEqual((await db.query('SELECT id FROM public.whiteboards')).rows, []);
  assert.deepEqual((await db.query('SELECT * FROM public.whiteboard_notes')).rows, []);
  assert.deepEqual((await db.query('SELECT * FROM public.whiteboard_files')).rows, []);
  assert.deepEqual((await db.query("UPDATE public.whiteboard_notes SET title='Different' WHERE id=$1 RETURNING id", [note.id])).rows, []);
  await assert.rejects(db.query('INSERT INTO public.whiteboard_notes(board_id) VALUES($1)', [board.id]), /foreign key/);
  await assert.rejects(db.query("INSERT INTO public.whiteboard_files(note_id,name,mime,content_base64) VALUES($1,'wrong.pdf','application/pdf','dGVzdA==')", [note.id]), /foreign key/);
  await db.exec('RESET ROLE; SET ROLE anon;');
  await assert.rejects(db.query('SELECT * FROM public.whiteboards'), /permission denied/);
  await login(owner);
  assert.equal((await db.query('SELECT title FROM public.whiteboard_notes WHERE id=$1', [note.id])).rows[0].title, 'Private text');
  assert.equal((await db.query('SELECT content_base64 FROM public.whiteboard_files WHERE id=$1', [file.id])).rows[0].content_base64, 'dGVzdA==');
  await db.exec('RESET ROLE');
  await db.query("UPDATE public.whiteboard_push_devices SET created_at=now()-interval '1 hour'");
  await db.query("UPDATE public.whiteboard_notes SET reminder_at=now()-interval '1 minute' WHERE id=$1", [note.id]);
  await db.exec('SET ROLE service_role');
  const claims = (await db.query('SELECT * FROM public.claim_whiteboard_reminders()')).rows;
  assert.equal(claims.length, 1);
  assert.equal(claims[0].note_id, note.id);
  assert.equal(Object.hasOwn(claims[0], 'title'), false);
  assert.equal((await db.query('SELECT * FROM public.claim_whiteboard_reminders()')).rows.length, 0);
  await db.query('UPDATE public.whiteboard_push_delivery SET finished=true WHERE note_id=$1 AND device_id=$2 AND due_at=$3',
    [claims[0].note_id, claims[0].device_id, claims[0].due_at]);
  await login(owner);
  const removeBoard = () => db.query('DELETE FROM public.whiteboards WHERE id = $1 RETURNING id', [board.id]);
  await assert.rejects(removeBoard(), { code: '42501', message: /permission denied for table whiteboards/ });
  await db.exec('RESET ROLE');
  await db.exec(await readFile(new URL('../supabase/migrations/20261214122000_delete_trashed_whiteboards.sql', import.meta.url), 'utf8'));
  await login(owner);
  assert.equal((await removeBoard()).rows.length, 0, 'live boards cannot be deleted');
  await db.query('UPDATE public.whiteboards SET trashed_at = now() WHERE id = $1', [board.id]);
  await login(other);
  assert.equal((await removeBoard()).rows.length, 0, 'only the owner can delete the trashed board');
  await login(owner);
  assert.deepEqual((await removeBoard()).rows, [{ id: board.id }]);
  assert.equal((await removeBoard()).rows.length, 0, 'a second delete affects no rows');
  assert.deepEqual((await db.query('SELECT id FROM public.whiteboard_notes WHERE id = $1', [note.id])).rows, []);
  assert.deepEqual((await db.query('SELECT id FROM public.whiteboard_files WHERE id = $1', [file.id])).rows, []);
  await db.exec('RESET ROLE; SET ROLE service_role');
  assert.deepEqual((await db.query('SELECT note_id FROM public.whiteboard_push_delivery WHERE note_id = $1', [note.id])).rows, []);
  await db.query('DELETE FROM public.whiteboard_push_devices WHERE id = $1', [claims[0].device_id]);
});
