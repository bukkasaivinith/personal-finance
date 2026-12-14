import { supabase } from '@/lib/supabase';
import { publicApiError } from '@/lib/public-api-error';

export type IpoDematAccount = {
  id: string;
  holder: string;
  demat: string;
  broker?: string;
  designation: 'self' | 'friend';
};

export type IpoDematReference = { upiId: string | null; pan: string | null };

export type IpoApplicationResult = {
  realized_profit_loss: number | null;
  invested_amount: number | null;
  present_total_value: number | null;
  not_allotted: boolean;
};

export type IpoFriendRepayment = {
  expected_amount: number;
  received_amount: number | null;
  received_on: string | null;
  account_name: string | null;
};

export type PendingIpoRepayment = {
  application_id: string;
  holder: string;
  company: string;
  amount_due: number;
  result_recorded_on: string | null;
  days_waiting: number | null;
};

export type IpoFriendBalance = {
  friend_id: string;
  holder: string;
  awaiting_result: number;
  awaiting_repayment: number;
  total_outstanding: number;
};

export type IpoApplication = Partial<IpoApplicationResult> & {
  id: string;
  company_id: string;
  company: string;
  application_date: string;
  allotment_date?: string | null;
  listing_date: string | null;
  holder: string;
  demat: string;
  broker?: string;
  demat_account_id?: string;
  funding_account_id?: string;
  funding_account_name?: string;
  classification?: 'Mainboard' | 'SME';
  company_issue_price?: number;
  company_lot_size?: number;
  adjustment?: number;
  can_change?: boolean;
  can_manage_application?: boolean;
  friend_funds_outstanding?: number | null;
  friend_repayment?: IpoFriendRepayment | null;
  issue_price: number;
  amount: number;
  lot_size: number;
  lots: number;
};

export type IpoPortfolioData = {
  applications: IpoApplication[];
  demat_accounts: IpoDematAccount[];
  allotment_date_supported?: boolean;
  add_application_supported?: boolean;
};

export type IpoApplicationDraft = {
  company_id?: string;
  company_name: string;
  classification: 'Mainboard' | 'SME';
  application_date: string;
  allotment_date: string;
  listing_date: string;
  issue_price: string;
  lot_size: string;
  account_id: string;
};

export type IpoLotAllocation = { demat_id: string; lots: number };

const setupPending = 'Apply the latest IPO Portfolio SQL update in Supabase, then try again.';

export function formatDematAccount(holder: string, demat: string, broker?: string) {
  const labels = new Map<string, string>();
  for (const value of [holder, demat === 'Demat' ? '' : demat, broker ?? '']) {
    const label = value.trim();
    if (label && !labels.has(label.toLocaleLowerCase())) labels.set(label.toLocaleLowerCase(), label);
  }
  return [...labels.values()].join(' / ');
}

export async function loadIpoPortfolio(signal?: AbortSignal): Promise<IpoPortfolioData> {
  const request = supabase.rpc('get_ipo_portfolio');
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw error.code === 'PGRST202' ? new Error(setupPending) : publicApiError(error, 'Could not complete the IPO request. Please try again.');
  return data as IpoPortfolioData;
}

export async function loadPendingIpoRepayments(signal: AbortSignal): Promise<PendingIpoRepayment[]> {
  const { data, error } = await supabase.rpc('get_pending_ipo_repayments').abortSignal(signal);
  if (error) throw error.code === 'PGRST202' ? new Error(setupPending) : publicApiError(error, 'Could not load pending repayments.');
  return data as PendingIpoRepayment[];
}

export async function loadIpoFriendBalances(signal: AbortSignal): Promise<IpoFriendBalance[]> {
  const { data, error } = await supabase.rpc('get_ipo_friend_balances').abortSignal(signal);
  if (error) throw error.code === 'PGRST202' ? new Error(setupPending) : publicApiError(error, 'Could not load money with friends.');
  return data as IpoFriendBalance[];
}

export async function saveIpoApplications(draft: IpoApplicationDraft, allocations: IpoLotAllocation[], totalLots: number, requestId: string): Promise<void> {
  const { error } = await supabase.rpc('save_ipo_portfolio_applications', {
    p_request_id: requestId,
    p_draft: draft,
    p_allocations: allocations,
    p_total_lots: totalLots,
  });
  if (error) throw error.code === 'PGRST202' ? new Error(setupPending) : publicApiError(error, 'Could not complete the IPO request. Please try again.');
}

