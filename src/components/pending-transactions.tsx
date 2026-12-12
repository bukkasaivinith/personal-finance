import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDownLeft, ArrowUpRight, ChevronRight, Clock3, Pencil, Plus, Search, Trash2, Undo2 } from 'lucide-react';
import { Link } from 'react-router';
import { DatePicker } from '@/components/date-picker';
import { Select } from '@/components/select';
import { RupeeInput } from '@/components/rupee-input';
import { ModalShell, Metric } from '@/components/ui';
import { categoriesFor, formatDate, formatMoney, isUsable, parseAmount, todayKey,
  type Account, type CategoryOption, type StandardTransactionType } from '@/lib/finance';
import { useFinanceReport } from '@/lib/finance-reports';
import { deletePendingTransaction, loadPendingTransactions, recordPendingPayment, savePendingTransaction, undoPendingPayment,
  type PendingDirection, type PendingItem } from '@/lib/pending-api';
import { viewPaths } from '@/lib/navigation';
import './pending-transactions.css';

function PendingForm({ item, onSaved, onClose }: { item?: PendingItem; onSaved: () => Promise<void>; onClose: () => void }) {
  const [direction, setDirection] = useState<PendingDirection>(item?.direction ?? 'receive');
  const [person, setPerson] = useState(item?.person ?? '');
  const [description, setDescription] = useState(item?.description ?? '');
  const [amount, setAmount] = useState(item ? String(item.original_amount) : '');
  const [date, setDate] = useState(item?.recorded_on ?? todayKey());
  const [due, setDue] = useState(item?.due_on ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(crypto.randomUUID());
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = parseAmount(amount);
    if (!person.trim() || !description.trim() || !Number.isFinite(value) || value <= 0 || !date || (due && due < date))
      return setError('Enter a person, description, positive amount and valid dates.');
    setSaving(true); setError('');
    try {
      await savePendingTransaction({ direction, person: person.trim(), description: description.trim(), amount: value, recordedOn: date, dueOn: due || null }, item?.source_id ?? null, requestId.current);
      await onSaved();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not save this amount.'); setSaving(false); }
  }
  return <ModalShell eyebrow="Pending transactions" title={item ? 'Edit pending amount' : 'Add pending amount'} labelId="pending-form-title" onClose={onClose}>
    <form className="modal-form" onSubmit={(event) => void submit(event)}><fieldset disabled={saving} className="pending-form-fields">
      <div className="form-grid">
        <label className="full-field">Direction<Select value={direction} onChange={(event) => setDirection(event.target.value as PendingDirection)}>
          <option value="receive">Money to receive</option><option value="pay">Money to pay</option></Select></label>
        <label className="full-field">Person<input maxLength={80} value={person} onChange={(event) => setPerson(event.target.value)} placeholder="Who is the money with?" /></label>
        <label className="full-field">Description<input maxLength={60} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What is it for?" /></label>
        <label>Amount (₹)<RupeeInput value={amount} onValueChange={setAmount} placeholder="0" /></label>
        <DatePicker label="Recorded on" value={date} onChange={setDate} />
        <DatePicker label="Due date (optional)" value={due} min={date} onChange={setDue} clearable />
      </div><p className="form-hint">This tracks what is owed. An account transaction is created when you record a payment.</p>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
        <button type="submit" className="primary-button" disabled={saving}>{saving ? 'Saving…' : 'Save pending amount'}</button></div>
    </fieldset></form>
  </ModalShell>;
}

function PendingPayment({ item, accounts, categories, standardTypes, onSaved, onClose }: {
  item: PendingItem; accounts: Account[]; categories: CategoryOption[]; standardTypes: StandardTransactionType[];
  onSaved: () => Promise<void>; onClose: () => void;
}) {
  const [amount, setAmount] = useState(String(item.outstanding));
  const [date, setDate] = useState(todayKey());
  const [account, setAccount] = useState('');
  const [category, setCategory] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(crypto.randomUUID());
  const kind = item.direction === 'receive' ? 'income' : 'expense';
  const type = standardTypes.find((type) => type.kind === kind);
  const choices = type ? categoriesFor(categories.filter(isUsable), type.id) : [];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = parseAmount(amount);
    if (!Number.isFinite(value) || value <= 0 || value > item.outstanding || !date || !account || !category)
      return setError('Choose an account, category, date and an amount within the outstanding balance.');
    setSaving(true); setError('');
    try { await recordPendingPayment(item.source_id, requestId.current, value, date, account, category); await onSaved(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not record this payment.'); setSaving(false); }
  }
  return <ModalShell eyebrow={item.person} title={item.direction === 'receive' ? 'Record money received' : 'Record money paid'} labelId="pending-payment-title" onClose={onClose}>
    <p className="modal-description">{item.description} · {formatMoney(item.outstanding)} outstanding</p>
    <form className="modal-form" onSubmit={(event) => void submit(event)}><fieldset className="pending-form-fields" disabled={saving}>
      <div className="form-grid"><label>Amount (₹)<RupeeInput value={amount} onValueChange={setAmount} /></label><DatePicker label="Payment date" value={date} min={item.recorded_on ?? undefined} onChange={setDate} />
        <label className="full-field">Account<Select value={account} onChange={(event) => setAccount(event.target.value)}><option value="">Choose account</option>
          {accounts.filter(isUsable).map((account) => <option value={account.id} key={account.id}>{account.name}</option>)}</Select></label>
        <label className="full-field">Category<Select value={category} onChange={(event) => setCategory(event.target.value)}><option value="">Choose category</option>
          {choices.map((category) => <option value={category.id} key={category.id}>{category.name}</option>)}</Select></label></div>
      <p className="form-hint">Saves an {kind === 'income' ? 'Income' : 'Expense'} transaction in the selected account and reduces this pending amount.</p>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><button className="secondary-button" type="button" onClick={onClose} disabled={saving}>Cancel</button>
        <button className="primary-button" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Record payment'}</button></div>
    </fieldset></form>
  </ModalShell>;
}

export function PendingTransactions({ accounts, categories, standardTypes, onChanged }: {
  accounts: Account[]; categories: CategoryOption[]; standardTypes: StandardTransactionType[]; onChanged: () => Promise<void>;
}) {
  const [direction, setDirection] = useState<'all' | PendingDirection>('all');
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(0);
  const [includeSettled, setIncludeSettled] = useState(false);
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<PendingItem | 'new' | null>(null);
  const [paying, setPaying] = useState<PendingItem | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { const timer = window.setTimeout(() => { setTerm(search.trim()); setPage(0); }, 200); return () => window.clearTimeout(timer); }, [search]);
  const request = useCallback((signal: AbortSignal) => loadPendingTransactions(direction, term, page * 50, includeSettled, signal), [direction, term, page, includeSettled]);
  const { data, error: loadError, loading } = useFinanceReport(request, revision);
  async function changed() { setEditing(null); setPaying(null); setRevision((value) => value + 1); await onChanged(); }
  async function remove(item: PendingItem) {
    if (!window.confirm(`Delete the pending amount for ${item.person}?`)) return;
    setError('');
    try { await deletePendingTransaction(item.source_id); await changed(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not delete this amount.'); }
  }
  async function undo(id: string) {
    if (!window.confirm('Undo this payment? Its linked account transaction will be removed and the pending balance restored.')) return;
    setError('');
    try { await undoPendingPayment(id); await changed(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not undo the payment.'); }
  }
  return <div className="pending-page">
    <div className="pending-heading"><div><h2>Money still to settle</h2><p>Split bills, IPO repayments and other amounts you track.</p></div>
      <button className="primary-button" type="button" onClick={() => setEditing('new')}><Plus size={16} /> Add pending amount</button></div>
    <div className="metrics-grid pending-metrics">
      <Metric label="To receive" value={data ? formatMoney(data.receive) : '—'} foot="Outstanding in this view" icon={<ArrowDownLeft size={17} />} />
      <Metric label="To pay" value={data ? formatMoney(data.pay) : '—'} foot="Outstanding in this view" icon={<ArrowUpRight size={17} />} />
      <Metric label="Entries" value={data ? String(data.total) : '—'} foot={includeSettled ? 'Includes settled manual entries' : 'Pending in this view'} icon={<Clock3 size={17} />} />
    </div>
    <section className="surface-card pending-list">
      <div className="pending-toolbar"><div className="analytics-tabs" role="group" aria-label="Pending direction">
        {([['all','All'],['receive','To receive'],['pay','To pay']] as const).map(([value,label]) => <button key={value} type="button" className={value === direction ? 'active' : ''}
          aria-pressed={value === direction} onClick={() => { setDirection(value); setPage(0); }}>{label}</button>)}</div>
        <label className="search-field"><Search size={16} /><input type="search" aria-label="Search pending transactions" placeholder="Search people or descriptions" value={search} onChange={(event) => setSearch(event.target.value)} /></label></div>
      <label className="recognition-check pending-history-toggle"><input type="checkbox" checked={includeSettled} onChange={(event) => { setIncludeSettled(event.target.checked); setPage(0); }} /> Include settled manual entries</label>
      {error || loadError ? <p className="form-error" role="alert">{error || loadError}</p> : null}
      {loading ? <p className="card-note" role="status">Loading pending transactions…</p> : null}
      {data?.rows.length === 0 ? <div className="pending-empty"><Clock3 size={25} /><h3>Nothing pending here</h3><p>New outstanding amounts will appear in this view.</p></div> : null}
      <div className="pending-rows">{data?.rows.map((item) => <article className="pending-row" key={item.id}>
        <span className={`pending-direction ${item.direction}`} aria-label={item.direction === 'receive' ? 'Money to receive' : 'Money to pay'}>{item.direction === 'receive' ? <ArrowDownLeft size={19} /> : <ArrowUpRight size={19} />}</span>
        <div className="pending-person"><strong>{item.person}</strong><p>{item.description}</p><small><span>{item.source === 'split' ? 'Split bill' : item.source === 'ipo' ? 'IPO' : 'Manual'}</span>
          {item.recorded_on ? `Since ${formatDate(item.recorded_on)}` : 'Date unavailable'}{item.due_on ? ` · Due ${formatDate(item.due_on)}` : ''}</small></div>
        <div className="pending-amount"><strong>{formatMoney(item.outstanding)}</strong><small>{item.outstanding === 0 ? 'Settled' : item.direction === 'receive' ? 'To receive' : 'To pay'}</small></div>
        <div className="pending-row-actions">{item.source !== 'manual' ? <Link className="secondary-button" to={item.source === 'split' ? viewPaths.splits : viewPaths['ipo-portfolio']}>Manage {item.source === 'split' ? 'split' : 'IPO'} <ChevronRight size={14} /></Link>
          : <>{item.outstanding > 0 ? <button className="secondary-button" type="button" onClick={() => setPaying(item)}>Record payment</button> : null}
            <button className="ghost-button" type="button" aria-label={`Edit pending amount for ${item.person}`} disabled={item.payments.length > 0} title={item.payments.length ? 'Undo payments before editing' : undefined} onClick={() => setEditing(item)}><Pencil size={15} /></button>
            <button className="ghost-button danger" type="button" aria-label={`Delete pending amount for ${item.person}`} disabled={item.payments.length > 0} title={item.payments.length ? 'Undo payments before deleting' : undefined} onClick={() => void remove(item)}><Trash2 size={15} /></button></>}</div>
        {item.payments.length > 0 ? <details className="pending-payment-history"><summary>Payment history ({item.payments.length})</summary>
          {item.payments.map((payment) => <div key={payment.id}><span>{formatDate(payment.paid_on)}</span><strong>{formatMoney(payment.amount)}</strong>
            <button className="text-button" type="button" aria-label={`Undo payment ${formatMoney(payment.amount)}`} onClick={() => void undo(payment.id)}><Undo2 size={13} /> Undo</button></div>)}</details> : null}
      </article>)}</div>
      {data && data.total > 50 ? <div className="table-pagination"><span>Showing {page * 50 + 1}–{page * 50 + data.rows.length} of {data.total}</span><div>
        <button className="secondary-button" type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
        <button className="secondary-button" type="button" disabled={(page + 1) * 50 >= data.total} onClick={() => setPage(page + 1)}>Next</button></div></div> : null}
    </section>
    {editing ? <PendingForm item={editing === 'new' ? undefined : editing} onSaved={changed} onClose={() => setEditing(null)} /> : null}
    {paying ? <PendingPayment item={paying} accounts={accounts} categories={categories} standardTypes={standardTypes} onSaved={changed} onClose={() => setPaying(null)} /> : null}
  </div>;
}
