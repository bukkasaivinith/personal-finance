import { useCallback, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowDownLeft, ArrowUpRight, Check, CheckCheck, ChevronRight, CircleUserRound, Equal, Pencil, Plus, ReceiptText, Trash2, Users } from 'lucide-react';
import { DatePicker } from '@/components/date-picker';
import { Select } from '@/components/select';
import { RupeeInput } from '@/components/rupee-input';
import { useFinanceReport } from '@/lib/finance-reports';
import { Link } from 'react-router';
import { viewPaths } from '@/lib/navigation';
import { categoriesFor, formatDate, formatMoney, isUsable, parseAmount, todayKey,
  type Account, type CategoryOption, type StandardTransactionType } from '@/lib/finance';
import { createSplitBill, deleteSplitBill, deleteSplitPayment, loadSplitBills,
  loadSplitBillsForTransactions, recordSplitPayment, splitOutstanding, updateSplitBill,
  type SplitBill, type SplitDraft } from '@/lib/split-api';
import './split-view.css';

type SplitFields = { name: string; share: string; note: string; categoryId: string };

function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((word) => word[0]).join('').toUpperCase() || '?';
}

function equalShares(total: string, count: number): number[] {
  const cents = Math.round((parseAmount(total) || 0) * 100);
  if (!Number.isFinite(cents) || cents <= 0) return Array(count).fill(0);
  const base = Math.floor(cents / count);
  return Array.from({ length: count }, (_, index) => (base + (index < cents % count ? 1 : 0)) / 100);
}

