import { useRef, useState, type FormEvent } from 'react';
import { LockKeyhole } from 'lucide-react';
import { PasswordInput } from '@/components/auth-forms';
import { changeFinancePassword, isValidNewPassword, PASSWORD_REQUIREMENTS, replaceTemporaryPassword } from '@/lib/auth-api';

export function ChangePasswordSettings({ onTemporaryPasswordChanged }: { onTemporaryPasswordChanged?: () => Promise<void> } = {}) {
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    setSaved(false);
    if (!current) return setError(onTemporaryPasswordChanged ? 'Enter your temporary password.' : 'Enter your current password.');
    if (!isValidNewPassword(password)) return setError('Your new password does not meet the requirements.');
    if (current === password) return setError('Choose a new password that differs from your current password.');
    if (password !== confirmation) return setError('Your new passwords do not match.');

    submitting.current = true;
    setSaving(true);
    setError('');
    try {
      if (onTemporaryPasswordChanged) {
        await replaceTemporaryPassword(current, password);
        await onTemporaryPasswordChanged();
      } else {
        await changeFinancePassword(current, password);
      }
      setCurrent('');
      setPassword('');
      setConfirmation('');
      setSaved(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not change your password.');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  const Heading = onTemporaryPasswordChanged ? 'h3' : 'h2';
  return <section className={onTemporaryPasswordChanged ? undefined : 'surface-card settings-card'} aria-labelledby="change-password-title">
    <Heading className="settings-card-title" id="change-password-title"><LockKeyhole size={16} aria-hidden="true" /> Change password</Heading>
    <form className="auth-form settings-password-form" onSubmit={submit} onChange={() => {
      if (error) setError('');
      if (saved) setSaved(false);
    }}>
      <PasswordInput id="settings-current-password" label={onTemporaryPasswordChanged ? 'Temporary password' : 'Current password'} value={current} onChange={setCurrent}
        placeholder="" autoComplete="current-password" disabled={saving} />
      <div className="settings-new-passwords">
        <PasswordInput id="settings-new-password" label="New password" value={password} onChange={setPassword}
          placeholder="" autoComplete="new-password" disabled={saving} describedBy="settings-password-requirements" />
        <PasswordInput id="settings-confirm-password" label="Confirm new password" value={confirmation} onChange={setConfirmation}
          placeholder="" autoComplete="new-password" disabled={saving} />
      </div>
      <p id="settings-password-requirements" className="auth-hint">{PASSWORD_REQUIREMENTS}</p>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {saved ? <p className="card-note" role="status">Password changed.</p> : null}
      <button type="submit" className="primary-button" disabled={saving}>{saving ? 'Saving…' : 'Update password'}</button>
    </form>
  </section>;
}
