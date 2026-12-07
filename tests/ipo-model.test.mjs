import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const financeCompiled = await build({entryPoints:['src/lib/finance.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const { netPosition, signedBalance } = await import(`data:text/javascript;base64,${Buffer.from(financeCompiled.outputFiles[0].text).toString('base64')}`);
const allocationsCompiled = await build({ entryPoints: ['src/lib/ipo-lot-allocations.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { groupIpoLots, ipoLotPricePaise } = await import(`data:text/javascript;base64,${Buffer.from(allocationsCompiled.outputFiles[0].text).toString('base64')}`);
const summaryCompiled = await build({ entryPoints: ['src/lib/ipo-portfolio-summary.ts'], bundle: true, write: false, format: 'esm', platform: 'node', tsconfig: 'tsconfig.app.json' });
const { defaultIpoCustomRange, ipoPortfolioRange, ipoProfitLossPaise, summarizeIpoPortfolio, summarizePendingIpoAmounts } = await import(`data:text/javascript;base64,${Buffer.from(summaryCompiled.outputFiles[0].text).toString('base64')}`);
const rupeeCompiled = await build({ entryPoints: ['src/lib/rupee-input.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { formatRupeeInput, parseRupeeInput } = await import(`data:text/javascript;base64,${Buffer.from(rupeeCompiled.outputFiles[0].text).toString('base64')}`);

test('one lot price uses the saved issue price and exact paise', () => {
 assert.equal(ipoLotPricePaise(187, 80), 1496000);
 assert.equal(ipoLotPricePaise(187.03, 80), 1496240);
});

test('one holder selection per lot combines repeated accounts for saving', () => {
 assert.deepEqual(groupIpoLots(3, '', new Map([[0, 'first'], [1, 'second'], [2, 'first']])), [
  { demat_id: 'first', lots: 2 }, { demat_id: 'second', lots: 1 },
 ]);
 assert.deepEqual(groupIpoLots(3, 'first', new Map([[0, ''], [1, 'second'], [3, 'ignored']])), [
  { demat_id: 'first', lots: 1 }, { demat_id: 'second', lots: 1 },
 ]);
});

test('Historical custody postings continue to reconcile outside total assets',()=>{
 const base={openingBalanceDate:'2026-01-01',isLiability:false,isActive:true,deletedAt:null};
 const bank={...base,id:'bank',openingBalance:50000};
 const friend={...base,id:'friend',openingBalance:0,ipoCustody:'friend'};
 const proceeds={...base,id:'proceeds',openingBalance:0,ipoCustody:'proceeds'};
 const ledger=[{kind:'transfer',accountId:'bank',toAccountId:'friend',amount:10000,date:'2026-01-02'},
 {kind:'expense',accountId:'friend',amount:6010,date:'2026-01-03'},
 {kind:'income',accountId:'proceeds',amount:2395,date:'2026-01-04'}];
 assert.equal(signedBalance(friend,ledger),3990);assert.equal(signedBalance(proceeds,ledger),2395);
 assert.deepEqual(netPosition([bank,friend,proceeds],ledger),{assets:40000,owed:0,net:40000});
 ledger.push({kind:'transfer',accountId:'proceeds',toAccountId:'bank',amount:2395,date:'2026-01-05'});
 assert.equal(netPosition([bank,friend,proceeds],ledger).assets,42395);
});

test('IPO totals cover only applications in the selected range and keep losses separate from gains', () => {
 const application = (company, date, result, invested = null) => ({ company, application_date: date, amount: 15000, realized_profit_loss: result, invested_amount: invested });
 const entries = [
  application('Example IPO', '2026-11-01', 550.25, 12000),
  application('Example IPO', '2026-11-10', -150.50, 3000),
  application('Other IPO', '2026-11-05', null),
  application('Earlier IPO', '2026-10-31', 800),
  application('Later IPO', '2026-11-11', -30),
 ];
 const custom = { from: '2026-11-01', to: '2026-11-10' };
 const summary = summarizeIpoPortfolio(entries, ipoPortfolioRange('custom', custom));
 assert.equal(summary.companies.size, 2);
 assert.equal(summary.applicationCount, 3);
 assert.equal(summary.applied, 45000);
 assert.equal(summary.invested, 15000);
 assert.equal(summary.realisedResult, 399.75);
 assert.equal(summary.profit, 550.25);
 assert.equal(summary.loss, 150.50);
 assert.equal(summary.netResult, 399.75);
 assert.equal(summary.companies.get('example ipo').resultPaise, 39975);
 assert.equal(summary.companies.get('other ipo').resultPaise, null);
 const date = new Date(2026, 10, 18, 12);
 assert.deepEqual(ipoPortfolioRange('week', custom, date), { from: '2026-11-16', to: '2026-11-18' });
 assert.deepEqual(ipoPortfolioRange('month', custom, date), { from: '2026-11-01', to: '2026-11-18' });
 assert.deepEqual(ipoPortfolioRange('year', custom, date), { from: '2026-01-01', to: '2026-11-18' });
 assert.equal(summarizeIpoPortfolio(entries, ipoPortfolioRange('all', custom, date)).applicationCount, 5);
});

test('grand totals replace unpaid friend capital and recorded losses when the final payout arrives', () => {
 const base = { company: 'Example IPO', application_date: '2026-11-01', amount: 200, realized_profit_loss: -25 };
 const pending = { ...base, friend_funds_outstanding: 200 };
 const received = { ...base, friend_repayment: { received_amount: 185 } };
 const summarize = (application) => summarizeIpoPortfolio([application], { from: '', to: '' });
 assert.equal(summarize(pending).invested, 200);
 assert.equal(summarize(pending).realisedResult, -25);
 assert.equal(summarize(received).invested, 0);
 assert.equal(summarize(received).realisedResult, -15);
 const noReturn = summarize({ ...base, friend_repayment: { received_amount: 0 } });
 assert.equal(noReturn.invested, 0);
 assert.equal(noReturn.realisedResult, -200);
});

test('pending IPO amounts count each undecided application or unpaid result once', () => {
 const application = { company: 'Example IPO', amount: 150.20, not_allotted: false, realized_profit_loss: null };
 const due = { expected_amount: 160.30, received_amount: null, received_on: null };
 const summary = summarizePendingIpoAmounts([
  { ...application, id: 'personal-pending' },
  { ...application, id: 'friend-pending', friend_funds_outstanding: 150.20 },
  { ...application, id: 'friend-owing', present_total_value: 160.30, friend_funds_outstanding: 150.20, friend_repayment: due },
  { ...application, id: 'friend-refund', not_allotted: true, friend_repayment: { ...due, expected_amount: 150.20 } },
  { ...application, id: 'paid', friend_repayment: { ...due, received_amount: 140, received_on: '2026-12-02' } },
  { ...application, id: 'nothing-owed', present_total_value: 0, friend_repayment: { ...due, expected_amount: 0 } },
  { ...application, id: 'self-result', not_allotted: true },
  { ...application, id: 'invested', invested_amount: 150.20 },
  { ...application, id: 'break-even', realized_profit_loss: 0 },
 ]);
 assert.deepEqual(summary.awaitingResult.entries.map(({ application }) => application.id), ['personal-pending', 'friend-pending']);
 assert.deepEqual(summary.awaitingRepayment.entries.map(({ application }) => application.id), ['friend-owing', 'friend-refund']);
 assert.equal(summary.awaitingResult.totalPaise, 30040);
 assert.equal(summary.awaitingRepayment.totalPaise, 31050);
 assert.equal(summary.totalPaise, 61090);
});

test('IPO results compare the present value with the cost and keep cash repayments separate', () => {
 const application = { company: 'Example IPO', application_date: '2026-12-04', amount: 14960, present_total_value: 15000 };
 assert.equal(ipoProfitLossPaise({ ...application, realized_profit_loss: 15000 }), 4000);
 assert.equal(ipoProfitLossPaise({ ...application, present_total_value: 14959.99 }), -1);
 assert.equal(ipoProfitLossPaise({ ...application, present_total_value: 14960 }), 0);
 assert.equal(ipoProfitLossPaise({ ...application, present_total_value: 0 }), -1496000);
 assert.equal(ipoProfitLossPaise({ ...application, invested_amount: 7480, present_total_value: 7500 }), 2000);
 assert.equal(ipoProfitLossPaise({ ...application, not_allotted: true }), null);
 assert.equal(ipoProfitLossPaise({ ...application, present_total_value: null, realized_profit_loss: -40 }), -4000);
 const summarize = (value) => summarizeIpoPortfolio([value], { from: '', to: '' });
 assert.equal(summarize(application).netResult, 40);
 assert.equal(summarize(application).realisedResult, 0);
 const paid = summarize({ ...application, friend_repayment: { received_amount: 14920 } });
 assert.equal(paid.netResult, 40);
 assert.equal(paid.realisedResult, -40);
});

test('IPO custom dates reset to a rolling six calendar months including end-of-month dates', () => {
 assert.deepEqual(defaultIpoCustomRange(new Date(2026, 10, 23, 12)), { from: '2026-05-23', to: '2026-11-23' });
 assert.deepEqual(defaultIpoCustomRange(new Date(2026, 7, 31, 12)), { from: '2026-02-28', to: '2026-08-31' });
 assert.deepEqual(defaultIpoCustomRange(new Date(2026, 0, 15, 12)), { from: '2025-07-15', to: '2026-01-15' });
});

test('rupee inputs use Indian grouping and preserve in-progress decimal edits', () => {
 assert.equal(formatRupeeInput('28457'), '28,457');
 assert.equal(formatRupeeInput('1234567.50'), '12,34,567.50');
 assert.equal(formatRupeeInput('1000.'), '1,000.');
 assert.equal(parseRupeeInput('12,34,567.50'), '1234567.50');
 assert.equal(parseRupeeInput('.25'), '0.25');
 assert.equal(parseRupeeInput('1,000.001'), null);
 assert.equal(parseRupeeInput(''), '');
});
