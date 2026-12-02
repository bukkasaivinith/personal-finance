import { useCallback, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Activity, ArrowDownLeft, ArrowLeft, ArrowLeftRight, ArrowUpRight, ChartNoAxesCombined, Check, ChevronRight, Eye, EyeOff, History, Home, ListChecks, LogOut, ShieldCheck, Wallet } from 'lucide-react';
import { DatePicker } from '@/components/date-picker';
import { FinanceAccessCode } from '@/components/finance-access-code';
import { RupeeInput } from '@/components/rupee-input';
import { Select } from '@/components/select';
import { signOut } from '@/lib/auth-api';
import { insertTransaction, updateTransaction } from '@/lib/finance-api';
import { loadFinancePage, useFinanceReport } from '@/lib/finance-reports';
import { categoriesFor, currentTimeKey, formatDate, formatMoney, isUsable, parseAmount, signedBalance, todayKey, type Transaction, type TransactionKind } from '@/lib/finance';
import { useFinanceData } from '@/lib/use-finance-data';
import { useCurrentFinanceProfile } from '@/lib/current-finance-profile';
import { isFinancePhoneApp } from '@/lib/phone-runtime';
import { mobilePath, viewPaths } from '@/lib/navigation';
import { loadSavingsEntries } from '@/lib/savings-api';
import { supabase } from '@/lib/supabase';
import { publicApiError } from '@/lib/public-api-error';
import './mobile-app.css';

const transactionChoices = [
  { value: 'expense', label: 'Expense', icon: ArrowUpRight },
  { value: 'income', label: 'Income', icon: ArrowDownLeft },
  { value: 'transfer', label: 'Transfer', icon: ArrowLeftRight },
] as const;

const phoneTabs = [
  { view: 'entry', label: 'Personal Finance', icon: Wallet },
  { view: 'investments', label: 'Investments', icon: ChartNoAxesCombined, href: viewPaths.investments + '?entry=new', action: 'Add investment' },
  { view: 'habits', label: 'Habits', icon: ListChecks, href: viewPaths['habit-updates'], action: 'Log habits' },
  { view: 'athlete', label: 'Athlete Hub', icon: Activity, href: viewPaths.athlete + '?entry=new', action: 'Add activity' },
] as const;
type PhoneTab = typeof phoneTabs[number]['view'];
type PhoneView = PhoneTab | 'balances' | 'recent' | 'access';

function byRecency<T extends { id: string }>(options: T[], recentIds: (string | null)[]) {
  const order = [...new Set(recentIds)];
  return [...options].sort((first, second) => {
    const a = order.indexOf(first.id);
    const b = order.indexOf(second.id);
    return (a < 0 ? order.length : a) - (b < 0 ? order.length : b);
  });
}

