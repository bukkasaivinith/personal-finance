import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Eye, EyeOff } from 'lucide-react';
import { Select } from '@/components/select';
import { ModalShell } from '@/components/ui';
import { formatDate } from '@/lib/finance';
import { formatDematAccount, revealIpoDematPan, type IpoApplication } from '@/lib/ipo-portfolio-api';
import { ipoTodayKey } from '@/lib/ipo-portfolio-summary';

// Fixed destinations. Never add holder information, PANs or session data to these URLs.
const lookupSites = [
  { name: 'NSE India', url: 'https://www.nseindia.com/invest/check-trades-bids-verify-ipo-bids' },
  { name: 'KFin Technologies', url: 'https://ipostatus.kfintech.com/' },
  { name: 'MUFG Intime', url: 'https://in.mpms.mufg.com/Initial_Offer/public-issues.html' },
] as const;

function SavedPan({ dematId }: { dematId: string }) {
  const [pan, setPan] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController>();
  useEffect(() => {
    function conceal() {
      request.current?.abort();
      request.current = undefined;
      setPan('');
      setBusy(false);
    }
    function onVisibility() { if (document.hidden) conceal(); }
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', conceal);
    return () => {
      request.current?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', conceal);
    };
  }, []);
  useEffect(() => {
    if (!pan) return;
    const timeout = window.setTimeout(() => setPan(''), 30_000);
    return () => window.clearTimeout(timeout);
  }, [pan]);

  async function reveal() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setMessage('');
    try {
      const value = await revealIpoDematPan(dematId, controller.signal);
      if (controller.signal.aborted || document.hidden) return;
      if (value) setPan(value);
      else setMessage('No PAN saved for this demat account. You can still check on the official site.');
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : 'Could not load the saved PAN.');
    } finally {
      if (request.current === controller) { request.current = undefined; setBusy(false); }
    }
  }
  return <div className="ipo-lookup-pan">
    {pan ? <><span className="ipo-pan-value" aria-label="Saved PAN">{pan}</span>
      <button type="button" className="text-button" onClick={() => setPan('')}><EyeOff size={15} /> Hide PAN</button></>
      : <button type="button" className="text-button" disabled={busy} onClick={() => void reveal()}>
        <Eye size={15} /> {busy ? 'Loading…' : 'Show saved PAN'}
      </button>}
    {message ? <p className="form-hint" role="status">{message}</p> : null}
  </div>;
}

export function IpoAllotmentCheck({ application, activeDematId, onClose, onRecord }: {
  application: IpoApplication;
  activeDematId?: string;
  onClose: () => void;
  onRecord: () => void;
}) {
  const [siteName, setSiteName] = useState<string>(lookupSites[0].name);
  const site = lookupSites.find((item) => item.name === siteName) ?? lookupSites[0];
  const upcoming = application.allotment_date && application.allotment_date > ipoTodayKey();
  return <ModalShell eyebrow="IPO portfolio" title="Check allotment" labelId="ipo-lookup-title" onClose={onClose}>
    <div className="modal-form ipo-lookup">
      <p className="ipo-lookup-account"><strong>{application.company}</strong><br />
        {formatDematAccount(application.holder, application.demat, application.broker)}</p>
      {upcoming && application.allotment_date ? <p className="form-hint">Allotment is scheduled for {formatDate(application.allotment_date)}. The result may still be pending.</p> : null}
      <label>Official lookup site
        <Select aria-label="Official lookup site" value={site.name} onChange={(event) => setSiteName(event.target.value)}>
          {lookupSites.map(({ name }) => <option key={name} value={name}>{name}</option>)}
        </Select>
      </label>
      <p className="form-hint">{site.name === 'NSE India'
        ? 'For bids placed on NSE, select the issue symbol and enter the applicant’s PAN or application number.'
        : 'Select this company on its registrar’s site and enter the applicant details requested there.'}
        {' '}For another registrar, find its name and website in the company’s{' '}
        <a href="https://www.sebi.gov.in/filings/public-issues.html" target="_blank" rel="noopener noreferrer">offer document</a>.
      </p>
      {activeDematId ? <SavedPan dematId={activeDematId} /> : null}
      <a className="primary-button ipo-lookup-link" href={site.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
        Open {site.name} <ExternalLink size={15} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span>
      </a>
      <p className="form-hint">Your PAN is never sent to the lookup site automatically. If a result is unavailable, leave this application unchanged.</p>
      <div className="modal-actions">
        <button type="button" className="secondary-button" onClick={onClose}>Close lookup</button>
        {application.can_change !== false ? <button type="button" className="secondary-button" onClick={onRecord}>Record verified result</button> : null}
      </div>
    </div>
  </ModalShell>;
}