export async function updateIpoApplication(id: string, draft: IpoApplicationDraft, allocation: IpoLotAllocation, requestId: string): Promise<void> {
  const { error } = await supabase.rpc('update_ipo_portfolio_application', {
    p_application_id: id,
    p_request_id: requestId,
    p_draft: { ...draft, ...allocation },
  });
  if (error) throw error.code === 'PGRST202' ? new Error(setupPending) : publicApiError(error, 'Could not complete the IPO request. Please try again.');
}

export async function removeIpoApplication(id: string): Promise<void> {
  const { error } = await supabase.rpc('archive_ipo_portfolio_application', { p_application_id: id });
  if (error) throw error.code === 'PGRST202' ? new Error(setupPending) : publicApiError(error, 'Could not complete the IPO request. Please try again.');
}

export async function saveIpoApplicationResult(id: string, allotted: boolean, presentTotalValue: number | null): Promise<IpoApplicationResult> {
  const { data, error } = await supabase.rpc('save_ipo_allotment_result', {
    p_application_id: id, p_allotted: allotted, p_present_total_value: presentTotalValue,
  });
  if (error) throw error.code === 'PGRST202' ? new Error(setupPending) : publicApiError(error, 'Could not complete the IPO request. Please try again.');
  return data as IpoApplicationResult;
}

export async function recordIpoFriendRepayment(id: string, accountId: string, amount: number): Promise<IpoFriendRepayment> {
  const { data, error } = await supabase.rpc('record_ipo_friend_repayment', {
    p_application_id: id,
    p_account_id: accountId,
    p_amount: amount,
  });
  if (error) throw error.code === 'PGRST202' ? new Error(setupPending) : publicApiError(error, 'Could not record the repayment. Please try again.');
  if (!data?.received_on) throw new Error('Could not confirm that the repayment was saved.');
  return data as IpoFriendRepayment;
}

export async function loadSelfIpoUnblocks(): Promise<string[]> {
  const { data, error } = await supabase.rpc('get_self_ipo_unblocks');
  if (error) throw error.code === 'PGRST202' ? new Error(setupPending) : publicApiError(error, 'Could not load IPO mandate status.');
  return data as string[];
}

export async function confirmSelfIpoUnblock(applicationId: string): Promise<void> {
  const { data, error } = await supabase.rpc('confirm_self_ipo_unblock', { p_application_id: applicationId });
  if (error) throw error.code === 'PGRST202' ? new Error(setupPending) : publicApiError(error, 'Could not confirm the IPO unblock.');
  if (!data) throw new Error('Could not confirm the IPO unblock was saved.');
}

function dematReferenceError(error: { code?: string; message: string }, fallback: string) {
  if (error.code === 'PGRST202') return new Error(setupPending);
  if (error.code === '55000') return new Error('Secure storage for demat details is unavailable. Check the Supabase Vault setup.');
  return publicApiError(error, fallback);
}

export async function loadIpoDematReference(id: string, signal: AbortSignal): Promise<IpoDematReference | null> {
  const { data, error } = await supabase.rpc('get_ipo_demat_reference', { p_demat_id: id }).abortSignal(signal);
  if (error) throw dematReferenceError(error, 'Could not load private demat details. Try again.');
  return data as IpoDematReference | null;
}

export async function saveIpoDematAccount(id: string | null, holder: string, nickname: string, designation: IpoDematAccount['designation'],
  broker: string, reference?: IpoDematReference): Promise<void> {
  const fields = { p_holder_name: holder, p_nickname: nickname, p_designation: designation, p_broker: broker };
  if (reference) {
    const { data, error } = await supabase.rpc('save_ipo_demat_with_reference', {
      ...fields, p_demat_id: id, p_upi_id: reference.upiId, p_pan: reference.pan,
    });
    if (error) throw dematReferenceError(error, 'Could not save the demat account and its private details.');
    if (!data || (id && id !== data)) throw new Error('Could not confirm that the demat account was saved.');
    return;
  }
  const { data, error } = id
    ? await supabase.rpc('update_ipo_demat_account', { ...fields, p_demat_id: id })
    : await supabase.rpc('save_ipo_demat_account', fields);
  if (error) throw error.code === 'PGRST202' ? new Error(setupPending) : publicApiError(error, 'Could not complete the IPO request. Please try again.');
  if (!id && !data) throw new Error('Could not confirm that the demat account was saved.');
}

export async function removeIpoDematAccount(id: string): Promise<void> {
  const { error } = await supabase.rpc('archive_ipo_demat_account', { p_demat_id: id });
  if (error) throw error.code === 'PGRST202' ? new Error(setupPending) : publicApiError(error, 'Could not complete the IPO request. Please try again.');
}
