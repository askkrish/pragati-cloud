// How a committee works with one site manager: the committee's areas and their owners, the one
// ranked list agreed at each review, the queue members ask through, safety first, the review pack
// and the site manager's daily update. Learnt at JAOA in December 2026.
import { useMemo, useState } from 'react';
import { api, rupees, shortDate } from '../api.ts';
import { t, tf } from '../i18n.ts';
import { useApp } from '../main.tsx';
import { ErrorNote, Link, Loading, PageHead, Sheet, useAction, useApi } from '../ui.tsx';
import { CATEGORY } from './labels.ts';

const STATE_PILL: Record<string, string> = { new: 'p-risk', open: 'p-plain', in_progress: 'p-plain', on_hold: 'p-risk', done: 'p-ok', closed: 'p-ok', cancelled: 'p-off' };
const OUTCOME: Record<string, [string, string]> = { done: ['Done', 'p-ok'], carried: ['Carried to the next list', 'p-risk'],
  dropped: ['Taken off', 'p-off'], open: ['Still open', 'p-plain'] };
const CHANGE_WORDS: Record<string, string> = { added: 'Added', moved: 'Moved', removed: 'Taken off', safety: 'Safety, to the top' };
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
const timeWords = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

function AreaLine({ i }: { i: any }) {
  if (!i.area) return <>{t('Not in an area')}</>;
  return <>{i.areaNumber}. {t(i.area)}{i.owner ? `, ${i.owner}` : ''}</>;
}