function BalanceScreen({ owner, onAccount }: { owner: string; onAccount: (id: string) => void }) {
  const finance = useFinanceData(owner, 'ledger');
  const [hidden, setHidden] = useState(false);
  const [saving, setSaving] = useState(false);
  const [updateError, setUpdateError] = useState('');
  const [overrides, setOverrides] = useState<BalancePreferences>();
  const balancesRequest = useCallback(() => loadSavingsEntries(owner), [owner]);
  const savings = useFinanceReport(balancesRequest);
  const preferences = useFinanceReport(loadBalancePreferences);
  const allAccounts = (finance.data?.accounts ?? []).filter(isUsable).map((account) => ({
    id: account.id, name: account.name, amount: signedBalance(account, finance.data?.transactions ?? []),
    kind: account.isLiability ? 'Credit account' : 'Account', entry: true,
  })).concat((savings.data ?? []).map((saving) => ({
    id: saving.id, name: saving.name, amount: saving.balance, kind: 'Savings', entry: false,
  })));
  const settings = overrides ?? preferences.data;
  const selected = settings?.accounts ?? null;
  const visible = selected === null ? allAccounts : allAccounts.filter((account) => selected.includes(account.id));
  const total = visible.reduce((sum, account) => sum + Math.round(account.amount * 100), 0) / 100;
  const errors = finance.loadError || savings.error || preferences.error;

  async function changePreferences(next: BalancePreferences) {
    setUpdateError('');
    setSaving(true);
    setOverrides(next);
    try { setOverrides(await loadBalancePreferences(undefined, next)); }
    catch (caught) {
      setOverrides(settings);
      setUpdateError(caught instanceof Error ? caught.message : 'Could not save balance preferences.');
    }
    finally { setSaving(false); }
  }

  if (errors) return <p role="alert" className="form-error">{errors}</p>;
  if (!settings || !finance.data || !savings.data) return <p role="status" className="card-note">Loading balances…</p>;
  return <>
    <section className="phone-total">
      <div><span>Total balance</span><strong>{hidden ? '••••••' : formatMoney(total)}</strong></div>
      <button className="phone-icon" type="button" aria-label={hidden ? 'Show balances' : 'Hide balances'} onClick={() => setHidden(!hidden)}>{hidden ? <EyeOff size={19} /> : <Eye size={19} />}</button>
    </section>
    <fieldset className="phone-balance-controls" disabled={saving}>
      <legend className="sr-only">Balance display</legend>
      <div className="phone-segments" aria-label="Accounts to show">
        <button type="button" aria-pressed={selected === null} onClick={() => void changePreferences({ ...settings, accounts: null })}>All accounts</button>
        <button type="button" aria-pressed={selected !== null} onClick={() => void changePreferences({ ...settings, accounts: selected ?? allAccounts.map(({ id }) => id) })}>Selected</button>
      </div>
      <div className="phone-segments" aria-label="Balance layout">
        <button type="button" aria-pressed={settings.layout === 'list'} onClick={() => void changePreferences({ ...settings, layout: 'list' })}>List</button>
        <button type="button" aria-pressed={settings.layout === 'cards'} onClick={() => void changePreferences({ ...settings, layout: 'cards' })}>Cards</button>
      </div>
      {selected !== null ? <details className="phone-account-filter"><summary>Choose accounts</summary>
        {allAccounts.map(({ id, name }) => <label key={id}><input type="checkbox" checked={selected.includes(id)} onChange={(event) => {
          void changePreferences({ ...settings, accounts: event.target.checked ? [...selected, id] : selected.filter((account) => account !== id) });
        }} />{name}</label>)}
      </details> : null}
    </fieldset>
    {updateError ? <p className="form-error" role="alert">{updateError}</p> : null}
    {visible.length === 0 ? <p className="card-note">{allAccounts.length ? 'Choose accounts to show their balances.' : 'Add an account on the website to see its balance here.'}</p>
      : <div className={'phone-balance-items ' + settings.layout}>{visible.map(({ id, name, amount, kind, entry }) => {
        const content = <><span><b>{name}</b><small>{kind}</small></span><strong>{hidden ? '••••' : formatMoney(amount)}</strong></>;
        return entry
          ? <button key={id} className="phone-balance-item" type="button" onClick={() => onAccount(id)}>{content}<ChevronRight size={17} /></button>
          : <div key={id} className="phone-balance-item">{content}</div>;
      })}</div>}
  </>;
}

type BalancePreferences = { layout: 'list' | 'cards'; accounts: string[] | null };

async function loadBalancePreferences(signal?: AbortSignal, next?: BalancePreferences): Promise<BalancePreferences> {
  let request = supabase.rpc('finance_phone_balance_preferences', next ? { p_layout: next.layout, p_accounts: next.accounts } : {});
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) throw publicApiError(error, 'Could not load balance preferences.');
  return data as BalancePreferences;
}

