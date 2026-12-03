import { useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { ArrowRight, Eye, EyeOff, IndianRupee, Loader2, ShieldCheck } from 'lucide-react';
import { isFinancePhoneApp } from '@/lib/phone-runtime';
import { mobilePath } from '@/lib/navigation';
import { PASSWORD_MIN_LENGTH, PROFILE_NAME_MAX_LENGTH, createAccount, isValidEmail, isValidProfileName, saveCurrentFinanceProfileName, sendPasswordReset, signIn, updatePassword, type PasswordRecoverySession } from '@/lib/auth-api';

export function AuthShell({ children }: { children: ReactNode }) {
  return <main className="auth-page"><section className="auth-panel">{children}</section></main>;
}

function Brand() {
  return <div className="auth-brand"><span className="auth-brand-mark"><IndianRupee size={23} /></span><strong>Personal Financing</strong><small>Personal finance</small></div>;
}

export function PasswordInput({ id, label, value, onChange, placeholder, autoComplete, disabled }: { id: string; label: string; value: string; onChange: (value: string) => void; placeholder: string; autoComplete: string; disabled: boolean }) {
  const [visible, setVisible] = useState(false);
  return <div className="auth-field"><label htmlFor={id}>{label}</label><div className="auth-input"><input id={id} type={visible ? 'text' : 'password'} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} autoComplete={autoComplete} maxLength={128} disabled={disabled} /><button type="button" className="auth-input-toggle" onClick={() => setVisible((current) => !current)} aria-label={(visible ? 'Hide ' : 'Show ') + label.toLowerCase()}>{visible ? <EyeOff size={18} /> : <Eye size={18} />}</button></div></div>;
}

function Footer() { return <p className="auth-footer"><ShieldCheck size={16} /> Your personal finances, securely in one place.</p>; }

export function SignInForm({ notice, onForgot, onCreateAccount }: { notice: string; onForgot: () => void; onCreateAccount: () => void }) {
  const navigate = useNavigate();
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [error, setError] = useState(''); const [loading, setLoading] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (loading) return;
    const value = email.trim();
    if (!isValidEmail(value)) { setError('Enter a valid email address.'); return; }
    if (!password) { setError('Enter your password.'); return; }
    setLoading(true);
    setError('');
    try {
      await signIn(value, password);
      void navigate(isFinancePhoneApp ? mobilePath : '/', { replace: true });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Sign in failed. Please try again.');
      setPassword('');
    } finally { setLoading(false); }
  };
  return <AuthShell>
    <Brand />
    <div className="auth-heading"><h1>Welcome back</h1><p>Sign in to access your personal financial workspace.</p></div>
    {notice && <p className="auth-notice" role="status">{notice}</p>}
    <form className="auth-form" onSubmit={submit} noValidate>
      <div className="auth-field"><label htmlFor="email">Email address</label><div className="auth-input"><input id="email" type="email" inputMode="email" autoComplete="email" maxLength={254} placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} disabled={loading} /></div></div>
      <PasswordInput id="password" label="Password" value={password} onChange={setPassword} placeholder="Enter your password" autoComplete="current-password" disabled={loading} />
      <div className="auth-meta"><button type="button" className="auth-link" onClick={onForgot} disabled={loading}>Forgot password?</button></div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="auth-button" type="submit" disabled={loading}>{loading ? <><Loader2 size={18} className="auth-spin" /> Signing in</> : <>Sign in <ArrowRight size={18} /></>}</button>
    </form>
    <div className="auth-center"><button type="button" className="auth-link" onClick={onCreateAccount} disabled={loading}>Create account</button></div>
    <Footer />
  </AuthShell>;
}

