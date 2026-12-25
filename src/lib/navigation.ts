import {
  ArrowLeftRight,
  Activity,
  BarChart3,
  CalendarDays,
  ChartNoAxesCombined,
  HandCoins,
  HeartPulse,
  Home,
  Hourglass,
  ListChecks,
  Plus,
  PiggyBank,
  Tags,
  Trophy,
  Users,
  Wallet,
  createLucideIcon,
  type LucideIcon,
} from 'lucide-react';

const WhiteboardIcon = createLucideIcon('Whiteboard', [
  ['rect', { x: '2.5', y: '4', width: '19', height: '16', rx: '2', key: 'frame' }],
  ['path', { d: 'M7 10h4v6H7z M15 9h2.5 M15 13h2.5 M15 17h1', strokeWidth: '1.6', key: 'notes' }],
  ['circle', { cx: '9', cy: '9.5', r: '1.25', fill: 'currentColor', stroke: 'none', key: 'pin' }],
]);

export const viewPaths = {
  'main-dashboard': '/dashboard',
  whiteboard: '/dashboard/whiteboard',
  overview: '/',
  transactions: '/transactions',
  splits: '/transactions/splits',
  'split-friends': '/transactions/splits/friends',
  'split-detail': '/transactions/splits/:billId',
  pending: '/pending-transactions',
  accounts: '/accounts',
  savings: '/savings',
  analytics: '/analytics',
  recurring: '/recurring',
  investments: '/investments',
  'ipo-portfolio': '/investments/ipo',
  'ipo-demats': '/investments/ipo/demats',
  'ipo-repayments': '/investments/ipo/repayments',
  'ipo-friend-balances': '/investments/ipo/friends',
  athlete: '/athlete-hub',
  'athlete-activity': '/athlete-hub/activities/:activityId',
  habits: '/habits',
  'habit-new': '/habits/new',
  'habit-progress': '/habits/progress',
  'habit-updates': '/habits/daily',
  setup: '/setup',
  settings: '/settings',
} as const;

export type View = keyof typeof viewPaths;

export const financePageRoutes = Object.entries(viewPaths).map(([id, path]) => ({ id, path, element: null }));
export const mobilePath = '/mobile';
export const splitBillPath = (billId: string, mobile = false) => mobile
  ? `${mobilePath}?view=splits&bill=${encodeURIComponent(billId)}`
  : viewPaths['split-detail'].replace(':billId', encodeURIComponent(billId));
export const athleteActivityPath = (activityId: string) => viewPaths['athlete-activity'].replace(':activityId', encodeURIComponent(activityId));

export const athleteTabs = [
  { tab: 'dashboard', label: 'Overview', icon: Home },
  { tab: 'calendar', label: 'Calendar', icon: CalendarDays },
  { tab: 'timeline', label: 'Activities', icon: Activity },
  { tab: 'records', label: 'Personal Bests', icon: Trophy },
  { tab: 'recovery', label: 'Recovery', icon: HeartPulse },
  { tab: 'analysis', label: 'Analysis', icon: BarChart3 },
] as const;

export type AthleteTab = typeof athleteTabs[number]['tab'];
export const readAthleteTab = (tab: string | null): AthleteTab =>
  athleteTabs.find((item) => item.tab === tab)?.tab ?? 'dashboard';
export const athleteTabPath = (tab: AthleteTab) =>
  tab === 'dashboard' ? viewPaths.athlete : `${viewPaths.athlete}?tab=${tab}`;
export const athleteActivitiesPath = athleteTabPath('timeline');

export type NavItem = { id: View; label: string; icon: LucideIcon; tab?: AthleteTab };
export const navItemPath = (item: NavItem) => item.tab ? athleteTabPath(item.tab) : viewPaths[item.id];

const todayLabel = new Intl.DateTimeFormat('en-IN', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
}).format(new Date());

export const workspaceNavigation: NavItem[] = [
  { id: 'overview', label: 'Dashboard', icon: Home },
  { id: 'transactions', label: 'Transactions', icon: ArrowLeftRight },
  { id: 'splits', label: 'Split bills', icon: Users },
  { id: 'split-friends', label: 'Friends', icon: Users },
  { id: 'analytics', label: 'Analysis', icon: BarChart3 },
  { id: 'accounts', label: 'Accounts', icon: Wallet },
  { id: 'savings', label: 'Savings', icon: PiggyBank },
  { id: 'pending', label: 'Pending transactions', icon: Hourglass },
  { id: 'setup', label: 'Categories', icon: Tags },
  { id: 'recurring', label: 'Recurring', icon: CalendarDays },
];

