// The people on duty: check-in with a selfie and the phone's location, the shift handover, the
// supervisor's view of who is in, and the roster with leave and swapped shifts.
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.ts';
import { t, tf } from '../i18n.ts';
import { can, useApp } from '../main.tsx';
import { appendSpoken, ErrorNote, Icon, Link, Loading, PageHead, Sheet, useAction, useApi, VoiceButton } from '../ui.tsx';

export type Duty = { onShift: boolean; day: string | null; team: string;
  shift: { id: string; name: string; starts: string; ends: string } | null;
  attendance: { check_in_at: string; check_out_at: string | null; within_site: boolean | null; late_minutes: number; check_in_distance_m: number | null } | null } | null;

export const hhmm = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
// "12 min late", or "4 h 50 min late" for someone who checks in hours after the start.
export const lateWords = (m: number) => m < 60 ? tf('{m} min late', { m }) : tf('{h} h {m} min late', { h: Math.floor(m / 60), m: m % 60 });
const distance = (m: number | null) => m === null ? '' : m < 1000 ? `${m} m` : `${(m / 1000).toLocaleString('en-IN', { maximumFractionDigits: 1 })} km`;

// The phone's position, if the person allows it; check-in still works without it, marked as unknown.
export function whereAmI(timeout = 8000): Promise<{ lat: number; lng: number; accuracy: number } | null> {
  if (!('geolocation' in navigator)) return Promise.resolve(null);
  return new Promise(res => navigator.geolocation.getCurrentPosition(
    p => res({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) }),
    () => res(null), { enableHighAccuracy: true, timeout, maximumAge: 60_000 }));
}

