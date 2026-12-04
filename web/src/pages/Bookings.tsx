// Booking the party hall, a court or the meeting room, and the desk that runs the bookings.
import { useEffect, useMemo, useState } from 'react';
import { api, rupees } from '../api.ts';
import { t, tf } from '../i18n.ts';
import { can, useApp } from '../main.tsx';
import { ErrorNote, Link, Loading, PageHead, Sheet, useAction, useApi } from '../ui.tsx';
import type { TreeNode } from './Home.tsx';

const rs = (p: number | string | null | undefined) => rupees(p ?? 0) || '₹0';
const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const dayName = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
const dateOf = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const when = (b: any) => `${dayName(dateOf(b.starts_at))}, ${timeOf(b.starts_at)}–${timeOf(b.ends_at)}`;
const STATE: Record<string, [string, string]> = { requested: ['Waiting for the desk', 'p-risk'], confirmed: ['Confirmed', 'p-ok'], rejected: ['Not approved', 'p-late'],
  cancelled: ['Cancelled', 'p-off'] };
const KIND_WORDS: Record<string, string> = { hall: 'Hall', court: 'Court', clubhouse: 'Clubhouse', pool: 'Pool', gym: 'Gym', park: 'Park', play_area: 'Play area', other: 'Room' };

const feeWords = (f: any) => [Number(f.fee_paise) ? `${rs(f.fee_paise)} ${f.fee_per === 'hour' ? 'an hour' : 'a booking'}` : t('Free'),
  Number(f.deposit_paise) ? `${rs(f.deposit_paise)} deposit, returned after` : null].filter(Boolean).join(' · ');

// ---------------------------------------------------------------- for homes and offices
export function BookingsPage() {
  const { me } = useApp();
  const { data, loading, error } = useApi<any>('/api/bookings/facilities');
  const mine = useApi<any>('/api/bookings/mine');
  const [pick, setPick] = useState<any>(null);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorNote error={error} />;
  return <>
    <PageHead title={t('Book a facility')}>{data.desk && <Link to="/bookings/desk" className="button">{t('Bookings desk')}</Link>}</PageHead>
    {!data.facilities.length ? <p className="empty-line">{t('Nothing can be booked here yet.')}</p>
      : <div className="facility-grid">{data.facilities.map((f: any) => <button key={f.id} className="facility-card" onClick={() => setPick(f)}>
        <span className="kind">{t(KIND_WORDS[f.kind] ?? 'Room')}</span>
        <b>{f.name}</b>
        <span className="quiet small">{f.opens_at}–{f.closes_at} · up to {f.max_hours} h{f.capacity ? ` · ${f.capacity} people` : ''}</span>
        <span className="small">{feeWords(f)}</span>
        {f.needs_approval && <span className="small t-risk">{t('The desk confirms each booking')}</span>}
      </button>)}</div>}
    <MyBookings data={mine.data} onChange={mine.reload} />
    <Sheet open={!!pick} onClose={() => setPick(null)} title={pick?.name ?? ''}>
      {pick && <BookForm f={pick} units={data.units.filter((u: any) => pick.open_to.includes(u.space_use))} desk={data.desk && !data.units.length}
        today={data.today} onDone={() => { setPick(null); mine.reload(); }} />}
    </Sheet>
    {!me.homes.length && !me.premises.length && !data.desk && <p className="quiet">{t('Bookings are for the people of a home or office.')}</p>}
  </>;
}