export const habitNavigation: NavItem[] = [
  { id: 'habits', label: 'Dashboard', icon: Home },
  { id: 'habit-updates', label: 'Daily Updates', icon: ListChecks },
  { id: 'habit-progress', label: 'Progress', icon: BarChart3 },
  { id: 'habit-new', label: 'New habit', icon: Plus },
];

const investmentNavigation: NavItem[] = [
  { id: 'investments', label: 'Investments', icon: ChartNoAxesCombined },
  { id: 'ipo-portfolio', label: 'IPO', icon: BarChart3 },
  { id: 'ipo-demats', label: 'Demat account holders', icon: Users },
  { id: 'ipo-repayments', label: 'Pending repayments', icon: Hourglass },
  { id: 'ipo-friend-balances', label: 'Money with friends', icon: HandCoins },
];

type SidebarItem = NavItem & { mobileLabel?: string; submenu?: { id: string; pages: NavItem[] } };

export const sidebarNavigation: SidebarItem[] = [
  { id: 'main-dashboard', label: 'Dashboard', icon: Home },
  { id: 'whiteboard', label: 'Whiteboard', icon: WhiteboardIcon },
  { id: 'overview', label: 'Personal Financing', icon: Wallet, submenu: { id: 'finance-navigation', pages: workspaceNavigation } },
  { id: 'investments', label: 'Investments', icon: ChartNoAxesCombined, submenu: { id: 'investment-navigation', pages: investmentNavigation } },
  { id: 'athlete', label: 'Athlete Hub', icon: Activity, submenu: {
    id: 'athlete-navigation',
    pages: athleteTabs.map((item) => ({ id: 'athlete', ...item })),
  } },
  { id: 'habits', label: 'Habit Tracker', mobileLabel: 'Habits', icon: ListChecks, submenu: { id: 'habit-navigation', pages: habitNavigation } },
];

export const pageCopy: Record<View, { title: string; eyebrow: string }> = {
  'main-dashboard': { title: 'Dashboard', eyebrow: todayLabel },
  whiteboard: { title: 'Whiteboard', eyebrow: 'Dashboard' },
  overview: { title: 'Dashboard', eyebrow: todayLabel },
  transactions: { title: 'Transactions', eyebrow: 'Income, expenses and transfers' },
  splits: { title: 'Split bills', eyebrow: 'Shared expenses and repayments' },
  'split-friends': { title: 'Friends', eyebrow: 'Split bills' },
  'split-detail': { title: 'Split bill details', eyebrow: 'Shared expenses and repayments' },
  pending: { title: 'Pending transactions', eyebrow: 'Money to receive and pay' },
  accounts: { title: 'Accounts', eyebrow: 'Balances across your money' },
  savings: { title: 'Savings', eyebrow: 'Set-aside money' },
  analytics: { title: 'Analysis', eyebrow: 'Insights for the selected month' },
  recurring: { title: 'Recurring', eyebrow: 'Repeating income and bills' },
  investments: { title: 'Investments', eyebrow: 'Capital, returns and reinvestment' },
  'ipo-portfolio': { title: 'Portfolio', eyebrow: 'IPO' },
  'ipo-demats': { title: 'Demat account holders', eyebrow: 'IPO' },
  'ipo-repayments': { title: 'Pending repayments', eyebrow: 'IPO' },
  'ipo-friend-balances': { title: 'Money with friends', eyebrow: 'IPO' },
  athlete: { title: 'Athlete Hub', eyebrow: 'Private training and recovery' },
  'athlete-activity': { title: 'Activity details', eyebrow: 'Athlete Hub' },
  habits: { title: 'Habit Tracker', eyebrow: 'Small steps, lasting change' },
  'habit-new': { title: 'New habit', eyebrow: 'Habit Tracker' },
  'habit-progress': { title: 'Progress', eyebrow: 'Habit Tracker' },
  'habit-updates': { title: 'Daily Updates', eyebrow: 'Habit Tracker' },
  setup: { title: 'Categories', eyebrow: 'How you record and group money' },
  settings: { title: 'Settings', eyebrow: 'Preferences and data' },
};
