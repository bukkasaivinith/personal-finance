import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const directory = new URL('../supabase/migrations/', import.meta.url);
const splitMigration = '20261129190000_separate_finance_and_investment_schemas.sql';
const removeLookupMigration = '20261206120000_remove_ipo_allotment_lookup.sql';
const removePanMigration = '20261206150000_remove_demat_pan_storage.sql';
const referenceMigration = '20261214123000_private_friend_demat_reference.sql';

test('demat PAN retirement and new private reference details keep normal IPO data separate', async (t) => {
  const migrations = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort();
  for (const schema of ['public', ...(migrations.includes(splitMigration) ? ['investment'] : [])]) {
    await t.test(schema + ' IPO schema', async t => {
      const db = new PGlite({ extensions: { pgcrypto } });
      t.after(() => db.close());
      const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
      const owner = randomUUID(), other = randomUUID(), admin = randomUUID();
      const sessions = new Map();
      await db.exec(`
        CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
        CREATE SCHEMA auth; CREATE SCHEMA extensions;
        CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, created_at timestamptz DEFAULT now(),
          email_confirmed_at timestamptz DEFAULT now(), last_sign_in_at timestamptz,
          raw_user_meta_data jsonb DEFAULT '{}', raw_app_meta_data jsonb DEFAULT '{}');
        CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
          created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), refreshed_at timestamptz, not_after timestamptz, user_agent text);
        CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
        CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
        GRANT USAGE ON SCHEMA auth TO anon, authenticated;
      `);
      await db.query('INSERT INTO auth.users (id,email) VALUES($1,$2)', [randomUUID(), 'bukkasaivinith@gmail.com']);
      for (const name of migrations) {
        if (name === removeLookupMigration || name === removePanMigration || name === referenceMigration) continue;
        if (schema === 'public' && name === splitMigration) continue;
        await db.exec(await readFile(new URL(name, directory), 'utf8'));
      }
      for (const [id,email] of [[owner,'owner@example.test'],[other,'other@example.test'],[admin,'bukkasaivinith2@gmail.com']]) {
        await db.query('INSERT INTO auth.users (id,email) VALUES($1,$2)', [id,email]);
        sessions.set(id,randomUUID());
        await db.query('INSERT INTO auth.sessions (id,user_id) VALUES($1,$2)', [sessions.get(id),id]);
      }
      await db.query('INSERT INTO public.platform_administrators (user_id, approved_at) VALUES ($1,now())', [admin]);
      const login = async (id, session = sessions.get(id)) => {
        await db.exec('RESET ROLE');
        await db.query("SELECT set_config('request.jwt.claims',$1,false)", [JSON.stringify({sub:id,session_id:session})]);
        await db.exec('SET ROLE authenticated');
      };
      const save = (id, name, pan, remove = false) => scalar('SELECT public.save_ipo_demat_with_pan($1,$2,$3,$4,$5,$6,$7)', [id,name,'Trading','friend','Broker',pan,remove]);
      const status = id => scalar('SELECT public.get_ipo_demat_pan_status($1)',[id]);
      const reveal = id => scalar('SELECT public.reveal_ipo_demat_pan($1)',[id]);
      const portfolio = () => scalar('SELECT public.get_ipo_portfolio()');
      const first = 'ABCPD1234E', second = 'BCDPQ4567X';

      // A missing Vault never silently downgrades encryption or commits account changes.
      await login(owner);
      await assert.rejects(save(null,'Unpersisted',first), /requires Supabase Vault/);
      assert.deepEqual((await portfolio()).demat_accounts, []);
      const legacy = await save(null,'Saved without PAN',null);
      assert.equal(await status(legacy),false);
      assert.equal(await reveal(legacy),null);
      await db.exec('RESET ROLE');
      // Only Vault's key-management API is a test double. Actual PAN data uses real pgcrypto.
      await db.exec(`
        CREATE SCHEMA vault; REVOKE ALL ON SCHEMA vault FROM PUBLIC, anon, authenticated;
        CREATE TABLE vault.secrets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE, secret text NOT NULL);
        CREATE VIEW vault.decrypted_secrets AS SELECT id, name, secret AS decrypted_secret FROM vault.secrets;
        CREATE FUNCTION vault.create_secret(text,text,text) RETURNS uuid LANGUAGE sql AS $$
          INSERT INTO vault.secrets(name,secret) VALUES ($2,$1) RETURNING id
        $$;
      `);
      await login(owner);
      await assert.rejects(save(null,'Bad','123bad'), /valid 10-character PAN/);
      await assert.rejects(save(null,'Bad',null,true), /valid PAN action/);
      const account = await save(null,'Other holder',first.toLowerCase());
      assert.equal(await status(account),true);
      assert.equal(await reveal(account),first);
      assert.equal(JSON.stringify(await portfolio()).includes(first),false);
      await assert.rejects(db.query('SELECT public.ipo_dashboard()'), {code:'42501'});
      await db.exec('RESET ROLE');
      const bytes = await scalar('SELECT ciphertext FROM app_security.ipo_demat_pans WHERE demat_id=$1',[account]);
      assert.ok(bytes.length > 10);
      assert.equal(Buffer.from(bytes).includes(Buffer.from(first)), false);
      assert.equal(await scalar('SELECT count(*)::int FROM vault.decrypted_secrets'),1);
      assert.equal(await scalar(`SELECT EXISTS (SELECT FROM ${schema}.ipo_events e WHERE to_jsonb(e)::text LIKE $1)`, ['%'+first+'%']),false);
      await login(owner);
      assert.equal(await save(account,'Renamed holder',null),account);
      assert.equal(await reveal(account),first);
      await assert.rejects(save(null,'Renamed holder',second), /already has a saved PAN/);
      assert.equal(await reveal(account),first);
      assert.equal(await save(account,'Renamed holder',second),account);
      assert.equal(await reveal(account),second);
      await assert.rejects(save(account,'Should roll back','bad'), /valid 10-character PAN/);
      await assert.rejects(db.query('SELECT * FROM app_security.ipo_demat_pans'), {code:'42501'});
      await assert.rejects(db.query('SELECT app_security.ipo_pan_key(false)'), {code:'42501'});
      await assert.rejects(db.query('SELECT * FROM vault.decrypted_secrets'), {code:'42501'});
      await login(other);
      for (const call of [status,reveal]) await assert.rejects(call(account),{code:'42501'});
      await assert.rejects(save(account,'Changed by stranger',first),/unavailable/);
      await assert.rejects(save(account,'Changed by stranger',null,true),/unavailable/);
      await login(admin);
      await assert.rejects(reveal(account), /workspace/);
      await login(owner,randomUUID());
      await assert.rejects(reveal(account), {code:'28000'});
      await db.exec('RESET ROLE; SET ROLE anon');
      await assert.rejects(status(account), {code:'42501'});
      await assert.rejects(reveal(account), {code:'42501'});
      await login(owner);
      assert.equal(await reveal(account),second);

      await db.exec('RESET ROLE; GRANT USAGE ON SCHEMA vault TO authenticated');
      await login(owner);
      await assert.rejects(save(account,'Not committed',first), /private Vault schema/);
      assert.equal((await portfolio()).demat_accounts.find(x => x.id === account).holder,'Renamed holder');
      await db.exec('RESET ROLE; REVOKE USAGE ON SCHEMA vault FROM authenticated');
      await login(owner);
      await save(account,'Renamed holder',null,true);
      assert.equal(await status(account),false);
      assert.equal(await reveal(account),null);
      await save(account,'Renamed holder',second);
      await db.query('SELECT public.archive_ipo_demat_account($1)',[account]);
      await assert.rejects(reveal(account),{code:'42501'});
      await db.exec('RESET ROLE');
      assert.equal(await scalar('SELECT count(*)::int FROM app_security.ipo_demat_pans WHERE demat_id=$1',[account]),0);
      await login(owner);
      await save(legacy,'Saved without PAN',first);
      await db.exec('RESET ROLE');
      await db.exec(await readFile(new URL(removeLookupMigration, directory), 'utf8'));
      await login(owner);
      assert.equal(await status(legacy),true);
      await assert.rejects(reveal(legacy), {code:'42883'});
      await save(legacy,'Saved without PAN',null,true);
      assert.equal(await status(legacy),false);
      await save(legacy,'Saved without PAN',second);
      assert.equal(await status(legacy),true);
      await db.exec('RESET ROLE');
      await db.query("SELECT vault.create_secret('fixture unrelated secret', 'unrelated_key', '')");
      await db.exec(await readFile(new URL(removePanMigration, directory), 'utf8'));
      assert.equal(await scalar("SELECT to_regclass('app_security.ipo_demat_pans')"), null);
      assert.equal(await scalar("SELECT count(*)::int FROM vault.secrets WHERE name = 'ipo_demat_pan_encryption_key_v1'"), 0);
      assert.equal(await scalar("SELECT count(*)::int FROM vault.secrets WHERE name = 'unrelated_key'"), 1);
      await login(owner);
      assert.equal((await portfolio()).demat_accounts.some((demat) => demat.id === legacy), true);
      await assert.rejects(status(legacy), { code: '42883' });
      await assert.rejects(save(legacy, 'Disabled API', first), { code: '42883' });
      await db.query('SELECT public.update_ipo_demat_account($1,$2,$3,$4,$5)', [legacy,'Retained holder','Trading','friend','Broker']);
      assert.equal((await portfolio()).demat_accounts.find((demat) => demat.id === legacy)?.holder, 'Retained holder');
      await db.exec('RESET ROLE');
      await db.exec(await readFile(new URL(referenceMigration, directory), 'utf8'));
      const saveReference = (id, name, upi, pan, designation = 'friend') => scalar(
        'SELECT public.save_ipo_demat_with_reference($1,$2,$3,$4,$5,$6,$7)', [id, name, 'Trading', designation, 'Broker', upi, pan]);
      const viewReference = (id) => scalar('SELECT public.get_ipo_demat_reference($1)', [id]);
      await login(owner);
      assert.equal(await viewReference(legacy), null, 'previously erased PANs stay erased');
      await assert.rejects(saveReference(null, 'Bad info', 'not-upi', first), /format name@bank/);
      await assert.rejects(saveReference(null, 'Bad info', 'friend@fixture', 'bad'), /valid 10-character PAN/);
      await assert.rejects(saveReference(null, 'My account', 'friend@fixture', first, 'self'), /friends/);
      const referenceAccount = await saveReference(null, 'Friend with reference', 'friend@fixture', first.toLowerCase());
      assert.deepEqual(await viewReference(referenceAccount), { upiId: 'friend@fixture', pan: first });
      const ordinaryData = JSON.stringify(await portfolio());
      assert.equal(ordinaryData.includes(first) || ordinaryData.includes('friend@fixture'), false);
      await assert.rejects(db.query('SELECT * FROM app_security.ipo_demat_reference'), { code: '42501' });
      await assert.rejects(saveReference(null, 'Friend with reference', null, second), /already has reference details/);
      await login(other);
      await assert.rejects(viewReference(referenceAccount), { code: '42501' });
      await assert.rejects(saveReference(referenceAccount, 'Other holder', null, second), /unavailable/);
      await login(admin);
      await assert.rejects(viewReference(referenceAccount), /private owner workspace/);
      await login(owner);
      await saveReference(referenceAccount, 'Friend with reference', 'changed@fixture', null);
      assert.deepEqual(await viewReference(referenceAccount), { upiId: 'changed@fixture', pan: null });
      await saveReference(referenceAccount, 'Friend with reference', null, null);
      assert.equal(await viewReference(referenceAccount), null);
      await saveReference(referenceAccount, 'Friend with reference', 'friend@fixture', second);
      await db.exec('RESET ROLE');
      const ciphertext = await scalar('SELECT ciphertext FROM app_security.ipo_demat_reference WHERE demat_id=$1', [referenceAccount]);
      assert.equal(Buffer.from(ciphertext).includes(Buffer.from(second)), false);
      assert.equal(Buffer.from(ciphertext).includes(Buffer.from('friend@fixture')), false);
      const events = await scalar('SELECT jsonb_agg(to_jsonb(e))::text FROM ' + schema + '.ipo_events e');
      assert.equal(events.includes(second) || events.includes('friend@fixture'), false);
      await login(owner);
      await db.query('SELECT public.update_ipo_demat_account($1,$2,$3,$4,$5)', [referenceAccount,'Friend with reference','Trading','self','Broker']);
      await assert.rejects(viewReference(referenceAccount), { code: '42501' });
      await db.query('SELECT public.update_ipo_demat_account($1,$2,$3,$4,$5)', [referenceAccount,'Friend with reference','Trading','friend','Broker']);
      assert.equal(await viewReference(referenceAccount), null, 'setting the holder back to friend does not restore private fields');
      await saveReference(referenceAccount, 'Friend with reference', 'friend@fixture', first);
      await db.query('SELECT public.archive_ipo_demat_account($1)', [referenceAccount]);
      await assert.rejects(viewReference(referenceAccount), { code: '42501' });
      await db.exec('RESET ROLE');
      assert.equal(await scalar('SELECT count(*)::int FROM app_security.ipo_demat_reference WHERE demat_id=$1',[referenceAccount]), 0);
      await db.query('UPDATE public.profiles SET deleted_at=now() WHERE id=$1',[owner]);
    });
  }
});
