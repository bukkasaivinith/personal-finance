import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDownLeft, ArrowUpRight, ChevronRight, Clock3, Pencil, Plus, Search, Trash2, Undo2 } from 'lucide-react';
import { Link } from 'react-router';
import { DatePicker } from '@/components/date-picker';
import { Select } from '@/components/select';
import { RupeeInput } from '@/components/rupee-input';
import { ModalShell, Metric } from '@/components/ui';
import { categoriesFor, formatDate, formatMoney, formatTime, isUsable, parseAmount, todayKey,
  type Account, type CategoryOption, type StandardTransactionType } from '@/lib/finance';
import { useFinanceReport } from '@/lib/finance-reports';
import { useCurrentFinanceProfile } from '@/lib/current-finance-profile';
import { loadSplitBill } from '@/lib/split-api';
import { deletePendingTransaction, loadPendingPeople, recordPendingPayment, recordPendingPersonPayment, savePendingTransaction, undoPendingPayment,
  type PendingDirection, type PendingItem, type PendingPerson } from '@/lib/pending-api';
import { splitBillPath, viewPaths } from '@/lib/navigation';
import './pending-transactions.css';

function PendingDetails({ item, accounts, onClose, onPayment }: {
  item: PendingItem; accounts: Account[]; onClose: () => void; onPayment: () => void;
}) {
  const ownerId = useCurrentFinanceProfile()?.id;
  const request = useCallback((signal: AbortSignal) => loadSplitBill(item.source_id, ownerId ?? '', signal), [item.source_id, ownerId]);
  const split = useFinanceReport(item.source === 'split' && ownerId ? request : null);
  const bill = split.data;
  const participantId = item.id.slice('split:'.length);
  const payments = item.source === 'split' ? (bill?.payments ?? [])
    .filter((payment) => bill?.payer === 'friend' || payment.participantId === participantId)
    .map((payment) => ({ id: payment.id, amount: payment.amount, paid_on: payment.paidOn, time: payment.paidTime, waived: payment.kind === 'waiver',
      account: accounts.find((account) => account.id === payment.accountId)?.name }))
    : item.payments.map((payment) => ({ ...payment, account: undefined, time: null, waived: false }));
  const waived = payments.filter((payment) => payment.waived).reduce((sum, payment) => sum + Math.round(payment.amount * 100), 0) / 100;
  const received = Math.round((item.original_amount - item.outstanding - waived) * 100) / 100;
  const context = item.source === 'split'
    ? item.direction === 'receive' ? `${item.person} owes you their share of “${item.description}”, which you paid.`
      : `You owe ${item.person} your share of “${item.description}”.`
    : item.source === 'ipo' ? `Money due from ${item.person} after the result of “${item.description}” was recorded.`
      : item.direction === 'receive' ? `${item.person} owes you money for “${item.description}”.` : `You owe ${item.person} money for “${item.description}”.`;
  return <ModalShell eyebrow={item.source === 'split' ? 'Split bill' : item.source === 'ipo' ? 'IPO repayment' : 'Manual pending amount'}
    title="Pending transaction details" labelId="pending-details-title" onClose={onClose} className="pending-details">
    <div className="pending-details-heading"><h3>{item.person}</h3><p>{item.description}</p></div>
    <p className="pending-context">{context}</p>
    <dl className="pending-facts">
      <div><dt>{item.source === 'ipo' ? 'Result recorded on' : item.source === 'split' ? 'Bill date' : 'Recorded on'}</dt><dd>{item.recorded_on ? formatDate(item.recorded_on) : 'Date unavailable'}</dd></div>
      {item.due_on ? <div><dt>Due date</dt><dd>{formatDate(item.due_on)}</dd></div> : null}
      <div><dt>Original amount</dt><dd>{formatMoney(item.original_amount)}</dd></div>
      <div><dt>{item.direction === 'receive' ? 'Received' : 'Paid'}</dt><dd>{item.source === 'split' && !bill ? '—' : formatMoney(received)}</dd></div>
      {waived > 0 ? <div><dt>Waived</dt><dd>{formatMoney(waived)}</dd></div> : null}
      <div className="pending-facts-total"><dt>{item.outstanding === 0 ? 'Settled' : item.direction === 'receive' ? 'Still to receive' : 'Still to pay'}</dt><dd>{formatMoney(item.outstanding)}</dd></div>
      {bill ? <><div><dt>Full bill</dt><dd>{formatMoney(bill.total)}</dd></div>
        <div><dt>{bill.payer === 'me' ? 'Paid from' : 'Paid by'}</dt><dd>{bill.payer === 'me' ? accounts.find((account) => account.id === bill.accountId)?.name ?? 'Account' : bill.payerName}</dd></div></> : null}
    </dl>
    {split.loading ? <p className="card-note" role="status">Loading related split details…</p> : null}
    {split.error ? <p className="form-error" role="alert">{split.error}</p> : null}
    <section className="pending-details-history"><h3>{item.source === 'split' ? 'Payment & waiver history' : 'Payment history'}</h3>
      {payments.length ? payments.map((payment) => <div key={payment.id}><span>{payment.waived ? 'Waived · ' : ''}{formatDate(payment.paid_on)}{payment.time ? ` · ${formatTime(payment.time)}` : ''}{payment.account ? ` · ${payment.account}` : ''}</span><strong>{formatMoney(payment.amount)}</strong></div>)
        : <p className="card-note">{item.source === 'ipo' ? 'Repayment is awaiting confirmation in the IPO page.' : 'No payments recorded yet.'}</p>}
    </section>
    <div className="modal-actions">
      {item.source === 'manual' ? item.outstanding > 0 ? <button type="button" className="primary-button" onClick={onPayment}>Record payment</button> : null
        : <Link className="primary-button" to={item.source === 'split' ? splitBillPath(item.source_id) : `${viewPaths['ipo-portfolio']}?application=${encodeURIComponent(item.source_id)}`}>
          Open {item.source === 'split' ? 'split bill' : 'IPO details'} <ChevronRight size={15} /></Link>}
    </div>
  </ModalShell>;
}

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

