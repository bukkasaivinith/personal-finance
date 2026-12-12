import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Building2, ChevronRight, FileText, HandCoins, Hourglass, Pencil, Plus, Search, Trash2, TrendingDown, TrendingUp, Users, Wallet } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { AddIpoForm } from '@/components/add-ipo-form';
import { DatePicker } from '@/components/date-picker';
import { IpoDematAccounts } from '@/components/ipo-demat-accounts';
import { IpoRepaymentReminder } from '@/components/ipo-pending-repayments';
import { IpoRepaymentForm } from '@/components/ipo-repayment-form';
import { IpoResultForm } from '@/components/ipo-result-form';
import { Select } from '@/components/select';
import { EmptyPanel, Metric } from '@/components/ui';
import { formatDate, formatMoney, todayKey, type Account } from '@/lib/finance';
import { ipoLotPricePaise } from '@/lib/ipo-lot-allocations';
import { viewPaths } from '@/lib/navigation';
import { confirmSelfIpoUnblock, formatDematAccount, loadIpoPortfolio, loadSelfIpoUnblocks, removeIpoApplication, type IpoApplication, type IpoDematAccount, type IpoPortfolioData } from '@/lib/ipo-portfolio-api';
import { defaultIpoCustomRange, ipoPortfolioRange, ipoProfitLossPaise, ipoTodayKey, summarizeIpoPortfolio, summarizePendingIpoAmounts, type IpoPortfolioPeriod } from '@/lib/ipo-portfolio-summary';
import './ipo-portfolio.css';

function ProfitLoss({ value }: { value: number }) {
  const tone = value > 0 ? 'positive' : value < 0 ? 'negative' : '';
  const label = value > 0 ? 'Profit' : value < 0 ? 'Loss' : 'Break even';
  return <span className={`ipo-profit-loss ${tone}`}>{label} {formatMoney(Math.abs(value))}</span>;
}

