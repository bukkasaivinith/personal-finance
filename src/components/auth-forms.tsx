import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { ArrowLeft, ArrowRight, Check, Eye, EyeOff, IndianRupee, Loader2, Mail, ShieldCheck } from 'lucide-react';
import { isFinancePhoneApp } from '@/lib/phone-runtime';
import { mobilePath } from '@/lib/navigation';
import { PASSWORD_REQUIREMENTS, PROFILE_NAME_MAX_LENGTH, createAccount, isValidEmail, isValidNewPassword, isValidProfileName, requestPasswordReset, resendSignupConfirmation, saveCurrentFinanceProfileName, signIn, updatePassword, type PasswordRecoverySession } from '@/lib/auth-api';
import './auth-signup.css';

export function AuthShell({ children, variant }: { children: ReactNode; variant?: 'signup' }) {
  return <main className="auth-page"><section className={variant === 'signup' ? 'auth-panel signup-panel' : 'auth-panel'}>{children}</section></main>;
}

function Brand() {
  return <div className="auth-brand"><span className="auth-brand-mark"><IndianRupee size={23} /></span><strong>Personal Financing</strong><small>Personal finance</small></div>;
}

export function PasswordInput({ id, label, value, onChange, placeholder, autoComplete, disabled, describedBy, invalid, required }: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  autoComplete: string;
  disabled: boolean;
  describedBy?: string;
  invalid?: boolean;
  required?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return <div className="auth-field">
    <label htmlFor={id}>{label}</label>
    <div className="auth-input">
      <input id={id} name={id} type={visible ? 'text' : 'password'} value={value} onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder} autoComplete={autoComplete} maxLength={128} disabled={disabled} required={required}
        aria-describedby={describedBy} aria-invalid={invalid || undefined} />
      <button type="button" className="auth-input-toggle" onClick={() => setVisible((current) => !current)}
        aria-label={(visible ? 'Hide ' : 'Show ') + label.toLowerCase()}>{visible ? <EyeOff size={18} /> : <Eye size={18} />}</button>
    </div>
  </div>;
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
    <div className="auth-center"><button type="button" className="auth-link" onClick={onCreateAccount} disabled title="Account creation is temporarily unavailable">Create account</button></div>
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
  const [resendWaitUntil, setResendWaitUntil] = useState(0);
  const [notice, setNotice] = useState('');
  const submitting = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const emailField = useRef<HTMLInputElement>(null);
  const focusEmail = useRef(false);
  const passwordsMatch = confirm !== '' && password === confirm;
  const passwordIsValid = isValidNewPassword(password);
  const passwordMismatch = confirm !== '' && !passwordsMatch;

  useEffect(() => {
    if (checkEmail) heading.current?.focus();
    else if (focusEmail.current) {
      emailField.current?.focus();
      focusEmail.current = false;
    }
  }, [checkEmail]);

  useEffect(() => {
    if (!resendWaitUntil) return;
    const timer = window.setTimeout(() => setResendWaitUntil(0), Math.max(0, resendWaitUntil - Date.now()));
    return () => window.clearTimeout(timer);
  }, [resendWaitUntil]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current || !passwordsMatch || !passwordIsValid) return;
    const address = email.trim();
    if (!isValidProfileName(firstName) || !isValidProfileName(lastName)) {
      setError('Enter your first name and last name.');
      return;
    }
    if (!isValidEmail(address)) {
      setError('Enter a valid email address.');
      return;
    }
    submitting.current = true;
    setLoading(true);
    setError('');
    try {
      const signedIn = await createAccount(address, password, firstName, lastName);
      setPassword('');
      setConfirm('');
      if (!signedIn) {
        setEmail(address);
        setResendWaitUntil(Date.now() + 60_000);
        setCheckEmail(true);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'We could not create your account. Please try again.');
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  };

  async function resend() {
    if (submitting.current || resendWaitUntil) return;
    submitting.current = true;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      await resendSignupConfirmation(email);
      setNotice('If a confirmation is pending, another link is on its way.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not request another email.');
    } finally {
      setResendWaitUntil(Date.now() + 60_000);
      setLoading(false);
      submitting.current = false;
    }
  }

  function editEmail() {
    focusEmail.current = true;
    setNotice('');
    setError('');
    setCheckEmail(false);
  }

  return <AuthShell variant="signup">
    <div className="signup-brand">
      <span className="auth-brand-mark"><IndianRupee size={23} aria-hidden="true" /></span>
      <div>
        <p className="signup-brand-name">Personal Financing</p>
        <p className="signup-brand-description">Track your money, habits, and training in one place.</p>
      </div>
      <p className="signup-privacy"><ShieldCheck size={17} aria-hidden="true" /> Your own private workspace</p>
    </div>
    <div className="signup-content">
      <div className="auth-heading signup-heading">
        {checkEmail && <span className="signup-mail-icon"><Mail size={22} aria-hidden="true" /></span>}
        <h1 ref={heading} tabIndex={-1}>{checkEmail ? 'Check your email' : 'Create account'}</h1>
        <p>{checkEmail
          ? 'Open the confirmation link when it arrives to finish setting up your account.'
          : 'Enter your details to set up your workspace.'}</p>
      </div>
      {checkEmail ? <div className="signup-confirmation">
        <div className="signup-email-address">
          <span>Email address</span>
          <strong>{email}</strong>
        </div>
        <p className="signup-help">If this address can be registered, a link will arrive by email. Check your spam folder if it hasn’t arrived.</p>
        {notice && <p className="signup-help" role="status">{notice}</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="signup-confirm-actions">
          <button className="secondary-button" type="button" onClick={() => void resend()} disabled={loading || Boolean(resendWaitUntil)}>
            {loading ? 'Requesting email…' : 'Resend email'}
          </button>
          <button type="button" className="auth-link" onClick={editEmail} disabled={loading}>Change email address</button>
        </div>
        {resendWaitUntil !== 0 && <p className="signup-help">You can request another email in a minute.</p>}
      </div> : <form className="auth-form signup-form" onSubmit={submit} onChange={() => { if (error) setError(''); }} aria-busy={loading} noValidate>
        <div className="signup-fields">
          <div className="auth-field">
            <label htmlFor="create-first-name">First name</label>
            <div className="auth-input"><input id="create-first-name" name="given-name" autoComplete="given-name"
              maxLength={PROFILE_NAME_MAX_LENGTH} value={firstName} onChange={(event) => setFirstName(event.target.value)} disabled={loading} required /></div>
          </div>
          <div className="auth-field">
            <label htmlFor="create-last-name">Last name</label>
            <div className="auth-input"><input id="create-last-name" name="family-name" autoComplete="family-name"
              maxLength={PROFILE_NAME_MAX_LENGTH} value={lastName} onChange={(event) => setLastName(event.target.value)} disabled={loading} required /></div>
          </div>
        </div>
        <div className="auth-field">
          <label htmlFor="create-email">Email address</label>
          <div className="auth-input"><input ref={emailField} id="create-email" name="email" type="email" inputMode="email" autoComplete="email"
            placeholder="you@example.com" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} disabled={loading} required /></div>
        </div>
        <div className="signup-fields signup-passwords">
          <PasswordInput id="create-password" label="Password" value={password} onChange={setPassword} placeholder="Create a password"
            autoComplete="new-password" disabled={loading} describedBy="signup-password-requirements" required />
          <PasswordInput id="create-confirm-password" label="Confirm password" value={confirm} onChange={setConfirm} placeholder="Repeat password"
            autoComplete="new-password" disabled={loading} describedBy={passwordMismatch ? 'signup-password-mismatch' : undefined} invalid={passwordMismatch} required />
        </div>
        <div className="signup-password-feedback">
          <p id="signup-password-requirements" className={passwordIsValid ? 'signup-help signup-valid' : 'signup-help'}>
            {passwordIsValid && <Check size={14} aria-hidden="true" />} {PASSWORD_REQUIREMENTS}
          </p>
          {passwordMismatch && <p id="signup-password-mismatch" className="signup-help signup-invalid" role="alert">The passwords do not match.</p>}
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="auth-button" type="submit" disabled={loading || !passwordsMatch || !passwordIsValid}>
          {loading ? <><Loader2 size={17} className="auth-spin" aria-hidden="true" /> Creating account…</>
            : <>Create account <ArrowRight size={17} aria-hidden="true" /></>}
        </button>
      </form>}
      <div className="signup-bottom">
        <button type="button" className="auth-link" onClick={onBack} disabled={loading}>
          <ArrowLeft size={15} aria-hidden="true" /> Back to sign in
        </button>
      </div>
    </div>
  </AuthShell>;
}

