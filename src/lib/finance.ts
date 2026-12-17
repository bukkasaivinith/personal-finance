import type { FinanceScopeSummary } from '@/lib/finance-reports';

export const transactionKinds = ['income', 'expense', 'transfer'] as const;
export type TransactionKind = typeof transactionKinds[number];
export const transactionKindLabels: Record<TransactionKind, string> = {
  income: 'Income', expense: 'Expense', transfer: 'Transfer between accounts',
};

export type ItemStatus = {
  isActive: boolean;
  deletedAt: string | null;
};

export type StandardTransactionType = { id: string; kind: TransactionKind };

export type CategoryOption = ItemStatus & {
  id: string;
  name: string;
  emoji: string | null;
  parentId: string | null;
  transactionTypeIds: string[];
};

export type Account = ItemStatus & {
  ipoCustody?: string | null;
  ipoCommitted?: number;
  postedBalance?: number;
  transactionCount?: number;
  savingsChange?: number;
  id: string;
  name: string;
  description: string;
  openingBalance: number;
  openingBalanceDate: string;
  isLiability: boolean;
};

export type Transaction = {
  id: string;
  name: string;
  kind: TransactionKind;
  categoryId: string | null;
  categoryName: string | null;
  categoryEmoji: string | null;
  categoryArchived: boolean;
  amount: number;
  date: string;
  time: string | null;
  accountId: string;
  accountName: string;
  accountArchived: boolean;
  toAccountId: string | null;
  toAccountName: string | null;
  toAccountArchived: boolean;
  /** Direction of a transfer shown to a member when its other account is private. */
  transferDirection: 'in' | 'out' | null;
  recurringEntryId: string | null;
  investmentId: string | null;
  splitBillId?: string | null;
  source: 'manual' | 'scheduled' | 'investment';
};

export type TransactionDraft = {
  name: string;
  typeId: string;
  categoryId: string | null;
  amount: number;
  date: string;
  time: string | null;
  accountId: string;
  toAccountId: string | null;
};

export type AnalyticsTransaction = Pick<Transaction,
  'id' | 'name' | 'categoryId' | 'categoryName' | 'amount' | 'date' |
  'time' | 'accountId' | 'accountName' | 'toAccountId' | 'toAccountName'
> & (
  { kind: Transaction['kind']; source: Transaction['source'] } |
  { kind: 'savings'; source: 'savings'; savingsActivity: 'opening' | 'deposit' | 'withdrawal' }
);

export type Budget = {
  id: string;
  categoryId: string;
  amount: number;
};

export type RecurringFrequency = 'daily' | 'weekly' | 'monthly' | 'custom';
export type RecurringIntervalUnit = 'day' | 'week' | 'month';

export type RecurringEntry = {
  id: string;
  name: string;
  kind: TransactionKind | null;
  categoryId: string | null;
  amount: number;
  accountId: string;
  toAccountId: string | null;
  frequency: RecurringFrequency;
  intervalValue: number;
  intervalUnit: RecurringIntervalUnit;
  nextDate: string;
  endDate: string | null;
  monthDay: number | null;
  isActive: boolean;
  lastProcessedDate: string | null;
};

export type RecurringEntryDraft = Omit<RecurringEntry, 'id' | 'kind' | 'isActive' | 'lastProcessedDate'> & { typeId: string };

export type ActivityAction =
  | 'created'
  | 'renamed'
  | 'deactivated'
  | 'activated'
  | 'deleted'
  | 'restored'
  | 'updated'
  | 'permanently_deleted'
  | 'paused'
  | 'resumed'
  | 'processed'
  | 'signed_in'
  | 'signed_out'
  | 'settled'
  | 'invited'
  | 'access_granted'
  | 'access_revoked'
  | 'suspended'
  | 'reactivated';

export type ActivityEvent = {
  id: string;
  entityTable: 'transaction_types' | 'categories' | 'accounts' | 'transactions' | 'budgets' | 'recurring_entries' | 'authentication' | 'investments' | 'investment_types' | 'workspace' | 'workspace_invitation' | 'ipo_events';
  entityId: string;
  entityName: string;
  action: ActivityAction;
  createdAt: string;
  details: Record<string, unknown>;
  actorEmail?: string;
};

export type InvestmentStatus = 'active' | 'settled';

export type InvestmentType = {
  id: string;
  name: string;
};