function MyBookings({ data, onChange }: { data: any; onChange: () => void }) {
  const [cancel, setCancel] = useState<any>(null);
  const act = useAction();
  if (!data) return null;
  return <section className="group">
    <header><h2>{t('Your bookings')}</h2></header>
    {data.upcoming.length ? <div className="rows">{data.upcoming.map((b: any) => <div key={b.id} className="row">
      <span><span className="title">{b.facility}</span><br /><span className="meta">{when(b)} · {b.unit}{Number(b.fee_paise) + Number(b.deposit_paise) ? ` · ${rs(Number(b.fee_paise) + Number(b.deposit_paise))} on your dues` : ''}</span></span>
      <span className="side"><span className={`pill ${STATE[b.status][1]}`}>{t(STATE[b.status][0])}</span><br />
        <button className="link-button" onClick={() => setCancel(b)}>{t('Cancel')}</button></span>
    </div>)}</div> : <p className="empty-line">{t('No bookings coming up.')}</p>}
    {data.past.length > 0 && <details className="past"><summary>{t('Earlier bookings')}</summary><div className="rows">{data.past.slice(0, 20).map((b: any) =>
      <div key={b.id} className="row"><span><span className="title">{b.facility}</span><br /><span className="meta">{when(b)} · {b.unit}
        {b.deposit_settled && Number(b.deposit_paise) ? ` · deposit returned${Number(b.deposit_kept_paise) ? `, ${rs(b.deposit_kept_paise)} kept` : ''}` : ''}</span></span>
        <span className={`pill ${STATE[b.status][1]}`}>{t(STATE[b.status][0])}</span></div>)}</div></details>}
    <Sheet open={!!cancel} onClose={() => setCancel(null)} title={t('Cancel the booking')}>
      {cancel && <div className="form">
        <p>{cancel.facility}, {when(cancel)}.</p>
        <p className="quiet">{Date.parse(cancel.starts_at) - Date.now() >= cancel.cancel_hours * 3_600_000
          ? t('Cancelled now, the charge comes off your dues.')
          : tf('Less than {h} hours before: the fee is kept and the deposit comes back.', { h: cancel.cancel_hours })}</p>
        <ErrorNote error={act.error} />
        <button className="primary" disabled={act.busy} onClick={() => act.run(async () => {
          await api.post(`/api/bookings/${cancel.id}/cancel`, {}); setCancel(null); onChange(); })}>{t('Cancel the booking')}</button>
      </div>}
    </Sheet>
  </section>;
}

