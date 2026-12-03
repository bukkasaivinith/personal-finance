import { supabase } from '@/lib/supabase';
import { publicApiError } from '@/lib/public-api-error';

export const SESSION_ENDED_NOTICE = 'Your session ended. Please sign in again.';

type RpcFailure = { code?: string; message: string };

function isInactiveSessionFailure(error: RpcFailure): boolean {
  return error.code === '28000'
    || /session (?:is no longer active|was replaced|has expired)|sign in again/i.test(error.message);
}

export async function validateFinanceSession(): Promise<boolean> {
  const { data, error } = await supabase.rpc('validate_current_single_device_session');
  if (!error) return data === true;
  if (isInactiveSessionFailure(error)) return false;
  throw publicApiError(error, 'We could not verify your session. Please try again.');
}

export async function endFinanceSession(): Promise<void> {
  const { error } = await supabase.rpc('end_current_single_device_session');
  if (error && !isInactiveSessionFailure(error)) throw publicApiError(error, 'We could not verify your session. Please try again.');
}
