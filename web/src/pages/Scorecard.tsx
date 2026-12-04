// Scorecards and the client's monthly report.
//
// The site's scorecard (/scorecard) and the monthly report (/print/monthly) for the committee and
// those who run the site; the same pieces open in the operator's office for each site it runs
// (/sites/:id and /sites/:id/report). Every figure comes from the server; nothing is worked out here
// beyond formatting.
import type { ReactNode } from 'react';
import { rupees, shortDate } from '../api.ts';
import { t } from '../i18n.ts';
import { ErrorNote, Link, Loading, navigate, PageHead, useApi } from '../ui.tsx';
import { CATEGORY } from './labels.ts';

type Measure = { key: string; label: string; value: number | null; target: number; met: boolean | null; count: number; unit?: string };
type TrendRow = { month: string; partial: boolean; target: number; responsePct: number | null; fixPct: number | null; plannedPct: number | null;
  patrolPct: number | null; attendancePct: number | null; collectionPct: number | null; requests: number; visits: number; bookings: number };

export const pctText = (v: number | null | undefined) => v === null || v === undefined ? '–' : `${v.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;
const tone = (v: number | null, target: number) => v === null ? 'off' : v >= target ? 'ok' : v >= target - 5 ? 'risk' : 'late';
export const monthWords = (m: string) => new Date(m.slice(0, 7) + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthShort = (m: string) => new Date(m.slice(0, 7) + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' });
const rs = (p: number | string | null | undefined) => rupees(p ?? 0) || '₹0';
const overBy = (min: number) => min >= 1440 ? `${Math.round(min / 144) / 10} days` : min >= 60 ? `${Math.round(min / 6) / 10} hours` : `${min} minutes`;

// ---------------------------------------------------------------- pieces
// Each target as a meter: the bar is the month's figure on a 0–100% scale, the tick is the target.
export function MeasureList({ measures }: { measures: Measure[] }) {
  return <div className="meters">{measures.map(m => {
    const tn = tone(m.value, m.target);
    const short = m.value === null ? 0 : Math.round((m.target - m.value) * 10) / 10;
    return <div key={m.key} className="meter-row">
      <span className="meter-name">{t(m.label)}<span className="meter-count">{m.count ? `${m.count.toLocaleString('en-IN')} ${t(m.unit ?? '')}` : t('nothing to measure')}</span></span>
      <span className="meter-bar" role="img" aria-label={`${t(m.label)}: ${pctText(m.value)}, target ${m.target}%`}>
        {m.value !== null && <span className={`meter-fill s-${tn}`} style={{ width: `${Math.max(0, Math.min(100, m.value))}%` }} />}
        <span className="meter-target" style={{ left: `${m.target}%` }} title={`Target ${m.target}%`} />
      </span>
      <span className="meter-figure"><b>{pctText(m.value)}</b><span className="meter-count">{t('target')} {m.target}%</span></span>
      <span className="meter-state">{m.met === null ? <span className="pill p-off">{t('Not measured')}</span>
        : m.met ? <span className="pill p-ok">✓ {t('Met')}</span>
        : <span className={`pill p-${tn}`}>! {t('Short by')} {short.toLocaleString('en-IN')}</span>}</span>
    </div>;
  })}</div>;
}

// A month-by-month line for one measure, with its target dashed. The selected month is marked.
function Spark({ values, target, months }: { values: (number | null)[]; target: number; months: string[] }) {
  const w = 132, h = 34, pad = 4;
  const present = values.filter((v): v is number => v !== null);
  if (present.length < 2) return <span className="quiet small">–</span>;
  const lo = Math.min(target, ...present) - 2, hi = Math.max(100, ...present);
  const x = (i: number) => pad + (values.length === 1 ? 0 : i * (w - 2 * pad) / (values.length - 1));
  const y = (v: number) => h - pad - (v - lo) / (hi - lo) * (h - 2 * pad);
  const pts = values.map((v, i) => v === null ? null : [x(i), y(v)] as const);
  let d = '';
  pts.forEach((p, i) => { if (p) d += `${d && pts[i - 1] ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`; });
  return <svg className="spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-hidden="true">
    <line x1={pad} x2={w - pad} y1={y(target)} y2={y(target)} className="spark-target" />
    <path d={d} className="spark-line" />
    {pts.map((p, i) => p && <circle key={i} cx={p[0]} cy={p[1]} r={i === pts.length - 1 ? 4 : 3} className={i === pts.length - 1 ? 'spark-now' : 'spark-dot'}>
      <title>{monthWords(months[i])}: {pctText(values[i])}</title></circle>)}
  </svg>;
}

export function TrendTable({ trend, money = false }: { trend: TrendRow[]; money?: boolean }) {
  if (!trend.length) return <p className="empty-line">{t('Nothing measured yet.')}</p>;
  const rows: [string, keyof TrendRow, number][] = [
    ['Requests answered within time', 'responsePct', trend[0].target], ['Requests fixed within time', 'fixPct', trend[0].target],
    ['Planned checks on time', 'plannedPct', trend[0].target], ['Patrol rounds complete', 'patrolPct', 95], ['Rostered shifts attended', 'attendancePct', 98],
    ...(money ? [['Collected of billed', 'collectionPct', 0] as [string, keyof TrendRow, number]] : []),
  ];
  const shown = rows.filter(([, k]) => trend.some(r => r[k] !== null));
  return <div className="table-wrap"><table className="grid trend">
    <thead><tr><th>{t('Measure')}</th>{trend.map(r => <th key={r.month} className="num">{monthShort(r.month)}{r.partial ? '*' : ''}</th>)}<th className="wide">{t('Trend')}</th></tr></thead>
    <tbody>{shown.map(([label, k, target]) => <tr key={k}>
      <td>{t(label)}{target ? <span className="small quiet"> · {target}%</span> : null}</td>
      {trend.map(r => { const v = r[k] as number | null; return <td key={r.month} className={`num ${target && v !== null ? `t-${tone(v, target)}` : ''}`}>{pctText(v)}</td>; })}
      <td className="wide">{target ? <Spark values={trend.map(r => r[k] as number | null)} target={target} months={trend.map(r => r.month)} /> : null}</td>
    </tr>)}
      <tr><td>{t('Requests and incidents')}</td>{trend.map(r => <td key={r.month} className="num">{r.requests}</td>)}<td className="wide" /></tr>
      <tr><td>{t('Visitors at the gate')}</td>{trend.map(r => <td key={r.month} className="num">{r.visits.toLocaleString('en-IN')}</td>)}<td className="wide" /></tr>
    </tbody></table>
    {trend.some(r => r.partial) && <p className="small quiet">* {t('so far this month')}</p>}
  </div>;
}

export function Shortfalls({ s }: { s: any }) {
  return <>
    {s.lateJobs.length > 0 ? <div className="table-wrap"><table className="grid">
      <thead><tr><th>{t('Request')}</th><th className="wide">{t('Kind of work')}</th><th className="num">{t('Raised')}</th><th className="num">{t('Over the fix time by')}</th></tr></thead>
      <tbody>{s.lateJobs.map((j: any) => <tr key={j.id}><td><b>{j.ref}</b> {j.title}{j.status !== 'closed' && j.status !== 'done' ? <span className="small t-late"> · {t('still open')}</span> : null}</td>
        <td className="wide">{t(CATEGORY[j.category] ?? j.category)}</td><td className="num">{shortDate(j.createdAt)}</td><td className="num">{overBy(j.overByMinutes)}</td></tr>)}</tbody>
    </table>{s.lateJobsCount > s.lateJobs.length && <p className="small quiet">{s.lateJobsCount - s.lateJobs.length} {t('more')}</p>}</div>
      : <p className="empty-line">{t('Every request was fixed within its time.')}</p>}
    {s.checks.length > 0 && <div className="table-wrap"><table className="grid">
      <thead><tr><th>{t('Planned check')}</th><th className="num">{t('Due')}</th><th className="num">{t('Missed')}</th><th className="num wide">{t('Skipped or blocked')}</th><th className="num">{t('Late')}</th></tr></thead>
      <tbody>{s.checks.map((c: any) => <tr key={c.title}><td>{c.title}<br /><span className="small quiet">{t(CATEGORY[c.category] ?? c.category)}</span></td>
        <td className="num">{c.due}</td><td className="num">{c.missed || '–'}</td><td className="num wide">{c.skipped + c.blocked || '–'}</td><td className="num">{c.late || '–'}</td></tr>)}</tbody>
    </table></div>}
  </>;
}

function ByCategory({ rows }: { rows: any[] }) {
  if (!rows.length) return <p className="empty-line">{t('No jobs this month.')}</p>;
  return <div className="table-wrap"><table className="grid">
    <thead><tr><th>{t('Kind of work')}</th><th className="num">{t('Raised')}</th><th className="num wide">{t('Incidents')}</th><th className="num">{t('Closed')}</th><th className="num">{t('Fixed within time')}</th></tr></thead>
    <tbody>{rows.map(r => <tr key={r.category}><td>{t(CATEGORY[r.category] ?? r.category)}</td><td className="num">{r.raised}</td><td className="num wide">{r.incidents || '–'}</td>
      <td className="num">{r.closed}</td><td className={`num ${r.fixPct === null ? '' : `t-${tone(r.fixPct, 95)}`}`}>{pctText(r.fixPct)}</td></tr>)}</tbody>
  </table></div>;
}

function Figures({ c }: { c: any }) {
  const f: [ReactNode, string][] = [
    [c.work.requests + c.work.incidents, `${t('requests and incidents')} (${c.work.incidents} ${t('incidents')})`],
    [c.work.closed, t('jobs closed')],
    [c.work.openAtEnd, c.partial ? t('open now') : t('open at the month\'s end')],
    ...(c.patrolDue ? [[`${c.patrolDue - c.patrolsIncomplete} / ${c.patrolDue}`, t('patrol rounds with every checkpoint scanned')] as [ReactNode, string]] : []),
    ...(c.shiftsDue ? [[`${c.shiftsDue - c.shiftsMissed} / ${c.shiftsDue}`, `${t('shifts attended')}, ${pctText(c.onTimePct)} ${t('on time')}`] as [ReactNode, string]] : []),
    [c.gate.visits.toLocaleString('en-IN'), `${t('visitors let in')}, ${c.gate.turnedAway} ${t('turned away')}`],
    ...(c.gate.answeredInAppPct !== null ? [[pctText(c.gate.answeredInAppPct), `${t('of homes answered in the app')}${c.gate.answerMinutes !== null ? `, ${t('in')} ${c.gate.answerMinutes} ${t('min')}` : ''}`] as [ReactNode, string]] : []),
    [c.bookings.count, `${t('facility bookings')}, ${c.bookings.hours} ${t('hours')}`],
    ...(c.money ? [[pctText(c.money.collectionPct), `${t('collected')}: ${rs(c.money.collected)} ${t('of')} ${rs(c.money.billed)} ${t('billed')}`] as [ReactNode, string]] : []),
  ];
  return <div className="print-grid">{f.map(([v, l], i) => <div key={i} className="print-stat"><b>{v}</b><span>{l}</span></div>)}</div>;
}

function MonthPicker({ months, current, base }: { months: string[]; current: string; base: string }) {
  const i = months.indexOf(current);
  const go = (m: string) => navigate(`${base}?month=${m}`);
  return <span className="month-pick">
    <button onClick={() => go(months[i + 1])} disabled={i < 0 || i >= months.length - 1} aria-label={t('Previous month')}>‹</button>
    <select value={current} onChange={e => go(e.target.value)} aria-label={t('Month')}>{months.map(m => <option key={m} value={m}>{monthWords(m)}</option>)}</select>
    <button onClick={() => go(months[i - 1])} disabled={i <= 0} aria-label={t('Next month')}>›</button>
  </span>;
}

// The scorecard itself: the headline, each target, the months so far, and where the month fell short.
export function ScorecardBody({ s, reportTo }: { s: any; reportTo: string | null }) {
  const { met, measured } = s.summary;
  return <>
    <section className="score-head">
      <p className="score-hero"><b>{met}</b> {t('of')} {measured} {t('targets met')}</p>
      <p className="quiet">{s.label}{s.partial ? `, ${t('up to yesterday for planned checks, shifts and rounds')}` : ''}.
        {s.contract && <> {s.contract.wholeSite ? `${s.contract.operator ?? s.contract.client} ${t('runs the whole site')}` : `${t('Under contract')}: ${s.contract.services.join(', ')}`} ({s.contract.ref}).</>}</p>
      {reportTo && !s.partial && <p><Link to={reportTo} className="button primary">{t('Open the monthly report')}</Link></p>}
    </section>
    <section className="group"><header><h2>{t('Targets')}</h2></header><MeasureList measures={s.measures} /></section>
    <section className="group"><header><h2>{t('Month by month')}</h2></header><TrendTable trend={s.trend} money={!!s.card.money} /></section>
    <section className="group"><header><h2>{t('The month in figures')}</h2></header><Figures c={s.card} /></section>
    <section className="group"><header><h2>{t('Where it fell short')}</h2></header><Shortfalls s={s.shortfalls} /></section>
    <section className="group"><header><h2>{t('Jobs by kind of work')}</h2></header><ByCategory rows={s.byCategory} /></section>
  </>;
}

// ---------------------------------------------------------------- the site
export function ScorecardPage() {
  const month = new URLSearchParams(location.search).get('month');
  const { data: s, error } = useApi<any>(`/api/scorecard${month ? `?month=${month}` : ''}`);
  if (error) return <ErrorNote error={error} />;
  if (!s) return <Loading what="the scorecard" />;
  return <>
    <PageHead title={t('Scorecard')} crumbs={[{ to: '/more', label: t('More') }]}><MonthPicker months={s.months} current={s.month} base="/scorecard" /></PageHead>
    <ScorecardBody s={s} reportTo={`/print/monthly?month=${s.month}`} />
  </>;
}

export function PrintMonthly() {
  const month = new URLSearchParams(location.search).get('month');
  const { data: r, error } = useApi<any>(`/api/reports/monthly${month ? `?month=${month}` : ''}`);
  if (error) return <ErrorNote error={error} />;
  if (!r) return <Loading />;
  return <ReportPage r={r} back={`/scorecard?month=${r.month}`} />;
}

// ---------------------------------------------------------------- the operator's office
export function OperatorSitePage({ id }: { id: string }) {
  const month = new URLSearchParams(location.search).get('month');
  const { data: s, error } = useApi<any>(`/api/operator/sites/${id}/scorecard${month ? `?month=${month}` : ''}`);
  if (error) return <ErrorNote error={error} />;
  if (!s) return <Loading what="the site's scorecard" />;
  return <>
    <PageHead title={s.site.name} crumbs={[{ to: '/', label: t('Portfolio') }]}><MonthPicker months={s.months} current={s.month} base={`/sites/${id}`} /></PageHead>
    {s.contract && <p className="quiet">{s.contract.client} · {s.contract.ref} · {s.contract.wholeSite ? t('the whole site') : `${t('measured on')} ${s.contract.services.join(', ')}`}</p>}
    <ScorecardBody s={{ ...s, contract: null }} reportTo={`/sites/${id}/report?month=${s.month}`} />
  </>;
}

export function OperatorReport({ id }: { id: string }) {
  const month = new URLSearchParams(location.search).get('month');
  const { data: r, error } = useApi<any>(`/api/operator/sites/${id}/report${month ? `?month=${month}` : ''}`);
  if (error) return <ErrorNote error={error} />;
  if (!r) return <Loading />;
  return <ReportPage r={r} back={`/sites/${id}?month=${r.month}`} />;
}

// The credit as invoiced: the invoice took the figures on the day it was prepared. Records added or
// closed since move today's figures; both are shown, so the client can see why they differ.
function Invoiced({ r, i }: { r: any; i: any }) {
  const m = i.measured ?? {};
  const pctOfFee = Number(i.fee_paise) ? Math.round(Number(i.credit_paise) / Number(i.fee_paise) * 1000) / 10 : 0;
  const same = pctOfFee === r.credit.pctOfFee;
  return <p>{Number(i.credit_paise)
    ? <>{t('Invoice')} {i.ref} {t('for')} {monthWords(i.month)} {t('took off')} <b>{rs(i.credit_paise)}</b> ({pctOfFee}% {t('of the fee')}) {t('for')} {r.label}</>
    : <>{t('Invoice')} {i.ref} {t('for')} {monthWords(i.month)} {t('carried no service credit for')} {r.label}</>},
    {' '}{t('on the figures when it was prepared')}: {t('requests fixed within time')} {pctText(m.fixPct ?? null)}, {t('planned checks on time')} {pctText(m.plannedPct ?? null)}.
    {!same && <> {t('On today\'s figures the credit would be')} {r.credit.pctOfFee}%{r.credit.paise ? ` (${rs(r.credit.paise)})` : ''}: {t('records added or closed since the invoice account for the difference.')}</>}</p>;
}

// ---------------------------------------------------------------- the report, as printed
function ReportPage({ r, back }: { r: any; back: string }) {
  const c = r.contract;
  return <div className="print-page">
    <div className="no-print actions" style={{ marginBottom: 18 }}><button className="primary" onClick={() => print()}>{t('Print or save as PDF')}</button>
      <Link to={back} className="button">{t('Back')}</Link></div>
    <header className="print-head"><div>
      <p className="print-org">{c ? c.operator : r.site.name}</p>
      <h1>{t('Monthly report')}: {r.label}</h1>
      <p className="quiet">{r.site.name}{r.site.city ? `, ${r.site.city}` : ''}{c ? ` · ${t('for')} ${c.client} · ${t('contract')} ${c.ref}` : ''}{r.partial ? ` · ${t('month to date')}` : ''}</p>
    </div></header>
    <section>
      <p className="score-hero"><b>{r.summary.met}</b> {t('of')} {r.summary.measured} {t('targets met')}</p>
      <p>{c ? <>{c.operator} {t('provides')} {c.servicesInWords} {t('at')} {r.site.name} {t('under contract')} {c.ref}{c.endsOn ? `, ${t('to')} ${shortDate(c.endsOn)}` : ''}.
        {c.wholeSite ? ` ${t('Every job and check on the site counts.')}` : ` ${t('Only the work under the contract counts here.')}`}</>
        : <>{t('The site is run by its association. Every job and check on the site counts.')}</>}</p>
    </section>
    <section><h2>{t('Targets')}</h2><MeasureList measures={r.measures} /></section>
    {r.credit && <section className="credit-box"><h2>{t('Service credit')}</h2>
      {r.invoices.find((i: any) => i.credit_month === r.from) ? <Invoiced r={r} i={r.invoices.find((i: any) => i.credit_month === r.from)} />
        : r.credit.pctOfFee > 0
        ? <p>{r.label}{r.partial ? ` ${t('so far')}` : ''} {t('earns the client a service credit of')} <b>{r.credit.pctOfFee}% {t('of the fee')}</b>
          {r.credit.paise ? <> (<b>{rs(r.credit.paise)}</b> {t('of')} {rs(r.credit.feePaise)})</> : null}, {t('taken off the invoice for')} {monthWords(r.credit.appliesTo)}:
          {' '}{r.credit.points} {t('points short on requests fixed within time and planned checks on time')} × {r.credit.terms.perPoint}%{r.credit.pctOfFee === r.credit.terms.cap ? `, ${t('at the cap of')} ${r.credit.terms.cap}%` : ''}.</p>
        : <p>{t('No service credit')}: {t('requests fixed within time and planned checks on time met the target.')}</p>}
      {r.invoices.length > 0 && <div className="table-wrap"><table className="grid"><thead><tr><th>{t('Invoice')}</th><th>{t('For')}</th><th className="num">{t('Fee')}</th><th className="num">{t('Credit')}</th><th className="num">{t('Total with GST')}</th><th>{t('Status')}</th></tr></thead>
        <tbody>{r.invoices.map((i: any) => <tr key={i.id}><td>{i.ref}</td><td>{monthWords(i.month)}</td><td className="num">{rs(i.fee_paise)}</td>
          <td className="num">{Number(i.credit_paise) ? `− ${rs(i.credit_paise)}` : '–'}</td><td className="num">{rs(i.total_paise)}</td><td>{t(i.status === 'paid' ? `Paid ${shortDate(i.paid_on)}` : i.status)}</td></tr>)}</tbody></table></div>}
    </section>}
    <section><h2>{t('The month in figures')}</h2><Figures c={r.card} /></section>
    <section><h2>{t('Month by month')}</h2><TrendTable trend={r.trend} money={!!r.card.money} /></section>
    <section><h2>{t('Jobs by kind of work')}</h2><ByCategory rows={r.byCategory} /></section>
    <section><h2>{t('Where it fell short')}</h2><Shortfalls s={r.shortfalls} /></section>
    {r.incidents.length > 0 && <section><h2>{t('Incidents')}</h2><ul>{r.incidents.map((i: any) => <li key={i.ref}>{shortDate(i.created_at)}: {i.title}
      <span className="quiet"> ({t(CATEGORY[i.category] ?? i.category)}, {i.priority}{i.completed_at ? `, ${t('closed')} ${shortDate(i.completed_at)}` : `, ${t('open')}`})</span></li>)}</ul></section>}
    <section><h2>{t('Coming up in')} {monthWords(r.comingUp.month)}</h2><ul>
      <li>{r.comingUp.openJobs ? `${r.comingUp.openJobs} ${t('jobs carried over')}${r.comingUp.oldestOpen ? `, ${t('the oldest raised')} ${shortDate(r.comingUp.oldestOpen)}` : ''}.` : t('No jobs carried over.')}</li>
      {r.comingUp.renewal && <li>{t('The contract ends on')} {shortDate(r.comingUp.renewal.endsOn)}, {r.comingUp.renewal.days} {t('days after this month: time to decide on renewal.')}</li>}
      {r.comingUp.pendingApprovals > 0 && <li>{r.comingUp.pendingApprovals} {t('decisions waiting for the committee.')}</li>}
      {r.planned.length > 0 && <li>{r.planned.reduce((a: number, p: any) => a + p.routines, 0)} {t('planned checks and rounds continue')}: {r.planned.map((p: any) => `${t(CATEGORY[p.category] ?? p.category)} ${p.routines}`).join(', ')}.</li>}
    </ul></section>
    <p className="print-foot">{t('Prepared from the records on Pragati Cloud')} {new Date(r.preparedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}.
      {' '}{t('Requests count from when they were raised; planned checks, shifts and rounds by the day they were due.')}</p>
  </div>;
}
