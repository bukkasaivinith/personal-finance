import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { signOut } from '@/lib/auth-api';
import { ModalShell } from '@/components/ui';
import './admin-workspace.css';

type User = { id: string; email: string; is_suspended: boolean; deleted_at: string | null };
type Counts = { user_id: string; transaction_count: number; category_count: number };

export function AdminWorkspace({ userId }: { userId: string }) {
  const [users, setUsers] = useState<User[]>([]);
  const [counts, setCounts] = useState<Counts[]>([]);
  const [view, setView] = useState<'users' | 'analysis'>('users');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState<User | null>(null);
  const [confirmation, setConfirmation] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [people, usage] = await Promise.all([
        supabase.rpc('list_platform_users'), supabase.rpc('list_platform_user_counts'),
      ]);
      if (people.error || usage.error) throw new Error('Could not load administrator records. Please try again.');
      setUsers((people.data as User[]).filter((person) => !person.deleted_at));
      setCounts(usage.data as Counts[]);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load administrator records.');
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function updateUser(person: User, remove: boolean) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = remove
        ? await supabase.rpc('delete_platform_user', { p_user_id: person.id })
        : await supabase.rpc('set_platform_user_suspension', { p_user_id: person.id, p_suspended: !person.is_suspended });
      if (result.error) throw new Error('Could not update this user. Please try again.');
      setDeleting(null);
      setConfirmation('');
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not update this user.');
    } finally { setBusy(false); }
  }

  return <main className="admin-workspace">
    <header className="section-heading"><div><div className="eyebrow">Administration</div><h1>{view === 'users' ? 'Users' : 'Analysis'}</h1></div>
      <button className="secondary-button" onClick={() => void signOut()}>Sign out</button></header>
    <nav className="admin-tabs" aria-label="Administrator navigation">
      <button className="secondary-button" aria-current={view === 'users' ? 'page' : undefined} onClick={() => setView('users')}>Users</button>
      <button className="secondary-button" aria-current={view === 'analysis' ? 'page' : undefined} onClick={() => setView('analysis')}>Analysis</button>
      <button className="secondary-button" disabled={loading || busy} onClick={() => void load()}>Refresh</button>
    </nav>
    {error && <p role="alert">{error}</p>}
    {loading ? <p role="status">Loading users</p> : !error && <section className="panel admin-records">
      {view === 'analysis' && <div className="admin-totals">
        <article><span>Transactions</span><strong>{counts.reduce((total, entry) => total + Number(entry.transaction_count), 0).toLocaleString()}</strong></article>
        <article><span>Categories</span><strong>{counts.reduce((total, entry) => total + Number(entry.category_count), 0).toLocaleString()}</strong></article>
      </div>}
      {users.map((person) => {
        const usage = counts.find((entry) => entry.user_id === person.id);
        return <article className="admin-user-row" key={person.id}>
          <div><strong>{person.email}</strong><p>{person.id === userId ? 'Your administrator account' : person.is_suspended ? 'Suspended' : 'Active'}</p></div>
          {view === 'analysis' ? <div className="admin-user-counts"><span>Transactions <strong>{Number(usage?.transaction_count ?? 0).toLocaleString()}</strong></span><span>Categories <strong>{Number(usage?.category_count ?? 0).toLocaleString()}</strong></span></div>
            : person.id !== userId && <div className="admin-user-counts">
              <button className="secondary-button" disabled={busy} onClick={() => void updateUser(person, false)}>{person.is_suspended ? 'Reactivate' : 'Suspend'}</button>
              <button className="secondary-button" disabled={busy} onClick={() => { setDeleting(person); setConfirmation(''); }}>Delete</button>
            </div>}
        </article>;
      })}
    </section>}
    {deleting && <ModalShell eyebrow="User management" title="Delete user" labelId="delete-user-title" onClose={() => { if (!busy) setDeleting(null); }}>
      <p>Deleting {deleting.email} permanently removes their account and saved data. Enter their email to confirm.</p>
      <label className="field">Email address<input type="email" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></label>
      <button className="primary-button" disabled={busy || confirmation.trim().toLowerCase() !== deleting.email.toLowerCase()} onClick={() => void updateUser(deleting, true)}>{busy ? 'Deleting' : 'Delete user permanently'}</button>
    </ModalShell>}
  </main>;
}