export function CreateAccountForm({ onBack }: { onBack: () => void }) {
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [checkEmail, setCheckEmail] = useState(false);
  const passwordsMatch = confirm !== '' && password === confirm;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (loading || !passwordsMatch) return;
    const address = email.trim();
    if (!isValidProfileName(firstName) || !isValidProfileName(lastName)) {
      setError('Enter your first name and last name.');
      return;
    }
    if (!isValidEmail(address)) {
      setError('Enter a valid email address.');
      return;
    }
    if (password.length < PASSWORD_MIN_LENGTH) {
      setError(`Use at least ${PASSWORD_MIN_LENGTH} characters for your password.`);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const signedIn = await createAccount(address, password, firstName, lastName);
      setPassword('');
      setConfirm('');
      if (!signedIn) setCheckEmail(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'We could not create your account. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return <AuthShell>
    <Brand />
    <div className="auth-heading">
      <h1>{checkEmail ? 'Check your email' : 'Create account'}</h1>
      {!checkEmail && <p>Set up a private workspace with your email address.</p>}
    </div>
    {checkEmail
      ? <p className="auth-notice" role="status">If this email can be registered, a confirmation link is on its way. Open it to finish setting up your account.</p>
      : <form className="auth-form" onSubmit={submit} noValidate>
        <div className="auth-name-grid">
          <div className="auth-field"><label htmlFor="create-first-name">First name</label><div className="auth-input"><input id="create-first-name" autoComplete="given-name" maxLength={PROFILE_NAME_MAX_LENGTH} value={firstName} onChange={(event) => setFirstName(event.target.value)} disabled={loading} /></div></div>
          <div className="auth-field"><label htmlFor="create-last-name">Last name</label><div className="auth-input"><input id="create-last-name" autoComplete="family-name" maxLength={PROFILE_NAME_MAX_LENGTH} value={lastName} onChange={(event) => setLastName(event.target.value)} disabled={loading} /></div></div>
        </div>
        <div className="auth-field"><label htmlFor="create-email">Email address</label><div className="auth-input"><input id="create-email" type="email" inputMode="email" autoComplete="email" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} disabled={loading} /></div></div>
        <PasswordInput id="create-password" label="Password" value={password} onChange={setPassword} placeholder={`At least ${PASSWORD_MIN_LENGTH} characters`} autoComplete="new-password" disabled={loading} />
        <PasswordInput id="create-confirm-password" label="Confirm password" value={confirm} onChange={setConfirm}
          placeholder="Re-enter your password" autoComplete="new-password" disabled={loading} />
        {confirm && !passwordsMatch && <p className="form-error" role="alert">The passwords do not match.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="auth-button" type="submit" disabled={loading || !passwordsMatch}>{loading ? 'Creating account' : <>Create account <ArrowRight size={18} /></>}</button>
      </form>}
    <div className="auth-center"><button type="button" className="auth-link" onClick={onBack} disabled={loading}>Back to sign in</button></div>
    <Footer />
  </AuthShell>;
}

export function CompleteProfileForm({ email, onComplete }: { email: string; onComplete: (firstName: string, lastName: string) => void }) {
  const [firstName, setFirstName] = useState(''); const [lastName, setLastName] = useState(''); const [error, setError] = useState(''); const [loading, setLoading] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if (loading) return; if (!isValidProfileName(firstName) || !isValidProfileName(lastName)) { setError('Enter your first name and last name.'); return; } setLoading(true); setError(''); try { await saveCurrentFinanceProfileName(firstName, lastName); onComplete(firstName.trim(), lastName.trim()); } catch (caught) { setError(caught instanceof Error ? caught.message : 'We could not save your name. Please try again.'); setLoading(false); } };
  return <AuthShell><Brand /><div className="auth-heading"><h1>What should we call you?</h1><p>Add your name to personalise your private workspace.</p></div><form className="auth-form" onSubmit={submit} noValidate><p className="auth-hint">Signed in as {email}</p><div className="auth-name-grid"><div className="auth-field"><label htmlFor="profile-first-name">First name</label><div className="auth-input"><input id="profile-first-name" autoComplete="given-name" maxLength={PROFILE_NAME_MAX_LENGTH} placeholder="First name" value={firstName} onChange={(event) => setFirstName(event.target.value)} disabled={loading} autoFocus /></div></div><div className="auth-field"><label htmlFor="profile-last-name">Last name</label><div className="auth-input"><input id="profile-last-name" autoComplete="family-name" maxLength={PROFILE_NAME_MAX_LENGTH} placeholder="Last name" value={lastName} onChange={(event) => setLastName(event.target.value)} disabled={loading} /></div></div></div>{error ? <p className="form-error" role="alert">{error}</p> : null}<button className="auth-button" type="submit" disabled={loading}>{loading ? 'Saving your name' : 'Continue to workspace'}</button></form><Footer /></AuthShell>;
}

export function ForgotPasswordForm({ onBack }: { onBack: () => void }) {
  const [email, setEmail] = useState(''); const [error, setError] = useState(''); const [sent, setSent] = useState(false); const [loading, setLoading] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); const value = email.trim(); if (!isValidEmail(value)) { setError('Enter a valid email address.'); return; } setLoading(true); setError(''); try { await sendPasswordReset(value); setSent(true); } catch (caught) { setError(caught instanceof Error ? caught.message : 'We could not send the reset link.'); } finally { setLoading(false); } };
  return <AuthShell><Brand /><div className="auth-heading"><h1>Reset your password</h1><p>Enter your email and we will send a secure reset link.</p></div>{sent ? <p className="auth-notice" role="status">If that email is registered, a reset link is on its way. Check your inbox and spam folder.</p> : <form className="auth-form" onSubmit={submit} noValidate><div className="auth-field"><label htmlFor="reset-email">Email address</label><div className="auth-input"><input id="reset-email" type="email" autoComplete="email" maxLength={254} placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} disabled={loading} /></div></div>{error && <p className="form-error" role="alert">{error}</p>}<button className="auth-button" type="submit" disabled={loading}>{loading ? 'Sending link' : 'Send reset link'}</button></form>}<div className="auth-center"><button type="button" className="auth-link" onClick={onBack}>Back to sign in</button></div><Footer /></AuthShell>;
}

export function NewPasswordForm({ recovery, onComplete }: { recovery: PasswordRecoverySession; onComplete: () => Promise<void> }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const valid = password.length >= PASSWORD_MIN_LENGTH && password === confirm;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!valid || loading) return;
    setLoading(true);
    setError('');
    try {
      await updatePassword(password, recovery);
      await onComplete();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'We could not update your password.');
      setLoading(false);
    }
  };

  return <AuthShell>
    <Brand />
    <div className="auth-heading">
      <h1>Choose a new password</h1>
      {recovery.email && <p>Resetting the password for {recovery.email}.</p>}
      <p>Use at least {PASSWORD_MIN_LENGTH} characters. Longer passphrases are stronger.</p>
    </div>
    <form className="auth-form" onSubmit={submit}>
      <PasswordInput id="new-password" label="New password" value={password} onChange={setPassword}
        placeholder="At least 12 characters" autoComplete="new-password" disabled={loading} />
      <PasswordInput id="confirm-password" label="Confirm new password" value={confirm} onChange={setConfirm}
        placeholder="Re-enter your password" autoComplete="new-password" disabled={loading} />
      {password.length > 0 && password.length < PASSWORD_MIN_LENGTH && <p className="auth-hint">Your password needs at least {PASSWORD_MIN_LENGTH} characters.</p>}
      {confirm && confirm !== password && <p className="form-error" role="alert">The passwords do not match.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="auth-button" type="submit" disabled={!valid || loading}>{loading ? 'Updating password' : 'Update password'}</button>
    </form>
    <Footer />
  </AuthShell>;
}
