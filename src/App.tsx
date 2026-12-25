import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useMatches, useNavigate } from 'react-router';
import { ChevronDown, IndianRupee, LogOut, Menu, MoreHorizontal, Plus, Settings, X } from 'lucide-react';
import '@/components/finance-navigation.css';
import { signOut } from '@/lib/auth-api';
import { AddAccountModal, AddTransactionModal, EditAccountModal } from '@/components/finance-forms';
import { AccountsView, AnalyticsView, DashboardView, TransactionsView } from '@/components/finance-views';
import { PageSwitcher } from '@/components/page-switcher';
import { loadAthleteHubData } from '@/lib/athlete-api';
import { EmptyPanel } from '@/components/ui';
import { WorkspaceSettings } from '@/components/workspace-settings';
import { useCurrentFinanceProfile } from '@/lib/current-finance-profile';
import { createFinanceActions } from '@/lib/finance-actions';
import { hasWorkspaceTransactions, insertTransaction, loadFinanceData, processDueRecurringEntries } from '@/lib/finance-api';
import { downloadReport } from '@/lib/report-export';
import {
  isUsable,
  monthlyFlows,
  netPosition,
  recentMonthKeys,
  sortByDate,
  summarizeMonth,
  transactionKindLabels,
  type Account,
  type FinanceData,
  type TransactionKind,
  type Transaction,
} from '@/lib/finance';
import { athleteActivitiesPath, athleteTabPath, habitNavigation, pageCopy, readAthleteTab, sidebarNavigation, viewPaths, workspaceNavigation, type View } from '@/lib/navigation';
import { isFinancePhoneApp } from '@/lib/phone-runtime';
import { useFinanceData } from '@/lib/use-finance-data';
import { transactionAnalysisRange } from '@/lib/transaction-analysis';

const Whiteboard = lazy(() => import('@/components/whiteboard').then((module) => ({ default: module.Whiteboard })));
const RecurringView = lazy(() => import('@/components/planning-views').then((module) => ({ default: module.RecurringView })));
const SettingsView = lazy(() => import('@/components/planning-views').then((module) => ({ default: module.SettingsView })));
const SavingsView = lazy(() => import('@/components/savings-view').then((module) => ({ default: module.SavingsView })));
const SplitPage = lazy(() => import('@/components/split-view').then((module) => ({ default: module.SplitPage })));
const SplitFriendsPage = lazy(() => import('@/components/split-view').then((module) => ({ default: module.SplitFriendsPage })));
const PendingTransactions = lazy(() => import('@/components/pending-transactions').then((module) => ({ default: module.PendingTransactions })));
const InvestmentsView = lazy(() => import('@/components/investments-view').then((module) => ({ default: module.InvestmentsView })));
const IpoPortfolio = lazy(() => import('@/components/ipo-portfolio').then((module) => ({ default: module.IpoPortfolio })));
const IpoPendingRepayments = lazy(() => import('@/components/ipo-pending-repayments').then((module) => ({ default: module.IpoPendingRepayments })));
const IpoFriendBalances = lazy(() => import('@/components/ipo-friend-balances').then((module) => ({ default: module.IpoFriendBalances })));
const AthleteHub = lazy(() => import('@/components/athlete-hub').then((module) => ({ default: module.AthleteHub })));
const AthletePreferencesButton = lazy(() => import('@/components/athlete-hub').then((module) => ({ default: module.AthletePreferencesButton })));
const AthleteActivityPage = lazy(() => import('@/components/athlete-activity-page').then((module) => ({ default: module.AthleteActivityPage })));
const HabitTracker = lazy(() => import('@/components/habit-tracker').then((module) => ({ default: module.HabitTracker })));
const SetupView = lazy(() => import('@/components/setup-views').then((module) => ({ default: module.SetupView })));

type ModalKind = 'transaction' | 'account' | 'ipo' | 'ipo-demat';

const emptyFinance: FinanceData = {
  standardTypes: [],
  categories: [],
  accounts: [],
  transactions: [],
  budgets: [],
  recurringEntries: [],
  investments: [],
  investmentTypes: [],
};

