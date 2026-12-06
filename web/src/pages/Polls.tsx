// Polls: office bearers ask a question; owners and residents answer it on their phone, one vote each,
// which they can change until it closes. They sit on the notice board, and open ones on the home.
import { useState } from 'react';
import { api, shortDate } from '../api.ts';
import { t, tf } from '../i18n.ts';
import { ErrorNote, Link, Loading, Sheet, useAction, useApi } from '../ui.tsx';
import type { TreeNode } from './Home.tsx';

const AUDIENCE: Record<string, string> = { everyone: 'Everyone', owners: 'Owners', committee: 'The committee' };
const FOR: Record<string, string> = { owners: 'For owners', committee: 'For the committee' };

export function PollCard({ poll, onChange, compact = false }: { poll: any; onChange: (p?: any) => void; compact?: boolean }) {
  const [p, setP] = useState(poll);
  const { busy, error, run } = useAction();
  const vote = (optionId: string) => run(async () => { const np = await api.post(`/api/polls/${p.id}/vote`, { optionId }); setP(np); onChange(np); });
  const max = Math.max(1, ...p.options.map((o: any) => o.votes ?? 0));
  const closes = new Date(p.closesAt);
  return <article className={`panel pad poll${p.open ? '' : ' closed'}`} aria-labelledby={`poll-${p.id}`}>
    <header>
      <h3 id={`poll-${p.id}`}>{p.question}</h3>
      <p className="meta">{p.open ? tf('Open until {d}', { d: shortDate(p.closesAt) }) : tf('Closed {d}', { d: shortDate(p.closedAt ?? p.closesAt) })}
        {p.audience !== 'everyone' ? `. ${t(FOR[p.audience])}` : ''}{p.place ? `, ${p.place}` : ''}. {p.createdBy}</p>
    </header>
    {!compact && p.details && <p className="quiet" style={{ whiteSpace: 'pre-wrap' }}>{p.details}</p>}
    <ul className="poll-options" role={p.open ? 'radiogroup' : undefined} aria-label={p.question}>
      {p.options.map((o: any) => {
        const mine = p.myVote === o.id;
        const pct = p.total ? Math.round((o.votes ?? 0) * 100 / p.total) : 0;
        return <li key={o.id}>
          {p.open ? <button type="button" role="radio" aria-checked={mine} className={mine ? 'mine' : ''} disabled={busy} onClick={() => vote(o.id)}>
            <span className="dot" aria-hidden="true" />{o.label}</button> : <span className={`label${mine ? ' mine' : ''}`}>{o.label}</span>}
          {o.votes !== null && <span className="bar" aria-hidden="true"><span style={{ width: `${(o.votes / max) * 100}%` }} /></span>}
          {o.votes !== null && <span className="count">{o.votes} <span className="faint">({pct}%)</span></span>}
        </li>;
      })}
    </ul>
    <p className="meta">{p.total !== null ? `${tf('{n} votes', { n: p.total })}.` : t('Results show when the poll closes.')}
      {p.myVote ? ` ${t('You have voted; you can change your vote until it closes.')}` : p.open ? ` ${t('Tap an answer to vote.')}` : ''}
      {p.open && closes.getTime() - Date.now() < 86_400_000 ? ` ${t('Closes today.')}` : ''}</p>
    <ErrorNote error={error} />
    {p.canManage && p.open && !compact && <div className="actions"><button disabled={busy} onClick={() => run(async () => {
      await api.post(`/api/polls/${p.id}/close`); onChange(); })}>{t('Close the poll now')}</button></div>}
  </article>;
}

// The polls section of the notice board.
export function PollsSection() {
  const { data, loading, reload } = useApi<{ polls: any[]; canCreate: boolean }>('/api/polls');
  const [add, setAdd] = useState(false);
  if (loading && !data) return <Loading />;
  if (!data || (!data.polls.length && !data.canCreate)) return null;
  const open = data.polls.filter(p => p.open), past = data.polls.filter(p => !p.open);
  return <section className="group polls">
    <header><h2>{t('Polls')}</h2>{data.canCreate && <button onClick={() => setAdd(true)}>{t('New poll')}</button>}</header>
    {open.length === 0 && <p className="empty">{t('No poll is open.')}</p>}
    <div className="poll-list">{open.map(p => <PollCard key={p.id} poll={p} onChange={() => reload()} />)}</div>
    {past.length > 0 && <details className="past"><summary>{tf('{n} closed polls', { n: past.length })}</summary>
      <div className="poll-list">{past.map(p => <PollCard key={p.id} poll={p} onChange={() => reload()} />)}</div></details>}
    {add && <Sheet open onClose={() => setAdd(false)} title={t('New poll')}><PollForm onDone={() => { setAdd(false); reload(); }} /></Sheet>}
  </section>;
}

