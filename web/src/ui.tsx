import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { api, ApiError } from './api.ts';
import { t, useLang } from './i18n.ts';

// ---------- routing ----------
const routeListeners = new Set<() => void>();
export function navigate(to: string) {
  if (to === location.pathname + location.search) return;
  history.pushState(null, '', to);
  routeListeners.forEach(f => f());
  window.scrollTo({ top: 0 });
}
window.addEventListener('popstate', () => routeListeners.forEach(f => f()));
export function usePath() {
  return useSyncExternalStore(f => { routeListeners.add(f); return () => routeListeners.delete(f); }, () => location.pathname + location.search);
}
export function Link({ to, children, className, ...rest }: { to: string; children: ReactNode; className?: string; [k: string]: unknown }) {
  return <a href={to} className={className} {...rest} onClick={e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault(); navigate(to);
  }}>{children}</a>;
}

// ---------- data ----------
export function useApi<T = any>(path: string | null) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: !!path });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setState(s => ({ ...s, loading: true, error: null }));
    api.get<T>(path).then(d => live && setState({ data: d, error: null, loading: false }))
      .catch((e: ApiError) => live && setState({ data: null, error: e.message, loading: false }));
    return () => { live = false; };
  }, [path, tick]);
  const reload = useCallback(() => setTick(x => x + 1), []);
  return { ...state, reload };
}

// Runs a change, shows its error in place, and reports success.
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true); setError(null);
    try { return await fn(); } catch (e) { setError((e as Error).message); return undefined; } finally { setBusy(false); }
  }, []);
  return { busy, error, run, setError };
}

