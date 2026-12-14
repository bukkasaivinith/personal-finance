import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';
import { build } from 'vite';

const api = 'https://workspace-fixture.invalid';
const fixtureId = 'a0000000-0000-4000-8000-000000000001';
const expires = Math.floor(Date.now() / 1000) + 3600;
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const user = { id: fixtureId, email: 'owner@example.test', aud: 'authenticated', user_metadata: {}, app_metadata: {}, created_at: '2026-11-01T00:00:00Z' };
function sessionFor(user) {
  const payload = { sub: user.id, session_id: user.id, exp: expires, role: 'authenticated' };
  const token = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64(payload) + '.fixture';
  return { access_token: token, refresh_token: 'fixture-refresh-' + user.id, expires_in: 3600, expires_at: expires, token_type: 'bearer', user };
}
const model = sessionFor(user);
const transaction = {
  id: fixtureId, user_id: fixtureId, name: 'Fixture <draft> & tea', transaction_type_id: fixtureId,
  transaction_type_name: 'Groceries', transaction_kind: 'expense', category_id: null, category_name: null,
  amount: 12.5, transaction_date: '2026-11-10', transaction_time: null, account_id: fixtureId,
  account_name: 'Fixture account', to_account_id: null, to_account_name: null, recurring_entry_id: null,
  investment_id: null, transaction_source: 'manual', visible_transfer_direction: null,
};

async function startFixture(t, mapKey = '', browserArgs = []) {
  process.env.VITE_SUPABASE_URL = api;
  process.env.VITE_SUPABASE_ANON_KEY = 'sb_publishable_test_value';
  process.env.VITE_MAPTILER_KEY = mapKey;
  const privateSentinel = 'FOR-BROWSER-TEST-ONLY_PRIVATE_SENTINEL';
  process.env.VITE_UNUSED_PRIVATE_SENTINEL = privateSentinel;
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 'finance-routing-test-'));
  t.after(async () => {
    if ((await realpath(root)).startsWith(join(temp, 'finance-routing-test-'))) await rm(root, { recursive: true, force: true });
  });
  await build({ logLevel: 'error', build: { outDir: root, emptyOutDir: false } });
  const output = await readdir(root, { recursive: true });
  assert.ok(output.every((file) => !/athlete-voice|ort-wasm/i.test(file)));
  const emitted = output.filter((file) => /\.(?:html|mjs|js|css|map)$/.test(file));
  for (const file of emitted) {
    const contents = await readFile(join(root, file), 'utf8');
    assert.ok(!contents.includes(privateSentinel), file);
    assert.ok(!file.endsWith('.map'), file);
  }
  const config = JSON.parse(await readFile('vercel.json', 'utf8'));
  const rewrite = new RegExp('^' + config.rewrites[0].source + '$');
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json' };
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const file = resolve(root, '.' + (path === '/' || rewrite.test(path) ? '/index.html' : path));
    for (const header of config.headers[0].headers) res.setHeader(header.key, header.value);
    if (file.startsWith(root + sep)) {
      try {
        const payload = await readFile(file);
        res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
        res.end(payload);
        return;
      } catch {
        // This request did not match a built asset.
      }
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));
  const browser = await chromium.launch({
    channel: process.env.FINANCE_TEST_BROWSER ?? 'chrome',
    headless: true,
    args: ['--disable-background-networking', ...browserArgs],
  });
  t.after(() => browser.close());
  return { browser, origin: 'http://127.0.0.1:' + server.address().port };
}

async function newPage(browser, transactions = [transaction], savingsActivity = { openings: [], movements: [] }, athlete, finance, signupSession) {
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  const page = await context.newPage();
  const rpcCalls = [];
  const rpcPaths = [];
  const savingsHistoryPaths = [];
  const policyViolations = [];
  let ledgerError = false;
  let ledgerResponseLimit = 1000;
  let savingsSummaryMissing = false;
  let rejectSavingsWrite = false;
  const ledger = [...transactions];
  const savings = new Map(savingsActivity.openings.map((entry) => [entry.id, entry]));
  const savingsMovements = [...savingsActivity.movements];
  await page.addInitScript(() => {
    window.__financePolicyViolations = [];
    window.addEventListener('securitypolicyviolation', (event) => window.__financePolicyViolations.push(event.effectiveDirective));
  });
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) policyViolations.push(message.text());
  });
  await context.route('https://**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== api) return route.abort();
    const authorization = request.headers().authorization;
    const session = signupSession && authorization === 'Bearer ' + signupSession.access_token ? signupSession : model;
    const json = (data, status = 200, extra = {}) => route.fulfill({
      status, json: data, headers: { 'access-control-allow-origin': '*', ...extra },
    });
    if (request.method() === 'OPTIONS') return route.fulfill({
      status: 204,
      headers: {
        'access-control-allow-origin': '*', 'access-control-allow-methods': '*', 'access-control-allow-headers': '*',
      },
    });
    if (request.method() === 'GET' && ['/rest/v1/savings_entries', '/rest/v1/savings_movements'].includes(url.pathname)) {
      savingsHistoryPaths.push(new URL(request.frame().url()).pathname);
    }
    if (url.pathname.endsWith('/token')) {
      const input = request.postDataJSON();
      if (input?.email === 'limited@example.test') return json({ msg: 'rate limit', code: 'over_request_rate_limit' }, 429);
      return json(signupSession && input?.email === signupSession.user.email ? signupSession : model);
    }
    if (url.pathname.endsWith('/signup') && signupSession) return json(signupSession);
    if (url.pathname.endsWith('/recover')) return json({});
    if (url.pathname.endsWith('/logout')) return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
    if (url.pathname.endsWith('/user')) return json(session.user);
    const savingsPage = (rows) => json(rows, 200, {
      'content-range': rows.length ? `0-${rows.length - 1}/${rows.length}` : '*/0',
      'access-control-expose-headers': 'content-range',
    });
    if (finance && request.method() === 'GET') {
      if (url.pathname === '/rest/v1/transaction_types') {
        return savingsPage(finance.types.filter(({ is_standard }) => !url.searchParams.has('is_standard') || is_standard));
      }
      if (url.pathname === '/rest/v1/accounts') return savingsPage(finance.accounts);
      if (url.pathname === '/rest/v1/categories') return savingsPage(finance.categories);
      if (url.pathname === '/rest/v1/category_transaction_types') return savingsPage(finance.links);
      if (url.pathname === '/rest/v1/recurring_entries') return savingsPage(finance.recurring);
    }
    if (finance && url.pathname === '/rest/v1/transactions' && request.method() === 'POST') {
      if (finance.rejectWrite) return json({ code: '42501', message: 'Fixture rejected the save' }, 403);
      const input = request.postDataJSON();
      const type = finance.types.find(({ id }) => id === input.transaction_type_id);
      assert.ok(type.is_standard);
      ledger.push({ ...transaction, ...input, id: 'saved-' + ledger.length, transaction_kind: type.kind, transaction_type_name: type.kind });
      return json(null, 201);
    }
    if (url.pathname === '/rest/v1/savings_entries') {
      if (request.method() === 'GET') {
        assert.equal(url.searchParams.get('user_id'), 'eq.' + fixtureId);
        return savingsPage([...savings.values()]);
      }
      if (rejectSavingsWrite) return json({ code: '42501', message: 'Fixture rejected the change' }, 403);
      const input = request.postDataJSON();
      const id = input.id ?? url.searchParams.get('id')?.slice(3);
      assert.equal(input.user_id ?? url.searchParams.get('user_id'), input.id ? fixtureId : 'eq.' + fixtureId);
      savings.set(id, { ...savings.get(id), ...input, id, balance: input.amount, last_activity_at: new Date().toISOString() });
      return json({ id });
    }
    if (url.pathname === '/rest/v1/savings_accounts') {
      const id = url.searchParams.get('id')?.slice(3);
      return json(id ? savings.get(id) : [...savings.values()]);
    }
    if (url.pathname === '/rest/v1/savings_movements') {
      const id = url.searchParams.get('savings_entry_id')?.slice(3);
      if (id) return savingsPage(savingsMovements.filter((entry) => entry.savings_entry_id === id));
      assert.equal(url.searchParams.get('user_id'), 'eq.' + fixtureId);
      assert.ok(url.searchParams.get('select').includes('savings_entries!inner(name)'));
      return savingsPage(savingsMovements);
    }
    if (url.pathname.includes('/rest/v1/rpc/')) {
      const name = url.pathname.split('/').pop();
      rpcCalls.push(name);
      rpcPaths.push([name, new URL(request.frame().url()).pathname]);
      if (name === 'can_open_finance_workspace' || name === 'validate_current_single_device_session') return json(true);
      if (name === 'get_current_finance_profile') {
        const { id, email, user_metadata: metadata } = session.user;
        return json([{ id, email, first_name: metadata.first_name ?? 'Fixture', last_name: metadata.last_name ?? 'Owner' }]);
      }
      if (name === 'get_finance_scope' || name === 'get_finance_dashboard') return json({ code: 'PGRST202', message: 'Fixture report migration is pending' }, 404);
      if (name === 'get_finance_transaction_page') {
        if (ledgerError) return json({ code: 'XX000', message: 'PRIVATE_FIXTURE_DATABASE_DIAGNOSTIC' }, 500);
        assert.equal(authorization, 'Bearer ' + session.access_token);
        const input = request.postDataJSON();
        assert.equal(input.p_owner_id, session.user.id);
        const batch = ledger.filter((row) => row.user_id === session.user.id
          && (!input.p_after_id || row.id > input.p_after_id)
          && (!input.p_scheduled_only || row.transaction_source === 'scheduled'))
          .sort((first, second) => first.id < second.id ? -1 : first.id > second.id ? 1 : 0)
          .slice(0, input.p_limit ?? 1000);
        const returned = batch.slice(0, ledgerResponseLimit);
        return json(returned, 200, {
          'content-range': returned.length ? `0-${returned.length - 1}/${batch.length}` : '*/0',
          'access-control-expose-headers': 'content-range',
        });
      }
      if (name === 'get_finance_transaction_usage') return json({ types: { [fixtureId]: 1 }, categories: {} });
      if (name === 'get_finance_savings_summary') {
        if (savingsSummaryMissing) return json({ code: 'PGRST202', message: 'Fixture savings migration is pending' }, 404);
        const accountChanges = {};
        for (const entry of savingsMovements) {
          if (!entry.finance_account_id) continue;
          accountChanges[entry.finance_account_id] = (accountChanges[entry.finance_account_id] ?? 0)
            + (entry.direction === 'deposit' ? -entry.amount : entry.amount);
        }
        const balance = [...savings.values()].reduce((sum, entry) => {
          const netMovements = savingsMovements.filter((movement) => movement.savings_entry_id === entry.id)
            .reduce((total, movement) => total + (movement.direction === 'deposit' ? movement.amount : -movement.amount), 0);
          return sum + entry.amount + netMovements;
        }, 0);
        return json({ balance, account_count: savings.size, account_changes: accountChanges });
      }
      if (name === 'record_savings_movement') {
        if (rejectSavingsWrite) return json({ code: '42501', message: 'Fixture rejected the change' }, 403);
        const input = request.postDataJSON();
        const account = savings.get(input.p_savings_entry_id);
        const funding = finance.accounts.find(({ id }) => id === input.p_finance_account_id);
        const movement = { id: input.p_request_id, savings_entry_id: account.id, direction: input.p_direction,
          amount: input.p_amount, note: input.p_note, recorded_at: new Date().toISOString(),
          finance_account_id: funding.id, finance_account_name: funding.name, savings_entries: { name: account.name } };
        account.balance += movement.direction === 'deposit' ? movement.amount : -movement.amount;
        savingsMovements.push(movement);
        return json({ account, movement });
      }
      if (name === 'manage_savings_movement') {
        if (rejectSavingsWrite) return json({ code: '42501', message: 'Fixture rejected the change' }, 403);
        const input = request.postDataJSON();
        const index = savingsMovements.findIndex((movement) => movement.id === input.p_movement_id);
        if (index < 0) return json({ code: 'P0001', message: 'Movement unavailable' }, 400);
        const movement = savingsMovements[index];
        const account = savings.get(movement.savings_entry_id);
        account.balance -= movement.direction === 'deposit' ? movement.amount : -movement.amount;
        if (input.p_action === 'delete') savingsMovements.splice(index, 1);
        else {
          const funding = finance.accounts.find(({ id }) => id === input.p_finance_account_id);
          Object.assign(movement, { amount: input.p_amount, note: input.p_note, finance_account_id: funding?.id ?? null,
            finance_account_name: funding?.name ?? null });
          account.balance += movement.direction === 'deposit' ? movement.amount : -movement.amount;
        }
        return json({ account });
      }
      if (name === 'get_ipo_portfolio') return json({ applications: [], demat_accounts: [], allotment_date_supported: true });
      if (name === 'get_self_ipo_unblocks') return json([]);
      if (name === 'get_split_bill_totals') return json({ received: 0, waived: 0 });
      if (name === 'get_pending_ipo_repayments') return json([]);
      if (name === 'ipo_finance_links') return json({ accounts: [], investments: [] });
      if (athlete) {
        if (name === 'athlete_get_dashboard') return json({ activities: [athlete.activity, athlete.otherActivity].filter(Boolean) });
        if (name === 'athlete_get_activity_page') {
          assert.equal(request.postDataJSON().p_activity_id, athlete.activity.id);
          return json({ activity: athlete.activity, distance_unit: 'km', timezone: 'Asia/Kolkata', details: athlete.details, media: athlete.media });
        }
        if (name === 'athlete_get_activity_media') {
          return json(athlete.bytes.get(request.postDataJSON().p_media_id));
        }
        if (name === 'athlete_save_workout') {
          const { p_activity_id, p_payload, p_details } = request.postDataJSON();
          assert.equal(p_activity_id, athlete.activity.id);
          if (athlete.rejectUpload) return json({ code: '42501', message: 'Fixture rejected the upload' }, 403);
          Object.assign(athlete.activity, p_payload);
          athlete.details = { ...athlete.details, ...p_details, metrics: { ...athlete.details.metrics, ...p_details.metrics } };
          return json(p_activity_id);
        }
        if (name === 'athlete_add_activity_media' || name === 'athlete_save_activity_with_media') {
          const { p_activity_id, p_batch_id, p_media, p_payload, p_details } = request.postDataJSON();
          assert.equal(p_activity_id, athlete.activity.id);
          if (athlete.rejectUpload) return json({ code: '42501', message: 'Fixture rejected the upload' }, 403);
          if (p_payload) Object.assign(athlete.activity, p_payload);
          if (p_details) athlete.details = { ...athlete.details, ...p_details, metrics: { ...athlete.details.metrics, ...p_details.metrics } };
          for (const { data, name, mime } of p_media) {
            assert.ok(mime === 'image/jpeg' || mime === 'application/octet-stream');
            const id = `attachment-${athlete.media.length + 1}`;
            athlete.media.push({ id, batch_id: p_batch_id, name, mime, created_at: athlete.activity.created_at });
            athlete.bytes.set(id, data);
          }
          return json(p_payload ? p_activity_id : null);
        }
        if (name === 'athlete_combine_activities') {
          const { p_keep_id, p_other_id } = request.postDataJSON();
          assert.equal(p_keep_id, athlete.activity.id);
          assert.equal(p_other_id, athlete.otherActivity.id);
          if (athlete.rejectUpload) return json({ code: '42501', message: 'Fixture rejected the merge' }, 403);
          athlete.media.push(...athlete.otherMedia);
          athlete.otherActivity = undefined;
          return json(p_keep_id);
        }
      }
      return json(null);
    }
    return json([], 200, { 'content-range': '*/0', 'access-control-expose-headers': 'content-range' });
  });
  return { page, rpcCalls, rpcPaths, savingsHistoryPaths, policyViolations, failLedger: () => { ledgerError = true; },
    limitTransactionResponse: (limit) => { ledgerResponseLimit = limit; },
    setSavingsSummaryMissing: (missing) => { savingsSummaryMissing = missing; },
    setSavingsWriteRejected: (rejected) => { rejectSavingsWrite = rejected; } };
}

const waitForHeading = (page, name) => page.getByRole('heading', { name, exact: true }).first().waitFor();

test('the themed clock validates, cancels, and persists precise transaction times', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const finance = {
    types: [{ id: 'expense', kind: 'expense', is_standard: true }],
    accounts: [{ id: 'bank', name: 'Bank', opening_balance: 1000, opening_balance_date: '2026-01-01', is_liability: false, is_active: true, deleted_at: null }],
    categories: [{ id: 'food', name: 'Food', is_active: true, deleted_at: null }],
    links: [{ category_id: 'food', transaction_type_id: 'expense' }], rejectWrite: true,
  };
  const { page } = await newPage(browser, [], undefined, undefined, finance);
  await page.clock.setFixedTime(new Date('2026-12-12T09:07:00'));
  await page.goto(origin + '/transactions'); await signIn(page);
  await page.getByRole('button', { name: 'Add transaction', exact: true }).first().click();
  const form = page.getByRole('dialog', { name: 'Add transaction', exact: true });
  const time = form.getByRole('button', { name: 'Time', exact: true });
  assert.equal(await page.locator('input[type=time]').count(), 0);
  const clock = page.getByRole('dialog', { name: 'Time picker', exact: true });
  await time.click();
  await clock.getByLabel('Hour', { exact: true }).fill('13');
  assert.equal(await clock.getByRole('button', { name: 'Done', exact: true }).isDisabled(), true);
  await clock.getByLabel('Hour', { exact: true }).fill('12');
  await clock.getByLabel('Minute', { exact: true }).fill('60');
  assert.equal(await clock.getByRole('button', { name: 'Done', exact: true }).isDisabled(), true);
  await clock.getByLabel('Minute', { exact: true }).fill('00');
  await clock.getByRole('button', { name: 'PM', exact: true }).click();
  await clock.getByRole('button', { name: 'Done', exact: true }).click();
  await time.getByText('12:00 pm', { exact: true }).waitFor();
  await time.click();
  await clock.getByRole('button', { name: 'Hour 06', exact: true }).click();
  await clock.getByLabel('Minute', { exact: true }).fill('23');
  await clock.getByRole('button', { name: 'Done', exact: true }).click();
  await time.getByText('6:23 pm', { exact: true }).waitFor();
  await time.click();
  await clock.getByLabel('Hour', { exact: true }).fill('03');
  await clock.getByLabel('Hour', { exact: true }).press('Escape');
  assert.equal(await clock.count(), 0);
  await time.getByText('6:23 pm', { exact: true }).waitFor();
  assert.equal(await time.evaluate((element) => document.activeElement === element), true);
  await time.click();
  await clock.getByRole('button', { name: 'Now', exact: true }).click();
  assert.equal(await clock.getByLabel('Hour', { exact: true }).inputValue(), '09');
  assert.equal(await clock.getByLabel('Minute', { exact: true }).inputValue(), '07');
  await clock.getByRole('button', { name: 'Clear', exact: true }).click();
  await time.getByText('Choose a time', { exact: true }).waitFor();
  await time.click();
  await clock.getByLabel('Hour', { exact: true }).fill('06');
  await clock.getByLabel('Minute', { exact: true }).fill('23');
  await clock.getByRole('button', { name: 'PM', exact: true }).click();
  if (process.env.TIME_PICKER_PREVIEW_DIR) await page.screenshot({ path: join(process.env.TIME_PICKER_PREVIEW_DIR, 'time-picker-desktop.png') });
  await clock.getByRole('button', { name: 'Done', exact: true }).click();
  await form.getByLabel('Description', { exact: true }).fill('Lunch with a precise time');
  await form.getByLabel('Amount (₹)', { exact: true }).fill('250');
  for (const [label, choice] of [['Category', 'Food'], ['Account', 'Bank']]) {
    await form.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name: choice, exact: true }).click();
  }
  await form.getByRole('button', { name: 'Save transaction', exact: true }).click();
  await form.getByText('This operation is unavailable for your account.').waitFor();
  await time.getByText('6:23 pm', { exact: true }).waitFor();
  finance.rejectWrite = false;
  await form.getByRole('button', { name: 'Save transaction', exact: true }).click();
  await form.waitFor({ state: 'hidden' });
  const saved = page.getByRole('row').filter({ hasText: 'Lunch with a precise time' });
  await saved.getByText('6:23 pm', { exact: true }).waitFor();
  await page.reload(); await saved.getByText('6:23 pm', { exact: true }).waitFor();
  await saved.getByRole('button', { name: 'Edit Lunch with a precise time', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit transaction', exact: true });
  await edit.getByRole('button', { name: 'Time', exact: true }).getByText('6:23 pm', { exact: true }).waitFor();
  await page.setViewportSize({ width: 375, height: 812 });
  await edit.getByRole('button', { name: 'Time', exact: true }).click();
  const rect = await clock.boundingBox();
  assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 375 && rect.y + rect.height <= 812);
  if (process.env.TIME_PICKER_PREVIEW_DIR) await page.screenshot({ path: join(process.env.TIME_PICKER_PREVIEW_DIR, 'time-picker-mobile.png') });
});