export function MobileApp() {
  const [params, setParams] = useSearchParams();
  const requestedView = params.get('view');
  const auxiliary = requestedView === 'balances' || requestedView === 'recent' || requestedView === 'access' ? requestedView : null;
  const activeTab = phoneTabs.find((tab) => tab.view === requestedView) ?? phoneTabs[0];
  const view: PhoneView = auxiliary ?? activeTab.view;
  const open = (next: PhoneView) => setParams(next === 'entry' ? {} : { view: next });
  const owner = useCurrentFinanceProfile()?.id ?? null;
  const finance = useFinanceData(view === 'entry' ? owner : null, 'forms');
  const [kind, setKind] = useState<TransactionKind>('expense');
  const [amount, setAmount] = useState('');
  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [toAccountId, setToAccountId] = useState('');
  const [date, setDate] = useState(todayKey);
  const [time, setTime] = useState(currentTimeKey);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const pendingInsert = useRef<{ draft: string; id: string }>();
  const [revision, setRevision] = useState(0);
  const recentRequest = useMemo(() => owner ? async (signal: AbortSignal) => {
    const result = await loadFinancePage({}, 0, signal, { limit: 20, totals: false });
    return result.rows.filter((row): row is Transaction => row.kind !== 'savings' && row.source === 'manual');
  } : null, [owner]);
  const recent = useFinanceReport(recentRequest, revision);
  const accounts = byRecency((finance.data?.accounts ?? []).filter(isUsable), recent.data?.flatMap((row) => [row.accountId, row.toAccountId]) ?? []);
  const selectedType = finance.data?.standardTypes.find((type) => type.kind === kind);
  const categories = selectedType
    ? byRecency(categoriesFor((finance.data?.categories ?? []).filter(isUsable), selectedType.id), recent.data?.filter((row) => row.kind === kind).map((row) => row.categoryId) ?? []) : [];

  function resetEntry(account = '') {
    pendingInsert.current = undefined;
    setEditingId(null);
    setKind('expense');
    setAmount('');
    setName('');
    setAccountId(account);
    setCategoryId('');
    setToAccountId('');
    setDate(todayKey());
    setTime(currentTimeKey());
    setError('');
    setSaved(false);
  }

  function editEntry(row: Transaction) {
    setEditingId(row.id);
    setKind(row.kind);
    setAmount(String(row.amount));
    setName(row.name);
    setAccountId(row.accountId);
    setToAccountId(row.toAccountId ?? '');
    setCategoryId(row.categoryId ?? '');
    setDate(row.date);
    setTime(row.time?.slice(0, 5) ?? '');
    setSaved(false);
    setError('');
    open('entry');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current || !owner) return;
    const value = parseAmount(amount);
    const account = accounts.find(({ id }) => id === accountId);
    if (!account) return setError('Choose an account.');
    if (!selectedType) return setError('Your transaction types are unavailable.');
    if (kind === 'transfer' && (toAccountId === accountId || !accounts.some(({ id }) => id === toAccountId))) return setError('Choose a different destination account.');
    if (kind !== 'transfer' && !categories.some(({ id }) => id === categoryId)) return setError('Choose a category.');
    if (!name.trim()) return setError('Add a description.');
    if (!Number.isFinite(value) || value <= 0) return setError('Enter an amount greater than zero.');

    savingRef.current = true;
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const draft = {
        name: name.trim(), typeId: selectedType.id, categoryId: kind === 'transfer' ? null : categoryId,
        amount: value, date, time: time || null, accountId, toAccountId: kind === 'transfer' ? toAccountId : null,
      };
      if (editingId) await updateTransaction(editingId, draft);
      else {
        const serialized = JSON.stringify(draft);
        if (pendingInsert.current?.draft !== serialized) pendingInsert.current = { draft: serialized, id: crypto.randomUUID() };
        await insertTransaction(draft, owner, pendingInsert.current.id);
      }
      resetEntry();
      setRevision((current) => current + 1);
      setSaved(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The transaction could not be saved.');
    } finally {
      setSaving(false);
      savingRef.current = false;
    }
  }

  const title = view === 'entry' ? editingId ? 'Edit transaction' : 'New Transaction'
    : view === 'balances' ? 'Account balances' : view === 'recent' ? 'Recent entries' : view === 'access' ? 'Access codes' : activeTab.label;

  return <div className="phone-workspace">
    <main className="phone-content">
      <header className="phone-header">
        <Link className="phone-brand" to={mobilePath}><span className="brand-mark" aria-hidden="true">₹</span><b>Personal Financing</b></Link>
        <div className="phone-header-actions">
          {!isFinancePhoneApp ? <Link className="phone-icon" to={viewPaths.overview} aria-label="Open dashboard"><Home size={17} /></Link> : null}
          {isFinancePhoneApp ? <button className="phone-icon" type="button" aria-label="Access codes" disabled={saving} onClick={() => open('access')}><ShieldCheck size={19} /></button> : null}
          <button className="phone-icon" type="button" aria-label="Sign out" disabled={saving} onClick={() => void signOut()}><LogOut size={17} /></button>
        </div>
      </header>
      {auxiliary ? <button className="phone-back text-button" type="button" onClick={() => open('entry')}><ArrowLeft size={17} /> Back to entry</button> : null}
      <div className="phone-title"><h1>{title}</h1>
        {view === 'entry' ? <button type="button" className="secondary-button" disabled={saving} onClick={() => open('balances')}><Wallet size={16} /> View balances</button> : null}
      </div>

      {view === 'entry' ? <>
        {finance.loadError ? <p className="form-error" role="alert">{finance.loadError} <button type="button" className="text-button" onClick={() => void finance.refresh()}>Try again</button></p>
          : !finance.data ? <p role="status" className="card-note">Loading your entry form…</p>
            : <form className="surface-card phone-entry-form" onSubmit={submit}>
              <fieldset disabled={saving}>
                <label className="phone-field">
                  <span>{kind === 'transfer' ? 'From account' : 'Account'}</span>
                  <Select value={accountId} onChange={(event) => {
                    setAccountId(event.target.value);
                    if (event.target.value === toAccountId) setToAccountId('');
                    setSaved(false);
                  }}>
                    <option value="">Choose an account</option>
                    {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
                  </Select>
                </label>

                <div className="phone-segments phone-kind" role="group" aria-label="Transaction type">
                  {transactionChoices.map(({ value, label, icon: Icon }) => <button key={value} type="button" aria-pressed={kind === value} onClick={() => {
                    if (value === kind) return;
                    setKind(value); setCategoryId(''); setToAccountId(''); setError(''); setSaved(false);
                  }}><Icon size={16} />{label}</button>)}
                </div>

                {kind === 'transfer' ? <label className="phone-field"><span>To account</span>
                  <Select value={toAccountId} onChange={(event) => setToAccountId(event.target.value)}>
                    <option value="">Choose destination</option>
                    {accounts.filter(({ id }) => id !== accountId).map(({ id, name: label }) => <option key={id} value={id}>{label}</option>)}
                  </Select>
                </label> : <label className="phone-field"><span>Category</span>
                  <Select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
                    <option value="">Choose a category</option>
                    {categories.map(({ id, name: label, emoji }) => <option key={id} value={id}>{emoji ? emoji + ' ' : ''}{label}</option>)}
                  </Select>
                </label>}

                <label className="phone-field"><span>Description</span><input maxLength={60} value={name} placeholder="e.g. Groceries" onChange={(event) => setName(event.target.value)} /></label>
                <details className="phone-date"><summary>Date and time <span>{formatDate(date)}{time ? ' · ' + time : ''}</span></summary>
                  <div><DatePicker label="Date" value={date} onChange={setDate} />
                    <label className="phone-field"><span>Time</span><input type="time" value={time} onChange={(event) => setTime(event.target.value)} /></label></div>
                </details>
                <label className="phone-field phone-amount"><span>Amount (₹)</span>
                  <RupeeInput value={amount} onValueChange={setAmount} placeholder="0.00" />
                </label>

                {error ? <p className="form-error" role="alert">{error}</p> : null}
                {saved ? <p className="phone-confirmation" role="status"><Check size={16} /> Transaction saved</p> : null}
                <button className="primary-button phone-save" type="submit">{saving ? 'Saving…' : editingId ? 'Save changes' : 'Save Transaction'}</button>
                {editingId ? <button className="text-button" type="button" onClick={() => resetEntry()}>Cancel edit</button> : null}
              </fieldset>
            </form>}
        <button className="secondary-button phone-recent-link" type="button" disabled={saving} onClick={() => open('recent')}><History size={16} /> Recent entries</button>
      </> : null}

      {view === 'balances' && owner ? <BalanceScreen owner={owner} onAccount={(id) => { resetEntry(id); open('entry'); }} /> : null}

      {view === 'recent' ? <section className="surface-card phone-recent">
        {recent.error ? <p className="form-error" role="alert">{recent.error}</p>
          : !recent.data ? <p className="card-note" role="status">Loading recent entries…</p>
            : recent.data.length === 0 ? <p className="card-note">Your recent entries will appear here.</p>
              : recent.data.slice(0, 8).map((row) => <button className="phone-balance-item" type="button" key={row.id} onClick={() => editEntry(row)}>
                <span><b>{row.name}</b><small>{row.accountName} · {formatDate(row.date)}</small></span>
                <strong>{formatMoney(row.amount)}</strong><ChevronRight size={17} />
              </button>)}
      </section> : null}

      {view === 'access' && isFinancePhoneApp ? <section className="surface-card"><p className="card-note">Generate a one-time code to approve a new browser. Your phone will stay signed in.</p>
        <FinanceAccessCode purpose="browser" /></section> : null}

      {'href' in activeTab ? <section className="surface-card phone-shortcut"><Link className="primary-button" to={activeTab.href}>{activeTab.action}<ChevronRight size={16} /></Link></section> : null}
    </main>

    <nav className="phone-tabbar" aria-label="Phone app">
      {phoneTabs.map(({ view: tab, label, icon: Icon }) => <button key={tab} type="button" aria-current={activeTab.view === tab ? 'page' : undefined}
        disabled={saving} onClick={() => open(tab)}><Icon size={19} /><span>{label}</span></button>)}
    </nav>
  </div>;
}