// ---------- pieces ----------
export function Loading({ what = '' }: { what?: string }) {
  return <p className="quiet" role="status">Loading{what ? ` ${what}` : ''}…</p>;
}
export function ErrorNote({ error }: { error: string | null }) {
  return error ? <p className="note error" role="alert">{error}</p> : null;
}
export function Initials({ name, photo, size }: { name: string; photo?: string | null; size?: number }) {
  const [broken, setBroken] = useState(false);
  const parts = name.replace(/\(.*\)/, '').trim().split(/\s+/);
  const style = size ? { width: size, height: size, fontSize: size * 0.4 } : undefined;
  if (photo && !broken) return <img className="ini photo" src={`/api/files/${photo}`} alt="" style={style} onError={() => setBroken(true)} />;
  return <span className="ini" aria-hidden="true" style={style}>{(parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')}</span>;
}

// Speaking instead of typing, in the app's language. The words fill the field for the person to
// check and change; nothing is sent until they press the usual button. The phone's own speech
// service (Google on Android, Apple on iPhone) turns the speech into text.
const SPEECH_LANG: Record<string, string> = { en: 'en-IN', ta: 'ta-IN', hi: 'hi-IN' };
export function VoiceButton({ onText, label = 'Speak', compact = false }: { onText: (text: string) => void; label?: string; compact?: boolean }) {
  const lang = useLang();
  const [on, setOn] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const rec = useRef<any>(null);
  const Ctor = typeof window !== 'undefined' ? (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition : null;
  if (!Ctor) return null;
  const start = () => {
    setErr(null);
    const r = new Ctor();
    r.lang = SPEECH_LANG[lang] ?? 'en-IN'; r.interimResults = false; r.continuous = false; r.maxAlternatives = 1;
    r.onresult = (e: any) => { const text = Array.from(e.results as ArrayLike<any>).map((x: any) => x[0].transcript).join(' ').trim(); if (text) onText(text); };
    r.onerror = (e: any) => setErr(e.error === 'not-allowed' ? 'Allow the microphone for this site to speak.' : e.error === 'no-speech' ? 'Nothing was heard. Try again.' : 'Speech could not be understood.');
    r.onend = () => setOn(false);
    rec.current = r; setOn(true); r.start();
  };
  return <span className="voice">
    <button type="button" className={`voice-btn ${on ? 'on' : ''}`} onClick={() => on ? rec.current?.stop() : start()} aria-pressed={on}
      aria-label={on ? 'Stop listening' : `${label} (${lang === 'ta' ? 'தமிழ்' : lang === 'hi' ? 'हिंदी' : 'English'})`} title={on ? 'Listening… tap to stop' : label}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>
      {on ? <span>Listening… tap to stop</span> : compact ? null : <span>{label} ({lang === 'ta' ? 'தமிழ்' : lang === 'hi' ? 'हिंदी' : 'English'})</span>}
    </button>
    {err && <span className="voice-err" role="status">{err}</span>}
  </span>;
}
// Adds spoken words to what is already typed.
export const appendSpoken = (current: string, spoken: string) => current.trim() ? `${current.trim()} ${spoken}` : spoken.charAt(0).toUpperCase() + spoken.slice(1);
export function StatusTag({ status }: { status: string }) {
  const label: Record<string, string> = { pending: t('Pending'), approved: t('Approved'), rejected: t('Rejected'), withdrawn: t('Withdrawn') };
  return <span className={`tag ${status}`}>{label[status] ?? status}</span>;
}
export function PageHead({ title, crumbs, children }: { title: ReactNode; crumbs?: { to?: string; label: string }[]; children?: ReactNode }) {
  return <div className="page-head">
    {crumbs?.length ? <nav className="crumbs" aria-label="You are here">{crumbs.map((c, i) => <span key={i} style={{ display: 'contents' }}>
      {i > 0 && <span aria-hidden="true">›</span>}{c.to ? <Link to={c.to}>{c.label}</Link> : <span>{c.label}</span>}</span>)}</nav> : null}
    <div className="head-row"><h1>{title}</h1>{children}</div>
  </div>;
}

export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return <dialog ref={ref} className="sheet" onClose={onClose} aria-label={title}
    onClick={e => { if (e.target === ref.current) onClose(); }}>
    {open && <div className="sheet-inner">
      <div className="head-row"><h2>{title}</h2><button className="quiet-btn" onClick={onClose}>Close</button></div>
      {children}
    </div>}
  </dialog>;
}

export const KIND_LABEL: Record<string, string> = {
  federation: 'Federation', community: 'Community', phase: 'Phase', zone: 'Zone', block: 'Block', tower: 'Tower', wing: 'Wing',
  sub_block: 'Sub-block', floor: 'Floor', street: 'Street', cluster: 'Cluster', other: 'Area',
};
export const POSITION_LABEL: Record<string, string> = {
  president: 'President', vice_president: 'Vice-president', secretary: 'Secretary', joint_secretary: 'Joint secretary',
  treasurer: 'Treasurer', member: 'Member',
};
// How many must approve, as a phrase: "a majority must approve (2 of 3)".
export const MODE_LABEL = (mode: string, required: number | null, of?: number) => {
  const n = required && of !== undefined ? ` (${required} of ${of})` : '';
  switch (mode) {
    case 'unanimous': return `every member must approve${of !== undefined ? ` (${of})` : ''}`;
    case 'majority': return `a majority must approve${n}`;
    case 'count': return `${required ?? '?'} members must approve${of !== undefined ? ` (of ${of})` : ''}`;
    default: return 'any one member can approve';
  }
};
export const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------- icons (drawn for this app: plan, gavel-free tick, people, more) ----------
const svg = (d: ReactNode) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>;
export const Icon = {
  home: svg(<><path d="M3 11.5 12 4l9 7.5" /><path d="M5.5 10v9.5h13V10" /><path d="M10 19.5v-5h4v5" /></>),
  plan: svg(<><rect x="3" y="3" width="8" height="10" rx="1" /><rect x="13" y="3" width="8" height="6" rx="1" /><rect x="13" y="11" width="8" height="10" rx="1" /><rect x="3" y="15" width="8" height="6" rx="1" /></>),
  approve: svg(<><path d="M4 12.5 9 17.5 20 6.5" /></>),
  people: svg(<><circle cx="9" cy="8" r="3.2" /><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" /><circle cx="17" cy="9" r="2.4" /><path d="M16 14.2c2.4.1 4 1.6 4.5 4.3" /></>),
  more: svg(<><circle cx="5" cy="12" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="19" cy="12" r="1.4" /></>),
  money: svg(<><rect x="3" y="6" width="18" height="12" rx="2" /><circle cx="12" cy="12" r="2.6" /><path d="M6.5 9.5v5M17.5 9.5v5" /></>),
  search: svg(<><circle cx="10.5" cy="10.5" r="6" /><path d="m15 15 5.5 5.5" /></>),
  ask: svg(<><path d="M4 5.5h16v10.5H10l-4.5 3.5V16H4z" /><path d="M9.5 9.2a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.6" /><path d="M12 14.6v.1" /></>),
  work: svg(<><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V2.8h6V4" /><path d="m8.5 12 2.2 2.2L15.5 9.5" /><path d="M8.5 17.5h7" /></>),
  me: svg(<><circle cx="12" cy="8" r="4" /><path d="M4 21c1-4.5 4.5-6.5 8-6.5s7 2 8 6.5" /></>),
  report: svg(<><path d="M12 3.5 21 19.5H3z" /><path d="M12 9.5v4.5M12 16.8v.1" /></>),
  notice: svg(<><path d="M4 10v4l3 .5 9 4.5V5L7 9.5z" /><path d="M7 14.5 8.5 20h2.5l-1-5" /><path d="M19 9.5a3 3 0 0 1 0 5" /></>),
  patrol: svg(<><path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6z" /><path d="m8.8 12 2.2 2.2 4.3-4.4" /></>),
  planned: svg(<><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M9 3v4M15 3v4" /><path d="m9 15 2 2 4-4" /></>),
  asset: svg(<><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M4 7.5l8 4.5 8-4.5M12 12v9" /></>),
  buy: svg(<><path d="M3.5 5h2.2l2.2 10.5h10.6L20.5 8H7" /><circle cx="9.5" cy="19.5" r="1.4" /><circle cx="17" cy="19.5" r="1.4" /></>),
  report2: svg(<><path d="M5 20V10M10 20V4M15 20v-7M20 20V8" /></>),
  gate: svg(<><path d="M3 21V8l4-3v16M21 21V8l-4-3v16" /><path d="M7 9h10M7 13h10M7 17h10M10 9v12M14 9v12" /></>),
  rounds: svg(<><rect x="5" y="4" width="14" height="17" rx="2" /><path d="m8.5 9 1.5 1.5 3-3M8.5 15l1.5 1.5 3-3M15 9.5h1.5M15 15.5h1.5" /></>),
  wrench: svg(<><path d="M14.5 5.5a4 4 0 0 0 4.9 5.2l-8.6 8.6a2.2 2.2 0 0 1-3.1-3.1l8.6-8.6a4 4 0 0 0-1.8-2.1z" /></>),
  team: svg(<><circle cx="8" cy="8" r="3" /><circle cx="16.5" cy="8.5" r="2.5" /><path d="M2.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" /><path d="M14.5 14.2c2.6 0 4.5 1.6 5 4.8" /></>),
  inbox: svg(<><path d="M3.5 13.5 6 5h12l2.5 8.5V19H3.5z" /><path d="M3.5 13.5H8l1.5 2.5h5l1.5-2.5h4.5" /></>),
  gauge: svg(<><path d="M4 16a8 8 0 1 1 16 0" /><path d="m12 16 4-5" /><path d="M4 16h3M17 16h3" /></>),
  // A numbered list: the committee's ranked list for the site manager.
  list: svg(<><path d="M10 6h10M10 12h10M10 18h10" /><path d="M4 5l1.5-1v4.5" /><path d="M3.5 13.5c0-1 .7-1.5 1.5-1.5s1.5.5 1.5 1.3c0 1.2-3 2.2-3 3.7h3" /></>),
  building: svg(<><rect x="4" y="3" width="11" height="18" rx="1" /><path d="M15 9h5v12h-5M7.5 7h4M7.5 11h4M7.5 15h4M17.5 13v.1M17.5 17v.1" /></>),
  scan: svg(<><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" /><path d="M7 12h10" /></>),
  camera: svg(<><path d="M4 8h3l1.5-2.5h7L17 8h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></>),
  sos: svg(<><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5v5M12 15.8v.1" /></>),
};