// ================================================================== the list
export function PlanPage() {
  const { data: p, loading, error, reload } = useApi<any>('/api/plan');
  const [sheet, setSheet] = useState<null | { kind: string; item?: any }>(null);
  const close = () => setSheet(null);
  const done = () => { setSheet(null); reload(); };
  if (loading && !p) return <Loading />;
  if (error) return <ErrorNote error={error} />;
  const c = p.cycle;
  return <>
    <PageHead title={t('The list')}>
      <span className="actions">
        {p.can.request && <button onClick={() => setSheet({ kind: 'ask' })}>{t('Ask for work')}</button>}
        {p.can.steer && <button className={c?.reviewDue || !c ? 'primary' : ''} onClick={() => setSheet({ kind: 'start' })}>{c ? t('Agree the next list') : t('Agree the first list')}</button>}
        {c && <Link to="/print/review" className="button">{t('Review pack')}</Link>}
      </span>
    </PageHead>
    <p className="quiet plan-intro">{t('One list for the site manager, agreed by the committee at each review. Members ask through the queue; changes between reviews need a reason. Safety comes first.')}
      {p.coordinators.length > 0 && <> {t('Steered by')} {p.coordinators.map((x: any) => x.name).join(', ')}.</>}</p>

    {c ? <div className={`cycle-band${c.reviewDue ? ' due' : ''}`}>
      <b>{tf('List {n}', { n: c.number })}</b>
      <span>{shortDate(c.startsOn)} – {shortDate(c.endsOn)}</span>
      <span>{c.reviewDue ? t('The review is due: agree the next list') : tf('{n} days to the review', { n: c.daysLeft })}</span>
      <span>{tf('{done} of {all} done', { done: p.items.filter((i: any) => i.finished).length, all: p.items.length })}{p.items.some((i: any) => i.late) ? ` · ${p.items.filter((i: any) => i.late).length} ${t('late')}` : ''}</span>
    </div> : <p className="empty-line">{p.can.steer ? t('No list yet. Choose the jobs from the queue below and agree the first list.') : t('No list yet. The committee agrees the first list at its review.')}</p>}

    {c && <section className="group">
      <header><h2>{t('In order')}</h2></header>
      <ol className="plan-list">{p.items.map((i: any) => <li key={i.id} className={`plan-item${i.safety ? ' safety' : ''}${i.finished ? ' finished' : ''}`}>
        <span className="rank" aria-label={tf('Position {n}', { n: i.position })}>{i.position}</span>
        <div className="plan-body">
          <Link to={`/work/orders/${i.workOrderId}`} className="job-title">{i.safety && <span className="tag safety-tag">{t('Safety')}</span>} {i.title}</Link>
          <span className="plan-commit">{i.commitment}</span>
          <span className="job-meta">{i.ref} · <AreaLine i={i} />{i.dueOn ? ` · ${t('by')} ${shortDate(i.dueOn)}` : ''}{i.costPaise ? ` · ${rupees(i.costPaise)}` : ''}{i.assignee ? ` · ${i.assignee}` : ''}</span>
        </div>
        <div className="plan-side">
          <span className={`pill ${i.late ? 'p-late' : STATE_PILL[i.status]}`}>{i.late ? t('Late') : t(i.statusLabel)}</span>
          {p.can.steer && <span className="plan-acts">
            <button className="link-button" onClick={() => setSheet({ kind: 'move', item: i })}>{t('Move')}</button>
            <button className="link-button" onClick={() => setSheet({ kind: 'remove', item: i })}>{t('Take off')}</button>
          </span>}
        </div>
      </li>)}</ol>
    </section>}

    <DailyPanel daily={p.daily} canPost={p.can.post} />

    <section className="group">
      <header><h2>{t('Waiting in the queue')}</h2><span className="quiet small">{t('Safety, what members asked for, urgent and overdue work')}</span></header>
      {p.queue.length ? <div className="rows">{p.queue.map((q: any) => <div key={q.workOrderId} className="row">
        <span><Link to={`/work/orders/${q.workOrderId}`} className="title">{q.safety && <span className="tag safety-tag">{t('Safety')}</span>} {q.title}</Link><br />
          <span className="meta">{q.ref} · {t(q.why.startsWith('Asked for by') ? 'Asked for by' : q.why)}{q.requestedBy && q.why.startsWith('Asked') ? ` ${q.requestedBy}` : ''} · <AreaLine i={q} /></span></span>
        <span className="side">{p.can.steer && c ? <button className="link-button" onClick={() => setSheet({ kind: 'add', item: q })}>{t('Add to the list')}</button>
          : <span className={`pill ${STATE_PILL[q.status]}`}>{t(q.statusLabel)}</span>}</span>
      </div>)}</div> : <p className="empty-line">{t('Nothing is waiting.')}</p>}
    </section>

    {p.changes.length > 0 && <section className="group">
      <header><h2>{t('Changes since the list was agreed')}</h2></header>
      <div className="rows">{p.changes.map((ch: any) => <div key={ch.id} className="row">
        <span><span className="title">{t(CHANGE_WORDS[ch.kind])}: {ch.ref} {ch.title}</span><br />
          <span className="meta">{ch.fromPosition && ch.toPosition ? tf('from {a} to {b}', { a: ch.fromPosition, b: ch.toPosition }) + ' · ' : ch.toPosition ? `${t('at')} ${ch.toPosition} · ` : ''}“{ch.reason}”</span></span>
        <span className="side quiet">{ch.by}<br />{timeWords(ch.changedAt)}</span>
      </div>)}</div>
    </section>}

    {p.history.length > 0 && <section className="group">
      <header><h2>{t('Earlier lists')}</h2></header>
      <div className="rows">{p.history.map((hh: any) => <Link key={hh.id} to={`/print/review?number=${hh.number}`} className="row">
        <span><span className="title">{tf('List {n}', { n: hh.number })}</span><br /><span className="meta">{shortDate(hh.startsOn)} – {shortDate(hh.endsOn)}</span></span>
        <span className="side">{tf('{done} of {all} done', { done: hh.done, all: hh.total })}<br /><span className="quiet small">{hh.carried} {t('carried')} · {hh.dropped} {t('taken off')}</span></span>
      </Link>)}</div>
    </section>}

    <p><Link to="/areas">{t('Areas and their owners')}</Link></p>

    <Sheet open={sheet?.kind === 'ask'} onClose={close} title={t('Ask for work')}>{sheet?.kind === 'ask' && <AskForm areas={p.areas} onDone={done} />}</Sheet>
    <Sheet open={sheet?.kind === 'start'} onClose={close} title={c ? t('Agree the next list') : t('Agree the first list')}>
      {sheet?.kind === 'start' && <StartForm p={p} onDone={done} />}</Sheet>
    <Sheet open={sheet?.kind === 'move'} onClose={close} title={t('Move on the list')}>{sheet?.kind === 'move' && <ChangeForm kind="moved" item={sheet.item} p={p} onDone={done} />}</Sheet>
    <Sheet open={sheet?.kind === 'remove'} onClose={close} title={t('Take off the list')}>{sheet?.kind === 'remove' && <ChangeForm kind="removed" item={sheet.item} p={p} onDone={done} />}</Sheet>
    <Sheet open={sheet?.kind === 'add'} onClose={close} title={t('Add to the list')}>{sheet?.kind === 'add' && <ChangeForm kind="added" item={sheet.item} p={p} onDone={done} />}</Sheet>
  </>;
}

function AskForm({ areas, onDone }: { areas: any[]; onDone: () => void }) {
  const [f, setF] = useState({ title: '', details: '', category: 'general', areaId: '', safety: false });
  const { busy, error, run } = useAction();
  return <form className="form" onSubmit={e => { e.preventDefault(); run(async () => {
    await api.post('/api/plan/requests', { ...f, areaId: f.areaId || null }); onDone(); }); }}>
    <label className="field">{t('What needs doing')}<input required minLength={3} value={f.title} onChange={e => setF({ ...f, title: e.target.value })} /></label>
    <label className="field">{t('Details (optional)')}<textarea value={f.details} onChange={e => setF({ ...f, details: e.target.value })} /></label>
    <div className="two">
      <label className="field">{t('Kind of work')}<select value={f.category} onChange={e => setF({ ...f, category: e.target.value })}>
        {Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}</select></label>
      <label className="field">{t('Area (optional)')}<select value={f.areaId} onChange={e => setF({ ...f, areaId: e.target.value })}>
        <option value="">{t('By its kind of work')}</option>{areas.map(a => <option key={a.id} value={a.id}>{a.number}. {t(a.name)}</option>)}</select></label>
    </div>
    <label className="check"><input type="checkbox" checked={f.safety} onChange={e => setF({ ...f, safety: e.target.checked })} />
      <span>{t('This is a safety matter: someone could get hurt')}<br /><span className="quiet small">{t('It goes straight to the top of the list.')}</span></span></label>
    <ErrorNote error={error} />
    <div className="actions"><button className="primary" disabled={busy}>{f.safety ? t('Raise it now') : t('Add to the queue')}</button></div>
  </form>;
}

