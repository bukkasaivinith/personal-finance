import { toDateKey } from '@/lib/finance';
import type { IpoApplication } from '@/lib/ipo-portfolio-api';
import { transactionAnalysisRange } from '@/lib/transaction-analysis';

export type IpoPortfolioPeriod = 'all' | 'week' | 'month' | 'year' | 'custom';
type DateRange = { from: string; to: string };
const indiaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' });

export function ipoTodayKey() {
  return indiaDate.format(new Date());
}

export function defaultIpoCustomRange(now = new Date()): DateRange {
  const year = now.getFullYear();
  const month = now.getMonth() - 6;
  const lastDay = new Date(year, month + 1, 0).getDate();
  const start = new Date(year, month, Math.min(now.getDate(), lastDay));
  return { from: toDateKey(start), to: toDateKey(now) };
}

export function ipoPortfolioRange(period: IpoPortfolioPeriod, custom: DateRange, now = new Date()): DateRange {
  if (period === 'custom') return custom;
  if (period === 'year') return { from: `${now.getFullYear()}-01-01`, to: toDateKey(now) };
  return transactionAnalysisRange(period, now);
}

export function ipoProfitLossPaise(application: IpoApplication): number | null {
  if (application.not_allotted) return null;
  if (application.present_total_value != null) {
    const cost = application.invested_amount ?? application.amount;
    return Math.round(application.present_total_value * 100) - Math.round(cost * 100);
  }
  return application.realized_profit_loss == null ? null : Math.round(application.realized_profit_loss * 100);
}

type PendingIpoAmounts = {
  entries: { application: IpoApplication; amountPaise: number }[];
  totalPaise: number;
};

export function summarizePendingIpoAmounts(applications: IpoApplication[]) {
  const awaitingResult: PendingIpoAmounts = { entries: [], totalPaise: 0 };
  const awaitingRepayment: PendingIpoAmounts = { entries: [], totalPaise: 0 };

  for (const application of applications) {
    const repayment = application.friend_repayment;
    if (repayment) {
      if (repayment.received_on == null && repayment.received_amount == null && repayment.expected_amount > 0) {
        const amountPaise = Math.round(repayment.expected_amount * 100);
        awaitingRepayment.entries.push({ application, amountPaise });
        awaitingRepayment.totalPaise += amountPaise;
      }
    } else if (!application.not_allotted && application.invested_amount == null && ipoProfitLossPaise(application) == null) {
      const amountPaise = Math.round(application.amount * 100);
      awaitingResult.entries.push({ application, amountPaise });
      awaitingResult.totalPaise += amountPaise;
    }
  }

  return { awaitingResult, awaitingRepayment, totalPaise: awaitingResult.totalPaise + awaitingRepayment.totalPaise };
}

export function summarizeIpoPortfolio(applications: IpoApplication[], { from, to }: DateRange) {
  const companies = new Map<string, { label: string; applications: IpoApplication[]; resultPaise: number | null }>();
  let applicationCount = 0;
  let appliedPaise = 0;
  let investedPaise = 0;
  let realisedResultPaise = 0;
  let profitPaise = 0;
  let lossPaise = 0;
  for (const application of applications) {
    if ((from && application.application_date < from) || (to && application.application_date > to)) continue;

    const key = application.company.trim().toLocaleLowerCase();
    const group = companies.get(key) ?? { label: application.company, applications: [], resultPaise: null };
    group.applications.push(application);
    applicationCount++;
    const applied = Math.round(application.amount * 100);
    appliedPaise += applied;
    const recordedResult = application.not_allotted ? null : application.realized_profit_loss;
    const recordedResultPaise = Math.round((recordedResult ?? 0) * 100);
    const repayment = application.friend_repayment;
    const received = repayment?.received_amount;
    const outstanding = application.friend_funds_outstanding ?? (repayment && received == null ? application.amount : null);
    if (received != null) {
      realisedResultPaise += Math.round(received * 100) - applied;
    } else if (outstanding != null) {
      investedPaise += Math.round(outstanding * 100);
      realisedResultPaise += Math.min(recordedResultPaise, 0);
    } else {
      if (!application.not_allotted) {
        // A manual result can confirm an investment without specifying the allotment cost.
        const cost = application.invested_amount
          ?? (recordedResult != null || application.present_total_value != null ? application.amount : 0);
        investedPaise += Math.round(cost * 100);
      }
      realisedResultPaise += recordedResultPaise;
    }
    const resultPaise = ipoProfitLossPaise(application);
    if (resultPaise != null) {
      group.resultPaise = (group.resultPaise ?? 0) + resultPaise;
      if (resultPaise > 0) profitPaise += resultPaise;
      if (resultPaise < 0) lossPaise -= resultPaise;
    }
    companies.set(key, group);
  }

  return {
    companies,
    applicationCount,
    applied: appliedPaise / 100,
    invested: investedPaise / 100,
    realisedResult: realisedResultPaise / 100,
    profit: profitPaise / 100,
    loss: lossPaise / 100,
    netResult: (profitPaise - lossPaise) / 100,
  };
}
