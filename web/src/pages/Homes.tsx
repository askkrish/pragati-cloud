// Each role's home: one screen that answers "what needs me now", most urgent first.
//
// The time strip is the signature: every job carries a thin bar that fills as its clock runs, green,
// then amber with under a quarter of the time left, then red once past it.
import type { ReactNode } from 'react';
import { OpenPolls } from './Polls.tsx';
import { Stars } from './Work.tsx';
import { rupees } from '../api.ts';
import { t, tf } from '../i18n.ts';
import { can, type Home, useApp } from '../main.tsx';
import { Icon, Link, Loading, useApi } from '../ui.tsx';
import { MoneyHome } from './Money.tsx';
import { GateHome, VisitorsCard } from './Gate.tsx';
import { Attendance, DutyCard, HandoversToSignOff, Patrols } from './Workforce.tsx';
import { BookingsCard } from './Bookings.tsx';
import { YourBills } from './Close.tsx';
import { DailyPanel, MyAreasPanel, PlanHomePanel } from './Plan.tsx';

export const HOME_LABEL: Record<Home, string> = {
  gate: 'Gate', rounds: 'My rounds', jobs: 'My jobs', team: 'My team', inbox: 'Inbox', site: 'Site today', decisions: 'Decisions',
  money: 'Money', my_home: 'My home', premises: 'My premises', off_duty: 'Home',
};

export type Clock = { dueAt: string; totalMinutes: number; minutesLeft: number; usedPct: number; state: 'ok' | 'risk' | 'late' | 'met' | 'missed' };
export type NowItem = { type: 'job' | 'check' | 'approval'; id: string; ref: string | null; title: string; place: string | null; who: string | null;
  status: string; priority?: string; kind?: string; category?: string; clock: Clock | null; response?: Clock | null; to: string; needs?: any };
type Now = { home: Home; today: string; minute: string; site: string; operator: { name: string; contractRef: string; client: string } | null;
  duty: any; items: NowItem[]; counts?: Record<string, number>; scorecard?: Scorecard; staff?: Staff[]; steps?: Record<string, number>;
  myDuty?: any; gate?: any; patrols?: any[]; roster?: { people: any[] }; handovers?: any[]; visitors?: any;
  plan?: any; dailyUpdate?: any; latestUpdate?: any; myAreas?: any[] };
type Scorecard = { days: number; sla: { planned_compliance_target_pct: number }; responsePct: number | null; fixPct: number | null; jobsMeasured: number;
  plannedPct: number | null; plannedDue: number; plannedMissed: number; openJobs: number; lateJobs: number; atRiskJobs: number; raised: number;
  pendingApprovals: number; contractStaff: number };
type Staff = { id: string; name: string; role: string; roleKey: string; shift: string | null; onShift: boolean };

// ---------------------------------------------------------------- pieces
const span = (m: number) => {
  const a = Math.abs(m);
  if (a < 60) return `${a} min`;
  if (a < 48 * 60) return `${Math.floor(a / 60)} h ${a % 60 ? `${a % 60} m` : ''}`.trim();
  return `${Math.round(a / 1440)} days`;
};
export const timeWords = (c: Clock | null | undefined) => !c ? '' : c.state === 'late' ? `${span(c.minutesLeft)} late`
  : c.state === 'met' ? 'Done in time' : c.state === 'missed' ? 'Done late' : `${span(c.minutesLeft)} left`;

export function TimeStrip({ clock, label = 'time' }: { clock: Clock | null | undefined; label?: string }) {
  if (!clock) return <div className="strip-track" aria-hidden="true" />;
  const pct = clock.state === 'late' ? 100 : clock.usedPct;
  return <div className="strip-track" role="img" aria-label={`${pct}% of the ${label} used, ${timeWords(clock)}`}>
    <i className={`strip-fill s-${clock.state}`} style={{ width: `${Math.max(3, pct)}%` }} />
  </div>;
}

