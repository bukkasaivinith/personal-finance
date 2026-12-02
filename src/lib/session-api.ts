import { supabase } from '@/lib/supabase';
import { publicApiError } from '@/lib/public-api-error';
import { financePhoneDeviceKey } from '@/lib/phone-runtime';

export const SESSION_REPLACED_NOTICE = 'You have been logged out because your account was accessed from another device.';

export class FinanceDeviceApprovalRequired extends Error {}

type RpcFailure = { code?: string; message: string };

function isInactiveSessionFailure(error: RpcFailure): boolean {
  return error.code === '28000'
    || /session (?:is no longer active|was replaced|has expired)|sign in again/i.test(error.message);
}

export async function activateCurrentSingleDeviceSession(): Promise<void> {
  const { error } = await supabase.rpc('activate_current_single_device_session');
  if (error?.code === 'PT428') throw new FinanceDeviceApprovalRequired();
  if (error) throw publicApiError(error, 'We could not verify your session. Please try again.');
}

export async function activateFinancePhone(): Promise<void> {
  const { data, error } = await supabase.rpc('activate_finance_phone', { p_device_key: financePhoneDeviceKey() });
  if (error) throw publicApiError(error, 'This phone could not be verified.');
  if (data !== true) throw new FinanceDeviceApprovalRequired();
}

export async function createFinanceAccessCode(purpose: 'phone' | 'browser'): Promise<string> {
  const { data, error } = await supabase.rpc('create_finance_access_code', { p_purpose: purpose });
  if (error) throw publicApiError(error, 'Could not create the access code.');
  return data as string;
}

export async function pairFinancePhone(code: string): Promise<string> {
  const { data, error } = await supabase.rpc('pair_finance_phone', { p_code: code, p_device_key: financePhoneDeviceKey() });
  if (error) throw publicApiError(error, 'Could not pair this phone.');
  return data as string;
}

export async function approveFinanceBrowser(code: string, recover: boolean): Promise<void> {
  const { error } = await supabase.rpc('approve_finance_browser', { p_code: code, p_recover: recover });
  if (error) throw publicApiError(error, 'Could not approve this browser.');
}

export async function validateCurrentSingleDeviceSession(): Promise<boolean> {
  const { data, error } = await supabase.rpc('validate_current_single_device_session');
  if (!error) return data === true;
  if (isInactiveSessionFailure(error)) return false;
  throw publicApiError(error, 'We could not verify your session. Please try again.');
}

export async function endCurrentSingleDeviceSession(): Promise<void> {
  const { error } = await supabase.rpc('end_current_single_device_session');
  if (error && !isInactiveSessionFailure(error)) throw publicApiError(error, 'We could not verify your session. Please try again.');
}
