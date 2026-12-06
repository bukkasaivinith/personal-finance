import { useRef, useState, type FormEvent } from 'react';
import { ModalShell } from '@/components/ui';
import { Select } from '@/components/select';
import { RupeeInput } from '@/components/rupee-input';
import { formatMoney } from '@/lib/finance';
import { ipoLotPricePaise } from '@/lib/ipo-lot-allocations';
import { formatDematAccount, saveIpoApplicationResult, type IpoApplication, type IpoApplicationResult } from '@/lib/ipo-portfolio-api';
import { ipoProfitLossPaise } from '@/lib/ipo-portfolio-summary';

type ResultKind = 'allotted' | 'not_allotted';
const rupeeAmount = /^[0-9]{1,12}(\.[0-9]{0,2})?$/;

export function IpoResultForm({ application, onClose, onSaved }: {
  application: IpoApplication;
  onClose: () => void;
  onSaved: (result: IpoApplicationResult) => void;
}) {
  const [kind, setKind] = useState<ResultKind>(application.not_allotted ? 'not_allotted' : 'allotted');
  const [presentValue, setPresentValue] = useState(application.present_total_value == null ? '' : String(application.present_total_value));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const editing = application.not_allotted || ipoProfitLossPaise(application) != null;
  const notAllotted = kind === 'not_allotted';
  const total = !notAllotted && rupeeAmount.test(presentValue) ? Number(presentValue) : null;
  const cost = application.invested_amount ?? application.amount;
  const resultPaise = total == null ? null : ipoProfitLossPaise({ ...application, not_allotted: false, present_total_value: total });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    if (!notAllotted && total == null) {
      setError('Enter a present total value of zero or more with up to two decimal places.');
      return;
    }

    pending.current = true;
    setSaving(true);
    setError('');
    try {
      onSaved(await saveIpoApplicationResult(application.id, !notAllotted, total));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the IPO result.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  const close = () => { if (!pending.current) onClose(); };
  return (
    <ModalShell eyebrow="IPO portfolio" title={editing ? 'Edit IPO result' : 'Record IPO result'} labelId="ipo-result-title" onClose={close}>
      <form className="modal-form" onSubmit={submit} noValidate>
        <p className="modal-description">{application.company} · {formatDematAccount(application.holder, application.demat, application.broker)}</p>
        {application.friend_repayment?.received_on && <p className="form-hint">The recorded repayment is kept as received.</p>}
        <div className="form-grid">
          <label className="full-field">Result
            <Select aria-label="Result" value={kind} onChange={(event) => { setKind(event.target.value as ResultKind); setError(''); }} disabled={saving}>
              <option value="allotted">Allotted</option>
              <option value="not_allotted">Not allotted</option>
            </Select>
          </label>
          {notAllotted ? <label className="full-field">Amount (₹ per lot)
            <input value={formatMoney(ipoLotPricePaise(application.issue_price, application.lot_size) / 100)} readOnly />
          </label> : <label className="full-field">Present total value (₹)
            <RupeeInput value={presentValue} onValueChange={(value) => { setPresentValue(value); setError(''); }} disabled={saving} required />
          </label>}
        </div>
        {!notAllotted ? <div className="ipo-lot-summary" aria-live="polite">
          <span>Investment cost <b>{formatMoney(cost)}</b></span>
          {resultPaise != null ? <span>{resultPaise > 0 ? 'Profit' : resultPaise < 0 ? 'Loss' : 'Break even'} <b>{formatMoney(Math.abs(resultPaise) / 100)}</b></span> : null}
        </div> : null}
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={close} disabled={saving}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? 'Saving…' : 'Save result'}</button>
        </div>
      </form>
    </ModalShell>
  );
}
