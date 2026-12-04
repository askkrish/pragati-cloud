// The gate, for the guard: who is waiting, who is expected, who is inside, and the patrol rounds.
// For homes and offices: answering the gate from the app and inviting guests with a 6-digit pass.
// Patrol checkpoints: scanned by QR (camera), NFC tag where the client pays for tags, or the printed code.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { t, tf } from '../i18n.ts';
import { useApp } from '../main.tsx';
import { ErrorNote, Icon, Link, Loading, PageHead, Sheet, useAction, useApi } from '../ui.tsx';
import { QrImage } from './Search.tsx';
import { DutyCard, hhmm, Patrols, whereAmI } from './Workforce.tsx';

export const GATE_KIND: Record<string, string> = { guest: 'Guest', delivery: 'Delivery', cab: 'Cab', service: 'Service', daily_help: 'Daily help', vendor: 'Vendor' };
const minsAgo = (iso: string) => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
const agoWords = (iso: string) => { const m = minsAgo(iso); return m < 1 ? t('just now') : m < 60 ? tf('{m} min ago', { m }) : hhmm(iso); };
const who = (e: any) => [e.visitor_name, e.company].filter(Boolean).join(', ') || t(GATE_KIND[e.kind]);

// Refresh while the screen is open: answers from homes arrive without the guard touching anything.
function useEvery(ms: number, fn: () => void) {
  const f = useRef(fn); f.current = fn;
  useEffect(() => { const i = setInterval(() => { if (document.visibilityState === 'visible') f.current(); }, ms); return () => clearInterval(i); }, [ms]);
}