function PendingIpoBreakdown({ pending, onRecordResult, onReceive }: {
  pending: ReturnType<typeof summarizePendingIpoAmounts>;
  onRecordResult: (application: IpoApplication) => void;
  onReceive: (application: IpoApplication) => void;
}) {
  const groups = [
    { id: 'ipo-awaiting-result', heading: 'Awaiting result', summary: pending.awaitingResult, action: 'Record result', onAction: onRecordResult },
    { id: 'ipo-awaiting-repayment', heading: 'Awaiting repayment', summary: pending.awaitingRepayment, action: 'Record repayment', onAction: onReceive },
  ];

  return (
    <section className="surface-card" id="pending-ipo-breakdown" aria-labelledby="pending-ipo-breakdown-title">
      <div className="card-title-row">
        <h3 id="pending-ipo-breakdown-title">Pending IPO breakdown</h3>
        <span className="ipo-application-detail">All time</span>
      </div>
      <div className="ipo-pending-groups">
        {groups.map(({ id, heading, summary, action, onAction }) => (
          <section key={id} aria-labelledby={id}>
            <div className="ipo-pending-group-heading">
              <h4 id={id}>{heading}</h4>
              <b>{formatMoney(summary.totalPaise / 100)}</b>
            </div>
            {summary.entries.length ? (
              <ul className="account-list ipo-pending-list">
                {summary.entries.map(({ application, amountPaise }) => {
                  const holder = formatDematAccount(application.holder, application.demat, application.broker);
                  return (
                    <li className="account-row" key={application.id}>
                      <span className="account-info"><b>{application.company}</b><small>{holder}</small></span>
                      <span className="account-balance"><b>{formatMoney(amountPaise / 100)}</b></span>
                      {(action === 'Record repayment' || application.can_change !== false) && (
                        <button className="text-button" type="button" onClick={() => onAction(application)}
                          aria-label={`${action} for ${application.company} · ${holder}`}>{action}</button>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : <p className="card-note">No applications {heading.toLowerCase()}.</p>}
          </section>
        ))}
      </div>
    </section>
  );
}

function IpoApplicationDetails({ title, applications, demats, unblocks, deleting, canAdd, onAdd, onBack, onEdit, onDelete, onRecordResult, onReceive, onUnblock }: {
  title: string;
  applications: IpoApplication[];
  demats: IpoDematAccount[];
  unblocks: string[] | undefined;
  deleting: string;
  canAdd: boolean;
  onAdd: (application: IpoApplication) => void;
  onBack: () => void;
  onEdit: (application: IpoApplication) => void;
  onDelete: (application: IpoApplication) => void;
  onRecordResult: (application: IpoApplication) => void;
  onReceive: (application: IpoApplication) => void;
  onUnblock: (application: IpoApplication) => void;
}) {
  const listings = new Map(applications.map((application) => [application.company_id, application]));
  const repayments = applications.flatMap((application) => application.friend_repayment
    ? [{ application, repayment: application.friend_repayment }] : []);
  const selfMandates = applications.filter((application) => application.not_allotted && application.funding_account_id
    && demats.some((demat) => demat.id === application.demat_account_id && demat.designation === 'self'));
  const today = ipoTodayKey();
  return (
    <section className="surface-card" aria-labelledby="ipo-details-title">
      <button type="button" className="text-button ipo-details-back" onClick={onBack}><ArrowLeft size={15} /> Back to list</button>
      <div className="card-title-row">
        <h3 id="ipo-details-title">{title}</h3>
        <div className="heading-actions">
          {Array.from(listings.values(), (listing) => {
            const status = !canAdd ? 'Apply the latest IPO Portfolio database update.'
              : !listing.allotment_date ? 'Set an allotment date to add another application.'
                : listing.allotment_date <= today ? 'Applications closed on the allotment date.' : '';
            return (
              <div key={listing.company_id}>
                <button type="button" className="secondary-button" disabled={Boolean(status || deleting)} onClick={() => onAdd(listing)}>
                  <Plus size={15} aria-hidden="true" /> Add another application
                  {listings.size > 1 ? ` (${listing.listing_date ? formatDate(listing.listing_date) : 'No listing date'})` : ''}
                </button>
                {status ? <p>{status}</p> : null}
              </div>
            );
          })}
        </div>
      </div>
      {applications.length ? <div className="table-scroll">
        <table>
          <thead><tr><th scope="col">Company</th><th scope="col">Demat account</th><th scope="col">Applied on</th><th scope="col">Allotment date</th><th scope="col">Listing date</th><th scope="col" className="amount-column">Applied amount</th><th scope="col">Result</th><th scope="col" aria-label="Actions" /></tr></thead>
          <tbody>
            {applications.map((application) => {
              const holder = formatDematAccount(application.holder, application.demat, application.broker);
              const resultPaise = ipoProfitLossPaise(application);
              const hasResult = application.not_allotted || resultPaise != null;
              const canChangeApplication = application.can_manage_application ?? (application.can_change !== false);
              const canSaveResult = application.can_change !== false || (hasResult && application.friend_repayment?.received_on != null);
              const editingClosed = hasResult && application.listing_date != null && application.listing_date < today;
              return (
                <tr key={application.id}>
                  <td><b>{application.company}</b></td>
                  <td>{holder}</td>
                  <td>{formatDate(application.application_date)}</td>
                  <td>{application.allotment_date ? formatDate(application.allotment_date) : '—'}</td>
                  <td>{application.listing_date ? formatDate(application.listing_date) : '—'}</td>
                  <td className="amount-column">{formatMoney(application.amount)}</td>
                  <td>{application.not_allotted ? <>
                    <strong>Not allotted</strong>
                    <div className="ipo-application-detail">{formatMoney(ipoLotPricePaise(application.issue_price, application.lot_size) / 100)} per lot</div>
                  </> : <>
                    {hasResult ? <strong>Allotted</strong> : null}
                    {resultPaise != null ? <div className="ipo-application-detail"><ProfitLoss value={resultPaise / 100} /></div> : null}
                    {application.present_total_value != null ? <div className="ipo-application-detail">{formatMoney(application.present_total_value)} present value</div> : null}
                    {application.invested_amount != null ? <div className="ipo-application-detail">{formatMoney(application.invested_amount)} invested</div> : null}
                    {!hasResult && application.invested_amount == null ? '—' : null}
                  </>}</td>
                  <td>
                    <div className="ipo-application-actions">
                      {canSaveResult && !editingClosed ? (
                        <button type="button" className="ghost-button" onClick={() => onRecordResult(application)} disabled={Boolean(deleting)}>
                          {hasResult ? 'Edit result' : 'Record result'}
                        </button>
                      ) : <span className="ipo-application-detail">{editingClosed ? 'Result editing closed' : 'Linked activity'}</span>}
                      {canChangeApplication && <>
                        <button type="button" className="ghost-button" onClick={() => onEdit(application)} disabled={Boolean(deleting)}
                          aria-label={`Edit ${application.company} application for ${holder}`}><Pencil size={15} /> Edit</button>
                        <button type="button" className="ghost-button danger" onClick={() => onDelete(application)} disabled={Boolean(deleting)}
                          aria-label={`Delete ${application.company} application for ${holder}`}><Trash2 size={15} /> {deleting === application.id ? 'Deleting…' : 'Delete'}</button>
                      </>}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div> : <EmptyPanel icon={<FileText size={20} />} title="No applications in this group" description="Go back to see the rest of your applications." />}
      {repayments.length ? (
        <section className="ipo-friend-repayments" aria-labelledby="ipo-repayments-title">
          <h3 id="ipo-repayments-title">Friend repayments</h3>
          <div className="account-list">
            {repayments.map(({ application, repayment }) => {
              const holder = formatDematAccount(application.holder, application.demat, application.broker);
              const received = repayment.received_on !== null;
              return (
                <label className="account-row" key={application.id}>
                  <input type="checkbox" checked={received} disabled={received || Boolean(deleting)}
                    aria-label={received ? `Repayment received from ${holder}` : `Mark repayment received from ${holder}`}
                    onChange={() => onReceive(application)} />
                  <span className="account-info">
                    <b>{holder}</b>
                    <small>{repayment.received_on ? `Received in ${repayment.account_name} · ${formatDate(repayment.received_on)}` : 'Awaiting repayment'}</small>
                  </span>
                  <span className="account-balance">
                    <b>{formatMoney(repayment.received_amount ?? repayment.expected_amount)}</b>
                    <small>{received ? 'Received' : 'Expected'}</small>
                  </span>
                </label>
              );
            })}
          </div>
        </section>
      ) : null}
      {selfMandates.length > 0 && unblocks ? <section className="ipo-friend-repayments" aria-labelledby="ipo-self-unblocks-title">
        <h3 id="ipo-self-unblocks-title">My IPO mandate unblocks</h3>
        <div className="account-list">{selfMandates.map((application) => {
          const confirmed = unblocks.includes(application.id);
          return <label className="account-row" key={application.id}>
            <input type="checkbox" checked={confirmed} disabled={confirmed || Boolean(deleting)}
              aria-label={`Confirm mandate unblocked for ${application.company} · ${application.holder}`}
              onChange={() => onUnblock(application)} />
            <span className="account-info"><b>{formatDematAccount(application.holder, application.demat, application.broker)}</b>
              <small>{confirmed ? 'Mandate unblocked' : `Awaiting unblock in ${application.funding_account_name ?? 'bank account'}`}</small></span>
            <span className="account-balance"><b>{formatMoney(application.amount)}</b></span>
          </label>;
        })}</div>
      </section> : null}
    </section>
  );
}

export function IpoPortfolio({ accounts, ownerName, sessionId, navigation, section, adding, onClose, onBack, onManageDemats, onBalanceChanged, onNotify }: {
  accounts: Account[];
  ownerName: string;
  sessionId?: string;
  navigation: ReactNode;
  section: 'portfolio' | 'demats';
  adding: boolean;
  onClose: () => void;
  onBack: () => void;
  onManageDemats: () => void;
  onBalanceChanged: () => void;
  onNotify: (message: string) => void;
}) {
  const [data, setData] = useState<IpoPortfolioData>();
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [editing, setEditing] = useState<IpoApplication>();
  const [addingTo, setAddingTo] = useState<IpoApplication>();
  const [recordingResult, setRecordingResult] = useState<IpoApplication>();
  const [receivingFrom, setReceivingFrom] = useState<IpoApplication>();
  const [deleting, setDeleting] = useState('');
  const deletionPending = useRef(false);
  const [details, setDetails] = useState<{ id: string; label: string }>();
  const [pageParams, setPageParams] = useSearchParams();
  const [period, setPeriod] = useState<IpoPortfolioPeriod>('all');
  const [custom, setCustom] = useState(defaultIpoCustomRange);
  const [companySearch, setCompanySearch] = useState('');
  const [showPendingAmounts, setShowPendingAmounts] = useState(false);
  const [selfUnblocks, setSelfUnblocks] = useState<string[]>();
  const refresh = useCallback(async () => {
    setError('');
    try {
      const portfolio = await loadIpoPortfolio();
      setData(portfolio);
      if (portfolio.demat_accounts.some((demat) => demat.designation === 'self')) {
        try { setSelfUnblocks(await loadSelfIpoUnblocks()); }
        catch { setSelfUnblocks(undefined); }
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load your portfolio.');
    }
  }, []);
  async function confirmUnblock(application: IpoApplication) {
    setActionError('');
    try {
      await confirmSelfIpoUnblock(application.id);
      setSelfUnblocks((current) => [...(current ?? []), application.id]);
      onBalanceChanged();
      onNotify('IPO mandate unblock confirmed.');
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Could not confirm the unblock.');
    }
  }
  useEffect(() => { void refresh(); }, [refresh]);

  function closeForm() {
    if (editing) setEditing(undefined);
    else if (addingTo) setAddingTo(undefined);
    else onClose();
  }

  const saved = (applicationCount: number, date: string) => {
    onBalanceChanged();
    closeForm();
    if (editing) {
      setDetails(undefined);
      onNotify('IPO application updated.');
    } else {
      if (addingTo && ((range.from && date < range.from) || (range.to && date > range.to))) setPeriod('all');
      onNotify(applicationCount === 1 ? 'IPO application saved.' : `${applicationCount} IPO applications saved.`);
    }
    void refresh();
  };

  async function remove(application: IpoApplication) {
    const holder = formatDematAccount(application.holder, application.demat, application.broker);
    const linkedEntries = application.friend_repayment?.received_on
      ? '\n\nThis also removes the linked funding and repayment entries from your transactions and account balances.' : '';
    if (deletionPending.current || !window.confirm(`Delete the “${application.company}” application for ${holder}?${linkedEntries}`)) return;
    deletionPending.current = true;
    setDeleting(application.id);
    setActionError('');
    try {
      await removeIpoApplication(application.id);
      onBalanceChanged();
      await refresh();
      onNotify('IPO application deleted.');
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Could not delete this IPO application.');
    } finally {
      deletionPending.current = false;
      setDeleting('');
    }
  }

  const range = ipoPortfolioRange(period, custom);
  const applications = data?.applications ?? [];
  const { companies, applicationCount, profit, loss } = summarizeIpoPortfolio(applications, range);
  const pendingAmounts = summarizePendingIpoAmounts(applications);
  const companyQuery = companySearch.trim().toLocaleLowerCase();
  const visibleCompanies = [...companies.entries()].filter(([name]) => name.includes(companyQuery));
  const linkedApplication = applications.find((application) => application.id === pageParams.get('application'));
  const linkedCompany = linkedApplication ? [...companies.entries()].find(([, company]) => company.applications.some((application) => application.id === linkedApplication.id)) : undefined;
  const activeDetails = section === 'portfolio' ? details ?? (linkedCompany ? { id: linkedCompany[0], label: linkedCompany[1].label } : undefined) : undefined;
  const selectedApplications = activeDetails ? companies.get(activeDetails.id)?.applications ?? [] : [];

  function clearDetails() {
    setActionError('');
    setDetails(undefined);
    if (pageParams.has('application')) {
      const next = new URLSearchParams(pageParams);
      next.delete('application');
      setPageParams(next, { replace: true });
    }
  }

  function changePeriod(next: IpoPortfolioPeriod) {
    if (period === 'custom' && next !== 'custom') setCustom(defaultIpoCustomRange());
    setPeriod(next);
  }

  return (
    <>
      <div className="ipo-subpage-actions">
        {section === 'portfolio' ? (
          <>
            {navigation}
            <button type="button" className="secondary-button" onClick={onManageDemats}><Users size={15} /> Demat account holders</button>
            <Link className="secondary-button" to={viewPaths['ipo-repayments']}><Hourglass size={15} aria-hidden="true" /> Pending repayments</Link>
            <Link className="secondary-button" to={viewPaths['ipo-friend-balances']}><HandCoins size={15} aria-hidden="true" /> Money with friends</Link>
            <div className="ipo-range-controls">
              {period === 'custom' ? <>
                <DatePicker label="Applied from" value={custom.from} max={custom.to} onChange={(from) => setCustom((current) => ({ ...current, from }))} />
                <DatePicker label="Applied through" value={custom.to} min={custom.from} max={todayKey()} onChange={(to) => setCustom((current) => ({ ...current, to }))} />
              </> : null}
              <Select className="compact-select" aria-label="Application date range" value={period} onChange={(event) => changePeriod(event.target.value as IpoPortfolioPeriod)}>
                <option value="all">All time</option>
                <option value="week">This week</option>
                <option value="month">This month</option>
                <option value="year">This year</option>
                <option value="custom">Custom range</option>
              </Select>
            </div>
          </>
        ) : (
          <button type="button" className="text-button" onClick={() => { clearDetails(); onBack(); }}><ArrowLeft size={15} /> Back to portfolio</button>
        )}
      </div>
      {actionError ? <p className="form-error" role="alert">{actionError}</p> : null}
      {error || !data ? (
        <div className="surface-card">
          <EmptyPanel icon={<Building2 size={20} />} title={error ? 'Portfolio unavailable' : 'Loading portfolio'} description={error || 'Fetching your IPO applications.'}
            action={error ? <button className="secondary-button" type="button" onClick={() => void refresh()}>Try again</button> : undefined}
          />
        </div>
      ) : section === 'demats' ? (
        <IpoDematAccounts demats={data.demat_accounts} ownerName={ownerName} adding={adding} onClose={onClose} onChanged={refresh} onNotify={onNotify} />
      ) : activeDetails ? (
        <IpoApplicationDetails title={activeDetails.label} applications={selectedApplications} demats={data.demat_accounts}
          unblocks={selfUnblocks} deleting={deleting}
          canAdd={data.add_application_supported === true} onAdd={(application) => { setActionError(''); setAddingTo(application); }}
          onBack={clearDetails} onEdit={(application) => { setActionError(''); setEditing(application); }} onDelete={(application) => void remove(application)}
          onRecordResult={setRecordingResult} onReceive={setReceivingFrom} onUnblock={(application) => void confirmUnblock(application)} />
      ) : (
        <>
          <div className="metrics-grid ipo-portfolio-metrics">
            <Metric label="Companies applied" value={String(companies.size)} foot="Distinct companies" icon={<Building2 size={16} />} />
            <Metric label="Applications" value={String(applicationCount)} foot="Recorded across demat accounts" icon={<FileText size={16} />} />
            <Metric label="Pending IPO amounts" value={formatMoney(pendingAmounts.totalPaise / 100)}
              foot={<>{showPendingAmounts ? 'Hide breakdown' : 'View all-time breakdown'} <ChevronRight size={13} aria-hidden="true" /></>}
              icon={<Wallet size={16} />}
              action={{ onClick: () => setShowPendingAmounts((visible) => !visible), 'aria-expanded': showPendingAmounts,
                'aria-controls': showPendingAmounts ? 'pending-ipo-breakdown' : undefined }} />
            <Metric label="Total profit" value={formatMoney(profit)} foot="Profitable applications" icon={<TrendingUp size={16} />} />
            <Metric label="Total loss" value={formatMoney(loss === 0 ? 0 : -loss)} foot="Loss-making applications" icon={<TrendingDown size={16} />} />
          </div>
          {showPendingAmounts ? (
            <PendingIpoBreakdown pending={pendingAmounts} onRecordResult={setRecordingResult} onReceive={setReceivingFrom} />
          ) : (
            <section className="surface-card" aria-labelledby="ipo-applications-title">
              <div className="card-title-row ipo-company-list-header">
                <h3 id="ipo-applications-title">IPO applications</h3>
                <label className="search-field">
                  <Search size={16} aria-hidden="true" />
                  <input type="search" aria-label="Search company names" placeholder="Search company names" value={companySearch}
                    onChange={(event) => setCompanySearch(event.target.value)} />
                </label>
              </div>
              {visibleCompanies.length ? (
                <div className="account-list">
                  {visibleCompanies.map(([id, { label, resultPaise }]) => (
                    <button className="account-row ipo-company-link" type="button" key={id} onClick={() => setDetails({ id, label })}>
                      <span className="account-icon" aria-hidden="true"><Building2 size={17} /></span>
                      <span className="account-info"><b>{label}</b></span>
                      {resultPaise != null ? <ProfitLoss value={resultPaise / 100} /> : null}
                      <ChevronRight size={17} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              ) : companyQuery ? <EmptyPanel icon={<Search size={20} />} title="No matching company" description="Try a different company name." />
                : <EmptyPanel icon={<FileText size={20} />} title={period === 'all' ? 'No IPO applications yet' : 'No IPO applications in this range'}
                description={period === 'all' ? 'Use Add IPO to record your first application.' : 'Choose a different application date range.'} />}
            </section>
          )}
        </>
      )}
      {(adding || editing || addingTo) && data && section !== 'demats' ? (
        <AddIpoForm key={editing?.id ?? addingTo?.company_id ?? 'new'} application={editing} listing={addingTo}
          accounts={accounts.filter((account) => !account.isLiability)}
          allotmentDateSupported={data.allotment_date_supported === true}
          demats={data.demat_accounts} onManageDemats={() => { closeForm(); onManageDemats(); }} onClose={closeForm} onSave={saved} />
      ) : null}
      {recordingResult && section === 'portfolio' ? (
        <IpoResultForm key={recordingResult.id} application={recordingResult} onClose={() => setRecordingResult(undefined)} onSaved={async () => {
          onBalanceChanged();
          await refresh();
          setRecordingResult(undefined);
          onNotify('IPO result saved.');
        }} />
      ) : null}
      {receivingFrom && section === 'portfolio' ? (
        <IpoRepaymentForm key={receivingFrom.id} application={receivingFrom} accounts={accounts}
          onClose={() => setReceivingFrom(undefined)} onSaved={(repayment) => {
            onBalanceChanged();
            setData((current) => current && ({ ...current, applications: current.applications.map((application) => application.id === receivingFrom.id
              ? { ...application, friend_repayment: repayment, can_change: false }
              : application) }));
            setReceivingFrom(undefined);
            onNotify('IPO repayment recorded.');
          }} />
      ) : null}
      {section === 'portfolio' && sessionId && !adding && !editing && !addingTo && !recordingResult && !receivingFrom
        ? <IpoRepaymentReminder sessionId={sessionId} /> : null}
    </>
  );
}