// At a review: unfinished items are carried by default, then anything chosen from the queue.
function StartForm({ p, onDone }: { p: any; onDone: () => void }) {
  const candidates = useMemo(() => [
    ...p.items.filter((i: any) => !i.finished).map((i: any) => ({ ...i, from: 'list' })),
    ...p.queue.map((q: any) => ({ ...q, from: 'queue' })),
  ], [p]);
  const [picked, setPicked] = useState<any[]>(() => candidates.filter(c => c.from === 'list' || c.safety)
    .map(c => ({ workOrderId: c.workOrderId, commitment: c.commitment ?? '', dueOn: c.dueOn ?? '' })));
  const [days, setDays] = useState(p.defaultDays);
  const { busy, error, run } = useAction();
  const byId = (id: string) => candidates.find(c => c.workOrderId === id);
  const toggle = (c: any) => setPicked(xs => xs.some(x => x.workOrderId === c.workOrderId) ? xs.filter(x => x.workOrderId !== c.workOrderId)
    : [...xs, { workOrderId: c.workOrderId, commitment: c.commitment ?? '', dueOn: c.dueOn ?? '' }]);
  const shift = (i: number, d: number) => setPicked(xs => { const ys = [...xs]; const j = i + d; if (j < 0 || j >= ys.length) return xs; [ys[i], ys[j]] = [ys[j], ys[i]]; return ys; });
  const set = (i: number, k: string, v: string) => setPicked(xs => xs.map((x, n) => n === i ? { ...x, [k]: v } : x));
  const ends = addDays(p.today, days - 1);
  return <form className="form" onSubmit={e => { e.preventDefault(); run(async () => {
    await api.post('/api/plan/cycles', { days, items: picked.map(x => ({ ...x, dueOn: x.dueOn || null })) }); onDone(); }); }}>
    <label className="field">{t('How long until the next review')}<select value={days} onChange={e => setDays(Number(e.target.value))}>
      {[7, 10, 15, 21, 30].map(n => <option key={n} value={n}>{tf('{n} days, to {d}', { n, d: shortDate(addDays(p.today, n - 1)) })}</option>)}</select></label>
    <p className="quiet small">{tf('Up to {n} jobs. Safety work goes on top even if it is not ticked. Say what will be done by {d}.', { n: p.maxItems, d: shortDate(ends) })}</p>
    {picked.length > 0 && <ol className="pick-order">{picked.map((x, i) => { const c = byId(x.workOrderId); return <li key={x.workOrderId}>
      <div className="pick-head"><b>{i + 1}.</b> <span>{c?.safety && <span className="tag safety-tag">{t('Safety')}</span>} {c?.title}</span>
        <span className="reorder"><button type="button" aria-label={t('Up')} onClick={() => shift(i, -1)} disabled={i === 0}>↑</button>
          <button type="button" aria-label={t('Down')} onClick={() => shift(i, 1)} disabled={i === picked.length - 1}>↓</button>
          <button type="button" className="link-button" onClick={() => toggle(c)}>{t('Remove')}</button></span></div>
      <div className="two">
        <label className="field">{t('What will be done')}<input required minLength={2} value={x.commitment} onChange={e => set(i, 'commitment', e.target.value)} /></label>
        <label className="field">{t('By (optional)')}<input type="date" value={x.dueOn} min={p.today} max={ends} onChange={e => set(i, 'dueOn', e.target.value)} /></label>
      </div>
    </li>; })}</ol>}
    <details open={!picked.length}><summary>{t('Choose from the list and the queue')}</summary>
      <div className="rows picks">{candidates.filter(c => !picked.some(x => x.workOrderId === c.workOrderId)).map(c =>
        <button type="button" key={c.workOrderId} className="row" onClick={() => toggle(c)}>
          <span><span className="title">{c.safety && <span className="tag safety-tag">{t('Safety')}</span>} {c.title}</span><br />
            <span className="meta">{c.ref} · {c.from === 'list' ? t('On the current list') : t(c.why.startsWith('Asked') ? 'Asked for by' : c.why) + (c.why.startsWith('Asked') ? ` ${c.requestedBy}` : '')}</span></span>
          <span className="side">{t('Add')}</span></button>)}</div>
    </details>
    <ErrorNote error={error} />
    <div className="actions"><button className="primary" disabled={busy || !picked.length}>{tf('Agree the list of {n}', { n: picked.length })}</button></div>
  </form>;
}