// ---------------------------------------------------------------- my shift and check-in
export function DutyCard({ duty, onChange }: { duty: Duty | undefined; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const act = useAction();
  if (!duty?.onShift || !duty.shift) return null;
  const a = duty.attendance;
  const shift = `${duty.shift.name} ${t('shift')}, ${duty.shift.starts}–${duty.shift.ends}`;
  return <section className={`duty panel ${a ? (a.check_out_at ? 'd-out' : 'd-in') : 'd-due'}`}>
    <div className="duty-main">
      <span className="duty-mark" aria-hidden="true">{a && !a.check_out_at ? '✓' : Icon.me}</span>
      <div>
        <b>{!a ? t('Check in for your shift') : a.check_out_at ? tf('Checked out at {time}', { time: hhmm(a.check_out_at) }) : tf('Checked in at {time}', { time: hhmm(a.check_in_at) })}</b>
        <div className="quiet small">{shift}{a && !a.check_out_at ? <>
          {a.within_site === true ? ` · ${t('at the site')}` : a.within_site === false ? ` · ${tf('{d} from the site', { d: distance(a.check_in_distance_m) })}` : ` · ${t('location not known')}`}
          {a.late_minutes > 0 ? ` · ${lateWords(a.late_minutes)}` : ''}</> : null}</div>
      </div>
    </div>
    <div className="duty-actions">
      {!a && <button className="primary" onClick={() => setOpen(true)}>{Icon.camera}<span>{t('Check in')}</span></button>}
      {a && !a.check_out_at && <>
        <Link to="/handover" className="button">{t('Shift handover')}</Link>
        <button disabled={act.busy} onClick={() => act.run(async () => { await api.post('/api/attendance/check-out', await whereAmI(4000) ?? {}); onChange(); })}>{t('Check out')}</button>
      </>}
    </div>
    <ErrorNote error={act.error} />
    <Sheet open={open} onClose={() => setOpen(false)} title={t('Check in')}>
      <CheckIn shift={shift} onDone={() => { setOpen(false); onChange(); }} />
    </Sheet>
  </section>;
}

function CheckIn({ shift, onDone }: { shift: string; onDone: () => void }) {
  const [photo, setPhoto] = useState<File | null>(null);
  const [step, setStep] = useState('');
  const { busy, error, run } = useAction();
  const url = useMemo(() => photo ? URL.createObjectURL(photo) : null, [photo]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return <div className="form">
    <p className="quiet">{shift}. {t('Take a photo of yourself at your post. Your phone\'s location is checked against the site.')}</p>
    <label className={`selfie${url ? ' has' : ''}`}>
      {url ? <img src={url} alt={t('Your check-in photo')} /> : <span>{Icon.camera}<b>{t('Take a selfie')}</b></span>}
      <input type="file" accept="image/*" capture="user" hidden onChange={e => setPhoto(e.target.files?.[0] ?? null)} />
    </label>
    <ErrorNote error={error} />
    <button className="primary big" disabled={busy || !photo} onClick={() => run(async () => {
      setStep(t('Finding where you are…'));
      const at = await whereAmI();
      setStep(t('Sending…'));
      const up = await api.upload('/api/files?purpose=attendance', photo!);
      await api.post('/api/attendance/check-in', { photoFileId: up.id, ...(at ?? {}) });
      onDone();
    }).finally(() => setStep(''))}>{busy ? step || t('Sending…') : t('Check in')}</button>
  </div>;
}

// ---------------------------------------------------------------- shift handover
const TEAM_WORDS: Record<string, string> = { security: 'Security', housekeeping: 'Housekeeping', technical: 'Technical', general: 'General' };

export function HandoverPage() {
  const { me } = useApp();
  const { data, loading, error, reload } = useApi<any>('/api/shift-handovers');
  const act = useAction();
  if (loading && !data) return <Loading />;
  if (error) return <ErrorNote error={error} />;
  const d = data.duty as Duty;
  const team = d?.team ?? null;
  // The last handover to this team written by someone else: what the shift before left for this one.
  const incoming = data.handovers.find((h: any) => !h.mine && h.team === team && !h.acknowledged_at) ?? null;
  return <>
    <PageHead title={t('Shift handover')} />
    {d?.onShift && d.shift && <p className="quiet">{d.shift.name} {t('shift')}, {d.shift.starts}–{d.shift.ends} · {t(TEAM_WORDS[d.team] ?? d.team)}</p>}
    {incoming && <section className="handover incoming">
      <header><h2>{t('From the last shift')}</h2><span className="quiet small">{incoming.written_by} · {incoming.shift} · {hhmm(incoming.written_at)}</span></header>
      <p className="handover-body">{incoming.body}</p>
      {incoming.issues && <p className="handover-issues"><b>{t('Open issues')}:</b> {incoming.issues}</p>}
      {d?.onShift && <button className="primary" disabled={act.busy} onClick={() => act.run(async () => {
        await api.post(`/api/shift-handovers/${incoming.id}/acknowledge`, {}); reload(); })}>{t('I have read it and taken over')}</button>}
      <ErrorNote error={act.error} />
    </section>}
    {d?.onShift ? <HandoverForm current={data.current} onDone={reload} />
      : !can(me, 'workforce.manage') && <p className="empty-line">{t('Write the handover during your shift.')}</p>}
    <section className="group">
      <header><h2>{t('Recent handovers')}</h2></header>
      {data.handovers.length ? <div className="cards">{data.handovers.slice(0, 8).map((h: any) => <HandoverCard key={h.id} h={h} />)}</div>
        : <p className="empty-line">{t('No handovers in the last week.')}</p>}
    </section>
  </>;
}

function HandoverForm({ current, onDone }: { current: any; onDone: () => void }) {
  const [body, setBody] = useState(current?.body ?? '');
  const [issues, setIssues] = useState(current?.issues ?? '');
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  if (current?.signed_off_at) return <section className="handover"><h2>{t('Your handover')}</h2>
    <p className="handover-body">{current.body}</p><p className="quiet small">{t('Signed off by')} {current.signed_off_by}</p></section>;
  return <form className="form panel pad" onSubmit={e => { e.preventDefault(); run(async () => {
    await api.post('/api/shift-handovers', { body, issues }); setSaved(true); onDone(); }); }}>
    <h2>{current ? t('Your handover (you can still change it)') : t('Write your handover')}</h2>
    <label className="field">{t('What the next shift needs to know')}
      <textarea rows={5} value={body} onChange={e => { setBody(e.target.value); setSaved(false); }}
        placeholder={t('For example: quiet night; basement light near the ramp flickering, job raised; parcel for B-402 kept at the gate.')} /></label>
    <VoiceButton label={t('Speak it')} onText={x => setBody((b: string) => appendSpoken(b, x))} />
    <label className="field">{t('Open issues (optional)')}<textarea rows={2} value={issues} onChange={e => { setIssues(e.target.value); setSaved(false); }} /></label>
    <ErrorNote error={error} />
    <div className="actions"><button className="primary" disabled={busy || body.trim().length < 3}>{current ? t('Save the handover') : t('Hand over')}</button>
      {saved && <span className="t-ok">{t('Saved. The next shift will see it.')}</span>}</div>
  </form>;
}

function HandoverCard({ h, onSignOff }: { h: any; onSignOff?: () => void }) {
  return <article className="handover">
    <header><b>{h.shift} {t('shift')}, {new Date(h.day + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</b>
      <span className="quiet small">{t(TEAM_WORDS[h.team] ?? h.team)} · {h.written_by}</span></header>
    <p className="handover-body">{h.body}</p>
    {h.issues && <p className="handover-issues"><b>{t('Open issues')}:</b> {h.issues}</p>}
    <p className="small">
      {h.acknowledged_at ? <span className="pill p-ok">{tf('Taken over by {name}', { name: h.acknowledged_by })}</span> : <span className="pill p-risk">{t('Not yet taken over')}</span>}{' '}
      {h.signed_off_at ? <span className="pill p-off">{tf('Signed off by {name}', { name: h.signed_off_by })}</span> : null}
    </p>
    {onSignOff && <button onClick={onSignOff}>{t('Sign off')}</button>}
  </article>;
}

// ---------------------------------------------------------------- the supervisor's view
const STATE: Record<string, [string, string]> = {
  missing: ['Not checked in', 'p-late'], late: ['Late', 'p-risk'], present: ['In', 'p-ok'], due: ['Starting', 'p-off'],
  leave: ['On leave', 'p-off'], checked_out: ['Left', 'p-off'], off: ['Off', 'p-off'],
};
const ORDER = ['missing', 'late', 'present', 'due', 'leave', 'checked_out', 'off'];

export function Attendance({ roster }: { roster: { people: any[] } }) {
  const [all, setAll] = useState(false);
  const people = [...roster.people].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  const shown = all ? people : people.filter(p => p.state !== 'off');
  const n = (s: string) => people.filter(p => p.state === s).length;
  return <section className="group">
    <header><h2>{t('Attendance now')}</h2><Link to="/team/roster">{t('Roster')}</Link></header>
    <div className="att-sum">
      <span><b className="t-ok">{n('present') + n('late')}</b> {t('in')}</span>
      <span><b className={n('missing') ? 't-late' : ''}>{n('missing')}</b> {t('not checked in')}</span>
      <span><b className={n('late') ? 't-risk' : ''}>{n('late')}</b> {t('late')}</span>
      <span><b>{n('leave')}</b> {t('on leave')}</span>
    </div>
    {shown.length ? <div className="rows">{shown.map(p => <div key={p.personId} className="row">
      <span><span className="title">{p.name}</span><br />
        <span className="meta">{p.role}{p.shift ? ` · ${p.shift}` : ''}{p.changed ? ` · ${t('changed today')}` : ''}</span></span>
      <span className="att-state">
        <span className={`pill ${STATE[p.state][1]}`}>{t(STATE[p.state][0])}{p.checkedInAt && p.state !== 'checked_out' ? ` ${hhmm(p.checkedInAt)}` : ''}
          {p.state === 'checked_out' ? ` ${hhmm(p.checkedOutAt)}` : ''}</span>
        {p.lateMinutes > 0 && p.state === 'late' && <span className="small t-risk">{lateWords(p.lateMinutes)}</span>}
        {p.withinSite === false && <span className="small t-late">{t('away from the site')}</span>}
      </span>
    </div>)}</div> : <p className="empty-line">{t('No one is on the roster right now.')}</p>}
    {people.length > shown.length && <button className="link-button" onClick={() => setAll(true)}>{tf('Show everyone ({n} off now)', { n: people.length - shown.length })}</button>}
  </section>;
}

export function Patrols({ rounds, title = 'Patrol rounds today', scan = false }: { rounds: any[]; title?: string; scan?: boolean }) {
  if (!rounds?.length) return null;
  return <section className="group">
    <header><h2>{t(title)}</h2>{scan && <Link to="/patrol">{t('Scan a checkpoint')}</Link>}</header>
    <div className="cards">{rounds.map(r => {
      const done = r.checkpoints.filter((c: any) => c.scannedAt).length;
      return <Link key={r.id} to="/patrol" className="patrol-card">
        <span className="job-top"><span className="job-title">{r.title}</span>
          <span className={`job-left ${done === r.checkpoints.length ? 't-ok' : ''}`}>{tf('{done} of {all} done', { done, all: r.checkpoints.length })}</span></span>
        <span className="job-meta">{r.start ? `${r.start}–${r.end}` : t('Any time today')}{r.assignee ? ` · ${r.assignee}` : ''}</span>
        <span className="beads" aria-label={r.checkpoints.map((c: any) => `${c.name}: ${c.scannedAt ? 'scanned' : 'not yet'}`).join(', ')}>
          {r.checkpoints.map((c: any) => <i key={c.id} className={c.scannedAt ? 'on' : ''} title={c.name} />)}</span>
      </Link>;
    })}</div>
  </section>;
}

export function HandoversToSignOff({ handovers, onChange }: { handovers: any[]; onChange: () => void }) {
  const [h, setH] = useState<any>(null);
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  if (!handovers?.length) return null;
  return <section className="group">
    <header><h2>{t('Handovers to sign off')}</h2></header>
    <div className="cards">{handovers.map(x => <HandoverCard key={x.id} h={x} onSignOff={() => { setH(x); setNote(''); }} />)}</div>
    <Sheet open={!!h} onClose={() => setH(null)} title={t('Sign off the handover')}>
      {h && <div className="form">
        <p className="handover-body">{h.body}</p>
        {h.issues && <p className="handover-issues"><b>{t('Open issues')}:</b> {h.issues}</p>}
        <label className="field">{t('What you did about it (optional)')}<textarea value={note} onChange={e => setNote(e.target.value)} /></label>
        <ErrorNote error={error} />
        <button className="primary" disabled={busy} onClick={() => run(async () => {
          await api.post(`/api/shift-handovers/${h.id}/sign-off`, { note }); setH(null); onChange(); })}>{t('Sign off')}</button>
      </div>}
    </Sheet>
  </section>;
}

// ---------------------------------------------------------------- the roster
const iso = (d: Date) => d.toISOString().slice(0, 10);
const istToday = () => iso(new Date(Date.now() + 330 * 60_000));
const addDays = (day: string, n: number) => iso(new Date(Date.parse(day + 'T00:00:00Z') + n * 86_400_000));

export function RosterPage() {
  const [from, setFrom] = useState(istToday());
  const { data, loading, error, reload } = useApi<any>(`/api/roster?from=${from}&days=7`);
  const [cell, setCell] = useState<{ person: any; day: string; change: any } | null>(null);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorNote error={error} />;
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const shiftName = (id: string | null) => data.shifts.find((s: any) => s.id === id)?.name ?? '';
  const people = data.people.filter((p: any, i: number, a: any[]) => a.findIndex(x => x.personId === p.personId) === i);
  return <>
    <PageHead title={t('Roster')} crumbs={[{ to: '/', label: t('My team') }, { label: t('Roster') }]}>
      <div className="day-nav"><button onClick={() => setFrom(addDays(from, -7))} aria-label={t('Previous week')}>‹</button>
        <button onClick={() => setFrom(istToday())}>{t('This week')}</button>
        <button onClick={() => setFrom(addDays(from, 7))} aria-label={t('Next week')}>›</button></div>
    </PageHead>
    <p className="quiet">{t('Each person works their usual shift unless it is changed here. Tap a day to give leave or a different shift.')}</p>
    <div className="table-wrap"><table className="roster">
      <thead><tr><th>{t('Person')}</th>{days.map(d => <th key={d}>{new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' })}</th>)}</tr></thead>
      <tbody>{people.map((p: any) => <tr key={p.personId}>
        <th><b>{p.name}</b><br /><span className="small quiet">{p.role} · {p.shift}</span></th>
        {days.map(d => {
          const ch = data.changes.find((c: any) => c.person_id === p.personId && c.day === d);
          return <td key={d}><button className={`r-cell${ch ? (ch.shift_id ? ' r-swap' : ' r-off') : ''}`} onClick={() => setCell({ person: p, day: d, change: ch })}
            aria-label={`${p.name}, ${d}: ${ch ? (ch.shift_id ? shiftName(ch.shift_id) : 'off') : p.shift}`}>
            {ch ? (ch.shift_id ? shiftName(ch.shift_id) : t('Off')) : <span className="faint">{p.shift}</span>}</button></td>;
        })}
      </tr>)}</tbody>
    </table></div>
    <Sheet open={!!cell} onClose={() => setCell(null)} title={cell ? `${cell.person.name}, ${new Date(cell.day + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })}` : ''}>
      {cell && <RosterChange cell={cell} shifts={data.shifts} onDone={() => { setCell(null); reload(); }} />}
    </Sheet>
  </>;
}

function RosterChange({ cell, shifts, onDone }: { cell: { person: any; day: string; change: any }; shifts: any[]; onDone: () => void }) {
  const [shiftId, setShiftId] = useState<string>(cell.change ? cell.change.shift_id ?? 'off' : 'off');
  const [reason, setReason] = useState(cell.change?.reason ?? '');
  const { busy, error, run } = useAction();
  return <div className="form">
    <p className="quiet">{t('Usual shift')}: {cell.person.shift}</p>
    <label className="field">{t('On this day')}<select value={shiftId} onChange={e => setShiftId(e.target.value)}>
      <option value="off">{t('Day off or leave')}</option>
      {shifts.map(s => <option key={s.id} value={s.id}>{s.name} {s.starts}–{s.ends}</option>)}
    </select></label>
    <label className="field">{shiftId === 'off' ? t('Reason (for example, leave)') : t('Reason (optional)')}<input value={reason} onChange={e => setReason(e.target.value)} /></label>
    <ErrorNote error={error} />
    <div className="actions">
      <button className="primary" disabled={busy || (shiftId === 'off' && !reason.trim())} onClick={() => run(async () => {
        await api.put('/api/roster', { personId: cell.person.personId, day: cell.day, shiftId: shiftId === 'off' ? null : shiftId, reason }); onDone(); })}>{t('Save')}</button>
      {cell.change && <button disabled={busy} onClick={() => run(async () => { await api.post(`/api/roster/${cell.change.id}/remove`, {}); onDone(); })}>{t('Back to the usual shift')}</button>}
    </div>
  </div>;
}
