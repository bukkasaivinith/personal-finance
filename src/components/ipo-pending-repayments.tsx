import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Home, Hourglass } from 'lucide-react';
import { Link } from 'react-router';
import { EmptyPanel, ModalShell } from '@/components/ui';
import { formatDate, formatMoney } from '@/lib/finance';
import { loadPendingIpoRepayments, type PendingIpoRepayment } from '@/lib/ipo-portfolio-api';
import { viewPaths } from '@/lib/navigation';
import './ipo-portfolio.css';

const reminderSessionKey = 'finance:ipo-repayment-reminder-session';

export function IpoRepaymentReminder({ sessionId }: { sessionId: string }) {
  const [repayments, setRepayments] = useState<PendingIpoRepayment[]>([]);

  useEffect(() => {
    if (sessionStorage.getItem(reminderSessionKey) === sessionId) return;
    const controller = new AbortController();
    void loadPendingIpoRepayments(controller.signal).then((rows) => {
      if (controller.signal.aborted) return;
      sessionStorage.setItem(reminderSessionKey, sessionId);
      setRepayments(rows);
    }).catch(() => {
      // Leave the reminder eligible for the next visit if the first request fails.
    });
    return () => controller.abort();
  }, [sessionId]);

  if (!repayments.length) return null;
  return (
    <ModalShell eyebrow="IPO" title="Pending IPO repayments" labelId="ipo-repayment-reminder-title" onClose={() => setRepayments([])}>
      <ul className="account-list ipo-repayment-reminder-list">
        {repayments.map((repayment) => (
          <li className="account-row" key={repayment.application_id}>
            <span className="account-info"><b>{repayment.holder}</b><small>{repayment.company}</small></span>
            <span className="account-balance"><b>{formatMoney(repayment.amount_due)}</b>
              {repayment.result_recorded_on ? <small>Since {formatDate(repayment.result_recorded_on)}</small> : null}
            </span>
          </li>
        ))}
      </ul>
      <div className="modal-actions">
        <Link className="primary-button" to={viewPaths['ipo-repayments']}>View pending repayments</Link>
      </div>
    </ModalShell>
  );
}

export function IpoPendingRepayments({ dashboard = false }: { dashboard?: boolean }) {
  const [repayments, setRepayments] = useState<PendingIpoRepayment[]>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void loadPendingIpoRepayments(controller.signal).then((rows) => {
      if (!controller.signal.aborted) setRepayments(rows);
    }).catch((caught: unknown) => {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : 'Could not load pending repayments.');
    });
    return () => controller.abort();
  }, [attempt]);

  if (dashboard && repayments?.length === 0) {
    return <section className="surface-card"><div className="empty-panel">
      <i className="metric-icon" aria-hidden="true"><Home size={20} /></i>
      <h2>This feature is yet to come.</h2>
    </div></section>;
  }

  return (
    <>
      {!dashboard ? <div className="ipo-subpage-actions">
        <Link className="text-button" to={viewPaths['ipo-portfolio']}><ArrowLeft size={15} aria-hidden="true" /> Back to portfolio</Link>
      </div> : null}
      <section className="surface-card" aria-labelledby="pending-ipo-repayments-title">
        <div className="card-title-row">
          <h3 id="pending-ipo-repayments-title">{dashboard ? 'Pending IPO repayments' : 'Awaiting payment'}</h3>
          {dashboard && repayments?.length ? <Link className="text-button" to={viewPaths['ipo-repayments']}>
            View pending repayments <ArrowUpRight size={15} aria-hidden="true" />
          </Link> : null}
        </div>
        {error ? <>
          <p className="form-error" role="alert">{error}</p>
          <button className="text-button" type="button" onClick={() => { setError(''); setAttempt((current) => current + 1); }}>Try again</button>
        </> : !repayments ? <p className="card-note" role="status">Loading pending repayments…</p>
          : repayments.length === 0 ? <EmptyPanel icon={<Hourglass size={20} />} title="No pending repayments"
            description="Unpaid amounts appear here after you record the IPO result." />
            : <div className="table-scroll">
              <table aria-labelledby="pending-ipo-repayments-title">
                <thead><tr><th scope="col">Friend</th><th scope="col">Company</th><th scope="col" className="amount-column">Amount due</th><th scope="col">Waiting since</th></tr></thead>
                <tbody>{repayments.map((repayment) => (
                  <tr key={repayment.application_id}>
                    <td><b>{repayment.holder}</b></td>
                    <td>{repayment.company}</td>
                    <td className="amount-column">{formatMoney(repayment.amount_due)}</td>
                    <td>{repayment.result_recorded_on ? <time dateTime={repayment.result_recorded_on}>{formatDate(repayment.result_recorded_on)}</time> : 'Date unavailable'}
                      {repayment.days_waiting != null ? <div className="ipo-application-detail">
                        {repayment.days_waiting === 0 ? 'Today' : `${repayment.days_waiting} ${repayment.days_waiting === 1 ? 'day' : 'days'}`}
                      </div> : null}
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </div>}
      </section>
    </>
  );
}