const PRIORITY: Record<string, string> = { urgent: 'Urgent', high: 'High priority', normal: 'Normal', low: 'Low priority' };
const STATUS: Record<string, string> = { new: 'Raised', open: 'Assigned', in_progress: 'In progress', on_hold: 'On hold', done: 'Done, to be checked',
  closed: 'Closed', due: 'Due now', missed: 'Missed', upcoming: 'Later today', skipped: 'Skipped', blocked: 'Blocked', waiting: 'Your vote' };

export function JobCard({ item, compact = false }: { item: NowItem; compact?: boolean }) {
  const { me } = useApp();
  const who = item.who === me.person.name ? t('You') : item.who;
  const respond = !item.who && item.response && item.type === 'job';
  const clock = respond ? item.response : item.clock;
  const meta = [item.place, item.type === 'job' ? (who ? who : t('Not yet given to anyone')) : item.type === 'approval' ? `${t('raised by')} ${who}` : who,
    item.priority && item.priority !== 'normal' ? PRIORITY[item.priority] : null,
    item.type === 'approval' && item.needs?.amountPaise ? rupees(item.needs.amountPaise) : null].filter(Boolean).join(' · ');
  return <Link to={item.to} className={`job-card${compact ? ' compact' : ''}`}>
    <span className="job-body">
      <span className="job-top">
        <span className="job-title">{item.title}</span>
        {clock && <span className={`job-left t-${clock.state}`}>{respond && clock.state !== 'late' ? `${span(clock.minutesLeft)} to respond` : timeWords(clock)}</span>}
        {!clock && item.type !== 'approval' && (item.needs?.rateMe ? <span className="tag rate-me">{t('Rate it')}</span>
          : <span className="job-left">{t(STATUS[item.status] ?? item.status)}</span>)}
      </span>
      <span className="job-meta">{item.ref ? `${item.ref} · ` : ''}{meta}</span>
    </span>
    {item.type !== 'approval' && <TimeStrip clock={clock} label={respond ? 'response time' : item.type === 'check' ? 'window' : 'fix time'} />}
  </Link>;
}

function CheckRow({ item }: { item: NowItem }) {
  const done = item.status === 'done';
  const window = item.needs?.start ? `${item.needs.start}${item.needs.end ? `–${item.needs.end}` : ''}` : t('Any time today');
  return <Link to="/work" className={`check-line c-${item.status}`}>
    <span className="mark" aria-hidden="true">{done ? '✓' : ''}</span>
    <span className="job-body">
      <span className="job-title">{item.title}</span>
      <span className="job-meta">{item.place} · {window}{item.needs?.reading ? ` · ${item.needs.reading.label}` : ''}{item.needs?.photo ? ` · ${t('photo')}` : ''}</span>
    </span>
    <span className={`job-left t-${item.clock?.state ?? 'none'}`}>{done ? t('Done') : t(STATUS[item.status] ?? item.status)}</span>
  </Link>;
}

export function Kpi({ label, value, note, tone, to }: { label: string; value: ReactNode; note?: ReactNode; tone?: 'ok' | 'risk' | 'late'; to?: string }) {
  const body = <><span className="kpi-label">{label}</span><span className={`kpi-value${tone ? ` t-${tone}` : ''}`}>{value}</span>{note && <span className="kpi-note">{note}</span>}</>;
  return to ? <Link to={to} className="kpi">{body}</Link> : <div className="kpi">{body}</div>;
}
const pctTone = (v: number | null, target = 95): 'ok' | 'risk' | 'late' | undefined =>
  v === null ? undefined : v >= target ? 'ok' : v >= target - 10 ? 'risk' : 'late';