function BookForm({ f, units, desk, today, onDone }: { f: any; units: any[]; desk: boolean; today: string; onDone: () => void }) {
  const [date, setDate] = useState(addDays(today, 1));
  const [unitId, setUnitId] = useState(units[0]?.id ?? '');
  const [deskUnit, setDeskUnit] = useState('');
  const [start, setStart] = useState<number | null>(null);
  const [hours, setHours] = useState(1);
  const [guests, setGuests] = useState('');
  const [purpose, setPurpose] = useState('');
  const [done, setDone] = useState<any>(null);
  const day = useApi<any>(`/api/bookings/day?facilityId=${f.id}&date=${date}`);
  const { busy, error, run } = useAction();
  useEffect(() => { setStart(null); setHours(1); }, [date]);
  const slot = f.slot_minutes, open = toMin(f.opens_at), close = toMin(f.closes_at);
  const taken = useMemo(() => (day.data?.taken ?? []).map((x: any) => [toMin(x.start), toMin(x.end), x.mine]), [day.data]);
  const isTaken = (m: number) => taken.some(([a, b]: number[]) => m >= a && m < b);
  const past = (m: number) => date === today && day.data && m <= toMin(day.data.now.minute);
  const slots: number[] = [];
  for (let m = open; m + slot <= close; m += slot) slots.push(m);
  const maxLen = start === null ? 0 : Math.min(f.max_hours * 60, close - start,
    ...taken.filter(([a]: number[]) => a > start).map(([a]: number[]) => a - start));
  const fee = f.fee_per === 'hour' ? Number(f.fee_paise) * hours : Number(f.fee_paise);
  if (done) return <div className="form done-note">
    <p className="big-tick" aria-hidden="true">✓</p>
    <p><b>{done.status === 'confirmed' ? t('Booked') : t('Asked for')}</b>: {f.name}, {dayName(date)}, {fromMin(start!)}–{fromMin(start! + hours * 60)}.</p>
    <p className="quiet">{done.status === 'confirmed' ? (fee + Number(f.deposit_paise) ? tf('{amount} added to your dues.', { amount: rs(fee + Number(f.deposit_paise)) }) : '')
      : t('The desk will confirm it; the fee goes on your dues then.')}</p>
    <button className="primary" onClick={onDone}>{t('Done')}</button>
  </div>;
  return <div className="form">
    {f.rules && <p className="quiet small" style={{ whiteSpace: 'pre-wrap' }}>{f.rules}</p>}
    {units.length > 1 && <label className="field">{t('For')}<select value={unitId} onChange={e => setUnitId(e.target.value)}>{units.map(u => <option key={u.id} value={u.id}>{u.label}</option>)}</select></label>}
    {desk && <UnitPicker value={deskUnit} onChange={setDeskUnit} />}
    <div className="date-strip" role="radiogroup" aria-label={t('Day')}>{Array.from({ length: Math.min(14, f.days_ahead + 1) }, (_, i) => addDays(today, i)).map(d =>
      <button key={d} type="button" role="radio" aria-checked={d === date} className={d === date ? 'on' : ''} onClick={() => setDate(d)}>
        <span>{new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' })}</span>
        <b>{d.slice(8)}</b></button>)}</div>
    {day.loading && !day.data ? <Loading /> : <div className="slots" role="group" aria-label={t('Start time')}>{slots.map(m => {
      const busySlot = isTaken(m), gone = past(m), chosen = start !== null && m >= start && m < start + hours * 60;
      return <button key={m} type="button" disabled={busySlot || !!gone} className={`slot${chosen ? ' on' : ''}${busySlot ? ' taken' : ''}`}
        aria-pressed={chosen} onClick={() => { setStart(m); setHours(Math.min(hours, Math.max(1, Math.floor(Math.min(f.max_hours * 60, close - m,
          ...taken.filter(([a]: number[]) => a > m).map(([a]: number[]) => a - m)) / 60)))); }}>
        {fromMin(m)}{busySlot ? <small>{taken.find(([a, b]: number[]) => m >= a && m < b)?.[2] ? t('yours') : t('booked')}</small> : null}</button>;
    })}</div>}
    {start !== null && <>
      <label className="field">{t('How long')}<select value={hours} onChange={e => setHours(Number(e.target.value))}>
        {Array.from({ length: Math.max(1, Math.floor(maxLen / 60)) }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n} {n === 1 ? t('hour') : t('hours')}, until {fromMin(start + n * 60)}</option>)}
      </select></label>
      <div className="two">
        <label className="field">{t('Guests (optional)')}<input inputMode="numeric" value={guests} onChange={e => setGuests(e.target.value.replace(/\D/g, ''))} /></label>
        <label className="field">{t('What for (optional)')}<input value={purpose} onChange={e => setPurpose(e.target.value)} /></label>
      </div>
      <p className="booking-cost">{fee ? <>{t('Fee')} <b>{rs(fee)}</b></> : t('No fee')}{Number(f.deposit_paise) ? <> · {t('deposit')} <b>{rs(f.deposit_paise)}</b>, {t('returned after')}</> : null}
        {fee + Number(f.deposit_paise) ? <span className="quiet small"> · {t('added to your dues')}</span> : null}</p>
      <p className="quiet small">{tf('Cancel at least {h} hours before for the full amount back.', { h: f.cancel_hours })}</p>
    </>}
    <ErrorNote error={error} />
    <button className="primary big" disabled={busy || start === null || (desk ? !deskUnit : !unitId)} onClick={() => run(async () => {
      setDone(await api.post('/api/bookings', { facilityId: f.id, unitId: desk ? deskUnit : unitId, date, start: fromMin(start!), hours,
        guests: guests ? Number(guests) : null, purpose }));
    })}>{f.needs_approval && !desk ? t('Ask to book') : t('Book')}</button>
  </div>;
}

// For the desk booking on a home's behalf.
function UnitPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const [q, setQ] = useState('');
  const found = useApi<any>(q.length >= 2 ? `/api/finance/dues?q=${encodeURIComponent(q)}` : null);
  const [label, setLabel] = useState('');
  return <div className="field">{t('For which home or office')}
    {value ? <div className="chosen"><b>{label}</b><button type="button" onClick={() => { onChange(''); setQ(''); }}>{t('Change')}</button></div>
      : <><input value={q} onChange={e => setQ(e.target.value)} placeholder="A-702" />
        {(found.data?.rows ?? []).length > 0 && <div className="pick">{found.data.rows.slice(0, 8).map((u: any) =>
          <button type="button" key={u.id} onClick={() => { onChange(u.id); setLabel(u.label); }}>{u.label}{u.owners ? ` · ${u.owners}` : ''}</button>)}</div>}</>}
  </div>;
}