export function CompleteProfileForm({ email, onComplete }: { email: string; onComplete: (firstName: string, lastName: string) => void }) {
  const [firstName, setFirstName] = useState(''); const [lastName, setLastName] = useState(''); const [error, setError] = useState(''); const [loading, setLoading] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if (loading) return; if (!isValidProfileName(firstName) || !isValidProfileName(lastName)) { setError('Enter your first name and last name.'); return; } setLoading(true); setError(''); try { await saveCurrentFinanceProfileName(firstName, lastName); onComplete(firstName.trim(), lastName.trim()); } catch (caught) { setError(caught instanceof Error ? caught.message : 'We could not save your name. Please try again.'); setLoading(false); } };
  return <AuthShell><Brand /><div className="auth-heading"><h1>What should we call you?</h1><p>Add your name to personalise your private workspace.</p></div><form className="auth-form" onSubmit={submit} noValidate><p className="auth-hint">Signed in as {email}</p><div className="auth-name-grid"><div className="auth-field"><label htmlFor="profile-first-name">First name</label><div className="auth-input"><input id="profile-first-name" autoComplete="given-name" maxLength={PROFILE_NAME_MAX_LENGTH} placeholder="First name" value={firstName} onChange={(event) => setFirstName(event.target.value)} disabled={loading} autoFocus /></div></div><div className="auth-field"><label htmlFor="profile-last-name">Last name</label><div className="auth-input"><input id="profile-last-name" autoComplete="family-name" maxLength={PROFILE_NAME_MAX_LENGTH} placeholder="Last name" value={lastName} onChange={(event) => setLastName(event.target.value)} disabled={loading} /></div></div></div>{error ? <p className="form-error" role="alert">{error}</p> : null}<button className="auth-button" type="submit" disabled={loading}>{loading ? 'Saving your name' : 'Continue to workspace'}</button></form><Footer /></AuthShell>;
}

