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
      raw_user_meta_data jsonb DEFAULT '{}', raw_app_meta_data jsonb DEFAULT '{}', encrypted_password text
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

  await t.test('temporary passwords revoke old sessions and lock private data until replacement', async () => {
    await db.exec('RESET ROLE');
    const account = await addUser('manual-reset@example.test');
    const newSession = async () => {
      await db.exec('RESET ROLE');
      const sessionId = randomUUID();
      await db.query('INSERT INTO auth.sessions (id, user_id, created_at) VALUES ($1, $2, clock_timestamp())',
        [sessionId, account.userId]);
      return { userId: account.userId, sessionId };
    };
    const request = async () => {
      await db.exec('RESET ROLE');
      await db.exec('SET ROLE anon');
      await db.exec("SELECT public.request_finance_password_reset('MANUAL-RESET@example.test')");
      await db.exec("SELECT public.request_finance_password_reset('manual-reset@example.test')");
      await db.exec("SELECT public.request_finance_password_reset('unknown@example.test')");
      await assert.rejects(db.query('SELECT * FROM public.list_finance_password_reset_requests()'), { code: '42501' });
      await useSession(replacement);
      const { rows } = await db.query('SELECT * FROM public.list_finance_password_reset_requests()');
      assert.equal(rows.length, 1);
      assert.equal(rows[0].user_id, account.userId);
      return rows[0].id;
    };
    // The Auth admin API saves the password followed by application metadata in one transaction.
    const authWrite = async (action, requestId, hash) => {
      await db.exec('RESET ROLE');
      await db.transaction(async (tx) => {
        await tx.query('UPDATE auth.users SET encrypted_password = $2 WHERE id = $1', [account.userId, hash]);
        await tx.query('UPDATE auth.users SET raw_app_meta_data = $2 WHERE id = $1', [account.userId, {
          finance_password_reset_command: { action, request_id: requestId },
        }]);
      });
    };

    await useSession(account);
    await db.exec("INSERT INTO public.accounts (user_id, name, opening_balance_date) VALUES (auth.uid(), 'Private reset account', CURRENT_DATE)");
    await assert.rejects(db.query('SELECT * FROM public.list_finance_password_reset_requests()'), { code: '42501' });
    const first = await request();
    await authWrite('issue', first, 'fixture-temporary-hash');
    assert.deepEqual(await scalar('SELECT raw_app_meta_data FROM auth.users WHERE id = $1', [account.userId]), {});
    await assert.rejects(authWrite('issue', first, 'duplicate-hash'), /reset request unavailable/i);
    assert.equal(await scalar('SELECT encrypted_password FROM auth.users WHERE id = $1', [account.userId]), 'fixture-temporary-hash');

    await useSession(account);
    assert.equal(await scalar('SELECT public.can_open_finance_workspace()'), false);
    assert.deepEqual((await db.query('SELECT * FROM public.get_finance_temporary_password()')).rows, []);
    const temporary = await newSession();
    await useSession(temporary);
    assert.deepEqual((await db.query('SELECT * FROM public.get_finance_temporary_password()')).rows, [{ request_id: first, expired: false }]);
    assert.equal(Number(await scalar("SELECT count(*) FROM public.accounts WHERE name = 'Private reset account'")), 0);
    await assert.rejects(db.query('SELECT public.athlete_get_dashboard()'), { code: '28000' });
    await assert.rejects(db.query("SELECT public.get_finance_scope('forms')"), { code: '28000' });

    await db.exec('RESET ROLE');
    await db.query("UPDATE app_security.temporary_passwords SET expires_at = now() - interval '1 second' WHERE user_id = $1", [account.userId]);
    await useSession(temporary);
    assert.equal(await scalar('SELECT expired FROM public.get_finance_temporary_password()'), true);
    await assert.rejects(authWrite('complete', first, 'expired-hash'), /temporary password reset unavailable/i);
    const second = await request();
    await authWrite('issue', second, 'second-temporary-hash');
    await assert.rejects(authWrite('complete', first, 'stale-hash'), /temporary password reset unavailable/i);
    const current = await newSession();
    await useSession(current);
    assert.equal(await scalar('SELECT public.validate_current_single_device_session()'), false);
    await authWrite('complete', second, 'fixture-permanent-hash');
    await useSession(current);
    assert.equal(await scalar('SELECT public.can_open_finance_workspace()'), false);
    await useSession(await newSession());
    assert.equal(await scalar('SELECT public.can_open_finance_workspace()'), true);
    assert.equal(Number(await scalar("SELECT count(*) FROM public.accounts WHERE name = 'Private reset account'")), 1);
  });

  await t.test('available account balances track savings, posted expenses and IPO commitments', async () => {
    await db.exec('RESET ROLE');
    const investor = await addUser('ipo-balance@example.test');
    await signIn(investor);
    await db.exec('SELECT public.open_finance_workspace()');
    const addAccount = (name, openingBalance) => scalar(`INSERT INTO public.accounts (user_id, name, opening_balance, opening_balance_date)
      VALUES (auth.uid(), $1, $2, CURRENT_DATE) RETURNING id`, [name, openingBalance]);
    const bank = await addAccount('IPO funding bank', 1000);
    const otherBank = await addAccount('Other bank', 150);
    const accounts = async (scope = 'ledger') =>
      (await scalar("SELECT public.get_finance_scope($1, date_trunc('month', CURRENT_DATE)::date)", [scope])).accounts;
    const savings = await scalar(`INSERT INTO public.savings_entries (name, amount, saved_on, storage_type)
      VALUES ('Investment savings', 650, CURRENT_DATE, 'other') RETURNING id`);
    await scalar("SELECT public.record_savings_movement($1, $2, 'withdrawal', 500, '', $3)", [savings, randomUUID(), bank]);
    assert.deepEqual((await accounts())[bank], { balance: 1500, usage: 0 });

    const expense = await scalar("SELECT id FROM public.transaction_types WHERE kind = 'expense' AND is_standard");
    const category = await scalar("SELECT public.create_finance_category('Groceries', NULL, NULL, ARRAY[$1::uuid])", [expense]);
    await db.query(`INSERT INTO public.transactions (user_id, name, transaction_type_id, category_id, amount, transaction_date, account_id)
      VALUES (auth.uid(), 'Groceries', $1, $2, 20, CURRENT_DATE, $3)`, [expense, category, bank]);
    await db.query(`INSERT INTO public.recurring_entries (user_id, name, transaction_type_id, category_id, amount, account_id, frequency, next_date, end_date)
      VALUES (auth.uid(), 'Weekly groceries', $1, $2, 30, $3, 'weekly', CURRENT_DATE, CURRENT_DATE)`, [expense, category, bank]);
    await db.exec('SELECT public.process_due_recurring_entries(); SELECT public.process_due_recurring_entries()');
    const investmentType = await scalar("SELECT public.create_investment_type('Fund')");
    await scalar("SELECT public.record_investment('Index fund', $1, '', $2, 50, CURRENT_DATE)", [investmentType, bank]);
    assert.deepEqual((await accounts())[bank], { balance: 1400, usage: 3 });

    const demat = await scalar("SELECT public.save_ipo_demat_account('Investor', 'Personal', 'self', 'Broker')");
    const allotment = await scalar('SELECT ($1::date + 1)::text', [day]);
    const draft = { company_name: 'Sample IPO', classification: 'Mainboard', application_date: day,
      allotment_date: allotment, issue_price: '100', lot_size: '2', account_id: bank };
    const request = randomUUID();
    const save = (details = draft, key = request) => scalar('SELECT public.save_ipo_portfolio_applications($1, $2, $3, 1)',
      [key, details, JSON.stringify([{ demat_id: demat, lots: 1 }])]);
    const [ipo] = await save();
    assert.deepEqual(await save(), [ipo]);
    assert.deepEqual((await accounts())[bank], { balance: 1400, usage: 3, ipo_committed: 200 });
    assert.deepEqual(await accounts('dashboard'), await accounts());
    assert.deepEqual((await accounts())[otherBank], { balance: 150, usage: 0 });

    await scalar('SELECT public.update_ipo_portfolio_application($1, $2, $3)',
      [ipo, randomUUID(), { ...draft, demat_id: demat, lots: 2, account_id: otherBank }]);
    assert.deepEqual((await accounts())[bank], { balance: 1400, usage: 3 });
    assert.deepEqual((await accounts())[otherBank], { balance: 150, usage: 0, ipo_committed: 400 });
    await scalar('SELECT public.save_ipo_portfolio_result($1, NULL, NULL, true)', [ipo]);
    // A not-allotted personal application remains blocked until the user
    // confirms that the bank mandate has actually been released.
    assert.deepEqual((await accounts())[otherBank], { balance: 150, usage: 0, ipo_committed: 400 });
    await scalar('SELECT public.confirm_self_ipo_unblock($1)', [ipo]);
    assert.deepEqual((await accounts())[otherBank], { balance: 150, usage: 0 });
    await scalar('SELECT public.save_ipo_portfolio_result($1, NULL, NULL, false)', [ipo]);
    assert.deepEqual((await accounts())[otherBank], { balance: 150, usage: 0, ipo_committed: 400 });

    await signIn(replacement);
    assert.deepEqual(await accounts(), {});
    await assert.rejects(db.query('SELECT * FROM app_security.finance_ipo_commitments'), { code: '42501' });
    await signIn(investor);
    await scalar('SELECT public.archive_ipo_portfolio_application($1)', [ipo]);
    assert.deepEqual((await accounts())[otherBank], { balance: 150, usage: 0 });

    const [booked] = await save({ ...draft, company_name: 'Booked IPO' }, randomUUID());
    assert.deepEqual((await accounts())[bank], { balance: 1400, usage: 3, ipo_committed: 200 });
    // The retired accounting flow can post an allotment, so its ledger entry
    // must replace the application's commitment when present.
    await db.exec('RESET ROLE');
    await scalar("SELECT public.ipo_command($1, 'allot', $2)",
      [randomUUID(), { application_id: booked, date: day, shares: 1, purchase_charges: 0, result: 'partial' }]);
    await signIn(investor);
    assert.deepEqual((await accounts())[bank], { balance: 1300, usage: 4 });
  });

  await t.test('another application joins the selected IPO only before its allotment date', async () => {
    await db.exec('RESET ROLE');
    const investor = await addUser('ipo-deadline@example.test');
    const outsider = await addUser('ipo-deadline-outsider@example.test');
    const setUp = async (user) => {
      await signIn(user);
      await db.exec('SELECT public.open_finance_workspace()');
      return {
        bank: await scalar(`INSERT INTO public.accounts (user_id, name, opening_balance, opening_balance_date)
          VALUES (auth.uid(), 'Bank', 1000, $1::date - 1) RETURNING id`, [day]),
        demat: await scalar("SELECT public.save_ipo_demat_account('Investor', 'Personal', 'self', 'Broker')"),
      };
    };
    const { bank, demat } = await setUp(investor);
    const yesterday = await scalar('SELECT ($1::date - 1)::text', [day]);
    const tomorrow = await scalar('SELECT ($1::date + 1)::text', [day]);
    const draft = { company_name: 'Deadline IPO', classification: 'Mainboard', application_date: yesterday,
      allotment_date: tomorrow, issue_price: '100', lot_size: '2', account_id: bank };
    const save = (details, key = randomUUID(), holder = demat) => scalar('SELECT public.save_ipo_portfolio_applications($1, $2, $3, 1)',
      [key, details, JSON.stringify([{ demat_id: holder, lots: 1 }])]);
    const read = () => scalar('SELECT public.get_ipo_portfolio()');
    await assert.rejects(save({ ...draft, allotment_date: '' }), /Choose an allotment date/);
    await assert.rejects(save({ ...draft, allotment_date: yesterday }), /IPO is closed/);
    const [first] = await save(draft);
    const { company_id: company, company_issue_price: issuePrice, company_lot_size: lotSize } = (await read()).applications[0];
    assert.deepEqual([issuePrice, lotSize], [100, 2]);
    assert.equal((await read()).add_application_supported, true);
    const holder = await scalar("SELECT public.save_ipo_demat_account('Second investor', 'Personal', 'self', 'Broker')");
    const extra = { ...draft, company_id: company };
    const key = randomUUID();
    const [second] = await save(extra, key, holder);
    assert.deepEqual((await read()).applications.map(({ company_id: id }) => id), [company, company]);
    const summary = await scalar("SELECT public.get_finance_scope('ledger')");
    assert.equal(summary.accounts[bank].ipo_committed, 400);

    const other = await setUp(outsider);
    await assert.rejects(save({ ...extra, account_id: other.bank }, randomUUID(), other.demat), /IPO is unavailable/);
    assert.deepEqual((await read()).applications, []);
    await signIn(investor);
    const editAllotment = (date) => scalar('SELECT public.update_ipo_portfolio_application($1, $2, $3)',
      [first, randomUUID(), { ...draft, allotment_date: date, demat_id: demat, lots: 1 }]);
    await editAllotment(day);
    await assert.rejects(save({ ...extra, application_date: yesterday, allotment_date: day }, randomUUID(), holder), /IPO is closed/);
    await assert.rejects(save({ ...draft, allotment_date: '' }), /IPO is closed/);
    assert.deepEqual(await save(extra, key, holder), [second]);
    await editAllotment('');
    await assert.rejects(save(extra, randomUUID(), holder), /Set this IPO's allotment date/);
    assert.equal((await read()).applications.length, 2);
  });

  await t.test('friend repayments credit the chosen account once after the result', async () => {
    await db.exec('RESET ROLE');
    const investor = await addUser('repayment-investor@example.test');
    const outsider = await addUser('repayment-outsider@example.test');
    const addAccount = (name, balance) => scalar(`INSERT INTO public.accounts (user_id, name, opening_balance, opening_balance_date)
      VALUES (auth.uid(), $1, $2, $3) RETURNING id`, [name, balance, day]);
    await signIn(outsider);
    await db.exec('SELECT public.open_finance_workspace()');
    const foreignBank = await addAccount('Foreign bank', 20);
    await signIn(investor);
    await db.exec('SELECT public.open_finance_workspace()');
    const funding = await addAccount('Funding bank', 1000);
    const receiving = await addAccount('Receiving bank', 100);
    const friend = await scalar("SELECT public.save_ipo_demat_account('Friend', 'Broker', 'friend', '')");
    const self = await scalar("SELECT public.save_ipo_demat_account('Investor', 'Broker', 'self', '')");
    const tomorrow = await scalar('SELECT ($1::date + 1)::text', [day]);
    const save = async (company, demat) => (await scalar('SELECT public.save_ipo_portfolio_applications($1, $2, $3, 1)', [
      randomUUID(), { company_name: company, classification: 'Mainboard', application_date: day, allotment_date: tomorrow,
        issue_price: '200', lot_size: '1', account_id: funding },
      JSON.stringify([{ demat_id: demat, lots: 1 }]),
    ]))[0];
    const ipo = await save('Friend refund IPO', friend);
    const personal = await save('Personal refund IPO', self);
    const receive = (id, account, amount) => scalar('SELECT public.record_ipo_friend_repayment($1, $2, $3)', [id, account, amount]);
    const read = async (id) => (await scalar('SELECT public.get_ipo_portfolio()')).applications.find((row) => row.id === id);
    const balances = async () => (await scalar("SELECT public.get_finance_scope('ledger')")).accounts;
    const allot = (id, allotted, value) => scalar('SELECT public.save_ipo_allotment_result($1, $2, $3)', [id, allotted, value]);
    const pending = async () => (await db.query(
      'SELECT application_id, holder, company, amount_due::float8, result_recorded_on::text, days_waiting FROM public.get_pending_ipo_repayments()',
    )).rows;
    const totalsByFriend = async () => (await db.query(`
      SELECT holder, awaiting_result::float8, awaiting_repayment::float8, total_outstanding::float8
      FROM public.get_ipo_friend_balances()
    `)).rows;
    const friendTotal = { holder: 'Friend', awaiting_result: 200, awaiting_repayment: 0, total_outstanding: 200 };

    assert.equal((await read(ipo)).friend_repayment, null);
    assert.deepEqual(await pending(), []);
    assert.deepEqual(await totalsByFriend(), [friendTotal]);
    assert.equal((await read(ipo)).friend_funds_outstanding, 200);
    assert.equal((await read(personal)).friend_funds_outstanding, null);
    await assert.rejects(receive(ipo, receiving, 200), /Record the result/);
    await assert.rejects(allot(personal, null, null), /Choose an IPO result/);
    await assert.rejects(allot(personal, true, null), /Enter the present total value/);
    await assert.rejects(allot(personal, true, -1), /Enter a present total value/);
    await assert.rejects(allot(personal, false, 200), /cannot have a profit, loss or present value/);
    assert.equal((await allot(personal, true, 0)).present_total_value, 0);
    await allot(personal, false, null);
    await assert.rejects(receive(personal, receiving, 200), /Record the result/);
    await allot(ipo, false, null);
    assert.deepEqual((await read(ipo)).friend_repayment, { expected_amount: 200, received_amount: null, received_on: null, account_name: null });
    const refundDue = { application_id: ipo, holder: 'Friend', company: 'Friend refund IPO', amount_due: 200, result_recorded_on: day, days_waiting: 0 };
    assert.deepEqual(await pending(), [refundDue]);
    assert.deepEqual(await totalsByFriend(), [{ ...friendTotal, awaiting_result: 0, awaiting_repayment: 200 }]);
    await db.exec('RESET ROLE');
    const eventsTable = await scalar("SELECT CASE WHEN to_regclass('investment.ipo_events') IS NULL THEN 'public.ipo_events' ELSE 'investment.ipo_events' END");
    const earlier = await scalar('SELECT ($1::date - 3)::text', [day]);
    await db.query(`UPDATE ${eventsTable} SET event_date = $1 WHERE application_id = $2 AND command = 'record_result'`, [earlier, ipo]);
    await signIn(investor);
    assert.deepEqual(await pending(), [{ ...refundDue, result_recorded_on: earlier, days_waiting: 3 }]);
    await allot(ipo, true, 200);
    assert.deepEqual(await pending(), [refundDue]);
    assert.deepEqual((await balances())[funding], { balance: 1000, usage: 0, ipo_committed: 400 });
    await assert.rejects(receive(ipo, foreignBank, 200), /your own active bank/);
    await assert.rejects(receive(ipo, receiving, 200.012), /repayment amount/);

    const receipt = await receive(ipo, receiving, 200);
    assert.deepEqual(receipt, { expected_amount: 200, received_amount: 200, received_on: day, account_name: 'Receiving bank' });
    assert.deepEqual(await receive(ipo, receiving, 200), receipt);
    assert.deepEqual((await read(ipo)).friend_repayment, receipt);
    assert.deepEqual(await pending(), []);
    assert.deepEqual(await totalsByFriend(), []);
    assert.equal((await read(ipo)).friend_funds_outstanding, null);
    await assert.rejects(receive(ipo, funding, 200), /already has a recorded repayment/);
    assert.equal((await read(ipo)).can_change, false);
    assert.equal((await read(ipo)).can_manage_application, true);
    assert.deepEqual((await balances())[funding], { balance: 800, usage: 1, ipo_committed: 200 });
    assert.deepEqual((await balances())[receiving], { balance: 300, usage: 1 });
    assert.equal(Number(await scalar("SELECT count(*) FROM public.transactions WHERE transaction_kind <> 'transfer'")), 0);
    const portfolioEntry = await read(ipo);
    const companiesTable = eventsTable.replace(/ipo_events$/, 'ipo_companies');
    await db.exec('RESET ROLE');
    await db.query(`UPDATE ${companiesTable} SET dates = dates || jsonb_build_object('expected_listing', $1::text) WHERE id = $2`,
      [day, portfolioEntry.company_id]);
    await signIn(investor);
    assert.equal((await allot(ipo, true, 250)).present_total_value, 250);
    assert.equal((await read(ipo)).present_total_value, 250);
    assert.deepEqual((await read(ipo)).friend_repayment, { ...receipt, expected_amount: 250 });
    assert.deepEqual((await balances())[funding], { balance: 800, usage: 1, ipo_committed: 200 });
    assert.deepEqual((await balances())[receiving], { balance: 300, usage: 1 });
    assert.deepEqual(await pending(), []);
    await db.exec('RESET ROLE');
    await db.query(`UPDATE ${companiesTable} SET dates = dates || jsonb_build_object('actual_listing', $1::text) WHERE id = $2`,
      [earlier, portfolioEntry.company_id]);
    await signIn(investor);
    await assert.rejects(allot(ipo, false, null), /only be edited through the listing date/);
    assert.equal((await read(ipo)).present_total_value, 250);

    const profitable = await save('Profitable friend IPO', friend);
    assert.deepEqual(await allot(profitable, true, 225.5), {
      invested_amount: null, realized_profit_loss: null, present_total_value: 225.5, not_allotted: false,
    });
    assert.equal((await read(profitable)).friend_repayment.expected_amount, 225.5);
    assert.equal((await pending())[0].amount_due, 225.5);
    assert.deepEqual(await totalsByFriend(), [{ ...friendTotal, awaiting_result: 0, awaiting_repayment: 225.5, total_outstanding: 225.5 }]);
    assert.equal((await balances())[funding].balance, 800);
    await receive(profitable, funding, 225.5);
    assert.deepEqual((await balances())[funding], { balance: 825.5, usage: 3, ipo_committed: 200 });
    assert.equal(Number(await scalar("SELECT sum(amount) FROM public.transactions WHERE transaction_kind = 'income'")), 25.5);

    const loss = await save('Friend IPO loss', friend);
    const lossEntry = await read(loss);
    await db.exec('RESET ROLE');
    await db.query(`UPDATE ${companiesTable} SET dates = dates || jsonb_build_object('expected_listing', $1::text) WHERE id = $2`,
      [earlier, lossEntry.company_id]);
    await signIn(investor);
    await allot(loss, true, 160);
    assert.equal((await read(loss)).friend_repayment.expected_amount, 160);
    await assert.rejects(allot(loss, false, null), /only be edited through the listing date/);
    await receive(loss, receiving, 160);
    assert.deepEqual((await balances())[funding], { balance: 625.5, usage: 4, ipo_committed: 200 });
    assert.deepEqual((await balances())[receiving], { balance: 460, usage: 2 });
    assert.equal(Number(await scalar("SELECT sum(amount) FROM public.transactions WHERE transaction_kind = 'expense'")), 40);
    await assert.rejects(db.query('UPDATE public.transactions SET amount = 1 WHERE to_account_id = $1', [receiving]), /managed by IPO/);
    await assert.rejects(db.query('SELECT * FROM app_security.ipo_friend_repayments'), { code: '42501' });
    const zero = await save('Nothing due IPO', friend);
    await allot(zero, true, 0);
    const unpaid = await save('Unpaid refund IPO', friend);
    await allot(unpaid, false, null);
    assert.deepEqual((await pending()).map(({ application_id }) => application_id), [unpaid]);
    const secondDemat = await scalar("SELECT public.save_ipo_demat_account('Friend', 'Other demat', 'friend', 'Other broker')");
    await save('Waiting for results IPO', secondDemat);
    const anotherFriend = await scalar("SELECT public.save_ipo_demat_account('Another friend', 'Broker', 'friend', '')");
    const anotherApplication = await save('Another friend IPO', anotherFriend);
    await allot(anotherApplication, true, 120.75);
    const archived = await save('Archived IPO', friend);
    await scalar('SELECT public.archive_ipo_portfolio_application($1)', [archived]);
    assert.deepEqual(await totalsByFriend(), [
      { ...friendTotal, awaiting_repayment: 200, total_outstanding: 400 },
      { holder: 'Another friend', awaiting_result: 0, awaiting_repayment: 120.75, total_outstanding: 120.75 },
    ]);

    const editedDraft = {
      company_name: 'Profitable friend IPO', classification: 'Mainboard',
      application_date: day, allotment_date: tomorrow, listing_date: '',
      issue_price: '210', lot_size: '1', account_id: funding, demat_id: friend, lots: 1,
    };
    const updateRepaid = (draft, key = randomUUID()) => scalar(
      'SELECT public.update_ipo_portfolio_application($1, $2, $3)', [profitable, key, draft],
    );
    const repaymentEvent = () => scalar(`SELECT id FROM ${eventsTable}
      WHERE application_id = $1 AND command = 'friend_repayment' AND NOT reversed`, [profitable]);
    const receiptId = await repaymentEvent();
    const beforeEdit = await balances();
    await assert.rejects(updateRepaid({ ...editedDraft, application_date: earlier }), /cannot precede the account opening balance date/);
    await assert.rejects(updateRepaid({ ...editedDraft, demat_id: self }), /Choose a friend's demat account/);
    assert.equal((await read(profitable)).amount, 200);
    assert.deepEqual(await balances(), beforeEdit);

    const requestId = randomUUID();
    await updateRepaid(editedDraft, requestId);
    await updateRepaid(editedDraft, requestId);
    assert.equal((await read(profitable)).amount, 210);
    assert.deepEqual((await read(profitable)).friend_repayment,
      { expected_amount: 225.5, received_amount: 225.5, received_on: day, account_name: 'Funding bank' });
    assert.equal(await repaymentEvent(), receiptId);
    assert.equal((await balances())[funding].balance, 615.5);
    assert.equal((await balances())[receiving].balance, 460);
    assert.equal(Number(await scalar("SELECT sum(amount) FROM public.transactions WHERE transaction_kind = 'income'")), 15.5);
    assert.equal(Number(await scalar('SELECT count(*) FROM public.transactions WHERE ipo_event_id = $1', [receiptId])), 3);

    const archiveApplication = (id) => scalar('SELECT public.archive_ipo_portfolio_application($1)', [id]);
    await archiveApplication(profitable);
    await archiveApplication(profitable);
    assert.equal(await read(profitable), undefined);
    assert.equal((await balances())[funding].balance, 600);
    assert.equal((await balances())[receiving].balance, 460);
    assert.equal(Number(await scalar('SELECT count(*) FROM public.transactions WHERE ipo_event_id = $1', [receiptId])), 0);
    assert.equal(await scalar(`SELECT reversed FROM ${eventsTable} WHERE id = $1`, [receiptId]), true);
    assert.ok(!(await pending()).some(({ application_id }) => application_id === profitable));

    await signIn(outsider);
    assert.deepEqual(await pending(), []);
    assert.deepEqual(await totalsByFriend(), []);
    assert.equal(await read(ipo), undefined);
    await assert.rejects(archiveApplication(ipo), /application unavailable/);
    await assert.rejects(updateRepaid(editedDraft), /application unavailable/);
    await assert.rejects(allot(ipo, true, 250), /unavailable|workspace owner/);
    await assert.rejects(receive(ipo, foreignBank, 200), /Record the result/);
    await db.exec('RESET ROLE; SET ROLE anon');
    await assert.rejects(pending(), { code: '42501' });
    await assert.rejects(totalsByFriend(), { code: '42501' });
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

    const searchAnalysis = (search, filters = {}) => scalar("SELECT public.get_finance_analysis($1, NULL, 'day')", [
      { from: '2026-01-02', to: '2026-01-02', ...filters, search },
    ]);
    const receipt = await searchAnalysis('receipt 10%');
    assert.equal(receipt.total, 1);
    assert.equal(receipt.expense, 1);
    assert.equal(receipt.trend[0].amount, 1);
    assert.equal((await searchAnalysis('receipt 10%', { kind: 'income' })).total, 0);
    assert.equal((await searchAnalysis('Test BANK', { kind: 'expense' })).total, (await searchAnalysis('expense')).total);
    const allOnDay = (await searchAnalysis('')).total;
    assert.equal((await searchAnalysis('02 JAN 2026')).total, allOnDay);
    assert.equal((await searchAnalysis('2026-01-02')).total, allOnDay);
    assert.equal((await searchAnalysis('manual')).total, allOnDay);
    assert.equal((await searchAnalysis('uncategorised')).total, allOnDay);
    assert.equal((await searchAnalysis('₹2.00')).total, (await searchAnalysis('income')).total);
    assert.equal((await searchAnalysis('01 Sept 2026', { from: '2026-09-01', to: '2026-09-01' })).total,
      (await searchAnalysis('2026-09-01', { from: '2026-09-01', to: '2026-09-01' })).total);

    const monthlyDashboard = await measure('Current-month dashboard', "SELECT public.get_finance_dashboard('2026-11-01', '2026-11-15')");
    const monthlyAnalysis = await scalar("SELECT public.get_finance_analysis($1, '2026-11-15', 'day')",
      [{ from: '2026-11-01', to: '2026-11-15' }]);
    const { income, expense, flows, categories } = monthlyDashboard.dashboard;
    assert.ok(income > 0 && income < analysis.income);
    assert.ok(expense > 0 && expense < analysis.expense);
    assert.equal(income, monthlyAnalysis.income);
    assert.equal(expense, monthlyAnalysis.expense);
    assert.deepEqual(flows.at(-1), { month: '2026-11-01', income, expense });
    assert.deepEqual(categories, [{ name: 'Uncategorised', total: expense }]);
    assert.deepEqual(monthlyDashboard.accounts, dashboard.accounts);
    const emptyMonth = await scalar("SELECT public.get_finance_dashboard('2027-01-01', '2027-01-01')");
    assert.equal(emptyMonth.dashboard.income, 0);
    assert.equal(emptyMonth.dashboard.expense, 0);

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
    const searchSavings = await scalar("SELECT public.get_finance_rows($1, true)", [{ source: 'savings', search: 'test bank' }]);
    assert.equal(searchSavings.total, 1);
    assert.equal(searchSavings.rows[0].to_account_id, account);

    await signIn(replacement);
    assert.deepEqual((await scalar('SELECT public.get_finance_rows()')).rows, []);
    assert.equal((await searchAnalysis('Test Bank')).total, 0);
    assert.deepEqual((await scalar("SELECT public.get_finance_scope('ledger')")).accounts, {});
    const foreignDashboard = await scalar("SELECT public.get_finance_dashboard('2026-11-01', '2026-11-15')");
    assert.deepEqual(foreignDashboard.accounts, {});
    assert.equal(foreignDashboard.dashboard.income, 0);
    await assert.rejects(db.query('SELECT * FROM app_security.finance_ledger LIMIT 1'), { code: '42501' });
    await db.exec('RESET ROLE; SET ROLE anon');
    await assert.rejects(db.query('SELECT public.get_finance_rows()'), { code: '42501' });
    await assert.rejects(db.query("SELECT public.get_finance_dashboard('2026-11-01', '2026-11-15')"), { code: '42501' });
    await db.exec('RESET ROLE');
    await db.query("UPDATE auth.sessions SET not_after = now() - interval '1 day' WHERE id = $1", [replacement.sessionId]);
    await db.exec('SET ROLE authenticated');
    await assert.rejects(db.query("SELECT public.get_finance_analysis('{}', NULL, 'day')"), { code: '28000' });
  });
});
