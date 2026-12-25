import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowDownLeft, ArrowLeft, Ban, Check, ChevronRight, Equal, Pencil, Plus, ReceiptText, Trash2 } from 'lucide-react';
import { DatePicker } from '@/components/date-picker';
import { TimePicker } from '@/components/time-picker';
import { Select } from '@/components/select';
import { RupeeInput } from '@/components/rupee-input';
import { Metric } from '@/components/ui';
import { FinancePeriodControls } from '@/components/finance-analysis-controls';
import { analyticsPeriods, rangeForPreset, type AnalyticsRange } from '@/lib/finance-analysis-period';
import { useFinanceReport } from '@/lib/finance-reports';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { mobilePath, splitBillPath, viewPaths } from '@/lib/navigation';
import { useCurrentFinanceProfile } from '@/lib/current-finance-profile';
import { categoriesFor, currentTimeKey, formatDate, formatMoney, formatTime, isUsable, parseAmount, todayKey,
  type Account, type CategoryOption, type StandardTransactionType } from '@/lib/finance';
import { createSplitBill, deleteSplitBill, deleteSplitPayment, loadSplitBill, loadSplitBills, loadSplitBillTotals,
  archiveSplitFriend, createSplitFriend, linkSplitPerson, loadSplitBillsForTransactions, loadSplitFriends,
  loadUnlinkedSplitPeople, recordedPaymentTime, recordSplitPayment, recordSplitWaiver, splitOutstanding,
  splitWaived, updateSplitBill, updateSplitFriend, type SplitBill, type SplitDraft, type SplitFriend,
  type SplitPayment, type UnlinkedSplitPerson } from '@/lib/split-api';
import './split-view.css';

type SplitFields = { friendId: string | null; name: string; share: string; note: string; categoryId: string };

