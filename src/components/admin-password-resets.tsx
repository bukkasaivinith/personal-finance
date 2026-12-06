import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, RefreshCw } from 'lucide-react';
import { ModalShell } from '@/components/ui';
import { issueTemporaryPassword } from '@/lib/auth-api';
import { supabase } from '@/lib/supabase';

type ResetRequest = { id: string; email: string; requested_at: string };
const requestDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });

export function AdminPasswordResets() {
  const [requests, setRequests] = useState<ResetRequest[]>([]);
  const [selected, setSelected] = useState<ResetRequest | null>(null);
  const [verified, setVerified] = useState(false);
  const [password, setPassword] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [issueError, setIssueError] = useState('');
  const [loading, setLoading] = useState(true);
  const [issuing, setIssuing] = useState(false);
  const passwordField = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await supabase.rpc('list_finance_password_reset_requests');
      if (result.error || !Array.isArray(result.data)) throw new Error();
      setRequests(result.data);
    } catch {
      setError('Could not load password reset requests. Please try again.');
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  function close() {
    if (issuing) return;
    setSelected(null);
    setVerified(false);
    setPassword('');
    setCopied(false);
    setIssueError('');
  }

  async function issue() {
    if (!selected || !verified || submitting.current || password) return;
    submitting.current = true;
    setIssuing(true);
    setIssueError('');
    try {
      setPassword(await issueTemporaryPassword(selected.id));
      setRequests((current) => current.filter((request) => request.id !== selected.id));
    } catch (caught) {
      setIssueError(caught instanceof Error ? caught.message : 'Could not set the temporary password.');
    } finally {
      submitting.current = false;
      setIssuing(false);
    }
  }

  async function copyPassword() {
    try {
      await navigator.clipboard.writeText(password);
      setCopied(true);
    } catch {
      passwordField.current?.focus();
      passwordField.current?.select();
      setIssueError('Copy the selected password manually.');
    }
  }

  return <>
    <header className="topbar">
      <div><div className="eyebrow">Administration</div><h1>Password reset requests</h1></div>
      <button className="secondary-button" disabled={loading || issuing} onClick={() => void load()}>
        <RefreshCw size={15} className={loading ? 'auth-spin' : ''} />Refresh
      </button>
    </header>
    {error && <p className="admin-error" role="alert">{error}</p>}
    {!error && <section className="surface-card admin-records" aria-label="Pending password reset requests">
      {loading && <p className="admin-empty" role="status">Loading reset requests</p>}
      {!loading && requests.length === 0 && <p className="admin-empty">No pending password reset requests.</p>}
      {!loading && requests.map((request) => <article className="admin-user-row" key={request.id}>
        <div className="admin-user-identity"><div>
          <strong>{request.email}</strong>
          <p><time dateTime={request.requested_at}>{requestDate.format(new Date(request.requested_at))} IST</time></p>
        </div></div>
        <button className="secondary-button" onClick={() => setSelected(request)}>Set temporary password</button>
      </article>)}
    </section>}
    {selected && <ModalShell className="admin-delete-modal" eyebrow="Password reset" title="Temporary password"
      labelId="temporary-password-title" onClose={close}>
      <p>{selected.email}</p>
      {password
        ? <>
          <p>Send this password privately to the verified account owner. It expires after 24 hours and is shown only here.</p>
          <label className="field">Temporary password<input ref={passwordField} value={password} autoComplete="off" readOnly /></label>
          {copied && <p role="status">Temporary password copied.</p>}
        </>
        : <label><input type="checkbox" checked={verified} disabled={issuing}
          onChange={(event) => setVerified(event.target.checked)} /> I verified the account owner’s identity.</label>}
      {issueError && <p className="form-error" role="alert">{issueError}</p>}
      <div className="admin-modal-actions">
        <button className="secondary-button" onClick={close} disabled={issuing}>{password ? 'Done' : 'Cancel'}</button>
        {password
          ? <button className="primary-button" onClick={() => void copyPassword()}><Copy size={16} /> Copy password</button>
          : <button className="primary-button" onClick={() => void issue()} disabled={!verified || issuing}>
            {issuing ? 'Setting password…' : 'Set temporary password'}
          </button>}
      </div>
    </ModalShell>}
  </>;
}
