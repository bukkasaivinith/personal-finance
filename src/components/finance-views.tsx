import { Select } from '@/components/select';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Banknote,
  CreditCard,
  FileText,
  PiggyBank,
  Plus,
  Pencil,
  Search,
  Trash2,
  Wallet,
} from 'lucide-react';
import { DatePicker } from '@/components/date-picker';
const SplitTransactionDetails = lazy(() => import('@/components/split-view').then((module) => ({ default: module.SplitTransactionDetails })));
import { RupeeInput } from '@/components/rupee-input';
import { EmptyPanel, Metric, ProgressRow, SectionHeading } from '@/components/ui';
import { ItemActions, StatusTag } from '@/components/item-actions';
import { loadSavingsBalances, savingsLocations, type SavingsBalance } from '@/lib/savings-api';
import { AnalyticsTrend, DashboardCashFlow } from '@/components/finance-charts';
import { financePageSize, loadFinancePage, loadFinanceFacets, loadFinanceAnalysis, useFinanceReport, loadAllFinanceRows, type FinanceScopeSummary, type FinancePage } from '@/lib/finance-reports';
import type { FinanceActions } from '@/lib/finance-actions';
import {
  formatDate,
  formatMoney,
  formatTime,
  availableBalance,
  signedBalance,
  accountBalanceAsOf,
  stateOf,
  transactionKindLabels,
  type Account,
  type AnalyticsTransaction,
  type CategoryTotal,
  type MonthlyFlow,
  type Transaction,
  type TransactionKind,
} from '@/lib/finance';
import type { View } from '@/lib/navigation';
import {
  analyticsFilterOptions,
  analyticsSources,
  analyzeTransactions,
  emptyAnalyticsFilters,
  emptyTransactionAnalysisFilters,
  reconcileAnalyticsFilters,
  transactionAnalysisOptions,
  transactionAnalysisRange,
  type AnalysisPeriod,
  type AnalyticsFilters,
  type TransactionAnalysisFilters,
} from '@/lib/transaction-analysis';
import { type TableReport, downloadReport } from '@/lib/report-export';
import './transaction-analysis.css';
import './finance-analytics.css';

const kindIcons: Record<TransactionKind, typeof Wallet> = {
  expense: FileText,
  income: ArrowDownLeft,
  transfer: ArrowLeftRight,
};

function ArchivedTag() {
  return <span className="archived-tag">Archived</span>;
}