// ---------------------------------------------------------------- the desk
export function BookingDesk() {
  const { me } = useApp();
  const { data, loading, error, reload } = useApi<any>('/api/bookings/desk');
  const facilities = useApi<any>('/api/bookings/facilities');
  const [reject, setReject] = useState<any>(null);
  const [deposit, setDeposit] = useState<any>(null);
  const [edit, setEdit] = useState<any>(null);
  const act = useAction();
  if (!can(me, 'bookings.manage')) return <ErrorNote error="The bookings desk is for the site office." />;
  if (loading && !data) return <Loading />;
  if (error) return <ErrorNote error={error} />;
  const row = (b: any, actions: React.ReactNode) => <div key={b.id} className="row">
    <span><span className="title">{b.facility}: {b.unit}</span><br /><span className="meta">{when(b)} · {b.person}{b.guests ? ` · ${b.guests} guests` : ''}{b.purpose ? ` · ${b.purpose}` : ''}
      {Number(b.fee_paise) + Number(b.deposit_paise) ? ` · ${rs(b.fee_paise)}${Number(b.deposit_paise) ? ` + ${rs(b.deposit_paise)} deposit` : ''}` : ''}</span></span>
    <span className="side actions">{actions}</span></div>;
  return <>
    <PageHead title={t('Bookings desk')} crumbs={[{ to: '/bookings', label: t('Bookings') }, { label: t('Desk') }]}>
      <button onClick={() => setEdit({})}>{t('Add a facility')}</button>
    </PageHead>
    <ErrorNote error={act.error} />
    <section className="group">
      <header><h2>{t('Waiting for the desk')} ({data.requests.length})</h2></header>
      {data.requests.length ? <div className="rows">{data.requests.map((b: any) => row(b, <>
        <button className="primary" disabled={act.busy} onClick={() => act.run(async () => { await api.post(`/api/bookings/${b.id}/approve`, {}); reload(); })}>{t('Confirm')}</button>
        <button disabled={act.busy} onClick={() => setReject(b)}>{t('Turn down')}</button></>))}</div>
        : <p className="empty-line">{t('No bookings waiting.')}</p>}
    </section>
    <section className="group">
      <header><h2>{t('Today')}</h2><span className="quiet">{dayName(data.today)}</span></header>
      {data.day.length ? <div className="rows">{data.day.map((b: any) => row(b, null))}</div> : <p className="empty-line">{t('Nothing booked today.')}</p>}
    </section>
    {data.deposits.length > 0 && <section className="group">
      <header><h2>{t('Deposits to return')}</h2></header>
      <div className="rows">{data.deposits.map((b: any) => row(b, <button className="primary" onClick={() => setDeposit(b)}>{t('Return the deposit')}</button>))}</div>
    </section>}
    <section className="group">
      <header><h2>{t('Next seven days')}</h2></header>
      {data.upcoming.length ? <div className="rows">{data.upcoming.map((b: any) => row(b, null))}</div> : <p className="empty-line">{t('Nothing booked.')}</p>}
    </section>
    <section className="group">
      <header><h2>{t('Facilities')}</h2></header>
      <div className="rows">{(facilities.data?.facilities ?? []).map((f: any) => <button key={f.id} className="row" onClick={() => setEdit(f)}>
        <span><span className="title">{f.name}</span><br /><span className="meta">{f.opens_at}–{f.closes_at} · slots of {f.slot_minutes} min · up to {f.max_hours} h ·
          {' '}{f.per_month} a month · {feeWords(f)} · open to {f.open_to.join(', ')}{f.needs_approval ? ' · the desk confirms' : ''}</span></span>
        <span className="side">{t('Change')}</span></button>)}</div>
    </section>
    <Sheet open={!!reject} onClose={() => setReject(null)} title={t('Turn down the booking')}>
      {reject && <ReasonForm label={t('Why (the home sees this)')} button={t('Turn down')} onSave={note => act.run(async () => {
        await api.post(`/api/bookings/${reject.id}/reject`, { note }); setReject(null); reload(); })} busy={act.busy} />}
    </Sheet>
    <Sheet open={!!deposit} onClose={() => setDeposit(null)} title={t('Return the deposit')}>
      {deposit && <DepositForm b={deposit} onDone={() => { setDeposit(null); reload(); }} />}
    </Sheet>
    <Sheet open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? edit.name : t('Add a facility')}>
      {edit && <FacilityForm f={edit} onDone={() => { setEdit(null); facilities.reload(); }} />}
    </Sheet>
  </>;
}

