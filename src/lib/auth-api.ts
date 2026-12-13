import { clearFinanceTabSession, createPasswordCheckClient, supabase } from '@/lib/supabase';
import { publicApiError } from '@/lib/public-api-error';
import { isFinancePhoneApp } from '@/lib/phone-runtime';
import { endFinanceSession } from '@/lib/session-api';
import { browserSessionId } from '@/lib/session-identity';
import { FunctionsHttpError } from '@supabase/supabase-js';

const PASSWORD_MIN_LENGTH = 6;
const PASSWORD_SYMBOLS = "!@#$%^&*()_+-=[]{};'\\:\"|<>?,./`~";
export const PASSWORD_REQUIREMENTS = `Use at least ${PASSWORD_MIN_LENGTH} characters, including a number and a symbol.`;
export const PROFILE_NAME_MAX_LENGTH = 80;

export type CurrentFinanceProfile = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  isAdmin?: boolean;
};
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_PATTERN.test(value);
}

export function isValidNewPassword(password: string): boolean {
  const characters = [...password];
  return characters.length >= PASSWORD_MIN_LENGTH
    && /[0-9]/.test(password)
    && characters.some((character) => PASSWORD_SYMBOLS.includes(character));
}

export function isValidProfileName(value: string): boolean {
  const name = value.trim();
  return name.length > 0
    && name.length <= PROFILE_NAME_MAX_LENGTH
    && [...name].every((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint >= 32 && codePoint !== 127;
    });
}

async function recordAuthenticatedActivity(action: 'signed_in' | 'signed_out'): Promise<void> {
  try {
    // Wait until Supabase has made the access token available to the client.
    // A background request immediately after sign-in can otherwise reach the
    // RPC without a JWT, which is why a sign-out could be logged while the
    // matching sign-in was missing.
    const { data } = await supabase.auth.getSession();
    if (!data.session) return;
    await supabase.rpc('record_auth_activity', { p_action: action });
  } catch {
    // Authentication itself must always work even if its optional audit event
    // cannot be saved.
  }
}

export async function createAccount(email: string, password: string, firstName: string, lastName: string): Promise<boolean> {
  if (!isValidNewPassword(password)) throw new Error(PASSWORD_REQUIREMENTS);
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: { first_name: firstName.trim(), last_name: lastName.trim() },
      emailRedirectTo: window.location.origin,
    },
  });
  if (!error) {
    return Boolean(data.session);
  }
  if (error.code === 'request_timeout' || error.status === 504) {
    throw new Error('The signup request timed out. Check your inbox and spam before trying again.');
  }
  switch (error.code) {
    case 'signup_disabled':
    case 'email_provider_disabled':
      throw new Error('Email sign-up is currently disabled. Contact the website administrator.');
    case 'email_address_not_authorized':
      throw new Error('The sign-up email service is restricted. Contact the website administrator.');
    case 'over_email_send_rate_limit':
      throw new Error('Confirmation emails are temporarily limited. Wait up to one hour, then try again.');
    case 'email_address_invalid':
      throw new Error('Use a valid email address that can receive messages.');
    case 'weak_password':
      throw new Error('Choose a stronger password.');
    default:
      if (error.status === 429) throw new Error('Too many sign-up attempts. Wait a few minutes and try again.');
      if (!error.status || error.status >= 500) {
        throw new Error('The sign-up service is unavailable. Try again later or contact the website administrator.');
      }
      throw new Error('We could not create that account. Check your details, or sign in if you already have an account.');
  }
}

export async function resendSignupConfirmation(email: string): Promise<void> {
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email,
    options: { emailRedirectTo: window.location.origin },
  });
  if (error?.status === 429) throw new Error('Please wait before requesting another confirmation email.');
  if (error) throw new Error('We could not request another email. Check your inbox and spam before trying again.');
}

export async function loadCurrentFinanceProfile(): Promise<CurrentFinanceProfile> {
  const { data, error } = await supabase.rpc('get_current_finance_profile');
  if (error) throw publicApiError(error, 'Could not complete the account request. Please try again.');
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== 'object') throw new Error('We could not load your profile.');
  const profile = row as { id?: string; email?: string; first_name?: string | null; last_name?: string | null };
  if (!profile.id || !profile.email) throw new Error('We could not load your profile.');
  return {
    id: profile.id,
    email: profile.email,
    firstName: profile.first_name?.trim() || null,
    lastName: profile.last_name?.trim() || null,
    isAdmin: (row as { is_admin?: boolean }).is_admin === true,
  };
}

export async function saveCurrentFinanceProfileName(firstName: string, lastName: string): Promise<void> {
  const { error } = await supabase.rpc('set_current_finance_profile_name', {
    p_first_name: firstName.trim(),
    p_last_name: lastName.trim(),
  });
  if (error) throw publicApiError(error, 'Could not complete the account request. Please try again.');
}

export async function signIn(email: string, password: string): Promise<void> {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (!error) {
    try {
      if (await requireFinanceWorkspaceAccess() === 'open') await recordAuthenticatedActivity('signed_in');
    } catch (caught) {
      await closeFinanceSession();
      throw caught;
    }
    return;
  }
  if (error.status === 429) throw new Error('Too many attempts. Please wait and try again.');
  if (error.code === 'email_not_confirmed') throw new Error('Open the confirmation link in your email, then sign in.');
  if (!error.status || error.status >= 500) throw new Error('The sign-in service is unavailable. Please try again.');
  throw new Error('Email or password is incorrect.');
}

export async function requestPasswordReset(email: string): Promise<void> {
  const { error } = await supabase.rpc('request_finance_password_reset', { p_email: email });
  if (error) throw new Error('We could not submit the reset request. Please try again.');
}

