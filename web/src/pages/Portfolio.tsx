// The operator's office: every site under a live contract, weakest first, and the contracts coming up
// for renewal. Only an operator's own office staff sign in here, at the operator's address.
import { useEffect, useState } from 'react';
import { api, rupees, shortDate } from '../api.ts';
import { t } from '../i18n.ts';
import type { Community } from '../main.tsx';
import { Brand } from '../main.tsx';
import { ErrorNote, Link, Loading, Sheet, useAction, useApi, usePath } from '../ui.tsx';
import { Kpi } from './Homes.tsx';
import { OperatorReport, OperatorSitePage } from './Scorecard.tsx';
import { SignIn } from './SignIn.tsx';

type Site = { id: string; name: string; city: string | null; client: string; contractRef: string; fixPct: number | null; responsePct: number | null;
  plannedPct: number | null; plannedMissed: number; openJobs: number; lateJobs: number; atRiskJobs: number; raised: number; contractStaff: number;
  jobsMeasured: number; score: number | null; services: string[]; feePaise: number | null; lastMonth: Month | null; thisMonth: Month;
  invoice: { ref: string; status: string; totalPaise: number } | null };
type Month = { month: string; label: string; partial: boolean; met: number; measured: number; short: number; creditPct: number; creditPaise: number | null;
  measures: { key: string; label: string; value: number | null; target: number; met: boolean | null }[] };
type Portfolio = { operator: string; sites: Site[]; exceptions: { site: string | null; siteId: string | null; tone: 'late' | 'risk'; text: string; to: string }[]; renewals: { ref: string; title: string; client: string; endsOn: string; daysLeft: number; due: boolean }[];
  contracts: { ref: string; title: string; client: string; status: string; live: boolean; startsOn: string; endsOn: string | null; services: string[]; sites: number }[] };

