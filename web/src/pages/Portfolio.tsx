// The operator's office: every site under a live contract, weakest first, and the contracts coming up
// for renewal. Only an operator's own office staff sign in here, at the operator's address.
import { useEffect, useState } from 'react';
import { api, rupees, shortDate } from '../api.ts';
import { t } from '../i18n.ts';
import type { Community } from '../main.tsx';
import { Brand } from '../main.tsx';
import { ErrorNote, Link, Loading, Sheet, useAction, useApi, usePath } from '../ui.tsx';
import { Kpi } from './Homes.tsx';
import { SignIn } from './SignIn.tsx';

type Site = { id: string; name: string; city: string | null; client: string; contractRef: string; fixPct: number | null; responsePct: number | null;
  plannedPct: number | null; plannedMissed: number; openJobs: number; lateJobs: number; atRiskJobs: number; raised: number; contractStaff: number;
  jobsMeasured: number; score: number | null; services: string[] };
type Portfolio = { operator: string; sites: Site[]; renewals: { ref: string; title: string; client: string; endsOn: string; daysLeft: number; due: boolean }[];
  contracts: { ref: string; title: string; client: string; status: string; live: boolean; startsOn: string; endsOn: string | null; services: string[]; sites: number }[] };

const pct = (v: number | null) => v === null ? '–' : `${v.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;
const tone = (v: number | null) => v === null ? '' : v >= 95 ? 't-ok' : v >= 85 ? 't-risk' : 't-late';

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
  return <div className="frame">
    <header className="topbar"><Brand community={community} /><span className="spacer" />
      <button onClick={async () => { await api.post('/api/auth/signout'); location.href = '/'; }}>{t('Sign out')}</button></header>
    <nav className="nav" aria-label="Main">
      <div className="nav-brand"><Brand community={community} /></div>
      <Link className="item" to="/" aria-current={path === '/' ? 'page' : undefined}><span>{t('Portfolio')}</span></Link>
      <Link className="item" to="/invoices" aria-current={path.startsWith('/invoices') ? 'page' : undefined}><span>{t('Invoices')}</span></Link>
      <div className="nav-foot">
        <span>{me.person.name}</span>
        <button onClick={async () => { await api.post('/api/auth/signout'); location.href = '/'; }}>{t('Sign out')}</button>
        <span>Runs on Pragati Cloud</span>
      </div>
    </nav>
    <main id="main">{community.isDemo && <p className="note demo-note">This is a demo. Every name, number and amount is made up.</p>}{path.startsWith('/invoices') ? <InvoicesPage /> : <PortfolioPage name={me.person.name} />}</main>
  </div>;
}

function PortfolioPage({ name }: { name: string }) {
  const { data, loading, error } = useApi<Portfolio>('/api/operator/portfolio');
  if (error) return <p className="note error">{error}</p>;
  if (loading || !data) return <Loading what="the portfolio" />;
  const measured = data.sites.filter(s => s.fixPct !== null);
  const avg = measured.length ? Math.round(measured.reduce((a, s) => a + s.fixPct!, 0) / measured.length * 10) / 10 : null;
  const below = data.sites.filter(s => s.score !== null && s.score < 95).length;
  return <>
    <div className="page-top">
      <div><h1>{t('Portfolio')}</h1><p className="quiet">{data.operator} · {name} · {data.sites.length} sites under live contracts</p></div>
    </div>
    <div className="kpis">
      <Kpi label={t('Sites')} value={data.sites.length} note={`${data.contracts.filter(c => c.live).length} live contracts`} />
      <Kpi label={t('Requests fixed within time')} value={pct(avg)} tone={avg === null ? undefined : avg >= 95 ? 'ok' : avg >= 85 ? 'risk' : 'late'} note="average of sites, last 30 days" />
      <Kpi label={t('Sites below target')} value={below} tone={below ? 'risk' : 'ok'} note="target 95%" />
      <Kpi label={t('Renewals due')} value={data.renewals.filter(r => r.due).length} tone={data.renewals.some(r => r.due) ? 'risk' : undefined}
        note={data.renewals[0] ? `next: ${data.renewals[0].client}, ${data.renewals[0].daysLeft} days` : 'none'} />
    </div>
    <section className="group">
      <header><h2>{t('Sites, weakest first')}</h2><span className="quiet small">Last 30 days, read straight off each site's jobs and planned checks, for the services under contract</span></header>
      <div className="table-wrap"><table className="grid">
        <thead><tr><th>Site</th><th className="wide">Client</th><th className="num">Fixed in time</th><th className="num wide">Answered in time</th>
          <th className="num">Planned on time</th><th className="num">Open jobs</th><th className="num wide">Staff</th></tr></thead>
        <tbody>{data.sites.map(s => <tr key={s.id}>
          <td><b>{s.name}</b><br /><span className="small quiet">{[s.city, s.contractRef].filter(Boolean).join(' · ')}</span>
            <br /><span className="small quiet">{s.services.includes('management') ? 'Runs the whole site' : `Measured on ${s.services.join(' and ')}`}</span></td>
          <td className="wide">{s.client}</td>
          <td className={`num ${tone(s.fixPct)}`}><b>{pct(s.fixPct)}</b><br /><span className="small quiet">{s.jobsMeasured} jobs</span></td>
          <td className={`num wide ${tone(s.responsePct)}`}>{pct(s.responsePct)}</td>
          <td className={`num ${tone(s.plannedPct)}`}>{pct(s.plannedPct)}{s.plannedMissed ? <><br /><span className="small quiet">{s.plannedMissed} missed</span></> : null}</td>
          <td className="num">{s.openJobs}{s.lateJobs ? <><br /><span className="small t-late">{s.lateJobs} late</span></> : null}</td>
          <td className="num wide">{s.contractStaff}</td>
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