function PendingPersonDetails({ person, onClose, onEntry, onPayment, onEdit, onRemove, onUndo }: {
  person: PendingPerson; onClose: () => void; onEntry: (item: PendingItem) => void; onPayment: () => void;
  onEdit: (item: PendingItem) => void; onRemove: (item: PendingItem) => void; onUndo: (id: string) => void;
}) {
  const entries = [...person.entries].sort((a, b) => (a.recorded_on ?? '').localeCompare(b.recorded_on ?? '') || a.id.localeCompare(b.id));
  const canRecord = entries.some((item) => item.outstanding > 0 && item.source !== 'ipo');
  return <ModalShell eyebrow={person.direction === 'receive' ? 'Money to receive' : 'Money to pay'} title={person.person}
    labelId="pending-person-details-title" onClose={onClose} className="pending-details">
    <p className="pending-context">{entries.length} related {entries.length === 1 ? 'entry' : 'entries'} · {formatMoney(person.outstanding)} outstanding</p>
    <section className="pending-person-entries" aria-label={`Entries for ${person.person}`}>
      {entries.map((item) => <div className="pending-person-entry" key={item.id}>
        <div className="pending-person-entry-line"><button className="pending-person-entry-open" type="button" onClick={() => onEntry(item)}>
            <span><strong>{item.description}</strong><small>{item.source === 'split' ? 'Split bill' : item.source === 'ipo' ? 'IPO' : 'Manual'}
              {item.recorded_on ? ` · ${formatDate(item.recorded_on)}` : ''}</small></span>
            <b>{formatMoney(item.outstanding)}</b>
          </button>
          {item.source === 'manual' ? <div className="pending-person-entry-actions">
            <button className="ghost-button" type="button" aria-label={`Edit pending amount for ${item.person}`} disabled={item.payments.length > 0} title={item.payments.length ? 'Undo payments before editing' : undefined} onClick={() => onEdit(item)}><Pencil size={14} /></button>
            <button className="ghost-button danger" type="button" aria-label={`Delete pending amount for ${item.person}`} disabled={item.payments.length > 0} title={item.payments.length ? 'Undo payments before deleting' : undefined} onClick={() => onRemove(item)}><Trash2 size={14} /></button>
          </div> : null}
        </div>
        {item.payments.length > 0 ? <details className="pending-payment-history"><summary>Payment history ({item.payments.length})</summary>
          {item.payments.map((payment) => <div key={payment.id}><span>{formatDate(payment.paid_on)}</span><strong>{formatMoney(payment.amount)}</strong>
            <button className="text-button" type="button" aria-label={`Undo payment ${formatMoney(payment.amount)}`} onClick={() => onUndo(payment.id)}><Undo2 size={13} /> Undo</button></div>)}</details> : null}
      </div>)}
    </section>
    <p className="form-hint">Payments are applied to the oldest outstanding entry first.</p>
    <div className="modal-actions">
      {canRecord ? <button className="primary-button" type="button" onClick={onPayment}>{person.direction === 'receive' ? 'Record repayment' : 'Record payment'}</button> : null}
      {entries.some((item) => item.source === 'ipo') ? <Link className="secondary-button" to={`${viewPaths['ipo-portfolio']}?application=${encodeURIComponent(entries.find((item) => item.source === 'ipo')?.source_id ?? '')}`}>Open IPO details <ChevronRight size={14} /></Link> : null}
    </div>
  </ModalShell>;
}

