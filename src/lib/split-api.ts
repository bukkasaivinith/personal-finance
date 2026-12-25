import { publicApiError } from '@/lib/public-api-error';
import { supabase } from '@/lib/supabase';

export type SplitPerson = {
  id: string;
  friendId: string | null;
  name: string;
  note: string;
  categoryId: string | null;
  share: number;
};

export type SplitPayment = {
  id: string;
  participantId: string | null;
  accountId: string | null;
  amount: number;
  paidOn: string;
  paidTime: string | null;
  createdAt: string | null;
  kind: 'payment' | 'waiver';
  transactionId: string | null;
};

export type SplitBill = {
  id: string;
  name: string;
  billDate: string;
  billTime: string | null;
  payer: 'me' | 'friend';
  payerName: string | null;
  payerFriendId: string | null;
  total: number;
  myShare: number;
  categoryId: string;
  accountId: string | null;
  myTransactionId: string | null;
  participants: SplitPerson[];
  payments: SplitPayment[];
};

export type SplitDraft = {
  name: string;
  billDate: string;
  billTime: string;
  payer: 'me' | 'friend';
  payerName: string | null;
  payerFriendId: string | null;
  total: number;
  myShare: number;
  categoryId: string;
  accountId: string | null;
  participants: Pick<SplitPerson, 'friendId' | 'name' | 'note' | 'categoryId' | 'share'>[];
};

export type SplitFriend = { id: string; name: string; phone: string | null };
export type UnlinkedSplitPerson = {
  billId: string; participantId: string | null; name: string; billName: string; billDate: string;
};

type SplitRow = {
  id: string; name: string; bill_date: string; payer: SplitBill['payer']; payer_name: string | null;
  payer_friend_id?: string | null;
  bill_time?: string | null;
  total_amount: number | string; my_share: number | string; category_id: string;
  account_id: string | null; my_transaction_id: string | null;
  participants: { id: string; friend_id?: string | null; name: string; note: string; category_id: string | null; share: number | string }[];
  payments: { id: string; participant_id: string | null; account_id: string | null;
    amount: number | string; paid_on: string; paid_time?: string | null;
    created_at?: string; settlement_kind?: SplitPayment['kind']; transaction_id: string | null }[];
};

export function recordedPaymentTime(payment: Pick<SplitPayment, 'createdAt'>): string | null {
  if (!payment.createdAt || !Number.isFinite(Date.parse(payment.createdAt))) return null;
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit',
    second: '2-digit', hourCycle: 'h23' }).format(new Date(payment.createdAt));
}

