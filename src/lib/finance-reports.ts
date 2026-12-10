import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { publicApiError } from '@/lib/public-api-error';
import type { AnalyticsTransaction, Transaction } from '@/lib/finance';
import { transactionAnalysisRange, type AnalyticsFacet, type TransactionAnalysisFilters } from '@/lib/transaction-analysis';

export const financePageSize = 25;

type FacetRow = {
  kind: AnalyticsTransaction['kind'];
  source: AnalyticsTransaction['source'];
  category_id: string | null;
  category_name: string | null;
  account_id: string;
  account_name: string;
  to_account_id: string | null;
  to_account_name: string | null;
};

type ReportRow = FacetRow & {
  id: string;
  name: string;
  amount: number;
  date: string;
  time: string | null;
  savings_activity: 'opening' | 'deposit' | 'withdrawal';
  category_emoji: string | null;
  category_archived: boolean;
  account_archived: boolean;
  to_account_archived: boolean;
  recurring_entry_id: string | null;
  investment_id: string | null;
  split_bill_id?: string | null;
};

export type FinanceReportEntry = Transaction | Extract<AnalyticsTransaction, { kind: 'savings' }>;
export type FinanceReportFilters = Partial<TransactionAnalysisFilters>;

function facet(row: FacetRow): AnalyticsFacet {
  return {
    kind: row.kind, source: row.source,
    categoryId: row.category_id, categoryName: row.category_name,
    accountId: row.account_id, accountName: row.account_name,
    toAccountId: row.to_account_id, toAccountName: row.to_account_name,
  };
}

export function reportTransaction(row: ReportRow): FinanceReportEntry {
  const fields = {
    id: row.id, name: row.name, amount: row.amount, date: row.date, time: row.time,
    categoryId: row.category_id, categoryName: row.category_name,
    accountId: row.account_id, accountName: row.account_name,
    toAccountId: row.to_account_id, toAccountName: row.to_account_name,
  };
  return row.kind === 'savings'
    ? { ...fields, kind: 'savings', source: 'savings', savingsActivity: row.savings_activity }
    : {
      ...fields, kind: row.kind, source: row.source === 'savings' ? 'manual' : row.source,
      categoryEmoji: row.category_emoji, categoryArchived: row.category_archived,
      accountArchived: row.account_archived, toAccountArchived: row.to_account_archived,
      transferDirection: null, recurringEntryId: row.recurring_entry_id, investmentId: row.investment_id,
      splitBillId: row.split_bill_id ?? null,
    };
}

export type FinanceScopeSummary = {
  version: 1;
  accounts?: Record<string, { balance: number; usage: number; ipo_committed?: number }>;
  dashboard?: {
    income: number;
    expense: number;
    flows: { month: string; income: number; expense: number }[];
    categories: { name: string; total: number }[];
    recent: ReportRow[];
  };
  lastProcessed?: Record<string, string>;
};

function reportError(error: { code?: string; message: string }): Error {
  return publicApiError(error, 'Could not load your records. Please try again.');
}

export async function loadFinanceScopeSummary(scope: string, signal?: AbortSignal): Promise<FinanceScopeSummary | null> {
  const { from, to } = transactionAnalysisRange('month');
  let request = scope === 'dashboard'
    ? supabase.rpc('get_finance_dashboard', { p_month: from, p_through: to })
    : supabase.rpc('get_finance_scope', { p_scope: scope, p_month: from });
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error?.code === 'PGRST202') return null;
  if (error) throw reportError(error);
  if (data?.version !== 1) throw new Error('Could not load your records. Please try again.');
  return data as FinanceScopeSummary;
}

export type FinancePage = {
  rows: FinanceReportEntry[];
  total: number;
  income: number;
  expense: number;
  hasAny: boolean;
};

