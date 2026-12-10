import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDownLeft, ArrowUpRight, Pencil, PiggyBank, Plus, Trash2 } from 'lucide-react';
import { RupeeInput } from '@/components/rupee-input';
import { Select } from '@/components/select';
import { EmptyPanel, ModalShell } from '@/components/ui';
import { formatDate, formatMoney, type Account } from '@/lib/finance';
import { loadSavingsFundingAccounts } from '@/lib/finance-api';
import { loadSavingsMovements, manageSavingsMovement, recordSavingsMovement, type SavingsEntry, type SavingsMovement, type SavingsMovementDirection } from '@/lib/savings-api';

const activityDate = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

function EditSavingsMovement({ movement, fundingAccounts, onClose, onSaved }: {
  movement: SavingsMovement;
  fundingAccounts: Pick<Account, 'id' | 'name'>[];
  onClose: () => void;
  onSaved: (account: SavingsEntry, updated: SavingsMovement) => void;
}) {
  const [amount, setAmount] = useState(String(movement.amount));
  const [note, setNote] = useState(movement.note);
  const [accountId, setAccountId] = useState(movement.finance_account_id ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^[0-9]{1,12}(\.[0-9]{0,2})?$/.test(amount) || Number(amount) <= 0) {
      setError('Enter an amount greater than zero with up to two decimal places.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const account = await manageSavingsMovement(movement.id, 'edit', Number(amount), note, accountId || null);
      onSaved(account, { ...movement, amount: Number(amount), note: note.trim(), finance_account_id: accountId || null,
        finance_account_name: fundingAccounts.find((item) => item.id === accountId)?.name ?? null });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not update this savings transaction.');
    } finally { setSaving(false); }
  }
  return <ModalShell eyebrow="Savings" title="Edit savings transaction" labelId="edit-savings-movement" onClose={onClose}>
    <form className="modal-form" onSubmit={submit}>
      <div className="form-grid">
        <label className="full-field">Amount (₹)<RupeeInput value={amount} onValueChange={setAmount} disabled={saving} /></label>
        <label className="full-field">{movement.direction === 'deposit' ? 'From account' : 'To account'}
          <Select value={accountId} onChange={(event) => setAccountId(event.target.value)} disabled={saving}>
            <option value="">Record without an account</option>
            {fundingAccounts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
        </label>
        <label className="full-field">Note (optional)<input value={note} onChange={(event) => setNote(event.target.value)} maxLength={140} disabled={saving} /></label>
      </div>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="modal-actions">
        <button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Cancel</button>
        <button type="submit" className="primary-button" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
      </div>
    </form>
  </ModalShell>;
}

function SavingsMovementForm({ account, direction, fundingAccounts, onClose, onSave }: {
  account: SavingsEntry;
  direction: SavingsMovementDirection;
  fundingAccounts: Pick<Account, 'id' | 'name'>[];
  onClose: () => void;
  onSave: (account: SavingsEntry, movement: SavingsMovement) => void;
}) {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [financeAccountId, setFinanceAccountId] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const requestId = useRef('');
  const withdrawing = direction === 'withdrawal';
  const accountLabel = withdrawing ? 'To account' : 'From account';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    if (!/^[0-9]{1,12}(\.[0-9]{0,2})?$/.test(amount) || Number(amount) <= 0) {
      setError('Enter an amount greater than zero.');
      return;
    }
    if (withdrawing && Number(amount) > account.balance) {
      setError('The withdrawal exceeds this account’s savings balance.');
      return;
    }
    pending.current = true;
    setSaving(true);
    setError('');
    requestId.current ||= crypto.randomUUID();
    try {
      const result = await recordSavingsMovement(account.id, requestId.current, direction, Number(amount), note.trim(), financeAccountId || null);
      onSave(result.account, result.movement);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not record this entry.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  const close = () => { if (!pending.current) onClose(); };
  return (
    <ModalShell eyebrow={account.name} title={withdrawing ? 'Withdraw savings' : 'Add savings'} labelId="savings-movement-title" onClose={close}>
      <form className="modal-form" onSubmit={submit}>
        {withdrawing ? <p className="modal-description">{formatMoney(account.balance)} available in this savings account.</p> : null}
        <div className="form-grid">
          <label className="full-field">Amount (₹)
            <RupeeInput value={amount} onValueChange={(value) => { setAmount(value); requestId.current = ''; }} autoFocus disabled={saving} />
          </label>
          <label className="full-field">{accountLabel}
            <Select aria-label={accountLabel} value={financeAccountId} onChange={(event) => { setFinanceAccountId(event.target.value); requestId.current = ''; }} disabled={saving}>
              <option value="">Record without an account</option>
              {fundingAccounts.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </Select>
          </label>
          <label className="full-field">Note (optional)
            <input value={note} onChange={(event) => { setNote(event.target.value); requestId.current = ''; }} maxLength={140} disabled={saving} />
          </label>
        </div>
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={close} disabled={saving}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? 'Saving…' : withdrawing ? 'Record withdrawal' : 'Record savings'}</button>
        </div>
      </form>
    </ModalShell>
  );
}

export function SavingsAccountHistory({ account, ownerId, location, onAccountChanged, onNotify }: {
  account: SavingsEntry;
  ownerId: string;
  location: string;
  onAccountChanged: (account: SavingsEntry) => void;
  onNotify: (message: string) => void;
}) {
  const [movements, setMovements] = useState<SavingsMovement[]>();
  const [fundingAccounts, setFundingAccounts] = useState<Pick<Account, 'id' | 'name'>[]>([]);
  const [loadError, setLoadError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [direction, setDirection] = useState<SavingsMovementDirection>();
  const [editing, setEditing] = useState<SavingsMovement>();
  const [deleting, setDeleting] = useState('');

  useEffect(() => {
    let active = true;
    void Promise.all([loadSavingsMovements(account.id), loadSavingsFundingAccounts(ownerId)]).then(([history, accounts]) => {
      if (active) {
        setMovements(history);
        setFundingAccounts(accounts);
      }
    }).catch((caught: unknown) => {
      if (active) setLoadError(caught instanceof Error ? caught.message : 'Could not load your savings history.');
    });
    return () => { active = false; };
  }, [account.id, ownerId, loadAttempt]);

  function saved(updatedAccount: SavingsEntry, movement: SavingsMovement) {
    setMovements((current) => [movement, ...(current ?? []).filter((item) => item.id !== movement.id)]
      .sort((a, b) => b.recorded_at.localeCompare(a.recorded_at) || b.id.localeCompare(a.id)));
    onAccountChanged(updatedAccount);
    setDirection(undefined);
    onNotify(movement.direction === 'deposit' ? 'Savings added.' : 'Withdrawal recorded.');
  }

  async function remove(movement: SavingsMovement) {
    if (deleting || !window.confirm('Delete this savings transaction? The savings and linked account balances will be recalculated.')) return;
    setDeleting(movement.id);
    try {
      const updatedAccount = await manageSavingsMovement(movement.id, 'delete');
      setMovements((current) => current?.filter((item) => item.id !== movement.id));
      onAccountChanged(updatedAccount);
      onNotify('Savings transaction deleted.');
    } catch (caught) {
      onNotify(caught instanceof Error ? caught.message : 'Could not delete this savings transaction.');
    } finally { setDeleting(''); }
  }

  return (
    <section className="surface-card" aria-labelledby="savings-account-title">
      <div className="card-title-row savings-history-heading">
        <div>
          <h3 id="savings-account-title">
            {account.emoji ? <><span className="savings-emoji" aria-hidden="true">{account.emoji}</span>{' '}</> : null}
            {account.name}
          </h3>
          <p>{[location, account.storage_details].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="savings-history-actions">
          <strong className="account-balance">{formatMoney(account.balance)} balance</strong>
          <button type="button" className="secondary-button" disabled={!movements || account.balance === 0} onClick={() => setDirection('withdrawal')}>
            <ArrowUpRight size={15} /> Withdraw savings
          </button>
          <button type="button" className="primary-button" disabled={!movements} onClick={() => setDirection('deposit')}>
            <Plus size={15} /> Add savings
          </button>
        </div>
      </div>
      {loadError ? (
        <EmptyPanel icon={<PiggyBank size={20} />} title="Savings history unavailable" description={loadError}
          action={<button type="button" className="secondary-button" onClick={() => { setLoadError(''); setLoadAttempt((value) => value + 1); }}>Try again</button>} />
      ) : !movements ? (
        <p className="card-note" role="status">Loading history…</p>
      ) : (
        <div className="account-list" aria-label="Savings history, newest first">
          {movements.map((movement) => {
            const deposit = movement.direction === 'deposit';
            return <div className="account-row" key={movement.id}>
              <span className="account-icon" aria-hidden="true">{deposit ? <ArrowDownLeft size={17} /> : <ArrowUpRight size={17} />}</span>
              <span className="account-info">
                <b>{deposit ? 'Savings added' : 'Savings withdrawn'}</b>
                <small>{[activityDate.format(new Date(movement.recorded_at)),
                  movement.finance_account_name && (deposit ? 'From ' : 'To ') + movement.finance_account_name,
                  movement.note].filter(Boolean).join(' · ')}</small>
              </span>
              <span className={`account-balance ${deposit ? 'positive' : 'negative'}`}><b>{deposit ? '+' : ''}{formatMoney(deposit ? movement.amount : -movement.amount)}</b></span>
              <div className="item-actions">
                <button type="button" className="ghost-button" disabled={Boolean(deleting)} onClick={() => setEditing(movement)} aria-label={`Edit savings transaction ${formatDate(movement.recorded_at.slice(0, 10))}`}><Pencil size={15} /> Edit</button>
                <button type="button" className="ghost-button danger" disabled={Boolean(deleting)} onClick={() => void remove(movement)} aria-label={`Delete savings transaction ${formatDate(movement.recorded_at.slice(0, 10))}`}><Trash2 size={15} /> {deleting === movement.id ? 'Deleting…' : 'Delete'}</button>
              </div>
            </div>;
          })}
          <div className="account-row">
            <span className="account-icon" aria-hidden="true"><PiggyBank size={17} /></span>
            <span className="account-info"><b>Opening balance</b><small>{formatDate(account.saved_on)}</small></span>
            <span className="account-balance"><b>{formatMoney(account.amount)}</b></span>
          </div>
        </div>
      )}
      {direction ? <SavingsMovementForm account={account} direction={direction} fundingAccounts={fundingAccounts}
        onClose={() => setDirection(undefined)} onSave={saved} /> : null}
      {editing ? <EditSavingsMovement movement={editing} fundingAccounts={fundingAccounts} onClose={() => setEditing(undefined)}
        onSaved={(updatedAccount, updated) => {
          setMovements((current) => current?.map((item) => item.id === updated.id ? updated : item));
          onAccountChanged(updatedAccount);
          setEditing(undefined);
          onNotify('Savings transaction updated.');
        }} /> : null}
    </section>
  );
}
