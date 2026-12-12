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
  const paymentTime = await scalar('SELECT paid_time FROM public.split_payments WHERE id=$1', [repayment]);
  assert.ok(paymentTime, 'older clients also get a saved server time');
  assert.equal(await scalar('SELECT public.record_split_payment($1,$2,$3,$4,$5,$6)',
    [repayment, first, alexCorrected.id, wallet, 150, '2026-12-02']), repayment, 'old-client retry stays idempotent');
  await assert.rejects(db.query('SELECT public.record_split_payment($1,$2,$3,$4,$5,$6,$7)',
    [repayment, first, alexCorrected.id, wallet, 150, '2026-12-02', paymentTime === '01:00:00' ? '02:00' : '01:00']), /different details/);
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
  const ownPayment = randomUUID();
  await db.query('SELECT public.record_split_payment($1,$2,$3,$4,$5,$6,$7)',
    [ownPayment, second, null, bank, 100, '2026-12-03', '14:10']);
  assert.equal(await scalar('SELECT paid_time FROM public.split_payments WHERE id=$1', [ownPayment]), '14:10:00');
  assert.equal(await scalar('SELECT transaction_time FROM public.transactions WHERE id=(SELECT transaction_id FROM public.split_payments WHERE id=$1)', [ownPayment]), '14:10:00');
  assert.equal(await scalar('SELECT public.record_split_payment($1,$2,$3,$4,$5,$6,$7)',
    [ownPayment, second, null, bank, 100, '2026-12-03', '14:10']), ownPayment);
  await assert.rejects(db.query('SELECT public.record_split_payment($1,$2,$3,$4,$5,$6,$7)',
    [randomUUID(), second, null, bank, 1, '2026-12-03', '24:00']), /valid payment/);
  assert.equal(await expense(), 350);
  assert.equal(await balance(), 900);
  const page = await scalar("SELECT public.get_finance_rows('{}'::jsonb,false,false,0,25,true)");
  assert.equal(page.expense, 350);
  assert.ok(page.rows.some((row) => row.split_bill_id === first));
  assert.ok(page.rows.some((row) => row.split_bill_id === second));

  const waive = (id, bill, participant, amount, date = '2026-12-04', time = '18:23:00', categoryId = category) => scalar(
    'SELECT public.record_split_waiver($1,$2,$3,$4,$5,$6,$7)', [id, bill, participant, amount, date, time, categoryId]);
  const partialWaiver = randomUUID();
  assert.equal(await waive(partialWaiver, first, alexCorrected.id, 125), partialWaiver);
  const waivedRow = (await db.query('SELECT * FROM public.split_payments WHERE id=$1', [partialWaiver])).rows[0];
  assert.equal(waivedRow.settlement_kind, 'waiver');
  const waivedExpense = (await db.query('SELECT * FROM public.transactions WHERE id=$1', [waivedRow.transaction_id])).rows[0];
  assert.equal(Number(waivedExpense.amount), 125);
  assert.equal(waivedExpense.transaction_kind, 'expense');
  assert.equal(new Date(waivedExpense.transaction_date).toISOString().slice(0, 10), '2026-12-04');
  assert.equal(waivedExpense.transaction_time, '18:23:00');
  assert.equal(waivedExpense.account_id, bank);
  assert.equal(await expense(), 475);
  assert.equal(await balance(), 900, 'waiving a receivable must not debit the bank a second time');
  assert.equal(await balance(wallet), 250, 'waivers are not incoming repayments');
  assert.equal(await balance(bank, '2026-12-03'), 900);
  assert.equal(await balance(bank, '2026-12-04'), 900);
  const waiverReport = await scalar("SELECT public.get_finance_rows('{\"from\":\"2026-12-04\",\"to\":\"2026-12-04\"}'::jsonb,false,false,0,25,true)");
  assert.equal(waiverReport.expense, 125);
  assert.ok(waiverReport.rows.some((row) => row.split_bill_id === first && row.id === waivedExpense.id));
  assert.equal(await waive(partialWaiver, first, alexCorrected.id, 125), partialWaiver, 'waiver retries are idempotent');
  assert.equal(await expense(), 475);
  await assert.rejects(waive(partialWaiver, first, alexCorrected.id, 125, '2026-12-04', '18:24:00'), /different details/);
  await assert.rejects(waive(randomUUID(), first, alexCorrected.id, 126), /exceeds/);
  await assert.rejects(waive(randomUUID(), first, alexCorrected.id, 1, '2026-11-30'), /valid waiver/);
  await assert.rejects(waive(randomUUID(), first, alexCorrected.id, 1, '2026-12-04', '18:23:00', randomUUID()), /active expense category/);
  await assert.rejects(db.query('SELECT public.record_split_payment($1,$2,$3,$4,$5,$6)',
    [partialWaiver, first, alexCorrected.id, bank, 125, '2026-12-04']), /different details/);
  await assert.rejects(db.query('SELECT public.record_split_payment($1,$2,$3,$4,$5,$6)',
    [randomUUID(), first, alexCorrected.id, bank, 126, '2026-12-04']), /exceeds/);
  await assert.rejects(db.query('UPDATE public.transactions SET amount=1 WHERE id=$1', [waivedExpense.id]), /Manage it on the Split page/);

  let pending = await scalar("SELECT public.get_pending_transactions('all','',0,false)");
  assert.equal(Number(pending.rows.find((row) => row.id === 'split:' + alexCorrected.id).outstanding), 125);
  const sam = corrected[0].participants.find((person) => person.name === 'Sam');
  const fullWaiver = randomUUID();
  await waive(fullWaiver, first, sam.id, 350);
  assert.equal(await expense(), 825);
  assert.equal(await balance(), 900);
  const payableWaiver = randomUUID();
  await waive(payableWaiver, second, null, 200, '2026-12-04', '19:00:00', null);
  assert.equal(await expense(), 825, 'a friend waiving the user\'s debt does not create an expense');
  assert.equal(await balance(), 900);
  const clearedDebt = (await db.query('SELECT * FROM public.split_payments WHERE id=$1', [payableWaiver])).rows[0];
  assert.equal(clearedDebt.transaction_id, null);
  assert.equal(clearedDebt.account_id, null);
  pending = await scalar("SELECT public.get_pending_transactions('all','',0,false)");
  assert.ok(!pending.rows.some((row) => row.id === 'split:' + sam.id || row.source_id === second));
  assert.deepEqual(await scalar('SELECT public.get_split_bill_totals()'), { received: 150, waived: 675 },
    'actual receipts exclude outgoing payments and all waivers');
  assert.deepEqual(await scalar("SELECT public.get_split_bill_totals('2026-12-04','2026-12-04')"), { received: 0, waived: 675 });
  assert.deepEqual(await scalar("SELECT public.get_split_bill_totals('2026-12-02','2026-12-02')"), { received: 150, waived: 0 });
  assert.deepEqual(await scalar("SELECT public.get_split_bill_totals('2026-12-01','2026-12-01')"), { received: 0, waived: 0 },
    'the cards use settlement dates, not the original bill date');
  assert.deepEqual(await scalar("SELECT public.get_split_bill_totals(NULL,NULL,'corrected')"), { received: 150, waived: 475 });
  await assert.rejects(scalar("SELECT public.get_split_bill_totals('2026-12-05','2026-12-04')"), /end date/);

  await login(other);
  assert.deepEqual(await scalar('SELECT public.get_split_bills()'), []);
  assert.equal(Number(await scalar('SELECT count(*) FROM public.split_bills')), 0);
  assert.equal(Number(await scalar('SELECT count(*) FROM public.split_participants')), 0);
  assert.equal(Number(await scalar('SELECT count(*) FROM public.split_payments')), 0);
  assert.deepEqual(await scalar('SELECT public.get_split_bill_totals()'), { received: 0, waived: 0 });
  await assert.rejects(waive(randomUUID(), first, alexCorrected.id, 1), /unavailable/);
  await assert.rejects(db.query('SELECT public.delete_split_payment($1)', [partialWaiver]), /unavailable/);
  await assert.rejects(db.query('SELECT public.delete_split_bill($1)', [first]), /unavailable/);
  await assert.rejects(db.query('INSERT INTO public.split_payments(bill_id,user_id,account_id,amount,paid_on) VALUES($1,auth.uid(),$2,1,$3)',
    [first, bank, '2026-12-03']), /permission denied/);

  await login(owner);
  for (const id of [partialWaiver, fullWaiver, payableWaiver]) await db.query('SELECT public.delete_split_payment($1)', [id]);
  assert.equal(await expense(), 350, 'undoing waivers removes their expense records');
  assert.deepEqual(await scalar('SELECT public.get_split_bill_totals()'), { received: 150, waived: 0 });
  assert.equal(await balance(), 900);
  pending = await scalar("SELECT public.get_pending_transactions('all','',0,false)");
  assert.equal(Number(pending.rows.find((row) => row.source_id === second).outstanding), 200);
  await db.query('SELECT public.delete_split_payment($1)', [repayment]);
  assert.equal(await balance(wallet), 100);
  await db.query('SELECT public.delete_split_bill($1)', [second]);
  assert.equal(await expense(), 250);
  assert.equal(await balance(), 1000);
  await db.query('SELECT public.delete_split_bill($1)', [first]);
  assert.equal(await expense(), 0);
  assert.equal(await balance(), 2000);
  const third = randomUUID();
  await create(third, 'me', bank, [{ name: 'Alex', share: 100 }], 125, 25);
  const thirdRow = (await scalar('SELECT public.get_split_bills()'))[0];
  await waive(randomUUID(), third, thirdRow.participants[0].id, 100);
  assert.equal(await expense(), 125);
  assert.equal(await balance(), 1875);
  await db.query('SELECT public.delete_split_bill($1)', [third]);
  assert.equal(await expense(), 0, 'deleting a bill also removes waiver expenses atomically');
  assert.equal(await balance(), 2000);
  assert.deepEqual(await scalar('SELECT public.get_split_bill_totals()'), { received: 0, waived: 0 });
});
