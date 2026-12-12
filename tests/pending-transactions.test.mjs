import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

test('pending transactions combine sources and settle atomically with owner isolation', async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE SCHEMA extensions;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, created_at timestamptz DEFAULT now(),
      email_confirmed_at timestamptz DEFAULT now(), last_sign_in_at timestamptz,
      raw_user_meta_data jsonb DEFAULT '{}', raw_app_meta_data jsonb DEFAULT '{}');
    CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
      created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
      refreshed_at timestamptz, not_after timestamptz, user_agent text);
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
    GRANT USAGE ON SCHEMA auth, public TO authenticated, anon;
  `);
  const migrations = (await readdir(new URL('../supabase/migrations/', import.meta.url)))
    .filter((name) => name.endsWith('.sql')
      && (process.env.SPLIT_SCHEMA_TEST === 'separate' || name !== '20261129190000_separate_finance_and_investment_schemas.sql')).sort();
  const owner = randomUUID(), other = randomUUID();
  for (const name of migrations) {
    if (name === '20261123100000_single_owner_workspace.sql') {
      await db.query('INSERT INTO auth.users(id,email) VALUES ($1,$2)', [owner, 'bukkasaivinith@gmail.com']);
      await db.query('INSERT INTO public.profiles(id,email) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING',
        [owner, 'bukkasaivinith@gmail.com']);
    }
    try { await db.exec(await readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8')); }
    catch (error) { throw new Error(`Migration ${name}: ${error.message}`, { cause: error }); }
  }
  const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
  const sessions = new Map([[owner, randomUUID()], [other, randomUUID()]]);
  const login = async (id) => {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: id, session_id: sessions.get(id) })]);
    await db.exec('SET ROLE authenticated');
  };
  await db.query('INSERT INTO auth.users(id,email) VALUES ($1,$2)', [other, 'split-other@example.test']);
  for (const [id, session] of sessions) {
    await db.query('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)', [session, id]);
  }
  await login(owner);
  await db.exec('SELECT public.open_finance_workspace()');
  const expenseType = await scalar("SELECT id FROM public.transaction_types WHERE user_id=auth.uid() AND kind='expense' AND is_standard");
  const category = await scalar("SELECT public.create_finance_category('Dining',null,null,ARRAY[$1]::uuid[])", [expenseType]);
  const bank = await scalar("INSERT INTO public.accounts(user_id,name,opening_balance,opening_balance_date,is_liability) VALUES(auth.uid(),'Bank',2000,'2026-12-01',false) RETURNING id");
  const wallet = await scalar("INSERT INTO public.accounts(user_id,name,opening_balance,opening_balance_date,is_liability) VALUES(auth.uid(),'Wallet',100,'2026-12-01',false) RETURNING id");
  const balance = async (account = bank, date = null) => {
    await db.exec('RESET ROLE');
    try { return Number(await scalar('SELECT balance FROM app_security.finance_balances($1,$2) WHERE account_id=$3',
      [owner, date, account])); }
    finally { await db.exec('SET ROLE authenticated'); }
  };
  const incomeType = await scalar("SELECT id FROM public.transaction_types WHERE user_id=auth.uid() AND kind='income' AND is_standard");
  await db.query('SELECT public.set_finance_standard_category_types($1,$2::uuid[])', [category, [expenseType, incomeType]]);
  const save = (id, direction = 'receive', amount = 500, requestId = null, person = 'Alex') => scalar(
    'SELECT public.save_pending_transaction($1,$2,$3,$4,$5,$6,$7,$8)', [id, direction, person, 'Shared travel', amount, '2026-12-01', '2026-12-20', requestId]);
  const list = (direction = 'all', search = '', offset = 0, settled = false) => scalar(
    'SELECT public.get_pending_transactions($1,$2,$3,$4)', [direction, search, offset, settled]);
  const pendingId = randomUUID();
  assert.equal(await save(null, 'receive', 500, pendingId), pendingId);
  assert.equal(await save(null, 'receive', 500, pendingId), pendingId);
  await assert.rejects(save(null, 'receive', 600, pendingId), /different details/);
  const payable = await save(null, 'pay', 200, null, 'Sam');
  assert.equal(await balance(), 2000, 'tracking a future payment does not change cash');
  const split = randomUUID();
  await db.query('SELECT public.create_split_bill($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)',
    [split, 'Dinner', '2026-12-01', 'me', null, 100, 40, category, bank, JSON.stringify([{ name: 'Jo', share: 60 }])]);
  const friendSplit = randomUUID();
  await db.query('SELECT public.create_split_bill($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)',
    [friendSplit, 'Friend paid dinner', '2026-12-01', 'friend', 'Pat', 100, 40, category, null, JSON.stringify([{ name: 'Pat', share: 60 }])]);
  await db.exec('RESET ROLE');
  // The IPO reader is tested independently; supply its owned result to verify the combined projection.
  await db.exec(`CREATE OR REPLACE FUNCTION public.get_pending_ipo_repayments()
    RETURNS TABLE(application_id uuid,holder text,company text,amount_due numeric,result_recorded_on date,days_waiting integer)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
      SELECT '${randomUUID()}'::uuid,'IPO friend'::text,'Example IPO'::text,300::numeric,'2026-12-01'::date,1
        WHERE auth.uid()='${owner}'::uuid $$`);
  await login(owner);
  let result = await list();
  assert.equal(result.total, 5);
  assert.equal(result.receive, 860);
  assert.equal(result.pay, 240);
  assert.deepEqual(new Set(result.rows.map(row => row.source)), new Set(['manual', 'split', 'ipo']));
  assert.equal((await list('pay')).total, 2);
  assert.equal((await list('all', 'alex')).total, 1);
  const payment = randomUUID();
  await db.query('SELECT public.record_pending_payment($1,$2,$3,$4,$5,$6)', [payment, pendingId, 150, '2026-12-02', bank, category]);
  await db.query('SELECT public.record_pending_payment($1,$2,$3,$4,$5,$6)', [payment, pendingId, 150, '2026-12-02', bank, category]);
  assert.equal(await balance(), 2050, 'income posted once after the full split bill debit');
  result = await list();
  assert.equal(result.receive, 710);
  const manual = result.rows.find(row => row.source_id === pendingId);
  assert.equal(manual.outstanding, 350);
  assert.equal(manual.payments.length, 1);
  await assert.rejects(db.query('UPDATE public.transactions SET amount=1 WHERE id=$1', [manual.payments[0].transaction_id]), /belongs to a pending payment/);
  await assert.rejects(save(pendingId), /Remove recorded payments/);
  await assert.rejects(db.query('SELECT public.delete_pending_transaction($1)', [pendingId]), /Remove recorded payments/);
  await assert.rejects(db.query('SELECT public.record_pending_payment($1,$2,$3,$4,$5,$6)', [randomUUID(), pendingId, 351, '2026-12-02', bank, category]), /within the outstanding/);
  await assert.rejects(db.query('SELECT public.record_pending_payment($1,$2,$3,$4)', [randomUUID(), pendingId, 10, '2026-12-02']), /Choose both/);
  await db.query('SELECT public.record_pending_payment($1,$2,$3,$4,$5,$6)', [randomUUID(), payable, 200, '2026-12-02', bank, category]);
  assert.equal(await balance(), 1850);
  assert.equal((await list()).pay, 40);
  assert.equal((await list('all','',0,true)).rows.find(row => row.source_id === payable).outstanding, 0);
  await login(other);
  assert.equal((await list()).total, 0);
  assert.equal(Number(await scalar('SELECT count(*) FROM public.pending_transactions')), 0);
  await assert.rejects(save(pendingId), /unavailable/);
  await assert.rejects(db.query('SELECT public.undo_pending_payment($1)', [payment]), /unavailable/);
  await assert.rejects(db.query('SELECT public.record_pending_payment($1,$2,$3,$4,$5,$6)', [randomUUID(), pendingId, 1, '2026-12-02', bank, category]), /unavailable/);
  await login(owner);
  await db.query('SELECT public.undo_pending_payment($1)', [payment]);
  assert.equal(await balance(), 1700);
  assert.equal((await list()).receive, 860);
  await save(pendingId, 'receive', 450);
  assert.equal((await list('receive','Alex')).receive, 450);
  await db.query('SELECT public.delete_pending_transaction($1)', [pendingId]);
  assert.equal((await list('receive','Alex')).total, 0);
});