export type Investment = {
  id: string;
  name: string;
  investmentType: string;
  investmentTypeId: string;
  notes: string;
  fundingAccountId: string;
  capitalAccountId: string;
  principalAmount: number;
  investedOn: string;
  status: InvestmentStatus;
  finalAmount: number | null;
  profitAmount: number | null;
  settledOn: string | null;
  accountingMode: 'capital_pool' | 'return_to_funding';
  currentEstimatedValue: number | null;
  valueUpdatedOn: string | null;
  targetAmount: number | null;
  maturityDate: string | null;
  withdrawnCapital: number;
  withdrawnProfit: number;
  withdrawnTotal: number;
};

export type InvestmentDraft = {
  name: string;
  investmentTypeId: string;
  notes: string;
  fundingAccountId: string;
  principalAmount: number;
  investedOn: string;
};

export type TransactionUsage = { categories: Record<string, number> };

export type FinanceData = {
  report?: FinanceScopeSummary | null;
  transactionUsage?: TransactionUsage;
  analyticsTransactions?: AnalyticsTransaction[];
  savingsSummary?: { balance: number; accountCount: number };
  standardTypes: StandardTransactionType[];
  categories: CategoryOption[];
  accounts: Account[];
  transactions: Transaction[];
  budgets: Budget[];
  recurringEntries: RecurringEntry[];
  investments: Investment[];
  investmentTypes: InvestmentType[];
};

export type CategoryTotal = { name: string; total: number; share: number };

export type MonthSummary = {
  income: number;
  expense: number;
  net: number;
  savingsRate: number | null;
  dailyAverage: number;
  transactionCount: number;
  categories: CategoryTotal[];
};

export type MonthlyFlow = { month: string; income: number; expense: number };

const pad = (value: number) => String(value).padStart(2, '0');

export function toDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function todayKey(): string {
  return toDateKey(new Date());
}

export function currentTimeKey(): string {
  const now = new Date();
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export function currentMonthKey(): string {
  return todayKey().slice(0, 7);
}

export function recentMonthKeys(count: number, month: string): string[] {
  const [year, monthNumber] = month.split('-').map(Number);
  return Array.from({ length: count }, (_, index) =>
    new Date(Date.UTC(year, monthNumber - index - 1, 1)).toISOString().slice(0, 7),
  );
}

export function parseAmount(value: string): number {
  return Math.round(Number(value) * 100) / 100;
}

export function formatMonth(month: string): string {
  return new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' }).format(
    new Date(`${month}-01T12:00:00`),
  );
}

export function formatShortMonth(month: string): string {
  return new Intl.DateTimeFormat('en-IN', { month: 'short' }).format(new Date(`${month}-01T12:00:00`));
}

const dateFormat = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
const moneyNumberFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });

export function formatDate(date: string): string {
  return dateFormat.format(new Date(`${date}T12:00:00`));
}

export function formatTime(time: string): string {
  const [hour, minute] = time.split(':').map(Number);
  return new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' }).format(new Date(2000, 0, 1, hour, minute));
}

export function formatMoney(amount: number): string {
  const sign = amount < 0 ? '−' : '';
  return `${sign}₹${moneyNumberFormat.format(Math.abs(amount))}`;
}

export function sortByDate(transactions: Transaction[]): Transaction[] {
  return [...transactions].sort((a, b) => `${b.date}T${b.time ?? '00:00'}`.localeCompare(`${a.date}T${a.time ?? '00:00'}`));
}

export function categoriesFor(categories: CategoryOption[], typeId: string): CategoryOption[] {
  return categories.filter((category) => category.transactionTypeIds.includes(typeId));
}

export type ItemState = 'active' | 'inactive' | 'deleted';

export function stateOf(item: ItemStatus): ItemState {
  if (item.deletedAt !== null) return 'deleted';
  return item.isActive ? 'active' : 'inactive';
}

export function isUsable(item: ItemStatus & { ipoCustody?: string | null }): boolean {
  return item.isActive && item.deletedAt === null && !item.ipoCustody;
}

export function signedBalance(account: Account, transactions: Transaction[]): number {
  if (account.postedBalance !== undefined) return account.postedBalance;
  let balancePaise = (account.isLiability ? -1 : 1) * Math.round(account.openingBalance * 100)
    + Math.round((account.savingsChange ?? 0) * 100);
  for (const transaction of transactions) {
    if (transaction.date < account.openingBalanceDate) continue;
    if (transaction.kind === 'income' && transaction.accountId === account.id) {
      balancePaise += Math.round(transaction.amount * 100);
    }
    if (transaction.kind === 'expense' && transaction.accountId === account.id) {
      balancePaise -= Math.round(transaction.amount * 100);
    }
    if (transaction.kind === 'transfer') {
      const amountPaise = Math.round(transaction.amount * 100);
      if (transaction.transferDirection === 'in' && transaction.accountId === account.id) balancePaise += amountPaise;
      else if (transaction.transferDirection === 'out' && transaction.accountId === account.id) balancePaise -= amountPaise;
      else {
        if (transaction.accountId === account.id) balancePaise -= amountPaise;
        if (transaction.toAccountId === account.id) balancePaise += amountPaise;
      }
    }
  }
  return balancePaise / 100;
}