export default function App() {
  const profile = useCurrentFinanceProfile();
  const displayName = [profile?.firstName, profile?.lastName].filter(Boolean).join(' ') || 'Personal Financing';
  const routerNavigate = useNavigate();
  const { search } = useLocation();
  const matches = useMatches();
  const currentRoute = matches[matches.length - 1];
  const activeView = currentRoute.id as View;
  const isWhiteboard = activeView === 'whiteboard';
  const isIpoApplicationPage = activeView === 'ipo-portfolio';
  const isIpoDemats = activeView === 'ipo-demats';
  const isIpoSummary = activeView === 'ipo-repayments' || activeView === 'ipo-friend-balances';
  const activeOwnerId = profile?.id ?? null;
  const scope = activeView === 'overview' ? 'dashboard' : activeView === 'accounts' ? 'ledger' : activeView === 'transactions' || activeView === 'analytics' || activeView === 'investments' || activeView === 'recurring' || activeView === 'setup' ? activeView : 'forms';
  const isAthletePage = activeView === 'athlete' || activeView === 'athlete-activity';
  const isFinancePage = activeView === 'split-detail' || workspaceNavigation.some((item) => item.id === activeView);
  const isHabitPage = habitNavigation.some((item) => item.id === activeView);
  const needsForms = !isWhiteboard && !isHabitPage && !isAthletePage && activeView !== 'savings' && !isIpoDemats && !isIpoSummary && activeView !== 'main-dashboard';
  const { data: financeData, loadError, refresh, invalidate } = useFinanceData(needsForms ? activeOwnerId : null, scope);
  const data = financeData ?? emptyFinance;
  const { accounts, transactions, categories, standardTypes, recurringEntries, investments, investmentTypes } = data;
  const actions = useMemo(() => createFinanceActions(refresh, activeOwnerId ?? ''), [refresh, activeOwnerId]);
  const [modal, setModal] = useState<ModalKind | null>(null);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const primaryView = isFinancePage ? 'overview'
    : isHabitPage ? 'habits' : isIpoApplicationPage || isIpoDemats || isIpoSummary ? 'investments' : activeView === 'athlete-activity' ? 'athlete' : activeView;
  const currentPage = activeView === 'athlete'
    ? athleteTabPath(readAthleteTab(new URLSearchParams(search).get('tab')))
    : activeView === 'athlete-activity' ? athleteActivitiesPath : activeView === 'split-detail' ? viewPaths.splits : viewPaths[activeView];
  const defaultExpandedSection = sidebarNavigation.find((item) => item.id === primaryView)?.submenu ? primaryView : null;
  const [expandedSections, setExpandedSections] = useState(() => new Set<View>(defaultExpandedSection ? [defaultExpandedSection] : []));
  const [toast, setToast] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<'all' | TransactionKind>('all');
  const [recurringChecked, setRecurringChecked] = useState(false);
  const [canExportCsv, setCanExportCsv] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const exportRequests = useRef(new Set<AbortController>());
  const { from: monthStart, to: today } = transactionAnalysisRange('month');
  const selectedMonth = monthStart.slice(0, 7);

  useEffect(() => { setRecurringChecked(false); }, [activeOwnerId]);
  useEffect(() => {
    setExpandedSections(new Set(defaultExpandedSection ? [defaultExpandedSection] : []));
  }, [defaultExpandedSection, primaryView]);

  const usableAccounts = useMemo(() => accounts.filter(isUsable), [accounts]);
  const usableCategories = useMemo(() => categories.filter(isUsable), [categories]);
  const position = useMemo(() => netPosition(accounts, transactions), [accounts, transactions]);
  const dashboard = data.report?.dashboard;
  const dashboardSummary = useMemo(() => {
    if (activeView !== 'overview') return null;
    const months = recentMonthKeys(6, selectedMonth).reverse();
    if (!dashboard) {
      const entries = transactions.filter(({ date }) => date <= today);
      return { ...summarizeMonth(entries, selectedMonth), flows: monthlyFlows(entries, months) };
    }
    const { income, expense } = dashboard;
    return {
      income,
      expense,
      categories: dashboard.categories.map(({ name, total }) => ({
        name, total, share: Math.round((total / (expense || 1)) * 100),
      })),
      flows: months.map((month) => {
        const flow = dashboard.flows.find((entry) => entry.month.slice(0, 7) === month);
        return { month, income: flow?.income ?? 0, expense: flow?.expense ?? 0 };
      }),
    };
  }, [activeView, dashboard, transactions, selectedMonth, today]);
  const sorted = useMemo(() => sortByDate(transactions), [transactions]);
  const visibleTransactions = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return sorted.filter((transaction) => {
      const matchesKind = filter === 'all' || transaction.kind === filter;
      const matchesQuery =
        !query ||
        transaction.name.toLowerCase().includes(query) ||
        (transaction.categoryName ?? '').toLowerCase().includes(query) ||
        transactionKindLabels[transaction.kind].toLowerCase().includes(query);
      return matchesKind && matchesQuery;
    });
  }, [sorted, searchQuery, filter]);



  const showToast = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(''), 2600);
  };

  useEffect(() => {
    if (!activeOwnerId || isWhiteboard || isHabitPage || activeView === 'main-dashboard' || (needsForms && !financeData) || recurringChecked) return;
    setRecurringChecked(true);
    void processDueRecurringEntries()
      .then(async (generated) => {
        if (!generated) return refresh('recurring');
        await refresh();
        showToast(`${generated} due recurring ${generated === 1 ? 'entry was' : 'entries were'} added.`);
      })
      .catch(() => {
        // A recurring rule is optional. The Recurring page gives the user a
        // visible retry button if processing is temporarily unavailable.
      });
  }, [activeOwnerId, activeView, financeData, needsForms, recurringChecked, isHabitPage, isWhiteboard, refresh]);

  useEffect(() => {
    setMobileMenuOpen(false);
    setModal((current) => {
      const closeIpo = current === 'ipo' && activeView !== 'ipo-portfolio';
      const closeDemat = current === 'ipo-demat' && activeView !== 'ipo-demats';
      return closeIpo || closeDemat ? null : current;
    });
  }, [activeView]);

  const navigate = (view: View) => {
    setMobileMenuOpen(false);
    if (view !== activeView) void routerNavigate(viewPaths[view]);
  };

  const closeModal = () => setModal(null);

  const addAccount = async (draft: Parameters<typeof actions.createAccount>[0]) => {
    const id = await actions.createAccount(draft);
    setModal(null);
    showToast(`${draft.name} added.`);
    return id;
  };

  const saveAccount = async (input: { name: string; description: string }) => {
    if (!editingAccount) return;
    await actions.updateAccount(editingAccount.id, input);
    setEditingAccount(null);
    showToast(`${input.name} updated.`);
  };

  const saveTransaction = async (draft: Parameters<typeof actions.addTransaction>[0]) => {
    if (editingTransaction) {
      await actions.updateTransaction(editingTransaction.id, draft);
      setEditingTransaction(null);
      setModal(null);
      showToast('Transaction updated. Balances and reports have been recalculated.');
      return;
    }
    if (!activeOwnerId) throw new Error('Sign in again to save this transaction.');
    await insertTransaction(draft, activeOwnerId);
    if (activeView === 'transactions') {
      await refresh();
    } else {
      // If navigation changes the scope, Transactions will load the saved record on entry.
      invalidate();
      await refresh('transactions');
    }
    setModal(null);
    showToast('Transaction saved.');
    navigate('transactions');
  };

  const deleteTransaction = async (transaction: Transaction) => {
    if (!window.confirm(`Delete “${transaction.name}”? This cannot be undone.`)) return;
    try {
      await actions.deleteTransaction(transaction.id);
      showToast('Transaction deleted. Balances, reports and dates have been recalculated.');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not delete the transaction.');
    }
  };

  useEffect(() => {
    if (activeView !== 'settings' || !activeOwnerId) return;
    const controller = new AbortController();
    void hasWorkspaceTransactions(activeOwnerId, controller.signal)
      .then((hasData) => { if (!controller.signal.aborted) setCanExportCsv(hasData); })
      .catch(() => { if (!controller.signal.aborted) setCanExportCsv(true); });
    return () => { controller.abort(); setCanExportCsv(false); };
  }, [activeView, activeOwnerId, financeData]);

  useEffect(() => {
    const requests = exportRequests.current;
    return () => { for (const request of requests) request.abort(); };
  }, []);

  const exportCsv = async () => {
    if (!activeOwnerId || exportingCsv) return;
    const request = new AbortController();
    exportRequests.current.add(request);
    setExportingCsv(true);
    try {
      const ledger = await loadFinanceData(activeOwnerId, 'export', request.signal);
      if (request.signal.aborted) return;
      const rows = sortByDate(ledger.transactions).map((transaction) => [
        transaction.date, transaction.time ?? '', transaction.name, transactionKindLabels[transaction.kind],
        transaction.categoryName ?? '', transaction.accountName, transaction.toAccountName ?? '', transaction.amount,
      ]);
      await downloadReport({
        title: 'Transactions', filename: 'personal-financing-transactions', summary: [],
        headers: ['Date', 'Time', 'Name', 'Type', 'Category', 'Account', 'To account', 'Amount'], rows,
      }, 'csv');
      showToast('CSV export downloaded.');
    } catch {
      if (!request.signal.aborted) showToast('Could not export transactions. Please try again.');
    } finally {
      exportRequests.current.delete(request);
      if (!request.signal.aborted) setExportingCsv(false);
    }
  };

  const exportAthleteData = async () => {
    const request = new AbortController();
    exportRequests.current.add(request);
    try {
      const athleteData = await loadAthleteHubData(request.signal);
      if (request.signal.aborted) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(athleteData, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'athlete-hub-private-data.json';
      link.click();
      URL.revokeObjectURL(url);
      showToast('Private Athlete Hub export downloaded.');
    } catch (error) {
      if (!request.signal.aborted) showToast(error instanceof Error ? error.message : 'Could not export Athlete Hub data.');
    } finally {
      exportRequests.current.delete(request);
    }
  };

  const renderView = () => {
    const investmentsSelected = activeView === 'investments';
    const investmentNavigation = (
      <nav className="analytics-tabs investment-page-switch" aria-label="Investment pages">
        <button type="button" className={investmentsSelected ? 'active' : ''} aria-current={investmentsSelected ? 'page' : undefined} onClick={() => navigate('investments')}>
          Investments
        </button>
        <button type="button" className={investmentsSelected ? '' : 'active'} aria-current={investmentsSelected ? undefined : 'page'} onClick={() => navigate('ipo-portfolio')}>
          IPO
        </button>
      </nav>
    );
    switch (activeView) {
      case 'overview':
        return dashboardSummary && (
          <DashboardView
            accounts={usableAccounts}
            transactions={sorted}
            categories={dashboardSummary.categories}
            totals={{
              income: dashboardSummary.income,
              expense: dashboardSummary.expense,
              accountBalance: position.assets,
              savingsBalance: data.savingsSummary?.balance ?? 0,
              savingsAccountCount: data.savingsSummary?.accountCount ?? 0,
            }}
            flows={dashboardSummary.flows}
            userName={profile?.firstName ?? undefined}
            onAddAccount={() => setModal('account')}
            onAddTransaction={() => setModal('transaction')}
            onNavigate={navigate}
          />
        );
      case 'main-dashboard':
        return <IpoPendingRepayments key={activeOwnerId} dashboard />;
      case 'whiteboard':
        return activeOwnerId && <Whiteboard key={activeOwnerId} owner={activeOwnerId} readOnly={isFinancePhoneApp} />;
      case 'transactions':
        return (
          <TransactionsView
            report={data.report}
            transactions={visibleTransactions}
            allTransactions={sorted}
            searchQuery={searchQuery}
            filter={filter}
            onSearch={setSearchQuery}
            onFilter={setFilter}
            onAddTransaction={() => { setEditingTransaction(null); setModal('transaction'); }}
            onEditTransaction={transaction => { setEditingTransaction(transaction); setModal('transaction'); }}
            onDeleteTransaction={transaction => void deleteTransaction(transaction)}
          />
        );
      case 'splits':
      case 'split-detail':
        return <SplitPage key={currentRoute.params.billId ?? 'list'} billId={currentRoute.params.billId} accounts={accounts} categories={categories} standardTypes={standardTypes} onChanged={() => refresh()} />;
      case 'split-friends':
        return <SplitFriendsPage />;
      case 'pending':
        return <PendingTransactions accounts={accounts} categories={categories} standardTypes={standardTypes} onChanged={() => refresh()} />;
      case 'accounts':
        return (
          <AccountsView
            accounts={accounts}
            transactions={transactions}
            position={position}
            actions={actions}
            onAddAccount={() => setModal('account')}
            onEditAccount={setEditingAccount}
          />
        );
      case 'setup':
        return (
          <SetupView
            standardTypes={standardTypes}
            categories={categories}
            transactionUsage={data.transactionUsage}
            actions={actions}
            onNotify={showToast}
          />
        );
      case 'analytics':
        return <AnalyticsView transactions={data.analyticsTransactions ?? transactions} accounts={accounts} accountTransactions={transactions} report={data.report} />;
      case 'savings':
        return <SavingsView key={activeOwnerId} ownerId={activeOwnerId ?? ''} onNotify={showToast} />;
      case 'recurring':
        return (
          <RecurringView
            report={data.report}
            entries={recurringEntries}
            transactions={transactions}
            categories={categories}
            accounts={accounts}
            standardTypes={standardTypes}
            actions={actions}
            onNotify={showToast}
          />
        );
      case 'investments':
        return <InvestmentsView key={activeOwnerId} investments={investments} investmentTypes={investmentTypes} accounts={accounts} actions={actions} onNotify={showToast} navigation={investmentNavigation} />;
      case 'ipo-repayments':
        return <IpoPendingRepayments key={activeOwnerId} />;
      case 'ipo-friend-balances':
        return <IpoFriendBalances key={activeOwnerId} />;
      case 'ipo-portfolio':
      case 'ipo-demats':
        return (
          <IpoPortfolio
            accounts={usableAccounts}
            ownerName={displayName}
            sessionId={profile?.sessionId}
            navigation={investmentNavigation}
            section={isIpoDemats ? 'demats' : 'portfolio'}
            adding={isIpoDemats ? modal === 'ipo-demat' : modal === 'ipo'}
            onClose={closeModal}
            onBack={() => navigate('ipo-portfolio')}
            onManageDemats={() => navigate('ipo-demats')}
            onBalanceChanged={invalidate}
            onNotify={showToast}
          />
        );
      case 'athlete':
        return <AthleteHub onNotify={showToast} />;
      case 'habits':
      case 'habit-new':
      case 'habit-progress':
      case 'habit-updates':
        return <HabitTracker key={activeOwnerId} ownerId={activeOwnerId ?? ''} view={activeView}/>;
      case 'athlete-activity':
        return <AthleteActivityPage key={currentRoute.params.activityId} id={currentRoute.params.activityId ?? ''} onNotify={showToast} />;
      case 'settings':
        return <SettingsView onExport={exportCsv} onExportAthleteData={exportAthleteData} hasData={canExportCsv && !exportingCsv} data={data} workspaceOwnerId={activeOwnerId ?? ''} workspaceControls={<WorkspaceSettings />} athletePreferences={<AthletePreferencesButton onNotify={showToast} />} />;
    }
  };

  const recordsPanel = (
    <div className="surface-card">
      <EmptyPanel
        icon={<IndianRupee size={20} />}
        title={loadError ? 'We could not load your records' : 'Loading your records'}
        description={loadError || 'This only takes a moment.'}
        action={loadError ? (
          <button className="secondary-button" type="button" onClick={() => void refresh()}>Try again</button>
        ) : undefined}
      />
    </div>
  );

  return (
    <div className="app-shell">
      <aside className={`sidebar workspace-sidebar ${mobileMenuOpen ? 'mobile-visible' : ''}`}>
        <div className="sidebar-top">
          <div className="sidebar-brand">
            <span className="brand-mark" aria-hidden="true">
              <IndianRupee size={19} strokeWidth={2} />
            </span>
            <div className="brand-text">
              <strong title={displayName}>{displayName}</strong>
              <small>Personal finance</small>
            </div>
          </div>
          <button className="sidebar-close" type="button" aria-label="Close menu" onClick={() => setMobileMenuOpen(false)}>
            <X size={18} />
          </button>
          <nav className="primary-sections" aria-label="Workspace navigation">
            {sidebarNavigation.map((item) => {
              const { submenu } = item;
              const expanded = expandedSections.has(item.id);
              const link = (
                <Link
                  className={`side-link ${primaryView === item.id ? 'active' : ''}`}
                  to={viewPaths[item.id]}
                  aria-current={!submenu && activeView === item.id ? 'page' : undefined}
                  onClick={() => {
                    if (submenu) setExpandedSections((sections) => new Set([...sections, item.id]));
                    setMobileMenuOpen(false);
                  }}
                >
                  <item.icon size={17} aria-hidden="true" />
                  {item.label}
                </Link>
              );
              return (
                <Fragment key={item.id}>
                  {submenu ? <>
                    <div className="finance-section-heading">
                      {link}
                      <button
                        className="finance-expand-button"
                        type="button"
                        aria-label={`${expanded ? 'Collapse' : 'Expand'} ${item.label}`}
                        aria-expanded={expanded}
                        aria-controls={submenu.id}
                        onClick={() => setExpandedSections((sections) => {
                          const next = new Set(sections);
                          if (next.has(item.id)) next.delete(item.id);
                          else next.add(item.id);
                          return next;
                        })}
                      ><ChevronDown size={16} aria-hidden="true" /></button>
                    </div>
                    <div id={submenu.id} className="finance-subnavigation" hidden={!expanded}>
                      <PageSwitcher sidebar label={`${item.label} sidebar pages`} items={submenu.pages} currentPage={currentPage} onSelect={() => setMobileMenuOpen(false)} />
                    </div>
                  </> : link}
                </Fragment>
              );
            })}
          </nav>
        </div>
        <div className="sidebar-bottom">
          <Link className={`side-link ${activeView === 'settings' ? 'active' : ''}`} to={viewPaths.settings} aria-current={activeView === 'settings' ? 'page' : undefined} onClick={() => setMobileMenuOpen(false)}>
            <Settings size={17} /> Settings
          </Link>
          <button className="side-link" type="button" onClick={() => void signOut()}>
            <LogOut size={17} /> Sign out
          </button>
        </div>
      </aside>

      <main className="main-content">
        <header className={activeView === 'settings' ? 'topbar settings-header' : 'topbar'}>
          <button
            className="mobile-menu-button"
            type="button"
            aria-label="Open menu"
            onClick={() => setMobileMenuOpen(true)}
          >
            <Menu size={18} />
          </button>
          <div>
            <div className="eyebrow">{pageCopy[activeView].eyebrow}</div>
            <h1>{pageCopy[activeView].title}</h1>
          </div>
          {activeView !== 'transactions' && activeView !== 'splits' && activeView !== 'split-detail' && activeView !== 'split-friends' && activeView !== 'pending' && activeView !== 'main-dashboard' && !isWhiteboard && !isHabitPage && !isAthletePage && !isIpoSummary && activeView !== 'savings' ? (
            <div className="top-actions">
              <button className={`primary-button header-action${isIpoApplicationPage ? ' ipo-header-action' : ''}`} type="button"
                aria-label={activeView === 'settings' ? 'Add transaction' : undefined}
                onClick={() => setModal(isIpoApplicationPage ? 'ipo' : isIpoDemats ? 'ipo-demat' : 'transaction')}>
                <span className="header-action-icon" aria-hidden="true">
                  <Plus size={15} strokeWidth={2} />
                </span>
                <span>{isIpoApplicationPage ? 'Add IPO' : isIpoDemats ? 'Add new account' : 'Add transaction'}</span>
              </button>
            </div>
          ) : null}
        </header>

        {isFinancePage && <PageSwitcher label="Personal Financing pages" items={workspaceNavigation} currentPage={currentPage} />}

        <Suspense key={primaryView} fallback={recordsPanel}>
          {!needsForms || financeData ? renderView() : recordsPanel}
        </Suspense>
      </main>

      <nav className="mobile-nav" aria-label="Primary">
        {sidebarNavigation.map((item) => (
          <Link key={item.id} to={viewPaths[item.id]} className={primaryView === item.id ? 'active' : ''}
            aria-current={activeView === item.id ? 'page' : undefined} onClick={() => setMobileMenuOpen(false)}
          >
            <item.icon size={18} />
            {item.mobileLabel ?? item.label}
          </Link>
        ))}
        <button type="button" onClick={() => setMobileMenuOpen(true)}>
          <MoreHorizontal size={18} />
          More
        </button>
      </nav>

      {modal === 'transaction' ? (
        <AddTransactionModal
          accounts={usableAccounts}
          standardTypes={standardTypes}
          categories={usableCategories}
          transaction={editingTransaction}
          onClose={() => { setEditingTransaction(null); closeModal(); }}
          onSubmit={saveTransaction}
          onSplitSaved={async () => { await refresh(); setModal(null); navigate('splits'); showToast('Split bill created.'); }}
          onCreateCategory={actions.createCategory}
          onUpdateCategory={actions.updateCategory}
          onCreateAccount={actions.createAccount}
          onUpdateAccount={actions.updateAccount}
        />
      ) : null}
      {modal === 'account' ? (
        <AddAccountModal accounts={accounts} onCreate={addAccount} onClose={closeModal} />
      ) : null}
      {editingAccount ? (
        <EditAccountModal account={editingAccount} onSubmit={saveAccount} onClose={() => setEditingAccount(null)} />
      ) : null}

      <div className={`toast ${toast ? 'show' : ''}`} role="status" aria-live="polite">
        {toast}
      </div>
    </div>
  );
}