function ChangeForm({ kind, item, p, onDone }: { kind: 'added' | 'moved' | 'removed'; item: any; p: any; onDone: () => void }) {
  const safeCount = p.items.filter((i: any) => i.safety && !i.finished).length;
  const max = kind === 'added' ? p.items.length + 1 : p.items.length;
  const lowest = item.safety ? 1 : safeCount + 1, highest = item.safety && kind !== 'added' ? safeCount : max;
  const [f, setF] = useState({ toPosition: kind === 'added' ? max : Math.max(lowest, Math.min(highest, item.position === lowest ? lowest + 1 : lowest)),
    commitment: '', dueOn: '', reason: '' });
  const { busy, error, run } = useAction();
  if (kind === 'moved' && highest - lowest < 1) return <p className="form">{item.safety ? t('It is the only safety item, so it stays at the top.') : t('There is nowhere else to move it.')}</p>;
  return <form className="form" onSubmit={e => { e.preventDefault(); run(async () => {
    await api.post('/api/plan/changes', { kind, workOrderId: item.workOrderId, toPosition: kind === 'removed' ? null : f.toPosition,
      commitment: f.commitment || null, dueOn: f.dueOn || null, reason: f.reason }); onDone(); }); }}>
    <p><b>{item.ref}</b> {item.title}{item.position ? ` · ${tf('now at {n}', { n: item.position })}` : ''}</p>
    {kind !== 'removed' && <label className="field">{t('Position')}<select value={f.toPosition} onChange={e => setF({ ...f, toPosition: Number(e.target.value) })}>
      {Array.from({ length: highest - lowest + 1 }, (_, n) => lowest + n).filter(n => kind === 'added' || n !== item.position).map(n =>
        <option key={n} value={n}>{n}</option>)}</select></label>}
    {safeCount > 0 && !item.safety && kind !== 'removed' && <p className="quiet small">{tf('The top {n} are safety work and stay there until closed.', { n: safeCount })}</p>}
    {kind === 'added' && <div className="two">
      <label className="field">{t('What will be done')}<input required minLength={2} value={f.commitment} onChange={e => setF({ ...f, commitment: e.target.value })} /></label>
      <label className="field">{t('By (optional)')}<input type="date" value={f.dueOn} min={p.today} max={p.cycle?.endsOn} onChange={e => setF({ ...f, dueOn: e.target.value })} /></label>
    </div>}
    <label className="field">{t('Why (the committee sees this)')}<input required minLength={2} value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></label>
    <ErrorNote error={error} />
    <div className="actions"><button className="primary" disabled={busy}>{kind === 'added' ? t('Add to the list') : kind === 'moved' ? t('Move it') : t('Take it off')}</button></div>
  </form>;
}

// ================================================================== the daily update
export function DailyPanel({ daily, canPost, compact = false }: { daily?: any; canPost: boolean; compact?: boolean }) {
  const { data, reload } = useApi<any>('/api/daily-updates?days=7');
  const [open, setOpen] = useState(false);
  const act = useAction();
  if (!data) return null;
  const due = canPost && (daily ?? data.due);
  const markRead = (id: string) => act.run(async () => { await api.post(`/api/daily-updates/${id}/read`, {}); reload(); });
  const latest = data.updates[0];
  return <section className="group">
    <header><h2>{t('Daily update')}</h2>{!compact && data.updates.length > 1 && <span className="quiet small">{tf('{n} in the last week', { n: data.updates.length })}</span>}
      {compact && !canPost && <Link to="/list">{t('All updates')}</Link>}</header>
    {due && !due.posted && <div className={`daily-due${due.due ? ' late' : ''}`}>
      <span>{due.due ? t('Today’s update is due. The committee reads it this evening.') : tf('Post today’s update after the day’s work, from {t}.', { t: due.from })}</span>
      <button className="primary" onClick={() => setOpen(true)}>{t('Write today’s update')}</button></div>}
    {due?.posted && <p className="quiet small">{t('Today’s update is posted.')} <button className="link-button" onClick={() => setOpen(true)}>{t('Change it')}</button></p>}
    {compact && canPost ? latest && <p className="quiet small">{tf('Your update for {d}', { d: shortDate(latest.day) })}: {latest.readBy.length
      ? `${t('read by')} ${latest.readBy.map((r: any) => r.name).join(', ')}` : t('not read yet')}.</p>
      : latest && <UpdateCard u={latest} canRead={!canPost} onRead={() => markRead(latest.id)} />}
    {!compact && data.updates.length > 1 && <details className="past"><summary>{tf('Earlier updates ({n})', { n: data.updates.length - 1 })}</summary>
      <div className="stack">{data.updates.slice(1).map((u: any) => <UpdateCard key={u.id} u={u} canRead={!canPost} onRead={() => markRead(u.id)} />)}</div></details>}
    {!latest && !due && <p className="empty-line">{t('No updates yet.')}</p>}
    <ErrorNote error={act.error} />
    <Sheet open={open} onClose={() => setOpen(false)} title={t('Today’s update')}>{open && <DailyForm onDone={() => { setOpen(false); reload(); }} />}</Sheet>
  </section>;
}