export function SplitBillForm({ accounts, categories, standardTypes, bill, onSaved, onCancel }: {
  accounts: Account[]; categories: CategoryOption[]; standardTypes: StandardTransactionType[];
  bill?: SplitBill; onSaved: () => void | Promise<void>; onCancel: () => void;
}) {
  const expenseType = standardTypes.find((type) => type.kind === 'expense');
  const expenseCategories = expenseType ? categoriesFor(categories.filter(isUsable), expenseType.id) : [];
  const usableAccounts = accounts.filter(isUsable);
  const [name, setName] = useState(bill?.name ?? '');
  const [date, setDate] = useState(bill?.billDate ?? todayKey());
  const [payer, setPayer] = useState<'me' | 'friend'>(bill?.payer ?? 'me');
  const [payerName, setPayerName] = useState(bill?.payerName ?? '');
  const [accountId, setAccountId] = useState(bill?.accountId ?? '');
  const [categoryId, setCategoryId] = useState(bill?.categoryId ?? '');
  const [total, setTotal] = useState(bill ? String(bill.total) : '');
  const [myShare, setMyShare] = useState(bill ? String(bill.myShare) : '');
  const [people, setPeople] = useState<SplitFields[]>(bill
    ? bill.participants.map((part) => ({ name: part.name, share: String(part.share), note: part.note,
      categoryId: part.categoryId ?? '' }))
    : [{ name: '', share: '', note: '', categoryId: '' }]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const requestId = useRef(crypto.randomUUID());
  const allocated = Math.round((parseAmount(myShare) || 0) * 100)
    + people.reduce((sum, part) => sum + Math.round((parseAmount(part.share) || 0) * 100), 0);
  const totalCents = Math.round((parseAmount(total) || 0) * 100);
  const difference = (totalCents - allocated) / 100;

  function distribute(value = total, nextPeople = people) {
    const shares = equalShares(value, nextPeople.length + 1);
    setMyShare(shares[0] ? String(shares[0]) : '');
    setPeople(nextPeople.map((part, index) => ({ ...part, share: shares[index + 1] ? String(shares[index + 1]) : '' })));
  }

  function changeCount(nextCount: number) {
    const safe = Math.max(1, Math.min(30, nextCount || 1));
    const next = Array.from({ length: safe }, (_, index) => people[index] ?? {
      name: '', share: '', note: '', categoryId: '',
    });
    distribute(total, next);
  }

  function changePerson(index: number, patch: Partial<SplitFields>) {
    setPeople((current) => current.map((part, position) => position === index ? { ...part, ...patch } : part));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const full = parseAmount(total);
    const mine = parseAmount(myShare);
    const parts = people.map((part) => ({
      name: part.name.trim(), note: part.note.trim(), categoryId: part.categoryId || null,
      share: parseAmount(part.share),
    }));
    if (!name.trim()) return setError('Describe the bill.');
    if (!date) return setError('Choose the bill date.');
    if (!Number.isFinite(full) || full <= 0 || !Number.isFinite(mine) || mine <= 0
      || Math.round(full * 100) !== allocated) return setError('All shares must add up to the bill.');
    if (!categoryId || !expenseCategories.some((category) => category.id === categoryId))
      return setError('Choose an expense category for your share.');
    if (payer === 'me' && !usableAccounts.some((account) => account.id === accountId))
      return setError('Choose the account that paid the full bill.');
    if (payer === 'friend' && !payerName.trim()) return setError('Enter the friend who paid.');
    if (parts.some((part) => !part.name || !Number.isFinite(part.share) || part.share <= 0))
      return setError('Give every friend a name and a share greater than zero.');
    const draft: SplitDraft = {
      name: name.trim(), billDate: date, payer, payerName: payer === 'friend' ? payerName.trim() : null,
      total: full, myShare: mine, categoryId, accountId: payer === 'me' ? accountId : null,
      participants: parts,
    };
    setSaving(true);
    setError('');
    try {
      if (bill) await updateSplitBill(bill.id, draft);
      else await createSplitBill(draft, requestId.current);
      await onSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the split bill.');
      setSaving(false);
    }
  }

  return <form className="split-form" onSubmit={(event) => void submit(event)}><fieldset disabled={saving} className="split-form-fields">
    <div className="split-amount-panel">
      <label>Total bill (₹)<RupeeInput value={total} onValueChange={(value) => {
        setTotal(value);
        if (!bill) distribute(value);
      }} placeholder="0" /></label>
      <div className="split-amount-preview"><span><Users size={15} /> {people.length + 1} people, including you</span>
        <p>Your share <strong>{formatMoney(parseAmount(myShare) || 0)}</strong></p>
        <small>{payer === 'me' ? 'Friends owe you the rest' : 'Pay your share to your friend'}</small></div>
    </div>
    <section className="split-form-section">
    <div className="split-section-title"><span>01</span><div><h3>About the bill</h3><p>The occasion, payment and your expense category.</p></div></div>
    <div className="split-form-grid">
      <label className="split-wide">Bill description<input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} placeholder="e.g. Dinner with friends" /></label>
      <DatePicker label="Bill date" value={date} onChange={setDate} />
      <label>Who paid?
        <Select value={payer} disabled={Boolean(bill)} onChange={(event) => setPayer(event.target.value as 'me' | 'friend')}>
          <option value="me">I paid the full bill</option><option value="friend">A friend paid</option>
        </Select>
      </label>
      {payer === 'me' ? <label>Paid from account
        <Select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
          <option value="">Choose account</option>{usableAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
        </Select>
      </label> : <label>Friend who paid<input value={payerName} maxLength={80} onChange={(event) => setPayerName(event.target.value)} placeholder="Friend’s name" /></label>}
      <label>Expense category for my share
        <Select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
          <option value="">Choose category</option>{expenseCategories.map((category) => <option key={category.id} value={category.id}>{category.emoji} {category.name}</option>)}
        </Select>
      </label>
    </div>
    </section>
    <section className="split-form-section">
    <div className="split-shares-heading">
      <div className="split-section-title"><span>02</span><div><h3>Divide the bill</h3><p>Start equal. Adjust each share as needed.</p></div></div>
      <div className="split-share-controls">
      <label>Friends <input type="number" min="1" max="30" value={people.length} onChange={(event) => changeCount(Number(event.target.value))} /></label>
      <button className="secondary-button" type="button" onClick={() => distribute()}><Equal size={15} /> Split equally</button>
      </div>
    </div>
    <div className="split-share-row split-own-share">
      <div className="split-own-name"><span className="split-avatar"><CircleUserRound size={20} /></span><div><strong>My share</strong>
      <small>{payer === 'me' ? 'Your personal expense' : 'Your share to pay'}</small></div></div>
      <label>Amount (₹)<RupeeInput value={myShare} onValueChange={setMyShare} placeholder="0" /></label>
    </div>
    {people.map((part, index) => <div className="split-share-row" key={index}>
      <span className="split-avatar" aria-hidden="true">{part.name.trim() ? initials(part.name) : String(index + 1).padStart(2, '0')}</span>
      <label>Friend {index + 1}<input value={part.name} maxLength={80} onChange={(event) => changePerson(index, { name: event.target.value })} placeholder="Name" /></label>
      <label>Share (₹)<RupeeInput value={part.share} onValueChange={(share) => changePerson(index, { share })} placeholder="0" /></label>
      <details className="split-person-options"><summary>Category & note <ChevronRight size={13} /></summary><div>
      <label>Category
        <Select value={part.categoryId} onChange={(event) => changePerson(index, { categoryId: event.target.value })}>
          <option value="">Same as mine</option>{expenseCategories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
        </Select>
      </label>
      <label className="split-wide">Note (optional)<input value={part.note} maxLength={200} onChange={(event) => changePerson(index, { note: event.target.value })} placeholder="e.g. Food and drinks" /></label>
      </div></details>
    </div>)}
    <p className={difference === 0 ? 'split-allocation-ok' : 'form-error'} role="status">
      {totalCents <= 0 ? 'Enter the total bill to start splitting.' : difference === 0 ? <><Check size={15} /> All {formatMoney(parseAmount(total) || 0)} allocated</> : `${formatMoney(Math.abs(difference))} ${difference > 0 ? 'left to assign' : 'over the bill total'}`}
    </p>
    </section>
    {error ? <p className="form-error" role="alert">{error}</p> : null}
    <div className="modal-actions split-form-actions"><button className="secondary-button" type="button" onClick={onCancel} disabled={saving}>Cancel</button>
      <button className="primary-button" type="submit" disabled={saving}>{saving ? 'Saving…' : bill ? 'Save bill' : 'Create split bill'}</button></div>
  </fieldset></form>;
}

function PaymentForm({ bill, participantId, accounts, onSaved, onCancel }: {
  bill: SplitBill; participantId: string | null; accounts: Account[];
  onSaved: () => void | Promise<void>; onCancel: () => void;
}) {
  const outstanding = splitOutstanding(bill, participantId ?? undefined);
  const [amount, setAmount] = useState(String(outstanding));
  const [accountId, setAccountId] = useState('');
  const [date, setDate] = useState(todayKey());
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const requestId = useRef(crypto.randomUUID());
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = parseAmount(amount);
    if (!Number.isFinite(value) || value <= 0 || value > outstanding) return setError('Enter an amount within the unpaid balance.');
    if (!accountId) return setError('Choose an account.');
    setSaving(true);
    setError('');
    try {
      await recordSplitPayment({ billId: bill.id, participantId, accountId, amount: value, paidOn: date }, requestId.current);
      await onSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not record this payment.');
      setSaving(false);
    }
  }
  return <form className="split-payment-form" onSubmit={(event) => void submit(event)}><fieldset disabled={saving} className="split-payment-fields">
    <div className="split-payment-title"><ArrowDownLeft size={16} /><span>{bill.payer === 'me' ? 'Record a repayment' : 'Record your payment'}</span><small>{formatMoney(outstanding)} outstanding</small></div>
    <label>Amount (₹)<RupeeInput value={amount} onValueChange={setAmount} placeholder="0" /></label>
    <label>{bill.payer === 'me' ? 'Received in account' : 'Paid from account'}
      <Select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
        <option value="">Choose account</option>{accounts.filter(isUsable).map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
      </Select>
    </label>
    <DatePicker label="Date" value={date} onChange={setDate} />
    {error ? <p className="form-error" role="alert">{error}</p> : null}
    <div><button className="primary-button" disabled={saving} type="submit">{saving ? 'Saving…' : 'Record payment'}</button>
      <button className="text-button" disabled={saving} type="button" onClick={onCancel}>Cancel</button></div>
  </fieldset></form>;
}

export function SplitPage({ accounts, categories, standardTypes, onChanged, startNew = false }: {
  accounts: Account[]; categories: CategoryOption[]; standardTypes: StandardTransactionType[];
  onChanged?: () => void | Promise<void>; startNew?: boolean;
}) {
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<SplitBill | 'new' | null>(startNew ? 'new' : null);
  const [paying, setPaying] = useState<string | null>(null);
  const [error, setError] = useState('');
  const request = useCallback((signal: AbortSignal) => loadSplitBills(page * 50, signal), [page]);
  const { data: bills, error: loadError, loading } = useFinanceReport(request, revision);
  const accountNames = useMemo(() => new Map(accounts.map((account) => [account.id, account.name])), [accounts]);

  async function changed() {
    setEditing(null);
    setPaying(null);
    setRevision((value) => value + 1);
    await onChanged?.();
  }

  async function removeBill(bill: SplitBill) {
    if (!window.confirm(`Delete “${bill.name}” and all its split payments? Account balances will be recalculated.`)) return;
    setError('');
    try { await deleteSplitBill(bill.id); await changed(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not delete the bill.'); }
  }

  async function removePayment(paymentId: string) {
    if (!window.confirm('Remove this payment and recalculate account balances?')) return;
    setError('');
    try { await deleteSplitPayment(paymentId); await changed(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not remove the payment.'); }
  }

  if (editing) return <section className="surface-card split-page split-editor">
    <div className="split-page-heading"><div><span className="eyebrow">Personal financing</span>
      <h2>{editing === 'new' ? 'Split a bill' : 'Edit split bill'}</h2><p>One bill. A clear share for everyone.</p></div><span className="split-heading-icon"><ReceiptText size={24} /></span></div>
    <SplitBillForm key={editing === 'new' ? 'new' : editing.id} accounts={accounts} categories={categories}
      standardTypes={standardTypes} bill={editing === 'new' ? undefined : editing}
      onSaved={changed} onCancel={() => setEditing(null)} />
  </section>;

  return <section className="split-page">
    <div className="split-page-heading"><div><span className="eyebrow">Shared expenses</span><h2>Your shared bills</h2>
      <p>Every share accounted for. Every repayment in one place.</p></div>
      <button className="primary-button" type="button" onClick={() => setEditing('new')}><Plus size={17} /> Split a bill</button>
    </div>
    {error || loadError ? <p className="form-error" role="alert">{error || loadError}</p> : null}
    {loading ? <p className="card-note" role="status">Loading split bills…</p> : null}
    {bills?.length === 0 ? <div className="surface-card split-empty"><span className="split-empty-icon"><ReceiptText size={28} /></span><h3>No split bills yet</h3><p>Dinner, a trip, or coffee together.<br />Start with a bill and give everyone their share.</p></div> : null}
    <div className="split-bill-list">{bills?.map((bill) => {
      const outstanding = bill.payer === 'me'
        ? bill.participants.reduce((sum, part) => sum + Math.round(splitOutstanding(bill, part.id) * 100), 0) / 100
        : splitOutstanding(bill);
      const hasPayments = bill.payments.length > 0;
      const toSettle = bill.payer === 'me' ? Math.round((bill.total - bill.myShare) * 100) / 100 : bill.myShare;
      const progress = toSettle > 0 ? Math.min(100, Math.max(0, (toSettle - outstanding) / toSettle * 100)) : 100;
      return <details className={`surface-card split-bill${outstanding === 0 ? ' is-settled' : ''}`} key={bill.id}>
        <summary>
          <span className="split-bill-topline"><span className="split-bill-icon"><ReceiptText size={21} /></span>
          <span className="split-bill-name"><strong>{bill.name}</strong><small>{formatDate(bill.billDate)} <i /> {bill.participants.length + 1} people <i /> {bill.payer === 'me' ? 'You paid' : `${bill.payerName} paid`}</small></span>
          <span className={`split-status${outstanding === 0 ? ' settled' : ''}`}>{outstanding === 0 ? <CheckCheck size={13} /> : bill.payer === 'me' ? <ArrowDownLeft size={13} /> : <ArrowUpRight size={13} />}{outstanding === 0 ? 'Settled' : 'In progress'}</span>
          <ChevronRight size={18} className="split-chevron" /></span>
          <span className="split-bill-summary-amounts"><span><small>Full bill</small><strong>{formatMoney(bill.total)}</strong></span>
            <span><small>My share</small><strong>{formatMoney(bill.myShare)}</strong></span>
            <span className="split-bill-amount"><small>{bill.payer === 'me' ? 'To receive' : 'To pay'}</small><strong>{formatMoney(outstanding)}</strong></span></span>
          <span className="split-settlement"><span className="split-progress-track"><span style={{ width: `${progress}%` }} /></span>
            <small><span>{outstanding > 0 ? `${formatMoney(outstanding)} ${bill.payer === 'me' ? 'to receive' : 'to pay'}` : 'Everyone is settled up'}</span><span className="split-view-label">View details <ChevronRight size={12} /></span></small></span>
        </summary>
        <div className="split-bill-detail"><div className="split-bill-stats"><span>Full bill <strong>{formatMoney(bill.total)}</strong></span>
          <span>My expense <strong>{formatMoney(bill.myShare)}</strong></span>
          <span>{bill.payer === 'me' ? 'Paid from' : 'Paid by'} <strong>{bill.payer === 'me' ? accountNames.get(bill.accountId ?? '') ?? 'Account' : bill.payerName}</strong></span></div>
          <div className="split-detail-heading"><h3>{bill.payer === 'me' ? 'Who owes what' : 'Shares & payments'}</h3><span>{bill.participants.length + 1} people</span></div>
          <div className="split-person-list">
            {bill.payer === 'friend' ? <div className="split-person"><span className="split-avatar"><CircleUserRound size={19} /></span><div className="split-person-info"><strong>My payment to {bill.payerName}</strong>
              <small>{formatMoney(bill.myShare - outstanding)} paid · {formatMoney(outstanding)} remaining</small></div>
              {outstanding > 0 ? <button className="secondary-button" type="button" onClick={() => setPaying(bill.id)}><Plus size={15} /> Record payment</button> : null}
              {paying === bill.id ? <PaymentForm bill={bill} participantId={null} accounts={accounts}
                onSaved={changed} onCancel={() => setPaying(null)} /> : null}</div> : null}
            {bill.participants.map((part) => {
              const remaining = splitOutstanding(bill, part.id);
              return <div className="split-person" key={part.id}><span className="split-avatar" aria-hidden="true">{initials(part.name)}</span><div className="split-person-info"><strong>{part.name}</strong>
                <small>{formatMoney(part.share)} share{part.note ? ` · ${part.note}` : ''}</small>
                {bill.payer === 'me' ? <small>{formatMoney(part.share - remaining)} received · {formatMoney(remaining)} remaining</small> : null}</div>
                {bill.payer === 'me' ? <div className="split-person-due"><strong>{formatMoney(remaining)}</strong><small>{remaining === 0 ? <><Check size={11} /> Received</> : remaining < part.share ? 'Partly paid' : 'Awaiting payment'}</small></div> : <div className="split-person-due"><strong>{formatMoney(part.share)}</strong><small>Share of bill</small></div>}
                {bill.payer === 'me' && remaining > 0 ? <button className="secondary-button" type="button" onClick={() => setPaying(part.id)}><Plus size={15} /> Record repayment</button> : null}
                {paying === part.id ? <PaymentForm bill={bill} participantId={part.id} accounts={accounts}
                  onSaved={changed} onCancel={() => setPaying(null)} /> : null}</div>;
            })}
          </div>
          {bill.payments.length ? <div className="split-payment-history"><h4>Payment history <span>{bill.payments.length}</span></h4>
            {bill.payments.map((payment) => <div key={payment.id}><span className="split-history-icon"><ArrowDownLeft size={14} /></span><span>{formatDate(payment.paidOn)} · {accountNames.get(payment.accountId) ?? 'Account'}
              {bill.payer === 'me' ? ` · ${bill.participants.find((part) => part.id === payment.participantId)?.name ?? 'Friend'}` : ''}</span>
              <strong>{formatMoney(payment.amount)}</strong><button className="ghost-button danger" type="button" aria-label="Remove payment" onClick={() => void removePayment(payment.id)}><Trash2 size={15} /></button></div>)}</div> : null}
          <div className="split-bill-actions"><button className="text-button" type="button" disabled={hasPayments} title={hasPayments ? 'Remove payments before editing' : undefined} onClick={() => setEditing(bill)}><Pencil size={15} /> Edit bill</button>
            <button className="text-button danger" type="button" onClick={() => void removeBill(bill)}><Trash2 size={15} /> Delete bill</button></div>
        </div>
      </details>;
    })}</div>
    {page > 0 || bills?.length === 50 ? <div className="table-pagination"><button className="secondary-button" type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
      <button className="secondary-button" type="button" disabled={(bills?.length ?? 0) < 50} onClick={() => setPage(page + 1)}>Next</button></div> : null}
  </section>;
}

export function SplitTransactionDetails({ transactionId }: { transactionId: string }) {
  const request = useCallback((signal: AbortSignal) => loadSplitBillsForTransactions([transactionId], signal), [transactionId]);
  const { data, error } = useFinanceReport(request);
  const bill = data?.[0];
  if (error) return <span className="form-error" role="alert">{error}</span>;
  if (!bill) return <span className="card-note" role="status">Loading bill details…</span>;
  const remaining = bill.payer === 'me'
    ? bill.participants.reduce((sum, part) => sum + splitOutstanding(bill, part.id), 0)
    : splitOutstanding(bill);
  return <div className="split-transaction-detail">
    <span>Full bill: <strong>{formatMoney(bill.total)}</strong></span>
    <span>My expense: <strong>{formatMoney(bill.myShare)}</strong></span>
    <span>{bill.payer === 'me' ? 'Still to receive' : 'Still to pay'}: <strong>{formatMoney(remaining)}</strong></span>
    <Link to={viewPaths.splits}>Manage split bill</Link>
  </div>;
}