test('split bills save, reload, reject failed writes, and record repayments on website and phone', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const bank = 'ad0ca3d3-3319-418a-b769-293c9ea746bc';
  const finance = {
    types: ['expense', 'income', 'transfer'].map((kind) => ({ id: kind, kind, is_standard: true })),
    accounts: [{ id: bank, name: 'Bank', is_liability: false, opening_balance: 2000,
      opening_balance_date: '2026-01-01', is_active: true, deleted_at: null }],
    categories: [{ id: 'food', name: 'Dining', is_active: true, deleted_at: null }],
    links: [{ category_id: 'food', transaction_type_id: 'expense' }],
  };
  const { page } = await newPage(browser, [], undefined, undefined, finance);
  let bills = [];
  let reject = true;
  await page.route((url) => url.origin === api && /\/rpc\/(get_finance_rows|get_finance_scope|get_split_bills|get_split_bill_totals|create_split_bill|update_split_bill|record_split_payment|record_split_waiver|delete_split_payment|delete_split_bill)$/.test(url.pathname), async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const name = new URL(route.request().url()).pathname.split('/').at(-1);
    const input = route.request().postDataJSON();
    const json = (value, status = 200) => route.fulfill({ status, json: value, headers: { 'access-control-allow-origin': '*' } });
    if (name === 'get_finance_scope') return input.p_scope === 'transactions' ? json({ version: 1 }) : route.fallback();
    if (name === 'get_finance_rows') {
      const rows = bills.filter((bill) => bill.payer === 'me').map((bill) => ({ id: bill.my_transaction_id, name: bill.name,
        kind: 'expense', source: 'manual', amount: bill.my_share, date: bill.bill_date,
        time: null, account_id: bank, account_name: 'Bank', category_id: 'food', category_name: 'Dining',
        category_emoji: null, category_archived: false, account_archived: false,
        to_account_id: null, to_account_name: null, to_account_archived: false,
        recurring_entry_id: null, investment_id: null, split_bill_id: bill.id }));
      for (const bill of bills) for (const payment of bill.payments.filter((item) => item.transaction_id)) rows.push({
        ...rows[0], id: payment.transaction_id, name: 'Split waived: ' + bill.name, amount: payment.amount,
        date: payment.paid_on, time: payment.paid_time, split_bill_id: bill.id,
      });
      return json({ rows, total: rows.length, hasAny: rows.length > 0, income: 0, expense: rows.reduce((sum, row) => sum + row.amount, 0) });
    }
    if (name === 'get_split_bills') return json(bills);
    if (name === 'get_split_bill_totals') {
      let received = 0, waived = 0;
      for (const bill of bills) for (const payment of bill.payments) {
        if ((input.p_from && payment.paid_on < input.p_from) || (input.p_to && payment.paid_on > input.p_to)
          || !bill.name.toLowerCase().includes(input.p_search.toLowerCase())) continue;
        if (payment.settlement_kind === 'waiver') waived += payment.amount;
        else if (bill.payer === 'me') received += payment.amount;
      }
      return json({ received, waived });
    }
    if (reject) return json({ code: '42501', message: 'Rejected' }, 403);
    if (name === 'create_split_bill') {
      assert.equal(input.p_total, 1000);
      assert.equal(input.p_my_share, 250);
      bills = [{ id: input.p_id, name: input.p_name, bill_date: input.p_bill_date,
        payer: input.p_payer, payer_name: null, total_amount: input.p_total, my_share: input.p_my_share,
        category_id: input.p_category_id, account_id: input.p_account_id, my_transaction_id: 'linked',
        participants: input.p_participants.map((part, index) => ({ ...part, id: 'person-' + index, category_id: null })), payments: [] }];
      return json(input.p_id);
    }
    if (name === 'record_split_payment') {
      bills[0].payments.push({ id: input.p_id, participant_id: input.p_participant_id,
        account_id: input.p_account_id, amount: input.p_amount, paid_on: input.p_paid_on, paid_time: input.p_paid_time, created_at: new Date().toISOString(), transaction_id: null });
      return json(input.p_id);
    }
    if (name === 'record_split_waiver') {
      const bill = bills.find((item) => item.id === input.p_bill_id);
      assert.equal(input.p_category_id, bill.payer === 'me' ? 'food' : null);
      bill.payments.push({ id: input.p_id, participant_id: input.p_participant_id,
        account_id: bill.payer === 'me' ? bank : null, amount: input.p_amount, paid_on: input.p_waived_on,
        paid_time: input.p_waived_time, settlement_kind: 'waiver', transaction_id: bill.payer === 'me' ? 'waived-' + input.p_id : null });
      return json(input.p_id);
    }
    if (name === 'delete_split_payment') bills[0].payments = bills[0].payments.filter((item) => item.id !== input.p_payment_id);
    if (name === 'delete_split_bill') bills = [];
    return json(null);
  });
  await page.route((url) => url.origin === api && url.pathname === '/rest/v1/split_bills', async (route) => {
    const url = new URL(route.request().url());
    assert.equal(url.searchParams.get('user_id'), 'eq.' + fixtureId);
    let json;
    if (url.searchParams.has('id')) json = bills.find((item) => 'eq.' + item.id === url.searchParams.get('id')) ?? null;
    else {
      let matching = bills.filter((bill) => url.searchParams.getAll('bill_date').every((value) =>
        value.startsWith('gte.') ? bill.bill_date >= value.slice(4) : bill.bill_date <= value.slice(4)));
      const query = url.searchParams.get('name')?.slice('ilike.%'.length, -1).toLowerCase();
      if (query) matching = matching.filter((bill) => bill.name.toLowerCase().includes(query));
      const offset = Number(url.searchParams.get('offset') ?? 0);
      json = matching.slice(offset, offset + Number(url.searchParams.get('limit') ?? 50));
    }
    return route.fulfill({ json, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.goto(origin + '/transactions');
  await signIn(page);
  await page.getByRole('button', { name: 'Add transaction', exact: true }).first().click();
  await page.getByRole('button', { name: 'Split this bill with friends' }).click();
  await page.getByLabel('Bill description', { exact: true }).fill('Dinner together');
  await page.getByLabel('Total bill (₹)', { exact: true }).fill('1000');
  await page.getByLabel('Friends', { exact: true }).fill('3');
  for (let index = 1; index <= 3; index++) await page.getByLabel('Friend ' + index, { exact: true }).fill(['Alex', 'Sam', 'Jo'][index - 1]);
  for (const [label, choice] of [['Paid from account', 'Bank'], ['Expense category for my share', 'Dining']]) {
    await page.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name: choice, exact: true }).click();
  }
  await page.getByRole('button', { name: 'Create split bill', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'unavailable' }).waitFor();
  assert.equal(bills.length, 0);
  reject = false;
  await page.getByRole('button', { name: 'Create split bill', exact: true }).click();
  await page.waitForURL('**/transactions/splits');
  await page.getByRole('link', { name: 'View Dinner together', exact: true }).click();
  const detailUrl = origin + '/transactions/splits/' + bills[0].id;
  await page.waitForURL(detailUrl);
  await page.locator('.split-bill-amount').getByText('₹750', { exact: true }).waitFor();
  await page.reload();
  await page.locator('.split-bill-page').waitFor();
  await page.getByRole('button', { name: 'Edit bill', exact: true }).click();
  await page.getByLabel('Bill description', { exact: true }).waitFor();
  if (process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'split-entry-desktop.png'), fullPage: true });
  const panel = await page.locator('.split-editor').boundingBox();
  const sections = await page.locator('.split-editor .split-form-section').all();
  const left = await sections[0].boundingBox(), right = await sections[1].boundingBox();
  assert.ok(panel.width > 900 && right.x > left.x + left.width && right.y < left.y);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Record repayment' }).first().click();
  const payment = page.locator('.split-payment-form');
  await payment.getByLabel('Amount (₹)', { exact: true }).fill('100');
  await payment.getByRole('combobox', { name: 'Received in account' }).click();
  await page.getByRole('option', { name: 'Bank', exact: true }).click();
  await payment.getByRole('button', { name: 'Payment time', exact: true }).click();
  const paymentClock = page.getByRole('dialog', { name: 'Payment time picker', exact: true });
  await paymentClock.getByLabel('Hour', { exact: true }).fill('02');
  await paymentClock.getByLabel('Minute', { exact: true }).fill('10');
  await paymentClock.getByRole('button', { name: 'PM', exact: true }).click();
  await paymentClock.getByRole('button', { name: 'Done', exact: true }).click();
  await payment.getByRole('button', { name: 'Record payment', exact: true }).click();
  await page.locator('.split-bill-amount').getByText('₹650', { exact: true }).waitFor();
  reject = true;
  await page.getByRole('button', { name: 'Waive amount', exact: true }).first().click();
  const waiver = page.locator('.split-waiver-form');
  await waiver.getByLabel('Amount to waive (₹)', { exact: true }).fill('50');
  await waiver.getByRole('button', { name: 'Waiver time', exact: true }).click();
  const waiverClock = page.getByRole('dialog', { name: 'Waiver time picker', exact: true });
  await waiverClock.getByLabel('Hour', { exact: true }).fill('06');
  await waiverClock.getByLabel('Minute', { exact: true }).fill('23');
  await waiverClock.getByRole('button', { name: 'PM', exact: true }).click();
  await waiverClock.getByRole('button', { name: 'Done', exact: true }).click();
  if (process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'split-waiver-desktop.png'), fullPage: true });
  await waiver.getByRole('button', { name: 'Confirm waiver', exact: true }).click();
  await waiver.getByRole('alert').waitFor();
  assert.equal(bills[0].payments.length, 1, 'failed waivers must not report success');
  reject = false;
  await waiver.getByRole('button', { name: 'Confirm waiver', exact: true }).click();
  await page.locator('.split-bill-amount').getByText('₹600', { exact: true }).waitFor();
  assert.equal(bills[0].payments[1].paid_time, '18:23');
  await page.reload();
  await page.locator('.split-bill-amount').getByText('₹600', { exact: true }).waitFor();
  const history = page.getByRole('region', { name: 'Payment & waiver history', exact: true });
  await history.getByRole('button', { name: 'Remove payment', exact: true }).waitFor();
  assert.equal(await history.locator('summary').count(), 0, 'history cannot be collapsed');
  assert.match(await history.locator(':scope > div').first().innerText(), /Waived.*6:23 pm/i);
  assert.match(await history.locator(':scope > div').last().innerText(), /2:10 pm/i);
  assert.equal(bills[0].payments[0].paid_time, '14:10');
  bills[0].payments[0].paid_time = null;
  bills[0].payments[0].created_at = '2026-12-13T08:40:00Z';
  await page.reload();
  await history.getByText(/Recorded at 2:10 pm/i).waitFor();
  assert.match(await history.locator(':scope > div').first().innerText(), /Waived/);
  bills[0].payments[0].paid_time = '14:10';
  await page.reload();
  await history.getByRole('button', { name: 'Remove payment', exact: true }).waitFor();
  if (process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'split-details-desktop.png'), fullPage: true });
  await page.getByRole('link', { name: 'Back to bills', exact: true }).click();
  await page.getByRole('link', { name: 'View Dinner together', exact: true }).waitFor();
  const cards = page.locator('.split-totals');
  await cards.locator('.metric-card').filter({ hasText: 'Total received' }).getByText('₹100', { exact: true }).waitFor();
  await cards.locator('.metric-card').filter({ hasText: 'Total waived off' }).getByText('₹50', { exact: true }).waitFor();
  if (process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'split-bills-desktop.png'), fullPage: true });
  await page.goBack();
  await page.locator('.split-bill-page').waitFor();
  await page.goForward();
  await page.getByRole('link', { name: 'View Dinner together', exact: true }).waitFor();
  await page.goto(origin + '/transactions/splits/b0000000-0000-4000-8000-000000000001');
  await page.getByRole('heading', { name: 'Split bill unavailable', exact: true }).waitFor();
  await page.goto(detailUrl);
  await page.locator('.split-bill-page').waitFor();
  await openFinancePage(page, 'Transactions');
  const ownExpense = page.getByRole('row').filter({ hasText: 'Dinner together' });
  await ownExpense.getByText('₹250', { exact: false }).waitFor();
  await page.getByRole('row').filter({ hasText: 'Split waived: Dinner together' }).getByText('₹50', { exact: false }).waitFor();
  await page.reload();
  await ownExpense.getByText('₹250', { exact: false }).waitFor();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(origin + '/mobile?view=splits');
  await page.getByRole('link', { name: 'View Dinner together', exact: true }).waitFor();
  if (process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'split-bills-phone.png'), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.getByRole('button', { name: 'Split a bill', exact: true }).click();
  await page.getByLabel('Bill description', { exact: true }).waitFor();
  if (process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'split-entry-phone.png'), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('link', { name: 'View Dinner together', exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get('bill') === bills[0].id);
  await page.reload();
  await page.locator('.split-bill-page').waitFor();
  if (process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'split-details-phone.png'), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Undo waiver', exact: true }).click();
  await page.locator('.split-bill-amount').getByText('₹650', { exact: true }).waitFor();
  await page.reload(); await page.locator('.split-bill-amount').getByText('₹650', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Delete bill', exact: true }).click();
  await page.getByRole('heading', { name: 'No split bills found' }).waitFor();
  await page.getByRole('button', { name: 'Back to entry' }).click();
  await page.getByRole('button', { name: 'Recent entries', exact: true }).click();
  await page.getByText('Your recent entries will appear here.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Back to entry' }).click();
  await page.getByRole('button', { name: 'Split this bill', exact: true }).click();
  await page.getByLabel('Bill description', { exact: true }).fill('Dinner together');
  await page.getByLabel('Total bill (₹)', { exact: true }).fill('1000');
  await page.getByLabel('Friends', { exact: true }).fill('3');
  for (let index = 1; index <= 3; index++) await page.getByLabel('Friend ' + index, { exact: true }).fill(['Alex', 'Sam', 'Jo'][index - 1]);
  for (const [label, choice] of [['Paid from account', 'Bank'], ['Expense category for my share', 'Dining']]) {
    await page.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name: choice, exact: true }).click();
  }
  await page.getByRole('button', { name: 'Create split bill', exact: true }).click();
  await page.getByRole('link', { name: 'View Dinner together', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Back to entry' }).click();
  await page.getByRole('button', { name: 'Recent entries', exact: true }).click();
  await page.getByRole('button', { name: /Dinner together/ }).getByText('₹250', { exact: true }).waitFor();
  const friendBill = { ...bills[0], id: 'c0000000-0000-4000-8000-000000000001', name: 'Friend-paid dinner',
    payer: 'friend', payer_name: 'Sam', account_id: null, my_share: 200, my_transaction_id: null, payments: [],
    participants: [{ id: 'friend', name: 'Sam', share: 800, note: '', category_id: null }] };
  bills = [friendBill];
  await page.goto(origin + '/mobile?view=splits&bill=' + friendBill.id);
  await page.getByRole('button', { name: 'Waive amount', exact: true }).click();
  await waiver.getByLabel('Amount to waive (₹)', { exact: true }).fill('100');
  assert.equal(await waiver.getByRole('combobox').count(), 0, 'debt-only waivers do not ask for an expense category');
  await waiver.getByText('Clears this part of your debt. No expense or bank transaction is created.', { exact: true }).waitFor();
  if (process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'split-waiver-phone.png'), fullPage: true });
  await waiver.getByRole('button', { name: 'Confirm waiver', exact: true }).click();
  await page.locator('.split-bill-amount').getByText('₹100', { exact: true }).waitFor();
  assert.equal(bills[0].payments[0].transaction_id, null);
  await page.reload(); await page.getByText('₹100 waived', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

});
test('split bill periods filter before pagination and keep the selected view after opening details', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const { page } = await newPage(browser, [], undefined, undefined, { types: [], accounts: [], categories: [], links: [] });
  await page.clock.setFixedTime(new Date('2026-12-12T12:00:00'));
  const bills = [...Array.from({ length: 55 }, (_, index) => ({ name: 'December bill ' + index, date: '2026-12-12' })),
    { name: 'Yesterday dinner', date: '2026-12-11' }, { name: 'Monday lunch', date: '2026-12-07' },
    { name: 'Last month meal', date: '2026-11-30' }, { name: 'October dinner', date: '2026-10-31' },
    { name: 'January trip', date: '2026-01-15' }, { name: 'Prior year trip', date: '2025-12-31' }]
    .map((item, index) => ({ id: `b0000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      name: item.name, bill_date: item.date, payer: 'me', payer_name: null, total_amount: 100,
      my_share: 50, category_id: 'food', account_id: 'bank', my_transaction_id: 'linked', payments: [],
      participants: [{ id: 'friend', name: 'Alex', note: '', category_id: null, share: 50 }] }));
  for (let index = 0; index < 55; index++) bills[index].payments.push({ id: 'receipt-' + index,
    participant_id: 'friend', account_id: 'bank', amount: 2, paid_on: '2026-12-12', transaction_id: null, settlement_kind: 'payment' });
  bills[0].payments.push({ id: 'waived-0', participant_id: 'friend', account_id: 'bank', amount: 3,
    paid_on: '2026-12-12', paid_time: '18:00:00', transaction_id: 'expense-0', settlement_kind: 'waiver' });
  bills.find((bill) => bill.name === 'Last month meal').payments.push({ id: 'old-bill-receipt', participant_id: 'friend',
    account_id: 'bank', amount: 25, paid_on: '2026-12-10', transaction_id: null, settlement_kind: 'payment' });
  bills.push({ ...bills[0], id: 'c0000000-0000-4000-8000-000000000001', name: 'Friend-paid bill', payer: 'friend', payer_name: 'Sam',
    account_id: null, my_transaction_id: null, payments: [
      { id: 'outgoing', participant_id: null, account_id: 'bank', amount: 5, paid_on: '2026-12-12', transaction_id: 'expense-out', settlement_kind: 'payment' },
      { id: 'forgiven', participant_id: null, account_id: null, amount: 7, paid_on: '2026-12-12', transaction_id: null, settlement_kind: 'waiver' },
    ] });
  await page.route((url) => url.origin === api && url.pathname === '/rest/v1/rpc/get_split_bill_totals', (route) => {
    const input = route.request().postDataJSON();
    let received = 0, waived = 0;
    for (const bill of bills) for (const payment of bill.payments) {
      if ((input.p_from && payment.paid_on < input.p_from) || (input.p_to && payment.paid_on > input.p_to)
        || !bill.name.toLowerCase().includes(input.p_search.toLowerCase())) continue;
      if (payment.settlement_kind === 'waiver') waived += payment.amount;
      else if (bill.payer === 'me') received += payment.amount;
    }
    return route.fulfill({ json: { received, waived }, headers: { 'access-control-allow-origin': '*' } });
  });
  const reads = [];
  await page.route((url) => url.origin === api && url.pathname === '/rest/v1/split_bills', (route) => {
    const query = new URL(route.request().url()).searchParams;
    assert.equal(query.get('user_id'), 'eq.' + fixtureId);
    const headers = { 'access-control-allow-origin': '*' };
    if (query.has('id')) return route.fulfill({ json: bills.find((bill) => 'eq.' + bill.id === query.get('id')) ?? null, headers });
    reads.push(query);
    assert.equal(query.get('order'), 'bill_date.desc,id.desc');
    assert.equal(query.get('limit'), '50');
    const term = query.get('name')?.slice('ilike.%'.length, -1).toLowerCase() ?? '';
    const rows = bills.filter((bill) => query.getAll('bill_date').every((bound) => bound.startsWith('gte.')
      ? bill.bill_date >= bound.slice(4) : bill.bill_date <= bound.slice(4)) && bill.name.toLowerCase().includes(term))
      .sort((a, b) => b.bill_date.localeCompare(a.bill_date) || b.id.localeCompare(a.id));
    const offset = Number(query.get('offset') ?? 0);
    return route.fulfill({ json: rows.slice(offset, offset + 50), headers });
  });
  await page.goto(origin + '/transactions/splits'); await signIn(page);
  const controls = page.locator('.split-period-controls');
  const list = page.locator('.split-bill-list');
  const pick = (label) => controls.getByRole('button', { name: label, exact: true }).click();
  const totals = page.locator('.split-totals');
  const assertTotals = async (received, waived) => {
    await totals.locator('.metric-card').filter({ hasText: 'Total received' }).getByText(received, { exact: true }).waitFor();
    await totals.locator('.metric-card').filter({ hasText: 'Total waived off' }).getByText(waived, { exact: true }).waitFor();
  };
  await list.getByRole('link').first().waitFor();
  assert.deepEqual(await controls.locator('.analytics-tabs button').allTextContents(), ['Daily','Weekly','Monthly','Yearly','All time','Custom']);
  assert.deepEqual(reads.at(-1).getAll('bill_date'), ['gte.2026-12-01', 'lte.2026-12-12']);
  await assertTotals('₹135', '₹10');
  assert.equal(await controls.getByRole('button', { name: 'Next', exact: true }).isDisabled(), true);
  await pick('Previous'); await list.getByText('Last month meal', { exact: true }).waitFor();
  assert.deepEqual(reads.at(-1).getAll('bill_date'), ['gte.2026-11-01', 'lte.2026-11-30']);
  await assertTotals('₹0', '₹0');
  await pick('Next'); await list.getByRole('link').first().waitFor();
  await pick('Daily'); await list.getByRole('link').first().waitFor();
  await assertTotals('₹110', '₹10');
  await pick('Previous'); await list.getByText('Yesterday dinner', { exact: true }).waitFor();
  await assertTotals('₹0', '₹0');
  await pick('Next'); await list.getByRole('link').first().waitFor();
  await pick('Weekly'); await list.getByRole('link').first().waitFor();
  await pick('Previous'); await list.getByText('Last month meal', { exact: true }).waitFor();
  assert.deepEqual(reads.at(-1).getAll('bill_date'), ['gte.2026-11-30', 'lte.2026-12-06']);
  await pick('Yearly'); await list.getByRole('link').first().waitFor();
  await pick('Previous'); await list.getByText('Prior year trip', { exact: true }).waitFor();
  assert.deepEqual(reads.at(-1).getAll('bill_date'), ['gte.2025-01-01', 'lte.2025-12-31']);
  await pick('Custom');
  const fromPicker = controls.locator('.date-picker').filter({ has: page.getByText('From', { exact: true }) });
  await fromPicker.getByRole('button').click();
  await page.getByRole('dialog', { name: 'From calendar' }).getByRole('button', { name: 'Today', exact: true }).click();
  await list.getByRole('link').first().waitFor();
  assert.deepEqual(reads.at(-1).getAll('bill_date'), ['gte.2026-12-12', 'lte.2026-12-12']);
  await fromPicker.getByRole('button').click();
  await page.getByRole('dialog', { name: 'From calendar' }).getByRole('button', { name: 'Clear', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Choose both dates in a valid range.' }).waitFor();
  await pick('All time'); await list.getByRole('link').first().waitFor();
  assert.deepEqual(reads.at(-1).getAll('bill_date'), []);
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await list.getByText('October dinner', { exact: true }).waitFor();
  await assertTotals('₹135', '₹10');
  await controls.getByRole('searchbox', { name: 'Search split bills' }).fill('October dinner');
  await list.getByText('October dinner', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Previous page', exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await list.getByRole('link').count(), 1);
  await assertTotals('₹0', '₹0');
  assert.equal(reads.at(-1).get('offset'), '0');
  await list.getByRole('link', { name: 'View October dinner', exact: true }).click();
  await page.locator('.split-bill-page').waitFor();
  await page.getByRole('link', { name: 'Back to bills', exact: true }).click();
  await list.getByText('October dinner', { exact: true }).waitFor();
  await page.reload(); await list.getByText('October dinner', { exact: true }).waitFor();
  assert.equal(await controls.getByRole('searchbox').inputValue(), 'October dinner');
  if (process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'split-periods-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(origin + '/mobile?view=splits');
  await list.getByRole('link').first().waitFor();
  await controls.getByRole('button', { name: 'Weekly', exact: true }).click();
  await controls.getByRole('button', { name: 'Previous', exact: true }).click();
  await list.getByText('Last month meal', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'split-periods-phone.png'), fullPage: true });
});

async function openFinancePage(page, name) {
  const sidebar = page.locator('.sidebar');
  const expand = sidebar.getByRole('button', { name: 'Expand Personal Financing', exact: true });
  if (await expand.isVisible()) await expand.click();
  await sidebar.locator('#finance-navigation').getByRole('link', { name, exact: true }).click();
}
async function signIn(page, email = user.email, reopenPage = true) {
  const requestedUrl = page.url();
  await page.getByLabel('Email address', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('fixture-password-do-not-use');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  if (email === 'limited@example.test') return;
  await page.waitForURL((url) => url.pathname === '/');
  if (reopenPage && new URL(requestedUrl).pathname !== '/') await page.goto(requestedUrl);
}

test('Pending transactions combines sources and saves, settles and corrects manual amounts', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const finance = {
    types: ['expense','income'].map(kind => ({ id: kind, kind, is_standard: true })),
    accounts: [{ id: 'bank', name: 'Bank', opening_balance: 1000, opening_balance_date: '2026-01-01', is_liability: false, is_active: true, deleted_at: null }],
    categories: [{ id: 'shared', name: 'Shared expenses', is_active: true, deleted_at: null }],
    links: ['expense','income'].map(kind => ({ category_id: 'shared', transaction_type_id: kind })),
  };
  const { page } = await newPage(browser, [], undefined, undefined, finance);
  let manual = null;
  let reject = true;
  const base = { original_amount: 200, outstanding: 200, recorded_on: '2026-12-01', due_on: null, payments: [] };
  const splitId = 'b0000000-0000-4000-8000-000000000001';
  const memberId = 'b0000000-0000-4000-8000-000000000002';
  const automatic = [
    { ...base, id:'split:'+memberId,source_id:splitId,source:'split',direction:'receive',person:'Jo',description:'Dinner together' },
    { ...base, id:'ipo:1',source_id:'ipo1',source:'ipo',direction:'receive',person:'Pat',description:'Example IPO' },
    { ...base, id:'split:2',source_id:'split2',source:'split',direction:'pay',person:'Sam',description:'Trip tickets' },
  ];
  await page.route((url) => url.origin === api && /\/rpc\/(get_pending_transactions|save_pending_transaction|record_pending_payment|undo_pending_payment|delete_pending_transaction)$/.test(url.pathname), async route => {
    if(route.request().method()!=='POST') return route.fallback();
    const input=route.request().postDataJSON(), name=new URL(route.request().url()).pathname.split('/').at(-1);
    const json=(data,status=200)=>route.fulfill({status,json:data,headers:{'access-control-allow-origin':'*'}});
    if(name==='get_pending_transactions') {
      const rows=[...automatic,...manual?[manual]:[]].filter(row=>(input.p_direction==='all'||row.direction===input.p_direction)
        && (row.outstanding>0||input.p_include_settled) && (row.person+' '+row.description).toLowerCase().includes(input.p_search.toLowerCase()));
      return json({rows,total:rows.length,receive:rows.filter(row=>row.direction==='receive').reduce((sum,row)=>sum+row.outstanding,0),
        pay:rows.filter(row=>row.direction==='pay').reduce((sum,row)=>sum+row.outstanding,0)});
    }
    if(reject) return json({code:'42501',message:'Rejected'},403);
    if(name==='save_pending_transaction') {
      manual={...base,id:'manual:'+input.p_request_id,source_id:input.p_id??input.p_request_id,source:'manual',direction:input.p_direction,
        person:input.p_person,description:input.p_description,original_amount:input.p_amount,outstanding:input.p_amount,
        recorded_on:input.p_recorded_on,due_on:input.p_due_on,payments:[]};
      return json(manual.source_id);
    }
    if(name==='record_pending_payment') {
      assert.equal(input.p_account_id,'bank'); assert.equal(input.p_category_id,'shared');
      manual.outstanding-=input.p_amount;
      manual.payments.push({id:input.p_id,amount:input.p_amount,paid_on:input.p_paid_on,transaction_id:'linked-payment'});
      return json(input.p_id);
    }
    if(name==='undo_pending_payment') { manual.outstanding+=manual.payments[0].amount;manual.payments=[]; }
    if(name==='delete_pending_transaction') manual=null;
    return json(null);
  });
  await page.route((url) => url.origin === api && url.pathname === '/rest/v1/split_bills', async (route) => {
    const url = new URL(route.request().url());
    assert.equal(url.searchParams.get('user_id'), 'eq.' + fixtureId);
    assert.equal(url.searchParams.get('id'), 'eq.' + splitId);
    return route.fulfill({ json: { id: splitId, name: 'Dinner together', bill_date: base.recorded_on,
      payer: 'me', payer_name: null, total_amount: 400, my_share: 200, category_id: 'shared', account_id: 'bank',
      my_transaction_id: 'linked', participants: [{ id: memberId, name: 'Jo', share: 200, note: '', category_id: null }], payments: [] },
      headers: { 'access-control-allow-origin': '*' } });
  });
  await page.route((url) => url.origin === api && url.pathname === '/rest/v1/rpc/get_ipo_portfolio', (route) => route.fulfill({
    json: { applications: [{ id: 'ipo1', company_id: 'company1', company: 'Example IPO', holder: 'Pat', demat: 'Demat',
      application_date: '2026-12-01', allotment_date: '2026-12-02', listing_date: '2026-12-03', issue_price: 200, amount: 200,
      lot_size: 1, lots: 1, not_allotted: true, friend_funds_outstanding: 200 }], demat_accounts: [] },
    headers: { 'access-control-allow-origin': '*' },
  }));
  await page.goto(origin+'/pending-transactions'); await signIn(page);
  await page.getByText('Dinner together',{exact:true}).waitFor();
  await page.getByText('Example IPO',{exact:true}).waitFor();
  await page.getByText('Trip tickets',{exact:true}).waitFor();
  await page.getByRole('button', { name: 'View details for Jo · Dinner together', exact: true }).click();
  let details = page.getByRole('dialog', { name: 'Pending transaction details', exact: true });
  await details.getByText('Full bill', { exact: true }).waitFor();
  await details.getByText('₹400', { exact: true }).waitFor();
  await details.getByRole('link', { name: 'Open split bill', exact: true }).click();
  await page.waitForURL('**/transactions/splits/' + splitId);
  await page.getByText('Repayments', { exact: true }).waitFor();
  await openFinancePage(page, 'Pending transactions');
  await page.getByRole('button', { name: 'View details for Pat · Example IPO', exact: true }).click();
  details = page.getByRole('dialog', { name: 'Pending transaction details', exact: true });
  await details.getByText('Result recorded on', { exact: true }).waitFor();
  await details.getByRole('link', { name: 'Open IPO details', exact: true }).click();
  await page.waitForURL('**/investments/ipo?application=ipo1');
  await page.getByRole('button', { name: 'Back to list', exact: true }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'Back to list', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Back to list', exact: true }).click();
  assert.equal(new URL(page.url()).searchParams.has('application'), false);
  await openFinancePage(page, 'Pending transactions');
  await page.getByRole('button',{name:'Add pending amount',exact:true}).click();
  let form=page.getByRole('dialog',{name:'Add pending amount',exact:true});
  await form.getByLabel('Person',{exact:true}).fill('Alex');
  await form.getByLabel('Description',{exact:true}).fill('Weekend outing');
  await form.getByLabel('Amount (₹)',{exact:true}).fill('500');
  await form.getByRole('button',{name:'Save pending amount'}).click();
  await form.getByRole('alert').waitFor(); assert.equal(manual,null);
  reject=false; await form.getByRole('button',{name:'Save pending amount'}).click();
  await page.getByText('Weekend outing',{exact:true}).waitFor();
  await page.reload(); await page.getByText('Weekend outing',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Edit pending amount for Alex'}).click();
  form=page.getByRole('dialog',{name:'Edit pending amount',exact:true});
  await form.getByLabel('Description',{exact:true}).fill('Weekend outing corrected');
  await form.getByRole('button',{name:'Save pending amount'}).click();
  await page.getByRole('button', { name: 'View details for Alex · Weekend outing corrected', exact: true }).click();
  details = page.getByRole('dialog', { name: 'Pending transaction details', exact: true });
  await details.getByText('Original amount', { exact: true }).waitFor();
  await details.getByText('No payments recorded yet.', { exact: true }).waitFor();
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  const row=page.locator('.pending-row').filter({hasText:'Alex'});
  await row.getByRole('button',{name:'Record payment',exact:true}).click();
  form=page.getByRole('dialog',{name:'Record money received',exact:true});
  await form.getByLabel('Amount (₹)',{exact:true}).fill('100');
  for(const [label,choice] of [['Account','Bank'],['Category','Shared expenses']]) {
    await form.getByRole('combobox',{name:label,exact:true}).click();await page.getByRole('option',{name:choice,exact:true}).click();
  }
  await form.getByRole('button',{name:'Record payment',exact:true}).click();
  await row.getByText('₹400',{exact:true}).waitFor();
  assert.equal(await row.getByRole('button',{name:'Edit pending amount for Alex'}).isDisabled(),true);
  await page.reload();await row.getByText('₹400',{exact:true}).waitFor();
  if(process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({path:join(process.env.FINANCE_UI_PREVIEW_DIR,'pending-transactions-desktop.png'),fullPage:true});
  await page.setViewportSize({width:375,height:812});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  if(process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({path:join(process.env.FINANCE_UI_PREVIEW_DIR,'pending-transactions-phone.png'),fullPage:true});
  await row.getByRole('button', { name: 'View details for Alex · Weekend outing corrected', exact: true }).click();
  details = page.getByRole('dialog', { name: 'Pending transaction details', exact: true });
  await details.getByText('₹100', { exact: true }).first().waitFor();
  if (process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'pending-details-phone.png'), fullPage: true });
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  await row.getByText('Payment history (1)',{exact:true}).click();
  page.on('dialog',dialog=>dialog.accept());
  await row.getByRole('button',{name:'Undo payment ₹100'}).click();
  await row.getByText('₹500',{exact:true}).waitFor();
  await row.getByRole('button',{name:'Delete pending amount for Alex'}).click();
  await page.getByRole('searchbox',{name:'Search pending transactions'}).fill('Alex');
  await page.getByText('Nothing pending here',{exact:true}).waitFor();
});

test('every successful sign-in opens Dashboard', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const { page } = await newPage(browser);
  for (const path of ['/transactions', '/analytics', '/mobile']) {
    await page.goto(origin + path);
    await waitForHeading(page, 'Welcome back');
    await signIn(page, user.email, false);
    await waitForHeading(page, 'Dashboard');
    assert.equal(new URL(page.url()).pathname, '/');
    const collapse = page.getByRole('button', { name: 'Collapse Personal Financing', exact: true });
    assert.equal(await collapse.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#finance-navigation').isVisible(), true);
    assert.deepEqual(await page.locator('#finance-navigation a').allTextContents(),
      ['Dashboard', 'Transactions', 'Split bills', 'Analysis', 'Accounts', 'Savings', 'Pending transactions', 'Categories', 'Recurring']);
    await openFinancePage(page, 'Transactions');
    await waitForHeading(page, 'Transactions');
    await page.reload();
    await waitForHeading(page, 'Transactions');
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await waitForHeading(page, 'Welcome back');
  }
});

test('finance pages show recent records while waiting for the next authorized read', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const { page, rpcCalls } = await newPage(browser);
  const isLedgerUrl = (url) => url.origin === api && url.pathname === '/rest/v1/rpc/get_finance_transaction_page';
  await page.goto(origin + '/');
  await signIn(page);
  await page.getByText('Received this month').waitFor();
  assert.equal(rpcCalls.filter((name) => name === 'get_finance_transaction_page').length, 1);

  const releaseResponse = Promise.withResolvers();
  const holdResponse = async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    assert.equal(route.request().headers().authorization, 'Bearer ' + model.access_token);
    await releaseResponse.promise;
    await route.fulfill({
      json: [{ ...transaction, name: 'Updated by the server' }],
      headers: {
        'access-control-allow-origin': '*',
        'access-control-expose-headers': 'content-range',
        'content-range': '0-0/1',
      },
    });
  };
  await page.route(isLedgerUrl, holdResponse);
  try {
    await Promise.all([
      page.waitForRequest((request) => request.method() === 'POST' && isLedgerUrl(new URL(request.url())), { timeout: 5000 }),
      openFinancePage(page, 'Transactions'),
    ]);
    await page.getByRole('row').filter({ hasText: transaction.name }).waitFor({ timeout: 5000 });
  } finally {
    releaseResponse.resolve();
  }
  await page.getByRole('row').filter({ hasText: 'Updated by the server' }).waitFor();
  assert.equal(await page.getByRole('row').filter({ hasText: transaction.name }).count(), 0);

  await page.unroute(isLedgerUrl, holdResponse);
  await page.route(isLedgerUrl, (route) => route.request().method() !== 'POST' ? route.fallback() : route.fulfill({
    status: 403, json: { code: '42501', message: 'Fixture rejected access' },
    headers: { 'access-control-allow-origin': '*' },
  }));
  await openFinancePage(page, 'Dashboard');
  await waitForHeading(page, 'We could not load your records');
  assert.equal(await page.getByText('Received this month').count(), 0);
  await openFinancePage(page, 'Transactions');
  await waitForHeading(page, 'We could not load your records');
  assert.equal(await page.getByRole('row').filter({ hasText: 'Updated by the server' }).count(), 0);
});

test('the installed phone app opens entry first, saves a transaction, and restores balance preferences', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const bank = 'ad0ca3d3-3319-418a-b769-293c9ea746bc';
  const cash = 'a0ec5199-b248-4149-a126-94f4e221f0ca';
  const finance = {
    types: ['expense', 'income', 'transfer'].map((kind) => ({ id: kind, kind, is_standard: true })),
    accounts: [[bank, 'Bank'], [cash, 'Cash']].map(([id, name]) => ({
      id, name, is_liability: false, opening_balance: 0, opening_balance_date: '2026-01-01', is_active: true, deleted_at: null,
    })),
    categories: [{ id: 'food', name: 'Groceries', is_active: true, deleted_at: null }],
    links: [{ category_id: 'food', transaction_type_id: 'expense' }],
  };
  const { page, rpcPaths } = await newPage(browser, [], undefined, undefined, finance);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { value: true }); });
  let posted;
  let updated = 0;
  let balanceReads = 0;
  const insertIds = [];
  let preferences = { layout: 'list', accounts: null, selected_accounts: null, filter_enabled: false };
  await page.route((url) => url.origin === api && (
    /\/rpc\/(get_finance_scope|get_finance_rows|finance_phone_balance_preferences)$/.test(url.pathname)
    || url.pathname === '/rest/v1/transactions'
  ), (route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const json = (value, status = 200) => route.fulfill({ status, json: value, headers: { 'access-control-allow-origin': '*' } });
    if (method === 'GET' && url.pathname === '/rest/v1/transactions' && url.searchParams.get('id') === 'eq.' + posted?.id) {
      return json([{ id: posted.id }]);
    }
    if (method !== 'POST' && method !== 'PATCH') return route.fallback();
    const input = request.postDataJSON();
    const name = url.pathname.split('/').at(-1);
    if (name === 'get_finance_scope') {
      assert.equal(input.p_scope, 'ledger');
      balanceReads += 1;
      return json({ version: 1, accounts: { [bank]: { balance: 1200, usage: 0, ipo_committed: 200 }, [cash]: { balance: 70, usage: 1 } } });
    }
    if (name === 'finance_phone_balance_preferences') {
      if (input.p_layout) preferences = {
        layout: input.p_layout, accounts: input.p_filter_enabled ? input.p_accounts : null,
        selected_accounts: input.p_accounts, filter_enabled: input.p_filter_enabled,
      };
      return json(preferences);
    }
    if (name === 'get_finance_rows') {
      assert.equal(input.p_limit, 20);
      assert.equal(input.p_totals, false);
      return json({ rows: posted ? [posted] : [] });
    }
    if (method === 'POST') {
      insertIds.push(input.id);
      if (insertIds.length === 1) return json({ code: '42501', message: 'Fixture denied write' }, 403);
      if (posted) return json({ code: '23505', message: 'Fixture duplicate ID' }, 409);
    }
    posted = { id: input.id ?? posted?.id, name: input.name, kind: 'expense', source: 'manual', category_id: 'food',
      category_name: 'Groceries', account_id: input.account_id, account_name: 'Cash', amount: input.amount,
      date: input.transaction_date, time: input.transaction_time, to_account_id: null, to_account_name: null };
    if (method === 'PATCH') updated += 1;
    return method === 'PATCH' ? json({ id: posted.id }) : json({ code: '08006', message: 'Fixture lost the response' }, 500);
  });

  const enterPassword = async () => {
    await page.getByLabel('Email address', { exact: true }).fill(user.email);
    await page.getByLabel('Password', { exact: true }).fill('fixture-password-do-not-use');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  };
  await page.goto(origin + '/mobile');
  await enterPassword();
  await waitForHeading(page, 'New Transaction');
  assert.equal(await page.getByRole('button', { name: 'Access codes' }).count(), 0);
  assert.equal(balanceReads, 0);
  assert.deepEqual(await page.getByRole('navigation', { name: 'Phone app' }).getByRole('button').allTextContents(),
    ['Personal Finance', 'Whiteboard', 'Investments', 'Habits', 'Athlete Hub']);
  assert.equal(await page.getByRole('button', { name: 'Expense', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: 'View balances' }).click();
  await page.getByText('₹1,070', { exact: true }).waitFor();
  await page.getByRole('button', { name: /Bank Account/ }).getByText('₹200 blocked for IPOs', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Grid', exact: true }).click();
  await page.locator('.phone-balance-items.cards').waitFor();
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Bank', exact: true }).uncheck();
  await page.waitForFunction(() => !document.querySelector('.phone-balance-controls')?.disabled);
  assert.deepEqual(preferences, { layout: 'cards', accounts: [cash], selected_accounts: [cash], filter_enabled: true });
  await page.getByRole('button', { name: 'Hide balances' }).click();
  assert.equal(await page.getByText('₹70', { exact: true }).count(), 0);
  await page.getByRole('button', { name: /Cash Account/ }).click();
  const account = page.getByRole('combobox', { name: 'Account', exact: true });
  await account.waitFor();
  assert.equal(await account.textContent(), 'Cash');
  await page.getByRole('combobox', { name: 'Category', exact: true }).click();
  await page.getByRole('option', { name: 'Groceries', exact: true }).click();
  await page.getByLabel('Description', { exact: true }).fill('Lunch');
  await page.getByLabel('Amount (₹)', { exact: true }).fill('30');
  await page.locator('.phone-date summary').click();
  await page.getByRole('button', { name: 'Time', exact: true }).click();
  const clock = page.getByRole('dialog', { name: 'Time picker', exact: true });
  await clock.getByRole('button', { name: 'Hour 06', exact: true }).click();
  await clock.getByLabel('Minute', { exact: true }).fill('23');
  await clock.getByRole('button', { name: 'PM', exact: true }).click();
  const bounds = await clock.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 375);
  await clock.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Save Transaction' }).click();
  await page.getByRole('alert').waitFor();
  assert.equal(posted, undefined);
  await page.getByRole('button', { name: 'Save Transaction' }).click();
  await page.getByRole('alert').waitFor();
  assert.equal(posted.amount, 30);
  assert.equal(posted.time, '18:23');
  await page.getByRole('button', { name: 'Save Transaction' }).click();
  await page.getByText('Transaction saved', { exact: true }).waitFor();
  assert.match(insertIds[0], /^[a-f0-9-]{36}$/);
  assert.deepEqual(insertIds, Array(3).fill(insertIds[0]));
  assert.equal(posted.account_id, cash);
  assert.equal(posted.amount, 30);
  await page.getByRole('button', { name: 'Recent entries' }).click();
  await page.getByRole('button', { name: /Lunch Cash/ }).click();
  await waitForHeading(page, 'Edit transaction');
  await page.getByLabel('Description', { exact: true }).fill('Lunch and tea');
  await page.locator('.phone-date summary').click();
  await page.getByRole('button', { name: 'Time', exact: true }).click();
  await clock.getByLabel('Hour', { exact: true }).fill('12');
  await clock.getByLabel('Minute', { exact: true }).fill('00');
  await clock.getByRole('button', { name: 'AM', exact: true }).click();
  await clock.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await page.getByText('Transaction saved', { exact: true }).waitFor();
  assert.equal(updated, 1);
  assert.equal(posted.name, 'Lunch and tea');
  assert.equal(posted.time, '00:00');
  await page.goto(origin + '/mobile');
  await waitForHeading(page, 'New Transaction');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await enterPassword();
  await waitForHeading(page, 'New Transaction');
  await page.getByRole('button', { name: 'View balances' }).click();
  await page.locator('.phone-balance-items.cards').waitFor();
  assert.equal(await page.locator('.phone-balance-items button').count(), 1);
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByText('₹1,070', { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.phone-balance-controls')?.disabled);
  assert.deepEqual(preferences, { layout: 'cards', accounts: null, selected_accounts: [cash], filter_enabled: false });
  await page.reload();
  await page.getByText('₹1,070', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.locator('.phone-total').getByText('₹70', { exact: true }).waitFor();
  assert.equal(await page.locator('.phone-balance-items button').count(), 1);
  assert.ok(!rpcPaths.some(([name]) => name === 'get_finance_transaction_page'));
  assert.ok(!rpcPaths.some(([name]) => /(?:pair_finance|activate_finance_phone|approve_finance_browser)/.test(name)));

  const { page: website } = await newPage(browser);
  await website.goto(origin);
  await signIn(website);
  await waitForHeading(website, 'Dashboard');
  await page.goto(origin + '/mobile');
  await waitForHeading(page, 'New Transaction');
  const webContext = website.context();
  await website.close();
  const reopened = await webContext.newPage();
  await reopened.goto(origin);
  await waitForHeading(reopened, 'Welcome back');
});

test('Settings verifies the current password and preserves the website session', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const { page } = await newPage(browser);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/settings');
  await signIn(page);
  const form = page.getByRole('region', { name: 'Change password' });
  await form.waitFor();
  const exports = page.getByRole('region', { name: 'Data exports' });
  await exports.waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Settings', exact: true }).count(), 1);
  const leftCard = await form.boundingBox();
  const rightCard = await exports.boundingBox();
  assert.ok(rightCard.x >= leftCard.x + leftCard.width && Math.abs(leftCard.y - rightCard.y) < 2);
  await page.getByRole('region', { name: 'Preferences' }).getByText('Indian rupee (₹)').waitFor();
  await page.getByRole('region', { name: 'Activity log' }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok((await exports.boundingBox()).y > (await form.boundingBox()).y);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  let attemptedChecks = 0;
  let writes = 0;
  let signedOutChecks = 0;
  const verificationSession = {
    ...model,
    access_token: b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({
      sub: user.id, session_id: 'b0000000-0000-4000-8000-000000000002', role: 'authenticated', exp: expires,
    }) + '.fixture',
    refresh_token: 'verification-fixture-refresh',
  };
  const current = 'fixture-correct-current';
  const next = 'Mint7!';
  let rejectWrite = true;
  await page.route((url) => url.origin === api && /\/auth\/v1\/(token|user|logout)$/.test(url.pathname), (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    if (method === 'OPTIONS') return route.fallback();
    const json = (value, status = 200) => route.fulfill({ json: value, status, headers: { 'access-control-allow-origin': '*' } });
    if (url.pathname.endsWith('/token') && method === 'POST') {
      attemptedChecks += 1;
      assert.equal(req.postDataJSON().email, user.email);
      return req.postDataJSON().password === current ? json(verificationSession)
        : json({ error_code: 'invalid_credentials', message: 'Fixture invalid credentials' }, 400);
    }
    if (url.pathname.endsWith('/user') && method === 'PUT') {
      writes += 1;
      assert.equal(req.headers().authorization, 'Bearer ' + model.access_token);
      const { password, current_password } = req.postDataJSON();
      assert.deepEqual({ password, current_password }, { password: next, current_password: current });
      return rejectWrite ? json({ msg: 'Fixture password update failed' }, 500) : json(user);
    }
    if (url.pathname.endsWith('/logout') && method === 'POST') {
      signedOutChecks += 1;
      assert.equal(url.searchParams.get('scope'), 'local');
      assert.equal(req.headers().authorization, 'Bearer ' + verificationSession.access_token);
      return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
    }
    return route.fallback();
  });

  const currentField = form.getByLabel('Current password', { exact: true });
  const newField = form.getByLabel('New password', { exact: true });
  const confirmation = form.getByLabel('Confirm new password', { exact: true });
  const submit = form.getByRole('button', { name: 'Update password' });
  await currentField.fill('fixture-wrong-password');
  await newField.fill('Mint!!');
  await confirmation.fill('Mint!!');
  await submit.click();
  await form.getByRole('alert').filter({ hasText: 'does not meet the requirements' }).waitFor();
  assert.equal(attemptedChecks, 0);

  await newField.fill(next);
  await confirmation.fill('different-confirmation');
  await submit.click();
  await form.getByText('Your new passwords do not match.').waitFor();
  assert.equal(attemptedChecks, 0);

  await confirmation.fill(next);
  await submit.click();
  await form.getByText('Your current password is incorrect.').waitFor();
  assert.equal(writes, 0);

  await currentField.fill(current);
  await submit.click();
  await form.getByRole('alert').filter({ hasText: 'We could not change your password.' }).waitFor();
  assert.equal(await form.getByText('Password changed.', { exact: true }).count(), 0);
  assert.equal(await currentField.inputValue(), current);
  rejectWrite = false;
  await submit.click();
  await form.getByText('Password changed.').waitFor();
  assert.equal(writes, 2);
  assert.equal(signedOutChecks, 2);
  assert.equal(await newField.inputValue(), '');
  await page.reload();
  await form.waitFor();
});

test('large ledgers load summaries and one page of rows through the browser', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const { page, rpcCalls } = await newPage(browser);
  const total = 100_000;
  const date = new Intl.DateTimeFormat('sv-SE').format(new Date());
  const monthStart = date.slice(0, 7) + '-01';
  const row = (number, name = 'Transaction ' + number) => ({
    id: 'ledger-' + number, name, amount: 2, kind: 'income', source: 'manual', date, time: null,
    account_id: fixtureId, account_name: 'Test account', category_id: null, category_name: null,
    to_account_id: null, to_account_name: null, recurring_entry_id: null, investment_id: null,
  });
  const pageRequests = [];
  let rejectNextHistoryPage = true;
  await page.route(/\/rest\/v1\/rpc\/get_finance_(scope|dashboard|rows|facets|analysis)$/, (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fallback();
    assert.equal(request.headers().authorization, 'Bearer ' + model.access_token);
    const input = request.postDataJSON();
    const endpoint = new URL(request.url()).pathname.split('_').at(-1);
    let data;
    if (endpoint === 'dashboard' || endpoint === 'scope') {
      if (endpoint === 'dashboard') assert.deepEqual(input, { p_month: monthStart, p_through: date });
      data = { version: 1, dashboard: { income: 100, expense: 32, flows: [], categories: [], recent: [row(1)] } };
    } else if (endpoint === 'facets') {
      data = { from: date, to: date, facets: [row(1)] };
    } else if (endpoint === 'analysis') {
      assert.equal(input.p_filters.from, monthStart);
      assert.equal(input.p_filters.to, date);
      data = { income: 100, expense: 32, total, savingsDeposits: 0, largestIncome: { name: row(1).name, amount: 2 },
        largestExpense: null, groups: [], balances: {}, previous: null, trend: [row(1)],
        rows: Array.from({ length: 25 }, (_, index) => row(index + 1)) };
      if (input.p_filters.search) {
        assert.equal(input.p_filters.search, 'Test account');
        Object.assign(data, { total: 26, income: 52, expense: 0, trend: [row(1)] });
      }
    } else {
      pageRequests.push(input);
      assert.equal(input.p_limit, 25);
      if (input.p_history_search && input.p_offset === 25 && rejectNextHistoryPage) {
        rejectNextHistoryPage = false;
        return route.fulfill({ status: 500, json: { code: 'XX000', message: 'Failed history page' }, headers: { 'access-control-allow-origin': '*' } });
      }
      const search = input.p_filters.search;
      if (input.p_savings) {
        assert.equal(search, 'Test account');
        assert.equal(input.p_offset, 25);
        data = { rows: [row(total, 'Matching transaction on page two')] };
      } else {
        assert.ok(search === '' || search === undefined || search === 'older deposit');
        data = search ? { total: 1, rows: [row(total, search)] } : {
          total, rows: Array.from({ length: 25 }, (_, index) => row(input.p_offset + index + 1)),
        };
      }
      Object.assign(data, { hasAny: true, income: total * 2, expense: 0 });
    }
    return route.fulfill({ json: data, headers: { 'access-control-allow-origin': '*' } });
  });

  await page.goto(origin + '/');
  await signIn(page);
  const metrics = () => page.locator('.metric-card');
  await metrics().filter({ hasText: 'Received this month' }).getByText('₹100', { exact: true }).waitFor();
  await metrics().filter({ hasText: 'Spent this month' }).getByText('₹32', { exact: true }).waitFor();
  await page.getByText('Transaction 1', { exact: true }).waitFor();
  await openFinancePage(page, 'Transactions');
  const historyProgress = page.getByText('Showing 25 of 100000', { exact: true });
  await historyProgress.waitFor();
  assert.equal(await page.getByRole('row').filter({ hasText: /Transaction \d+/ }).count(), 25);
  await historyProgress.scrollIntoViewIfNeeded();
  await page.getByRole('alert').filter({ hasText: 'Could not load your records' }).waitFor();
  assert.equal(await page.getByRole('row').filter({ hasText: /Transaction \d+/ }).count(), 25);
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await page.getByText('Showing 50 of 100000', { exact: true }).waitFor();
  assert.equal(await page.getByRole('row').filter({ hasText: /Transaction \d+/ }).count(), 50);
  assert.equal(await page.getByRole('button', { name: 'Edit Transaction 26', exact: true }).count(), 1);
  await page.getByRole('textbox', { name: 'Search transactions' }).fill('older deposit');
  await page.getByText('older deposit', { exact: true }).waitFor();
  assert.equal(await page.getByText('Transaction 1', { exact: true }).count(), 0);
  assert.deepEqual(pageRequests.map(({ p_offset, p_totals }) => [p_offset, p_totals]), [[0, true], [25, false], [25, false], [0, true]]);
  await openFinancePage(page, 'Analysis');
  await page.getByText('100000 transactions in your filtered view').waitFor();
  await metrics().filter({ has: page.getByText('Income', { exact: true }) }).getByText('₹100', { exact: true }).waitFor();
  await metrics().filter({ has: page.getByText('Expenses', { exact: true }) }).getByText('₹32', { exact: true }).waitFor();
  await page.getByRole('searchbox', { name: 'Search transactions' }).fill('  Test account  ');
  await page.getByText('26 transactions in your filtered view').waitFor();
  await metrics().filter({ has: page.getByText('Income', { exact: true }) }).getByText('₹52', { exact: true }).waitFor();
  await page.getByText('Showing 25 of 26', { exact: true }).scrollIntoViewIfNeeded();
  await page.getByText('Matching transaction on page two', { exact: true }).waitFor();
  assert.ok(pageRequests.some(({ p_filters, p_offset }) => p_filters.search === 'Test account' && p_offset === 25));
  await page.getByRole('searchbox', { name: 'Search transactions' }).clear();
  await page.getByText('100000 transactions in your filtered view').waitFor();
  assert.equal(rpcCalls.includes('get_finance_transaction_page'), false);
});

test('sidebar sections open on entry and expand independently from other pages', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const { page, rpcPaths } = await newPage(browser);
  await page.goto(origin + '/transactions');
  await signIn(page);
  await waitForHeading(page, 'Transactions');
  const sidebar = page.locator('.sidebar');
  const financePages = sidebar.locator('#finance-navigation');
  const habitPages = sidebar.locator('#habit-navigation');
  const financeRibbon = page.getByRole('navigation', { name: 'Personal Financing pages', exact: true });
  await financePages.waitFor();
  assert.deepEqual(await financeRibbon.getByRole('link').allTextContents(), await financePages.getByRole('link').allTextContents());
  assert.equal(await habitPages.isVisible(), false);
  await sidebar.getByRole('button', { name: 'Expand Habit Tracker', exact: true }).click();
  await habitPages.waitFor();
  assert.equal(new URL(page.url()).pathname, '/transactions');
  assert.equal(await financePages.isVisible(), true);
  await sidebar.getByRole('button', { name: 'Expand Investments', exact: true }).click();
  await sidebar.getByRole('button', { name: 'Expand Athlete Hub', exact: true }).click();
  for (const id of ['#finance-navigation', '#investment-navigation', '#athlete-navigation', '#habit-navigation']) {
    assert.equal(await sidebar.locator(id).isVisible(), true, id);
  }
  await sidebar.getByRole('button', { name: 'Collapse Habit Tracker', exact: true }).click();
  assert.equal(await habitPages.isVisible(), false);
  assert.equal(await financePages.isVisible(), true);
  assert.equal(await sidebar.locator('#investment-navigation').isVisible(), true);
  assert.equal(await sidebar.locator('#athlete-navigation').isVisible(), true);
  await sidebar.getByRole('link', { name: 'Personal Financing', exact: true }).click();
  await waitForHeading(page, 'Dashboard');
  assert.equal(await page.locator('#finance-navigation').isVisible(), true);
  await financeRibbon.getByRole('link', { name: 'Analysis', exact: true }).click();
  await waitForHeading(page, 'Analysis');
  for (const menu of [financeRibbon, financePages]) {
    assert.equal(await menu.getByRole('link', { name: 'Analysis', exact: true }).getAttribute('aria-current'), 'page');
    assert.equal(await menu.getByRole('link', { name: 'Savings goals', exact: true }).count(), 0);
  }
  await sidebar.getByRole('button', { name: 'Collapse Personal Financing', exact: true }).click();
  assert.equal(await financePages.isVisible(), false);
  await sidebar.getByRole('link', { name: 'Habit Tracker', exact: true }).click();
  await waitForHeading(page, 'Habit Tracker');
  await habitPages.waitFor();
  assert.equal(await financePages.isVisible(), false);
  assert.equal(await sidebar.locator('#investment-navigation').isVisible(), false);
  assert.equal(await sidebar.locator('#athlete-navigation').isVisible(), false);
  assert.equal(await financeRibbon.isVisible(), false);
  await sidebar.getByRole('button', { name: 'Collapse Habit Tracker', exact: true }).click();
  assert.equal(await habitPages.isVisible(), false);
  await page.goBack();
  await financePages.waitFor();
  assert.equal(await habitPages.isVisible(), false);
  await page.goForward();
  await habitPages.waitFor();
  assert.equal(await financePages.isVisible(), false);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.deepEqual(await page.locator('.mobile-nav a').allTextContents(), ['Dashboard', 'Personal Financing', 'Investments', 'Athlete Hub', 'Habits']);
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  await habitPages.waitFor();
  assert.equal(await financePages.isVisible(), false);
  await sidebar.getByRole('button', { name: 'Expand Personal Financing', exact: true }).click();
  await financePages.waitFor();
  assert.equal(new URL(page.url()).pathname, '/habits');
  assert.equal(await habitPages.isVisible(), true);
  await openFinancePage(page, 'Accounts');
  await waitForHeading(page, 'Accounts');
  assert.equal(await financeRibbon.getByRole('link', { name: 'Accounts', exact: true }).getAttribute('aria-current'), 'page');
  assert.equal(await sidebar.isVisible(), false);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator('.mobile-nav').getByRole('link', { name: 'Dashboard', exact: true }).click();
  await page.getByRole('heading', { name: 'This feature is yet to come.', exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/dashboard');
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  assert.equal(await financePages.isVisible(), false);
  assert.equal(await habitPages.isVisible(), false);
  assert.equal(await sidebar.getByRole('button', { name: 'Expand Personal Financing', exact: true }).isVisible(), true);
  assert.equal(await sidebar.getByRole('button', { name: 'Expand Habit Tracker', exact: true }).isVisible(), true);
  await page.reload();
  await page.getByRole('heading', { name: 'This feature is yet to come.', exact: true }).waitFor();
  assert.ok(!rpcPaths.some(([name, path]) => path === '/dashboard' && name === 'get_finance_transaction_page'));
  await page.goto(origin + '/goals');
  await page.waitForURL(origin + '/savings');
  await waitForHeading(page, 'Savings');
});

test('administrator manages users and views only transaction and category counts', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const { page, rpcCalls } = await newPage(browser);
  const otherId = 'a0000000-0000-4000-8000-000000000002';
  let suspended = false;
  let deleted = false;
  let rejectWrite = true;
  await page.route('**/rest/v1/rpc/*', async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1);
    const json = (data, status = 200) => route.fulfill({ status, json: data, headers: { 'access-control-allow-origin': '*' } });
    if (name === 'get_current_finance_profile') return json([{ id: fixtureId, email: user.email, first_name: 'Admin', last_name: 'User', is_admin: true }]);
    if (name === 'list_platform_users') return json([
      { id: fixtureId, email: user.email, is_suspended: false, deleted_at: null },
      ...deleted ? [] : [{ id: otherId, email: 'member@example.test', is_suspended: suspended, deleted_at: null }],
    ]);
    if (name === 'platform_habit_counts') {
      assert.equal(route.request().headers()['content-profile'],'habit_tracker');
      return json([{user_id:fixtureId,habit_count:0},{user_id:otherId,habit_count:4}]);
    }
    if (name === 'list_platform_user_counts') return json([{ user_id: fixtureId, transaction_count: 0, category_count: 0, last_login_at: null }, { user_id: otherId, transaction_count: 17, category_count: 4,
      last_login_at: '2026-11-29T10:00:00Z' }]);
    if (name === 'set_platform_user_suspension' || name === 'delete_platform_user') {
      assert.equal(route.request().postDataJSON().p_user_id, otherId);
      if (rejectWrite) return json({ message: 'Fixture rejected update' }, 403);
      if (name === 'delete_platform_user') deleted = true;
      else suspended = route.request().postDataJSON().p_suspended;
      return json(null);
    }
    return route.fallback();
  });
  await page.goto(origin + '/transactions');
  await signIn(page);
  await waitForHeading(page, 'Users');
  await page.getByRole('button', { name: 'Suspend', exact: true }).click();
  await page.getByRole('alert').waitFor();
  assert.equal(suspended, false);
  rejectWrite = false;
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.getByRole('button', { name: 'Suspend', exact: true }).click();
  await page.getByRole('button', { name: 'Reactivate', exact: true }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'Reactivate', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Analysis', exact: true }).click();
  await waitForHeading(page, 'Analysis');
  assert.equal(await page.getByText('17', { exact: true }).count(), 2);
  const member = page.locator('.admin-user-row').filter({ hasText: 'member@example.test' });
  assert.equal(await member.locator('.admin-user-counts > span').filter({hasText:'Habits'}).getByText('4',{exact:true}).count(),1);
  assert.equal(await page.locator('.metric-card').filter({hasText:'Habits'}).getByText('4',{exact:true}).count(),1);
  assert.equal(await member.locator('time').nth(0).getAttribute('datetime'), '2026-11-29T10:00:00Z');
  assert.equal(await member.locator('time').count(), 1);
  assert.match(await member.locator('time').nth(0).textContent(), /3:30 pm IST$/i);
  assert.equal(await page.getByText('Last activity', { exact: true }).count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(await page.locator('.admin-user-row').filter({ hasText: user.email }).getByText('Not recorded', { exact: true }).count(), 1);
  await page.setViewportSize({ width: 1280, height: 720 });
  assert.ok(!rpcCalls.includes('get_finance_transaction_page'));
  await page.getByRole('button', { name: 'Users', exact: true }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByLabel('Email address', { exact: true }).fill('member@example.test');
  await page.getByRole('button', { name: 'Delete user permanently' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.reload();
  await waitForHeading(page, 'Users');
  assert.equal(await page.getByText('member@example.test', { exact: true }).count(), 0);
});

test('production build opens protected routes, preserves history, clears sign-out, and serves static files', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const { page, rpcCalls, rpcPaths, policyViolations, failLedger, setSavingsSummaryMissing } = await newPage(browser);
  setSavingsSummaryMissing(true);
  const deepLink = await page.goto(origin + '/transactions');
  assert.equal(deepLink.headers()['x-content-type-options'], 'nosniff');
  assert.equal(deepLink.headers()['x-frame-options'], 'DENY');
  assert.equal(deepLink.headers()['cross-origin-opener-policy'], 'same-origin');
  assert.equal(deepLink.headers()['access-control-allow-origin'], undefined);
  await waitForHeading(page, 'Welcome back');
  assert.deepEqual(rpcCalls, []);
  assert.equal(new URL(page.url()).pathname, '/transactions');
  await signIn(page, 'limited@example.test');
  await page.getByText('Too many attempts. Please wait and try again.').waitFor();
  await signIn(page);
  await waitForHeading(page, 'Transactions');
  await page.getByText('Fixture <draft> & tea').first().waitFor();
  assert.ok(rpcCalls.includes('get_finance_transaction_page'));
  assert.ok(!rpcPaths.some(([name, path]) => name === 'get_finance_savings_summary' && path === '/transactions'));
  assert.equal(await page.locator('draft').count(), 0);

  await openFinancePage(page, 'Analysis');
  await waitForHeading(page, 'Analysis');
  assert.equal(new URL(page.url()).pathname, '/analytics');
  await page.reload();
  await waitForHeading(page, 'Analysis');
  await page.goBack();
  await waitForHeading(page, 'Transactions');
  await page.goForward();
  await waitForHeading(page, 'Analysis');

  rpcCalls.length = 0;
  await page.goto(origin + '/investments/ipo/demats');
  await waitForHeading(page, 'Demat account holders');
  await page.getByText('No demat accounts yet', { exact: false }).waitFor();
  assert.ok(rpcCalls.includes('get_ipo_portfolio'));
  assert.ok(!rpcPaths.some(([name, path]) => name === 'get_finance_transaction_page' && path === '/investments/ipo/demats'));
  const investmentPages = page.getByRole('navigation', { name: 'Investments sidebar pages' });
  assert.deepEqual(await investmentPages.getByRole('link').allTextContents(), ['Investments', 'IPO', 'Demat account holders']);
  assert.equal(await investmentPages.getByRole('link', { name: 'Demat account holders', exact: true }).getAttribute('aria-current'), 'page');
  await investmentPages.getByRole('link', { name: 'IPO', exact: true }).click();
  await waitForHeading(page, 'Portfolio');
  assert.equal(await investmentPages.getByRole('link', { name: 'IPO', exact: true }).getAttribute('aria-current'), 'page');

  rpcCalls.length = 0;
  await page.goto(origin + '/mobile');
  await waitForHeading(page, 'New Transaction');
  assert.ok(!rpcPaths.some(([name, path]) => name === 'get_finance_transaction_page' && path === '/mobile'));
  setSavingsSummaryMissing(false);
  await page.getByRole('link', { name: 'Open dashboard' }).click();
  await waitForHeading(page, 'Dashboard');

  await page.goto(origin + '/athlete-hub');
  const athletePages = page.getByRole('navigation', { name: 'Athlete Hub sidebar pages' });
  await athletePages.waitFor();
  assert.deepEqual(await athletePages.getByRole('link').allTextContents(), ['Overview', 'Calendar', 'Activities', 'Personal Bests', 'Recovery', 'Analysis']);
  await athletePages.getByRole('link', { name: 'Calendar', exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get('tab') === 'calendar');
  const athleteRibbon = page.getByRole('navigation', { name: 'Athlete Hub pages', exact: true });
  await athleteRibbon.getByRole('button', { name: 'Calendar', exact: true }).and(page.locator('[aria-current="page"]')).waitFor();
  await athleteRibbon.getByRole('button', { name: 'Overview', exact: true }).click();
  await page.waitForURL((url) => !url.search);
  await athletePages.getByRole('link', { name: 'Overview', exact: true }).and(page.locator('[aria-current="page"]')).waitFor();
  await page.getByRole('button', { name: 'Add activity', exact: true }).click();
  await page.getByRole('dialog', { name: 'Add activity' }).getByRole('button', { name: 'Read screenshots', exact: true }).waitFor();
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 620;
    canvas.height = 230;
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = 'black';
    context.font = '32px sans-serif';
    context.fillText('Workout duration', 28, 65);
    context.fillText('50:11', 28, 112);
    context.fillText('6.24 km', 28, 165);
    return canvas.toDataURL().split(',')[1];
  });
  await page.locator('input[type="file"][multiple]').setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await waitForHeading(page, 'Confirm understood details');
  assert.deepEqual(await page.evaluate(() => window.__financePolicyViolations), []);

  failLedger();
  await page.goto(origin + '/transactions');
  await waitForHeading(page, 'We could not load your records');
  assert.equal(await page.getByText('PRIVATE_FIXTURE_DATABASE_DIAGNOSTIC').count(), 0);
  await page.locator('.sidebar').getByRole('button', { name: 'Sign out' }).click();
  await waitForHeading(page, 'Welcome back');
  assert.equal(await page.locator('.sidebar').count(), 0);
  assert.equal(await page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.includes('auth-token')).length), 0);
  await page.goto(origin + '/unknown-route');
  await waitForHeading(page, 'Page not found');

  assert.equal((await fetch(origin + '/api/missing')).status, 404);
  assert.equal((await fetch(origin + '/assets/missing.js')).status, 404);
  assert.equal((await fetch(origin + '/manifest.webmanifest')).status, 200);
  assert.equal((await fetch(origin + '/sw.js')).status, 200);
  for (const path of ['/.env', '/.env.production', '/.git/config', '/package-lock.json', '/src/App.tsx',
    '/supabase/migrations/20261129140000_restore_platform_admin.sql', '/image.png']) {
    assert.equal((await fetch(origin + path)).status, 404, path);
  }
  assert.deepEqual(await page.evaluate(() => window.__financePolicyViolations), []);
  assert.deepEqual(policyViolations, []);
});

test('finance entry screens use three fixed types and preserve legacy records', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const status = { is_active: true, deleted_at: null };
  const finance = {
    types: [
      ...['income', 'expense', 'transfer'].map((kind) => ({ id: 'standard-' + kind, kind, is_standard: true })),
      { id: 'old-groceries', kind: 'expense', is_standard: false },
    ],
    accounts: ['Bank account', 'Cash wallet'].map((name, index) => ({
      id: 'account-' + index, name, opening_balance: 0, opening_balance_date: '2026-01-01', is_liability: false, ...status,
    })),
    categories: [
      { id: 'groceries', name: 'Grocery category', parent_id: null, ...status },
      { id: 'salary', name: 'Salary category', parent_id: null, ...status },
    ],
    links: [
      { category_id: 'groceries', transaction_type_id: 'standard-expense' },
      { category_id: 'groceries', transaction_type_id: 'old-groceries' },
      { category_id: 'salary', transaction_type_id: 'standard-income' },
    ],
    recurring: [{
      id: 'recurring-groceries', name: 'Weekly groceries', transaction_type_id: 'old-groceries', category_id: 'groceries',
      amount: 10, account_id: 'account-0', frequency: 'weekly', interval_value: 1, interval_unit: 'week',
      next_date: '2027-01-10', end_date: null, is_active: true,
    }],
    rejectWrite: true,
  };
  const { page, rpcPaths } = await newPage(browser, [{ ...transaction, transaction_type_id: 'old-groceries', transaction_type_name: 'Legacy custom type' }],
    undefined, undefined, finance);
  await page.goto(origin + '/transactions');
  await signIn(page);
  await waitForHeading(page, 'Transactions');
  const legacy = page.getByRole('row').filter({ hasText: 'Fixture <draft> & tea' });
  await legacy.getByRole('cell', { name: 'Expense', exact: true }).waitFor();
  assert.equal(await page.getByText('Legacy custom type', { exact: true }).count(), 0);

  await openFinancePage(page, 'Dashboard');
  await page.getByText('Received this month').waitFor();
  await page.getByRole('button', { name: 'Add transaction', exact: true }).first().click();
  const form = page.getByRole('dialog', { name: 'Add transaction' });
  const type = form.getByRole('combobox', { name: 'Type', exact: true });
  await type.click();
  assert.deepEqual(await page.getByRole('listbox').getByRole('option').allTextContents(), ['Income', 'Expense', 'Transfer between accounts']);
  await page.getByRole('option', { name: 'Transfer between accounts', exact: true }).click();
  assert.equal(await form.getByRole('combobox', { name: 'Category' }).count(), 0);
  await form.getByRole('combobox', { name: 'To account' }).waitFor();
  await type.click();
  await page.getByRole('option', { name: 'Income', exact: true }).click();
  const category = form.getByRole('combobox', { name: 'Category', exact: true });
  await category.click();
  await page.getByRole('option', { name: 'Salary category', exact: true }).waitFor();
  assert.equal(await page.getByRole('option', { name: 'Grocery category', exact: true }).count(), 0);
  await category.press('Escape');
  await type.click();
  await page.getByRole('option', { name: 'Expense', exact: true }).click();
  await category.click();
  await page.getByRole('option', { name: 'Grocery category', exact: true }).click();
  await form.getByRole('combobox', { name: 'Account', exact: true }).click();
  await page.getByRole('option', { name: 'Bank account', exact: true }).click();
  await form.getByLabel('Amount (₹)').fill('20');
  await form.getByLabel('Description').fill('New groceries');
  await form.getByRole('button', { name: 'Save transaction' }).click();
  await form.getByText('This operation is unavailable for your account.').waitFor();
  finance.rejectWrite = false;
  const beforeSaving = rpcPaths.length;
  await form.getByRole('button', { name: 'Save transaction' }).click();
  await form.waitFor({ state: 'hidden' });
  const saved = page.getByRole('row').filter({ hasText: 'New groceries' }).getByRole('cell', { name: 'Expense', exact: true });
  await saved.waitFor();
  assert.ok(!rpcPaths.slice(beforeSaving).some(([name, path]) => name === 'get_finance_transaction_page' && path === '/'));
  await page.reload();
  await saved.waitFor();

  await page.goto(origin + '/setup');
  await waitForHeading(page, 'Categories');
  assert.equal(await page.getByRole('button', { name: 'Add type' }).count(), 0);
  await page.getByRole('button', { name: 'Add category' }).click();
  const categoryForm = page.getByRole('dialog', { name: 'Create category' });
  assert.deepEqual((await categoryForm.getByRole('checkbox').all()).length, 2);
  await categoryForm.getByRole('checkbox', { name: 'Income', exact: true }).waitFor();
  await categoryForm.getByRole('checkbox', { name: 'Expense', exact: true }).waitFor();

  await page.goto(origin + '/recurring');
  await page.getByRole('button', { name: 'View recurring entries' }).click();
  await page.locator('.recurring-card').filter({ hasText: 'Weekly groceries' }).getByRole('button', { name: 'Edit', exact: true }).click();
  const recurringForm = page.getByRole('dialog', { name: 'Edit recurring entry' });
  assert.equal(await recurringForm.getByRole('combobox', { name: 'Type', exact: true }).textContent(), 'Expense');

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(origin + '/mobile');
  await waitForHeading(page, 'New Transaction');
  const kinds = page.getByRole('group', { name: 'Transaction type' });
  await kinds.waitFor();
  assert.deepEqual(await kinds.getByRole('button').allTextContents(), ['Expense', 'Income', 'Transfer']);
  assert.ok(await kinds.evaluate((tabs) => tabs.scrollWidth <= tabs.clientWidth));
  assert.equal(await page.getByRole('combobox', { name: 'Transaction type' }).count(), 0);
});

test('Transaction analysis shares Analysis periods, dependent filters, comparison and amount limits', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const rows = [
    { name: 'Lunch with friends', amount: 250, account_id: 'bank', account_name: 'Bank', category_id: 'food', category_name: 'Food', transaction_date: '2026-12-11' },
    { name: 'Cinema', amount: 100, account_id: 'cash', account_name: 'Cash', category_id: 'movies', category_name: 'Movies', transaction_date: '2026-12-10' },
    { name: 'Salary', amount: 1000, account_id: 'bank', account_name: 'Bank', transaction_kind: 'income', transaction_date: '2026-12-11' },
    { name: 'Last month lunch', amount: 200, account_id: 'bank', account_name: 'Bank', category_id: 'food', category_name: 'Food', transaction_date: '2026-11-25' },
    { name: 'Recurring bill', amount: 75, account_id: 'bank', account_name: 'Bank', category_id: 'bills', category_name: 'Bills', transaction_source: 'scheduled', transaction_date: '2026-12-11' },
  ].map((row, index) => ({ ...transaction, ...row, id: 'filter-' + index }));
  const { page } = await newPage(browser, rows);
  await page.clock.setFixedTime(new Date('2026-12-11T12:00:00'));
  await page.goto(origin + '/transactions'); await signIn(page);
  await page.getByRole('navigation', { name: 'Transaction pages' }).getByRole('button', { name: 'Analysis', exact: true }).click();
  const filters = page.locator('.transaction-analysis-filters');
  assert.deepEqual(await filters.locator('.analytics-tabs button').allTextContents(), ['Daily', 'Weekly', 'Monthly', 'Yearly', 'All time', 'Custom']);
  const table = page.locator('.transaction-analysis table');
  await table.getByText('Lunch with friends', { exact: true }).waitFor();
  assert.equal(await table.locator('tbody tr').count(), 4);
  const choose = async (label, option) => {
    await filters.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name: option, exact: true }).click();
  };
  await choose('Account', 'Cash');
  await filters.getByRole('combobox', { name: 'Category', exact: true }).click();
  assert.deepEqual(await page.getByRole('option').allTextContents(), ['All', 'Movies']);
  await page.getByRole('option', { name: 'Movies', exact: true }).click();
  await table.getByText('Cinema', { exact: true }).waitFor();
  assert.equal(await table.locator('tbody tr').count(), 1);
  await filters.getByRole('button', { name: 'Daily', exact: true }).click();
  await table.getByText('Lunch with friends', { exact: true }).waitFor();
  assert.equal(await filters.getByRole('combobox', { name: 'Account', exact: true }).textContent(), 'All');
  assert.equal(await filters.getByRole('combobox', { name: 'Category', exact: true }).textContent(), 'All');
  await filters.getByRole('button', { name: 'Previous', exact: true }).click();
  await table.getByText('Cinema', { exact: true }).waitFor();
  await filters.getByRole('button', { name: 'Next', exact: true }).click();
  await table.getByText('Lunch with friends', { exact: true }).waitFor();
  await filters.getByRole('button', { name: 'Weekly', exact: true }).click();
  await filters.getByRole('button', { name: 'Previous', exact: true }).click();
  await filters.getByText('30 Nov 2026 – 06 Dec 2026', { exact: true }).waitFor();
  await filters.getByRole('button', { name: 'Reset filters' }).click();
  await choose('Type', 'Expense');
  await filters.getByLabel('Minimum amount (₹)', { exact: true }).fill('150');
  await table.getByText('Lunch with friends', { exact: true }).waitFor();
  assert.equal(await table.locator('tbody tr').count(), 1);
  await filters.getByRole('searchbox', { name: 'Search transactions' }).fill('bank');
  await table.getByText('Lunch with friends', { exact: true }).waitFor();
  await filters.getByRole('checkbox', { name: 'Compare with the previous period of equal length' }).check();
  await page.locator('.transaction-analysis-metrics').getByText('Previous ₹200', { exact: true }).waitFor();
  await filters.getByRole('button', { name: 'Yearly', exact: true }).click();
  await table.getByText('Last month lunch', { exact: true }).waitFor();
  await filters.getByRole('button', { name: 'All time', exact: true }).click();
  assert.equal(await filters.getByRole('checkbox').count(), 0);
  await filters.getByRole('button', { name: 'Custom', exact: true }).click();
  await filters.locator('.date-picker').filter({ hasText: 'From' }).waitFor();
  await filters.getByRole('button', { name: 'Reset filters' }).click();
  assert.equal(await filters.getByRole('searchbox').inputValue(), '');
  assert.equal(await filters.getByLabel('Minimum amount (₹)', { exact: true }).inputValue(), '');
  await page.setViewportSize({ width: 375, height: 812 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test('Transaction analysis sends combined filters and comparison dates to the database', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const { page } = await newPage(browser, []);
  await page.clock.setFixedTime(new Date('2026-12-11T12:00:00'));
  const queries = [];
  const facetQueries = [];
  let rejected = false;
  const row = { id: fixtureId, name: 'Scheduled lunch', kind: 'expense', source: 'scheduled', amount: 250,
    date: '2026-12-11', time: null, category_id: 'food', category_name: 'Food', account_id: 'bank', account_name: 'Bank',
    to_account_id: null, to_account_name: null, category_emoji: null, category_archived: false,
    account_archived: false, to_account_archived: false, recurring_entry_id: null, investment_id: null };
  await page.route((url) => url.origin === api && /\/rpc\/(get_finance_scope|get_finance_rows|get_finance_facets)$/.test(url.pathname), (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const name = new URL(route.request().url()).pathname.split('/').at(-1);
    const input = route.request().postDataJSON();
    const json = (data, status = 200) => route.fulfill({ status, json: data, headers: { 'access-control-allow-origin': '*' } });
    if (name === 'get_finance_scope') return json({ version: 1 });
    if (name === 'get_finance_facets') {
      facetQueries.push(input);
      return json({ from: '2026-12-11', to: '2026-12-11', facets: [row] });
    }
    queries.push(input);
    if (rejected) return json({ code: 'XX000', message: 'PRIVATE_DATABASE_MESSAGE' }, 500);
    const unfiltered = !input.p_filters.account && !input.p_filters.search;
    const total = unfiltered ? 50 : 1;
    const length = Math.min(input.p_limit, Math.max(0, total - input.p_offset));
    const rows = Array.from({ length }, (_, i) => {
      const index = input.p_offset + i;
      return index === 0 ? row : { ...row, id: 'analysis-' + index, name: 'Scheduled lunch ' + (index + 1) };
    });
    return json({ rows, total, hasAny: true, income: 0, expense: 250 });
  });
  await page.goto(origin + '/transactions'); await signIn(page);
  await page.getByRole('navigation', { name: 'Transaction pages' }).getByRole('button', { name: 'Analysis', exact: true }).click();
  const controls = page.locator('.transaction-analysis-filters');
  await page.locator('.transaction-analysis table').getByText('Scheduled lunch', { exact: true }).waitFor();
  await page.getByText('Showing 25 of 50', { exact: true }).scrollIntoViewIfNeeded();
  await page.getByText('Showing 50 of 50', { exact: true }).waitFor();
  assert.equal(await page.locator('.transaction-analysis tbody tr').count(), 50);
  for (const [label, value] of [['Account', 'Bank'], ['Category', 'Food'], ['Type', 'Expense'], ['Source', 'Scheduled']]) {
    await controls.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name: value, exact: true }).click();
  }
  await controls.getByLabel('Minimum amount (₹)', { exact: true }).fill('100');
  await controls.getByLabel('Maximum amount (₹)', { exact: true }).fill('300');
  await controls.getByRole('searchbox').fill('bank');
  await page.waitForResponse((response) => response.url().endsWith('/get_finance_rows') && response.request().postDataJSON().p_filters.search === 'bank');
  const last = queries.at(-1);
  assert.deepEqual(last.p_filters, { account: 'bank', category: 'food', kind: 'expense', source: 'scheduled',
    minAmount: '100', maxAmount: '300', search: 'bank', from: '2026-12-01', to: '2026-12-11' });
  assert.equal(last.p_offset, 0);
  assert.ok(facetQueries.some((query) => query.p_from === '2026-12-01' && query.p_to === '2026-12-11' && query.p_savings === false));
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/get_finance_rows') && response.request().postDataJSON().p_limit === 1),
    controls.getByRole('checkbox').check(),
  ]);
  const previous = queries.findLast((query) => query.p_limit === 1);
  assert.deepEqual(previous.p_filters, { ...last.p_filters, from: '2026-11-20', to: '2026-11-30' });
  rejected = true;
  await controls.getByRole('button', { name: 'Daily', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Could not load your records' }).first().waitFor();
  assert.equal(await page.getByText('PRIVATE_DATABASE_MESSAGE').count(), 0);
});

test('Analytics offers only filters matching the other selections and selected dates', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), 15, 12);
  if (today > now) today.setMonth(today.getMonth() - 1);
  const date = (day) => new Date(today.getFullYear(), today.getMonth(), day).toLocaleDateString('sv-SE');
  const bank = { account_id: 'bank', account_name: 'Bank' };
  const cash = { account_id: 'cash', account_name: 'Cash' };
  const rows = [
    { ...bank, name: 'Grocery purchase', transaction_type_id: 'groceries', transaction_type_name: 'Groceries', category_id: 'food', category_name: 'Food', transaction_date: date(15) },
    { ...bank, name: 'Electricity payment', transaction_type_id: 'bills', transaction_type_name: 'Bills', category_id: 'household', category_name: 'Household', transaction_date: date(14) },
    { ...cash, name: 'Cinema ticket', transaction_type_id: 'leisure', transaction_type_name: 'Leisure', category_id: 'movies', category_name: 'Movies', transaction_date: date(15) },
    { ...cash, name: 'Cash wage', transaction_type_id: 'wages', transaction_type_name: 'Wages', transaction_kind: 'income', transaction_date: date(15), amount: 1234.5 },
    { ...cash, name: 'Cash deposit', transaction_type_id: 'deposit', transaction_type_name: 'Deposit', transaction_kind: 'transfer', to_account_id: bank.account_id, to_account_name: bank.account_name, transaction_date: date(15) },
  ].map((row, index) => ({ ...transaction, ...row, id: 'analytics-' + index }));
  const { page } = await newPage(browser, rows);
  const olderDate = new Date(today.getFullYear(), today.getMonth() - 1, 5).toLocaleDateString('sv-SE');
  const waivers = [{ date: date(15), amount: 31.67 }, { date: date(14), amount: 20 }, { date: olderDate, amount: 100 }];
  const waiverQueries = [];
  let waiverUnavailable = false;
  await page.route((url) => url.origin === api && url.pathname === '/rest/v1/rpc/get_split_bill_totals', (route) => {
    const input = route.request().postDataJSON();
    waiverQueries.push(input);
    assert.equal(input.p_search, '', 'the card summarizes the whole selected period');
    if (waiverUnavailable) return route.fulfill({ status: 404, json: { code: 'PGRST202' }, headers: { 'access-control-allow-origin': '*' } });
    const waived = waivers.filter((item) => (!input.p_from || item.date >= input.p_from) && (!input.p_to || item.date <= input.p_to))
      .reduce((sum, item) => sum + item.amount, 0);
    return route.fulfill({ json: { received: 0, waived }, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.clock.setFixedTime(today);
  await page.goto(origin + '/analytics');
  await signIn(page);

  const search = page.getByRole('searchbox', { name: 'Search transactions' });
  const waiverCard = page.locator('.analytics-waiver');
  await waiverCard.getByText('₹51.67', { exact: true }).waitFor();
  const monthRange = await page.locator('.analytics-controls').locator('p').first().textContent();
  await page.locator('.analytics-controls').getByRole('button', { name: 'Previous' }).click();
  assert.notEqual(await page.locator('.analytics-controls').locator('p').first().textContent(), monthRange);
  await waiverCard.getByText('₹100', { exact: true }).waitFor();
  await page.locator('.analytics-controls').getByRole('button', { name: 'Next' }).click();
  assert.equal(await page.locator('.analytics-controls').locator('p').first().textContent(), monthRange);
  await waiverCard.getByText('₹51.67', { exact: true }).waitFor();
  await page.locator('.metric-card').filter({ hasText: 'Remaining' }).waitFor();
  const statement = page.locator('.finance-analytics-table');
  for (const [term, name, count] of [
    ['grocery', 'Grocery purchase', 1],
    ['household', 'Electricity payment', 1],
    ['INCOME', 'Cash wage', 1],
    ['bank', 'Cash deposit', 3],
    ['manual', 'Cash wage', 5],
    ['₹1,234.50', 'Cash wage', 1],
    [date(14), 'Electricity payment', 1],
  ]) {
    await search.fill(term);
    await statement.getByText(name, { exact: true }).waitFor();
    assert.equal(await statement.locator('tbody tr').count(), count);
  }
  await search.fill('zzzz no matching entry');
  await page.getByText('No transactions match these filters.', { exact: true }).waitFor();
  await search.clear();
  const filter = (name) => page.getByRole('combobox', { name, exact: true });
  const menuOptions = () => page.getByRole('listbox').getByRole('option');
  async function checkMenu(name, expected, choice) {
    const select = filter(name);
    await select.click();
    assert.deepEqual(await menuOptions().allTextContents(), ['All', ...expected]);
    if (choice) await page.getByRole('option', { name: choice, exact: true }).click();
    else await select.press('Escape');
  }

  await checkMenu('Account', ['Bank', 'Cash'], 'Bank');
  await checkMenu('Category', ['Food', 'Household', 'Uncategorised']);
  await checkMenu('Type', ['Expense', 'Transfer between accounts'], 'Expense');
  await checkMenu('Category', ['Food', 'Household'], 'Household');
  await checkMenu('Account', ['Bank']);
  await checkMenu('Type', ['Expense']);
  await statement.getByText('Electricity payment').waitFor();
  assert.equal(await statement.locator('tbody tr').count(), 1);
  await search.fill('grocery');
  await page.getByText('No transactions match these filters.', { exact: true }).waitFor();
  await search.clear();
  await statement.getByText('Electricity payment').waitFor();

  await page.getByRole('button', { name: 'Daily', exact: true }).click();
  await waiverCard.getByText('₹31.67', { exact: true }).waitFor();
  assert.equal(await filter('Account').textContent(), 'Bank');
  assert.equal(await filter('Category').textContent(), 'All');
  assert.equal(await filter('Type').textContent(), 'Expense');
  await checkMenu('Type', ['Expense', 'Transfer between accounts']);
  await statement.getByText('Grocery purchase').waitFor();
  assert.equal(await statement.locator('tbody tr').count(), 1);

  await page.getByRole('button', { name: 'Monthly', exact: true }).click();
  await checkMenu('Category', ['Food', 'Household']);
  await checkMenu('Account', ['Bank', 'Cash'], 'All');
  await checkMenu('Type', ['Income', 'Expense', 'Transfer between accounts']);
  await waiverCard.getByText('₹51.67', { exact: true }).waitFor();
  const controls = page.locator('.analytics-controls');
  await controls.getByRole('button', { name: 'Custom', exact: true }).click();
  await controls.locator('.date-picker').filter({ has: page.getByText('From', { exact: true }) }).getByRole('button').click();
  await page.getByRole('dialog', { name: 'From calendar' }).getByRole('button', { name: 'Today', exact: true }).click();
  await waiverCard.getByText('₹31.67', { exact: true }).waitFor();
  await controls.getByRole('button', { name: 'All time', exact: true }).click();
  await waiverCard.getByText('₹151.67', { exact: true }).waitFor();
  assert.equal(waiverQueries.at(-1).p_from, null);
  assert.equal(waiverQueries.at(-1).p_to, null);
  waiverUnavailable = true;
  await controls.getByRole('button', { name: 'Daily', exact: true }).click();
  await waiverCard.getByRole('alert').getByText('The database update for this feature is pending.', { exact: true }).waitFor();
  await statement.getByText('Grocery purchase', { exact: true }).waitFor();
  waiverUnavailable = false;
  await controls.getByRole('button', { name: 'Monthly', exact: true }).click();
  await waiverCard.getByText('₹51.67', { exact: true }).waitFor();
  if (process.env.FINANCE_UI_PREVIEW_DIR) await waiverCard.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'analysis-waiver-desktop.png') });
  await page.setViewportSize({ width: 375, height: 812 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.FINANCE_UI_PREVIEW_DIR) await waiverCard.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'analysis-waiver-phone.png') });
});

test('Analytics charts investments and savings and appends statement rows on scroll', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), 15, 12);
  if (today > now) today.setMonth(today.getMonth() - 1);
  const date = (day, monthsAgo = 0) => new Date(today.getFullYear(), today.getMonth() - monthsAgo, day).toLocaleDateString('sv-SE');
  const ledger = [
    { ...transaction, id: 'salary', name: 'Salary', transaction_type_id: 'wages', transaction_type_name: 'Wages',
      transaction_kind: 'income', amount: 2000, transaction_date: date(15) },
    { ...transaction, id: 'investment', name: 'Investment capital', transaction_type_id: 'capital', transaction_type_name: 'Investment capital',
      investment_id: 'investment-record', transaction_source: 'investment', amount: 1000, transaction_date: date(15) },
    ...Array.from({ length: 52 }, (_, index) => ({
      ...transaction, id: 'older-' + index, name: 'Older expense ' + index, amount: 10, transaction_date: date(1, 1),
    })),
  ];
  const savingsId = 'savings-fund';
  const savingsAccount = { id: savingsId, name: 'Emergency fund', amount: 500, saved_on: date(10, 1) };
  const { page, rpcCalls, limitTransactionResponse } = await newPage(browser, ledger, {
    openings: [savingsAccount],
    movements: [
      { id: 'deposit', savings_entry_id: savingsId, direction: 'deposit', amount: 240, note: 'Top-up',
        finance_account_id: fixtureId, finance_account_name: 'Fixture account',
        recorded_at: date(14) + 'T20:30:00Z', savings_entries: { name: savingsAccount.name } },
      { id: 'withdrawal', savings_entry_id: savingsId, direction: 'withdrawal', amount: 80, note: '',
        recorded_at: date(15) + 'T04:00:00Z', savings_entries: { name: savingsAccount.name } },
    ],
  });
  limitTransactionResponse(20);
  await page.clock.setFixedTime(today);
  await page.goto(origin + '/analytics');
  await signIn(page);
  const statement = page.locator('.finance-analytics-table');
  const savingsRate = page.locator('.metric-card').filter({ hasText: 'Savings rate' });
  await savingsRate.getByText('12%', { exact: true }).waitFor();
  await savingsRate.getByText('₹240 added to Savings from other accounts', { exact: true }).waitFor();
  await statement.getByRole('row').filter({ hasText: 'Savings deposit · Top-up' }).waitFor();
  assert.equal(await statement.locator('tbody tr').count(), 4);
  assert.ok((await statement.getByRole('row').filter({ hasText: 'Investment capital' }).textContent()).includes('Investments'));
  assert.ok((await statement.getByRole('row').filter({ hasText: 'Savings deposit · Top-up' }).textContent()).includes('Emergency fund (Savings)'));

  const plot = page.getByRole('region', { name: 'Transaction trend' });
  assert.equal(await plot.locator('.finance-chart-axis span').count(), 5);
  const plotDays = plot.getByRole('button');
  assert.equal(await plotDays.count(), 15);
  const bucket = plotDays.last();
  const tooltip = await bucket.getAttribute('aria-label');
  assert.match(tooltip, /Income ₹2,000, Expenses ₹1,000, Savings deposits ₹240, Savings withdrawals ₹80/);
  assert.match(await plotDays.nth(13).getAttribute('aria-label'), /Income ₹0, Expenses ₹0, Savings deposits ₹0, Savings withdrawals ₹0/);
  const layout = await bucket.evaluate((element) => {
    const bounds = (selector) => element.querySelector(selector).getBoundingClientRect();
    return {
      incomeHeight: bounds('.finance-chart-series-income').height,
      expenseHeight: bounds('.finance-chart-series-expense').height,
      barsBottom: bounds('.finance-chart-bar-group').bottom,
      labelTop: bounds('small').top,
    };
  });
  assert.ok(Math.abs(layout.incomeHeight - layout.expenseHeight * 2) < 1);
  assert.ok(layout.labelTop >= layout.barsBottom);

  await page.setViewportSize({ width: 390, height: 844 });
  await plot.getByText(/Amounts grouped across up to \d+ days/).waitFor();
  assert.ok(await plotDays.count() < 15);
  assert.match(await plotDays.last().getAttribute('aria-label'), /Income ₹2,000, Expenses ₹1,000, Savings deposits ₹240, Savings withdrawals ₹80/);
  assert.ok(await plot.locator('.finance-chart-plot').evaluate((element) =>
    element.scrollWidth <= element.clientWidth && element.getBoundingClientRect().right <= window.innerWidth));
  await page.setViewportSize({ width: 1280, height: 720 });
  await plot.getByText('Amounts by day', { exact: true }).waitFor();

  const readCount = rpcCalls.filter((name) => name === 'get_finance_transaction_page').length;
  await page.getByRole('button', { name: 'All time', exact: true }).click();
  await statement.getByRole('row').filter({ hasText: 'Savings opening balance' }).waitFor();
  await savingsRate.getByText('12%', { exact: true }).waitFor();
  const shownRows = statement.locator('tbody tr');
  const firstBatch = await shownRows.allTextContents();
  assert.equal(firstBatch.length, 25);
  const metric = (label) => page.locator('.metric-card').filter({ has: page.locator('.metric-top > span', { hasText: new RegExp('^' + label + '$') }) }).locator('.metric-value');
  assert.equal(await metric('Income').textContent(), '₹2,000');
  assert.equal(await metric('Expenses').textContent(), '₹1,520');
  assert.equal(await page.locator('.metric-top > span').filter({ hasText: /^Net cash flow$/ }).count(), 0);
  assert.equal(await metric('Largest expense').textContent(), '₹1,000');
  assert.equal(await metric('Largest income').textContent(), '₹2,000');
  const totalsBeforeScrolling = await page.locator('.metric-value').allTextContents();
  assert.equal(await page.getByRole('button', { name: /^(Next|Previous)$/ }).count(), 0);

  const downloadReady = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV', exact: true }).click();
  const csv = await readFile(await (await downloadReady).path(), 'utf8');
  assert.match(csv, /Savings opening balance/);
  assert.match(csv, /Savings withdrawal/);
  assert.match(csv, /Investment capital/);
  assert.equal(csv.match(/Older expense /g).length, 52);

  const scrollToBottom = () => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await scrollToBottom();
  await page.getByText('Showing 50 of 57', { exact: true }).waitFor();
  assert.deepEqual((await shownRows.allTextContents()).slice(0, 25), firstBatch);
  await scrollToBottom();
  await page.getByText('Showing 57 of 57', { exact: true }).waitFor();
  const allRows = await shownRows.allTextContents();
  assert.equal(allRows.length, 57);
  assert.deepEqual(await page.locator('.metric-value').allTextContents(), totalsBeforeScrolling);
  assert.equal(new Set(allRows).size, 57);
  assert.deepEqual(allRows.slice(0, 25), firstBatch);

  await page.getByRole('combobox', { name: 'Source', exact: true }).click();
  await page.getByRole('option', { name: 'Savings', exact: true }).click();
  assert.equal(await statement.locator('tbody tr').count(), 3);
  assert.equal(await metric('Income').textContent(), '₹0');
  assert.equal(await metric('Expenses').textContent(), '₹0');
  assert.equal(await savingsRate.locator('.metric-value').textContent(), '—');
  await page.getByRole('button', { name: /Emergency fund \(Savings\).*₹660/ }).waitFor();
  assert.equal(await plot.getByRole('list', { name: 'Chart legend' }).getByText('Income', { exact: true }).count(), 0);
  await page.getByRole('combobox', { name: 'Source', exact: true }).click();
  await page.getByRole('option', { name: 'All', exact: true }).click();
  assert.equal(await shownRows.count(), 25);
  assert.deepEqual(await page.locator('.metric-value').allTextContents(), totalsBeforeScrolling);
  assert.equal(rpcCalls.filter((name) => name === 'get_finance_transaction_page').length, readCount);

  await openFinancePage(page, 'Dashboard');
  await waitForHeading(page, 'Dashboard');
  assert.equal(new URL(page.url()).pathname, '/');
  const dashboardMetric = (label) => page.locator('.metric-card').filter({ has: page.locator('.metric-top > span', { hasText: new RegExp('^' + label + '$') }) }).locator('.metric-value');
  assert.equal(await dashboardMetric('Income').textContent(), '₹2,000');
  assert.equal(await dashboardMetric('Expenses').textContent(), '₹1,000');
  assert.equal(await dashboardMetric('Net position').textContent(), '₹0');
  assert.equal(await dashboardMetric('Total savings').textContent(), '₹660');
  const cashFlow = page.getByRole('region', { name: 'Cash flow', exact: true });
  const months = cashFlow.getByRole('button');
  await months.last().waitFor();
  assert.equal(await months.count(), 6);
  assert.equal(await cashFlow.locator('.finance-chart-axis span').count(), 5);
  assert.match(await months.last().getAttribute('aria-label'), /Income ₹2,000, Expenses ₹1,000$/);
  assert.match(await months.nth(4).getAttribute('aria-label'), /Income ₹0, Expenses ₹520$/);
  await months.nth(4).focus();
  await cashFlow.locator('.finance-chart-details').getByText('₹520', { exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 844 });
  assert.equal(await months.count(), 6);
  assert.ok(await cashFlow.locator('.finance-chart-plot').evaluate((element) =>
    element.scrollWidth <= element.clientWidth && element.getBoundingClientRect().right <= window.innerWidth));

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(origin + '/transactions');
  await waitForHeading(page, 'Transactions');
  await page.getByText('Investment capital', { exact: true }).first().waitFor();
  assert.equal(await page.getByText('Savings withdrawal', { exact: true }).count(), 0);
});

test('Athlete Hub opens a private activity page with a chart, a route, and expandable screenshots', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t, 'fixture-map-key');
  const photo = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJWQAAAAASUVORK5CYII=';
  const activity = {
    id: fixtureId, kind: 'run', activity_date: '2026-11-20', duration_seconds: 1200, distance_meters: 3000,
    average_heart_rate: 155, calories: 200, elevation_meters: 20, cadence: 160, effort: 7,
    notes: 'Evening track workout', source: 'samsung_health', created_at: '2026-11-20T14:00:00Z',
  };
  const fixture = {
    activity,
    details: { metrics: { elapsedSeconds: 1200, totalCalories: 220, steps: 3200, maxHeartRate: 172, maxCadence: 170,
      averageSpeed: 7.4, maximumSpeed: 9.8, averagePace: 482, bestPace: 401, lowestElevation: 582,
      highestElevation: 591, totalAscent: 50, totalDescent: 130, vo2Max: 44.4, sweatLoss: 775,
      temperature: 23, humidity: 52, windSpeed: 18, verticalOscillation: 9.6, stiffness: 35, flightTime: 196, groundContact: 185, regularity: .93 },
      asymmetry: 'Great',
      zones: [{ zone: 3, minimum: 142, maximum: 161, seconds: 6, percent: 40 },
        { zone: 4, minimum: 162, maximum: 181, seconds: 9, percent: 60 }],
      laps: [{ number: 1, seconds: 5, heartRate: 161 }, { number: 2, seconds: 5, heartRate: 162 }, { number: 3, seconds: 5 }],
      samples: [{ seconds: 0, heartRate: 140, latitude: 17, longitude: 78 }, { seconds: 15, heartRate: 172, latitude: 17.0003, longitude: 78 }] },
    media: [{ id: 'screenshot-1', batch_id: 'initial', name: 'workout.png', mime: 'image/png', created_at: activity.created_at }],
    bytes: new Map([['screenshot-1', photo]]),
    rejectUpload: false,
  };
  const { page, rpcCalls } = await newPage(browser, undefined, undefined, fixture);
  const tileRequests = [];
  let rejectImagery = false;
  await page.route('https://api.maptiler.com/**', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.startsWith('/maps/')) tileRequests.push({ url, referer: request.headers().referer });
    return rejectImagery
      ? route.abort()
      : route.fulfill({ contentType: 'image/png', body: Buffer.from(photo, 'base64') });
  });
  const activityUrl = origin + '/athlete-hub/activities/' + fixtureId;
  await page.goto(activityUrl);
  assert.equal(await page.getByRole('heading', { name: 'Workout summary' }).count(), 0);
  assert.ok(!rpcCalls.includes('athlete_get_activity_page'));
  assert.equal(tileRequests.length, 0);
  await signIn(page);
  await waitForHeading(page, 'Workout summary');
  assert.ok(!rpcCalls.includes('athlete_get_dashboard'));
  const charts = page.getByRole('group', { name: 'Chart metric' });
  const overview = page.getByRole('img', { name: 'All workout trends chart' });
  await overview.waitFor();
  const colors = await overview.locator('.activity-chart-line').evaluateAll((paths) => paths.map((path) => path.style.stroke));
  assert.equal(new Set(colors).size, 2);
  assert.equal(await charts.getByRole('button', { name: 'Speed', exact: true }).count(), 0);
  assert.equal(await page.getByText(/^(Average speed|Maximum speed|Temperature|Humidity|Wind speed|Vertical oscillation|Stiffness|Flight time|Ground contact|Regularity|Asymmetry rating)$/).count(), 0);
  await page.getByText('Reported average pace', { exact: true }).waitFor();
  const recordedMetrics = page.locator('.athlete-activity-page .workout-summary');
  const verifyMetricGrid = async () => {
    const layout = await recordedMetrics.evaluate((grid) => {
      const cards = [...grid.children];
      const boxes = cards.map((card) => card.getBoundingClientRect());
      return {
        count: cards.length,
        rows: new Set(boxes.map(({ top }) => Math.round(top))).size,
        sameSize: boxes.every(({ width, height }) =>
          Math.abs(width - boxes[0].width) < 1 && Math.abs(height - boxes[0].height) < 1),
        fits: grid.scrollWidth <= grid.clientWidth && grid.getBoundingClientRect().right <= window.innerWidth
          && cards.every((card) => card.scrollWidth <= card.clientWidth),
      };
    });
    assert.equal(layout.count, 13);
    assert.ok(layout.sameSize && layout.fits, JSON.stringify(layout));
    return layout.rows;
  };
  const desktopMetricRows = await verifyMetricGrid();
  assert.ok(desktopMetricRows > 1);
  const lapRows = page.locator('.workout-table tbody tr');
  await lapRows.nth(0).getByRole('cell', { name: 'Zone 3' }).waitFor();
  await lapRows.nth(1).getByRole('cell', { name: 'Zone 4' }).waitFor();
  assert.equal(await lapRows.nth(2).getByRole('cell').nth(3).textContent(), '—');
  await overview.press('End');
  const tooltip = page.getByRole('tooltip');
  await tooltip.getByText('Heart rate 172 bpm', { exact: true }).waitFor();
  await tooltip.getByText('Pace 7:30 min/km', { exact: true }).waitFor();
  await overview.press('Escape');
  const routeMap = page.getByRole('img', { name: 'GPS route with start and finish' });
  await routeMap.waitFor();
  const gpsPath = routeMap.locator('path.activity-route-path:not(.activity-route-halo)');
  const pathBefore = await gpsPath.getAttribute('d');
  const satellite = page.getByRole('button', { name: 'Satellite', exact: true });
  const waitForSatelliteTiles = () => page.waitForFunction(() => {
    const tiles = [...document.querySelectorAll('.activity-route-tiles img')];
    return tiles.length > 0 && tiles.every((tile) => tile.naturalWidth > 0);
  });
  await waitForSatelliteTiles();
  assert.equal(await satellite.getAttribute('aria-pressed'), 'true');
  assert.ok(tileRequests.length > 0);
  for (const { url, referer } of tileRequests) {
    assert.match(url.pathname, /^\/maps\/satellite-v4\/\d+\/\d+\/\d+\.jpg$/);
    assert.equal(url.searchParams.get('key'), 'fixture-map-key');
    assert.equal(referer, origin + '/');
  }
  await page.getByRole('link', { name: '© MapTiler' }).waitFor();
  assert.equal(await gpsPath.getAttribute('d'), pathBefore);
  assert.equal(await routeMap.locator('.activity-route-grid').count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await routeMap.evaluate((map) => map.getBoundingClientRect().right <= window.innerWidth));
  assert.ok(await verifyMetricGrid() > desktopMetricRows);
  await page.setViewportSize({ width: 1280, height: 720 });
  await satellite.click();
  assert.equal(await page.locator('.activity-route-tiles img').count(), 0);
  assert.equal(await satellite.getAttribute('aria-pressed'), 'false');
  assert.ok(await routeMap.locator('.activity-route-grid').count() > 0);
  rejectImagery = true;
  await page.reload();
  await page.getByText('Satellite imagery couldn’t load. Showing the GPS route.').waitFor();
  assert.equal(await satellite.getAttribute('aria-pressed'), 'false');
  assert.ok(await routeMap.locator('.activity-route-grid').count() > 0);
  assert.equal(await gpsPath.getAttribute('d'), pathBefore);
  rejectImagery = false;
  await satellite.click();
  await waitForSatelliteTiles();
  assert.equal(await satellite.getAttribute('aria-pressed'), 'true');
  await charts.getByRole('button', { name: 'Heart rate', exact: true }).click();
  await page.getByRole('img', { name: 'Heart rate chart in bpm' }).waitFor();
  const heartRateChart = page.getByRole('img', { name: 'Heart rate chart in bpm' });
  const chartBounds = await heartRateChart.boundingBox();
  const hoverChart = (fraction) => heartRateChart.hover({ position: { x: chartBounds.width * fraction, y: chartBounds.height / 2 } });
  await hoverChart(.1);
  await tooltip.getByText('0:00 elapsed', { exact: true }).waitFor();
  await tooltip.getByText('Heart rate 140 bpm', { exact: true }).waitFor();
  await hoverChart(.95);
  await tooltip.getByText('0:15 elapsed', { exact: true }).waitFor();
  await tooltip.getByText('Heart rate 172 bpm', { exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Workout charts' }).hover();
  await tooltip.waitFor({ state: 'hidden' });
  await heartRateChart.press('End');
  await tooltip.getByText('Heart rate 172 bpm', { exact: true }).waitFor();
  assert.equal(await page.getByRole('slider', { name: 'Explore workout timeline' }).count(), 0);
  assert.equal(await page.getByText('Zoom to a time range').count(), 0);
  await charts.getByRole('button', { name: 'Pace', exact: true }).click();
  await page.getByRole('img', { name: 'Pace chart in min/km' }).waitFor();
  await tooltip.getByText('Pace 7:30 min/km', { exact: true }).waitFor();
  await page.getByRole('img', { name: 'Pace chart in min/km' }).press('Escape');
  await tooltip.waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('img', { name: 'workout.png' }).count(), 0);
  assert.ok(!rpcCalls.includes('athlete_get_activity_media'));
  await page.getByText('1 screenshot', { exact: true }).click();
  const image = page.getByRole('img', { name: 'workout.png' });
  await image.waitFor();
  await page.waitForFunction(() => document.querySelector('img[alt="workout.png"]')?.naturalWidth > 0);
  const screenshotDownload = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download workout.png' }).click();
  assert.equal((await screenshotDownload).suggestedFilename(), 'workout.png');
  await page.getByText('1 screenshot', { exact: true }).click();

  await page.getByText('Attach screenshots', { exact: true }).click();
  const files = page.getByLabel('Choose screenshots');
  const screenshot = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 20;
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await files.setInputFiles({ name: 'new-map.png', mimeType: 'image/png', buffer: Buffer.from(screenshot, 'base64') });
  fixture.rejectUpload = true;
  await page.getByRole('button', { name: 'Save screenshot group' }).click();
  await page.getByRole('alert').getByText('This operation is unavailable for your account.').waitFor();
  fixture.rejectUpload = false;
  await page.getByRole('button', { name: 'Save screenshot group' }).click();
  await page.getByText('Screenshot group saved.', { exact: true }).waitFor();
  await page.reload();
  await waitForHeading(page, 'Workout summary');
  assert.equal(await page.locator('.activity-screenshot-group').count(), 2);
  assert.equal(await page.locator('.activity-screenshot-group img').count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.locator('.activity-visuals').evaluate((element) =>
    element.scrollWidth <= element.clientWidth && element.getBoundingClientRect().right <= window.innerWidth));
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.getByRole('link', { name: 'Back to activities' }).click();
  await waitForHeading(page, 'Activity history');
  assert.equal(await page.getByRole('button', { name: 'Speak activity' }).count(), 0);
  assert.equal(await page.getByRole('link', { name: 'Details', exact: true }).count(), 0);
  const activityRow = page.locator('.athlete-linked-activity').first();
  await activityRow.getByRole('button', { name: 'Edit', exact: true }).click();
  const editActivity = page.getByRole('dialog', { name: 'Edit activity' });
  await editActivity.getByRole('button', { name: 'Cancel', exact: true }).click();
  const deletePrompt = page.waitForEvent('dialog').then(async (dialog) => {
    await dialog.dismiss();
    return dialog.message();
  });
  await activityRow.getByRole('button', { name: 'Delete', exact: true }).click();
  assert.match(await deletePrompt, /Delete this run/);
  const activityDateCell = await activityRow.locator('.athlete-timeline-date').boundingBox();
  await page.mouse.click(activityDateCell.x + 5, activityDateCell.y + 5);
  await waitForHeading(page, 'Workout summary');
  assert.equal(page.url(), activityUrl);

  delete fixture.details.samples;
  await page.reload();
  await waitForHeading(page, 'Workout summary');
  await page.getByText('This activity has no saved GPS points.', { exact: false }).waitFor();
  assert.equal(await satellite.count(), 0);
  assert.equal(await page.locator('.activity-route-tiles img').count(), 0);
  await page.getByText('Workout file not uploaded.', { exact: true }).waitFor();
  const start = Date.parse(activity.created_at);
  const points = Array.from({ length: 121 }, (_, index) => (
    '<trkpt lat="' + (17 + index * .00022483) + '" lon="78"><ele>' + (12 + index / 10) + '</ele>'
    + '<time>' + new Date(start + index * 10_000).toISOString() + '</time>'
    + '<extensions><t:TrackPointExtension><t:hr>' + (index === 120 ? 176 : 140)
    + '</t:hr><t:cad>160</t:cad></t:TrackPointExtension></extensions></trkpt>'
  ));
  const gpx = '<gpx xmlns="http://www.topografix.com/GPX/1/1" xmlns:t="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">'
    + '<trk><trkseg>' + points.join('') + '</trkseg></trk></gpx>';
  const attachWorkout = async (xml) => {
    const picker = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Attach workout file' }).click();
    await (await picker).setFiles({ name: 'samsung-run.gtx', mimeType: 'application/xml', buffer: Buffer.from(xml) });
  };
  await attachWorkout(gpx.replaceAll('2026-11-20', '2026-11-19'));
  await page.getByText(/This file is dated .* Open the activity for that date/).waitFor();
  assert.ok(!rpcCalls.includes('athlete_save_activity_with_media'));
  await attachWorkout(gpx);
  const review = page.getByRole('dialog', { name: 'Attach workout data' });
  fixture.rejectUpload = true;
  await review.getByRole('button', { name: 'Attach file' }).click();
  await review.getByText('This operation is unavailable for your account.').waitFor();
  assert.equal(fixture.details.samples, undefined);
  fixture.rejectUpload = false;
  await review.getByRole('button', { name: 'Attach file' }).click();
  await review.waitFor({ state: 'hidden' });
  await page.reload();
  await charts.getByRole('button', { name: 'Heart rate', exact: true }).click();
  await page.getByRole('img', { name: 'Heart rate chart in bpm' }).waitFor();
  await heartRateChart.press('End');
  await tooltip.getByText('Heart rate 176 bpm', { exact: true }).waitFor();
  await charts.getByRole('button', { name: 'Cadence', exact: true }).click();
  await page.getByRole('img', { name: 'Cadence chart in spm' }).waitFor();
  await charts.getByRole('button', { name: 'Elevation', exact: true }).click();
  await page.getByRole('img', { name: 'Elevation chart in m' }).waitFor();
  await page.getByRole('img', { name: 'GPS route with start and finish' }).waitFor();
  assert.equal(await page.locator('.activity-screenshot-group').count(), 2);
  assert.equal(fixture.details.metrics.steps, 3200);
  assert.equal(fixture.activity.notes, 'Evening track workout');
  const originalDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download samsung-run.gtx' }).click();
  const original = await originalDownload;
  assert.equal(original.suggestedFilename(), 'samsung-run.gtx');
  assert.equal(await readFile(await original.path(), 'utf8'), gpx);

  await page.getByRole('link', { name: 'Back to activities' }).click();
  await waitForHeading(page, 'Activity history');
  assert.equal(await page.getByRole('button', { name: 'Read screenshots', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Import workout file', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Add activity', exact: true }).click();
  const draft = page.getByRole('dialog', { name: 'Add activity' });
  await draft.getByRole('button', { name: 'Read screenshots', exact: true }).waitFor();
  await draft.getByRole('button', { name: 'Import workout file', exact: true }).waitFor();
  await draft.getByLabel('Notes (optional)').fill('My manual workout note');
  await draft.getByLabel('Workout file', { exact: true }).setInputFiles({
    name: 'session.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(gpx),
  });
  await draft.getByText('session.gpx', { exact: true }).waitFor();
  const workoutScreenshot = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 620;
    canvas.height = 230;
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = 'black';
    context.font = '32px sans-serif';
    context.fillText('Workout duration', 28, 65);
    context.fillText('19:50', 28, 112);
    context.fillText('3.00 km', 28, 165);
    return canvas.toDataURL().split(',')[1];
  });
  await page.locator('input[type="file"][multiple]').setInputFiles({
    name: 'workout-summary.png', mimeType: 'image/png', buffer: Buffer.from(workoutScreenshot, 'base64'),
  });
  await waitForHeading(page, 'Confirm understood details');
  await page.getByRole('checkbox', { name: /I have checked the detected details/ }).check();
  await page.getByRole('button', { name: 'Add info' }).click();
  const screenshotReview = draft;
  await screenshotReview.getByText('1 screenshot ready', { exact: true }).waitFor();
  assert.equal(await draft.getByLabel('Notes (optional)').inputValue(), 'My manual workout note');
  await screenshotReview.getByRole('combobox', { name: 'Save to' }).click();
  await page.getByRole('option', { name: /Evening track workout/ }).click();
  await screenshotReview.getByRole('button', { name: 'Update existing activity' }).click();
  await screenshotReview.waitFor({ state: 'hidden' });
  const savedActivity = page.getByRole('link', { name: /Open Run on/ });
  await savedActivity.first().waitFor();
  assert.equal(await savedActivity.count(), 1);
  assert.ok(rpcCalls.includes('athlete_save_activity_with_media'));
  assert.equal(fixture.activity.notes, 'My manual workout note');
  assert.ok(fixture.media.some((entry) => entry.name === 'session.gpx' && entry.mime === 'application/octet-stream'));

  fixture.otherActivity = { ...activity, id: 'a0000000-0000-4000-8000-000000000002', activity_date: '2026-11-19', notes: 'Screenshot copy' };
  fixture.otherMedia = [{ ...fixture.media[0], id: 'other-screenshot', batch_id: 'other-batch' }];
  await savedActivity.press('Enter');
  await page.getByRole('button', { name: 'Combine activities', exact: true }).click();
  const combine = page.getByRole('dialog', { name: 'Combine activities' });
  await combine.getByRole('combobox', { name: 'Other activity' }).click();
  await page.getByRole('option', { name: /Screenshot copy/ }).click();
  fixture.rejectUpload = true;
  const submit = combine.getByRole('button', { name: 'Combine into this activity' });
  await submit.click();
  await combine.getByRole('alert').getByText('This operation is unavailable for your account.').waitFor();
  fixture.rejectUpload = false;
  await submit.click();
  await combine.waitFor({ state: 'hidden' });
  await page.reload();
  await overview.waitFor();
  assert.equal(await page.locator('.activity-screenshot-group').count(), 4);
  await page.getByRole('link', { name: 'Back to activities' }).click();
  await waitForHeading(page, 'Activity history');
  assert.equal(await page.getByRole('link', { name: /Open Run on/ }).count(), 1);
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  const recentActivity = page.locator('.athlete-activity-list .athlete-linked-activity').first();
  await recentActivity.locator('.athlete-activity-icon').scrollIntoViewIfNeeded();
  const icon = await recentActivity.locator('.athlete-activity-icon').boundingBox();
  await page.mouse.click(icon.x + icon.width / 2, icon.y + icon.height / 2);
  await waitForHeading(page, 'Workout summary');
  assert.equal(page.url(), activityUrl);
});

test('matching passwords open a new private workspace without email confirmation', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const newUser = { ...user, id: 'a0000000-0000-4000-8000-000000000002', email: 'new@example.test',
    user_metadata: { first_name: 'New', last_name: 'Member' } };
  const newSession = sessionFor(newUser);
  const { page, rpcCalls } = await newPage(browser, undefined, undefined, undefined, undefined, newSession);
  const signOut = () => page.locator('.sidebar').getByRole('button', { name: 'Sign out' }).click();
  await page.goto(origin + '/transactions');
  await signIn(page);
  await page.getByText(transaction.name, { exact: true }).first().waitFor();
  await signOut();
  await waitForHeading(page, 'Welcome back');
  rpcCalls.length = 0;

  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await waitForHeading(page, 'Create account');
  await page.getByLabel('First name', { exact: true }).fill('New');
  await page.getByLabel('Last name', { exact: true }).fill('Member');
  await page.getByLabel('Email address', { exact: true }).fill(newUser.email);
  const password = page.getByLabel('Password', { exact: true });
  await password.fill('Mint7!');
  const createAccount = page.getByRole('button', { name: 'Create account', exact: true });
  assert.equal(await createAccount.isDisabled(), true);
  const confirmPassword = page.getByLabel('Confirm password', { exact: true });
  await confirmPassword.fill('fixture-different-password');
  await page.getByRole('alert').getByText('The passwords do not match.').waitFor();
  assert.equal(await createAccount.isDisabled(), true);
  for (const invalidPassword of ['Ab1!', 'Mint!!', 'Mint72']) {
    await password.fill(invalidPassword);
    await confirmPassword.fill(invalidPassword);
    assert.equal(await createAccount.isDisabled(), true);
  }
  await password.fill('Mint7!');
  await confirmPassword.fill('Mint7!');
  assert.equal(await page.getByText('The passwords do not match.').count(), 0);
  const signupEndpoint = (url) => url.origin === api && url.pathname === '/auth/v1/signup';
  for (const [code, status, message] of [
    ['signup_disabled', 422, 'Email sign-up is currently disabled.'],
    ['email_address_not_authorized', 403, 'The sign-up email service is restricted.'],
    ['over_email_send_rate_limit', 429, 'Confirmation emails are temporarily limited.'],
    ['over_request_rate_limit', 429, 'Too many sign-up attempts.'],
    ['unexpected_failure', 500, 'The sign-up service is unavailable.'],
    ['request_timeout', 504, 'The signup request timed out.'],
  ]) {
    await page.route(signupEndpoint, (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      return route.fulfill({
        status, json: { code, msg: 'PRIVATE_SIGNUP_DIAGNOSTIC' },
        headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-supabase-api-version',
          'x-supabase-api-version': '2024-01-01' },
      });
    });
    await createAccount.click();
    await page.getByRole('alert').getByText(message, { exact: false }).waitFor({ timeout: 5000 });
    assert.equal(await page.getByText('PRIVATE_SIGNUP_DIAGNOSTIC').count(), 0);
    await page.unroute(signupEndpoint);
  }
  const signupRequest = page.waitForRequest((request) => request.url().startsWith(api + '/auth/v1/signup') && request.method() === 'POST');
  await createAccount.click();
  const signup = await signupRequest;
  assert.equal(signup.postDataJSON().email, newUser.email);
  assert.equal(signup.postDataJSON().password, 'Mint7!');
  assert.deepEqual(signup.postDataJSON().data, newUser.user_metadata);
  assert.equal(new URL(signup.url()).searchParams.get('redirect_to'), origin);
  await waitForHeading(page, 'No transactions yet');
  assert.equal(await page.getByRole('heading', { name: 'Check your email' }).count(), 0);
  assert.ok(rpcCalls.includes('can_open_finance_workspace'));
  assert.equal(await page.getByText(transaction.name, { exact: true }).count(), 0);
  await page.reload();
  await waitForHeading(page, 'No transactions yet');
  await signOut();
  await waitForHeading(page, 'Welcome back');
  await signIn(page);
  await page.getByText(transaction.name, { exact: true }).first().waitFor();
});

test('signup confirmation supports correcting the address and requesting another email', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const { page } = await newPage(browser);
  const pendingUser = { ...user, email: 'pending@example.test' };
  const requestPath = (path) => (url) => url.origin === api && url.pathname === '/auth/v1/' + path;
  const authResponse = (route, value, status = 200) => route.fulfill({
    status, json: value, headers: { 'access-control-allow-origin': '*' },
  });
  const resendCalls = [];
  let failResend = true;
  await page.route(requestPath('signup'), (route) => route.request().method() === 'POST'
    ? authResponse(route, { user: { ...pendingUser, email: route.request().postDataJSON().email }, session: null })
    : route.fallback());
  await page.route(requestPath('resend'), (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    resendCalls.push(route.request().postDataJSON());
    assert.equal(new URL(route.request().url()).searchParams.get('redirect_to'), origin);
    return failResend ? authResponse(route, { msg: 'Fixture resend timeout' }, 504) : authResponse(route, {});
  });

  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto(origin);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await waitForHeading(page, 'Create account');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await page.locator('.signup-fields .auth-input').evaluateAll((inputs) =>
    inputs.every((input) => input.getBoundingClientRect().right <= input.parentElement.getBoundingClientRect().right + 1)));
  await page.clock.install();
  await page.getByLabel('First name', { exact: true }).fill('New');
  await page.getByLabel('Last name', { exact: true }).fill('Member');
  const email = page.getByLabel('Email address', { exact: true });
  await email.fill(pendingUser.email);
  await page.getByLabel('Password', { exact: true }).fill('Mint7!');
  await page.getByLabel('Confirm password', { exact: true }).fill('Mint7!');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  const confirmation = page.getByRole('heading', { name: 'Check your email' });
  await confirmation.waitFor();
  assert.equal(await confirmation.evaluate((element) => element === document.activeElement), true);
  assert.equal(await page.getByText(pendingUser.email, { exact: true }).count(), 1);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const resend = page.getByRole('button', { name: 'Resend email', exact: true });
  assert.equal(await resend.isDisabled(), true);
  await page.clock.fastForward(61_000);
  await resend.click();
  await page.getByRole('alert').getByText(/could not request another email/i).waitFor();
  assert.equal(await resend.isDisabled(), true);
  failResend = false;
  await page.clock.fastForward(61_000);
  await resend.click();
  await page.getByRole('status').getByText(/another link is on its way/i).waitFor();
  assert.ok(resendCalls.every((request) => !Object.hasOwn(request, 'password')));
  assert.deepEqual(resendCalls.map(({ type, email }) => ({ type, email })), [
    { type: 'signup', email: pendingUser.email },
    { type: 'signup', email: pendingUser.email },
  ]);

  await page.getByRole('button', { name: 'Change email address' }).click();
  await waitForHeading(page, 'Create account');
  assert.equal(await email.inputValue(), pendingUser.email);
  assert.equal(await email.evaluate((element) => element === document.activeElement), true);
  await email.fill('corrected@example.test');
  assert.equal(await page.getByLabel('Password', { exact: true }).inputValue(), '');
  const createAccount = page.getByRole('button', { name: 'Create account', exact: true });
  assert.equal(await createAccount.isDisabled(), true);
  await page.getByLabel('Password', { exact: true }).fill('Mint7!');
  await page.getByLabel('Confirm password', { exact: true }).fill('Mint7!');
  await createAccount.click();
  await confirmation.waitFor();
  await page.getByText('corrected@example.test', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Back to sign in' }).click();
  await waitForHeading(page, 'Welcome back');
});

test('an administrator issues a temporary password and the user must change it to open the workspace', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const { page, rpcCalls } = await newPage(browser);
  const { page: adminPage } = await newPage(browser);
  const request = { id: fixtureId, email: user.email, requested_at: '2026-12-06T10:00:00Z' };
  const temporary = 'Temporary7!Fixture';
  const permanent = 'Mint7!';
  let pending = false;
  let locked = false;
  let rejectIssue = true;
  let rejectReplacement = true;
  const respond = (route, json, status = 200) => route.fulfill({ status, json, headers: { 'access-control-allow-origin': '*' } });

  await page.route('**/rest/v1/rpc/*', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const name = new URL(route.request().url()).pathname.split('/').at(-1);
    if (name === 'request_finance_password_reset') {
      assert.deepEqual(route.request().postDataJSON(), { p_email: request.email });
      pending = true;
      return respond(route, null);
    }
    if (name === 'can_open_finance_workspace') return respond(route, !locked);
    if (name === 'get_finance_temporary_password') return respond(route, [{ request_id: request.id, expired: false }]);
    return route.fallback();
  });
  await adminPage.route('**/rest/v1/rpc/*', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const name = new URL(route.request().url()).pathname.split('/').at(-1);
    if (name === 'get_current_finance_profile') return respond(route,
      [{ id: fixtureId, email: user.email, first_name: 'Admin', last_name: 'Example', is_admin: true }]);
    if (name === 'list_platform_users' || name === 'list_platform_user_counts' || name === 'platform_habit_counts') return respond(route, []);
    if (name === 'list_finance_password_reset_requests') return respond(route, pending ? [request] : []);
    return route.fallback();
  });
  await adminPage.route('**/functions/v1/finance-password-reset', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    assert.deepEqual(route.request().postDataJSON(), { action: 'issue', requestId: request.id });
    assert.equal(pending, true);
    if (rejectIssue) return respond(route, { error: 'Fixture could not set the temporary password.' }, 409);
    pending = false;
    locked = true;
    return respond(route, { password: temporary });
  });
  await page.route('**/functions/v1/finance-password-reset', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    assert.deepEqual(route.request().postDataJSON(), { action: 'complete', currentPassword: temporary, newPassword: permanent });
    assert.equal(locked, true);
    if (rejectReplacement) return respond(route, { error: 'Fixture could not replace the temporary password.' }, 409);
    locked = false;
    return respond(route, { updated: true });
  });

  await page.goto(origin + '/transactions');
  await page.getByRole('button', { name: 'Forgot password?', exact: true }).click();
  await page.getByLabel('Email address', { exact: true }).fill(request.email);
  await page.getByRole('button', { name: 'Request password reset', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'the administrator will review' }).waitFor();
  await adminPage.goto(origin);
  await signIn(adminPage);
  await adminPage.getByRole('button', { name: 'Password reset requests', exact: true }).click();
  await adminPage.getByRole('button', { name: 'Set temporary password', exact: true }).click();
  const dialog = adminPage.getByRole('dialog');
  const issue = dialog.getByRole('button', { name: 'Set temporary password', exact: true });
  assert.equal(await issue.isDisabled(), true);
  await dialog.getByRole('checkbox').check();
  await issue.click();
  await dialog.getByRole('alert').filter({ hasText: 'Fixture could not set' }).waitFor();
  assert.equal(pending, true);
  rejectIssue = false;
  await issue.click();
  const issuedPassword = dialog.getByRole('textbox', { name: 'Temporary password', exact: true });
  await issuedPassword.waitFor();
  assert.equal(await issuedPassword.inputValue(), temporary);
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await adminPage.getByText('No pending password reset requests.').waitFor();

  async function signInWith(password) {
    await page.getByLabel('Email address', { exact: true }).fill(request.email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Back to sign in', exact: true }).click();
  await signInWith(temporary);
  await waitForHeading(page, 'Replace your temporary password');
  await page.goto(origin + '/transactions');
  await waitForHeading(page, 'Replace your temporary password');
  assert.ok(!rpcCalls.includes('get_finance_transaction_page'));
  await page.getByLabel('Temporary password', { exact: true }).fill(temporary);
  await page.getByLabel('New password', { exact: true }).fill(permanent);
  await page.getByLabel('Confirm new password', { exact: true }).fill(permanent);
  const update = page.getByRole('button', { name: 'Update password', exact: true });
  await update.click();
  await page.getByRole('alert').filter({ hasText: 'Fixture could not replace' }).waitFor();
  assert.equal(locked, true);
  rejectReplacement = false;
  await update.click();
  await waitForHeading(page, 'Welcome back');
  await signInWith(permanent);
  await page.locator('.sidebar').getByRole('button', { name: 'Sign out', exact: true }).waitFor();
  await page.goto(origin + '/transactions');
  await page.getByText(transaction.name, { exact: true }).first().waitFor();
});

test('a previously sent recovery link only resets its account with another signed-in tab open', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const recoveryUser = { ...user, id: 'a0000000-0000-4000-8000-000000000002', email: 'recover@example.test' };
  const recoverySession = sessionFor(recoveryUser);
  const { page, rpcPaths } = await newPage(browser, undefined, undefined, undefined, undefined, recoverySession);
  await page.goto(origin + '/transactions');
  await signIn(page);
  await page.getByText(transaction.name, { exact: true }).first().waitFor();

  const recoveryTab = await page.context().newPage();
  await recoveryTab.goto(origin + '/transactions');
  const fragment = new URLSearchParams({
    type: 'recovery', access_token: recoverySession.access_token, refresh_token: recoverySession.refresh_token,
    expires_in: '3600', token_type: 'bearer',
  });
  await recoveryTab.goto(origin + '/#' + fragment);
  await waitForHeading(recoveryTab, 'Choose a new password');
  await recoveryTab.getByText(`Resetting the password for ${recoveryUser.email}.`, { exact: true }).waitFor();
  assert.equal(new URL(recoveryTab.url()).hash, '');
  assert.ok(!rpcPaths.some(([name, path]) => name === 'get_finance_transaction_page' && path === '/'));
  assert.equal(await page.getByRole('heading', { name: 'Choose a new password' }).count(), 0);

  const newPassword = recoveryTab.getByLabel('New password', { exact: true });
  const confirmNewPassword = recoveryTab.getByLabel('Confirm new password', { exact: true });
  const submitReset = recoveryTab.getByRole('button', { name: 'Update password', exact: true });
  await newPassword.fill('Mint72');
  await confirmNewPassword.fill('Mint72');
  assert.equal(await submitReset.isDisabled(), true);
  await newPassword.fill('Mint7!');
  await confirmNewPassword.fill('Mint7!');
  const updatePassword = recoveryTab.waitForRequest((request) => new URL(request.url()).pathname === '/auth/v1/user' && request.method() === 'PUT');
  await submitReset.click();
  const recoveryUpdate = await updatePassword;
  assert.equal(recoveryUpdate.headers().authorization, 'Bearer ' + recoverySession.access_token);
  assert.equal(recoveryUpdate.postDataJSON().password, 'Mint7!');
  await waitForHeading(recoveryTab, 'Welcome back');
  await recoveryTab.getByRole('status').filter({ hasText: 'Sign in with your new password.' }).waitFor();
  await page.getByText(transaction.name, { exact: true }).first().waitFor({ timeout: 5000 });
  assert.equal(await page.getByRole('heading', { name: 'Choose a new password' }).count(), 0);
});

test('investment grand totals show outstanding friend funds and realised gains after losses', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const { page } = await newPage(browser);
  const regular = {
    id: 'active', name: 'Active investment', investment_type: 'Fund', investment_type_id: 'fund', status: 'active',
    principal_amount: 1000.25, invested_on: '2026-11-01', accounting_mode: 'return_to_funding', funding_account_id: 'bank',
    profit_amount: null, final_amount: null, current_estimated_value: 180, target_amount: null, maturity_date: null,
  };
  const settled = { ...regular, id: 'settled', name: 'Settled investment', status: 'settled', principal_amount: 2000.10,
    profit_amount: 100.25, final_amount: 2100.35, settled_on: '2026-11-03' };
  const legacy = { ...settled, id: 'linked-ipo', name: 'Linked IPO', principal_amount: 700, profit_amount: -10.20 };
  const withdrawals = [
    { investment_id: 'active', amount_received: 1020.30, capital_return: 1000.25, profit_amount: 20.05 },
    { investment_id: 'settled', amount_received: 2040.15, capital_return: 2000.10, profit_amount: 40.05 },
  ];
  const ipo = { company: 'Example IPO', application_date: '2026-11-01' };
  const refund = { ...ipo, amount: 1500, not_allotted: true, friend_funds_outstanding: 1500 };
  const unpaidProfit = { ...ipo, amount: 700, friend_funds_outstanding: 700, realized_profit_loss: 50 };
  const applications = [
    { ...ipo, amount: 500.25, realized_profit_loss: 32.47, present_total_value: 3000 },
    { ...ipo, amount: 1200, invested_amount: 700, realized_profit_loss: -10.20 },
    { ...ipo, amount: 200.57, present_total_value: 0 },
    { ...ipo, amount: 900 },
    { ...ipo, amount: 1000, friend_funds_outstanding: 1000 },
    refund,
    unpaidProfit,
    { ...ipo, amount: 300, realized_profit_loss: 100, friend_repayment: { received_amount: 325 } },
  ];
  const tables = new Map([
    ['investments', [regular, settled, legacy]],
    ['investment_types', [{ id: 'fund', name: 'Fund' }]],
    ['investment_withdrawals', withdrawals],
  ]);
  let ipoUnavailable = true;
  await page.route((url) => url.origin === api && (tables.has(url.pathname.split('/').at(-1))
    || /\/rpc\/(get_ipo_portfolio|ipo_finance_links)$/.test(url.pathname)), (route) => {
    const request = route.request();
    const name = new URL(request.url()).pathname.split('/').at(-1);
    const headers = { 'access-control-allow-origin': '*' };
    if (request.method() === 'GET' && tables.has(name)) {
      const rows = tables.get(name);
      return route.fulfill({ json: rows, headers: { ...headers, 'content-range': `0-${rows.length - 1}/${rows.length}`,
        'access-control-expose-headers': 'content-range' } });
    }
    if (request.method() !== 'POST') return route.fallback();
    if (name === 'ipo_finance_links') return route.fulfill({ json: { accounts: [], investments: [{ id: legacy.id }] }, headers });
    if (ipoUnavailable) return route.fulfill({ status: 404, json: { code: 'PGRST202' }, headers });
    return route.fulfill({ json: { applications, demat_accounts: [] }, headers });
  });

  await page.goto(origin + '/investments');
  await signIn(page);
  const capital = page.locator('.metric-card').filter({ hasText: 'Grand total invested' });
  const result = page.locator('.metric-card').filter({ hasText: 'Grand total net profit / loss' });
  await capital.getByText('₹3,000.35', { exact: true }).waitFor();
  await result.getByText('₹120.3', { exact: true }).waitFor();
  const realised = page.locator('.metric-card').filter({ has: page.getByText('Realised profit / loss', { exact: true }) });
  await realised.getByText('₹120.3', { exact: true }).waitFor();
  await result.getByText('Regular investments only · IPO totals unavailable').waitFor();

  ipoUnavailable = false;
  await capital.getByRole('button', { name: 'Retry IPO totals' }).click();
  await capital.getByText('₹7,601.17', { exact: true }).waitFor();
  await result.getByText('₹167.57', { exact: true }).waitFor();
  Object.assign(refund, { friend_funds_outstanding: null, friend_repayment: { received_amount: 1500 } });
  Object.assign(unpaidProfit, { friend_funds_outstanding: null, friend_repayment: { received_amount: 750 } });
  regular.current_estimated_value = 220;
  await page.reload();
  await capital.getByText('₹5,401.17', { exact: true }).waitFor();
  await result.getByText('₹217.57', { exact: true }).waitFor();
});

test('IPO details calculates the result from present value and unlocks the friend repayment checklist', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const accounts = ['Funding bank', 'Receiving bank'].map((name, index) => ({
    id: 'bank-' + index, name, opening_balance: 1000, opening_balance_date: '2026-01-01',
    is_liability: false, is_active: true, deleted_at: null,
  }));
  const { page } = await newPage(browser, [], undefined, undefined, { accounts, types: [], categories: [], links: [], recurring: [] });
  const pending = { expected_amount: 200, received_amount: null, received_on: null, account_name: null };
  const allottedRepayment = { ...pending, expected_amount: 240 };
  const indiaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' });
  const first = { id: 'friend', company_id: 'test-ipo', company: 'Checklist IPO', holder: 'Vishnu', demat: 'Demat',
    listing_date: indiaDate.format(new Date()),
    funding_account_id: 'bank-0', demat_account_id: 'friend-demat', can_manage_application: true,
    application_date: '2026-11-01', funding_account_name: 'Funding bank', amount: 200, issue_price: 200, lot_size: 1, lots: 1 };
  const demats = [{ id: 'friend-demat', holder: 'Vishnu', demat: 'Demat', designation: 'friend' },
    { id: 'personal-demat', holder: 'Personal', demat: 'Demat', designation: 'self' }];
  const applications = [
    first,
    { ...first, id: 'other', holder: 'Rahul', friend_repayment: pending, not_allotted: true,
      listing_date: indiaDate.format(new Date(Date.now() - 86_400_000)) },
    { ...first, id: 'self', holder: 'Personal', demat_account_id: 'personal-demat', not_allotted: true },
  ];
  const selfUnblocks = [];
  let denied = true;
  let receipts = 0;
  let rejectCorrection = true;
  let rejectApplicationEdit = true;
  let rejectDelete = true;
  await page.route(/\/rest\/v1\/rpc\/(get_ipo_portfolio|get_self_ipo_unblocks|confirm_self_ipo_unblock|get_pending_ipo_repayments|get_ipo_friend_balances|save_ipo_allotment_result|record_ipo_friend_repayment|update_ipo_portfolio_application|archive_ipo_portfolio_application)$/, (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fallback();
    const json = (value, status = 200) => route.fulfill({ status, json: value, headers: { 'access-control-allow-origin': '*' } });
    const name = new URL(request.url()).pathname.split('/').at(-1);
    if (name === 'get_ipo_portfolio') return json({ applications, demat_accounts: demats, allotment_date_supported: true });
    if (name === 'get_self_ipo_unblocks') return json(selfUnblocks);
    if (name === 'confirm_self_ipo_unblock') {
      assert.equal(request.postDataJSON().p_application_id, 'self');
      selfUnblocks.push('self');
      return json('2026-12-10');
    }
    if (name === 'get_pending_ipo_repayments') return json(applications
      .filter((application) => application.friend_repayment && !application.friend_repayment.received_on)
      .map((application) => ({
        application_id: application.id, holder: application.holder, company: application.company,
        amount_due: application.friend_repayment.expected_amount, result_recorded_on: '2026-12-02', days_waiting: 2,
      })));
    if (name === 'get_ipo_friend_balances') return json(applications
      .filter((application) => application.id !== 'self' && !application.friend_repayment?.received_on)
      .map((application) => ({
        friend_id: application.id, holder: application.holder,
        awaiting_result: application.friend_repayment ? 0 : application.amount,
        awaiting_repayment: application.friend_repayment?.expected_amount ?? 0,
        total_outstanding: application.friend_repayment?.expected_amount ?? application.amount,
      })));
    const input = request.postDataJSON();
    assert.equal(input.p_application_id, first.id);
    if (name === 'update_ipo_portfolio_application') {
      assert.equal(input.p_draft.issue_price, '210');
      assert.equal(input.p_draft.demat_id, 'friend-demat');
      if (rejectApplicationEdit) return json({ code: '42501' }, 403);
      Object.assign(first, { issue_price: 210, amount: 210 });
      return json(null);
    }
    if (name === 'archive_ipo_portfolio_application') {
      if (rejectDelete) return json({ code: '42501' }, 403);
      applications.splice(applications.indexOf(first), 1);
      return json(null);
    }
    if (name === 'save_ipo_allotment_result') {
      const value = receipts ? 180 : 240;
      assert.deepEqual(input, { p_application_id: first.id, p_allotted: true, p_present_total_value: value });
      if (receipts && rejectCorrection) return json({ code: '42501' }, 403);
      const result = { not_allotted: false, realized_profit_loss: null, present_total_value: value, invested_amount: null };
      Object.assign(first, result, { friend_repayment: { ...(first.friend_repayment ?? allottedRepayment), expected_amount: value } });
      return json(result);
    }
    assert.equal(input.p_account_id, 'bank-1');
    assert.equal(input.p_amount, 240);
    if (denied) return json({ code: '42501' }, 403);
    receipts++;
    const repayment = { ...allottedRepayment, received_amount: 240, received_on: '2026-12-04', account_name: 'Receiving bank' };
    Object.assign(first, { friend_repayment: repayment, can_change: false });
    return json(repayment);
  });
  await page.goto(origin + '/investments/ipo');
  await signIn(page);
  const main = page.getByRole('main');
  const pendingTable = page.getByRole('table', { name: 'Awaiting payment' });
  const reminder = page.getByRole('dialog', { name: 'Pending IPO repayments' });
  await reminder.getByText('Rahul', { exact: true }).waitFor();
  await reminder.getByText('₹200', { exact: true }).waitFor();
  await reminder.getByRole('link', { name: 'View pending repayments', exact: true }).click();
  await pendingTable.getByText('Rahul', { exact: true }).waitFor();
  await main.getByRole('link', { name: 'Back to portfolio', exact: true }).click();
  const pendingAmounts = main.getByRole('button', { name: /^Pending IPO amounts/ });
  const awaitingResult = main.getByRole('region', { name: 'Awaiting result', exact: true });
  const awaitingRepayment = main.getByRole('region', { name: 'Awaiting repayment', exact: true });
  const periodFilter = main.getByRole('combobox', { name: 'Application date range', exact: true });
  const companySearch = main.getByRole('searchbox', { name: 'Search company names', exact: true });
  await pendingAmounts.getByText('₹400', { exact: true }).waitFor();
  await periodFilter.click();
  await page.getByRole('option', { name: 'This week', exact: true }).click();
  await companySearch.fill('Unrelated company');
  await main.getByText('No matching company', { exact: true }).waitFor();
  await pendingAmounts.getByText('₹400', { exact: true }).waitFor();
  await pendingAmounts.click();
  await awaitingResult.getByText('Vishnu', { exact: true }).waitFor();
  await awaitingRepayment.getByText('Rahul', { exact: true }).waitFor();
  assert.equal(await awaitingResult.getByText('Rahul', { exact: true }).count(), 0);
  assert.equal(await awaitingRepayment.getByText('Vishnu', { exact: true }).count(), 0);
  await awaitingResult.getByRole('button', { name: /Record result for Checklist IPO/ }).click();
  await page.getByRole('dialog', { name: 'Record IPO result' }).getByRole('button', { name: 'Cancel' }).click();
  await pendingAmounts.click();
  await companySearch.clear();
  await periodFilter.click();
  await page.getByRole('option', { name: 'All time', exact: true }).click();
  const openFriendBalances = () => main.getByRole('link', { name: 'Money with friends', exact: true }).click();
  const friendTable = page.getByRole('table', { name: 'Outstanding by friend' });
  await openFriendBalances();
  await waitForHeading(page, 'Money with friends');
  const vishnuBalance = friendTable.getByRole('row').filter({ hasText: 'Vishnu' });
  await vishnuBalance.waitFor();
  assert.deepEqual(await vishnuBalance.getByRole('cell').allTextContents(), ['Vishnu', '₹200', '₹0', '₹200']);
  assert.equal(await friendTable.getByText('Personal', { exact: true }).count(), 0);
  await main.getByRole('link', { name: 'Back to portfolio', exact: true }).click();
  const openDetails = () => page.getByRole('button', { name: /^Checklist IPO\b/ }).click();
  await openDetails();
  assert.equal(await page.getByRole('button', { name: /^Check allotment\b/ }).count(), 0);
  assert.equal(await reminder.count(), 0);
  const checklist = page.getByRole('region', { name: 'Friend repayments' });
  const mark = checklist.getByRole('checkbox', { name: 'Mark repayment received from Vishnu', exact: true });
  assert.equal(await mark.count(), 0);
  assert.equal(await checklist.getByRole('checkbox').count(), 1);
  await page.getByRole('button', { name: 'Record result', exact: true }).click();
  const resultForm = page.getByRole('dialog', { name: 'Record IPO result' });
  const selectResult = resultForm.getByRole('combobox', { name: 'Result', exact: true });
  const saveResult = resultForm.getByRole('button', { name: 'Save result', exact: true });
  const presentValue = resultForm.getByLabel('Present total value (₹)', { exact: true });
  await selectResult.click();
  const options = page.getByRole('listbox').getByRole('option');
  assert.deepEqual(await options.allTextContents(), ['Allotted', 'Not allotted']);
  await page.getByRole('option', { name: 'Not allotted', exact: true }).click();
  assert.equal(await presentValue.count(), 0);
  await selectResult.click();
  await page.getByRole('option', { name: 'Allotted', exact: true }).click();
  assert.equal(await presentValue.getAttribute('required'), '');
  assert.equal(await resultForm.getByLabel('Net amount (₹)', { exact: true }).count(), 0);
  await saveResult.click();
  await resultForm.getByRole('alert').waitFor();
  await presentValue.fill('0');
  await resultForm.getByText('Loss ₹200', { exact: true }).waitFor();
  await presentValue.fill('200');
  await resultForm.getByText('Break even ₹0', { exact: true }).waitFor();
  await presentValue.fill('240');
  await resultForm.getByText('Profit ₹40', { exact: true }).waitFor();
  await saveResult.click();
  await page.getByRole('cell').getByText('Profit ₹40', { exact: true }).waitFor();
  await main.getByRole('button', { name: 'Back to list', exact: true }).click();
  await pendingAmounts.getByText('₹440', { exact: true }).waitFor();
  await pendingAmounts.click();
  await awaitingRepayment.getByText('Vishnu', { exact: true }).waitFor();
  assert.equal(await awaitingResult.getByText('Vishnu', { exact: true }).count(), 0);
  await awaitingRepayment.getByRole('button', { name: /Record repayment for Checklist IPO · Vishnu/ }).click();
  await page.getByRole('dialog', { name: 'Confirm friend repayment' }).getByRole('button', { name: 'Cancel' }).click();

  await openFriendBalances();
  await vishnuBalance.waitFor();
  assert.deepEqual(await vishnuBalance.getByRole('cell').allTextContents(), ['Vishnu', '₹0', '₹240', '₹240']);
  await main.getByRole('link', { name: 'Back to portfolio', exact: true }).click();
  await main.getByRole('link', { name: 'Pending repayments', exact: true }).click();
  await waitForHeading(page, 'Pending repayments');
  const vishnu = pendingTable.getByRole('row').filter({ hasText: 'Vishnu' });
  for (const value of ['Checklist IPO', '₹240', '02 Dec 2026', '2 days']) {
    await vishnu.getByText(value, { exact: true }).waitFor();
  }
  assert.equal(await pendingTable.getByText('Personal', { exact: true }).count(), 0);
  await page.locator('.sidebar').getByRole('link', { name: 'Dashboard', exact: true }).click();
  const dashboardTable = page.getByRole('table', { name: 'Pending IPO repayments' });
  await dashboardTable.getByText('Vishnu', { exact: true }).waitFor();
  await main.getByRole('link', { name: 'View pending repayments', exact: true }).click();
  await pendingTable.getByText('Vishnu', { exact: true }).waitFor();
  await main.getByRole('link', { name: 'Back to portfolio', exact: true }).click();
  await openDetails();

  await mark.click();
  const form = page.getByRole('dialog', { name: 'Confirm friend repayment' });
  await form.waitFor();
  assert.equal(await mark.isChecked(), false);
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  await form.waitFor({ state: 'hidden' });
  await mark.click();
  await form.getByRole('combobox', { name: 'Receiving account', exact: true }).click();
  await page.getByRole('option', { name: 'Receiving bank', exact: true }).click();
  const record = form.getByRole('button', { name: 'Record repayment', exact: true });
  await record.click();
  await form.getByRole('alert').waitFor();
  assert.equal(await mark.isChecked(), false);
  denied = false;
  await record.click();
  await form.waitFor({ state: 'hidden' });

  const received = checklist.getByRole('checkbox', { name: 'Repayment received from Vishnu', exact: true });
  assert.equal(await received.isChecked(), true);
  await checklist.getByText(/Receiving bank/).waitFor();
  assert.equal(await checklist.getByRole('checkbox', { name: 'Mark repayment received from Rahul' }).isChecked(), false);
  await page.reload();
  await pendingAmounts.getByText('₹200', { exact: true }).waitFor();
  await openDetails();
  await page.getByRole('cell').getByText('Profit ₹40', { exact: true }).waitFor();
  assert.equal(await reminder.count(), 0);
  assert.equal(await received.isChecked(), true);
  const closed = page.getByRole('row').filter({ hasText: 'Rahul' });
  await closed.getByText('Result editing closed', { exact: true }).waitFor();
  assert.equal(await closed.getByRole('button', { name: 'Edit result', exact: true }).count(), 0);
  const paid = page.getByRole('row').filter({ hasText: 'Vishnu' });
  await paid.getByRole('button', { name: 'Edit result', exact: true }).click();
  const editResult = page.getByRole('dialog', { name: 'Edit IPO result' });
  const editAmount = editResult.getByLabel('Present total value (₹)', { exact: true });
  assert.equal(await editAmount.inputValue(), '240');
  await editAmount.fill('180');
  await editResult.getByRole('button', { name: 'Save result', exact: true }).click();
  await editResult.getByRole('alert').waitFor();
  assert.equal(first.present_total_value, 240);
  rejectCorrection = false;
  await editResult.getByRole('button', { name: 'Save result', exact: true }).click();
  await paid.getByText('Loss ₹20', { exact: true }).waitFor();
  await page.reload();
  await openDetails();
  await paid.getByText('Loss ₹20', { exact: true }).waitFor();
  assert.equal(await received.isChecked(), true);
  await checklist.getByText('₹240', { exact: true }).waitFor();
  await openFriendBalances();
  await friendTable.getByText('Rahul', { exact: true }).waitFor();
  assert.equal(await vishnuBalance.count(), 0);
  await main.getByRole('link', { name: 'Back to portfolio', exact: true }).click();
  await main.getByRole('link', { name: 'Pending repayments', exact: true }).click();
  await pendingTable.getByText('Rahul', { exact: true }).waitFor();
  assert.equal(await pendingTable.getByText('Vishnu', { exact: true }).count(), 0);
  await page.locator('.sidebar').getByRole('link', { name: 'Dashboard', exact: true }).click();
  await dashboardTable.getByText('Rahul', { exact: true }).waitFor();
  assert.equal(await dashboardTable.getByText('Vishnu', { exact: true }).count(), 0);
  assert.equal(receipts, 1);

  await page.goto(origin + '/investments/ipo');
  await openDetails();
  const editApplication = paid.getByRole('button', { name: 'Edit Checklist IPO application for Vishnu', exact: true });
  const deleteApplication = paid.getByRole('button', { name: 'Delete Checklist IPO application for Vishnu', exact: true });
  await deleteApplication.waitFor();
  await paid.getByRole('button', { name: 'Edit result', exact: true }).waitFor();
  await editApplication.click();
  const applicationForm = page.getByRole('dialog', { name: 'Edit IPO application' });
  await applicationForm.getByLabel('Issue price per share (₹)', { exact: true }).fill('210');
  await applicationForm.getByRole('button', { name: 'Choose demat accounts', exact: true }).click();
  await applicationForm.getByText(/received repayment stay the same/).waitFor();
  const saveApplication = applicationForm.getByRole('button', { name: 'Save changes', exact: true });
  await saveApplication.click();
  await applicationForm.getByRole('alert').waitFor();
  assert.equal(first.amount, 200);
  rejectApplicationEdit = false;
  await saveApplication.click();
  await applicationForm.waitFor({ state: 'hidden' });
  await page.reload();
  await openDetails();
  await paid.getByText('₹210', { exact: true }).waitFor();
  await checklist.getByText('₹240', { exact: true }).waitFor();

  const accepted = () => page.once('dialog', async (confirmation) => {
    assert.match(confirmation.message(), /linked funding and repayment entries/);
    await confirmation.accept();
  });
  accepted();
  await deleteApplication.click();
  await page.getByRole('alert').filter({ hasText: 'This operation is unavailable for your account.' }).waitFor();
  await paid.waitFor();
  rejectDelete = false;
  accepted();
  await deleteApplication.click();
  await paid.waitFor({ state: 'hidden' });
  await page.reload();
  await openDetails();
  assert.equal(await paid.count(), 0);
  await closed.waitFor();
  const ownUnblock = page.getByRole('checkbox', { name: 'Confirm mandate unblocked for Checklist IPO · Personal' });
  await ownUnblock.click();
  await page.getByText('Mandate unblocked').waitFor();
  assert.equal(await ownUnblock.isChecked(), true);
  await page.reload();
  await openDetails();
  assert.equal(await ownUnblock.isChecked(), true);
});

test('friends’ demat accounts save optional private UPI and PAN details separately', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const { page, rpcCalls } = await newPage(browser);
  const id = 'd0000000-0000-4000-8000-000000000001';
  const demats = [];
  let reference = null;
  let rejectWrite = false;
  await page.route((url) => url.origin === api && /\/rpc\/(?:get_ipo_portfolio|save_ipo_demat_account|update_ipo_demat_account|get_ipo_demat_reference|save_ipo_demat_with_reference)$/.test(url.pathname), (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fallback();
    const name = new URL(request.url()).pathname.split('/').pop();
    const json = (value, status = 200) => route.fulfill({ status, json: value, headers: { 'access-control-allow-origin': '*' } });
    if (name === 'get_ipo_portfolio') return json({ applications: [], demat_accounts: demats });
    const args = request.postDataJSON();
    if (name === 'get_ipo_demat_reference') {
      assert.equal(args.p_demat_id, id);
      return json(reference);
    }
    if (name === 'save_ipo_demat_with_reference') {
      assert.equal(args.p_demat_id, demats.length ? id : null);
      if (rejectWrite) return json({ code: '42501', message: 'Permission denied' }, 403);
      reference = args.p_upi_id || args.p_pan ? { upiId: args.p_upi_id, pan: args.p_pan } : null;
      demats.splice(0, demats.length, { id, holder: args.p_holder_name, demat: 'Demat', broker: '', designation: 'friend' });
      return json(id);
    }
    const editing = name === 'update_ipo_demat_account';
    assert.deepEqual(Object.keys(args).sort(), [
      'p_broker', ...(editing ? ['p_demat_id'] : []), 'p_designation', 'p_holder_name', 'p_nickname',
    ]);
    if (editing) assert.equal(args.p_demat_id, id);
    if (rejectWrite) return json({ code: '42501', message: 'Permission denied' }, 403);
    demats.splice(0, demats.length, { id, holder: args.p_holder_name, demat: 'Demat', broker: '', designation: 'friend' });
    return json(editing ? null : id);
  });

  await page.goto(origin + '/investments/ipo/demats');
  await signIn(page);
  await page.getByRole('button', { name: 'Add new account', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Account holder name').fill('Test holder');
  await dialog.getByLabel('UPI ID (optional)', { exact: true }).fill('sample@fixture');
  await dialog.getByLabel('PAN number (optional)', { exact: true }).fill('abcdp1234e');
  await dialog.getByRole('button', { name: 'Save account' }).click();
  const edit = page.getByRole('button', { name: 'Edit Test holder' });
  await edit.waitFor();

  await page.reload();
  await edit.click();
  assert.equal(await dialog.getByLabel('PAN number (optional)', { exact: true }).count(), 0);
  await dialog.getByLabel('Account holder name').fill('Corrected holder');
  rejectWrite = true;
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(demats[0].holder, 'Test holder');
  rejectWrite = false;
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.reload();
  await page.getByRole('button', { name: 'Edit Corrected holder' }).click();
  await dialog.getByRole('button', { name: 'View or edit private details' }).click();
  const pan = dialog.getByLabel('PAN number (optional)', { exact: true });
  await pan.waitFor();
  assert.equal(await pan.getAttribute('type'), 'password');
  await dialog.getByRole('button', { name: 'Show PAN' }).click();
  assert.equal(await pan.inputValue(), 'ABCDP1234E');
  const upi = dialog.getByLabel('UPI ID (optional)', { exact: true });
  assert.equal(await upi.inputValue(), 'sample@fixture');
  await upi.fill('');
  await pan.fill('');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.reload();
  await page.getByRole('button', { name: 'Edit Corrected holder' }).click();
  await dialog.getByRole('button', { name: 'View or edit private details' }).click();
  await pan.waitFor();
  assert.equal(await pan.inputValue(), '');
  assert.equal(await upi.inputValue(), '');
  assert.ok(rpcCalls.every((name) => !/allotment_lookup/i.test(name)));
});

test('IPO details lets you add another application to the same listing before allotment', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const finance = {
    accounts: [{ id: 'bank', name: 'Bank', opening_balance: 1000, opening_balance_date: '2026-01-01', is_liability: false,
      is_active: true, deleted_at: null }],
    types: [], categories: [], links: [], recurring: [],
  };
  const { page } = await newPage(browser, [], undefined, undefined, finance);
  const indiaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' });
  const today = indiaDate.format(new Date());
  const tomorrow = indiaDate.format(new Date(Date.now() + 86400000));
  const yesterday = indiaDate.format(new Date(Date.now() - 86400000));
  const open = { id: 'first', company_id: 'same-listing', company: 'Open IPO', classification: 'Mainboard', allotment_date: tomorrow,
    application_date: yesterday, listing_date: null, holder: 'First holder', demat: 'Demat', funding_account_id: 'bank',
    issue_price: 100, lot_size: 2, company_issue_price: 100, company_lot_size: 3, amount: 200, lots: 1 };
  const applications = [open, { ...open, id: 'closed', company_id: 'closed-listing', company: 'Closed IPO', allotment_date: today }];
  const demats = [{ id: 'new-holder', holder: 'Second holder', demat: 'Demat', designation: 'self' }];
  const requests = [];
  await page.route((url) => url.origin === api && /\/rpc\/(get_ipo_portfolio|save_ipo_portfolio_applications)$/.test(url.pathname),
    (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const json = (value) => route.fulfill({ json: value, headers: { 'access-control-allow-origin': '*' } });
      if (route.request().url().endsWith('/get_ipo_portfolio')) {
        return json({ applications, demat_accounts: demats, allotment_date_supported: true, add_application_supported: true });
      }
      const input = route.request().postDataJSON();
      requests.push(input);
      applications.push({ ...open, id: 'second', holder: 'Second holder', application_date: today, amount: 300, lot_size: 3 });
      return json(['second']);
    });
  await page.goto(origin + '/investments/ipo');
  await signIn(page);
  const closed = page.getByRole('button', { name: 'Closed IPO', exact: true });
  await closed.click();
  await page.getByText('Applications closed on the allotment date.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Add another application' }).isDisabled(), true);
  await page.getByRole('button', { name: 'Back to list' }).click();
  const openCompany = page.getByRole('button', { name: 'Open IPO', exact: true });
  await openCompany.click();
  await page.getByRole('button', { name: 'Add another application' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add another application' });
  assert.equal(await dialog.getByLabel('Company name').inputValue(), 'Open IPO');
  assert.equal(await dialog.getByLabel('Shares per lot').inputValue(), '3');
  const allotmentPicker = dialog.locator('.date-picker').filter({ hasText: 'Allotment date' }).getByRole('button');
  assert.equal(await allotmentPicker.isDisabled(), true);
  await dialog.getByRole('button', { name: 'Choose demat accounts' }).click();
  await dialog.getByRole('button', { name: 'Save application' }).click();
  await page.getByRole('cell', { name: 'Second holder', exact: true }).waitFor();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].p_draft.company_id, 'same-listing');
  assert.equal(requests[0].p_draft.allotment_date, tomorrow);
  assert.deepEqual(requests[0].p_allocations, [{ demat_id: 'new-holder', lots: 1 }]);
  await page.reload();
  await openCompany.click();
  await page.getByRole('cell', { name: 'Second holder', exact: true }).waitFor();
});

test('Accounts shows only the balance available after an IPO commitment', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const accounts = [{ id: 'bank', name: 'Bank', opening_balance: 1000 }, { id: 'wallet', name: 'Wallet', opening_balance: 100 }]
    .map((account) => ({ ...account, opening_balance_date: '2026-01-01', is_liability: false, is_active: true, deleted_at: null }));
  const { page } = await newPage(browser, [], undefined, undefined, { accounts, types: [], categories: [], links: [], recurring: [] });
  await page.route(api + '/rest/v1/rpc/get_finance_scope', (route) => {
    if (route.request().method() !== 'POST' || route.request().postDataJSON().p_scope !== 'ledger') return route.fallback();
    return route.fulfill({ json: { version: 1, accounts: {
      bank: { balance: 1400, usage: 3, ipo_committed: 200 }, wallet: { balance: 100, usage: 0 },
    } }, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.goto(origin + '/accounts');
  await signIn(page);
  const bank = page.locator('.account-row').filter({ hasText: 'Bank' });
  await bank.getByText('₹1,200', { exact: true }).waitFor();
  await bank.getByText('₹200 blocked for IPOs', { exact: true }).waitFor();
  await page.locator('.account-row').filter({ hasText: 'Wallet' }).getByText('₹100', { exact: true }).waitFor();
  await page.locator('.metric-card').filter({ hasText: 'Total assets' }).getByText('₹1,300', { exact: true }).waitFor();
  await page.locator('.metric-card').filter({ hasText: 'Net position' }).getByText('₹1,300', { exact: true }).waitFor();
  await page.reload();
  await bank.getByText('₹1,200', { exact: true }).waitFor();
});

test('savings movements adjust selected accounts and appear in Analytics and Dashboard', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const funding = [
    { id: 'bank', name: 'Bank', opening_balance: 1000 },
    { id: 'wallet', name: 'Wallet', opening_balance: 200 },
    { id: 'credit', name: 'Credit card', opening_balance: 500 },
  ].map((account) => ({ ...account, opening_balance_date: '2026-01-01', is_liability: account.id === 'credit', is_active: true, deleted_at: null }));
  const savings = { id: 'holiday', name: 'Holiday', amount: 100, balance: 100, saved_on: '2026-11-01',
    storage_type: 'cash', storage_details: '', last_activity_at: '2026-11-01T00:00:00Z' };
  const { page, savingsHistoryPaths, setSavingsWriteRejected } = await newPage(browser, [], { openings: [savings], movements: [] },
    undefined, { accounts: funding, types: [], categories: [], links: [], recurring: [] });
  await page.goto(origin + '/savings');
  await signIn(page);
  const openSavings = () => page.getByRole('button', { name: /Holiday/ }).filter({ has: page.locator('.account-icon') }).click();
  await openSavings();
  await page.getByRole('button', { name: 'Add savings', exact: true }).click();
  const deposit = page.getByRole('dialog', { name: 'Add savings' });
  await deposit.getByLabel('Amount (₹)').fill('250');
  await deposit.getByRole('combobox', { name: 'From account' }).click();
  await page.getByRole('option', { name: 'Bank', exact: true }).click();
  setSavingsWriteRejected(true);
  await deposit.getByRole('button', { name: 'Record savings' }).click();
  await deposit.getByRole('alert').waitFor();
  assert.equal(await page.getByText('₹350 balance', { exact: true }).count(), 0);
  setSavingsWriteRejected(false);
  await deposit.getByRole('button', { name: 'Record savings' }).click();
  await page.getByText('₹350 balance', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Withdraw savings', exact: true }).click();
  const withdrawal = page.getByRole('dialog', { name: 'Withdraw savings' });
  await withdrawal.getByLabel('Amount (₹)').fill('50');
  await withdrawal.getByRole('combobox', { name: 'To account' }).click();
  await page.getByRole('option', { name: 'Wallet', exact: true }).click();
  await withdrawal.getByRole('button', { name: 'Record withdrawal' }).click();
  await page.getByText('₹300 balance', { exact: true }).waitFor();
  await page.reload();
  await openSavings();
  await page.getByText(/From Bank/).waitFor();
  await page.getByText(/To Wallet/).waitFor();

  await openFinancePage(page, 'Accounts');
  await page.locator('.account-row').filter({ hasText: 'Bank' }).getByText('₹750', { exact: true }).waitFor();
  await page.locator('.account-row').filter({ hasText: 'Wallet' }).getByText('₹250', { exact: true }).waitFor();
  await openFinancePage(page, 'Dashboard');
  const total = page.locator('.metric-card').filter({ hasText: 'Total savings' });
  await total.getByText('₹300', { exact: true }).waitFor();
  await total.getByText('1 savings account', { exact: true }).waitFor();
  const dashboardPosition = page.locator('.metric-card').filter({ hasText: 'Net position' });
  await dashboardPosition.getByText('₹1,000', { exact: true }).waitFor();
  const allTimePosition = await dashboardPosition.locator('.metric-value').textContent();
  assert.ok(!savingsHistoryPaths.includes('/'));
  await openFinancePage(page, 'Analysis');
  await page.getByRole('button', { name: 'All time', exact: true }).click();
  await page.getByRole('heading', { name: 'Savings by account' }).waitFor();
  await page.getByRole('button', { name: /Holiday \(Savings\).*₹300/ }).waitFor();
  await page.getByRole('cell', { name: 'Bank → Holiday (Savings)' }).waitFor();
  await page.getByRole('cell', { name: 'Holiday (Savings) → Wallet' }).waitFor();
  assert.ok(savingsHistoryPaths.includes('/analytics'));
  const position = page.locator('.metric-card').filter({ hasText: 'Net position' });
  await position.getByText('₹1,000', { exact: true }).waitFor();
  assert.equal(await position.locator('.metric-value').textContent(), allTimePosition);
  assert.equal(await position.getByText(/owed/i).count(), 0);
  await page.getByRole('combobox', { name: 'Account', exact: true }).click();
  await page.getByRole('option', { name: 'Bank', exact: true }).click();
  await position.getByText('₹750', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Custom', exact: true }).click();
  const pickDate = async (label, day) => {
    await page.locator('.date-picker').filter({ has: page.locator('.date-picker-label', { hasText: new RegExp('^' + label + '$') }) }).locator('.date-picker-trigger').click();
    const calendar = page.getByRole('dialog', { name: label + ' calendar' });
    await calendar.getByRole('combobox', { name: 'Calendar year' }).click();
    await page.getByRole('option', { name: '2026', exact: true }).click();
    await calendar.getByRole('combobox', { name: 'Calendar month' }).click();
    await page.getByRole('option', { name: 'January', exact: true }).click();
    const dayLabel = new Intl.DateTimeFormat('en-IN', { dateStyle: 'full' }).format(new Date(2026, 0, day));
    await calendar.getByRole('button', { name: dayLabel, exact: true }).click();
  };
  await pickDate('From', 1);
  await pickDate('To', 2);
  await position.getByText('₹1,200', { exact: true }).waitFor();
  await position.getByText('Account balances as of 02 Jan 2026', { exact: true }).waitFor();
  await openFinancePage(page, 'Savings');
  await openSavings();
  const withdrawalRow = page.locator('.account-row').filter({ hasText: 'Savings withdrawn' });
  await withdrawalRow.getByRole('button', { name: /Edit savings transaction/ }).click();
  const edit = page.getByRole('dialog', { name: 'Edit savings transaction' });
  await edit.getByLabel('Amount (₹)').fill('70');
  setSavingsWriteRejected(true);
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await edit.getByRole('alert').waitFor();
  setSavingsWriteRejected(false);
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('₹280 balance', { exact: true }).waitFor();
  page.once('dialog', (dialog) => dialog.accept());
  await withdrawalRow.getByRole('button', { name: /Delete savings transaction/ }).click();
  await page.getByText('₹350 balance', { exact: true }).waitFor();
  await page.reload();
  await openSavings();
  await page.getByText('₹350 balance', { exact: true }).waitFor();
});

test('a savings account emoji can be added, changed, and removed across reloads', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t);
  const { page, setSavingsWriteRejected } = await newPage(browser);
  await page.goto(origin + '/savings');
  await signIn(page);
  await page.getByRole('button', { name: 'New savings account' }).click();
  const modal = page.getByRole('dialog');
  await modal.getByLabel('Name', { exact: true }).fill('Holiday');
  await modal.getByRole('button', { name: 'Add emoji (optional)', exact: true }).click();
  await modal.getByRole('button', { name: 'Travel and flights', exact: true }).click();
  await modal.getByRole('button', { name: 'Hide emoji picker' }).click();
  await modal.getByLabel('Opening amount (₹)').fill('1500');
  await modal.getByRole('combobox').click();
  await page.getByRole('option', { name: 'Cash', exact: true }).click();
  const save = modal.getByRole('button', { name: 'Save account' });
  await save.click();
  const account = page.getByRole('button', { name: /Holiday/ }).filter({ has: page.locator('.account-icon') });
  await account.getByText('✈️').waitFor();
  await page.reload();
  await account.getByText('✈️').waitFor();
  await account.click();
  await page.getByRole('heading', { name: 'Holiday', exact: true }).getByText('✈️').waitFor();
  await page.getByRole('button', { name: 'Back to savings' }).click();

  const edit = page.getByRole('button', { name: 'Edit Holiday' });
  await edit.click();
  await modal.getByRole('button', { name: 'Change emoji' }).click();
  const search = modal.getByRole('searchbox', { name: 'Search all savings account emojis' });
  await search.fill('mountain');
  await modal.getByRole('button', { name: 'mountain', exact: true }).click();
  setSavingsWriteRejected(true);
  await save.click();
  await modal.getByRole('alert').getByText('This operation is unavailable for your account.').waitFor();
  await account.getByText('✈️').waitFor();
  setSavingsWriteRejected(false);
  await save.click();
  await modal.waitFor({ state: 'hidden' });
  await page.reload();
  await account.getByText('⛰️').waitFor();

  await edit.click();
  await modal.getByRole('button', { name: 'Change emoji' }).click();
  await modal.getByRole('button', { name: 'Remove savings account emoji' }).click();
  await save.click();
  await modal.waitFor({ state: 'hidden' });
  await page.reload();
  await account.waitFor();
  assert.equal(await account.locator('.savings-emoji').count(), 0);
});


test('Habit Tracker creates private habits, autosaves updates, preserves archives and exports', {timeout:120000}, async(t)=>{
  const {browser,origin}=await startFixture(t);
  const {page}=await newPage(browser);
  const habits=[], revisions=[], updates=[], files=[];
  let rejected=true, schemaPending=true;
  await page.route('**/rest/v1/**',async route=>{
    const req=route.request(), url=new URL(req.url()), name=url.pathname.split('/').at(-1);
    const schema=req.headers()['accept-profile'] ?? req.headers()['content-profile'];
    if(schema!=='habit_tracker')return route.fallback();
    const json=(value,status=200)=>route.fulfill({status,json:value,headers:{'access-control-allow-origin':'*'}});
    if(schemaPending)return json({code:'PGRST106',message:'Schema is not exposed'},406);
    if(req.method()==='GET'){
      assert.equal(schema,'habit_tracker');
      if(name==='habits')return json(habits);
      if(name==='habit_revisions')return json(revisions);
      if(name==='habit_updates')return json(updates);
      if(name==='habit_files')return json(url.searchParams.get('select')==='content'?files.find(file=>file.id===url.searchParams.get('id')?.slice(3)):files);
    }
    if(name==='habit_workout_activity')return json([]);
    const p=req.postDataJSON();
    if(name==='save_habit'){
      if(rejected)return json({code:'42501',message:'Rejected'},403);
      const found=habits.find(h=>h.id===p.p_id);
      if(found)Object.assign(found,p.p_details,{version:found.version+1});
      else habits.push({...p.p_details,id:p.p_id,user_id:fixtureId,version:1,archived_on:null});
      revisions.push({habit_id:p.p_id,effective_on:p.p_details.starts_on,config:p.p_config});
      return json(habits.at(-1));
    }
    if(name==='save_habit_update'){
      if(rejected)return json({code:'42501',message:'Rejected'},403);
      let u=updates.find(u=>u.habit_id===p.p_habit_id && u.day===p.p_day);
      assert.equal(p.p_version,u?.version ?? 0);
      if(!u){u={habit_id:p.p_habit_id,day:p.p_day,version:0};updates.push(u);}
      Object.assign(u,{data:p.p_data,version:u.version+1});return json(u);
    }
    if(name==='save_habit_file'){files.push({id:p.p_id,habit_id:p.p_habit_id,day:p.p_day,name:p.p_name,mime:p.p_mime,content:p.p_content});return json(null);}
    if(name==='manage_habit'){
      const h=habits.find(h=>h.id===p.p_id);assert.equal(h.version,p.p_version);
      if(p.p_action==='delete'){habits.splice(habits.indexOf(h),1);updates.splice(0);revisions.splice(0);files.splice(0);}
      else {h.archived_on=p.p_action==='archive'?new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Kolkata'}).format(new Date()):null;h.version++;}
      return json(null);
    }
    return route.fallback();
  });
  await page.goto(origin+'/habits');await signIn(page);
  await page.getByRole('alert').filter({hasText:'API schema setup is pending'}).waitFor();
  assert.equal(await page.locator('.habit-metrics').count(),0);
  schemaPending=false;await page.getByRole('button',{name:'Try again',exact:true}).click();
  await page.getByRole('heading',{name:'Start with one small habit'}).waitFor();
  assert.equal(await page.locator('#habit-navigation').isVisible(),true);
  const habitTabs = page.getByRole('navigation', { name: 'Habit Tracker pages', exact: true });
  assert.deepEqual(await habitTabs.getByRole('link').allTextContents(), ['Dashboard', 'Daily Updates', 'Progress', 'New habit']);
  assert.deepEqual(await page.locator('#habit-navigation a').allTextContents(), await habitTabs.getByRole('link').allTextContents());
  await page.setViewportSize({width:1280,height:720});
  await habitTabs.getByRole('link',{name:'New habit',exact:true}).click();
  await page.getByLabel('Habit name',{exact:true}).fill('Evening reading');
  const assertHabitFormFits = async () => {
    const sizes = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight,
      viewportWidth: innerWidth, viewportHeight: innerHeight,
      formBottom: document.querySelector('.habit-form').getBoundingClientRect().bottom,
    }));
    assert.ok(sizes.width <= sizes.viewportWidth + 1 && sizes.height <= sizes.viewportHeight + 1, JSON.stringify(sizes));
  };
  await assertHabitFormFits();
  const suggestedEmojis = page.getByRole('group', { name: 'Suggested emojis' });
  await suggestedEmojis.getByRole('button', { name: 'Open book', exact: true }).click();
  assert.equal(await suggestedEmojis.getByRole('button', { name: 'Open book', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: 'Choose habit emoji', exact: true }).click();
  const emojis = page.getByRole('dialog', { name: 'Choose an emoji', exact: true });
  await emojis.getByLabel('Search all habit emojis').fill('sunflower');
  await emojis.getByRole('button', { name: 'sunflower', exact: true }).click();
  await emojis.getByRole('button', { name: 'Done', exact: true }).click();
  async function checkThemedDate(label) {
    await page.locator('.date-picker').filter({ has: page.getByText(label, { exact: true }) }).locator('.date-picker-trigger').click();
    const calendar = page.getByRole('dialog', { name: label + ' calendar', exact: true });
    await calendar.locator('.calendar-day.selected').waitFor();
    await calendar.getByRole('button', { name: 'Done', exact: true }).click();
  }
  await checkThemedDate('Start date');
  assert.match(await page.getByRole('combobox', { name: 'Goal type', exact: true }).textContent(), /Completed \/ not completed/);
  await page.getByRole('combobox', { name: 'Goal type', exact: true }).click();
  await page.getByRole('option', { name: 'Reach a target', exact: true }).click();
  await page.getByLabel('Target', { exact: true }).fill('10');
  await page.getByLabel('Unit', { exact: true }).fill('pages');
  await page.getByRole('button',{name:'Create habit',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'unavailable for your account'}).waitFor();
  assert.equal(habits.length,0);rejected=false;
  await page.getByRole('button',{name:'Create habit',exact:true}).click();
  await page.locator('.habit-library-row').filter({hasText:'Evening reading'}).waitFor();
  assert.equal(habits[0].emoji,'🌻');
  assert.equal(revisions[0].config.scheduleMode,'flexible');
  await page.reload();await page.locator('.habit-library-row').filter({hasText:'Evening reading'}).waitFor();
  await page.getByRole('button',{name:'Edit Evening reading',exact:true}).click();
  await page.getByRole('button', { name: 'Habit options', exact: true }).click();
  await page.getByLabel('Description (optional)').fill('A few pages after dinner');
  await page.getByRole('button', { name: 'Add pause', exact: true }).click();
  await checkThemedDate('From');
  await page.getByRole('button', { name: 'Remove pause', exact: true }).click();
  await page.getByRole('button', { name: 'Apply options', exact: true }).click();
  await page.getByRole('button',{name:'Save changes',exact:true}).click();
  await page.getByText('A few pages after dinner',{exact:true}).waitFor();
  await page.reload();await page.getByText('A few pages after dinner',{exact:true}).waitFor();
  if(process.env.HABIT_SCREENSHOTS)await page.screenshot({path:resolve('.habit-preview-desktop.png'),fullPage:true});
  await page.getByRole('link',{name:'Daily check-in',exact:true}).click();
  await checkThemedDate('Date');
  const daily=page.locator('.habit-daily-card');
  await daily.waitFor();
  const desktopLayout = await daily.evaluate((card) => {
    const overview = card.querySelector('.habit-daily-overview').getBoundingClientRect();
    const controls = card.querySelector('.habit-daily-controls').getBoundingClientRect();
    const toolbar = document.querySelector('.habit-toolbar').getBoundingClientRect();
    return { fillsRow: Math.abs(card.getBoundingClientRect().width - toolbar.width) < 1, sideBySide: overview.right <= controls.left };
  });
  assert.deepEqual(desktopLayout, { fillsRow: true, sideBySide: true });
  await daily.getByRole('button',{name:'75%',exact:true}).click();
  await daily.getByText('Saved',{exact:true}).waitFor();
  assert.equal(updates[0].data.partial,.75);
  await habitTabs.getByRole('link', { name: 'Dashboard', exact: true }).click();
  const streak = page.locator('.habit-library-row').filter({ hasText: 'Evening reading' }).locator('.habit-streak-badge');
  await streak.waitFor();
  assert.deepEqual(await streak.allTextContents(), ['🔥1']);
  assert.equal(await streak.getAttribute('aria-label'), 'Streak including partial check-ins · 1');
  await page.getByRole('link', { name: /Evening reading/ }).click();
  await page.waitForURL((url) => url.pathname === '/habits/progress' && url.searchParams.get('habit') === habits[0].id);
  const habitFilter = page.getByRole('combobox', { name: 'Habit', exact: true });
  await habitFilter.getByText('🌻 Evening reading', { exact: true }).waitFor();
  await page.reload();
  await habitFilter.getByText('🌻 Evening reading', { exact: true }).waitFor();
  await page.goBack();
  await page.getByRole('link', { name: 'Daily check-in', exact: true }).click();
  await page.reload();await daily.getByRole('button',{name:'75%',exact:true}).waitFor();
  assert.equal(await daily.getByRole('button',{name:'75%',exact:true}).getAttribute('aria-pressed'),'true');
  rejected=true;await daily.getByLabel('Manual amount (pages)',{exact:true}).fill('10');
  await daily.getByRole('alert').waitFor();assert.equal(updates[0].data.status,'partial');
  await habitTabs.getByRole('link',{name:'Dashboard',exact:true}).click();
  await page.getByRole('dialog',{name:'Your update is not saved yet'}).waitFor();
  await page.getByRole('button',{name:'Stay here',exact:true}).click();
  rejected=false;await daily.getByRole('button',{name:'Retry save',exact:true}).click();
  await daily.getByText('Saved',{exact:true}).waitFor();assert.equal(updates[0].data.value,10);
  const notes = daily.getByText('Notes and how you felt', { exact: true });
  await notes.click();
  await daily.getByLabel('Habit note', { exact: true }).fill('Read before dinner');
  await daily.getByText('Saved', { exact: true }).waitFor();
  assert.equal(updates[0].data.note, 'Read before dinner');
  await notes.click();
  await daily.getByText('Attachments',{exact:false}).click();
  await daily.locator('input[type=file]').setInputFiles({name:'habit-note.txt',mimeType:'text/plain',buffer:Buffer.from('Private attachment')});
  await daily.getByText('habit-note.txt',{exact:true}).waitFor();
  const attachment=page.waitForEvent('download');await daily.getByRole('button',{name:'Download habit-note.txt',exact:true}).click();
  assert.equal((await attachment).suggestedFilename(),'habit-note.txt');
  await habitTabs.getByRole('link',{name:'Progress',exact:true}).click();
  await page.getByRole('heading',{name:'Your rhythm',exact:true}).waitFor();
  const date=page.locator('.habit-date.is-today');await date.hover();
  await page.locator('.habit-day-detail').getByText('Completed · 100%',{exact:true}).waitFor();
  await page.getByRole('combobox', { name: 'Period', exact: true }).click();
  await page.getByRole('option', { name: 'Custom dates', exact: true }).click();
  await checkThemedDate('Through');
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.HABIT_SCREENSHOTS)await page.screenshot({path:resolve('.habit-preview-mobile.png'),fullPage:true});
  await habitTabs.getByRole('link',{name:'Dashboard',exact:true}).click();
  await streak.waitFor();
  assert.deepEqual(await streak.allTextContents(), ['🔥1']);
  assert.equal(await streak.getAttribute('aria-label'), 'Full completion streak · 1');
  await page.getByRole('button',{name:'Archive Evening reading',exact:true}).click();
  await page.getByRole('button',{name:'Archives',exact:true}).click();
  await page.locator('.habit-library-row').filter({hasText:'Evening reading'}).waitFor();
  await page.reload();await page.getByRole('button',{name:'Archives',exact:true}).click();
  await page.locator('.habit-library-row').filter({hasText:'Evening reading'}).waitFor();
  assert.equal(updates.length,1);
  await habitTabs.getByRole('link',{name:'Daily Updates',exact:true}).click();
  await page.getByLabel('Include archived history',{exact:true}).check();
  await daily.getByText('Archived history · read only',{exact:true}).waitFor();
  assert.equal(await daily.getByLabel('Manual amount (pages)',{exact:true}).isDisabled(),true);
  await daily.getByText('Attachments',{exact:false}).click();
  assert.equal(await daily.getByRole('button',{name:'Download habit-note.txt',exact:true}).isEnabled(),true);
  await page.goto(origin+'/settings');await page.getByText('Habit Tracker data',{exact:true}).waitFor();
  const exporting=page.locator('.settings-card').filter({hasText:'Habit Tracker data'});
  const downloading=page.waitForEvent('download');await exporting.getByRole('button',{name:'CSV',exact:true}).click();
  assert.match((await downloading).suggestedFilename(),/^habit-tracker-.*\.csv$/);
  await page.goto(origin+'/habits');await page.getByRole('button',{name:'Archives',exact:true}).click();
  await page.getByRole('button',{name:'Permanently delete Evening reading',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Permanently delete habit'});
  await dialog.getByLabel('Habit name',{exact:true}).fill('Evening reading');
  await dialog.getByRole('button',{name:'Delete permanently',exact:true}).click();
  await page.getByText('No archived habits',{exact:true}).waitFor();
  await page.reload();assert.equal(habits.length,0);
  await page.setViewportSize({width:390,height:720});
  await habitTabs.getByRole('link',{name:'New habit',exact:true}).click();
  await page.getByLabel('Habit name',{exact:true}).fill('Drink water');
  await suggestedEmojis.getByRole('button', { name: 'Droplet', exact: true }).waitFor();
  await page.getByRole('combobox',{name:'Goal type',exact:true}).click();
  await page.getByRole('option',{name:'Reach a target',exact:true}).click();
  await page.getByLabel('Target',{exact:true}).fill('5');
  await page.getByLabel('Unit',{exact:true}).fill('glasses');
  await page.getByRole('combobox',{name:'Repeat',exact:true}).click();
  await page.getByRole('option',{name:'Weekly target',exact:true}).click();
  await assertHabitFormFits();
  assert.match(await page.getByRole('combobox',{name:'Schedule',exact:true}).textContent(),/Any days/);
  await page.getByRole('combobox',{name:'Schedule',exact:true}).click();
  await page.getByRole('option',{name:'Choose scheduled days',exact:true}).click();
  await page.getByRole('button', { name: 'Choose scheduled weekdays', exact: true }).click();
  const scheduledDays = page.getByRole('dialog', { name: 'Scheduled weekdays', exact: true });
  assert.equal(await scheduledDays.getByRole('button', { name: 'Monday', exact: true }).getAttribute('aria-pressed'), 'true');
  await scheduledDays.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('combobox',{name:'Schedule',exact:true}).click();
  await page.getByRole('option',{name:'Any days until the target is reached',exact:true}).click();
  await page.getByRole('button',{name:'Create habit',exact:true}).click();
  await page.locator('.habit-library-row').filter({hasText:'Drink water'}).waitFor();
  await page.getByRole('link',{name:'Daily check-in',exact:true}).click();
  await page.getByLabel('Manual amount (glasses)',{exact:true}).fill('2');
  await daily.getByText('Saved',{exact:true}).waitFor();
  await daily.getByText('3 glasses remaining',{exact:true}).waitFor();
  await page.reload();assert.equal(await page.getByLabel('Manual amount (glasses)',{exact:true}).inputValue(),'2');
  await habitTabs.getByRole('link', { name: 'New habit', exact: true }).click();
  await page.getByLabel('Habit name', { exact: true }).fill('Morning vitamins');
  await page.getByRole('button', { name: 'Create habit', exact: true }).click();
  await page.getByRole('link', { name: 'Daily check-in', exact: true }).click();
  const simpleHabit = daily.filter({ hasText: 'Morning vitamins' });
  await simpleHabit.waitFor();
  const mobileCards = await daily.evaluateAll((cards) => cards.map((card) => {
    const { left, width, top, bottom } = card.getBoundingClientRect();
    return { left, width, top, bottom };
  }));
  assert.equal(mobileCards.length, 2);
  assert.equal(mobileCards[0].left, mobileCards[1].left);
  assert.equal(mobileCards[0].width, mobileCards[1].width);
  assert.ok(mobileCards[0].bottom < mobileCards[1].top);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const completionButtons = simpleHabit.getByRole('group', { name: 'Completion', exact: true }).getByRole('button');
  assert.deepEqual(await completionButtons.allTextContents(), ['Completed', 'Not completed']);
  assert.equal(await simpleHabit.getByRole('group', { name: 'Partial completion', exact: true }).count(), 0);
  await simpleHabit.getByRole('button', { name: 'Not completed', exact: true }).click();
  await simpleHabit.getByText('Saved', { exact: true }).waitFor();
  await page.reload();
  const notCompleted = simpleHabit.getByRole('button', { name: 'Not completed', exact: true });
  await notCompleted.waitFor();
  assert.equal(await notCompleted.getAttribute('aria-pressed'), 'true');
});


test('Whiteboard saves edits and files, restores papers and shows the same canvas on the phone', { timeout: 120000 }, async (t) => {
  const { browser, origin } = await startFixture(t, '', ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']);
  const { page } = await newPage(browser);
  const tables = { whiteboards: [], whiteboard_notes: [], whiteboard_files: [] };
  let reject = false;
  let missingDeletePermission = true;
  await page.route((url) => url.origin === api && Object.hasOwn(tables, url.pathname.split('/').at(-1)), async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const table = url.pathname.split('/').at(-1);
    const rows = tables[table];
    const reply = (json, status = 200) => route.fulfill({ status, json, headers: { 'access-control-allow-origin': '*' } });
    if (request.method() === 'POST') {
      const payload = request.postDataJSON();
      assert.equal(payload.user_id, fixtureId);
      const row = {
        id: crypto.randomUUID(), created_at: new Date().toISOString(), trashed_at: null,
        ...(table === 'whiteboards' && { sections: ['Today', 'To do', 'Important', 'Personal notes'] }),
        ...(table === 'whiteboard_notes' && { title: '', body: '', checklist: [], version: crypto.randomUUID(),
          width: 300, height: 230, priority: 0, section: '', pinned: false, due_date: null, due_time: null, reminder_at: null }),
        ...payload,
      };
      rows.push(row);
      return reply(row, 201);
    }
    assert.equal(url.searchParams.get('user_id'), 'eq.' + fixtureId);
    const match = rows.filter((row) => [...url.searchParams].every(([field, value]) => !value.startsWith('eq.') || String(row[field]) === value.slice(3)));
    if (request.method() === 'PATCH') {
      if (reject) return reply({ code: '42501', message: 'Rejected' }, 403);
      assert.equal(match.length, 1);
      Object.assign(match[0], request.postDataJSON());
      return reply(match[0]);
    }
    if (request.method() === 'DELETE') {
      assert.equal(table, 'whiteboards');
      if (missingDeletePermission) return reply({ code: '42501', message: 'permission denied for table whiteboards' }, 403);
      if (reject) return reply([]);
      assert.equal(match.length, 1);
      assert.ok(match[0].trashed_at);
      rows.splice(rows.indexOf(match[0]), 1);
      return reply([{ id: match[0].id }]);
    }
    if (request.headers().accept.includes('vnd.pgrst.object')) return reply(match[0] ?? null);
    return reply(match);
  });

  await page.goto(origin + '/dashboard');
  await signIn(page);
  await page.locator('.workspace-sidebar').getByRole('link', { name: 'Whiteboard', exact: true }).click();
  await page.waitForURL('**/dashboard/whiteboard');
  await page.getByRole('button', { name: 'New board', exact: true }).click();
  await page.getByLabel('Board name').fill('Weekly planning');
  await page.getByLabel('Board style').selectOption('softboard');
  await page.getByRole('button', { name: 'Create board', exact: true }).click();
  await page.getByRole('region', { name: 'Weekly planning board canvas' }).waitFor();
  await page.getByRole('button', { name: 'Add paper', exact: true }).click();
  await page.getByLabel('Content', { exact: true }).selectOption('checklist');
  await page.getByRole('button', { name: 'blue shade 2', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Add paper', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit note' });
  reject = true;
  await dialog.getByLabel('Title (optional)').fill('Trip plan');
  await dialog.getByRole('alert').waitFor();
  assert.equal(tables.whiteboard_notes[0].title, '');
  reject = false;
  await dialog.getByRole('button', { name: 'Retry save' }).click();
  await dialog.getByRole('status').filter({ hasText: 'Saved' }).waitFor();
  await dialog.getByLabel('Note', { exact: true }).fill('**Tickets** and https://example.com');
  await dialog.getByRole('button', { name: 'Add task', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Task', exact: true }).fill('Book tickets');
  await dialog.getByRole('button', { name: 'Subtask', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Subtask', exact: true }).fill('Compare fares');
  await dialog.getByRole('checkbox', { name: 'Complete Book tickets' }).check();
  await dialog.getByRole('button', { name: 'Add task', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Task', exact: true }).first().fill('Pack bags');
  await dialog.locator('input[type=file]').setInputFiles({ name: 'trip.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-test') });
  await dialog.getByRole('button', { name: 'trip.pdf', exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Record voice note', exact: true }).click();
  await dialog.getByRole('button', { name: 'Stop recording', exact: true }).click();
  await dialog.getByRole('button', { name: /^Voice note\./ }).waitFor();
  assert.ok(tables.whiteboard_files.some(({ mime, content_base64 }) => mime.startsWith('audio/') && content_base64.length > 4));
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.reload();
  const paper = page.locator('.wb-paper');
  await paper.getByRole('button', { name: 'Trip plan', exact: true }).waitFor();
  assert.equal(await paper.locator('.wb-task').first().innerText(), 'Pack bags');
  assert.equal(await paper.locator('.wb-task.done').count(), 2);
  assert.equal(await paper.locator('b').innerText(), 'Tickets');
  assert.equal(await paper.getByRole('link').getAttribute('href'), 'https://example.com');
  await paper.getByText('Tickets', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await paper.locator('footer').click({ position: { x: 4, y: 4 } });
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  const pack = paper.getByRole('checkbox', { name: 'Pack bags' });
  await paper.getByText('Pack bags', { exact: true }).click();
  await paper.locator('.wb-task.done').getByText('Pack bags', { exact: true }).waitFor();
  assert.equal(await dialog.count(), 0);
  await pack.click();
  await paper.locator('.wb-task:not(.done)').getByText('Pack bags', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Move Trip plan', exact: true }).press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('.wb-paper')?.style.left === '45px');
  await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
  await page.getByRole('button', { name: 'Move Trip plan to Trash', exact: true }).click();
  await paper.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Trash', exact: true }).click();
  await page.getByRole('button', { name: 'Restore paper', exact: true }).click();
  await page.getByRole('button', { name: 'Trash', exact: true }).click();
  await paper.waitFor();
  assert.equal(tables.whiteboard_notes[0].trashed_at, null);
  if (process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'whiteboard-desktop.png'), fullPage: true });

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(origin + '/mobile?view=whiteboard&board=' + tables.whiteboards[0].id);
  await paper.getByRole('button', { name: 'Trip plan', exact: true }).waitFor();
  if (process.env.FINANCE_UI_PREVIEW_DIR) await page.screenshot({ path: join(process.env.FINANCE_UI_PREVIEW_DIR, 'whiteboard-phone.png'), fullPage: true });
  await paper.getByText('Tickets', { exact: true }).click();
  const viewer = page.getByRole('dialog', { name: 'Trip plan' });
  await viewer.getByRole('button', { name: 'trip.pdf', exact: true }).click();
  await viewer.getByRole('link', { name: 'Download trip.pdf', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Add paper', exact: true }).count(), 0);
  assert.equal(await viewer.getByRole('checkbox').first().isDisabled(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(origin + '/dashboard/whiteboard?board=' + tables.whiteboards[0].id);
  await page.getByRole('button', { name: 'Move board to Trash', exact: true }).click();
  const deleteButton = page.getByRole('button', { name: 'Delete permanently', exact: true });
  const confirmation = page.getByRole('dialog', { name: 'Delete board permanently?' });
  await deleteButton.click();
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(tables.whiteboards.length, 1);
  await deleteButton.click();
  await confirmation.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await confirmation.getByRole('alert').getByText(/needs the Whiteboard Trash database migration/).waitFor();
  assert.equal(tables.whiteboards.length, 1);
  missingDeletePermission = false;
  reject = true;
  await confirmation.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await confirmation.getByRole('alert').waitFor();
  assert.equal(tables.whiteboards.length, 1);
  reject = false;
  await confirmation.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await confirmation.waitFor({ state: 'hidden' });
  await page.reload();
  await page.getByRole('button', { name: 'Trash', exact: true }).click();
  await page.getByText('Trash is empty for this view.', { exact: true }).waitFor();
  assert.equal(tables.whiteboards.length, 0);
});
