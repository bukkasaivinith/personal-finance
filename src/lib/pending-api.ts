import { supabase } from '@/lib/supabase';
import { publicApiError } from '@/lib/public-api-error';

export type PendingDirection = 'receive' | 'pay';
export type PendingItem = {
  id: string; source_id: string; source: 'manual' | 'split' | 'ipo'; direction: PendingDirection;
  person: string; description: string; original_amount: number; outstanding: number;
  recorded_on: string | null; due_on: string | null;
  payments: { id: string; amount: number; paid_on: string; transaction_id: string | null }[];
};
export type PendingSummary = { total: number; receive: number; pay: number; rows: PendingItem[] };
export type PendingPerson = {
  id: string; friend_id: string | null; person: string; direction: PendingDirection;
  outstanding: number; entry_count: number; entries: PendingItem[];
};
export type PendingPeopleSummary = { total: number; receive: number; pay: number; rows: PendingPerson[] };
export type PendingDraft = {
  direction: PendingDirection; person: string; description: string; amount: number; recordedOn: string; dueOn: string | null;
};

export async function loadPendingTransactions(direction: 'all' | PendingDirection, search: string, offset: number,
  includeSettled: boolean, signal: AbortSignal): Promise<PendingSummary> {
  const { data, error } = await supabase.rpc('get_pending_transactions', {
    p_direction: direction, p_search: search, p_offset: offset, p_include_settled: includeSettled,
  }).abortSignal(signal);
  if (error) throw publicApiError(error, 'Could not load pending transactions.');
  return data as PendingSummary;
}

export async function loadPendingPeople(direction: 'all' | PendingDirection, search: string, offset: number,
  includeSettled: boolean, signal: AbortSignal): Promise<PendingPeopleSummary> {
  const { data, error } = await supabase.rpc('get_pending_people', {
    p_direction: direction, p_search: search, p_offset: offset, p_include_settled: includeSettled,
  }).abortSignal(signal);
  if (error) throw publicApiError(error, 'Could not load pending transactions.');
  return data as PendingPeopleSummary;
}

export async function savePendingTransaction(draft: PendingDraft, id: string | null, requestId: string): Promise<void> {
  const { error } = await supabase.rpc('save_pending_transaction', {
    p_id: id, p_direction: draft.direction, p_person: draft.person, p_description: draft.description,
    p_amount: draft.amount, p_recorded_on: draft.recordedOn, p_due_on: draft.dueOn, p_request_id: requestId,
  });
  if (error) throw publicApiError(error, 'Could not save the pending amount.');
}

export async function recordPendingPayment(itemId: string, id: string, amount: number, paidOn: string, accountId: string, categoryId: string): Promise<void> {
  const { error } = await supabase.rpc('record_pending_payment', {
    p_id: id, p_pending_id: itemId, p_amount: amount, p_paid_on: paidOn, p_account_id: accountId, p_category_id: categoryId,
  });
  if (error) throw publicApiError(error, 'Could not record the payment.');
}

export async function recordPendingPersonPayment(allocations: {
  source: 'manual' | 'split'; sourceId: string; participantId: string | null; amount: number;
}[], paidOn: string, accountId: string, categoryId: string, paidTime: string): Promise<void> {
  const { error } = await supabase.rpc('record_pending_person_payment', {
    p_allocations: allocations.map((allocation) => ({ source: allocation.source, source_id: allocation.sourceId,
      participant_id: allocation.participantId, amount: allocation.amount })),
    p_paid_on: paidOn, p_account_id: accountId, p_category_id: categoryId, p_paid_time: paidTime,
  });
  if (error) throw publicApiError(error, 'Could not record the payment.');
}

export async function deletePendingTransaction(id: string): Promise<void> {
  const { error } = await supabase.rpc('delete_pending_transaction', { p_id: id });
  if (error) throw publicApiError(error, 'Could not delete the pending amount.');
}

export async function undoPendingPayment(id: string): Promise<void> {
  const { error } = await supabase.rpc('undo_pending_payment', { p_id: id });
  if (error) throw publicApiError(error, 'Could not undo the payment.');
}