function mapBill(row: SplitRow): SplitBill {
  return {
    id: row.id, name: row.name, billDate: row.bill_date, billTime: row.bill_time ?? null, payer: row.payer,
    payerName: row.payer_name, payerFriendId: row.payer_friend_id ?? null, total: Number(row.total_amount), myShare: Number(row.my_share),
    categoryId: row.category_id, accountId: row.account_id, myTransactionId: row.my_transaction_id,
    participants: row.participants.map((part) => ({
      id: part.id, friendId: part.friend_id ?? null, name: part.name, note: part.note, categoryId: part.category_id, share: Number(part.share),
    })),
    payments: row.payments.map((payment) => ({
      id: payment.id, participantId: payment.participant_id, accountId: payment.account_id,
      amount: Number(payment.amount), paidOn: payment.paid_on, transactionId: payment.transaction_id,
      paidTime: payment.paid_time ?? null, createdAt: payment.created_at ?? null, kind: payment.settlement_kind ?? 'payment',
    })).sort((a, b) => b.paidOn.localeCompare(a.paidOn)
      || (b.paidTime ?? recordedPaymentTime(b) ?? '').localeCompare(a.paidTime ?? recordedPaymentTime(a) ?? '')
      || (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || b.id.localeCompare(a.id)),
  };
}

function fail(error: { code?: string; message: string }, fallback: string): never {
  throw publicApiError(error, fallback);
}

const splitBillColumns = `id,name,bill_date,bill_time,payer,payer_name,payer_friend_id,total_amount,my_share,category_id,account_id,my_transaction_id,
  participants:split_participants(id,friend_id,name,note,category_id,share),
  payments:split_payments(*)`;

export async function loadSplitBillTotals(filters: { from: string; to: string; search: string },
  signal: AbortSignal): Promise<{ received: number; waived: number; receivable: number }> {
  const { data, error } = await supabase.rpc('get_split_bill_totals', {
    p_from: filters.from || null, p_to: filters.to || null, p_search: filters.search.trim(),
  }).abortSignal(signal);
  if (error) fail(error, 'Could not load split bill totals.');
  if (!data || !Number.isFinite(Number(data.received)) || !Number.isFinite(Number(data.waived))
    || (data.receivable != null && !Number.isFinite(Number(data.receivable))))
    throw new Error('Could not load split bill totals.');
  return { received: Number(data.received), waived: Number(data.waived), receivable: Number(data.receivable ?? 0) };
}

export async function loadSplitBills(ownerId: string, filters: { from: string; to: string; search: string },
  offset = 0, signal?: AbortSignal): Promise<SplitBill[]> {
  let request = supabase.from('split_bills').select(splitBillColumns).eq('user_id', ownerId)
    .order('bill_date', { ascending: false }).order('id', { ascending: false }).range(offset, offset + 49);
  if (filters.from) request = request.gte('bill_date', filters.from);
  if (filters.to) request = request.lte('bill_date', filters.to);
  if (filters.search.trim()) request = request.ilike('name', `%${filters.search.trim().replace(/[\\%_]/g, '\\$&')}%`);
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) fail(error, 'Could not load split bills.');
  return ((data ?? []) as SplitRow[]).map(mapBill);
}

export async function loadSplitBill(id: string, ownerId: string, signal?: AbortSignal): Promise<SplitBill | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  let request = supabase.from('split_bills').select(splitBillColumns)
    .eq('id', id).eq('user_id', ownerId);
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request.maybeSingle();
  if (error) fail(error, 'Could not load split details.');
  if (!data) return null;
  const bill = mapBill(data as SplitRow);
  bill.participants.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return bill;
}

export async function loadSplitBillsForTransactions(ids: string[], signal?: AbortSignal): Promise<SplitBill[]> {
  if (!ids.length) return [];
  let request = supabase.rpc('get_split_bills_for_transactions', { p_transaction_ids: ids });
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) fail(error, 'Could not load split details.');
  return ((data ?? []) as SplitRow[]).map(mapBill);
}

export async function loadSplitFriends(ownerId: string, signal?: AbortSignal): Promise<SplitFriend[]> {
  let request = supabase.from('split_friends').select('id,name,phone').eq('user_id', ownerId)
    .is('archived_at', null).order('name').order('id');
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) fail(error, 'Could not load saved friends.');
  return (data ?? []) as SplitFriend[];
}

export async function createSplitFriend(name: string, phone: string): Promise<void> {
  const { error } = await supabase.rpc('create_split_friend', { p_name: name.trim(), p_phone: phone.trim() || null });
  if (error) fail(error, 'Could not save this friend.');
}

export async function updateSplitFriend(id: string, name: string, phone: string): Promise<void> {
  const { error } = await supabase.rpc('update_split_friend', {
    p_friend_id: id, p_name: name.trim(), p_phone: phone.trim() || null,
  });
  if (error) fail(error, 'Could not update this friend.');
}

export async function archiveSplitFriend(id: string): Promise<void> {
  const { error } = await supabase.rpc('archive_split_friend', { p_friend_id: id });
  if (error) fail(error, 'Could not remove this friend from future selection.');
}

export async function loadUnlinkedSplitPeople(signal?: AbortSignal): Promise<UnlinkedSplitPerson[]> {
  let request = supabase.rpc('get_unlinked_split_people');
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) fail(error, 'Could not load older split entries.');
  return (data ?? []) as UnlinkedSplitPerson[];
}

