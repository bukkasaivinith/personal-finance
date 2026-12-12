import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

test('split bills keep bank cash, own expense, and repayments separate', async (t) => {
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
  const expense = async () => Number(await scalar("SELECT COALESCE(sum(amount),0) FROM public.transactions WHERE user_id=auth.uid() AND transaction_kind='expense'"));
  const create = (id, payer, account, parts, total = 1000, mine = 250) => scalar(
    'SELECT public.create_split_bill($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)',
    [id, 'Dinner', '2026-12-01', payer, payer === 'friend' ? 'Alex' : null,
      total, mine, category, account, JSON.stringify(parts)]);

  const first = randomUUID();
  assert.equal(await create(first, 'me', bank, [
    { name: 'Alex', share: 400, categoryId: category, note: 'Food' },
    { name: 'Sam', share: 350, categoryId: category, note: 'Drinks' },
  ]), first);
  assert.equal(await create(first, 'me', bank, [
    { name: 'Alex', share: 400, categoryId: category, note: 'Food' },
    { name: 'Sam', share: 350, categoryId: category, note: 'Drinks' },
  ]), first, 'retry is idempotent');
  await assert.rejects(create(first, 'me', bank, [{ name: 'Different', share: 750 }]), /different shares/);
  assert.equal(await expense(), 250);
  assert.equal(await balance(), 1000);
  const firstRows = await scalar('SELECT public.get_split_bills()');
  assert.equal(firstRows.length, 1);
  await db.query('SELECT public.update_split_bill($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)',
    [first, 'Dinner corrected', '2026-12-01', null, 1000, 250, category, bank,
      JSON.stringify([{ name: 'Alex', share: 400 }, { name: 'Sam', share: 350 }])]);
  assert.equal(await scalar('SELECT name FROM public.transactions WHERE id=$1', [firstRows[0].my_transaction_id]), 'Dinner corrected');
  assert.equal(await balance(), 1000);
  const corrected = await scalar('SELECT public.get_split_bills()');
  const alexCorrected = corrected[0].participants.find((person) => person.name === 'Alex');
  await assert.rejects(db.query('UPDATE public.transactions SET amount=1 WHERE id=$1',
    [firstRows[0].my_transaction_id]), /Manage it on the Split page/);
  await assert.rejects(create(randomUUID(), 'me', bank, [{ name: 'Alex', share: 749 }]),
    /shares must add up/);
  const repayment = randomUUID();
  await db.query('SELECT public.record_split_payment($1,$2,$3,$4,$5,$6)',
    [repayment, first, alexCorrected.id, wallet, 150, '2026-12-02']);
  assert.equal(await balance(), 1000);
  assert.equal(await balance(wallet), 250);
  assert.equal(await balance(wallet, '2026-12-01'), 100);
  assert.equal(await expense(), 250, 'repayment is not income or expense');
  await assert.rejects(db.query('SELECT public.record_split_payment($1,$2,$3,$4,$5,$6)',
    [randomUUID(), first, alexCorrected.id, wallet, 251, '2026-12-02']), /exceeds/);
  await assert.rejects(db.query('SELECT public.update_split_bill($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)',
    [first, 'Changed', '2026-12-01', null, 1000, 250, category, bank,
      JSON.stringify([{ name: 'Alex', share: 750 }])]), /Remove the recorded repayments/);

  const second = randomUUID();
  await create(second, 'friend', null, [{ name: 'Alex', share: 650 }, { name: 'Sam', share: 50 }], 1000, 300);
  assert.equal(await expense(), 250, 'a friend-paid bill does not debit the account before payment');
  await db.query('SELECT public.record_split_payment($1,$2,$3,$4,$5,$6)',
    [randomUUID(), second, null, bank, 100, '2026-12-03']);
  assert.equal(await expense(), 350);
  assert.equal(await balance(), 900);
  const page = await scalar("SELECT public.get_finance_rows('{}'::jsonb,false,false,0,25,true)");
  assert.equal(page.expense, 350);
  assert.ok(page.rows.some((row) => row.split_bill_id === first));
  assert.ok(page.rows.some((row) => row.split_bill_id === second));

  await login(other);
  assert.deepEqual(await scalar('SELECT public.get_split_bills()'), []);
  assert.equal(Number(await scalar('SELECT count(*) FROM public.split_bills')), 0);
  assert.equal(Number(await scalar('SELECT count(*) FROM public.split_participants')), 0);
  assert.equal(Number(await scalar('SELECT count(*) FROM public.split_payments')), 0);
  await assert.rejects(db.query('SELECT public.delete_split_bill($1)', [first]), /unavailable/);
  await assert.rejects(db.query('INSERT INTO public.split_payments(bill_id,user_id,account_id,amount,paid_on) VALUES($1,auth.uid(),$2,1,$3)',
    [first, bank, '2026-12-03']), /permission denied/);

  await login(owner);
  await db.query('SELECT public.delete_split_payment($1)', [repayment]);
  assert.equal(await balance(wallet), 100);
  await db.query('SELECT public.delete_split_bill($1)', [second]);
  assert.equal(await expense(), 250);
  assert.equal(await balance(), 1000);
  await db.query('SELECT public.delete_split_bill($1)', [first]);
  assert.equal(await expense(), 0);
  assert.equal(await balance(), 2000);
});