function Summary({ s }: { s: any }) {
  return <ul className="daily-sum">
    <li><b>{s.done.length}</b> {t('jobs finished')}{s.done.length ? `: ${s.done.slice(0, 4).map((d: any) => d.title).join('; ')}${s.done.length > 4 ? '…' : ''}` : ''}</li>
    <li><b>{s.raised.length}</b> {t('raised today')}{s.raised.some((r: any) => r.safety) ? ` · ${t('including safety')}` : ''}</li>
    {s.list && <li>{tf('List {n}', { n: s.list.number })}: {tf('{done} of {all} done', { done: s.list.done, all: s.list.total })}{s.list.late ? `, ${s.list.late} ${t('late')}` : ''}</li>}
    <li>{t('Planned checks')}: <b>{s.checks.done}</b> {t('done')}{s.checks.missed ? `, ${s.checks.missed} ${t('skipped or blocked')}` : ''}</li>
    {s.overdue > 0 && <li><b>{s.overdue}</b> {t('jobs past their due date')}</li>}
    {s.safety.length > 0 && <li className="t-late">{t('Safety still open')}: {s.safety.map((x: any) => x.title).join('; ')}</li>}
  </ul>;
}

function UpdateCard({ u, canRead, onRead }: { u: any; canRead: boolean; onRead: () => void }) {
  return <article className={`update-card${u.readByMe || !canRead ? '' : ' unread'}`}>
    <header><b>{new Date(u.day + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' })}</b>
      <span className="quiet small">{u.postedBy}, {timeWords(u.postedAt)}{u.revisions ? ` · ${t('changed')}` : ''}</span></header>
    {u.note && <p className="update-note">{u.note}</p>}
    <Summary s={u.summary} />
    <footer className="quiet small">{u.readBy.length ? `${t('Read by')} ${u.readBy.map((r: any) => r.name).join(', ')}` : t('Not read yet')}
      {canRead && !u.readByMe && <> · <button className="link-button" onClick={onRead}>{t('Mark as read')}</button></>}</footer>
  </article>;
}

function DailyForm({ onDone }: { onDone: () => void }) {
  const { data: d, error: loadErr } = useApi<any>('/api/daily-updates/draft');
  const [note, setNote] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  if (loadErr) return <ErrorNote error={loadErr} />;
  if (!d) return <Loading />;
  const text = note ?? d.note;
  return <form className="form" onSubmit={e => { e.preventDefault(); run(async () => { await api.post('/api/daily-updates', { note: text }); onDone(); }); }}>
    <p className="quiet small">{t('Drafted from today’s records. Add what the committee should know: what is stuck, what you need from them, what is coming.')}</p>
    <Summary s={d} />
    <label className="field">{t('Your note')}<textarea rows={5} maxLength={1500} value={text} onChange={e => setNote(e.target.value)} /></label>
    <ErrorNote error={error} />
    <div className="actions"><button className="primary" disabled={busy}>{d.posted ? t('Post the changed update') : t('Post the update')}</button></div>
  </form>;
}

// ================================================================== home panels
export function PlanHomePanel({ plan }: { plan: any }) {
  if (!plan) return null;
  return <section className="group">
    <header><h2>{plan.cycle ? tf('The list: {n} of {m} done', { n: plan.done, m: plan.total }) : t('The list')}</h2><Link to="/list">{t('Open the list')}</Link></header>
    {plan.safety.length > 0 && <div className="safety-alert" role="alert"><b>{t('Safety')}</b> {plan.safety.map((s: any) => <Link key={s.workOrderId} to={`/work/orders/${s.workOrderId}`}>{s.title}</Link>)}</div>}
    {plan.cycle ? <>
      <p className="quiet small">{tf('List {n}', { n: plan.cycle.number })} · {plan.cycle.reviewDue ? t('the review is due') : tf('{n} days to the review', { n: plan.cycle.daysLeft })}
        {plan.late ? ` · ${plan.late} ${t('late')}` : ''}{plan.queued ? ` · ${plan.queued} ${t('waiting in the queue')}` : ''}</p>
      <ol className="plan-list compact">{plan.top.map((i: any) => <li key={i.id} className={`plan-item${i.safety ? ' safety' : ''}${i.finished ? ' finished' : ''}`}>
        <span className="rank">{i.position}</span>
        <div className="plan-body"><Link to={`/work/orders/${i.workOrderId}`} className="job-title">{i.title}</Link>
          <span className="job-meta">{i.commitment}{i.owner ? ` · ${i.owner}` : ''}</span></div>
        <span className={`pill ${i.late ? 'p-late' : STATE_PILL[i.status]}`}>{i.late ? t('Late') : t(i.statusLabel)}</span>
      </li>)}</ol>
    </> : <p className="empty-line">{t('No list agreed yet.')}{plan.queued ? ` ${plan.queued} ${t('jobs waiting in the queue.')}` : ''}</p>}
  </section>;
}

export function MyAreasPanel({ areas }: { areas: any[] }) {
  if (!areas?.length) return null;
  return <section className="group">
    <header><h2>{t('Your areas')}</h2><Link to="/areas">{t('All areas')}</Link></header>
    <div className="rows">{areas.map(a => <div key={a.id} className="row">
      <span><span className="title">{a.number}. {t(a.name)}</span><br />
        <span className="meta">{a.openJobs} {t('open jobs')}{a.late ? `, ${a.late} ${t('late')}` : ''}</span>
        {a.renewals.map((r: any) => <span key={r.id} className="meta renewal-line"><br />{t('Renewal')}: {r.title}, {r.daysLeft < 0 ? t('overdue') : tf('ends in {n} days', { n: r.daysLeft })}</span>)}</span>
      <span className="side">{a.renewals.length ? <span className="pill p-risk">{a.renewals.length} {t('to renew')}</span> : null}</span>
    </div>)}</div>
  </section>;
}

// ================================================================== areas and owners
export function AreasPage() {
  const { data: d, loading, error, reload } = useApi<any>('/api/areas');
  const [sheet, setSheet] = useState<null | { kind: 'owner' | 'edit' | 'new'; area?: any }>(null);
  if (loading && !d) return <Loading />;
  if (error) return <ErrorNote error={error} />;
  const done = () => { setSheet(null); reload(); };
  return <>
    <PageHead title={t('Areas and their owners')} crumbs={[{ to: '/list', label: t('The list') }]}>
      {d.canManage && <button onClick={() => setSheet({ kind: 'new' })}>{t('Add an area')}</button>}
    </PageHead>
    <p className="quiet plan-intro">{t('Each area has an owner on the committee. Jobs, checks, assets and renewals fall into an area by their kind; the owner follows them, accepts finished work and is reminded of renewals.')}</p>
    {d.unplacedJobs > 0 && <p className="quiet small">{tf('{n} open jobs are not in any area yet.', { n: d.unplacedJobs })}</p>}
    <div className="area-grid">{d.areas.map((a: any) => <article key={a.id} className={`area-card${a.mine ? ' mine' : ''}`}>
      <header><span className="area-no">{a.number}</span><h3>{t(a.name)}</h3></header>
      <p className="quiet small">{t(a.scope)}</p>
      <p className="area-owner">{a.owner ? <>{a.owner}{a.mine ? ` (${t('you')})` : ''}{a.ownerSince ? <span className="quiet small"> · {t('since')} {shortDate(a.ownerSince)}</span> : null}</> : <span className="t-risk">{t('No owner yet')}</span>}</p>
      <p className="area-counts"><span>{a.openJobs} {t('open')}</span>{a.late > 0 && <span className="t-late">{a.late} {t('late')}</span>}
        {a.safety > 0 && <span className="t-late">{a.safety} {t('safety')}</span>}{a.renewalsDue > 0 && <span className="t-risk">{a.renewalsDue} {t('to renew')}</span>}</p>
      {a.history.length > 0 && <details><summary className="small">{t('Owners over time')}</summary><ul className="owner-hist">{a.history.map((x: any, n: number) =>
        <li key={n}>{shortDate(x.effectiveOn)}: {x.to ?? t('no owner')}{x.from ? ` (${t('was')} ${x.from})` : ''} · “{x.reason}” <span className="quiet">· {x.by}</span></li>)}</ul></details>}
      {d.canManage && <footer className="actions"><button className="link-button" onClick={() => setSheet({ kind: 'owner', area: a })}>{t('Change owner')}</button>
        <button className="link-button" onClick={() => setSheet({ kind: 'edit', area: a })}>{t('Edit')}</button></footer>}
    </article>)}</div>
    <Sheet open={sheet?.kind === 'owner'} onClose={() => setSheet(null)} title={t('Change owner')}>{sheet?.kind === 'owner' && <OwnerForm a={sheet.area} people={d.committee} onDone={done} />}</Sheet>
    <Sheet open={sheet?.kind === 'edit' || sheet?.kind === 'new'} onClose={() => setSheet(null)} title={sheet?.kind === 'new' ? t('Add an area') : t('Edit the area')}>
      {(sheet?.kind === 'edit' || sheet?.kind === 'new') && <AreaForm a={sheet.area} kinds={d.kinds} onDone={done} />}</Sheet>
  </>;
}

function OwnerForm({ a, people, onDone }: { a: any; people: any[]; onDone: () => void }) {
  const [f, setF] = useState({ ownerId: '', effectiveOn: '', reason: '' });
  const { busy, error, run } = useAction();
  return <form className="form" onSubmit={e => { e.preventDefault(); run(async () => {
    await api.post(`/api/areas/${a.id}/owner`, { ownerId: f.ownerId || null, effectiveOn: f.effectiveOn || undefined, reason: f.reason }); onDone(); }); }}>
    <p>{a.number}. {t(a.name)} · {a.owner ? tf('now {name}', { name: a.owner }) : t('no owner yet')}</p>
    <label className="field">{t('New owner')}<select value={f.ownerId} onChange={e => setF({ ...f, ownerId: e.target.value })}>
      <option value="">{t('No owner for now')}</option>{people.filter(p => p.id !== a.ownerId).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <label className="field">{t('From (optional)')}<input type="date" value={f.effectiveOn} onChange={e => setF({ ...f, effectiveOn: e.target.value })} /></label>
    <label className="field">{t('Why (kept with the change)')}<input required minLength={2} value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></label>
    <ErrorNote error={error} />
    <div className="actions"><button className="primary" disabled={busy}>{t('Save')}</button></div>
  </form>;
}

const KIND_WORDS: Record<string, string> = { lift: 'Lifts', generator: 'Generators', pump: 'Pumps', transformer: 'Transformer', electrical: 'Electrical',
  water_treatment: 'Water treatment', sewage_treatment: 'Sewage treatment', fire_safety: 'Fire safety', cctv: 'Cameras', access_control: 'Access control',
  pool: 'Pool', hvac: 'Air conditioning', solar: 'Solar', gym: 'Gym', garden: 'Garden', vehicle: 'Vehicles', other: 'Other',
  amc: 'Maintenance contracts', warranty: 'Warranties', insurance: 'Insurance', licence: 'Licences', inspection: 'Inspections' };

function AreaForm({ a, kinds, onDone }: { a?: any; kinds: any; onDone: () => void }) {
  const [f, setF] = useState({ name: a?.name ?? '', scope: a?.scope ?? '', categories: a?.categories ?? [], assetKinds: a?.assetKinds ?? [],
    contractKinds: a?.contractKinds ?? [], archived: false });
  const [words, setWords] = useState((a?.keywords ?? []).join(', '));
  const { busy, error, run } = useAction();
  const flip = (k: 'categories' | 'assetKinds' | 'contractKinds', v: string) => setF({ ...f, [k]: f[k].includes(v) ? f[k].filter((x: string) => x !== v) : [...f[k], v] });
  const group = (k: 'categories' | 'assetKinds' | 'contractKinds', label: string, list: string[], words: Record<string, string>) =>
    <fieldset className="chips"><legend>{label}</legend>{list.map(v => <label key={v} className={`chip${f[k].includes(v) ? ' on' : ''}`}>
      <input type="checkbox" checked={f[k].includes(v)} onChange={() => flip(k, v)} />{t(words[v] ?? v)}</label>)}</fieldset>;
  return <form className="form" onSubmit={e => { e.preventDefault(); run(async () => {
    const body = { ...f, keywords: words.split(',').map((w: string) => w.trim().toLowerCase()).filter(Boolean) };
    if (a) await api.put(`/api/areas/${a.id}`, body); else await api.post('/api/areas', body); onDone(); }); }}>
    <label className="field">{t('Name')}<input required minLength={2} value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></label>
    <label className="field">{t('What it covers')}<textarea value={f.scope} onChange={e => setF({ ...f, scope: e.target.value })} /></label>
    <p className="quiet small">{t('What falls into this area unless someone chooses otherwise:')}</p>
    {group('categories', t('Kinds of work'), kinds.categories, CATEGORY)}
    {group('assetKinds', t('Kinds of asset'), kinds.assetKinds, KIND_WORDS)}
    {group('contractKinds', t('Kinds of renewal'), kinds.contractKinds, KIND_WORDS)}
    <label className="field">{t('Words in a job’s title, for jobs of no particular kind')}<input value={words} onChange={e => setWords(e.target.value)}
      placeholder={t('For example: seepage, crack, paint, terrace')} /><span className="quiet small">{t('Separate the words with commas.')}</span></label>
    {a && <label className="check"><input type="checkbox" checked={f.archived} onChange={e => setF({ ...f, archived: e.target.checked })} /><span>{t('No longer used: archive it')}</span></label>}
    <ErrorNote error={error} />
    <div className="actions"><button className="primary" disabled={busy}>{t('Save')}</button></div>
  </form>;
}

// For a job's page: its area, and changing it.
export function AreaChange({ workId, current, onDone }: { workId: string; current: any; onDone: () => void }) {
  const { data } = useApi<any>('/api/areas');
  const [areaId, setAreaId] = useState(current?.chosen ? current.id : '');
  const { busy, error, run } = useAction();
  if (!data) return <Loading />;
  return <form className="form" onSubmit={e => { e.preventDefault(); run(async () => {
    await api.post('/api/areas/assign', { type: 'work', id: workId, areaId: areaId || null }); onDone(); }); }}>
    <label className="field">{t('Area')}<select value={areaId} onChange={e => setAreaId(e.target.value)}>
      <option value="">{t('By its kind of work')}</option>{data.areas.map((a: any) => <option key={a.id} value={a.id}>{a.number}. {t(a.name)}{a.owner ? `, ${a.owner}` : ''}</option>)}</select></label>
    <ErrorNote error={error} />
    <div className="actions"><button className="primary" disabled={busy}>{t('Save')}</button></div>
  </form>;
}

export function SafetyForm({ workId, onDone }: { workId: string; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  return <form className="form" onSubmit={e => { e.preventDefault(); run(async () => { await api.post(`/api/work/${workId}/safety`, { reason }); onDone(); }); }}>
    <p>{t('A safety matter goes to the top of the site manager’s list and stays there until it is closed.')}</p>
    <label className="field">{t('What is the danger?')}<input required minLength={2} value={reason} onChange={e => setReason(e.target.value)} /></label>
    <ErrorNote error={error} />
    <div className="actions"><button className="primary" disabled={busy}>{t('Flag as safety')}</button></div>
  </form>;
}

// ================================================================== the review pack (printable)
export function PrintReview() {
  const n = new URLSearchParams(location.search).get('number');
  const { data: r, error } = useApi<any>(`/api/plan/review${n ? `?number=${n}` : ''}`);
  const { community } = useApp();
  if (error) return <ErrorNote error={error} />;
  if (!r) return <Loading />;
  const live = r.items.filter((i: any) => !i.removedAt);
  const count = (s: string) => r.items.filter((i: any) => i.outcome?.state === s).length;
  return <div className="print-page">
    <div className="no-print actions" style={{ marginBottom: 18 }}><button className="primary" onClick={() => print()}>{t('Print or save as PDF')}</button>
      <Link to="/list" className="button">{t('Back')}</Link></div>
    <header className="print-head"><div>
      <p className="print-org">{r.site ?? community.brandName}</p>
      <h1>{tf('Review of list {n}', { n: r.cycle.number })}</h1>
      <p className="quiet">{shortDate(r.cycle.startsOn)} – {shortDate(r.cycle.endsOn)} · {r.cycle.status === 'active' ? t('still running') : t('closed at the review')}</p>
    </div></header>
    <section><div className="print-grid">
      <div className="print-stat"><b>{live.length}</b><span>{t('jobs on the list')}</span></div>
      <div className="print-stat"><b>{count('done')}</b><span>{t('done')}</span></div>
      <div className="print-stat"><b>{count('carried') + count('open')}</b><span>{r.cycle.status === 'active' ? t('still open') : t('carried to the next list')}</span></div>
      <div className="print-stat"><b>{r.items.filter((i: any) => i.outcome?.late).length}</b><span>{t('past their date')}</span></div>
      <div className="print-stat"><b>{r.changes.length}</b><span>{t('changes between reviews')}</span></div>
      <div className="print-stat"><b>{r.updates.posted} / {r.updates.expected}</b><span>{t('daily updates posted')}</span></div>
    </div></section>
    <section><h2>{t('The list and what became of each item')}</h2>
      <div className="table-wrap"><table className="grid"><thead><tr><th>#</th><th>{t('Job')}</th><th>{t('Area and owner')}</th><th>{t('What was agreed')}</th><th>{t('By')}</th><th>{t('Outcome')}</th></tr></thead>
        <tbody>{r.items.map((i: any) => <tr key={i.id}><td>{i.removedAt ? '–' : i.position}</td>
          <td>{i.safety ? `${t('Safety')}: ` : ''}{i.ref} {i.title}</td><td><AreaLine i={i} /></td><td>{i.commitment}</td><td>{i.dueOn ? shortDate(i.dueOn) : ''}</td>
          <td>{t(OUTCOME[i.outcome?.state ?? 'open'][0])}{i.outcome?.late ? `, ${t('late')}` : ''}</td></tr>)}</tbody></table></div>
    </section>
    <section><h2>{t('Changes between reviews, with the reasons')}</h2>
      {r.changes.length ? <ul>{r.changes.map((c: any) => <li key={c.id}>{timeWords(c.changedAt)}, {c.by}: {t(CHANGE_WORDS[c.kind])} {c.ref} {c.title}
        {c.fromPosition && c.toPosition ? ` (${c.fromPosition} → ${c.toPosition})` : ''}. “{c.reason}”</li>)}</ul> : <p>{t('No changes: the list ran as agreed.')}</p>}
    </section>
    <section><h2>{t('By area')}</h2>
      <table className="grid"><thead><tr><th>{t('Area')}</th><th>{t('Owner')}</th><th className="num">{t('On the list')}</th><th className="num">{t('Done')}</th></tr></thead>
        <tbody>{r.byArea.map((a: any, n: number) => <tr key={n}><td>{a.number ? `${a.number}. ` : ''}{t(a.area)}</td><td>{a.owner ?? '–'}</td><td className="num">{a.total}</td><td className="num">{a.done}</td></tr>)}</tbody></table>
    </section>
    {r.requested.length > 0 && <section><h2>{t('Asked for by members')}</h2>
      <ul>{r.requested.map((q: any) => <li key={q.ref}>{q.ref} {q.title}, {q.by} · {q.onList ? t('on this list') : t('waiting in the queue')}</li>)}</ul></section>}
    {r.safety.length > 0 && <section><h2>{t('Safety still open')}</h2><ul>{r.safety.map((s: any) => <li key={s.workOrderId}>{s.ref} {s.title}</li>)}</ul></section>}
    <p className="print-foot">{t('From the community’s records on')} {timeWords(r.generatedAt)}.</p>
  </div>;
}