const pct = (v: number | null) => v === null ? '–' : `${v.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;
const tone = (v: number | null) => v === null ? '' : v >= 95 ? 't-ok' : v >= 85 ? 't-risk' : 't-late';

// A month in a cell: how many targets were met, and the service credit it earns the client.
function MonthCell({ m }: { m: Month | null }) {
  if (!m) return <span className="quiet">–</span>;
  if (!m.measured) return <span className="quiet small">{t('nothing measured')}</span>;
  const all = m.met === m.measured;
  return <><b className={all ? 't-ok' : m.met >= m.measured - 1 ? 't-risk' : 't-late'}>{m.met} / {m.measured}</b> <span className="small quiet">{t('met')}</span>
    {m.creditPct > 0 && <><br /><span className="small t-late">{m.creditPct}% {t('credit')}{m.creditPaise ? `, ${rupees(m.creditPaise)}` : ''}</span></>}</>;
}

export function OperatorApp({ community }: { community: Community }) {
  const [me, setMe] = useState<any | null | undefined>(undefined);
  const load = () => api.get('/api/operator/me').then(setMe).catch(() => setMe(null));
  useEffect(() => {
    load();
    const out = () => setMe(null);
    window.addEventListener('pragati:signed-out', out);
    return () => window.removeEventListener('pragati:signed-out', out);
  }, []);
  const path = usePath().split('?')[0];
  if (me === undefined) return <main><Loading /></main>;
  if (!me) return <SignIn community={community} onSignedIn={load} />;
  const site = /^\/sites\/([\w-]+)(\/report)?$/.exec(path);
  // The monthly report prints on its own, without the office's menus.
  if (site?.[2]) return <main className="print-main"><OperatorReport id={site[1]} /></main>;
  return <div className="frame">
    <header className="topbar"><Brand community={community} /><span className="spacer" />
      <button onClick={async () => { await api.post('/api/auth/signout'); location.href = '/'; }}>{t('Sign out')}</button></header>
    <nav className="nav" aria-label="Main">
      <div className="nav-brand"><Brand community={community} /></div>
      <Link className="item" to="/" aria-current={path === '/' || path.startsWith('/sites/') ? 'page' : undefined}><span>{t('Portfolio')}</span></Link>
      <Link className="item" to="/invoices" aria-current={path.startsWith('/invoices') ? 'page' : undefined}><span>{t('Invoices')}</span></Link>
      <div className="nav-foot">
        <span>{me.person.name}</span>
        <button onClick={async () => { await api.post('/api/auth/signout'); location.href = '/'; }}>{t('Sign out')}</button>
        <span>Runs on Pragati Cloud</span>
      </div>
    </nav>
    <main id="main">{community.isDemo && <p className="note demo-note">This is a demo. Every name, number and amount is made up.</p>}{path.startsWith('/invoices') ? <InvoicesPage /> : site ? <OperatorSitePage id={site[1]} /> : <PortfolioPage name={me.person.name} />}</main>
  </div>;
}

function PortfolioPage({ name }: { name: string }) {
  const { data, loading, error } = useApi<Portfolio>('/api/operator/portfolio');
  if (error) return <p className="note error">{error}</p>;
  if (loading || !data) return <Loading what="the portfolio" />;
  const last = data.sites.map(s => s.lastMonth).filter((m): m is Month => !!m);
  const lastLabel = last[0]?.label ?? '';
  const credits = last.reduce((a, m) => a + (m.creditPaise ?? 0), 0);
  const metAll = last.filter(m => m.measured > 0 && m.met === m.measured).length;
  return <>
    <div className="page-top">
      <div><h1>{t('Portfolio')}</h1><p className="quiet">{data.operator} · {name} · {data.sites.length} sites under live contracts</p></div>
    </div>
    <div className="kpis">
      <Kpi label={t('Sites')} value={data.sites.length} note={`${data.contracts.filter(c => c.live).length} live contracts`} />
      <Kpi label={`${t('Met every target')}, ${lastLabel}`} value={<>{metAll}<small> / {last.length}</small></>} tone={metAll === last.length ? 'ok' : 'risk'} note="sites" />
      <Kpi label={`${t('Service credits earned')}, ${lastLabel}`} value={credits ? rupees(credits) : '₹0'} tone={credits ? 'late' : 'ok'} note="on today's figures; taken off this month's invoices" />
      <Kpi label={t('Renewals due')} value={data.renewals.filter(r => r.due).length} tone={data.renewals.some(r => r.due) ? 'risk' : undefined}
        note={data.renewals[0] ? `next: ${data.renewals[0].client}, ${data.renewals[0].daysLeft} days` : 'none'} />
    </div>
    <section className="group">
      <header><h2>{t('Needs attention')}</h2></header>
      {data.exceptions.length ? <div className="exceptions">{data.exceptions.map((e, i) => <Link key={i} to={e.to} className="exception">
        <span className={`mark t-${e.tone}`} aria-hidden="true">{e.tone === 'late' ? '!' : '•'}</span>
        <span>{e.site && <b>{e.site}: </b>}{e.text}</span></Link>)}</div>
        : <p className="empty-line">{t('Nothing needs attention: every site met its targets last month.')}</p>}
    </section>
    <section className="group">
      <header><h2>{t('Sites, weakest first')}</h2><span className="quiet small">For the services under contract; the service credit is on requests fixed in time and planned checks on time</span></header>
      <div className="table-wrap"><table className="grid">
        <thead><tr><th>Site</th><th className="num">{lastLabel || t('Last month')}</th><th className="num wide">{t('This month so far')}</th>
          <th className="num wide">{t('Fixed in time, 30 days')}</th><th className="num">{t('Open jobs')}</th><th className="wide">{t('Invoice')}</th></tr></thead>
        <tbody>{data.sites.map(s => <tr key={s.id}>
          <td><Link to={`/sites/${s.id}`}><b>{s.name}</b></Link><span className="wide"><br /><span className="small quiet">{s.client} · {s.contractRef}</span>
            <br /><span className="small quiet">{s.services.includes('management') ? 'Runs the whole site' : `Measured on ${s.services.join(' and ')}`}</span></span></td>
          <td className="num"><MonthCell m={s.lastMonth} /></td>
          <td className="num wide"><MonthCell m={s.thisMonth} /></td>
          <td className={`num wide ${tone(s.fixPct)}`}>{pct(s.fixPct)}<br /><span className="small quiet">{s.jobsMeasured} jobs</span></td>
          <td className="num">{s.openJobs}{s.lateJobs ? <><br /><span className="small t-late">{s.lateJobs} late</span></> : null}</td>
          <td className="wide">{s.invoice ? <><span className={`pill ${STATE[s.invoice.status]?.[1] ?? 'p-off'}`}>{STATE[s.invoice.status]?.[0] ?? s.invoice.status}</span>
            <br /><span className="small quiet">{s.invoice.ref}</span></> : s.feePaise ? <Link to="/invoices">{t('Raise')}</Link> : <span className="quiet">–</span>}</td>
        </tr>)}</tbody>
      </table></div>
      {!data.sites.length && <p className="empty-line">No sites are under a live contract.</p>}
    </section>
    <section className="group">
      <header><h2>{t('Contracts and renewals')}</h2></header>
      <div className="rows">{data.contracts.map(c => {
        const r = data.renewals.find(x => x.ref === c.ref);
        return <div key={c.ref} className="row">
          <span><span className="title">{c.client}</span><br /><span className="meta">{c.ref} · {c.title} · {c.services.join(', ')} · {c.sites} site{c.sites === 1 ? '' : 's'}</span></span>
          <span className="side">{!c.live ? <span className="pill p-off">{c.status === 'live' ? 'Ended' : c.status}</span>
            : r ? <span className={`pill ${r.due ? 'p-risk' : 'p-ok'}`}>{r.due ? `Renew by ${shortDate(r.endsOn)}` : `Runs to ${shortDate(r.endsOn)}`}</span>
            : <span className="pill p-ok">Live, no end date</span>}</span>
        </div>;
      })}</div>
    </section>
  </>;
}

// ---------------------------------------------------------------- invoices to clients
const rs = (p: number | string | null | undefined) => rupees(p ?? 0) || '₹0';
const monthName = (m: string) => new Date(m.slice(0, 7) + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const STATE: Record<string, [string, string]> = { draft: ['Draft', 'p-off'], issued: ['With the client', 'p-risk'], accepted: ['Accepted, being paid', 'p-risk'],
  disputed: ['Disputed', 'p-late'], paid: ['Paid', 'p-ok'], cancelled: ['Cancelled', 'p-off'] };

function InvoicesPage() {
  const { data, loading, error, reload } = useApi<any>('/api/operator/invoices');
  const [prepare, setPrepare] = useState<any>(null);
  const [open, setOpen] = useState<any>(null);
  if (error) return <p className="note error">{error}</p>;
  if (loading || !data) return <Loading what="the invoices" />;
  return <>
    <div className="page-top"><div><h1>{t('Invoices')}</h1><p className="quiet">Each site's monthly fee, less the service credit its service levels earned, plus GST.</p></div></div>
    <div className="kpis">
      <Kpi label={t('Outstanding')} value={rs(data.totals.outstanding)} note={data.totals.overdue ? `${rs(data.totals.overdue)} past due` : 'none past due'} tone={data.totals.overdue ? 'risk' : undefined} />
      <Kpi label={t('Disputed')} value={data.totals.disputed} tone={data.totals.disputed ? 'late' : 'ok'} />
      <Kpi label={t('To raise this month')} value={data.toRaise.length} tone={data.toRaise.length ? 'risk' : 'ok'} note={monthName(data.month)} />
    </div>
    {data.toRaise.length > 0 && <section className="group">
      <header><h2>{t('To raise for')} {monthName(data.month)}</h2></header>
      <div className="rows">{data.toRaise.map((r: any) => <div key={r.contract_id + r.site_id} className="row">
        <span><span className="title">{r.site}</span><br /><span className="meta">{r.client} · {r.contract_ref} · fee {rs(r.monthly_fee_paise)} a month</span></span>
        <button className="primary" onClick={() => setPrepare(r)}>{t('Prepare')}</button></div>)}</div>
    </section>}
    <section className="group">
      <header><h2>{t('All invoices')}</h2></header>
      {data.invoices.length ? <div className="table-wrap"><table className="grid">
        <thead><tr><th>Invoice</th><th>Site</th><th className="num">Fee</th><th className="num">Credit</th><th className="num">Total</th><th>State</th></tr></thead>
        <tbody>{data.invoices.map((i: any) => <tr key={i.id} onClick={() => setOpen(i)} style={{ cursor: 'pointer' }}>
          <td><b>{i.ref}</b><br /><span className="small quiet">{monthName(i.month)}{i.issue_on && i.status !== 'draft' ? ` · issued ${shortDate(i.issue_on)}` : ''}</span></td>
          <td>{i.site}<br /><span className="small quiet">{i.client}</span></td>
          <td className="num">{rs(i.fee_paise)}</td><td className={`num ${Number(i.credit_paise) ? 't-risk' : ''}`}>{Number(i.credit_paise) ? `−${rs(i.credit_paise)}` : '–'}</td>
          <td className="num"><b>{rs(i.total_paise)}</b></td>
          <td><span className={`pill ${STATE[i.status][1]}`}>{STATE[i.status][0]}</span>{i.status === 'disputed' ? <><br /><span className="small t-late">{i.dispute_note}</span></> : null}
            {i.status === 'paid' ? <><br /><span className="small quiet">{shortDate(i.paid_on)} · {i.paid_reference}</span></> : null}</td>
        </tr>)}</tbody></table></div> : <p className="empty-line">No invoices yet.</p>}
    </section>
    <Sheet open={!!prepare} onClose={() => setPrepare(null)} title={prepare ? `${prepare.site}, ${monthName(data.month)}` : ''}>
      {prepare && <Prepare r={prepare} month={data.month.slice(0, 7)} onDone={() => { setPrepare(null); reload(); }} />}
    </Sheet>
    <Sheet open={!!open} onClose={() => setOpen(null)} title={open?.ref ?? ''}>
      {open && <InvoiceSheet i={open} onDone={() => { setOpen(null); reload(); }} />}
    </Sheet>
  </>;
}

function Breakdown({ fee, credit, creditNote, gstPct, gst, total }: { fee: number; credit: number; creditNote: string; gstPct: number; gst: number; total: number }) {
  return <>
    <table className="sums"><tbody>
      <tr><td>Monthly fee</td><td className="num">{rs(fee)}</td></tr>
      <tr><td>Less service credit</td><td className="num">{credit ? `−${rs(credit)}` : '₹0'}</td></tr>
      <tr><td>GST at {gstPct}%</td><td className="num">{rs(gst)}</td></tr>
      <tr className="total"><td>Total</td><td className="num">{rs(total)}</td></tr>
    </tbody></table>
    <p className="quiet small">{creditNote}</p>
  </>;
}

function Prepare({ r, month, onDone }: { r: any; month: string; onDone: () => void }) {
  const pre = useApi<any>(`/api/operator/invoices/preview?contractId=${r.contract_id}&siteId=${r.site_id}&month=${month}`);
  const { busy, error, run } = useAction();
  if (pre.error) return <ErrorNote error={pre.error} />;
  if (!pre.data) return <Loading what="the service levels" />;
  const p = pre.data;
  return <div className="form">
    <Breakdown fee={p.fee} credit={p.credit} creditNote={p.creditNote} gstPct={p.gstPct} gst={p.gst} total={p.total} />
    <ErrorNote error={error} />
    <div className="actions">
      <button className="primary" disabled={busy} onClick={() => run(async () => {
        const d = await api.post('/api/operator/invoices', { contractId: r.contract_id, siteId: r.site_id, month });
        await api.post(`/api/operator/invoices/${d.id}/issue`, {}); onDone(); })}>{t('Issue to')} {r.client}</button>
      <button disabled={busy} onClick={() => run(async () => { await api.post('/api/operator/invoices', { contractId: r.contract_id, siteId: r.site_id, month }); onDone(); })}>
        {t('Save as a draft')}</button>
    </div>
  </div>;
}

function InvoiceSheet({ i, onDone }: { i: any; onDone: () => void }) {
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  return <div className="form">
    <p><b>{i.site}</b>, {monthName(i.month)} · {i.contract_ref} · <span className={`pill ${STATE[i.status][1]}`}>{STATE[i.status][0]}</span></p>
    <Breakdown fee={Number(i.fee_paise)} credit={Number(i.credit_paise)} creditNote={i.credit_note} gstPct={Number(i.gst_pct)} gst={Number(i.gst_paise)} total={Number(i.total_paise)} />
    {i.status === 'disputed' && <p className="t-late">The client disputed it: {i.dispute_note}</p>}
    <ErrorNote error={error} />
    {i.status === 'draft' && <button className="primary" disabled={busy} onClick={() => run(async () => { await api.post(`/api/operator/invoices/${i.id}/issue`, {}); onDone(); })}>
      {t('Issue')}</button>}
    {['draft', 'issued', 'disputed'].includes(i.status) && <>
      <label className="field">{t('To cancel, say why')}<input value={note} onChange={e => setNote(e.target.value)} placeholder="For example, reissued with the corrected credit" /></label>
      <button disabled={busy || note.trim().length < 3} onClick={() => run(async () => { await api.post(`/api/operator/invoices/${i.id}/cancel`, { note }); onDone(); })}>{t('Cancel the invoice')}</button>
    </>}
  </div>;
}
