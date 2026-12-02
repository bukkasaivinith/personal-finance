import { useState } from 'react';
import { createFinanceAccessCode } from '@/lib/session-api';

export function FinanceAccessCode({ purpose }: { purpose: 'phone' | 'browser' }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const generate = async () => {
    setBusy(true);
    setError('');
    try {
      setCode(await createFinanceAccessCode(purpose));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create the access code.');
    } finally { setBusy(false); }
  };
  return <div>
    <button type="button" className="secondary-button" disabled={busy} onClick={() => void generate()}>
      {busy ? 'Creating code…' : purpose === 'phone' ? 'Generate phone pairing code' : 'Generate browser code'}
    </button>
    {code ? <p className="card-note" role="status">Code <strong><code>{code}</code></strong> · expires in 5 minutes</p> : null}
    {error ? <p className="form-error" role="alert">{error}</p> : null}
  </div>;
}
