import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { signOut } from '@/lib/auth-api';
import { BarChart3, CheckCircle2, Folder, IndianRupee, KeyRound, LogOut, PauseCircle, RefreshCw, ShieldCheck, Trash2, Users } from 'lucide-react';
import { AdminPasswordResets } from '@/components/admin-password-resets';
import { Metric, ModalShell } from '@/components/ui';
import './admin-workspace.css';

type User = { id: string; email: string; is_suspended: boolean; deleted_at: string | null };
type Counts = {
  user_id: string;
  transaction_count: number;
  category_count: number;
  last_login_at?: string | null;
};

const sessionDate = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
});

function SessionTime({ value }: { value?: string | null }) {
  if (value === undefined) return <span>Not available</span>;
  return value ? <time dateTime={value}>{sessionDate.format(new Date(value))} IST</time> : <span>Not recorded</span>;
}

export function AdminWorkspace({ userId }: { userId: string }) {
  const [users, setUsers] = useState<User[]>([]);
  const [counts, setCounts] = useState<Counts[]>([]);
  const [habitCounts,setHabitCounts]=useState<{user_id:string;habit_count:number}[]|null>(null);
  const [view, setView] = useState<'users' | 'analysis' | 'password-resets'>('users');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState<User | null>(null);
  const [confirmation, setConfirmation] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [people, usage, habitUsage] = await Promise.all([
        supabase.rpc('list_platform_users'), supabase.rpc('list_platform_user_counts'),
        supabase.schema('habit_tracker').rpc('platform_habit_counts'),
      ]);
      if (people.error || usage.error) throw new Error('Could not load administrator records. Please try again.');
      setUsers((people.data as User[]).filter((person) => !person.deleted_at));
      setCounts(usage.data as Counts[]);
      setHabitCounts(habitUsage.error ? null : habitUsage.data ?? []);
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

  const activeUsers = users.filter((person) => !person.is_suspended).length;

  return <div className="app-shell admin-shell">
    <aside className="sidebar admin-sidebar">
      <div className="sidebar-top">
        <div className="sidebar-brand"><span className="brand-mark"><IndianRupee size={19} /></span><div className="brand-text"><strong>Personal Financing</strong><small>Administration</small></div></div>
        <div className="nav-group"><span className="nav-label">Workspace</span>
          <nav aria-label="Administrator navigation">
            <button className={`side-link ${view === 'users' ? 'active' : ''}`} aria-current={view === 'users' ? 'page' : undefined} onClick={() => setView('users')}><Users size={17} />Users</button>
            <button className={`side-link ${view === 'analysis' ? 'active' : ''}`} aria-current={view === 'analysis' ? 'page' : undefined} onClick={() => setView('analysis')}><BarChart3 size={17} />Analysis</button>
            <button className={`side-link ${view === 'password-resets' ? 'active' : ''}`} aria-current={view === 'password-resets' ? 'page' : undefined}
              onClick={() => setView('password-resets')}><KeyRound size={17} />Password reset requests</button>
          </nav>
        </div>
      </div>
      <div className="sidebar-bottom"><div className="admin-role"><ShieldCheck size={17} /><span>Administrator</span></div><button className="side-link" onClick={() => void signOut()}><LogOut size={17} />Sign out</button></div>
    </aside>
    <main className="main-content admin-workspace">
    {view === 'password-resets' ? <AdminPasswordResets /> : <>
    <header className="topbar"><div><div className="eyebrow">Administration</div><h1>{view === 'users' ? 'Users' : 'Analysis'}</h1></div>
      <button className="secondary-button" disabled={loading || busy} onClick={() => void load()}><RefreshCw size={15} className={loading ? 'auth-spin' : ''} />Refresh</button></header>
    {error && <p className="admin-error" role="alert">{error}</p>}
    {loading ? <div className="surface-card admin-loading" role="status"><RefreshCw size={18} className="auth-spin" />Loading users</div> : !error && <>
      <div className={`metrics-grid ${view === 'analysis' ? 'two' : 'admin-user-metrics'}`}>
        {view === 'analysis' ? <>
          <Metric label="Transactions" value={counts.reduce((total, entry) => total + Number(entry.transaction_count), 0).toLocaleString()} foot="Across user accounts" icon={<BarChart3 size={17} />} />
          <Metric label="Categories" value={counts.reduce((total, entry) => total + Number(entry.category_count), 0).toLocaleString()} foot="Across user accounts" icon={<Folder size={17} />} />
          <Metric label="Habits" value={habitCounts ? habitCounts.reduce((sum,row)=>sum+Number(row.habit_count),0).toLocaleString() : 'Unavailable'} foot="Counts only, including archives" icon={<CheckCircle2 size={17}/>}/>
        </> : <>
          <Metric label="Total users" value={users.length.toLocaleString()} foot="Registered accounts" icon={<Users size={17} />} />
          <Metric label="Active users" value={activeUsers.toLocaleString()} foot="Accounts with access" icon={<CheckCircle2 size={17} />} />
          <Metric label="Suspended users" value={(users.length - activeUsers).toLocaleString()} foot="Accounts with access paused" icon={<PauseCircle size={17} />} />
        </>}
      </div>
      <section className="surface-card admin-records" aria-labelledby="admin-records-title">
        <div className="section-heading"><div><h2 id="admin-records-title">{view === 'users' ? 'User management' : 'Usage by user'}</h2><p>{view === 'users' ? 'Manage account access and registered users.' : 'Record counts and login activity for each account.'}</p></div></div>
        <div className="admin-list-head" aria-hidden="true"><span>User</span><span>{view === 'users' ? 'Manage access' : 'Record counts'}</span></div>
      {users.map((person) => {
        const usage = counts.find((entry) => entry.user_id === person.id);
        return <article className="admin-user-row" key={person.id}>
          <div className="admin-user-identity"><span className="admin-user-avatar" aria-hidden="true">{person.email.charAt(0).toUpperCase()}</span><div><strong>{person.email}</strong><p><span className={`admin-user-status ${person.is_suspended ? 'is-suspended' : ''}`}>{person.is_suspended ? 'Suspended' : 'Active'}</span>{person.id === userId && <span className="admin-self-label">Your administrator account</span>}</p>
            {view === 'analysis' && <dl className="admin-session-info">
              <div><dt>Last login</dt><dd><SessionTime value={usage?.last_login_at} /></dd></div>
            </dl>}
          </div></div>
          {view === 'analysis' ? <div className="admin-user-counts"><span>Transactions <strong>{Number(usage?.transaction_count ?? 0).toLocaleString()}</strong></span><span>Categories <strong>{Number(usage?.category_count ?? 0).toLocaleString()}</strong></span><span>Habits <strong>{habitCounts ? Number(habitCounts.find(row=>row.user_id===person.id)?.habit_count ?? 0).toLocaleString() : 'Unavailable'}</strong></span></div>
            : person.id !== userId && <div className="admin-user-counts">
              <button className="secondary-button" disabled={busy} onClick={() => void updateUser(person, false)}>{person.is_suspended ? <CheckCircle2 size={15} /> : <PauseCircle size={15} />}{person.is_suspended ? 'Reactivate' : 'Suspend'}</button>
              <button className="secondary-button admin-delete-button" disabled={busy} onClick={() => { setDeleting(person); setConfirmation(''); }}><Trash2 size={15} />Delete</button>
            </div>}
        </article>;
      })}
      {users.length === 0 && <p className="admin-empty">No registered users to display.</p>}
    </section></>}
    {deleting && <ModalShell className="admin-delete-modal" eyebrow="User management" title="Delete user" labelId="delete-user-title" onClose={() => { if (!busy) setDeleting(null); }}>
      <p>Deleting {deleting.email} permanently removes their account and saved data. Enter their email to confirm.</p>
      <label className="field">Email address<input type="email" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></label>
      <div className="admin-modal-actions"><button className="secondary-button" disabled={busy} onClick={() => setDeleting(null)}>Cancel</button><button className="primary-button admin-confirm-delete" disabled={busy || confirmation.trim().toLowerCase() !== deleting.email.toLowerCase()} onClick={() => void updateUser(deleting, true)}>{busy ? 'Deleting' : 'Delete user permanently'}</button></div>
    </ModalShell>}
    </>}
  </main></div>;
}