export function accountBalanceAsOf(accounts: Account[], transactions: Transaction[], activity?: AnalyticsTransaction[], cutoff: string | null = null, accountId = '') {
  // Carry earlier movements forward to show the closing account balance.
  const history = transactions.filter((entry) => !cutoff || entry.date <= cutoff);
  const savingsChanges = new Map<string, number>();
  for (const entry of activity ?? []) {
    if (entry.kind !== 'savings' || !entry.toAccountId || entry.savingsActivity === 'opening'
      || (cutoff && entry.date > cutoff)) continue;
    const amount = Math.round(entry.amount * 100);
    savingsChanges.set(entry.toAccountId, (savingsChanges.get(entry.toAccountId) ?? 0)
      + (entry.savingsActivity === 'withdrawal' ? amount : -amount));
  }
  return accounts.reduce((total, account) => {
    if (account.isLiability || account.ipoCustody || (accountId && accountId !== account.id)
      || (cutoff && account.openingBalanceDate > cutoff)) return total;
    const savingsChange = activity ? (savingsChanges.get(account.id) ?? 0) / 100 : account.savingsChange;
    // `postedBalance` is the latest server balance. It is useful for current
    // account cards, but must not bypass the cutoff when reconstructing a
    // historical analysis balance.
    return total + Math.round(signedBalance({ ...account, postedBalance: undefined, savingsChange }, history) * 100);
  }, 0) / 100;
}

export function netPosition(accounts: Account[], transactions: Transaction[]) {
  let assetsPaise = 0;
  let owedPaise = 0;
  for (const account of accounts) {
    if (account.ipoCustody) continue;
    const signed = signedBalance(account, transactions);
    if (account.isLiability) {
      owedPaise -= Math.round(signed * 100);
    } else {
      assetsPaise += Math.round(availableBalance(account, transactions) * 100);
    }
  }
  const assets = assetsPaise / 100;
  const owed = owedPaise / 100;
  return { assets, owed, net: (assetsPaise - owedPaise) / 100 };
}

export function availableBalance(account: Account, transactions: Transaction[]): number {
  return (Math.round(signedBalance(account, transactions) * 100)
    - Math.round((account.ipoCommitted ?? 0) * 100)) / 100;
}

function daysElapsed(month: string, now = new Date()): number {
  if (month === `${now.getFullYear()}-${pad(now.getMonth() + 1)}`) return now.getDate();
  const [year, monthIndex] = month.split('-').map(Number);
  return new Date(year, monthIndex, 0).getDate();
}

export function summarizeMonth(transactions: Transaction[], month: string, now = new Date()): MonthSummary {
  let incomePaise = 0;
  let expensePaise = 0;
  let transactionCount = 0;
  const byCategory = new Map<string, number>();

  for (const transaction of transactions) {
    if (transaction.date.slice(0, 7) !== month) continue;
    transactionCount += 1;
    const amountPaise = Math.round(transaction.amount * 100);
    if (transaction.kind === 'income') incomePaise += amountPaise;
    if (transaction.kind === 'expense') {
      expensePaise += amountPaise;
      const label = transaction.categoryName || 'Uncategorised';
      byCategory.set(label, (byCategory.get(label) ?? 0) + amountPaise);
    }
  }

  const categories = [...byCategory]
    .map(([name, total]) => ({ name, total: total / 100, share: expensePaise ? Math.round((total / expensePaise) * 100) : 0 }))
    .sort((a, b) => b.total - a.total);

  const income = incomePaise / 100;
  const expense = expensePaise / 100;
  return {
    income,
    expense,
    net: (incomePaise - expensePaise) / 100,
    savingsRate: incomePaise > 0 ? Math.round(((incomePaise - expensePaise) / incomePaise) * 100) : null,
    dailyAverage: expense / daysElapsed(month, now),
    transactionCount,
    categories,
  };
}

export function monthlyFlows(transactions: Transaction[], months: string[]): MonthlyFlow[] {
  return months.map((month) => {
    let incomePaise = 0;
    let expensePaise = 0;
    for (const transaction of transactions) {
      if (transaction.date.slice(0, 7) !== month) continue;
      const amountPaise = Math.round(transaction.amount * 100);
      if (transaction.kind === 'income') incomePaise += amountPaise;
      if (transaction.kind === 'expense') expensePaise += amountPaise;
    }
    return { month, income: incomePaise / 100, expense: expensePaise / 100 };
  });
}