async function runPasswordReset<T>(body: object): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>('finance-password-reset', { body });
  if (error instanceof FunctionsHttpError) {
    const result = await error.context.json().catch(() => null);
    if (typeof result?.error === 'string') throw new Error(result.error);
  }
  if (error || !data) throw new Error('Password recovery is unavailable. Please try again.');
  return data;
}

export async function issueTemporaryPassword(requestId: string): Promise<string> {
  const result = await runPasswordReset<{ password: string }>({ action: 'issue', requestId });
  if (!result.password) throw new Error('Could not set the temporary password.');
  return result.password;
}

export async function replaceTemporaryPassword(currentPassword: string, newPassword: string): Promise<void> {
  if (!isValidNewPassword(newPassword)) throw new Error(PASSWORD_REQUIREMENTS);
  const result = await runPasswordReset<{ updated: boolean }>({ action: 'complete', currentPassword, newPassword });
  if (result.updated !== true) throw new Error('Could not change the temporary password.');
}

export async function changeFinancePassword(currentPassword: string, newPassword: string): Promise<void> {
  if (!isValidNewPassword(newPassword)) throw new Error(PASSWORD_REQUIREMENTS);
  const { data: { session }, error } = await supabase.auth.getSession();
  const sessionId = session && browserSessionId(session.access_token);
  if (error || !sessionId || !session?.user.email) throw new Error('Please sign in again to change your password.');

  // Verify through Auth even when the project's current-password setting is
  // disabled. The temporary login never replaces this browser's session.
  const { auth: passwordCheck } = createPasswordCheckClient();
  const verification = await passwordCheck.signInWithPassword({ email: session.user.email, password: currentPassword });
  if (verification.error?.status === 429) throw new Error('Too many attempts. Please wait and try again.');
  if (verification.error?.code === 'invalid_credentials') throw new Error('Your current password is incorrect.');
  if (verification.error || !verification.data.session) throw new Error('We could not verify your current password. Please try again.');
  try {
    const { data } = await supabase.auth.getSession();
    if (verification.data.user?.id !== session.user.id || !data.session
      || browserSessionId(data.session.access_token) !== sessionId) {
      throw new Error('Your session changed. Please sign in again.');
    }
    const { error: changeError } = await supabase.auth.updateUser({
      password: newPassword,
      current_password: currentPassword,
    });
    if (!changeError) return;
    if (changeError.code === 'current_password_mismatch') throw new Error('Your current password is incorrect.');
    if (changeError.code === 'same_password') throw new Error('Choose a new password that differs from your current password.');
    if (changeError.code === 'weak_password') throw new Error('Choose a stronger new password.');
    if (changeError.code === 'reauthentication_needed') throw new Error('Sign out and sign back in before changing your password.');
    if (changeError.status === 429) throw new Error('Too many attempts. Please wait and try again.');
    throw new Error('We could not change your password. Please try again.');
  } finally {
    await passwordCheck.signOut({ scope: 'local' }).catch(() => {});
  }
}

export type PasswordRecoverySession = {
  userId: string;
  sessionId: string;
  email?: string;
};

export async function updatePassword(password: string, recovery: PasswordRecoverySession): Promise<void> {
  if (!isValidNewPassword(password)) throw new Error(PASSWORD_REQUIREMENTS);
  const { data, error: sessionError } = await supabase.auth.getSession();
  const session = data.session;
  if (sessionError || !session || session.user.id !== recovery.userId
    || browserSessionId(session.access_token) !== recovery.sessionId) {
    throw new Error('This password reset session expired or changed. Open a new reset link.');
  }
  const { error } = await supabase.auth.updateUser({ password });
  if (error?.code === 'weak_password') throw new Error('Choose a stronger new password.');
  if (error?.code === 'same_password') throw new Error('Choose a new password that differs from your previous password.');
  if (error) throw new Error('We could not update your password. Please try again.');
}

export async function closeFinanceSession(scope: 'local' | 'global' = 'local'): Promise<void> {
  try {
    const { error } = await supabase.auth.signOut({ scope });
    if (!error) return;
  } catch {
    // The auth service can be unreachable. Clear this tab independently.
  }
  clearFinanceTabSession();
  window.location.reload();
}

export async function signOut(): Promise<void> {
  if (isFinancePhoneApp) {
    const { disableBoardPush } = await import('@/lib/whiteboard-push');
    await disableBoardPush().catch(() => {});
  }
  await recordAuthenticatedActivity('signed_out');
  try {
    await endFinanceSession();
  } catch {
    // A failed server-side sign-out should still close the browser session.
  } finally {
    await closeFinanceSession();
  }
}

export async function claimWorkspace(): Promise<void> {
  const { error } = await supabase.rpc('open_finance_workspace');
  if (error) throw publicApiError(error, 'Could not complete the account request. Please try again.');
}

export async function requireFinanceWorkspaceAccess(): Promise<'open' | 'change-password' | 'expired-password'> {
  const { data, error } = await supabase.rpc('can_open_finance_workspace');
  if (error?.code === 'PGRST202') throw new Error('The private workspace setup is pending in Supabase.');
  if (error) throw publicApiError(error, 'Could not complete the account request. Please try again.');
  if (data === true) return 'open';
  const reset = await supabase.rpc('get_finance_temporary_password');
  if (!reset.error && Array.isArray(reset.data) && reset.data[0]?.request_id) {
    return reset.data[0].expired === true ? 'expired-password' : 'change-password';
  }
  throw new Error('This account cannot open a private workspace.');
}

export async function deleteCurrentFinanceAccount(): Promise<void> {
  const { error } = await supabase.rpc('delete_my_finance_account');
  if (error) throw publicApiError(error, 'Could not complete the account request. Please try again.');
  await closeFinanceSession();
}
