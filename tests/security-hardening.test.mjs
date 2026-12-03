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
      email_confirmed_at timestamptz DEFAULT now(), last_sign_in_at timestamptz DEFAULT now(),
      raw_user_meta_data jsonb DEFAULT '{}'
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
  const useSession = async ({ userId, sessionId }) => {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: userId, session_id: sessionId })]);
    await db.exec('SET ROLE authenticated');
  };
  const signIn = async (session) => {
    await useSession(session);
    await db.exec('SELECT public.activate_current_single_device_session()');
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

  await t.test('website and phone sessions work independently without codes', async () => {
    await db.exec('RESET ROLE');
    const browser = await addUser('multi-device-owner@example.test');
    const addSession = async (age = '0 days', notAfter = null) => {
      await db.exec('RESET ROLE');
      const sessionId = randomUUID();
      await db.query('INSERT INTO auth.sessions (id, user_id, created_at, not_after) VALUES ($1, $2, now() - $3::interval, $4)',
        [sessionId, browser.userId, age, notAfter]);
      return { ...browser, sessionId };
    };
    const phone = await addSession('60 days');
    const otherBrowser = await addSession();
    const expired = await addSession('1 day', '2020-01-01');
    const isActive = () => scalar('SELECT public.validate_current_single_device_session()');

    await useSession(browser);
    assert.equal(await isActive(), true);
    await useSession(phone);
    assert.equal(await isActive(), true);
    assert.equal(await scalar("SELECT public.activate_finance_phone('legacy device key')"), true);
    assert.equal((await scalar("SELECT public.get_finance_scope('forms')")).version, 1);
    await assert.rejects(db.query("SELECT public.create_finance_access_code('phone')"), { code: '42501' });
    await assert.rejects(db.query("SELECT public.pair_finance_phone('example', 'example')"), { code: '42501' });
    await assert.rejects(db.query("SELECT public.approve_finance_browser('example', false)"), { code: '42501' });
    await assert.rejects(db.query('SELECT * FROM app_security.finance_revoked_sessions'), { code: '42501' });
    const remembered = [randomUUID()];
    const legacy = await scalar("SELECT public.finance_phone_balance_preferences('cards', $1)", [remembered]);
    assert.deepEqual(legacy, { layout: 'cards', accounts: remembered, selected_accounts: remembered, filter_enabled: true });
    const saved = await scalar("SELECT public.finance_phone_balance_preferences('cards', $1, false)", [remembered]);
    assert.deepEqual(saved, { layout: 'cards', accounts: null, selected_accounts: remembered, filter_enabled: false });
    await useSession(otherBrowser);
    assert.equal(await isActive(), true);
    assert.deepEqual(await scalar('SELECT public.finance_phone_balance_preferences()'), saved);
    assert.deepEqual(await scalar("SELECT public.finance_phone_balance_preferences('cards', $1, true)", [remembered]), legacy);
    await db.query("SELECT public.record_auth_activity('signed_in')");
    await assert.rejects(db.query('SELECT public.admin_terminate_user_session($1)', [owner.userId]), { code: '42501' });
    await useSession({ ...owner, sessionId: browser.sessionId });
    assert.equal(await isActive(), false);
    await useSession(expired);
    assert.equal(await isActive(), false);

    await useSession(browser);
    assert.equal(await isActive(), true);
    await db.query('SELECT public.end_current_single_device_session()');
    assert.equal(await isActive(), false);
    await assert.rejects(db.query("SELECT public.get_finance_scope('forms')"), { code: '28000' });
    await useSession(phone);
    assert.equal(await isActive(), true);
    await useSession(otherBrowser);
    assert.equal(await isActive(), true);

    await db.exec('RESET ROLE');
    await db.query(`INSERT INTO public.platform_administrators (user_id, approved_at) VALUES ($1, now())
      ON CONFLICT (user_id) DO UPDATE SET approved_at = excluded.approved_at`, [replacement.userId]);
    await useSession(replacement);
    assert.ok(await scalar('SELECT last_login_at FROM public.list_platform_user_counts() WHERE user_id = $1', [browser.userId]));
    await db.exec('RESET ROLE');
    await db.query('SELECT public.admin_terminate_user_session($1)', [browser.userId]);
    await useSession(phone);
    assert.equal(await isActive(), false);
    await useSession(otherBrowser);
    assert.equal(await isActive(), false);
  });

  await t.test('finance reports keep 100,000 transactions on the database and protect each workspace', async (reportTest) => {
    await useSession(owner);
    await db.exec('SELECT public.open_finance_workspace()');
    const account = await scalar(`INSERT INTO public.accounts (user_id, name, opening_balance, opening_balance_date)
      VALUES (auth.uid(), 'Test bank', 100, '2026-01-01') RETURNING id`);
    await db.exec('RESET ROLE');
    await db.exec('BEGIN; SET LOCAL session_replication_role = replica');
    await db.query(`INSERT INTO public.transactions (user_id, name, transaction_type_id, transaction_kind,
      transaction_type_name, account_id, account_name, amount, transaction_date, transaction_time)
      SELECT $1, CASE WHEN n = 1 THEN 'Unique receipt 10%' ELSE 'Entry ' || n END,
        CASE WHEN n % 2 = 0 THEN income.id ELSE expense.id END,
        CASE WHEN n % 2 = 0 THEN 'income' ELSE 'expense' END,
        CASE WHEN n % 2 = 0 THEN 'Income' ELSE 'Expense' END,
        $2, 'Test bank', CASE WHEN n % 2 = 0 THEN 2 ELSE 1 END,
        DATE '2026-01-01' + (n % 365), TIME '12:00' + n * INTERVAL '1 second'
      FROM generate_series(1, 100000) n
      CROSS JOIN public.transaction_types income
      CROSS JOIN public.transaction_types expense
      WHERE income.user_id = $1 AND income.is_standard AND income.kind = 'income'
        AND expense.user_id = $1 AND expense.is_standard AND expense.kind = 'expense'`, [owner.userId, account]);
    await db.exec('COMMIT; ANALYZE');
    await signIn(owner);

    const measure = async (name, sql, params) => {
      const start = performance.now();
      const result = await scalar(sql, params);
      reportTest.diagnostic(`${name} took ${Math.round(performance.now() - start)} ms locally`);
      return result;
    };
    const dashboard = await measure('Dashboard summary', "SELECT public.get_finance_scope('dashboard', DATE '2026-11-01')");
    assert.equal(dashboard.dashboard.income, 100000);
    assert.equal(dashboard.dashboard.expense, 50000);
    assert.equal(dashboard.dashboard.recent.length, 4);
    assert.deepEqual(dashboard.accounts[account], { balance: 50100, usage: 100000 });

    const history = await measure('First page', 'SELECT public.get_finance_rows()');
    assert.equal(history.total, 100000);
    assert.equal(history.rows.length, 25);
    const last = await scalar("SELECT public.get_finance_rows(p_offset => 99975, p_totals => false)");
    assert.equal(last.rows.length, 25);
    assert.ok(last.rows[0].date < history.rows.at(-1).date);
    assert.ok((await scalar("SELECT public.get_finance_rows(p_offset => 100000)")).rows.length === 0);
    const match = await measure('Search across all transactions', 'SELECT public.get_finance_rows($1)', [
      { search: '10%', from: '', to: '', minAmount: '', maxAmount: '' },
    ]);
    assert.equal(match.total, 1);
    assert.equal(match.rows[0].name, 'Unique receipt 10%');
    const facets = await measure('Analysis filters', 'SELECT public.get_finance_facets()');
    assert.equal(facets.facets.length, 2);
    assert.equal(facets.from, '2026-01-01');
    assert.equal(facets.to, '2026-12-31');
    const analysis = await measure('All-time analysis', "SELECT public.get_finance_analysis('{}', NULL, 'month')");
    assert.equal(analysis.total, history.total);
    assert.equal(analysis.income, dashboard.dashboard.income);
    assert.equal(analysis.expense, dashboard.dashboard.expense);
    assert.equal(analysis.rows.length, 25);
    assert.equal(analysis.trend.length, 24);
    assert.equal(analysis.balances[account], 50100);

    const savings = await scalar(`INSERT INTO public.savings_entries (name, amount, saved_on, storage_type)
      VALUES ('Emergency fund', 50, '2026-01-01', 'cash') RETURNING id`);
    await db.query("SELECT public.record_savings_movement($1, $2, 'deposit', 25, '', $3)", [savings, randomUUID(), account]);
    const savingsReport = await scalar("SELECT public.get_finance_analysis($1, NULL, 'month')", [{ source: 'savings' }]);
    assert.equal(savingsReport.total, 2);
    assert.equal(savingsReport.savingsDeposits, 25);
    assert.equal(savingsReport.balances[account], 50075);
    assert.equal(savingsReport.groups.find(({ bucket }) => bucket === 'savings').total, 75);
    const filteredRows = await scalar("SELECT public.get_finance_rows($1, true)", [
      { account, source: 'savings', minAmount: '20', maxAmount: '30' },
    ]);
    assert.equal(filteredRows.total, 1);
    assert.equal(filteredRows.rows[0].to_account_id, account);

    await signIn(replacement);
    assert.deepEqual((await scalar('SELECT public.get_finance_rows()')).rows, []);
    assert.deepEqual((await scalar("SELECT public.get_finance_scope('ledger')")).accounts, {});
    await assert.rejects(db.query('SELECT * FROM app_security.finance_ledger LIMIT 1'), { code: '42501' });
    await db.exec('RESET ROLE; SET ROLE anon');
    await assert.rejects(db.query('SELECT public.get_finance_rows()'), { code: '42501' });
    await db.exec('RESET ROLE');
    await db.query("UPDATE auth.sessions SET not_after = now() - interval '1 day' WHERE id = $1", [replacement.sessionId]);
    await db.exec('SET ROLE authenticated');
    await assert.rejects(db.query("SELECT public.get_finance_analysis('{}', NULL, 'day')"), { code: '28000' });
  });
});
