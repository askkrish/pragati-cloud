// The operator's office: every site under a live contract, weakest first, and the contracts coming up
// for renewal. Only an operator's own office staff sign in here, at the operator's address.
import { useEffect, useState } from 'react';
import { api, shortDate } from '../api.ts';
import { t } from '../i18n.ts';
import type { Community } from '../main.tsx';
import { Brand } from '../main.tsx';
import { Loading, useApi } from '../ui.tsx';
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
  if (me === undefined) return <main><Loading /></main>;
  if (!me) return <SignIn community={community} onSignedIn={load} />;
  return <div className="frame">
    <header className="topbar"><Brand community={community} /><span className="spacer" />
      <button onClick={async () => { await api.post('/api/auth/signout'); location.href = '/'; }}>{t('Sign out')}</button></header>
    <nav className="nav" aria-label="Main">
      <div className="nav-brand"><Brand community={community} /></div>
      <a className="item" href="/" aria-current="page"><span>{t('Portfolio')}</span></a>
      <div className="nav-foot">
        <span>{me.person.name}</span>
        <button onClick={async () => { await api.post('/api/auth/signout'); location.href = '/'; }}>{t('Sign out')}</button>
        <span>Runs on Pragati Cloud</span>
      </div>
    </nav>
    <main id="main">{community.isDemo && <p className="note demo-note">This is a demo. Every name, number and amount is made up.</p>}<PortfolioPage name={me.person.name} /></main>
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