function ReasonForm({ label, button, onSave, busy }: { label: string; button: string; onSave: (note: string) => void; busy: boolean }) {
  const [note, setNote] = useState('');
  return <div className="form"><label className="field">{label}<textarea value={note} onChange={e => setNote(e.target.value)} /></label>
    <button className="primary" disabled={busy || !note.trim()} onClick={() => onSave(note)}>{button}</button></div>;
}

function DepositForm({ b, onDone }: { b: any; onDone: () => void }) {
  const [kept, setKept] = useState('');
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  return <div className="form">
    <p>{b.facility}, {when(b)}, {b.unit}. {t('Deposit')} {rs(b.deposit_paise)}.</p>
    <div className="two">
      <label className="field">{t('Keep for damage, ₹ (optional)')}<input inputMode="decimal" value={kept} onChange={e => setKept(e.target.value)} /></label>
      <label className="field">{t('Why')}<input value={note} onChange={e => setNote(e.target.value)} placeholder="For example, a broken chair" /></label>
    </div>
    <ErrorNote error={error} />
    <button className="primary" disabled={busy} onClick={() => run(async () => { await api.post(`/api/bookings/${b.id}/deposit`, { kept: kept || 0, note }); onDone(); })}>
      {Number(kept) ? t('Return the rest') : t('Return it all')}</button>
  </div>;
}

