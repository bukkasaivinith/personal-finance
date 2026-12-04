import { useRef, useState, type FormEvent } from 'react';
import { RupeeInput } from '@/components/rupee-input';
import { Select } from '@/components/select';
import { ModalShell } from '@/components/ui';
import { formatMoney, isUsable, type Account } from '@/lib/finance';
import { formatDematAccount, recordIpoFriendRepayment, type IpoApplication, type IpoFriendRepayment } from '@/lib/ipo-portfolio-api';

export function IpoRepaymentForm({ application, accounts, onClose, onSaved }: {
  application: IpoApplication;
  accounts: Account[];
  onClose: () => void;
  onSaved: (repayment: IpoFriendRepayment) => void;
}) {
  const receivingAccounts = accounts.filter((account) => isUsable(account) && !account.isLiability);
  const expected = application.friend_repayment?.expected_amount ?? application.amount;
  const [amount, setAmount] = useState(String(expected));
  const [receivingAccount, setReceivingAccount] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    if (!receivingAccount) { setError('Choose the account that received the money.'); return; }
    const received = Number(amount);
    if (!amount || !Number.isFinite(received) || received < 0 || received > 999999999999.99 || (received === 0 && expected > 0)) {
      setError('Enter the amount your friend returned.');
      return;
    }

    pending.current = true;
    setSaving(true);
    setError('');
    try {
      onSaved(await recordIpoFriendRepayment(application.id, receivingAccount, received));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not record the repayment.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  const close = () => { if (!pending.current) onClose(); };
  return (
    <ModalShell eyebrow="IPO portfolio" title="Confirm friend repayment" labelId="ipo-repayment-title" onClose={close}>
      <form className="modal-form" onSubmit={submit}>
        <p className="modal-description">{application.company} · {formatDematAccount(application.holder, application.demat, application.broker)}</p>
        <div className="form-grid">
          <label className="full-field">Amount received (₹)
            <RupeeInput value={amount} onValueChange={setAmount} disabled={saving} />
          </label>
          <label className="full-field">Receiving account
            <Select aria-label="Receiving account" value={receivingAccount} onChange={(event) => setReceivingAccount(event.target.value)} disabled={saving}>
              <option value="" disabled>Choose an account</option>
              {receivingAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </Select>
          </label>
        </div>
        <p className="form-hint">Confirm the final amount returned. This records the original {formatMoney(application.amount)} sent{application.funding_account_name ? ` from ${application.funding_account_name}` : ''} and credits the receiving account.</p>
        {receivingAccounts.length === 0 ? <p className="form-hint">Add a bank or cash account in Accounts to record a repayment.</p> : null}
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={close} disabled={saving}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving || receivingAccounts.length === 0}>
            {saving ? 'Saving…' : 'Record repayment'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}