const pctText = (v: number | null) => v === null ? '–' : `${v.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;

function Band({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return <header className="band">
    <h1>{title}</h1>
    {sub && <p>{sub}</p>}
    {children && <div className="band-actions">{children}</div>}
  </header>;
}
function Group({ title, link, children, empty }: { title: string; link?: { to: string; label: string }; children: ReactNode[] | ReactNode; empty?: string }) {
  const list = Array.isArray(children) ? children.filter(Boolean) : [children];
  return <section className="group">
    <header><h2>{title}</h2>{link && <Link to={link.to}>{link.label}</Link>}</header>
    {list.length ? <div className="cards">{list}</div> : <p className="empty-line">{empty ?? 'Nothing here.'}</p>}
  </section>;
}

const firstName = (n: string) => n.split(' ')[0];
const dayWords = (day: string, minute: string) =>
  `${new Date(day + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}, ${minute}`;

function useNow() {
  return useApi<Now>('/api/now');
}

// Planned checks read best in the order of the day.
const byTime = (xs: NowItem[]) => [...xs].sort((a, b) => String(a.needs?.start ?? '99').localeCompare(String(b.needs?.start ?? '99')));

// ---------------------------------------------------------------- homes
export function HomeFor() {
  const { me } = useApp();
  switch (me.home) {
    case 'gate': return <GateHome />;
    case 'rounds': return <RoundsHome />;
    case 'jobs': return <JobsHome />;
    case 'team': return <TeamHome />;
    case 'inbox': return <InboxHome />;
    case 'site': return <SiteHome />;
    case 'decisions': return <DecisionsHome />;
    case 'money': return <MoneyHomeFor />;
    case 'premises': return <ResidentHome premises />;
    case 'off_duty': return <OffDuty />;
    default: return <ResidentHome />;
  }
}

function roleLine(me: ReturnType<typeof useApp>['me']) {
  return me.roles.map(r => [r.name, r.scope, r.shift ? `${r.shift} shift` : null].filter(Boolean).join(', ')).join('; ');
}

function RoundsHome() {
  const { me } = useApp();
  const { data, loading, reload } = useNow();
  if (loading && !data) return <Loading />;
  const n = data!;
  const rounds = byTime(n.items.filter(i => i.type === 'check'));
  const done = n.counts?.roundsDone ?? 0, all = n.counts?.rounds ?? 0;
  return <>
    <Band title={t('My rounds')} sub={`${me.person.name} · ${n.site}`}>
      <Link to="/work" className="band-button light">{Icon.rounds}<span>{tf('{done} of {all} done', { done, all })}</span></Link>
      <Link to="/work/orders/new" className="band-button">{Icon.report}<span>{t('Report a problem')}</span></Link>
    </Band>
    <DutyCard duty={n.myDuty} onChange={reload} />
    <Group title={t('Today, in order')} link={{ to: '/work', label: t('Open the checklist') }} empty="No rounds are set for you today.">
      {rounds.map(p => <CheckRow key={p.id} item={p} />)}
    </Group>
    <Group title={t('Problems you reported')} empty="Nothing you reported is open.">{n.items.filter(i => i.type === 'job').map(j => <JobCard key={j.id} item={j} />)}</Group>
  </>;
}

function JobsHome() {
  const { me } = useApp();
  const { data, loading, reload } = useNow();
  if (loading && !data) return <Loading />;
  const n = data!;
  return <>
    <Band title={t('My jobs')} sub={`${me.person.name} · ${roleLine(me)} · ${n.site}`}>
      <Link to="/work/assets" className="band-button light">{Icon.scan}<span>{t('Find an asset')}</span></Link>
      <Link to="/work/orders/new" className="band-button">{Icon.report}<span>{t('Report a problem')}</span></Link>
    </Band>
    <DutyCard duty={n.myDuty} onChange={reload} />
    <div className="kpis">
      <Kpi label={t('Open jobs')} value={n.counts?.jobs ?? 0} note={n.counts?.late ? `${n.counts.late} past the fix time` : 'none late'} tone={n.counts?.late ? 'late' : undefined} />
      <Kpi label={t('Planned today')} value={<>{n.counts?.checksDone ?? 0}<small> {t('of')} {n.counts?.checks ?? 0}</small></>} to="/work" />
    </div>
    <Group title={t('Jobs, least time left first')} empty="No jobs are given to you right now.">
      {n.items.filter(i => i.type === 'job').map(j => <JobCard key={j.id} item={j} />)}
    </Group>
    <Group title={t('Planned today')} link={{ to: '/work', label: t('All checks') }} empty="No planned checks for you today.">
      {byTime(n.items.filter(i => i.type === 'check')).map(p => <CheckRow key={p.id} item={p} />)}
    </Group>
  </>;
}

function StaffList({ staff }: { staff: Staff[] }) {
  const on = staff.filter(s => s.onShift);
  return <section className="group">
    <header><h2>{t('On shift now')}</h2><span className="quiet">{on.length} {t('of')} {staff.length} {t('on the roster')}</span></header>
    {staff.length ? <div className="rows">{staff.map(s => <div key={s.id} className="row">
      <span><span className="title">{s.name}</span><br /><span className="meta">{s.role}{s.shift ? ` · ${s.shift}` : ''}</span></span>
      <span className={`pill ${s.onShift ? 'p-ok' : 'p-off'}`}>{s.onShift ? t('On shift') : t('Off shift')}</span>
    </div>)}</div> : <p className="empty-line">No operator staff are on this site's roster yet.</p>}
  </section>;
}

function TeamHome() {
  const { me } = useApp();
  const { data, loading, reload } = useNow();
  if (loading && !data) return <Loading />;
  const n = data!;
  const c = n.counts ?? {};
  return <>
    <Band title={t('My team today')} sub={`${me.person.name} · ${roleLine(me)} · ${n.site}`}>
      <Link to="/work/orders/new" className="band-button">{Icon.report}<span>{t('Raise a job')}</span></Link>
      {can(me, 'workforce.manage') && <Link to="/team/roster" className="band-button light">{Icon.team}<span>{t('Roster')}</span></Link>}
    </Band>
    <div className="kpis">
      <Kpi label={t('Checks done today')} value={<>{c.checksDone ?? 0}<small> {t('of')} {c.checks ?? 0}</small></>} to="/work" />
      <Kpi label={t('Missed checks')} value={c.missed ?? 0} tone={c.missed ? 'late' : 'ok'} to="/work" />
      <Kpi label={t('Jobs past their fix time')} value={c.late ?? 0} tone={c.late ? 'late' : 'ok'} to="/work/orders" />
      <Kpi label={t('Waiting to be assigned')} value={c.unassigned ?? 0} tone={c.unassigned ? 'risk' : undefined} to="/work/orders" />
    </div>
    <DutyCard duty={n.myDuty} onChange={reload} />
    <div className="split">
      <Group title={t('Needs you now')} empty="Nothing is missed, late or unassigned.">{n.items.map(i => i.type === 'check' ? <CheckRow key={i.id} item={i} /> : <JobCard key={i.id} item={i} />)}</Group>
      <div className="stack">
        {n.roster ? <Attendance roster={n.roster} /> : n.staff && <StaffList staff={n.staff} />}
        <HandoversToSignOff handovers={n.handovers ?? []} onChange={reload} />
        <Patrols rounds={n.patrols ?? []} />
      </div>
    </div>
  </>;
}

function InboxHome() {
  const { me } = useApp();
  const { data, loading, reload } = useNow();
  if (loading && !data) return <Loading />;
  const n = data!;
  const c = n.counts ?? {};
  return <>
    <div className="page-top">
      <div><h1>{t('Inbox')}</h1><p className="quiet">{dayWords(n.today, n.minute)} · {firstName(me.person.name)}, {t('helpdesk')}</p></div>
      <div className="actions">{can(me, 'bookings.manage') && <Link to="/bookings/desk" className="button">{t('Bookings desk')}</Link>}
        <Link to="/work/orders/new" className="button primary">{t('Log a request')}</Link></div>
    </div>
    <DutyCard duty={n.myDuty} onChange={reload} />
    <div className="kpis">
      <Kpi label={t('Open requests')} value={c.open ?? 0} />
      <Kpi label={t('Waiting to be assigned')} value={c.unassigned ?? 0} tone={c.unassigned ? 'risk' : undefined} />
      <Kpi label={t('Close to their time')} value={c.risk ?? 0} tone={c.risk ? 'risk' : undefined} />
      <Kpi label={t('Past their time')} value={c.late ?? 0} tone={c.late ? 'late' : 'ok'} />
    </div>
    <Group title={t('Requests and incidents, least time left first')} link={{ to: '/work/orders', label: t('All jobs') }} empty="No open requests.">
      {n.items.map(j => <JobCard key={j.id} item={j} />)}
    </Group>
  </>;
}

function ScoreKpis({ s }: { s: Scorecard }) {
  const target = s.sla?.planned_compliance_target_pct ?? 95;
  return <div className="kpis">
    <Kpi label={t('Requests fixed within time')} value={pctText(s.fixPct)} tone={pctTone(s.fixPct, target)}
      note={`last ${s.days} days · ${s.jobsMeasured} measured · target ${target}%`} />
    <Kpi label={t('Answered within time')} value={pctText(s.responsePct)} tone={pctTone(s.responsePct, target)} note={`target ${target}%`} />
    <Kpi label={t('Planned checks on time')} value={pctText(s.plannedPct)} tone={pctTone(s.plannedPct, target)}
      note={`${s.plannedDue} due · ${s.plannedMissed} missed`} to="/work/routines" />
    <Kpi label={t('Open jobs')} value={s.openJobs} tone={s.lateJobs ? 'late' : s.atRiskJobs ? 'risk' : undefined}
      note={s.lateJobs ? `${s.lateJobs} late, ${s.atRiskJobs} close` : s.atRiskJobs ? `${s.atRiskJobs} close to their time` : 'none late'} to="/work/orders" />
  </div>;
}

function SiteHome() {
  const { me } = useApp();
  const { data, loading, reload } = useNow();
  if (loading && !data) return <Loading />;
  const n = data!;
  const st = n.steps ?? {};
  const votes = n.items.filter(i => i.type === 'approval');
  return <>
    <div className="page-top">
      <div><h1>{t('Site today')}</h1><p className="quiet">{dayWords(n.today, n.minute)} · {firstName(me.person.name)}
        {n.operator ? ` · for ${n.operator.client}, contract ${n.operator.contractRef}` : ''}</p></div>
      <div className="actions"><Link to="/search" className="button">{t('Find')}</Link><Link to="/work/orders/new" className="button primary">{t('Raise a job')}</Link></div>
    </div>
    <DutyCard duty={n.myDuty} onChange={reload} />
    {n.dailyUpdate && <DailyPanel daily={n.dailyUpdate} canPost compact />}
    {n.plan && <PlanHomePanel plan={n.plan} />}
    {n.scorecard && <section className="group"><header><h2>{t('Last 30 days')}</h2><Link to="/scorecard">{t('Monthly scorecard')}</Link></header>
      <ScoreKpis s={n.scorecard} /></section>}
    <ResidentsSay />
    {(n.gate || n.roster) && <div className="kpis">
      {n.roster && <Kpi label={t('Staff in now')} value={n.roster.people.filter(p => ['present', 'late'].includes(p.state)).length}
        note={`${n.roster.people.filter(p => p.state === 'missing').length} ${t('not checked in')} · ${n.roster.people.filter(p => p.state === 'leave').length} ${t('on leave')}`}
        tone={n.roster.people.some(p => p.state === 'missing') ? 'risk' : undefined} />}
      {n.gate && <Kpi label={t('Visitors inside')} value={n.gate.inside} note={`${n.gate.today?.entries ?? 0} ${t('entries today')} · ${n.gate.expected} ${t('expected')}`}
        to={can(me, 'gate.view') || can(me, 'gate.operate') ? '/gate/log' : undefined} />}
      {n.gate && n.gate.waiting > 0 && <Kpi label={t('Waiting at the gate')} value={n.gate.waiting} tone="risk" />}
    </div>}
    <section className="group">
      <header><h2>{t('Jobs, by step')}</h2><Link to="/work/orders">{t('All jobs')}</Link></header>
      <div className="steps">
        {[['raised', 'Raised'], ['assigned', 'Assigned'], ['inProgress', 'In progress'], ['toCheck', 'Done, to check']].map(([k, label]) =>
          <Link key={k} to="/work/orders" className="step"><span className="step-n">{st[k] ?? 0}</span><span>{t(label)}</span></Link>)}
      </div>
    </section>
    <div className="split">
      <Group title={t('Needs you now')} empty="Nothing is late, close to its time or unassigned.">
        {n.items.filter(i => i.type === 'job').map(j => <JobCard key={j.id} item={j} />)}
      </Group>
      <div className="stack">
        {votes.length > 0 && <Group title={t('Waiting for your vote')}>{votes.map(v => <JobCard key={v.id} item={v} />)}</Group>}
        {n.roster ? <Attendance roster={n.roster} /> : n.staff && <StaffList staff={n.staff} />}
      </div>
    </div>
  </>;
}

function DecisionsHome() {
  const { me } = useApp();
  const { data, loading } = useNow();
  const notices = useApi<any[]>('/api/notices?limit=3');
  if (loading && !data) return <Loading />;
  const n = data!;
  const votes = n.items.filter(i => i.type === 'approval');
  return <>
    <div className="page-top">
      <div><h1>{t('Decisions and health')}</h1><p className="quiet">{n.site} · {firstName(me.person.name)}, {roleLine(me)}</p></div>
      {can(me, 'approvals.propose') && <Link to="/approvals/new" className="button">{t('Raise an approval')}</Link>}
    </div>
    <Group title={t('Waiting for your vote')} link={{ to: '/approvals', label: `${t('All approvals')} (${n.counts?.pendingApprovals ?? 0} open)` }}
      empty="Nothing is waiting for your vote.">
      {votes.map(v => <Link key={v.id} to={v.to} className="vote-card">
        <span className="job-title">{v.title}</span>
        <span className="job-meta">{v.ref} · raised by {v.who}{v.needs?.amountPaise ? ` · ${rupees(v.needs.amountPaise)}` : ''}</span>
        <span className="vote-cta">{t('Read and vote')}</span>
      </Link>)}
    </Group>
    {n.plan && <PlanHomePanel plan={n.plan} />}
    {n.plan && <DailyPanel canPost={false} compact />}
    {n.myAreas && <MyAreasPanel areas={n.myAreas} />}
    {n.scorecard && <section className="group">
      <header><h2>{n.operator ? `${t('How')} ${n.operator.name} ${t('is doing')}` : t('How the site is doing')}</h2>
        <span className="actions"><Link to="/scorecard">{t('Monthly scorecard')}</Link><Link to="/packs">{t('Reports')}</Link></span></header>
      <ScoreKpis s={n.scorecard} />
    </section>}
    <ResidentsSay />
    <Group title={t('Notices')} link={{ to: '/notices', label: t('All notices') }} empty="No notices.">
      {(notices.data ?? []).map(x => <Link key={x.id} to={`/notices/${x.id}`} className="row-card"><span className="job-title">{x.title}</span>
        <span className="job-meta">{new Date(x.publish_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span></Link>)}
    </Group>
    <p><Link to="/overview">{t('The community at a glance')}</Link></p>
  </>;
}

// How residents rated the requests finished in the last 30 days, and what the latest ones said.
function ResidentsSay() {
  const { data } = useApi<any>('/api/ratings?days=30');
  if (!data || !data.count) return null;
  const low = data.recent.filter((r: any) => r.rating <= 2).slice(0, 1);
  const shown = [...low, ...data.recent.filter((r: any) => r.comment && !low.includes(r))].slice(0, 2);
  return <section className="group">
    <header><h2>{t('What residents say')}</h2><span className="quiet">{t('Last 30 days')}</span></header>
    <div className="kpis">
      <Kpi label={t('Average rating')} value={<>{data.average.toFixed(1)} <Stars value={data.average} size="s" /></>}
        note={tf('{n} ratings of {m} finished requests', { n: data.count, m: data.finishedRequests })} tone={data.average < 3.5 ? 'risk' : undefined} />
      <Kpi label={t('Happy (4 or 5 stars)')} value={`${Math.round(data.happy * 100 / data.count)}%`}
        note={data.unhappy ? tf('{n} unhappy (1 or 2 stars)', { n: data.unhappy }) : t('Nobody unhappy')} tone={data.unhappy ? 'risk' : undefined} />
    </div>
    {shown.length > 0 && <div className="cards">{shown.map((r: any) => <Link key={r.workOrderId} to={`/work/orders/${r.workOrderId}`} className="row-card">
      <span className="job-title"><Stars value={r.rating} size="s" /> {r.comment || r.title}</span>
      <span className="job-meta">{r.ref} · {r.title} · {r.by}</span></Link>)}</div>}
  </section>;
}

function MoneyHomeFor() {
  const { data } = useNow();
  const votes = (data?.items ?? []).filter(i => i.type === 'approval');
  return <>
    {votes.length > 0 && <Group title={t('Waiting for your vote')}>{votes.map(v => <JobCard key={v.id} item={v} />)}</Group>}
    <MoneyHome />
  </>;
}

function ResidentHome({ premises = false }: { premises?: boolean }) {
  const { me } = useApp();
  const { data, loading, reload } = useNow();
  const dues = useApi<any>('/api/my/dues');
  const notices = useApi<any[]>('/api/notices?limit=3');
  if (loading && !data) return <Loading />;
  const n = data!;
  const places = premises ? me.premises : me.homes.filter((h, i, a) => a.findIndex(x => x.id === h.id) === i);
  const due = (dues.data?.homes ?? []).reduce((s: number, h: any) => s + Math.max(0, Number(h.dues?.balance ?? 0)), 0);
  const open = n.items.filter(i => i.type === 'job' && !['done', 'closed'].includes(i.status));
  const recent = n.items.filter(i => i.type === 'job' && ['done', 'closed'].includes(i.status)).slice(0, 3);
  const org = premises ? me.premises[0]?.organisation : null;
  return <>
    <Band title={premises ? t('My premises') : t('My home')}
      sub={premises ? `${org ?? ''} · ${places.map((p: any) => p.label).join(', ')} · ${n.site}` : `${places.map((p: any) => p.label).join(', ')} · ${n.site}`}>
      <Link to="/requests" className="band-button">{Icon.report}<span>{t('Raise a request')}</span></Link>
      <Link to="/dues" className="band-button light">{Icon.money}<span>{due > 0 ? `${rupees(due)} ${t('due')}` : t('Nothing due')}</span></Link>
    </Band>
    <VisitorsCard v={n.visitors} onChange={reload} premises={premises} />
    <OpenPolls />
    {n.items.filter(i => i.type === 'approval').length > 0 && <Group title={t('Waiting for your vote')}>
      {n.items.filter(i => i.type === 'approval').map(v => <JobCard key={v.id} item={v} />)}</Group>}
    <Group title={t('Your requests')} link={{ to: '/requests', label: t('All requests') }} empty="No open requests. Raise one when something needs fixing.">
      {open.map(j => <JobCard key={j.id} item={j} />)}
    </Group>
    {recent.length > 0 && <Group title={t('Recently fixed')}>{recent.map(j => <JobCard key={j.id} item={j} compact />)}</Group>}
    <Group title={t('Notices')} link={{ to: '/notices', label: t('All notices') }} empty="No notices.">
      {(notices.data ?? []).map(x => <Link key={x.id} to={`/notices/${x.id}`} className="row-card"><span className="job-title">{x.title}</span>
        <span className="job-meta">{new Date(x.publish_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span></Link>)}
    </Group>
    {premises && <YourBills limit={4} title="Shared costs and bills" />}
    <BookingsCard />
  </>;
}

function OffDuty() {
  const { me } = useApp();
  return <>
    <Band title={me.duty.contractEnded && !me.duty.offDuty ? t('Access ended') : t('You are off duty')} sub={me.person.name} />
    <section className="panel pad">
      {me.duty.offDuty && me.duty.nextShift
        ? <p>Your {me.duty.nextShift.name} shift starts at <b>{me.duty.nextShift.startsAt}</b>. The gate, rounds and jobs open here when it begins.</p>
        : me.duty.contractEnded ? <p>Your company's contract for this site has ended, so this site's work is closed to you. Ask your supervisor if this is a mistake.</p>
        : <p>Nothing is open to you right now.</p>}
    </section>
  </>;
}