function PendingPersonPayment({ person, accounts, categories, standardTypes, onSaved, onClose }: {
  person: PendingPerson; accounts: Account[]; categories: CategoryOption[]; standardTypes: StandardTransactionType[];
  onSaved: () => Promise<void>; onClose: () => void;
}) {
  const [amount, setAmount] = useState(String(person.outstanding));
  const [date, setDate] = useState(todayKey());
  const [account, setAccount] = useState('');
  const [category, setCategory] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const directionKind = person.direction === 'receive' ? 'income' : 'expense';
  const type = standardTypes.find((entry) => entry.kind === directionKind);
  const choices = type ? categoriesFor(categories.filter(isUsable), type.id) : [];
  const items = [...person.entries].filter((item) => item.outstanding > 0 && item.source !== 'ipo')
    .sort((a, b) => (a.recorded_on ?? '').localeCompare(b.recorded_on ?? '') || a.id.localeCompare(b.id));
  const minDate = items.reduce((latest, item) => item.recorded_on && item.recorded_on > latest ? item.recorded_on : latest, items[0]?.recorded_on ?? '');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = parseAmount(amount);
    if (!Number.isFinite(value) || value <= 0 || value > person.outstanding || !date || date < minDate || !account || !category)
      return setError('Choose an account, category, valid date and an amount within the outstanding balance.');
    setSaving(true); setError('');
    let remainingCents = Math.round(value * 100);
    try {
      const allocations: { source: 'manual' | 'split'; sourceId: string; participantId: string | null; amount: number }[] = [];
      for (const item of items) {
        if (remainingCents <= 0) break;
        const cents = Math.min(remainingCents, Math.round(item.outstanding * 100));
        allocations.push({ source: item.source as 'manual' | 'split', sourceId: item.source_id,
          participantId: item.source === 'split' && item.id.slice('split:'.length) !== item.source_id ? item.id.slice('split:'.length) : null,
          amount: cents / 100 });
        remainingCents -= cents;
      }
      if (remainingCents > 0) throw new Error('Some of this person’s amount must be settled from its linked page.');
      const paidTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date());
      await recordPendingPersonPayment(allocations, date, account, category, paidTime);
      await onSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not record the payment.');
      setSaving(false);
    }
  }
  return <ModalShell eyebrow={person.person} title={person.direction === 'receive' ? 'Record money received' : 'Record money paid'} labelId="pending-person-payment-title" onClose={onClose}>
    <p className="modal-description">{formatMoney(person.outstanding)} across {person.entry_count} {person.entry_count === 1 ? 'entry' : 'entries'}. The amount is applied oldest first.</p>
    <form className="modal-form" onSubmit={(event) => void submit(event)}><fieldset className="pending-form-fields" disabled={saving}>
      <div className="form-grid"><label>Amount (₹)<RupeeInput value={amount} onValueChange={setAmount} /></label><DatePicker label="Payment date" value={date} min={minDate || undefined} onChange={setDate} />
        <label className="full-field">Account<Select value={account} onChange={(event) => setAccount(event.target.value)}><option value="">Choose account</option>{accounts.filter(isUsable).map((entry) => <option value={entry.id} key={entry.id}>{entry.name}</option>)}</Select></label>
        <label className="full-field">Category<Select value={category} onChange={(event) => setCategory(event.target.value)}><option value="">Choose category</option>{choices.map((entry) => <option value={entry.id} key={entry.id}>{entry.name}</option>)}</Select></label>
      </div>
      <p className="form-hint">Creates account transactions for the entries covered by this payment.</p>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions"><button className="secondary-button" type="button" onClick={onClose} disabled={saving}>Cancel</button><button className="primary-button" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Record payment'}</button></div>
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
  const [selected, setSelected] = useState<PendingItem | null>(null);
  const [selectedPerson, setSelectedPerson] = useState<PendingPerson | null>(null);
  const [payingPerson, setPayingPerson] = useState<PendingPerson | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { const timer = window.setTimeout(() => { setTerm(search.trim()); setPage(0); }, 200); return () => window.clearTimeout(timer); }, [search]);
  const request = useCallback((signal: AbortSignal) => loadPendingPeople(direction, term, page * 50, includeSettled, signal), [direction, term, page, includeSettled]);
  const { data, error: loadError, loading } = useFinanceReport(request, revision);
  async function changed() { setEditing(null); setPaying(null); setSelectedPerson(null); setPayingPerson(null); setRevision((value) => value + 1); await onChanged(); }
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
      <Metric label="People" value={data ? String(data.total) : '—'} foot={includeSettled ? 'Includes settled manual entries' : 'With entries in this view'} icon={<Clock3 size={17} />} />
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
      <div className="pending-rows">{data?.rows.map((person) => <article className="pending-row" key={person.id}>
        <button className="pending-row-open" type="button" aria-label={`View ${person.entry_count} pending entries for ${person.person}`} onClick={() => setSelectedPerson(person)}>
        <span className={`pending-direction ${person.direction}`} aria-label={person.direction === 'receive' ? 'Money to receive' : 'Money to pay'}>{person.direction === 'receive' ? <ArrowDownLeft size={19} /> : <ArrowUpRight size={19} />}</span>
        <span className="pending-person"><strong>{person.person}</strong><small className="pending-person-meta">
          <span className="pending-entry-count">{person.entry_count} {person.entry_count === 1 ? 'pending entry' : 'pending entries'}</span>
          {[...new Set(person.entries.map((entry) => entry.source))].map((source) => <span className={`pending-source-tag ${source}`} key={source}>
            {source === 'split' ? 'Split bill' : source === 'ipo' ? 'IPO' : 'Manual'}
          </span>)}
        </small></span>
        <span className="pending-amount"><strong>{formatMoney(person.outstanding)}</strong><small>{person.direction === 'receive' ? 'To receive' : 'To pay'}</small></span>
        <ChevronRight className="pending-row-chevron" size={16} />
        </button>
      </article>)}</div>
      {data && data.total > 50 ? <div className="table-pagination"><span>Showing {page * 50 + 1}–{page * 50 + data.rows.length} of {data.total}</span><div>
        <button className="secondary-button" type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
        <button className="secondary-button" type="button" disabled={(page + 1) * 50 >= data.total} onClick={() => setPage(page + 1)}>Next</button></div></div> : null}
    </section>
    {editing ? <PendingForm item={editing === 'new' ? undefined : editing} onSaved={changed} onClose={() => setEditing(null)} /> : null}
    {paying ? <PendingPayment item={paying} accounts={accounts} categories={categories} standardTypes={standardTypes} onSaved={changed} onClose={() => setPaying(null)} /> : null}
    {selected ? <PendingDetails item={selected} accounts={accounts} onClose={() => setSelected(null)} onPayment={() => { setPaying(selected); setSelected(null); }} /> : null}
    {selectedPerson ? <PendingPersonDetails person={selectedPerson} onClose={() => setSelectedPerson(null)} onEntry={(item) => { setSelectedPerson(null); setSelected(item); }} onPayment={() => { setPayingPerson(selectedPerson); setSelectedPerson(null); }} onEdit={(item) => { setSelectedPerson(null); setEditing(item); }} onRemove={(item) => void remove(item)} onUndo={(id) => void undo(id)} /> : null}
    {payingPerson ? <PendingPersonPayment person={payingPerson} accounts={accounts} categories={categories} standardTypes={standardTypes} onSaved={changed} onClose={() => setPayingPerson(null)} /> : null}
  </div>;
}
