import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { Loader2 } from 'lucide-react';
import { CompleteProfileForm, CreateAccountForm, ForgotPasswordForm, NewPasswordForm, SignInForm, AuthShell } from '@/components/auth-forms';
import { ChangePasswordSettings } from '@/components/change-password-settings';
import { claimWorkspace, closeFinanceSession, loadCurrentFinanceProfile, requireFinanceWorkspaceAccess, type CurrentFinanceProfile, type PasswordRecoverySession } from '@/lib/auth-api';
import { CurrentFinanceProfileContext } from '@/lib/current-finance-profile';
import { endFinanceSession, SESSION_ENDED_NOTICE, validateFinanceSession } from '@/lib/session-api';
import { isFinanceTabSession, supabase } from '@/lib/supabase';
import { browserSessionId } from '@/lib/session-identity';

const AdminWorkspace = lazy(() => import('@/components/admin-workspace').then((module) => ({ default: module.AdminWorkspace })));
const openingWorkspace = <AuthShell><p className="auth-status"><Loader2 size={18} className="auth-spin" /> Opening your workspace</p></AuthShell>;

function profileNeedsName(profile: CurrentFinanceProfile | null): boolean {
  return !profile?.firstName || !profile.lastName;
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [checked, setChecked] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<CurrentFinanceProfile | null>(null);
  const [recovery, setRecovery] = useState<PasswordRecoverySession | null>(null);
  const recovering = recovery !== null;
  const [signedOutPage, setSignedOutPage] = useState<'signIn' | 'forgot' | 'create'>('signIn');
  const [verifiedSessionId, setVerifiedSessionId] = useState<string | null>(null);
  const [temporaryPassword, setTemporaryPassword] = useState<{ sessionId: string; expired: boolean } | null>(null);
  const sessionId = session ? browserSessionId(session.access_token) : null;
  const ready = sessionId !== null && verifiedSessionId === sessionId;
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (active) {
        setSession(data.session);
        setChecked(true);
      }
    }).catch(() => {
      if (active) { setChecked(true); setNotice('Could not open the session. Please sign in again.'); }
    });
    const { data } = supabase.auth.onAuthStateChange((event, next) => {
      // The auth SDK broadcasts across tabs. Only this tab's stored session can drive its UI.
      if (!isFinanceTabSession(next?.access_token ?? null)) return;
      setSession(next);
      setChecked(true);
      if (event === 'PASSWORD_RECOVERY' && next) {
        const id = browserSessionId(next.access_token);
        if (id) setRecovery({ sessionId: id, userId: next.user.id, email: next.user.email });
      }
      if (event === 'SIGNED_OUT') {
        setRecovery(null);
        setVerifiedSessionId(null);
        setTemporaryPassword(null);
        setProfile(null);
        setSignedOutPage('signIn');
      }
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  const signOutEndedSession = useCallback(async () => {
    setVerifiedSessionId(null);
    setProfile(null);
    setNotice(SESSION_ENDED_NOTICE);
    await closeFinanceSession();
  }, []);

  useEffect(() => {
    if (!sessionId || recovering) {
      setVerifiedSessionId(null);
      return;
    }
    let active = true;
    setError('');
    (async () => {
      try {
        const access = await requireFinanceWorkspaceAccess();
        if (!active) return;
        if (access !== 'open') {
          setTemporaryPassword({ sessionId, expired: access === 'expired-password' });
          return;
        }
        setTemporaryPassword(null);
        if (!await validateFinanceSession()) {
          if (active) await signOutEndedSession();
          return;
        }
        if (!active) return;
        const [, nextProfile] = await Promise.all([claimWorkspace(), loadCurrentFinanceProfile()]);
        if (active) {
          setProfile(nextProfile);
          setVerifiedSessionId(sessionId);
        }
      } catch (caught) {
        if (!active) return;
        const message = caught instanceof Error ? caught.message : 'Workspace unavailable.';
        if (/session (?:is no longer active|was replaced|has expired)|sign in again/i.test(message)) {
          await signOutEndedSession();
          return;
        }
        setError(message);
      }
    })();
    return () => { active = false; };
  }, [sessionId, recovering, signOutEndedSession]);

  useEffect(() => {
    if (!session || recovering || !ready) return;
    let active = true;
    const check = async () => {
      try {
        const valid = await validateFinanceSession();
        if (active && !valid) await signOutEndedSession();
      } catch {
        // A short network failure must not log someone out. Every protected
        // database request remains guarded by RLS until validation succeeds.
      }
    };
    const onFocus = () => { void check(); };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void check();
    };
    const timer = window.setInterval(() => { void check(); }, 15_000);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [session, recovering, ready, signOutEndedSession]);

  if (!checked) return <AuthShell><p className="auth-status"><Loader2 size={18} className="auth-spin" /> Checking your session</p></AuthShell>;
  if (recovery) return <NewPasswordForm key={recovery.sessionId} recovery={recovery} onComplete={async () => {
    await endFinanceSession().catch(() => {});
    await closeFinanceSession('global');
    setRecovery(null);
    setNotice('Your password has been updated. Sign in with your new password.');
  }} />;
  if (!session) {
    if (signedOutPage === 'forgot') return <ForgotPasswordForm onBack={() => setSignedOutPage('signIn')} />;
    if (signedOutPage === 'create') return <CreateAccountForm onBack={() => setSignedOutPage('signIn')} />;
    return <SignInForm notice={notice} onForgot={() => setSignedOutPage('forgot')} onCreateAccount={() => setSignedOutPage('create')} />;
  }
  if (temporaryPassword && temporaryPassword.sessionId === sessionId) return <AuthShell>
    {temporaryPassword.expired
      ? <div className="auth-heading"><h1>Temporary password expired</h1><p>Sign out and use Forgot password? to request another one.</p></div>
      : <>
        <div className="auth-heading"><h1>Replace your temporary password</h1><p>Save a new password to open your workspace.</p></div>
        <ChangePasswordSettings onTemporaryPasswordChanged={async () => {
          setNotice('Password changed. Sign in with your new password.');
          await closeFinanceSession();
        }} />
      </>}
    <div className="auth-center"><button className="auth-link" onClick={() => void closeFinanceSession()}>Sign out</button></div>
  </AuthShell>;
  if (error || !sessionId) return <AuthShell><BrandlessError message={error || 'Your session is unavailable. Please sign in again.'} /></AuthShell>;
  if (!ready || !profile || profile.id !== session.user.id) return openingWorkspace;
  if (profileNeedsName(profile)) return <CompleteProfileForm email={profile.email} onComplete={(firstName, lastName) => setProfile((current) => current ? { ...current, firstName, lastName } : current)} />;
  return <CurrentFinanceProfileContext.Provider key={sessionId} value={{ ...profile, sessionId }}>
    {profile.isAdmin
      ? <Suspense fallback={openingWorkspace}><AdminWorkspace userId={profile.id} /></Suspense>
      : children}
  </CurrentFinanceProfileContext.Provider>;
}

function BrandlessError({ message }: { message: string }) {
  return <><div className="auth-heading"><h1>Workspace unavailable</h1><p>{message}</p></div><button className="auth-button" type="button" onClick={() => void closeFinanceSession()}>Sign out</button></>;
}