function FacilityForm({ f, onDone }: { f: any; onDone: () => void }) {
  const tree = useApi<{ nodes: TreeNode[] }>(f.id ? null : '/api/property/tree');
  const [v, setV] = useState({ name: f.name ?? '', kind: f.kind ?? 'hall', nodeId: '', openTo: (f.open_to ?? ['home']) as string[], opensAt: f.opens_at ?? '08:00',
    closesAt: f.closes_at ?? '22:00', slotMinutes: String(f.slot_minutes ?? 60), maxHours: String(f.max_hours ?? 4), daysAhead: String(f.days_ahead ?? 30),
    perMonth: String(f.per_month ?? 4), fee: f.fee_paise ? String(Number(f.fee_paise) / 100) : '', feePer: f.fee_per ?? 'booking',
    deposit: f.deposit_paise ? String(Number(f.deposit_paise) / 100) : '', needsApproval: !!f.needs_approval, cancelHours: String(f.cancel_hours ?? 24),
    rules: f.rules ?? '', capacity: f.capacity ? String(f.capacity) : '' });
  const { busy, error, run } = useAction();
  const set = (k: string) => (e: any) => setV({ ...v, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  useEffect(() => { if (!v.nodeId && tree.data) setV(x => ({ ...x, nodeId: tree.data!.nodes.find(n => n.parent_id === null)?.id ?? '' })); }, [tree.data]);
  return <form className="form" onSubmit={e => { e.preventDefault(); run(async () => {
    const body = { ...v, slotMinutes: Number(v.slotMinutes), maxHours: Number(v.maxHours), daysAhead: Number(v.daysAhead), perMonth: Number(v.perMonth),
      cancelHours: Number(v.cancelHours), fee: v.fee || 0, deposit: v.deposit || 0, capacity: v.capacity ? Number(v.capacity) : null };
    if (f.id) await api.patch(`/api/bookings/facilities/${f.id}`, { ...body, nodeId: undefined, kind: undefined });
    else await api.post('/api/bookings/facilities', body);
    onDone(); }); }}>
    <div className="two">
      <label className="field">{t('Name')}<input required value={v.name} onChange={set('name')} placeholder="Party hall" /></label>
      {!f.id && <label className="field">{t('Kind')}<select value={v.kind} onChange={set('kind')}>{Object.entries(KIND_WORDS).map(([k, w]) => <option key={k} value={k}>{w}</option>)}</select></label>}
      {!f.id && <label className="field">{t('Where')}<select value={v.nodeId} onChange={set('nodeId')}>{(tree.data?.nodes ?? []).filter(n => n.kind !== 'floor').map(n =>
        <option key={n.id} value={n.id}>{'  '.repeat(n.depth)}{n.name}</option>)}</select></label>}
      <label className="field">{t('Opens')}<input type="time" value={v.opensAt} onChange={set('opensAt')} /></label>
      <label className="field">{t('Closes')}<input type="time" value={v.closesAt} onChange={set('closesAt')} /></label>
      <label className="field">{t('Slot')}<select value={v.slotMinutes} onChange={set('slotMinutes')}>{['30', '60', '120', '240'].map(s => <option key={s} value={s}>{s} min</option>)}</select></label>
      <label className="field">{t('Longest booking, hours')}<input type="number" min={1} max={16} value={v.maxHours} onChange={set('maxHours')} /></label>
      <label className="field">{t('Days ahead')}<input type="number" min={1} max={180} value={v.daysAhead} onChange={set('daysAhead')} /></label>
      <label className="field">{t('Bookings a month per home')}<input type="number" min={1} max={60} value={v.perMonth} onChange={set('perMonth')} /></label>
      <label className="field">{t('Fee, ₹')}<input inputMode="decimal" value={v.fee} onChange={set('fee')} /></label>
      <label className="field">{t('Fee is')}<select value={v.feePer} onChange={set('feePer')}><option value="booking">{t('per booking')}</option><option value="hour">{t('per hour')}</option></select></label>
      <label className="field">{t('Deposit, ₹')}<input inputMode="decimal" value={v.deposit} onChange={set('deposit')} /></label>
      <label className="field">{t('Cancel with full refund up to, hours before')}<input type="number" min={0} max={168} value={v.cancelHours} onChange={set('cancelHours')} /></label>
      <label className="field">{t('Holds, people (optional)')}<input inputMode="numeric" value={v.capacity} onChange={set('capacity')} /></label>
    </div>
    <div className="field"><span>{t('Open to')}</span><div className="chips">{[['home', 'Homes'], ['shop', 'Shops'], ['office', 'Offices']].map(([k, w]) =>
      <button type="button" key={k} className={v.openTo.includes(k) ? 'on' : ''} aria-pressed={v.openTo.includes(k)}
        onClick={() => setV({ ...v, openTo: v.openTo.includes(k) ? v.openTo.filter(x => x !== k) : [...v.openTo, k] })}>{t(w)}</button>)}</div></div>
    <label className="check"><input type="checkbox" checked={v.needsApproval} onChange={set('needsApproval')} />{t('The desk confirms each booking')}</label>
    <label className="field">{t('Rules shown when booking')}<textarea value={v.rules} onChange={set('rules')} placeholder="Music off by 22:00. Leave the hall as you found it." /></label>
    <ErrorNote error={error} />
    <div className="actions"><button className="primary" disabled={busy || !v.openTo.length}>{f.id ? t('Save') : t('Add')}</button></div>
  </form>;
}

// ---------------------------------------------------------------- on a home's screen
export function BookingsCard() {
  const { data } = useApi<any>('/api/bookings/mine');
  const facilities = useApi<any>('/api/bookings/facilities');
  if (!facilities.data?.facilities?.length) return null;
  return <section className="group">
    <header><h2>{t('Bookings')}</h2><Link to="/bookings">{t('Book a facility')}</Link></header>
    {data?.upcoming?.length ? <div className="rows">{data.upcoming.slice(0, 3).map((b: any) => <Link key={b.id} to="/bookings" className="row">
      <span><span className="title">{b.facility}</span><br /><span className="meta">{when(b)}</span></span>
      <span className={`pill ${STATE[b.status][1]}`}>{t(STATE[b.status][0])}</span></Link>)}</div>
      : <Link to="/bookings" className="invite-button">{t('Book')} {facilities.data.facilities.slice(0, 2).map((f: any) => f.name.toLowerCase()).join(' or ')}</Link>}
  </section>;
}
