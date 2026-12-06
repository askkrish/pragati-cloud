import { createContext, useContext, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { api } from './api.ts';
import { langChosen, setLang, t, useLang } from './i18n.ts';
import { setActionColor, setSiteDefault } from './theme.ts';
import { Icon, Initials, Link, Loading, usePath } from './ui.tsx';
import { SignIn } from './pages/SignIn.tsx';
import { Overview } from './pages/Home.tsx';
import { HOME_LABEL, HomeFor } from './pages/Homes.tsx';
import { Checkpoints, GateLog, PatrolPage, ScanLanding, VisitorsPage } from './pages/Gate.tsx';
import { HandoverPage, RosterPage } from './pages/Workforce.tsx';
import { BillsToPay, BillView, MonthClosePage, OperatorInvoiceView } from './pages/Close.tsx';
import { BookingDesk, BookingsPage } from './pages/Bookings.tsx';
import { BuyingPage } from './pages/Buying.tsx';
import { OperatorApp } from './pages/Portfolio.tsx';
import { PlaceView, UnitView } from './pages/Places.tsx';
import { ApprovalList, ApprovalNew, ApprovalView } from './pages/Approvals.tsx';
import { Committees, PeopleList, PersonView } from './pages/People.tsx';
import { Activity, MoreMenu, Roles, Rules, SettingsPage } from './pages/Settings.tsx';
import { IntegrationsPage } from './pages/Integrations.tsx';
import { VendorList, VendorView } from './pages/Procurement.tsx';
import { BankList, BankView, Billing, DuesList, MoneyHome, MoneySettings, MyDues, preparesVouchers, Reports, RunView, seesBooks, UnitStatement, Vouchers,
  VoucherView } from './pages/Money.tsx';
import { Ask, AskHistory } from './pages/Ask.tsx';
import { GoToRef, OfflineBanner, QrLabels, SearchPage } from './pages/Search.tsx';
import { Help } from './pages/Help.tsx';
import { Account } from './pages/Account.tsx';
import { RegisterImport } from './pages/Reading.tsx';
import { startOffline } from './offline.ts';
import { DocumentView, Library, NoticeBoard, NoticeView, Packs, PrintAnnual, PrintOwners, PrintStatement, PrintVoucher, PrintWeekly } from './pages/Notices.tsx';
import { PrintMonthly, ScorecardPage } from './pages/Scorecard.tsx';
import { AreasPage, PlanPage, PrintReview } from './pages/Plan.tsx';
import { AssetList, AssetNew, AssetView, isStaff, Requests, RoutineList, RoutineNew, RoutineView, Today, WorkOrderNew, WorkOrders,
  WorkOrderView } from './pages/Work.tsx';

export type Community = { kind: 'site' | 'operator'; platformName: string; brandName: string; primaryColor: string; languages: string[];
  assistantName: string; assistantOn: boolean; hasLogo: boolean; isDemo: boolean; demoChooser: boolean;
  siteName: string | null; operatorName: string | null; actionColor: string | null; defaultBackground: string };
export type Home = 'gate' | 'rounds' | 'jobs' | 'team' | 'inbox' | 'site' | 'decisions' | 'money' | 'my_home' | 'premises' | 'off_duty';
export type Me = { person: { id: string; name: string; phone: string; photo?: string | null; language?: string };
  roles: { key: string; name: string; scope: string | null; shift: string | null }[];
  permissions: string[]; wholeCommunity?: string[]; homes: any[]; premises: any[]; committees: any[]; waitingForMyVote: number; home: Home;
  duty: { offDuty: boolean; nextShift: { name: string; startsAt: string } | null; contractEnded: boolean } };

const Ctx = createContext<{ community: Community; me: Me; refreshMe: () => void; refreshCommunity: () => void } | null>(null);
export const useApp = () => useContext(Ctx)!;
export const can = (me: Me, p: string) => me.permissions.includes(p);
// Held for the whole community, not only for a block: for screens that list the whole community.
export const canAll = (me: Me, p: string) => (me.wholeCommunity ?? me.permissions).includes(p);
export const signOut = async () => { await api.post('/api/auth/signout'); location.href = '/'; };

// The name on top: the operator that runs the site, with the site below; or the association's own
// platform name when it runs itself.
export const brandLines = (c: Community) => c.operatorName && c.kind === 'site'
  ? { top: c.operatorName, below: c.siteName ?? c.brandName, letter: c.operatorName.trim()[0] ?? 'P' }
  : c.kind === 'operator' ? { top: c.platformName, below: 'Operator office', letter: c.platformName.trim()[0] ?? 'P' }
  : { top: c.platformName, below: c.siteName && c.siteName !== c.brandName ? c.siteName : 'Runs on Pragati Cloud', letter: c.brandName.trim()[0] ?? 'P' };

export function Brand({ community, to = '/' }: { community: Community; to?: string }) {
  const b = brandLines(community);
  return <Link to={to} className="brand">
    {community.hasLogo && !community.operatorName ? <img className="logo" src="/api/public/logo" alt="" /> : <span className="mark" aria-hidden="true">{b.letter.toUpperCase()}</span>}
    <span className="names"><span className="op">{b.top}</span><span className="site">{b.below}</span></span>
  </Link>;
}

function applyBrand(c: Community) {
  setActionColor(c.actionColor);
  setSiteDefault(c.defaultBackground);
  document.title = c.operatorName && c.kind === 'site' ? `${c.siteName ?? c.brandName} · ${c.operatorName}` : c.platformName;
}

function App() {
  useLang();
  const [community, setCommunity] = useState<Community | null>(null);
  const [missing, setMissing] = useState(false);
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const loadCommunity = () => api.get<Community>('/api/public/community').then(c => { setCommunity(c); applyBrand(c); }).catch(() => setMissing(true));
  const loadMe = () => api.get<Me>('/api/me').then(m => {
    if (!langChosen()) setLang(m.person.language || 'en', false);
    setMe(m);
  }).catch(() => setMe(null));
  useEffect(() => {
    loadCommunity();
    const out = () => setMe(null);
    window.addEventListener('pragati:signed-out', out);
    return () => window.removeEventListener('pragati:signed-out', out);
  }, []);
  useEffect(() => { if (community?.kind === 'site') loadMe(); }, [community?.kind]);

  if (missing) return <main><h1>No community here</h1><p>This web address is not set up yet. Check the link your association or operator shared.</p></main>;
  if (!community) return <main><Loading /></main>;
  if (community.kind === 'operator') return <OperatorApp community={community} />;
  if (me === undefined) return <main><Loading /></main>;
  if (!me) return <SignIn community={community} onSignedIn={loadMe} />;
  return <Ctx.Provider value={{ community, me, refreshMe: loadMe, refreshCommunity: loadCommunity }}><Frame /></Ctx.Provider>;
}

type Tab = { to: string; label: string; icon: React.ReactNode; match: (p: string) => boolean; badge?: number };

// The menu follows the person's home: people on the ground get a few large tabs for their own day;
// office roles get the full menu (on phones, the first four and More).
function tabsFor(me: Me, community: Community): { tabs: Tab[]; phoneTabs: Tab[] } {
  const starts = (...ps: string[]) => (p: string) => ps.some(x => p === x || p.startsWith(x + '/'));
  const home: Tab = { to: '/', label: t(HOME_LABEL[me.home] ?? 'Home'), icon: HOME_ICON[me.home] ?? Icon.home, match: p => p === '/' };
  const me_: Tab = { to: '/account', label: t('Me'), icon: Icon.me, match: starts('/account') };
  const report: Tab = { to: '/work/orders/new', label: t('Report'), icon: Icon.report, match: p => p === '/work/orders/new' };
  const notices: Tab = { to: '/notices', label: t('Notices'), icon: Icon.notice, match: starts('/notices') };
  const field: Partial<Record<Home, Tab[]>> = {
    gate: [home, { to: '/patrol', label: t('Patrols'), icon: Icon.patrol, match: starts('/patrol', '/p', '/work') },
      { to: '/gate/log', label: t('Gate log'), icon: Icon.gate, match: starts('/gate') }, report, me_],
    rounds: [home, report, notices, me_],
    jobs: [home, { to: '/work', label: t('Planned'), icon: Icon.planned, match: p => p === '/work' || p.startsWith('/work/routines') },
      { to: '/work/assets', label: t('Assets'), icon: Icon.asset, match: starts('/work/assets') }, me_],
    team: [home, { to: '/work/orders', label: t('Jobs'), icon: Icon.work, match: starts('/work/orders') },
      { to: '/work', label: t('Checks'), icon: Icon.planned, match: p => p === '/work' || starts('/work/routines', '/work/checkpoints')(p) },
      ...(can(me, 'workforce.manage') ? [{ to: '/team/roster', label: t('Roster'), icon: Icon.team, match: starts('/team') }] : []), me_],
    off_duty: [home, me_],
  };
  if (field[me.home]) return { tabs: field[me.home]!, phoneTabs: field[me.home]! };
  const hasHome = me.homes.length > 0 || me.premises.length > 0;
  const tabs = ([
    home,
    // The committee's list for the site manager, agreed at each review.
    me.wholeCommunity?.includes('plan.view') ? { to: '/list', label: t('List'), icon: Icon.list, match: starts('/list', '/areas') } : null,
    isStaff(me) ? { to: '/work/orders', label: t('Jobs'), icon: Icon.work, match: starts('/work/orders') } : null,
    isStaff(me) ? { to: '/work', label: t('Checks'), icon: Icon.planned, match: (p: string) => p === '/work' || starts('/work/routines', '/work/assets', '/work/qr')(p) } : null,
    hasHome && me.home !== 'money' ? { to: '/requests', label: t('Requests'), icon: Icon.report, match: starts('/requests') } : null,
    me.home === 'money' ? null : seesBooks(me) || preparesVouchers(me) ? { to: '/money', label: t('Money'), icon: Icon.money, match: starts('/money') }
      : hasHome ? { to: '/dues', label: t('Dues'), icon: Icon.money, match: starts('/dues') } : null,
    can(me, 'approvals.view') || me.waitingForMyVote ? { to: '/approvals', label: t('Approvals'), icon: Icon.approve, match: starts('/approvals'),
      badge: me.waitingForMyVote } : null,
    can(me, 'procurement.view') ? { to: '/buying', label: t('Buying'), icon: Icon.buy, match: starts('/buying', '/work/vendors') } : null,
    notices,
    community.assistantOn ? { to: '/ask', label: t('Ask'), icon: Icon.ask, match: starts('/ask') } : null,
    can(me, 'property.view') ? { to: '/places', label: t('Places'), icon: Icon.plan, match: starts('/places', '/units') } : null,
    canAll(me, 'people.view') ? { to: '/people', label: t('People'), icon: Icon.people, match: starts('/people', '/committees') } : null,
    can(me, 'operations.view') || can(me, 'finance.view') ? { to: '/packs', label: t('Reports'), icon: Icon.report2, match: starts('/packs') } : null,
  ].filter(Boolean) as Tab[]);
  const more: Tab = { to: '/more', label: t('More'), icon: Icon.more, match: starts('/more', '/settings', '/account', '/help', '/search', '/overview') };
  return { tabs: [...tabs, more], phoneTabs: [...tabs.slice(0, 4), more] };
}

const HOME_ICON: Record<Home, React.ReactNode> = {
  gate: Icon.gate, rounds: Icon.rounds, jobs: Icon.wrench, team: Icon.team, inbox: Icon.inbox, site: Icon.gauge, decisions: Icon.approve,
  money: Icon.money, my_home: Icon.home, premises: Icon.building, off_duty: Icon.home,
};

function Frame() {
  const { community, me } = useApp();
  const path = usePath().split('?')[0];
  useLang();
  const { tabs, phoneTabs } = tabsFor(me, community);
  const phoneSet = new Set(phoneTabs.map(t => t.to));

  let page;
  const m = (re: RegExp) => re.exec(path);
  let r: RegExpExecArray | null;
  if (path === '/') page = <HomeFor />;
  else if (path === '/overview') page = <Overview />;
  else if (path === '/places') page = <PlaceView id={null} />;
  else if ((r = m(/^\/places\/([\w-]+)$/))) page = <PlaceView id={r[1]} />;
  else if ((r = m(/^\/units\/([\w-]+)$/))) page = <UnitView id={r[1]} />;
  else if (path === '/approvals') page = <ApprovalList />;
  else if (path === '/approvals/new') page = <ApprovalNew />;
  else if ((r = m(/^\/approvals\/([\w-]+)$/))) page = <ApprovalView id={r[1]} />;
  else if (path === '/people') page = <PeopleList />;
  else if ((r = m(/^\/people\/([\w-]+)$/))) page = <PersonView id={r[1]} />;
  else if (path === '/committees') page = <Committees />;
  else if (path === '/work') page = <Today />;
  else if (path === '/work/orders') page = <WorkOrders />;
  else if (path === '/work/orders/new') page = <WorkOrderNew />;
  else if ((r = m(/^\/work\/orders\/([\w-]+)$/))) page = <WorkOrderView id={r[1]} />;
  else if (path === '/work/routines') page = <RoutineList />;
  else if (path === '/work/routines/new') page = <RoutineNew />;
  else if ((r = m(/^\/work\/routines\/([\w-]+)$/))) page = <RoutineView id={r[1]} />;
  else if (path === '/work/assets') page = <AssetList />;
  else if (path === '/work/assets/new') page = <AssetNew />;
  else if ((r = m(/^\/work\/assets\/([\w-]+)$/))) page = <AssetView id={r[1]} />;
  else if (path === '/work/vendors') page = <VendorList />;
  else if ((r = m(/^\/work\/vendors\/([\w-]+)$/))) page = <VendorView id={r[1]} />;
  else if (path === '/requests') page = <Requests />;
  else if (path === '/money') page = <MoneyHome />;
  else if (path === '/money/dues') page = <DuesList />;
  else if ((r = m(/^\/money\/units\/([\w-]+)$/))) page = <UnitStatement id={r[1]} />;
  else if (path === '/money/billing') page = <Billing />;
  else if ((r = m(/^\/money\/runs\/([\w-]+)$/))) page = <RunView id={r[1]} />;
  else if (path === '/money/vouchers') page = <Vouchers />;
  else if ((r = m(/^\/money\/vouchers\/([\w-]+)$/))) page = <VoucherView id={r[1]} />;
  else if (path === '/money/bank') page = <BankList />;
  else if ((r = m(/^\/money\/bank\/([\w-]+)$/))) page = <BankView id={r[1]} />;
  else if (path === '/money/reports') page = <Reports />;
  else if (path === '/money/settings') page = <MoneySettings />;
  else if (path === '/dues') page = <MyDues />;
  else if (path === '/notices') page = <NoticeBoard />;
  else if ((r = m(/^\/notices\/([\w-]+)$/))) page = <NoticeView id={r[1]} />;
  else if (path === '/records') page = <Library />;
  else if ((r = m(/^\/records\/([\w-]+)$/))) page = <DocumentView id={r[1]} />;
  else if (path === '/packs') page = <Packs />;
  else if (path === '/ask') page = <Ask />;
  else if (path === '/ask/history') page = <AskHistory />;
  else if (path === '/search') page = <SearchPage />;
  else if (path === '/help') page = <Help />;
  else if (path === '/account') page = <Account />;
  else if ((r = m(/^\/go\/([A-Za-z]{2}-\d+)$/))) page = <GoToRef refText={r[1].toUpperCase()} />;
  else if (path === '/work/qr') page = <QrLabels />;
  else if (path === '/work/checkpoints') page = <Checkpoints />;
  else if (path === '/visitors') page = <VisitorsPage />;
  else if (path === '/gate/log') page = <GateLog />;
  else if (path === '/patrol') page = <PatrolPage />;
  else if ((r = m(/^\/p\/([A-Za-z0-9_-]{16,40})$/))) page = <ScanLanding token={r[1]} />;
  else if (path === '/handover') page = <HandoverPage />;
  else if (path === '/team/roster') page = <RosterPage />;
  else if (path === '/money/close') page = <MonthClosePage />;
  else if (path === '/money/bills') page = <BillsToPay />;
  else if ((r = m(/^\/money\/operator-invoices\/([\w-]+)$/))) page = <OperatorInvoiceView id={r[1]} />;
  else if ((r = m(/^\/bills\/([\w-]+)\/([\w-]+)$/))) page = <BillView runId={r[1]} unitId={r[2]} />;
  else if (path === '/bookings') page = <BookingsPage />;
  else if (path === '/bookings/desk') page = <BookingDesk />;
  else if (path === '/buying') page = <BuyingPage />;
  else if (path === '/scorecard') page = <ScorecardPage />;
  else if (path === '/list') page = <PlanPage />;
  else if (path === '/areas') page = <AreasPage />;
  else if (path === '/work/register') page = <RegisterImport />;
  else if (path === '/more') page = <MoreMenu />;
  else if (path === '/settings') page = <SettingsPage />;
  else if (path === '/settings/roles') page = <Roles />;
  else if (path === '/settings/rules') page = <Rules />;
  else if (path === '/settings/activity') page = <Activity />;
  else if (path === '/settings/integrations') page = <IntegrationsPage />;
  else page = <><h1>Not found</h1><p><Link to="/">Go to {t('Home')}</Link></p></>;

  if (path.startsWith('/print/')) {
    let printed;
    if (path === '/print/weekly') printed = <PrintWeekly />;
    else if (path === '/print/owners') printed = <PrintOwners />;
    else if (path === '/print/annual') printed = <PrintAnnual />;
    else if (path === '/print/monthly') printed = <PrintMonthly />;
    else if (path === '/print/review') printed = <PrintReview />;
    else if ((r = m(/^\/print\/statement\/([\w-]+)$/))) printed = <PrintStatement id={r[1]} />;
    else if ((r = m(/^\/print\/voucher\/([\w-]+)$/))) printed = <PrintVoucher id={r[1]} />;
    return <main className="print-main">{printed ?? <p>Not found</p>}</main>;
  }

  const b = brandLines(community);
  return <div className="frame">
    <header className="topbar">
      <Brand community={community} />
      <span className="spacer" />
      {me.home !== 'off_duty' && me.home !== 'gate' && me.home !== 'rounds' && <Link to="/search" className="icon-link" aria-label={t('Search')}>{Icon.search}</Link>}
      <Link to="/account" className="who" aria-label="Your account and settings"><Initials name={me.person.name} photo={me.person.photo} size={34} /></Link>
    </header>
    <nav className="nav" aria-label="Main">
      {/* A second copy of the brand: the top bar shows it on phones, the side bar on desktops. */}
      <div className="nav-brand"><Brand community={community} /></div>
      {community.operatorName && <div className="nav-site"><span>Site</span><b>{b.below}</b></div>}
      {tabs.map(tab => <Link key={tab.to} to={tab.to} aria-current={tab.match(path) ? 'page' : undefined}
        className={phoneSet.has(tab.to) ? 'item' : 'item desktop-tab'}>
        {tab.icon}<span>{tab.label}</span>{tab.badge ? <span className="badge" aria-label={`${tab.badge} waiting`}>{tab.badge}</span> : null}
      </Link>)}
      <div className="nav-foot">
        <Link to="/account">{me.person.name}</Link>
        <button onClick={() => signOut()}>{t('Sign out')}</button>
        <span>{community.operatorName ? 'Runs on Pragati Cloud' : `${community.platformName} runs on Pragati Cloud`}</span>
      </div>
    </nav>
    <main id="main">{community.isDemo && <p className="note demo-note">This is a demo. Every name, number and amount is made up.</p>}<OfflineBanner />{page}</main>
  </div>;
}

startOffline();
createRoot(document.getElementById('root')!).render(<App />);