export async function linkSplitPerson(input: UnlinkedSplitPerson, friendId: string): Promise<void> {
  const { error } = await supabase.rpc('link_split_person', {
    p_bill_id: input.billId, p_participant_id: input.participantId, p_friend_id: friendId,
  });
  if (error) fail(error, 'Could not link this split entry.');
}

function draftParams(draft: SplitDraft) {
  return {
    p_name: draft.name.trim(), p_bill_date: draft.billDate, p_bill_time: draft.billTime,
    p_payer_name: draft.payer === 'friend' ? draft.payerName?.trim() : null,
    p_payer_friend_id: draft.payer === 'friend' ? draft.payerFriendId : null,
    p_total: draft.total, p_my_share: draft.myShare,
    p_category_id: draft.categoryId, p_account_id: draft.payer === 'me' ? draft.accountId : null,
    p_participants: draft.participants.map((part) => ({
      friendId: part.friendId, name: part.name.trim(), note: part.note.trim(), categoryId: part.categoryId, share: part.share,
    })),
  };
}

export async function createSplitBill(draft: SplitDraft, id = crypto.randomUUID()): Promise<string> {
  const { data, error } = await supabase.rpc('create_split_bill_with_friends', {
    p_id: id, p_payer: draft.payer, ...draftParams(draft),
  });
  if (error) fail(error, 'Could not save the split bill. Check the shares and try again.');
  return String(data);
}

export async function updateSplitBill(id: string, draft: SplitDraft): Promise<void> {
  const { error } = await supabase.rpc('update_split_bill_with_friends', { p_bill_id: id, ...draftParams(draft) });
  if (error) fail(error, 'Could not update the split bill.');
}

export async function recordSplitPayment(input: {
  billId: string; participantId: string | null; accountId: string; amount: number; paidOn: string; paidTime: string;
}, id = crypto.randomUUID()): Promise<string> {
  const { data, error } = await supabase.rpc('record_split_payment', {
    p_id: id, p_bill_id: input.billId, p_participant_id: input.participantId,
    p_account_id: input.accountId, p_amount: input.amount, p_paid_on: input.paidOn, p_paid_time: input.paidTime,
  });
  if (error) fail(error, 'Could not record the payment.');
  return String(data);
}

export async function deleteSplitPayment(id: string): Promise<void> {
  const { error } = await supabase.rpc('delete_split_payment', { p_payment_id: id });
  if (error) fail(error, 'Could not remove the payment.');
}

export async function recordSplitWaiver(input: {
  billId: string; participantId: string | null; amount: number; date: string; time: string; categoryId: string | null;
}, id = crypto.randomUUID()): Promise<string> {
  const { data, error } = await supabase.rpc('record_split_waiver', {
    p_id: id, p_bill_id: input.billId, p_participant_id: input.participantId, p_amount: input.amount,
    p_waived_on: input.date, p_waived_time: input.time, p_category_id: input.categoryId,
  });
  if (error) fail(error, 'Could not waive this amount.');
  return String(data);
}

export async function deleteSplitBill(id: string): Promise<void> {
  const { error } = await supabase.rpc('delete_split_bill', { p_bill_id: id });
  if (error) fail(error, 'Could not remove the split bill.');
}

export function splitOutstanding(bill: SplitBill, participantId?: string): number {
  const target = bill.payer === 'me'
    ? bill.participants.find((part) => part.id === participantId)?.share ?? 0
    : bill.myShare;
  const paid = bill.payments.filter((payment) => bill.payer === 'friend' || payment.participantId === participantId)
    .reduce((sum, payment) => sum + Math.round(payment.amount * 100), 0);
  return Math.max(0, (Math.round(target * 100) - paid) / 100);
}

export function splitWaived(bill: SplitBill, participantId?: string): number {
  return bill.payments.filter((payment) => payment.kind === 'waiver'
    && (bill.payer === 'friend' || payment.participantId === participantId))
    .reduce((sum, payment) => sum + Math.round(payment.amount * 100), 0) / 100;
}