export function ForgotPasswordForm({ onBack }: { onBack: () => void }) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading || sent) return;
    const address = email.trim();
    if (!isValidEmail(address)) { setError('Enter a valid email address.'); return; }
    setLoading(true);
    setError('');
    try {
      await requestPasswordReset(address);
      setSent(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'We could not submit the reset request.');
    } finally { setLoading(false); }
  }
  return <AuthShell>
    <Brand />
    <div className="auth-heading"><h1>Reset your password</h1><p>Enter your registered email to request a temporary password from the administrator.</p></div>
    {sent ? <p className="auth-notice" role="status">If your account is eligible, the administrator will review the request and contact you privately.</p> :
      <form className="auth-form" onSubmit={submit} noValidate>
        <div className="auth-field">
          <label htmlFor="reset-email">Email address</label>
          <div className="auth-input"><input id="reset-email" type="email" autoComplete="email" maxLength={254}
            placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} disabled={loading} /></div>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="auth-button" type="submit" disabled={loading}>{loading ? 'Submitting…' : 'Request password reset'}</button>
      </form>}
    <div className="auth-center"><button type="button" className="auth-link" onClick={onBack} disabled={loading}>Back to sign in</button></div>
    <Footer />
  </AuthShell>;
}

export function NewPasswordForm({ recovery, onComplete }: { recovery: PasswordRecoverySession; onComplete: () => Promise<void> }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const submitting = useRef(false);
  const valid = isValidNewPassword(password) && password === confirm;
  const mismatch = confirm !== '' && password !== confirm;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!valid || submitting.current) return;
    submitting.current = true;
    setLoading(true);
    setError('');
    try {
      await updatePassword(password, recovery);
      await onComplete();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'We could not update your password.');
      submitting.current = false;
      setLoading(false);
    }
  };

  return <AuthShell>
    <Brand />
    <div className="auth-heading">
      <h1>Choose a new password</h1>
      {recovery.email && <p>Resetting the password for {recovery.email}.</p>}
      <p id="reset-password-requirements">{PASSWORD_REQUIREMENTS}</p>
    </div>
    <form className="auth-form" onSubmit={submit} onChange={() => { if (error) setError(''); }}>
      <PasswordInput id="new-password" label="New password" value={password} onChange={setPassword}
        placeholder="Enter a new password" autoComplete="new-password" disabled={loading} describedBy="reset-password-requirements" required />
      <PasswordInput id="confirm-password" label="Confirm new password" value={confirm} onChange={setConfirm}
        placeholder="Re-enter your password" autoComplete="new-password" disabled={loading} invalid={mismatch}
        describedBy={mismatch ? 'reset-password-mismatch' : undefined} required />
      {mismatch && <p id="reset-password-mismatch" className="form-error" role="alert">The passwords do not match.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="auth-button" type="submit" disabled={!valid || loading}>{loading ? 'Updating password' : 'Update password'}</button>
    </form>
    <Footer />
  </AuthShell>;
}
