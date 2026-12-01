import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

test('administrator approval and attachment rate limits are enforced by the database', async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE SCHEMA extensions;
    CREATE TABLE auth.users (
      id uuid PRIMARY KEY, email text, created_at timestamptz DEFAULT now(),
      email_confirmed_at timestamptz DEFAULT now(), raw_user_meta_data jsonb DEFAULT '{}'
    );
    CREATE TABLE auth.sessions (
      id uuid PRIMARY KEY, user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
      created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), refreshed_at timestamptz,
      not_after timestamptz, user_agent text
    );
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
    $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated;
  `);
  await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [randomUUID(), 'bukkasaivinith@gmail.com']);
  const directory = new URL('../supabase/migrations/', import.meta.url);
  for (const migration of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL(migration, directory), 'utf8'));
  }

  const adminEmail = 'bukkasaivinith2@gmail.com';
  const addUser = async (email) => {
    const userId = randomUUID();
    const sessionId = randomUUID();
    await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [userId, email]);
    await db.query('INSERT INTO auth.sessions (id, user_id) VALUES ($1, $2)', [sessionId, userId]);
    return { userId, sessionId };
  };
  const signIn = async ({ userId, sessionId }) => {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: userId, session_id: sessionId })]);
    await db.exec('SET ROLE authenticated; SELECT public.activate_current_single_device_session()');
  };
  const scalar = async (sql, params = []) => Object.values((await db.query(sql, params)).rows[0])[0];
  const designated = await addUser(adminEmail);
  const owner = await addUser('private-owner@example.test');

  await db.query('INSERT INTO public.platform_administrators (user_id) VALUES ($1)', [designated.userId]);
  await signIn(designated);
  assert.equal(await scalar('SELECT is_admin FROM public.get_current_finance_profile()'), false);
  await assert.rejects(db.query('SELECT * FROM public.list_platform_user_counts()'), { code: '42501' });
  await assert.rejects(db.query('UPDATE public.platform_administrators SET approved_at = now()'), { code: '42501' });

  await db.exec('RESET ROLE');
  await db.query('UPDATE public.platform_administrators SET approved_at = now() WHERE user_id = $1', [designated.userId]);
  await signIn(designated);
  assert.equal(await scalar('SELECT is_admin FROM public.get_current_finance_profile()'), true);
  assert.ok((await db.query('SELECT * FROM habit_tracker.platform_habit_counts()')).rows.length > 0);
  await db.exec('RESET ROLE');
  await db.query("UPDATE auth.users SET email = 'former-admin@example.test' WHERE id = $1", [designated.userId]);
  await db.query("UPDATE public.profiles SET email = 'former-admin@example.test' WHERE id = $1", [designated.userId]);
  const replacement = await addUser(adminEmail);
  await signIn(replacement);
  assert.equal(await scalar('SELECT is_admin FROM public.get_current_finance_profile()'), false);
  await assert.rejects(db.query('SELECT * FROM habit_tracker.platform_habit_counts()'), { code: '42501' });

  const habitId = randomUUID();
  const day = await scalar("SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text");
  await signIn(owner);
  await db.query('SELECT habit_tracker.save_habit($1, $2, $3, 0)', [
    habitId,
    { name: 'Reading', emoji: '📚', color: '#244c3b', priority: 'normal', starts_on: day },
    { kind: 'boolean', target: 1, unit: '', frequency: 'daily', scheduleMode: 'flexible',
      days: [1], monthDays: [1], quota: 1, targets: {}, pauses: [], workoutMetric: 'none', workoutKind: 'any' },
  ]);
  await assert.rejects(db.query('SELECT * FROM app_security.attachment_upload_limits'), { code: '42501' });
  await db.exec('RESET ROLE');
  await db.query(`INSERT INTO app_security.attachment_upload_limits VALUES
    ($1, date_trunc('minute', now()) + interval '1 minute', 59)`, [owner.userId]);

  await signIn(owner);
  await db.query("SELECT habit_tracker.save_habit_file($1, $2, $3, 'notes.txt', 'text/plain', 'aGVsbG8=')", [randomUUID(), habitId, day]);
  const batchId = randomUUID();
  const saveWorkout = () => scalar('SELECT public.athlete_save_activity_with_media(NULL, $1, NULL, $2, $3)', [
    { kind: 'run', activity_date: day, duration_seconds: 1200, distance_meters: 3000, source: 'samsung_health' },
    batchId, JSON.stringify([{ name: 'route.png', mime: 'image/png', data: 'iVBORw0KGgo=' }]),
  ]);
  await assert.rejects(saveWorkout(), { code: 'PT429' });
  assert.equal((await scalar('SELECT public.athlete_get_dashboard()')).activities.length, 0);
  assert.equal(Number(await scalar('SELECT count(*) FROM habit_tracker.habit_files')), 1);
  await db.exec('RESET ROLE');
  await db.query("UPDATE app_security.attachment_upload_limits SET minute_start = now() - interval '2 minutes' WHERE user_id = $1", [owner.userId]);
  await signIn(owner);
  const activityId = await saveWorkout();
  assert.equal((await scalar('SELECT public.athlete_get_activity_page($1)', [activityId])).media.length, 1);
});