// ---------------------------------------------------------------- the guard's home
export function GateHome() {
  const { me } = useApp();
  const { data: n, loading, reload } = useApi<any>('/api/now');
  const [sheet, setSheet] = useState<null | { kind: 'log' } | { kind: 'code'; pass?: any } | { kind: 'answer'; entry: any }>(null);
  const act = useAction();
  useEvery(15_000, reload);
  if (loading && !n) return <Loading />;
  const g = n.gate ?? { waiting: [], inside: [], expected: [], today: {} };
  const move = (e: any, action: string) => act.run(async () => { await api.post(`/api/gate/entries/${e.id}/${action}`, {}); reload(); });
  const asking = g.waiting.filter((e: any) => e.status === 'waiting');
  const answered = g.waiting.filter((e: any) => e.status !== 'waiting');
  const roles = me.roles.map(r => [r.name, r.shift ? `${r.shift} ${t('shift')}` : null].filter(Boolean).join(', ')).join('; ');
  return <>
    <header className="band">
      <h1>{t('Gate')}, {n.site}</h1>
      <p>{me.person.name} · {roles}</p>
      <div className="band-actions">
        <button className="band-button" onClick={() => setSheet({ kind: 'log' })}>{Icon.people}<span>{t('Log a visitor')}</span></button>
        <button className="band-button light" onClick={() => setSheet({ kind: 'code' })}>{Icon.scan}<span>{t('Enter a pass code')}</span></button>
      </div>
    </header>
    <DutyCard duty={n.myDuty} onChange={reload} />
    <ErrorNote error={act.error} />
    {answered.length > 0 && <section className="group">
      <header><h2>{t('Answered, at the gate now')}</h2></header>
      <div className="cards">{answered.map((e: any) => <article key={e.id} className={`visit-card ${e.status === 'approved' ? 'v-yes' : 'v-no'}`}>
        <div className="visit-body">
          <span className="job-top"><span className="job-title">{who(e)}</span>
            <span className={`job-left ${e.status === 'approved' ? 't-ok' : 't-late'}`}>{e.status === 'approved' ? t('Allowed') : t('Not allowed')}</span></span>
          <span className="job-meta">{t(GATE_KIND[e.kind])} · {e.unit ?? t('the site')}{e.vehicle_no ? ` · ${e.vehicle_no}` : ''}</span>
        </div>
        {e.status === 'approved'
          ? <button className="primary big" disabled={act.busy} onClick={() => move(e, 'enter')}>{t('Let in')}</button>
          : <button className="big" disabled={act.busy} onClick={() => move(e, 'turn-away')}>{t('Turned away')}</button>}
      </article>)}</div>
    </section>}
    <section className="group">
      <header><h2>{t('Waiting for an answer')}</h2></header>
      {asking.length ? <div className="cards">{asking.map((e: any) => <article key={e.id} className="visit-card v-wait">
        <div className="visit-body">
          <span className="job-top"><span className="job-title">{who(e)}</span><span className="job-left t-risk">{agoWords(e.requested_at)}</span></span>
          <span className="job-meta">{t(GATE_KIND[e.kind])} · {tf('asking {unit}', { unit: e.unit })}</span>
        </div>
        <div className="visit-actions">
          <button onClick={() => setSheet({ kind: 'answer', entry: e })}>{t('They answered on the intercom')}</button>
        </div>
      </article>)}</div> : <p className="empty-line">{t('No one is waiting at the gate.')}</p>}
    </section>
    <section className="group">
      <header><h2>{t('Expected today')}</h2><span className="quiet small">{t('Ask for the code when they arrive')}</span></header>
      {g.expected.length ? <div className="cards">{g.expected.map((p: any) => <button key={p.id} className="row-card expected" onClick={() => setSheet({ kind: 'code', pass: p })}>
        <span className="job-top"><span className="job-title">{[p.visitor_name, p.company].filter(Boolean).join(', ')}</span>
          <span className="job-left">{p.multi_entry ? t('Every day') : `${hhmm(p.valid_from)}–${hhmm(p.valid_until)}`}</span></span>
        <span className="job-meta">{t(GATE_KIND[p.kind])} · {p.unit}{p.vehicle_no ? ` · ${p.vehicle_no}` : ''}</span>
      </button>)}</div> : <p className="empty-line">{t('No passes for the next few hours.')}</p>}
    </section>
    <section className="group">
      <header><h2>{tf('Inside now ({n})', { n: g.inside.length })}</h2><Link to="/gate/log">{t('Gate log')}</Link></header>
      {g.inside.length ? <div className="rows">{g.inside.map((e: any) => <div key={e.id} className="row">
        <span><span className="title">{who(e)}</span><br /><span className="meta">{t(GATE_KIND[e.kind])} · {e.unit ?? t('the site')} · {t('in at')} {hhmm(e.entered_at)}</span></span>
        <button disabled={act.busy} onClick={() => move(e, 'leave')}>{t('Left')}</button>
      </div>)}</div> : <p className="empty-line">{t('No visitors inside.')}</p>}
    </section>
    <Patrols rounds={n.patrols} scan />
    <div className="kpis small-kpis">
      <div className="kpi"><span className="kpi-label">{t('Entries today')}</span><span className="kpi-value">{g.today?.entries ?? 0}</span></div>
      <div className="kpi"><span className="kpi-label">{t('Deliveries')}</span><span className="kpi-value">{g.today?.deliveries ?? 0}</span></div>
      <div className="kpi"><span className="kpi-label">{t('Visitors')}</span><span className="kpi-value">{g.today?.visitors ?? 0}</span></div>
      <div className="kpi"><span className="kpi-label">{t('Turned away')}</span><span className="kpi-value">{g.today?.turned_away ?? 0}</span></div>
    </div>
    <Sheet open={sheet?.kind === 'log'} onClose={() => setSheet(null)} title={t('Log a visitor')}>
      {sheet?.kind === 'log' && <LogVisitor onDone={() => { setSheet(null); reload(); }} />}
    </Sheet>
    <Sheet open={sheet?.kind === 'code'} onClose={() => setSheet(null)} title={t('Enter a pass code')}>
      {sheet?.kind === 'code' && <PassCode pass={sheet.pass} onDone={() => { setSheet(null); reload(); }} />}
    </Sheet>
    <Sheet open={sheet?.kind === 'answer'} onClose={() => setSheet(null)} title={t('Their answer')}>
      {sheet?.kind === 'answer' && <GuardAnswer entry={sheet.entry} onDone={() => { setSheet(null); reload(); }} />}
    </Sheet>
  </>;
}

function Chips({ value, options, onChange }: { value: string; options: [string, string][]; onChange: (v: string) => void }) {
  return <div className="chips" role="radiogroup">{options.map(([k, label]) =>
    <button key={k} type="button" role="radio" aria-checked={value === k} className={value === k ? 'on' : ''} onClick={() => onChange(k)}>{t(label)}</button>)}</div>;
}