export async function loadFinancePage(
  filters: FinanceReportFilters, offset: number, signal: AbortSignal,
  options: { savings?: boolean; historySearch?: boolean; limit?: number; totals?: boolean } = {},
): Promise<FinancePage> {
  const { data, error } = await supabase.rpc('get_finance_rows', {
    p_filters: filters, p_savings: options.savings ?? false, p_history_search: options.historySearch ?? false,
    p_offset: offset, p_limit: options.limit ?? financePageSize, p_totals: options.totals ?? true,
  }).abortSignal(signal);
  if (error) throw reportError(error);
  return {
    rows: (data.rows as ReportRow[]).map(reportTransaction),
    total: data.total ?? 0, income: data.income ?? 0, expense: data.expense ?? 0, hasAny: data.hasAny ?? false,
  };
}

export async function loadAllFinanceRows(filters: FinanceReportFilters, savings: boolean, signal: AbortSignal) {
  const rows: FinanceReportEntry[] = [];
  const limit = 1000;
  while (!signal.aborted) {
    const page = await loadFinancePage(filters, rows.length, signal, { savings, limit, totals: false });
    rows.push(...page.rows);
    if (page.rows.length < limit) return rows;
  }
  throw new DOMException('The export was cancelled.', 'AbortError');
}

export async function loadFinanceFacets(from: string, to: string, savings: boolean, signal: AbortSignal) {
  const { data, error } = await supabase.rpc('get_finance_facets', { p_from: from || null, p_to: to || null, p_savings: savings }).abortSignal(signal);
  if (error) throw reportError(error);
  return { from: data.from as string | null, to: data.to as string | null, facets: (data.facets as FacetRow[]).map(facet) };
}

export type FinanceTrendEntry = { date: string; amount: number } & (
  { kind: Transaction['kind'] } | { kind: 'savings'; savingsActivity: 'opening' | 'deposit' | 'withdrawal' }
);

type FinanceAnalysisResult = {
  income: number;
  expense: number;
  total: number;
  savingsDeposits: number;
  largestExpense: { amount: number; name: string } | null;
  largestIncome: { amount: number; name: string } | null;
  groups: { bucket: 'categories' | 'types' | 'accounts' | 'savings'; id: string; name: string; total: number }[];
  balances: Record<string, number>;
  previous: { income: number; expense: number } | null;
  rows: FinanceReportEntry[];
  trend: FinanceTrendEntry[];
};

export async function loadFinanceAnalysis(
  filters: FinanceReportFilters, cutoff: string | null, grain: string,
  previous: { from: string; to: string } | null, signal: AbortSignal,
): Promise<FinanceAnalysisResult> {
  const { data, error } = await supabase.rpc('get_finance_analysis', {
    p_filters: filters, p_cutoff: cutoff, p_grain: grain, p_previous: previous,
  }).abortSignal(signal);
  if (error) throw reportError(error);
  const { rows, trend, ...result } = data as Omit<FinanceAnalysisResult, 'rows' | 'trend'> & {
    rows: ReportRow[];
    trend: Pick<ReportRow, 'date' | 'kind' | 'amount' | 'savings_activity'>[];
  };
  return {
    ...result,
    rows: rows.map(reportTransaction),
    trend: trend.map(({ date, kind, amount, savings_activity }) => kind === 'savings'
      ? { date, kind, amount, savingsActivity: savings_activity } : { date, kind, amount }),
  };
}

export function useFinanceReport<T>(request: ((signal: AbortSignal) => Promise<T>) | null, revision = 0) {
  const [result, setResult] = useState<{ request: typeof request; revision: number; data?: T; error?: string }>();
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void request(controller.signal).then((data) => {
      if (!controller.signal.aborted) setResult({ request, revision, data });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setResult({ request, revision, error: error instanceof Error ? error.message : 'Could not load your records.' });
    });
    return () => controller.abort();
  }, [request, revision]);
  const current = request && result?.request === request && result.revision === revision ? result : undefined;
  return { data: current?.data, error: current?.error, loading: Boolean(request && !current) };
}
