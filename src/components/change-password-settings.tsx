import { useRef, useState, type FormEvent } from 'react';
import { LockKeyhole } from 'lucide-react';
import { PasswordInput } from '@/components/auth-forms';
import { changeFinancePassword, PASSWORD_MIN_LENGTH } from '@/lib/auth-api';

export function ChangePasswordSettings() {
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
    if (!current) return setError('Enter your current password.');
    if (password.length < PASSWORD_MIN_LENGTH) return setError('Use at least 12 characters for your new password.');
    if (current === password) return setError('Choose a new password that differs from your current password.');
    if (password !== confirmation) return setError('Your new passwords do not match.');

    submitting.current = true;
    setSaving(true);
    setError('');
    try {
      await changeFinancePassword(current, password);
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

  return <section className="surface-card settings-card" aria-labelledby="change-password-title">
    <div className="card-title-row"><div><h3 id="change-password-title"><LockKeyhole size={16} /> Change password</h3></div></div>
    <form className="auth-form settings-password-form" onSubmit={submit}>
      <PasswordInput id="settings-current-password" label="Current password" value={current} onChange={setCurrent}
        placeholder="" autoComplete="current-password" disabled={saving} />
      <PasswordInput id="settings-new-password" label="New password" value={password} onChange={setPassword}
        placeholder="At least 12 characters" autoComplete="new-password" disabled={saving} />
      <PasswordInput id="settings-confirm-password" label="Confirm new password" value={confirmation} onChange={setConfirmation}
        placeholder="" autoComplete="new-password" disabled={saving} />
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {saved ? <p className="card-note" role="status">Password changed.</p> : null}
      <button type="submit" className="primary-button" disabled={saving}>{saving ? 'Saving…' : 'Update password'}</button>
    </form>
  </section>;
}