function LogVisitor({ onDone }: { onDone: () => void }) {
  const [kind, setKind] = useState('delivery');
  const [q, setQ] = useState('');
  const [unit, setUnit] = useState<{ id: string; label: string } | null>(null);
  const [forSite, setForSite] = useState(false);
  const [f, setF] = useState({ visitorName: '', visitorPhone: '', vehicleNo: '', company: '', purpose: '' });
  const units = useApi<{ id: string; label: string }[]>(q.trim().length >= 1 && !unit ? `/api/gate/units?q=${encodeURIComponent(q.trim())}` : null);
  const { busy, error, run } = useAction();
  const siteKinds = ['vendor', 'service', 'delivery'].includes(kind);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return <form className="form" onSubmit={e => { e.preventDefault(); run(async () => {
    await api.post('/api/gate/entries', { kind, unitId: forSite ? null : unit?.id, ...f }); onDone(); }); }}>
    <Chips value={kind} onChange={k => { setKind(k); if (!['vendor', 'service', 'delivery'].includes(k)) setForSite(false); }}
      options={Object.entries(GATE_KIND) as [string, string][]} />
    {!forSite && <div className="field">{t('For which home or office')}
      {unit ? <div className="chosen"><b>{unit.label}</b><button type="button" onClick={() => { setUnit(null); setQ(''); }}>{t('Change')}</button></div>
        : <><input value={q} onChange={e => setQ(e.target.value)} placeholder={t('Type the number, for example A-702')} autoFocus inputMode="text" />
          {(units.data ?? []).length > 0 && <div className="pick">{units.data!.map(u => <button type="button" key={u.id} onClick={() => setUnit(u)}>{u.label}</button>)}</div>}</>}
    </div>}
    {siteKinds && <label className="check"><input type="checkbox" checked={forSite} onChange={e => { setForSite(e.target.checked); setUnit(null); }} />
      {t('For the site itself (the office, a vendor visit or a repair)')}</label>}
    <div className="two">
      <label className="field">{t('Name')}<input value={f.visitorName} onChange={set('visitorName')} /></label>
      {kind !== 'guest' && kind !== 'daily_help' && <label className="field">{kind === 'cab' ? t('Cab company') : t('Company')}
        <input value={f.company} onChange={set('company')} placeholder={kind === 'delivery' ? 'QuickMart, ParcelGo…' : ''} /></label>}
      <label className="field">{t('Mobile (optional)')}<input inputMode="tel" value={f.visitorPhone} onChange={set('visitorPhone')} /></label>
      <label className="field">{t('Vehicle number (optional)')}<input value={f.vehicleNo} onChange={set('vehicleNo')} style={{ textTransform: 'uppercase' }} /></label>
    </div>
    <ErrorNote error={error} />
    <button className="primary big" disabled={busy || (!forSite && !unit) || (!f.visitorName.trim() && !f.company.trim())}>
      {forSite ? t('Let in') : unit ? tf('Ask {unit}', { unit: unit.label.split(',')[0] }) : t('Choose the home or office')}</button>
    {!forSite && <p className="quiet small">{t('The home or office gets the question in their app. Their answer appears on your screen.')}</p>}
  </form>;
}

function PassCode({ pass, onDone }: { pass?: any; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [ok, setOk] = useState<any>(null);
  const { busy, error, run } = useAction();
  if (ok) return <div className="form done-note"><p className="big-tick" aria-hidden="true">✓</p>
    <p><b>{who(ok)}</b> {t('let in for')} {ok.unit ?? t('the site')}.</p><button className="primary" onClick={onDone}>{t('Done')}</button></div>;
  return <form className="form" onSubmit={e => { e.preventDefault(); run(async () => setOk(await api.post('/api/gate/entries', { kind: 'guest', code }))); }}>
    {pass && <p><b>{[pass.visitor_name, pass.company].filter(Boolean).join(', ')}</b><br /><span className="quiet">{t(GATE_KIND[pass.kind])} · {pass.unit}</span></p>}
    <label className="field">{t('The 6-digit code the visitor shows')}
      <input className="code-input" inputMode="numeric" autoComplete="off" maxLength={6} value={code} autoFocus
        onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} /></label>
    <ErrorNote error={error} />
    <button className="primary big" disabled={busy || code.length !== 6}>{t('Check and let in')}</button>
  </form>;
}

function GuardAnswer({ entry, onDone }: { entry: any; onDone: () => void }) {
  const [note, setNote] = useState(t('Answered on the intercom'));
  const { busy, error, run } = useAction();
  const decide = (decision: string) => run(async () => { await api.post(`/api/gate/entries/${entry.id}/decide`, { decision, note }); onDone(); });
  return <div className="form">
    <p><b>{who(entry)}</b> {t('for')} {entry.unit}</p>
    <label className="field">{t('How they answered')}<input value={note} onChange={e => setNote(e.target.value)} /></label>
    <ErrorNote error={error} />
    <div className="yes-no"><button className="primary big" disabled={busy || !note.trim()} onClick={() => decide('allow')}>{t('They said yes')}</button>
      <button className="big" disabled={busy || !note.trim()} onClick={() => decide('deny')}>{t('They said no')}</button></div>
  </div>;
}

