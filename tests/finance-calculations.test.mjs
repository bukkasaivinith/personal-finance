import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const financeBuild = await build({ entryPoints: ['src/lib/finance.ts'], bundle: true, write: false,
  format: 'esm', platform: 'node', tsconfig: 'tsconfig.app.json' });
const { accountBalanceAsOf, monthlyFlows, netPosition, signedBalance, summarizeMonth } = await import(`data:text/javascript;base64,${Buffer.from(financeBuild.outputFiles[0].text).toString('base64')}`);
const summaryBuild = await build({ entryPoints: ['src/lib/ipo-portfolio-summary.ts'], bundle: true, write: false,
  format: 'esm', platform: 'node', tsconfig: 'tsconfig.app.json' });
const { ipoProfitLossPaise } = await import(`data:text/javascript;base64,${Buffer.from(summaryBuild.outputFiles[0].text).toString('base64')}`);

test('250 historical account balances ignore current posted balance and include only movements through cutoff', () => {
  const accountId = 'account';
  for (let sample = 0; sample < 250; sample++) {
    const cutoffDay = 1 + (sample % 20);
    const cutoff = `2026-01-${String(cutoffDay).padStart(2, '0')}`;
    const openingCents = 100_000 + sample * 137;
    const movements = [
      { date: '2026-01-01', kind: 'income', amount: 301 + sample },
      { date: `2026-01-${String(2 + sample % 10).padStart(2, '0')}`, kind: 'expense', amount: 97 + sample * 2 },
      { date: `2026-01-${String(15 + sample % 10).padStart(2, '0')}`, kind: 'income', amount: 211 + sample * 3 },
    ].map((entry, index) => ({
      id: `${sample}-${index}`, name: 'Generated case', ...entry, amount: entry.amount / 100, time: null, categoryId: null,
      categoryName: null, categoryEmoji: null, categoryArchived: false, accountId, accountName: 'Bank',
      accountArchived: false, toAccountId: null, toAccountName: null, toAccountArchived: false,
      transferDirection: null, recurringEntryId: null, investmentId: null, source: 'manual',
    }));
    const expectedCents = openingCents + movements.reduce((sum, movement) =>
      movement.date <= cutoff ? sum + (movement.kind === 'income' ? Math.round(movement.amount * 100) : -Math.round(movement.amount * 100)) : sum, 0);
    const currentCents = openingCents + movements.reduce((sum, movement) =>
      sum + (movement.kind === 'income' ? Math.round(movement.amount * 100) : -Math.round(movement.amount * 100)), 0);
    const account = {
      id: accountId, name: 'Bank', description: '', openingBalance: openingCents / 100,
      openingBalanceDate: '2026-01-01', isLiability: false, isActive: true, deletedAt: null,
      postedBalance: currentCents / 100,
    };
    assert.equal(accountBalanceAsOf([account], movements, undefined, cutoff), expectedCents / 100,
      `historical balance sample ${sample + 1} at ${cutoff}`);
  }
});

test('250 IPO result calculations use exact paise for present value, cost and losses', () => {
  for (let sample = 0; sample < 250; sample++) {
    const appliedCents = 10_000 + sample * 317;
    const investedCents = 1 + (sample * 193) % appliedCents;
    const changeCents = sample % 2 === 0 ? sample * 13 : -sample * 11;
    const presentCents = investedCents + changeCents;
    const application = {
      amount: appliedCents / 100,
      invested_amount: investedCents / 100,
      present_total_value: presentCents / 100,
      not_allotted: false,
    };
    assert.equal(ipoProfitLossPaise(application), changeCents, `IPO result sample ${sample + 1}`);
  }
});

test('money summaries add decimal transactions in paise without floating point drift', () => {
  const transactions = Array.from({ length: 250 }, (_, index) => ({
    id: String(index), name: 'Coffee', kind: index % 2 ? 'expense' : 'income', categoryId: 'food',
    categoryName: 'Food', categoryEmoji: null, categoryArchived: false, amount: 0.1, date: '2026-01-15',
    time: null, accountId: 'bank', accountName: 'Bank', accountArchived: false, toAccountId: null,
    toAccountName: null, toAccountArchived: false, transferDirection: null, recurringEntryId: null,
    investmentId: null, source: 'manual',
  }));
  const month = summarizeMonth(transactions, '2026-01', new Date(2026, 0, 31, 12));
  assert.equal(month.income, 12.5);
  assert.equal(month.expense, 12.5);
  assert.equal(month.net, 0);
  assert.equal(month.categories[0].total, 12.5);
  assert.equal(month.categories[0].share, 100);
  assert.deepEqual(monthlyFlows(transactions, ['2026-01']), [{ month: '2026-01', income: 12.5, expense: 12.5 }]);
});

test('account balances and net position preserve exact cents over repeated small transactions', () => {
  const account = { id: 'bank', name: 'Bank', description: '', openingBalance: 0, openingBalanceDate: '2026-01-01',
    isLiability: false, isActive: true, deletedAt: null };
  const transactions = Array.from({ length: 250 }, (_, index) => ({
    id: String(index), name: 'Small entry', kind: index % 2 ? 'expense' : 'income', amount: 0.1,
    date: '2026-01-15', time: null, categoryId: null, categoryName: null, categoryEmoji: null,
    categoryArchived: false, accountId: account.id, accountName: account.name, accountArchived: false,
    toAccountId: null, toAccountName: null, toAccountArchived: false, transferDirection: null,
    recurringEntryId: null, investmentId: null, source: 'manual',
  }));
  assert.equal(signedBalance(account, transactions), 0);
  assert.deepEqual(netPosition([account], transactions), { assets: 0, owed: 0, net: 0 });
});
