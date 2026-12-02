import { lazy, Suspense, useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { Loader2 } from 'lucide-react';
import { CompleteProfileForm, CreateAccountForm, ForgotPasswordForm, NewPasswordForm, SignInForm, AuthShell } from '@/components/auth-forms';
import { claimWorkspace, closeFinanceSession, loadCurrentFinanceProfile, requireFinanceWorkspaceAccess, type CurrentFinanceProfile, type PasswordRecoverySession } from '@/lib/auth-api';
import { CurrentFinanceProfileContext } from '@/lib/current-finance-profile';
import { activateCurrentSingleDeviceSession, activateFinancePhone, approveFinanceBrowser, endCurrentSingleDeviceSession, FinanceDeviceApprovalRequired, pairFinancePhone, SESSION_REPLACED_NOTICE, validateCurrentSingleDeviceSession } from '@/lib/session-api';
import { isFinanceTabSession, supabase } from '@/lib/supabase';
import { browserSessionId } from '@/lib/session-identity';
import { isFinancePhoneApp } from '@/lib/phone-runtime';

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
  const [approvalSession, setApprovalSession] = useState<string | null>(null);
  const [approvalAttempt, setApprovalAttempt] = useState(0);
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
        setProfile(null);
        setSignedOutPage('signIn');
      }
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  const signOutReplacedSession = useCallback(async () => {
    setVerifiedSessionId(null);
    setProfile(null);
    setNotice(SESSION_REPLACED_NOTICE);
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
        await requireFinanceWorkspaceAccess();
        if (!active) return;
        await (isFinancePhoneApp ? activateFinancePhone() : activateCurrentSingleDeviceSession());
        if (!active) return;
        const [, nextProfile] = await Promise.all([claimWorkspace(), loadCurrentFinanceProfile()]);
        if (active) {
          setProfile(nextProfile);
          setVerifiedSessionId(sessionId);
          setApprovalSession(null);
        }
      } catch (caught) {
        if (!active) return;
        if (caught instanceof FinanceDeviceApprovalRequired) {
          setApprovalSession(sessionId);
          return;
        }
        const message = caught instanceof Error ? caught.message : 'Workspace unavailable.';
        if (/session (?:is no longer active|was replaced|has expired)|sign in again/i.test(message)) {
          await signOutReplacedSession();
          return;
        }
        setError(message);
      }
    })();
    return () => { active = false; };
  }, [sessionId, recovering, approvalAttempt, signOutReplacedSession]);

  useEffect(() => {
    if (!session || recovering || !ready) return;
    let active = true;
    const check = async () => {
      try {
        const valid = await validateCurrentSingleDeviceSession();
        if (active && !valid) await signOutReplacedSession();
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
  }, [session, recovering, ready, signOutReplacedSession]);

  if (!checked) return <AuthShell><p className="auth-status"><Loader2 size={18} className="auth-spin" /> Checking your session</p></AuthShell>;
  if (recovery) return <NewPasswordForm key={recovery.sessionId} recovery={recovery} onComplete={async () => {
    try { await endCurrentSingleDeviceSession(); }
    finally { await closeFinanceSession('global'); }
    setRecovery(null);
    setNotice('Your password has been updated. Sign in with your new password.');
  }} />;
  if (!session) {
    if (signedOutPage === 'forgot') return <ForgotPasswordForm onBack={() => setSignedOutPage('signIn')} />;
    if (signedOutPage === 'create') return <CreateAccountForm onBack={() => setSignedOutPage('signIn')} />;
    return <SignInForm notice={notice} onForgot={() => setSignedOutPage('forgot')} onCreateAccount={() => setSignedOutPage('create')} />;
  }
  if (error || !sessionId) return <AuthShell><BrandlessError message={error || 'Your session is unavailable. Please sign in again.'} /></AuthShell>;
  if (approvalSession === sessionId) return <FinanceApprovalForm key={sessionId} onApproved={() => {
    setApprovalSession(null);
    setApprovalAttempt((attempt) => attempt + 1);
  }} />;
  if (!ready || !profile || profile.id !== session.user.id) return openingWorkspace;
  if (profileNeedsName(profile)) return <CompleteProfileForm email={profile.email} onComplete={(firstName, lastName) => setProfile((current) => current ? { ...current, firstName, lastName } : current)} />;
  return <CurrentFinanceProfileContext.Provider key={sessionId} value={profile}>
    {profile.isAdmin
      ? <Suspense fallback={openingWorkspace}><AdminWorkspace userId={profile.id} /></Suspense>
      : children}
  </CurrentFinanceProfileContext.Provider>;
}

function FinanceApprovalForm({ onApproved }: { onApproved: () => void }) {
  const [code, setCode] = useState('');
  const [recover, setRecover] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (isFinancePhoneApp) setRecoveryCode(await pairFinancePhone(code));
      else {
        await approveFinanceBrowser(code, recover);
        onApproved();
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not approve access.');
    } finally {
      setBusy(false);
    }
  }

  if (recoveryCode) return <AuthShell>
    <div className="auth-heading"><h1>Save your recovery code</h1><p>Keep this code somewhere safe. Use it if you lose access to this phone.</p></div>
    <p className="auth-notice"><code>{recoveryCode}</code></p>
    <button type="button" className="auth-button" onClick={onApproved}>Continue to Personal Finance</button>
  </AuthShell>;

  return <AuthShell>
    <div className="auth-heading">
      <h1>{isFinancePhoneApp ? 'Pair this phone' : recover ? 'Recover website access' : 'Approve this browser'}</h1>
      <p>{isFinancePhoneApp
        ? 'On the website, open Settings and generate a phone pairing code.'
        : recover ? 'Enter the recovery code you saved when you paired your phone.'
          : 'Open Access codes on your paired phone and enter its browser code here.'}</p>
    </div>
    <form className="auth-form" onSubmit={submit}>
      <div className="auth-field"><label htmlFor="finance-access-code">{recover ? 'Recovery code' : 'Access code'}</label>
        <div className="auth-input"><input id="finance-access-code" required autoComplete="off" autoCapitalize="characters"
          spellCheck={false} maxLength={32} value={code} onChange={(event) => setCode(event.target.value)} /></div>
      </div>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <button type="submit" className="auth-button" disabled={busy}>{busy ? 'Checking code…' : 'Confirm code'}</button>
      {!isFinancePhoneApp ? <button type="button" className="auth-link" disabled={busy} onClick={() => {
        setRecover(!recover); setCode(''); setError('');
      }}>{recover ? 'Use a code from your phone' : 'Use your recovery code'}</button> : null}
      <button type="button" className="auth-link" disabled={busy} onClick={() => void closeFinanceSession()}>Sign out</button>
    </form>
  </AuthShell>;
}

function BrandlessError({ message }: { message: string }) {
  return <><div className="auth-heading"><h1>Workspace unavailable</h1><p>{message}</p></div><button className="auth-button" type="button" onClick={() => void closeFinanceSession()}>Sign out</button></>;
}