function SplitFriendPicker({ label, name, friendId, friends, usedFriendIds, onChange }: {
  label: string; name: string; friendId: string | null; friends: SplitFriend[]; usedFriendIds: Set<string>;
  onChange: (friend: SplitFriend | null, typedName?: string) => void;
}) {
  const [query, setQuery] = useState(name);
  const [open, setOpen] = useState(false);
  useEffect(() => { setQuery(name); }, [name, friendId]);
  const options = friends.filter((friend) => (!usedFriendIds.has(friend.id) || friend.id === friendId)
    && `${friend.name} ${friend.phone ?? ''}`.toLocaleLowerCase().includes(query.toLocaleLowerCase().trim()));
  return <div className="split-friend-picker">
    <label>{label}<input role="combobox" aria-expanded={open} aria-autocomplete="list" value={query} maxLength={80}
      onFocus={() => setOpen(true)} onBlur={() => window.setTimeout(() => setOpen(false), 120)}
      onChange={(event) => { setQuery(event.target.value); onChange(null, event.target.value); setOpen(true); }}
      placeholder="Search or type a one-time name" /></label>
    {open ? <div className="split-friend-options" role="listbox" aria-label={`${label} saved friends`}>
      {options.map((friend) => <button key={friend.id} type="button" role="option" aria-selected={friend.id === friendId}
        onMouseDown={(event) => event.preventDefault()} onClick={() => { onChange(friend); setQuery(friend.name); setOpen(false); }}>
        <strong>{friend.name}</strong>{friend.phone ? <small>{friend.phone}</small> : null}
      </button>)}
      {!options.length ? <p>No saved friends match. This name will be used for this bill only.</p> : null}
    </div> : null}
  </div>;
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
  const ownerId = useCurrentFinanceProfile()?.id;
  const friendsRequest = useCallback((signal: AbortSignal) => ownerId ? loadSplitFriends(ownerId, signal) : Promise.resolve([]), [ownerId]);
  const { data: loadedFriends } = useFinanceReport(ownerId ? friendsRequest : null);
  const friends = loadedFriends ?? [];
  const expenseType = standardTypes.find((type) => type.kind === 'expense');
  const expenseCategories = expenseType ? categoriesFor(categories.filter(isUsable), expenseType.id) : [];
  const usableAccounts = accounts.filter(isUsable);
  const [name, setName] = useState(bill?.name ?? '');
  const [date, setDate] = useState(bill?.billDate ?? todayKey());
  const [time, setTime] = useState(bill?.billTime ?? currentTimeKey());
  const [payer, setPayer] = useState<'me' | 'friend'>(bill?.payer ?? 'me');
  const [payerName, setPayerName] = useState(bill?.payerName ?? '');
  const [payerFriendId, setPayerFriendId] = useState(bill?.payerFriendId ?? null);
  const [accountId, setAccountId] = useState(bill?.accountId ?? '');
  const [categoryId, setCategoryId] = useState(bill?.categoryId ?? '');
  const [total, setTotal] = useState(bill ? String(bill.total) : '');
  const [myShare, setMyShare] = useState(bill ? String(bill.myShare) : '');
  const [people, setPeople] = useState<SplitFields[]>(bill
    ? bill.participants.map((part) => ({ friendId: part.friendId, name: part.name, share: String(part.share), note: part.note,
      categoryId: part.categoryId ?? '' }))
    : [{ friendId: null, name: '', share: '', note: '', categoryId: '' }]);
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
      friendId: null, name: '', share: '', note: '', categoryId: '',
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
      friendId: part.friendId, name: part.name.trim(), note: part.note.trim(), categoryId: part.categoryId || null,
      share: parseAmount(part.share),
    }));
    if (!name.trim()) return setError('Describe the bill.');
    if (!date) return setError('Choose the bill date.');
    if (!/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time)) return setError('Choose a valid transaction time.');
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
      name: name.trim(), billDate: date, billTime: time, payer,
      payerName: payer === 'friend' ? payerName.trim() : null, payerFriendId: payer === 'friend' ? payerFriendId : null,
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
    <div className="split-basics">
    <div className="split-amount-panel">
      <label>Total bill (₹)<RupeeInput value={total} onValueChange={(value) => {
        setTotal(value);
        if (!bill) distribute(value);
      }} placeholder="0" /></label>
      <div className="split-amount-preview"><span>{people.length + 1} people, including you</span>
        <p>Your share <strong>{formatMoney(parseAmount(myShare) || 0)}</strong></p></div>
    </div>
    <section className="split-form-section">
    <div className="split-section-title"><h3>Bill details</h3></div>
    <div className="split-form-grid">
      <label className="split-wide">Bill description<input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} placeholder="e.g. Dinner with friends" /></label>
      <DatePicker label="Bill date" value={date} onChange={setDate} />
      <TimePicker label="Transaction time" value={time} onChange={setTime} disabled={saving} clearable={false} />
      <label>Who paid?
        <Select value={payer} disabled={Boolean(bill)} onChange={(event) => setPayer(event.target.value as 'me' | 'friend')}>
          <option value="me">I paid the full bill</option><option value="friend">A friend paid</option>
        </Select>
      </label>
      {payer === 'me' ? <label>Paid from account
        <Select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
          <option value="">Choose account</option>{usableAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
      </Select>
      </label> : <SplitFriendPicker label="Friend who paid" name={payerName} friendId={payerFriendId}
        friends={friends} usedFriendIds={new Set(people.map((person) => person.friendId).filter((id): id is string => Boolean(id)))}
        onChange={(friend, typedName) => { setPayerFriendId(friend?.id ?? null); setPayerName(friend?.name ?? typedName ?? ''); }} />}
      <label>Expense category for my share
        <Select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
          <option value="">Choose category</option>{expenseCategories.map((category) => <option key={category.id} value={category.id}>{category.emoji} {category.name}</option>)}
        </Select>
      </label>
    </div>
    </section>
    </div>
    <section className="split-form-section split-share-section">
    <div className="split-shares-heading">
      <div className="split-section-title"><h3>Shares</h3></div>
      <div className="split-share-controls">
      <label>Friends <input type="number" min="1" max="30" value={people.length} onChange={(event) => changeCount(Number(event.target.value))} /></label>
      <button className="secondary-button" type="button" onClick={() => distribute()}><Equal size={15} /> Split equally</button>
      </div>
    </div>
    <div className="split-share-row split-own-share">
      <div className="split-own-name"><strong>My share</strong>
      <small>{payer === 'me' ? 'Your personal expense' : 'Your share to pay'}</small></div>
      <label>Amount (₹)<RupeeInput value={myShare} onValueChange={setMyShare} placeholder="0" /></label>
    </div>
    {people.map((part, index) => <div className="split-share-row" key={index}>
      <SplitFriendPicker label={`Friend ${index + 1}`} name={part.name} friendId={part.friendId} friends={friends}
        usedFriendIds={new Set([...people.filter((_, personIndex) => personIndex !== index).map((person) => person.friendId),
          payer === 'friend' ? payerFriendId : null].filter((id): id is string => Boolean(id)))}
        onChange={(friend, typedName) => changePerson(index, { friendId: friend?.id ?? null, name: friend?.name ?? typedName ?? '' })} />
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
  const [time, setTime] = useState(currentTimeKey());
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const requestId = useRef(crypto.randomUUID());
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = parseAmount(amount);
    if (!Number.isFinite(value) || value <= 0 || value > outstanding) return setError('Enter an amount within the unpaid balance.');
    if (!accountId) return setError('Choose an account.');
    if (!date || date < bill.billDate || !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time))
      return setError('Choose a date on or after the bill and a valid time.');
    setSaving(true);
    setError('');
    try {
      await recordSplitPayment({ billId: bill.id, participantId, accountId, amount: value, paidOn: date, paidTime: time }, requestId.current);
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
    <DatePicker label="Date" value={date} min={bill.billDate} onChange={setDate} />
    <TimePicker label="Payment time" value={time} onChange={setTime} clearable={false} disabled={saving} />
    {error ? <p className="form-error" role="alert">{error}</p> : null}
    <div><button className="primary-button" disabled={saving} type="submit">{saving ? 'Saving…' : 'Record payment'}</button>
      <button className="text-button" disabled={saving} type="button" onClick={onCancel}>Cancel</button></div>
  </fieldset></form>;
}

function WaiverForm({ bill, participantId, categories, standardTypes, onSaved, onCancel }: {
  bill: SplitBill; participantId: string | null; categories: CategoryOption[]; standardTypes: StandardTransactionType[];
  onSaved: () => void | Promise<void>; onCancel: () => void;
}) {
  const outstanding = splitOutstanding(bill, participantId ?? undefined);
  const expenseType = standardTypes.find((type) => type.kind === 'expense');
  const choices = expenseType ? categoriesFor(categories.filter(isUsable), expenseType.id) : [];
  const defaultCategory = bill.participants.find((part) => part.id === participantId)?.categoryId ?? bill.categoryId;
  const [amount, setAmount] = useState(String(outstanding));
  const [date, setDate] = useState(todayKey());
  const [time, setTime] = useState(currentTimeKey());
  const [category, setCategory] = useState(choices.some((item) => item.id === defaultCategory) ? defaultCategory : '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(crypto.randomUUID());
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = parseAmount(amount);
    if (!Number.isFinite(value) || value <= 0 || value > outstanding) return setError('Enter an amount within the unpaid balance.');
    if (!date || date < bill.billDate || !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time))
      return setError('Choose a date on or after the bill and a valid time.');
    if (bill.payer === 'me' && !choices.some((item) => item.id === category)) return setError('Choose an expense category.');
    setSaving(true); setError('');
    try {
      await recordSplitWaiver({ billId: bill.id, participantId, amount: value, date, time,
        categoryId: bill.payer === 'me' ? category : null }, requestId.current);
      await onSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not waive this amount.'); setSaving(false);
    }
  }
  return <form className="split-payment-form split-waiver-form" onSubmit={(event) => void submit(event)}>
    <fieldset disabled={saving} className="split-payment-fields">
      <div className="split-payment-title"><Ban size={16} /><span>Waive amount</span><small>{formatMoney(outstanding)} outstanding</small></div>
      <label>Amount to waive (₹)<RupeeInput value={amount} onValueChange={setAmount} /></label>
      <DatePicker label="Waiver date" value={date} min={bill.billDate} onChange={setDate} />
      <TimePicker label="Waiver time" value={time} onChange={setTime} clearable={false} disabled={saving} />
      {bill.payer === 'me' ? <label className="split-waiver-category">Expense category<Select value={category} onChange={(event) => setCategory(event.target.value)}>
        <option value="">Choose category</option>{choices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </Select></label> : null}
      <p className="form-hint split-waiver-note">{bill.payer === 'me'
        ? 'Adds the waived amount to your expenses at the selected date and time. Your bank balance stays unchanged because you already paid the bill.'
        : 'Clears this part of your debt. No expense or bank transaction is created.'}</p>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div><button className="primary-button" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Confirm waiver'}</button>
        <button className="text-button" type="button" onClick={onCancel} disabled={saving}>Cancel</button></div>
    </fieldset>
  </form>;
}

export function SplitPage({ accounts, categories, standardTypes, onChanged, startNew = false, billId, mobile = false }: {
  accounts: Account[]; categories: CategoryOption[]; standardTypes: StandardTransactionType[];
  onChanged?: () => void | Promise<void>; startNew?: boolean; billId?: string; mobile?: boolean;
}) {
  const ownerId = useCurrentFinanceProfile()?.id;
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const baseListPath = mobile ? `${mobilePath}?view=splits` : viewPaths.splits;
  const previousList = (location.state as { splitListPath?: string } | null)?.splitListPath;
  const listPath = previousList?.startsWith(baseListPath + (mobile ? '&' : '?')) ? previousList : baseListPath;
  const requestedRange = params.get('period') ?? 'monthly';
  const range: AnalyticsRange = Object.prototype.hasOwnProperty.call(analyticsPeriods, requestedRange) ? requestedRange as AnalyticsRange : 'monthly';
  const requestedOffset = Number(params.get('offset') ?? 0);
  const offset = Number.isInteger(requestedOffset) && requestedOffset <= 0 && requestedOffset >= -1000 ? requestedOffset : 0;
  const monthly = rangeForPreset('monthly');
  const customFrom = params.get('from') ?? monthly.from;
  const customTo = params.get('to') ?? monthly.to;
  const { from, to } = range === 'custom' ? { from: customFrom, to: customTo }
    : range === 'all' ? { from: '', to: '' } : rangeForPreset(range, offset);
  const validRange = range === 'all' || Boolean(from && to && from <= to);
  const searchInput = params.get('search') ?? '';
  const [search, setSearch] = useState(searchInput.trim());
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<SplitBill | 'new' | null>(startNew ? 'new' : null);
  const [paying, setPaying] = useState<string | null>(null);
  const [waiving, setWaiving] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { setPage(0); }, [from, to]);
  useEffect(() => {
    const timer = window.setTimeout(() => { setSearch(searchInput.trim()); setPage(0); }, 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);
  function changeFilters(patch: Record<string, string>, replace = false) {
    setPage(0);
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(patch)) {
        if (value || key === 'from' || key === 'to') next.set(key, value); else next.delete(key);
      }
      return next;
    }, { replace });
  }
  const request = useCallback(async (signal: AbortSignal) => {
    if (!ownerId) return [];
    if (!billId) return loadSplitBills(ownerId, { from, to, search }, page * 50, signal);
    const bill = await loadSplitBill(billId, ownerId, signal);
    return bill ? [bill] : [];
  }, [billId, ownerId, page, from, to, search]);
  const { data: bills, error: loadError, loading } = useFinanceReport(billId || validRange ? request : null, revision);
  const totalsRequest = useMemo(() => !billId && !editing && ownerId && validRange
    ? (signal: AbortSignal) => loadSplitBillTotals({ from, to, search }, signal) : null,
  [billId, editing, ownerId, validRange, from, to, search]);
  const totals = useFinanceReport(totalsRequest, revision);
  const accountNames = useMemo(() => new Map(accounts.map((account) => [account.id, account.name])), [accounts]);

  async function changed() {
    setEditing(null);
    setPaying(null);
    setWaiving(null);
    setRevision((value) => value + 1);
    await onChanged?.();
  }

  async function removeBill(bill: SplitBill) {
    if (!window.confirm(`Delete “${bill.name}” and all its split payments? Account balances will be recalculated.`)) return;
    setError('');
    try {
      await deleteSplitBill(bill.id);
      await changed();
      if (billId) navigate(listPath, { replace: true });
    }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not delete the bill.'); }
  }

  async function removePayment(payment: SplitPayment) {
    if (!window.confirm(payment.kind === 'waiver'
      ? 'Undo this waiver? Its expense, if any, will be removed and the amount will be owed again.'
      : 'Remove this payment and recalculate account balances?')) return;
    setError('');
    try { await deleteSplitPayment(payment.id); await changed(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not remove the payment.'); }
  }

  if (editing) return <section className="surface-card split-page split-editor">
    <div className="split-page-heading"><div>
      <h2>{editing === 'new' ? 'Split a bill' : 'Edit split bill'}</h2><p>Enter the bill and each person’s share.</p></div></div>
    <SplitBillForm key={editing === 'new' ? 'new' : editing.id} accounts={accounts} categories={categories}
      standardTypes={standardTypes} bill={editing === 'new' ? undefined : editing}
      onSaved={changed} onCancel={() => setEditing(null)} />
  </section>;

  return <section className="split-page">
    {billId ? <Link className="text-button split-back" to={listPath}><ArrowLeft size={16} /> Back to bills</Link> : <div className="split-page-heading"><div><h2>Your bills</h2>
      <p>Your share and outstanding payments.</p></div>
      <div className="split-page-heading-actions"><Link className="secondary-button" to={viewPaths['split-friends']}>Friends</Link>
        <button className="primary-button" type="button" onClick={() => setEditing('new')}><Plus size={17} /> Split a bill</button></div>
    </div>}
    {!billId ? <div className="surface-card analytics-controls split-period-controls">
      <FinancePeriodControls range={range} onRange={(value) => changeFilters({ period: value, offset: '' })}
        offset={offset} onOffset={(value) => changeFilters({ offset: value ? String(value) : '' })} from={from} to={to}
        customFrom={customFrom} customTo={customTo} onFrom={(value) => changeFilters({ from: value })} onTo={(value) => changeFilters({ to: value })}
        search={searchInput} onSearch={(value) => changeFilters({ search: value }, true)} periodLabel="Split bill period" searchLabel="Search split bills" />
    </div> : null}
    {!billId ? <div className="metrics-grid split-totals">
      <Metric label="Total receivables" value={totals.data ? formatMoney(totals.data.receivable) : '—'}
        foot="Still owed by friends for bills in this period" icon={<ArrowDownLeft size={17} />} />
      <Metric label="Total received" value={totals.data ? formatMoney(totals.data.received) : '—'}
        foot="Repayments received in selected period" icon={<ArrowDownLeft size={17} />} />
      <Metric label="Total waived off" value={totals.data ? formatMoney(totals.data.waived) : '—'}
        foot="All split amounts waived in selected period" icon={<Ban size={17} />} />
    </div> : null}
    {!billId && totals.error ? <p className="form-error" role="alert">{totals.error}</p> : null}
    {!billId && !validRange ? <p className="form-error" role="alert">Choose both dates in a valid range.</p> : null}
    {error || loadError ? <p className="form-error" role="alert">{error || loadError}</p> : null}
    {loading ? <p className="card-note" role="status">Loading split bills…</p> : null}
    {bills?.length === 0 ? <div className="surface-card split-empty"><ReceiptText size={23} /><h3>{billId ? 'Split bill unavailable' : 'No split bills found'}</h3><p>{billId ? 'This bill may have been deleted or is unavailable to your account.' : 'Try another period or search, or add a split bill.'}</p></div> : null}
    <div className={billId ? 'split-detail-container' : 'split-bill-list'}>{bills?.map((bill) => {
      const outstanding = bill.payer === 'me'
        ? bill.participants.reduce((sum, part) => sum + Math.round(splitOutstanding(bill, part.id) * 100), 0) / 100
        : splitOutstanding(bill);
      const hasPayments = bill.payments.length > 0;
      const ownWaived = bill.payer === 'friend' ? splitWaived(bill) : 0;
      const overview = <>
          <span className="split-bill-name"><strong>{bill.name}</strong><small>{formatDate(bill.billDate)} <i /> {bill.participants.length + 1} people</small>
            <span className={`split-status${outstanding === 0 ? ' settled' : ''}`}>{outstanding === 0 ? 'Settled' : bill.payer === 'me' ? 'You paid' : `${bill.payerName} paid`}</span></span>
          <span className="split-bill-summary-amounts"><span><small>Full bill</small><strong>{formatMoney(bill.total)}</strong></span>
            <span><small>My share</small><strong>{formatMoney(bill.myShare)}</strong></span>
            <span className="split-bill-amount"><small>{bill.payer === 'me' ? 'To receive' : 'To pay'}</small><strong>{formatMoney(outstanding)}</strong></span></span>
        </>;
      if (!billId) return <Link className="split-bill-link" to={splitBillPath(bill.id, mobile)} state={{ splitListPath: location.pathname + location.search }} key={bill.id} aria-label={`View ${bill.name}`}>
        {overview}<ChevronRight size={16} className="split-chevron" />
      </Link>;
      return <article className="surface-card split-bill-page" key={bill.id}>
        <header className="split-bill-overview">{overview}</header>
        <div className="split-bill-detail"><div className="split-bill-stats">
          <span>{bill.payer === 'me' ? 'Paid from' : 'Paid by'} <strong>{bill.payer === 'me' ? accountNames.get(bill.accountId ?? '') ?? 'Account' : bill.payerName}</strong></span></div>
          <div className="split-detail-heading"><h3>{bill.payer === 'me' ? 'Repayments' : 'Shares & payments'}</h3><span>{bill.participants.length + 1} people</span></div>
          <div className="split-person-list">
            {bill.payer === 'friend' ? <div className="split-person"><div className="split-person-info"><strong>My payment to {bill.payerName}</strong>
              <small>{formatMoney(Math.round((bill.myShare - outstanding - ownWaived) * 100) / 100)} paid · {formatMoney(outstanding)} remaining</small>
              {ownWaived > 0 ? <small>{formatMoney(ownWaived)} waived</small> : null}</div>
              {outstanding > 0 ? <div className="split-person-actions"><button className="primary-button split-record-payment" type="button" onClick={() => { setPaying(bill.id); setWaiving(null); }}><Plus size={15} /> Record payment</button>
                <button className="secondary-button" type="button" onClick={() => { setWaiving(bill.id); setPaying(null); }}><Ban size={15} /> Waive amount</button></div> : null}
              {paying === bill.id ? <PaymentForm bill={bill} participantId={null} accounts={accounts}
                onSaved={changed} onCancel={() => setPaying(null)} /> : null}
              {waiving === bill.id ? <WaiverForm bill={bill} participantId={null} categories={categories} standardTypes={standardTypes}
                onSaved={changed} onCancel={() => setWaiving(null)} /> : null}</div> : null}
            {bill.participants.map((part) => {
              const remaining = splitOutstanding(bill, part.id);
              const waived = splitWaived(bill, part.id);
              const received = Math.round((part.share - remaining - waived) * 100) / 100;
              return <div className="split-person" key={part.id}><div className="split-person-info"><strong>{part.name}</strong>
                <small>{formatMoney(part.share)} share{part.note ? ` · ${part.note}` : ''}</small>
                {bill.payer === 'me' && received > 0 ? <small>{formatMoney(received)} received</small> : null}
                {bill.payer === 'me' && waived > 0 ? <small>{formatMoney(waived)} waived</small> : null}</div>
                {bill.payer === 'me' ? <div className="split-person-due"><strong>{formatMoney(remaining)}</strong><small>{remaining === 0 ? <><Check size={11} /> {waived > 0 ? 'Settled' : 'Received'}</> : waived > 0 ? 'Partly waived' : remaining < part.share ? 'Partly paid' : 'Awaiting payment'}</small></div> : <div className="split-person-due"><strong>{formatMoney(part.share)}</strong><small>Share of bill</small></div>}
                {bill.payer === 'me' && remaining > 0 ? <div className="split-person-actions"><button className="primary-button split-record-payment" type="button" onClick={() => { setPaying(part.id); setWaiving(null); }}><Plus size={15} /> Record repayment</button>
                  <button className="secondary-button" type="button" onClick={() => { setWaiving(part.id); setPaying(null); }}><Ban size={15} /> Waive amount</button></div> : null}
                {paying === part.id ? <PaymentForm bill={bill} participantId={part.id} accounts={accounts}
                  onSaved={changed} onCancel={() => setPaying(null)} /> : null}
                {waiving === part.id ? <WaiverForm bill={bill} participantId={part.id} categories={categories} standardTypes={standardTypes}
                  onSaved={changed} onCancel={() => setWaiving(null)} /> : null}</div>;
            })}
          </div>
          {bill.payments.length ? <section className="split-payment-history" aria-label="Payment & waiver history"><h3>Payment & waiver history <span>{bill.payments.length}</span></h3>
            {bill.payments.map((payment) => <div key={payment.id}><span>{payment.kind === 'waiver' ? 'Waived · ' : ''}{formatDate(payment.paidOn)}{payment.paidTime ? ` · ${formatTime(payment.paidTime)}` : recordedPaymentTime(payment) ? ` · Recorded at ${formatTime(recordedPaymentTime(payment)!)}` : ' · Time not recorded'}{payment.accountId ? ` · ${accountNames.get(payment.accountId) ?? 'Account'}` : ''}
              {bill.payer === 'me' ? ` · ${bill.participants.find((part) => part.id === payment.participantId)?.name ?? 'Friend'}` : ''}</span>
              <strong>{formatMoney(payment.amount)}</strong><button className="ghost-button danger" type="button" aria-label={payment.kind === 'waiver' ? 'Undo waiver' : 'Remove payment'} onClick={() => void removePayment(payment)}><Trash2 size={15} /></button></div>)}</section> : null}
          <div className="split-bill-actions"><button className="text-button" type="button" disabled={hasPayments} title={hasPayments ? 'Remove payments and waivers before editing' : undefined} onClick={() => setEditing(bill)}><Pencil size={15} /> Edit bill</button>
            <button className="text-button danger" type="button" onClick={() => void removeBill(bill)}><Trash2 size={15} /> Delete bill</button></div>
        </div>
      </article>;
    })}</div>
    {!billId && (page > 0 || bills?.length === 50) ? <div className="table-pagination"><button className="secondary-button" type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous page</button>
      <button className="secondary-button" type="button" disabled={(bills?.length ?? 0) < 50} onClick={() => setPage(page + 1)}>Next page</button></div> : null}
  </section>;
}

export function SplitFriendsPage() {
  const ownerId = useCurrentFinanceProfile()?.id;
  const [revision, setRevision] = useState(0);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [editingFriend, setEditingFriend] = useState<string | null>(null);
  const [linkChoices, setLinkChoices] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const friendsRequest = useCallback((signal: AbortSignal) => ownerId ? loadSplitFriends(ownerId, signal) : Promise.resolve([]), [ownerId]);
  const unlinkedRequest = useCallback((signal: AbortSignal) => loadUnlinkedSplitPeople(signal), []);
  const friendsReport = useFinanceReport(ownerId ? friendsRequest : null, revision);
  const unlinkedReport = useFinanceReport(ownerId ? unlinkedRequest : null, revision);
  const friends = friendsReport.data ?? [];
  const unlinked = unlinkedReport.data ?? [];

  function edit(friend: SplitFriend) {
    setEditingFriend(friend.id);
    setName(friend.name);
    setPhone(friend.phone ?? '');
    setError('');
  }

  async function saveFriend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) { setError('Enter your friend’s name.'); return; }
    setBusy(true); setError('');
    try {
      if (editingFriend) await updateSplitFriend(editingFriend, name, phone);
      else await createSplitFriend(name, phone);
      setName(''); setPhone(''); setEditingFriend(null); setRevision((current) => current + 1);
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not save this friend.'); }
    finally { setBusy(false); }
  }

  async function removeFriend(friend: SplitFriend) {
    if (!window.confirm(`Remove ${friend.name} from future friend selection? Their split history will stay.`)) return;
    setBusy(true); setError('');
    try { await archiveSplitFriend(friend.id); setRevision((current) => current + 1); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not remove this friend.'); }
    finally { setBusy(false); }
  }

  async function linkEntry(entry: UnlinkedSplitPerson) {
    const friendId = linkChoices[entry.participantId ?? entry.billId];
    if (!friendId) return;
    setBusy(true); setError('');
    try { await linkSplitPerson(entry, friendId); setRevision((current) => current + 1); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not link this split entry.'); }
    finally { setBusy(false); }
  }

  return <section className="split-page split-friends-page">
    <div className="split-page-heading"><div><h2>Friends</h2><p>Save friends for quicker split bills. Names can still be entered for a single bill.</p></div>
      <Link className="secondary-button" to={viewPaths.splits}><ArrowLeft size={15} /> Back to bills</Link></div>
    {error || friendsReport.error || unlinkedReport.error ? <p className="form-error" role="alert">{error || friendsReport.error || unlinkedReport.error}</p> : null}
    <section className="surface-card split-friends-card">
      <div className="split-section-title"><h3>{editingFriend ? 'Edit friend' : 'Add a friend'}</h3></div>
      <form className="split-friend-form" onSubmit={(event) => void saveFriend(event)}>
        <label>Friend’s name<input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} placeholder="Name" required /></label>
        <label>Phone number (optional)<input type="tel" value={phone} maxLength={32} onChange={(event) => setPhone(event.target.value)} placeholder="Phone number" /></label>
        <div className="split-friend-actions"><button className="primary-button" type="submit" disabled={busy}>{editingFriend ? 'Save changes' : 'Save friend'}</button>
          {editingFriend ? <button className="text-button" type="button" disabled={busy} onClick={() => { setEditingFriend(null); setName(''); setPhone(''); }}>Cancel edit</button> : null}</div>
      </form>
      <div className="split-friend-list" aria-label="Saved friends">
        {friends.map((friend) => <div className="split-friend-row" key={friend.id}>
          <div><strong>{friend.name}</strong>{friend.phone ? <small>{friend.phone}</small> : null}</div>
          <div><button className="text-button" type="button" disabled={busy} onClick={() => edit(friend)}><Pencil size={14} /> Edit</button>
            <button className="text-button danger" type="button" disabled={busy} onClick={() => void removeFriend(friend)}><Trash2 size={14} /> Remove</button></div>
        </div>)}
        {!friendsReport.loading && !friends.length ? <p className="card-note">No saved friends yet.</p> : null}
      </div>
    </section>
    <section className="surface-card split-friends-card">
      <div className="split-section-title"><h3>Link past split entries</h3><p>Connect older names to a saved friend. Editing that friend later will update the linked split history.</p></div>
      <div className="split-unlinked-list">
        {unlinked.map((entry) => {
          const key = entry.participantId ?? entry.billId;
          return <div className="split-unlinked-row" key={`${entry.billId}:${key}`}>
            <div><strong>{entry.name}</strong><small>{entry.billName} · {formatDate(entry.billDate)}</small></div>
            <Select aria-label={`Saved friend for ${entry.name} in ${entry.billName}`} value={linkChoices[key] ?? ''}
              onChange={(event) => setLinkChoices((current) => ({ ...current, [key]: event.target.value }))}>
              <option value="">Choose saved friend</option>{friends.map((friend) => <option key={friend.id} value={friend.id}>{friend.name}{friend.phone ? ` · ${friend.phone}` : ''}</option>)}
            </Select>
            <button className="secondary-button" type="button" disabled={busy || !linkChoices[key] || !friends.length} onClick={() => void linkEntry(entry)}>Link</button>
          </div>;
        })}
        {!unlinkedReport.loading && !unlinked.length ? <p className="card-note">All past split names are linked, or there are no split entries yet.</p> : null}
      </div>
    </section>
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
    <Link to={splitBillPath(bill.id)}>Manage split bill</Link>
  </div>;
}