export function GateLog() {
  const [days, setDays] = useState(1);
  const { data, loading, error } = useApi<any[]>(`/api/gate/log?days=${days}`);
  return <>
    <PageHead title={t('Gate log')} crumbs={[{ to: '/', label: t('Gate') }, { label: t('Gate log') }]}>
      <select value={days} onChange={e => setDays(Number(e.target.value))} aria-label={t('Period')}>
        <option value={1}>{t('Last 24 hours')}</option><option value={7}>{t('Last 7 days')}</option><option value={30}>{t('Last 30 days')}</option></select>
    </PageHead>
    <p className="quiet small">{t('Visitors\' names and numbers are removed after 90 days.')}</p>
    {loading && !data ? <Loading /> : error ? <ErrorNote error={error} /> : data!.length ? <div className="table-wrap"><table>
      <thead><tr><th>{t('Ref')}</th><th>{t('Who')}</th><th>{t('For')}</th><th>{t('Asked')}</th><th>{t('In')}</th><th>{t('Out')}</th><th>{t('How')}</th></tr></thead>
      <tbody>{data!.map(e => <tr key={e.id}><td>{e.ref}</td><td>{who(e)}<br /><span className="small quiet">{t(GATE_KIND[e.kind])}{e.vehicle_no ? ` · ${e.vehicle_no}` : ''}</span></td>
        <td>{e.unit ?? t('the site')}</td><td className="num">{new Date(e.requested_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}</td>
        <td className="num">{hhmm(e.entered_at)}</td><td className="num">{hhmm(e.left_at)}</td>
        <td>{e.status === 'turned_away' ? t('Turned away') : e.status === 'waiting' ? t('Waiting') : e.approved_via === 'pass' ? t('Pass') : e.approved_via === 'app' ? t('Allowed in the app')
          : e.approved_via === 'guard' ? (e.unit_id ? t('Guard, on their word') : t('Guard')) : e.status}{e.note ? <><br /><span className="small quiet">{e.note}</span></> : null}</td></tr>)}</tbody>
    </table></div> : <p className="empty-line">{t('No entries in this period.')}</p>}
  </>;
}

// ---------------------------------------------------------------- for homes and offices
export function VisitorsCard({ v, onChange, premises = false, inPage = false }: { v: any; onChange: () => void; premises?: boolean; inPage?: boolean }) {
  const [invite, setInvite] = useState(false);
  const act = useAction();
  if (!v || !v.units?.length) return null;
  const decide = (e: any, decision: string) => act.run(async () => { await api.post(`/api/gate/entries/${e.id}/decide`, { decision }); onChange(); });
  return <section className="group">
    <header><h2>{inPage ? t('At the gate') : t('Visitors')}</h2>{!inPage && <Link to="/visitors">{v.passes.length === 1 ? t('1 pass')
      : v.passes.length ? tf('{n} passes', { n: v.passes.length }) : t('All visitors')}</Link>}</header>
    {inPage && !v.waiting.length && <p className="empty-line">{t('No one is waiting for you at the gate.')}</p>}
    {v.waiting.map((e: any) => <article key={e.id} className="visit-card v-ask" aria-live="polite">
      <div className="visit-body">
        <span className="job-top"><span className="job-title">{tf('{who} is at the gate', { who: who(e) })}</span><span className="job-left t-risk">{agoWords(e.requested_at)}</span></span>
        <span className="job-meta">{t(GATE_KIND[e.kind])} · {t('for')} {e.unit}{e.vehicle_no ? ` · ${e.vehicle_no}` : ''}</span>
      </div>
      <div className="yes-no"><button className="primary big" disabled={act.busy} onClick={() => decide(e, 'allow')}>{t('Let them in')}</button>
        <button className="big" disabled={act.busy} onClick={() => decide(e, 'deny')}>{t('Don\'t let in')}</button></div>
    </article>)}
    <ErrorNote error={act.error} />
    <button className="invite-button" onClick={() => setInvite(true)}>{Icon.people}<span>{premises ? t('Pre-approve a visitor') : t('Invite a guest')}</span></button>
    <Sheet open={invite} onClose={() => setInvite(false)} title={premises ? t('Pre-approve a visitor') : t('Invite a guest')}>
      {invite && <Invite unitIds={v.units} onDone={() => onChange()} onClose={() => setInvite(false)} />}
    </Sheet>
  </section>;
}

const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

function Invite({ unitIds, onDone, onClose }: { unitIds: string[]; onDone: () => void; onClose: () => void }) {
  const { me, community } = useApp();
  const units = [...me.homes, ...me.premises].filter((u: any, i, a) => unitIds.includes(u.id) && a.findIndex((x: any) => x.id === u.id) === i);
  const now = new Date(); now.setMinutes(Math.ceil(now.getMinutes() / 15) * 15, 0, 0);
  const [f, setF] = useState({ unitId: units[0]?.id ?? '', kind: 'guest', visitorName: '', visitorPhone: '', vehicleNo: '', company: '',
    validFrom: local(now), validUntil: local(new Date(now.getTime() + 4 * 3_600_000)), multiEntry: false });
  const [made, setMade] = useState<any>(null);
  const { busy, error, run } = useAction();
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  if (made) {
    const when = `${new Date(f.validFrom).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} – ${new Date(f.validUntil).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
    const text = tf('Your entry code for {site} is {code}. Valid {when}. Show it at the gate.', { site: community.siteName ?? community.brandName, code: made.code, when });
    return <div className="form pass-made">
      <p className="quiet">{t('Share this code with your visitor. The guard lets them in with it.')}</p>
      <p className="pass-code" aria-label={made.code.split('').join(' ')}>{made.code.slice(0, 3)} {made.code.slice(3)}</p>
      <p className="quiet small">{when}{f.multiEntry ? ` · ${t('many visits')}` : ` · ${t('one visit')}`}</p>
      <div className="actions">
        {'share' in navigator ? <button className="primary" onClick={() => navigator.share({ text }).catch(() => {})}>{t('Share the code')}</button>
          : <button className="primary" onClick={() => navigator.clipboard?.writeText(text)}>{t('Copy the message')}</button>}
        <button onClick={onClose}>{t('Done')}</button>
      </div>
    </div>;
  }
  return <form className="form" onSubmit={e => { e.preventDefault(); run(async () => {
    const r = await api.post('/api/gate/passes', { ...f, validFrom: new Date(f.validFrom).toISOString(), validUntil: new Date(f.validUntil).toISOString() });
    setMade(r); onDone(); }); }}>
    {units.length > 1 && <label className="field">{t('For')}<select value={f.unitId} onChange={set('unitId')}>{units.map((u: any) => <option key={u.id} value={u.id}>{u.label}</option>)}</select></label>}
    <Chips value={f.kind} onChange={k => setF({ ...f, kind: k, multiEntry: k === 'daily_help' })}
      options={(Object.entries(GATE_KIND) as [string, string][]).filter(([k]) => k !== 'vendor')} />
    <div className="two">
      <label className="field">{t('Name')}<input value={f.visitorName} onChange={set('visitorName')} /></label>
      {['delivery', 'cab', 'service'].includes(f.kind) && <label className="field">{t('Company')}<input value={f.company} onChange={set('company')} /></label>}
      <label className="field">{t('Mobile (optional)')}<input inputMode="tel" value={f.visitorPhone} onChange={set('visitorPhone')} /></label>
      <label className="field">{t('Vehicle number (optional)')}<input value={f.vehicleNo} onChange={set('vehicleNo')} /></label>
      <label className="field">{t('From')}<input type="datetime-local" value={f.validFrom} onChange={set('validFrom')} /></label>
      <label className="field">{t('Until')}<input type="datetime-local" value={f.validUntil} onChange={set('validUntil')} /></label>
    </div>
    <label className="check"><input type="checkbox" checked={f.multiEntry} onChange={e => setF({ ...f, multiEntry: e.target.checked })} />
      {t('Many visits until then (for daily help, a driver or a regular)')}</label>
    <ErrorNote error={error} />
    <button className="primary big" disabled={busy || !f.unitId || (!f.visitorName.trim() && !f.company.trim())}>{t('Make the pass')}</button>
  </form>;
}

// Daily help comes every day; the list shows other visitors, with a line for each helper.
const helpVisits = (recent: any[]) => [...recent.filter(e => e.kind === 'daily_help' && e.status !== 'turned_away')
  .reduce((m: Map<string, number>, e) => m.set(e.visitor_name ?? t('Daily help'), (m.get(e.visitor_name ?? t('Daily help')) ?? 0) + 1), new Map()).entries()];

export function VisitorsPage() {
  const { data: v, loading, error, reload } = useApi<any>('/api/gate/mine');
  const act = useAction();
  useEvery(20_000, reload);
  if (loading && !v) return <Loading />;
  if (error) return <ErrorNote error={error} />;
  return <>
    <PageHead title={t('Visitors')} />
    {!v.units.length ? <p className="empty-line">{t('Visitors are for the people of a home or the admins of an office.')}</p> : <>
      <VisitorsCard v={v} onChange={reload} inPage />
      <section className="group">
        <header><h2>{t('Passes you have made')}</h2></header>
        {v.passes.length ? <div className="rows">{v.passes.map((p: any) => <div key={p.id} className="row">
          <span><span className="title">{[p.visitor_name, p.company].filter(Boolean).join(', ')}</span>{' '}<span className="pass-chip">{p.code}</span><br />
            <span className="meta">{t(GATE_KIND[p.kind])} · {p.unit.split(',')[0]} · {new Date(p.valid_from).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
              –{new Date(p.valid_until).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
              {p.multi_entry ? ` · ${tf('{n} visits so far', { n: p.used })}` : p.used ? ` · ${t('used')}` : ''}</span></span>
          <button disabled={act.busy} onClick={() => act.run(async () => { await api.post(`/api/gate/passes/${p.id}/cancel`, {}); reload(); })}>{t('Cancel')}</button>
        </div>)}</div> : <p className="empty-line">{t('No passes. Invite a guest to make one.')}</p>}
        <ErrorNote error={act.error} />
      </section>
      <section className="group">
        <header><h2>{t('Last 30 days')}</h2></header>
        {helpVisits(v.recent).map(([name, n]) => <p key={name} className="quiet">{tf('{name} (daily help) came {n} times.', { name, n })}</p>)}
        {v.recent.some((e: any) => e.kind !== 'daily_help') ? <div className="rows">{v.recent.filter((e: any) => e.kind !== 'daily_help').map((e: any) => <div key={e.id} className="row">
          <span><span className="title">{who(e)}</span><br /><span className="meta">{t(GATE_KIND[e.kind])} · {e.unit.split(',')[0]} ·{' '}
            {new Date(e.requested_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></span>
          <span className={`pill ${['inside', 'left', 'approved'].includes(e.status) ? 'p-ok' : e.status === 'waiting' ? 'p-risk' : 'p-off'}`}>
            {e.status === 'left' ? `${t('Came')} ${hhmm(e.entered_at)}–${hhmm(e.left_at)}` : e.status === 'inside' ? t('Inside now') : e.status === 'waiting' ? t('Waiting')
              : e.status === 'approved' ? t('Allowed') : t('Not let in')}</span>
        </div>)}</div> : <p className="empty-line">{t('No visitors in the last 30 days.')}</p>}
      </section>
    </>}
  </>;
}

// ---------------------------------------------------------------- patrols: scanning checkpoints
const tokenFrom = (text: string) => {
  const m = /\/p\/([A-Za-z0-9_-]{16,40})/.exec(text);
  return m ? m[1] : /^[A-Za-z0-9_-]{16,40}$/.test(text.trim()) ? text.trim() : null;
};

function ScanResult({ r }: { r: any }) {
  return <div className={`scan-result ${r.completed ? 'complete' : ''}`} role="status">
    <span className="big-tick" aria-hidden="true">✓</span>
    <div><b>{tf('{name} scanned', { name: r.checkpoint })}</b><br />
      {r.round ? r.completed ? <span>{tf('{round} complete: all {n} checkpoints scanned.', { round: r.round.title, n: r.total })}</span>
        : <span>{r.round.title}: {tf('{done} of {all} done', { done: r.scanned, all: r.total })}{r.next ? ` · ${t('next')}: ${r.next}` : ''}</span>
        : <span className="quiet">{t('Not part of a round today; the scan is recorded.')}</span>}</div>
  </div>;
}

export function PatrolPage() {
  const { data: rounds, loading, reload } = useApi<any[]>('/api/patrols/today');
  const [result, setResult] = useState<any>(null);
  const [camera, setCamera] = useState(false);
  const [code, setCode] = useState('');
  const { busy, error, run, setError } = useAction();
  const hasCamera = typeof window !== 'undefined' && 'BarcodeDetector' in window;
  const hasNfc = typeof window !== 'undefined' && 'NDEFReader' in window;
  const scan = (body: { token?: string; nfcUid?: string }) => run(async () => {
    const at = await whereAmI(4000);
    setResult(await api.post('/api/patrols/scan', { ...body, ...(at ? { lat: at.lat, lng: at.lng } : {}) }));
    setCode(''); reload();
  });
  const nfc = () => run(async () => {
    const reader = new (window as any).NDEFReader();
    await reader.scan();
    setError(t('Hold the phone against the tag…'));
    reader.onreading = (e: any) => { setError(null); scan({ nfcUid: e.serialNumber }); };
  });
  return <>
    <PageHead title={t('Patrol')} />
    {result && <ScanResult r={result} />}
    {(hasCamera || hasNfc) && <div className="scan-actions">
      {hasCamera && <button className="primary big" onClick={() => setCamera(true)}>{Icon.scan}<span>{t('Scan the QR label')}</span></button>}
      {hasNfc && <button className="big" onClick={nfc}>{Icon.patrol}<span>{t('Tap the NFC tag')}</span></button>}
    </div>}
    {!hasCamera && <p className="quiet small">{t('Scan the label with the phone\'s camera app: it opens this page and records the checkpoint.')}</p>}
    <form className="code-row" onSubmit={e => { e.preventDefault(); const tk = tokenFrom(code); tk ? scan({ token: tk }) : setError(t('That is not a checkpoint code.')); }}>
      <label className="field">{t('Or type the code printed under the QR')}<input value={code} onChange={e => setCode(e.target.value)} autoComplete="off" /></label>
      <button disabled={busy || code.trim().length < 16}>{t('Record')}</button>
    </form>
    <ErrorNote error={error} />
    {loading && !rounds ? <Loading /> : rounds!.length ? rounds!.map(r => <section key={r.id} className="group">
      <header><h2>{r.title}</h2><span className="quiet small">{r.start ? `${r.start}–${r.end}` : t('Any time today')}</span></header>
      <ol className="cp-list">{r.checkpoints.map((c: any) => <li key={c.id} className={c.scannedAt ? 'done' : ''}>
        <span className="mark" aria-hidden="true">{c.scannedAt ? '✓' : ''}</span>
        <span><b>{c.name}</b><br /><span className="small quiet">{c.place}</span></span>
        <span className="small">{c.scannedAt ? `${hhmm(c.scannedAt)}${c.method === 'nfc' ? ' · NFC' : ''}` : ''}</span>
      </li>)}</ol>
    </section>) : <p className="empty-line">{t('No patrol rounds with checkpoints are set for you today.')}</p>}
    <Sheet open={camera} onClose={() => setCamera(false)} title={t('Scan the QR label')}>
      {camera && <Camera onCode={text => { setCamera(false); const tk = tokenFrom(text); tk ? scan({ token: tk }) : setError(t('That QR is not a checkpoint label.')); }} />}
    </Sheet>
  </>;
}

function Camera({ onCode }: { onCode: (text: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let stream: MediaStream | null = null, timer = 0, live = true;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!live || !video.current) return;
        video.current.srcObject = stream; await video.current.play();
        const detector = new (window as any).BarcodeDetector({ formats: ['qr_code'] });
        const tick = async () => {
          if (!live || !video.current) return;
          try { const found = await detector.detect(video.current); if (found[0]?.rawValue) { live = false; onCode(found[0].rawValue); return; } } catch { /* next frame */ }
          timer = window.setTimeout(tick, 250);
        };
        tick();
      } catch { setErr(t('The camera could not be opened. Allow the camera for this site, or type the code.')); }
    })();
    return () => { live = false; clearTimeout(timer); stream?.getTracks().forEach(tr => tr.stop()); };
  }, []);
  return <div className="camera">{err ? <ErrorNote error={err} /> : <video ref={video} playsInline muted />}<p className="quiet small">{t('Point at the checkpoint\'s label.')}</p></div>;
}

// Opening a checkpoint label's link records the scan, then shows the round's progress.
export function ScanLanding({ token }: { token: string }) {
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return; sent.current = true;
    (async () => {
      const at = await whereAmI(4000);
      try { setR(await api.post('/api/patrols/scan', { token, ...(at ? { lat: at.lat, lng: at.lng } : {}) })); } catch (e) { setErr((e as Error).message); }
    })();
  }, [token]);
  return <>
    <PageHead title={t('Patrol')} />
    {r ? <ScanResult r={r} /> : err ? <ErrorNote error={err} /> : <Loading what={t('Recording the checkpoint')} />}
    <div className="actions"><Link to="/patrol" className="button primary">{t('See the round')}</Link><Link to="/" className="button">{t('Home')}</Link></div>
  </>;
}

// ---------------------------------------------------------------- checkpoints and their labels
export function Checkpoints() {
  const { community } = useApp();
  const cps = useApi<any[]>('/api/checkpoints');
  const routines = useApi<any[]>('/api/routines');
  const tree = useApi<{ nodes: any[] }>('/api/property/tree');
  const [f, setF] = useState({ nodeId: '', name: '', nfcUid: '' });
  const [round, setRound] = useState('');
  const [order, setOrder] = useState<string[] | null>(null);
  const act = useAction();
  if (!cps.data || !routines.data || !tree.data) return <Loading />;
  const r = routines.data.find(x => x.id === round);
  const picked = order ?? r?.checkpointIds ?? [];
  const toggle = (id: string) => setOrder(picked.includes(id) ? picked.filter((x: string) => x !== id) : [...picked, id]);
  return <>
    <div className="no-print">
      <PageHead title={t('Patrol checkpoints')} crumbs={[{ to: '/work', label: t('Checks') }, { label: t('Checkpoints') }]}>
        <button className="primary" onClick={() => print()}>{t('Print labels')}</button></PageHead>
      <p className="quiet" style={{ maxWidth: '68ch' }}>{t('Stick a label at each checkpoint. The guard scans it with the phone; when every checkpoint of a round is scanned, the round is recorded as done. Where the client pays for NFC tags, enter the tag\'s number and the guard can tap instead.')}</p>
      <form className="form panel pad" onSubmit={e => { e.preventDefault(); act.run(async () => {
        await api.post('/api/checkpoints', { nodeId: f.nodeId, name: f.name, nfcUid: f.nfcUid.trim() || null }); setF({ ...f, name: '', nfcUid: '' }); cps.reload(); }); }}>
        <h2>{t('Add a checkpoint')}</h2>
        <div className="two">
          <label className="field">{t('Place')}<select value={f.nodeId} onChange={e => setF({ ...f, nodeId: e.target.value })}>
            <option value="">{t('Choose')}</option>{tree.data.nodes.map(n => <option key={n.id} value={n.id}>{' '.repeat(n.depth * 2)}{n.name}</option>)}</select></label>
          <label className="field">{t('Name')}<input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} placeholder={t('For example, Basement ramp')} /></label>
          <label className="field">{t('NFC tag number (optional)')}<input value={f.nfcUid} onChange={e => setF({ ...f, nfcUid: e.target.value })} placeholder="04:A2:3B:…" /></label>
        </div>
        <ErrorNote error={act.error} />
        <div className="actions"><button className="primary" disabled={act.busy || !f.nodeId || f.name.trim().length < 2}>{t('Add')}</button></div>
      </form>
      <section className="form panel pad">
        <h2>{t('Checkpoints of a round')}</h2>
        <label className="field">{t('Round')}<select value={round} onChange={e => { setRound(e.target.value); setOrder(null); }}>
          <option value="">{t('Choose')}</option>{routines.data.filter(x => x.category === 'security' || x.checkpointIds?.length).map(x =>
            <option key={x.id} value={x.id}>{x.title} · {x.place}</option>)}</select></label>
        {r && <>
          <p className="quiet small">{t('Tick in the order the guard walks them.')}</p>
          <div className="pick-list">{cps.data.map(c => <label key={c.id} className="check"><input type="checkbox" checked={picked.includes(c.id)} onChange={() => toggle(c.id)} />
            {picked.includes(c.id) ? `${picked.indexOf(c.id) + 1}. ` : ''}{c.name} <span className="quiet small">{c.place}</span></label>)}</div>
          <div className="actions"><button className="primary" disabled={act.busy} onClick={() => act.run(async () => {
            await api.put(`/api/routines/${r.id}/checkpoints`, { checkpointIds: picked }); routines.reload(); setOrder(null); })}>{t('Save the round')}</button></div>
        </>}
      </section>
    </div>
    <div className="qr-sheet">{cps.data.map(c => <div key={c.id} className="qr-label">
      <QrImage text={`${location.origin}/p/${c.token}`} />
      <div><b>{c.name}</b><span>{c.place}</span><span>{community.siteName ?? community.platformName} · {t('patrol checkpoint')}</span>
        <span className="cp-code">{c.token}</span></div>
    </div>)}</div>
  </>;
}