// Open polls the person has not answered yet, for their home screen.
export function OpenPolls() {
  const { data, reload } = useApi<{ polls: any[] }>('/api/polls');
  const waiting = (data?.polls ?? []).filter(p => p.open && !p.myVote);
  if (!waiting.length) return null;
  return <section className="group polls">
    <header><h2>{t('Your vote is needed')}</h2><Link to="/notices">{t('All polls')}</Link></header>
    <div className="poll-list">{waiting.slice(0, 2).map(p => <PollCard key={p.id} poll={p} compact onChange={() => reload()} />)}</div>
  </section>;
}

function PollForm({ onDone }: { onDone: () => void }) {
  const tree = useApi<{ nodes: TreeNode[] }>('/api/property/tree');
  const inAWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const [f, setF] = useState({ question: '', details: '', options: ['', ''], audience: 'everyone', scopeNodeId: '', closesOn: inAWeek, showResults: 'always' });
  const { busy, error, run } = useAction();
  const places = (tree.data?.nodes ?? []).filter(n => n.in_scope && n.kind !== 'floor' && n.parent_id);
  const setOption = (i: number, v: string) => setF({ ...f, options: f.options.map((o, j) => j === i ? v : o) });
  return <form className="form" onSubmit={e => { e.preventDefault(); run(async () => {
    await api.post('/api/polls', { ...f, options: f.options.map(o => o.trim()).filter(Boolean), scopeNodeId: f.scopeNodeId || null });
    onDone(); }); }}>
    <label className="field">{t('Question')}<input required minLength={5} maxLength={200} value={f.question} onChange={e => setF({ ...f, question: e.target.value })}
      placeholder={t('For example, Which day suits you for the water tank cleaning?')} /></label>
    <label className="field">{t('More details (optional)')}<textarea rows={3} value={f.details} onChange={e => setF({ ...f, details: e.target.value })} /></label>
    <fieldset className="form" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend style={{ fontWeight: 500, marginBottom: 8 }}>{t('Answers')}</legend>
      {f.options.map((o, i) => <div key={i} className="option-row">
        <input aria-label={tf('Answer {n}', { n: i + 1 })} value={o} maxLength={120} required={i < 2} onChange={e => setOption(i, e.target.value)} />
        {f.options.length > 2 && <button type="button" className="quiet-btn" aria-label={tf('Remove answer {n}', { n: i + 1 })}
          onClick={() => setF({ ...f, options: f.options.filter((_, j) => j !== i) })}>✕</button>}</div>)}
      {f.options.length < 10 && <button type="button" className="quiet-btn" style={{ justifySelf: 'start' }} onClick={() => setF({ ...f, options: [...f.options, ''] })}>
        + {t('Add an answer')}</button>}
    </fieldset>
    <div className="two">
      <label className="field">{t('Who can vote')}<select value={f.audience} onChange={e => setF({ ...f, audience: e.target.value })}>
        {Object.entries(AUDIENCE).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}</select></label>
      <label className="field">{t('Where')}<select value={f.scopeNodeId} onChange={e => setF({ ...f, scopeNodeId: e.target.value })}>
        <option value="">{t('The whole community')}</option>{places.map(n => <option key={n.id} value={n.id}>{n.name}</option>)}</select></label>
      <label className="field">{t('Closes on')}<input type="date" required min={new Date().toISOString().slice(0, 10)} value={f.closesOn}
        onChange={e => setF({ ...f, closesOn: e.target.value })} /></label>
      <label className="field">{t('Results')}<select value={f.showResults} onChange={e => setF({ ...f, showResults: e.target.value })}>
        <option value="always">{t('Show as votes come in')}</option><option value="after_close">{t('Show only after it closes')}</option></select></label>
    </div>
    <ErrorNote error={error} />
    <div className="actions"><button className="primary" disabled={busy}>{t('Open the poll')}</button></div>
  </form>;
}