function SplitEntryDetails({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  return <details className="split-transaction-toggle" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Split bill details</summary>
    {open ? <Suspense fallback={<span role="status">Loading split details…</span>}><SplitTransactionDetails transactionId={id} /></Suspense> : null}
  </details>;
}

function AccountRow({
  account,
  transactions,
  actions,
}: {
  account: Account;
  transactions: Transaction[];
  actions?: ReactNode;
}) {
  const signed = availableBalance(account, transactions);
  const isCard = account.isLiability;
  const shown = isCard ? -signed : signedBalance(account, transactions);
  const Icon = isCard ? CreditCard : Banknote;
  return (
    <div className="account-row">
      <span className={`account-icon ${isCard ? 'card' : ''}`}>
        <Icon size={17} />
      </span>
      <span className="account-info">
        <b>
          {account.name}
          {stateOf(account) !== 'active' ? <StatusTag state={stateOf(account)} /> : null}
        </b>
        <small>
          {account.description ? `${account.description} · ` : ''}Opened {formatDate(account.openingBalanceDate)}
        </small>
      </span>
      <span className="account-balance">
        <b className={isCard && shown > 0 ? 'negative' : ''}>{formatMoney(shown)}</b>
        <small>{isCard ? 'Owed' : 'Account balance'}</small>
        {account.ipoCommitted ? <small>{formatMoney(signed)} available · {formatMoney(account.ipoCommitted)} committed to IPOs</small> : null}
      </span>
      {actions ? <div className="account-actions">{actions}</div> : null}
    </div>
  );
}

function TransactionTable({
  transactions,
  compact = false,
  emptyMessage = 'No transactions match your filters.',
  onEdit,
  onDelete,
}: {
  transactions: Transaction[];
  compact?: boolean;
  emptyMessage?: string;
  onEdit?: (transaction: Transaction) => void;
  onDelete?: (transaction: Transaction) => void;
}) {

  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Transaction</th>
            {compact ? null : <th>Type</th>}
            <th>Account</th>
            <th>Date & time</th>
            <th className="amount-column">Amount</th>
            {onEdit || onDelete ? <th aria-label="Actions" /> : null}
          </tr>
        </thead>
        <tbody>
          {transactions.length === 0 ? (
            <tr>
              <td colSpan={(compact ? 4 : 5) + (onEdit || onDelete ? 1 : 0)} className="table-empty">
                {emptyMessage}
              </td>
            </tr>
          ) : (
            transactions.map((transaction) => {
              const Icon = kindIcons[transaction.kind];
              const sign = transaction.kind === 'income' ? '+' : transaction.kind === 'expense' ? '−' : '';
              const tone = transaction.kind === 'income' ? 'positive' : transaction.kind === 'expense' ? 'negative' : '';
              return (
                <tr key={transaction.id}>
                  <td>
                    <div className="transaction-name">
                      <span className={`transaction-icon ${transaction.kind}`}>
                        {transaction.categoryEmoji ? <span className="transaction-category-emoji" aria-hidden="true">{transaction.categoryEmoji}</span> : <Icon size={15} />}
                      </span>
                      <div>
                        <b>{transaction.name}</b>
                        <small>
                          {transaction.categoryEmoji ? `${transaction.categoryEmoji} ` : ''}{transaction.categoryName ?? transactionKindLabels[transaction.kind]}
                          {transaction.categoryArchived ? <ArchivedTag /> : null}
                          {transaction.source === 'scheduled' ? <span className="scheduled-tag">Scheduled</span> : null}
                        </small>
                        {transaction.splitBillId && !compact ? <SplitEntryDetails id={transaction.id} /> : null}
                      </div>
                    </div>
                  </td>
                  {compact ? null : (
                    <td>
                      {transactionKindLabels[transaction.kind]}
                    </td>
                  )}
                  <td>
                    {transaction.accountName}
                    {transaction.accountArchived ? <ArchivedTag /> : null}
                    {transaction.kind === 'transfer' && transaction.transferDirection === null ? (
                      <>
                        {' → '}
                        {transaction.toAccountName ?? '—'}
                        {transaction.toAccountArchived ? <ArchivedTag /> : null}
                      </>
                    ) : null}
                  </td>
                  <td>
                    <span className="transaction-datetime">
                      {formatDate(transaction.date)}
                      {transaction.time ? <small>{formatTime(transaction.time)}</small> : null}
                    </span>
                  </td>
                  <td className={`amount-column ${tone}`}>
                    {sign}
                    {formatMoney(transaction.amount)}
                  </td>
                  {onEdit || onDelete ? (
                    <td className="table-action-cell">
                      {transaction.splitBillId ? <span className="managed-entry">Manage on Split bills</span> : transaction.investmentId || transaction.source === 'investment' ? <span className="managed-entry">Investment-managed</span> : transaction.transferDirection ? <span className="managed-entry">Private counterpart hidden</span> : <div className="table-row-actions">
                        {onEdit ? <button className="ghost-button table-edit-button" type="button" onClick={() => onEdit(transaction)} aria-label={`Edit ${transaction.name}`}><Pencil size={15} /> Edit</button> : null}
                        {onDelete ? <button className="ghost-button table-edit-button danger" type="button" onClick={() => onDelete(transaction)} aria-label={`Delete ${transaction.name}`}><Trash2 size={15} /> Delete</button> : null}
                      </div>}
                    </td>
                  ) : null}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

function CategoryBreakdown({ categories }: { categories: CategoryTotal[] }) {
  if (categories.length === 0) {
    return <p className="card-note">No expenses recorded for this month yet.</p>;
  }
  return (
    <div className="budget-list dashboard-category-list">
      {categories.slice(0, 5).map((category) => (
        <ProgressRow
          key={category.name}
          label={category.name}
          detail={`${formatMoney(category.total)} · ${category.share}%`}
          progress={category.share}
        />
      ))}
    </div>
  );
}

export function DashboardView({
  accounts,
  transactions,
  categories,
  totals,
  flows,
  userName,
  onAddAccount,
  onAddTransaction,
  onNavigate,
}: {
  accounts: Account[];
  transactions: Transaction[];
  categories: CategoryTotal[];
  totals: { income: number; expense: number; accountBalance: number; savingsBalance: number; savingsAccountCount: number };
  flows: MonthlyFlow[];
  userName?: string;
  onAddAccount?: () => void;
  onAddTransaction?: () => void;
  onNavigate: (view: View) => void;
}) {
  return (
    <>
      <SectionHeading
        title={userName ? `${userName}'s dashboard` : 'Personal Financing dashboard'}
        action={
          <button className="text-button" type="button" onClick={() => onNavigate('analytics')}>
            View insights <ArrowUpRight size={14} />
          </button>
        }
      />

      {accounts.length === 0 ? (
        <EmptyPanel
          icon={<Wallet size={20} />}
          title="Add your first account"
          description="Start with a bank account, cash, wallet, or credit card. Balances update as you record transactions."
          action={onAddAccount ? (
            <button className="primary-button" type="button" onClick={onAddAccount}>
              <Plus size={16} /> Add account
            </button>
          ) : undefined}
        />
      ) : null}

      <div className="metrics-grid dashboard-metrics">
        <Metric
          label="Net position"
          value={formatMoney(totals.accountBalance)}
          foot="Account balances, including blocked IPO funds"
          icon={<Wallet size={16} />}
        />
        <Metric
          label="Income"
          value={formatMoney(totals.income)}
          foot="Received this month"
          icon={<ArrowDownLeft size={16} />}
        />
        <Metric
          label="Expenses"
          value={formatMoney(totals.expense)}
          foot="Spent this month"
          icon={<ArrowUpRight size={16} />}
        />
        <Metric
          label="Remaining"
          value={formatMoney(totals.income - totals.expense)}
          foot="Income minus expenses this month"
          icon={<Wallet size={16} />}
        />
        <Metric
          label="Total savings"
          value={formatMoney(totals.savingsBalance)}
          foot={`${totals.savingsAccountCount} savings ${totals.savingsAccountCount === 1 ? 'account' : 'accounts'}`}
          icon={<PiggyBank size={16} />}
        />
      </div>

      <div className="content-grid dashboard-charts">
        <DashboardCashFlow flows={flows} />
        <div className="surface-card">
          <div className="card-title-row">
            <div>
              <h3>Spending by category</h3>
              <p>Where this month's expenses went</p>
            </div>
          </div>
          <CategoryBreakdown categories={categories} />
        </div>
      </div>

      <div className="lower-grid">
        <div className="surface-card">
          <div className="card-title-row">
            <div>
              <h3>Recent transactions</h3>
              <p>Your latest money movements</p>
            </div>
            {transactions.length > 0 ? (
              <button className="text-button" type="button" onClick={() => onNavigate('transactions')}>
                See all
              </button>
            ) : null}
          </div>
          {transactions.length === 0 ? (
            <EmptyPanel
              icon={<FileText size={20} />}
              title="No transactions yet"
              description="Record income, expenses, or transfers to see them here."
              action={onAddTransaction ? (
                <button className="primary-button" type="button" onClick={onAddTransaction}>
                  <Plus size={16} /> Add transaction
                </button>
              ) : undefined}
            />
          ) : (
            <TransactionTable transactions={transactions.slice(0, 4)} compact />
          )}
        </div>

        <div className="surface-card">
          <div className="card-title-row">
            <div>
              <h3>Accounts</h3>
              <p>Current balance of each account</p>
            </div>
          </div>
          {accounts.length === 0 ? (
            <p className="card-note">No accounts yet. Add one to start tracking balances.</p>
          ) : (
            <div className="account-list">
              {accounts.map((account) => (
                <AccountRow key={account.id} account={account} transactions={transactions} />
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

const transactionPageSize = financePageSize;

function TransactionPagination({ total, page, onPage }: { total: number; page: number; onPage: (page: number) => void }) {
  if (total <= transactionPageSize) return null;
  const start = page * transactionPageSize;
  const end = Math.min(start + transactionPageSize, total);
  return <div className="table-pagination" aria-label="Transaction pages">
    <span>Showing {start + 1}–{end} of {total}</span>
    <div>
      <button className="secondary-button" type="button" onClick={() => onPage(page - 1)} disabled={page === 0}>Previous</button>
      <button className="secondary-button" type="button" onClick={() => onPage(page + 1)} disabled={end === total}>Next</button>
    </div>
  </div>;
}

function PagedTransactionTable({
  transactions,
  page,
  onPage,
  onEdit,
  onDelete,
}: {
  transactions: Transaction[];
  page: number;
  onPage: (page: number) => void;
  onEdit?: (transaction: Transaction) => void;
  onDelete?: (transaction: Transaction) => void;
}) {
  const pageCount = Math.max(1, Math.ceil(transactions.length / transactionPageSize));
  const safePage = Math.min(page, pageCount - 1);
  const start = safePage * transactionPageSize;
  const end = Math.min(start + transactionPageSize, transactions.length);
  return (
    <>
      <TransactionTable transactions={transactions.slice(start, end)} onEdit={onEdit} onDelete={onDelete} />
      <TransactionPagination total={transactions.length} page={safePage} onPage={onPage} />
    </>
  );
}

function ReportTransactionPage({ data, error, page, onPage, onEdit, onDelete }: {
  data?: FinancePage;
  error?: string;
  page: number;
  onPage: (page: number) => void;
  onEdit?: (transaction: Transaction) => void;
  onDelete?: (transaction: Transaction) => void;
}) {
  const total = data?.total;
  const lastPage = total === undefined ? page : Math.max(0, Math.ceil(total / transactionPageSize) - 1);
  useEffect(() => {
    if (page > lastPage) onPage(lastPage);
  }, [lastPage, onPage, page]);
  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (!data || page > lastPage) return <p className="card-note" role="status">Loading transactions…</p>;
  return <>
    <TransactionTable transactions={data.rows.filter((row) => row.kind !== 'savings')} onEdit={onEdit} onDelete={onDelete} />
    <TransactionPagination total={data.total} page={page} onPage={onPage} />
  </>;
}

function TransactionAnalysis({ transactions, report }: { transactions: Transaction[]; report?: FinanceScopeSummary | null }) {
  const [period, setPeriod] = useState<AnalysisPeriod>('month');
  const [periodOffset, setPeriodOffset] = useState(0);
  const [filters, setFilters] = useState(emptyTransactionAnalysisFilters);
  const [page, setPage] = useState(0);
  const periodAnchor = new Date();
  if (period === 'week') periodAnchor.setDate(periodAnchor.getDate() + periodOffset * 7);
  else if (periodOffset) {
    periodAnchor.setDate(1);
    periodAnchor.setMonth(periodAnchor.getMonth() + periodOffset);
  }
  const presetRange = transactionAnalysisRange(period === 'custom' ? 'month' : period, periodAnchor);
  if (periodOffset < 0 && period !== 'all' && period !== 'custom') {
    if (period === 'week') presetRange.to = dateOffset(new Date(presetRange.from + 'T12:00:00'), 6);
    else {
      const start = new Date(presetRange.from + 'T12:00:00');
      presetRange.to = dateOffset(new Date(start.getFullYear(), start.getMonth() + 1, 0), 0);
    }
  }
  const { from, to } = period === 'custom' ? filters : presetRange;
  const analysis = useMemo(
    () => analyzeTransactions(transactions, { ...filters, from, to }),
    [transactions, filters, from, to],
  );
  const facetRequest = useMemo(() => report ? (signal: AbortSignal) => loadFinanceFacets('', '', false, signal) : null, [report]);
  const facets = useFinanceReport(facetRequest);
  const { categories, accounts } = useMemo(() => transactionAnalysisOptions(facets.data?.facets ?? transactions), [facets.data, transactions]);
  const pageRequest = useMemo(() => report && !analysis.error
    ? (signal: AbortSignal) => loadFinancePage({ ...filters, from, to }, page * transactionPageSize, signal)
    : null, [report, analysis.error, filters, from, to, page]);
  const result = useFinanceReport(pageRequest);
  const totals = report ? result.data : analysis;
  const matchCount = report ? result.data?.total : analysis.matches.length;

  function updateFilter<Key extends keyof TransactionAnalysisFilters>(key: Key, value: TransactionAnalysisFilters[Key]) {
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(0);
  }

  function reset() {
    setPeriod('month');
    setPeriodOffset(0);
    setFilters(emptyTransactionAnalysisFilters);
    setPage(0);
  }

  const periodLabel = from && to ? `${formatDate(from)} – ${formatDate(to)}`
    : from ? `From ${formatDate(from)}`
    : to ? `Through ${formatDate(to)}`
    : 'All dates';

  return (
    <div className="transaction-analysis">
      <div className="metrics-grid transaction-analysis-metrics" aria-live="polite">
        <Metric label="Total income" value={analysis.error || !totals ? '—' : formatMoney(totals.income)} foot="Matching income entries" icon={<ArrowDownLeft size={16} />} />
        <Metric label="Total expenses" value={analysis.error || !totals ? '—' : formatMoney(totals.expense)} foot="Matching expense entries" icon={<ArrowUpRight size={16} />} />
        <Metric label="Money left" value={analysis.error || !totals ? '—' : formatMoney(totals.income - totals.expense)} foot="Income minus expenses" icon={<Wallet size={16} />} />
      </div>
      <section className="surface-card transaction-analysis-filters" aria-labelledby="transaction-filters-title">
        <div className="card-title-row">
          <div><h3 id="transaction-filters-title">Filters</h3><p>{periodLabel}</p></div>
          <div className="finance-period-actions">
            {period !== 'all' && period !== 'custom' ? <>
              <button type="button" className="secondary-button" onClick={() => { setPeriodOffset((offset) => offset - 1); setPage(0); }}>Previous</button>
              <button type="button" className="secondary-button" disabled={periodOffset >= 0} onClick={() => { setPeriodOffset((offset) => offset + 1); setPage(0); }}>Next</button>
            </> : null}
            <button type="button" className="text-button" onClick={reset}>Reset filters</button>
          </div>
        </div>
        <div className="transaction-filter-grid">
          <label className="transaction-filter-field">
            <span>Period</span>
            <Select aria-label="Period" value={period} onChange={(event) => { setPeriod(event.target.value as AnalysisPeriod); setPeriodOffset(0); setPage(0); }}>
              <option value="month">This month</option>
              <option value="last-month">Last month</option>
              <option value="week">This week</option>
              <option value="all">All time</option>
              <option value="custom">Custom date range</option>
            </Select>
          </label>
          {period === 'custom' ? (
            <>
              <DatePicker label="From" value={filters.from} max={filters.to || undefined} onChange={(value) => updateFilter('from', value)} placeholder="Any start date" clearable />
              <DatePicker label="To" value={filters.to} min={filters.from || undefined} onChange={(value) => updateFilter('to', value)} placeholder="Any end date" clearable />
            </>
          ) : null}
          <label className="transaction-filter-field">
            <span>Minimum amount (₹)</span>
            <RupeeInput placeholder="Any minimum" value={filters.minAmount} onValueChange={(value) => updateFilter('minAmount', value)} />
          </label>
          <label className="transaction-filter-field">
            <span>Maximum amount (₹)</span>
            <RupeeInput placeholder="Any maximum" value={filters.maxAmount} onValueChange={(value) => updateFilter('maxAmount', value)} />
          </label>
          <label className="transaction-filter-field">
            <span>Category</span>
            <Select aria-label="Category" value={filters.category} onChange={(event) => updateFilter('category', event.target.value)}>
              <option value="">All categories</option>
              {categories.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </Select>
          </label>
          <label className="transaction-filter-field">
            <span>Account</span>
            <Select aria-label="Account" value={filters.account} onChange={(event) => updateFilter('account', event.target.value)}>
              <option value="">All accounts</option>
              {accounts.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </Select>
          </label>
          <label className="transaction-filter-field">
            <span>Kind</span>
            <Select aria-label="Kind" value={filters.kind} onChange={(event) => updateFilter('kind', event.target.value as TransactionAnalysisFilters['kind'])}>
              <option value="all">All types</option>
              <option value="income">Income</option>
              <option value="expense">{transactionKindLabels.expense}</option>
              <option value="transfer">{transactionKindLabels.transfer}</option>
            </Select>
          </label>
          <label className="transaction-filter-field">
            <span>Source</span>
            <Select aria-label="Source" value={filters.source} onChange={(event) => updateFilter('source', event.target.value as TransactionAnalysisFilters['source'])}>
              <option value="all">All sources</option>
              <option value="manual">Manual</option>
              <option value="scheduled">Scheduled</option>
              <option value="investment">Investment</option>
            </Select>
          </label>
          <label className="transaction-filter-field">
            <span>Search</span>
            <input type="search" placeholder="Search transactions" value={filters.search} onChange={(event) => updateFilter('search', event.target.value)} />
          </label>
        </div>
        {analysis.error ? <p role="alert" className="form-error">{analysis.error}</p> : null}
        {facets.error ? <p role="alert" className="form-error">{facets.error}</p> : null}
      </section>
      <section className="surface-card" aria-labelledby="transaction-matches-title">
        <div className="card-title-row">
          <div>
            <h3 id="transaction-matches-title">Matching transactions</h3>
            {!analysis.error && matchCount !== undefined ? <p>{matchCount} {matchCount === 1 ? 'entry' : 'entries'}</p> : null}
          </div>
        </div>
        {analysis.error ? <p className="card-note">Adjust the filters to see matching entries.</p>
          : report ? <ReportTransactionPage data={result.data} error={result.error} page={page} onPage={setPage} />
          : <PagedTransactionTable transactions={analysis.matches} page={page} onPage={setPage} />}
      </section>
    </div>
  );
}

export function TransactionsView({
  report,
  transactions,
  allTransactions,
  searchQuery,
  filter,
  onSearch,
  onFilter,
  onAddTransaction,
  onEditTransaction,
  onDeleteTransaction,
}: {
  report?: FinanceScopeSummary | null;
  transactions: Transaction[];
  allTransactions: Transaction[];
  searchQuery: string;
  filter: 'all' | TransactionKind;
  onSearch: (value: string) => void;
  onFilter: (value: 'all' | TransactionKind) => void;
  onAddTransaction?: () => void;
  onEditTransaction?: (transaction: Transaction) => void;
  onDeleteTransaction?: (transaction: Transaction) => void;
}) {
  const [section, setSection] = useState<'history' | 'analysis'>('history');
  const [page, setPage] = useState(0);
  const analysisOpen = section === 'analysis';
  const request = useMemo(() => report && !analysisOpen
    ? (signal: AbortSignal) => loadFinancePage({ search: searchQuery, kind: filter }, page * transactionPageSize, signal, { historySearch: true })
    : null, [report, analysisOpen, page, searchQuery, filter]);
  const result = useFinanceReport(request);
  const emptyLedger = report ? result.data?.hasAny === false : allTransactions.length === 0;
  return (
    <>
      <SectionHeading
        title={analysisOpen ? 'Transaction analysis' : 'Transactions'}
        description={analysisOpen ? 'Review your income, spending and money left for the records you select.' : 'Every income, expense and transfer you have recorded.'}
        action={onAddTransaction ? (
          <button className="primary-button" type="button" onClick={onAddTransaction}>
            <Plus size={16} /> Add transaction
          </button>
        ) : undefined}
      />
      <nav className="analytics-tabs transaction-pages" aria-label="Transaction pages">
        <button type="button" className={!analysisOpen ? 'active' : ''} aria-current={!analysisOpen ? 'page' : undefined} onClick={() => setSection('history')}>History</button>
        <button type="button" className={analysisOpen ? 'active' : ''} aria-current={analysisOpen ? 'page' : undefined} onClick={() => setSection('analysis')}>Analysis</button>
      </nav>
      {analysisOpen ? <TransactionAnalysis transactions={allTransactions} report={report} /> : <>
      {emptyLedger ? (
        <div className="surface-card">
          <EmptyPanel
            icon={<FileText size={20} />}
            title="No transactions yet"
            description="Record your first income, expense, or transfer to start building your history."
            action={onAddTransaction ? (
              <button className="primary-button" type="button" onClick={onAddTransaction}>
                <Plus size={16} /> Add transaction
              </button>
            ) : undefined}
          />
        </div>
      ) : (
        <div className="surface-card">
          <div className="filter-row">
            <label className="search-field">
              <Search size={16} />
              <input
                value={searchQuery}
                onChange={(event) => { setPage(0); onSearch(event.target.value); }}
                placeholder="Search transactions"
                aria-label="Search transactions"
              />
            </label>
            <Select
              className="compact-select"
              value={filter}
              onChange={(event) => { setPage(0); onFilter(event.target.value as 'all' | TransactionKind); }}
              aria-label="Filter by type"
            >
              <option value="all">All types</option>
              <option value="income">{transactionKindLabels.income}</option>
              <option value="expense">{transactionKindLabels.expense}</option>
              <option value="transfer">{transactionKindLabels.transfer}</option>
            </Select>
          </div>
          {report ? <ReportTransactionPage data={result.data} error={result.error} page={page} onPage={setPage} onEdit={onEditTransaction} onDelete={onDeleteTransaction} />
            : <PagedTransactionTable transactions={transactions} page={page} onPage={setPage} onEdit={onEditTransaction} onDelete={onDeleteTransaction} />}
        </div>
      )}
      </>}
    </>
  );
}

function SavingsBalanceMetric() {
  const [balances, setBalances] = useState<SavingsBalance[]>();
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void loadSavingsBalances().then((result) => {
      if (active) setBalances(result);
    }).catch((caught: unknown) => {
      if (active) setError(caught instanceof Error ? caught.message : 'Could not load savings.');
    });
    return () => { active = false; };
  }, []);

  const totalPaise = balances?.reduce((total, { balance }) => total + Math.round(balance * 100), 0);
  const breakdown = balances?.map(({ storage_type, balance }) =>
    `${savingsLocations[storage_type]} ${formatMoney(balance)}`).join(' · ');
  return <Metric
    label="Savings balance"
    value={totalPaise === undefined ? '—' : formatMoney(totalPaise / 100)}
    foot={error || breakdown || (balances ? 'No savings recorded' : 'Loading savings…')}
    icon={<PiggyBank size={16} />}
  />;
}

export function AccountsView({
  accounts,
  transactions,
  position,
  actions,
  onAddAccount,
  onEditAccount,
}: {
  accounts: Account[];
  transactions: Transaction[];
  position: { assets: number; owed: number; net: number };
  actions: FinanceActions;
  onAddAccount?: () => void;
  onEditAccount?: (account: Account) => void;
}) {
  const rank = { active: 0, inactive: 1, deleted: 2 } as const;
  const ordered = accounts.filter(a => !a.ipoCustody).sort((a, b) => rank[stateOf(a)] - rank[stateOf(b)]);
  return (
    <>
      <SectionHeading
        title="Accounts"
        description="Bank accounts, cash, wallets and credit cards in one place."
        action={onAddAccount ? (
          <button className="primary-button" type="button" onClick={onAddAccount}>
            <Plus size={16} /> Add account
          </button>
        ) : undefined}
      />
      <div className="metrics-grid">
        <Metric label="Total assets" value={formatMoney(position.assets)} foot="Bank, cash and wallet balances, including blocked IPO funds" icon={<Wallet size={16} />} />
        <Metric label="Credit card owed" value={formatMoney(position.owed)} foot="Outstanding on your cards" icon={<CreditCard size={16} />} />
        <Metric label="Net position" value={formatMoney(position.net)} foot="Assets minus amounts owed" icon={<PiggyBank size={16} />} />
        <SavingsBalanceMetric />
      </div>
      <div className="surface-card">
        <div className="card-title-row">
          <div>
            <h3>All accounts</h3>
            <p>Bank balances include blocked IPO funds; available amounts are shown separately.</p>
          </div>
        </div>
        {ordered.length === 0 ? (
          <EmptyPanel
            icon={<Wallet size={20} />}
            title="No accounts yet"
            description="Add the places your money lives so every transaction has somewhere to go."
            action={onAddAccount ? (
              <button className="primary-button" type="button" onClick={onAddAccount}>
                <Plus size={16} /> Add account
              </button>
            ) : undefined}
          />
        ) : (
          <div className="account-list expanded">
            {ordered.map((account) => {
              const usage = account.transactionCount ?? transactions.filter((t) => t.accountId === account.id || t.toAccountId === account.id).length;
              return (
                <AccountRow
                  key={account.id}
                  account={account}
                  transactions={transactions}
                  actions={onEditAccount ? (
                    <ItemActions
                      name={account.name}
                      state={stateOf(account)}
                      usageCount={usage}
                      onEdit={onEditAccount ? () => onEditAccount(account) : undefined}
                      onSetState={(state) => actions.setItemState('accounts', account.id, state)}
                      onDeletePermanently={() => actions.deleteItemPermanently('accounts', account.id)}
                    />
                  ) : undefined}
                />
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}

const analyticsPeriods = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly', all: 'All time', custom: 'Custom' } as const;
type AnalyticsRange = keyof typeof analyticsPeriods;

function dateOffset(date: Date, days: number): string {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return `${copy.getFullYear()}-${String(copy.getMonth() + 1).padStart(2, '0')}-${String(copy.getDate()).padStart(2, '0')}`;
}

function rangeForPreset(range: Exclude<AnalyticsRange, 'custom' | 'all'>, offset = 0) {
  const now = new Date();
  if (range === 'monthly') {
    if (offset) now.setDate(1);
    now.setMonth(now.getMonth() + offset);
    return { from: dateOffset(new Date(now.getFullYear(), now.getMonth(), 1), 0),
      to: offset === 0 ? dateOffset(now, 0) : dateOffset(new Date(now.getFullYear(), now.getMonth() + 1, 0), 0) };
  }
  if (range === 'yearly') {
    now.setFullYear(now.getFullYear() + offset);
    return { from: `${now.getFullYear()}-01-01`, to: offset === 0 ? dateOffset(now, 0) : `${now.getFullYear()}-12-31` };
  }
  if (range === 'weekly') {
    now.setDate(now.getDate() + offset * 7);
    const mondayOffset = (now.getDay() + 6) % 7;
    return { from: dateOffset(now, -mondayOffset), to: offset === 0 ? dateOffset(now, 0) : dateOffset(now, 6 - mondayOffset) };
  }
  now.setDate(now.getDate() + offset);
  const day = dateOffset(now, 0);
  return { from: day, to: day };
}

function statementAccount(transaction: AnalyticsTransaction): string {
  if (transaction.kind === 'savings' && transaction.savingsActivity === 'deposit' && transaction.toAccountName) {
    return transaction.toAccountName + ' → ' + transaction.accountName;
  }
  return transaction.toAccountName ? transaction.accountName + ' → ' + transaction.toAccountName : transaction.accountName;
}

function AnalyticsStatement({ rows, total = rows.length, loadMore }: {
  rows: AnalyticsTransaction[];
  total?: number;
  loadMore?: (offset: number, signal: AbortSignal) => Promise<AnalyticsTransaction[]>;
}) {
  const [visibleCount, setVisibleCount] = useState(transactionPageSize);
  const [additional, setAdditional] = useState<AnalyticsTransaction[]>([]);
  const [error, setError] = useState('');
  const footer = useRef<HTMLParagraphElement>(null);
  const loaded = loadMore ? rows.length + additional.length : rows.length;
  const end = Math.min(visibleCount, loaded);
  const hasMore = end < total;

  useEffect(() => {
    if (!loadMore || visibleCount <= loaded || !hasMore || error) return;
    const controller = new AbortController();
    void loadMore(loaded, controller.signal).then((page) => {
      if (controller.signal.aborted) return;
      if (page.length) setAdditional((current) => [...current, ...page]);
      else setError('The statement changed. Refresh it to load the remaining entries.');
    }).catch((caught: unknown) => {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : 'Could not load transactions.');
    });
    return () => controller.abort();
  }, [loadMore, visibleCount, loaded, hasMore, error]);

  useEffect(() => {
    const target = footer.current;
    if (!target || !hasMore || error || visibleCount > loaded) return;

    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      setVisibleCount(end + transactionPageSize);
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [end, error, hasMore, loaded, visibleCount]);

  if (!rows.length) return <p className="card-note">No transactions match these filters.</p>;

  return <>
    <div className="finance-statement-scroll">
      <table className="finance-analytics-table">
        <thead><tr><th>Date</th><th>Description</th><th>Category</th><th>Type</th><th>Account</th><th>Source</th><th>Amount</th></tr></thead>
        <tbody>{(loadMore ? [...rows, ...additional] : rows.slice(0, end)).map((row) => (
          <tr key={row.id}>
            <td>{formatDate(row.date)}</td><td>{row.name}</td><td>{row.categoryName || '—'}</td><td>{row.kind === 'savings' ? '—' : transactionKindLabels[row.kind]}</td>
            <td>{statementAccount(row)}</td><td>{analyticsSources[row.source]}</td>
            <td className={row.kind === 'income' ? 'positive' : row.kind === 'expense' ? 'negative' : undefined}>{formatMoney(row.amount)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
    {total > transactionPageSize ? <p className="card-note" role="status" ref={footer}>Showing {end} of {total}</p> : null}
    {error ? <div className="card-note"><p role="alert">{error}</p><button type="button" className="secondary-button" onClick={() => setError('')}>Try again</button></div> : null}
  </>;
}

export function AnalyticsView({ transactions, accounts, accountTransactions, report }: {
  transactions: AnalyticsTransaction[];
  accounts: Account[];
  accountTransactions: Transaction[];
  report?: FinanceScopeSummary | null;
}) {
  const [range, setRange] = useState<AnalyticsRange>('monthly');
  const [rangeOffset, setRangeOffset] = useState(0);
  const monthly = rangeForPreset('monthly');
  const [customFrom, setCustomFrom] = useState(monthly.from);
  const [customTo, setCustomTo] = useState(monthly.to);
  const [selectedFilters, setFilters] = useState(emptyAnalyticsFilters);
  const [searchInput, setSearchInput] = useState('');
  const [reportSearch, setReportSearch] = useState('');
  const searchTerm = searchInput.trim();
  const search = report ? reportSearch : searchTerm;
  const searchPending = Boolean(report && search !== searchTerm);
  const [compare, setCompare] = useState(false);
  const [exportError, setExportError] = useState('');
  const [exporting, setExporting] = useState(false);
  const exportRequest = useRef<AbortController | null>(null);
  useEffect(() => () => exportRequest.current?.abort(), []);
  useEffect(() => {
    if (!searchPending) return;
    const timeout = window.setTimeout(() => setReportSearch(searchTerm), 200);
    return () => window.clearTimeout(timeout);
  }, [searchPending, searchTerm]);
  const allDates = useMemo(() => {
    if (!transactions.length) return null;
    let from = transactions[0].date;
    let to = from;
    for (const { date } of transactions) {
      if (date < from) from = date;
      if (date > to) to = date;
    }
    return { from, to };
  }, [transactions]);
  const selectedRange = range === 'custom' ? { from: customFrom, to: customTo }
    : range === 'all' ? { from: '', to: '' } : rangeForPreset(range, rangeOffset);
  const facetFrom = selectedRange.from;
  const facetTo = selectedRange.to;
  const facetRequest = useMemo(() => report && (range === 'all' || (facetFrom && facetTo && facetFrom <= facetTo))
    ? (signal: AbortSignal) => loadFinanceFacets(facetFrom, facetTo, true, signal)
    : null, [report, range, facetFrom, facetTo]);
  const facets = useFinanceReport(facetRequest);
  const bounds = facets.data?.from && facets.data.to ? { from: facets.data.from, to: facets.data.to } : null;
  const activeRange = range === 'all' ? bounds ?? allDates ?? monthly : selectedRange;
  const { from, to } = activeRange;
  const validRange = Boolean(from && to && from <= to);
  const periodTransactions = useMemo(() => validRange
    ? analyzeTransactions(transactions, { ...emptyTransactionAnalysisFilters, from, to }).matches
    : [], [transactions, validRange, from, to]);
  const periodFacets = facets.data?.facets ?? periodTransactions;
  const filters = useMemo(() => report && !facets.data ? selectedFilters
    : reconcileAnalyticsFilters(periodFacets, selectedFilters), [report, facets.data, periodFacets, selectedFilters]);
  if (validRange && filters !== selectedFilters) setFilters(filters);

  const options = useMemo(() => analyticsFilterOptions(periodFacets, filters), [periodFacets, filters]);
  const reportFilters = useMemo(() => ({ ...filters, from, to, search }), [filters, from, to, search]);
  const analytics = useMemo(() => analyzeTransactions(periodTransactions, { ...emptyTransactionAnalysisFilters, ...reportFilters }),
    [periodTransactions, reportFilters]);
  const localBalance = useMemo(() => accountBalanceAsOf(accounts, accountTransactions, transactions,
    range === 'all' ? null : to, filters.account), [accounts, accountTransactions, transactions, range, to, filters.account]);
  const days = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1 || 1);
  const months = Math.max(1, ((Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1) || 1);
  const previousRange = useMemo(() => {
    const anchor = new Date(from + 'T12:00:00');
    return { from: dateOffset(anchor, -days), to: dateOffset(anchor, -1) };
  }, [from, days]);
  const localPrevious = useMemo(() => !report && compare && validRange && range !== 'all'
    ? analyzeTransactions(transactions, { ...emptyTransactionAnalysisFilters, ...reportFilters, ...previousRange }) : null,
    [report, compare, validRange, range, transactions, reportFilters, previousRange]);
  const reportRequest = useMemo(() => report && validRange && facets.data
    ? (signal: AbortSignal) => loadFinanceAnalysis(
      reportFilters, range === 'all' ? null : to, months > 36 ? 'year' : days > 62 ? 'month' : 'day',
      compare && range !== 'all' ? previousRange : null, signal,
    ) : null, [report, validRange, facets.data, reportFilters, range, to, months, days, compare, previousRange]);
  const serverResult = useFinanceReport(reportRequest);
  const remote = serverResult.data;
  const previous = remote?.previous ?? localPrevious;
  const localRollups = useMemo(() => {
    const categories = new Map<string, { name: string; amount: number }>();
    const types = new Map<string, { name: string; amount: number }>();
    const accounts = new Map<string, { name: string; amount: number }>();
    const savings = new Map<string, { name: string; amount: number }>();
    let largestExpense: AnalyticsTransaction | undefined;
    let largestIncome: AnalyticsTransaction | undefined;
    let savingsDepositsPaise = 0;
    const add = (groups: typeof categories, key: string, name: string, paise: number) => groups.set(key, { name, amount: (groups.get(key)?.amount ?? 0) + paise });
    for (const transaction of analytics.matches) {
      const paise = Math.round(transaction.amount * 100);
      if (transaction.kind === 'savings') {
        if (transaction.savingsActivity === 'deposit' && (transaction.toAccountId || transaction.toAccountName)) {
          savingsDepositsPaise += paise;
        }
        add(savings, transaction.accountId, transaction.accountName, transaction.savingsActivity === 'withdrawal' ? -paise : paise);
        continue;
      }
      add(types, transaction.kind, transactionKindLabels[transaction.kind], paise);
      if (transaction.kind !== 'income' && transaction.kind !== 'expense') continue;
      if (transaction.kind === 'expense') {
        if (!largestExpense || transaction.amount > largestExpense.amount) largestExpense = transaction;
        add(categories, transaction.categoryId ?? 'uncategorised', transaction.categoryName ?? 'Uncategorised', paise);
      } else if (!largestIncome || transaction.amount > largestIncome.amount) largestIncome = transaction;
      add(accounts, transaction.accountId, transaction.accountName, transaction.kind === 'income' ? paise : -paise);
    }
    return { categories, types, accounts, savings, largestExpense, largestIncome, savingsDeposits: savingsDepositsPaise / 100 };
  }, [analytics.matches]);
  const rollups = useMemo(() => {
    if (!remote) return localRollups;
    const categories = new Map<string, { name: string; amount: number }>();
    const types = new Map<string, { name: string; amount: number }>();
    const accounts = new Map<string, { name: string; amount: number }>();
    const savings = new Map<string, { name: string; amount: number }>();
    const groups = { categories, types, accounts, savings };
    for (const { bucket, id, name, total } of remote.groups) {
      groups[bucket].set(id, {
        name: bucket === 'types' ? transactionKindLabels[id as TransactionKind] : name,
        amount: Math.round(total * 100),
      });
    }
    return { ...groups, largestExpense: remote.largestExpense, largestIncome: remote.largestIncome, savingsDeposits: remote.savingsDeposits };
  }, [localRollups, remote]);
  const statement = useMemo(() => remote?.rows ?? [...analytics.matches].sort((a, b) => b.date.localeCompare(a.date)
    || (b.time ?? '').localeCompare(a.time ?? '')), [remote, analytics.matches]);
  const statementTotal = remote?.total ?? statement.length;
  const loadMore = useMemo(() => report ? async (offset: number, signal: AbortSignal) =>
    (await loadFinancePage(reportFilters, offset, signal, { savings: true, totals: false })).rows : undefined, [report, reportFilters]);
  const { income, expense } = remote ?? analytics;
  const accountBalance = remote ? accounts.reduce((total, account) =>
    account.isLiability || account.ipoCustody || (filters.account && account.id !== filters.account)
      ? total : total + Math.round((remote.balances[account.id] ?? 0) * 100), 0) / 100 : localBalance;
  const savingsRate = income ? Math.round((rollups.savingsDeposits / income) * 100) : null;
  const invalid = analytics.error || (!from || !to ? 'Choose both dates.' : '');

  const exportStatement = async (format: 'csv' | 'xlsx' | 'pdf') => {
    setExporting(true);
    setExportError('');
    const controller = new AbortController();
    exportRequest.current = controller;
    const account = options.account.find(([id]) => id === filters.account)?.[1] ?? 'All accounts';
    const category = options.category.find(([id]) => id === filters.category)?.[1] ?? 'All categories';
    try {
      const rows = report ? await loadAllFinanceRows(reportFilters, true, controller.signal) : statement;
      const output: TableReport = {
        title: 'Financial transaction statement', filename: 'transactions-' + from + '-to-' + to,
        summary: [
          formatDate(from) + ' – ' + formatDate(to),
          [account, category, filters.kind === 'all' ? 'All types' : transactionKindLabels[filters.kind],
            filters.source === 'all' ? 'All sources' : analyticsSources[filters.source]].join(' · '),
          'Income ' + formatMoney(income) + ' · Expenses ' + formatMoney(expense) + ' · Net movement ' + formatMoney(income - expense),
        ],
        headers: ['Date', 'Description', 'Category', 'Type', 'Account', 'Source', 'Amount (INR)'],
        rows: rows.map((row) => [row.date, row.name, row.categoryName ?? '', row.kind === 'savings' ? '' : transactionKindLabels[row.kind],
          statementAccount(row), analyticsSources[row.source], row.amount]),
        amountColumn: 6,
      };
      if (!controller.signal.aborted) await downloadReport(output, format);
    } catch (error) {
      if (!controller.signal.aborted) setExportError(error instanceof Error ? error.message : 'Could not export this statement.');
    } finally {
      if (!controller.signal.aborted) setExporting(false);
    }
  };

  return <>
    <SectionHeading title="Analysis" description="See cash flow and recorded activity in your selected period." />
    <div className="analytics-controls surface-card">
      <div className="analytics-tabs" aria-label="Analysis period">
        {(Object.keys(analyticsPeriods) as AnalyticsRange[]).map((option) => (
          <button key={option} type="button" className={range === option ? 'active' : ''} aria-pressed={range === option} onClick={() => { setRange(option); setRangeOffset(0); }}>{analyticsPeriods[option]}</button>
        ))}
      </div>
      {range !== 'all' && range !== 'custom' ? <div className="finance-period-actions">
        <button type="button" className="secondary-button" onClick={() => setRangeOffset((offset) => offset - 1)}>Previous</button>
        <button type="button" className="secondary-button" disabled={rangeOffset >= 0} onClick={() => setRangeOffset((offset) => offset + 1)}>Next</button>
      </div> : null}
      {range === 'custom' ? <div className="analytics-date-range"><DatePicker label="From" value={customFrom} max={customTo || undefined} onChange={setCustomFrom} clearable /><DatePicker label="To" value={customTo} min={customFrom || undefined} onChange={setCustomTo} clearable /></div> : null}
      {from && to ? <p>{formatDate(from)} – {formatDate(to)}</p> : null}
      <label className="search-field finance-analytics-search">
        <Search size={16} aria-hidden="true" />
        <input type="search" aria-label="Search transactions" placeholder="Search transactions" value={searchInput}
          onChange={(event) => {
            const value = event.target.value;
            setSearchInput(value);
            if (!value.trim()) setReportSearch('');
          }} />
      </label>
      <div className="form-grid finance-analytics-filters">
        {([['account', 'Account', options.account], ['category', 'Category', options.category]] as const).map(([key, label, values]) =>
          <label key={key}>{label}<Select aria-label={label} value={filters[key]} onChange={(event) => setFilters({ ...filters, [key]: event.target.value })}>
            <option value="">All</option>{values.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </Select></label>)}
        {([['kind', 'Type'], ['source', 'Source']] as const).map(([key, label]) =>
          <label key={key}>{label}<Select aria-label={label} value={filters[key]} onChange={(event) => setFilters({ ...filters, [key]: event.target.value as AnalyticsFilters[typeof key] })}>
            <option value="all">All</option>{options[key].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </Select></label>)}
      </div>
      {range !== 'all' ? <label className="recognition-check"><input type="checkbox" checked={compare} onChange={(event) => setCompare(event.target.checked)} /> Compare with the previous period of equal length</label> : null}
    </div>
    {invalid || facets.error || serverResult.error ? <p className="form-error" role="alert">{invalid || facets.error || serverResult.error}</p>
      : report && !remote ? <p className="card-note" role="status">Loading analysis…</p> : <>
      <div className="metrics-grid">
        <Metric label="Income" value={formatMoney(income)} foot={previous ? 'Previous ' + formatMoney(previous.income) : 'Selected period'} icon={<ArrowDownLeft size={16} />} />
        <Metric label="Net position" value={formatMoney(accountBalance)} foot={range === 'all' ? 'Total money in accounts' : `Account balances as of ${formatDate(to)}`} icon={<Wallet size={16} />} />
        <Metric label="Expenses" value={formatMoney(expense)} foot={previous ? 'Previous ' + formatMoney(previous.expense) : 'Selected period'} icon={<ArrowUpRight size={16} />} />
        <Metric label="Remaining" value={formatMoney(income - expense)} foot="Income minus expenses in this period" icon={<Wallet size={16} />} />
        <Metric label="Savings rate" value={savingsRate === null ? '—' : savingsRate + '%'} foot={`${formatMoney(rollups.savingsDeposits)} added to Savings from other accounts${savingsRate === null ? ' · No income in this period' : ''}`} icon={<PiggyBank size={16} />} />
        <Metric label="Largest expense" value={rollups.largestExpense ? formatMoney(rollups.largestExpense.amount) : '—'} foot={rollups.largestExpense?.name ?? 'No expenses in this period'} icon={<ArrowUpRight size={16} />} />
        <Metric label="Largest income" value={rollups.largestIncome ? formatMoney(rollups.largestIncome.amount) : '—'} foot={rollups.largestIncome?.name ?? 'No income in this period'} icon={<ArrowDownLeft size={16} />} />
        <Metric label="Daily average spend" value={formatMoney(expense / days)} foot={days + ' calendar days'} icon={<FileText size={16} />} />
        <Metric label="Monthly average spend" value={formatMoney(expense / months)} foot={months + ' calendar months in range'} icon={<FileText size={16} />} />
      </div>
      {previous ? <p className="form-hint">Comparison period · {formatDate(previousRange.from)} – {formatDate(previousRange.to)}
        {previous.expense > 0 ? ' · Spending changed by ' + new Intl.NumberFormat('en-IN', { style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 1 }).format((expense - previous.expense) / previous.expense) : null}
      </p> : null}
      <AnalyticsTrend transactions={remote?.trend ?? analytics.matches} from={from} to={to} days={days} months={months} />
      <div className="content-grid analytics-grid">
        {([
          ['Expenses by category', 'category', rollups.categories, 'No matching expenses.'],
          ['Transactions by type', 'kind', rollups.types, 'No matching transactions.'],
          ['Net cash flow by account', 'account', rollups.accounts, 'No matching income or expenses.'],
          ['Savings by account', 'account', rollups.savings, 'No savings activity in this view.'],
        ] as const).map(([title, key, groups, empty]) =>
          <section className="surface-card" key={title}><h3>{title}</h3>
            {[...groups].sort((a, b) => Math.abs(b[1].amount) - Math.abs(a[1].amount)).map(([id, entry]) =>
              <button className="text-button finance-drilldown" key={id} type="button" aria-pressed={filters[key] === id} onClick={() => setFilters({ ...filters, [key]: filters[key] === id ? '' : id })}><span>{entry.name}</span><strong>{formatMoney(entry.amount / 100)}</strong></button>)}
            {!groups.size ? <p className="card-note">{empty}</p> : null}
          </section>)}
      </div>
      <section className="surface-card">
        <div className="card-title-row"><div><h3>Transaction statement</h3><p>{statementTotal} transactions in your filtered view</p></div>
          <div className="finance-export-actions">
            {([['csv', 'CSV'], ['xlsx', 'Excel'], ['pdf', 'Print / PDF']] as const).map(([format, label]) => <button className="secondary-button" key={format} type="button" disabled={exporting || searchPending} onClick={() => void exportStatement(format)}>{label}</button>)}
          </div>
        </div>
        {exportError ? <p className="form-error" role="alert">{exportError}</p> : null}
        <AnalyticsStatement key={JSON.stringify([reportFilters, compare])} rows={statement} total={statementTotal} loadMore={loadMore} />
      </section>
    </>}
  </>;
}
